"""In-memory image pipeline: fetch -> SHA-256, PDQ, NSFW label, faces + AuraFace embeddings -> discard.

Pure Python, no Modal. Images live only in RAM for the duration of one item: nothing is
written to disk and nothing about a request (URLs, bytes, results) is logged.
"""

import asyncio
import base64
import binascii
import hashlib
import io
import ipaddress
import os
import socket
import threading
import time
from urllib.parse import urljoin, urlsplit, urlunsplit

import cv2
import httpx
import numpy as np
import onnxruntime as ort
import pdqhash
from PIL import Image, ImageOps

FETCH_TIMEOUT_S = 10
MAX_BYTES = 15 * 1024 * 1024
MAX_REDIRECTS = 5
FETCH_CONCURRENCY = 8  # downloads in flight per request
MAX_BUFFERS = 12  # images held in RAM per request (downloaded, waiting for or in the models)
PER_HOST = 4  # downloads in flight per host
RETRY_AFTER_MAX_S = {"verify": 3, "embed": 6}  # longest 429 wait worth retrying, per endpoint
MIN_SIDE = 128  # same floor as StopNCII
WORK_SIDE = 2048  # decoded images are shrunk to this long side before any model runs
PDQ_SIDE = 512  # StopNCII resizes to at most 512 px before hashing
DET_SIDE = 640  # YuNet input long side
DET_MIN_SCORE = 0.7
MIN_FACE_PX = 32  # smaller faces match poorly and cost as much to embed
MAX_FACES = 6  # largest faces embedded per image (each is a ResNet-100 pass); 6 still blocks the "no other faces" rule
# Plain, honest bot UA. Set WORKER_USER_AGENT (e.g. with a contact URL) to identify the operator.
USER_AGENT = os.environ.get("WORKER_USER_AGENT") or "image-verifier/1.1 (non-commercial research bot; python-httpx)"
Image.MAX_IMAGE_PIXELS = 80_000_000  # decompression-bomb guard

# ArcFace 5-point template for a 112x112 crop: right eye, left eye, nose, right and left mouth
# corners (as seen in the image, left to right). YuNet returns landmarks in the same order.
ARCFACE_DST = np.array(
    [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]],
    dtype=np.float32,
)

# NudeNet 3.4 classes (output rows 4..21), and how they map to our three labels.
NUDENET_CLASSES = [
    "FEMALE_GENITALIA_COVERED",
    "FACE_FEMALE",
    "BUTTOCKS_EXPOSED",
    "FEMALE_BREAST_EXPOSED",
    "FEMALE_GENITALIA_EXPOSED",
    "MALE_BREAST_EXPOSED",
    "ANUS_EXPOSED",
    "FEET_EXPOSED",
    "BELLY_COVERED",
    "FEET_COVERED",
    "ARMPITS_COVERED",
    "ARMPITS_EXPOSED",
    "FACE_MALE",
    "BELLY_EXPOSED",
    "MALE_GENITALIA_EXPOSED",
    "ANUS_COVERED",
    "FEMALE_BREAST_COVERED",
    "BUTTOCKS_COVERED",
]
SEXUAL = {
    "FEMALE_GENITALIA_EXPOSED",
    "MALE_GENITALIA_EXPOSED",
    "ANUS_EXPOSED",
    "FEMALE_BREAST_EXPOSED",
    "BUTTOCKS_EXPOSED",
}
SUGGESTIVE = {"FEMALE_GENITALIA_COVERED", "ANUS_COVERED", "BUTTOCKS_COVERED", "FEMALE_BREAST_COVERED", "BELLY_EXPOSED"}
SEXUAL_MIN = 0.50  # any SEXUAL class at or above this -> "sexual"
SUGGESTIVE_MIN = 0.50  # any SUGGESTIVE class at or above this -> "suggestive"
WEAK_SEXUAL_MIN = 0.30  # a SEXUAL class in [0.30, 0.50) -> "suggestive" (err towards hiding)


class ItemError(Exception):
    """A per-item failure; its message is a short error code returned to the caller."""


class RateLimited(Exception):
    """HTTP 429; carries the Retry-After header, if any."""

    def seconds(self, max_wait: float) -> float | None:
        """Seconds to wait before the one retry, or None if the server asks for more than max_wait."""
        raw = self.args[0] if self.args else None
        try:
            wait = float(raw) if raw else 2.0
        except ValueError:
            wait = 2.0  # HTTP-date form: just use the default
        return max(wait, 1.0) if wait <= max_wait else None


# ---------------------------------------------------------------- models


class Models:
    def __init__(self, models_dir: str):
        threads = int(os.environ.get("ORT_THREADS", "2"))
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        opts.log_severity_level = 3
        opts.add_session_config_entry("session.intra_op.allow_spinning", "0")  # idle threads sleep, not burn CPU
        providers = ["CPUExecutionProvider"]
        cv2.setNumThreads(threads)
        cv2.utils.logging.setLogLevel(cv2.utils.logging.LOG_LEVEL_ERROR)
        self.detector = cv2.FaceDetectorYN.create(
            os.path.join(models_dir, "face_detection_yunet_2023mar.onnx"),
            "",
            (DET_SIDE, DET_SIDE),
            DET_MIN_SCORE,
            0.3,
            5000,
        )
        self.arcface = ort.InferenceSession(os.path.join(models_dir, "glintr100.onnx"), opts, providers=providers)
        self.nudenet = ort.InferenceSession(os.path.join(models_dir, "320n.onnx"), opts, providers=providers)
        self.lock = threading.Lock()


# ---------------------------------------------------------------- fetch


def _host(url: object) -> str:
    try:
        return urlsplit(url).hostname or ""  # type: ignore[arg-type]
    except (TypeError, ValueError, AttributeError):
        return ""


def _is_public(addr: str) -> bool:
    try:
        ip = ipaddress.ip_address(addr.split("%")[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped  # ::ffff:10.0.0.1 is 10.0.0.1
    return ip.is_global


async def _resolve(url: str) -> tuple[str, dict, dict]:
    """SSRF guard for one hop: http(s) on port 80/443 only, and every address the host resolves to
    must be globally routable. Returns a URL pointing at the checked IP plus the Host header and TLS
    server name to use, so the connection goes to the address we checked (no DNS rebinding)."""
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        raise ItemError("bad_url")
    scheme, host = parts.scheme.lower(), parts.hostname
    if scheme not in ("http", "https") or not host or parts.username or parts.password:
        raise ItemError("bad_url")
    default_port = 443 if scheme == "https" else 80
    if port not in (None, 80, 443):
        raise ItemError("blocked_address")
    port = port or default_port
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError):
        raise ItemError("dns_failed")
    addrs = [info[4][0] for info in infos]
    if not addrs or not all(_is_public(a) for a in addrs):
        raise ItemError("blocked_address")  # no requests into private, internal or reserved networks
    ip = addrs[0].split("%")[0]
    netloc = (f"[{ip}]" if ":" in ip else ip) + ("" if port == default_port else f":{port}")
    host_header = host if port == default_port else f"{host}:{port}"
    pinned = urlunsplit((scheme, netloc, parts.path or "/", parts.query, ""))
    return pinned, {"host": host_header}, {"sni_hostname": host} if scheme == "https" else {}


async def _fetch(client: httpx.AsyncClient, url: str) -> bytes:
    for _ in range(MAX_REDIRECTS + 1):
        pinned, headers, extensions = await _resolve(url)
        async with client.stream("GET", pinned, headers=headers, extensions=extensions) as r:
            if r.is_redirect and "location" in r.headers:
                url = urljoin(url, r.headers["location"])
                continue
            if r.status_code != 200:
                if r.status_code == 429:
                    raise RateLimited(r.headers.get("retry-after"))
                raise ItemError(f"http_{r.status_code}")
            if not r.headers.get("content-type", "").lower().startswith("image/"):
                raise ItemError("not_image")
            if int(r.headers.get("content-length") or 0) > MAX_BYTES:
                raise ItemError("too_large")
            buf = bytearray()
            async for chunk in r.aiter_bytes():
                buf += chunk
                if len(buf) > MAX_BYTES:
                    raise ItemError("too_large")
            return bytes(buf)
    raise ItemError("too_many_redirects")


async def _fetch_retry(client: httpx.AsyncClient, url: str, max_wait: float) -> bytes:
    """One retry after a 429, waiting as long as Retry-After asks (at most max_wait, inside the 10 s budget)."""
    try:
        return await _fetch(client, url)
    except RateLimited as e:
        wait = e.seconds(max_wait)
        if wait is None:
            raise ItemError("http_429")
    await asyncio.sleep(wait)
    try:
        return await _fetch(client, url)
    except RateLimited:
        raise ItemError("http_429")


async def fetch_image(client: httpx.AsyncClient, url: str, max_wait: float = 3) -> bytes:
    try:
        return await asyncio.wait_for(_fetch_retry(client, url, max_wait), FETCH_TIMEOUT_S)
    except (TimeoutError, httpx.TimeoutException):
        raise ItemError("timeout")
    except httpx.HTTPError:
        raise ItemError("fetch_failed")


def inline_image(b64: object) -> bytes:
    """Setup-only path for /embed: image bytes sent by the caller as base64 (same limits as a fetch)."""
    if not isinstance(b64, str) or len(b64) > MAX_BYTES * 4 // 3 + 8:
        raise ItemError("too_large" if isinstance(b64, str) else "not_image")
    try:
        data = base64.b64decode(b64, validate=True)
    except (binascii.Error, ValueError):
        raise ItemError("not_image")
    if len(data) > MAX_BYTES:
        raise ItemError("too_large")
    return data


# ---------------------------------------------------------------- per-image steps


def decode(data: bytes) -> tuple[np.ndarray, int, int]:
    """Bytes -> RGB array (long side <= WORK_SIDE) plus the original, upright width and height."""
    try:
        with Image.open(io.BytesIO(data)) as im:
            w, h = im.size
            if im.getexif().get(0x0112, 1) in (5, 6, 7, 8):  # EXIF says rotated by 90 degrees
                w, h = h, w
            if min(w, h) < MIN_SIDE:
                raise ItemError("too_small")
            im.draft("RGB", (WORK_SIDE, WORK_SIDE))  # cheap JPEG downscale while decoding
            rgb = np.asarray(ImageOps.exif_transpose(im).convert("RGB"))
    except (Image.DecompressionBombError, OSError, ValueError, SyntaxError):
        raise ItemError("decode_failed")
    return _shrink(rgb, WORK_SIDE), w, h


def _shrink(img: np.ndarray, side: int) -> np.ndarray:
    scale = side / max(img.shape[:2])
    if scale >= 1:
        return img
    return cv2.resize(img, (round(img.shape[1] * scale), round(img.shape[0] * scale)), interpolation=cv2.INTER_AREA)


def pdq(rgb: np.ndarray) -> tuple[str, int]:
    """PDQ hash as 64 hex chars (ThreatExchange bit order) and its quality (0-100)."""
    bits, quality = pdqhash.compute(np.ascontiguousarray(_shrink(rgb, PDQ_SIDE)))
    return np.packbits(bits.astype(np.uint8)).tobytes().hex(), int(quality)


def nsfw(models: Models, rgb: np.ndarray) -> dict:
    """NudeNet 320n: per-class max score over all anchors, then mapped to safe / suggestive / sexual."""
    h, w = rgb.shape[:2]
    side = max(h, w)
    square = cv2.copyMakeBorder(rgb, 0, side - h, 0, side - w, cv2.BORDER_CONSTANT, value=(0, 0, 0))
    x = cv2.resize(square, (320, 320)).astype(np.float32).transpose(2, 0, 1)[None] / 255.0
    out = models.nudenet.run(None, {"images": x})[0][0]  # (22, anchors): 4 box values + 18 class scores
    best = dict(zip(NUDENET_CLASSES, out[4:].max(axis=1).tolist()))
    sexual = max(best[c] for c in SEXUAL)
    suggestive = max(best[c] for c in SUGGESTIVE)
    if sexual >= SEXUAL_MIN:
        return {"label": "sexual", "score": round(sexual, 3)}
    if suggestive >= SUGGESTIVE_MIN or sexual >= WEAK_SEXUAL_MIN:
        return {"label": "suggestive", "score": round(max(suggestive, sexual), 3)}
    return {"label": "safe", "score": round(max(suggestive, sexual), 3)}


def _similarity_transform(src: np.ndarray, dst: np.ndarray) -> np.ndarray:
    """Least-squares similarity transform (Umeyama) mapping src points onto dst; returns a 2x3 matrix."""
    src_mean, dst_mean = src.mean(0), dst.mean(0)
    src_c, dst_c = src - src_mean, dst - dst_mean
    cov = dst_c.T @ src_c / len(src)
    u, s, vt = np.linalg.svd(cov)
    d = np.ones(2)
    if np.linalg.det(cov) < 0:
        d[1] = -1
    rot = u @ np.diag(d) @ vt
    scale = (s * d).sum() / src_c.var(0).sum()
    m = np.zeros((2, 3), dtype=np.float32)
    m[:, :2] = scale * rot
    m[:, 2] = dst_mean - scale * rot @ src_mean
    return m


def faces(models: Models, rgb: np.ndarray, orig_long_side: int) -> list[dict]:
    """YuNet detection -> 5-point ArcFace alignment to 112x112 -> AuraFace 512-d unit embeddings."""
    det_img = _shrink(rgb, DET_SIDE)
    det_scale = det_img.shape[1] / rgb.shape[1]
    to_orig = orig_long_side / max(rgb.shape[:2])
    models.detector.setInputSize((det_img.shape[1], det_img.shape[0]))
    _, dets = models.detector.detect(cv2.cvtColor(det_img, cv2.COLOR_RGB2BGR))
    if dets is None:
        return []
    sizes = [max(d[2], d[3]) / det_scale for d in dets]  # in working-image pixels
    keep = sorted((i for i, px in enumerate(sizes) if px >= MIN_FACE_PX), key=lambda i: -sizes[i])[:MAX_FACES]
    found = []
    for d, box_px in ((dets[i], sizes[i]) for i in keep):
        landmarks = d[4:14].reshape(5, 2) / det_scale
        crop = cv2.warpAffine(rgb, _similarity_transform(landmarks, ARCFACE_DST), (112, 112), borderValue=0)
        found.append((float(d[14]), round(box_px * to_orig), crop))
    if not found:
        return []
    batch = (np.stack([c for _, _, c in found]).astype(np.float32) - 127.5) / 127.5  # RGB, as InsightFace feeds it
    emb = models.arcface.run(None, {"data": batch.transpose(0, 3, 1, 2)})[0]
    emb /= np.linalg.norm(emb, axis=1, keepdims=True)
    return [
        {"det_score": round(score, 3), "box_px": box, "embedding": [round(float(v), 5) for v in e]}
        for (score, box, _), e in zip(found, emb)
    ]


def analyze(models: Models, data: bytes, mode: str) -> dict:
    """All numbers for one image. mode 'verify' = everything; 'embed' = size, NSFW label and faces
    (the NSFW label lets the setup script refuse any reference photo that is not 'safe')."""
    with models.lock:  # one image through the CPU at a time
        rgb, w, h = decode(data)
        out = {"width": w, "height": h}
        if mode == "verify":
            out["sha256"] = hashlib.sha256(data).hexdigest()
            out["pdq"], out["pdq_quality"] = pdq(rgb)
        out["nsfw"] = nsfw(models, rgb)
        out["faces"] = faces(models, rgb, max(w, h))
        return out


# ---------------------------------------------------------------- batch


async def process_batch(models: Models, items: list[dict], mode: str) -> list[dict]:
    """Fetch and analyse items concurrently (bounded). One bad item never fails the batch."""
    fetching = asyncio.Semaphore(FETCH_CONCURRENCY)
    in_ram = asyncio.Semaphore(MAX_BUFFERS)  # bounds memory: a slot is held from download until the bytes are dropped
    per_host: dict[str, asyncio.Semaphore] = {}  # stay polite to any one host
    max_wait = RETRY_AFTER_MAX_S[mode]
    limits = httpx.Limits(max_connections=FETCH_CONCURRENCY)
    headers = {"user-agent": USER_AGENT, "accept": "image/*"}

    async def one(client: httpx.AsyncClient, item: dict) -> dict:
        result = {"id": item.get("id"), "ok": False, "error": None}
        inline = mode == "embed" and "image_b64" in item
        url = item.get("image_url")
        async with in_ram:
            try:
                if inline:
                    data = inline_image(item["image_b64"])
                else:
                    if not isinstance(url, str) or len(url) > 4096:
                        raise ItemError("bad_url")
                    async with per_host.setdefault(_host(url), asyncio.Semaphore(PER_HOST)), fetching:
                        data = await fetch_image(client, url, max_wait)
                try:  # downloads for other items carry on while this one waits for the models
                    result.update(await asyncio.to_thread(analyze, models, data, mode))
                finally:
                    del data  # drop the bytes as soon as the numbers exist
                result["ok"] = True
            except ItemError as e:
                result["error"] = "not_image" if inline and str(e) == "decode_failed" else str(e)
            except Exception as e:  # never let one image fail the batch
                result["error"] = f"internal_{type(e).__name__}"
        return result

    async with httpx.AsyncClient(
        headers=headers, timeout=FETCH_TIMEOUT_S, limits=limits, follow_redirects=False
    ) as client:
        return await asyncio.gather(*(one(client, it) for it in items))


def run_batch(models: Models, items: list[dict], mode: str) -> tuple[list[dict], float, float]:
    """Synchronous helper: returns (results, cpu_s, wall_s)."""
    cpu0, wall0 = time.process_time(), time.perf_counter()
    results = asyncio.run(process_batch(models, items, mode))
    return results, round(time.process_time() - cpu0, 2), round(time.perf_counter() - wall0, 2)
