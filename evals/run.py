"""Likeness Guard evals: measures, never estimates. Writes eval_result rows (suite, metric, value, n, notes);
each run replaces that suite's previous rows. Anything not measured is written with value null and a
"not yet measured" note.

  python run.py --suite face   face-match precision/recall per band on held-out public photos
  python run.py --suite pdq    PDQ robustness to resize, re-compression, crop, mirror, rotation, overlay, brightness
  python run.py --suite live   items, routes, AI vs code, speed, still online and Claude cost from the live database
  python run.py --suite gate   agreement of gate() with hand labels (evals-data/gate_labels.csv)
  python run.py --suite all

Add --dry-run to print the rows instead (the session is read-only, so nothing is written). The live suite also
takes --fixed-group-at (the still-online group) and --worker-back (when the image worker came back).

Photos are public Wikimedia Commons files listed by collect_photos.py in EVALS_DATA (outside the repo).
They are fetched slowly into memory, sent to the worker's /embed as bytes, and dropped. Embeddings exist
only in memory during the run; the resumable progress file keeps scores and skip reasons only.
"""

import argparse
import base64
import csv
import hashlib
import io
import os
import re
import sys
import time
import urllib.parse
from collections import Counter
from datetime import datetime, timezone

import httpx
import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFont, ImageOps

from common import EVALS_DATA, Wikimedia, connect, load_json, log, save_json, write_results

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "worker"))
import pipeline  # noqa: E402  the worker's own decode + PDQ code, so hashes match production exactly

BANDS = ("certain", "confident", "uncertain", "weak")
MIN_DET_SCORE, MIN_FACE_PX = 0.8, 96  # "single clear face": same rule as scripts/setup_subject.ts
TRANSIENT = re.compile(r"^(http_429|http_5\d\d|timeout|fetch_failed|worker_.*)$")


# ---------------------------------------------------------------- worker


def shrink_jpeg(img: bytes, side: int, quality: int = 95) -> bytes:
    """Re-encodes a large photo at most `side` px long (in memory)."""
    with Image.open(io.BytesIO(img)) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        im.thumbnail((side, side), Image.Resampling.LANCZOS)
        return _jpeg(im, quality)


EMBED_BATCH = int(os.environ.get("EMBED_BATCH", 8))  # photos per /embed call: few calls, so the worker scales to zero


def embed_many(imgs: list[bytes]) -> list[dict]:
    """Images through the worker's /embed in one call (bytes inline); one result per image, in order.
    Photos over 4 MB are first shrunk to the worker's own working size (2048 px) to keep requests small."""
    items = [{"id": str(i), "image_b64": base64.b64encode(
        shrink_jpeg(img, pipeline.WORK_SIDE) if len(img) > 4 * 1024 * 1024 else img).decode()}
        for i, img in enumerate(imgs)]
    r = httpx.post(os.environ["WORKER_URL"].rstrip("/") + "/embed", timeout=600,
                   headers={"Authorization": f"Bearer {os.environ['WORKER_TOKEN']}"}, json={"items": items})
    if r.status_code != 200:
        return [{"ok": False, "error": f"worker_{r.status_code}"}] * len(imgs)
    by_id = {x["id"]: x for x in r.json()["results"]}
    return [by_id.get(str(i), {"ok": False, "error": "worker_missing"}) for i in range(len(imgs))]


def reject_reason(r: dict) -> str | None:
    if not r.get("ok"):
        return r.get("error") or "fetch_failed"
    if r["nsfw"]["label"] not in ("safe", "suggestive"):
        return "nsfw"
    faces = r.get("faces") or []
    if not faces:
        return "no_face"
    if len(faces) > 1:
        return "several_faces"
    if faces[0]["det_score"] < MIN_DET_SCORE:
        return "low_det_score"
    if faces[0]["box_px"] < MIN_FACE_PX:
        return "small_face"
    return None


# ---------------------------------------------------------------- face suite
#
# Positives are scored leave-one-out: every usable single-face photo of Subject A is embedded, including
# the ones stored as reference faces, and compared with the reference set minus that photo itself and any
# copy or crop of it (same Commons file stem, or PDQ distance <= 31). The stricter score also leaves out
# references from the same event (same capture date, or the same file name once digits are removed).
# Negatives are scored against the full reference set (that is match_face()).

# Skip reasons that depend only on the image, so they survive a change of the reference set.
IMAGE_SKIPS = {"nsfw", "no_face", "several_faces", "low_det_score", "small_face", "not_image", "too_large",
               "decode_failed", "too_small", "http_404"}


def file_stem(url: str) -> str:
    """Commons file name without thumbnail prefix, extension or "(cropped)": two crops of one photo collide."""
    name = urllib.parse.unquote(url.rsplit("/", 1)[1]).lower()
    name = re.sub(r"^\d+px-", "", name).rsplit(".", 1)[0]
    name = re.sub(r"\bcrop(ped)?\b", "", name)
    return re.sub(r"[^a-z0-9]", "", name)


def event_stem(url: str) -> str:
    """File stem without digits: "x at y 01" and "x at y 02" are one event."""
    return re.sub(r"[0-9]", "", file_stem(url))


def pdq_of(img: bytes) -> str | None:
    try:
        return pipeline.pdq(pipeline.decode(img)[0])[0]
    except pipeline.ItemError:  # the worker would reject it too (too small, undecodable)
        return None


def hamming(a: str, b: str) -> int:
    return bin(int(a, 16) ^ int(b, 16)).count("1")


def max_sim(conn, vec: str, exclude: list[str]) -> float | None:
    """Max cosine similarity to the reference faces, leaving out the given source URLs."""
    return conn.execute(
        """select max(1 - (embedding operator(extensions.<=>) %s::extensions.vector))::real
             from public.reference_face where not (source_url = any(%s::text[]))""", (vec, exclude)).fetchone()[0]


def score(conn, p: dict, label: str, img: bytes, embedding: list[float], refs: list[str], ref_pdq: dict,
          date_of: dict) -> dict:
    """Similarity of one embedded photo: negatives against every reference, positives leave-one-out."""
    vec = "[" + ",".join(map(str, embedding)) + "]"
    if label == "neg":
        sim = max_sim(conn, vec, [])
        return {"sim": sim, "sim_strict": sim}
    h = pdq_of(img)
    same = [u for u in refs if u == p["url"] or file_stem(u) == file_stem(p["url"])
            or (h and ref_pdq.get(u) and hamming(h, ref_pdq[u]) <= 31)]
    event = same + [u for u in refs if u not in same and (
        event_stem(u) == event_stem(p["url"]) or (p.get("date") and date_of.get(u) == p["date"]))]
    return {"sim": max_sim(conn, vec, same), "sim_strict": max_sim(conn, vec, event),
            "left_out": len(same), "left_out_strict": len(event)}


def face_suite(conn) -> list[tuple]:
    photos = load_json("face_photos.json", None)
    if not photos:
        raise SystemExit("run collect_photos.py first")
    refs = [r[0] for r in conn.execute("select source_url from public.reference_face order by source_url")]
    bands = conn.execute("select value from public.settings where key = 'face_bands'").fetchone()[0]
    ref_key = hashlib.sha256("\n".join(refs).encode()).hexdigest()[:16]
    progress = load_json("face_progress.json", {})
    if progress.get("refs") != ref_key or progress.get("method") != "loo":
        # reference set changed: rescore, but keep image-only skip reasons (no refetch needed for those)
        progress = {"refs": ref_key, "method": "loo", "ref_pdq": progress.get("ref_pdq", {}),
                    "photos": {u: r for u, r in progress.get("photos", {}).items() if r["status"] in IMAGE_SKIPS}}
    w = Wikimedia()

    # PDQ hashes of the reference photos, to recognise copies and crops of them.
    for url in refs:
        if not progress["ref_pdq"].get(url):
            img = w.photo(url)
            progress["ref_pdq"][url] = pdq_of(img) if isinstance(img, bytes) else None
            del img
            save_json("face_progress.json", progress)
    date_of = {p["url"]: p.get("date") for p in photos["positives"]}

    todo = [(p, "pos") for p in photos["positives"]] + [(p, "neg") for p in photos["negatives"]]
    todo = [(p, label) for p, label in todo
            if not (d := progress["photos"].get(p["url"])) or TRANSIENT.match(d["status"])]
    log(f"face: {len(todo)} photos to score")
    for start in range(0, len(todo), EMBED_BATCH):
        batch = todo[start:start + EMBED_BATCH]
        imgs = [w.photo(p["url"]) for p, _ in batch]  # in memory only
        fetched = [img for img in imgs if isinstance(img, bytes)]
        results = iter(embed_many(fetched) if fetched else [])
        for (p, label), img in zip(batch, imgs):
            rec = {"label": label, "person": p.get("person")}
            if isinstance(img, str):
                rec["status"] = img
            else:
                res = next(results)
                rec["status"] = reject_reason(res) or "ok"
                if rec["status"] == "ok":
                    rec |= score(conn, p, label, img, res["faces"][0]["embedding"], refs, progress["ref_pdq"], date_of)
            progress["photos"][p["url"]] = rec
            sim = f" {rec['sim']:.3f}/{rec['sim_strict']:.3f}" if rec.get("sim") is not None else ""
            log(f"face {label} {rec['status']}{sim}")
        del imgs, fetched, results
        save_json("face_progress.json", progress)

    return face_metrics(progress, photos, bands, len(refs))


def _band_rows(pos: np.ndarray, neg: np.ndarray, bands: dict, suffix: str, what: str) -> list[tuple]:
    rows = []
    for band in BANDS:
        t = float(bands[band])
        tp, fp = int((pos >= t).sum()), int((neg >= t).sum())
        flagged = tp + fp
        rows += [
            (f"precision_{band}{suffix}", tp / flagged if flagged else None, flagged,
             f"sim ≥ {t:.2f}{what}: {tp} of {flagged} flagged photos were Subject A"
             if flagged else f"not yet measured: no photo reached sim ≥ {t:.2f}"),
            (f"recall_{band}{suffix}", tp / len(pos) if len(pos) else None, len(pos),
             f"sim ≥ {t:.2f}{what}: {tp} of {len(pos)} photos of Subject A"),
        ]
        if not suffix:
            rows.append((f"false_positive_rate_{band}", fp / len(neg) if len(neg) else None, len(neg),
                         f"sim ≥ {t:.2f}: {fp} of {len(neg)} photos of other people"))
    return rows


def _dist_rows(arr: np.ndarray, name: str, who: str) -> list[tuple]:
    if not len(arr):
        return []
    stats = (("min", arr.min()), ("p10", np.percentile(arr, 10)), ("median", np.median(arr)),
             ("p90", np.percentile(arr, 90)), ("max", arr.max()))
    return [(f"sim_{name}_{s}", round(float(v), 4), len(arr), f"similarity, {who}") for s, v in stats]


def face_metrics(progress: dict, photos: dict, bands: dict, n_refs: int) -> list[tuple]:
    recs = [progress["photos"][p["url"]] for p in photos["positives"] + photos["negatives"]
            if p["url"] in progress["photos"]]
    ok = [r for r in recs if r["status"] == "ok" and r.get("sim") is not None]
    pos = np.array([r["sim"] for r in ok if r["label"] == "pos"])
    pos_strict = np.array([r["sim_strict"] for r in ok if r["label"] == "pos" and r["sim_strict"] is not None])
    neg = np.array([r["sim"] for r in ok if r["label"] == "neg"])
    people = len({r["person"] for r in ok if r["label"] == "neg"})
    skipped: dict[str, int] = {}
    for r in recs:
        if r["status"] != "ok":
            skipped[r["status"]] = skipped.get(r["status"], 0) + 1
    rows = [("photos_scored", len(pos) + len(neg), len(pos) + len(neg),
             f"Leave-one-out over {len(pos)} public photos of Subject A (each scored against the {n_refs} "
             f"reference faces minus itself and copies of it; photos from the same event can score higher than "
             f"truly independent photos) vs {len(neg)} photos of {people} other public figures (Indian actresses "
             f"of similar age). Single clear face only; not scored: "
             + (", ".join(f"{k} {v}" for k, v in sorted(skipped.items())) or "none"))]
    rows += _band_rows(pos, neg, bands, "", "")
    rows += _band_rows(pos_strict, neg, bands, "_strict", ", same-event references also left out")
    rows += _dist_rows(pos, "positive", "photos of Subject A (leave-one-out)")
    rows += _dist_rows(pos_strict, "positive_strict", "photos of Subject A, same-event references left out")
    rows += _dist_rows(neg, "negative", "photos of other people")
    if len(pos) and len(neg):
        t0 = float(neg.max())
        rows.append(("recall_at_zero_false_positives", float((pos > t0).mean()), len(pos),
                     f"threshold just above the highest other-person score ({t0:.3f}) in this sample"))
        if len(pos_strict):
            rows.append(("recall_at_zero_false_positives_strict", float((pos_strict > t0).mean()), len(pos_strict),
                         "same, with same-event references left out"))
    return rows


# ---------------------------------------------------------------- PDQ suite


def _jpeg(im: Image.Image, q: int = 90) -> bytes:
    buf = io.BytesIO()
    im.convert("RGB").save(buf, "JPEG", quality=q)
    return buf.getvalue()


def _crop(im: Image.Image, f: float) -> Image.Image:
    dx, dy = round(im.width * f), round(im.height * f)
    return im.crop((dx, dy, im.width - dx, im.height - dy))


def _overlay(im: Image.Image) -> Image.Image:
    im = im.convert("RGB")
    d = ImageDraw.Draw(im)
    size = max(12, im.height // 12)
    font = ImageFont.load_default(size=size)
    d.text((im.width // 20, im.height - 2 * size), "LIMITED OFFER - CLICK NOW", font=font, fill="white",
           stroke_width=max(1, size // 10), stroke_fill="black")
    return im


def _scale(im: Image.Image, f: float) -> Image.Image:
    return im.resize((round(im.width * f), round(im.height * f)), Image.Resampling.LANCZOS)


# Each transform simulates a re-upload of a 1024 px photo: the edited image is re-encoded as JPEG (q90 unless stated).
TRANSFORMS = {
    "resize50": lambda im: _jpeg(_scale(im, 0.5)),
    "resize25": lambda im: _jpeg(_scale(im, 0.25)),
    "jpeg30": lambda im: _jpeg(im, 30),
    "crop2": lambda im: _jpeg(_crop(im, 0.02)),  # 2% cut from every edge
    "crop5": lambda im: _jpeg(_crop(im, 0.05)),
    "mirror": lambda im: _jpeg(ImageOps.mirror(im)),
    "rotate3": lambda im: _jpeg(im.convert("RGB").rotate(3, resample=Image.Resampling.BICUBIC)),
    "text_overlay": lambda im: _jpeg(_overlay(im)),
    "brightness130": lambda im: _jpeg(ImageEnhance.Brightness(im.convert("RGB")).enhance(1.3)),
}


PDQ_BASE_SIDE = 1024


def pdq_suite(conn) -> list[tuple]:
    photos = load_json("pdq_photos.json", {}).get("photos")
    if not photos:
        raise SystemExit("run collect_photos.py first")
    min_q = int(conn.execute("select value->>'min_quality' from public.settings where key = 'pdq'").fetchone()[0])
    progress = load_json("pdq_progress.json", {})
    w = Wikimedia()
    for i, p in enumerate(photos):
        done = progress.get(p["url"])
        if done and not TRANSIENT.match(done["status"]):
            continue
        img = w.photo(p["url"])
        if isinstance(img, str):
            rec = {"status": img}
        else:
            img = shrink_jpeg(img, PDQ_BASE_SIDE)  # the "posted" photo every transform starts from
            # Photos of people are used only if the worker's NSFW model calls them safe; landmarks
            # (featured pictures of lighthouses and bridges) need no worker call.
            res = embed_many([img])[0] if p["kind"] == "portrait" else {"ok": True, "nsfw": {"label": "safe"}}
            rgb = pipeline.decode(img)[0] if res.get("ok") else None
            if not res.get("ok"):
                rec = {"status": res.get("error") or "worker_error"}
            elif res["nsfw"]["label"] != "safe":
                rec = {"status": f"nsfw_{res['nsfw']['label']}"}
            elif min(rgb.shape[:2]) * 0.25 < pipeline.MIN_SIDE:
                rec = {"status": "too_small_for_resize_25pct"}
            else:
                h, q = pipeline.pdq(rgb)
                rec = {"status": "ok" if q >= min_q else "low_quality", "kind": p["kind"], "pdq": h, "quality": q,
                       "dist": {}}
                with Image.open(io.BytesIO(img)) as im:
                    im = ImageOps.exif_transpose(im)
                    for name, fn in TRANSFORMS.items():
                        rec["dist"][name] = hamming(h, pdq_of(fn(im)))  # noqa: every transform stays >= 128 px
            del img
        progress[p["url"]] = rec
        save_json("pdq_progress.json", progress)
        log(f"pdq {i + 1}/{len(photos)} {rec['status']}")

    ok = [r for p in photos if (r := progress.get(p["url"])) and r["status"] == "ok"]
    kinds = {k: sum(r["kind"] == k for r in ok) for k in ("landmark", "portrait")}
    skipped = {}
    for p in photos:
        s = progress.get(p["url"], {}).get("status", "not_run")
        if s != "ok":
            skipped[s] = skipped.get(s, 0) + 1
    sample = (f"{len(ok)} public Wikimedia Commons photos ({kinds['landmark']} landmarks, {kinds['portrait']} "
              f"portraits), PDQ via the worker's own code (≤ 512 px), quality ≥ {min_q}")
    rows = [("photos_tested", len(ok), len(ok), sample + (". Not used: " + ", ".join(
        f"{k} {v}" for k, v in sorted(skipped.items())) if skipped else ""))]
    for name in TRANSFORMS:
        d = np.array([r["dist"][name] for r in ok])
        if not len(d):
            continue
        med = float(np.median(d))
        rows += [
            (f"match_rate_le31_{name}", float((d <= 31).mean()), len(d),
             f"share still matching (distance ≤ 31 bits); median distance {med:.0f}, max {d.max()}"),
            (f"match_rate_le10_{name}", float((d <= 10).mean()), len(d),
             "share near-identical (distance ≤ 10 bits)"),
        ]
    pairs = [hamming(a["pdq"], b["pdq"]) for i, a in enumerate(ok) for b in ok[i + 1:]]
    if pairs:
        rows.append(("false_match_rate_le31_different_photos", float(np.mean(np.array(pairs) <= 31)), len(pairs),
                     f"false matches between different photos (pairs); closest pair {min(pairs)} bits"))
    return rows


# ---------------------------------------------------------------- live suite


def q1(conn, sql: str, *args):
    return conn.execute(sql, args or None).fetchone()


# Test fixtures never count: synthetic QA rows (ids starting a0a0a0a0-) and reserved test domains.
REAL_ITEM = "(left(i.id::text, 9) <> 'a0a0a0a0-' and coalesce(i.domain, '') !~ '(\\.invalid|(^|\\.)example\\.(com|org|net)|^localhost|^[0-9.]+)$')"
# The Analyst prompt changed to v2 at this time; verdicts carry no version, so split notes by time.
ANALYST_V2_AT = "2026-11-23T12:30:00Z"
# "Items found", the one figure to quote everywhere: every item the Scout stored, from any source and at any stage
# (dropped included), without test fixtures or items added by hand (counted separately). Every automated-pipeline
# metric below uses this same set.
AUTO_ITEM = f"({REAL_ITEM} and i.source <> 'manual')"
REAL_CASE = "(left(c.id::text, 9) <> 'a0a0a0a0-')"
REAL_CALL = "(left(coalesce(l.item_id::text, ''), 9) <> 'a0a0a0a0-' and left(coalesce(l.case_id::text, ''), 9) <> 'a0a0a0a0-')"
# The gate's own decision (a later exception decision can change item.route): last gatekeeper route event,
# including re-gates under a newer gate version (scripts/regate.ts logs "regated" with data.to).
GATE_EVENT = """left join lateral (select case when action = 'regated' then data->>'to' else action end as route, at
                                     from public.event
                                    where item_id = i.id and agent = 'gatekeeper'
                                      and action in ('auto', 'review', 'ignore', 'minor_stop', 'regated')
                                    order by at desc limit 1) e on true"""
# The image worker last checked an image at 24 Nov 07:20 UTC, then stayed off until it came back (the first
# "verified" event after this time, or --worker-back). A case found before it came back and staged after it went
# down waited out the outage: it is reported on its own line and never counted in the speed figures.
WORKER_DOWN_AT = datetime(2026, 11, 24, 7, 21, tzinfo=timezone.utc)
# Still online is measured on a fixed group: the cases staged by this time (the Watcher re-checked all of them
# then) and their items gated by then. Cases staged later, such as the outage backlog, cannot dilute it.
FIXED_GROUP_AT = datetime(2026, 11, 28, 6, 17, tzinfo=timezone.utc)


def _utc(t: datetime | None) -> str:
    return t.astimezone(timezone.utc).strftime("%d %b %H:%M UTC") if t else "never"


def _iso_utc(s: str) -> datetime:
    """A time given on the command line, in ISO form; without a zone it is read as UTC."""
    t = datetime.fromisoformat(s)
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def _dur(s: float) -> str:
    """Seconds in words: "20.2 min" up to 3 h, then "95.1 h"."""
    return f"{s / 60:.1f} min" if s < 3 * 3600 else f"{s / 3600:.1f} h"


def _clock(hours: int) -> tuple[str, str, str]:
    """A route's response clock as a metric suffix, an adjective and a span: 2 -> ("2h", "2-hour", "2 h"),
    168 -> ("7d", "7-day", "7 days")."""
    if hours >= 72 and hours % 24 == 0:
        return f"{hours // 24}d", f"{hours // 24}-day", f"{hours // 24} days"
    return f"{hours}h", f"{hours}-hour", f"{hours} h"


def _spread(secs: np.ndarray) -> str:
    """ "median 20.2 min, slowest 108.0 min", or "took 120.6 min" for a single case."""
    if len(secs) == 1:
        return f"took {_dur(float(secs[0]))}"
    return f"median {_dur(float(np.median(secs)))}, slowest {_dur(float(secs.max()))}"


def live_suite(conn, fixed_group_at: datetime = FIXED_GROUP_AT, worker_back_at: datetime | None = None) -> list[tuple]:
    rows = []
    total, domains = q1(conn, f"select count(*), count(distinct i.domain) from public.item i where {AUTO_ITEM}")
    scans = q1(conn, "select count(*) from public.scan_run where mode in ('live', 'record')")[0]
    rows.append(("items_found", total, total, f"every item the Scout stored, from {domains} domains in {scans} scan "
                 "runs, at any stage (dropped included); test fixtures and items added by hand are left out"))
    for src, n in conn.execute(f"select source, count(*) from public.item i where {AUTO_ITEM} group by 1 order by 2 desc"):
        rows.append((f"items_found_{src}", n, total, f"share of all: {n / total:.1%}" if total else ""))

    by_hand = q1(conn, f"select count(*) from public.item i where {REAL_ITEM} and i.source = 'manual'")[0]
    rows.append(("items_added_by_hand", by_hand, by_hand, "added through Add URL; not in the other live metrics"))

    gated = conn.execute(f"""
        select coalesce(e.route, i.route) as route, count(*), count(*) filter (where e.at >= %s)
          from public.item i {GATE_EVENT}
         where i.gated_at is not null and {AUTO_ITEM}
         group by 1""", (ANALYST_V2_AT,)).fetchall()
    n_gated = sum(r[1] for r in gated)
    n_v2 = sum(r[2] for r in gated)
    rest = conn.execute(f"""select stage, count(*) from public.item i where i.gated_at is null and {AUTO_ITEM}
                            group by 1 order by 2 desc""").fetchall()
    rows.append(("items_gated", n_gated, n_gated, f"items that reached the Gatekeeper; {n_v2} of them last gated after "
                 f"the Analyst prompt v2 ({ANALYST_V2_AT}), the rest under v1. The other {total - n_gated} of the "
                 f"{total} items found, by stage: " + (", ".join(f"{s} {n}" for s, n in rest) or "none")))
    for route in ("auto", "review", "ignore", "minor_stop"):
        n = {r[0]: r[1] for r in gated}.get(route, 0)
        rows.append((f"{route}_share", n / n_gated if n_gated else None, n_gated,
                     f"{n} of {n_gated} gated items" if n_gated else "not yet measured: no gated items"))
    rows += _ai_vs_code_rows(conn)
    rows += _speed_rows(conn, worker_back_at)
    rows += _still_online_rows(conn, fixed_group_at)

    # Claude cost.
    tot, calls = q1(conn, f"select coalesce(sum(cost_usd), 0), count(*) from public.llm_call l where {REAL_CALL}")
    rows.append(("cost_total_usd", float(tot), calls, "all Claude calls so far (Analyst, Counsel, Investigator)"))
    an = q1(conn, f"""select coalesce(sum(l.cost_usd), 0) from public.llm_call l
                      join public.item i on i.id = l.item_id
                     where l.agent = 'analyst' and i.gated_at is not null and {AUTO_ITEM}""")[0]
    if n_gated:
        rows.append(("cost_per_item_usd", float(an) / n_gated, n_gated, "Analyst spend / gated items"))
    case_cost = conn.execute(f"""
        select c.id,
               coalesce((select sum(cost_usd) from public.llm_call where case_id = c.id), 0)
             + coalesce((select sum(l.cost_usd) from public.llm_call l join public.item i on i.id = l.item_id
                          where i.case_id = c.id), 0)
          from public.cases c where c.staged_at is not null and {REAL_CASE}""").fetchall()
    if case_cost:
        rows.append(("cost_per_case_usd", float(np.mean([float(c) for _, c in case_cost])),
                     len(case_cost), "Analyst calls on its items + Counsel and Investigator calls, per staged case"))
    dis = q1(conn, f"""select count(distinct e.item_id) from public.event e join public.item i on i.id = e.item_id
                        where e.action = 'llm_code_disagreement' and {AUTO_ITEM}""")[0]
    rows.append(("llm_code_disagreements", dis, n_gated,
                 "items where the AI said approve with high confidence but the rules chose review (the Gatekeeper's "
                 "own log; ai_approve_held_by_code_share is the full picture)"))
    return rows


def _ai_vs_code_rows(conn) -> list[tuple]:
    """What the Analyst recommended against what gate() did with it. "No face or hash evidence" is gate()'s own
    R5 test: no face match of confident or better and no PDQ match."""
    # A possible-minor stop clears llm_verdict and the image signals, so for those items the verdict comes from
    # the Analyst's last event, and they are left out of the face/hash count.
    approved, high, auto, review, ignore, minor, kept, kept_bare, kept_high, kept_high_bare = q1(conn, f"""
        with a as (
          select coalesce(e.route, i.route) as route, coalesce(i.llm_verdict, v.data) as verdict,
                 coalesce(i.face_band, 'none') not in ('certain', 'confident') and i.pdq_match_item_id is null as bare
            from public.item i {GATE_EVENT}
            left join lateral (select data from public.event
                                where i.llm_verdict is null and item_id = i.id and agent = 'analyst'
                                  and action in ('analysed', 'declined', 'skipped')
                                order by at desc limit 1) v on true
           where i.gated_at is not null and {AUTO_ITEM}),
        b as (select route, verdict->>'confidence' = 'high' as high, bare, route not in ('auto', 'minor_stop') as kept
                from a where verdict->>'recommendation' = 'approve')
        select count(*), count(*) filter (where high),
               count(*) filter (where route = 'auto'), count(*) filter (where route = 'review'),
               count(*) filter (where route = 'ignore'), count(*) filter (where route = 'minor_stop'),
               count(*) filter (where kept), count(*) filter (where kept and bare),
               count(*) filter (where kept and high), count(*) filter (where kept and high and bare)
          from b""")
    if not approved:
        return [("ai_approve_held_by_code_share", None, 0, "not yet measured: the Analyst approved no gated item")]
    held = approved - auto
    bare = (f" {kept_bare} of the {kept} sent to the exception queue or left alone had no face match of confident or better "
            f"and no PDQ match ({kept_high_bare} of the {kept_high} at high confidence)" if kept else "")
    return [("ai_approve_held_by_code_share", held / approved, approved,
             f"the Analyst (AI) recommended approve on {approved} gated items ({high} with high confidence); gate() "
             f"made {auto} automatic and held {held}: {review} to the exception queue, {ignore} left alone and {minor} "
             f"hard-stopped as a possible minor.{bare}")]


def _speed_rows(conn, worker_back_at: datetime | None) -> list[tuple]:
    """Detection to staged notice, per staged or removed case: first sighting of the item that opened the case ->
    staged_at. Cases resolved in the exception queue before staging, and cases that waited out the image-worker outage, each get
    their own line instead of entering the speed figures."""
    if worker_back_at is None:
        worker_back_at = q1(conn, """select min(at) from public.event
                                      where agent = 'verifier' and action = 'verified' and at > %s
                                        and (data->>'test') is distinct from 'true'""",
                            WORKER_DOWN_AT)[0]
    cases = conn.execute(f"""
        select c.category, c.staged_at,
               extract(epoch from c.staged_at - coalesce(c.first_detected_at, min(i.first_seen_at)))::float8,
               coalesce(c.first_detected_at, min(i.first_seen_at)) < coalesce(%s::timestamptz, 'infinity')
                 and c.staged_at >= %s,
               (select max(r.decided_at) from public.review_task r
                 where r.decision is not null and r.decided_at <= c.staged_at
                   and (r.case_id = c.id or r.item_id in (select id from public.item where case_id = c.id))),
               (select min(d.due_hours) from public.draft d where d.case_id = c.id and not d.superseded)
          from public.cases c join public.item i on i.case_id = c.id
         where c.stage in ('staged', 'removed') and c.staged_at is not null and {REAL_CASE} and {AUTO_ITEM}
         group by c.id""", (worker_back_at, WORKER_DOWN_AT)).fetchall()
    human = [(secs, (staged - decided).total_seconds()) for _, staged, secs, _, decided, _ in cases if decided]
    backlog = [secs for _, _, secs, waited, decided, _ in cases if waited and not decided]
    auto = [(cat, staged, secs, hours) for cat, staged, secs, waited, decided, hours in cases
            if not (waited or decided)]

    rows = []
    if auto:
        a = np.array([s for _, _, s, _ in auto])
        first, last = min(t for _, t, _, _ in auto), max(t for _, t, _, _ in auto)
        when = f"{_utc(first)} to {_utc(last)}" if _utc(first) != _utc(last) else _utc(first)
        rows += [
            ("time_to_staged_median_s", float(np.median(a)), len(a),
             f"{np.median(a) / 60:.1f} min from first detection to a staged, checked notice, over {len(a)} "
             f"{'case' if len(a) == 1 else 'cases'} straight through ({when}); cases cleared through the exception queue "
             "and outage-backlog cases are reported apart"),
            ("time_to_staged_p90_s", float(np.percentile(a, 90)), len(a), f"{np.percentile(a, 90) / 60:.1f} min"),
        ]
        # Each case against its tightest route clock (the shortest due_hours among its current drafts).
        for hours in sorted({h for *_, h in auto if h}):
            group = [(cat, s) for cat, _, s, h in auto if h == hours]
            secs = np.array([s for _, s in group])
            k = int((secs <= hours * 3600).sum())
            suffix, adj, span = _clock(hours)
            cats = ", ".join(f"{(c or 'unknown').replace('_', ' ')} {n}"
                             for c, n in Counter(c for c, _ in group).most_common())
            rows.append((f"staged_within_{suffix}_share", k / len(secs), len(secs),
                         f"{k} of {len(secs)} {'case' if len(secs) == 1 else 'cases'} on a {adj} route ({cats}) staged "
                         f"within {span} of first detection; {_spread(secs)}. The platform's clock starts when it "
                         "receives the notice, so this is a speed benchmark"))
        no_clock = sum(1 for *_, h in auto if not h)
        if no_clock:
            rows.append(("staged_no_clock_cases", no_clock, len(a), "cases whose routes have no response clock"))
    else:
        rows.append(("time_to_staged_median_s", None, 0, "not yet measured: no case went straight through yet"))

    b = np.array(backlog)
    waiting = q1(conn, f"""select count(*) from public.item i
                            where i.stage in ('new', 'verify', 'analyze', 'gate', 'cluster') and {AUTO_ITEM}
                              and i.first_seen_at < coalesce(%s::timestamptz, 'infinity')""", worker_back_at)[0]
    back = f"came back ({_utc(worker_back_at)})" if worker_back_at else "came back (it is still off)"
    rows.append(("backlog_cases_staged", len(b), len(b),
                 f"cases found before the image worker {back} and staged after it went down ({_utc(WORKER_DOWN_AT)}): "
                 "they waited out the outage, so they are kept out of the speed figures"
                 + (f"; detection to staged {_spread(b)}" if len(b) else "")
                 + f". {waiting} items found before then are still in the pipeline"))

    h = np.array(human).reshape(-1, 2)
    # Confirming a case stages it in the same step, so decision to staged is only worth showing for item decisions.
    after = f"; decision to staged {_spread(h[:, 1])}" if len(h) and h[:, 1].max() >= 60 else ""
    rows.append(("exception_cleared_cases_staged", len(h), len(h),
                 "cases staged only after an exception-queue decision, so they waited in that queue"
                 + (f": detection to staged {_spread(h[:, 0])}{after}" if len(h) else "")))
    return rows


def _still_online_rows(conn, group_at: datetime) -> list[tuple]:
    """Watcher status of a fixed group: items gated by `group_at` in cases staged by then (stage staged or removed,
    the cases the Watcher checks). Age is first detection -> first seen down, or -> the last check while online."""
    items = conn.execute(f"""
        select c.id, i.live_state, i.last_checked_at,
               extract(epoch from coalesce(i.down_since, i.last_checked_at) - i.first_seen_at)::float8
          from public.item i join public.cases c on c.id = i.case_id
         where c.stage in ('staged', 'removed') and c.staged_at <= %s and i.gated_at <= %s
           and {REAL_CASE} and {AUTO_ITEM}""", (group_at, group_at)).fetchall()
    n = len(items)
    if not n:
        return [("still_online_share", None, 0, f"not yet measured: no case staged by {_utc(group_at)}")]
    count = Counter(state for _, state, _, _ in items)
    age = {s: np.array([a for _, state, _, a in items if state == s and a is not None]) for s in ("live", "down")}
    k = len({c for c, *_ in items})
    group = f"the {k} {'case' if k == 1 else 'cases'} staged by {_utc(group_at)}"
    last = max((t for _, _, t, _ in items if t), default=None)
    unchecked = f"; {count['unknown']} not checked yet" if count["unknown"] else ""
    live_age = (f", a median {np.median(age['live']) / 3600:.1f} h ({np.median(age['live']) / 86400:.1f} days) after "
                "first detection" if len(age["live"]) else "")
    rows = [
        ("still_online_share", count["live"] / n, n,
         f"{count['live']} of {n} items in {group} were online at the Watcher's last check ({_utc(last)}){live_age}; "
         f"no notice was filed. The Watcher checks that the page is still up{unchecked}"),
        ("taken_down_share", count["down"] / n, n,
         f"{count['down']} of {n} items in {group} were found down{unchecked}"),
    ]
    if len(age["down"]):
        rows.append(("time_online_before_down_median_s", float(np.median(age["down"])), len(age["down"]),
                     f"first detection to first seen down: {np.median(age['down']) / 3600:.1f} h (median)"))
    if len(age["live"]):
        spread = (f" (range {age['live'].min() / 3600:.1f} to {age['live'].max() / 3600:.1f} h)"
                  if len(age["live"]) > 1 else "")
        rows.append(("still_online_age_median_s", float(np.median(age["live"])), len(age["live"]),
                     f"online at the last check a median {np.median(age['live']) / 3600:.1f} h after first detection"
                     + spread))
    return rows


# ---------------------------------------------------------------- gate suite


def gate_suite(conn) -> list[tuple]:
    path = EVALS_DATA / "gate_labels.csv"
    rows = list(csv.DictReader(path.open())) if path.exists() else []
    labelled = [r for r in rows if r.get("label", "").strip() in ("auto", "review", "ignore")]
    if not labelled:
        return [("agreement", None, 0,
                 f"not yet measured: {len(rows)} items exported for hand labelling, 0 labelled")]
    agree = [r["label"].strip() == r["gate_route"] for r in labelled]
    out = [("agreement", float(np.mean(agree)), len(labelled),
            f"gate() route vs Jithin's hand label, {len(labelled)} real items")]
    for cls in ("auto", "review", "ignore"):
        sub = [r for r in labelled if r["label"].strip() == cls]
        if sub:
            hit = sum(r["gate_route"] == cls for r in sub)
            out.append((f"agreement_{cls}", hit / len(sub), len(sub),
                        f"items labelled {cls}: gate() chose {cls} for {hit} of {len(sub)}"))
    unsafe = sum(r["gate_route"] == "auto" and r["label"].strip() != "auto" for r in labelled)
    out.append(("unsafe_auto", unsafe, len(labelled), "items gate() sent to auto that the label says should not be"))
    return out


SUITES = {"face": face_suite, "pdq": pdq_suite, "live": live_suite, "gate": gate_suite}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--suite", choices=[*SUITES, "all"], required=True)
    ap.add_argument("--dry-run", action="store_true", help="print the rows instead of writing them (read-only session)")
    ap.add_argument("--fixed-group-at", type=_iso_utc, default=FIXED_GROUP_AT, metavar="ISO",
                    help=f"live: still-online group = cases staged by this time (default {FIXED_GROUP_AT.isoformat()})")
    ap.add_argument("--worker-back", type=_iso_utc, default=None, metavar="ISO",
                    help="live: when the image worker came back (default: its first check after the outage)")
    args = ap.parse_args()
    suites = {**SUITES, "live": lambda conn: live_suite(conn, args.fixed_group_at, args.worker_back)}
    with connect() as conn:
        if args.dry_run:
            conn.execute("set default_transaction_read_only = on")
        for name in SUITES if args.suite == "all" else [args.suite]:
            rows = suites[name](conn)
            if args.dry_run:
                for r in rows:
                    print(name, *r, sep=" | ")
            else:
                write_results(conn, name, rows)


if __name__ == "__main__":
    main()
