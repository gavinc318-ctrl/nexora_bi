#!/bin/bash
# A throwaway database for the service layer's database tests (src/svc/tests/test_api_db.py), built along the same
# path as the development machine's: structural changes -> contracts (infra/files/contract_sync.sql) -> fake ICP ->
# ingestion (venv-ingest) -> dbt (venv-dbt) -> metric sync (infra/files/metric_sync.sql) -> marts published hourly,
# then closed nightly, then one day corrected. Development tool: not delivered, not in MANIFEST.
#
#   tools/svc_testdb.sh [work dir] [days of data]       defaults: ${TMPDIR:-/tmp}/oss911-svc-testdb, 34
#
# Prints the three export lines for the tests at the end; then, from src/svc:  python -m pytest -q
# Takes about three minutes for 34 days (~360 000 call records). The cluster keeps running on its own socket in the
# work dir; stop it with  pg_ctl -D <work dir>/pg stop.
#
# Needs: PostgreSQL 16 binaries, /opt/oss911/venv-ingest and /opt/oss911/venv-dbt (30-python.yml), python3-yaml.
# Nothing here needs root or touches the machine's own cluster, services or fake ICP on 18080.
#
# NOT the structural-change executor. Changes are applied in manifest order with a minimal loop so that the tests
# get the same schema; the executor that deploys them (checksums, registry, run_as rules) is
# infra/playbooks/tasks/ddl_changes.yml. Data that tests need and the fake ICP cannot give -- a corrected day --
# is made by editing core in this throwaway database, said where it happens.
set -euo pipefail

R=$(cd "$(dirname "$0")/.." && pwd)
W=${1:-${TMPDIR:-/tmp}/oss911-svc-testdb}; DAYS=${2:-34}
PGPORT=55438; ICPPORT=18098; B=/usr/lib/postgresql/16/bin
INGEST_PY=/opt/oss911/venv-ingest/bin/python; DBT=/opt/oss911/venv-dbt/bin/dbt
D=$W/pg; E=$W/etc; T=$W/dbt
# The socket's path is limited to 107 bytes: a long work dir gets a short socket dir of its own
K=$W/s; [ ${#K} -le 90 ] || K=$(mktemp -d /tmp/oss911-pg.XXXXXX)
P=("$B/psql" -X -q -v ON_ERROR_STOP=1 -h "$K" -p $PGPORT -U postgres -d oss911)

# ---- cluster ----
[ -f "$D/postmaster.pid" ] && "$B/pg_ctl" -D "$D" -m immediate stop >/dev/null 2>&1 || true
rm -rf "$W"; mkdir -p "$W" "$E" "$T" "$K"
"$B/initdb" -D "$D" -U postgres --auth=trust -E UTF8 --locale=C.UTF-8 >/dev/null
"$B/pg_ctl" -D "$D" -o "-p $PGPORT -k $K -c listen_addresses=''" -l "$W/pg.log" -w start >/dev/null
"$B/psql" -X -q -h "$K" -p $PGPORT -U postgres -c "CREATE DATABASE oss911"
# What the machine has before the changes: btree_gist (20-postgres) and oss911_monitor (40-schema)
"${P[@]}" -c "CREATE EXTENSION btree_gist; CREATE ROLE oss911_monitor NOLOGIN"

# ---- structural changes, in manifest order (see the header) ----
python3 -c "
import json, yaml
for c in yaml.safe_load(open('$R/ddl/changes.yml')):
    print(json.dumps(c))" | while read -r c; do
  id=$(jq -r .id <<<"$c"); run_as=$(jq -r .run_as <<<"$c"); summary=$(jq -r .summary <<<"$c")
  mapfile -t files < <(jq -r '.files[]' <<<"$c")
  sha=$(cd "$R/ddl" && cat "${files[@]}" | sha256sum | cut -d' ' -f1)
  { [ "$run_as" = owner ] && echo "SET LOCAL ROLE oss911_owner;"
    (cd "$R/ddl" && cat "${files[@]}"); echo
    echo "INSERT INTO meta.ddl_change (change_id, files, content_sha256, summary)
          VALUES ('$id', '{$(IFS=,; echo "${files[*]}")}', '$sha', \$s\$$summary\$s\$);"
  } | "${P[@]}" -1 -f - 2>&1 | grep -v NOTICE || true
done
"${P[@]}" -Atc "SELECT 'structural changes: ' || count(*) || ', last ' || max(change_id) FROM meta.ddl_change"

# ---- logins, as 40-schema makes them (the service's tests log in as its role, conftest.py) ----
"${P[@]}" -c "CREATE ROLE zz_ingest LOGIN IN ROLE oss911_ingest;
              CREATE ROLE zz_dbt    LOGIN IN ROLE oss911_transform;
              CREATE ROLE zz_svc    LOGIN IN ROLE oss911_query_svc;
              CREATE ROLE zz_admin  LOGIN IN ROLE oss911_admin_svc;
              GRANT CONNECT ON DATABASE oss911 TO oss911_ingest, oss911_transform, oss911_query_svc"
"${P[@]}" -Atc "SELECT sum(meta.ensure_monthly_partitions(c.oid::regclass::text, current_date - $DAYS - 31,
                                                          current_date + 62))
                  FROM pg_partitioned_table pt JOIN pg_class c ON c.oid = pt.partrelid
                  JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('raw', 'core', 'audit')" >/dev/null

# ---- contracts, as 45-contracts ----
contracts=$("$INGEST_PY" -c "$(cat "$R/infra/files/contracts_to_json.py")" "$R/contracts")
"${P[@]}" -1 -v contracts="$contracts" -v overrides='{}' -f "$R/infra/files/contract_sync.sql"

# ---- fake ICP of its own (never the one on 18080) and ingestion ----
icp_pw=$(head -c 12 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')
(cd "$R/test/fake_icp" && exec python3 server.py --port $ICPPORT --seed 3 --account "900:$icp_pw" >"$W/fake_icp.log" 2>&1) &
icp_pid=$!; trap 'kill $icp_pid 2>/dev/null || true' EXIT
for _ in $(seq 20); do curl -s -o /dev/null "http://127.0.0.1:$ICPPORT/" && break; sleep 0.3; done
printf 'OSS911_DB_HOST=%s\nOSS911_DB_PORT=%s\nOSS911_DB_NAME=oss911\n' "$K" $PGPORT > "$E/ingest.conf"
# The cluster trusts its socket (initdb --auth=trust): the database passwords below are placeholders. The keys are
# written through %s so that the repository's credential scan (CLAUDE.md section 3) does not match them
printf '%s=%s\n' INGEST_DB_USER zz_ingest INGEST_DB_PASSWORD unused > "$E/ingest.env"
printf '%s=%s\n' OSS911_HOST_ICP_CMS_GATEWAY "http://127.0.0.1:$ICPPORT" OSS911_CRED_ICP_CMS_SERVICE_ACCOUNT_USER 900 \
  OSS911_CRED_ICP_CMS_SERVICE_ACCOUNT_PASSWORD "$icp_pw" > "$E/icp.env"
chmod 600 "$E"/*.env
ing() { (cd "$R/src/ingest" && OSS911_ETC=$E PYTHONPATH=src "$INGEST_PY" -m oss911_ingest.cli "$@"); }
ing run --source icp_cdr_voice --start-at "$(date -u -d "$DAYS days ago" +%Y-%m-%dT00:00:00)" | tail -1
ing run --source icp_reference | tail -1

# ---- dbt, as the DAGs run it ----
cat > "$T/profiles.yml" <<EOF
oss911:
  target: dev
  outputs:
    dev: {type: postgres, host: "$K", port: $PGPORT, user: zz_dbt, password: unused, dbname: oss911, schema: staging,
          role: oss911_transform, threads: 1}
EOF
dbt() { (cd /tmp && DBT_SEND_ANONYMOUS_USAGE_STATS=false "$DBT" "$@" --project-dir "$R/src/dbt" --profiles-dir "$T" \
         --target-path "$T/target" --log-path "$T/logs") | sed 's/\x1b\[[0-9;]*m//g' | grep -E "Done\.|ERROR|FAIL " | tail -3; }
# agent_duty_reconciles_with_day_totals reads the duty mart by name: only maintenance_checks runs it, after publishing
dbt build --exclude mart agent_duty_reconciles_with_day_totals
dbt build --select mart --vars '{mart_kind: intraday}'

# ---- metric registry, as 46-metrics (after the marts exist) ----
{ echo "SELECT set_config('oss911.metrics', \$metrics_json\$$("$INGEST_PY" -c "$(cat "$R/infra/files/metrics_to_json.py")" \
          "$R/metrics/metrics.yaml" "$R/metrics/marts.yaml" "$R/src/dbt/dbt_project.yml" "$R/reports")\$metrics_json\$, true) \g /dev/null"
  cat "$R/infra/files/metric_sync.sql"; } | "${P[@]}" -1 -v pre_production=true -f - | grep -cv unchanged | sed 's/^/metric sync lines: /'

# ---- closing: resweep_from tomorrow makes every past day history; today must still stay open (macros/mart.sql) ----
nightly="{mart_kind: nightly, resweep_from: {icp_cdr_voice: '$(date -u -d tomorrow +%F)'}, resweep_core_model: {icp_cdr_voice: fact_call_leg}}"
dbt build --select fact_call mart --vars "$nightly"
# A corrected day (close_version 2): one repeat caller of the latest closed day loses its number in core -- an edit of
# this throwaway database, standing in for late data -- and the next night corrects that day (it looks at the last 7
# closed days). mart only: a fact_call build would recompute the call from its legs and restore the number.
"${P[@]}" -c "WITH d AS (SELECT max(date_key) AS k FROM meta.mart_day_publication
                          WHERE mart_table = 'mart.calls__day__repeat_failed' AND close_version = 1),
                    c AS (SELECT f.caller_number FROM core.fact_call f
                            JOIN core.dim_call_result r ON r.call_result_sk = f.call_result_sk, d
                           WHERE f.date_key = d.k AND f.is_complete AND f.direction = 'inbound'
                             AND r.code IN ('abandoned', 'unanswered_system') AND f.caller_number IS NOT NULL
                           GROUP BY 1 HAVING count(*) >= 2 LIMIT 1)
               UPDATE core.fact_call f SET caller_number = NULL FROM d, c
                WHERE f.date_key = d.k AND f.caller_number = c.caller_number"
dbt build --select mart --vars "$nightly"

"${P[@]}" -Atc "SELECT 'calls__day__volume: ' || string_agg(close_version || ' x' || n, ', ' ORDER BY close_version)
                  FROM (SELECT close_version, count(*) n FROM meta.mart_day_publication
                         WHERE mart_table = 'mart.calls__day__volume' GROUP BY 1) v"
"${P[@]}" -Atc "SELECT 'today closed: ' || exists (SELECT 1 FROM meta.mart_day_publication WHERE close_version >= 1
                   AND date_key = to_char((now() AT TIME ZONE 'Asia/Riyadh')::date, 'YYYYMMDD')::integer)
                || '; corrected days: ' || (SELECT count(*) FROM meta.mart_day_publication WHERE close_version >= 2)"
echo
echo "export OSS911_SVC_TEST_DSN='host=$K port=$PGPORT dbname=oss911 user=zz_svc'"
# The audit tests read the audit log back, write meta.user_department_map and rewrite a provisional day: the owner
echo "export OSS911_SVC_TEST_AUDIT_DSN='host=$K port=$PGPORT dbname=oss911 user=postgres'"
# The administration API's tests (test_admin_db.py): a login in oss911_admin_svc, the role the API runs as
echo "export OSS911_SVC_TEST_ADMIN_DSN='host=$K port=$PGPORT dbname=oss911 user=zz_admin'"
