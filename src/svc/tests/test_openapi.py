"""The committed contract matches the code (DD-99: the deployment checks the same with oss911-svc-openapi --check)."""

from pathlib import Path

from oss911_svc.openapi import document

COMMITTED = Path(__file__).resolve().parents[3] / "contracts" / "openapi" / "v1.json"


def test_committed_openapi_matches_the_code():
    assert COMMITTED.read_text(encoding="utf-8") == document(), (
        "contracts/openapi/v1.json is stale: regenerate it with oss911-svc-openapi > contracts/openapi/v1.json")


ADMIN = COMMITTED.with_name("admin-v1.json")


def test_committed_admin_openapi_matches_the_code():
    assert ADMIN.read_text(encoding="utf-8") == document(admin_api=True), (
        "contracts/openapi/admin-v1.json is stale: regenerate it with oss911-svc-openapi --admin")


def test_the_two_apis_do_not_share_a_path():
    """The front end routes /v1/admin/ to the administration API and the rest of /v1/ to the query API."""
    import json
    query, adm = json.loads(document())["paths"], json.loads(document(admin_api=True))["paths"]
    assert all(p.startswith("/v1/admin/") for p in adm)
    assert not any(p.startswith("/v1/admin") for p in query)
