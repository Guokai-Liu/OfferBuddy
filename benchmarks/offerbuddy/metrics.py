"""Label-dependent metrics for B2.

No actual relevance labels are supplied by this benchmark. These functions are
kept separate so a later human-filled blind worksheet can be scored without
mixing its output into the unlabeled report. The unit tests use synthetic toy
labels only.
"""
from __future__ import annotations

from typing import Iterable, Mapping, Sequence


def recall_at_k(ranked_ids: Sequence[str], relevant_ids: Iterable[str], k: int = 5) -> float | None:
    relevant = set(relevant_ids)
    if not relevant:
        return None
    if len(ranked_ids) == 0:
        return 0.0
    return len(set(ranked_ids[:k]) & relevant) / len(relevant)


def mrr_at_k(ranked_ids: Sequence[str], relevant_ids: Iterable[str], k: int = 5) -> float | None:
    relevant = set(relevant_ids)
    if not relevant:
        return None
    for rank, qid in enumerate(ranked_ids[:k], 1):
        if qid in relevant:
            return 1.0 / rank
    return 0.0


def hit_at_k(ranked_ids: Sequence[str], relevant_ids: Iterable[str], k: int = 5) -> float | None:
    relevant = set(relevant_ids)
    if not relevant:
        return None
    return 1.0 if any(qid in relevant for qid in ranked_ids[:k]) else 0.0


def _mean_or_none(values: list[float]) -> float | None:
    return sum(values) / len(values) if values else None


def aggregate_label_metrics(
    ranked_by_query: Mapping[str, Sequence[str]],
    relevant_by_query: Mapping[str, Iterable[str]],
    *,
    k: int = 5,
) -> dict:
    """Macro-average Recall@K and MRR@K; keep zero-positive queries separate.

    A failed/empty ranking is still scored (zero) when that query has a
    non-empty relevant set. Queries with no positive label have no defined
    denominator and are listed separately rather than silently treated as zero.
    """
    query_ids = list(ranked_by_query)
    rows = []
    no_positive_queries = []
    failed_queries = []
    recalls: list[float] = []
    mrrs: list[float] = []
    hits: list[float] = []
    for qid in query_ids:
        relevant = set(relevant_by_query.get(qid, ()))
        ranked = list(ranked_by_query.get(qid, ()))
        if not relevant:
            no_positive_queries.append(qid)
            rows.append({"query_id": qid, "relevant_count": 0, "recall_at_k": None, "mrr_at_k": None, "hit_at_k": None})
            continue
        if not ranked:
            failed_queries.append(qid)
        r = recall_at_k(ranked, relevant, k)
        m = mrr_at_k(ranked, relevant, k)
        h = hit_at_k(ranked, relevant, k)
        assert r is not None and m is not None and h is not None
        recalls.append(r)
        mrrs.append(m)
        hits.append(h)
        rows.append({"query_id": qid, "relevant_count": len(relevant), "recall_at_k": r, "mrr_at_k": m, "hit_at_k": h})
    return {
        "k": k,
        "query_count": len(query_ids),
        "queries_with_positive_labels": len(recalls),
        "no_positive_queries": no_positive_queries,
        "failed_queries_included_as_zero": failed_queries,
        "macro_recall_at_k": _mean_or_none(recalls),
        "macro_mrr_at_k": _mean_or_none(mrrs),
        "macro_hit_at_k": _mean_or_none(hits),
        "per_query": rows,
    }
