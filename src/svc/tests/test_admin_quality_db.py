"""M-03 through the administration API against a test database (step 11 block two, change 0022).

The API runs as a login in oss911_admin_svc (OSS911_SVC_TEST_ADMIN_DSN), the role it has in production; the batches,
raw rows, field visibility rows and clarification items the tests need are made by the owner (OSS911_SVC_TEST_AUDIT_DSN)
-- the administration path can make none of them, which is part of what is tested. Everything made is removed again.

Covers: the quarantine list and a batch's impact (days and their closing state, core tables, metrics from the lineage
dbt recorded); the rows masked by the field visibility matrix, their audit row naming the fields shown, and no way
into raw but the function; release and discard -- basis and reason, final, "as shown", nothing without its audit row;
the clarification queue's order and transitions, and that the console's transition table is the database guard's.
"""

from __future__ import annotations

import datetime as dt
import os
import uuid
from zoneinfo import ZoneInfo

import psycopg
import pytest
from psycopg.types.json import Jsonb

from oss911_svc import admin, admin_quality

SOURCE = "icp_cdr_voice"
UTC = dt.timezone.utc
TODAY = dt.datetime.now(ZoneInfo("Asia/Riyadh")).date()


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
def db(admin_dsn):
    with psycopg.connect(admin_dsn, autocommit=True) as conn:
        yield conn


@pytest.fixture()
def owner(owner_dsn):
    with psycopg.connect(owner_dsn, autocommit=True) as conn:
        yield conn


@pytest.fixture()
def adm(token):
    return {"Authorization": token("adm1", roles=("admin",))}


def _utc(day: dt.date, hour: int) -> str:
    return (dt.datetime.combine(day, dt.time()) + dt.timedelta(hours=hour)).strftime("%Y-%m-%d %H:%M:%S")


@pytest.fixture()
def batches(owner):
    """Three pending batches of the CDR source: one on a day closed beyond the correction window (20 days back), one
    spanning three days inside it, one today (open). The first holds three raw rows. The field visibility matrix shows
    the admin role CALLID and CALLTYPE of raw.icp_cdr_voice, not CALLERNO."""
    run = uuid.uuid4()
    windows = {1: (_utc(TODAY - dt.timedelta(days=20), 10), _utc(TODAY - dt.timedelta(days=20), 11)),
               2: (_utc(TODAY - dt.timedelta(days=4), 20), _utc(TODAY - dt.timedelta(days=2), 20)),
               3: (_utc(TODAY, 0), _utc(TODAY, 0)[:-2] + "05")}
    owner.execute("select meta.ensure_monthly_partitions('raw.icp_cdr_voice', current_date, current_date)")
    for seq, (start, end) in windows.items():
        rows = 3 if seq == 1 else 0
        owner.execute("""insert into meta.ingest_batch (run_id, batch_seq, source_id, mode, window_from, window_to,
                                                        row_count, rows_written, contract_version)
                         values (%s, %s, %s, 'incremental', %s, %s, %s, %s, 1)""",
                      (run, seq, SOURCE, start, end, rows + 1, rows))
        for i in range(rows):
            payload = {"CALLID": f"zzq{i}", "CALLIDNUM": "1", "CALLERNO": f"05550000{i}", "CALLTYPE": "99"}
            owner.execute("""insert into raw.icp_cdr_voice (callid, callidnum, callerno, calltype, payload, run_id,
                                                            batch_seq, contract_version, content_hash)
                             values (%s, '1', %s, '99', %s, %s, %s, 1, sha256(%s::bytea))""",
                          (f"zzq{i}", f"05550000{i}", Jsonb(payload), run, seq,
                           f"zzq{i}".encode()))
        owner.execute("insert into meta.quarantine_batch (run_id, batch_seq, failure_reason, row_count) "
                      "values (%s, %s, %s, %s)", (run, seq, f"zz test reason {seq}", rows + 1))
    owner.execute("""insert into meta.field_visibility (role_code, table_ref, column_ref, is_visible, changed_by)
                     values ('admin', 'raw.icp_cdr_voice', 'callid', true, 'zz-test'),
                            ('admin', 'raw.icp_cdr_voice', 'calltype', true, 'zz-test'),
                            ('admin', 'raw.icp_cdr_voice', 'callerno', false, 'zz-test')
                     on conflict do nothing""")
    yield str(run)
    owner.execute("delete from raw.icp_cdr_voice where run_id = %s", (run,))
    owner.execute("delete from meta.quarantine_batch where run_id = %s", (run,))
    owner.execute("delete from meta.ingest_batch where run_id = %s", (run,))
    owner.execute("delete from meta.field_visibility where changed_by = 'zz-test'")


@pytest.fixture()
def items(owner):
    """Three open clarification items of a test source and one of the CDR source; removed with their log rows."""
    ids = [owner.execute("""insert into meta.clarification_queue (source_id, src_column, src_value, impacted_rows)
                            values (%s, 'ZZCOL', %s, %s) returning item_id""", (src, val, n)).fetchone()[0]
           for src, val, n in [("zz_none", "a", 5), (SOURCE, "b", 5), ("zz_none", "c", 900), ("zz_none", "d", 1)]]
    yield ids
    owner.execute("delete from audit.clarification_change_log where item_id = any (%s)", (ids,))
    owner.execute("delete from meta.clarification_queue where item_id = any (%s)", (ids,))


def _last_access(db, subject="id-adm1"):
    return db.execute("""select object_ref, row_count, sensitive_fields from audit.access_log
                          where user_principal = %s order by occurred_at desc, access_id desc limit 1""",
                      (subject,)).fetchone()


# ---------------------------------------------------------------- quarantine: list and impact
def test_list_pending(api, adm, batches):
    r = api.get("/v1/admin/quarantine", headers=adm, params={"source_id": SOURCE})
    assert r.status_code == 200, r.text
    mine = [b for b in r.json()["batches"] if b["run_id"] == batches]
    assert [b["batch_seq"] for b in mine] == [1, 2, 3]
    assert mine[0]["failure_reason"] == "zz test reason 1" and mine[0]["rows_written"] == 3
    assert mine[0]["state"] == "pending" and mine[0]["handled"] is None


def test_impact(api, adm, db, batches):
    lineage = dict(db.execute("select core_table, raw_table from meta.raw_lineage where raw_table = 'raw.icp_cdr_voice'"
                              ).fetchall())
    assert {"core.fact_call_leg", "core.fact_call"} <= set(lineage), "dbt has not recorded the lineage (change 0022)"

    one = api.get(f"/v1/admin/quarantine/{batches}/1", headers=adm).json()
    imp = one["impact"]
    assert imp["lineage_known"] and imp["raw_table"] == "raw.icp_cdr_voice" and imp["rows"] == 3
    assert {"core.fact_call_leg", "core.fact_call"} <= set(imp["core_tables"])
    assert "M-C01" in {m["metric_code"] for m in imp["metrics"]}
    assert "mart.calls__day__volume" in imp["mart_tables"]
    assert [d["day"] for d in imp["days"]] == [str(TODAY - dt.timedelta(days=20))]
    volume = {m["mart_table"]: m for m in imp["days"][0]["marts"]}["mart.calls__day__volume"]
    assert volume["state"] == "frozen" and volume["close_version"] >= 1

    # 20:00 UTC four days back to 20:00 UTC two days back = 23:00 Riyadh to 23:00 Riyadh: three days, all closed
    # inside the correction window (the test database closes every day up to yesterday)
    two = api.get(f"/v1/admin/quarantine/{batches}/2", headers=adm).json()["impact"]["days"]
    assert [d["day"] for d in two] == [str(TODAY - dt.timedelta(days=n)) for n in (4, 3, 2)]
    assert {m["state"] for d in two for m in d["marts"] if m["mart_table"] == "mart.calls__day__volume"} == {"correctable"}

    three = api.get(f"/v1/admin/quarantine/{batches}/3", headers=adm).json()["impact"]["days"]
    assert [d["day"] for d in three] == [str(TODAY)]
    assert {m["state"] for m in three[0]["marts"]} == {"open"}


def test_unknown_batch(api, adm):
    r = api.get(f"/v1/admin/quarantine/{uuid.uuid4()}/1", headers=adm)
    assert r.status_code == 404 and r.json()["error"] == "batch_unknown"
    assert api.get("/v1/admin/quarantine/not-a-uuid/1", headers=adm).status_code == 400


# ---------------------------------------------------------------- quarantine: rows, masked and audited
def test_rows_masked_and_audited(api, adm, db, batches):
    r = api.get(f"/v1/admin/quarantine/{batches}/1/rows", headers=adm)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total"] == 3 and [x["row_no"] for x in body["rows"]] == [1, 2, 3]
    assert body["visible_fields"] == ["CALLID", "CALLTYPE"]
    assert body["hidden_fields"] == ["CALLERNO", "CALLIDNUM"]
    assert all("CALLERNO" not in x["fields"] and "0555" not in str(x) for x in body["rows"])
    assert _last_access(db) == (f"/v1/admin/quarantine/{batches}/1/rows?offset=0&limit=100", 3, ["CALLID", "CALLTYPE"])

    page = api.get(f"/v1/admin/quarantine/{batches}/1/rows", headers=adm, params={"offset": 2, "limit": 2}).json()
    assert [x["row_no"] for x in page["rows"]] == [3]
    assert api.get(f"/v1/admin/quarantine/{batches}/1/rows", headers=adm,
                   params={"limit": admin_quality.ROWS_MAX + 1}).status_code == 400


def test_no_way_into_raw_but_the_function(db, batches):
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        db.execute("select payload from raw.icp_cdr_voice limit 1")
    # A batch that is not in quarantine cannot be read through the function either
    other = db.execute("select run_id from meta.ingest_batch b where not exists (select 1 from meta.quarantine_batch q "
                       "where q.run_id = b.run_id and q.batch_seq = b.batch_seq) limit 1").fetchone()[0]
    with pytest.raises(psycopg.errors.NoDataFound):
        db.execute("select * from meta.quarantine_batch_rows(%s, 1, 10, 0)", (other,))


# ---------------------------------------------------------------- quarantine: release and discard
def test_release(api, adm, db, owner, batches):
    url = f"/v1/admin/quarantine/{batches}/1/release"
    assert api.post(url, headers=adm, json={"reason": "fixed"}).status_code == 400            # no basis
    assert api.post(url, headers=adm, json={"basis": "accepted", "reason": "  "}).status_code == 400
    r = api.post(url, headers=adm, json={"basis": "accepted", "reason": "CALLTYPE 99 confirmed by the vendor"})
    assert r.status_code == 200 and r.json()["state"] == "released"
    row = owner.execute("""select state, handling_basis, handled_by, handled_by_display, handling_reason, client_kind
                             from meta.quarantine_batch where run_id = %s and batch_seq = 1""", (batches,)).fetchone()
    assert row == ("released", "accepted", "id-adm1", "adm1", "CALLTYPE 99 confirmed by the vendor", "portal")
    # Final: a second decision from a page that still shows it pending is refused, and nothing changes
    again = api.post(f"/v1/admin/quarantine/{batches}/1/discard", headers=adm, json={"reason": "stale page"})
    assert again.status_code == 409 and again.json()["detail"]["current"] == "released"
    listed = api.get("/v1/admin/quarantine", headers=adm, params={"state": "handled", "source_id": SOURCE}).json()
    mine = [b for b in listed["batches"] if b["run_id"] == batches]
    assert mine[0]["handled"]["basis"] == "accepted" and mine[0]["handled"]["by"] == "adm1"


def test_discard(api, adm, owner, batches):
    r = api.post(f"/v1/admin/quarantine/{batches}/2/discard", headers=adm,
                 json={"reason": "duplicate delivery, the re-sweep has the day"})
    assert r.status_code == 200 and r.json()["state"] == "discarded"
    assert owner.execute("select state, handling_basis from meta.quarantine_batch where run_id = %s and batch_seq = 2",
                         (batches,)).fetchone() == ("discarded", None)
    # discard takes no basis
    assert api.post(f"/v1/admin/quarantine/{batches}/3/discard", headers=adm,
                    json={"reason": "x", "basis": "accepted"}).status_code == 400


def test_no_decision_without_its_audit_row(api, adm, owner, batches, monkeypatch):
    def broken(*args, **kwargs):
        raise psycopg.errors.InsufficientPrivilege("simulated")
    monkeypatch.setattr(admin, "_access_row", broken)
    r = api.post(f"/v1/admin/quarantine/{batches}/3/release", headers=adm, json={"basis": "resolved", "reason": "x"})
    assert r.status_code == 500 and r.json()["error"] == "audit_unavailable"
    assert owner.execute("select state from meta.quarantine_batch where run_id = %s and batch_seq = 3",
                         (batches,)).fetchone()[0] == "pending"


def test_other_roles_refused(api, token, batches):
    r = api.get(f"/v1/admin/quarantine/{batches}/1/rows", headers={"Authorization": token("sup1")})
    assert r.status_code == 403 and r.json()["error"] == "admin_only"


# ---------------------------------------------------------------- clarification queue
def test_queue_order(api, adm, items):
    got = [i for i in api.get("/v1/admin/clarifications", headers=adm).json()["items"] if i["item_id"] in items]
    # 900 rows first; of the two with 5, the one whose source feeds metrics first; then 1
    assert [i["item_id"] for i in got] == [items[2], items[1], items[0], items[3]]
    assert got[1]["lineage_known"] and "M-C01" in got[1]["metrics"]
    assert not got[0]["lineage_known"] and got[0]["metrics"] == []
    assert got[0]["next"] == ["asked", "answered", "closed"]


def test_transitions(api, adm, db, items):
    url = f"/v1/admin/clarifications/{items[0]}/status"
    r = api.post(url, headers=adm, json={"status": "asked", "expected": "open", "reason": "sent to ICP as Q40"})
    assert r.status_code == 200, r.text
    stale = api.post(url, headers=adm, json={"status": "answered", "expected": "open", "reason": "x"})
    assert stale.status_code == 409 and stale.json()["detail"]["current"] == "asked"
    assert api.post(url, headers=adm, json={"status": "open", "expected": "asked", "reason": "x"}).status_code == 400
    assert api.post(url, headers=adm, json={"status": "answered", "expected": "asked",
                                            "reason": "ICP: 99 is a test call type"}).status_code == 200
    assert api.post(url, headers=adm, json={"status": "closed", "expected": "answered",
                                            "reason": "mapping released in contract v5"}).status_code == 200
    detail = api.get(f"/v1/admin/clarifications/{items[0]}", headers=adm).json()
    assert detail["status"] == "closed" and detail["closed_at"] and detail["next"] == []
    assert [(h["old_status"], h["new_status"], h["changed_by"]) for h in detail["history"]] == [
        ("answered", "closed", "adm1"), ("asked", "answered", "adm1"), ("open", "asked", "adm1")]
    assert detail["history"][-1]["reason"] == "sent to ICP as Q40"
    closed = api.get("/v1/admin/clarifications", headers=adm, params={"closed": "true"}).json()["items"]
    assert items[0] in [i["item_id"] for i in closed]
    assert api.get("/v1/admin/clarifications/999999999", headers=adm).json()["error"] == "item_unknown"


def test_transition_table_is_the_guards(owner):
    """admin_quality.TRANSITIONS offers the console's buttons; the database guard decides. They must agree."""
    states = ["open", "asked", "answered", "closed"]
    with owner.transaction(force_rollback=True):
        for old in states:
            for new in states:
                if new == old:
                    continue
                item = owner.execute(
                    """insert into meta.clarification_queue (source_id, src_column, src_value, impacted_rows, status,
                                                             closed_at)
                       values ('zz_guard', 'X', 'x', 1, %s, case when %s = 'closed' then now() end)
                       returning item_id""", (old, old)).fetchone()[0]
                try:
                    with owner.transaction():
                        owner.execute("update meta.clarification_queue set status = %s, "
                                      "closed_at = case when %s = 'closed' then now() end where item_id = %s",
                                      (new, new, item))
                    allowed = True
                except psycopg.errors.RaiseException:
                    allowed = False
                assert allowed == (new in admin_quality.TRANSITIONS[old]), (old, new)
