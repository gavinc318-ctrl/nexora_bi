"""Ingestion DAGs, generated from the DAG manifest (DD-84 · DD-85 · LD-01 2.1 · 2.5 · 4.4 · LD-06 2.4).

The DAGs read only the manifest /opt/oss911/release/dags.json, never the contract YAML: the contracts have one
runtime reading point, the database, and deployment writes the manifest from the database after the contract
sync has committed (`oss911-ingest dag-manifest`, 45-contracts.yml). Reading the YAML here would make a second
reading point, with a window in which the two disagree -- and a failed release would already have changed what
is scheduled. A missing or unreadable manifest is an import error: nothing is scheduled from a guess.

Per source in the manifest (every source managed in the database, disabled ones too -- start / stop is
meta.source_contract.enabled; a disabled source's run does nothing, exits 3 and the task is marked skipped: neither a
success that would hide days nor a failure that would page, DD-103 item two):
  ingest_<source>    every <schedule>: oss911-ingest run --source <source>                  (incremental)
  resweep_<source>   nightly at 02:00 in the source's time zone: oss911-ingest run --source <source> --mode resweep
                     --owed --from <first day> --core-model <model> --limit <n> (DD-103). Only for sources with a time
                     window and lookback AND a first day in contracts/resweep.yml (no date, no re-sweep: the date is
                     decided at go-live). Catches calls longer than the lookback (LD-01 4.4). The program sweeps every
                     source day owed since the first day, earliest first, at most n per run (a failed run is
                     retried twice, each retry with the full n: up to 3n a night) -- the days are not
                     the DAG's logical dates any more, so a failed night, a stopped machine or a disabled source
                     leaves days the next night sweeps by itself; nobody clears tasks (DD-103 item one). No catch-up:
                     one run a night is enough, the program catches up
Both go through the source's pool, so they never download at the same time; the advisory lock in the program
covers manual runs outside Airflow.

Rules carried by every task here; the ingestion program and its exit codes depend on them:
  - skip_on_exit_code=3, the program's "source disabled" (DD-103); never BashOperator's default 99, which would
    turn an unexpected exit into a silent skip (DD-84)
  - retries are bounded and the same for every exit code (LD-01 2.5): a failed batch moves no watermark and
    raw de-duplicates, so a retry can at worst repeat work
  - execution_timeout 30 min, a first value: batches commit one by one, so a timeout (SIGTERM, rolled back and
    logged by the program) loses only the batch in progress, and every run makes net progress
  - env is set explicitly, without the Airflow process environment: the worker's environment holds the
    metadata database connection string, and the program reads its own credentials from /etc/oss911
  - one run at a time per DAG, no catch-up for either: an incremental run starts from the watermark and a re-sweep
    from what is owed, so catching up is the program's job
  - a manually triggered re-sweep (af dags trigger resweep_<source>) sweeps what is owed now, like the nightly one
New DAGs start paused; enabling them is the first-go-live acceptance step (runbook/11), and redeployment never
changes the pause state.
"""

from __future__ import annotations

import json
import os
from datetime import datetime, timedelta

import pendulum
from airflow.providers.standard.operators.bash import BashOperator
from airflow.sdk import DAG

MANIFEST = os.environ.get("OSS911_DAG_MANIFEST", "/opt/oss911/release/dags.json")
INGEST_BIN = "/opt/oss911/venv-ingest/bin/oss911-ingest"
# The re-sweep runs at 02:00 in the source's own time zone (manifest "timezone", from the contract): it follows the
# source's day, not the reporting day. Its range is one day per run; to be revisited after ICP questions Q19 / Q20
RESWEEP_SCHEDULE = "0 2 * * *"
UTC = pendulum.timezone("UTC")
EXIT_DISABLED = 3        # oss911-ingest: the source is disabled (cli.py)

DEFAULT_ARGS = {
    "owner": "oss911",
    "retries": 2,
    "retry_delay": timedelta(minutes=2),
    "execution_timeout": timedelta(minutes=30),
}
TASK_ENV = {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}


def _dag(dag_id: str, description: str, schedule, tags: list[str], start_date: datetime,
         catchup: bool) -> DAG:
    return DAG(dag_id=dag_id, description=description, schedule=schedule, start_date=start_date,
               catchup=catchup, max_active_runs=1, default_args=DEFAULT_ARGS, tags=tags)


def _task(task_id: str, command: str, pool: str) -> BashOperator:
    return BashOperator(task_id=task_id, bash_command=command, pool=pool,
                        skip_on_exit_code=EXIT_DISABLED, env=TASK_ENV, append_env=False)


with open(MANIFEST, encoding="utf-8") as _fh:
    _sources = json.load(_fh)["sources"]

for _s in _sources:
    _sid, _pool = _s["source_id"], _s["pool"]
    # Incremental: the cron expression is read in UTC; no catch-up, so the start date only has to lie in the past
    with _dag(f"ingest_{_sid}", f"Incremental ingestion of {_sid} (contract v{_s['contract_version']})",
              _s["schedule"], ["ingest", _sid], datetime(2026, 10, 1, tzinfo=UTC), catchup=False) as _d:
        _task("incremental", f"{INGEST_BIN} run --source {_sid}", _pool)
    globals()[_d.dag_id] = _d

    if _s["resweep"]:
        from airflow.timetables.trigger import CronTriggerTimetable

        _tz = pendulum.timezone(_s["timezone"])
        with _dag(f"resweep_{_sid}", f"Nightly re-sweep of {_sid}: the owed source days since {_s['resweep_from']}, "
                                     f"earliest first, at most {_s['resweep_limit']} per run",
                  CronTriggerTimetable(RESWEEP_SCHEDULE, timezone=_tz), ["ingest", "resweep", _sid],
                  datetime(2026, 10, 1, tzinfo=UTC), catchup=False) as _d:
            _task("resweep", f"{INGEST_BIN} run --source {_sid} --mode resweep --owed --from {_s['resweep_from']} "
                             f"--core-model {_s['resweep_core_model']} --limit {_s['resweep_limit']}", _pool)
        globals()[_d.dag_id] = _d
