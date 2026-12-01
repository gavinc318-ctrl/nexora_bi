-- =====================================================================
-- OSS911 BI/DW  Structural change 0019  Metric units and pending parameters, member labels, the client's address
-- Basis: DD-102 note 2026-12-01 (units belong to the registry; M-C05's target, provisional until MOI confirms it;
-- names of coded dimension members) · DD-99 note 2026-12-01 (the audit records where a request came from)
--
-- run_as = owner. Columns only: existing rows get their values from the next 46-metrics run (the registry and the
-- mart rules) or stay without one (audit rows written before this change).
-- =====================================================================

-- ---------------------------------------------------------------------
-- meta.metric_registry.unit: what one unit of the number is -- count, seconds, ratio (a share, 0 to 1), score (on the
-- scale its definition gives) or code (not a quantity: a category code shown as it is). It is part
-- of the definition (metrics_to_json.py hashes it): the same column read in another unit is another metric. How a
-- number is shown follows from the unit and the aggregation; a report definition only chooses decimals.
-- Null only until the first 46-metrics run after this change.
-- ---------------------------------------------------------------------
ALTER TABLE meta.metric_registry ADD COLUMN unit text;
ALTER TABLE meta.metric_registry ADD CONSTRAINT ck_metric_registry_unit
    CHECK (unit IN ('count', 'seconds', 'ratio', 'score', 'code'));
COMMENT ON COLUMN meta.metric_registry.unit IS
    'count · seconds · ratio (a share from 0 to 1) · score · code (not a quantity). Part of the definition; the display follows from it (DD-102 note 2026-12-01)';

-- ---------------------------------------------------------------------
-- meta.metric_registry.params_pending: parameters whose value is provisional, awaiting confirmation (M-C05's target
-- rate: 90 % until MOI confirms it). Shown as provisional wherever the value is shown. Not part of the definition:
-- confirming a value changes nothing about how the metric is computed. Targets themselves (params target_*) are
-- left out of the definition hash for the same reason (metrics_to_json.py).
-- ---------------------------------------------------------------------
ALTER TABLE meta.metric_registry ADD COLUMN params_pending text[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN meta.metric_registry.params_pending IS
    'Keys of params whose value is provisional (awaiting confirmation); shown as such (DD-102 note 2026-12-01)';

-- ---------------------------------------------------------------------
-- meta.mart_rule.member_labels: the names of the members of coded dimensions (released_by: agent, caller, system,
-- unmapped), in English and Arabic, from metrics/marts.yaml. The query API returns them with the members
-- (GET /v1/dimensions/{dimension}/members); they are not in the front end's language files (DD-102 item three).
-- dimension -> member -> {en, ar, ar_state}
-- ---------------------------------------------------------------------
ALTER TABLE meta.mart_rule ADD COLUMN member_labels jsonb NOT NULL DEFAULT '{}';
ALTER TABLE meta.mart_rule ADD CONSTRAINT ck_mart_rule_member_labels CHECK (jsonb_typeof(member_labels) = 'object');
COMMENT ON COLUMN meta.mart_rule.member_labels IS
    'dimension -> member -> {en, ar, ar_state}: names of coded members, returned with the members (DD-102 note 2026-12-01)';

-- ---------------------------------------------------------------------
-- audit.access_log.client_address: where the request came from. The service layer takes it from X-Forwarded-For
-- only when the connection itself comes from the local HTTP front end (the one hop it trusts), else the peer's own
-- address. Null for rows written before this change. The service's role already inserts into the table (0002); a
-- new column needs no new grant.
-- ---------------------------------------------------------------------
ALTER TABLE audit.access_log ADD COLUMN client_address inet;
COMMENT ON COLUMN audit.access_log.client_address IS
    'The client''s address: X-Forwarded-For as set by the local front end, or the peer address (DD-99 note 2026-12-01)';
