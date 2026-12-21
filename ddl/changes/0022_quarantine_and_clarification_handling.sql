-- =====================================================================
-- OSS911 BI/DW  Structural change 0022  Handling quarantined batches and clarification items (M-03)
-- Basis: LD-06 3.3 and its chapter 7 (release and discard are dangerous actions: reason, confirmation, the impact
-- shown first) · LD-06 2.2 (one trace format: who, when, what, why, from where) · LD-06 2.5 (quarantine details are
-- under the field visibility matrix and their viewing is audited) · DD-35 · DD-76 · DD-104 · step 11 of CLAUDE.md
--
-- run_as = owner. Columns, one log table, two functions, one trigger, one lineage table and grants; no data is
-- rewritten.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Quarantined batches: the trace of a release or a discard
-- The handling columns of change 0003 (handled_by, handled_at, handling_reason) already are the trace of the one
-- decision a batch gets (the guard keeps it final). They gain the fields every console change carries since change
-- 0020 -- the person's user name at the time, the client kind and address -- and, for a release, its basis:
-- LD-06 3.3 allows a release only when the cause was resolved, or explicitly as "known and accepted". handled_by
-- holds the token subject, as the change logs' changed_by (change 0020).
-- ---------------------------------------------------------------------
ALTER TABLE meta.quarantine_batch
    ADD COLUMN handled_by_display text,
    ADD COLUMN client_kind        text,
    ADD COLUMN client_address     inet,
    ADD COLUMN handling_basis     text,
    ADD CONSTRAINT ck_quarantine_handling_basis CHECK (
        handling_basis IS NULL OR (state = 'released' AND handling_basis IN ('resolved', 'accepted')));
COMMENT ON COLUMN meta.quarantine_batch.handled_by IS
    'Who decided: the token subject (sub) for a decision through the administration API (M-03)';
COMMENT ON COLUMN meta.quarantine_batch.handling_basis IS
    'Release only: resolved (the cause was removed) or accepted (known and accepted as it is), LD-06 3.3. NULL for a discard and for releases before change 0022';
COMMENT ON COLUMN meta.quarantine_batch.client_kind IS
    'portal (a console) or api (any other client), as the change logs (LD-06 2.2)';
GRANT UPDATE (handled_by_display, client_kind, client_address, handling_basis)
    ON meta.quarantine_batch TO oss911_admin_svc;

-- ---------------------------------------------------------------------
-- 2. Reading a quarantined batch's rows: only through this function, masked by the field visibility matrix
-- raw holds the payload as received -- caller numbers and exact positions included (LD-06 2.5). The administration
-- path gets no SELECT on raw: it may read the rows of a batch registered in quarantine, and of each row only the
-- payload fields meta.field_visibility marks visible for the admin role on that raw table. A field without a row in
-- the matrix is hidden: its defaults wait for the data classification policy (DD-35, CN-13), and until then the
-- console shows the hidden fields' names, never their values. Matching is on the field name without regard to case
-- (column_ref as the raw table's column, lower case; the payload keeps the source's spelling).
--
-- Rows come in the order they were stored (ctid: raw is never updated, and a batch's rows share one ingested_at and
-- so one partition), so paging is stable. SECURITY DEFINER under the owner of raw; EXECUTE for the administration
-- path only. The role is fixed to admin here, not a parameter: the caller cannot ask for another role's view.
-- ---------------------------------------------------------------------
CREATE FUNCTION meta.quarantine_batch_rows(p_run_id uuid, p_batch_seq integer, p_limit integer, p_offset integer)
RETURNS TABLE (row_no bigint, ingested_at timestamptz, fields jsonb, hidden text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_target  text;
    v_visible text[];
BEGIN
    IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 OR p_offset IS NULL OR p_offset < 0 THEN
        RAISE EXCEPTION 'limit must be 1 to 500 and offset not negative' USING ERRCODE = '22023';
    END IF;
    SELECT c.target_raw INTO v_target
      FROM meta.quarantine_batch q
      JOIN meta.ingest_batch b ON b.run_id = q.run_id AND b.batch_seq = q.batch_seq
      JOIN meta.source_contract c ON c.source_id = b.source_id
     WHERE q.run_id = p_run_id AND q.batch_seq = p_batch_seq;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'batch %/% is not registered in quarantine', p_run_id, p_batch_seq USING ERRCODE = 'P0002';
    END IF;
    IF v_target IS NULL OR v_target !~ '^raw\.[a-z_][a-z0-9_]*$' OR to_regclass(v_target) IS NULL THEN
        RAISE EXCEPTION 'the contract names no readable raw table for batch %/%: %', p_run_id, p_batch_seq, v_target;
    END IF;
    SELECT coalesce(array_agg(lower(v.column_ref)), '{}') INTO v_visible
      FROM meta.field_visibility v
     WHERE v.role_code = 'admin' AND v.table_ref = v_target AND v.is_visible;
    RETURN QUERY EXECUTE format(
        $q$select n.row_no, n.ingested_at,
                  (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
                     from jsonb_each(n.payload) e where lower(e.key) = any ($3)),
                  (select coalesce(array_agg(k order by k), '{}'::text[])
                     from jsonb_object_keys(n.payload) k where not lower(k) = any ($3))
             from (select row_number() over (order by r.ctid) as row_no, r.ingested_at, r.payload
                     from %s r where r.run_id = $1 and r.batch_seq = $2) n
            order by n.row_no limit $4 offset $5$q$, v_target)
        USING p_run_id, p_batch_seq, v_visible, p_limit, p_offset;
END $$;
COMMENT ON FUNCTION meta.quarantine_batch_rows(uuid, integer, integer, integer) IS
    'The rows of a quarantined batch for the M-03 console: payload fields the field visibility matrix marks visible for admin, and the names of the hidden ones (LD-06 2.5 · DD-35). The administration path has no other way into raw';
REVOKE ALL ON FUNCTION meta.quarantine_batch_rows(uuid, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION meta.quarantine_batch_rows(uuid, integer, integer, integer) TO oss911_admin_svc;

-- ---------------------------------------------------------------------
-- 3. Clarification items: handled through M-03, each step logged
-- The queue had states but nobody could move an item: ingestion and dbt raise items, nothing closed them.
--   open      raised, nobody has looked at it yet
--   asked     put to the vendor or the owner of the data (who and how goes into the reason)
--   answered  the answer is in (the answer goes into the reason); the fix -- a mapping, a contract -- travels by
--             release, and the item stays answered until it is there
--   closed    done; final. If the value shows up again after closing, a new item is raised
-- Allowed: open -> asked | answered | closed; asked -> answered | closed; answered -> asked | closed. Never back to
-- open, never out of closed. The raisers do not raise an item again while one is not closed (they were changed with
-- this change from "while open or asked": an answered item waiting for its release would otherwise be raised again
-- every five minutes).
--
-- Each transition is one row of audit.clarification_change_log, the fourth change log, with the same trace fields as
-- the other three (LD-06 2.2), so the timeline of M-07 merges it without translation. The item itself keeps only its
-- state and closed_at.
-- ---------------------------------------------------------------------
ALTER TABLE meta.clarification_queue
    ADD CONSTRAINT ck_clarification_closed_at CHECK ((status = 'closed') = (closed_at IS NOT NULL));

CREATE FUNCTION meta.clarification_queue_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF (OLD.source_id, OLD.src_column, OLD.src_value, OLD.impacted_rows, OLD.raised_at)
       IS DISTINCT FROM (NEW.source_id, NEW.src_column, NEW.src_value, NEW.impacted_rows, NEW.raised_at) THEN
        RAISE EXCEPTION 'clarification item %: only its status and closing time can change', OLD.item_id;
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
           (OLD.status = 'open'     AND NEW.status IN ('asked', 'answered', 'closed'))
        OR (OLD.status = 'asked'    AND NEW.status IN ('answered', 'closed'))
        OR (OLD.status = 'answered' AND NEW.status IN ('asked', 'closed'))) THEN
        RAISE EXCEPTION 'clarification item %: % -> % is not an allowed transition', OLD.item_id, OLD.status, NEW.status;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER tg_clarification_queue_guard
    BEFORE UPDATE ON meta.clarification_queue
    FOR EACH ROW EXECUTE FUNCTION meta.clarification_queue_guard();
GRANT UPDATE (status, closed_at) ON meta.clarification_queue TO oss911_admin_svc;

CREATE TABLE audit.clarification_change_log (
    change_id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    item_id            bigint      NOT NULL REFERENCES meta.clarification_queue (item_id),
    old_status         text        NOT NULL,
    new_status         text        NOT NULL,
    changed_by         text        NOT NULL,
    changed_by_display text,
    changed_at         timestamptz NOT NULL DEFAULT now(),
    reason             text        NOT NULL CHECK (length(btrim(reason)) > 0),
    client_kind        text,
    client_address     inet
);
COMMENT ON TABLE audit.clarification_change_log IS
    'Every status change of a clarification item (M-03): who (token subject, and user name at the time), when, from what to what, why -- for asked: to whom; for answered: the answer -- and from where (LD-06 2.2)';
CREATE INDEX ix_clarification_change_item ON audit.clarification_change_log (item_id, changed_at DESC);
REVOKE UPDATE, DELETE, TRUNCATE ON audit.clarification_change_log FROM PUBLIC;
GRANT INSERT ON audit.clarification_change_log TO oss911_admin_svc;
-- SELECT for the administration path comes from the default privileges on audit (change 0002)

-- ---------------------------------------------------------------------
-- 4. Which core tables a raw table feeds: written by dbt from its own graph
-- "Which metrics will a release recompute" (LD-06 2.3) needs the way from a source to the metrics. The metric
-- registry knows each metric's core tables (source_tables); the way from a raw table to the core tables is in dbt's
-- graph, and only there. dbt writes it at the end of each build or run (macros/lineage.sql, on-run-end), only the
-- rows that changed: a raw table read by a staging model, and every core model downstream of that staging model.
-- A second copy kept by hand -- in the contracts, say -- would drift from the models the first time one changes.
-- ---------------------------------------------------------------------
CREATE TABLE meta.raw_lineage (
    raw_table   text        NOT NULL CHECK (raw_table ~ '^raw\.[a-z_][a-z0-9_]*$'),
    core_table  text        NOT NULL CHECK (core_table ~ '^core\.[a-z_][a-z0-9_]*$'),
    recorded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (raw_table, core_table)
);
COMMENT ON TABLE meta.raw_lineage IS
    'Core tables downstream of each raw table, from the dbt graph (macros/lineage.sql, written at the end of every build or run). For M-03: which metrics a released batch is recomputed into';
GRANT INSERT, DELETE ON meta.raw_lineage TO oss911_transform;
-- SELECT for everyone who reads meta comes from the default privileges on meta (change 0002)
