"""Check the selected occurrence with an independent reader and renderer."""
import sys
from pathlib import Path

import fitz

root = Path(sys.argv[1])
with fitz.open(root / "source.pdf") as source, fitz.open(root / "copy.pdf") as copy:
    original, output = source[1], copy[0]
    assert len(copy) == 2 and len(source) == 3
    assert original.get_text() == output.get_text()
    assert output.rotation == 90 and not list(original.annots())
    first, second = output.search_for("Lima")
    mark, = list(output.annots())
    assert mark.type[1] == "Highlight" and mark.info["content"] == "Confirmar el destino"
    xs, ys = zip(*mark.vertices)
    box = fitz.Rect(min(xs), min(ys), max(xs), max(ys))
    assert not first.intersects(box) and abs(box.x0 - second.x0) < .1 and abs(box.x1 - second.x1) < .1
    # Verify the body actually gets painted, independently of annotation coordinates.
    before = output.get_pixmap(annots=False)
    after = output.get_pixmap(annots=True)
    for term, painted in [(first, False), (second, True)]:
        pixels = (term * output.rotation_matrix).irect
        changed = sum(before.pixel(x, y) != after.pixel(x, y)
                      for y in range(pixels.y0, pixels.y1) for x in range(pixels.x0, pixels.x1))
        assert changed > 800 if painted else changed == 0, (term, changed)
    after.save(root / "highlighted-result.png")
