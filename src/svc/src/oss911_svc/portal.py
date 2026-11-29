"""The portal's static files (DD-102): a second program of this package, with its own systemd unit (oss911-portal).

The portal is a built single-page application -- static files only, no Node in production. This program serves
them on 127.0.0.1; HAProxy puts it and the query API under one origin, by path (/v1/ to the API, the rest here),
so the browser never makes a cross-origin call to the API.

    portal.conf  0644  non-secret settings, written by 62-portal.yml:
                         PORTAL_ROOT             the release directory (.../portal/current): index.html, assets/, ...
                         PORTAL_OIDC_AUTHORITY   the realm, e.g. http://127.0.0.1:8080/realms/oss911
                         PORTAL_OIDC_CLIENT      the portal's public client in that realm (oss911-portal)

What it answers:
  * /config.json      the runtime settings of the front end (the realm, the client, the API's path): one build serves
                      every environment. Never cached
  * /assets/...       the bundler's output, named by content hash: cached for a year, immutable
  * any other file    (index.html, favicon.svg, third-party-notices.txt): revalidated on every use
  * /v1/...           404 in JSON: the API lives behind the same origin, a request for it reaching this program is a
                      routing fault, and answering it with the application page would hide that
  * anything else     a path without a file extension is a route of the application: index.html; with an extension
                      and no such file, 404
Only GET and HEAD. No directory listing, no dot files, nothing outside the release directory.

Every response carries a strict Content-Security-Policy: scripts, styles, fonts and images from this origin only,
no inline script or style of any kind (src/portal/src/antd-root.tsx explains how Ant Design is made to comply);
connections to this origin and to the realm (the token endpoint). Nothing is loaded from outside.
"""

from __future__ import annotations

import logging
import mimetypes
import os
from dataclasses import dataclass
from urllib.parse import urlsplit

from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, Response
from starlette.routing import Route

from .config import ConfigError, _read

log = logging.getLogger("oss911_svc.portal")

IMMUTABLE = "public, max-age=31536000, immutable"
REVALIDATE = "no-cache"
CALLBACK_PATH = "/auth/callback"   # the redirect URI registered on the realm's client (23-keycloak-realm.yml)
API_PREFIX = "/v1"

# Explicit, so that the answer does not depend on the host's mime.types
TYPES = {".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json",
         ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".txt": "text/plain",
         ".png": "image/png", ".ico": "image/vnd.microsoft.icon"}


@dataclass(frozen=True)
class PortalSettings:
    root: str
    oidc_authority: str
    oidc_client: str

    @classmethod
    def load(cls) -> PortalSettings:
        conf = _read("portal.conf")
        missing = [k for k in ("PORTAL_ROOT", "PORTAL_OIDC_AUTHORITY", "PORTAL_OIDC_CLIENT") if not conf.get(k)]
        if missing:
            raise ConfigError(f"portal.conf lacks {', '.join(missing)}")
        return cls(conf["PORTAL_ROOT"], conf["PORTAL_OIDC_AUTHORITY"].rstrip("/"), conf["PORTAL_OIDC_CLIENT"])


def origin_of(url: str) -> str:
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise ConfigError(f"not an absolute http(s) URL: {url}")
    return f"{parts.scheme}://{parts.netloc}"


def content_security_policy(authority: str) -> str:
    return "; ".join([
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self'",
        "font-src 'self'",
        f"connect-src 'self' {origin_of(authority)}",
        "manifest-src 'self'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "object-src 'none'",
    ])


def create_app(settings: PortalSettings) -> Starlette:
    # The release directory is resolved once: a new release is a restart (62-portal.yml), so that one process never
    # serves the index.html of one release with the assets of another
    root = os.path.realpath(settings.root)
    index = os.path.join(root, "index.html")
    if not os.path.isfile(index):
        raise ConfigError(f"{settings.root} has no index.html (is the portal built and installed?)")
    runtime_config = {
        "oidc": {"authority": settings.oidc_authority, "client_id": settings.oidc_client,
                 "redirect_path": CALLBACK_PATH},
        "api_base": API_PREFIX,
    }
    headers = {
        "Content-Security-Policy": content_security_policy(settings.oidc_authority),
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    }

    def file(path: str, cache: str) -> Response:
        ext = os.path.splitext(path)[1].lower()
        media = TYPES.get(ext) or mimetypes.guess_type(path)[0] or "application/octet-stream"
        return FileResponse(path, media_type=media, headers={"Cache-Control": cache})

    def not_found(api: bool = False) -> Response:
        if api:
            return JSONResponse({"error": "not_found", "detail": "API paths are not served by the portal"},
                                status_code=404, headers={"Cache-Control": "no-store"})
        return Response("Not found\n", status_code=404, media_type="text/plain",
                        headers={"Cache-Control": "no-store"})

    async def serve_path(request: Request) -> Response:
        path = request.url.path
        if path == API_PREFIX or path.startswith(API_PREFIX + "/"):
            return not_found(api=True)
        if path == "/config.json":
            return JSONResponse(runtime_config, headers={"Cache-Control": "no-store"})
        segments = [s for s in path.split("/") if s]
        if any(s.startswith(".") or "\\" in s or "\0" in s for s in segments):
            return not_found()
        if segments:
            candidate = os.path.realpath(os.path.join(root, *segments))
            inside = os.path.commonpath([root, candidate]) == root
            if inside and os.path.isfile(candidate):
                return file(candidate, IMMUTABLE if segments[0] == "assets" else REVALIDATE)
            if "." in segments[-1] or segments[0] == "assets":
                return not_found()
        return file(index, REVALIDATE)

    class SecurityHeaders:
        def __init__(self, app):
            self.app = app

        async def __call__(self, scope, receive, send):
            if scope["type"] != "http":
                await self.app(scope, receive, send)
                return

            async def with_headers(message):
                if message["type"] == "http.response.start":
                    present = {k.lower() for k, _ in message.get("headers", [])}
                    message = {**message, "headers": list(message.get("headers", [])) + [
                        (k.lower().encode(), v.encode()) for k, v in headers.items()
                        if k.lower().encode() not in present]}
                await send(message)

            await self.app(scope, receive, with_headers)

    log.info("serving %s; realm %s, client %s", root, settings.oidc_authority, settings.oidc_client)
    return Starlette(routes=[Route("/{path:path}", serve_path, methods=["GET", "HEAD"])],
                     middleware=[Middleware(SecurityHeaders)])


def serve() -> Starlette:
    """The factory systemd runs (uvicorn --factory oss911_svc.portal:serve)."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    return create_app(PortalSettings.load())

