"""Independently check field data, embedded appearances and painted selection."""
import sys
from pathlib import Path

import fitz
from pypdf import PdfReader


def check(path, title, code, selection, regions, expected_indices):
    fields = PdfReader(path).get_fields()
    assert fields["Ciudad"]["/V"] == code
    assert fields["Zonas"]["/V"] == list(regions)
    assert fields["Control interno"]["/V"] == "Solo lectura"
    with fitz.open(path) as pdf:
        assert len(pdf) == 1
        page = pdf[0]
        widgets = list(page.widgets())
        assert len(widgets) == 6
        assert page.search_for(title) and not page.search_for(code)
        assert next(w for w in widgets if w.field_name == "Ciudad").field_value == code
        radio = [w for w in widgets if w.field_name == "Horario"]
        assert [w.on_state() == w.field_value for w in radio] == selection
        target = next(w for w in widgets if w.field_name == "Zonas")
        parent = int(pdf.xref_get_key(target.xref, "Parent")[1].split()[0])
        assert pdf.xref_get_key(parent, "I") == ("array", expected_indices)
        pix = page.get_pixmap()
        for w, selected in zip(radio, selection):
            pixel = pix.pixel(round((w.rect.x0 + w.rect.x1) / 2), round((w.rect.y0 + w.rect.y1) / 2))
            assert all(c < 60 if selected else c > 220 for c in pixel)
        for label in ["Norte", "Sur", "Selva", "Centro", "Valle"]:
            rect, = page.search_for(label)
            red, green, blue = pix.pixel(231, round((rect.y0 + rect.y1) / 2))
            highlighted = blue > green > red and blue - red > 40
            assert highlighted == (label in regions), label
        return page.get_pixmap(annots=False).samples


root = Path(sys.argv[1])
original = check(root / "source.pdf", "Lima", "PE-0", [True, False, False], ["Norte", "Sur"], "[0 2]")
copy = check(root / "copy.pdf", "Cusco", "PE-1", [False, True, False], ["Sur", "Selva"], "[2 10]")
assert original == copy, "The page artwork must remain identical."
print("OK")
