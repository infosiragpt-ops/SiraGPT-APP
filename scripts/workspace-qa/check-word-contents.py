"""Check the browser-created copy with python-docx and Writer's PDF output."""
from pathlib import Path
import sys

from docx import Document
from docx.oxml.ns import qn
import fitz


def check(folder):
    original = Document(folder / "source.docx")
    revised = Document(folder / "revised.docx")
    before = [p.text for p in original.paragraphs]
    after = [p.text for p in revised.paragraphs]
    assert before == after and len(before) == 10
    assert before[2] == before[6] == "El mismo título"
    assert not original.element.xpath(".//w:sdt")
    assert len(revised.element.xpath(".//w:sdt")) == 1
    anchors = revised.element.xpath(".//w:sdt//w:hyperlink")
    names = [n.get(qn("w:anchor")) for n in anchors]
    assert len(set(names)) == len(names) == 5
    for i, name in zip([0, 2, 4, 6, 8], names):
        starts = revised.paragraphs[i]._p.xpath("./w:bookmarkStart")
        assert len(starts) == 1 and starts[0].get(qn("w:name")) == name
    with fitz.open(folder / "revised.pdf") as pdf:
        assert len(pdf) == 3
        page = pdf[0]
        assert page.get_text().startswith("Tabla de contenidos")
        links = sorted(page.get_links(), key=lambda link: link["from"].y0)
        assert len(links) == 5
        assert all(link["kind"] == fitz.LINK_GOTO for link in links)
        assert [link["page"] for link in links] == [0, 1, 1, 2, 2]
        for i, link in zip([0, 2, 4, 6, 8], links):
            label = page.get_textbox(link["from"] + (-1, -2, 1, 2))
            assert label.strip() == before[i], (i, label)
            assert before[i] in pdf[link["page"]].get_text()
    print("Verified five internal destinations")


if __name__ == "__main__":
    check(Path(sys.argv[1]))
