"""One Antigravity ACP v1 stdio server per supervised assignment."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from itertools import count

COMMAND = [
    "agy",
    "acp",
    "--stdio",
    "--sandbox",
    "--include-default-customizations=false",
]


def _tool_summary(event):
    """Extract a short, secret-free human label for live progress display."""
    raw = event.get("rawInput")
    if isinstance(raw, dict):
        for key in ("toolSummary", "summary", "description"):
            val = raw.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()[:96]
    title = str(event.get("title") or event.get("toolName") or event.get("kind") or "").strip()
    detail = ""
    if isinstance(raw, dict):
        for key in ("Path", "path", "file_path", "target_file", "TargetFile"):
            val = raw.get(key)
            if isinstance(val, str) and val.strip():
                detail = os.path.basename(val.strip().rstrip("/")) or val.strip()
                break
        if not detail:
            cmd = raw.get("CommandLine") or raw.get("command") or ""
            if isinstance(cmd, str) and cmd.strip():
                # Command arguments may contain private values. Only show a script basename.
                for token in cmd.strip().splitlines()[0].split():
                    if "=" not in token and token.endswith((".py", ".sh", ".js", ".mjs", ".ts")):
                        detail = os.path.basename(token)
                        break
    label = f"{title}: {detail}" if title and detail and detail.lower() not in title.lower() else (title or detail)
    return " ".join(label.split())[:96]


def emit(kind, **fields):
    print(json.dumps({"type": kind, **fields}), flush=True)


class ACP:
    def __init__(self, server, *, replay=False, publish=None):
        self.server = server
        self.publish = publish
        self.history = [] if replay else None
        self.ids = count(1)
        self.chunks = []
        self.usage = {}
        self.resumable = False

    def send(self, **fields):
        self.server.stdin.write(json.dumps({"jsonrpc": "2.0", **fields}) + "\n")
        self.server.stdin.flush()

    def call(self, method, **params):
        ident = next(self.ids)
        self.send(id=ident, method=method, params=params)
        for line in self.server.stdout:
            msg = json.loads(line)
            if "method" in msg:
                if "id" in msg:
                    # Do not expose client file/terminal access or grant permissions.
                    if msg["method"] == "session/request_permission":
                        self.send(id=msg["id"], result={"outcome": {"outcome": "cancelled"}})
                    else:
                        self.send(
                            id=msg["id"],
                            error={
                                "code": -32601,
                                "message": "Unsupported client method",
                            },
                        )
                elif msg["method"] == "session/update" and method in ("session/prompt", "session/load"):
                    event = msg["params"]
                    if event.get("sessionId") == params["sessionId"]:
                        if method == "session/prompt":
                            self.update(event["update"])
                        elif self.history is not None:
                            self.replay(event["update"])
                continue
            if msg.get("id") != ident:
                continue
            if error := msg.get("error"):
                if method == "session/load" and error.get("code") == -32002:
                    emit("labtree.session_missing")
                if error.get("code") == -32000:
                    raise RuntimeError("agy authentication required")
                raise RuntimeError(f"{method}: {error.get('message', 'ACP request failed')}")
            return msg["result"]
        raise RuntimeError(f"agy ACP disconnected during {method}")

    def replay(self, event):
        """Reconstruct only public question/final answer pairs from an explicit native handoff."""
        kind = event.get("sessionUpdate")
        if kind == "tool_call" and self.history:
            self.history[-1]["answer"] = ""
            return
        content = event.get("content") or {}
        if content.get("type") != "text":
            return
        text = content["text"]
        if kind == "user_message_chunk":
            if not self.history or self.history[-1]["answer"]:
                self.history.append({"question": "", "answer": ""})
            self.history[-1]["question"] += text
        elif kind == "agent_message_chunk" and self.history:
            self.history[-1]["answer"] += text

    def update(self, event):
        kind = event.get("sessionUpdate")
        if kind == "agent_message_chunk" and event["content"]["type"] == "text":
            self.chunks.append(event["content"]["text"])
            if self.publish:
                self.publish("text", self.chunks[-1])
        elif kind == "tool_call":
            if self.publish:
                self.publish("tool", _tool_summary(event))
            self.chunks.clear()  # Discard pre-tool commentary before the final answer.
        elif kind == "tool_call_update":
            label = _tool_summary(event)
            if self.publish and label:
                self.publish("status", label)
        elif kind == "usage_update":
            # Session context is not per-turn input or billed usage.
            self.usage.update(context_tokens=event["used"], model_context_window=event["size"])

    def open(self, previous, mode, model, effort, *, require_resume=False):
        init = self.call(
            "initialize",
            protocolVersion=1,
            clientCapabilities={},
            clientInfo={"name": "labtree", "version": "0.1.0"},
        )
        if init["protocolVersion"] != 1:
            raise RuntimeError("Unsupported agy ACP version")
        args = {"cwd": os.getcwd(), "mcpServers": []}
        self.resumable = bool(init.get("agentCapabilities", {}).get("loadSession"))
        if require_resume and not self.resumable:
            raise RuntimeError("agy ACP cannot resume a persistent discussion")
        if previous:
            if not self.resumable:
                emit("labtree.session_missing")
                raise RuntimeError("agy ACP cannot load a prior session")
            config = self.call("session/load", sessionId=previous, **args)
        else:
            config = self.call("session/new", **args)
        session = config.get("sessionId", previous)
        if not session or (previous and session != previous):
            raise RuntimeError("agy ACP returned an invalid session")
        # Model selection can change the available effort levels. Check the final
        # effective values before submitting any input to the model.
        desired = {k: v for k, v in (("model", model), ("thought_level", effort), ("mode", mode)) if v}
        current = {o["id"]: o["currentValue"] for o in config.get("configOptions", [])}
        for key, value in desired.items():
            if key == "thought_level":
                # Some hosts advertise a display name (e.g. Extra) with a different wire ID.
                level = next((o for o in config.get("configOptions", []) if o["id"] == key), {})
                choices = {o["value"]: o["name"].lower() for o in level.get("options", []) if "value" in o}
                if value not in choices:
                    label = "extra" if value == "xhigh" else value
                    value = desired[key] = next((v for v, name in choices.items() if name == label), value)
            if current.get(key) != value:
                config = self.call(
                    "session/set_config_option",
                    sessionId=session,
                    configId=key,
                    value=value,
                )
                current = {o["id"]: o["currentValue"] for o in config["configOptions"]}
        for key, value in desired.items():
            if current.get(key) != value:
                raise RuntimeError(f"agy ACP did not accept {key}")
        return session

    def run(self, session, text):
        emit("labtree.acp_submitted")
        if self.publish:
            self.publish("submitted")
        result = self.call("session/prompt", sessionId=session, prompt=[{"type": "text", "text": text}])
        if result.get("stopReason") != "end_turn" or not self.chunks:
            raise RuntimeError(f"agy ACP incomplete response ({result.get('stopReason')})")
        tokens = result.get("usage") or {}
        keys = {
            "inputTokens": "input_tokens",
            "outputTokens": "output_tokens",
            "thoughtTokens": "reasoning_output_tokens",
            "cachedReadTokens": "cached_input_tokens",
            "cachedWriteTokens": "cache_write_input_tokens",
        }
        self.usage.update(
            {key: tokens[field] for field, key in keys.items() if tokens.get(field) is not None}
        )
        # Some agy versions list cache hits separately. Only add them when
        # the reported total explicitly reconciles with that convention.
        cached = self.usage.get("cached_input_tokens", 0) + self.usage.get(
            "cache_write_input_tokens", 0
        )
        if (
            cached
            and "input_tokens" in self.usage
            and "output_tokens" in self.usage
            and tokens.get("totalTokens")
            == self.usage["input_tokens"] + cached + self.usage["output_tokens"]
        ):
            self.usage["input_tokens"] += cached
        emit(
            "result",
            result={
                "conversation_id": session if self.resumable else None,
                "status": "SUCCESS",
                "response": "".join(self.chunks),
                "usage": self.usage,
            },
        )


def main():
    mode, model, effort, previous = sys.argv[1:5]
    text = sys.stdin.read()
    command = COMMAND
    if "--native-workspace" in sys.argv[5:]:
        command = ["--dangerously-skip-permissions" if flag == "--sandbox" else flag for flag in COMMAND]
    server = subprocess.Popen(
        command,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    try:
        replay = "--history" in sys.argv[5:]
        if replay and not previous:
            raise ValueError("History requires a session")
        def publish(event, text=""):
            emit("labtree.public", event=event, text=text, at=time.time())

        client = ACP(server, replay=replay, publish=publish if "--public-stream" in sys.argv[5:] else None)
        session = client.open(previous, mode, model, effort, require_resume=replay or "--require-resume" in sys.argv[5:])
        if replay:
            emit("history", turns=client.history)
        else:
            client.run(session, text)
    finally:
        server.stdin.close()
        try:
            server.wait(timeout=2)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait()


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, TypeError, RuntimeError, KeyError) as error:
        emit("turn.failed", error={"message": str(error)[:500]})
        sys.exit(1)
