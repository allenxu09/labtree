"""Local operator settings and an independent journal per opted-in project."""

from __future__ import annotations

import hashlib
import json
import os
import secrets
import sqlite3
import time
from contextlib import contextmanager

from labtree.registry import REGISTRY_PATH
from labtree.store import LabTreeStore

from .schema import Access, Start


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def key(prefix):
    return prefix + "-" + secrets.token_hex(8)


def home():
    return REGISTRY_PATH.parent


def operator(store):
    # A different project moved into an old path must never inherit its permissions.
    try:
        stat = store.dir.lstat()
    except FileNotFoundError:
        identity = (str(store.root), None)
    else:
        identity = (str(store.root), stat.st_dev, stat.st_ino, getattr(stat, "st_birthtime_ns", None))
    return home() / "access" / hashlib.sha256(encode(identity).encode()).hexdigest()


def authorize(store, access):
    if not store.is_initialized():
        raise ValueError("Initialize this project first")
    from labtree.legacy import ensure_writable

    ensure_writable(store, enabling=True)
    # Validate (or initialize) the journal before publishing any credentials.
    try:
        with _database(store, write=True) as db:
            db.execute("SELECT id, spec, state, created, changed, wake, reason, idle FROM missions LIMIT 0")
    except sqlite3.Error as exc:
        raise ValueError(f"无法启用项目，运行数据库不可用：{exc}") from exc
    directory = operator(store)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    token = directory / "token"
    if not token.exists():
        with token.open("x") as f:
            f.write(secrets.token_urlsafe(32))
    atomic(directory / "access.json", access.model_dump_json(indent=2))


def atomic(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name("." + key("tmp"))
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def access_for(store):
    from labtree.legacy import ensure_writable

    ensure_writable(store)
    path = operator(store) / "access.json"
    if not path.is_file() or not store.is_initialized() or store.dir.is_symlink():
        raise ValueError("Autonomy disabled. Enable this specific project locally first.")
    return Access.model_validate_json(path.read_text())


SCHEMA = """
CREATE TABLE IF NOT EXISTS missions(
 id TEXT PRIMARY KEY, spec TEXT NOT NULL, state TEXT NOT NULL, created REAL NOT NULL,
 changed REAL NOT NULL, wake REAL, reason TEXT DEFAULT '', idle INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS tasks(
 id TEXT PRIMARY KEY, mission TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL,
 request TEXT NOT NULL, origin TEXT, node TEXT, created REAL NOT NULL, started REAL, ended REAL,
 pid INTEGER, provider TEXT, session TEXT, workspace TEXT, revision TEXT, final_revision TEXT,
 summary TEXT DEFAULT '', devices TEXT DEFAULT '[]', usage TEXT DEFAULT '{}',
 context TEXT, attempt TEXT, deadline REAL, exit_code INTEGER);
CREATE INDEX IF NOT EXISTS queue ON tasks(mission,state,created);
CREATE TABLE IF NOT EXISTS journal(
 seq INTEGER PRIMARY KEY, id TEXT UNIQUE, mission TEXT, kind TEXT, source TEXT, created REAL, body TEXT);
CREATE INDEX IF NOT EXISTS history ON journal(mission,seq);
CREATE TABLE IF NOT EXISTS receipts(
 mission TEXT, request_id TEXT, command TEXT, result TEXT, PRIMARY KEY(mission,request_id));
"""


def database(store: LabTreeStore, *, write=True):
    access_for(store)
    return _database(store, write=write)


@contextmanager
def _database(store: LabTreeStore, *, write):
    path = store.dir / "runtime.db"
    if path.is_symlink() or (path.is_file() and path.stat().st_nlink != 1):
        raise ValueError("Invalid runtime path")
    db = sqlite3.connect(path, timeout=12, isolation_level=None, check_same_thread=False)
    db.row_factory = sqlite3.Row
    try:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='missions'").fetchone():
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript(SCHEMA)
        db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        yield db
        db.commit()
    finally:
        db.close()


def find(db, table, ident):
    row = db.execute(f"SELECT * FROM {table} WHERE id=?", (ident,)).fetchone()
    if row is None:
        raise ValueError(f"Unknown {table} id {ident}")
    return row


def mission(db, mid):
    row = dict(find(db, "missions", mid))
    row["round_started"] = db.execute(
        "SELECT max(created) FROM journal WHERE mission=? AND kind='round'", (mid,)
    ).fetchone()[0] or row["created"]
    return row, Start.model_validate_json(row["spec"])


def record(db, mid, kind, data, source="human"):
    ident = key(kind)
    db.execute(
        "INSERT INTO journal(id,mission,kind,source,created,body) VALUES (?,?,?,?,?,?)",
        (ident, mid, kind, source, time.time(), encode(data)),
    )
    db.execute("UPDATE missions SET changed=? WHERE id=?", (time.time(), mid))
    return ident


def rows(cursor):
    for row in cursor:
        data = dict(row)
        for field in ("body", "spec", "request", "devices", "usage"):
            if field in data:
                data[field] = json.loads(data[field])
        yield data


def history(db, mid, kind=None):
    if kind:
        return list(
            rows(db.execute("SELECT * FROM journal WHERE mission=? AND kind=? ORDER BY seq", (mid, kind)))
        )
    return list(rows(db.execute("SELECT * FROM journal WHERE mission=? ORDER BY seq", (mid,))))


def tasks(db, mid, *, private=False):
    result = list(rows(db.execute("SELECT * FROM tasks WHERE mission=? ORDER BY created", (mid,))))
    if not private:
        # Session identifiers are private to the runtime. Provider events already
        # expose a public root task for continuity and usage reporting.
        for item in result:
            item["session"] = None
            for field in ("context", "attempt", "pid", "workspace"):
                item.pop(field, None)
    return result


def set_state(db, mid, state, reason="", source="system"):
    db.execute("UPDATE missions SET state=?,reason=?,wake=NULL WHERE id=?", (state, reason, mid))
    return record(db, mid, "state", {"state": state, "reason": reason}, source)
