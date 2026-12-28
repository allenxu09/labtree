"""One supervised Codex App Server connection per turn, with persistent native threads.

The runner owns the process group and deadline. Only public messages and telemetry
cross the stdout boundary, using the same result format as codex exec.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time


def call(server, method, params, ident=None):
    request = {"method": method, "params": params}
    if ident is not None:
        request["id"] = ident
    server.stdin.write(json.dumps(request) + "\n")
    server.stdin.flush()


def events(server):
    for line in server.stdout:
        msg = json.loads(line)
        if "id" in msg and "method" in msg:
            # No interactive approvals or client tools are available here.
            server.stdin.write(
                json.dumps(
                    {
                        "id": msg["id"],
                        "error": {
                            "code": -32601,
                            "message": "Interactive requests are disabled",
                        },
                    }
                )
                + "\n"
            )
            server.stdin.flush()
            continue
        yield msg
    raise RuntimeError("Codex App Server closed before turn completion")


def result(server, ident):
    for msg in events(server):
        if msg.get("id") == ident:
            if msg.get("error"):
                raise RuntimeError(msg["error"].get("message", "RPC failure"))
            return msg["result"]


def initialize(server, *, experimental=False):
    params = {"clientInfo": {"name": "labtree", "version": "0.1.0"}}
    if experimental:
        params["capabilities"] = {"experimentalApi": True}
    call(server, "initialize", params, 1)
    result(server, 1)
    call(server, "initialized", {})


def open_thread(server, cwd, sandbox, model, previous):
    initialize(server)
    options = {"cwd": cwd, "approvalPolicy": "never", "sandbox": sandbox}
    if model:
        options["model"] = model
    if previous:
        options.update(threadId=previous, excludeTurns=True)
    call(server, "thread/resume" if previous else "thread/start", options, 2)
    thread = result(server, 2)
    ident = thread["thread"]["id"]
    if not ident or (previous and ident != previous):
        raise RuntimeError("Codex returned a different thread")
    return ident


def run(server, thread, prompt, effort, *, client_id=None, publish=None):
    turn = {"threadId": thread, "input": [{"type": "text", "text": prompt}]}
    if client_id:
        turn["clientUserMessageId"] = client_id
    if effort:
        turn["effort"] = effort
    call(server, "turn/start", turn, 3)
    if publish:
        publish("submitted")
    message = None
    active = result(server, 3)["turn"]["id"]
    usage, answer, last_total = {}, "", None
    keys = {
        "inputTokens": "input_tokens",
        "cachedInputTokens": "cached_input_tokens",
        "outputTokens": "output_tokens",
        "reasoningOutputTokens": "reasoning_output_tokens",
        "cacheWriteInputTokens": "cache_write_input_tokens",
    }
    for msg in events(server):
        params, method = msg.get("params", {}), msg.get("method")
        if params.get("threadId") != thread or params.get("turnId", active) != active:
            continue
        if publish and params.get("turnId") == active:
            if method == "item/started":
                item = params["item"]
                if item["type"] == "agentMessage":
                    message = item["id"]
                    publish("reset")
                elif item["type"] in ("commandExecution", "mcpToolCall", "dynamicToolCall", "webSearch", "fileChange"):
                    message = None
                    label = ""
                    if item["type"] == "commandExecution":
                        cmd = str(item.get("command") or "").strip().splitlines()[0] if item.get("command") else ""
                        tokens = [t for t in cmd.split() if "=" not in t and not t.startswith("-")]
                        if tokens:
                            label = "运行 " + " ".join(os.path.basename(t) if "/" in t else t for t in tokens[:3])
                    elif item["type"] == "fileChange":
                        changes = item.get("changes") or []
                        first = changes[0].get("path") if changes and isinstance(changes[0], dict) else ""
                        label = "修改 " + os.path.basename(first) if first else "修改文件"
                    elif item["type"] == "webSearch":
                        label = "搜索 " + str(item.get("query") or "")[:60]
                    else:
                        label = str(item.get("tool") or item.get("name") or item["type"])
                    publish("tool", " ".join(label.split())[:96])
            elif method == "item/agentMessage/delta" and message and params.get("itemId") == message:
                publish("text", params["delta"])
        if method == "thread/tokenUsage/updated":
            counts = params["tokenUsage"]
            # total is thread-cumulative, including earlier turns. Count each new request once.
            total = counts["total"]
            if total == last_total:
                continue
            last_total = total
            last = counts["last"]
            for field, key in keys.items():
                if last.get(field) is not None:
                    usage[key] = usage.get(key, 0) + last[field]
            usage["requests"] = usage.get("requests", 0) + 1
            usage["last_output_tokens"] = last.get("outputTokens", 0)
            usage["context_tokens"] = last["inputTokens"] + usage["last_output_tokens"]
            if counts.get("modelContextWindow"):
                usage["model_context_window"] = counts["modelContextWindow"]
            if usage["requests"] == 1:
                usage["first_input_tokens"] = last["inputTokens"]
                if last.get("cachedInputTokens") is not None:
                    usage["first_cached_tokens"] = last["cachedInputTokens"]
        if method == "item/completed":
            item = params["item"]
            if item["type"] == "agentMessage" and item.get("phase") in (None, "final_answer"):
                answer = item.get("text", "")
            elif item["type"] == "contextCompaction":
                usage["compactions"] = usage.get("compactions", 0) + 1
        if method == "turn/completed" and params["turn"]["id"] == active:
            done = params["turn"]
            if done["status"] != "completed":
                raise RuntimeError(
                    (done.get("error") or {}).get("message", done["status"])
                )
            if not answer:
                raise RuntimeError("Missing Codex final answer")
            return answer, usage


def emit(kind, **fields):
    print(json.dumps({"type": kind, **fields}), flush=True)


def main():
    sandbox, model, effort, previous = sys.argv[1:5]
    prompt = sys.stdin.read()
    server = subprocess.Popen(
        ["codex", "app-server", "--listen", "stdio://"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    try:
        try:
            thread = open_thread(server, os.getcwd(), sandbox, model, previous)
        except RuntimeError as exc:
            if previous and any(
                s in str(exc).lower()
                for s in ("not found", "no rollout", "no saved thread")
            ):
                emit("labtree.session_missing")
                return 1
            raise
        emit("thread.started", thread_id=thread)
        def publish(event, text=""):
            emit("labtree.public", event=event, text=text, at=time.time())

        answer, usage = run(server, thread, prompt, effort, publish=publish if "--public-stream" in sys.argv[5:] else None)
        emit("item.completed", item={"type": "agent_message", "text": answer})
        emit("turn.completed", usage=usage)
    finally:
        server.stdin.close()
        try:
            server.wait(timeout=2)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, TypeError, KeyError, RuntimeError) as error:
        emit("turn.failed", error={"message": str(error)[:500]})
        sys.exit(1)
