#!/usr/bin/env python3
"""Fail the image build when capabilities.json promises something the image lacks.

Runs at build time (Dockerfile), in CI and inside the live sandbox before a
production publish. Every python[].import must import and its installed
distribution must satisfy python[].pip; every cli[].bin must be on PATH, every
node[] module must resolve from the global npm root, every NLTK package in
python_data.nltk must be findable and every spaCy model in
python_data.spacy_models must load. Prints one line per failure and exits 1.

The imports run in small batches, each in its own process: the live check has
1 GB of memory and one CPU, and ~260 libraries loaded into a single interpreter
do not fit there (nor would any real script import them all at once). A batch
that dies without reporting (out of memory, crash) is repeated one library at a
time, so the culprit is named.
"""
import importlib
import importlib.metadata
import json
import os
import shutil
import subprocess
import sys

CATALOG = os.environ.get("SIRA_CAPABILITIES", "/opt/sira/capabilities.json")
BATCH_SIZE = 20
REPORT = "SIRA_IMPORT_REPORT "

# nltk.downloader package id -> a resource path nltk.data.find() understands.
NLTK_RESOURCE = {
    "punkt": "tokenizers/punkt",
    "punkt_tab": "tokenizers/punkt_tab",
    "stopwords": "corpora/stopwords",
    "wordnet": "corpora/wordnet",
    "omw-1.4": "corpora/omw-1.4",
    "omw-2.0": "corpora/omw-2.0",
    "cmudict": "corpora/cmudict",
    "averaged_perceptron_tagger_eng": "taggers/averaged_perceptron_tagger_eng",
    "vader_lexicon": "sentiment/vader_lexicon",
    "snowball_data": "stemmers/snowball_data",
}


def check_versions(entries) -> list:
    failures = []
    try:
        from packaging.requirements import Requirement
    except ImportError:
        return ["packaging: cannot verify installed Python versions"]
    for entry in entries:
        try:
            requirement = Requirement(entry["pip"])
            if requirement.url or requirement.marker or not requirement.specifier:
                raise ValueError("unsupported requirement")
            installed = importlib.metadata.version(requirement.name)
            if not requirement.specifier.contains(installed):
                failures.append(f"python version {requirement.name}={installed} outside {requirement.specifier}")
        except Exception as exc:
            failures.append(f"python version {entry['pip']}: {type(exc).__name__}")
    return failures


def import_worker(payload: str) -> int:
    """Child process: import the given modules / load the given spaCy models."""
    failures = {}
    request = json.loads(payload)
    sys.path[:] = request["path"]
    for kind, name in request["items"]:
        try:
            if kind == "spacy":
                import spacy  # noqa: PLC0415
                spacy.load(name)
            else:
                importlib.import_module(name)
        except BaseException as exc:  # noqa: BLE001 - report every broken import, SystemExit included
            failures[name] = repr(exc)[:400]
    sys.stdout.flush()
    print("\n" + REPORT + json.dumps(failures))
    sys.stdout.flush()
    os._exit(0)  # noqa: SLF001 - skip library exit hooks: only the imports are under test


def run_imports(items) -> dict:
    """Import `items` in one child; {name: error}. Splits a batch that dies silently."""
    flags = [flag for flag, active in (("-E", sys.flags.ignore_environment), ("-s", sys.flags.no_user_site)) if active]
    payload = json.dumps({"path": sys.path, "items": items})
    child = subprocess.run(
        [sys.executable, *flags, os.path.abspath(__file__), "--import-worker", payload],
        capture_output=True, text=True, errors="replace", check=False,
    )
    for line in reversed(child.stdout.splitlines()):
        if line.startswith(REPORT):
            return json.loads(line[len(REPORT):])
    if len(items) == 1:
        detail = child.stderr.strip()[-300:]
        return {items[0][1]: f"import process ended with status {child.returncode}: {detail}"}
    failures = {}
    for item in items:
        failures.update(run_imports([item]))
    return failures


def check_imports(catalog) -> list:
    pip_of = {entry["import"]: entry["pip"] for entry in catalog["python"]}
    items = [("import", entry["import"]) for entry in catalog["python"]]
    models = [("spacy", model) for model in catalog.get("python_data", {}).get("spacy_models", [])]
    batches = [items[start:start + BATCH_SIZE] for start in range(0, len(items), BATCH_SIZE)]
    batches += [[model] for model in models]
    failures = []
    for batch in batches:
        for name, error in run_imports(batch).items():
            label = f"python import {name} ({pip_of[name]})" if name in pip_of else f"spacy model {name}"
            failures.append(f"{label}: {error}")
    return failures


def check_nltk(packages) -> list:
    if not packages:
        return []
    try:
        import nltk  # noqa: PLC0415
    except Exception as exc:  # noqa: BLE001
        return [f"nltk unavailable to verify data: {exc!r}"]
    failures = []
    for package in packages:
        resource = NLTK_RESOURCE.get(package)
        if resource is None:
            failures.append(f"nltk data {package}: no resource path known to verify_env.py")
            continue
        try:
            nltk.data.find(resource)
        except LookupError:
            failures.append(f"nltk data {package} ({resource}) not found under {os.environ.get('NLTK_DATA', 'nltk default paths')}")
    return failures


def main() -> int:
    with open(CATALOG, encoding="utf-8") as handle:
        catalog = json.load(handle)
    failures = check_versions(catalog["python"])
    failures += check_imports(catalog)
    for entry in catalog["cli"]:
        if shutil.which(entry["bin"]) is None:
            failures.append(f"cli {entry['bin']} not on PATH")
    for module in catalog["node"]:
        probe = subprocess.run(
            ["node", "-e", f"require.resolve({json.dumps(module)})"],
            capture_output=True, text=True, check=False,
        )
        if probe.returncode != 0:
            failures.append(f"node module {module} does not resolve: {probe.stderr.strip()[:200]}")
    data = catalog.get("python_data", {})
    failures += check_nltk(data.get("nltk", []))
    for line in failures:
        print(f"MISSING {line}", file=sys.stderr)
    if failures:
        return 1
    # The release check compares this line exactly; anything else goes to stderr.
    print(f"SIRA_ENV_OK python={len(catalog['python'])} cli={len(catalog['cli'])} node={len(catalog['node'])}")
    print(f"SIRA_DATA_OK nltk={len(data.get('nltk', []))} spacy_models={len(data.get('spacy_models', []))}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--import-worker":
        sys.exit(import_worker(sys.argv[2]))
    sys.exit(main())
