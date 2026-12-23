"""B3: time-ordered Trace Graph replay on a temporary JSON graph.

Uses the real TraceGraphStore.ingest_chain / retrieve / record_trigger from
the archived signed commit. The adoption choices are script-specified, so this
is a mechanism replay, not a user adoption rate or model evaluation.
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any

from .common import (
    BACKEND,
    DEFAULT_PROOF,
    INPUTS,
    SERVICES,
    UPSTREAM_COMMIT,
    read_json,
    runtime_environment,
    sha256_file,
    write_json,
    write_jsonl,
)


def load_trace_graph_class():
    """Import the real archived tg_graph while isolating only app.config.

    tg_graph's module-level `from app.config import settings` would otherwise
    initialize pydantic settings from real environment/.env. Every store here
    is given an explicit temporary path, so `_path()`/settings are never used.
    """
    backend = str(BACKEND)
    if backend not in sys.path:
        sys.path.insert(0, backend)
    import app  # archived app/__init__.py is empty
    already = "app.config" in sys.modules
    if not already:
        stub = ModuleType("app.config")
        stub.__offerbuddy_benchmark_stub__ = True
        stub.settings = SimpleNamespace(tg_graph_path=str(DEFAULT_PROOF / "__unused_tg_path__.json"))
        sys.modules["app.config"] = stub
        app.config = stub
    elif not getattr(sys.modules["app.config"], "__offerbuddy_benchmark_stub__", False):
        raise RuntimeError("refusing to use a real/preloaded app.config in an isolated benchmark")
    import app.services.tg_graph as tg_graph
    return tg_graph.TraceGraphStore, {
        "settings_stub_available": True,
        "settings_stub_created_here": not already,
        "settings_attrs_used_by_replay": [],
        "explicit_path_passed_to_every_store": True,
        "tg_graph_file": "backend/app/services/tg_graph.py",
        "tg_graph_sha256": sha256_file(SERVICES / "tg_graph.py"),
    }


def _node_ids(store) -> list[str]:
    return sorted(store._load()["nodes"].keys())


def _observed_edges(store) -> list[tuple[str, str]]:
    graph = store._load()
    return sorted(
        (edge["src_id"], edge["dst_id"])
        for edge in graph["edges"].values()
        if edge.get("relation") == "OBSERVED_NEXT"
    )


def _load_edges(store) -> dict[tuple[str, str], dict]:
    graph = store._load()
    return {
        (edge["src_id"], edge["dst_id"]): edge
        for edge in graph["edges"].values()
        if edge.get("relation") == "OBSERVED_NEXT"
    }


def run_b3(output_dir: Path = DEFAULT_PROOF) -> dict:
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    TraceGraphStore, import_meta = load_trace_graph_class()
    inp = read_json(INPUTS / "b3_sessions.json")
    graph_path = output_dir / "b3_graph_final.json"
    if graph_path.exists():
        graph_path.unlink()
    store = TraceGraphStore(graph_path)

    contexts = inp["contexts"]
    slot_probe: dict[str, str] = {}
    first_ingest_session: dict[str, int] = {}
    ingest_events: list[dict] = []
    session_before_rows: list[dict] = []
    trace: list[dict] = []

    for expected_order, session in enumerate(inp["sessions"], 1):
        assert session["order"] == expected_order
        context_key = session["context"]
        ctx = contexts[context_key]
        before_ids = _node_ids(store)
        session_before_rows.append({
            "order": session["order"], "session_id": session["session_id"], "label": session["label"],
            "context": context_key, "context_name": ctx["name"],
            "node_count_before": len(before_ids), "node_ids_before": before_ids,
        })
        assert len(before_ids) == len(set(before_ids))

        # Candidate writes happen only at this session's ingest point (history seeds).
        raw_ingests = session.get("history_ingest", [])
        if raw_ingests:
            before_nodes = store._load()["nodes"]
            chain = {
                "project": ctx["name"],
                "chains": [
                    {"intent": item["intent"], "problem": item["problem"], "when": item["when"],
                     "source_question_ids": item["source_question_ids"]}
                    for item in raw_ingests
                ],
            }
            result = store.ingest_chain(
                chain, scene_anchor_ids=ctx.get("scene_anchor_ids") or [],
                concept_anchor_ids=ctx.get("concept_anchor_ids") or [],
                company_scope=None, session_id=session["session_id"],
            )
            assert len(result["nodes"]) == len(raw_ingests)
            after_nodes = store._load()["nodes"]
            new_count = len(after_nodes) - len(before_nodes)
            for raw, stored in zip(raw_ingests, result["nodes"]):
                slot, probe_id = raw["slot"], stored["probe_id"]
                assert slot not in slot_probe, f"slot repeated: {slot}"
                assert probe_id in after_nodes
                slot_probe[slot] = probe_id
                first_ingest_session[slot] = session["session_id"]
            ingest_events.append({
                "order": session["order"], "session_id": session["session_id"], "label": session["label"],
                "context": context_key, "slots": [x["slot"] for x in raw_ingests],
                "probe_ids": [slot_probe[x["slot"]] for x in raw_ingests],
                "new_nodes": new_count, "before_node_count": len(before_nodes), "after_node_count": len(after_nodes),
                "observation": "candidate writes precede the test sessions; no OBSERVED_NEXT edge is created by ingest_chain",
            })

        last_probe = None
        for opp in session.get("opportunities", []):
            action = opp["action"]
            kind = opp["kind"]
            anchors_scene = list(ctx.get("scene_anchor_ids") or [])
            anchors_concept = list(ctx.get("concept_anchor_ids") or [])
            pre_retrieve = store._load()
            pre_presented = {nid: int(node.get("presented_count", 0)) for nid, node in pre_retrieve["nodes"].items()}
            material = store.retrieve(
                scene_anchor_ids=anchors_scene, concept_anchor_ids=anchors_concept,
                company_scope=None, max_depth=2, max_nodes=12, session_id=session["session_id"],
            )
            candidate_ids = [node["id"] for node in material.get("nodes", [])]
            post_retrieve = store._load()
            presented_delta = sum(
                int(post_retrieve["nodes"][nid].get("presented_count", 0)) - pre_presented.get(nid, 0)
                for nid in post_retrieve["nodes"]
            )
            # Only nodes existing before this session can count as historical candidates.
            candidate_prior = bool(candidate_ids) and all(cid in before_ids for cid in candidate_ids)
            candidate_slots = [next((s for s, p in slot_probe.items() if p == cid), None) for cid in candidate_ids]

            row = {
                "order": session["order"], "session_id": session["session_id"], "label": session["label"],
                "context": context_key, "opportunity_id": opp["id"], "kind": kind, "action": action,
                "scene_anchor_ids": anchors_scene, "concept_anchor_ids": anchors_concept,
                "candidate_ids": candidate_ids, "candidate_slots": candidate_slots,
                "candidate_count": len(candidate_ids),
                "recall_history_candidate_opportunity": candidate_prior,
                "presented_count_delta": presented_delta,
                "selected_slot": None, "selected_probe_id": None,
                "selected_was_in_prior_session_node_set": False,
                "record_trigger_returned": None, "previous_probe_id": None,
                "hit_count_delta": 0, "valid_adoption": False, "history_adoption": False,
                "new_adoption": False, "duplicate_event": False,
                "new_observed_next_edges": [],
            }

            if action in {"adopt_history", "repeat_history"}:
                slot = opp.get("slot")
                if not slot or slot not in slot_probe:
                    raise ValueError(f"{opp['id']}: unknown slot {slot!r}")
                probe = slot_probe[slot]
                assert probe in candidate_ids, f"{opp['id']}: {slot} was not recalled"
                was_prior = probe in before_ids
                assert was_prior or action == "repeat_history", f"{opp['id']}: not prior-session history"
                before_trigger = store._load()
                node_before = before_trigger["nodes"][probe]
                hit_before = int(node_before.get("hit_count", 0))
                observed_before = str(session["session_id"]) in set(node_before.get("trigger_session_ids") or [])
                edges_before = set(_load_edges(store).keys())
                trigger_result = store.record_trigger(
                    probe, session_id=session["session_id"], previous_probe_id=last_probe,
                )
                after_trigger = store._load()
                node_after = after_trigger["nodes"][probe]
                hit_after = int(node_after.get("hit_count", 0))
                edges_after = set(_load_edges(store).keys())
                new_edges = sorted(edges_after - edges_before)
                slot_by_probe = {p: s for s, p in slot_probe.items()}
                row.update({
                    "selected_slot": slot, "selected_probe_id": probe,
                    "selected_was_in_prior_session_node_set": was_prior,
                    "record_trigger_returned": bool(trigger_result),
                    "previous_probe_id": last_probe,
                    "hit_count_delta": hit_after - hit_before,
                    "duplicate_event": observed_before,
                    "valid_adoption": action == "adopt_history" and not observed_before,
                    "history_adoption": action == "adopt_history" and not observed_before,
                    "new_adoption": False,
                    "new_observed_next_edges": [
                        {"src_probe_id": src, "dst_probe_id": dst,
                         "src_slot": slot_by_probe.get(src), "dst_slot": slot_by_probe.get(dst)}
                        for src, dst in new_edges
                    ],
                })
                if not trigger_result:
                    raise RuntimeError(f"{opp['id']}: record_trigger returned False")
                if action == "repeat_history":
                    assert observed_before, f"{opp['id']}: expected a same-session repeated trigger"
                    assert hit_after == hit_before
                if action == "adopt_history":
                    assert not observed_before, f"{opp['id']}: accidental same-session duplicate"
                if trigger_result:
                    last_probe = probe
            elif action == "new":
                row["valid_adoption"] = True
                row["new_adoption"] = True
            elif action == "none":
                pass
            else:
                raise ValueError(f"unknown action: {action}")

            trace.append(row)

    write_jsonl(output_dir / "b3_trace.jsonl", trace)
    write_jsonl(output_dir / "b3_sessions_before.jsonl", session_before_rows)
    write_jsonl(output_dir / "b3_ingest_events.jsonl", ingest_events)

    final_graph = store._load()
    final_observed_edges = _observed_edges(store)
    final_observed_details = _load_edges(store)
    slot_by_probe = {p: s for s, p in slot_probe.items()}
    final_probe_pairs = [
        {"src_slot": slot_by_probe.get(src), "dst_slot": slot_by_probe.get(dst),
         "src_probe_id": src, "dst_probe_id": dst}
        for src, dst in final_observed_edges
    ]
    # Reconstruct the exact OBSERVED_NEXT edges expected from the actual
    # record_trigger sequence (including the same-node repeat, which adds none).
    expected: set[tuple[str, str]] = set()
    by_session: dict[int, list[dict]] = {}
    for row in trace:
        by_session.setdefault(row["session_id"], []).append(row)
    for rows in by_session.values():
        sequence = [row["selected_probe_id"] for row in rows if row["record_trigger_returned"]]
        for src, dst in zip(sequence, sequence[1:]):
            if src != dst:
                expected.add((src, dst))
    actual_set = set(final_observed_edges)
    edge_sequence_ok = expected == actual_set
    if not edge_sequence_ok:
        raise AssertionError(f"OBSERVED_NEXT edges differ from actual adoption order: expected={expected ^ actual_set}")

    duplicate_rows = [row for row in trace if row["duplicate_event"]]
    cold_exposures = [row for row in trace if row["kind"] == "cold_exposure"]
    cold_filter = [row for row in trace if row["kind"] == "cold_filter"]
    cold_filter_worked = bool(
        len(cold_exposures) == 5
        and all(row["candidate_count"] == 1 for row in cold_exposures)
        and len(cold_filter) == 1
        and cold_filter[0]["candidate_count"] == 0
    )
    assert cold_filter_worked
    counts_by_kind = Counter(row["kind"] for row in trace)
    by_kind_adoption = {
        kind: {
            "opportunities": sum(1 for row in trace if row["kind"] == kind),
            "valid_adoptions": sum(1 for row in trace if row["kind"] == kind and row["valid_adoption"]),
            "history_adoptions": sum(1 for row in trace if row["kind"] == kind and row["history_adoption"]),
            "duplicate_events": sum(1 for row in trace if row["kind"] == kind and row["duplicate_event"]),
        }
        for kind in counts_by_kind
    }
    final_nodes = {
        slot_probe[slot]: {
            "slot": slot, "hit_count": int(node.get("hit_count", 0)),
            "presented_count": int(node.get("presented_count", 0)),
            "trigger_session_ids": list(node.get("trigger_session_ids") or []),
            "presented_session_ids": list(node.get("presented_session_ids") or []),
        }
        for slot, node in ((s, final_graph["nodes"].get(p)) for s, p in slot_probe.items())
        if node is not None
    }
    final_node_by_slot = {info["slot"]: info for info in final_nodes.values()}
    raw_stats = store.stats()
    raw_stats_no_ratio = {k: v for k, v in raw_stats.items() if k != "coverage"}
    summary = {
        "benchmark": "B3", "status": "ok",
        "upstream_commit": UPSTREAM_COMMIT,
        "input_sha256": sha256_file(INPUTS / "b3_sessions.json"),
        "scope": "synthetic, time-ordered mechanism replay; script-specified adoptions; not a real user reuse rate",
        "contexts": {key: {"name": val["name"], "scene_anchor_ids": val["scene_anchor_ids"], "concept_anchor_ids": val["concept_anchor_ids"]} for key, val in contexts.items()},
        "sessions": len(inp["sessions"]), "opportunities": len(trace),
        "recall_history_candidate_opportunities": sum(1 for row in trace if row["recall_history_candidate_opportunity"]),
        "valid_adoptions_total": sum(1 for row in trace if row["valid_adoption"]),
        "history_adoptions": sum(1 for row in trace if row["history_adoption"]),
        "new_generated_adoptions": sum(1 for row in trace if row["new_adoption"]),
        "duplicate_events": len(duplicate_rows),
        "edge_changes": {
            "observed_next_edges_added": len(final_observed_edges),
            "final_observed_next_edges": final_probe_pairs,
            "edges_match_actual_adoption_order": edge_sequence_ok,
            "expected_from_adoption_sequence": [
                {"src_slot": slot_by_probe.get(src), "dst_slot": slot_by_probe.get(dst),
                 "src_probe_id": src, "dst_probe_id": dst}
                for src, dst in sorted(expected)
            ],
            "observed_count_sum": sum(int(edge.get("observed_count", 0)) for edge in final_observed_details.values()),
        },
        "exposure": {
            "total_presented_count_delta": sum(row["presented_count_delta"] for row in trace),
            "upstream_stats_without_ratio": raw_stats_no_ratio,
            "note": "presented_count is incremented per distinct session by retrieve; it is not an opportunity count. We do not report hit_count/call_count as a reuse rate.",
        },
        "candidate_writes": {
            "ingest_events": len(ingest_events), "new_nodes": sum(x["new_nodes"] for x in ingest_events),
            "note": "ingest_chain writes candidate nodes and MOUNTS_PROBE anchors only; it creates no OBSERVED_NEXT edge.",
        },
        "cold_filter": {
            "exposures": len(cold_exposures), "exposure_candidate_counts": [row["candidate_count"] for row in cold_exposures],
            "filter_candidate_count": cold_filter[0]["candidate_count"] if cold_filter else None,
            "worked": cold_filter_worked,
            "cold_node_final": final_node_by_slot.get("K1"),
        },
        "duplicate_examples": [
            {"opportunity_id": row["opportunity_id"], "slot": row["selected_slot"],
             "session_id": row["session_id"], "hit_count_delta": row["hit_count_delta"]}
            for row in duplicate_rows
        ],
        "by_kind": by_kind_adoption,
        "final_node_counts_by_slot": final_node_by_slot,
        "final_graph_file": "b3_graph_final.json",
        "notes": [
            "Adoption actions are synthetic script choices, not model-selected or user behavior.",
            "History adoption requires node from prior session, current retrieval candidate, and actual record_trigger.",
            "Same-session repeated trigger is counted once in hit_count and recorded separately as duplicate_events.",
        ],
        "import_isolation": import_meta,
        "environment": runtime_environment(),
    }
    write_json(output_dir / "b3_summary.json", summary)
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default=str(DEFAULT_PROOF))
    args = parser.parse_args()
    result = run_b3(Path(args.output))
    print(json.dumps(result, ensure_ascii=False, indent=2))
