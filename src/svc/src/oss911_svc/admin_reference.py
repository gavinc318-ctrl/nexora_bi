"""M-10 reference data: translations of source names and the supervisor marks (LD-06 4.3 · DD-56 · DD-94 items six,
sixteen · step 11 block three).

Translations (meta.label_override). ICP sends one name per agent and per skill queue, in a language it does not
state; the dimensions keep it as received (DD-94 items eight, eleven) and a person gives the Arabic and the English
here. A translation hangs on the natural key and records the source text it was confirmed against
(source_label_at_confirm); when the source renames the member, dbt sets it pending_reconfirm (macros/reference.sql,
flag_renamed_labels) and the reports fall back to the source text until someone confirms again (DD-56) -- here,
with the two texts side by side.
  labels()        the members with something to do (pending first, then missing a language), or the confirmed ones
  label()         one member: its translations and the history of its name, source and manual
  set_labels()    confirm the translations of one member, one or both languages in one transaction -- new ones,
                  changed ones, or the same text again after a rename

Supervisor marks (meta.agent_role_override). Every ICP agent is a call_taker unless marked here (AS-36). A mark is
an interval; it is never deleted, it is ended (DD-94 item sixteen and the note of 2026-10-29). dbt cuts a version of
core.dim_agent at each start and end, but never before the agent's latest version: a start asked for earlier takes
effect one second after it, and the asked-for time is kept in requested_from. The console shows "takes effect from X"
before the person confirms; X is computed again here and a different X is refused (409), not applied silently.
  agents()        the agents in the source now, their role and their open or coming marks
  agent()         one agent: versions, every mark, the history
  add_mark()      mark as supervisor from a time (and, optionally, until one)
  end_mark()      end an open mark, now or at a later time
  cancel_mark()   take back a mark that has not started: it made no version, so nothing is rewritten (change 0023)

Every write: reason required, "as shown" (409 changed_meanwhile otherwise), one row per changed field in
audit.reference_data_change_log with who and from where (LD-06 2.2), in the request's transaction.
"""

from __future__ import annotations

import datetime as dt

import psycopg

from .admin_sources import Actor, _reason
from .errors import AgentUnknown, ChangedMeanwhile, MarkUnknown, MemberUnknown, RequestInvalid

# The dimensions M-10 translates, and the column holding the source's name -- the one dbt compares with
# source_label_at_confirm (models/core/dim_agent.sql, dim_queue.sql: flag_renamed_labels('name_en')). Both columns
# hold the same single source name (DD-94 items eight, eleven).
DIMENSIONS = {"dim_agent": "name_en", "dim_queue": "name_en"}
LANGS = ("ar", "en")
LABEL_MAX = 200
HISTORY_SHOWN = 100
VERSIONS_SHOWN = 20
CATCH_UP = dt.timedelta(seconds=1)      # macros/reference.sql: "one second after the latest version's valid_from"
INFINITY = "infinity"


def nk(*parts: str) -> str:
    """core.nk() in Python -- the canonical form of a key in the change log, as dbt writes it (backslash and bar
    escaped, joined by bars). The administration role has no EXECUTE on core's functions, and needs none for this."""
    return "|".join(p.replace("\\", "\\\\").replace("|", "\\|") for p in parts)


def _log(conn, actor: Actor, table: str, key: str, field: str, old, new, reason: str) -> None:
    conn.execute(
        """insert into audit.reference_data_change_log (target_table, target_key, field_name, old_value, new_value,
                                                        changed_by, changed_by_display, reason, client_kind,
                                                        client_address)
           values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
        (table, key, field, None if old is None else str(old), None if new is None else str(new),
         actor.subject, actor.display, reason, actor.client_kind, actor.client_address))


def _history(rows) -> list[dict]:
    return [{"changed_at": r[0], "target_table": r[1], "field_name": r[2], "old_value": r[3], "new_value": r[4],
             "changed_by": r[6] or r[5], "reason": r[7], "client_kind": r[8]} for r in rows]


HISTORY_COLS = "changed_at, target_table, field_name, old_value, new_value, changed_by, changed_by_display, reason, " \
               "client_kind"


# ---------------------------------------------------------------------------------------------------------------
# Translations
# ---------------------------------------------------------------------------------------------------------------
def _members(conn, dim: str, key: str | None = None) -> list[tuple]:
    """The members in the source now (their current version): natural key, the source's name, site code."""
    return conn.execute(
        f"""select d.src_natural_key, d.{DIMENSIONS[dim]}, s.site_code
              from core.{dim} d join core.dim_site s on s.site_sk = d.site_sk
             where d.valid_to = 'infinity' and (%s::text is null or d.src_natural_key = %s)""", (key, key)).fetchall()


def _overrides(conn, dim: str, key: str | None = None, lock: str = "") -> dict:
    return {(r[0], r[1], r[2]): {"text": r[3], "source_text_at_confirm": r[4], "state": r[5], "confirmed_at": r[6],
                                 "flagged_at": r[7]}
            for r in conn.execute(
                f"""select site_code, src_natural_key, lang, label_text, source_label_at_confirm, state, confirmed_at,
                           flagged_at
                      from meta.label_override
                     where dim_name = %s and (%s::text is null or src_natural_key = %s) {lock}""",
                (dim, key, key)).fetchall()}


def _entry(dim: str, member: tuple, overrides: dict) -> dict:
    key, source, site = member
    labels = {lang: overrides.get((site, key, lang)) for lang in LANGS}
    states = [v["state"] for v in labels.values() if v]
    status = "pending" if "pending_reconfirm" in states else ("missing" if len(states) < len(LANGS) else "confirmed")
    flagged = [v["flagged_at"] for v in labels.values() if v and v["flagged_at"] and v["state"] == "pending_reconfirm"]
    return {"dimension": dim, "key": key, "site_code": site, "source_text": source, "status": status,
            "flagged_at": min(flagged) if flagged else None, "labels": labels}


def _sort_key(key: str) -> tuple:
    return (len(key), key)       # agent and skill numbers: 9 before 10


def labels(conn, view: str, dimension: str | None) -> list[dict]:
    """view todo: pending (a source rename to look at; oldest first) then missing a language; confirmed: the rest."""
    out = []
    for dim in ([dimension] if dimension else list(DIMENSIONS)):
        overrides = _overrides(conn, dim)
        out += [_entry(dim, m, overrides) for m in _members(conn, dim)]
    if view == "todo":
        out = [e for e in out if e["status"] != "confirmed"]
        out.sort(key=lambda e: (e["status"] != "pending", e["flagged_at"] or dt.datetime.max.replace(tzinfo=dt.timezone.utc),
                                e["dimension"], _sort_key(e["key"])))
    else:
        out = [e for e in out if e["status"] == "confirmed"]
        out.sort(key=lambda e: (e["dimension"], _sort_key(e["key"])))
    return out


def _member(conn, dim: str, key: str) -> tuple:
    rows = _members(conn, dim, key)
    if not rows:
        raise MemberUnknown(f"{dim} has no member {key} in the source now", dimension=dim, key=key)
    if len(rows) > 1:      # one site in this release (DD-23); a second one needs the site in the path
        raise RequestInvalid(f"{dim} member {key} exists at more than one site", sites=sorted(r[2] for r in rows))
    return rows[0]


def label(conn, dim: str, key: str) -> dict:
    member = _member(conn, dim, key)
    entry = _entry(dim, member, _overrides(conn, dim, key))
    site = member[2]
    entry["history"] = _history(conn.execute(
        f"""select {HISTORY_COLS} from audit.reference_data_change_log
             where (target_table = 'meta.label_override' and target_key = any (%s))
                or (target_table = %s and target_key = %s and field_name in ('name_ar', 'name_en', 'is_current'))
             order by changed_at desc, change_id desc limit %s""",
        ([nk(site, dim, key, lang) for lang in LANGS], f"core.{dim}", nk(key), HISTORY_SHOWN)).fetchall())
    return entry


def set_labels(conn, actor: Actor, dim: str, key: str, source_text: str, labels: dict[str, dict],
               reason: str) -> dict:
    """Confirm the member's translations -- one or both languages, {lang: {"text", "expected"}} -- against the source
    text the console showed, in this one transaction: both take effect or neither (DD-104 note item two).

    "As shown" holds when there is nothing yet (DD-104 note item one): a translation the page showed as none is
    written by a plain insert, and a conflict means someone confirmed one meanwhile -- refused (409), never turned
    into an overwrite. One held is locked and updated only if it is still what the page showed. The source text is
    read again just before the end: a dbt build that renamed the member meanwhile is either seen here (refused) or
    commits after this -- and its flag_renamed_labels, which compares every confirmed translation with the current
    version, flags these then or at the next build."""
    reason = _reason(reason)
    if not labels or set(labels) - set(LANGS):
        raise RequestInvalid(f"give the translation in one or both of {', '.join(LANGS)}")
    texts = {}
    for lang, item in labels.items():
        texts[lang] = (item.get("text") or "").strip()
        if not texts[lang] or len(texts[lang]) > LABEL_MAX:
            raise RequestInvalid(f"the {lang} translation must be 1 to {LABEL_MAX} characters",
                                 problems=[{"field": f"labels.{lang}.text", "problem": "empty or too long"}])
    _, source, site = _member(conn, dim, key)
    if source != source_text:
        raise ChangedMeanwhile(f"the source's name of {dim} {key} is no longer the one shown", current=source)
    held_all = _overrides(conn, dim, key, "for update")
    for lang in sorted(labels):
        current, expected = held_all.get((site, key, lang)), labels[lang].get("expected")
        shown = None if expected is None else (expected.get("text"), expected.get("state"))
        held = None if current is None else (current["text"], current["state"])
        if shown != held:
            raise ChangedMeanwhile(f"the {lang} translation of {dim} {key} changed meanwhile", lang=lang,
                                   current=None if current is None else {"text": current["text"], "state": current["state"]})
        if current and current["state"] == "confirmed" and current["text"] == texts[lang] and \
                current["source_text_at_confirm"] == source:
            raise RequestInvalid(f"nothing to change in {lang}: it is confirmed against the current source name",
                                 lang=lang)
    for lang in sorted(labels):
        current, text = held_all.get((site, key, lang)), texts[lang]
        if current is None:
            try:
                with conn.transaction():
                    conn.execute(
                        """insert into meta.label_override (site_code, dim_name, src_natural_key, lang, label_text,
                                                            source_label_at_confirm, state, confirmed_by, confirmed_at)
                           values (%s, %s, %s, %s, %s, %s, 'confirmed', %s, now())""",
                        (site, dim, key, lang, text, source, actor.subject))
            except psycopg.errors.UniqueViolation:
                raise ChangedMeanwhile(f"someone confirmed a {lang} translation of {dim} {key} meanwhile", lang=lang,
                                       current=None) from None
        else:
            conn.execute(
                """update meta.label_override
                      set label_text = %s, source_label_at_confirm = %s, state = 'confirmed', confirmed_by = %s,
                          confirmed_at = now(), flagged_at = null
                    where site_code = %s and dim_name = %s and src_natural_key = %s and lang = %s""",
                (text, source, actor.subject, site, dim, key, lang))
        old = current or {}
        for field, before, after in [("label_text", old.get("text"), text),
                                     ("source_label_at_confirm", old.get("source_text_at_confirm"), source),
                                     ("state", old.get("state"), "confirmed")]:
            if before != after:
                _log(conn, actor, "meta.label_override", nk(site, dim, key, lang), field, before, after, reason)
    if _member(conn, dim, key)[1] != source:
        raise ChangedMeanwhile(f"the source renamed {dim} {key} while this was being written; nothing was changed",
                               current=_member(conn, dim, key)[1])
    return {"dimension": dim, "key": key, "langs": sorted(labels), "state": "confirmed"}


# ---------------------------------------------------------------------------------------------------------------
# Supervisor marks
# ---------------------------------------------------------------------------------------------------------------
AGENT_SQL = """
    select d.src_natural_key, d.name_en, d.role_code, d.team_code, d.valid_from, s.site_code,
           (select max(v.valid_from) from core.dim_agent v where v.site_sk = d.site_sk
               and v.src_natural_key = d.src_natural_key) as latest_from
      from core.dim_agent d join core.dim_site s on s.site_sk = d.site_sk
     where d.valid_to = 'infinity' and d.src_system = 'icp'
"""
# psycopg cannot load timestamptz infinity: an open end is read as NULL
MARK_COLS = "override_id, role_code, valid_from, nullif(valid_to, 'infinity'), requested_from, changed_by, cleared_by, " \
            "reason, recorded_at, cancelled_at, cancelled_by"


def _mark(r) -> dict:
    return {"override_id": r[0], "role_code": r[1], "valid_from": r[2], "valid_to": r[3], "requested_from": r[4], "changed_by": r[5], "cleared_by": r[6], "reason": r[7], "recorded_at": r[8],
            "cancelled_at": r[9], "cancelled_by": r[10]}


def _agent_row(r) -> dict:
    return {"agent_no": r[0], "source_name": r[1], "role_code": r[2], "team_code": r[3], "version_from": r[4],
            "site_code": r[5], "catch_up_from": r[6] + CATCH_UP}


def agents(conn) -> list[dict]:
    rows = conn.execute(AGENT_SQL).fetchall()
    marks: dict[tuple, list] = {}
    for r in conn.execute(
            f"""select site_code, agent_no, {MARK_COLS} from meta.agent_role_override
                 where src_system = 'icp' and valid_to > now() and cancelled_at is null
                 order by valid_from""").fetchall():
        marks.setdefault((r[0], r[1]), []).append(_mark(r[2:]))
    out = [{**_agent_row(r), "marks": marks.get((r[5], r[0]), [])} for r in rows]
    out.sort(key=lambda a: (a["role_code"] != "supervisor", not a["marks"], _sort_key(a["agent_no"])))
    return out


def _agent(conn, agent_no: str) -> dict:
    rows = conn.execute(AGENT_SQL + " and d.src_natural_key = %s", (agent_no,)).fetchall()
    if not rows:
        raise AgentUnknown(f"agent {agent_no} is not in the ICP source now", agent_no=agent_no)
    if len(rows) > 1:
        raise RequestInvalid(f"agent {agent_no} exists at more than one site", sites=sorted(r[5] for r in rows))
    return _agent_row(rows[0])




def agent(conn, agent_no: str) -> dict:
    a = _agent(conn, agent_no)
    a["marks"] = [_mark(r) for r in conn.execute(
        f"""select {MARK_COLS} from meta.agent_role_override
             where site_code = %s and src_system = 'icp' and agent_no = %s order by valid_from desc""",
        (a["site_code"], agent_no)).fetchall()]
    a["versions"] = [{"valid_from": r[0], "valid_to": r[1], "role_code": r[2],
                      "source_name": r[3], "team_code": r[4]} for r in conn.execute(
        """select d.valid_from, nullif(d.valid_to, 'infinity'), d.role_code, d.name_en, d.team_code
             from core.dim_agent d join core.dim_site s on s.site_sk = d.site_sk
            where s.site_code = %s and d.src_natural_key = %s order by d.valid_from desc limit %s""",
        (a["site_code"], agent_no, VERSIONS_SHOWN)).fetchall()]
    ids = [str(m["override_id"]) for m in a["marks"]]
    a["history"] = _history(conn.execute(
        f"""select {HISTORY_COLS} from audit.reference_data_change_log
             where (target_table = 'meta.agent_role_override' and target_key = any (%s))
                or (target_table = 'core.dim_agent' and target_key = %s and field_name = 'role_code')
             order by changed_at desc, change_id desc limit %s""",
        ([_mark_key(a["site_code"], agent_no, i) for i in ids], nk(agent_no), HISTORY_SHOWN)).fetchall())
    return a


def _mark_key(site: str, agent_no: str, override_id) -> str:
    """A mark's key in the change log: site, source, agent, mark -- one agent's marks share the prefix."""
    return nk(site, "icp", agent_no, str(override_id))


def _serialize(conn, agent_no: str) -> None:
    """Marks of one agent are written one at a time: the overlap check and the catch-up point are read in the same
    order. Not the reference build's lock -- a mark is a short transaction of its own (DD-94 item twenty)."""
    conn.execute("select pg_advisory_xact_lock(hashtext('oss911.m10:agent:' || %s))", (agent_no,))


def add_mark(conn, actor: Actor, agent_no: str, valid_from: dt.datetime, valid_to: dt.datetime | None,
             expected_effective_from: dt.datetime, reason: str) -> dict:
    reason = _reason(reason)
    _serialize(conn, agent_no)
    a = _agent(conn, agent_no)
    effective = max(valid_from, a["catch_up_from"])
    if effective != expected_effective_from:
        # A new version of the agent arrived since the page was drawn: the mark would start at another time
        raise ChangedMeanwhile(f"the mark would take effect from {effective.isoformat()}, not "
                               f"{expected_effective_from.isoformat()} as shown", effective_from=effective.isoformat())
    if valid_to is not None and valid_to <= effective:
        raise RequestInvalid(f"the end must be after the start ({effective.isoformat()})",
                             problems=[{"field": "valid_to", "problem": "not after the start"}])
    clash = conn.execute(
        """select override_id from meta.agent_role_override
            where site_code = %s and src_system = 'icp' and agent_no = %s and cancelled_at is null
              and tstzrange(valid_from, valid_to) && tstzrange(%s, coalesce(%s, 'infinity'::timestamptz))""",
        (a["site_code"], agent_no, effective, valid_to)).fetchone()
    if clash:
        raise RequestInvalid(f"agent {agent_no} already has mark {clash[0]} over that time: end it first",
                             override_id=clash[0])
    requested = valid_from if valid_from < effective else None
    try:
        with conn.transaction():
            override_id = conn.execute(
                """insert into meta.agent_role_override (site_code, src_system, agent_no, role_code, valid_from,
                                                         valid_to, requested_from, changed_by, reason)
                   values (%s, 'icp', %s, 'supervisor', %s, coalesce(%s, 'infinity'::timestamptz), %s, %s, %s)
                   returning override_id""",
                (a["site_code"], agent_no, effective, valid_to, requested, actor.subject, reason)).fetchone()[0]
    except psycopg.errors.ExclusionViolation as exc:     # the check above should have caught it
        raise RequestInvalid(f"agent {agent_no} already has a mark over that time") from exc
    key = _mark_key(a["site_code"], agent_no, override_id)
    for field, value in [("role_code", "supervisor"), ("valid_from", effective.isoformat()),
                         ("valid_to", valid_to.isoformat() if valid_to else INFINITY),
                         ("requested_from", requested.isoformat() if requested else None)]:
        if value is not None:
            _log(conn, actor, "meta.agent_role_override", key, field, None, value, reason)
    return {"agent_no": agent_no, "override_id": override_id, "effective_from": effective,
            "requested_from": requested, "valid_to": valid_to}


def end_mark(conn, actor: Actor, agent_no: str, override_id: int, valid_to: dt.datetime | None, reason: str) -> dict:
    reason = _reason(reason)
    _serialize(conn, agent_no)
    a = _agent(conn, agent_no)
    row = conn.execute(
        f"""select {MARK_COLS} from meta.agent_role_override
             where override_id = %s and site_code = %s and src_system = 'icp' and agent_no = %s for update""",
        (override_id, a["site_code"], agent_no)).fetchone()
    if row is None:
        raise MarkUnknown(f"agent {agent_no} has no mark {override_id}", agent_no=agent_no, override_id=override_id)
    mark = _mark(row)
    if mark["cancelled_at"] is not None:
        raise ChangedMeanwhile(f"mark {override_id} was cancelled", current="cancelled")
    if mark["valid_to"] is not None:
        raise ChangedMeanwhile(f"mark {override_id} was ended meanwhile", current=mark["valid_to"].isoformat())
    now = conn.execute("select now()").fetchone()[0]
    end = valid_to or now
    earliest = max(mark["valid_from"], a["catch_up_from"])
    if end <= mark["valid_from"] or end < a["catch_up_from"]:
        # Before the start the interval would be empty; before the agent's latest version dbt would not cut there
        # but at the catch-up point, and the end recorded would not be the one that took effect
        raise RequestInvalid(f"the end must be after {earliest.isoformat()}", earliest=earliest.isoformat(),
                             problems=[{"field": "valid_to", "problem": "too early"}])
    conn.execute("update meta.agent_role_override set valid_to = %s, cleared_by = %s where override_id = %s",
                 (end, actor.subject, override_id))
    _log(conn, actor, "meta.agent_role_override", _mark_key(a["site_code"], agent_no, override_id), "valid_to", INFINITY, end.isoformat(),
         reason)
    return {"agent_no": agent_no, "override_id": override_id, "valid_to": end}


def cancel_mark(conn, actor: Actor, agent_no: str, override_id: int, reason: str) -> dict:
    """A mark whose start is still in the future made no version of the agent; cancelling it rewrites nothing. Once
    started it can only be ended. The database guard decides by the clock (meta.agent_role_override_guard)."""
    reason = _reason(reason)
    _serialize(conn, agent_no)
    a = _agent(conn, agent_no)
    row = conn.execute(
        f"""select {MARK_COLS} from meta.agent_role_override
             where override_id = %s and site_code = %s and src_system = 'icp' and agent_no = %s for update""",
        (override_id, a["site_code"], agent_no)).fetchone()
    if row is None:
        raise MarkUnknown(f"agent {agent_no} has no mark {override_id}", agent_no=agent_no, override_id=override_id)
    mark = _mark(row)
    if mark["cancelled_at"] is not None:
        raise ChangedMeanwhile(f"mark {override_id} was cancelled meanwhile", current="cancelled")
    try:
        with conn.transaction():
            cancelled = conn.execute(
                """update meta.agent_role_override set cancelled_at = clock_timestamp(), cancelled_by = %s
                    where override_id = %s returning cancelled_at""", (actor.subject, override_id)).fetchone()[0]
    except psycopg.errors.RaiseException as exc:
        raise RequestInvalid(f"refused by the database: {exc.diag.message_primary}",
                             valid_from=mark["valid_from"].isoformat()) from exc
    _log(conn, actor, "meta.agent_role_override", _mark_key(a["site_code"], agent_no, override_id), "cancelled_at",
         None, cancelled.isoformat(), reason)
    return {"agent_no": agent_no, "override_id": override_id, "cancelled_at": cancelled}
