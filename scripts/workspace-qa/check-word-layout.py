"""Read only the small synthetic documents exported by document-layout.spec."""
import sys
from pathlib import Path

import fitz
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn


def check(folder):
    original = Document(folder / "source.docx")
    revised = Document(folder / "revised.docx")
    assert len(original.paragraphs) == len(revised.paragraphs) == 6
    before = [p.text for p in original.paragraphs]
    after = [p.text for p in revised.paragraphs]
    assert before[2] == before[3] == "Observatorio del sur"
    assert after == before[:3] + ["Observatorio del sur · Junio"] + before[4:]
    for i in (0, 1, 2, 4, 5):
        a, b = original.paragraphs[i], revised.paragraphs[i]
        # Compare explicit paragraph styles. A body paragraph may
        # inherit document defaults with no declared Normal style.
        assert a._p.style == b._p.style
        assert a.alignment == b.alignment
        assert a.paragraph_format.page_break_before == b.paragraph_format.page_break_before
    chosen = revised.paragraphs[3]
    assert original.paragraphs[3]._p.style != "Heading2"
    assert chosen.style.style_id == "Heading2"
    assert chosen.alignment == WD_ALIGN_PARAGRAPH.CENTER
    properties = chosen.paragraph_format
    assert properties.keep_with_next and properties.page_break_before
    assert properties.line_spacing == 1.5 and properties.space_after.pt == 12
    assert chosen._p.pPr.find(qn("w:outlineLvl")).get(qn("w:val")) == "1"
    with fitz.open(folder / "revised.pdf") as pdf:
        assert len(pdf) == 2
        assert "Observatorio del sur" in pdf[0].get_text()
        assert "Junio" not in pdf[0].get_text()
        assert "Observatorio del sur · Junio" in pdf[1].get_text()
        assert "La serie tiene seis mediciones." in pdf[1].get_text()
        matches = pdf[1].search_for("Observatorio del sur · Junio")
        assert len(matches) == 1
        assert abs((matches[0].x0 + matches[0].x1 - pdf[1].rect.width) / 2) < 5
        outline = pdf.get_toc()
        assert outline == [[1, "Informe de campo", 1],
                           [2, "Observatorio del sur · Junio", 2],
                           [2, "Conclusiones", 2]], outline
        print("Verified two pages, second heading, native layout, source and PDF bookmark.")


if __name__ == "__main__":
    check(Path(sys.argv[1]))
