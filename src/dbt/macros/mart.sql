{#- Publishing mart tables by day, with close versions (DD-81 · DD-97 2026-11-16 items six to nine · DD-99).

    A mart model (models/mart/*.sql) publishes one view (models/mart/calc, schema staging) that computes the
    table's rows for every day from core. A run writes whole days, never part of one:

      var mart_kind = intraday (hourly)
        every day not closed yet, from the first open day (at most a week back) to today, is rewritten as
        close_version 0, "provisional": its rows are deleted and written again each time (item six)
      var mart_kind = nightly (daily)
        closing: the open days whose data is final, in date order up to the first one that is not, are written as
        close_version 1 and their provisional rows deleted. Final = the day's re-sweep has reached core: every
        source day (in the source's time zone) the report day overlaps was re-swept by a successful run whose
        batches were all consumed by fact_call_leg -- or discarded in quarantine: a person decided, no data will
        come (Mac side 2026-11-16); a batch still pending holds the day. Source days before the source's first
        re-sweep day (contracts/resweep.yml, var resweep_from, passed by publish_marts_nightly from the DAG manifest)
        count as final -- no re-sweep will come for them (item seven); from that day on, every source day must have
        been re-swept so. The boundary is that configured day, never derived from the re-sweeps that succeeded: with
        the 15th pending and the 16th swept, the 15th would otherwise pass for history (Mac side review 2026-11-17,
        DD-97 note). A day is never closed past an open one: the first
        open day is "the day after the last closed one", so a gap would be skipped for good. Calls still
        incomplete then are not counted (they show in incomplete_calls)
        correction: each of the last 7 closed days is recomputed and compared with its latest version, row by
        row; a difference writes the whole day again as close_version + 1, the earlier rows stay (item eight).
        Changes further back are not corrected automatically
      closing of the agent marts (observed=[sources], DD-101 item five): the two agent sources have no date
        parameter and cannot be re-swept (DD-98), so "final" cannot mean "re-swept". A day is final when, for each
        source, every observation batch of that day (meta.ingest_batch mode observation, window_from the day) is in
        core or discarded -- a batch still pending holds it -- and the source has a batch of a later day in core:
        ingestion has moved past the day, so its last observations are in (a run that stopped at 15:00 does not let
        the day close at night as if the evening had been seen). Everything else -- closing in date order, the
        7-day correction window -- is as above
      Each kind written is one meta.data_publication row; each day written is one meta.mart_day_publication row,
      zero rows included (DD-97 review). Every mart row carries close_version and the publication_seq that wrote it.

    The model, its hooks and its insert run in one transaction; the steps share temporary tables dropped at
    commit: mart_closed (latest closed version per day), mart_days (days to write: kind, version, publication),
    mart_cand (their rows from the view). -#}


{#- The days of days_relation (a CTE with date_key) whose source data is final; see the header. source_id: the
    source whose re-sweep decides it; its contract gives the time zone, var resweep_from its first re-sweep day and
    var resweep_core_model the model its re-swept batches must reach (both from contracts/resweep.yml through the
    DAG manifest). Whether a source day's re-sweep has reached core is asked of meta.resweep_open_days (change 0021):
    the nightly re-sweep and the monitoring call the same function with the same model, so the day the closing waits
    for is the day the re-sweep sweeps and the alert names (DD-103). Pending and owed days both hold the closing. -#}
{% macro mart_final_days(source_id, days_relation) -%}
{%- set first_day = (var('resweep_from', {}) or {}).get(source_id) -%}
{%- set core_model = (var('resweep_core_model', {}) or {}).get(source_id) -%}
{%- if execute and not (first_day is string and modules.re.fullmatch('[0-9]{4}-[0-9]{2}-[0-9]{2}', first_day)) -%}
    {{ exceptions.raise_compiler_error("closing needs var resweep_from." ~ source_id ~ ": the source's first re-sweep day "
       ~ "(YYYY-MM-DD, contracts/resweep.yml; publish_marts_nightly passes it from the DAG manifest), got "
       ~ first_day) }}
{%- endif -%}
{%- if execute and not (core_model is string and modules.re.fullmatch('[a-z][a-z0-9_]*', core_model)) -%}
    {{ exceptions.raise_compiler_error("closing needs var resweep_core_model." ~ source_id ~ ": the model its re-swept "
       ~ "batches must reach (contracts/resweep.yml core_model; publish_marts_nightly passes it from the DAG manifest), "
       ~ "got " ~ core_model) }}
{%- endif -%}
    with tz as (
        select definition #>> '{window,source_timezone}' as src_tz
          from meta.source_contract where source_id = '{{ source_id }}'
    ),
    unswept as (              -- pending or owed, from the first re-sweep day to the day after the last report day:
        select o.source_day   -- a report day's source days lie within a day of it, whatever the two time zones
          from tz, meta.resweep_open_days('{{ source_id }}', '{{ core_model }}', date '{{ first_day }}',
                   (select to_date(max(d.date_key)::text, 'YYYYMMDD') + 1 from {{ days_relation }} d)) o
    )
    select o.date_key
      from {{ days_relation }} o, tz
     where not exists (
         select 1
           from generate_series(
                    ((to_date(o.date_key::text, 'YYYYMMDD')::timestamp
                      at time zone '{{ var("report_timezone") }}') at time zone tz.src_tz)::date,
                    (((to_date(o.date_key::text, 'YYYYMMDD') + 1)::timestamp
                      at time zone '{{ var("report_timezone") }}' - interval '1 microsecond')
                      at time zone tz.src_tz)::date,
                    interval '1 day') sd
          where sd::date >= date '{{ first_day }}'
            and sd::date in (select source_day from unswept))
{%- endmacro %}


{#- The days of days_relation (a CTE with date_key) whose agent observations are final; see the header (closing of
    the agent marts). sources: the source_ids; each one's core model is fact_<source without icp_>. -#}
{% macro mart_observed_days(sources, days_relation) -%}
{%- set core_model = {'icp_agent_session': 'fact_agent_session', 'icp_agent_day': 'fact_agent_day'} -%}
{%- for sid in sources if sid not in core_model -%}
    {{ exceptions.raise_compiler_error("mart_observed_days knows the core model of " ~ core_model.keys() | join(', ')
       ~ ", not of " ~ sid) }}
{%- endfor -%}
    select o.date_key
      from {{ days_relation }} o
     where true
    {%- for sid in sources %}
       -- {{ sid }}: no batch of the day outside core, and a later day's batch in core
       and not exists (
           select 1 from meta.ingest_batch b
            where b.source_id = '{{ sid }}' and b.mode = 'observation'
              and b.window_from = to_char(to_date(o.date_key::text, 'YYYYMMDD'), 'YYYY-MM-DD')
              and not {{ mart_batch_done('b', core_model[sid]) }})
       and exists (
           select 1 from meta.ingest_batch b
            where b.source_id = '{{ sid }}' and b.mode = 'observation'
              and b.window_from > to_char(to_date(o.date_key::text, 'YYYYMMDD'), 'YYYY-MM-DD')
              and exists (select 1 from meta.staging_batch_state s
                           where s.model = '{{ core_model[sid] }}' and s.run_id = b.run_id
                             and s.batch_seq = b.batch_seq))
    {%- endfor %}
{%- endmacro %}

{#- A batch b is done for a core model: the model took it, or a person discarded it in quarantine -#}
{% macro mart_batch_done(b, model) -%}
(exists (select 1 from meta.staging_batch_state s
          where s.model = '{{ model }}' and s.run_id = {{ b }}.run_id and s.batch_seq = {{ b }}.batch_seq)
 or exists (select 1 from meta.quarantine_batch q
             where q.run_id = {{ b }}.run_id and q.batch_seq = {{ b }}.batch_seq and q.state = 'discarded'))
{%- endmacro %}


{#- The calc view's columns, in order (the mart table is these plus close_version and publication_seq) -#}
{% macro mart_columns(calc) -%}
    {%- if execute -%}
        {%- for c in adapter.get_columns_in_relation(calc) -%}{{ adapter.quote(c.name) }}{{ ", " if not loop.last }}{%- endfor -%}
    {%- else -%}*{%- endif -%}
{%- endmacro %}


{#- A column the calc view has gained is added to the mart table before anything else (DD-101 note 2026-11-24:
    day_count). The rows already there keep NULL in it: closed versions are history as it was served and are not
    rewritten (DD-81); the nightly correction writes a new version of each of the last 7 closed days, since the
    recomputed rows now differ, and older days keep NULL. A column the view no longer has is refused: old columns are
    kept (DD-97 item two), a metric version may still read it. Runs in the model's transaction, before dbt compares
    the two schemas (on_schema_change fail then finds them equal). -#}
{% macro mart_add_new_columns(calc) -%}
{%- if execute and is_incremental() -%}
    {%- set have = adapter.get_columns_in_relation(this) | map(attribute='name') | list -%}
    {%- set calc_cols = adapter.get_columns_in_relation(calc) -%}
    {%- set calc_names = calc_cols | map(attribute='name') | list -%}
    {%- for name in have if name not in calc_names + ['close_version', 'publication_seq'] -%}
        {{ exceptions.raise_compiler_error(this ~ " has column " ~ name ~ ", which " ~ calc ~ " no longer computes: "
           ~ "a mart column is never dropped (DD-97 item two); compute it again, or end it in a new table") }}
    {%- endfor -%}
    {%- for c in calc_cols if c.name not in have %}
alter table {{ this }} add column {{ adapter.quote(c.name) }} {{ c.data_type }};
    {%- endfor %}
{%- endif -%}
{%- endmacro %}


{#- Pre-hook: decide the days, compute their rows, drop corrections that change nothing, open the publications,
    delete the provisional rows of the days about to be written. Closing: source_id names the source whose re-sweep
    decides it (mart_final_days); observed, a list of agent sources, closes by observation instead
    (mart_observed_days). -#}
{% macro mart_plan(calc, source_id=none, observed=none) -%}
{%- if execute and (source_id is none) == (observed is none) -%}
    {{ exceptions.raise_compiler_error("mart_plan needs either source_id (re-sweep) or observed (agent sources)") }}
{%- endif -%}
{%- set kind = var('mart_kind', none) -%}
{%- if execute and kind not in ('intraday', 'nightly') -%}
    {{ exceptions.raise_compiler_error("mart models need var mart_kind: intraday or nightly (got " ~ kind ~ ")") }}
{%- endif -%}
{%- set today = "(now() at time zone '" ~ var('report_timezone') ~ "')::date" -%}
{%- set table_name = this.schema ~ '.' ~ this.identifier -%}
{%- set cols = mart_columns(calc) -%}
{{ mart_add_new_columns(calc) }}
create temp table mart_closed on commit drop as
select date_key, max(close_version) as close_version
  from meta.mart_day_publication
 where mart_table = '{{ table_name }}' and close_version >= 1
 group by date_key;

create temp table mart_days (date_key integer primary key, kind text not null, close_version integer not null,
                             publication_seq bigint) on commit drop;

-- Open days: from the day after the last closed one (or the first day with data) to today
with first_open as (
    select coalesce((select to_date(max(date_key)::text, 'YYYYMMDD') + 1 from mart_closed),
                    (select to_date(min(date_key)::text, 'YYYYMMDD') from {{ calc }})) as day
),
open_days as (
    select to_char(d, 'YYYYMMDD')::integer as date_key
      from first_open f, generate_series(f.day, {{ today }}, interval '1 day') d
     where f.day is not null
)
{%- if kind == 'intraday' %}
insert into mart_days (date_key, kind, close_version)
select date_key, 'intraday', 0
  from open_days
 where date_key >= to_char({{ today }} - 6, 'YYYYMMDD')::integer;
{%- else %},
final as ({{ mart_observed_days(observed, 'open_days') if observed is not none
               else mart_final_days(source_id, 'open_days') }}),
blocked as (
    select min(o.date_key) as date_key from open_days o
     where o.date_key not in (select * from final)
)
-- Never today: a day not yet over is not final, whatever the sources say. Without this, a source whose first
-- re-sweep day is still ahead (resweep_from in the future, as when a source is added) makes every open day "history",
-- today included, and the night's run closes it with a few hours of data (found 2026-12-01)
insert into mart_days (date_key, kind, close_version)
select o.date_key, 'nightly', 1
  from open_days o
 where o.date_key < coalesce((select date_key from blocked), 2147483647)
   and o.date_key < to_char({{ today }}, 'YYYYMMDD')::integer;

-- Corrections: the last 7 closed days, recomputed; kept below only where they differ
insert into mart_days (date_key, kind, close_version)
select date_key, 'correction', close_version + 1
  from mart_closed
 where date_key >= (select to_char(to_date(max(date_key)::text, 'YYYYMMDD') - 6, 'YYYYMMDD')::integer
                      from mart_closed);
{%- endif %}

create temp table mart_cand on commit drop as
select {{ cols }} from {{ calc }} where date_key in (select date_key from mart_days);

{% if kind == 'nightly' and is_incremental() -%}
-- A correction that changes no row is not a new version
delete from mart_days d
 where d.kind = 'correction'
   and not exists (
       (select {{ cols }} from mart_cand c where c.date_key = d.date_key
        except all
        select {{ cols }} from {{ this }} t where t.date_key = d.date_key and t.close_version = d.close_version - 1)
       union all
       (select {{ cols }} from {{ this }} t where t.date_key = d.date_key and t.close_version = d.close_version - 1
        except all
        select {{ cols }} from mart_cand c where c.date_key = d.date_key));
{%- endif %}

-- One publication per kind written; its number goes on every row of it
with p as (
    insert into meta.data_publication (kind, date_from, date_to, run_id)
    select kind, min(date_key), max(date_key), '{{ invocation_id }}'
      from mart_days group by kind
    returning publication_seq, kind
)
update mart_days d set publication_seq = p.publication_seq from p where p.kind = d.kind;

{% if is_incremental() -%}
-- The provisional rows of every day written are replaced (rows of closed versions are never touched)
delete from {{ this }} where close_version = 0 and date_key in (select date_key from mart_days);
{%- endif %}
{%- endmacro %}


{#- The model's select: the rows of the days to write, with their version and publication -#}
{% macro mart_rows(calc) -%}
select c.*, d.close_version, d.publication_seq
  from mart_cand c
  join mart_days d on d.date_key = c.date_key
{%- endmacro %}


{#- Post-hook: one record per day written, with its row count (zero included) -#}
{% macro mart_register() -%}
insert into meta.mart_day_publication (mart_table, date_key, close_version, publication_seq, row_count)
select '{{ this.schema }}.{{ this.identifier }}', d.date_key, d.close_version, d.publication_seq,
       (select count(*) from mart_cand c where c.date_key = d.date_key)
  from mart_days d
{%- endmacro %}
