#!/bin/bash
# The portal's end-to-end tests against the development machine: browser -> HAProxy (8000) -> portal and query API,
# signing in on the real Keycloak (8080). See infra/runbook/27-portal-e2e.md.
#
#   test/e2e/run.sh                      every test
#   test/e2e/run.sh tests/csp.spec.ts    one file; any other argument goes to "playwright test"
#
# The test users' passwords come from /etc/oss911/keycloak-test-users.env (root, 0600): read once with sudo into
# this process's environment only -- never onto a command line, never into a file. Development tool: not delivered.
set -euo pipefail
cd "$(dirname "$0")"
export PATH=/opt/oss911-build/node-v26.13.1-linux-x64/bin:$PATH   # the build machine's Node (62-portal)

[ -d node_modules ] || npm ci
npx playwright install chromium >/dev/null       # downloads once into ~/.cache/ms-playwright, then only checks

while IFS='=' read -r key value; do
  if [[ $key =~ ^KC_TEST_[a-z0-9_]+$ ]]; then export "$key=$value"; fi
done < <(sudo cat /etc/oss911/keycloak-test-users.env)

exec npx playwright test "$@"
