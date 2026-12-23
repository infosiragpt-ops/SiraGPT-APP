"""Offline regression fixtures for appending a native XLSX worksheet."""
from pathlib import Path
import sys
import tempfile
import unittest
from zipfile import ZipFile

from lxml import etree
from openpyxl import Workbook, load_workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.comments import Comment

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src/services/agent-runner"))
import sira_office as office


def add(name="Resumen"):
    return {"op": "add_sheet", "sheet": name, "values": [
        ["Código", "Unidades", "Total", "Visible", "Literal"],
        ["008", 4, None, False, "=A9"],
        ["009", 7, None, True, "  A & B  "],
    ]}


class AddSheet(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.src = Path(tmp.name) / "ventas.xlsx"
        self.dst = self.src.with_name("copia.xlsx")
        book = Workbook()
        base = book.active
        base.title = "Datos"
        base.append(["Zona", "Unidades"])
        base.append(["Lima", 4])
        base.append(["Tacna", 7])
        base.auto_filter.ref = "A1:B3"
        base["B2"].number_format = "0.00"
        base["A1"].comment = Comment("Conservar", "QA")
        chart = BarChart()
        chart.add_data(Reference(base, min_col=2, min_row=1, max_row=3), titles_from_data=True)
        base.add_chart(chart, "D2")
        book.create_sheet("Balance")["A1"] = "=SUM(Datos!B2:B3)"
        book.active = 1
        for idx, state in enumerate(("hidden", "veryHidden")):
            tab = book.create_sheet(("Interna", "Archivo")[idx])
            tab.sheet_state = state
            tab["A1"] = "Oculto"
        locked = book.create_sheet("Edición cerrada")
        locked["A1"] = 15
        locked.protection.sheet = True
        book.save(self.src)
        self.original = self.src.read_bytes()

    def edit(self, *ops, partial=False):
        return office.edit(str(self.src), str(self.dst), list(ops), partial=partial)

    def reject(self, *ops):
        before = self.dst.read_bytes() if self.dst.exists() else None
        result = self.edit(*ops)
        self.assertFalse(result["written"], result)
        self.assertFalse(result["ok"])
        self.assertNotIn("error interno", str(result["errors"]))
        self.assertEqual(self.dst.read_bytes() if self.dst.exists() else None, before)
        self.assertEqual(self.src.read_bytes(), self.original)

    def test_types_and_local_and_cross_sheet_formulas_without_rewriting_old_tabs(self):
        name = "O'Brien & Sur"
        result = self.edit(add(name), {
            "op": "fill_formula", "sheet": name, "range": "C2:C3", "formula": "=B2*Datos!B2",
        })
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["applied"][0]["range"], "A1:E3")
        self.assertEqual(result["applied"][1]["changed"], 2)
        self.assertEqual(self.src.read_bytes(), self.original)
        with ZipFile(self.src) as before, ZipFile(self.dst) as after:
            self.assertEqual(set(after.namelist()) - set(before.namelist()), {"xl/worksheets/sheet6.xml"})
            self.assertEqual({path for path in before.namelist() if before.read(path) != after.read(path)},
                             {"xl/workbook.xml", "xl/_rels/workbook.xml.rels", "[Content_Types].xml"})
        book = load_workbook(self.dst)
        self.assertEqual(book.sheetnames, ["Datos", "Balance", "Interna", "Archivo", "Edición cerrada", name])
        self.assertEqual(book.active.title, "Balance")
        self.assertEqual(book["Balance"]["A1"].value, "=SUM(Datos!B2:B3)")
        self.assertEqual(book["Interna"].sheet_state, "hidden")
        self.assertEqual(book["Archivo"].sheet_state, "veryHidden")
        self.assertTrue(book["Edición cerrada"].protection.sheet)
        self.assertEqual(len(book["Datos"]._charts), 1)
        self.assertEqual(book["Datos"]["A1"].comment.text, "Conservar")
        tab = book[name]
        self.assertEqual(tab.auto_filter.ref, "A1:E3")
        self.assertEqual(tab.freeze_panes, "A2")
        self.assertEqual([cell.data_type for cell in tab[2]], ["s", "n", "f", "b", "s"])
        self.assertEqual(list(tab.values)[1:], [("008", 4, "=B2*Datos!B2", False, "=A9"),
                                                ("009", 7, "=B3*Datos!B3", True, "  A & B  ")])
        check = office.xlsx_inspect(office.OfficePackage(str(self.dst)), sheet=name, area="C2:E2")
        cells = check["sheets"][0]["cells"]
        self.assertEqual(cells[0]["formula"], "=B2*Datos!B2")
        self.assertEqual(cells[-1]["value"], "=A9")
        self.assertNotIn("formula", cells[-1])

    def test_bad_names_and_hidden_collisions(self):
        for name in ["iNterNA", "Ａrchivo", "DATOS", "History", "A" * 32, "😀" * 16, "A:B",
                     "'x", "x'", " ", "a ", "X\x01", "[Total]", "_x0041_", 0, None]:
            with self.subTest(name=name):
                self.reject(add(name))
        self.reject(add("Novedad"), add("novedad"))

    def test_no_silent_truncation_or_formula_coercion(self):
        for rows in [[], [[]], [None], [[None, ""]], [[1], [2, 3]], [[{"formula": "=1"}]],
                     [[float("inf")]], [[10**16]], [["_x0041_"]], [["\x07"]], [["x" * 32768]], [[1]] * 5001]:
            with self.subTest(kind=type(rows).__name__, count=len(rows)):
                self.reject({**add(), "values": rows})
        self.reject({**add(), "formula": "=A1"})
        result = self.edit({**add(), "values": [[1] * 25] * 200})
        self.assertTrue(result["ok"], result)
        self.assertEqual(load_workbook(self.dst)["Resumen"]["Y200"].value, 1)

    def test_failed_batch_keeps_last_destination_and_partial_mode_leaves_no_ghost_tab(self):
        self.assertTrue(self.edit(add("Anterior"))["ok"])
        self.reject(add(), {"op": "set_range", "sheet": "Resumen", "range": "B2", "values": [[100]]})
        self.reject(add(), {"op": "fill_formula", "sheet": "Resumen", "range": "C2", "formula": "=Otra!B2"})
        result = self.edit(add("Primera"), {**add("Fallida"), "values": [["A", "_x0003_"]]},
                           add("Última"), partial=True)
        self.assertFalse(result["ok"])
        self.assertTrue(result["written"])
        self.assertEqual(load_workbook(self.dst).sheetnames[-2:], ["Primera", "Última"])
        self.assertEqual(self.src.read_bytes(), self.original)

    def test_declines_structure_locks_signatures_ambiguous_ids_and_unsupported_features(self):
        pristine = self.original
        for guard in ("protection", "signature", "duplicate_id", "duplicate_target", "calc_chain", "pivot", "sheet_limit"):
            with self.subTest(guard=guard):
                self.src.write_bytes(pristine)
                pkg = office.OfficePackage(str(self.src))
                book = pkg.xml("xl/workbook.xml")
                sheets = book.find(office.S("sheets"))
                if guard == "protection":
                    lock = book.find(office.S("workbookProtection"))
                    if lock is None:
                        lock = etree.SubElement(book, office.S("workbookProtection"))
                    lock.set("lockStructure", "1")
                elif guard == "signature":
                    office._pkg_add_part(pkg, "_xmlsignatures/sig1.xml", b"<sign/>")
                elif guard == "duplicate_id":
                    sheets[1].set("sheetId", sheets[0].get("sheetId"))
                elif guard == "duplicate_target":
                    rels = pkg.xml("xl/_rels/workbook.xml.rels")
                    rels[1].set("Target", rels[0].get("Target"))
                    pkg.touch("xl/_rels/workbook.xml.rels")
                elif guard == "calc_chain":
                    office._pkg_add_part(pkg, "xl/calcChain.xml", b"<calcChain/>")
                elif guard == "pivot":
                    etree.SubElement(book, office.S("pivotCaches"))
                elif guard == "sheet_limit":
                    for i in range(len(sheets), 32):
                        etree.SubElement(sheets, office.S("sheet"), name=str(i), sheetId=str(i + 1))
                pkg.touch("xl/workbook.xml")
                pkg.save(str(self.src))
                self.original = self.src.read_bytes()
                self.reject(add())


if __name__ == "__main__":
    unittest.main()
