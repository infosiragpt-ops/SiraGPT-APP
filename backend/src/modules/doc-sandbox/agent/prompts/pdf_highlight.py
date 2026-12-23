"""Apply preselected native annotations. Arguments are data, never Python code."""


def write_highlights(source, destination, edits):
    from pathlib import Path
    from pypdf import PdfReader, PdfWriter
    from pypdf.annotations import Highlight
    from pypdf.generic import ArrayObject, FloatObject, NameObject, TextStringObject

    if Path(source).resolve() == Path(destination).resolve():
        raise ValueError('Use a new output path')
    colors = {'amber': 'ffd100', 'blue': '2ea3ff', 'mint': '2bd982'}
    reader = PdfReader(str(source), strict=True)
    writer = PdfWriter()
    writer.clone_document_from_reader(reader)
    try:
        for edit in edits:
            if edit['kind'] != 'pdf_highlight' or not 1 <= edit['page'] <= len(reader.pages):
                raise ValueError('Unsupported annotation')
            x1, y1, x2, y2 = edit['rect']
            quad = [x1, y2, x2, y2, x1, y1, x2, y1]
            annotation = Highlight(
                rect=(x1, y1, x2, y2), quad_points=ArrayObject(FloatObject(n) for n in quad),
                highlight_color=colors[edit['color']], printing=True,
            )
            annotation[NameObject('/Contents')] = TextStringObject(edit['comment'])
            writer.add_annotation(page_number=edit['page'] - 1, annotation=annotation)
        with Path(destination).open('xb') as stream:
            writer.write(stream)
    finally:
        writer.close()
