"""Freeze the generated CPU demo's results before accepting browser input."""

from fastapi import APIRouter, HTTPException, Response

from labtree.autonomy import batches, evidence, insights
from labtree.autonomy.storage import database, encode, operator


def benchmark_routes(store, command, *missions):
    """Publish only the specific demo goals and outputs captured at launch."""
    frozen = {}
    files = {}
    snapshots = []
    with database(store, write=False) as db:
        for mid in missions:
            view = evidence.overview(db, mid)
            if view["mission"]["spec"]["providers"] or any(
                t["kind"] != "run" or t["request"]["target"] != "local"
                for t in view["tasks"]
            ):
                raise ValueError("Only the generated CPU example can be previewed")
            # The example may include a local re-score, but never publish conversations.
            view["events"] = [
                event
                for event in view["events"]
                if event["kind"] not in ("lead", "lead_reply")
            ]
            for event in view["events"]:
                if event["kind"] not in {
                    "start",
                    "fork",
                    "checkpoint",
                    "protocol",
                    "batch",
                    "queued",
                    "claimed",
                    "started",
                    "result",
                    "artifact",
                    "score",
                    "evaluation",
                    "evaluation_update",
                }:
                    raise ValueError("Unexpected event in the CPU example")
                if event["kind"] == "artifact":
                    body = event["body"]
                    if (
                        body["name"]
                        not in {
                            "predictions.jsonl",
                            "samples.jsonl",
                            "samples.scored.jsonl",
                        }
                        or body["reference"]
                    ):
                        raise ValueError("Unexpected output in the CPU example")
                    files[event["id"]] = evidence.artifact(
                        store, db, event["id"]
                    ).read_bytes()
            snapshots.append(view)
            path = "missions/" + mid
            frozen[path] = view
            frozen[path + "/insights"] = insights.strategies(view)
            frozen[path + "/report"] = {"markdown": evidence.report(store, db, mid)}
        plan = batches.preview(store, db, missions[0], command)
        for cell in plan["cells"]:
            cell["eligible"] = False
        plan["count"] = 0
        frozen["memory"] = []
        frozen[""] = {
            "preview_plan": {"mission": missions[0], "cells": plan["cells"]},
            "missions": [s["mission"] for s in snapshots],
            "project": {
                "name": store.load_config().name,
                "path": "",
                "ideas": [],
                "decisions": [],
                "artifacts": [
                    e for s in snapshots for e in s["events"] if e["kind"] == "artifact"
                ],
                "scores": [
                    e for s in snapshots for e in s["events"] if e["kind"] == "score"
                ],
            },
            "nodes": [n.model_dump() for n in store.load_nodes()],
            "providers": [],
            "leases": [],
            "worker": {"running": False, "pid": None},
            "targets": {
                "local": {
                    "commands": ["predict"],
                    "evaluators": ["measure"],
                    "devices": [],
                    "remote": False,
                }
            },
        }

    # No report, query or file path is resolved against a live project on a request.
    responses = {path: encode(data).encode() for path, data in frozen.items()}
    prefix = "/api/benchmark/" + operator(store).name
    api = APIRouter(prefix=prefix)

    @api.get("")
    @api.get("/{path:path}")
    def read(path: str = ""):
        headers = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}
        if path in responses:
            return Response(
                responses[path], media_type="application/json", headers=headers
            )
        artifact = (
            files.get(path.removeprefix("artifacts/"))
            if path.startswith("artifacts/")
            else None
        )
        if artifact is not None:
            return Response(
                artifact, media_type="application/octet-stream", headers=headers
            )
        raise HTTPException(404, "Not part of the CPU example")

    return api
