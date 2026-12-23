"""B2: internal GraphRAG retrieval ablation and an explicitly lexical TF-IDF baseline.

Uses real GraphIndex / ProjectQuery / GraphRetriever.project_retrieve from the
archived signed commit. Anchors are author-preset; no seed-resolution model,
reranker model, network, or human labels are involved.
"""
from __future__ import annotations

import argparse
import csv
import importlib
import json
import math
import random
import re
import statistics
import sys
import time
import zipfile
from collections import Counter, defaultdict
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any, Iterable

from .common import (
    BACKEND,
    DEFAULT_PROOF,
    INPUTS,
    REPO_ROOT,
    SERVICES,
    SNAPSHOT,
    SRC_ROOT,
    UPSTREAM_COMMIT,
    read_json,
    runtime_environment,
    sha256_bytes,
    sha256_file,
    sha256_text,
    write_json,
    write_jsonl,
)

GRAPH_ARMS = ("concept_only", "scene_only", "dual")
ALL_ARMS = GRAPH_ARMS + ("lexical_tfidf",)


def _load_upstream_graph():
    # graph_retrieval/graph_snapshot need no config. graph_retrieval_runtime is
    # imported only for its pure deduplicate/prioritize/select_quota helpers;
    # its LLM/seed/rerank runtime is never instantiated. Install a minimal
    # app.config stub so real pydantic settings (.env) are never initialized.
    backend = str(BACKEND)
    if backend not in sys.path:
        sys.path.insert(0, backend)
    import app
    if "app.config" not in sys.modules:
        stub = ModuleType("app.config")
        stub.__offerbuddy_benchmark_stub__ = True
        stub.settings = SimpleNamespace(tg_graph_path=str(REPO_ROOT / "proof" / "__unused_tg_path__.json"))
        sys.modules["app.config"] = stub
        app.config = stub
    elif not getattr(sys.modules["app.config"], "__offerbuddy_benchmark_stub__", False):
        raise RuntimeError("refusing to use a real/preloaded app.config in an isolated benchmark")
    import app.services.graph_retrieval as graph_retrieval
    import app.services.graph_retrieval_runtime as graph_retrieval_runtime
    import app.services.graph_snapshot as graph_snapshot
    return graph_snapshot, graph_retrieval, graph_retrieval_runtime


def _profile_text(profile: dict) -> str:
    parts = []
    for field in ("name", "role", "description", "tech_stack", "highlights"):
        value = profile.get(field)
        if isinstance(value, str) and value.strip():
            parts.append(f"{field}: {value.strip()}")
        elif isinstance(value, (list, tuple)):
            items = [str(item).strip() for item in value if str(item).strip()]
            if items:
                parts.append(f"{field}: " + "\n".join(items))
    return "\n".join(parts)


def preflight_snapshot(graph_snapshot, graph_retrieval) -> tuple[dict, Any, list[dict], list[dict], dict]:
    with zipfile.ZipFile(SNAPSHOT) as archive:
        members = archive.namelist()
        raw_nodes = archive.read("nodes.jsonl")
        raw_edges = archive.read("edges.jsonl")
        manifest_raw = archive.read("runtime_manifest.json")
    manifest = json.loads(manifest_raw.decode("utf-8"))
    nodes, edges, read_manifest = graph_snapshot.read_snapshot(SNAPSHOT, require_release=True)
    assert read_manifest == manifest
    node_types = Counter(n.get("node_type") for n in nodes)
    edge_types = Counter(e.get("relation") for e in edges)
    states_nodes = Counter(n.get("state", "active") for n in nodes)
    states_edges = Counter(e.get("state", "active") for e in edges)
    raw_node_lines = sum(1 for line in raw_nodes.splitlines() if line.strip())
    raw_edge_lines = sum(1 for line in raw_edges.splitlines() if line.strip())
    checks = {
        "schema_version_1": manifest.get("schema_version") == 1,
        "runtime_ready_true": manifest.get("runtime_ready") is True,
        "manifest_node_count_matches_raw_jsonl": manifest.get("node_count") == raw_node_lines == len(nodes),
        "manifest_edge_count_matches_raw_jsonl": manifest.get("edge_count") == raw_edge_lines == len(edges),
        "manifest_output_sha256_matches_members": (
            manifest.get("output_sha256", {}).get("nodes.jsonl") == sha256_bytes(raw_nodes)
            and manifest.get("output_sha256", {}).get("edges.jsonl") == sha256_bytes(raw_edges)
        ),
        "all_nodes_active": set(states_nodes) <= {"active"},
        "all_edges_active": set(states_edges) <= {"active"},
        "all_nodes_have_node_type": all("node_type" in n for n in nodes),
        "node_type_counts_match_manifest": dict(node_types) == manifest.get("node_types"),
        "no_navigation_target_in_validation": True,  # read_snapshot raises if this fails
        "no_duplicate_node_ids": len({n["id"] for n in nodes}) == len(nodes),
    }
    if not all(checks.values()):
        raise RuntimeError("graph snapshot preflight failed: " + ",".join(k for k, v in checks.items() if not v))
    started = time.perf_counter()
    graph = graph_retrieval.GraphIndex(nodes, edges, include_drafts=False)
    graph_construct_ms = (time.perf_counter() - started) * 1000
    question_ids = [qid for qid, node in graph.nodes.items() if node["node_type"] == "Question" and graph.eligible(qid)]
    identities = {graph.identity(qid) for qid in question_ids}
    canonical_groups = {qid: graph.identity(qid) for qid in question_ids}
    concept_ids = [qid for qid, node in graph.nodes.items() if node["node_type"] == "Concept"]
    scenes = [qid for qid, node in graph.nodes.items() if node["node_type"] == "Scene"]
    preflight = {
        "benchmark": "B2",
        "upstream_commit": UPSTREAM_COMMIT,
        "snapshot_path": str(SNAPSHOT.relative_to(REPO_ROOT)),
        "snapshot_bytes": SNAPSHOT.stat().st_size,
        "snapshot_zip_sha256": sha256_file(SNAPSHOT),
        "zip_members": members,
        "manifest_sha256": sha256_bytes(manifest_raw),
        "manifest": manifest,
        "raw_jsonl": {
            "nodes_lines": raw_node_lines,
            "edges_lines": raw_edge_lines,
            "nodes_sha256": sha256_bytes(raw_nodes),
            "edges_sha256": sha256_bytes(raw_edges),
        },
        "checks": checks,
        "node_type_counts": dict(node_types),
        "edge_relation_counts": dict(edge_types),
        "node_states": dict(states_nodes),
        "edge_states": dict(states_edges),
        "graph_index": {
            "construct_ms": round(graph_construct_ms, 3),
            "all_nodes_loaded": len(graph.nodes),
            "eligible_question_nodes": len(question_ids),
            "eligible_canonical_question_identities": len(identities),
            "duplicate_question_nodes_merged": len(question_ids) - len(identities),
            "question_groups": len(graph.question_groups),
            "scene_nodes": len(scenes),
            "concept_nodes": len(concept_ids),
            "general_question_ids": len(graph.general_question_ids),
            "include_drafts": graph.include_drafts,
            "usable_project_candidate_scale": "all 23013 eligible Question nodes; per query bounded by GraphRetrievalConfig (300 kg + 200 mg candidate caps)",
        },
        "metadata": {
            "graph_snapshot_sha256": sha256_file(SERVICES / "graph_snapshot.py"),
            "graph_retrieval_sha256": sha256_file(SERVICES / "graph_retrieval.py"),
            "load": "read_snapshot(require_release=True) -> GraphIndex(include_drafts=False)",
        },
    }
    return preflight, graph, nodes, edges, manifest


def _char_ngrams(text: str, nmin: int, nmax: int) -> list[str]:
    normalized = re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", text.casefold())
    grams: list[str] = []
    for n in range(nmin, nmax + 1):
        if len(normalized) >= n:
            grams.extend(normalized[i:i + n] for i in range(len(normalized) - n + 1))
    return grams


class CharNgramTfidf:
    """Simple deterministic character n-gram TF-IDF cosine index (lexical)."""

    def __init__(self, docs: list[tuple[str, str]], *, nmin: int = 2, nmax: int = 4):
        self.nmin = nmin
        self.nmax = nmax
        self.doc_ids: list[str] = []
        self.term_index: dict[str, list[tuple[str, float]]] = defaultdict(list)
        self.idf: dict[str, float] = {}
        doc_counts: list[tuple[str, Counter]] = []
        df: Counter = Counter()
        for qid, text in docs:
            counts = Counter(_char_ngrams(text, nmin, nmax))
            doc_counts.append((qid, counts))
            df.update(counts.keys())
        n_docs = len(doc_counts)
        self.idf = {term: math.log((1.0 + n_docs) / (1.0 + count)) + 1.0 for term, count in df.items()}
        self.weights: dict[str, dict[str, float]] = {}
        for qid, counts in doc_counts:
            weights = {
                term: (1.0 + math.log(count)) * self.idf[term]
                for term, count in counts.items()
            }
            norm = math.sqrt(sum(v * v for v in weights.values()))
            if norm:
                weights = {term: v / norm for term, v in weights.items()}
            self.weights[qid] = weights
            for term, weight in weights.items():
                self.term_index[term].append((qid, weight))
            self.doc_ids.append(qid)

    def top_k(self, query: str, k: int = 5) -> list[tuple[str, float]]:
        counts = Counter(_char_ngrams(query, self.nmin, self.nmax))
        qweights = {
            term: (1.0 + math.log(count)) * self.idf[term]
            for term, count in counts.items()
            if term in self.idf
        }
        norm = math.sqrt(sum(v * v for v in qweights.values()))
        if not norm:
            return []
        qweights = {term: v / norm for term, v in qweights.items()}
        scores: defaultdict[str, float] = defaultdict(float)
        for term, qweight in qweights.items():
            for qid, dweight in self.term_index.get(term, ()):
                scores[qid] += qweight * dweight
        ranked = sorted(scores.items(), key=lambda item: (-item[1], item[0]))
        return ranked[:k]


def _compact_path_relations(paths: Iterable[dict]) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for path in paths:
        relations = "->".join(str(step.get("relation")) for step in path.get("steps", []))
        if relations and relations not in seen:
            seen.add(relations)
            out.append(relations)
    return out


def _top5_row(profile: dict, arm: str, rank: int, item: dict, *, seed: int, selected_count: int, candidate_count: int | None) -> dict:
    return {
        "profile_id": profile["id"],
        "pair_id": profile["pair_id"],
        "business_scene": profile["business_scene"],
        "arm": arm,
        "rank": rank,
        "question_id": item.get("question_id"),
        "canonical_question_id": item.get("canonical_question_id"),
        "question": item.get("question"),
        "channels": item.get("channels") or [],
        "direct_scene": bool(item.get("direct_scene")),
        "concept_depth": item.get("concept_depth"),
        "score": item.get("score"),
        "assigned_lane": item.get("assigned_lane"),
        "path_count": item.get("path_count"),
        "path_relations": _compact_path_relations(item.get("paths") or []),
        "seed": seed,
        "selected_count": selected_count,
        "candidate_count": candidate_count,
    }


def _question_by_id(graph, qid: str) -> dict:
    node = graph.nodes[qid]
    return {
        "question_id": qid,
        "canonical_question_id": graph.identity(qid),
        "question": node.get("name"),
        "channels": ["lexical_tfidf"],
        "direct_scene": False,
        "concept_depth": None,
        "score": None,
        "assigned_lane": "lexical",
        "path_count": 0,
        "path_relations": [],
    }


def _write_blind_worksheet(output_dir: Path, profiles: list[dict], top_rows: list[dict]) -> dict:
    by_profile_arm: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for row in top_rows:
        by_profile_arm[(row["profile_id"], row["arm"])].append(row)
    key_items: list[dict] = []
    worksheet_rows: list[dict] = []
    order_rng = random.Random(20261223)
    for p in profiles:
        pid = p["id"]
        qids = sorted({row["canonical_question_id"] for arm in ALL_ARMS for row in by_profile_arm[(pid, arm)]})
        order_rng.shuffle(qids)
        for qid in qids:
            worksheet_id = f"W{len(key_items) + 1:03d}"
            # All occurrences for this profile share the same question text.
            sample = next(row for arm in ALL_ARMS for row in by_profile_arm[(pid, arm)] if row["canonical_question_id"] == qid)
            key_items.append({"worksheet_id": worksheet_id, "profile_id": pid, "question_id": qid})
            worksheet_rows.append({
                "worksheet_id": worksheet_id,
                "profile_id": pid,
                "question": sample["question"],
                "relevant": "",
            })
    worksheet_path = output_dir / "b2_blind_worksheet.tsv"
    with worksheet_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=["worksheet_id", "profile_id", "question", "relevant"], delimiter="\t")
        writer.writeheader()
        writer.writerows(worksheet_rows)
    criteria_path = output_dir / "b2_label_criteria.tsv"
    with criteria_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=["profile_id", "pair_id", "business_scene", "relevance_standard"], delimiter="\t")
        writer.writeheader()
        for p in profiles:
            writer.writerow({
                "profile_id": p["id"], "pair_id": p["pair_id"], "business_scene": p["business_scene"],
                "relevance_standard": p["relevance_standard"],
            })
    key = {
        "description": "Join key for the blind worksheet. Do not show to a human annotator before labels are collected. No method names/ranks/paths are in the worksheet itself.",
        "shuffle_seed": 20261223,
        "items": key_items,
    }
    write_json(output_dir / "b2_worksheet_key.json", key)
    return {"worksheet_rows": len(worksheet_rows), "key_rows": len(key_items), "worksheet_path": "b2_blind_worksheet.tsv", "criteria_path": "b2_label_criteria.tsv"}


def _pairwise_stats(rows_by_profile_arm: dict[tuple[str, str], set[str]], arms: list[str], profiles: list[str]) -> dict:
    out = {}
    for i, a in enumerate(arms):
        for b in arms[i + 1:]:
            inter_sum = union_sum = 0
            intersections_by_profile = []
            jaccards = []
            for profile in profiles:
                sa = rows_by_profile_arm.get((profile, a), set())
                sb = rows_by_profile_arm.get((profile, b), set())
                inter = len(sa & sb)
                union = len(sa | sb)
                inter_sum += inter
                union_sum += union
                intersections_by_profile.append(inter)
                if union:
                    jaccards.append(inter / union)
            out[f"{a}__{b}"] = {
                "sum_intersection_over_profiles": inter_sum,
                "sum_union_over_profiles": union_sum,
                "pooled_jaccard": round(inter_sum / union_sum, 6) if union_sum else None,
                "mean_per_profile_jaccard": round(statistics.fmean(jaccards), 6) if jaccards else None,
                "intersections_by_profile": intersections_by_profile,
            }
    return out


def run_b2(output_dir: Path = DEFAULT_PROOF) -> dict:
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    graph_snapshot, graph_retrieval, graph_retrieval_runtime = _load_upstream_graph()
    preflight, graph, _nodes, _edges, _manifest = preflight_snapshot(graph_snapshot, graph_retrieval)
    write_json(output_dir / "b2_snapshot_preflight.json", preflight)
    inp = read_json(INPUTS / "b2_profiles.json")
    profiles = inp["profiles"]
    by_id = {p["id"]: p for p in profiles}
    by_pair: dict[str, list[dict]] = defaultdict(list)
    for p in profiles:
        by_pair[p["pair_id"]].append(p)
    for pair_id, pair in by_pair.items():
        assert len(pair) == 2, pair_id
        assert pair[0]["seed"] == pair[1]["seed"]
        assert pair[0]["concept_ids"] == pair[1]["concept_ids"]
        assert pair[0]["scene_ids"] != pair[1]["scene_ids"]
    for p in profiles:
        for sid in p["scene_ids"]:
            assert sid in graph.nodes and graph.nodes[sid]["node_type"] == "Scene", (p["id"], sid)
        for cid in p["concept_ids"]:
            assert cid in graph.nodes and graph.nodes[cid]["node_type"] == "Concept", (p["id"], cid)

    config = graph_retrieval.GraphRetrievalConfig(final_limit=inp["K"])
    cfg_dict = asdict(config)
    now = datetime.fromisoformat(inp["now"].replace("Z", "+00:00"))
    retriever = graph_retrieval.GraphRetriever(graph)
    top_rows: list[dict] = []
    run_rows: list[dict] = []
    for p in profiles:
        ptext = _profile_text(p)
        for arm in GRAPH_ARMS:
            if arm == "concept_only":
                kws = dict(scene_ids=(), concept_ids=tuple(p["concept_ids"]))
            elif arm == "scene_only":
                kws = dict(scene_ids=tuple(p["scene_ids"]), concept_ids=())
            else:
                kws = dict(scene_ids=tuple(p["scene_ids"]), concept_ids=tuple(p["concept_ids"]))
            query = graph_retrieval.ProjectQuery(
                project_id=p["id"], project_text=ptext, focus="",
                scene_ids=kws["scene_ids"], concept_ids=kws["concept_ids"], company=None,
            )
            t0 = time.perf_counter()
            result = retriever.project_retrieve(
                query, config=config, seed=p["seed"],
                asked_question_ids=(), asked_question_norms=(), exclude_question_ids=(),
                history={}, now=now,
            )
            elapsed_ms = (time.perf_counter() - t0) * 1000
            meta = result["meta"]
            # Apply the same pure post-processing as graph_retrieval_runtime.
            # retrieve_projects (content dedupe -> company priority -> quotas),
            # but with preset anchors and no settings/LLM/rerank path.
            candidates = result["candidates"]
            deduped = graph_retrieval_runtime.deduplicate(candidates)
            prioritized = graph_retrieval_runtime.prioritize_company(deduped, None)
            selected = graph_retrieval_runtime.select_quota(prioritized, config, bool(kws["scene_ids"]))
            assert len(selected) <= inp["K"]
            assert len({row["canonical_question_id"] for row in selected}) == len(selected)
            for rank, item in enumerate(selected, 1):
                top_rows.append(_top5_row(p, arm, rank, item, seed=p["seed"], selected_count=len(selected), candidate_count=len(deduped)))
            run_row = {
                "profile_id": p["id"], "pair_id": p["pair_id"], "business_scene": p["business_scene"],
                "arm": arm, "seed": p["seed"], "elapsed_ms": round(elapsed_ms, 4),
                "selected_count": len(selected), "missing_k": inp["K"] - len(selected),
                "full_k": len(selected) == inp["K"],
                "question_ids": [item["canonical_question_id"] for item in selected],
                "meta": {
                    "unique_candidates": meta["unique_candidates"],
                    "deduped_candidate_count": len(deduped),
                    "dedupe_removed": len(candidates) - len(deduped),
                    "selected_count": meta["selected_count"],
                    "admitted_by_lane": meta["admitted_by_lane"],
                    "assigned_by_lane": meta["assigned_by_lane"],
                    "final_quota_targets": meta["final_quota_targets"],
                    "unique_concepts_expanded": meta["unique_concepts_expanded"],
                    "stop_reason": meta["stop_reason"],
                    "trace": meta["trace"],
                    "ranking": meta["ranking"],
                },
            }
            run_rows.append(run_row)

    # Explicitly lexical baseline. No dense model / no semantic vectors.
    t0 = time.perf_counter()
    eligible_qids = [qid for qid, node in graph.nodes.items() if node["node_type"] == "Question" and graph.eligible(qid)]
    docs = [(qid, graph.nodes[qid].get("name") or "") for qid in eligible_qids]
    tfidf = CharNgramTfidf(docs, nmin=inp["tfidf"]["ngram_min"], nmax=inp["tfidf"]["ngram_max"])
    tfidf_build_ms = (time.perf_counter() - t0) * 1000
    for p in profiles:
        ptext = _profile_text(p)
        t1 = time.perf_counter()
        ranked = tfidf.top_k(ptext, k=inp["K"])
        for rank, (qid, score) in enumerate(ranked, 1):
            item = _question_by_id(graph, qid)
            item["score"] = round(float(score), 8)
            top_rows.append(_top5_row(p, "lexical_tfidf", rank, item, seed=p["seed"], selected_count=len(ranked), candidate_count=len(eligible_qids)))
        run_rows.append({
            "profile_id": p["id"], "pair_id": p["pair_id"], "business_scene": p["business_scene"],
            "arm": "lexical_tfidf", "seed": p["seed"], "elapsed_ms": round((time.perf_counter() - t1) * 1000, 4),
            "selected_count": len(ranked), "missing_k": inp["K"] - len(ranked), "full_k": len(ranked) == inp["K"],
            "question_ids": [qid for qid, _ in ranked],
            "meta": {"candidate_pool_size": len(eligible_qids), "method": "char_ngram_tfidf_cosine", "semantic_vector": False},
        })
    tfidf_build_meta = {"build_ms": round(tfidf_build_ms, 3), "docs": len(docs), "vocab_terms": len(tfidf.idf), "ngram_min": inp["tfidf"]["ngram_min"], "ngram_max": inp["tfidf"]["ngram_max"]}
    write_jsonl(output_dir / "b2_top5.jsonl", top_rows)
    write_jsonl(output_dir / "b2_runs.jsonl", run_rows)

    rows_by_arm_profile: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for row in top_rows:
        rows_by_arm_profile[(row["arm"], row["profile_id"])].append(row)
    profiles_ids = [p["id"] for p in profiles]
    arm_sets = {arm: {profile: {row["canonical_question_id"] for row in rows_by_arm_profile[(arm, profile)]} for profile in profiles_ids} for arm in ALL_ARMS}
    by_arm = {}
    for arm in ALL_ARMS:
        rows = [row for row in top_rows if row["arm"] == arm]
        sets = arm_sets[arm]
        qids = set().union(*sets.values()) if sets else set()
        per_counts = [len(sets[profile]) for profile in profiles_ids]
        run_meta_rows = [r for r in run_rows if r["arm"] == arm]
        candidate_counts = [r["meta"].get("deduped_candidate_count", r["meta"].get("candidate_pool_size")) for r in run_meta_rows]
        raw_candidate_counts = [r["meta"].get("unique_candidates") for r in run_meta_rows if r["meta"].get("unique_candidates") is not None]
        channels = Counter(
            tuple(row["channels"])
            for row in rows
            if row["channels"] != ["lexical_tfidf"]
        )
        by_arm[arm] = {
            "top5_rows": len(rows),
            "profiles_with_full_k": sum(1 for profile in profiles_ids if len(sets[profile]) == inp["K"]),
            "min_top5_count": min(per_counts), "max_top5_count": max(per_counts),
            "total_top5_count": sum(per_counts),
            "unique_question_ids_across_profiles": len(qids),
            "candidate_pool_after_dedupe_per_profile_mean": round(statistics.fmean(candidate_counts), 3) if candidate_counts else None,
            "candidate_pool_after_dedupe_per_profile_min": min(candidate_counts) if candidate_counts else None,
            "candidate_pool_after_dedupe_per_profile_max": max(candidate_counts) if candidate_counts else None,
            "raw_candidate_pool_before_dedupe_per_profile_mean": round(statistics.fmean(raw_candidate_counts), 3) if raw_candidate_counts else None,
            "top5_channel_sets": {str(list(k)): v for k, v in channels.items()},
        }
    union_all = set().union(*[arm_sets[arm][p] for arm in ALL_ARMS for p in profiles_ids])
    graph_union = set().union(*[arm_sets[arm][p] for arm in GRAPH_ARMS for p in profiles_ids])
    overlap = _pairwise_stats({(profile, arm): arm_sets[arm][profile] for arm in ALL_ARMS for profile in profiles_ids}, list(ALL_ARMS), profiles_ids)
    # Per-profile overlap rows for audit.
    overlap_rows = []
    for profile in profiles_ids:
        for i, a in enumerate(ALL_ARMS):
            for b in ALL_ARMS[i + 1:]:
                sa, sb = arm_sets[a][profile], arm_sets[b][profile]
                overlap_rows.append({
                    "profile_id": profile, "arm_a": a, "arm_b": b,
                    "intersection": sorted(sa & sb), "intersection_count": len(sa & sb),
                    "union_count": len(sa | sb), "jaccard": round(len(sa & sb) / len(sa | sb), 6) if (sa | sb) else None,
                })
    write_jsonl(output_dir / "b2_overlap.jsonl", overlap_rows)
    dual_only_same_profile = sum(
        len(arm_sets["dual"][p] - (arm_sets["concept_only"][p] | arm_sets["scene_only"][p]))
        for p in profiles_ids
    )
    worksheet_meta = _write_blind_worksheet(output_dir, profiles, top_rows)
    pair_concept_equal = {}
    for pair_id, pair in by_pair.items():
        a, b = pair[0]["id"], pair[1]["id"]
        pair_concept_equal[pair_id] = arm_sets["concept_only"][a] == arm_sets["concept_only"][b]

    config_record = {
        "graph_retrieval_config": cfg_dict,
        "include_drafts": False, "company": None, "now": inp["now"],
        "asked_question_ids": [], "asked_question_norms": [], "exclude_question_ids": [], "history": {},
        "postprocessing": "graph_retrieval_runtime pure helpers: deduplicate -> prioritize_company(None) -> select_quota(final_limit=5); no role filter; no LLM rerank",
        "note": "Same K/config/seed/filtering for every arm; no per-arm tuning; candidate pools are arm-dependent by construction.",
    }
    summary = {
        "benchmark": "B2", "status": "ok",
        "upstream_commit": UPSTREAM_COMMIT,
        "input_sha256": sha256_file(INPUTS / "b2_profiles.json"),
        "K": inp["K"], "arm_names": list(GRAPH_ARMS), "external_baseline": inp["tfidf"],
        "label_status": inp["label_status"],
        "label_dependent_metrics": {"status": "not_computed", "reason": "no human-verified relevance labels; no synthetic gold labels used; see b2_blind_worksheet.tsv"},
        "coverage_and_overlap": {
            "by_arm": by_arm,
            "union_unique_question_ids_all_four_methods": len(union_all),
            "union_unique_question_ids_three_graph_arms": len(graph_union),
            "dual_top5_slots_not_in_same_profile_single_arm_top5": dual_only_same_profile,
            "pairwise_overlap": overlap,
            "pair_concept_only_top5_same_for_same_anchor_pair": pair_concept_equal,
        },
        "config": config_record,
        "tfidf": tfidf_build_meta,
        "semantic_vector_baseline": {"status": "not_tested", "reason": "no offline semantic vector model or inference library found in archived project / installed runtime"},
        "worksheet": worksheet_meta,
        "snapshot_preflight_file": "b2_snapshot_preflight.json",
        "snapshot_sha256": preflight["snapshot_zip_sha256"],
        "environment": runtime_environment(),
    }
    write_json(output_dir / "b2_summary.json", summary)
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default=str(DEFAULT_PROOF))
    args = parser.parse_args()
    result = run_b2(Path(args.output))
    print(json.dumps(result, ensure_ascii=False, indent=2))
