"""Validate frozen B-round inputs before any measurement."""
from __future__ import annotations

import argparse
import json
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

from .common import INPUTS, SNAPSHOT, read_json, sha256_file, write_json


def validate() -> dict:
    sums = {}
    for line in (INPUTS / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
        digest, name = line.split()
        sums[name] = digest
    actual = {name: sha256_file(INPUTS / name) for name in sums}
    if sums != actual:
        raise AssertionError(f"input SHA256SUMS mismatch: {sums} vs {actual}")
    b1 = read_json(INPUTS / "b1_input.json")
    b2 = read_json(INPUTS / "b2_profiles.json")
    b3 = read_json(INPUTS / "b3_sessions.json")

    assert len(b1["loads"]) == 2 and b1["measured_pairs"] == 30 and b1["warmup_pairs"] == 3
    assert {x["name"] for x in b1["loads"]} == {"60_60", "30_90"}

    profiles = b2["profiles"]
    assert len(profiles) == 12
    scenes = Counter(p["business_scene"] for p in profiles)
    assert len(scenes) >= 4 and all(v == 3 for v in scenes.values())
    pairs = defaultdict(list)
    for p in profiles:
        pairs[p["pair_id"]].append(p)
    assert len(pairs) == 6 and all(len(v) == 2 for v in pairs.values())
    for pair in pairs.values():
        assert pair[0]["seed"] == pair[1]["seed"]
        assert pair[0]["concept_ids"] == pair[1]["concept_ids"]
        assert pair[0]["scene_ids"] != pair[1]["scene_ids"]
    assert b2["K"] == 5 and b2["label_status"] == "unlabeled_no_human_annotation"
    assert all(p.get("relevance_standard") for p in profiles)

    with zipfile.ZipFile(SNAPSHOT) as z:
        node_types = {json.loads(line)["id"]: json.loads(line).get("node_type")
                      for line in z.read("nodes.jsonl").decode("utf-8").splitlines() if line.strip()}
    for p in profiles:
        for sid in p["scene_ids"]:
            assert node_types.get(sid) == "Scene", (p["id"], sid)
        for cid in p["concept_ids"]:
            assert node_types.get(cid) == "Concept", (p["id"], cid)

    assert [s["order"] for s in b3["sessions"]] == list(range(1, len(b3["sessions"]) + 1))
    opportunities = [o for s in b3["sessions"] for o in s.get("opportunities", [])]
    assert len(opportunities) >= 20 and len(opportunities) == 26
    assert len({o["id"] for o in opportunities}) == len(opportunities)
    allowed_actions = {"new", "none", "adopt_history", "repeat_history"}
    assert all(o["action"] in allowed_actions for o in opportunities)
    assert Counter(o["action"] for o in opportunities) == {"new": 7, "none": 6, "adopt_history": 12, "repeat_history": 1}
    ingest_slots = [x["slot"] for s in b3["sessions"] for x in s.get("history_ingest", [])]
    assert len(ingest_slots) == len(set(ingest_slots)) == 13
    for s in b3["sessions"]:
        for o in s.get("opportunities", []):
            if o["action"] in {"adopt_history", "repeat_history"}:
                assert o.get("slot") in ingest_slots
    for ctx in b3["contexts"].values():
        for sid in ctx["scene_anchor_ids"]:
            assert node_types.get(sid) == "Scene"
        for cid in ctx["concept_anchor_ids"]:
            assert node_types.get(cid) == "Concept"
    return {
        "status": "ok", "input_sha256": actual, "b1_loads": [x["name"] for x in b1["loads"]],
        "b2_profiles": len(profiles), "b2_business_scenes": dict(scenes), "b2_pairs": len(pairs),
        "b3_sessions": len(b3["sessions"]), "b3_opportunities": len(opportunities),
        "b3_actions": dict(Counter(o["action"] for o in opportunities)),
        "b3_slots": len(ingest_slots),
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=None)
    args = parser.parse_args()
    report = validate()
    if args.out:
        write_json(Path(args.out), report)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
