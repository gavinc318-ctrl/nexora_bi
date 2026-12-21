-- =====================================================================
-- OSS911 BI/DW  Structural change 0021  Re-sweeps catch up what is owed (DD-103)
-- Basis: DD-103 (each night the re-sweep sweeps every source day owed since the first re-sweep day, earliest first, up
-- to a nightly limit; a disabled source's run is "skipped"; a disabled source raises no urgent alert) · LD-01 10.3 ·
-- DD-89 · DD-97 (closing waits for the re-sweep) · DD-100 (monitoring)
--
-- run_as = owner. One column, one function, two grants; no data is rewritten.
-- =====================================================================

-- ---------------------------------------------------------------------
-- meta.run_log.resweep_day: the source day a re-sweep run was for (source time zone). A successful run's day can be
-- read from its batches (the last one ends at day + 1, 00:00), a failed run may have no batch at all -- and "a day
-- that failed several nights in a row" (DD-103 item four) needs exactly those. NULL for every other mode, and for
-- re-sweep runs written before this change (their batches still tell the day of the successful ones).
-- ---------------------------------------------------------------------
ALTER TABLE meta.run_log ADD COLUMN resweep_day date;
COMMENT ON COLUMN meta.run_log.resweep_day IS
    'Re-sweep runs only: the source day swept (source time zone). NULL for other modes and for runs before change 0021';
CREATE INDEX ix_run_log_resweep_day ON meta.run_log (source_id, resweep_day) WHERE resweep_day IS NOT NULL;

-- ---------------------------------------------------------------------
-- meta.resweep_open_days: the ONE definition of "this source day's re-sweep has reached core" (DD-103 item one). The
-- closing (src/dbt/macros/mart.sql, mart_final_days), the monitoring exporter (oss911-monitor, query resweep) and the
-- nightly re-sweep (oss911-ingest run --mode resweep --owed) all call it; none of them carries a copy.
--
-- For each source day from p_from to p_to that is not done, one row:
--   done     (no row)  a successful re-sweep run whose batches all reached p_core_model (meta.staging_batch_state) or
--                      were discarded in quarantine -- a person decided no data will come
--   pending            a successful re-sweep run exists, but some batch of it is still on its way: not yet taken by the
--                      model, or waiting in quarantine. Not swept again: dbt or a person will move it on, and sweeping
--                      again would only add another batch waiting behind the same cause
--   owed               no successful re-sweep run at all: the nightly re-sweep sweeps these, earliest first
-- failed_nights: on how many distinct nights (UTC date of the run's start) a re-sweep run for the day failed or ended
-- partial -- from meta.run_log.resweep_day, so only runs from change 0021 on are counted.
--
-- The day of a successful run is read from its batches as before (max(window_to) - 1 day), not from resweep_day:
-- the runs before this change have no resweep_day, and both agree for every run after it.
-- SECURITY INVOKER: each caller reads with its own privileges (oss911_transform, oss911_ingest and oss911_monitor
-- all read these four meta tables).
-- ---------------------------------------------------------------------
CREATE FUNCTION meta.resweep_open_days(p_source_id text, p_core_model text, p_from date, p_to date)
RETURNS TABLE (source_day date, state text, failed_nights integer)
LANGUAGE sql STABLE
AS $$
    with sweep_runs as (
        select (max(b.window_to)::timestamp - interval '1 day')::date as source_day,
               bool_and(exists (select 1 from meta.staging_batch_state s
                                 where s.model = p_core_model and s.run_id = b.run_id and s.batch_seq = b.batch_seq)
                        or exists (select 1 from meta.quarantine_batch q
                                    where q.run_id = b.run_id and q.batch_seq = b.batch_seq
                                      and q.state = 'discarded')) as in_core
          from meta.ingest_batch b
          join meta.run_log r on r.run_id = b.run_id and r.outcome = 'success'
         where b.source_id = p_source_id and b.mode = 'resweep'
         group by b.run_id
    ),
    per_day as (
        select source_day, bool_or(in_core) as done from sweep_runs group by source_day
    ),
    failed as (
        select resweep_day as source_day, count(distinct (started_at at time zone 'UTC')::date)::integer as nights
          from meta.run_log
         where source_id = p_source_id and resweep_day between p_from and p_to
           and outcome in ('failed', 'partial')
         group by resweep_day
    )
    select d::date,
           case when p.source_day is null then 'owed' else 'pending' end,
           coalesce(f.nights, 0)
      from generate_series(p_from, p_to, interval '1 day') d
      left join per_day p on p.source_day = d::date
      left join failed f on f.source_day = d::date
     where not coalesce(p.done, false)
     order by 1
$$;
COMMENT ON FUNCTION meta.resweep_open_days(text, text, date, date) IS
    'Source days from p_from to p_to whose re-sweep has not reached p_core_model: pending (swept, a batch on its way) or owed (never swept successfully), with the nights a re-sweep of the day failed. The one definition shared by closing, monitoring and the nightly re-sweep (DD-103)';
REVOKE ALL ON FUNCTION meta.resweep_open_days(text, text, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION meta.resweep_open_days(text, text, date, date)
    TO oss911_transform, oss911_ingest, oss911_monitor;

-- ---------------------------------------------------------------------
-- The exporter reports a disabled source as "disabled since" in the daily digest instead of alerting on it (DD-103
-- item three). When it was disabled is in the M-01 change log; the exporter may read which source, which parameter,
-- the new value and when -- not who, nor why (those stay with the console, LD-06 2.5).
-- ---------------------------------------------------------------------
GRANT USAGE ON SCHEMA audit TO oss911_monitor;
GRANT SELECT (source_id, param_name, new_value, changed_at) ON audit.runtime_param_change_log TO oss911_monitor;
