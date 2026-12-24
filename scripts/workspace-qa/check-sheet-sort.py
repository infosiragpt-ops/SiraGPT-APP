"""Compare the native output, then both files after a separate Calc save."""
from pathlib import Path
import sys
from openpyxl import load_workbook

home = Path(sys.argv[1])
order = [0, 4, 3, 5, 2, 1]


def records(book, name):
    return [[(cell.data_type, cell.value) for cell in row] for row in book[name].rows]


source = load_workbook(home / "source.xlsx")
original = records(source, "Visitas")
assert original[4][2] == ("s", "=1+2") and original[3][2] == ("s", "003")
for folder in (home, home / "checked"):
    before = load_workbook(folder / "source.xlsx")
    after = load_workbook(folder / "sorted.xlsx")
    assert before.sheetnames == after.sheetnames == ["Visitas", "Otra"]
    assert records(before, "Otra") == records(after, "Otra")
    rows = records(before, "Visitas")
    assert records(after, "Visitas") == [rows[i] for i in order]
    assert after["Visitas"].auto_filter.ref == "A1:D6"
    for i, row in enumerate(rows[1:], start=1):
        assert row[:3] == original[i][:3]
        boolean = original[i][3]
        assert boolean[0] == "b"
        # Some Calc builds serialize boolean cells as constant formulas.
        # The raw download must still use a native boolean. A converter
        # difference is allowed only when observed in the source control.
        if folder == home or row[3][0] == "b":
            assert row[3] == boolean
        else:
            assert row[3] == ("f", "=TRUE()" if boolean[1] else "=FALSE()")
    for path, indices in [("source", range(6)), ("sorted", order)]:
        view = load_workbook(folder / (path + ".xlsx"), data_only=True)
        assert records(view, "Visitas") == [original[i] for i in indices]
        assert records(view, "Otra") == original
print("Verified stable records in both copies")
