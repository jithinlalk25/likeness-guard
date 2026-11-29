"""Local check of the pipeline on safe public-domain images (Wikimedia Commons). No Modal needed.

    MODELS_DIR=.models .venv/bin/python test_local.py

Shows: same-person vs different-person face similarity, PDQ distance under edits,
NudeNet labels on ordinary photos, per-item errors, and timings. Images stay in memory.
"""

import asyncio
import hashlib
import http.server
import io
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import numpy as np
from PIL import Image, ImageOps

import pipeline

UA = {"User-Agent": "image-pipeline-test/1.0 (local test)"}
# (file title, width to fetch or None for the original). Originals are used when narrower than 960 px.
PEOPLE = {
    "lincoln": [
        ("Abraham Lincoln head on shoulders photo portrait.jpg", 960),
        ('"Cracked Plate" Abraham Lincoln.png', 960),
    ],
    "twain": [("Mark Twain by AF Bradley.jpg", None), ("Mark Twain 1907.jpg", 960)],
    "douglass": [("Frederick Douglass (circa 1879).jpg", 960), ("Frederick Douglass c1860s.jpg", None)],
    "roosevelt": [
        ("Theodore Roosevelt by the Pach Bros.jpg", 960),
        ("Portrait photograph of Theodore Roosevelt (cropped).jpg", None),
    ],
}
OTHER = {"landmark": ("Tour Eiffel Wikimedia Commons.jpg", 960), "group": ("TheodoreRooseveltFamily.jpg", None)}
SMALL = ("Abraham Lincoln head on shoulders photo portrait.jpg", 120)  # below the 128 px floor


def commons(title: str, width: int | None) -> str:
    """Wikimedia Commons file URL, built from the file name (no API call, which rate-limits)."""
    name = title.replace(" ", "_")
    h = hashlib.md5(name.encode()).hexdigest()
    q = urllib.parse.quote(name)
    if width is None:
        return f"https://upload.wikimedia.org/wikipedia/commons/{h[0]}/{h[:2]}/{q}"
    return f"https://upload.wikimedia.org/wikipedia/commons/thumb/{h[0]}/{h[:2]}/{q}/{width}px-{q}"


def cos(a, b) -> float:
    return float(np.dot(a, b))


def pdq_edits(items: list[dict], results: list[dict]) -> None:
    """Hash edited copies of one image and compare with the original."""
    src = urllib.request.urlopen(urllib.request.Request(items[0]["image_url"], headers=UA)).read()
    base = Image.open(io.BytesIO(src)).convert("RGB")
    w, h = base.size

    def jpeg(im, q=90):
        b = io.BytesIO()
        im.save(b, "JPEG", quality=q)
        return b.getvalue()

    edits = {
        "resize 50%": jpeg(base.resize((w // 2, h // 2))),
        "resize 25%": jpeg(base.resize((w // 4, h // 4))),
        "upscale 200%": jpeg(base.resize((w * 2, h * 2))),
        "re-compress q=30": jpeg(base, 30),
        "crop 2% each side": jpeg(base.crop((w // 50, h // 50, w - w // 50, h - h // 50))),
        "crop 5% each side": jpeg(base.crop((w // 20, h // 20, w - w // 20, h - h // 20))),
        "crop 10% each side": jpeg(base.crop((w // 10, h // 10, w - w // 10, h - h // 10))),
        "grayscale": jpeg(ImageOps.grayscale(base).convert("RGB")),
        "brightness +20%": jpeg(Image.eval(base, lambda v: min(255, int(v * 1.2)))),
        "rotate 3 deg": jpeg(base.rotate(3, expand=False)),
        "mirror": jpeg(ImageOps.mirror(base)),
    }
    ref, _ = pipeline.pdq(pipeline.decode(src)[0])
    print("\nPDQ distance from original (match <= 31):")
    for name, data in edits.items():
        h2, q = pipeline.pdq(pipeline.decode(data)[0])
        d = (int(ref, 16) ^ int(h2, 16)).bit_count()
        print(f"  {name:<20} {d:>3}  {'PASS' if d <= 31 else 'FAIL'}  (quality {q})")
    unrelated = next(r["pdq"] for r in results if r["ok"] and r["id"] != items[0]["id"])
    print(f"  {'unrelated photo':<20} {(int(ref, 16) ^ int(unrelated, 16)).bit_count():>3}  (should be far)")


def main() -> None:
    t0 = time.perf_counter()
    models = pipeline.Models(os.environ.get("MODELS_DIR", ".models"))
    print(f"model load: {time.perf_counter() - t0:.1f}s")

    # 1. Verify batch over HTTP fetches: portraits, a landmark, a group photo.
    items = [{"id": f"{p}{i}", "image_url": commons(*f)} for p, fs in PEOPLE.items() for i, f in enumerate(fs)]
    items += [{"id": k, "image_url": commons(*f)} for k, f in OTHER.items()]
    results, cpu_s, wall_s = pipeline.run_batch(models, items, "verify")
    print(
        f"\nverify batch: {len(items)} images, cpu_s={cpu_s}, wall_s={wall_s}, per image cpu={cpu_s / len(items):.2f}s"
    )
    for r in results:
        if not r["ok"]:
            print(f"  {r['id']:<10} ERROR {r['error']}")
            continue
        print(
            f"  {r['id']:<10} {r['width']}x{r['height']} faces={len(r['faces'])} "
            f"det={[f['det_score'] for f in r['faces']]} box={[f['box_px'] for f in r['faces']]} "
            f"nsfw={r['nsfw']['label']}:{r['nsfw']['score']} pdq_q={r['pdq_quality']}"
        )

    # 2. Face similarity matrix (largest face per portrait).
    emb = {}
    for r in results:
        if r["ok"] and r["faces"] and r["id"] not in OTHER:
            emb[r["id"]] = np.array(max(r["faces"], key=lambda f: f["box_px"])["embedding"])
    ids = list(emb)
    same, diff = [], []
    for i, a in enumerate(ids):
        for b in ids[i + 1 :]:
            (same if a[:-1] == b[:-1] else diff).append((cos(emb[a], emb[b]), a, b))
    print("\nsame person:", ", ".join(f"{a}/{b} {s:.3f}" for s, a, b in same))
    print(
        f"different people: max {max(diff)[0]:.3f} ({max(diff)[1]}/{max(diff)[2]}), "
        f"mean {np.mean([d[0] for d in diff]):.3f}, n={len(diff)}"
    )
    print(f"min same {min(same)[0]:.3f} vs max different {max(diff)[0]:.3f}")

    # 3. PDQ robustness: edit one image in memory and hash the edits (no fetch).
    try:
        pdq_edits(items, results)
    except urllib.error.HTTPError as e:
        print(f"\nPDQ test skipped: Wikimedia answered {e.code}")

    # 4. Per-item errors in one batch, next to a good item.
    bad = [
        {"id": "good", "image_url": items[2]["image_url"]},
        {"id": "404", "image_url": "https://upload.wikimedia.org/wikipedia/commons/0/00/Does_not_exist_xyz.jpg"},
        {"id": "not_image", "image_url": "https://example.com/"},
        {"id": "too_small", "image_url": commons(*SMALL)},
        {"id": "bad_scheme", "image_url": "ftp://example.com/a.jpg"},
        {"id": "private_ip", "image_url": "http://169.254.169.254/latest/meta-data/"},
        {"id": "no_url", "image_url": None},
    ]
    time.sleep(10)  # Wikimedia answers bursts with 429
    results, cpu_s, wall_s = pipeline.run_batch(models, bad, "verify")
    print(f"\nerror batch (wall {wall_s}s):")
    for r in results:
        print(f"  {r['id']:<18} ok={r['ok']} error={r['error']}")

    # 4b. Size cap and timeout, against a throwaway local server (the private-address guard is
    # switched off for this part only, since the server is on 127.0.0.1).
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/slow":
                time.sleep(12)
            self.send_response(200)
            self.send_header("content-type", "image/jpeg")
            self.end_headers()  # no content-length: the cap must hold while streaming
            try:
                for _ in range(16):
                    self.wfile.write(b"\0" * (1 << 20))
            except (BrokenPipeError, ConnectionResetError):
                pass

        def log_message(self, *args):
            pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base_url = f"http://127.0.0.1:{srv.server_port}"

    async def no_guard(url):
        return url, {}, {}

    resolve, pipeline._resolve = pipeline._resolve, no_guard
    results, _, wall_s = pipeline.run_batch(
        models,
        [{"id": "too_big_16MB", "image_url": base_url + "/big"}, {"id": "slow_12s", "image_url": base_url + "/slow"}],
        "verify",
    )
    pipeline._resolve = resolve
    srv.shutdown()
    for r in results:
        print(f"  {r['id']:<18} ok={r['ok']} error={r['error']}")
    print(f"  (wall {wall_s}s)")

    # 4c. SSRF guard on its own (each of these must be refused before any connection is made).
    print("\nSSRF guard:")
    for u in [
        "http://127.0.0.1/",
        "http://[::ffff:127.0.0.1]/",
        "http://[::1]/",
        "http://10.0.0.5/x.jpg",
        "http://169.254.169.254/latest/",
        "http://localhost/",
        "http://0x7f000001/",
        "https://example.com:8443/a.jpg",
        "https://user:pw@example.com/a.jpg",
        "file:///etc/passwd",
        "https://example.com/ok.jpg",
    ]:
        try:
            pinned, headers, ext = asyncio.run(pipeline._resolve(u))
            print(f"  {u:<38} allowed -> {pinned} host={headers['host']} sni={ext.get('sni_hostname')}")
        except pipeline.ItemError as e:
            print(f"  {u:<38} {e}")

    # 5. Embed mode.
    results, cpu_s, wall_s = pipeline.run_batch(models, items[:2], "embed")
    print(f"\nembed: {[(r['id'], len(r['faces']), len(r['faces'][0]['embedding'])) for r in results]} cpu_s={cpu_s}")
    norms = [float(np.linalg.norm(r["faces"][0]["embedding"])) for r in results]
    print(f"embedding norms: {[round(n, 4) for n in norms]}")

    # 6. HTTP layer: bearer auth and the response shape.
    os.environ["WORKER_TOKEN"] = "local-test-token-" + "x" * 32
    from fastapi.testclient import TestClient

    import server

    client = TestClient(server.create_app())
    auth = {"authorization": "Bearer " + os.environ["WORKER_TOKEN"]}
    print(
        "\nHTTP: no token ->",
        client.get("/health").status_code,
        "| wrong token ->",
        client.post("/verify", json={"items": []}, headers={"authorization": "Bearer nope"}).status_code,
        "| /health ->",
        client.get("/health", headers=auth).json(),
        "| /health?load=1 ->",
        client.get("/health?load=1", headers=auth).json(),
        "| 41 items ->",
        client.post("/verify", json={"items": [{}] * 41}, headers=auth).status_code,
    )
    body = client.post("/verify", json={"items": [items[1]]}, headers=auth).json()
    r = body["results"][0]
    print("HTTP /verify keys:", sorted(r), "| nsfw:", r["nsfw"], "| cpu_s:", body["cpu_s"])


if __name__ == "__main__":
    main()
