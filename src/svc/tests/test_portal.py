"""The portal's static file program (oss911_svc.portal): routing, caching, confinement and the security headers."""

from __future__ import annotations

import pytest
from starlette.testclient import TestClient

from oss911_svc.config import ConfigError
from oss911_svc.portal import PortalSettings, content_security_policy, create_app

AUTHORITY = "http://127.0.0.1:8080/realms/oss911"


@pytest.fixture()
def release(tmp_path):
    root = tmp_path / "releases" / "abc"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text("<!doctype html><title>portal</title>")
    (root / "assets" / "index-1234.js").write_text("console.log(1)")
    (root / "assets" / "font-1.woff2").write_bytes(b"wOF2")
    (root / "third-party-notices.txt").write_text("notices")
    (root / ".hidden").write_text("secret")
    (tmp_path / "outside.txt").write_text("outside")
    current = tmp_path / "current"
    current.symlink_to(root)
    return current


@pytest.fixture()
def client(release):
    return TestClient(create_app(PortalSettings(str(release), AUTHORITY, "oss911-portal")))


def test_routes_of_the_application_get_the_page(client):
    for path in ("/", "/reports", "/reports/R-01", "/auth/callback?code=x&state=y"):
        r = client.get(path)
        assert r.status_code == 200, path
        assert r.text.startswith("<!doctype html>")
        assert r.headers["cache-control"] == "no-cache"
        assert r.headers["content-type"].startswith("text/html")


def test_assets_are_immutable_and_typed(client):
    r = client.get("/assets/index-1234.js")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert r.headers["content-type"].startswith("text/javascript")
    assert client.get("/assets/font-1.woff2").headers["content-type"] == "font/woff2"


def test_other_files_are_revalidated(client):
    r = client.get("/third-party-notices.txt")
    assert r.status_code == 200 and r.text == "notices"
    assert r.headers["cache-control"] == "no-cache"


def test_missing_files_are_404_not_the_page(client):
    for path in ("/assets/gone-1.js", "/assets/sub", "/missing.css", "/favicon.ico"):
        r = client.get(path)
        assert r.status_code == 404, path
        assert "doctype" not in r.text


def test_api_paths_are_a_routing_fault(client):
    for path in ("/v1", "/v1/me", "/v1/reports/R-01"):
        r = client.get(path)
        assert r.status_code == 404, path
        assert r.json()["error"] == "not_found"


def test_nothing_outside_the_release_and_no_dot_files(client):
    for path in ("/.hidden", "/assets/../.hidden", "/%2e%2e/outside.txt", "/..%2foutside.txt", "/assets/..%5c..%5coutside.txt"):
        r = client.get(path)
        assert r.status_code in (404,) or (r.status_code == 200 and r.text.startswith("<!doctype")), path
        assert "secret" not in r.text and "outside" not in r.text, path


def test_only_get_and_head(client):
    assert client.head("/").status_code == 200
    assert client.post("/").status_code == 405
    assert client.put("/assets/index-1234.js").status_code == 405


def test_runtime_config(client):
    r = client.get("/config.json")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"
    assert r.json() == {"oidc": {"authority": AUTHORITY, "client_id": "oss911-portal", "redirect_path": "/auth/callback"},
                        "api_base": "/v1"}


def test_security_headers_on_every_answer(client):
    for path in ("/", "/assets/index-1234.js", "/config.json", "/missing.css", "/v1/me"):
        h = client.get(path).headers
        csp = h["content-security-policy"]
        assert "script-src 'self'" in csp and "style-src 'self'" in csp, path
        assert "unsafe-inline" not in csp and "unsafe-eval" not in csp, path
        assert "connect-src 'self' http://127.0.0.1:8080;" in csp, path
        assert h["x-content-type-options"] == "nosniff"
        assert h["x-frame-options"] == "DENY"
        assert h["referrer-policy"] == "no-referrer"


def test_policy_names_only_the_realm_origin():
    assert "connect-src 'self' https://sso.example:8443;" in content_security_policy("https://sso.example:8443/realms/x")
    with pytest.raises(ConfigError):
        content_security_policy("sso.example/realms/x")


def test_a_release_without_index_is_refused(tmp_path):
    with pytest.raises(ConfigError):
        create_app(PortalSettings(str(tmp_path), AUTHORITY, "oss911-portal"))


def test_settings_from_portal_conf(tmp_path, monkeypatch):
    (tmp_path / "portal.conf").write_text(
        "# comment\nPORTAL_ROOT=/opt/oss911/portal/current\nPORTAL_OIDC_AUTHORITY=" + AUTHORITY + "/\n"
        "PORTAL_OIDC_CLIENT=oss911-portal\n")
    monkeypatch.setenv("OSS911_ETC", str(tmp_path))
    s = PortalSettings.load()
    assert s.root == "/opt/oss911/portal/current" and s.oidc_authority == AUTHORITY
    (tmp_path / "portal.conf").write_text("PORTAL_ROOT=/x\n")
    with pytest.raises(ConfigError):
        PortalSettings.load()
