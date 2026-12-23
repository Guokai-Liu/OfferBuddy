from __future__ import annotations

import unittest

from benchmarks.offerbuddy import b1_runtime


class B1SourceReuseTest(unittest.TestCase):
    def test_verbatim_extraction_runs_with_fake_chat(self):
        follow, score, _ = b1_runtime.load_prompts()
        method, client_meta = b1_runtime.extract_chat_json_many()
        code, runtime_meta = b1_runtime.extract_follow_up_and_score_block()
        self.assertEqual(client_meta["method"], "OpenAiLlm.chat_json_many")
        self.assertIn("follow_up_and_score", runtime_meta["target"])
        context = {"follow_ctx": "合成追问上下文", "score_ctx": "合成评分上下文", "answer": "合成回答"}
        calls = [(follow, context["follow_ctx"]), (score, context["score_ctx"])]
        prompt_meta = {"FOLLOW_UP_SYSTEM": follow, "SCORE_SYSTEM": score,
                       "role_by_system": {follow: "follow_up", score: "score"}}
        chat_meta = {"function": method}
        parallel = b1_runtime.run_one("parallel", calls, context, code, prompt_meta, chat_meta,
                                      {"follow_up": 1, "score": 1})
        serial = b1_runtime.run_one("serial", calls, context, code, prompt_meta, chat_meta,
                                    {"follow_up": 1, "score": 1})
        self.assertTrue(parallel["ok"])
        self.assertTrue(serial["ok"])
        self.assertEqual(parallel["call_count"], 2)
        self.assertEqual(serial["call_count"], 2)
        self.assertEqual(parallel["returned_order"], ["follow_up", "score"])
        self.assertEqual(parallel["result_digest"], serial["result_digest"])
        self.assertEqual(sorted(parallel["completion_order"]), ["follow_up", "score"])


if __name__ == "__main__":
    unittest.main()
