"""The administration API against a test database, as a login in oss911_admin_svc (OSS911_SVC_TEST_ADMIN_DSN; built by
tools/svc_testdb.sh): the role the API runs as in production, so a grant the API lacks fails here.

Covers step 11 block one: who may use it, that every request leaves an access row, the run status page with
Prometheus answering and not answering, and M-01's two writes -- their contract rules, their "as shown" check, their
change log, and that a change does not survive a failed audit row. Each test restores what it changed.
"""

from __future__ import annotations

import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg
import pytest

from oss911_svc import admin

SOURCE = "icp_cdr_voice"          # contract default lookback 15 minutes; no midnight_skip_minutes


@pytest.fixture(scope="session")
def admin_dsn():
    value = os.environ.get("OSS911_SVC_TEST_ADMIN_DSN")
    if not value:
        pytest.skip("OSS911_SVC_TEST_ADMIN_DSN is not set: no test database")
    return value


@pytest.fixture(scope="session")
def prometheus():
    """A stand-in Prometheus: two alerts and the heartbeat, and the per-source thresholds."""
    alerts = {"status": "success", "data": {"alerts": [
        {"labels": {"alertname": "OSS911Heartbeat", "severity": "heartbeat"}, "state": "firing",
         "activeAt": "2026-12-01T00:00:00Z", "annotations": {"summary": "Heartbeat"}},
        {"labels": {"alertname": "OSS911QuarantineWaiting", "severity": "notify", "source_id": SOURCE},
         "state": "firing", "activeAt": "2026-12-01T01:00:00Z", "annotations": {"summary": "2 batches wait"}},
        {"labels": {"alertname": "OSS911ClosingBehind", "severity": "page", "mart_table": "mart.x"},
         "state": "pending", "activeAt": "2026-12-01T02:00:00Z", "annotations": {"summary": "behind"}}]}}
    thresholds = {"status": "success", "data": {"resultType": "vector", "result": [
        {"metric": {"__name__": "oss911_threshold", "signal": "source_last_success_age_seconds", "source_id": SOURCE},
         "value": [0, "1800"]},
        {"metric": {"__name__": "oss911_threshold", "signal": "source_consecutive_failures", "source_id": SOURCE},
         "value": [0, "3"]}]}}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):   # noqa: N802
            body = alerts if self.path.startswith("/api/v1/alerts") else thresholds
            data = json.dumps(body).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()


def _client(admin_dsn, verifier, prometheus_url):
    from fastapi.testclient import TestClient
    return TestClient(admin.create_app(verifier=verifier, prometheus_url=prometheus_url,
                                       connect=lambda: psycopg.connect(admin_dsn, prepare_threshold=None)))


@pytest.fixture()
def api(admin_dsn, verifier, prometheus):
    return _client(admin_dsn, verifier, prometheus)


@pytest.fixture()
def db(admin_dsn):
    with psycopg.connect(admin_dsn, autocommit=True) as conn:
        yield conn


@pytest.fixture()
def adm(token):
    return {"Authorization": token("adm1", roles=("admin",))}


def _held(db, name="lookback_minutes"):
    row = db.execute("select param_value from meta.source_runtime_param where source_id = %s and param_name = %s",
                     (SOURCE, name)).fetchone()
    return row[0] if row else None


def _last_access(db, subject):
    return db.execute("""select role_code, action, object_ref, client_kind, request_digest from audit.access_log
                          where user_principal = %s order by occurred_at desc, access_id desc limit 1""",
                      (subject,)).fetchone()


@pytest.fixture()
def clean_param(db):
    """Leave the source as found: its hot-tuned values and its enabled flag."""
    before = dict(db.execute("select param_name, param_value from meta.source_runtime_param where source_id = %s",
                             (SOURCE,)).fetchall())
    enabled = db.execute("select enabled from meta.source_contract where source_id = %s", (SOURCE,)).fetchone()[0]
    yield
    db.execute("delete from meta.source_runtime_param where source_id = %s", (SOURCE,))
    for k, v in before.items():
        db.execute("insert into meta.source_runtime_param (source_id, param_name, param_value, updated_by) "
                   "values (%s, %s, %s, 'test-restore')", (SOURCE, k, v))
    db.execute("update meta.source_contract set enabled = %s where source_id = %s", (enabled, SOURCE))


# ---------------------------------------------------------------- who may use it
@pytest.mark.parametrize("user,role", [("sup1", "supervisor"), ("ct101", "call_taker"), ("disp1", "dispatcher")])
def test_other_roles_refused_and_audited(api, db, token, user, role):
    r = api.get("/v1/admin/sources", headers={"Authorization": token(user, roles=(role,))})
    assert r.status_code == 403 and r.json()["error"] == "admin_only"
    assert _last_access(db, f"id-{user}")[:3] == (role, "admin", "/v1/admin/sources")


def test_no_token(api):
    assert api.get("/v1/admin/status").status_code == 401


def test_two_roles_refused(api, db, token):
    r = api.get("/v1/admin/status", headers={"Authorization": token("adm2", roles=("admin", "supervisor"))})
    assert r.status_code == 403 and r.json()["error"] == "role_ambiguous"
    assert _last_access(db, "id-adm2")[0] == "none"


# ---------------------------------------------------------------- reads
def test_status_with_prometheus(api, db, adm):
    r = api.get("/v1/admin/status", headers=adm)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["alerts"]["available"] is True
    names = [a["name"] for a in body["alerts"]["items"]]
    assert "OSS911Heartbeat" not in names                     # always firing by design: not an alert to show
    assert names[0] == "OSS911QuarantineWaiting"              # firing before pending
    src = {s["source_id"]: s for s in body["sources"]}
    assert set(src) >= {"icp_cdr_voice", "icp_reference", "icp_agent_session", "icp_agent_day"}
    assert src[SOURCE]["thresholds"] == {"source_last_success_age_seconds": 1800.0, "source_consecutive_failures": 3.0}
    assert src[SOURCE]["alerts"] == ["OSS911QuarantineWaiting"]
    assert src[SOURCE]["last_run"]["outcome"] in ("success", "partial", "failed")
    assert any(c["latest_closed"] for c in body["closing"])
    assert _last_access(db, "id-adm1")[:3] == ("admin", "admin", "/v1/admin/status")


def test_status_without_prometheus(admin_dsn, verifier, adm):
    """Alert states unknown is said as such -- never shown as "no alerts" -- and the facts are still there."""
    api = _client(admin_dsn, verifier, "http://127.0.0.1:9")
    body = api.get("/v1/admin/status", headers=adm).json()
    assert body["alerts"]["available"] is False and body["alerts"]["error"] and body["alerts"]["items"] == []
    assert len(body["sources"]) >= 4 and all(s["thresholds"] == {} for s in body["sources"])


def test_source_detail(api, adm):
    r = api.get(f"/v1/admin/sources/{SOURCE}", headers=adm)
    assert r.status_code == 200, r.text
    body = r.json()
    assert [p["name"] for p in body["params"]] == ["lookback_minutes"]
    p = body["params"][0]
    assert (p["default"], p["min"], p["max"], p["raise_only"]) == (15, 15, 1440, True)
    assert body["runs"] and body["definition"]["source_id"] == SOURCE
    assert body["schedule"]


def test_unknown_source(api, adm):
    r = api.get("/v1/admin/sources/no_such_source", headers=adm)
    assert r.status_code == 404 and r.json()["error"] == "source_unknown"


# ---------------------------------------------------------------- M-01 hot tuning
def test_set_and_remove_param(api, db, adm, clean_param):
    db.execute("delete from meta.source_runtime_param where source_id = %s", (SOURCE,))
    r = api.post(f"/v1/admin/sources/{SOURCE}/params/lookback_minutes", headers=adm,
                 json={"value": "30", "expected": None, "reason": "ICP late by up to 25 minutes this week"})
    assert r.status_code == 200, r.text
    assert _held(db) == "30"
    log = db.execute("""select param_name, old_value, new_value, changed_by, changed_by_display, reason, client_kind
                          from audit.runtime_param_change_log where source_id = %s
                         order by change_id desc limit 1""", (SOURCE,)).fetchone()
    assert log == ("lookback_minutes", None, "30", "id-adm1", "adm1", "ICP late by up to 25 minutes this week", "portal")
    access = _last_access(db, "id-adm1")
    assert access[:2] == ("admin", "admin") and access[2].endswith("/params/lookback_minutes") and access[4]
    detail = api.get(f"/v1/admin/sources/{SOURCE}", headers=adm).json()
    assert detail["params"][0]["override"] == "30" and detail["params"][0]["effective"] == 30
    assert detail["changes"][0]["new_value"] == "30"

    r = api.post(f"/v1/admin/sources/{SOURCE}/params/lookback_minutes", headers=adm,
                 json={"value": None, "expected": "30", "reason": "ICP back to normal"})
    assert r.status_code == 200, r.text
    assert _held(db) is None


def test_param_changed_meanwhile(api, db, adm, clean_param):
    db.execute("delete from meta.source_runtime_param where source_id = %s", (SOURCE,))
    db.execute("insert into meta.source_runtime_param (source_id, param_name, param_value, updated_by) "
               "values (%s, 'lookback_minutes', '20', 'someone')", (SOURCE,))
    r = api.post(f"/v1/admin/sources/{SOURCE}/params/lookback_minutes", headers=adm,
                 json={"value": "30", "expected": None, "reason": "as shown on a stale page"})
    assert r.status_code == 409 and r.json()["error"] == "changed_meanwhile"
    assert r.json()["detail"]["current"] == "20" and _held(db) == "20"


def test_param_refused_by_contract_rules(api, db, adm, clean_param):
    db.execute("delete from meta.source_runtime_param where source_id = %s", (SOURCE,))
    r = api.post(f"/v1/admin/sources/{SOURCE}/params/lookback_minutes", headers=adm,
                 json={"value": "10", "expected": None, "reason": "fewer requests"})
    assert r.status_code == 400 and r.json()["error"] == "param_invalid"
    assert "only be raised" in r.json()["detail"]["problems"][0]
    for name, value in (("midnight_skip_minutes", "30"), ("enabled", "1"), ("batch_size", "5")):
        r = api.post(f"/v1/admin/sources/{SOURCE}/params/{name}", headers=adm,
                     json={"value": value, "expected": None, "reason": "try"})
        assert r.status_code == 400 and r.json()["error"] == "param_invalid", name
    assert _held(db) is None
    assert _last_access(db, "id-adm1")[1] == "admin"           # refusals are audited


@pytest.mark.parametrize("reason", ["", "   "])
def test_reason_required(api, db, adm, clean_param, reason):
    db.execute("delete from meta.source_runtime_param where source_id = %s", (SOURCE,))
    r = api.post(f"/v1/admin/sources/{SOURCE}/params/lookback_minutes", headers=adm,
                 json={"value": "30", "expected": None, "reason": reason})
    assert r.status_code == 400 and r.json()["error"] == "request_invalid"
    assert _held(db) is None


def test_no_change_without_its_audit_row(api, db, adm, clean_param, monkeypatch):
    """The change, its change log row and its access row commit together: no access row, no change."""
    db.execute("delete from meta.source_runtime_param where source_id = %s", (SOURCE,))
    n = db.execute("select count(*) from audit.runtime_param_change_log").fetchone()[0]

    def broken(*args, **kwargs):
        raise psycopg.errors.InsufficientPrivilege("simulated")
    monkeypatch.setattr(admin, "_access_row", broken)
    r = api.post(f"/v1/admin/sources/{SOURCE}/params/lookback_minutes", headers=adm,
                 json={"value": "30", "expected": None, "reason": "audit will fail"})
    assert r.status_code == 500 and r.json()["error"] == "audit_unavailable"
    assert _held(db) is None
    assert db.execute("select count(*) from audit.runtime_param_change_log").fetchone()[0] == n


# ---------------------------------------------------------------- M-01 start / stop
def test_stop_and_start(api, db, adm, clean_param):
    db.execute("update meta.source_contract set enabled = true where source_id = %s", (SOURCE,))
    r = api.post(f"/v1/admin/sources/{SOURCE}/enabled", headers=adm,
                 json={"enabled": False, "expected": True, "reason": "ICP maintenance window 22:00-23:00"})
    assert r.status_code == 200, r.text
    assert db.execute("select enabled from meta.source_contract where source_id = %s", (SOURCE,)).fetchone()[0] is False
    log = db.execute("""select param_name, old_value, new_value from audit.runtime_param_change_log
                         where source_id = %s order by change_id desc limit 1""", (SOURCE,)).fetchone()
    assert log == ("enabled", "true", "false")

    stale = api.post(f"/v1/admin/sources/{SOURCE}/enabled", headers=adm,
                     json={"enabled": False, "expected": True, "reason": "again, from a stale page"})
    assert stale.status_code == 409 and stale.json()["error"] == "changed_meanwhile"

    r = api.post(f"/v1/admin/sources/{SOURCE}/enabled", headers=adm,
                 json={"enabled": True, "expected": False, "reason": "maintenance over"})
    assert r.status_code == 200
    assert db.execute("select enabled from meta.source_contract where source_id = %s", (SOURCE,)).fetchone()[0] is True
