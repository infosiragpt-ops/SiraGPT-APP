"""Check the synthetic XLSX exported from the row editor independently."""
from pathlib import Path
import sys

from openpyxl import load_workbook

source, calculated = map(Path, sys.argv[1:])
book = load_workbook(source)
assert book.sheetnames == ["Ventas", "Archivo"]
sheet = book.worksheets[0]
assert sheet.auto_filter.ref == "A1:D4"
assert list(sheet.values) == [
    ("Código", "Precio", "Cantidad", "Importe"),
    ("001", 10, 3, 30),
    ("002", 12.5, 2, "=B3*C3"),
    ("=1+2", 9, 4, "=B4*C4"),
]
assert sheet["A4"].data_type == "s"
assert sheet["D4"].data_type == "f"
assert list(book.worksheets[1].values) == [("Zona", "Total"), ("Sur", 120)]
assert book.worksheets[1]["A2"].font.bold
assert book.calculation.fullCalcOnLoad
book.close()
values = load_workbook(calculated, data_only=True)
assert [values["Ventas"][cell].value for cell in ("D3", "D4")] == [25, 36]
assert values["Ventas"]["A4"].value == "=1+2"
values.close()
