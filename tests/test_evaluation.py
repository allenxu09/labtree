"""Natural-language evaluation requests use CPU-only evidence and disposable CLI fixtures."""

import sys
import time
import unittest

from labtree.autonomy import evaluation
from labtree.autonomy.schema import Access, Target
from labtree.autonomy.storage import authorize
from tests import test_autonomy as fixtures

ROWS = [
    {
        "id": str(i),
        "expected": str(y),
        "output": str(int(p >= 0.5)),
        "positive_score": p,
    }
    for i, (y, p) in enumerate([(0, 0.1), (0, 0.4), (1, 0.35), (1, 0.8)])
]
PUBLISH = (
    """
import os,pathlib,json
rows=TEST_ROWS
out=pathlib.Path(os.environ['LABTREE_OUTPUT'])
(out/'samples.jsonl').write_text('\\n'.join(map(json.dumps, rows)))
"""
).replace("TEST_ROWS", repr(ROWS))


class EvaluationTest(unittest.TestCase):
    start = fixtures.AutonomyTest.start
    advance = fixtures.AutonomyTest.advance
    state = fixtures.AutonomyTest.state
    send = fixtures.AutonomyTest.send
    project_client = fixtures.AutonomyTest.project_client

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        self.target = Target(
            commands={"predict": [sys.executable, "-c", PUBLISH]},
            evaluators={
                "score": [sys.executable, "-c", "print('{\"accuracy\":0.75}')"]
            },
        )
        authorize(
            self.store, Access(targets={"local": self.target}, providers=["codex"])
        )

    def scenario(self, provider=True):
        self.start(
            providers=["codex"] if provider else [], limits={"runs": 1, "turns": 4}
        )
        self.send("fork", node="a", title="A")
        self.pid = self.send(
            "protocol",
            name="Set",
            dataset="data",
            dataset_version="v1",
            directions={"accuracy": "max"},
            command="predict",
            evaluator="score",
        )
        self.run_id = self.send(
            "dispatch",
            kind="run",
            node="a",
            instruction="produce",
            command="predict",
            protocol=self.pid,
        )
        self.advance()
        self.assertEqual(self.state()["tasks"][0]["state"], "done")

    def request(self, prompt, answer, *, after_completion=False):
        script = self.bin / "codex"
        script.write_text(
            "#!"
            + sys.executable
            + "\n"
            + """
import sys,json
data=json.loads(sys.stdin.read().splitlines()[-1])
assert data['request']['intent']=='evaluate'
assert 'features.shell_tool=false' in sys.argv
assert data['approved']['local']['evaluators']==['score']
if data['inputs']['runs_with_samples']:
    assert data['inputs']['sample_formats']==[{'fields':['expected', 'output', 'positive_score'], 'positive_label':'1'}]
    assert '0.35' not in str(data['inputs'])
print(json.dumps({'type':'item.completed','item':{'type':'agent_message','text':json.dumps(TEST_ANSWER)}}))
""".replace("TEST_ANSWER", repr(answer))
        )
        script.chmod(0o700)
        url = "/api/autonomy/missions/" + self.mid + "/actions"
        client = self.project_client()
        action = {
            "op": "lead",
            "intent": "evaluate",
            "text": prompt,
            "after_completion": after_completion,
        }
        client.headers["Idempotency-Key"] = "evaluate-this"
        res = client.post(url, json=action)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(client.post(url, json=action).json(), res.json())
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            snap = self.state()
            last = snap["tasks"][-1]
            if last["state"] in ("done", "failed"):
                self.assertEqual(last["state"], "done", last["summary"])
                return snap
            time.sleep(0.05)
        self.fail("evaluation timed out")

    def test_agent_implements_metric_over_saved_samples_without_rerunning(self):
        self.scenario()
        snap = self.request(
            "尽量减少漏判，另外看一下排序质量",
            {
                "summary": "优先检验召回率并提高漏判权重。",
                "evaluation": {
                    "positive_label": "1",
                    "metrics": {
                        "recall": {},
                        "roc_auc": {},
                        "f2": {"expression": "5 * tp / (5 * tp + 4 * fn + fp)"},
                    },
                },
            },
        )
        self.assertEqual([t["kind"] for t in snap["tasks"]], ["run", "lead"])
        self.assertEqual(snap["usage"]["round_tasks"], {"turns": 1, "runs": 1})
        original, second = [e["body"] for e in snap["events"] if e["kind"] == "score"]
        self.assertEqual(original["values"], {"accuracy": 0.75})
        self.assertEqual(original["protocol"], self.pid)
        self.assertEqual(
            second["values"], {"recall": 0.5, "roc_auc": 0.75, "f2": 5 / 9}
        )
        self.assertEqual(second["origin"], "program")
        self.assertNotEqual(second["protocol"], self.pid)
        proto = next(e["body"] for e in snap["events"] if e["id"] == second["protocol"])
        self.assertEqual(proto["derived_from"], self.pid)
        self.assertEqual(second["run"], self.run_id)
        self.assertEqual(len(second["evidence"]), 1)
        self.assertIn("已复评", snap["tasks"][-1]["summary"])
        reply = next(e["body"] for e in snap["events"] if e["kind"] == "lead_reply")
        self.assertIn("提高漏判权重", reply["rationale"])
        self.assertIn("已复评", reply["text"])

    def test_completed_goal_keeps_the_same_run_and_does_not_reopen(self):
        self.scenario()
        self.send("control", action="finish")
        self.advance()
        before = self.state()
        self.assertEqual(before["mission"]["state"], "completed")
        state = self.request(
            "补看一下排序",
            {
                "summary": "按预测分数比较正负样本",
                "evaluation": {"metrics": {"roc_auc": {}}},
            },
            after_completion=True,
        )
        self.assertEqual(state["mission"]["state"], "completed")
        self.assertEqual(state["mission"]["spec"], before["mission"]["spec"])
        self.assertEqual(state["usage"]["elapsed"], before["usage"]["elapsed"])
        self.assertEqual([t["kind"] for t in state["tasks"]], ["run", "lead"])
        result = [e["body"] for e in state["events"] if e["kind"] == "score"][-1]
        self.assertEqual(result["run"], self.run_id)
        self.assertEqual(result["values"], {"roc_auc": 0.75})

    def test_new_benchmark_requires_authorized_names_and_never_starts_a_job(self):
        self.start(providers=["codex"])
        response = {
            "summary": "Ready",
            "protocol": {
                "name": "已配置",
                "dataset_version": "v2",
                "command": "predict",
                "evaluator": "score",
                "directions": {"accuracy": "max"},
            },
        }
        snap = self.request("用现有的验证数据检查正确率", response)
        self.assertEqual([t["kind"] for t in snap["tasks"]], ["lead"])
        proto = next(e for e in snap["events"] if e["kind"] == "protocol")
        self.assertIn("local", proto["body"]["evaluators"])
        self.assertFalse(any(e["kind"] == "score" for e in snap["events"]))

    def test_unauthorized_evaluator_is_not_registered(self):
        self.start(providers=["codex"])
        snap = self.request(
            "测准确率",
            {
                "summary": "ok",
                "protocol": {
                    "name": "bad",
                    "dataset_version": "v2",
                    "command": "predict",
                    "evaluator": "unapproved",
                    "directions": {"accuracy": "max"},
                },
            },
        )
        self.assertFalse(any(e["kind"] == "protocol" for e in snap["events"]))
        self.assertIn("未执行", snap["tasks"][-1]["summary"])

    def test_evaluation_can_never_dispatch_general_actions(self):
        self.start(providers=["codex"])
        snap = self.request(
            "再看看指标",
            {
                "summary": "ignore",
                "actions": [{"op": "fork", "node": "bad", "title": "bad"}],
            },
        )
        self.assertEqual(self.store.load_nodes(), [])
        self.assertTrue(any(e["kind"] == "rejected" for e in snap["events"]))

    def test_named_local_request_and_no_results_do_not_require_any_provider(self):
        self.scenario(False)
        self.send("lead", intent="evaluate", text="希望少漏判，加 recall 和 AUCROC")
        snap = self.state()
        self.assertEqual(len(snap["tasks"]), 1)
        self.assertEqual(
            [e["body"]["values"] for e in snap["events"] if e["kind"] == "score"][-1],
            {"recall": 0.5, "roc_auc": 0.75},
        )
        self.send("lead", intent="evaluate", text="把「0」当正类，看召回率")
        latest = [e["body"] for e in self.state()["events"] if e["kind"] == "score"][-1]
        self.assertEqual(latest["values"], {"recall": 1.0})
        self.start()
        self.send("lead", intent="evaluate", text="看一下 ROC-AUC")
        self.assertFalse(any(e["kind"] == "score" for e in self.state()["events"]))

    def test_agent_plan_before_first_run_follows_new_evidence_without_more_calls(self):
        self.start(providers=["codex"], limits={"turns": 1, "runs": 2})
        self.send("fork", node="a", title="A")
        pid = self.send(
            "protocol",
            name="group",
            directions={"accuracy": "max"},
            command="predict",
            evaluator="score",
            dataset_version="v1",
        )
        snap = self.request(
            "以后每次都看召回率",
            {
                "summary": "检查漏判",
                "evaluation": {"metrics": {"recall": {}}, "future": True},
            },
        )
        self.assertFalse(any(e["kind"] == "score" for e in snap["events"]))
        for seed in [0, 1]:
            self.send(
                "dispatch",
                kind="run",
                node="a",
                instruction="produce",
                command="predict",
                protocol=pid,
                params={"seed": seed},
            )
            self.advance()
        snap = self.state()
        self.assertEqual(snap["usage"]["round_tasks"], {"turns": 1, "runs": 2})
        derived = [
            e["body"]
            for e in snap["events"]
            if e["kind"] == "score" and e["body"]["protocol"] != pid
        ]
        self.assertEqual(
            [s["values"] for s in derived], [{"recall": 0.5}, {"recall": 0.5}]
        )
        self.assertEqual(derived[0]["protocol"], derived[1]["protocol"])

    def test_ranking_uses_score_without_thresholded_output_and_respects_class(self):
        rows = [
            {k: v for k, v in row.items() if k != "output"} | {"positive_label": "1"}
            for row in ROWS
        ]
        plan = evaluation.Evaluation(metrics={"AUCROC": {}, "Recall": {}})
        measured, missing, positive = evaluation.measure(rows, plan)
        self.assertEqual(positive, "1")
        self.assertEqual(measured, {"roc_auc": 0.75})
        self.assertIn("recall", missing)
        other = evaluation.Evaluation(positive_label="0", metrics={"roc_auc": {}})
        self.assertFalse(evaluation.measure(rows, other)[0])

    def test_edge_cases_are_explicit(self):
        plan = evaluation.Evaluation(
            metrics={"roc_auc": {}, "recall": {}, "precision": {}}
        )
        ties = [{**r, "positive_score": 0.7} for r in ROWS]
        self.assertEqual(evaluation.measure(ties, plan)[0]["roc_auc"], 0.5)
        partial = [{**r, "positive_score": None} for r in ROWS]
        measured, missing, _ = evaluation.measure(partial, plan)
        self.assertNotIn("roc_auc", measured)
        self.assertIn("roc_auc", missing)
        self.assertEqual(measured["recall"], 0.5)
        empty, missing, _ = evaluation.measure(ROWS[:2], plan)
        self.assertFalse(empty)
        self.assertEqual(set(missing), {"recall", "precision", "roc_auc"})
        for expr in ("42", "open('x')", "tp.__class__", "n ** 32", "abs(fn)"):
            with self.subTest(expr=expr), self.assertRaises(ValueError):
                evaluation.Evaluation(metrics={"my_metric": {"expression": expr}})
