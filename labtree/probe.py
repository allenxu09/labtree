"""Pluggable read-only GPU / remote radar probe with graceful caching."""

from __future__ import annotations

import json
import re
import subprocess
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any

from labtree.models import GpuProbeConfig
from labtree.store import now_bj_iso


def _short_gpu_label(raw_name: str | None, fallback: str) -> str:
    """Derive compact pill label ('L40S', 'A100', 'H800', 'RTX 4090') from live nvidia-smi gpu_name."""
    if not raw_name or not str(raw_name).strip():
        return fallback if (fallback and fallback.lower() != "auto") else "GPU"
    s = str(raw_name).strip()
    s = re.sub(r"^(?:NVIDIA|AMD)\s+", "", s, flags=re.IGNORECASE)
    s = re.sub(r"^GeForce\s+", "", s, flags=re.IGNORECASE)
    s = re.sub(r"^Tesla\s+", "", s, flags=re.IGNORECASE)
    s = re.sub(r"[- ](?:SXM\d*|PCIE|PCIe|NVL|HBM\d*)(?:[- ]\d+GB)?.*$", "", s, flags=re.IGNORECASE)
    s = re.sub(r"[- ]\d+GB.*$", "", s, flags=re.IGNORECASE).strip()
    return s or (fallback if (fallback and fallback.lower() != "auto") else "GPU")


class GpuProbeRunner:
    def __init__(self, repo_root: Path) -> None:
        self.repo_root = repo_root
        self._cached: dict[str, Any] | None = None
        self._cached_at: float = 0.0
        self._history: deque[dict[str, Any]] = deque(maxlen=120)
        self._worker_evals: dict[tuple[str, str, str], dict[int, dict[str, Any]]] = {}
        # Event-driven auto-sync state (strictly triggered on real changes, zero periodic polling!)
        self._prev_signature: dict[str, Any] | None = None
        self._sync_lock = threading.Lock()
        self._sync_running = False
        self._last_auto_sync_at: float = 0.0
        self._last_periodic_sync_at: float = time.monotonic()
        self.last_sync_info: dict[str, Any] | None = None
        self.sync_version: int = 0

    def _detect_sync_trigger(self, parsed: dict[str, Any]) -> str | None:
        """Return a human reason string ONLY when a real experiment milestone changed."""
        workers = parsed.get("workers") if isinstance(parsed.get("workers"), list) else []
        waves = parsed.get("waves") if isinstance(parsed.get("waves"), list) else []

        active_names = tuple(sorted(str(w.get("name") or "") for w in workers if isinstance(w, dict) and w.get("name")))
        eval_steps = {
            str(w.get("name") or ""): w.get("eval_step")
            for w in workers
            if isinstance(w, dict) and w.get("name") and w.get("eval_step") is not None
        }
        wave_done = {
            f"{wv.get('wave')}:{wv.get('arm')}": int(wv.get("done") or 0)
            for wv in waves
            if isinstance(wv, dict) and wv.get("arm")
        }
        sig = {"active": active_names, "eval_steps": eval_steps, "wave_done": wave_done}
        prev = self._prev_signature
        self._prev_signature = sig
        if prev is None:
            return None

        # 1) A wave completed (done count increased)
        for k, done in wave_done.items():
            if done > prev["wave_done"].get(k, 0):
                return f"{k.split(':')[0]} 完成"
        # 2) A running worker hit a new eval checkpoint
        for name, step in eval_steps.items():
            prev_step = prev["eval_steps"].get(name)
            if isinstance(step, int) and (prev_step is None or step > prev_step):
                return f"新评测 @{step}"
        # 3) Active worker set changed (started, finished, or switched wave)
        if active_names != prev["active"]:
            return "任务切换"
        return None

    def _maybe_trigger_auto_sync(self, cfg: GpuProbeConfig, reason: str, *, cooldown_override: float | None = None) -> None:
        if not cfg.rsync_command.strip():
            return
        now = time.monotonic()
        cooldown = float(cooldown_override if cooldown_override is not None else max(15, cfg.auto_sync_cooldown_seconds))
        with self._sync_lock:
            if self._sync_running:
                return
            if self._last_auto_sync_at > 0 and (now - self._last_auto_sync_at) < cooldown:
                return
            self._sync_running = True
            self._last_auto_sync_at = now
            self._last_periodic_sync_at = now

        def _worker() -> None:
            try:
                res = self.run_rsync(cfg)
                self.last_sync_info = {
                    "ok": bool(res.get("ok")),
                    "at": res.get("checked_at") or now_bj_iso(),
                    "reason": reason,
                    "auto": True,
                }
                if res.get("ok"):
                    self.sync_version += 1
            finally:
                with self._sync_lock:
                    self._sync_running = False

        threading.Thread(target=_worker, daemon=True).start()

    def test_probe(self, cfg: GpuProbeConfig | None, *, command_override: str | None = None, timeout_override: int | None = None) -> dict[str, Any]:
        cmd = (command_override if command_override is not None else (cfg.command if cfg else "")).strip()
        timeout = max(3, int(timeout_override if timeout_override is not None else (cfg.timeout_seconds if cfg else 12)))
        if not cmd:
            return {"ok": False, "error": "探针命令为空"}
        t0 = time.monotonic()
        try:
            proc = subprocess.run(
                cmd,
                cwd=str(self.repo_root),
                shell=True,
                capture_output=True,
                text=True,
                timeout=timeout,
            )
            ms = int(round((time.monotonic() - t0) * 1000))
            out = proc.stdout.strip()
            if proc.returncode != 0:
                return {
                    "ok": False,
                    "latency_ms": ms,
                    "error": (proc.stderr.strip() or out or f"exit {proc.returncode}")[:400],
                }
            try:
                parsed = json.loads(out)
                if not isinstance(parsed, dict):
                    return {"ok": False, "latency_ms": ms, "error": "返回内容不是 JSON 对象"}
            except Exception as exc:
                return {"ok": False, "latency_ms": ms, "error": f"JSON 解析失败: {exc}", "sample": out[:200]}
            gpus = parsed.get("gpus") if isinstance(parsed.get("gpus"), list) else []
            workers = parsed.get("workers") if isinstance(parsed.get("workers"), list) else []
            waves = parsed.get("waves") if isinstance(parsed.get("waves"), list) else []
            return {
                "ok": True,
                "latency_ms": ms,
                "node_id": parsed.get("node_id"),
                "gpu_count": len(gpus) if gpus else (1 if parsed.get("gpu_name") or parsed.get("gpu_util") is not None else 0),
                "worker_count": len(workers),
                "wave_count": len(waves),
                "eta": parsed.get("eta"),
            }
        except subprocess.TimeoutExpired:
            return {"ok": False, "latency_ms": timeout * 1000, "error": f"超时（>{timeout}s）"}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def poll(self, cfg: GpuProbeConfig | None, *, force: bool = False) -> dict[str, Any]:
        if cfg is None or not cfg.command.strip():
            return {"configured": False}
        now = time.monotonic()
        if not force and self._cached is not None and (now - self._cached_at) < max(5, cfg.interval_seconds):
            return {
                **self._cached,
                "auto_sync": self.last_sync_info,
                "sync_running": self._sync_running,
            }

        try:
            proc = subprocess.run(
                cfg.command,
                cwd=str(self.repo_root),
                shell=True,
                capture_output=True,
                text=True,
                timeout=cfg.timeout_seconds,
            )
            stdout = proc.stdout.strip()
            if proc.returncode != 0:
                res: dict[str, Any] = {
                    "configured": True,
                    "ok": False,
                    "label": cfg.label,
                    "checked_at": now_bj_iso(),
                    "error": (proc.stderr.strip() or stdout or f"exit {proc.returncode}")[:400],
                    "has_rsync": bool(cfg.rsync_command.strip()),
                }
            else:
                parsed: dict[str, Any] | None = None
                try:
                    maybe = json.loads(stdout)
                    if isinstance(maybe, dict):
                        parsed = maybe
                except Exception:
                    parsed = None
                checked_at = now_bj_iso()
                now_epoch = time.time()
                if parsed is not None:
                    # Support both single-GPU top-level fields and multi-GPU `gpus: [...]` array
                    raw_gpus = parsed.get("gpus") if isinstance(parsed.get("gpus"), list) else None
                    if raw_gpus:
                        valid_gpus = [g for g in raw_gpus if isinstance(g, dict)]
                        utils = [g["util"] for g in valid_gpus if isinstance(g.get("util"), (int, float))]
                        util = round(sum(utils) / len(utils), 1) if utils else parsed.get("gpu_util")
                        mem_used_list = [g["mem_used_mib"] for g in valid_gpus if isinstance(g.get("mem_used_mib"), (int, float))]
                        mem_total_list = [g["mem_total_mib"] for g in valid_gpus if isinstance(g.get("mem_total_mib"), (int, float))]
                        mem_used = sum(mem_used_list) if mem_used_list else parsed.get("mem_used_mib")
                        mem_total = sum(mem_total_list) if mem_total_list else parsed.get("mem_total_mib")
                        temps = [g["temp_c"] for g in valid_gpus if isinstance(g.get("temp_c"), (int, float))]
                        temp_c = max(temps) if temps else parsed.get("temp_c")
                        if parsed.get("gpu_util") is None and util is not None:
                            parsed["gpu_util"] = round(util)
                        if parsed.get("mem_used_mib") is None and mem_used is not None:
                            parsed["mem_used_mib"] = mem_used
                        if parsed.get("mem_total_mib") is None and mem_total is not None:
                            parsed["mem_total_mib"] = mem_total
                        if parsed.get("temp_c") is None and temp_c is not None:
                            parsed["temp_c"] = temp_c
                    else:
                        util = parsed.get("gpu_util")
                        mem_used = parsed.get("mem_used_mib")
                        mem_total = parsed.get("mem_total_mib")
                        temp_c = parsed.get("temp_c")

                    mem_pct = (
                        round((mem_used / mem_total) * 100.0, 1)
                        if isinstance(mem_used, (int, float))
                        and isinstance(mem_total, (int, float))
                        and mem_total > 0
                        else None
                    )
                    if util is not None or mem_pct is not None:
                        ts_parts = checked_at.split(" ")
                        ts_short = ts_parts[1] if len(ts_parts) >= 2 else checked_at
                        sample = {
                            "ts": ts_short,
                            "epoch": round(now_epoch, 2),
                            "util": util,
                            "mem_pct": mem_pct,
                            "mem_used_gb": round(mem_used / 1024.0, 1)
                            if isinstance(mem_used, (int, float))
                            else None,
                            "temp_c": temp_c,
                        }
                        # Coalesce rapid manual refreshes (<6s apart) in-place so 10s polling appends cleanly
                        if self._history and (now_epoch - float(self._history[-1].get("epoch") or 0)) < 6.0:
                            self._history[-1] = sample
                        else:
                            self._history.append(sample)
                    # Preserve full per-worker intermediate eval trajectory across polls (never overwrite earlier steps!)
                    node_id = str(parsed.get("node_id") or "")
                    workers = parsed.get("workers")
                    if isinstance(workers, list):
                        for w in workers:
                            if not isinstance(w, dict):
                                continue
                            wname = str(w.get("name") or "")
                            if not wname:
                                continue
                            key = (node_id, str(w.get("regime") or ""), wname)
                            bucket = self._worker_evals.setdefault(key, {})
                            # Merge probe-provided eval_history array if present
                            raw_hist = w.get("eval_history")
                            if isinstance(raw_hist, list):
                                for item in raw_hist:
                                    if isinstance(item, dict) and isinstance(item.get("step"), int):
                                        bucket[item["step"]] = dict(item)
                            # Record current scalar eval_step snapshot
                            es = w.get("eval_step")
                            if isinstance(es, int) and (w.get("eval_clean") is not None or w.get("eval_hack") is not None):
                                entry: dict[str, Any] = {"step": es}
                                if w.get("eval_clean") is not None:
                                    entry["clean"] = w.get("eval_clean")
                                if w.get("eval_hack") is not None:
                                    entry["hack"] = w.get("eval_hack")
                                if w.get("eval_auc") is not None:
                                    entry["auc"] = w.get("eval_auc")
                                bucket[es] = entry
                            if bucket:
                                w["eval_history"] = [bucket[s] for s in sorted(bucket.keys())]
                    # Also attach preserved eval_history onto waves[] so completed waves never lose their eval trail!
                    waves = parsed.get("waves")
                    if isinstance(waves, list):
                        for wv in waves:
                            if not isinstance(wv, dict):
                                continue
                            arm = str(wv.get("arm") or "")
                            if not arm:
                                continue
                            key = (node_id, str(wv.get("regime") or ""), arm)
                            bucket = self._worker_evals.setdefault(key, {})
                            raw_hist = wv.get("eval_history")
                            if isinstance(raw_hist, list):
                                for item in raw_hist:
                                    if isinstance(item, dict) and isinstance(item.get("step"), int):
                                        bucket[item["step"]] = dict(item)
                            if bucket:
                                wv["eval_history"] = [bucket[s] for s in sorted(bucket.keys())]
                    trigger_reason = self._detect_sync_trigger(parsed)
                    eff_mode = "off" if not cfg.auto_sync else (cfg.auto_sync_mode or "event_and_periodic")
                    if eff_mode != "off":
                        if trigger_reason:
                            self._maybe_trigger_auto_sync(cfg, trigger_reason)
                        elif eff_mode == "event_and_periodic":
                            has_active_workers = isinstance(parsed.get("workers"), list) and len(parsed["workers"]) > 0
                            interval_s = max(30, int(cfg.auto_sync_interval_seconds or 120))
                            if has_active_workers and (now - self._last_periodic_sync_at) >= interval_s:
                                mins = max(1, round(interval_s / 60))
                                self._maybe_trigger_auto_sync(cfg, f"训练期定时 ({mins}m)", cooldown_override=30.0)
                live_gpu_name = None
                if isinstance(parsed, dict):
                    raw_gpus_l = parsed.get("gpus") if isinstance(parsed.get("gpus"), list) else None
                    if raw_gpus_l and isinstance(raw_gpus_l[0], dict):
                        live_gpu_name = raw_gpus_l[0].get("name")
                    if not live_gpu_name:
                        live_gpu_name = parsed.get("gpu_name")
                resolved_label = _short_gpu_label(live_gpu_name, cfg.label)
                res = {
                    "configured": True,
                    "ok": True,
                    "label": resolved_label,
                    "checked_at": checked_at,
                    "data": parsed,
                    "history": list(self._history),
                    "auto_sync": self.last_sync_info,
                    "sync_running": self._sync_running,
                    "raw": "" if parsed is not None else stdout[:3000],
                    "has_rsync": bool(cfg.rsync_command.strip()),
                }
        except subprocess.TimeoutExpired:
            res = {
                "configured": True,
                "ok": False,
                "label": cfg.label,
                "checked_at": now_bj_iso(),
                "error": f"Probe timed out after {cfg.timeout_seconds}s",
                "has_rsync": bool(cfg.rsync_command.strip()),
            }
        except Exception as exc:
            res = {
                "configured": True,
                "ok": False,
                "label": cfg.label,
                "checked_at": now_bj_iso(),
                "error": str(exc),
                "has_rsync": bool(cfg.rsync_command.strip()),
            }

        self._cached = res
        self._cached_at = now
        return res

    def run_rsync(self, cfg: GpuProbeConfig | None) -> dict[str, Any]:
        if cfg is None or not cfg.rsync_command.strip():
            return {"ok": False, "error": "No rsync_command configured in .labtree/config.yaml"}
        try:
            proc = subprocess.run(
                cfg.rsync_command,
                cwd=str(self.repo_root),
                shell=True,
                capture_output=True,
                text=True,
                timeout=120,
            )
            ok = proc.returncode == 0
            checked = now_bj_iso()
            if ok:
                self.sync_version += 1
            self.last_sync_info = {
                "ok": ok,
                "at": checked,
                "reason": "手动同步",
                "auto": False,
            }
            return {
                "ok": ok,
                "checked_at": checked,
                "output": (proc.stdout + "\n" + proc.stderr).strip()[-1500:],
            }
        except Exception as exc:
            return {"ok": False, "error": str(exc)}
