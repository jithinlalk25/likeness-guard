"""Download the worker's model files and check each one against a pinned SHA-256.

Runs at image build time (`python models.py /models`); any mismatch exits non-zero and
fails the build. Locally: `python models.py .models` (the .onnx files are git-ignored).
"""

import hashlib
import io
import os
import sys
import urllib.request
import zipfile

# name: (url, sha256 of the model file, member inside a zip/wheel or None)
MODELS = {
    # YuNet face detector, OpenCV Zoo (MIT), pinned to the commit that added the 2023mar model.
    "face_detection_yunet_2023mar.onnx": (
        (
            "https://media.githubusercontent.com/media/opencv/opencv_zoo/"
            "f12e12798e8314f7c074a6656816c048dcc95b7a/models/face_detection_yunet/face_detection_yunet_2023mar.onnx"
        ),
        "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
        None,
    ),
    # AuraFace v1 recogniser by fal (Apache-2.0). Not InsightFace's non-commercial file of the same name.
    "glintr100.onnx": (
        "https://huggingface.co/fal/AuraFace-v1/resolve/af6d057c9b0ec4071d4c49c80e3539258798b609/glintr100.onnx",
        "a7933ea5330113b01c9b60351d8f4c33003f145d8470ac5f0e52ee2effe25c60",
        None,
    ),
    # NudeNet 3.4.2 detector, 320 px (treated as AGPL-3.0), taken from the immutable PyPI wheel.
    "320n.onnx": (
        (
            "https://files.pythonhosted.org/packages/1c/ee/1aa02d44ba958cc77e16ff1e41a0aac5e721037db7bf62b9c9d124917f87/"
            "nudenet-3.4.2-py3-none-any.whl"
        ),
        "c15d8273adad2d0a92f014cc69ab2d6c311a06777a55545f2c4eb46f51911f0f",
        "nudenet/320n.onnx",
    ),
}


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def download(url: str, path: str, member: str | None) -> None:
    if member is None:
        urllib.request.urlretrieve(url, path)
        return
    with urllib.request.urlopen(url) as r:
        archive = zipfile.ZipFile(io.BytesIO(r.read()))
    with open(path, "wb") as f:
        f.write(archive.read(member))


def fetch_all(dest: str) -> None:
    os.makedirs(dest, exist_ok=True)
    for name, (url, expected, member) in MODELS.items():
        path = os.path.join(dest, name)
        if not (os.path.exists(path) and sha256_file(path) == expected):
            print(f"downloading {name}", flush=True)
            download(url, path, member)
        actual = sha256_file(path)
        if actual != expected:
            os.remove(path)
            sys.exit(f"SHA-256 mismatch for {name}: got {actual}")
        print(f"ok {name} {actual}", flush=True)


if __name__ == "__main__":
    fetch_all(sys.argv[1] if len(sys.argv) > 1 else "/models")
