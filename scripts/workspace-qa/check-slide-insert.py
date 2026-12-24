"""Read new native shapes with python-pptx and the PDF rendering with MuPDF."""
from pathlib import Path
import sys

import fitz
from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE, MSO_SHAPE_TYPE

folder = Path(sys.argv[1])
source = Presentation(folder / "source.pptx")
after = Presentation(folder / "updated.pptx")
assert len(source.slides) == len(after.slides) == 2
old, first = source.slides[0], after.slides[0]
assert len(first.shapes) == len(old.shapes) + 2
assert len({s.shape_id for s in first.shapes}) == len(first.shapes)
assert [s.text for s in first.shapes if s.has_text_frame] == ["Informe de ventas", "Norte", "Norte", "+18 %", "Proyección"]
assert first.notes_slide.notes_text_frame.text == old.notes_slide.notes_text_frame.text == "Abrir el informe"
assert after.slides[1].notes_slide.notes_text_frame.text == "Cerrar con el equipo"
assert after.slides[1].shapes[0].text == "Cierre 2026"
badge = first.shapes[-2]
assert badge.shape_type == MSO_SHAPE_TYPE.AUTO_SHAPE
assert badge.auto_shape_type == MSO_SHAPE.ROUNDED_RECTANGLE
assert str(badge.fill.fore_color.rgb) == "006D64"
run = badge.text_frame.paragraphs[0].runs[0]
assert run.font.size.pt == 28 and str(run.font.color.rgb) == "FFFFFF"
assert badge.left > after.slide_width / 2 and badge.top > after.slide_height / 2
label = first.shapes[-1]
assert label.shape_type == MSO_SHAPE_TYPE.TEXT_BOX
assert label.top < after.slide_height / 3
for shape in (badge, label):
    assert 0 <= shape.left and shape.left + shape.width <= after.slide_width
    assert 0 <= shape.top and shape.top + shape.height <= after.slide_height
with fitz.open(folder / "updated.pdf") as pages:
    assert len(pages) == 2
    first_text = pages[0].get_text()
    assert "Proyección" in first_text and "+18%" in "".join(first_text.split()), first_text
    assert first_text.count("Norte") == 2
    assert "Cierre 2026" in pages[1].get_text()
    assert "+18" not in pages[1].get_text() and "equipo" not in pages[1].get_text()
    assert pages[0].search_for("+18")[0].x0 > pages[0].rect.width / 2
print("OK")
