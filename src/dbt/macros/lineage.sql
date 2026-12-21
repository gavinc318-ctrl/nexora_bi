{#- on-run-end: which core tables each raw table feeds, from dbt's own graph, into meta.raw_lineage (change 0022).

    M-03 shows, before a quarantined batch is released, which metrics it will be recomputed into (LD-06 2.3 · 3.3).
    The metric registry knows a metric's core tables; the way from a raw table to them is only in this graph. So dbt
    writes it, and no copy is kept by hand that could drift from the models.

    A staging model reads raw by name, not through source() -- a source() would carry the database name, which the
    pgBouncer alias refuses as a cross-database reference (CLAUDE.md section 5, item two) -- so the raw tables of a
    staging model are the raw.<name> its code names. From there every model downstream counts, through any schema;
    the core ones are recorded. A dependency a model takes by a literal name instead of ref() is not in the graph
    (fact_call_leg's lookup of core.dim_agent): the lineage then says less than is true, never more.

    Only on build and run, after every command: the graph is the whole project whatever was selected. Rows that
    did not change are not touched (DD-78); a pair no longer in the graph is deleted. -#}
{% macro record_raw_lineage() %}
    {%- if not execute or invocation_args_dict.get('which') not in ('build', 'run') -%}
        {{ return('') }}
    {%- endif -%}
    {%- set models = {} -%}
    {%- set children = {} -%}
    {%- for n in graph.nodes.values() if n.resource_type == 'model' -%}
        {%- do models.update({n.unique_id: n}) -%}
        {%- for p in n.depends_on.nodes -%}
            {%- do children.setdefault(p, []).append(n.unique_id) -%}
        {%- endfor -%}
    {%- endfor -%}
    {%- set pairs = [] -%}
    {%- for n in models.values() if n.schema == 'staging' -%}
        {%- set raws = modules.re.findall('\\braw\\.([a-z_][a-z0-9_]*)\\b', n.raw_code) | unique | list -%}
        {%- if raws -%}
            {%- set reached = [n.unique_id] -%}
            {#- Breadth first, a fixed number of passes: Jinja has no while; the graph is a few levels deep -#}
            {%- for _ in range(20) -%}
                {%- for u in reached | list -%}
                    {%- for c in children.get(u, []) if c not in reached -%}
                        {%- do reached.append(c) -%}
                    {%- endfor -%}
                {%- endfor -%}
            {%- endfor -%}
            {%- for u in reached if models[u].schema == 'core' -%}
                {%- for r in raws -%}
                    {%- do pairs.append("('raw." ~ r ~ "', 'core." ~ (models[u].alias or models[u].name) ~ "')") -%}
                {%- endfor -%}
            {%- endfor -%}
        {%- endif -%}
    {%- endfor -%}
    {%- if pairs | length == 0 -%}
        {{ return('') }}
    {%- endif -%}
    with wanted (raw_table, core_table) as (values {{ pairs | unique | join(', ') }}),
    gone as (
        delete from meta.raw_lineage l
         where not exists (select 1 from wanted w where w.raw_table = l.raw_table and w.core_table = l.core_table)
    )
    insert into meta.raw_lineage (raw_table, core_table)
    select raw_table, core_table from wanted
    on conflict (raw_table, core_table) do nothing
{% endmacro %}
