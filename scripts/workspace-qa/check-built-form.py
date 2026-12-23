"""Inspect and edit the native widgets without invoking the web editor."""
import sys
from pathlib import Path

import fitz
from pypdf import PdfReader

root = Path(sys.argv[1])
source, copy = root / "source.pdf", root / "copy.pdf"
expected = {
    "01 · Participante": "Invitada ficticia",
    "02 · Turno": "/1",
    "03 · Zona": "Sur",
    "04 · Firmar más tarde": "/Yes",
    "05 · Comentarios": "Un ejemplo\nDos líneas " + "con muestras de control " * 26 + "Verificado",
    "06 · Trayecto": ["Ida", "Extra"],
}
empty = PdfReader(source).get_fields()
filled = PdfReader(copy).get_fields()
assert list(empty) == list(filled) == list(expected)
assert all(not field.get("/V") for field in empty.values())
assert {k: field.get("/V") for k, field in filled.items()} == expected
assert bool(empty["01 · Participante"]["/Ff"] & 2)
assert bool(empty["03 · Zona"]["/Ff"] & 2)
assert not empty["05 · Comentarios"]["/Ff"] & 2
for fields in (empty, filled):
    assert all("/A" not in field and "/AA" not in field for field in fields.values())

with fitz.open(source) as original, fitz.open(copy) as edited:
    assert len(original) == len(edited) == 1
    before, after = original[0], edited[0]
    assert before.get_pixmap(annots=False).samples == after.get_pixmap(annots=False).samples
    widgets = list(after.widgets())
    assert len(widgets) == 8
    assert [w.field_value for w in widgets if "Turno" in w.field_name] == ["Off", "1", "Off"]
    assert next(w.field_value for w in widgets if "Firmar" in w.field_name) == "Yes"
    # Catch a correct /V combined with an unreadable or clipped appearance.
    for label, values in [
        ("01 · Participante", ["Invitada ficticia"]),
        ("03 · Zona", ["Sur"]),
        ("05 · Comentarios", ["Un ejemplo", "Dos líneas", "Verificado"]),
    ]:
        widget = next(w for w in widgets if w.field_name == label)
        assert 8 <= widget.text_fontsize <= 14
        for text in values:
            box, = after.search_for(text)
            assert widget.rect.contains(box), (label, text)
    notes = next(w for w in widgets if w.field_name == "05 · Comentarios")
    samples = after.search_for("muestras")
    assert len(samples) == 26 and all(notes.rect.contains(box) for box in samples)
    assert notes.text_fontsize < 11
    external = next(before.widgets())
    external.field_value = "Editado con PyMuPDF"
    external.update()
    original.save(root / "outside.pdf")

with fitz.open(root / "outside.pdf") as third_party:
    assert third_party[0].search_for("Editado con PyMuPDF")
print("OK")
