"""Read the generated deck with a separate parser and verify its rendered text."""
from pathlib import Path
import sys
import fitz
from pptx import Presentation


def check(root):
    before = Presentation(root / "original.pptx")
    after = Presentation(root / "revised.pptx")
    assert len(before.slides) == len(after.slides) == 2
    assert before.slides[0].slide_id == after.slides[1].slide_id
    old, new = before.slides[0], after.slides[1]
    assert old.notes_slide.notes_text_frame.text == new.notes_slide.notes_text_frame.text == "Comprobar la fuente"
    assert len(old.shapes) == len(new.shapes)
    changed = []
    for a, b in zip(old.shapes, new.shapes):
        assert a.shape_id == b.shape_id and a.name == b.name
        if b.text == "Balance revisado":
            assert a.text == "Balance"
            assert (b.left, b.top, b.width, b.height) == (1440000, 4752000, 7020000, 864000)
            changed.append(b.name)
        else:
            assert (a.left, a.top, a.width, a.height, a.text) == (b.left, b.top, b.width, b.height, b.text)
    assert changed == ["Item 2"]
    with fitz.open(root / "revised.pdf") as pdf:
        assert len(pdf) == 2
        assert "Conclusiones" in pdf[0].get_text()
        assert "Comprobar la fuente" not in "".join(page.get_text() for page in pdf)
        bounds = pdf[1].search_for("Balance revisado")
        assert len(bounds) == 1
        rect = bounds[0]
        assert abs(rect.x0 - 4 * 72 / 2.54) < 5
        assert abs(rect.y0 - 13.2 * 72 / 2.54) < 10
        assert rect.x1 < 23.5 * 72 / 2.54 and rect.y1 < 15.6 * 72 / 2.54
    print("OK")


if __name__ == "__main__":
    check(Path(sys.argv[1]))
