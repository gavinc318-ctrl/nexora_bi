"""The query API (DD-99 · LD-04 3.5 · DD-102): six endpoints under /v1.

    POST /v1/query                          metrics by dimensions over a date range
    GET  /v1/metrics                        the metric dictionary: the metrics my role may read, their versions
    GET  /v1/dimensions/{dimension}/members the members of a dimension of a metric's table, in my scope
    GET  /v1/me                             what the service made of my token: role, department, agent, the tables I may read
    GET  /v1/reports                        the reports and dashboards my role sees (reports.py)
    GET  /v1/reports/{id}                   one definition: what to query and how to lay it out

Every request: verify the token (who) -> settle the one business role -> open the analytic connection: one short
REPEATABLE READ READ ONLY transaction -> read the registry and the read rules -> resolve the permission context once
-> do the work, the result kept in memory -> write audit.access_log over the audit connection and commit -> only
then respond.

One snapshot for the whole read (DD-99 note 2026-11-17, review item one): the hourly provisional publication deletes
and rewrites the close_version 0 rows, so statements each reading their own snapshot could choose a publication and
then find its rows gone -- "published" and empty. The catalog, the permission context, the choice of publications,
the rows and the meta fields are all read in the one transaction. The audit is written apart and committed.

Audited: every request whose token verified, refusals included -- no business role or several (role_code none), a
malformed request (its values are not recorded). A token that does not verify is only logged (review item four).

Run by systemd as: uvicorn --factory oss911_svc.app:serve (settings from /etc/oss911, config.py).
"""

from __future__ import annotations

import datetime as dt
import logging
import time
from typing import Any, Callable, Literal, Union
from zoneinfo import ZoneInfo

import psycopg
from fastapi import FastAPI, Header, Path, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from . import __version__, audit, reports
from .auth import Identity, Principal, TokenVerifier
from .cache_key import cache_key
from .catalog import Catalog
from .config import REPORT_TIMEZONE, Settings
from .context import PermissionContext
from .errors import ALL as ALL_ERRORS
from .errors import ApiError, AuditUnavailable, RequestInvalid
from .query import MetricRef, QueryRequest, run_members, run_query

log = logging.getLogger("oss911_svc")


# ---------------------------------------------------------------- request and response models (the OpenAPI)
class MetricSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: str = Field(examples=["M-C04"])
    metric_version: int | None = Field(None, description="Omitted: each day uses the version in effect that day")


class DateRange(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    from_: dt.date = Field(alias="from", description="First day, inclusive (Asia/Riyadh calendar day)")
    to: dt.date = Field(description="Day after the last, exclusive")


class QueryBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    metrics: list[Union[str, MetricSpec]] = Field(min_length=1, description='"M-C04" or {"code", "metric_version"}; '
                                                  "all from the same mart table")
    dimensions: list[str] = Field(default_factory=list, description='Output dimensions; "date" groups by granularity')
    filters: dict[str, list[str]] = Field(default_factory=dict, description="Dimension -> members to keep")
    range: DateRange
    granularity: Literal["day", "week", "month", "quarter", "year"] = "day"
    data_version: Union[Literal["latest", "as_closed"], int] = Field(
        "latest", description="latest: newest version per day, provisional included; as_closed: close_version 1 "
                              "only; a number: that close_version")
    locale: Literal["ar", "en"] = "en"


class DayState(BaseModel):
    date: dt.date
    status: Literal["published", "not_built", "not_closed", "version_not_found"]
    close_version: int | None = None
    publication_seq: int | None = None


class MetricVersionSpan(BaseModel):
    metric_version: int
    from_: dt.date = Field(alias="from")
    to: dt.date


class QueryMetricMeta(BaseModel):
    code: str
    name: str
    aggregation: str
    depends_unverified: bool
    versions: list[MetricVersionSpan]


class Availability(BaseModel):
    metric: str
    year: int
    state: str
    limiting_column: str | None


class QueryMeta(BaseModel):
    table: str
    data_version: Union[str, int]
    metrics: list[QueryMetricMeta]
    publication_seq: int | None = Field(description="Highest publication read; changes when a correction is published")
    data_as_of: dt.datetime | None
    days: list[DayState]
    unclosed_dates: list[dt.date]
    in_progress_calls: int | None = Field(description="Calls not complete yet, on the provisional days read, in my scope")
    has_unlinked: bool | None = Field(description="Rows under an 'unlinked' agent or queue were read (DD-95)")
    empty_reason: Literal["no_data", "out_of_availability"] | None
    availability: list[Availability]
    row_scope: str
    cache_key: str = Field(description="The key a result cache would use: request, data and permission context "
                                       "(LD-04 3.3); no cache in the first version")


class QueryResponse(BaseModel):
    rows: list[dict[str, Any]] = Field(description="One per output row: the dimensions, then each metric's value; "
                                                   "metric_versions when the range crosses a new definition")
    meta: QueryMeta


class MetricVersionInfo(BaseModel):
    metric_version: int
    effective_from: dt.date | None = Field(description="None: from the beginning")
    implemented: bool
    mart_table: str | None


class MetricInfo(BaseModel):
    code: str
    name: str
    name_ar_state: str
    aggregation: str
    unit: str | None = Field(description="count · seconds · ratio · score · code")
    depends_unverified: bool
    dimensions: list[str]
    versions: list[MetricVersionInfo]


class MetricsResponse(BaseModel):
    metrics: list[MetricInfo]


class MembersResponse(BaseModel):
    members: list[dict[str, Any]]
    meta: dict[str, Any]


class TableAccess(BaseModel):
    """A table my role may read (only those are listed)."""
    table: str
    row_filter: str
    row_scope: str | None = Field(description="None: the filter cannot be applied for me (see problems)")
    visible_sensitive_fields: list[str]


class MeResponse(BaseModel):
    user: str = Field(description="The user name, for display")
    subject: str = Field(description="The token's sub: who the service and the audit take you to be")
    role: str
    agent_no: str | None
    department: str | None
    problems: list[str]
    tables: list[TableAccess]


class ReportSummary(BaseModel):
    id: str = Field(examples=["R-01"])
    kind: Literal["report", "dashboard"]
    domain: str = Field(description="calls · incidents · resources · performance · operations")
    title: str
    title_ar_state: Literal["draft", "confirmed"]


class ReportsResponse(BaseModel):
    reports: list[ReportSummary]


class ReportMetric(BaseModel):
    name: str
    name_ar_state: str
    aggregation: str
    depends_unverified: bool
    metric_version: int = Field(description="The latest version; a query without a version uses each day's own")
    unit: str | None = Field(description="count · seconds · ratio · score · code: decides how the number is shown")
    params: dict[str, Any] = Field(description="Parameters; those starting with target_ are goals (a chart's target)")
    params_pending: list[str] = Field(description="Parameters whose value is provisional, awaiting confirmation")


class ReportDefinitionResponse(BaseModel):
    id: str
    kind: Literal["report", "dashboard"]
    domain: str
    title: str
    title_ar_state: Literal["draft", "confirmed"]
    defaults: dict[str, Any] = Field(description="range (today · yesterday · last_7_days · last_30_days), data_version")
    refresh: dict[str, Any] = Field(description='{"mode": "on_open"} or {"mode": "interval", "seconds": n}')
    print: dict[str, Any]
    source_note: str | None
    filters: list[str] = Field(description="Dimensions my role may filter on")
    queries: dict[str, dict[str, Any]] = Field(description="Name -> {metrics, dimensions, granularity}: one "
                                                           "POST /v1/query each")
    views: list[dict[str, Any]] = Field(description="Tables and charts in order (reports/README.md)")
    formats: dict[str, dict[str, int]] = Field(description="Metric code -> {decimals}: display options only; the "
                                                           "unit decides integer, duration or percent")
    metrics: dict[str, ReportMetric]


class ErrorBody(BaseModel):
    error: Literal[tuple(sorted({e.code for e in ALL_ERRORS} | {"internal_error"}))]   # type: ignore[valid-type]
    message: str
    detail: dict[str, Any] | None = None


ERROR_RESPONSES = {s: {"model": ErrorBody} for s in sorted({e.status for e in ALL_ERRORS} | {500})}


# ---------------------------------------------------------------- the application
def create_app(settings: Settings | None = None, verifier: TokenVerifier | None = None,
               connect_analytic: Callable | None = None, connect_audit: Callable | None = None) -> FastAPI:
    """settings=None builds the application for generating the OpenAPI only; tests pass their own connections."""
    app = FastAPI(title="OSS911 BI query API", version=__version__,
                  description="Metrics by dimensions over the published mart tables (DD-99 · LD-04 3.5). "
                              "Every response or refusal is audited; refusals carry their own error code.")

    @app.middleware("http")
    async def remember_client(request: Request, call_next):
        """Where the request came from, for its audit row (audit.client_address: one trusted hop, the local front end)"""
        token = audit.CLIENT_ADDRESS.set(audit.client_address(request.client.host if request.client else None,
                                                                request.headers.get("x-forwarded-for")))
        try:
            return await call_next(request)
        finally:
            audit.CLIENT_ADDRESS.reset(token)

    if settings is not None:
        verifier = verifier or TokenVerifier.from_jwks(settings.oidc_issuer, settings.oidc_audience, settings.jwks_url)

        def _connect(dsn):
            return lambda: psycopg.connect(dsn, user=settings.db_user, password=settings.db_password,
                                           prepare_threshold=None,    # pgBouncer transaction pool (DD-67)
                                           application_name="oss911-svc", connect_timeout=5)
        connect_analytic = connect_analytic or _connect(settings.analytic_dsn)
        connect_audit = connect_audit or _connect(settings.audit_dsn)

    def identify(authorization: str | None) -> tuple[Identity | None, ApiError | None]:
        try:
            return verifier.identify(authorization), None
        except ApiError as exc:
            log.warning("unauthenticated request refused: %s", exc.message)
            return None, exc

    def audited(identity: Identity, principal: Principal | None, started: float, error: ApiError | None,
                result: dict | None, object_ref: str | None, metric_codes: list[str] | None, digest: str | None,
                ctx: PermissionContext | None = None) -> JSONResponse | dict:
        """Write the audit row, then answer: the result, or the refusal. Nothing goes out unaudited."""
        rec = audit.AccessRecord(
            subject=identity.subject, display=identity.display, role=principal.role if principal else "none",
            department=ctx.department if ctx else None,
            object_ref=(result or {}).get("_table") or object_ref,
            metric_codes=(result or {}).get("_codes") or metric_codes,
            sensitive_fields=(result or {}).get("_sensitive") or None,
            row_count=(result["_row_count"] if "_row_count" in result else
                       len(result.get("rows", result.get("members", result.get("metrics", []))))) if result else None,
            duration_ms=int((time.monotonic() - started) * 1000), client=identity.client, request_digest=digest,
            client_address=audit.CLIENT_ADDRESS.get())
        try:
            audit.write(connect_audit, rec)
        except Exception:   # noqa: BLE001
            log.exception("audit write failed")
            error, result = AuditUnavailable("the access could not be audited, so nothing is returned"), None
        if error is not None:
            return JSONResponse(status_code=error.status, content=error.body())
        return {k: v for k, v in result.items() if not k.startswith("_")}

    def handle(authorization: str | None, work: Callable, object_ref: str | None,
               metric_codes: list[str] | None, digest: str | None):
        started = time.monotonic()
        identity, error = identify(authorization)
        if identity is None:
            return JSONResponse(status_code=error.status, content=error.body())
        principal: Principal | None = None
        ctx: PermissionContext | None = None
        result = None
        try:
            principal = identity.principal()
            with connect_analytic() as conn:
                # One snapshot for everything read below; the transaction begins with the first statement
                conn.isolation_level = psycopg.IsolationLevel.REPEATABLE_READ
                conn.read_only = True
                catalog = Catalog.load(conn)
                ctx = PermissionContext.resolve(conn, principal)
                result = work(conn, catalog, ctx)
                conn.rollback()
        except ApiError as exc:
            error = exc
        except Exception:   # noqa: BLE001 -- logged with its traceback, answered without internals
            log.exception("request failed")
            error = ApiError("internal error")
            error.status, error.code = 500, "internal_error"
        return audited(identity, principal, started, error, result if error is None else None, object_ref,
                       metric_codes, digest, ctx)

    @app.exception_handler(RequestValidationError)
    async def _invalid(request: Request, exc: RequestValidationError):
        """A malformed request never reaches a route, so it is audited here -- when its token verifies. The
        problems name the fields, never the values sent."""
        started = time.monotonic()
        problems = [{"field": ".".join(str(p) for p in e.get("loc", [])), "problem": e.get("msg")} for e in exc.errors()]
        error = RequestInvalid("the request is malformed", problems=problems)
        identity, auth_error = identify(request.headers.get("authorization"))
        if identity is None:
            return JSONResponse(status_code=auth_error.status, content=auth_error.body())
        try:
            principal = identity.principal()
        except ApiError:
            principal = None
        return await run_in_threadpool(audited, identity, principal, started, error, None, request.url.path,
                                       None, None)

    @app.post("/v1/query", response_model=QueryResponse, responses=ERROR_RESPONSES, tags=["query"])
    def query(body: QueryBody, authorization: str | None = Header(None)):
        req = QueryRequest(
            metrics=[MetricRef(m) if isinstance(m, str) else MetricRef(m.code, m.metric_version) for m in body.metrics],
            range_from=body.range.from_, range_to=body.range.to, dimensions=body.dimensions, filters=body.filters,
            granularity=body.granularity, data_version=body.data_version, locale=body.locale)

        def work(conn, catalog, ctx):
            out = run_query(conn, catalog, ctx, req)
            rule = catalog.rules[out["_table"]]
            out["meta"]["cache_key"] = cache_key(
                request_digest=req.digest(),
                metric_versions={m["code"]: [v["metric_version"] for v in m["versions"]] for m in out["meta"]["metrics"]},
                publication_seq=out["meta"]["publication_seq"], role=ctx.role,
                visible_sensitive=ctx.visible_sensitive(rule), row_scope=ctx.scope(rule))
            return out
        return handle(authorization, work, "/v1/query", [m.code for m in req.metrics], req.digest())

    @app.get("/v1/metrics", response_model=MetricsResponse, responses=ERROR_RESPONSES, tags=["dictionary"])
    def metrics(locale: Literal["ar", "en"] = "en", authorization: str | None = Header(None)):
        def work(conn, catalog, ctx):
            # Only what my role may read (LD-05 2.2): a metric that is not implemented, or whose table my role cannot
            # read, is not listed at all -- listing it greyed out tells a call-taker what exists beyond their reach.
            # The whole registry is metrics/metrics.yaml and LD-03, not this page.
            items = []
            for code, versions in sorted(catalog.metrics.items()):
                latest = versions[-1]
                rule = catalog.readable_rule(code, ctx.role)
                if rule is None:
                    continue
                items.append({
                    "code": code, "name": latest.name(locale), "name_ar_state": latest.name_ar_state,
                    "aggregation": latest.aggregation, "unit": latest.unit,
                    "depends_unverified": latest.depends_unverified,
                    "dimensions": sorted(rule.dimensions),
                    "versions": [{"metric_version": v.version,
                                  "effective_from": None if v.effective_from == dt.date.min else v.effective_from,
                                  "implemented": v.implemented, "mart_table": v.mart_table} for v in versions]})
            return {"metrics": items}
        return handle(authorization, work, "/v1/metrics", None, None)

    @app.get("/v1/dimensions/{dimension}/members", response_model=MembersResponse, responses=ERROR_RESPONSES,
             tags=["dictionary"])
    def members(dimension: str = Path(description="A dimension of the metric's table"),
                metric: str = Query(description="The metric whose table the members come from"),
                from_: dt.date | None = Query(None, alias="from", description="Default: 31 days before to"),
                to: dt.date | None = Query(None, description="Exclusive; default: tomorrow (Asia/Riyadh)"),
                attributes: list[str] = Query(default_factory=list, description="Attributes to return with each member"),
                authorization: str | None = Header(None)):
        end = to or (dt.datetime.now(ZoneInfo(REPORT_TIMEZONE)).date() + dt.timedelta(days=1))
        start = from_ or (end - dt.timedelta(days=31))

        def work(conn, catalog, ctx):
            if end <= start:
                raise RequestInvalid("to must be after from")
            return run_members(conn, catalog, ctx, metric, dimension, attributes, start, end)
        return handle(authorization, work, f"/v1/dimensions/{dimension}/members", [metric], None)

    @app.get("/v1/me", response_model=MeResponse, responses=ERROR_RESPONSES, tags=["dictionary"])
    def me(authorization: str | None = Header(None)):
        def work(conn, catalog, ctx):
            # What I can see, never what I cannot: tables my role may not read are not listed (Gavin 2026-12-01;
            # no interface shows an ordinary user what the whole system holds)
            tables = []
            for name, rule in sorted(catalog.rules.items()):
                if ctx.role not in rule.roles:
                    continue
                try:
                    ctx.row_filter(rule)
                    scope = ctx.scope(rule)
                except ApiError:
                    scope = None
                tables.append({"table": name, "row_filter": rule.row_filter, "row_scope": scope,
                               "visible_sensitive_fields": ctx.visible_sensitive(rule)})
            return {"user": ctx.principal.display, "subject": ctx.principal.subject, "role": ctx.role,
                    "agent_no": ctx.agent_no, "department": ctx.department, "problems": ctx.problems(),
                    "tables": tables}
        return handle(authorization, work, "/v1/me", None, None)

    @app.get("/v1/reports", response_model=ReportsResponse, responses=ERROR_RESPONSES, tags=["reports"])
    def report_catalogue(locale: Literal["ar", "en"] = "en", authorization: str | None = Header(None)):
        return handle(authorization, lambda conn, catalog, ctx: reports.catalogue(catalog, ctx, locale),
                      "/v1/reports", None, None)

    @app.get("/v1/reports/{report_id}", response_model=ReportDefinitionResponse, responses=ERROR_RESPONSES,
             tags=["reports"])
    def report_definition(report_id: str = Path(max_length=16, description="R-nn or D-nn"),
                          locale: Literal["ar", "en"] = "en", authorization: str | None = Header(None)):
        return handle(authorization, lambda conn, catalog, ctx: reports.definition(catalog, ctx, report_id, locale),
                      f"/v1/reports/{report_id}", None, None)

    return app


def serve() -> FastAPI:
    """The factory systemd runs (uvicorn --factory)."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    return create_app(Settings.load())
