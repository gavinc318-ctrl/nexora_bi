-- =====================================================================
-- OSS911 BI/DW  Structural change 0023  Cancelling a supervisor mark that has not started (M-10)
-- Basis: DD-104 note of 2026-12-22 item eight · DD-94 items six, sixteen and the note of 2026-10-29 · LD-06 4.3
--
-- run_as = owner. Two columns, one constraint replaced, one trigger and a column grant; no data is rewritten.
-- =====================================================================

-- ---------------------------------------------------------------------
-- A mark is ended, never deleted (DD-94 item sixteen): its start and end are versions of core.dim_agent. A mark
-- whose start is still in the future has made no version yet -- dbt only applies marks once they are not in the
-- future (macros/reference.sql) -- so taking it back rewrites no history. Ending it is no way to do that: the end
-- must be after the start, so a mark entered for the wrong agent would take effect for a moment and cut two
-- versions out of nothing. Such a mark can therefore be cancelled: cancelled_at and cancelled_by are set, the row
-- stays, and dbt no longer reads it.
--
-- The guard allows the cancellation only while the start is in the future (by the clock, not the transaction's
-- start), and nothing changes on a cancelled mark afterwards. A cancelled mark no longer holds its interval: the
-- exclusion constraint of change 0008 is replaced by the same one over the marks not cancelled, so that the
-- corrected mark can be entered over the same time.
-- ---------------------------------------------------------------------
ALTER TABLE meta.agent_role_override
    ADD COLUMN cancelled_at timestamptz,
    ADD COLUMN cancelled_by text,
    ADD CONSTRAINT ck_agent_role_override_cancelled CHECK (
        (cancelled_at IS NULL) = (cancelled_by IS NULL) AND (cancelled_by IS NULL OR length(btrim(cancelled_by)) > 0));
COMMENT ON COLUMN meta.agent_role_override.cancelled_at IS
    'Set when the mark was cancelled in M-10 before it started; a cancelled mark is not read by dbt and made no version';
COMMENT ON COLUMN meta.agent_role_override.cancelled_by IS 'Who cancelled it (token subject)';

ALTER TABLE meta.agent_role_override DROP CONSTRAINT ex_agent_role_override_overlap;
ALTER TABLE meta.agent_role_override ADD CONSTRAINT ex_agent_role_override_overlap
    EXCLUDE USING gist (site_code WITH =, src_system WITH =, agent_no WITH =, tstzrange(valid_from, valid_to) WITH &&)
    WHERE (cancelled_at IS NULL);

CREATE FUNCTION meta.agent_role_override_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF OLD.cancelled_at IS NOT NULL THEN
        RAISE EXCEPTION 'role mark %: it was cancelled, nothing more can change', OLD.override_id;
    END IF;
    IF NEW.cancelled_at IS NOT NULL AND OLD.valid_from <= clock_timestamp() THEN
        RAISE EXCEPTION 'role mark %: it started at %, so it can only be ended, not cancelled',
            OLD.override_id, OLD.valid_from;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER tg_agent_role_override_guard
    BEFORE UPDATE ON meta.agent_role_override
    FOR EACH ROW EXECUTE FUNCTION meta.agent_role_override_guard();

GRANT UPDATE (cancelled_at, cancelled_by) ON meta.agent_role_override TO oss911_admin_svc;
