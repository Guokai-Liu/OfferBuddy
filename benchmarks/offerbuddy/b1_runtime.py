"""B1: local simulated-I/O timing of the upstream scoring/follow-up fan-out.

This is NOT a real-LLM benchmark or an end-to-end interview latency result.
It extracts the upstream `chat_json_many` method and the `follow_up_and_score`
with-block verbatim from the signed commit, substitutes only deterministic fake
chat calls, and compares that parallel path with an equivalent serial loop.
"""
from __future__ import annotations

import argparse
import ast
import copy
import json
import math
import random
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable

import numpy as np

from .common import (
    DEFAULT_PROOF,
    INPUTS,
    PROMPTS,
    SERVICES,
    UPSTREAM_COMMIT,
    read_json,
    sha256_file,
    sha256_text,
    write_json,
    write_jsonl,
)

CLIENT_PATH = SERVICES / "llm" / "client.py"
RUNTIME_PATH = SERVICES / "interviewer_engine" / "runtime.py"


def load_prompts() -> tuple[str, str, dict]:
    import importlib.util

    spec = importlib.util.spec_from_file_location("offerbuddy_archived_prompts", PROMPTS)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load prompts from {PROMPTS}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.FOLLOW_UP_SYSTEM, module.SCORE_SYSTEM, {
        "prompts_file": str(PROMPTS.relative_to(Path(__file__).resolve().parents[3])),
        "prompts_sha256": sha256_file(PROMPTS),
    }


def extract_chat_json_many():
    """Compile only the FunctionDef `OpenAiLlm.chat_json_many` from source."""
    source = CLIENT_PATH.read_text(encoding="utf-8")
    tree = ast.parse(source)
    target = None
    for node in tree.body:
        if isinstance(node, ast.ClassDef) and node.name == "OpenAiLlm":
            for child in node.body:
                if isinstance(child, ast.FunctionDef) and child.name == "chat_json_many":
                    target = copy.deepcopy(child)
                    break
    if target is None:
        raise RuntimeError("OpenAiLlm.chat_json_many was not found in archived client.py")
    segment = ast.get_source_segment(source, target)
    module = ast.Module(body=[target], type_ignores=[])
    ast.fix_missing_locations(module)
    namespace = {"ThreadPoolExecutor": ThreadPoolExecutor}
    exec(compile(module, str(CLIENT_PATH), "exec"), namespace)
    function = namespace["chat_json_many"]
    meta = {
        "client_file": "backend/app/services/llm/client.py",
        "client_sha256": sha256_file(CLIENT_PATH),
        "method": "OpenAiLlm.chat_json_many",
        "method_lineno": target.lineno,
        "method_source_sha256": sha256_text(segment) if segment else None,
        "extraction": "ast FunctionDef copied verbatim; ThreadPoolExecutor supplied from stdlib",
    }
    return function, meta


def extract_follow_up_and_score_block():
    """Compile only the upstream `with trace_node("follow_up_and_score")` node."""
    source = RUNTIME_PATH.read_text(encoding="utf-8")
    tree = ast.parse(source)
    target = None
    for node in ast.walk(tree):
        if not isinstance(node, ast.With):
            continue
        for item in node.items:
            call = item.context_expr
            if (
                isinstance(call, ast.Call)
                and isinstance(call.func, ast.Name)
                and call.func.id == "trace_node"
                and call.args
                and isinstance(call.args[0], ast.Constant)
                and call.args[0].value == "follow_up_and_score"
            ):
                target = copy.deepcopy(node)
                break
        if target is not None:
            break
    if target is None:
        raise RuntimeError("follow_up_and_score with-block was not found")
    segment = ast.get_source_segment(source, target)
    module = ast.Module(body=[target], type_ignores=[])
    ast.fix_missing_locations(module)
    code = compile(module, str(RUNTIME_PATH), "exec")
    meta = {
        "runtime_file": "backend/app/services/interviewer_engine/runtime.py",
        "runtime_sha256": sha256_file(RUNTIME_PATH),
        "target": 'RuntimeMixin.handle_answer: with trace_node("follow_up_and_score")',
        "target_lineno": target.lineno,
        "target_source_sha256": sha256_text(segment) if segment else None,
        "note": "This signed commit has no standalone follow_up_and_score function; it is a trace span around the two-call chat_json_many block.",
        "extraction": "ast With node copied verbatim; trace_node is a no-op contextmanager; contexts and fake chat are synthetic",
    }
    return code, meta


class FakeChat:
    """Deterministic fake I/O; no network, no real model client."""

    def __init__(self, delays_ms: dict[str, float], role_by_system: dict[str, str]):
        self.delays_ms = delays_ms
        self.role_by_system = role_by_system
        self.calls: list[dict[str, Any]] = []
        self.events: list[dict[str, Any]] = []

    def chat_json(self, system: str, user: str) -> dict:
        role = self.role_by_system.get(system)
        if role is None:
            raise ValueError("unexpected synthetic system prompt")
        started = time.perf_counter_ns()
        self.events.append({"role": role, "event": "start", "ts_ns": started})
        time.sleep(self.delays_ms[role] / 1000.0)
        digest = sha256_text(system + "\x00" + user)
        if role == "follow_up":
            result = {
                "task": "follow_up",
                "needs_follow_up": True,
                "follow_up_question": "合成追问-" + digest[:8],
                "source": "free",
                "input_digest": digest,
            }
        elif role == "score":
            result = {
                "task": "score",
                "score": 7,
                "strengths": ["合成优点"],
                "weaknesses": ["合成不足"],
                "input_digest": digest,
            }
        else:  # pragma: no cover
            raise AssertionError(role)
        ended = time.perf_counter_ns()
        self.events.append({"role": role, "event": "end", "ts_ns": ended})
        self.calls.append({"role": role, "start_ns": started, "end_ns": ended, "result": result})
        return result


class ParallelAdapter:
    """A minimal self object for the verbatim upstream method."""

    def __init__(self, fake: FakeChat, method: Callable):
        self.chat_json = fake.chat_json
        self.chat_json_many = lambda calls: method(self, calls)


class SerialAdapter:
    """Serial comparator: same fake function, same input, original order."""

    def __init__(self, fake: FakeChat):
        self.chat_json = fake.chat_json
        self.chat_json_many = self._serial_many

    def _serial_many(self, calls: list[tuple[str, str]]) -> list[dict]:
        return [self.chat_json(system, user) for system, user in calls]


def _result_order(judge: Any, score: Any) -> list[str]:
    return [
        judge.get("task") if isinstance(judge, dict) else None,
        score.get("task") if isinstance(score, dict) else None,
    ]


def run_one(mode: str, calls: list[tuple[str, str]], context: dict, stage_code, prompt_meta: dict, chat_meta: dict, delay_ms: dict):
    fake = FakeChat(delay_ms, prompt_meta["role_by_system"])
    if mode == "parallel":
        llm = ParallelAdapter(fake, chat_meta["function"])
    elif mode == "serial":
        llm = SerialAdapter(fake)
    else:  # pragma: no cover
        raise ValueError(mode)
    self_obj = SimpleNamespace(
        llm=llm,
        _question_context=lambda *_args, **_kwargs: context["follow_ctx"],
        _score_context=lambda *_args, **_kwargs: context["score_ctx"],
    )
    state = SimpleNamespace(session_id=20261223)
    namespace = {
        "trace_node": lambda *_args, **_kwargs: nullcontext(),
        "state": state,
        "self": self_obj,
        "follow_ctx": context["follow_ctx"],
        "score_ctx": context["score_ctx"],
        "answer": context["answer"],
        "FOLLOW_UP_SYSTEM": prompt_meta["FOLLOW_UP_SYSTEM"],
        "SCORE_SYSTEM": prompt_meta["SCORE_SYSTEM"],
    }
    started = time.perf_counter_ns()
    exec(stage_code, namespace)
    ended = time.perf_counter_ns()
    judge, score = namespace.get("judge"), namespace.get("score")
    returned_order = _result_order(judge, score)
    completion_order = [call["role"] for call in sorted(fake.calls, key=lambda item: item["end_ns"])]
    call_records = [
        {
            "role": call["role"],
            "start_ns": call["start_ns"],
            "end_ns": call["end_ns"],
            "elapsed_ms": (call["end_ns"] - call["start_ns"]) / 1_000_000,
        }
        for call in sorted(fake.calls, key=lambda item: item["start_ns"])
    ]
    result_digest = sha256_text(json.dumps([judge, score], ensure_ascii=False, sort_keys=True))
    ok = bool(
        judge is not None
        and score is not None
        and len(fake.calls) == 2
        and returned_order == ["follow_up", "score"]
        and all(started <= call["start_ns"] <= call["end_ns"] <= ended for call in fake.calls)
    )
    return {
        "mode": mode,
        "stage_start_ns": started,
        "stage_end_ns": ended,
        "elapsed_ns": ended - started,
        "elapsed_ms": (ended - started) / 1_000_000,
        "call_count": len(fake.calls),
        "calls": call_records,
        "completion_order": completion_order,
        "returned_order": returned_order,
        "result_digest": result_digest,
        "ok": ok,
    }


def _percentile(values: list[float], q: float) -> float:
    return float(np.quantile(np.asarray(values, dtype=float), q, method="linear"))


def run_b1(output_dir: Path = DEFAULT_PROOF) -> dict:
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    inp = read_json(INPUTS / "b1_input.json")
    follow_prompt, score_prompt, prompt_info = load_prompts()
    parallel_method, client_meta = extract_chat_json_many()
    stage_code, runtime_meta = extract_follow_up_and_score_block()
    context = {"follow_ctx": inp["follow_ctx"], "score_ctx": inp["score_ctx"], "answer": inp["answer"]}
    calls = [
        (follow_prompt, inp["follow_ctx"] + "\n\n【候选人最新回答】\n" + inp["answer"]),
        (score_prompt, inp["score_ctx"]),
    ]
    prompt_meta = {
        "FOLLOW_UP_SYSTEM": follow_prompt,
        "SCORE_SYSTEM": score_prompt,
        "role_by_system": {follow_prompt: "follow_up", score_prompt: "score"},
    }
    chat_meta = {"function": parallel_method}

    measured_rows: list[dict] = []
    failure_rows: list[dict] = []
    schedule: list[dict] = []
    start_order = {}
    for load_index, load in enumerate(inp["loads"]):
        load_name = load["name"]
        delays = {k: float(v) for k, v in load["delays_ms"].items()}
        rng = random.Random(inp["seed"] + load_index)
        first = "serial" if rng.random() < 0.5 else "parallel"
        other = "parallel" if first == "serial" else "serial"
        start_order[load_name] = first
        total_pairs = inp["warmup_pairs"] + inp["measured_pairs"]
        for pair_index in range(total_pairs):
            warmup = pair_index < inp["warmup_pairs"]
            measured_index = pair_index - inp["warmup_pairs"]
            first_mode, second_mode = (first, other) if pair_index % 2 == 0 else (other, first)
            try:
                measurements = {}
                for mode in (first_mode, second_mode):
                    measurements[mode] = run_one(mode, calls, context, stage_code, prompt_meta, chat_meta, delays)
                serial = measurements["serial"]
                parallel = measurements["parallel"]
                valid_pair = bool(
                    serial["ok"]
                    and parallel["ok"]
                    and serial["result_digest"] == parallel["result_digest"]
                    and serial["returned_order"] == ["follow_up", "score"]
                    and parallel["returned_order"] == ["follow_up", "score"]
                    and serial["call_count"] == 2
                    and parallel["call_count"] == 2
                )
                row = {
                    "benchmark": "B1",
                    "load": load_name,
                    "delays_ms": delays,
                    "pair_index": measured_index + 1 if not warmup else None,
                    "position_in_schedule": pair_index + 1,
                    "warmup": warmup,
                    "first_mode": first_mode,
                    "second_mode": second_mode,
                    "serial": serial,
                    "parallel": parallel,
                    "valid_pair": valid_pair,
                    "results_equal": serial["result_digest"] == parallel["result_digest"],
                }
                if warmup:
                    continue
                measured_rows.append(row)
                if not valid_pair:
                    failure_rows.append({
                        "load": load_name, "pair_index": measured_index + 1,
                        "reason": "invalid_pair", "valid_pair": False,
                        "serial_ok": serial["ok"], "parallel_ok": parallel["ok"],
                        "serial_digest": serial["result_digest"], "parallel_digest": parallel["result_digest"],
                    })
            except Exception as exc:  # keep failed pairs visible; never silently drop one
                if not warmup:
                    failure_rows.append({
                        "load": load_name, "pair_index": measured_index + 1, "warmup": False,
                        "reason": "exception", "error_type": type(exc).__name__, "error": str(exc),
                    })
                    measured_rows.append({
                        "benchmark": "B1", "load": load_name, "delays_ms": delays,
                        "pair_index": measured_index + 1, "position_in_schedule": pair_index + 1,
                        "warmup": False, "first_mode": first_mode, "second_mode": second_mode,
                        "serial": None, "parallel": None, "valid_pair": False, "results_equal": False,
                        "error": type(exc).__name__,
                    })
        schedule.append({
            "load": load_name, "start_mode": first, "warmup_pairs": inp["warmup_pairs"],
            "measured_pairs": inp["measured_pairs"], "seed": inp["seed"] + load_index,
        })

    write_jsonl(output_dir / "b1_runs.jsonl", measured_rows)
    write_jsonl(output_dir / "b1_failures.jsonl", failure_rows)

    loads_summary = {}
    for load in inp["loads"]:
        name = load["name"]
        rows = [row for row in measured_rows if row["load"] == name and row["valid_pair"]]
        invalid = [row for row in measured_rows if row["load"] == name and not row["valid_pair"]]
        serial_ms = [row["serial"]["elapsed_ms"] for row in rows]
        parallel_ms = [row["parallel"]["elapsed_ms"] for row in rows]
        entry = {
            "valid_pairs": len(rows),
            "invalid_pairs": len(invalid),
            "serial_ms": None,
            "parallel_ms": None,
            "p50_reduction_fraction": None,
            "p50_reduction_percent": None,
        }
        if serial_ms and parallel_ms:
            s50, s95 = _percentile(serial_ms, 0.5), _percentile(serial_ms, 0.95)
            p50, p95 = _percentile(parallel_ms, 0.5), _percentile(parallel_ms, 0.95)
            red = (s50 - p50) / s50 if s50 else None
            entry["serial_ms"] = {"p50": round(s50, 6), "p95": round(s95, 6), "min": round(min(serial_ms), 6), "max": round(max(serial_ms), 6)}
            entry["parallel_ms"] = {"p50": round(p50, 6), "p95": round(p95, 6), "min": round(min(parallel_ms), 6), "max": round(max(parallel_ms), 6)}
            entry["p50_abs_reduction_ms"] = round(s50 - p50, 6)
            entry["p95_abs_reduction_ms"] = round(s95 - p95, 6)
            entry["p50_reduction_fraction"] = round(red, 6) if red is not None else None
            entry["p50_reduction_percent"] = round(red * 100, 4) if red is not None else None
            entry["all_pairs_results_equal"] = all(row["results_equal"] for row in rows)
            entry["all_call_counts_two"] = all(row["serial"]["call_count"] == 2 and row["parallel"]["call_count"] == 2 for row in rows)
        loads_summary[name] = entry

    summary = {
        "benchmark": "B1",
        "status": "ok" if not failure_rows and all(entry["valid_pairs"] == inp["measured_pairs"] for entry in loads_summary.values()) else "partial_or_failed",
        "scope": "local simulated I/O timing of the upstream follow_up_and_score + chat_json_many stage only",
        "not_claimed": ["real model latency", "end-to-end interview round latency", "personal improvement to upstream code"],
        "upstream_commit": UPSTREAM_COMMIT,
        "input_sha256": sha256_file(INPUTS / "b1_input.json"),
        "seed": inp["seed"],
        "warmup_pairs_per_load": inp["warmup_pairs"],
        "measured_pairs_per_load": inp["measured_pairs"],
        "start_mode_by_load": start_order,
        "order_rule": "first mode seeded per load; alternate order each pair; warmups excluded from stats",
        "valid_pair_definition": "both modes succeeded; 2 calls each; returned_order is [follow_up, score]; serial/parallel result_digest equal",
        "loads": loads_summary,
        "quantile_method": "numpy.quantile(method='linear') over all valid elapsed_ms values (R-7 interpolation)",
        "valid_pairs_total": sum(entry["valid_pairs"] for entry in loads_summary.values()),
        "invalid_pairs_total": sum(entry["invalid_pairs"] for entry in loads_summary.values()),
        "failure_rows": len(failure_rows),
        "metadata": {
            "prompts": prompt_info,
            "chat_json_many": {k: v for k, v in client_meta.items() if k != "function"},
            "follow_up_and_score_block": runtime_meta,
            "stage_code": "with trace_node('follow_up_and_score'): judge,score = self.llm.chat_json_many([...]) extracted verbatim",
            "substitutions": ["deterministic FakeChat sleep + dict result", "no-op trace_node", "synthetic state/contexts", "serial comparator uses same FakeChat synchronously"],
        },
    }
    write_json(output_dir / "b1_summary.json", summary)
    return summary


if __name__ == "__main__":  # direct module invocation for debugging
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default=str(DEFAULT_PROOF))
    args = parser.parse_args()
    result = run_b1(Path(args.output))
    print(json.dumps(result, ensure_ascii=False, indent=2))
