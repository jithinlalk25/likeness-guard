"""Shared helpers for the eval scripts: database, Wikimedia access (slow, polite, in memory), redaction.

Nothing here writes an image to disk. Private inputs and outputs (photo URL lists, labels, per-photo
scores) live in EVALS_DATA, outside the repo.
"""

import json
import os
import pathlib
import re
import sys
import time

import httpx
import psycopg

ROOT = pathlib.Path(__file__).resolve().parents[2]  # project folder that holds app/
EVALS_DATA = pathlib.Path(os.environ.get("EVALS_DATA", ROOT / "evals-data"))
UA = "LikenessGuard-evals/0.1 (research prototype; non-commercial)"
PHOTO_PAUSE_S = float(os.environ.get("PHOTO_PAUSE_S", 12))  # Wikimedia throttles bursts
MAX_BYTES = 15 * 1024 * 1024


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- database


def connect() -> psycopg.Connection:
    """SUPABASE_DB_URL if set, else the linked pooler URL + SUPABASE_DB_PASSWORD (as tools/psql.sh does)."""
    url = os.environ.get("SUPABASE_DB_URL")
    if url:
        return psycopg.connect(url, prepare_threshold=None, autocommit=True)
    pooler = (ROOT / "app" / "supabase" / ".temp" / "pooler-url").read_text().strip()
    return psycopg.connect(pooler, password=os.environ["SUPABASE_DB_PASSWORD"], prepare_threshold=None,
                           autocommit=True)


def write_results(conn: psycopg.Connection, suite: str, rows: list[tuple[str, float | None, int | None, str]]):
    """Replaces every row of `suite` with `rows` (metric, value, n, notes) in one transaction."""
    with conn.transaction():
        conn.execute("delete from public.eval_result where suite = %s", (suite,))
        for metric, value, n, notes in rows:
            conn.execute(
                "insert into public.eval_result (suite, metric, value, n, notes) values (%s, %s, %s, %s, %s)",
                (suite, metric, value, n, notes),
            )
    log(f"{suite}: wrote {len(rows)} rows")


# ---------------------------------------------------------------- Wikimedia


class Wikimedia:
    """Wikidata/Commons API calls (1.5 s apart) and photo downloads into memory (PHOTO_PAUSE_S apart),
    with Retry-After honoured on 429/5xx."""

    def __init__(self):
        self.client = httpx.Client(headers={"User-Agent": UA}, timeout=30, follow_redirects=True)
        self.last_photo = 0.0

    def _get(self, url: str, params: dict | None = None, pause: float = 1.5) -> httpx.Response:
        for attempt in range(6):
            r = self.client.get(url, params=params)
            if r.status_code in (429, 500, 502, 503, 504) and attempt < 5:
                wait = max(30 * (attempt + 1), _retry_after(r))
                log(f"  http {r.status_code}, waiting {wait}s")
                time.sleep(wait)
                continue
            time.sleep(pause)
            return r
        return r

    def api(self, url: str, params: dict) -> dict:
        r = self._get(url, {**params, "format": "json"})
        r.raise_for_status()
        return r.json()

    def sparql(self, query: str) -> list[dict]:
        r = self._get("https://query.wikidata.org/sparql", {"query": query, "format": "json"}, pause=2)
        r.raise_for_status()
        return r.json()["results"]["bindings"]

    def photo(self, url: str) -> bytes | str:
        """Image bytes (kept in memory only) or an error code. For a Commons thumbnail URL the original
        file is tried first: originals are usually cached, while thumbnail renders are rate-limited hard."""
        original = re.sub(r"/thumb(/[0-9a-f]/[0-9a-f]{2}/[^/]+)/[^/]+$", r"\1", url)
        got = self._photo(original) if original != url else "too_large"
        return self._photo(url) if got == "too_large" else got

    def _photo(self, url: str, retried: bool = False) -> bytes | str:
        wait = self.last_photo + PHOTO_PAUSE_S - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        self.last_photo = time.monotonic()
        try:
            with self.client.stream("GET", url) as r:
                if r.status_code == 429 and not retried:
                    wait = max(30, _retry_after(r))  # capped at 600 s
                    log(f"  http 429, waiting {wait}s")
                    time.sleep(wait)
                    return self._photo(url, retried=True)
                if r.status_code != 200:
                    return f"http_{r.status_code}"  # transient codes are retried on the next run
                if not r.headers.get("content-type", "").startswith("image/"):
                    return "not_image"
                if int(r.headers.get("content-length") or 0) > MAX_BYTES:
                    return "too_large"
                buf = bytearray()
                for chunk in r.iter_bytes():
                    buf += chunk
                    if len(buf) > MAX_BYTES:
                        return "too_large"
                return bytes(buf)
        except httpx.HTTPError:
            return "fetch_failed"


def _retry_after(r: httpx.Response) -> int:
    try:
        return min(int(r.headers.get("retry-after", 0)), 600)
    except ValueError:
        return 0


# ---------------------------------------------------------------- redaction


def _variants() -> list[str]:
    raw = os.environ.get("SUBJECT_NAME_VARIANTS", "").strip().strip("'")
    out = set()
    for v in json.loads(raw) if raw else []:
        if v.strip():
            out.add(v)
            parts = v.split()
            if len(parts) > 1:  # joined / dotted / dashed forms, as in handles and URLs
                out.update(sep.join(parts) for sep in ("", ".", "_", "-", "+", "%20"))
    return sorted(out, key=len, reverse=True)


_NAME_RE = None


def redact(s: str | None) -> str | None:
    """Replaces every Subject A name variant (from SUBJECT_NAME_VARIANTS) with "Subject A"."""
    global _NAME_RE
    if s is None:
        return None
    if _NAME_RE is None:
        vs = _variants()
        if not vs:
            raise SystemExit("SUBJECT_NAME_VARIANTS is not set; refusing to export unredacted text")
        _NAME_RE = re.compile("|".join(re.escape(v) for v in vs), re.IGNORECASE)
    return _NAME_RE.sub("Subject A", s)


def load_json(name: str, default):
    p = EVALS_DATA / name
    return json.loads(p.read_text()) if p.exists() else default


def save_json(name: str, data):
    EVALS_DATA.mkdir(parents=True, exist_ok=True)
    p = EVALS_DATA / name
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n")
    tmp.replace(p)
