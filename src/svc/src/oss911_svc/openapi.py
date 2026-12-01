"""Write the OpenAPI documents, generated from the code (DD-99 · LD-04 10.2).

    oss911-svc-openapi [--admin]              print it: the query API's, or with --admin the administration API's
    oss911-svc-openapi [--admin] --check FILE exit 1 if FILE differs from what the code generates

The committed contracts/openapi/v1.json and admin-v1.json are the contracts the front end builds on; the deployment
runs --check against them, so code and contract cannot drift apart unnoticed.
"""

from __future__ import annotations

import json
import sys

from . import admin
from .app import create_app


def document(admin_api: bool = False) -> str:
    app = admin.create_app() if admin_api else create_app()
    return json.dumps(app.openapi(), indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    admin_api = argv[:1] == ["--admin"]
    argv = argv[1:] if admin_api else argv
    text = document(admin_api)
    if argv[:1] == ["--check"] and len(argv) == 2:
        with open(argv[1], encoding="utf-8") as fh:
            if fh.read() != text:
                print(f"{argv[1]} differs from the OpenAPI the code generates; regenerate it with oss911-svc-openapi "
                      f"and commit it", file=sys.stderr)
                return 1
        print(f"{argv[1]} matches the code")
        return 0
    if argv:
        print("usage: oss911-svc-openapi [--admin] [--check FILE]", file=sys.stderr)
        return 2
    sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
