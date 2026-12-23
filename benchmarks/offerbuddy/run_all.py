"""One offline command for the three OfferBuddy B-round local benchmarks.

Run from R/src:
    python -m benchmarks.offerbuddy.run_all --output ../proof
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import traceback
from pathlib import Path

from . import b1_runtime, b2_graph_retrieval, b3_trace_graph, validate_inputs
from .common import (
    DEFAULT_PROOF,
    INPUTS,
    PACKAGE_DIR,
    PROMPTS,
    REPO_ROOT,
    SERVICES,
    SNAPSHOT,
    SRC_ROOT,
    UPSTREAM_COMMIT,
    UPSTREAM_MAIN,
    runtime_environment,
    sha256_file,
    utc_now_iso,
    write_json,
)


def source_manifest() -> dict:
    files = [
        "backend/app/services/llm/client.py",
        "backend/app/services/interviewer_engine/runtime.py",
        "backend/app/services/graph_retrieval.py",
        "backend/app/services/graph_snapshot.py",
        "backend/app/services/graph_seed_resolver.py",
        "backend/app/services/graph_reranker.py",
        "backend/app/services/graph_retrieval_runtime.py",
        "backend/app/services/tg_graph.py",
        "backend/app/prompts/interview.py",
        "backend/app/services/interviewer_engine/retrieval.py",
        "backend/graph/mgkg-45033-active-v1.zip",
        "README.md",
        "LICENSE",
        "assets/guide/index.html",
    ]
    return {
        "upstream_commit": UPSTREAM_COMMIT,
        "upstream_main": UPSTREAM_MAIN,
        "source_root": ".",
        "files": {
            name: {"sha256": sha256_file(SRC_ROOT / name), "bytes": (SRC_ROOT / name).stat().st_size}
            for name in files
        },
    }


def main(argv: list[str] | None = None) -> int:
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default=str(DEFAULT_PROOF))
    args = parser.parse_args(raw_argv)
    out = Path(args.output).resolve()
    out.mkdir(parents=True, exist_ok=True)

    started_at = utc_now_iso()
    t0 = time.perf_counter()
    errors: list[dict] = []

    write_json(out / "input_validation.json", validate_inputs.validate())

    # Fix all inputs and source metadata before any measured run.
    input_hashes = {
        "b1_input.json": sha256_file(INPUTS / "b1_input.json"),
        "b2_profiles.json": sha256_file(INPUTS / "b2_profiles.json"),
        "b3_sessions.json": sha256_file(INPUTS / "b3_sessions.json"),
        "protocol.md": sha256_file(PACKAGE_DIR / "protocol.md"),
        "SHA256SUMS": sha256_file(INPUTS / "SHA256SUMS"),
    }
    write_json(out / "input_sha256.json", input_hashes)
    write_json(out / "source_manifest.json", source_manifest())

    results = {}
    for name, function in (
        ("B1", b1_runtime.run_b1),
        ("B2", b2_graph_retrieval.run_b2),
        ("B3", b3_trace_graph.run_b3),
    ):
        try:
            results[name] = function(out)
        except Exception as exc:  # keep other benchmarks runnable; never invent results
            errors.append({"benchmark": name, "error_type": type(exc).__name__, "error": str(exc), "traceback": traceback.format_exc()})
            results[name] = {"status": "error", "error_type": type(exc).__name__, "error": str(exc)}

    write_json(out / "errors.json", errors)
    command = ["python", "-m", "benchmarks.offerbuddy.run_all", *raw_argv]
    summary = {
        "benchmark": "OfferBuddy B-round local evaluation",
        "status": "ok" if not errors and all(r.get("status") == "ok" for r in results.values()) else "partial",
        "upstream_commit": UPSTREAM_COMMIT,
        "upstream_main": UPSTREAM_MAIN,
        "started_at": started_at,
        "finished_at": utc_now_iso(),
        "elapsed_seconds": round(time.perf_counter() - t0, 3),
        "command": command,
        "cwd": str(Path.cwd()),
        "environment": runtime_environment(),
        "inputs_sha256": input_hashes,
        "results": {
            "B1": {"status": results["B1"].get("status"), "valid_pairs_total": results["B1"].get("valid_pairs_total"),
                   "loads": results["B1"].get("loads"), "failure_rows": results["B1"].get("failure_rows")},
            "B2": {"status": results["B2"].get("status"), "label_status": results["B2"].get("label_status"),
                   "label_dependent_metrics": results["B2"].get("label_dependent_metrics"),
                   "coverage_and_overlap": results["B2"].get("coverage_and_overlap"),
                   "semantic_vector_baseline": results["B2"].get("semantic_vector_baseline")},
            "B3": {key: results["B3"].get(key) for key in (
                "status", "sessions", "opportunities", "recall_history_candidate_opportunities",
                "valid_adoptions_total", "history_adoptions", "new_generated_adoptions",
                "duplicate_events", "edge_changes", "cold_filter", "candidate_writes",
            )},
        },
        "errors": errors,
        "evidence_files": sorted(p.name for p in out.iterdir() if p.is_file()),
    }
    write_json(out / "summary.json", summary)
    print(json.dumps({"status": summary["status"], "output": str(out), "elapsed_seconds": summary["elapsed_seconds"], "errors": errors}, ensure_ascii=False, indent=2))
    return 0 if summary["status"] == "ok" else 2


if __name__ == "__main__":
    raise SystemExit(main())
