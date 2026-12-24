"""Check the generated QA sample using independent OOXML and rendered PDF readers."""
from pathlib import Path
import sys
import xml.etree.ElementTree as ET
from zipfile import ZipFile

import fitz

home = Path(sys.argv[1])
w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
with ZipFile(home / "informe.docx") as z:
    assert z.testzip() is None
    doc = ET.fromstring(z.read("word/document.xml"))
    notes = ET.fromstring(z.read("word/footnotes.xml"))
    refs = []
    for i, p in enumerate(doc.find(w + "body").findall(w + "p")):
        text = ""
        for n in p.iter():
            if n.tag == w + "t":
                text += n.text or ""
            if n.tag == w + "footnoteReference":
                refs.append((i, text, n.get(w + "id")))
    assert len(refs) == 2 and refs[0] == (1, "Norte y Norte", "1"), refs
    assert refs[1][:2] == (2, "En Norte y Norte") and int(refs[1][2]) > 1, refs
    for (_, _, key), value in zip(refs, ["Atlas municipal, p. 48.", "Anexo 3. Serie regional."]):
        bodies = [n for n in notes if n.get(w + "id") == key]
        assert len(bodies) == 1 and len(list(bodies[0].iter(w + "footnoteRef"))) == 1
        assert "".join(n.text or "" for n in bodies[0].iter(w + "t")).strip() == value

with fitz.open(home / "informe.pdf") as pages:
    assert len(pages) == 1
    page = pages[0]
    words = page.get_text("words")
    atlas, anexo = ([row for row in words if token in row[4]] for token in ("Atlas", "Anexo"))
    assert len(atlas) == len(anexo) == 1, words
    assert page.rect.height * 0.6 < atlas[0][1] < anexo[0][1], words
    assert len(page.search_for("Norte")) == 4
    assert page.search_for("48.") and not page.search_for("42.")
    assert "regional." in page.get_text()
print("OK")
