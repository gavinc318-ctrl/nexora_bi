"""The first write where there is nothing to lock (DD-104 note of 2026-12-22, item one), with two connections.

Two administrators look at the same empty state and both confirm. "As shown" must refuse the second: a first write
is a plain insert or happens under a lock, never an insert that turns into an overwrite. Each test holds the first
change open in one connection, starts the second in another thread, commits the first, and expects the second
refused -- and the first's value to be what stays. The three paths: a member's first translation (M-10), a source's
first hot-tuned value (M-01), an agent's first supervisor mark (M-10).
"""

from __future__ import annotations

import datetime as dt
import os
import threading
import time
import uuid

import psycopg
import pytest

from oss911_svc import admin_reference, admin_sources
from oss911_svc.errors import ApiError, ChangedMeanwhile, RequestInvalid

UTC = dt.timezone.utc
ONE = admin_sources.Actor(subject="id-zzfw1", display="zzfw1", client_kind="api", client_address=None)
TWO = admin_sources.Actor(subject="id-zzfw2", display="zzfw2", client_kind="api", client_address=None)


def _dsn(name):
    value = os.environ.get(name)
    if not value:
        pytest.skip(f"{name} is not set: no test database")
    return value


@pytest.fixture()
def owner():
    with psycopg.connect(_dsn("OSS911_SVC_TEST_AUDIT_DSN"), autocommit=True) as conn:
        yield conn


@pytest.fixture()
def connect():
    dsn = _dsn("OSS911_SVC_TEST_ADMIN_DSN")
    return lambda: psycopg.connect(dsn, prepare_threshold=None)


@pytest.fixture()
def agent(owner):
    site = owner.execute("select site_sk from core.dim_site where site_code = 'MKK'").fetchone()[0]
    owner.execute("""insert into core.dim_agent (agent_sk, site_sk, src_natural_key, name_ar, name_en, role_code,
                                                 valid_from, src_system, run_id, contract_version)
                     values (%s, %s, 'zz902', 'Zz Two', 'Zz Two', 'call_taker', '1970-01-01 00:00+00', 'icp', %s, 1)""",
                  (uuid.uuid4(), site, uuid.uuid4()))
    yield "zz902"
    owner.execute("delete from meta.label_override where src_natural_key = 'zz902'")
    owner.execute("delete from meta.agent_role_override where agent_no = 'zz902'")
    owner.execute("delete from audit.reference_data_change_log where changed_by in ('id-zzfw1', 'id-zzfw2')")
    owner.execute("delete from core.dim_agent where src_natural_key = 'zz902'")


def race(connect, first, second):
    """first(conn) runs and is held uncommitted; second(conn) starts in another thread meanwhile; first commits.
    Returns (what second raised or returned, whether second was still waiting when first committed)."""
    out = {}
    with connect() as a:
        first(a)

        def run():
            with connect() as b:
                try:
                    out["result"] = second(b)
                    b.commit()
                except ApiError as exc:
                    out["result"] = exc
        t = threading.Thread(target=run)
        t.start()
        time.sleep(0.5)
        waiting = t.is_alive()
        a.commit()
    t.join(10)
    return out.get("result"), waiting


def test_first_translation(connect, owner, agent):
    def confirm(actor, text):
        return lambda conn: admin_reference.set_labels(conn, actor, "dim_agent", agent, "Zz Two",
                                                       {"en": {"text": text, "expected": None}}, "zz race")
    result, waiting = race(connect, confirm(ONE, "First"), confirm(TWO, "Second"))
    assert waiting, "the second insert should wait for the first's uncommitted row"
    assert isinstance(result, ChangedMeanwhile), result
    assert owner.execute("select label_text, confirmed_by from meta.label_override where src_natural_key = %s",
                         (agent,)).fetchone() == ("First", "id-zzfw1")
    assert owner.execute("""select count(*) from audit.reference_data_change_log
                             where changed_by = 'id-zzfw2'""").fetchone()[0] == 0


def test_first_hot_tuned_value(connect, owner):
    source, name = "icp_cdr_voice", "lookback_minutes"
    if owner.execute("select 1 from meta.source_runtime_param where source_id = %s and param_name = %s",
                     (source, name)).fetchone():
        pytest.skip("lookback_minutes already holds a value in this database")
    try:
        def tune(actor, value):
            return lambda conn: admin_sources.set_param(conn, actor, source, name, value, None, "zz race")
        result, waiting = race(connect, tune(ONE, "40"), tune(TWO, "41"))
        assert waiting, "the second should wait for the source's M-01 lock"
        assert isinstance(result, ChangedMeanwhile), result
        assert owner.execute("select param_value, updated_by from meta.source_runtime_param where source_id = %s "
                             "and param_name = %s", (source, name)).fetchone() == ("40", "id-zzfw1")
    finally:
        owner.execute("delete from meta.source_runtime_param where source_id = %s and param_name = %s "
                      "and updated_by in ('id-zzfw1', 'id-zzfw2')", (source, name))
        owner.execute("delete from audit.runtime_param_change_log where changed_by in ('id-zzfw1', 'id-zzfw2')")


def test_first_mark(connect, owner, agent):
    start = dt.datetime.now(UTC).replace(microsecond=0) + dt.timedelta(days=1)

    def mark(actor):
        return lambda conn: admin_reference.add_mark(conn, actor, agent, start, None, start, "zz race")
    result, waiting = race(connect, mark(ONE), mark(TWO))
    assert waiting, "the second should wait for the agent's M-10 lock"
    assert isinstance(result, RequestInvalid) and "already has mark" in result.message, result
    assert owner.execute("select changed_by from meta.agent_role_override where agent_no = %s",
                         (agent,)).fetchall() == [("id-zzfw1",)]
