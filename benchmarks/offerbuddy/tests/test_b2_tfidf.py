from __future__ import annotations

import unittest

from benchmarks.offerbuddy.b2_graph_retrieval import CharNgramTfidf, _char_ngrams


class CharTfidfTest(unittest.TestCase):
    def test_character_ngram_normalization(self):
        self.assertEqual(_char_ngrams("A-B A", 2, 2), ["ab", "ba"])

    def test_top_k_lexical_match_and_tie_break(self):
        idx = CharNgramTfidf(
            [("d1", "苹果手机摄像头"), ("d2", "安卓手机电池"), ("d3", "苹果平板")],
            nmin=2, nmax=4,
        )
        ranked = idx.top_k("苹果手机", k=2)
        self.assertEqual(ranked[0][0], "d1")
        self.assertTrue(0 < ranked[0][1] <= 1.0000001)
        tied = CharNgramTfidf([("b", "甲乙丙丁"), ("a", "甲乙丙丁")], nmin=2, nmax=2)
        self.assertEqual([x[0] for x in tied.top_k("甲乙", k=2)], ["a", "b"])

    def test_no_match_returns_empty_not_random(self):
        idx = CharNgramTfidf([("d1", "苹果手机")], nmin=2, nmax=2)
        self.assertEqual(idx.top_k("ZZZZ", k=5), [])


if __name__ == "__main__":
    unittest.main()
