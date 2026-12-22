"""M-01 data sources and the run status page: what the administration API reads and writes (LD-06 3.1 · 2.4).

Reads (one transaction per request, with its audit row -- admin.py):
  sources()        one row per source: start / stop, contract version, watermark, last run and last success,
                   quarantined batches waiting (and today's), clarification items open, unmapped columns
  source_detail()  the above for one source, plus its hot-tunable parameters (contract value, override, effective),
                   its run history and its change history
  status()         the run status page, the administrator's home page (NOTES 2026-11-30 item ①): sources, alerts
                   firing in Prometheus, the latest closed day per mart table, the latest dbt result per DAG

Writes (each in one transaction with its change log row and its access row):
  set_enabled()    start / stop: meta.source_contract.enabled, the only switch (DD-84 note · LD-06 2.4)
  set_param()      a hot-tuned value in meta.source_runtime_param, or its removal (back to the contract's value)

Rules of the writes:
  - The contract row is locked FOR SHARE before anything is checked (DD-88 item seventeen, LD-06 2.4 note
    2026-10-21): deployment syncs the contract under FOR UPDATE, so a new contract cannot land between the check and
    the write. Writers of one source are serialized by a transaction-level advisory lock.
  - Hot-tuned values are checked by the ingestion program's own rules (oss911_ingest.contract.validate_overrides,
    DD-88 item fourteen: one set of rules for deployment, M-01 and the run), against the whole set of values the
    source would have afterwards, not only the one changed.
  - The request names the value the console showed (expected). If the database holds another, someone changed it in
    between: nothing is written (changed_meanwhile) -- a decision taken on a stale screen is not a decision.
  - A reason is required; who, when, what (old and new) and from where go to audit.runtime_param_change_log.

What the page decides is never computed here: whether a source is late or failing is the alert rules' judgment
(DD-100: thresholds have one authority, Prometheus's rules and the exporter). This module shows the facts from the
database and the alerts as Prometheus has them; when Prometheus cannot be read, the page says so -- it never shows
"no alerts" for "alerts unknown".
"""

from __future__ import annotations

import datetime as dt
import json
import urllib.parse
import urllib.request
from dataclasses import dataclass

import psycopg

from oss911_ingest.contract import hot_params, validate_overrides

from .errors import ChangedMeanwhile, ParamInvalid, RequestInvalid, SourceUnknown

RUN_HISTORY = 30          # runs shown in a source's history
CHANGE_HISTORY = 30       # change log rows shown
PROMETHEUS_TIMEOUT = 3    # seconds; the page must not hang on the monitoring


@dataclass(frozen=True)
class Actor:
    """Who is acting, for the change logs (LD-06 2.2): the token's subject, the user name, client kind and address."""
    subject: str
    display: str
    client_kind: str
    client_address: str | None


# ---------------------------------------------------------------------------------------------------------------
# Reads
# ---------------------------------------------------------------------------------------------------------------
SOURCES_SQL = """
    select c.source_id, c.connector, c.enabled, c.contract_version, c.synced_at,
           w.watermark_value, w.last_success_at,
           lr.started_at, lr.finished_at, lr.outcome, lr.message,
           (select max(l.started_at) from meta.run_log l where l.source_id = c.source_id and l.outcome = 'success'),
           (select count(*) from meta.quarantine_batch q join meta.ingest_batch b using (run_id, batch_seq)
             where b.source_id = c.source_id and q.state = 'pending'),
           (select count(*) from meta.quarantine_batch q join meta.ingest_batch b using (run_id, batch_seq)
             where b.source_id = c.source_id and q.quarantined_at >= date_trunc('day', now())),
           (select count(*) from meta.clarification_queue k
             where k.source_id = c.source_id and k.status in ('open', 'asked')),
           (select count(*) from meta.mapping_registry m
             where m.source_id = c.source_id and m.mapping_state = 'unknown')
      from meta.source_contract c
      left join meta.watermark_state w on w.source_id = c.source_id
      left join lateral (select started_at, finished_at, outcome, message from meta.run_log l
                          where l.source_id = c.source_id order by started_at desc limit 1) lr on true
     {where}
     order by c.source_id
"""


def _source_row(r) -> dict:
    return {"source_id": r[0], "connector": r[1], "enabled": r[2], "contract_version": r[3], "contract_synced_at": r[4],
            "watermark": r[5], "watermark_success_at": r[6],
            "last_run": None if r[7] is None else {"started_at": r[7], "finished_at": r[8], "outcome": r[9],
                                                   "message": r[10]},
            "last_success_started_at": r[11], "quarantine_pending": r[12], "quarantined_today": r[13],
            "clarification_open": r[14], "unmapped_columns": r[15]}


def sources(conn) -> list[dict]:
    return [_source_row(r) for r in conn.execute(SOURCES_SQL.format(where="")).fetchall()]


def _contract(conn, source_id: str, lock: str = "") -> tuple:
    row = conn.execute(f"select definition, contract_version, enabled from meta.source_contract "
                       f"where source_id = %s {lock}", (source_id,)).fetchone()
    if row is None:
        raise SourceUnknown(f"no source {source_id} in meta.source_contract", source_id=source_id)
    return row


def _overrides(conn, source_id: str) -> dict[str, dict]:
    return {r[0]: {"value": r[1], "updated_by": r[2], "updated_at": r[3]} for r in conn.execute(
        "select param_name, param_value, updated_by, updated_at from meta.source_runtime_param where source_id = %s",
        (source_id,)).fetchall()}


def source_detail(conn, source_id: str) -> dict:
    definition, _, _ = _contract(conn, source_id)
    row = conn.execute(SOURCES_SQL.format(where="where c.source_id = %s"), (source_id,)).fetchone()
    held = _overrides(conn, source_id)
    params = []
    for p in hot_params(definition):
        o = held.pop(p["name"], None)
        effective = max(p["default"], int(o["value"])) if o and p["raise_only"] else int(o["value"]) if o else p["default"]
        params.append({**p, "override": None if o is None else o["value"],
                       "override_by": None if o is None else o["updated_by"],
                       "override_at": None if o is None else o["updated_at"], "effective": effective})
    runs = [{"run_id": str(r[0]), "contract_version": r[1], "started_at": r[2], "finished_at": r[3],
             "watermark_from": r[4], "watermark_to": r[5], "row_count": r[6], "outcome": r[7], "message": r[8],
             "duration_seconds": None if r[3] is None else round((r[3] - r[2]).total_seconds(), 1)}
            for r in conn.execute(
                """select run_id, contract_version, started_at, finished_at, watermark_from, watermark_to,
                          row_count, outcome, message
                     from meta.run_log where source_id = %s order by started_at desc limit %s""",
                (source_id, RUN_HISTORY)).fetchall()]
    changes = [{"changed_at": r[0], "param_name": r[1], "old_value": r[2], "new_value": r[3],
                "changed_by": r[5] or r[4], "reason": r[6], "client_kind": r[7]}
               for r in conn.execute(
                   """select changed_at, param_name, old_value, new_value, changed_by, changed_by_display, reason,
                             client_kind
                        from audit.runtime_param_change_log where source_id = %s
                       order by changed_at desc, change_id desc limit %s""",
                   (source_id, CHANGE_HISTORY)).fetchall()]
    window = definition.get("window") if isinstance(definition.get("window"), dict) else {}
    return {**_source_row(row), "target_raw": definition.get("target_raw"),
            "schedule": window.get("schedule"), "params": params,
            # A value held for a parameter this contract no longer has (a release removed the setting): shown, so it
            # can be removed; the next deployment would refuse it (contract_sync.sql)
            "stray_params": [{"name": k, "value": v["value"]} for k, v in sorted(held.items())],
            "definition": definition, "runs": runs, "changes": changes}


def _prometheus(base: str, path: str, query: dict | None = None):
    url = f"{base}{path}" + (f"?{urllib.parse.urlencode(query)}" if query else "")
    with urllib.request.urlopen(url, timeout=PROMETHEUS_TIMEOUT) as resp:   # noqa: S310 -- a configured http URL
        body = json.load(resp)
    if body.get("status") != "success":
        raise RuntimeError(body.get("error") or "Prometheus answered without success")
    return body["data"]


def alerts(prometheus_url: str) -> dict:
    """The alerts Prometheus holds now (pending and firing), and the per-source thresholds the rules use. The
    heartbeat (always firing by design) is left out."""
    try:
        data = _prometheus(prometheus_url, "/api/v1/alerts")
        items = sorted(({"name": a["labels"].get("alertname"), "severity": a["labels"].get("severity"),
                         "state": a.get("state"), "active_since": a.get("activeAt"),
                         "summary": (a.get("annotations") or {}).get("summary"),
                         "labels": {k: v for k, v in a["labels"].items() if k not in ("alertname", "severity")}}
                        for a in data.get("alerts", []) if a["labels"].get("severity") != "heartbeat"),
                       key=lambda a: (a["state"] != "firing", a["severity"] != "page", a["name"] or ""))
        th = _prometheus(prometheus_url, "/api/v1/query",
                         {"query": 'oss911_threshold{signal=~"source_.*"}'})
        thresholds: dict[str, dict] = {}
        for s in th.get("result", []):
            sid, signal = s["metric"].get("source_id"), s["metric"].get("signal")
            if sid and signal:
                thresholds.setdefault(sid, {})[signal] = float(s["value"][1])
        return {"available": True, "error": None, "items": items, "thresholds": thresholds}
    except Exception as exc:   # noqa: BLE001 -- any failure means "unknown", said as such
        return {"available": False, "error": f"{type(exc).__name__}: {exc}"[:300], "items": [], "thresholds": {}}


def status(conn, prometheus_url: str) -> dict:
    al = alerts(prometheus_url)
    srcs = sources(conn)
    for s in srcs:
        s["thresholds"] = al["thresholds"].get(s["source_id"], {})
        s["alerts"] = [a["name"] for a in al["items"] if a["labels"].get("source_id") == s["source_id"]]
    closing = [{"mart_table": r[0], "latest_closed": r[1], "latest_published": r[2]} for r in conn.execute(
        """select mart_table,
                  to_date(max(date_key) filter (where close_version >= 1)::text, 'YYYYMMDD'),
                  max(published_at)
             from meta.mart_day_publication group by mart_table order by mart_table""").fetchall()]
    checks = [{"dag_id": r[0], "checked_at": r[1], "command": r[2], "errors": r[3], "fails": r[4], "warns": r[5],
               "passed": r[6]} for r in conn.execute(
        """with last as (select distinct on (dag_id) dag_id, invocation_id, checked_at
                           from meta.check_result where dag_id is not null and checked_at > now() - interval '7 days'
                          order by dag_id, checked_at desc)
           select l.dag_id, l.checked_at, min(c.command),
                  count(*) filter (where c.status = 'error'), count(*) filter (where c.status = 'fail'),
                  count(*) filter (where c.status = 'warn'), count(*) filter (where c.status in ('pass', 'success'))
             from last l join meta.check_result c on c.invocation_id = l.invocation_id
              and c.checked_at > now() - interval '7 days'
            group by l.dag_id, l.checked_at order by l.dag_id""").fetchall()]
    return {"generated_at": dt.datetime.now(dt.timezone.utc), "alerts": {k: al[k] for k in ("available", "error", "items")},
            "sources": srcs, "closing": closing, "checks": checks}


# ---------------------------------------------------------------------------------------------------------------
# Writes
# ---------------------------------------------------------------------------------------------------------------
def _reason(reason: str) -> str:
    reason = (reason or "").strip()
    if not reason:
        raise RequestInvalid("a reason is required (LD-06 2.3)", problems=[{"field": "reason", "problem": "empty"}])
    return reason


def _log(conn, actor: Actor, source_id: str, name: str, old: str | None, new: str | None, reason: str) -> None:
    conn.execute(
        """insert into audit.runtime_param_change_log (source_id, param_name, old_value, new_value, changed_by,
                                                       changed_by_display, reason, client_kind, client_address)
           values (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
        (source_id, name, old, new, actor.subject, actor.display, reason, actor.client_kind, actor.client_address))


def _serialize(conn, source_id: str) -> None:
    conn.execute("select pg_advisory_xact_lock(hashtext('oss911.m01:' || %s))", (source_id,))


def set_enabled(conn, actor: Actor, source_id: str, enabled: bool, expected: bool, reason: str) -> dict:
    reason = _reason(reason)
    _serialize(conn, source_id)
    _, _, current = _contract(conn, source_id, "for update")
    if current != expected:
        raise ChangedMeanwhile(f"{source_id} is {'enabled' if current else 'disabled'} now, not as shown",
                               current=current)
    if current == enabled:
        raise RequestInvalid(f"{source_id} is already {'enabled' if enabled else 'disabled'}")
    conn.execute("update meta.source_contract set enabled = %s where source_id = %s", (enabled, source_id))
    _log(conn, actor, source_id, "enabled", str(current).lower(), str(enabled).lower(), reason)
    return {"source_id": source_id, "enabled": enabled}


def set_param(conn, actor: Actor, source_id: str, name: str, value: str | None, expected: str | None,
              reason: str) -> dict:
    """value None removes the override (the contract's value applies again)."""
    reason = _reason(reason)
    _serialize(conn, source_id)
    definition, _, _ = _contract(conn, source_id, "for share")
    held = {k: v["value"] for k, v in _overrides(conn, source_id).items()}
    if held.get(name) != expected:
        raise ChangedMeanwhile(f"{source_id}.{name} holds {held.get(name)!r} now, not {expected!r} as shown",
                               current=held.get(name))
    if value == held.get(name):
        raise RequestInvalid(f"{source_id}.{name} already holds {value!r}")
    after = dict(held)
    if value is None:
        after.pop(name, None)
    else:
        after[name] = value
    if value is not None and name not in {p["name"] for p in hot_params(definition)}:
        problems = validate_overrides(definition, {name: value}) or [f"{name}: not a hot-tunable parameter of {source_id}"]
        raise ParamInvalid(f"{name} cannot be hot-tuned for {source_id}", problems=problems)
    problems = validate_overrides(definition, after)
    if problems:
        raise ParamInvalid(f"refused by the contract rules of {source_id}", problems=problems)
    if value is None:
        conn.execute("delete from meta.source_runtime_param where source_id = %s and param_name = %s",
                     (source_id, name))
    elif held.get(name) is None:
        # A first value: a plain insert. The M-01 lock above already makes the second of two first writes read the
        # first's value and be refused; the insert keeps it so without the lock -- a conflict is "changed meanwhile",
        # never an overwrite (DD-104 note of 2026-12-22, item one)
        try:
            with conn.transaction():
                conn.execute("""insert into meta.source_runtime_param (source_id, param_name, param_value, updated_by)
                                values (%s, %s, %s, %s)""", (source_id, name, value, actor.subject))
        except psycopg.errors.UniqueViolation:
            raise ChangedMeanwhile(f"{source_id}.{name} was given a value meanwhile", current=None) from None
    else:
        conn.execute("""update meta.source_runtime_param set param_value = %s, updated_by = %s, updated_at = now()
                         where source_id = %s and param_name = %s""", (value, actor.subject, source_id, name))
    _log(conn, actor, source_id, name, held.get(name), value, reason)
    return {"source_id": source_id, "param": name, "value": value}
