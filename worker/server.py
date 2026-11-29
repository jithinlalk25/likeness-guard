"""HTTP layer: POST /verify, POST /embed, GET /health. Bearer auth on every route.

Logs only counts and timings: never URLs, ids, bytes or results.
"""

import asyncio
import hmac
import os
import threading
import time

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

import pipeline

MAX_ITEMS = 40
_models: pipeline.Models | None = None
_models_lock = threading.Lock()


def get_models() -> pipeline.Models:
    global _models
    with _models_lock:
        if _models is None:
            t0 = time.perf_counter()
            _models = pipeline.Models(os.environ.get("MODELS_DIR", "/models"))
            print(f"models loaded in {time.perf_counter() - t0:.1f}s", flush=True)
    return _models


def create_app() -> FastAPI:
    token = os.environ.get("WORKER_TOKEN", "")
    if len(token) < 32:
        raise RuntimeError("WORKER_TOKEN is missing or too short")
    expected = f"Bearer {token}".encode()
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def require_token(request: Request, call_next):
        given = request.headers.get("authorization", "").encode()
        if not hmac.compare_digest(given, expected):
            return JSONResponse({"error": "unauthorized"}, status_code=401)
        return await call_next(request)

    @app.get("/health")
    async def health(load: int = 0):
        if load:
            await asyncio.to_thread(get_models)
        return {"ok": True, "models_loaded": _models is not None}

    async def run(request: Request, mode: str):
        try:
            body = await request.json()
            items = body["items"]
            assert isinstance(items, list) and all(isinstance(i, dict) for i in items)
        except Exception:
            return JSONResponse({"error": "body must be {items: [{id, image_url}]}"}, status_code=400)
        if len(items) > MAX_ITEMS:
            return JSONResponse({"error": f"at most {MAX_ITEMS} items per call"}, status_code=400)
        cpu0, wall0 = time.process_time(), time.perf_counter()
        models = await asyncio.to_thread(get_models)
        results = await pipeline.process_batch(models, items, mode)
        cpu_s, wall_s = time.process_time() - cpu0, time.perf_counter() - wall0
        ok = sum(r["ok"] for r in results)
        print(f"{mode} items={len(items)} ok={ok} cpu_s={cpu_s:.2f} wall_s={wall_s:.2f}", flush=True)
        return {"results": results, "cpu_s": round(cpu_s, 2)}

    @app.post("/verify")
    async def verify(request: Request):
        return await run(request, "verify")

    @app.post("/embed")
    async def embed(request: Request):
        return await run(request, "embed")

    return app
