"""Device leases span opted-in projects in one operator profile."""

import sqlite3
import time
from contextlib import closing, contextmanager

from .storage import home


@contextmanager
def pool():
    with closing(sqlite3.connect(home() / "devices.db", timeout=10)) as conn, conn:
        conn.row_factory = sqlite3.Row
        conn.execute(
            "CREATE TABLE IF NOT EXISTS leases(host, device, project, task, started,PRIMARY KEY(host,device))"
        )
        conn.execute("BEGIN IMMEDIATE")
        yield conn


def reserve(store, job, target, count):
    if not count:
        return []
    host = target.host or "local"
    with pool() as conn:
        busy = {
            r[0]
            for r in conn.execute("SELECT device FROM leases WHERE host=?", (host,))
        }
        selected = [i for i in target.schedulable if i not in busy][:count]
        if len(selected) < count:
            return None
        conn.executemany(
            "INSERT INTO leases VALUES(?,?,?,?,?)",
            [(host, i, str(store.root), job, time.time()) for i in selected],
        )
    return selected


def release(job):
    with pool() as conn:
        conn.execute("DELETE FROM leases WHERE task=?", (job,))


def resources():
    with pool() as conn:
        return [dict(row) for row in conn.execute("SELECT * FROM leases")]


def gpu_budget(jobs, since, now):
    """Actual device time plus the unused reservations of live or uncertain jobs."""
    seconds = committed = 0.0
    cost = reserved_cost = 0.0
    for job in jobs:
        count = len(job["devices"])
        if job["created"] < since or not count or job["started"] is None:
            continue
        end = job["ended"] if job["ended"] is not None else now
        elapsed = max(0, end - job["started"]) * count
        held = elapsed
        if job["ended"] is None:
            held += max(0, (job["deadline"] or now) - now) * count
        seconds += elapsed
        committed += held
        rate = job["usage"].get("gpu_hourly_usd")
        if rate is None:
            cost = reserved_cost = None
        elif cost is not None:
            cost += elapsed / 3600 * rate
            reserved_cost += held / 3600 * rate
    return {
        "seconds": seconds,
        "committed_seconds": committed,
        "estimated_usd": cost,
        "committed_usd": reserved_cost,
    }


def price_block(limits, target):
    if limits.cost_usd is None:
        return ""
    if target.hourly_rate is None:
        return "已设费用上限，需先为机器配置 GPU 小时单价。"
    if limits.cost_usd == 0 and target.hourly_rate > 0:
        return "费用上限为零，无法使用付费 GPU。"
    return ""
