"""Shared helpers for the isolated OfferBuddy B-round benchmarks.

The module never reads real application settings, credentials, databases or
logs. Upstream files are loaded from the archived snapshot only.
"""
from __future__ import annotations

import hashlib
import json
import os
import platform
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

PACKAGE_DIR = Path(__file__).resolve().parent
SRC_ROOT = PACKAGE_DIR.parents[1]
REPO_ROOT = PACKAGE_DIR.parents[2]
BACKEND = SRC_ROOT / "backend"
SERVICES = BACKEND / "app" / "services"
PROMPTS = BACKEND / "app" / "prompts" / "interview.py"
SNAPSHOT = BACKEND / "graph" / "mgkg-45033-active-v1.zip"
INPUTS = PACKAGE_DIR / "inputs"
DEFAULT_PROOF = REPO_ROOT / "proof"

UPSTREAM_COMMIT = "dc679990ea399a6d7a28b9eb77efcd4c519dc17f"
UPSTREAM_MAIN = "472fbbdd6b50d9eb086ffe282f17b57d1bfaa76e"


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def sha256_text(value: str) -> str:
    return sha256_bytes(value.encode("utf-8"))


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_json(path: Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path: Path, value: Any) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def write_jsonl(path: Path, rows: Iterable[dict]) -> int:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    with path.open("w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
            count += 1
    return count


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def runtime_environment() -> dict:
    return {
        "python": sys.version,
        "python_executable": sys.executable,
        "platform": platform.platform(),
        "system": platform.system(),
        "release": platform.release(),
        "machine": platform.machine(),
        "cpu_count": os.cpu_count(),
        "perf_counter_ns_used": True,
        "captured_at": utc_now_iso(),
    }


def ensure_cwd_on_path() -> None:
    """Allow `python benchmarks/offerbuddy/...` from the archived src root."""
    candidate = str(SRC_ROOT)
    if candidate not in sys.path:
        sys.path.insert(0, candidate)


def module_sha(path: Path) -> str:
    return sha256_file(path)
