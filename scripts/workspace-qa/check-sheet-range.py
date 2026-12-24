"""Read native types/formulas and separately check the Calc computation."""
import sys
from pathlib import Path
from openpyxl import load_workbook

home = Path(sys.argv[1])
before = load_workbook(home / "source.xlsx")
after = load_workbook(home / "ventas.xlsx")
assert before.sheetnames == after.sheetnames == ["Ventas", "Ventas 2"]
assert list(before["Ventas 2"].values) == list(after["Ventas 2"].values)
assert before["Ventas"]["A3"].value == "Norte"
sheet = after["Ventas"]
assert sheet["A2"].value == "Norte"
assert sheet["A3"].data_type == "s" and sheet["A3"].value == "=1+2"
assert sheet["A4"].data_type == "s" and sheet["A4"].value == "0012"
assert sheet["C3"].number_format == "0.00"
assert sheet.auto_filter.ref == "A1:D12"
for row, units, amount in [(2, 3, 2.25), (3, 5, 3), (4, 7, 6)]:
    assert sheet[f"B{row}"].value == units and sheet[f"B{row}"].data_type == "n"
    assert sheet[f"C{row}"].value == amount and sheet[f"C{row}"].data_type == "n"
    assert sheet[f"D{row}"].value == f"=ROUND(B{row}*C{row},2)"
    assert sheet[f"D{row}"].data_type == "f"
assert list(sheet.values)[4:] == list(before["Ventas"].values)[4:]
result = load_workbook(home / "checked" / "ventas.xlsx", data_only=True)
calc = result["Ventas"]
assert calc["A3"].value == "=1+2" and calc["A4"].value == "0012"
assert [calc["D2"].value, calc["D3"].value, calc["D4"].value] == [6.75, 15, 42]
print("OK")
