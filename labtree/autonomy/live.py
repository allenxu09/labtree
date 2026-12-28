"""A bounded preview of public Lead text, never a raw provider log."""

from __future__ import annotations

import json
import time

from .storage import atomic, encode


class Turn:
    def __init__(self, folder, started):
        self.folder = folder
        self.started = started or time.time()
        self.text = ""
        self.tools = 0
        self.activity = ""
        self.steps = []
        self.times = {}
        self.offset = 0
        self.last_write = 0
        self.dirty = False
        self.skip_line = False

    def enable(self, argv, provider, transport):
        if provider == "claude":
            argv.append("--include-partial-messages")
        elif transport in ("acp", "app-server"):
            argv.append("--public-stream")

    def accept(self, event, text="", at=None):
        elapsed = round(max(0, (at or time.time()) - self.started), 3)
        if event == "submitted":
            self.times.setdefault("submitted_seconds", elapsed)
        elif event == "text" and isinstance(text, str) and text:
            self.text = (self.text + text)[:32000]
            if self.text.strip():
                self.times.setdefault("first_text_seconds", elapsed)
        elif event == "tool":
            self.tools += 1
            self.text = ""
            label = " ".join(str(text or "").split())[:120]
            if label:
                self.activity = label
                if not self.steps or self.steps[-1]["label"] != label:
                    self.steps.append({"label": label, "elapsed": round(elapsed, 1)})
                    self.steps = self.steps[-12:]
        elif event == "status":
            label = " ".join(str(text or "").split())[:120]
            if not label:
                return
            self.activity = label
            if not self.steps or self.steps[-1]["label"] != label:
                self.steps.append({"label": label, "elapsed": round(elapsed, 1)})
                self.steps = self.steps[-12:]
        elif event == "reset":
            self.text = ""
        else:
            return
        self.dirty = True

    def flush(self):
        if self.dirty:
            try:
                payload = {"text": self.text, "tools": self.tools, **self.times}
                if self.activity:
                    payload["activity"] = self.activity
                if self.steps:
                    payload["steps"] = self.steps
                atomic(self.folder / "public.json", encode(payload))
            except (OSError, UnicodeError):
                # Preview failure must not cancel a submitted provider turn.
                pass
            self.last_write = time.monotonic()
            self.dirty = False

    def desktop(self, event, text=""):
        self.accept(event, text)
        if time.monotonic() - self.last_write >= 0.15 or event != "text":
            self.flush()

    def poll(self):
        # The supervisor already owns stdout. Only consume complete lines, in bounded chunks.
        with (self.folder / "stdout").open("rb") as stream:
            stream.seek(self.offset)
            while stream.tell() - self.offset < 1024 * 1024:
                start = stream.tell()
                line = stream.readline(512 * 1024)
                if not line.endswith(b"\n"):
                    if len(line) == 512 * 1024:
                        self.skip_line = True
                        continue
                    stream.seek(start)
                    break
                if self.skip_line:
                    self.skip_line = False
                    continue
                try:
                    data = json.loads(line)
                    if isinstance(data, dict):
                        self._event(data)
                except (ValueError, TypeError, AttributeError, KeyError):
                    continue
            self.offset = stream.tell()
        self.flush()

    def _event(self, item):
        # ACP and app-server adapters emit only current-turn message deltas.
        kind = item.get("type")
        if kind == "labtree.public":
            self.accept(item["event"], item.get("text", ""), item.get("at"))
        elif kind == "stream_event" and not item.get("parent_tool_use_id"):
            event = item.get("event") or {}
            if event.get("type") == "message_start":
                self.accept("reset")
            elif event.get("type") == "content_block_delta":
                delta = event.get("delta") or {}
                if delta.get("type") == "text_delta":
                    self.accept("text", delta.get("text"))
            elif event.get("type") == "content_block_start" and event.get("content_block", {}).get("type") == "tool_use":
                self.accept("tool", event.get("content_block", {}).get("name", ""))


def read(store, job):
    if job["kind"] != "lead" or job["state"] != "running" or not job["id"].startswith("lead-"):
        return None
    path = store.dir / "runs" / job["id"] / "public.json"
    try:
        if path.resolve() != path or path.stat().st_size > 256 * 1024:
            return None
        data = json.loads(path.read_bytes())
    except (ValueError, OSError):
        return None
    if not isinstance(data, dict) or not isinstance(data.get("text"), str):
        return None
    return {k: data[k] for k in ("text", "tools", "activity", "steps", "submitted_seconds", "first_text_seconds") if k in data}
