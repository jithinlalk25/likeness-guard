"""Modal deployment of the image worker. Deploy: `modal deploy app.py` (see README.md).

1 CPU, 2 GiB, scales to zero 2 s after each request, up to 2 containers, no volumes. Models are baked into the image
and checked against pinned SHA-256s at build time.
"""

from pathlib import Path

import modal

HERE = Path(__file__).parent

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("g++")  # pdqhash has no Linux wheel
    .pip_install_from_requirements(str(HERE / "requirements.txt"))
    .env({"MODELS_DIR": "/models", "ORT_THREADS": "2"})
    .add_local_file(str(HERE / "models.py"), "/root/models.py", copy=True)
    .run_commands("python /root/models.py /models")  # fails the build on any hash mismatch
    .add_local_python_source("pipeline", "server")
)

app = modal.App("likeness-guard-worker", image=image)


@app.function(
    cpu=1.0,
    memory=2048,
    scaledown_window=2,  # Modal's minimum: the engine calls every 2 min, so an idle tail is pure cost
    timeout=180,
    max_containers=2,  # the engine sends at most 2 calls per run; also caps the worst-case spend rate
    secrets=[modal.Secret.from_name("likeness-guard-worker")],  # holds WORKER_TOKEN
)
@modal.concurrent(max_inputs=1)  # one request per container: a big batch never queues another behind it
@modal.asgi_app()
def web():
    import server

    return server.create_app()
