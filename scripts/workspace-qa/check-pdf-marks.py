"""Open the original and copy with an independent PDF reader."""
from pathlib import Path
import sys
import fitz

root = Path(sys.argv[1])
with fitz.open(root / "source.pdf") as original, fitz.open(root / "copy.pdf") as copy:
    assert len(original) == 3 and len(copy) == 2
    page = copy[0]
    old = original[1]
    assert page.get_text() == old.get_text()
    assert page.cropbox == old.cropbox and page.rotation == 90
    assert original[2].get_text() == copy[1].get_text()
    assert not original.has_annots()
    assert copy[1].first_annot is None
    highlights = list(page.annots())
    assert len(highlights) == 1
    mark = highlights[0]
    assert mark.type[1] == "Highlight"
    assert mark.info["content"] == "Verificar la segunda cifra 🧭."
    xs, ys = zip(*mark.vertices)
    region = fitz.Rect(min(xs), min(ys), max(xs), max(ys))
    first, second = page.search_for("Meta de ventas")
    assert second.tl in region and second.br in region, (region, second)
    assert not first.intersects(region)
    # Search and vertices are in unrotated space. Raster samples are in
    # rotated, cropped space. Native appearance must work with annotations on.
    base, marked = page.get_pixmap(annots=False), page.get_pixmap(annots=True)
    assert base.samples != marked.samples
    for y, expected in [(first.y0, False), (second.y0, True)]:
        p = fitz.Point(225, y + 3) * page.rotation_matrix
        assert base.pixel(int(p.x), int(p.y)) == (255, 255, 255)
        r, g, b = marked.pixel(int(p.x), int(p.y))
        if expected:
            assert g > r + 35 and g > b + 12, (r, g, b)
        else:
            assert r == g == b == 255
    marked.save(root / "native-highlight.png")
