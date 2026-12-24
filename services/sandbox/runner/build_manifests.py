#!/usr/bin/env python3
"""Turn capabilities.json into the lists the Dockerfile installs from.

Writes into the directory given as the only argument:
  requirements.txt   every python[].pip, one per line
  sdist-ok.txt       python_sdist_ok + python_sdist_ok_deps keys, comma-joined (pip --no-binary=...)
  nltk-data.txt      python_data.nltk joined by spaces (nltk.downloader)
  spacy-models.txt   one wheel URL per spaCy model of the INSTALLED spaCy
                     minor version (only meaningful after the pip step)
The catalog stays the single source of truth; nothing is listed twice.

  build_manifests.py --lock   (workstation, needs uv) resolves the catalog for
the image's Python and rewrites constraints.txt next to this file with the exact
version of every package and dependency, using only releases at least 7 days old
(the same cool-off the on-demand installer applies). Nothing is installed.
"""
import datetime
import json
import os
import subprocess
import sys
from pathlib import Path

CATALOG = os.environ.get("SIRA_CAPABILITIES", "/opt/sira/capabilities.json")
SPACY_RELEASES = "https://github.com/explosion/spacy-models/releases/download/{model}-{version}/{model}-{version}-py3-none-any.whl"


def spacy_model_version() -> str:
    try:
        import spacy  # noqa: PLC0415 - only available after the pip step
    except ImportError:
        return ""
    major, minor = spacy.__version__.split(".")[:2]
    return f"{major}.{minor}.0"


LOCK_HEADER = """\
# Exact versions the image is built and tested with (pip -c, see Dockerfile).
# Regenerate after changing capabilities.json:
#   python3 services/sandbox/runner/build_manifests.py --lock
"""


def lock() -> int:
    here = Path(__file__).resolve().parent
    catalog = json.loads((here / "capabilities.json").read_text(encoding="utf-8"))
    cutoff = (datetime.date.today() - datetime.timedelta(days=7)).isoformat()
    command = ["uv", "pip", "compile", "-", "--python-version", "3.12", "--python-platform", "x86_64-manylinux_2_39",
               "--only-binary", ":all:", "--exclude-newer", cutoff, "--no-annotate", "--no-header", "--quiet"]
    for name in [*catalog.get("python_sdist_ok", []), *catalog.get("python_sdist_ok_deps", {})]:
        command += ["--no-binary", name]
    requirements = "\n".join(entry["pip"] for entry in catalog["python"]) + "\n"
    resolved = subprocess.run(command, input=requirements, capture_output=True, text=True, check=False)
    if resolved.returncode != 0:
        print(resolved.stderr, file=sys.stderr)
        return 1
    # pip itself stays the distribution's: the on-demand installer runs on it.
    pins = [line for line in resolved.stdout.splitlines() if line.strip() and not line.startswith("pip==")]
    (here / "constraints.txt").write_text(LOCK_HEADER + "\n".join(pins) + "\n", encoding="utf-8")
    print(f"constraints.txt: {len(pins)} pins (releases up to {cutoff})")
    return 0


def main() -> int:
    if sys.argv[1] == "--lock":
        return lock()
    target = sys.argv[1]
    os.makedirs(target, exist_ok=True)
    with open(CATALOG, encoding="utf-8") as handle:
        catalog = json.load(handle)
    with open(os.path.join(target, "requirements.txt"), "w", encoding="utf-8") as handle:
        handle.write("\n".join(entry["pip"] for entry in catalog["python"]) + "\n")
    with open(os.path.join(target, "sdist-ok.txt"), "w", encoding="utf-8") as handle:
        # Catalog entries without a wheel, plus the few pure-Python dependencies in the same situation.
        handle.write(",".join([*catalog.get("python_sdist_ok", []), *catalog.get("python_sdist_ok_deps", {})]))
    data = catalog.get("python_data", {})
    with open(os.path.join(target, "nltk-data.txt"), "w", encoding="utf-8") as handle:
        handle.write(" ".join(data.get("nltk", [])))
    version = spacy_model_version()
    with open(os.path.join(target, "spacy-models.txt"), "w", encoding="utf-8") as handle:
        if version:
            handle.write("\n".join(SPACY_RELEASES.format(model=m, version=version) for m in data.get("spacy_models", [])) + "\n")
    print(f"manifests written to {target} (spacy models for {version or 'n/a'})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
