-- =====================================================================
-- Verification of database roles and grants (structural changes 0002 to 0018 · DD-74 · DD-75 · DD-76 · DD-88 · DD-89)
--
-- It verifies the five privilege roles themselves: inside a transaction the script creates one temporary
-- login user per role, the superuser session does SET ROLE to that login user, and then runs statements
-- that "must be allowed / must be denied / must raise an error" one by one. Privilege checks use
-- current_user, exactly as when that user connects directly, rather than verifying as superuser
-- (CLAUDE.md section 5, item two). Everything is one transaction rolled back at the end -- the temporary
-- users, fixture tables, new partitions and inserted rows all disappear, so it leaves no trace even on a real cluster.
--
-- Not verified here: the real login users' passwords, authentication through pgBouncer, and whether they
-- really are members of the privilege roles. 40-schema.yml verifies those three by logging in through
-- pgBouncer as the consumer.
--
-- Usage (40-schema.yml runs it at the end automatically; to run it by hand):
--   sudo -u postgres psql -d oss911 -X < ~/src/nexora_bi/test/db_roles_check.sql
-- Redirect rather than -f: postgres cannot read files under /home; the redirection is done by the caller's
-- shell (troubleshooting entry 23).
--
-- Any failing check RAISEs, and ON_ERROR_STOP makes the script exit non-zero.
-- =====================================================================
\set ON_ERROR_STOP 1
\set QUIET on
\pset tuples_only on
\pset format unaligned
BEGIN;

-- Functional Chinese (allowed by tools/check_no_cjk.py with the cjk-ok marker): the exception message raised
-- by the already-executed change 0003 is in Chinese, and that file must not be edited (DD-73), so the pattern
-- that matches it must be Chinese too. Kept together here and referenced as psql variables.
-- (The partition function's message became English when 0004 redefined the function.)
SELECT 'Partitions can only be created for%' AS err_partition_scope,
       '%处理结论不可改%'                     AS err_quarantine_final  -- cjk-ok: raised by meta.quarantine_batch_guard (change 0003)
\gset

CREATE FUNCTION pg_temp.expect_ok(p_sql text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    EXECUTE p_sql;
    RAISE NOTICE 'PASS allowed [%] %', current_user, p_sql;
EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'FAIL should be allowed but failed [%] % -- %', current_user, p_sql, SQLERRM;
END $$;

CREATE FUNCTION pg_temp.expect_denied(p_sql text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    BEGIN
        EXECUTE p_sql;
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS denied [%] %', current_user, p_sql;
        RETURN;
    END;
    RAISE EXCEPTION 'FAIL should be denied but succeeded [%] %', current_user, p_sql;
END $$;

CREATE FUNCTION pg_temp.expect_error(p_sql text, p_like text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    BEGIN
        EXECUTE p_sql;
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM LIKE p_like THEN
            RAISE NOTICE 'PASS raised [%] %', current_user, p_sql;
            RETURN;
        END IF;
        RAISE EXCEPTION 'FAIL raised a different error [%] % -- %', current_user, p_sql, SQLERRM;
    END;
    RAISE EXCEPTION 'FAIL should raise an error but succeeded [%] %', current_user, p_sql;
END $$;

-- ---------- Temporary login users: one per privilege role, gone with the rollback ----------
\set ingest_user    zz_chk_ingest
\set transform_user zz_chk_transform
\set query_user     zz_chk_query
\set admin_user     zz_chk_admin
CREATE ROLE :"ingest_user"    LOGIN IN ROLE oss911_ingest;
CREATE ROLE :"transform_user" LOGIN IN ROLE oss911_transform;
CREATE ROLE :"query_user"     LOGIN IN ROLE oss911_query_svc;
CREATE ROLE :"admin_user"     LOGIN IN ROLE oss911_admin_svc;
\set monitor_user   zz_chk_monitor
CREATE ROLE :"monitor_user"   LOGIN IN ROLE oss911_monitor;   -- the monitoring exporter (0017, DD-100); created by 40-schema

-- ---------- Fixture: a raw table created as the owner role, so default privileges apply ----------
SET ROLE oss911_owner;
CREATE TABLE raw.zz_roles_check (id integer, v text);
RESET ROLE;
-- A contract row for the foreign keys of ingest_batch and source_runtime_param (contract sync writes these in
-- real life, as the owner role -- not tested here)
INSERT INTO meta.source_contract (source_id, connector, target_raw, contract_version, definition)
VALUES ('zz_check', 'rest_api', 'raw.icp_cdr_voice', 1, '{}');

-- ---------- Orchestration (transform): create partitions ----------
SET ROLE :"transform_user";
SELECT pg_temp.expect_ok($$SELECT meta.ensure_monthly_partitions('core.fact_call', current_date, current_date)$$);
SELECT pg_temp.expect_ok($$SELECT meta.ensure_monthly_partitions('core.fact_call_leg', current_date, current_date)$$);
SELECT pg_temp.expect_ok($$SELECT meta.ensure_monthly_partitions('audit.access_log', current_date, current_date)$$);
SELECT pg_temp.expect_error($$SELECT meta.ensure_monthly_partitions('meta.srid_config', current_date, current_date)$$,
                            :'err_partition_scope');
-- raw is partitioned on a timestamptz (0004); the bounds must be UTC month boundaries whatever the session TimeZone
SET LOCAL TimeZone = 'Asia/Riyadh';
SELECT pg_temp.expect_ok($$SELECT meta.ensure_monthly_partitions('raw.icp_cdr_voice', current_date, current_date)$$);
SELECT pg_temp.expect_ok($$SELECT meta.ensure_monthly_partitions('raw.icp_agent_session', current_date, current_date)$$);
SELECT pg_temp.expect_ok($$SELECT meta.ensure_monthly_partitions('raw.icp_agent_day', current_date, current_date)$$);
SELECT pg_temp.expect_ok($$SELECT meta.ensure_monthly_partitions('raw.icp_agent_coverage', current_date, current_date)$$);
SELECT pg_temp.expect_error($$SELECT meta.ensure_monthly_partitions('raw.zz_roles_check', current_date, current_date)$$,
                            :'err_partition_scope');                  -- not a partitioned table
RESET TimeZone;
RESET ROLE;

-- Partitions created by the partition function belong to the owner role and inherit the default privileges
DO $$
DECLARE p regclass := to_regclass('core.fact_call_p' || to_char(current_date, 'YYYYMM'));
BEGIN
    IF pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid = p)) <> 'oss911_owner' THEN
        RAISE EXCEPTION 'FAIL the owner of new partition % is not oss911_owner', p;
    END IF;
    RAISE NOTICE 'PASS owner of new partitions';
END $$;

DO $$
DECLARE
    p     regclass := to_regclass('raw.icp_cdr_voice_p' || to_char(current_date, 'YYYYMM'));
    bound text;
    want  text := format('FOR VALUES FROM (%L) TO (%L)',
                         to_char(date_trunc('month', current_date), 'YYYY-MM-DD') || ' 00:00:00+00',
                         to_char(date_trunc('month', current_date) + interval '1 month', 'YYYY-MM-DD') || ' 00:00:00+00');
BEGIN
    IF p IS NULL THEN RAISE EXCEPTION 'FAIL raw partition for the current month was not created'; END IF;
    SET LOCAL TimeZone = 'UTC';                                       -- pg_get_expr prints the bounds in the session zone
    bound := pg_get_expr((SELECT relpartbound FROM pg_class WHERE oid = p), p);
    RESET TimeZone;
    IF bound <> want THEN
        RAISE EXCEPTION 'FAIL raw partition bounds: got %, expected %', bound, want;
    END IF;
    IF pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid = p)) <> 'oss911_owner' THEN
        RAISE EXCEPTION 'FAIL the owner of new partition % is not oss911_owner', p;
    END IF;
    RAISE NOTICE 'PASS raw partition bounds are UTC month boundaries and belong to the owner';
END $$;

-- ---------- Ingestion: raw is append-only (DD-02) ----------
SET ROLE :"ingest_user";
SELECT pg_temp.expect_ok    ($$INSERT INTO raw.zz_roles_check VALUES (1, 'a')$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM raw.zz_roles_check$$);
SELECT pg_temp.expect_denied($$UPDATE raw.zz_roles_check SET v = 'b'$$);
SELECT pg_temp.expect_denied($$DELETE FROM raw.zz_roles_check$$);
SELECT pg_temp.expect_denied($$TRUNCATE raw.zz_roles_check$$);
SELECT pg_temp.expect_denied($$CREATE TABLE raw.zz_own (x int)$$);       -- creating it would make it the owner, ending append-only
SELECT pg_temp.expect_denied($$INSERT INTO core.dim_shift (shift_sk) VALUES (gen_random_uuid())$$);
SELECT pg_temp.expect_denied($$SELECT meta.ensure_monthly_partitions('core.fact_call', current_date, current_date)$$);
SELECT pg_temp.expect_ok    ($$UPDATE meta.watermark_state SET updated_at = now() WHERE false$$);
SELECT pg_temp.expect_denied($$DELETE FROM meta.run_log WHERE false$$);
SELECT pg_temp.expect_denied($$UPDATE meta.run_log SET message = 'x' WHERE false$$);   -- written once at the end (0004)
SELECT pg_temp.expect_denied($$UPDATE meta.field_visibility SET is_visible = true WHERE false$$);
-- Batch registry (0004): one row per batch, committed with its raw rows; never changed afterwards
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.ingest_batch (run_id, batch_seq, source_id, mode, window_from, window_to,
                                   row_count, rows_written, contract_version)
                               SELECT '00000000-0000-0000-0000-0000000000c1', s, 'zz_check', 'incremental',
                                      '2026-10-14 00:00:00', '2026-10-14 00:05:00', 1, 1, 1
                               FROM generate_series(1, 3) s$$);
SELECT pg_temp.expect_error ($$INSERT INTO meta.ingest_batch (run_id, batch_seq, source_id, mode, window_from, window_to,
                                   row_count, rows_written, contract_version, file_sha256)
                               VALUES (gen_random_uuid(), 1, 'zz_check', 'incremental', 'a', 'b', 1, 1, 1,
                                       sha256('x'))$$, '%ck_ingest_batch_file%');   -- checksum without size
SELECT pg_temp.expect_denied($$UPDATE meta.ingest_batch SET row_count = 0 WHERE false$$);
-- The re-sweep is a batch mode of its own (0005); anything else is refused
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.ingest_batch (run_id, batch_seq, source_id, mode, window_from, window_to,
                                   row_count, rows_written, contract_version)
                               VALUES ('00000000-0000-0000-0000-0000000000c2', 1, 'zz_check', 'resweep', 'a', 'b', 0, 0, 1)$$);
SELECT pg_temp.expect_error ($$INSERT INTO meta.ingest_batch (run_id, batch_seq, source_id, mode, window_from, window_to,
                                   row_count, rows_written, contract_version)
                               VALUES (gen_random_uuid(), 1, 'zz_check', 'manual', 'a', 'b', 0, 0, 1)$$, '%ck_ingest_batch_mode%');
-- An observation of today so far (0015, DD-98): the agent metrics' batch mode
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.ingest_batch (run_id, batch_seq, source_id, mode, window_from, window_to,
                                   row_count, rows_written, contract_version)
                               VALUES ('00000000-0000-0000-0000-0000000000c3', 1, 'zz_check', 'observation',
                                       '2026-11-19', '2026-11-19T12:00:00+03:00', 1, 1, 1)$$);
-- The staging batch registry is dbt's (0005), not ingestion's
SELECT pg_temp.expect_denied($$INSERT INTO meta.staging_batch_state (model, run_id, batch_seq)
                               VALUES ('stg_x', '00000000-0000-0000-0000-0000000000c1', 1)$$);
SELECT pg_temp.expect_denied($$DELETE FROM meta.ingest_batch WHERE false$$);
-- raw.icp_cdr_voice: append only, every row belongs to a registered batch
SELECT pg_temp.expect_ok    ($$INSERT INTO raw.icp_cdr_voice (callid, callidnum, payload, run_id, batch_seq,
                                   contract_version, content_hash)
                               VALUES ('1-1', '-1', '{"CALLID": "1-1"}', '00000000-0000-0000-0000-0000000000c1', 1, 1,
                                       sha256('x'))$$);
SELECT pg_temp.expect_error ($$INSERT INTO raw.icp_cdr_voice (callid, callidnum, payload, run_id, batch_seq,
                                   contract_version, content_hash)
                               VALUES ('1-1', '-1', '{}', gen_random_uuid(), 1, 1, sha256('x'))$$,
                             '%fk_icp_cdr_voice_batch%');                  -- no registered batch
SELECT pg_temp.expect_ok    ($$SELECT count(*) FROM raw.icp_cdr_voice r
                               WHERE NOT EXISTS (SELECT 1 FROM meta.quarantine_batch q
                                                 WHERE q.run_id = r.run_id AND q.batch_seq = r.batch_seq)$$);
SELECT pg_temp.expect_denied($$UPDATE raw.icp_cdr_voice SET callerno = 'x'$$);
SELECT pg_temp.expect_denied($$DELETE FROM raw.icp_cdr_voice$$);
SELECT pg_temp.expect_denied($$TRUNCATE raw.icp_cdr_voice$$);
-- raw.icp_agent_session / raw.icp_agent_day (0015): the same, append only and every row in a registered batch
SELECT pg_temp.expect_ok    ($$INSERT INTO raw.icp_agent_session (cc_id, vdn_id, id, intime, payload, observed_at, run_id,
                                   batch_seq, contract_version, content_hash)
                               VALUES ('1', '1', '101', '2026-11-19 05:00:00', '{"id": "101"}', now(),
                                       '00000000-0000-0000-0000-0000000000c3', 1, 1, sha256('x'))$$);
SELECT pg_temp.expect_error ($$INSERT INTO raw.icp_agent_session (cc_id, vdn_id, id, payload, observed_at, run_id,
                                   batch_seq, contract_version, content_hash)
                               VALUES ('1', '1', '101', '{}', now(), gen_random_uuid(), 1, 1, sha256('x'))$$,
                             '%fk_icp_agent_session_batch%');
SELECT pg_temp.expect_ok    ($$INSERT INTO raw.icp_agent_day (cc_id, vdn_id, id, date_key, idxs, payload, observed_at,
                                   run_id, batch_seq, contract_version, content_hash)
                               VALUES ('1', '1', '101', 20261119, '[]', '{"id": "101"}', now(),
                                       '00000000-0000-0000-0000-0000000000c3', 1, 1, sha256('x'))$$);
-- raw.icp_agent_coverage (0016, DD-98 review note): one row per request, append only, in a registered batch
SELECT pg_temp.expect_ok    ($$INSERT INTO raw.icp_agent_coverage (source_id, cc_id, vdn_id, date_key, observed_at,
                                   requested, returned, missing_count, run_id, batch_seq, contract_version)
                               VALUES ('icp_agent_day', '1', '1', 20261119, now(), '{101,102}', '{101}', 1,
                                       '00000000-0000-0000-0000-0000000000c3', 1, 1)$$);
SELECT pg_temp.expect_error ($$INSERT INTO raw.icp_agent_coverage (source_id, cc_id, vdn_id, date_key, observed_at,
                                   requested, returned, missing_count, run_id, batch_seq, contract_version)
                               VALUES ('icp_agent_day', '1', '1', 20261119, now(), '{}', '{}', 0, gen_random_uuid(), 1, 1)$$,
                             '%fk_icp_agent_coverage_batch%');
SELECT pg_temp.expect_denied($$UPDATE raw.icp_agent_coverage SET missing_count = 0$$);
SELECT pg_temp.expect_denied($$DELETE FROM raw.icp_agent_coverage$$);
SELECT pg_temp.expect_denied($$UPDATE raw.icp_agent_session SET duration = 'x'$$);
SELECT pg_temp.expect_denied($$DELETE FROM raw.icp_agent_day$$);
SELECT pg_temp.expect_denied($$TRUNCATE raw.icp_agent_day$$);
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.clarification_queue (source_id, src_column, src_value, impacted_rows)
                               VALUES ('zz_check', 'CALLTYPE', '9999', 1)$$);
SELECT pg_temp.expect_denied($$UPDATE meta.clarification_queue SET status = 'closed' WHERE false$$);
-- Hot-tuned parameters: ingestion reads them, never writes them
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.source_runtime_param$$);
SELECT pg_temp.expect_denied($$INSERT INTO meta.source_runtime_param (source_id, param_name, param_value, updated_by)
                               VALUES ('zz_check', 'lookback_minutes', '30', 'x')$$);
-- Advisory lock per source (DD-85): needs no privilege, but it must work for this identity
SELECT pg_temp.expect_ok    ($$SELECT pg_advisory_unlock(hashtextextended('zz_check', 0))
                               FROM (SELECT pg_try_advisory_lock(hashtextextended('zz_check', 0)) AS got) t
                               WHERE got$$);
-- Quarantine registry (DD-76): ingestion registers, it cannot decide. Its parent is now the batch (0004)
SELECT pg_temp.expect_error ($$INSERT INTO meta.quarantine_batch (run_id, batch_seq, failure_reason)
                               VALUES (gen_random_uuid(), 1, 'zz')$$, '%fk_quarantine_batch_ingest_batch%');
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.run_log (run_id, source_id, contract_version, started_at, outcome)
                               VALUES ('00000000-0000-0000-0000-0000000000c1', 'zz_check', 1, now(), 'success')$$);
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.quarantine_batch (run_id, batch_seq, failure_reason)
                               VALUES ('00000000-0000-0000-0000-0000000000c1', 1, 'zz')$$);
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.quarantine_batch (run_id, batch_seq, failure_reason)
                               VALUES ('00000000-0000-0000-0000-0000000000c1', 2, 'zz')$$);
-- De-duplication must exclude rows of pending and discarded batches, so ingestion must be able to read the
-- quarantine registry (DD-82 items two and six). The privilege comes from 0002's default privileges on meta,
-- not from a separate structural change; this check guards it
SELECT pg_temp.expect_ok    ($$SELECT run_id, batch_seq FROM meta.quarantine_batch WHERE state IN ('pending', 'discarded')$$);
SELECT pg_temp.expect_denied($$UPDATE meta.quarantine_batch SET state = 'discarded' WHERE false$$);
SELECT pg_temp.expect_denied($$DELETE FROM meta.quarantine_batch WHERE false$$);
SELECT pg_temp.expect_denied($$INSERT INTO audit.runtime_param_change_log (source_id, param_name, changed_by, reason)
                               VALUES ('x', 'x', 'x', 'x')$$);
RESET ROLE;

-- ---------- dbt: raw read-only; core insert/update/delete but no DROP; creates staging and mart itself ----------
SET ROLE :"transform_user";
SELECT pg_temp.expect_ok    ($$SELECT * FROM raw.zz_roles_check$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM raw.icp_cdr_voice$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM raw.icp_agent_session$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM raw.icp_agent_day$$);
SELECT pg_temp.expect_denied($$INSERT INTO raw.icp_agent_day (cc_id, vdn_id, date_key, idxs, payload, observed_at, run_id,
                                   batch_seq, contract_version, content_hash)
                               VALUES ('1', '1', 20261119, '[]', '{}', now(), '00000000-0000-0000-0000-0000000000c3', 1, 1,
                                       sha256('x'))$$);
-- The agent facts keep an agent without a dimension row (0015, DD-98 item five): agent_sk may be empty
SELECT pg_temp.expect_ok    ($$UPDATE core.fact_agent_day SET agent_sk = NULL WHERE false$$);
-- What each request returned (0016): dbt reads it for src_confirmed_at, and moves that column on in both facts
SELECT pg_temp.expect_ok    ($$SELECT * FROM raw.icp_agent_coverage$$);
SELECT pg_temp.expect_denied($$DELETE FROM raw.icp_agent_coverage$$);
SELECT pg_temp.expect_ok    ($$UPDATE core.fact_agent_session SET src_confirmed_at = now() WHERE false$$);
SELECT pg_temp.expect_ok    ($$UPDATE core.fact_agent_day SET src_confirmed_at = now() WHERE false$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.ingest_batch$$);
-- Staging batch registry (0005, DD-89): dbt registers and, when rebuilding a model, clears; only existing batches
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.staging_batch_state (model, run_id, batch_seq)
                               VALUES ('stg_icp_cdr_voice', '00000000-0000-0000-0000-0000000000c1', 1)$$);
SELECT pg_temp.expect_error ($$INSERT INTO meta.staging_batch_state (model, run_id, batch_seq)
                               VALUES ('stg_icp_cdr_voice', gen_random_uuid(), 1)$$, '%fk_staging_batch_state_batch%');
SELECT pg_temp.expect_error ($$INSERT INTO meta.staging_batch_state (model, run_id, batch_seq)
                               VALUES ('Bad Name', '00000000-0000-0000-0000-0000000000c1', 2)$$, '%staging_batch_state_model_check%');
SELECT pg_temp.expect_denied($$UPDATE meta.staging_batch_state SET staged_at = now()$$);
SELECT pg_temp.expect_ok    ($$DELETE FROM meta.staging_batch_state WHERE model = 'stg_icp_cdr_voice'$$);
-- dbt raises clarification items (0006, the 24-hour guard of DD-91 item 9), but does not decide them
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.clarification_queue (source_id, src_column, src_value, impacted_rows)
                               VALUES ('zz_check', 'CALLID', 'x', 1)$$);
SELECT pg_temp.expect_denied($$UPDATE meta.clarification_queue SET status = 'closed' WHERE false$$);
SELECT pg_temp.expect_denied($$INSERT INTO raw.zz_roles_check VALUES (2, 'x')$$);
SELECT pg_temp.expect_denied($$INSERT INTO meta.ingest_batch (run_id, batch_seq, source_id, mode, window_from, window_to,
                                   row_count, rows_written, contract_version)
                               VALUES (gen_random_uuid(), 1, 'zz_check', 'backfill', 'a', 'b', 0, 0, 1)$$);
SELECT pg_temp.expect_denied($$DELETE FROM raw.zz_roles_check$$);
SELECT pg_temp.expect_ok    ($$DELETE FROM core.fact_call WHERE false$$);
SELECT pg_temp.expect_ok    ($$SELECT core.sk('MAK', 'icp', core.nk('1', '2'))$$);
SELECT pg_temp.expect_denied($$DROP TABLE core.fact_call$$);
SELECT pg_temp.expect_denied($$TRUNCATE core.fact_call$$);
SELECT pg_temp.expect_denied($$ALTER TABLE core.dim_shift ADD COLUMN zz int$$);
SELECT pg_temp.expect_denied($$CREATE TABLE core.zz_own (x int)$$);
SELECT pg_temp.expect_denied($$INSERT INTO audit.access_log (date_key, user_principal, role_code, action)
                               VALUES (to_char(current_date, 'YYYYMMDD')::int, 'x', 'x', 'query')$$);
-- dbt creates tables with role: oss911_transform (set in the profile), so the new tables belong to that role
SET ROLE oss911_transform;
SELECT pg_temp.expect_ok    ($$CREATE TABLE staging.zz_check (x int)$$);
SELECT pg_temp.expect_ok    ($$CREATE TABLE mart.zz_check (x int)$$);
SELECT pg_temp.expect_ok    ($$CREATE TABLE ai.zz_check (x int)$$);
RESET ROLE;

-- ---------- Service layer, query path ----------
SET ROLE :"query_user";
SELECT pg_temp.expect_ok    ($$SELECT * FROM core.fact_call LIMIT 1$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM mart.zz_check$$);          -- default privileges FOR ROLE oss911_transform in effect
SELECT pg_temp.expect_ok    ($$SELECT * FROM ai.zz_check$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.field_visibility$$);
SELECT pg_temp.expect_denied($$SELECT * FROM staging.zz_check$$);       -- the service layer does not read staging (DD-03)
SELECT pg_temp.expect_denied($$SELECT * FROM raw.zz_roles_check$$);
SELECT pg_temp.expect_denied($$SELECT * FROM raw.icp_cdr_voice$$);
SELECT pg_temp.expect_denied($$SELECT * FROM raw.icp_agent_day$$);
SELECT pg_temp.expect_ok    ($$INSERT INTO audit.access_log (date_key, user_principal, role_code, action)
                               VALUES (to_char(current_date, 'YYYYMMDD')::int, 'x', 'x', 'query')$$);
SELECT pg_temp.expect_denied($$UPDATE audit.access_log SET row_count = 0$$);
SELECT pg_temp.expect_denied($$DELETE FROM audit.access_log$$);
SELECT pg_temp.expect_denied($$SELECT * FROM audit.access_log$$);       -- audit queries belong to the admin path (M-07)
SELECT pg_temp.expect_denied($$INSERT INTO meta.field_visibility (role_code, table_ref, column_ref)
                               VALUES ('x', 'x', 'x')$$);
SELECT pg_temp.expect_denied($$DELETE FROM core.fact_call WHERE false$$);
RESET ROLE;

-- ---------- Service layer, admin path ----------
SET ROLE :"admin_user";
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.field_visibility (role_code, table_ref, column_ref)
                               VALUES ('x', 'x', 'x')$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM audit.access_log$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM core.fact_call LIMIT 1$$);   -- inherits the query path
SELECT pg_temp.expect_ok    ($$INSERT INTO audit.permission_change_log (changed_by, object_kind, object_ref)
                               VALUES ('x', 'field_visibility', 'x')$$);
SELECT pg_temp.expect_denied($$UPDATE audit.access_log SET row_count = 0$$);
SELECT pg_temp.expect_denied($$DELETE FROM meta.sql_grant WHERE false$$); -- revocation goes through is_revoked
SELECT pg_temp.expect_denied($$DELETE FROM meta.field_visibility WHERE false$$);
SELECT pg_temp.expect_denied($$UPDATE meta.watermark_state SET updated_at = now() WHERE false$$);
-- Quarantine decisions (DD-76): only the four decision columns can change; a reason is required; the decision is written once
-- Only the fixture's batches: a real batch already decided (any run's batch 1) would raise the final-decision error
SELECT pg_temp.expect_error ($$UPDATE meta.quarantine_batch SET state = 'released', handled_by = 'x', handled_at = now()
                               WHERE run_id = '00000000-0000-0000-0000-0000000000c1' AND batch_seq = 1$$, '%ck_quarantine_handled%');
SELECT pg_temp.expect_ok    ($$UPDATE meta.quarantine_batch SET state = 'released', handled_by = 'x', handled_at = now(),
                               handling_reason = 'confirmed with the source' WHERE run_id = '00000000-0000-0000-0000-0000000000c1' AND batch_seq = 1$$);
SELECT pg_temp.expect_error ($$UPDATE meta.quarantine_batch SET state = 'discarded', handled_by = 'x', handled_at = now(),
                               handling_reason = 'changed my mind' WHERE run_id = '00000000-0000-0000-0000-0000000000c1' AND batch_seq = 1$$, :'err_quarantine_final');
SELECT pg_temp.expect_denied($$UPDATE meta.quarantine_batch SET failure_reason = 'x' WHERE run_id = '00000000-0000-0000-0000-0000000000c1' AND batch_seq = 2$$);
SELECT pg_temp.expect_denied($$DELETE FROM meta.quarantine_batch WHERE run_id = '00000000-0000-0000-0000-0000000000c1' AND batch_seq = 2$$);
-- Runtime parameter change log (DD-75): insert only, reason required
SELECT pg_temp.expect_ok    ($$INSERT INTO audit.runtime_param_change_log (source_id, param_name, old_value, new_value, changed_by, reason)
                               VALUES ('x', 'interval_minutes', '5', '10', 'x', 'source rate limit')$$);
SELECT pg_temp.expect_error ($$INSERT INTO audit.runtime_param_change_log (source_id, param_name, changed_by, reason)
                               VALUES ('x', 'x', 'x', '  ')$$, '%runtime_param_change_log_reason_check%');
SELECT pg_temp.expect_ok    ($$SELECT * FROM audit.runtime_param_change_log$$);
SELECT pg_temp.expect_denied($$UPDATE audit.runtime_param_change_log SET reason = 'x'$$);
SELECT pg_temp.expect_denied($$DELETE FROM audit.runtime_param_change_log$$);
-- Contract copy (DD-88 item three): only start / stop is changed on the admin path
SELECT pg_temp.expect_ok    ($$UPDATE meta.source_contract SET enabled = false WHERE source_id = 'zz_check'$$);
SELECT pg_temp.expect_denied($$UPDATE meta.source_contract SET definition = '{}' WHERE source_id = 'zz_check'$$);
SELECT pg_temp.expect_denied($$UPDATE meta.source_contract SET contract_version = 2 WHERE source_id = 'zz_check'$$);
-- Hot-tuned parameters (DD-88 item six): whitelist in the CHECK; start / stop and the interval are not in it
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.source_runtime_param (source_id, param_name, param_value, updated_by)
                               VALUES ('zz_check', 'lookback_minutes', '30', 'x')$$);
SELECT pg_temp.expect_ok    ($$UPDATE meta.source_runtime_param SET param_value = '20', updated_at = now()
                               WHERE source_id = 'zz_check' AND param_name = 'lookback_minutes'$$);
SELECT pg_temp.expect_error ($$UPDATE meta.source_runtime_param SET param_value = '0'
                               WHERE source_id = 'zz_check'$$, '%ck_source_runtime_param_whitelist%');
SELECT pg_temp.expect_error ($$UPDATE meta.source_runtime_param SET param_value = '15m'
                               WHERE source_id = 'zz_check'$$, '%ck_source_runtime_param_whitelist%');
SELECT pg_temp.expect_error ($$INSERT INTO meta.source_runtime_param (source_id, param_name, param_value, updated_by)
                               VALUES ('zz_check', 'enabled', 'false', 'x')$$, '%ck_source_runtime_param_whitelist%');
SELECT pg_temp.expect_error ($$INSERT INTO meta.source_runtime_param (source_id, param_name, param_value, updated_by)
                               VALUES ('zz_check', 'interval_minutes', '10', 'x')$$, '%ck_source_runtime_param_whitelist%');
SELECT pg_temp.expect_ok    ($$DELETE FROM meta.source_runtime_param WHERE source_id = 'zz_check'$$);
SELECT pg_temp.expect_denied($$INSERT INTO meta.ingest_batch (run_id, batch_seq, source_id, mode, window_from, window_to,
                                   row_count, rows_written, contract_version)
                               VALUES (gen_random_uuid(), 1, 'zz_check', 'backfill', 'a', 'b', 0, 0, 1)$$);
RESET ROLE;

-- ---------- Core load rules (0006, DD-91) ----------
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM core.dim_site WHERE site_code = 'MKK' AND site_sk = core.site_namespace('MKK')) THEN
        RAISE EXCEPTION 'FAIL dim_site has no MKK row keyed by its namespace';
    END IF;
    RAISE NOTICE 'PASS site MKK';
END $$;
SELECT pg_temp.expect_error($$INSERT INTO core.fact_call_leg (call_leg_sk, date_key, site_sk, call_sk, src_natural_key, call_id,
                               leg_seq, is_last_leg, device_type_code, wait_begin, src_system, run_id, contract_version,
                               src_observed_at, direction)
                              VALUES (gen_random_uuid(), to_char(current_date, 'YYYYMMDD')::int, gen_random_uuid(),
                                      gen_random_uuid(), 'x', 'x', 1, false, 1, now(), 'icp', gen_random_uuid(), 1, now(),
                                      'other')$$, '%ck_fact_call_leg_direction%');
SELECT pg_temp.expect_ok   ($$INSERT INTO core.fact_call_leg (call_leg_sk, date_key, site_sk, call_sk, src_natural_key, call_id,
                               leg_seq, is_last_leg, device_type_code, wait_begin, src_system, run_id, contract_version,
                               src_observed_at, direction, release_source)
                              VALUES (gen_random_uuid(), to_char(current_date, 'YYYYMMDD')::int, gen_random_uuid(),
                                      gen_random_uuid(), 'x', 'x', 1, false, 1, now(), 'icp', gen_random_uuid(), 1, now(),
                                      'unmapped', 'unmapped')$$);
SELECT pg_temp.expect_error($$INSERT INTO core.fact_call_leg (call_leg_sk, date_key, site_sk, call_sk, src_natural_key, call_id,
                               leg_seq, is_last_leg, device_type_code, wait_begin, src_system, run_id, contract_version)
                              VALUES (gen_random_uuid(), to_char(current_date, 'YYYYMMDD')::int, gen_random_uuid(),
                                      gen_random_uuid(), 'x', 'x', 1, false, 1, now(), 'icp', gen_random_uuid(), 1)$$,
                            '%src_observed_at%');

-- ---------- ICP reference data (0007, DD-94) ----------
-- Ingestion: the raw table is append only like every raw table; a snapshot batch must name its scope and version
SET ROLE :"ingest_user";
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.ingest_batch (run_id, batch_seq, source_id, mode, window_from, window_to,
                                   row_count, rows_written, contract_version, snapshot_scope, snapshot_version)
                               VALUES ('00000000-0000-0000-0000-0000000000d1', 1, 'zz_check', 'snapshot', '12', '13',
                                       1, 1, 1, 'agents@1/1', 13)$$);
SELECT pg_temp.expect_error ($$INSERT INTO meta.ingest_batch (run_id, batch_seq, source_id, mode, window_from, window_to,
                                   row_count, rows_written, contract_version)
                               VALUES ('00000000-0000-0000-0000-0000000000d1', 2, 'zz_check', 'snapshot', '12', '13',
                                       1, 1, 1)$$, '%ck_ingest_batch_snapshot%');
SELECT pg_temp.expect_error ($$INSERT INTO meta.ingest_batch (run_id, batch_seq, source_id, mode, window_from, window_to,
                                   row_count, rows_written, contract_version, snapshot_scope, snapshot_version)
                               VALUES ('00000000-0000-0000-0000-0000000000d1', 3, 'zz_check', 'incremental', 'a', 'b',
                                       1, 1, 1, 'agents@1/1', 13)$$, '%ck_ingest_batch_snapshot%');
-- Partitions are never created by ingestion (0004)
SELECT pg_temp.expect_denied($$SELECT meta.ensure_monthly_partitions('raw.icp_reference', current_date, current_date)$$);
RESET ROLE;
SELECT meta.ensure_monthly_partitions('raw.icp_reference', current_date, current_date);
SET ROLE :"ingest_user";
SELECT pg_temp.expect_ok    ($$INSERT INTO raw.icp_reference (dataset, cc_id, vdn_id, src_natural_key, snapshot_version,
                                   payload, run_id, batch_seq, contract_version, content_hash)
                               VALUES ('agents', '1', '1', 'zz_check', 13, '{}', '00000000-0000-0000-0000-0000000000d1', 1, 1,
                                       sha256('x'))$$);
SELECT pg_temp.expect_denied($$UPDATE raw.icp_reference SET payload = '{}' WHERE false$$);
SELECT pg_temp.expect_denied($$DELETE FROM raw.icp_reference WHERE false$$);
RESET ROLE;

-- dbt: dimension rows are only inserted and closed (valid_to), never rewritten or deleted; code tables keep the
-- source text beside M-10's translations, which dbt cannot touch
SET ROLE :"transform_user";
SELECT pg_temp.expect_ok    ($$INSERT INTO core.dim_agent (agent_sk, site_sk, src_natural_key, role_code, valid_from,
                                   src_system, run_id, contract_version)
                               VALUES (core.sk_scd('MKK', 'icp', 'zz_check', '1970-01-01Z'), core.site_namespace('MKK'), 'zz_check',
                                       'call_taker', '1970-01-01Z', 'icp', gen_random_uuid(), 2)$$);
SELECT pg_temp.expect_ok    ($$UPDATE core.dim_agent SET valid_to = now(), built_at = now() WHERE src_natural_key = 'zz_check'$$);
SELECT pg_temp.expect_denied($$UPDATE core.dim_agent SET name_en = 'x' WHERE false$$);
SELECT pg_temp.expect_denied($$UPDATE core.dim_queue SET name_en = 'x' WHERE false$$);
SELECT pg_temp.expect_denied($$DELETE FROM core.dim_agent WHERE false$$);
SELECT pg_temp.expect_denied($$DELETE FROM core.dim_queue WHERE false$$);
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.reference_value (domain, src_system, code, src_label, contract_version)
                               VALUES ('zz_check', 'icp', '1', 'Break', 2)$$);
SELECT pg_temp.expect_ok    ($$UPDATE meta.reference_value SET src_label = 'Pause', is_current = false, last_seen_at = now()
                               WHERE domain = 'zz_check'$$);
SELECT pg_temp.expect_denied($$UPDATE meta.reference_value SET name_en = 'x' WHERE false$$);
SELECT pg_temp.expect_ok    ($$INSERT INTO audit.reference_data_change_log (target_table, target_key, field_name,
                                   old_value, new_value, changed_by) VALUES ('core.dim_agent', 'zz_check', 'name', 'a', 'b', 'icp_sync')$$);
SELECT pg_temp.expect_ok    ($$UPDATE meta.label_override SET state = 'pending_reconfirm', flagged_at = now() WHERE false$$);
SELECT pg_temp.expect_denied($$UPDATE meta.label_override SET label_text = 'x' WHERE false$$);
SELECT pg_temp.expect_denied($$INSERT INTO meta.agent_role_override (site_code, src_system, agent_no, role_code, valid_from,
                                   changed_by, reason) VALUES ('MKK', 'icp', 'zz_check', 'supervisor', now(), 'x', 'x')$$);
-- mart publications (0012): dbt records them, nobody rewrites them; the registry is the owner's alone (46-metrics)
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.data_publication (kind, date_from, date_to, run_id)
                               VALUES ('intraday', 20260101, 20260101, 'zz_check')$$);
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.mart_day_publication (mart_table, date_key, close_version, publication_seq, row_count)
                               SELECT 'mart.zz_check', 20260101, 0, max(publication_seq), 0 FROM meta.data_publication$$);
SELECT pg_temp.expect_denied($$UPDATE meta.data_publication SET kind = 'nightly' WHERE false$$);
SELECT pg_temp.expect_denied($$DELETE FROM meta.mart_day_publication WHERE false$$);
SELECT pg_temp.expect_denied($$UPDATE meta.metric_registry SET is_published = false WHERE false$$);
SELECT pg_temp.expect_denied($$UPDATE meta.mart_rule SET roles = '{admin}' WHERE false$$);
RESET ROLE;
SET ROLE :"query_user";
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.metric_registry, meta.mart_day_publication, meta.data_publication LIMIT 1$$);
SELECT pg_temp.expect_denied($$INSERT INTO meta.data_publication (kind, date_from, date_to, run_id)
                               VALUES ('intraday', 20260101, 20260101, 'zz_check')$$);
-- mart read rules (0013): the service layer reads them, only 46-metrics (the owner) writes them
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.mart_rule LIMIT 1$$);
SELECT pg_temp.expect_denied($$DELETE FROM meta.mart_rule WHERE false$$);
RESET ROLE;
-- the rules' own checks
SELECT pg_temp.expect_error ($$INSERT INTO meta.mart_rule (mart_table, grain, roles, row_filter, dimensions, rules_sha256)
                               VALUES ('mart.zz_check', 'x', '{admin}', 'self', '{"date": "date_key"}', 'x')$$,
                             '%ck_mart_rule_self%');
SELECT pg_temp.expect_error ($$INSERT INTO meta.mart_rule (mart_table, grain, roles, row_filter, dimensions, rules_sha256)
                               VALUES ('mart.zz_check', 'x', '{auditor}', 'none', '{"date": "date_key"}', 'x')$$,
                             '%ck_mart_rule_roles%');

-- report definitions (0018): the service layer reads them, only 46-metrics (the owner) writes them
SET ROLE :"query_user";
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.report_definition LIMIT 1$$);
SELECT pg_temp.expect_denied($$UPDATE meta.report_definition SET roles = '{admin}' WHERE false$$);
RESET ROLE;
SET ROLE :"transform_user";
SELECT pg_temp.expect_denied($$DELETE FROM meta.report_definition WHERE false$$);
RESET ROLE;
SELECT pg_temp.expect_error ($$INSERT INTO meta.report_definition (report_id, kind, roles, published, definition, definition_sha256)
                               VALUES ('R-99', 'dashboard', '{admin}', true, '{"id": "R-99"}', 'x')$$,
                             '%ck_report_definition_kind%');
SELECT pg_temp.expect_error ($$INSERT INTO meta.report_definition (report_id, kind, roles, published, definition, definition_sha256)
                               VALUES ('R-99', 'report', '{admin}', true, '{"id": "R-98"}', 'x')$$,
                             '%ck_report_definition_body%');

-- M-10 marks supervisors over an interval, with a reason (DD-94 items six, sixteen · change 0008); clearing closes
-- valid_to, nothing is deleted or rewritten; two marks of one agent never overlap
SET ROLE :"admin_user";
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.agent_role_override (site_code, src_system, agent_no, role_code, valid_from,
                                   changed_by, reason) VALUES ('MKK', 'icp', 'zz_check', 'supervisor', '2026-01-01Z', 'x', 'shift lead')$$);
SELECT pg_temp.expect_ok    ($$UPDATE meta.agent_role_override SET valid_to = '2026-02-01Z', cleared_by = 'y' WHERE agent_no = 'zz_check'$$);
SELECT pg_temp.expect_denied($$UPDATE meta.agent_role_override SET role_code = 'call_taker' WHERE false$$);
SELECT pg_temp.expect_denied($$DELETE FROM meta.agent_role_override WHERE false$$);
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.agent_role_override (site_code, src_system, agent_no, role_code, valid_from,
                                   changed_by, reason) VALUES ('MKK', 'icp', 'zz_check', 'supervisor', '2026-02-01Z', 'x', 'again')$$);
SELECT pg_temp.expect_error ($$INSERT INTO meta.agent_role_override (site_code, src_system, agent_no, role_code, valid_from,
                                   changed_by, reason) VALUES ('MKK', 'icp', 'zz_check', 'call_taker', '2026-03-01Z', 'x', 'x')$$,
                             '%ex_agent_role_override_overlap%');
SELECT pg_temp.expect_error ($$INSERT INTO meta.agent_role_override (site_code, src_system, agent_no, role_code, valid_from,
                                   valid_to, changed_by, reason) VALUES ('MKK', 'icp', 'zz_check4', 'supervisor', '2026-03-01Z',
                                   '2026-03-01Z', 'x', 'x')$$, '%ck_agent_role_override_interval%');
SELECT pg_temp.expect_error ($$INSERT INTO meta.agent_role_override (site_code, src_system, agent_no, role_code, valid_from,
                                   changed_by, reason) VALUES ('MKK', 'icp', 'zz_check2', 'dispatcher', now(), 'x', 'x')$$,
                             '%agent_role_override_role_code_check%');
SELECT pg_temp.expect_error ($$INSERT INTO meta.agent_role_override (site_code, src_system, agent_no, role_code, valid_from,
                                   changed_by, reason) VALUES ('MKK', 'icp', 'zz_check3', 'supervisor', now(), 'x', '  ')$$,
                             '%agent_role_override_reason_check%');
-- change 0009: the start asked for is kept only when before the one in effect; cleared_by only on a closed mark
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.agent_role_override (site_code, src_system, agent_no, role_code, valid_from,
                                   requested_from, changed_by, reason) VALUES ('MKK', 'icp', 'zz_check5', 'supervisor',
                                   '2026-03-02Z', '2026-03-01Z', 'x', 'back-dated')$$);
SELECT pg_temp.expect_error ($$INSERT INTO meta.agent_role_override (site_code, src_system, agent_no, role_code, valid_from,
                                   requested_from, changed_by, reason) VALUES ('MKK', 'icp', 'zz_check6', 'supervisor',
                                   '2026-03-01Z', '2026-03-01Z', 'x', 'x')$$, '%ck_agent_role_override_requested%');
SELECT pg_temp.expect_error ($$UPDATE meta.agent_role_override SET cleared_by = 'y' WHERE agent_no = 'zz_check5'$$,
                             '%ck_agent_role_override_cleared%');
RESET ROLE;
-- Hot-tuned stale limit: whitelisted, typed
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.source_runtime_param (source_id, param_name, param_value, updated_by)
                               VALUES ('zz_check', 'version_stale_days', '7', 'x')$$);
SELECT pg_temp.expect_error ($$INSERT INTO meta.source_runtime_param (source_id, param_name, param_value, updated_by)
                               VALUES ('zz_check', 'version_stale_days', '0', 'x')$$, '%ck_source_runtime_param_whitelist%');
-- Hot-tuned minutes after midnight not used for day totals (0015, DD-98 item two): whitelisted, typed
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.source_runtime_param (source_id, param_name, param_value, updated_by)
                               VALUES ('zz_check', 'midnight_skip_minutes', '45', 'x')$$);
SELECT pg_temp.expect_error ($$INSERT INTO meta.source_runtime_param (source_id, param_name, param_value, updated_by)
                               VALUES ('zz_check', 'midnight_skip_minutes', '721', 'x')$$, '%ck_source_runtime_param_whitelist%');

-- ---------- Monitoring foundation (0017, DD-100) ----------
-- dbt appends its results to meta.check_result and nobody rewrites them; old months go through the retention function
SET ROLE :"transform_user";
SELECT pg_temp.expect_ok    ($$SELECT meta.ensure_monthly_partitions('meta.check_result', current_date, current_date)$$);
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.check_result (invocation_id, command, unique_id, resource_type, node_name,
                                   status, severity, failures)
                               VALUES (gen_random_uuid(), 'test', 'test.zz.check', 'test', 'zz_check', 'fail', 'warn', 3)$$);
SELECT pg_temp.expect_error ($$INSERT INTO meta.check_result (invocation_id, command, unique_id, resource_type, node_name,
                                   status)
                               VALUES (gen_random_uuid(), 'test', 'test.zz.check', 'test', 'zz_check', 'unknown')$$,
                             '%check_result_status_check%');
SELECT pg_temp.expect_denied($$UPDATE meta.check_result SET failures = 0 WHERE false$$);
SELECT pg_temp.expect_denied($$DELETE FROM meta.check_result WHERE false$$);
SELECT pg_temp.expect_ok    ($$SELECT meta.drop_expired_check_partitions(90)$$);
SELECT pg_temp.expect_error ($$SELECT meta.drop_expired_check_partitions(30)$$, '%kept at least 90 days%');
SELECT pg_temp.expect_error ($$SELECT meta.ensure_monthly_partitions('meta.run_log', current_date, current_date)$$,
                             :'err_partition_scope');               -- meta is allowed, a table that is not partitioned not
RESET ROLE;
SET ROLE :"ingest_user";
SELECT pg_temp.expect_denied($$SELECT meta.drop_expired_check_partitions(90)$$);
SELECT pg_temp.expect_denied($$INSERT INTO meta.check_result (invocation_id, command, unique_id, resource_type, node_name,
                                   status) VALUES (gen_random_uuid(), 'test', 'x', 'test', 'x', 'pass')$$);
RESET ROLE;
-- The exporter reads registries and counts: no writes, no raw payloads, no numbers or other columns of the legs
SET ROLE :"monitor_user";
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.check_result$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.mart_day_publication$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.ingest_batch$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.staging_batch_state$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.quarantine_batch$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.run_log$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.clarification_queue$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.source_contract$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.source_runtime_param$$);
SELECT pg_temp.expect_ok    ($$SELECT source_id, date_key, observed_at, returned, missing_count FROM raw.icp_agent_coverage$$);
SELECT pg_temp.expect_ok    ($$SELECT count(DISTINCT device_no) FROM core.fact_call_leg
                               WHERE device_type_code = 2 AND agent_sk IS NULL$$);
SELECT pg_temp.expect_ok    ($$SELECT agent_no, date_key, src_confirmed_at FROM core.fact_agent_day WHERE agent_sk IS NULL$$);
SELECT pg_temp.expect_ok    ($$SELECT agent_no, src_confirmed_at FROM core.fact_agent_session WHERE agent_sk IS NULL$$);
SELECT pg_temp.expect_ok    ($$SELECT src_natural_key FROM core.dim_agent WHERE is_current$$);
SELECT pg_temp.expect_denied($$SELECT caller_number FROM core.fact_call_leg LIMIT 1$$);
SELECT pg_temp.expect_denied($$SELECT * FROM core.fact_call_leg LIMIT 1$$);
SELECT pg_temp.expect_denied($$SELECT * FROM core.fact_call LIMIT 1$$);
SELECT pg_temp.expect_denied($$SELECT inbound_calls FROM core.fact_agent_day LIMIT 1$$);
SELECT pg_temp.expect_denied($$SELECT * FROM raw.icp_cdr_voice LIMIT 1$$);
SELECT pg_temp.expect_denied($$SELECT * FROM raw.icp_agent_coverage LIMIT 1$$);   -- ingested_at, cc_id: not granted
SELECT pg_temp.expect_denied($$SELECT * FROM meta.field_visibility$$);
SELECT pg_temp.expect_denied($$SELECT * FROM audit.access_log$$);
SELECT pg_temp.expect_denied($$INSERT INTO meta.check_result (invocation_id, command, unique_id, resource_type, node_name,
                                   status) VALUES (gen_random_uuid(), 'test', 'x', 'test', 'x', 'pass')$$);
SELECT pg_temp.expect_denied($$SELECT meta.ensure_monthly_partitions('meta.check_result', current_date, current_date)$$);
SELECT pg_temp.expect_denied($$SELECT meta.drop_expired_check_partitions(90)$$);
RESET ROLE;

-- ---------- Re-sweeps catch up what is owed (0021, DD-103) ----------
-- One function judges a source day's re-sweep for the closing (dbt), the nightly re-sweep (ingestion) and the exporter;
-- the service layer's two paths do not call it. The exporter may read when a source was disabled -- four columns of
-- M-01's log, not who nor why
SET ROLE :"transform_user";
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.resweep_open_days('icp_cdr_voice', 'fact_call_leg', current_date - 3, current_date)$$);
RESET ROLE;
SET ROLE :"ingest_user";
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.resweep_open_days('icp_cdr_voice', 'fact_call_leg', current_date - 3, current_date)$$);
RESET ROLE;
SET ROLE :"monitor_user";
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.resweep_open_days('icp_cdr_voice', 'fact_call_leg', current_date - 3, current_date)$$);
SELECT pg_temp.expect_ok    ($$SELECT source_id, param_name, new_value, changed_at FROM audit.runtime_param_change_log$$);
SELECT pg_temp.expect_denied($$SELECT changed_by FROM audit.runtime_param_change_log$$);
SELECT pg_temp.expect_denied($$SELECT reason FROM audit.runtime_param_change_log$$);
SELECT pg_temp.expect_denied($$SELECT * FROM audit.access_log$$);
RESET ROLE;
SET ROLE :"query_user";
SELECT pg_temp.expect_denied($$SELECT * FROM meta.resweep_open_days('icp_cdr_voice', 'fact_call_leg', current_date - 3, current_date)$$);
RESET ROLE;
SET ROLE :"admin_user";
SELECT pg_temp.expect_denied($$SELECT * FROM meta.resweep_open_days('icp_cdr_voice', 'fact_call_leg', current_date - 3, current_date)$$);
RESET ROLE;

-- ---------- Handling quarantined batches and clarification items (0022, M-03) ----------
-- The administration path decides a pending batch once, with its trace; reads a quarantined batch's rows only through
-- meta.quarantine_batch_rows (no SELECT on raw); moves clarification items along the guard's transitions and logs
-- each. dbt keeps meta.raw_lineage. Nobody else may do any of it.
SET ROLE :"admin_user";
-- The fixture's batch 2 is still pending (batch 1 was released above): a discard takes no basis; a release with its
-- basis and the trace fields goes through; then it is final
SELECT pg_temp.expect_error ($$UPDATE meta.quarantine_batch SET state = 'discarded', handling_basis = 'accepted',
                                   handled_by = 'x', handled_at = now(), handling_reason = 'x'
                               WHERE run_id = '00000000-0000-0000-0000-0000000000c1' AND batch_seq = 2$$,
                             '%ck_quarantine_handling_basis%');
SELECT pg_temp.expect_ok    ($$UPDATE meta.quarantine_batch SET state = 'released', handling_basis = 'accepted',
                                   handled_by = 'x', handled_by_display = 'x', handled_at = now(), handling_reason = 'x',
                                   client_kind = 'portal', client_address = '127.0.0.1'
                               WHERE run_id = '00000000-0000-0000-0000-0000000000c1' AND batch_seq = 2$$);
SELECT pg_temp.expect_error ($$UPDATE meta.quarantine_batch SET client_kind = 'api'
                               WHERE run_id = '00000000-0000-0000-0000-0000000000c1' AND batch_seq = 2$$, '%released%');
SELECT pg_temp.expect_denied($$UPDATE meta.quarantine_batch SET failure_reason = 'x' WHERE false$$);
SELECT pg_temp.expect_denied($$SELECT * FROM raw.icp_cdr_voice LIMIT 1$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.quarantine_batch_rows('00000000-0000-0000-0000-0000000000c1', 1, 10, 0)$$);
SELECT pg_temp.expect_error ($$SELECT * FROM meta.quarantine_batch_rows('00000000-0000-0000-0000-0000000000c1', 9, 10, 0)$$,
                             '%not registered in quarantine%');
SELECT pg_temp.expect_error ($$SELECT * FROM meta.quarantine_batch_rows('00000000-0000-0000-0000-0000000000c1', 1, 501, 0)$$,
                             '%limit must be%');
SELECT pg_temp.expect_ok    ($$SELECT item_id FROM meta.clarification_queue WHERE source_id = 'zz_check' FOR UPDATE$$);
SELECT pg_temp.expect_ok    ($$UPDATE meta.clarification_queue SET status = 'asked'
                               WHERE source_id = 'zz_check' AND src_column = 'CALLTYPE'$$);
SELECT pg_temp.expect_error ($$UPDATE meta.clarification_queue SET status = 'open'
                               WHERE source_id = 'zz_check' AND src_column = 'CALLTYPE'$$, '%not an allowed transition%');
SELECT pg_temp.expect_error ($$UPDATE meta.clarification_queue SET status = 'closed'
                               WHERE source_id = 'zz_check' AND src_column = 'CALLTYPE'$$, '%ck_clarification_closed_at%');
SELECT pg_temp.expect_denied($$UPDATE meta.clarification_queue SET impacted_rows = 0 WHERE false$$);
SELECT pg_temp.expect_ok    ($$INSERT INTO audit.clarification_change_log (item_id, old_status, new_status, changed_by, reason)
                               SELECT item_id, 'open', 'asked', 'x', 'x' FROM meta.clarification_queue
                                WHERE source_id = 'zz_check' AND src_column = 'CALLTYPE'$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM audit.clarification_change_log$$);
SELECT pg_temp.expect_denied($$UPDATE audit.clarification_change_log SET reason = 'y'$$);
SELECT pg_temp.expect_denied($$DELETE FROM audit.clarification_change_log$$);
SELECT pg_temp.expect_ok    ($$SELECT * FROM meta.raw_lineage$$);
SELECT pg_temp.expect_denied($$DELETE FROM meta.raw_lineage$$);
RESET ROLE;
SET ROLE :"transform_user";
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.raw_lineage (raw_table, core_table) VALUES ('raw.zz_check', 'core.zz_check')$$);
SELECT pg_temp.expect_ok    ($$DELETE FROM meta.raw_lineage WHERE raw_table = 'raw.zz_check'$$);
SELECT pg_temp.expect_error ($$INSERT INTO meta.raw_lineage (raw_table, core_table) VALUES ('raw.x', 'mart.x')$$,
                             '%raw_lineage_core_table_check%');
SELECT pg_temp.expect_denied($$SELECT * FROM meta.quarantine_batch_rows('00000000-0000-0000-0000-0000000000c1', 1, 10, 0)$$);
SELECT pg_temp.expect_denied($$INSERT INTO audit.clarification_change_log (item_id, old_status, new_status, changed_by, reason)
                               VALUES (1, 'open', 'asked', 'x', 'x')$$);
RESET ROLE;
SET ROLE :"ingest_user";
SELECT pg_temp.expect_denied($$SELECT * FROM meta.quarantine_batch_rows('00000000-0000-0000-0000-0000000000c1', 1, 10, 0)$$);
SELECT pg_temp.expect_denied($$INSERT INTO meta.raw_lineage (raw_table, core_table) VALUES ('raw.x', 'core.x')$$);
RESET ROLE;
SET ROLE :"query_user";
SELECT pg_temp.expect_denied($$SELECT * FROM meta.quarantine_batch_rows('00000000-0000-0000-0000-0000000000c1', 1, 10, 0)$$);
SELECT pg_temp.expect_denied($$UPDATE meta.quarantine_batch SET state = 'released' WHERE false$$);
SELECT pg_temp.expect_denied($$UPDATE meta.clarification_queue SET status = 'asked' WHERE false$$);
RESET ROLE;

-- ---------- change 0023: a supervisor mark not started can be cancelled (M-10, DD-104 note item eight) ----------
-- Only the administration path, only the two columns, only before the start (by the clock), and nothing after; a
-- cancelled mark frees its interval
SET ROLE :"admin_user";
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.agent_role_override (site_code, src_system, agent_no, role_code, valid_from,
                                   changed_by, reason) VALUES ('MKK', 'icp', 'zz_check23', 'supervisor', now() + interval '1 day',
                                   'x', 'coming')$$);
SELECT pg_temp.expect_error ($$UPDATE meta.agent_role_override SET cancelled_at = now() WHERE agent_no = 'zz_check23'$$,
                             '%ck_agent_role_override_cancelled%');
SELECT pg_temp.expect_ok    ($$UPDATE meta.agent_role_override SET cancelled_at = now(), cancelled_by = 'y'
                                WHERE agent_no = 'zz_check23'$$);
SELECT pg_temp.expect_error ($$UPDATE meta.agent_role_override SET valid_to = now() + interval '2 days', cleared_by = 'y'
                                WHERE agent_no = 'zz_check23'$$, '%was cancelled%');
SELECT pg_temp.expect_ok    ($$INSERT INTO meta.agent_role_override (site_code, src_system, agent_no, role_code, valid_from,
                                   changed_by, reason) VALUES ('MKK', 'icp', 'zz_check23', 'supervisor', now() + interval '1 day',
                                   'x', 'the corrected one, same time')$$);
SELECT pg_temp.expect_error ($$UPDATE meta.agent_role_override SET cancelled_at = now(), cancelled_by = 'y'
                                WHERE agent_no = 'zz_check5'$$, '%can only be ended%');
RESET ROLE;
SET ROLE :"transform_user";
SELECT pg_temp.expect_denied($$UPDATE meta.agent_role_override SET cancelled_at = now(), cancelled_by = 'y' WHERE false$$);
RESET ROLE;
SET ROLE :"query_user";
SELECT pg_temp.expect_denied($$UPDATE meta.agent_role_override SET cancelled_at = now(), cancelled_by = 'y' WHERE false$$);
RESET ROLE;

-- ---------- Ownership and PUBLIC ----------
DO $$
DECLARE bad text;
BEGIN
    SELECT string_agg(n.nspname || '.' || c.relname, ', ') INTO bad
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('raw','core','meta','audit') AND c.relkind IN ('r','p')
       AND c.relowner <> 'oss911_owner'::regrole;
    IF bad IS NOT NULL THEN RAISE EXCEPTION 'FAIL owner is not oss911_owner: %', bad; END IF;

    SELECT string_agg(n.nspname, ', ') INTO bad
      FROM pg_namespace n
     WHERE n.nspname IN ('raw','staging','core','mart','ai','meta','audit')
       AND has_schema_privilege('public', n.oid, 'USAGE');
    IF bad IS NOT NULL THEN RAISE EXCEPTION 'FAIL PUBLIC has USAGE on these schemas: %', bad; END IF;
    RAISE NOTICE 'PASS ownership and PUBLIC';
END $$;

ROLLBACK;
\echo 'db_roles_check: all checks passed (rolled back, no trace left)'
