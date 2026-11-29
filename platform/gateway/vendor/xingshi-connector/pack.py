"""Build the Python connector SDK and bundle its pinned Tianguan wheel."""

from __future__ import annotations

import hashlib
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

PROJECT = Path(__file__).resolve().parent
ROOT = PROJECT.parents[1]
GUOSUO = ROOT / "third_party/guosuo-python"
GUOSUO_WHEEL = "tianguan_sdk-0.10.0-py3-none-any.whl"


def main() -> None:
    version = tomllib.loads((PROJECT / "pyproject.toml").read_text(encoding="utf-8"))["project"]["version"]
    archive_name = f"xingshi-connector-python-v{version}"
    upstream = GUOSUO / GUOSUO_WHEEL
    checksum = (GUOSUO / "SHA256SUMS").read_text(encoding="ascii").split()[0]
    if hashlib.sha256(upstream.read_bytes()).hexdigest() != checksum:
        raise SystemExit(f"过所 wheel 的校验值不匹配：{upstream.name}")
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    target = dist / f"{archive_name}.zip"
    with tempfile.TemporaryDirectory(dir=dist, prefix=".sdk-python-") as tmp:
        subprocess.run(
            [sys.executable, "-m", "build", "--wheel", "--no-isolation", "--outdir", tmp, str(PROJECT)],
            check=True,
        )
        wheel = Path(tmp) / f"xingshi_connector-{version}-py3-none-any.whl"
        staging = Path(tmp) / target.name
        with ZipFile(staging, "w", ZIP_DEFLATED) as bundle:
            for local, filename in (
                (wheel, f"wheels/{wheel.name}"),
                (upstream, f"wheels/{upstream.name}"),
                (PROJECT / "README.md", "README.md"),
                (ROOT / "sdk/examples/python/app.py", "example/app.py"),
            ):
                bundle.write(local, f"{archive_name}/{filename}")
        staging.replace(target)
    print(target)


if __name__ == "__main__":
    main()
