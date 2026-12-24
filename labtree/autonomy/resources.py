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
        busy = {r[0] for r in conn.execute("SELECT device FROM leases WHERE host=?", (host,))}
        selected = [i for i in dict.fromkeys(target.devices) if i not in busy][:count]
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
