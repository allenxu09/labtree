"""Select CLI profiles from operator settings, never from task workspaces."""

from __future__ import annotations

import json
import os
import tomllib
from pathlib import Path

from .storage import atomic, home


def directory(provider):
    return home() / "runtimes" / provider


def _link_login(source, destination):
    # Only credential files can be shared. Never link a config or history directory.
    if source.is_file() and not destination.exists():
        try:
            destination.symlink_to(source.resolve())
        except FileExistsError:
            pass  # Another worker initialized this profile first.


def _codex_config(source, destination):
    if destination.exists() or not source.is_file():
        return
    with source.open("rb") as stream:
        settings = tomllib.load(stream)
    keys = (
        "model", "model_provider", "model_context_window", "model_auto_compact_token_limit",
        "model_reasoning_effort", "service_tier", "cli_auth_credentials_store",
    )
    lines = [f"{k} = {json.dumps(settings[k])}" for k in keys if k in settings]
    provider = settings.get("model_provider")
    config = settings.get("model_providers", {}).get(provider)
    if config:
        lines.append(f"[model_providers.{json.dumps(provider)}]")
        for key in ("name", "base_url", "wire_api", "env_key", "requires_openai_auth", "supports_websockets"):
            if key in config:
                lines.append(f"{key} = {json.dumps(config[key])}")
    if lines:
        atomic(destination, "\n".join(lines) + "\n")


def _claude_settings(source, destination):
    if not source.is_file():
        return
    if destination.exists() and destination.stat().st_mtime >= source.stat().st_mtime:
        return
    try:
        settings = json.loads(source.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    env_block = settings.get("env")
    if isinstance(env_block, dict) and env_block:
        clean = {str(k): str(v) for k, v in env_block.items() if isinstance(v, (str, int, float, bool))}
        if clean:
            atomic(destination, json.dumps({"env": clean}, indent=2) + "\n")


def local_agy():
    return (home() / "runtimes" / "agy.local").is_file()


def set_local_agy(enabled):
    marker = home() / "runtimes" / "agy.local"
    if enabled:
        atomic(marker, "local\n")
    else:
        marker.unlink(missing_ok=True)


def environment(provider, *, agy_local=None):
    env = os.environ.copy()
    for key in (
        "CODEX_THREAD_ID",
        "CODEX_SESSION_ID",
        "CODEX_TOOL_CALL_ID",
        "CLAUDE_CODE_SESSION_ID",
        "LABTREE_TASK",
        "LABTREE_GOAL",
        "LABTREE_REPO",
    ):
        env.pop(key, None)
    root = directory(provider)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    if root.is_symlink() or root.parent.is_symlink():
        raise ValueError("Runtime profiles must be local directories")
    if provider == "codex":
        source = Path(env.get("CODEX_HOME", Path.home() / ".codex")).expanduser()
        _codex_config(source / "config.toml", root / "config.toml")
        _link_login(source / "auth.json", root / "auth.json")
        env.update(CODEX_HOME=str(root), CODEX_SQLITE_HOME=str(root))
    elif provider == "claude":
        source = Path(env.get("CLAUDE_CONFIG_DIR", Path.home() / ".claude")).expanduser()
        _link_login(source / ".credentials.json", root / ".credentials.json")
        _claude_settings(source / "settings.json", root / "settings.json")
        env["CLAUDE_CONFIG_DIR"] = str(root)
    elif provider == "agy":
        env["AGY_CLI_DISABLE_AUTO_UPDATE"] = "true"
        use_local = local_agy() if agy_local is None else agy_local
        if not use_local:
            env["HOME"] = str(root)
    return env
