from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from benchmarks.offerbuddy.b3_trace_graph import load_trace_graph_class


def _nodes(response):
    return [n["id"] for n in response["nodes"]]


class TraceStoreMechanismTest(unittest.TestCase):
    def test_ingest_retrieve_trigger_repeat_edge_and_cold_filter(self):
        TraceGraphStore, _meta = load_trace_graph_class()
        with tempfile.TemporaryDirectory(prefix="offerbuddy-b3-unit-") as tmp:
            path = Path(tmp) / "tg.json"
            store = TraceGraphStore(path)
            chain = {
                "project": "合成客服项目",
                "chains": [
                    {"intent": "i1", "problem": "p1", "when": "w1", "source_question_ids": ["s1"]},
                    {"intent": "i2", "problem": "p2", "when": "w2", "source_question_ids": ["s2"]},
                ],
            }
            stored = store.ingest_chain(chain, scene_anchor_ids=["scene:unit"], session_id=1)
            p1, p2 = [n["probe_id"] for n in stored["nodes"]]
            first = store.retrieve(scene_anchor_ids=["scene:unit"], session_id=20)
            self.assertEqual(set(_nodes(first)), {p1, p2})
            g = store._load()
            self.assertEqual(g["nodes"][p1]["presented_count"], 1)
            self.assertEqual(g["nodes"][p2]["presented_count"], 1)
            # Same-session repeated retrieval does not inflate exposure.
            store.retrieve(scene_anchor_ids=["scene:unit"], session_id=20)
            self.assertEqual(store._load()["nodes"][p1]["presented_count"], 1)

            self.assertTrue(store.record_trigger(p1, session_id=20))
            self.assertTrue(store.record_trigger(p1, session_id=20))
            self.assertEqual(store._load()["nodes"][p1]["hit_count"], 1)
            self.assertTrue(store.record_trigger(p2, session_id=20, previous_probe_id=p1))
            g = store._load()
            self.assertEqual(g["nodes"][p2]["hit_count"], 1)
            observed = [e for e in g["edges"].values() if e.get("relation") == "OBSERVED_NEXT"]
            self.assertEqual(len(observed), 1)
            self.assertEqual((observed[0]["src_id"], observed[0]["dst_id"]), (p1, p2))
            self.assertTrue(store.record_trigger(p1, session_id=21))
            self.assertEqual(store._load()["nodes"][p1]["hit_count"], 2)

            cold_chain = {"project": "合成冷节点", "chains": [
                {"intent": "ic", "problem": "pc", "when": "wc", "source_question_ids": ["sc"]}
            ]}
            cold = store.ingest_chain(cold_chain, concept_anchor_ids=["concept:unit_cold"], session_id=30)
            cold_id = cold["nodes"][0]["probe_id"]
            for sid in range(31, 36):
                got = store.retrieve(concept_anchor_ids=["concept:unit_cold"], session_id=sid)
                self.assertEqual(_nodes(got), [cold_id])
            filtered = store.retrieve(concept_anchor_ids=["concept:unit_cold"], session_id=36)
            self.assertEqual(_nodes(filtered), [])
            self.assertEqual(store._load()["nodes"][cold_id]["hit_count"], 0)


if __name__ == "__main__":
    unittest.main()
