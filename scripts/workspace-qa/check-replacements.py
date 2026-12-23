"""Reopen only Office fixtures created by the isolated document studio tests."""
import json
from pathlib import Path
import sys
from zipfile import ZipFile


def blocks(path):
    with ZipFile(path) as package:
        assert package.testzip() is None
    if path.suffix == ".docx":
        from docx import Document
        return [p.text for p in Document(path).paragraphs]
    if path.suffix == ".pptx":
        from pptx import Presentation
        return [p.text for slide in Presentation(path).slides for shape in slide.shapes
                if shape.has_text_frame for p in shape.text_frame.paragraphs]
    assert path.suffix == ".xlsx"
    from openpyxl import load_workbook
    book = load_workbook(path, read_only=True, data_only=False)
    try:
        rows = list(book.active.values)
        assert [row[1] for row in rows[1:]] == [12, 13], rows
        return [row[0] for row in rows[1:]]
    finally:
        book.close()


def styles(path):
    with ZipFile(path) as package:
        assert package.testzip() is None
    if path.suffix == ".xlsx":
        from openpyxl import load_workbook
        from openpyxl.cell.rich_text import CellRichText, TextBlock
        def spans(value):
            assert isinstance(value, CellRichText)
            return [[str(item), isinstance(item, TextBlock) and bool(item.font.b),
                     isinstance(item, TextBlock) and bool(item.font.i)] for item in value if str(item)]
        book = load_workbook(path, rich_text=True)
        try:
            assert spans(book.active["B1"].value) == [
                ["Eco ", True, False], ["Eco ", False, True], ["cierre", False, False]]
            return spans(book.active["A1"].value)
        finally:
            book.close()
    if path.suffix == ".docx":
        from docx import Document
        runs = Document(path).paragraphs[0].runs
    else:
        assert path.suffix == ".pptx"
        from pptx import Presentation
        runs = Presentation(path).slides[0].shapes[0].text_frame.paragraphs[0].runs
    return [[run.text, bool(run.font.bold), bool(run.font.italic)] for run in runs if run.text]


root = Path(sys.argv[1])
suffix = sys.argv[2]
assert suffix in ("docx", "pptx", "xlsx")
if sys.argv[3:] == ["styles"]:
    print(json.dumps([styles(root / f"style-{i}.{suffix}") for i in range(3)]))
    sys.exit(0)
for name in ("original", "reviewed", "filtered"):
    values = blocks(root / f"{name}.{suffix}")
    print(json.dumps([v for v in values if v and "onda " in v], ensure_ascii=False))
