"""Independent read/schema check of synthetic notebooks. No kernel or renderer."""
import copy
import json
import sys
import warnings

import nbformat


def check(payload):
    content = json.loads(payload)
    major = content["nbformat"]
    minor = content["nbformat_minor"]
    assert major == 4 and 0 <= minor <= 5
    doc = copy.deepcopy(content)
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        nbformat.validate(doc, version=major, version_minor=minor)
        opened = nbformat.reads(payload, as_version=nbformat.NO_CONVERT)
    assert doc == content
    assert opened.nbformat == major and opened.nbformat_minor == minor
    assert len(opened.cells) == len(content["cells"])
    for i, cell in enumerate(opened.cells):
        assert cell.source == "".join(content["cells"][i]["source"])
    return [major, minor, len(opened.cells)]


if __name__ == "__main__":
    print(json.dumps([check(item) for item in json.load(sys.stdin)]))
