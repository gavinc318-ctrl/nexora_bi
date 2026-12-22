"""M-10 through the administration API against a test database (step 11 block three).

The API runs as a login in oss911_admin_svc (OSS911_SVC_TEST_ADMIN_DSN); the test agent zz901 (two versions, the
second from two days ago) and the test queue zz-q1 are made by the owner (OSS911_SVC_TEST_AUDIT_DSN) and removed
again, with every translation, mark and change log row of theirs. One test translates the real agent 101 to see the
name in the query API's members answer, and removes that translation afterwards.

Covers: the translation queue (missing, then pending after a source rename, with the two source texts side by side),
confirming "as shown" against the source text and the translation the page showed, the field-level change log with
who and from where; a confirmed translation replacing the source name in the query API, a pending one not; the
supervisor marks -- the catch-up point shown and enforced, requested_from kept, overlaps refused, ending a mark (not
before its start or the catch-up point, once), and nothing written without its audit row.
"""

from __future__ import annotations

import datetime as dt
import os
import uuid

import psycopg
import pytest

from oss911_svc import admin

UTC = dt.timezone.utc
NOW = dt.datetime.now(UTC).replace(microsecond=0)
V2_FROM = NOW - dt.timedelta(days=2)


@pytest.fixture(scope="session")
def admin_dsn():
    value = os.environ.get("OSS911_SVC_TEST_ADMIN_DSN")
    if not value:
        pytest.skip("OSS911_SVC_TEST_ADMIN_DSN is not set: no test database")
    return value


@pytest.fixture(scope="session")
def owner_dsn():
    value = os.environ.get("OSS911_SVC_TEST_AUDIT_DSN")
    if not value:
        pytest.skip("OSS911_SVC_TEST_AUDIT_DSN is not set: no test database")
    return value


@pytest.fixture()
def api(admin_dsn, verifier):
    from fastapi.testclient import TestClient
    return TestClient(admin.create_app(verifier=verifier, prometheus_url="http://127.0.0.1:9",
                                       connect=lambda: psycopg.connect(admin_dsn, prepare_threshold=None)))


@pytest.fixture()
def owner(owner_dsn):
    with psycopg.connect(owner_dsn, autocommit=True) as conn:
        yield conn


@pytest.fixture()
def adm(token):
    return {"Authorization": token("adm1", roles=("admin",))}


def _cleanup(owner, keys):
    owner.execute("delete from meta.label_override where src_natural_key = any (%s)", (keys,))
    owner.execute("delete from meta.agent_role_override where agent_no = any (%s)", (keys,))
    owner.execute("""delete from audit.reference_data_change_log
                      where target_table in ('meta.label_override', 'meta.agent_role_override')
                        and exists (select 1 from unnest(%s::text[]) k where target_key like '%%|' || k || '|%%')""",
                  (keys,))


@pytest.fixture()
def members(owner):
    """Agent zz901: version 1 from the sentinel, version 2 (current) from two days ago; queue zz-q1."""
    site = owner.execute("select site_sk from core.dim_site where site_code = 'MKK'").fetchone()[0]
    run = uuid.uuid4()
    sentinel = dt.datetime(1970, 1, 1, tzinfo=UTC)
    for valid_from, valid_to in [(sentinel, V2_FROM), (V2_FROM, None)]:
        owner.execute("""insert into core.dim_agent (agent_sk, site_sk, src_natural_key, name_ar, name_en, role_code,
                                                     team_code, valid_from, valid_to, src_system, run_id, contract_version)
                         values (%s, %s, 'zz901', 'Zz Agent', 'Zz Agent', 'call_taker', 'zzg', %s,
                                 coalesce(%s, 'infinity'::timestamptz), 'icp', %s, 1)""",
                      (uuid.uuid4(), site, valid_from, valid_to, run))
    owner.execute("""insert into core.dim_queue (queue_sk, site_sk, src_natural_key, code, name_ar, name_en,
                                                 valid_from, src_system, run_id, contract_version)
                     values (%s, %s, 'zz-q1', 'zz-q1', 'Zz Queue', 'Zz Queue', %s, 'icp', %s, 1)""",
                  (uuid.uuid4(), site, sentinel, run))
    yield {"site": site, "run": run}
    _cleanup(owner, ["zz901", "zz-q1"])
    owner.execute("delete from core.dim_agent where src_natural_key = 'zz901'")
    owner.execute("delete from core.dim_queue where src_natural_key = 'zz-q1'")


def _entry(api, adm, key, view="todo"):
    entries = api.get("/v1/admin/labels", headers=adm, params={"view": view}).json()["entries"]
    return next((e for e in entries if e["key"] == key), None)


def _set(api, adm, dim, key, lang, text, source, expected=None, reason="MOI naming list 2026-12"):
    return _set_many(api, adm, dim, key, source, {lang: (text, expected)}, reason)


def _set_many(api, adm, dim, key, source, labels, reason="MOI naming list 2026-12"):
    return api.post(f"/v1/admin/labels/{dim}/{key}", headers=adm,
                    json={"source_text": source, "reason": reason,
                          "labels": {lang: {"text": t, "expected": e} for lang, (t, e) in labels.items()}})


# ---------------------------------------------------------------- translations
def test_translate_a_member(api, adm, owner, members):
    e = _entry(api, adm, "zz901")
    assert e["status"] == "missing" and e["source_text"] == "Zz Agent" and e["labels"] == {"ar": None, "en": None}
    assert _entry(api, adm, "zz-q1")["dimension"] == "dim_queue"

    r = _set(api, adm, "dim_agent", "zz901", "ar", "  زد العميل ", "Zz Agent")
    assert r.status_code == 200, r.text
    row = owner.execute("""select label_text, source_label_at_confirm, state, confirmed_by, flagged_at
                             from meta.label_override where src_natural_key = 'zz901' and lang = 'ar'""").fetchone()
    assert row == ("زد العميل", "Zz Agent", "confirmed", "id-adm1", None)
    log = owner.execute("""select field_name, old_value, new_value, changed_by, changed_by_display, client_kind, reason
                             from audit.reference_data_change_log
                            where target_table = 'meta.label_override' and target_key = core.nk('MKK', 'dim_agent', 'zz901', 'ar')
                            order by field_name""").fetchall()
    assert log == [("label_text", None, "زد العميل", "id-adm1", "adm1", "portal", "MOI naming list 2026-12"),
                   ("source_label_at_confirm", None, "Zz Agent", "id-adm1", "adm1", "portal", "MOI naming list 2026-12"),
                   ("state", None, "confirmed", "id-adm1", "adm1", "portal", "MOI naming list 2026-12")]
    assert _entry(api, adm, "zz901")["status"] == "missing"            # English still to do
    assert _set(api, adm, "dim_agent", "zz901", "en", "Zed Agent", "Zz Agent").status_code == 200
    assert _entry(api, adm, "zz901") is None
    assert _entry(api, adm, "zz901", "confirmed")["labels"]["en"]["text"] == "Zed Agent"


def test_translation_as_shown(api, adm, members):
    assert _set(api, adm, "dim_agent", "zz901", "en", "Zed", "Zz Agent (old)").status_code == 409   # source differs
    assert _set(api, adm, "dim_agent", "zz901", "en", "Zed", "Zz Agent").status_code == 200
    stale = _set(api, adm, "dim_agent", "zz901", "en", "Zed 2", "Zz Agent")                        # page showed none
    assert stale.status_code == 409 and stale.json()["detail"]["current"] == {"text": "Zed", "state": "confirmed"}
    same = _set(api, adm, "dim_agent", "zz901", "en", "Zed", "Zz Agent", {"text": "Zed", "state": "confirmed"})
    assert same.status_code == 400                                                                  # nothing to change
    assert _set(api, adm, "dim_agent", "zz901", "en", "Zed", "Zz Agent", reason=" ").status_code == 400
    assert _set(api, adm, "dim_agent", "zz999", "en", "x", "x").json()["error"] == "member_unknown"
    assert api.post("/v1/admin/labels/dim_site/MKK", headers=adm,
                    json={"labels": {"en": {"text": "x", "expected": None}}, "source_text": "x",
                          "reason": "x"}).status_code == 400
    assert _set_many(api, adm, "dim_agent", "zz901", "Zz Agent", {}).status_code == 400              # no language


def test_both_languages_or_neither(api, adm, owner, members):
    """One member's two translations are one change: one refused, neither is written (DD-104 note item two)."""
    stale = _set_many(api, adm, "dim_agent", "zz901", "Zz Agent",
                      {"ar": ("زد", None), "en": ("Zed", {"text": "Old", "state": "confirmed"})})
    assert stale.status_code == 409 and stale.json()["detail"]["lang"] == "en"
    assert owner.execute("select count(*) from meta.label_override where src_natural_key = 'zz901'").fetchone()[0] == 0
    both = _set_many(api, adm, "dim_agent", "zz901", "Zz Agent", {"ar": ("زد", None), "en": ("Zed", None)})
    assert both.status_code == 200 and both.json()["langs"] == ["ar", "en"]
    assert owner.execute("""select count(*) from audit.reference_data_change_log
                             where target_table = 'meta.label_override' and target_key like '%|zz901|%'""").fetchone()[0] == 6


def test_source_rename_then_reconfirm(api, adm, owner, members):
    assert _set(api, adm, "dim_agent", "zz901", "en", "Zed", "Zz Agent").status_code == 200
    # What dbt does on a rename (models/core/dim_agent.sql): a new version, and the translation set pending
    owner.execute("update core.dim_agent set valid_to = now() where src_natural_key = 'zz901' and valid_to = 'infinity'")
    owner.execute("""insert into core.dim_agent (agent_sk, site_sk, src_natural_key, name_ar, name_en, role_code,
                                                 valid_from, src_system, run_id, contract_version)
                     values (%s, %s, 'zz901', 'Zz Renamed', 'Zz Renamed', 'call_taker', now(), 'icp', %s, 1)""",
                  (uuid.uuid4(), members["site"], members["run"]))
    owner.execute("""update meta.label_override set state = 'pending_reconfirm', flagged_at = now()
                      where src_natural_key = 'zz901'""")
    todo = api.get("/v1/admin/labels", headers=adm).json()["entries"]
    e = next(x for x in todo if x["key"] == "zz901")
    assert todo.index(e) == 0 or todo[0]["status"] == "pending"               # pending ones come first
    assert e["status"] == "pending" and e["source_text"] == "Zz Renamed"
    assert e["labels"]["en"]["source_text_at_confirm"] == "Zz Agent" and e["labels"]["en"]["flagged_at"]

    shown = {"text": "Zed", "state": "pending_reconfirm"}
    assert _set(api, adm, "dim_agent", "zz901", "en", "Zed", "Zz Agent", shown).status_code == 409
    r = _set(api, adm, "dim_agent", "zz901", "en", "Zed", "Zz Renamed", shown, reason="same person, name corrected")
    assert r.status_code == 200, r.text
    assert owner.execute("""select state, source_label_at_confirm, flagged_at from meta.label_override
                             where src_natural_key = 'zz901' and lang = 'en'""").fetchone() == \
        ("confirmed", "Zz Renamed", None)
    detail = api.get("/v1/admin/labels/dim_agent/zz901", headers=adm).json()
    fields = [(h["target_table"], h["field_name"], h["new_value"]) for h in detail["history"]]
    assert ("meta.label_override", "source_label_at_confirm", "Zz Renamed") in fields
    assert ("meta.label_override", "state", "confirmed") in fields


def test_confirmed_translation_reaches_the_query_api(api, adm, owner, client, token):
    """Agent 101 of the test data: its English name in the members answer is the confirmed translation, and the
    source text again while the translation is pending."""
    source = next(e for e in api.get("/v1/admin/labels", headers=adm, params={"dimension": "dim_agent"}).json()["entries"]
                  if e["key"] == "101")["source_text"]
    path = "/v1/dimensions/agent/members?metric=M-C09&attributes=agent_name_en&attributes=agent_name_ar"
    sup = {"Authorization": token("sup1", roles=("supervisor",))}

    def name(lang):
        m = next(x for x in client.get(path, headers=sup).json()["members"] if x["member"] == "101")
        return m[f"agent_name_{lang}"]
    try:
        assert name("en") == source
        assert _set(api, adm, "dim_agent", "101", "en", "Zz Translated", source).status_code == 200
        assert name("en") == "Zz Translated" and name("ar") != "Zz Translated"
        owner.execute("update meta.label_override set state = 'pending_reconfirm' where src_natural_key = '101'")
        assert name("en") == source
    finally:
        _cleanup(owner, ["101"])


# ---------------------------------------------------------------- supervisor marks
def _agent(api, adm, no="zz901"):
    return next(a for a in api.get("/v1/admin/agents", headers=adm).json()["agents"] if a["agent_no"] == no)


def _mark(api, adm, valid_from, expected, valid_to=None, reason="appointed shift supervisor, memo 41/2026"):
    return api.post("/v1/admin/agents/zz901/marks", headers=adm,
                    json={"valid_from": valid_from, "valid_to": valid_to, "expected_effective_from": expected,
                          "reason": reason})


def test_mark_from_before_the_latest_version(api, adm, owner, members):
    a = _agent(api, adm)
    assert a["role_code"] == "call_taker" and a["marks"] == []
    catch_up = dt.datetime.fromisoformat(a["catch_up_from"])
    assert catch_up == V2_FROM + dt.timedelta(seconds=1)

    asked = (NOW - dt.timedelta(days=5)).isoformat()
    wrong = _mark(api, adm, asked, asked)                         # the page must show the catch-up point, not the ask
    assert wrong.status_code == 409 and dt.datetime.fromisoformat(wrong.json()["detail"]["effective_from"]) == catch_up
    r = _mark(api, adm, asked, a["catch_up_from"])
    assert r.status_code == 200, r.text
    body = r.json()
    row = owner.execute("""select role_code, valid_from, nullif(valid_to, 'infinity'), requested_from, changed_by, cleared_by
                             from meta.agent_role_override where override_id = %s""", (body["override_id"],)).fetchone()
    assert row[:3] == ("supervisor", catch_up, None)
    assert row[3] == NOW - dt.timedelta(days=5) and row[4:] == ("id-adm1", None)
    assert _agent(api, adm)["marks"][0]["override_id"] == body["override_id"]

    later = (NOW + dt.timedelta(days=1)).isoformat()
    overlap = _mark(api, adm, later, later)
    assert overlap.status_code == 400 and overlap.json()["detail"]["override_id"] == body["override_id"]

    end = f"/v1/admin/agents/zz901/marks/{body['override_id']}/end"
    early = api.post(end, headers=adm, json={"valid_to": (V2_FROM - dt.timedelta(hours=1)).isoformat(), "reason": "x"})
    assert early.status_code == 400
    assert api.post(end, headers=adm, json={"reason": ""}).status_code == 400
    done = api.post(end, headers=adm, json={"reason": "back to call taking"})
    assert done.status_code == 200, done.text
    assert owner.execute("select cleared_by from meta.agent_role_override where override_id = %s",
                         (body["override_id"],)).fetchone()[0] == "id-adm1"
    assert api.post(end, headers=adm, json={"reason": "stale page"}).status_code == 409
    assert _agent(api, adm)["marks"] == []                         # ended: no longer open or coming

    detail = api.get("/v1/admin/agents/zz901", headers=adm).json()
    assert [m["override_id"] for m in detail["marks"]] == [body["override_id"]] and detail["marks"][0]["valid_to"]
    assert [v["valid_to"] is None for v in detail["versions"]] == [True, False]
    fields = sorted(((h["field_name"], h["old_value"]) for h in detail["history"]), key=lambda f: (f[0], f[1] or ""))
    assert fields == [("requested_from", None), ("role_code", None), ("valid_from", None), ("valid_to", None),
                      ("valid_to", "infinity")]


def test_coming_mark_with_an_end(api, adm, members):
    start, stop = NOW + dt.timedelta(days=1), NOW + dt.timedelta(days=3)
    assert _mark(api, adm, start.isoformat(), start.isoformat(), valid_to=start.isoformat()).status_code == 400
    r = _mark(api, adm, start.isoformat(), start.isoformat(), valid_to=stop.isoformat())
    assert r.status_code == 200 and r.json()["requested_from"] is None
    coming = _agent(api, adm)["marks"]
    assert len(coming) == 1 and dt.datetime.fromisoformat(coming[0]["valid_to"]) == stop
    assert api.post("/v1/admin/agents/zz901/marks", headers=adm,
                    json={"valid_from": "2026-12-01T00:00:00", "expected_effective_from": "2026-12-01T00:00:00",
                          "reason": "x"}).status_code == 400                 # no time zone


def test_unknowns_and_roles(api, adm, token, members):
    assert api.get("/v1/admin/agents/zz999", headers=adm).json()["error"] == "agent_unknown"
    assert api.post("/v1/admin/agents/zz901/marks/999999999/end", headers=adm,
                    json={"reason": "x"}).json()["error"] == "mark_unknown"
    assert api.get("/v1/admin/labels/dim_agent/zz999", headers=adm).json()["error"] == "member_unknown"
    r = api.get("/v1/admin/agents", headers={"Authorization": token("sup1")})
    assert r.status_code == 403 and r.json()["error"] == "admin_only"


def test_no_mark_without_its_audit_row(api, adm, owner, members, monkeypatch):
    a = _agent(api, adm)

    def broken(*args, **kwargs):
        raise psycopg.errors.InsufficientPrivilege("simulated")
    monkeypatch.setattr(admin, "_access_row", broken)
    r = _mark(api, adm, a["catch_up_from"], a["catch_up_from"])
    assert r.status_code == 500 and r.json()["error"] == "audit_unavailable"
    assert owner.execute("select count(*) from meta.agent_role_override where agent_no = 'zz901'").fetchone()[0] == 0
    assert owner.execute("""select count(*) from audit.reference_data_change_log
                             where target_table = 'meta.agent_role_override' and target_key like '%|zz901|%'""").fetchone()[0] == 0


def test_cancel_a_mark_not_started(api, adm, owner, members):
    """Cancelled before its start: no version, the row stays, its time is free again; once started, end only."""
    start = NOW + dt.timedelta(days=1)
    first = _mark(api, adm, start.isoformat(), start.isoformat()).json()["override_id"]
    url = f"/v1/admin/agents/zz901/marks/{first}/cancel"
    assert api.post(url, headers=adm, json={"reason": ""}).status_code == 400
    r = api.post(url, headers=adm, json={"reason": "entered for the wrong agent"})
    assert r.status_code == 200, r.text
    assert owner.execute("select cancelled_by from meta.agent_role_override where override_id = %s",
                         (first,)).fetchone()[0] == "id-adm1"
    assert api.post(url, headers=adm, json={"reason": "again"}).status_code == 409
    assert api.post(f"/v1/admin/agents/zz901/marks/{first}/end", headers=adm,
                    json={"reason": "x"}).status_code == 409
    assert _agent(api, adm)["marks"] == []
    # The same time can take the corrected mark
    second = _mark(api, adm, start.isoformat(), start.isoformat())
    assert second.status_code == 200, second.text
    detail = api.get("/v1/admin/agents/zz901", headers=adm).json()
    assert {m["override_id"]: bool(m["cancelled_at"]) for m in detail["marks"]} == {first: True,
                                                                                    second.json()["override_id"]: False}
    assert ("cancelled_at", None) in {(h["field_name"], h["old_value"]) for h in detail["history"]}

    # A started mark cannot be cancelled -- the guard decides by the clock
    a = _agent(api, adm)
    started = owner.execute("""insert into meta.agent_role_override (site_code, src_system, agent_no, role_code,
                                   valid_from, valid_to, changed_by, reason)
                               values ('MKK', 'icp', 'zz901', 'supervisor', %s, %s, 'zz-test', 'zz')
                               returning override_id""",
                            (dt.datetime.fromisoformat(a["catch_up_from"]), NOW - dt.timedelta(hours=1))).fetchone()[0]
    refused = api.post(f"/v1/admin/agents/zz901/marks/{started}/cancel", headers=adm, json={"reason": "x"})
    assert refused.status_code == 400 and "can only be ended" in refused.json()["message"]
