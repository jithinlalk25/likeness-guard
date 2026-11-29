# Image worker (Modal)

A stateless Python web endpoint. The engine sends it image URLs; it returns numbers about each image. It has no database access, no reference data and no storage.

For each image it fetches the bytes **into memory**, computes:

| Output | How |
|---|---|
| `sha256` | SHA-256 of the original bytes |
| `pdq`, `pdq_quality` | PDQ perceptual hash (64 hex chars, ThreatExchange bit order) on a copy resized to ≤ 512 px, plus PDQ's 0–100 quality score |
| `nsfw` | NudeNet 320n detector, mapped to `safe` / `suggestive` / `sexual` with a 0–1 score (mapping below) |
| `faces` | YuNet face detection (faces ≥ 32 px; the 6 largest are embedded) → 5-point ArcFace alignment to 112×112 → AuraFace 512-d embedding (L2-normalised), with `det_score` and `box_px` (longer box side in original pixels) |

and then drops the bytes. The engine compares embeddings with the reference faces in Postgres (pgvector); the worker never knows who it is looking for.

**It never:** writes an image to disk, keeps one after the item is done, logs a URL, id or result (logs are counts and timings only), sends an image anywhere, or fetches from private or internal addresses.

## API

All routes need `Authorization: Bearer $WORKER_TOKEN`; anything else gets `401`.

- `POST /verify` `{"items": [{"id": "...", "image_url": "https://..."}]}` (≤ 40 items) →
  `{"results": [{"id", "ok", "error", "sha256", "pdq", "pdq_quality", "width", "height", "nsfw": {"label", "score"}, "faces": [{"det_score", "box_px", "embedding": [512 floats]}]}], "cpu_s"}`
- `POST /embed` same request, or items `{"id", "image_b64": "<base64 of the raw bytes>"}` (setup-only fallback for hosts that rate-limit the worker; same 15 MB / 128 px limits, undecodable → `not_image`; `/verify` stays URL-only) → `{"results": [{"id", "ok", "error", "width", "height", "nsfw", "faces"}], "cpu_s"}`. Used by the setup script for reference photos; it should refuse any photo whose `nsfw.label` is not `safe`.
- `GET /health` → `{"ok": true, "models_loaded": false}` without loading models; `GET /health?load=1` loads them (warm-up before a demo).

One bad item never fails the batch: it comes back as `{"id", "ok": false, "error": "<code>"}`. Codes: `bad_url`, `dns_failed`, `blocked_address`, `http_<status>`, `not_image`, `too_large`, `too_small`, `too_many_redirects`, `timeout`, `fetch_failed`, `decode_failed`, `internal_<Exception>`.

Fetch rules (SSRF guard, since URLs come from untrusted search results): `http(s)` on ports 80/443 only, no credentials in the URL, redirects followed by hand (≤ 5 hops) and every hop re-checked; each hop's host must resolve only to globally routable addresses (IPv4-mapped IPv6 unwrapped first), and the connection goes to the checked IP with the original Host header and TLS name (so DNS rebinding can't swap the address); 10 s total per item, `Content-Type: image/*`, ≤ 15 MB (checked while streaming), short side ≥ 128 px. Up to 8 downloads at a time per request (4 per host, at most 12 images in RAM); on HTTP 429 one retry after `Retry-After` (up to 3 s for `/verify`, 6 s for `/embed`; longer waits fail at once as `http_429`, for the caller to retry later). User-Agent: a plain non-browser bot string; to identify the operator to sites such as Wikimedia, add `WORKER_USER_AGENT` (e.g. with a contact URL) to the `likeness-guard-worker` Modal Secret and redeploy; images go through the models one at a time.

### NSFW label mapping (NudeNet classes, max score over the image)

| Label | Rule |
|---|---|
| `sexual` | any of `FEMALE_GENITALIA_EXPOSED`, `MALE_GENITALIA_EXPOSED`, `ANUS_EXPOSED`, `FEMALE_BREAST_EXPOSED`, `BUTTOCKS_EXPOSED` ≥ 0.50 |
| `suggestive` | one of those at 0.30–0.50, or any of `FEMALE_GENITALIA_COVERED`, `ANUS_COVERED`, `BUTTOCKS_COVERED`, `FEMALE_BREAST_COVERED`, `BELLY_EXPOSED` ≥ 0.50 |
| `safe` | otherwise; `score` is the highest of those ten classes |

Faces, feet, armpits, covered belly and exposed male chest are ignored. Thresholds are starting values that err towards hiding text; they were checked only on ordinary photos (the project never opens explicit content to calibrate).

## Models (downloaded at image build time, pinned by SHA-256; the build fails on any mismatch)

| File | Source | Licence | SHA-256 |
|---|---|---|---|
| `face_detection_yunet_2023mar.onnx` | OpenCV Zoo @ `f12e127` | MIT | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` |
| `glintr100.onnx` (261 MB) | [fal/AuraFace-v1](https://huggingface.co/fal/AuraFace-v1) @ `af6d057` | Apache-2.0 | `a7933ea5330113b01c9b60351d8f4c33003f145d8470ac5f0e52ee2effe25c60` |
| `320n.onnx` | NudeNet 3.4.2 wheel on PyPI | treated as AGPL-3.0 | `c15d8273adad2d0a92f014cc69ab2d6c311a06777a55545f2c4eb46f51911f0f` |

AuraFace's `glintr100.onnx` is **not** InsightFace's non-commercial file of the same name; the hash pins the AuraFace one. No other file from the AuraFace repo is used.

## Files

- `pipeline.py`: the whole image pipeline (fetch, hash, NSFW, faces). Plain Python, runs without Modal.
- `server.py`: FastAPI routes and bearer auth.
- `app.py`: Modal image and settings (1 CPU, 2 GiB, scale to zero 2 s after each request, at most 2 containers, no volumes).
- `models.py`: model download and hash check.
- `test_local.py`: local check on public-domain photos from Wikimedia Commons.

## Run locally

```sh
cd worker
uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python -r requirements.txt
.venv/bin/python models.py .models          # ~275 MB, git-ignored
MODELS_DIR=.models .venv/bin/python test_local.py
```

## Deploy

One-time: `uvx --from modal==1.6.4 modal token new` (opens a browser), and set a spending limit on the workspace in the Modal dashboard (Settings → Usage and billing).

```sh
cd worker
# Modal Secret with the shared token (value read from the env file, never printed)
set -a; source /path/to/your.env; set +a   # your own env file
uvx --from modal==1.6.4 modal secret create likeness-guard-worker WORKER_TOKEN="$WORKER_TOKEN" --force
uvx --from modal==1.6.4 modal deploy app.py
```

The deploy prints the base URL (`https://<workspace>--likeness-guard-worker-web.modal.run`); set it as `WORKER_URL` for the Edge Functions.
