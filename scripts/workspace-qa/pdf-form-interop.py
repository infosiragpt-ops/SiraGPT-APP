"""Create and independently inspect a ReportLab form edited in Chromium."""
import sys
from pathlib import Path

import fitz
from pypdf import PdfReader
from reportlab.pdfgen.canvas import Canvas


def generate(path):
    doc = Canvas(str(path), pagesize=(600, 800))
    doc.drawString(50, 740, "Muestra de otro generador")
    form = doc.acroForm
    form.choice(name="Sede", options=[("Trujillo", "TRU"), ("Cajamarca", "CJA"), ("Ica", "ICA")],
                value="TRU", x=40, y=650, width=220, height=38)
    form.radio(name="Turno", value="am", selected=True, x=40, y=575)
    form.radio(name="Turno", value="pm", selected=False, x=140, y=575)
    form.listbox(name="Curso", options=[("Trabajo 1", "i"), ("Evaluación", "e"), ("Revisión", "r")],
                 value="i", x=40, y=350, width=225, height=130, fieldFlags="multiSelect")
    form.textfield(name="Texto", value="Valor", x=40, y=250, width=220, height=34)
    doc.showPage()
    doc.save()


def verify(source, edited):
    def values(path):
        return {k: field.get("/V") for k, field in PdfReader(path).get_fields().items()}

    assert values(source) == {"Sede": "TRU", "Turno": "/am", "Curso": "i", "Texto": "Valor"}
    assert values(edited) == {"Sede": "CJA", "Turno": "/pm", "Curso": ["e", "r"], "Texto": "Mensaje"}
    with fitz.open(source) as original, fitz.open(edited) as copy:
        old, page = original[0], copy[0]
        assert old.get_pixmap(annots=False).samples == page.get_pixmap(annots=False).samples
        assert page.search_for("Cajamarca") and not page.search_for("Trujillo")
        assert page.search_for("Mensaje") and not page.search_for("Valor")
        radios = [w for w in page.widgets() if w.field_name == "Turno"]
        assert [w.field_value for w in radios] == ["Off", "pm"]
        pix = page.get_pixmap()
        background = pix.pixel(192, 414)
        for label in ["Trabajo 1", "Evaluación", "Revisión"]:
            rect, = page.search_for(label)
            pixel = pix.pixel(192, round((rect.y0 + rect.y1) / 2))
            distance = sum(abs(a - b) for a, b in zip(pixel, background))
            assert distance < 5 if label == "Trabajo 1" else distance > 60, label


operation, directory = sys.argv[1:]
source_file = Path(directory) / "external.pdf"
if operation == "make":
    generate(source_file)
elif operation == "check":
    verify(source_file, Path(directory) / "edited.pdf")
else:
    raise ValueError("unsupported test operation")
print("OK")
