"""Optional recomputation after a human fills the blind B2 worksheet.

The real benchmark is unlabeled and this command is NOT run by `run_all.py`.
Only a later human-filled TSV (relevant=0/1 for every worksheet row) turns the
worksheet into actual Recall@5 / MRR@5 numbers.

Run from R/src, for example:
  python -m benchmarks.offerbuddy.score_b2_labels \
    --labels /path/to/b2_blind_worksheet.filled.tsv \
    --proof-dir /path/to/proof
"""
from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path
from typing import Iterable, Mapping

from .common import DEFAULT_PROOF, read_json, write_json
from .metrics import aggregate_label_metrics


def load_filled_labels(path: Path) -> dict[str, bool]:
    labels: dict[str, bool] = {}
    with Path(path).open(encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle, delimiter="\t")
        required = {"worksheet_id", "relevant"}
        if not reader.fieldnames or not required <= set(reader.fieldnames):
            raise ValueError(f"filled worksheet missing columns: {required}")
        blank = []
        bad = []
        for row in reader:
            value = (row.get("relevant") or "").strip()
            if value == "":
                blank.append(row.get("worksheet_id") or "?")
                continue
            if value not in {"0", "1"}:
                bad.append((row.get("worksheet_id"), value))
                continue
            labels[row["worksheet_id"]] = value == "1"
        if blank:
            raise ValueError(f"unfilled relevant cells ({len(blank)}): {blank[:10]}")
        if bad:
            raise ValueError(f"relevant must be 0 or 1; bad rows: {bad[:10]}")
    return labels


def compute_label_report(
    top5_rows: Iterable[Mapping],
    key_items: Iterable[Mapping],
    labels: Mapping[str, bool],
) -> dict:
    """Compute label-dependent metrics for every arm in top5_rows.

    list fields (failed/no-positive queries) are preserved; no missing arm is
    imputed and no query with a positive label is dropped on retrieval failure.
    """
    qid_by_worksheet = {row["worksheet_id"]: row["question_id"] for row in key_items}
    profile_by_worksheet = {row["worksheet_id"]: row["profile_id"] for row in key_items}
    unknown = sorted(set(labels) - set(qid_by_worksheet))
    if unknown:
        raise ValueError(f"labels reference unknown worksheet ids: {unknown[:10]}")
    missing = sorted(set(qid_by_worksheet) - set(labels))
    if missing:
        raise ValueError(f"labels missing for {len(missing)} worksheet rows: {missing[:10]}")

    relevant_by_profile: dict[str, set[str]] = {}
    for worksheet_id, is_relevant in labels.items():
        if is_relevant:
            profile_id = profile_by_worksheet[worksheet_id]
            relevant_by_profile.setdefault(profile_id, set()).add(qid_by_worksheet[worksheet_id])
    rows = list(top5_rows)
    arms = sorted({str(row["arm"]) for row in rows})
    profiles = sorted({str(row["profile_id"]) for row in rows})
    report = {"status": "ok", "label_source": "human_filled_blind_worksheet", "k": 5, "arms": {}}
    for arm in arms:
        ranked: dict[str, list[str]] = {profile: [] for profile in profiles}
        by_profile: dict[str, list[tuple[int, str]]] = {}
        for row in rows:
            if row["arm"] == arm:
                by_profile.setdefault(row["profile_id"], []).append((int(row["rank"]), row["canonical_question_id"]))
        for profile in profiles:
            ranked[profile] = [qid for _, qid in sorted(by_profile.get(profile, []))]
        relevant = {profile: relevant_by_profile.get(profile, set()) for profile in profiles}
        report["arms"][arm] = aggregate_label_metrics(ranked, relevant, k=5)
    return report


def score_worksheet(proof_dir: Path, labels_path: Path) -> dict:
    proof_dir = Path(proof_dir)
    labels = load_filled_labels(labels_path)
    key = read_json(proof_dir / "b2_worksheet_key.json")
    top_rows = []
    with (proof_dir / "b2_top5.jsonl").open(encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                top_rows.append(json.loads(line))
    return compute_label_report(top_rows, key["items"], labels)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Compute B2 metrics only after human labels are filled.")
    parser.add_argument("--labels", required=True, help="filled TSV copy with relevant=0/1 for every row")
    parser.add_argument("--proof-dir", default=str(DEFAULT_PROOF))
    parser.add_argument("--output", default=None)
    args = parser.parse_args(argv)
    report = score_worksheet(Path(args.proof_dir), Path(args.labels))
    if args.output:
        write_json(Path(args.output), report)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
