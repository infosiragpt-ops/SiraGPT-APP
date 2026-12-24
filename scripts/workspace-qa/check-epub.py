"""Reopen synthetic EPUB downloads without a network or a browser engine."""
import io
import json
import sys
import zipfile

import fitz

fitz.TOOLS.mupdf_display_warnings(False)
fitz.TOOLS.mupdf_display_errors(False)
data = sys.stdin.buffer.read(20 * 1024 * 1024 + 1)
assert 0 < len(data) <= 20 * 1024 * 1024
with zipfile.ZipFile(io.BytesIO(data)) as archive:
    assert archive.testzip() is None
    first = archive.infolist()[0]
    assert first.filename == "mimetype" and first.header_offset == 0
    assert not first.extra and first.compress_type == 0
    assert archive.read(first) == b"application/epub+zip"
with fitz.open(stream=data, filetype="epub") as doc:
    doc.layout(width=600, height=800, fontsize=12)
    assert 0 < doc.page_count <= 60
    print(json.dumps({
        "title": doc.metadata.get("title"),
        "labels": [entry[1] for entry in doc.get_toc()],
        "text": "\n".join(page.get_text() for page in doc),
        "pages": doc.page_count,
    }))
