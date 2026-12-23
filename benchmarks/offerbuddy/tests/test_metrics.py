"""Synthetic-score tests only; these labels are NOT experiment results."""
from __future__ import annotations

import unittest

from benchmarks.offerbuddy.metrics import aggregate_label_metrics, hit_at_k, mrr_at_k, recall_at_k
from benchmarks.offerbuddy.score_b2_labels import compute_label_report


class MetricFormulaTest(unittest.TestCase):
    def test_recall_is_per_query_then_macro(self):
        self.assertEqual(recall_at_k(["x", "a", "b", "c"], {"a", "c"}, 5), 1.0)
        self.assertEqual(recall_at_k(["x", "a", "b", "c"], {"a", "c"}, 2), 0.5)
        self.assertIsNone(recall_at_k(["a"], set(), 5))

    def test_mrr_and_hit(self):
        self.assertEqual(mrr_at_k(["x", "a", "b", "c"], {"a", "c"}, 5), 0.5)
        self.assertEqual(mrr_at_k(["x", "b", "c"], {"a"}, 5), 0.0)
        self.assertEqual(hit_at_k(["x", "a"], {"a"}, 5), 1.0)
        self.assertEqual(hit_at_k(["x"], {"a"}, 5), 0.0)

    def test_zero_positive_queries_are_listed_not_dropped_as_zero(self):
        out = aggregate_label_metrics(
            {"q1": ["x", "a", "b", "c"], "q2": [], "q3": ["m"]},
            {"q1": {"a", "c"}, "q2": {"z"}, "q3": set()},
            k=5,
        )
        self.assertEqual(out["query_count"], 3)
        self.assertEqual(out["queries_with_positive_labels"], 2)
        self.assertEqual(out["no_positive_queries"], ["q3"])
        self.assertEqual(out["failed_queries_included_as_zero"], ["q2"])
        self.assertEqual(out["macro_recall_at_k"], 0.5)
        self.assertEqual(out["macro_mrr_at_k"], 0.25)
        self.assertEqual(out["macro_hit_at_k"], 0.5)


class SyntheticWorksheetScoringTest(unittest.TestCase):
    def test_compute_label_report_separate_toy_fixture(self):
        # Toy labels typed here only verify the scorer, not B2's real profiles.
        top = [
            {"profile_id": "TOY", "arm": "a", "rank": 1, "canonical_question_id": "q1"},
            {"profile_id": "TOY", "arm": "a", "rank": 2, "canonical_question_id": "q2"},
            {"profile_id": "TOY", "arm": "b", "rank": 1, "canonical_question_id": "q3"},
            {"profile_id": "TOY", "arm": "b", "rank": 2, "canonical_question_id": "q1"},
        ]
        keys = [
            {"worksheet_id": "W1", "profile_id": "TOY", "question_id": "q1"},
            {"worksheet_id": "W2", "profile_id": "TOY", "question_id": "q2"},
            {"worksheet_id": "W3", "profile_id": "TOY", "question_id": "q3"},
        ]
        labels = {"W1": True, "W2": False, "W3": False}
        report = compute_label_report(top, keys, labels)
        self.assertEqual(report["status"], "ok")
        self.assertEqual(report["arms"]["a"]["macro_recall_at_k"], 1.0)
        self.assertEqual(report["arms"]["a"]["macro_mrr_at_k"], 1.0)
        self.assertEqual(report["arms"]["b"]["macro_recall_at_k"], 1.0)
        self.assertEqual(report["arms"]["b"]["macro_mrr_at_k"], 0.5)


if __name__ == "__main__":
    unittest.main()
