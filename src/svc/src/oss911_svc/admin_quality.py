"""M-03 data quality: quarantined batches and the clarification queue (LD-06 3.3 · chapter 7 · 2.5 · change 0022).

Reads (one transaction per request, with its audit row -- admin.py):
  quarantine()           batches registered in quarantine: waiting (oldest first) or handled (latest first)
  quarantine_batch()     one batch: what failed, its window, rows, and what releasing it would touch -- the report
                         days and, per mart table, whether each day is still open, closed but inside the nightly
                         correction window, or closed beyond it; the core tables and the metrics it feeds
  quarantine_rows()      the batch's rows as raw holds them, through meta.quarantine_batch_rows only: the fields the
                         field visibility matrix shows the admin role, the names of the others (LD-06 2.5, DD-35)
  clarifications()       the queue, sorted by impacted rows and then by the number of metrics the source feeds
  clarification()        one item and its history

Writes (each in one transaction with its trace and its access row):
  release() / discard()  the one decision a pending batch gets (final: the database guard keeps it so). A release
                         names its basis: the cause was resolved, or it is known and accepted (LD-06 3.3)
  set_clarification()    an item's next status, with the reason -- to whom it was put, what the answer was

What a release does is not done here: it only changes the registration. The next dbt run takes the released batch
like any other (DD-89), the open days are written again, and the nightly correction re-closes a closed day of the
last seven whose numbers change; a closed day further back is not corrected automatically (src/dbt/macros/mart.sql).
The page says so before the person confirms, day by day.
"""

from __future__ import annotations

import datetime as dt
from zoneinfo import ZoneInfo

import psycopg

from .admin_sources import Actor, _reason
from .config import REPORT_TIMEZONE
from .errors import BatchUnknown, ChangedMeanwhile, ItemUnknown, RequestInvalid

CORRECTION_DAYS = 7        # the nightly correction's window over closed days (src/dbt/macros/mart.sql, "the last 7")
HANDLED_SHOWN = 100        # handled batches and closed items listed
HISTORY_SHOWN = 50         # transitions shown for one item
ROWS_MAX = 500             # rows per page of a batch (meta.quarantine_batch_rows refuses more)

# The allowed transitions of a clarification item. The database guard (meta.clarification_queue_guard, change 0022)
# is the authority; this copy tells the console which buttons to offer, and test_admin_db checks the two agree.
TRANSITIONS = {"open": ("asked", "answered", "closed"), "asked": ("answered", "closed"), "answered": ("asked", "closed"),
               "closed": ()}


# ---------------------------------------------------------------------------------------------------------------
# Quarantine
# ---------------------------------------------------------------------------------------------------------------
BATCH_SQL = """
    select q.run_id, q.batch_seq, b.source_id, b.mode, b.window_from, b.window_to, b.row_count, b.rows_written,
           q.failure_reason, q.quarantined_at, q.state, q.handled_by, q.handled_by_display, q.handled_at,
           q.handling_reason, q.handling_basis, q.client_kind, b.contract_version, b.committed_at
      from meta.quarantine_batch q
      join meta.ingest_batch b on b.run_id = q.run_id and b.batch_seq = q.batch_seq
"""


def _batch_row(r) -> dict:
    return {"run_id": str(r[0]), "batch_seq": r[1], "source_id": r[2], "mode": r[3], "window_from": r[4] or None,
            "window_to": r[5] or None, "rows_received": r[6], "rows_written": r[7], "failure_reason": r[8],
            "quarantined_at": r[9], "state": r[10],
            "handled": None if r[10] == "pending" else {
                "by": r[12] or r[11], "at": r[13], "reason": r[14], "basis": r[15], "client_kind": r[16]},
            "contract_version": r[17]}


def quarantine(conn, state: str, source_id: str | None) -> list[dict]:
    where = "q.state = 'pending'" if state == "pending" else "q.state <> 'pending'"
    order = "q.quarantined_at, q.run_id, q.batch_seq" if state == "pending" else "q.handled_at desc"
    limit = "" if state == "pending" else f"limit {HANDLED_SHOWN}"
    rows = conn.execute(f"{BATCH_SQL} where {where} and (%(s)s::text is null or b.source_id = %(s)s) "
                        f"order by {order} {limit}", {"s": source_id}).fetchall()
    return [_batch_row(r) for r in rows]


def _get_batch(conn, run_id: str, batch_seq: int, lock: str = "") -> dict:
    row = conn.execute(f"{BATCH_SQL} where q.run_id = %s and q.batch_seq = %s {lock}", (run_id, batch_seq)).fetchone()
    if row is None:
        raise BatchUnknown(f"no batch {run_id}/{batch_seq} in quarantine", run_id=run_id, batch_seq=batch_seq)
    return _batch_row(row)


def batch_days(mode: str, window_from: str | None, window_to: str | None, source_tz: str | None) -> list[dt.date] | None:
    """The report days (date_key's zone) a batch's window covers, or None when its window is not a time span (a
    snapshot's is a version number). A time window is in the source's zone (window.source_timezone); an observation
    batch's window_from is the day observed."""
    if mode == "snapshot" or not window_from or not window_to:
        return None
    try:
        if mode == "observation":
            return [dt.date.fromisoformat(window_from[:10])]
        zone, report = ZoneInfo(source_tz or "UTC"), ZoneInfo(REPORT_TIMEZONE)
        start = dt.datetime.fromisoformat(window_from).replace(tzinfo=zone).astimezone(report)
        end = dt.datetime.fromisoformat(window_to).replace(tzinfo=zone).astimezone(report)
    except ValueError:
        return None
    last = (end - dt.timedelta(microseconds=1)).date() if end > start else start.date()
    return [start.date() + dt.timedelta(days=i) for i in range((last - start.date()).days + 1)]


def _lineage(conn, source_ids: list[str]) -> dict[str, dict]:
    """Per source: its raw table, the core tables dbt last recorded downstream of it, and the metrics (latest version)
    reading those -- known False when dbt has recorded nothing for the raw table (not yet run since change 0022):
    then "unknown", never "none"."""
    out = {}
    for sid, raw, core in conn.execute(
            """select c.source_id, c.target_raw,
                      (select array_agg(l.core_table order by l.core_table) from meta.raw_lineage l
                        where l.raw_table = c.target_raw)
                 from meta.source_contract c where c.source_id = any (%s)""", (source_ids,)).fetchall():
        out[sid] = {"raw_table": raw, "known": core is not None, "core_tables": core or [], "metrics": []}
    tables = sorted({t for v in out.values() for t in v["core_tables"]})
    if tables:
        metrics = conn.execute(
            """select distinct on (m.metric_code) m.metric_code, m.name_en, m.name_ar, m.mart_table, m.is_published,
                      m.source_tables
                 from meta.metric_registry m where m.source_tables && %s::text[]
                order by m.metric_code, m.metric_version desc""", (tables,)).fetchall()
        for v in out.values():
            v["metrics"] = [{"metric_code": m[0], "name_en": m[1], "name_ar": m[2], "mart_table": m[3],
                             "published": m[4]} for m in metrics if set(m[5]) & set(v["core_tables"])]
    return out


def _day_states(conn, days: list[dt.date], mart_tables: list[str]) -> list[dict]:
    """For each day and mart table: open (not closed: written again by the next run), correctable (closed, within the
    nightly correction's last CORRECTION_DAYS closed days: re-closed as a new version if its numbers change) or frozen
    (closed further back: not corrected automatically -- the numbers already published stay)."""
    if not days or not mart_tables:
        return [{"day": d, "marts": []} for d in days]
    keys = [d.year * 10000 + d.month * 100 + d.day for d in days]
    closed = {(r[0], r[1]): r[2] for r in conn.execute(
        """select mart_table, date_key, max(close_version) from meta.mart_day_publication
            where close_version >= 1 and mart_table = any (%s) and date_key = any (%s) group by 1, 2""",
        (mart_tables, keys)).fetchall()}
    latest = dict(conn.execute(
        """select mart_table, max(date_key) from meta.mart_day_publication
            where close_version >= 1 and mart_table = any (%s) group by 1""", (mart_tables,)).fetchall())
    out = []
    for d, k in zip(days, keys):
        marts = []
        for t in mart_tables:
            version = closed.get((t, k))
            if version is None:
                state = "open"
            else:
                last = latest[t]
                last_day = dt.date(last // 10000, last // 100 % 100, last % 100)
                state = "correctable" if (last_day - d).days < CORRECTION_DAYS else "frozen"
            marts.append({"mart_table": t, "state": state, "close_version": version})
        out.append({"day": d, "marts": marts})
    return out


def quarantine_batch(conn, run_id: str, batch_seq: int) -> dict:
    batch = _get_batch(conn, run_id, batch_seq)
    definition = conn.execute("select definition from meta.source_contract where source_id = %s",
                              (batch["source_id"],)).fetchone()[0]
    window = definition.get("window") if isinstance(definition.get("window"), dict) else {}
    lineage = _lineage(conn, [batch["source_id"]]).get(batch["source_id"]) or \
        {"raw_table": None, "known": False, "core_tables": [], "metrics": []}
    days = batch_days(batch["mode"], batch["window_from"], batch["window_to"], window.get("source_timezone"))
    marts = sorted({m["mart_table"] for m in lineage["metrics"] if m["mart_table"]})
    return {**batch, "impact": {"days": None if days is None else _day_states(conn, days, marts),
                                "rows": batch["rows_written"], "lineage_known": lineage["known"],
                                "raw_table": lineage["raw_table"], "core_tables": lineage["core_tables"],
                                "metrics": lineage["metrics"], "mart_tables": marts,
                                "correction_days": CORRECTION_DAYS}}


def quarantine_rows(conn, run_id: str, batch_seq: int, offset: int, limit: int) -> dict:
    batch = _get_batch(conn, run_id, batch_seq)
    rows = [{"row_no": r[0], "ingested_at": r[1], "fields": r[2], "hidden": list(r[3])} for r in conn.execute(
        "select row_no, ingested_at, fields, hidden from meta.quarantine_batch_rows(%s, %s, %s, %s)",
        (run_id, batch_seq, limit, offset)).fetchall()]
    shown = sorted({k for r in rows for k in r["fields"]})
    return {"run_id": run_id, "batch_seq": batch_seq, "total": batch["rows_written"], "offset": offset,
            "limit": limit, "visible_fields": shown,
            "hidden_fields": sorted({k for r in rows for k in r["hidden"]}), "rows": rows}


def _decide(conn, actor: Actor, run_id: str, batch_seq: int, state: str, basis: str | None, reason: str) -> dict:
    reason = _reason(reason)
    batch = _get_batch(conn, run_id, batch_seq, "for update of q")
    if batch["state"] != "pending":
        # Someone decided in between (the page showed it pending): a decision is final, so nothing is written
        raise ChangedMeanwhile(f"batch {run_id}/{batch_seq} was {batch['state']} meanwhile", current=batch["state"])
    conn.execute(
        """update meta.quarantine_batch
              set state = %s, handling_basis = %s, handled_by = %s, handled_by_display = %s, handled_at = now(),
                  handling_reason = %s, client_kind = %s, client_address = %s
            where run_id = %s and batch_seq = %s""",
        (state, basis, actor.subject, actor.display, reason, actor.client_kind, actor.client_address,
         run_id, batch_seq))
    return {"run_id": run_id, "batch_seq": batch_seq, "state": state}


def release(conn, actor: Actor, run_id: str, batch_seq: int, basis: str, reason: str) -> dict:
    return _decide(conn, actor, run_id, batch_seq, "released", basis, reason)


def discard(conn, actor: Actor, run_id: str, batch_seq: int, reason: str) -> dict:
    return _decide(conn, actor, run_id, batch_seq, "discarded", None, reason)


# ---------------------------------------------------------------------------------------------------------------
# Clarification queue
# ---------------------------------------------------------------------------------------------------------------
ITEM_SQL = """
    select k.item_id, k.source_id, k.src_column, k.src_value, k.impacted_rows, k.status, k.raised_at, k.closed_at,
           (select max(l.changed_at) from audit.clarification_change_log l where l.item_id = k.item_id)
      from meta.clarification_queue k
"""


def _item_row(r, lineage: dict) -> dict:
    lin = lineage.get(r[1]) or {"known": False, "metrics": []}
    return {"item_id": r[0], "source_id": r[1], "src_column": r[2], "src_value": r[3], "impacted_rows": r[4],
            "status": r[5], "raised_at": r[6], "closed_at": r[7], "last_changed_at": r[8],
            "next": list(TRANSITIONS.get(r[5], ())), "lineage_known": lin["known"],
            "metrics": [m["metric_code"] for m in lin["metrics"]]}


def clarifications(conn, closed: bool, source_id: str | None) -> list[dict]:
    """Not closed: all of them, sorted by impacted rows, then by the number of metrics the source feeds, then oldest
    first (LD-06 3.3: the order decides where the little attention there is goes). Closed: the latest ones."""
    where = "k.status = 'closed'" if closed else "k.status <> 'closed'"
    tail = f"order by k.closed_at desc limit {HANDLED_SHOWN}" if closed else ""
    rows = conn.execute(f"{ITEM_SQL} where {where} and (%(s)s::text is null or k.source_id = %(s)s) {tail}",
                        {"s": source_id}).fetchall()
    lineage = _lineage(conn, sorted({r[1] for r in rows}))
    items = [_item_row(r, lineage) for r in rows]
    if not closed:
        items.sort(key=lambda i: (-i["impacted_rows"], -len(i["metrics"]), i["raised_at"], i["item_id"]))
    return items


def _get_item(conn, item_id: int, lock: str = "") -> tuple:
    row = conn.execute(f"{ITEM_SQL} where k.item_id = %s {lock}", (item_id,)).fetchone()
    if row is None:
        raise ItemUnknown(f"no clarification item {item_id}", item_id=item_id)
    return row


def clarification(conn, item_id: int) -> dict:
    row = _get_item(conn, item_id)
    item = _item_row(row, _lineage(conn, [row[1]]))
    item["history"] = [{"changed_at": r[0], "old_status": r[1], "new_status": r[2], "changed_by": r[4] or r[3],
                        "reason": r[5], "client_kind": r[6]} for r in conn.execute(
        """select changed_at, old_status, new_status, changed_by, changed_by_display, reason, client_kind
             from audit.clarification_change_log where item_id = %s order by changed_at desc, change_id desc
            limit %s""", (item_id, HISTORY_SHOWN)).fetchall()]
    return item


def set_clarification(conn, actor: Actor, item_id: int, status: str, expected: str, reason: str) -> dict:
    reason = _reason(reason)
    current = _get_item(conn, item_id, "for update of k")[5]
    if current != expected:
        raise ChangedMeanwhile(f"item {item_id} is {current} now, not {expected} as shown", current=current)
    if status not in TRANSITIONS.get(current, ()):
        raise RequestInvalid(f"item {item_id}: {current} -> {status} is not allowed",
                             allowed=list(TRANSITIONS.get(current, ())))
    try:
        with conn.transaction():
            conn.execute("""update meta.clarification_queue
                               set status = %s, closed_at = case when %s = 'closed' then now() end
                             where item_id = %s""", (status, status, item_id))
    except psycopg.errors.RaiseException as exc:   # the guard is the authority; TRANSITIONS should have caught it
        raise RequestInvalid(f"refused by the database: {exc.diag.message_primary}") from exc
    conn.execute(
        """insert into audit.clarification_change_log (item_id, old_status, new_status, changed_by, changed_by_display,
                                                       reason, client_kind, client_address)
           values (%s, %s, %s, %s, %s, %s, %s, %s)""",
        (item_id, current, status, actor.subject, actor.display, reason, actor.client_kind, actor.client_address))
    return {"item_id": item_id, "status": status}
