"""Open the synthetic document generation bank independently of the JS writers."""
from collections import Counter
import csv
import hashlib
from io import BytesIO
import json
from pathlib import Path
import sys
from zipfile import ZipFile

import fitz
from docx import Document
from lxml import html
from openpyxl import load_workbook
from pptx import Presentation


def check_file(path, kind, stats):
    if kind in ('docx', 'pptx', 'xlsx'):
        with ZipFile(path) as archive:
            assert archive.testzip() is None, 'bad CRC'
    if kind == 'docx':
        doc = Document(path)
        assert doc.paragraphs and doc.tables
        assert any(p.text.strip() for p in doc.paragraphs)
        stats['Word tables'] += len(doc.tables)
    elif kind == 'xlsx':
        book = load_workbook(path, data_only=False)
        assert book.sheetnames
        formulas = sum(cell.data_type == 'f' for ws in book for row in ws for cell in row)
        assert formulas
        stats['Excel formulas'] += formulas
        stats['Excel sheets'] += len(book.sheetnames)
        book.close()
    elif kind == 'pptx':
        deck = Presentation(path)
        assert len(deck.slides) >= 2
        for slide in deck.slides:
            assert slide.has_notes_slide
            assert any(shape.has_text_frame and shape.text.strip() for shape in slide.shapes)
            for shape in slide.shapes:
                if shape.has_chart:
                    stats['PowerPoint charts'] += 1
                    assert tuple(shape.chart.series[0].values) == (0, 17, 12)
        stats['PowerPoint slides'] += len(deck.slides)
        with ZipFile(path) as archive:
            for member in archive.namelist():
                if member.startswith('ppt/embeddings/') and member.endswith('.xlsx'):
                    book = load_workbook(BytesIO(archive.read(member)))
                    assert list(book.active.values)[1:] == [('Sur', 0), ('Norte', 17), ('Centro', 12)]
                    stats['Embedded Excel files'] += 1
                    book.close()
    elif kind == 'pdf':
        with fitz.open(path) as pdf:
            assert not pdf.is_repaired and len(pdf)
            for page in pdf:
                assert page.get_text().strip()
                image = page.get_pixmap(matrix=fitz.Matrix(.4, .4), colorspace=fitz.csGRAY)
                assert min(image.samples) < 210
            stats['PDF pages'] += len(pdf)
    elif kind == 'html':
        tree = html.fromstring(path.read_bytes())
        assert tree.xpath('//h1') and tree.xpath('//table//tr')
    elif kind == 'md':
        text = path.read_text('utf-8')
        assert text.lstrip().startswith('# ') and '\n|' in text
    elif kind == 'csv':
        with path.open(encoding='utf-8-sig', newline='') as stream:
            rows = list(csv.reader(stream, strict=True))
        assert len(rows) >= 2 and len(rows[0]) >= 2 and len(set(map(len, rows))) == 1
        stats['CSV rows'] += len(rows)
    else:
        raise ValueError(kind)


def main(root):
    root = root.resolve(strict=True)
    rows = json.loads((root / 'results.json').read_text(encoding='utf-8'))['rows']
    assert len(rows) == 100 == len({row['id'] for row in rows}) == len({row['filePath'] for row in rows})
    files, stats, failures = Counter(), Counter(), []
    for row in rows:
        path = Path(row['filePath']).resolve(strict=True)
        assert path.parent == root / 'files' and path.suffix == '.' + row['format']
        try:
            assert hashlib.sha256(path.read_bytes()).hexdigest() == row['sha256']
            check_file(path, row['format'], stats)
            files[row['format']] += 1
        except Exception as exc:
            tb = exc.__traceback__
            while tb.tb_next:
                tb = tb.tb_next
            failures.append((row['id'], type(exc).__name__, tb.tb_lineno))
    print(json.dumps({'opened': files, 'checks': stats, 'failures': failures}, ensure_ascii=False))
    if failures or stats['PowerPoint charts'] != 1 or stats['Embedded Excel files'] != 1:
        raise SystemExit(1)


if __name__ == '__main__':
    if not __debug__:
        raise SystemExit('Run without -O')
    main(Path(sys.argv[1]))
