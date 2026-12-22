"""The administration API (LD-06 · CLAUDE.md step 11): the consoles' only way to the database (LD-06 2.1).

A program of its own -- same package as the query API, its own systemd unit, port, system account and database login
(oss911_admin_svc, DD-74) -- so that the query path, the one called most and exposed most, holds no credential that
can change a source's run parameters, the quarantine decisions or the reference data. The HTTP front end routes
/v1/admin/ here (21-connection, haproxy.cfg.j2).

    GET  /v1/admin/status                                 run status: the administrator's home page
    GET  /v1/admin/sources                                M-01 source list
    GET  /v1/admin/sources/{source_id}                    M-01 one source: parameters, run and change history
    POST /v1/admin/sources/{source_id}/enabled            M-01 start / stop               (reason required)
    POST /v1/admin/sources/{source_id}/params/{name}      M-01 set or remove a hot-tuned value (reason required)
    GET  /v1/admin/quarantine                             M-03 batches in quarantine: pending, or handled
    GET  /v1/admin/quarantine/{run_id}/{batch_seq}        M-03 one batch, and what releasing it would touch
    GET  /v1/admin/quarantine/{run_id}/{batch_seq}/rows   M-03 its rows, masked by the field visibility matrix
    POST /v1/admin/quarantine/{run_id}/{batch_seq}/release  M-03 release (basis and reason required; final)
    POST /v1/admin/quarantine/{run_id}/{batch_seq}/discard  M-03 discard (reason required; final)
    GET  /v1/admin/clarifications                         M-03 the clarification queue, by impact
    GET  /v1/admin/clarifications/{item_id}               M-03 one item and its history
    POST /v1/admin/clarifications/{item_id}/status        M-03 move an item on (reason required)
    GET  /v1/admin/labels                                 M-10 translations to do (renamed first), or confirmed
    GET  /v1/admin/labels/{dimension}/{key}               M-10 one member: translations and name history
    POST /v1/admin/labels/{dimension}/{key}               M-10 confirm its translations, both in one go (reason)
    GET  /v1/admin/agents                                 M-10 ICP agents, role and supervisor marks
    GET  /v1/admin/agents/{agent_no}                      M-10 one agent: versions, marks, history
    POST /v1/admin/agents/{agent_no}/marks                M-10 mark as supervisor (reason required)
    POST /v1/admin/agents/{agent_no}/marks/{id}/end       M-10 end a mark (reason required)
    POST /v1/admin/agents/{agent_no}/marks/{id}/cancel    M-10 cancel a mark not started yet (reason required)

Every request: verify the token -> exactly one business role, and it must be admin (admin_only otherwise) -> one
transaction on the primary: the work, the change log row of a write, and the request's audit.access_log row
(action 'admin') -> commit -> respond. A change and its traces commit together or not at all; if the audit row cannot
be written nothing is changed and nothing is returned (audit_unavailable). Refusals of a confirmed identity are
audited in a transaction of their own; a token that does not verify is only logged (as the query API, DD-99 note
2026-11-17 item three). Reads are audited too: the consoles show run history, quarantined batches and reference data
(LD-06 2.5).

Run by systemd as: uvicorn --factory oss911_svc.admin:serve (settings from /etc/oss911, config.AdminSettings).
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import logging
import time
from typing import Any, Callable, Literal
from zoneinfo import ZoneInfo

import psycopg
from fastapi import FastAPI, Header, Path, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from . import __version__, admin_quality, admin_reference, admin_sources, audit
from .auth import Identity, Principal, TokenVerifier
from .config import REPORT_TIMEZONE, AdminSettings
from .errors import ADMIN_ALL, AdminOnly, ApiError, AuditUnavailable, RequestInvalid

log = logging.getLogger("oss911_svc.admin")

ADMIN_ROLE = "admin"
SOURCE_ID = Path(pattern=r"^[a-z][a-z0-9_]{0,62}$", description="meta.source_contract.source_id")
RUN_ID = Path(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", description="meta.ingest_batch.run_id")
BATCH_SEQ = Path(ge=1, le=2_000_000_000, description="meta.ingest_batch.batch_seq")
ITEM_ID = Path(ge=1, le=9_000_000_000_000_000_000, description="meta.clarification_queue.item_id")
DIMENSION = Path(description="The dimension translated: " + ", ".join(admin_reference.DIMENSIONS))
MEMBER_KEY = Path(pattern=r"^[A-Za-z0-9_.:-]{1,64}$", description="The member's natural key at the source")
AGENT_NO = Path(pattern=r"^[A-Za-z0-9_.:-]{1,64}$", description="The agent's ID at the source (ICP agentNo)")
OVERRIDE_ID = Path(ge=1, le=9_000_000_000_000_000_000, description="meta.agent_role_override.override_id")
SOURCE_FILTER = Query(None, pattern=r"^[a-z][a-z0-9_]{0,62}$", description="Only this source")


# ---------------------------------------------------------------- request and response models (the OpenAPI)
class Reasoned(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(min_length=1, max_length=1000, description="Why: required for every change (LD-06 2.3)")


class EnabledBody(Reasoned):
    enabled: bool
    expected: bool = Field(description="The state the console showed; refused (409) if the database holds another")


class ParamBody(Reasoned):
    value: str | None = Field(max_length=16, description="The new value; null removes the hot-tuned value")
    expected: str | None = Field(max_length=16, description="The hot-tuned value the console showed (null: none)")


class RunInfo(BaseModel):
    started_at: dt.datetime
    finished_at: dt.datetime | None
    outcome: str
    message: str | None


class SourceRow(BaseModel):
    source_id: str
    connector: str
    enabled: bool
    contract_version: int
    contract_synced_at: dt.datetime
    watermark: str | None
    watermark_success_at: dt.datetime | None
    last_run: RunInfo | None
    last_success_started_at: dt.datetime | None
    quarantine_pending: int
    quarantined_today: int
    clarification_open: int
    unmapped_columns: int


class StatusSource(SourceRow):
    thresholds: dict[str, float] = Field(description="The alert rules' thresholds for this source, from Prometheus")
    alerts: list[str] = Field(description="Names of the alerts held for this source now")


class Alert(BaseModel):
    name: str | None
    severity: str | None
    state: str | None
    active_since: str | None
    summary: str | None
    labels: dict[str, str]


class Alerts(BaseModel):
    available: bool = Field(description="false: Prometheus could not be read -- alert states unknown, not absent")
    error: str | None
    items: list[Alert]


class Closing(BaseModel):
    mart_table: str
    latest_closed: dt.date | None
    latest_published: dt.datetime | None


class CheckSummary(BaseModel):
    dag_id: str
    checked_at: dt.datetime
    command: str | None
    errors: int
    fails: int
    warns: int
    passed: int


class StatusResponse(BaseModel):
    generated_at: dt.datetime
    alerts: Alerts
    sources: list[StatusSource]
    closing: list[Closing]
    checks: list[CheckSummary]


class SourcesResponse(BaseModel):
    sources: list[SourceRow]


class HotParam(BaseModel):
    name: str
    setting: str = Field(description="The contract setting it overrides, e.g. window.lookback_minutes")
    default: int = Field(description="The contract's value (a release item)")
    min: int
    max: int
    raise_only: bool = Field(description="Can only be raised above the contract's value; lowering is a release")
    override: str | None
    override_by: str | None
    override_at: dt.datetime | None
    effective: int


class StrayParam(BaseModel):
    name: str
    value: str


class Run(BaseModel):
    run_id: str
    contract_version: int
    started_at: dt.datetime
    finished_at: dt.datetime | None
    watermark_from: str | None
    watermark_to: str | None
    row_count: int | None
    outcome: str
    message: str | None
    duration_seconds: float | None


class Change(BaseModel):
    changed_at: dt.datetime
    param_name: str
    old_value: str | None
    new_value: str | None
    changed_by: str
    reason: str
    client_kind: str | None


class SourceDetail(SourceRow):
    target_raw: str | None
    schedule: str | None
    params: list[HotParam]
    stray_params: list[StrayParam] = Field(description="Values held for settings this contract no longer has")
    definition: dict[str, Any] = Field(description="The contract as released (read only; it changes by release)")
    runs: list[Run]
    changes: list[Change]


class EnabledResponse(BaseModel):
    source_id: str
    enabled: bool


class ParamResponse(BaseModel):
    source_id: str
    param: str
    value: str | None


class ReleaseBody(Reasoned):
    basis: Literal["resolved", "accepted"] = Field(
        description="resolved: the cause was removed; accepted: known and accepted as it is (LD-06 3.3)")


class DiscardBody(Reasoned):
    pass


class ClarificationBody(Reasoned):
    status: Literal["asked", "answered", "closed"]
    expected: Literal["open", "asked", "answered"] = Field(description="The status the console showed; refused (409) "
                                                                       "if the database holds another")


class Handling(BaseModel):
    by: str
    at: dt.datetime
    reason: str
    basis: str | None = Field(description="Release only: resolved or accepted")
    client_kind: str | None


class Batch(BaseModel):
    run_id: str
    batch_seq: int
    source_id: str
    mode: str
    window_from: str | None
    window_to: str | None
    rows_received: int = Field(description="Rows the source sent in this batch")
    rows_written: int = Field(description="Rows this batch put into raw (the others were there already)")
    failure_reason: str
    quarantined_at: dt.datetime
    state: Literal["pending", "released", "discarded"]
    handled: Handling | None
    contract_version: int


class QuarantineResponse(BaseModel):
    state: Literal["pending", "handled"]
    batches: list[Batch]


class MetricRef(BaseModel):
    metric_code: str
    name_en: str
    name_ar: str
    mart_table: str | None
    published: bool


class MartDay(BaseModel):
    mart_table: str
    state: Literal["open", "correctable", "frozen"] = Field(
        description="open: written again by the next run; correctable: closed, re-closed as a new version if its "
                    "numbers change; frozen: closed beyond the correction window, not corrected automatically")
    close_version: int | None


class ImpactDay(BaseModel):
    day: dt.date
    marts: list[MartDay]


class Impact(BaseModel):
    days: list[ImpactDay] | None = Field(description="null: the batch's window is not a time span (a snapshot)")
    rows: int
    lineage_known: bool = Field(description="false: dbt has not recorded this source's lineage yet -- the metrics "
                                            "are unknown, not none")
    raw_table: str | None
    core_tables: list[str]
    metrics: list[MetricRef]
    mart_tables: list[str]
    correction_days: int


class BatchDetail(Batch):
    impact: Impact


class BatchRow(BaseModel):
    row_no: int
    ingested_at: dt.datetime
    fields: dict[str, Any] = Field(description="The fields the field visibility matrix shows the admin role")
    hidden: list[str] = Field(description="Names of the fields not shown")


class BatchRows(BaseModel):
    run_id: str
    batch_seq: int
    total: int
    offset: int
    limit: int
    visible_fields: list[str]
    hidden_fields: list[str]
    rows: list[BatchRow]


class DecisionResponse(BaseModel):
    run_id: str
    batch_seq: int
    state: Literal["released", "discarded"]


class Item(BaseModel):
    item_id: int
    source_id: str
    src_column: str
    src_value: str | None
    impacted_rows: int = Field(description="Rows affected when the item was first raised")
    status: Literal["open", "asked", "answered", "closed"]
    raised_at: dt.datetime
    closed_at: dt.datetime | None
    last_changed_at: dt.datetime | None
    next: list[str] = Field(description="The statuses it may move to")
    lineage_known: bool
    metrics: list[str] = Field(description="Metrics fed by the item's source (the source's, not this value's)")


class ItemsResponse(BaseModel):
    closed: bool
    items: list[Item]


class ItemChange(BaseModel):
    changed_at: dt.datetime
    old_status: str
    new_status: str
    changed_by: str
    reason: str
    client_kind: str | None


class ItemDetail(Item):
    history: list[ItemChange]


class ItemStatusResponse(BaseModel):
    item_id: int
    status: str


# ---- M-10
Dimension = Literal[tuple(admin_reference.DIMENSIONS)]   # type: ignore[valid-type]


class LabelShown(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str
    state: Literal["confirmed", "pending_reconfirm"]


class LabelInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=admin_reference.LABEL_MAX, description="The name in this language")
    expected: LabelShown | None = Field(description="The translation the console showed (null: none); refused (409) "
                                                    "if the database holds another -- also when one was confirmed "
                                                    "meanwhile where the page showed none")


class LabelBody(Reasoned):
    source_text: str = Field(max_length=1000, description="The source's name the console showed; refused (409) if "
                                                          "the source has renamed the member since")
    labels: dict[Literal["ar", "en"], LabelInput] = Field(
        min_length=1, max_length=2, description="One or both languages, saved in one transaction: both or neither")


class Label(BaseModel):
    text: str
    source_text_at_confirm: str = Field(description="The source's name when this was confirmed (DD-56)")
    state: Literal["confirmed", "pending_reconfirm"]
    confirmed_at: dt.datetime
    flagged_at: dt.datetime | None = Field(description="When a source rename set it pending_reconfirm")


class LabelEntry(BaseModel):
    dimension: str
    key: str
    site_code: str
    source_text: str | None = Field(description="The source's name now (the member's current version)")
    status: Literal["pending", "missing", "confirmed"] = Field(
        description="pending: renamed at the source since a translation was confirmed -- reports show the source "
                    "text until it is confirmed again; missing: a language has no translation; confirmed: both have")
    flagged_at: dt.datetime | None
    labels: dict[str, Label | None]


class LabelsResponse(BaseModel):
    view: Literal["todo", "confirmed"]
    entries: list[LabelEntry]


class RefChange(BaseModel):
    changed_at: dt.datetime
    target_table: str
    field_name: str
    old_value: str | None
    new_value: str | None
    changed_by: str
    reason: str | None
    client_kind: str | None


class LabelDetail(LabelEntry):
    history: list[RefChange]


class LabelResponse(BaseModel):
    dimension: str
    key: str
    langs: list[str]
    state: str


class Mark(BaseModel):
    override_id: int
    role_code: str
    valid_from: dt.datetime = Field(description="When it took (or takes) effect")
    valid_to: dt.datetime | None = Field(description="null: open")
    requested_from: dt.datetime | None = Field(description="The start asked for, when it was before the agent's "
                                                           "latest version and so could not apply")
    changed_by: str
    cleared_by: str | None
    reason: str
    recorded_at: dt.datetime
    cancelled_at: dt.datetime | None = Field(description="Cancelled before it started: it made no version")
    cancelled_by: str | None


class AgentRow(BaseModel):
    agent_no: str
    source_name: str | None
    role_code: str = Field(description="In the agent's current version")
    team_code: str | None
    version_from: dt.datetime = Field(description="Start of the current version")
    site_code: str
    catch_up_from: dt.datetime = Field(description="The earliest time a mark can take effect: one second after the "
                                                   "agent's latest version (versions written are not rewritten)")
    marks: list[Mark] = Field(description="Open or coming marks, not cancelled (the list); every mark (one agent)")


class AgentsResponse(BaseModel):
    agents: list[AgentRow]


class AgentVersion(BaseModel):
    valid_from: dt.datetime
    valid_to: dt.datetime | None
    role_code: str
    source_name: str | None
    team_code: str | None


class AgentDetail(AgentRow):
    versions: list[AgentVersion]
    history: list[RefChange]


class MarkBody(Reasoned):
    role: Literal["supervisor"] = Field("supervisor", description="An agent without a mark is a call_taker (AS-36)")
    valid_from: AwareDatetime = Field(description="The start asked for")
    valid_to: AwareDatetime | None = Field(None, description="The end, if known (null: open)")
    expected_effective_from: AwareDatetime = Field(
        description="When the console said it takes effect: the later of valid_from and catch_up_from; refused "
                    "(409) if that is another time now")


class MarkResponse(BaseModel):
    agent_no: str
    override_id: int
    effective_from: dt.datetime
    requested_from: dt.datetime | None
    valid_to: dt.datetime | None


class EndMarkBody(Reasoned):
    valid_to: AwareDatetime | None = Field(None, description="The end (null: now); not before the start or the "
                                                             "agent's catch-up point")


class CancelMarkResponse(BaseModel):
    agent_no: str
    override_id: int
    cancelled_at: dt.datetime


class EndMarkResponse(BaseModel):
    agent_no: str
    override_id: int
    valid_to: dt.datetime


class ErrorBody(BaseModel):
    error: Literal[tuple(sorted({e.code for e in ADMIN_ALL} | {"internal_error"}))]   # type: ignore[valid-type]
    message: str
    detail: dict[str, Any] | None = None


ERROR_RESPONSES = {s: {"model": ErrorBody} for s in sorted({e.status for e in ADMIN_ALL} | {500})}


# ---------------------------------------------------------------- the application
def _access_row(conn, identity: Identity, role: str, object_ref: str, started: float, digest: str | None,
                row_count: int | None, fields: list[str] | None = None) -> None:
    """fields: the raw field names a quarantine page returned (DD-35 item three: names, never values)."""
    now = dt.datetime.now(ZoneInfo(REPORT_TIMEZONE))
    conn.execute(
        """insert into audit.access_log (date_key, user_principal, user_display, role_code, action, object_ref,
                                         row_count, duration_ms, client_kind, request_digest, client_address,
                                         sensitive_fields)
           values (%s, %s, %s, %s, 'admin', %s, %s, %s, %s, %s, %s, %s)""",
        (now.year * 10000 + now.month * 100 + now.day, identity.subject, identity.display, role, object_ref,
         row_count, int((time.monotonic() - started) * 1000), audit.CLIENT_KINDS.get(identity.client or "", "api"),
         digest, audit.CLIENT_ADDRESS.get(), fields))


def _digest(body: BaseModel | None) -> str | None:
    """A request's digest for the audit: what was asked, without keeping it -- the reason text may name people."""
    if body is None:
        return None
    return hashlib.sha256(json.dumps(body.model_dump(), sort_keys=True, default=str).encode()).hexdigest()


def create_app(settings: AdminSettings | None = None, verifier: TokenVerifier | None = None,
               connect: Callable | None = None, prometheus_url: str | None = None) -> FastAPI:
    """settings=None builds the application for generating the OpenAPI only; tests pass their own connection."""
    app = FastAPI(title="OSS911 BI administration API", version=__version__,
                  description="The administration consoles' access to the database (LD-06). For the admin role "
                              "only; every request, reads included, is audited; every change needs a reason.")

    @app.middleware("http")
    async def remember_client(request: Request, call_next):
        token = audit.CLIENT_ADDRESS.set(audit.client_address(request.client.host if request.client else None,
                                                                request.headers.get("x-forwarded-for")))
        try:
            return await call_next(request)
        finally:
            audit.CLIENT_ADDRESS.reset(token)

    if settings is not None:
        verifier = verifier or TokenVerifier.from_jwks(settings.oidc_issuer, settings.oidc_audience, settings.jwks_url)
        connect = connect or (lambda: psycopg.connect(settings.dsn, user=settings.db_user,
                                                      password=settings.db_password, prepare_threshold=None,
                                                      application_name="oss911-admin-svc", connect_timeout=5))
        prometheus_url = prometheus_url or settings.prometheus_url

    def refuse(identity: Identity, principal: Principal | None, started: float, error: ApiError, object_ref: str,
               digest: str | None) -> JSONResponse:
        """Audit a refusal of a confirmed identity in its own transaction, then answer it."""
        try:
            with connect() as conn:
                _access_row(conn, identity, principal.role if principal else "none", object_ref, started, digest, None)
                conn.commit()
        except Exception:   # noqa: BLE001
            log.exception("audit write failed")
            error = AuditUnavailable("the access could not be audited, so nothing is returned")
        return JSONResponse(status_code=error.status, content=error.body())

    def handle(authorization: str | None, object_ref: str, work: Callable, body: BaseModel | None = None,
               count: Callable[[dict], int | None] = lambda r: None,
               fields: Callable[[dict], list[str] | None] = lambda r: None):
        started = time.monotonic()
        digest = _digest(body)
        try:
            identity = verifier.identify(authorization)
        except ApiError as exc:
            log.warning("unauthenticated request refused: %s", exc.message)
            return JSONResponse(status_code=exc.status, content=exc.body())
        principal = None
        try:
            principal = identity.principal()
            if principal.role != ADMIN_ROLE:
                raise AdminOnly(f"the administration consoles are for the {ADMIN_ROLE} role, not {principal.role}")
        except ApiError as exc:
            return refuse(identity, principal, started, exc, object_ref, digest)
        actor = admin_sources.Actor(subject=identity.subject, display=identity.display,
                                    client_kind=audit.CLIENT_KINDS.get(identity.client or "", "api"),
                                    client_address=audit.CLIENT_ADDRESS.get())
        try:
            with connect() as conn:
                result = work(conn, actor)
                try:
                    _access_row(conn, identity, principal.role, object_ref, started, digest, count(result),
                                fields(result))
                except Exception:   # noqa: BLE001 -- the change goes with its trace or not at all
                    log.exception("audit write failed")
                    conn.rollback()
                    raise AuditUnavailable("the access could not be audited, so nothing was changed or returned")
                conn.commit()
            return result
        except ApiError as exc:
            if isinstance(exc, AuditUnavailable):
                return JSONResponse(status_code=exc.status, content=exc.body())
            return refuse(identity, principal, started, exc, object_ref, digest)
        except Exception:   # noqa: BLE001 -- logged with its traceback, answered without internals
            log.exception("request failed")
            error = ApiError("internal error")
            error.status, error.code = 500, "internal_error"
            return refuse(identity, principal, started, error, object_ref, digest)

    @app.exception_handler(RequestValidationError)
    async def _invalid(request: Request, exc: RequestValidationError):
        started = time.monotonic()
        problems = [{"field": ".".join(str(p) for p in e.get("loc", [])), "problem": e.get("msg")} for e in exc.errors()]
        error = RequestInvalid("the request is malformed", problems=problems)
        try:
            identity = verifier.identify(request.headers.get("authorization"))
        except ApiError as auth_error:
            return JSONResponse(status_code=auth_error.status, content=auth_error.body())
        try:
            principal = identity.principal()
        except ApiError:
            principal = None
        return await run_in_threadpool(refuse, identity, principal, started, error, request.url.path, None)

    @app.get("/v1/admin/status", response_model=StatusResponse, responses=ERROR_RESPONSES, tags=["status"])
    def status(authorization: str | None = Header(None)):
        return handle(authorization, "/v1/admin/status",
                      lambda conn, actor: admin_sources.status(conn, prometheus_url),
                      count=lambda r: len(r["sources"]))

    @app.get("/v1/admin/sources", response_model=SourcesResponse, responses=ERROR_RESPONSES, tags=["M-01"])
    def source_list(authorization: str | None = Header(None)):
        return handle(authorization, "/v1/admin/sources",
                      lambda conn, actor: {"sources": admin_sources.sources(conn)},
                      count=lambda r: len(r["sources"]))

    @app.get("/v1/admin/sources/{source_id}", response_model=SourceDetail, responses=ERROR_RESPONSES, tags=["M-01"])
    def source_detail(source_id: str = SOURCE_ID, authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/sources/{source_id}",
                      lambda conn, actor: admin_sources.source_detail(conn, source_id),
                      count=lambda r: len(r["runs"]))

    @app.post("/v1/admin/sources/{source_id}/enabled", response_model=EnabledResponse, responses=ERROR_RESPONSES,
              tags=["M-01"])
    def set_enabled(body: EnabledBody, source_id: str = SOURCE_ID, authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/sources/{source_id}/enabled",
                      lambda conn, actor: admin_sources.set_enabled(conn, actor, source_id, body.enabled,
                                                                    body.expected, body.reason), body)

    @app.post("/v1/admin/sources/{source_id}/params/{name}", response_model=ParamResponse, responses=ERROR_RESPONSES,
              tags=["M-01"])
    def set_param(body: ParamBody, source_id: str = SOURCE_ID,
                  name: str = Path(pattern=r"^[a-z][a-z0-9_]{0,62}$"), authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/sources/{source_id}/params/{name}",
                      lambda conn, actor: admin_sources.set_param(conn, actor, source_id, name, body.value,
                                                                  body.expected, body.reason), body)

    # ------------------------------------------------------------ M-03 data quality
    @app.get("/v1/admin/quarantine", response_model=QuarantineResponse, responses=ERROR_RESPONSES, tags=["M-03"])
    def quarantine_list(state: Literal["pending", "handled"] = Query("pending"), source_id: str | None = SOURCE_FILTER,
                        authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/quarantine?state={state}" + (f"&source_id={source_id}" if source_id else ""),
                      lambda conn, actor: {"state": state,
                                           "batches": admin_quality.quarantine(conn, state, source_id)},
                      count=lambda r: len(r["batches"]))

    @app.get("/v1/admin/quarantine/{run_id}/{batch_seq}", response_model=BatchDetail, responses=ERROR_RESPONSES,
             tags=["M-03"])
    def quarantine_batch(run_id: str = RUN_ID, batch_seq: int = BATCH_SEQ, authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/quarantine/{run_id}/{batch_seq}",
                      lambda conn, actor: admin_quality.quarantine_batch(conn, run_id, batch_seq))

    @app.get("/v1/admin/quarantine/{run_id}/{batch_seq}/rows", response_model=BatchRows, responses=ERROR_RESPONSES,
             tags=["M-03"])
    def quarantine_rows(run_id: str = RUN_ID, batch_seq: int = BATCH_SEQ,
                        offset: int = Query(0, ge=0, le=2_000_000_000),
                        limit: int = Query(100, ge=1, le=admin_quality.ROWS_MAX),
                        authorization: str | None = Header(None)):
        # Viewing the rows is the access LD-06 2.5 names: its audit row says which fields were shown, and how many rows
        return handle(authorization, f"/v1/admin/quarantine/{run_id}/{batch_seq}/rows?offset={offset}&limit={limit}",
                      lambda conn, actor: admin_quality.quarantine_rows(conn, run_id, batch_seq, offset, limit),
                      count=lambda r: len(r["rows"]), fields=lambda r: r["visible_fields"])

    @app.post("/v1/admin/quarantine/{run_id}/{batch_seq}/release", response_model=DecisionResponse,
              responses=ERROR_RESPONSES, tags=["M-03"])
    def quarantine_release(body: ReleaseBody, run_id: str = RUN_ID, batch_seq: int = BATCH_SEQ,
                           authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/quarantine/{run_id}/{batch_seq}/release",
                      lambda conn, actor: admin_quality.release(conn, actor, run_id, batch_seq, body.basis,
                                                                body.reason), body)

    @app.post("/v1/admin/quarantine/{run_id}/{batch_seq}/discard", response_model=DecisionResponse,
              responses=ERROR_RESPONSES, tags=["M-03"])
    def quarantine_discard(body: DiscardBody, run_id: str = RUN_ID, batch_seq: int = BATCH_SEQ,
                           authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/quarantine/{run_id}/{batch_seq}/discard",
                      lambda conn, actor: admin_quality.discard(conn, actor, run_id, batch_seq, body.reason), body)

    @app.get("/v1/admin/clarifications", response_model=ItemsResponse, responses=ERROR_RESPONSES, tags=["M-03"])
    def clarification_list(closed: bool = Query(False), source_id: str | None = SOURCE_FILTER,
                           authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/clarifications?closed={str(closed).lower()}"
                      + (f"&source_id={source_id}" if source_id else ""),
                      lambda conn, actor: {"closed": closed,
                                           "items": admin_quality.clarifications(conn, closed, source_id)},
                      count=lambda r: len(r["items"]))

    @app.get("/v1/admin/clarifications/{item_id}", response_model=ItemDetail, responses=ERROR_RESPONSES,
             tags=["M-03"])
    def clarification_detail(item_id: int = ITEM_ID, authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/clarifications/{item_id}",
                      lambda conn, actor: admin_quality.clarification(conn, item_id))

    @app.post("/v1/admin/clarifications/{item_id}/status", response_model=ItemStatusResponse,
              responses=ERROR_RESPONSES, tags=["M-03"])
    def clarification_status(body: ClarificationBody, item_id: int = ITEM_ID, authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/clarifications/{item_id}/status",
                      lambda conn, actor: admin_quality.set_clarification(conn, actor, item_id, body.status,
                                                                          body.expected, body.reason), body)

    # ------------------------------------------------------------ M-10 reference data
    @app.get("/v1/admin/labels", response_model=LabelsResponse, responses=ERROR_RESPONSES, tags=["M-10"])
    def label_list(view: Literal["todo", "confirmed"] = Query("todo"), dimension: Dimension | None = Query(None),
                   authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/labels?view={view}" + (f"&dimension={dimension}" if dimension else ""),
                      lambda conn, actor: {"view": view, "entries": admin_reference.labels(conn, view, dimension)},
                      count=lambda r: len(r["entries"]))

    @app.get("/v1/admin/labels/{dimension}/{key}", response_model=LabelDetail, responses=ERROR_RESPONSES,
             tags=["M-10"])
    def label_detail(dimension: Dimension = DIMENSION, key: str = MEMBER_KEY, authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/labels/{dimension}/{key}",
                      lambda conn, actor: admin_reference.label(conn, dimension, key))

    @app.post("/v1/admin/labels/{dimension}/{key}", response_model=LabelResponse, responses=ERROR_RESPONSES,
              tags=["M-10"])
    def label_set(body: LabelBody, dimension: Dimension = DIMENSION, key: str = MEMBER_KEY,
                  authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/labels/{dimension}/{key}",
                      lambda conn, actor: admin_reference.set_labels(
                          conn, actor, dimension, key, body.source_text,
                          {lang: v.model_dump() for lang, v in body.labels.items()}, body.reason), body)

    @app.get("/v1/admin/agents", response_model=AgentsResponse, responses=ERROR_RESPONSES, tags=["M-10"])
    def agent_list(authorization: str | None = Header(None)):
        return handle(authorization, "/v1/admin/agents",
                      lambda conn, actor: {"agents": admin_reference.agents(conn)}, count=lambda r: len(r["agents"]))

    @app.get("/v1/admin/agents/{agent_no}", response_model=AgentDetail, responses=ERROR_RESPONSES, tags=["M-10"])
    def agent_detail(agent_no: str = AGENT_NO, authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/agents/{agent_no}",
                      lambda conn, actor: admin_reference.agent(conn, agent_no))

    @app.post("/v1/admin/agents/{agent_no}/marks", response_model=MarkResponse, responses=ERROR_RESPONSES,
              tags=["M-10"])
    def mark_add(body: MarkBody, agent_no: str = AGENT_NO, authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/agents/{agent_no}/marks",
                      lambda conn, actor: admin_reference.add_mark(conn, actor, agent_no, body.valid_from,
                                                                   body.valid_to, body.expected_effective_from,
                                                                   body.reason), body)

    @app.post("/v1/admin/agents/{agent_no}/marks/{override_id}/end", response_model=EndMarkResponse,
              responses=ERROR_RESPONSES, tags=["M-10"])
    def mark_end(body: EndMarkBody, agent_no: str = AGENT_NO, override_id: int = OVERRIDE_ID,
                 authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/agents/{agent_no}/marks/{override_id}/end",
                      lambda conn, actor: admin_reference.end_mark(conn, actor, agent_no, override_id, body.valid_to,
                                                                   body.reason), body)

    @app.post("/v1/admin/agents/{agent_no}/marks/{override_id}/cancel", response_model=CancelMarkResponse,
              responses=ERROR_RESPONSES, tags=["M-10"])
    def mark_cancel(body: Reasoned, agent_no: str = AGENT_NO, override_id: int = OVERRIDE_ID,
                    authorization: str | None = Header(None)):
        return handle(authorization, f"/v1/admin/agents/{agent_no}/marks/{override_id}/cancel",
                      lambda conn, actor: admin_reference.cancel_mark(conn, actor, agent_no, override_id, body.reason),
                      body)

    return app


def serve() -> FastAPI:
    """The factory systemd runs (uvicorn --factory)."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    return create_app(AdminSettings.load())
