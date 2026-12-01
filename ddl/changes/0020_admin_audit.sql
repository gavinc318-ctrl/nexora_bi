-- =====================================================================
-- OSS911 BI/DW  Structural change 0020  The administration consoles' audit
-- Basis: LD-06 2.2 (every write leaves a trace in one format: who, when, what, why, from where) · LD-06 2.5 (viewing
-- is audited too) · DD-74 (oss911_admin_svc, the service layer's administration path) · step 11 of CLAUDE.md
--
-- run_as = owner. Columns and one CHECK; no data is rewritten (rows written before this change keep NULL in the new
-- columns: they were written by programs, not through a console).
-- =====================================================================

-- ---------------------------------------------------------------------
-- audit.access_log.action 'admin': every request to the administration API (oss911_svc.admin) writes one row, reads
-- included -- the consoles show run history, quarantined batches and reference data, and looking at them is an
-- access like any other (LD-06 2.5). The row is written in the same transaction as the change it records, so a change
-- and its trace commit together or not at all.
-- ---------------------------------------------------------------------
ALTER TABLE audit.access_log DROP CONSTRAINT access_log_action_check;
ALTER TABLE audit.access_log ADD CONSTRAINT access_log_action_check
    CHECK (action IN ('query', 'record_search', 'export', 'render', 'api', 'mcp', 'admin'));

-- ---------------------------------------------------------------------
-- "From where" and the person's display name on the three change logs (LD-06 2.2, table "trace fields"). changed_by is
-- the token's subject (sub), as audit.access_log.user_principal (DD-99 note 2026-11-17): a user name can be renamed
-- or reused, a subject cannot. changed_by_display is the user name at the time, for reading the log. client_kind
-- tells a console action from an API call (portal · api), client_address where it came from (the same trusted-hop
-- rule as audit.access_log.client_address, change 0019). The three logs keep their own shapes; these columns carry
-- the same meaning in each, so the merged timeline of M-07 needs no per-table translation.
-- ---------------------------------------------------------------------
ALTER TABLE audit.runtime_param_change_log
    ADD COLUMN changed_by_display text,
    ADD COLUMN client_kind        text,
    ADD COLUMN client_address     inet;
ALTER TABLE audit.reference_data_change_log
    ADD COLUMN changed_by_display text,
    ADD COLUMN client_kind        text,
    ADD COLUMN client_address     inet;
ALTER TABLE audit.permission_change_log
    ADD COLUMN changed_by_display text,
    ADD COLUMN client_kind        text,
    ADD COLUMN client_address     inet;

COMMENT ON COLUMN audit.runtime_param_change_log.changed_by IS
    'Who: the token subject (sub) of the person, for a change through the administration API; changed_by_display holds their user name at the time';
COMMENT ON COLUMN audit.runtime_param_change_log.param_name IS
    'A hot-tunable parameter of meta.source_runtime_param, or "enabled" for start / stop (meta.source_contract.enabled)';
COMMENT ON COLUMN audit.runtime_param_change_log.client_kind IS
    'portal (a console) or api (any other client); NULL for rows written by programs (LD-06 2.2 "from where")';
COMMENT ON COLUMN audit.reference_data_change_log.client_kind IS
    'portal (a console) or api (any other client); NULL for rows written by programs, e.g. changed_by icp_sync';
COMMENT ON COLUMN audit.permission_change_log.client_kind IS
    'portal (a console) or api (any other client); NULL for rows written by programs';
