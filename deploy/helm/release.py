"""Writes a version and the digests of the images into the chart, just before it is packaged.

Usage: python deploy/helm/release.py <version> <digest of the gateway> <digest of the control plane>
"""

import pathlib, re, sys

CHART = pathlib.Path(__file__).parent / "tollgate"


def replace(file, pattern, texts):
    path = CHART / file
    parts = re.split(pattern, path.read_text(encoding="utf-8"))
    assert len(parts) == len(texts) + 1, f"{file}: found {len(parts) - 1} places, not {len(texts)}"
    path.write_text("".join(part + text for part, text in zip(parts, [*texts, ""])), encoding="utf-8", newline="\n")


if __name__ == "__main__":
    version, *digests = sys.argv[1:]
    assert re.fullmatch(r"\d+\.\d+\.\d+", version) and len(digests) == 2 and all(re.fullmatch(r"sha256:[0-9a-f]{64}", d) for d in digests), sys.argv[1:]
    replace("Chart.yaml", r"(?m)^version: .*$", [f"version: {version}"])
    replace("Chart.yaml", r"(?m)^appVersion: .*$", [f"appVersion: {version}"])
    replace("values.yaml", r'digest: ""', [f'digest: "{digest}"' for digest in digests])
