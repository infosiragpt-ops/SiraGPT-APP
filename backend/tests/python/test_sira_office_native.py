"""Independent readback of native edits on synthetic files, including ordered batches."""
from hashlib import sha256
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from zipfile import ZipFile

from lxml import etree
from docx import Document
from openpyxl import Workbook,load_workbook
from openpyxl.styles import Font
from openpyxl.worksheet.table import Table
from openpyxl.comments import Comment
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.enum.shapes import MSO_SHAPE, MSO_SHAPE_TYPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Mm
from pptx.opc.constants import RELATIONSHIP_TYPE as RT

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src/services/agent-runner"))
import sira_office as office


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def ledger(path):
    wb = Workbook()
    wb.active.title = "Inicio"
    wb.active["A1"] = "Conservar"
    ws = wb.create_sheet("1")
    ws.append(["Zona", "Unidades", "Precio", "Venta", "Impuesto"])
    ws.append(["Centro", 2, 6, None, None])
    ws.append(["Norte", 3, 11, None, None])
    ws.append(["Sur", 4, 8, None, None])
    ws["C3"].font = Font(bold=True, color="123456")
    ws["C3"].number_format = "#,##0.00"
    ws["F1"] = 0.18
    ws["G1"] = True
    ws["H1"] = 1
    ws["G2"] = "=C2"
    ws["I1"] = "1"
    ws["D3"].number_format = "0.00"
    ws["A3"].comment = Comment("Mantener", "QA")
    ws.merge_cells("J3:K3")
    ws["J3"] = "Grupo"
    wb.create_sheet("O'Brien! Plan")["C2"] = 4
    wb.save(path)


def phrase_deck():
    from pptx.util import Pt
    from pptx.dml.color import RGBColor
    deck = Presentation()
    deck.slide_width = Mm(254)
    deck.slide_height = Mm(143)
    slide = deck.slides.add_slide(deck.slide_layouts[6])
    def box(name, y, height):
        shape = slide.shapes.add_textbox(Mm(18), Mm(y), Mm(220), Mm(height))
        shape.name = name
        return shape.text_frame
    def span(p, value, size=23, color="193558"):
        r = p.add_run()
        r.text = value
        r.font.name = "Liberation Sans"
        r.font.size = Pt(size)
        r.font.color.rgb = RGBColor.from_string(color)
        return r
    span(box("Nombre", 15, 19).paragraphs[0], "Avance del informe", 32).font.bold = True
    frame = box("Plan", 41, 79)
    lines = [("Arequipa", "200 encuestas"), ("Lima", "340 encuestas"), ("Tacna", "170 encuestas")]
    for i, (name, count) in enumerate(lines):
        p = frame.add_paragraph() if i else frame.paragraphs[0]
        p.space_after = Pt(20)
        span(p, name+"    ·    En rev")
        span(p, "isión    ·    "+count)
    slide.notes_slide.notes_text_frame.text = "En revisión"
    return deck


def deck(path, *, notes=None, chart=False):
    doc = Presentation()
    slide = doc.slides.add_slide(doc.slide_layouts[6])
    slide.shapes.add_textbox(Mm(10), Mm(8), Mm(135), Mm(18)).text = "Balance 2024"
    if notes is not None:
        slide.notes_slide.notes_text_frame.text = notes
    if chart:
        series = CategoryChartData()
        series.categories = ["A", "B"]
        series.add_series("Costa", (7, 13))
        slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Mm(10), Mm(38), Mm(112), Mm(95), series)
    doc.save(path)


def slide_data(path):
    return [(slide.shapes[0].text,
             slide.notes_slide.notes_text_frame.text if slide.has_notes_slide else None)
            for slide in Presentation(path).slides]


class NativeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="sira-office-native-")
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.src = self.base / "entrada.pptx"
        self.dst = self.base / "salida.pptx"

    def apply(self, ops, *, invalid=False, **kw):
        original = digest(self.src)
        before = self.dst.read_bytes() if self.dst.exists() else None
        res = office.edit(str(self.src), str(self.dst), ops, **kw)
        self.assertEqual(digest(self.src), original)
        self.assertEqual(res["ok"], not invalid, res)
        self.assertEqual(res["written"], not invalid, res)
        if invalid:
            self.assertEqual(self.dst.read_bytes() if self.dst.exists() else None, before)
            self.assertNotIn("error interno", res["errors"][0]["error"])
        else:
            with ZipFile(self.dst) as z:
                self.assertIsNone(z.testzip())
                self.assertEqual(len(z.namelist()), len(set(z.namelist())))
                for name in z.namelist():
                    if name.endswith((".xml", ".rels")):
                        etree.fromstring(z.read(name))
        return res

    def test_duplicates_see_pending_edits_and_own_their_notes_and_chart_workbooks(self):
        deck(self.src, notes="Análisis\nT2", chart=True)
        result = self.apply([
            {"op": "replace_text", "find": "2024", "replace": "2026"},
            {"op": "duplicate_slide", "slide": 1},
            {"op": "replace_text", "find": "2026", "replace": "2027", "slide": 1},
            {"op": "duplicate_slide", "slide": 1},
        ])
        self.assertEqual(slide_data(self.dst), [("Balance " + y, "Análisis\nT2") for y in ("2027", "2026", "2027")])
        doc = Presentation(self.dst)
        notes, workbooks, charts = set(), set(), set()
        for sl in doc.slides:
            self.assertIs(sl.notes_slide.part.part_related_by(RT.SLIDE), sl.part)
            notes.add(sl.notes_slide.part.partname)
            chart = sl.shapes[1].chart
            charts.add(chart.part.partname)
            xlsx = chart.part.chart_workbook.xlsx_part
            workbooks.add(xlsx.partname)
            self.assertEqual(load_workbook(io.BytesIO(xlsx.blob)).active["B3"].value, 13)
        self.assertEqual((len(notes), len(charts), len(workbooks)), (3, 3, 3))
        for name in notes | charts | workbooks:
            if not name.endswith("1.xml") and not name.endswith("1.xlsx"):
                self.assertIn(name[1:], result["changed_parts"])
        with ZipFile(self.src) as original, ZipFile(self.dst) as final:
            for name in original.namelist():
                if name.startswith(("ppt/notes", "ppt/theme", "ppt/slideMaster", "ppt/slideLayout", "ppt/charts")):
                    self.assertEqual(original.read(name), final.read(name), name)

    def test_templates_keep_requested_notes_and_remove_sample_notes(self):
        deck(self.src, notes="Muestra privada")
        original = digest(self.src)
        result = office.build_from_template(str(self.src), str(self.dst), cover=False, outline=[
            {"title": "Indicadores", "body": "Ingresos", "notes": "Explicar el mapa."},
        ], closing={"title": "Cierre", "notes": "Abrir preguntas."})
        self.assertEqual(digest(self.src), original)
        self.assertEqual(result["warnings"], [])
        self.assertEqual([n for _, n in slide_data(self.dst)], ["Explicar el mapa.", "Abrir preguntas."])
        with ZipFile(self.dst) as z:
            self.assertFalse(any(b"Muestra privada" in z.read(name) for name in z.namelist()))

    def test_adds_the_first_notes_master_and_reuses_it_with_independent_slides(self):
        deck(self.src)
        base = "Desarrollo → 2026\n\nPresupuesto de I+D"
        result = self.apply([
            {"op": "set_slide_notes", "slide": 1, "text": base},
            {"op": "duplicate_slide", "slide": 1, "notes": "Copia"},
            {"op": "add_slide", "title": "Control", "notes": "Tercer texto."},
            {"op": "set_slide_notes", "slide": 1, "text": "Próximo paso", "append": True, "expected_text": base},
            {"op": "set_slide_notes", "slide": 2, "text": "Copia ensayada", "expected_text": "Copia"},
            {"op": "move_slide", "slide": 3, "position": 1},
        ])
        saved = Presentation(self.dst)
        self.assertEqual([n for _, n in slide_data(self.dst)], ["Tercer texto.", base + "\nPróximo paso", "Copia ensayada"])
        masters = set()
        for slide in saved.slides:
            self.assertIs(slide.notes_slide.part.part_related_by(RT.SLIDE), slide.part)
            masters.add(slide.notes_slide.part.part_related_by(RT.NOTES_MASTER).partname)
        self.assertEqual(len(masters), 1)
        self.assertIn(next(iter(masters))[1:], result["changed_parts"])
        with ZipFile(self.src) as initial, ZipFile(self.dst) as final:
            for name in initial.namelist():
                if name.startswith(("ppt/theme", "ppt/slideMaster", "ppt/slideLayout", "ppt/slides/slide")):
                    self.assertEqual(initial.read(name), final.read(name), name)
        info = office.inspect(str(self.dst), query="PRÓXIMO PASO")
        self.assertEqual(len(info["slides"]), 1)
        self.assertEqual(info["slides"][0]["n"], 2)
        self.assertFalse(info["slides"][0]["notes_truncated"])

    def test_note_only_edit_preserves_other_parts_and_reports_a_semantic_change(self):
        deck(self.src, notes="A\n\nZ")
        text = "Primera\n intermedia \nZ\n\nNueva línea\núltima"
        result = self.apply([{"op": "set_slide_notes", "slide": 1, "text": text}])
        self.assertEqual(result["changed_parts"], ["ppt/notesSlides/notesSlide1.xml"])
        self.assertEqual(slide_data(self.dst), [("Balance 2024", text)])
        changes = office.semantic_changes(str(self.src), str(self.dst))
        self.assertEqual([v["type"] for v in changes], ["notas del orador"])
        with ZipFile(self.src) as initial, ZipFile(self.dst) as final:
            for name in initial.namelist():
                if name not in result["changed_parts"]:
                    self.assertEqual(initial.read(name), final.read(name), name)
        same = self.apply([{"op": "set_slide_notes", "slide": 1, "text": "A\n\nZ"}])
        self.assertEqual(same["changed_parts"], [])
        self.apply([{"op": "set_slide_notes", "slide": 1, "text": ""}])
        self.assertEqual(slide_data(self.dst), [("Balance 2024", "")])

    def test_rejects_stale_or_invalid_notes_without_overwriting_an_earlier_version(self):
        deck(self.src, notes="Borrador")
        self.apply([{"op": "set_slide_notes", "slide": 1, "text": "Versión confirmada"}])
        for args in ({}, {"text": None}, {"text": "x" * 16001}, {"text": "A\0B"}, {"text": "a", "append": 1},
                     {"text": "X", "expected_text": "Primera"}, {"text": "x", "slide": 0}):
            with self.subTest(args=str(args)[:48]):
                self.apply([{"op": "duplicate_slide", "slide": 1}, {"op": "set_slide_notes", "slide": 1, **args}],
                           invalid=True)
        self.assertEqual(slide_data(self.dst), [("Balance 2024", "Versión confirmada")])

    def test_checks_actual_notes_even_when_visible_text_would_satisfy_the_request(self):
        deck(self.src, notes="A pie de página")
        pkg = office.OfficePackage(str(self.src))
        spec = {"slide": 1, "text": "A pie de página"}
        self.assertTrue(office._notes_checks(pkg, [spec])[0]["ok"])
        for bad in ([], None, [spec, spec], [{**spec, "text": "Balance 2024"}], [{**spec, "text": None}],
                    [{**spec, "slide": True}], [{**spec, "slide": 2}], [{**spec, "extra": "x"}]):
            with self.subTest(case=bad):
                self.assertFalse(all(r["ok"] for r in office._notes_checks(pkg, bad)))
        self.assertFalse(office._notes_checks(None, [spec])[0]["ok"])

    def test_duplicates_preserve_global_and_existing_fills_but_respect_scoped_background_changes(self):
        deck(self.src)
        scoped = {"op": "set_slide_background", "slide": 1, "color": "DE6723"}
        duplicate = {"op": "duplicate_slide", "slide": 1}
        self.apply([{"op": "set_slide_background", "slides": "all", "color": "112233"}, scoped, duplicate,
                    {**duplicate, "include_scoped_background": True}])
        colors = lambda: [str(s.background.fill.fore_color.rgb) for s in Presentation(self.dst).slides]
        self.assertEqual(colors(), ["DE6723", "112233", "DE6723"])
        self.src, self.dst = self.dst, self.base / "new.pptx"
        self.apply([duplicate])
        self.assertEqual(colors(), ["DE6723", "112233", "DE6723", "DE6723"])
        self.apply([scoped, {"op": "set_slide_background", "slides": "all", "color": "334455"}, duplicate])
        self.assertEqual(colors(), ["334455"] * 4)

    def test_editable_textboxes_and_shapes_keep_geometry_format_and_layer_order(self):
        deck(self.src, notes="No tocar")
        card = {"op": "insert_shape", "slide": 1, "name": "Indicador", "preset": "roundRect",
                "x_mm": 20.5, "y_mm": 46, "w_mm": 84, "h_mm": 28, "fill": "#12387A",
                "line_color": "203A8A", "line_width_pt": 1.5, "text": "2024", "bold": True, "size_pt": 20,
                "alt": "Indicador de demanda"}
        caption = {"op": "insert_textbox", "slide": 1, "name": "Conclusión", "text": "Evolución\npor zona",
                   "x_mm": 116, "y_mm": 46, "w_mm": 83, "h_mm": 31, "align": "center", "valign": "middle",
                   "font": "Liberation Sans", "color": "214378", "italic": True, "size_pt": 18}
        res = self.apply([card, caption,
                          {"op": "set_geometry", "slide": 1, "shape": "Indicador", "dx_mm": 2.25},
                          {"op": "set_shape_text", "slide": 1, "shape": "Indicador", "text": "2026"},
                          {"op": "insert_shape", "slide": 1, "name": "Fondo", "preset": "ellipse",
                           "x_mm": 11, "y_mm": 39, "w_mm": 96, "h_mm": 48,
                           "fill": "E6F1FC", "before_shape": "Indicador"}])
        self.assertEqual(res["changed_parts"], ["ppt/slides/slide1.xml"])
        slide = Presentation(self.dst).slides[0]
        self.assertEqual(slide.notes_slide.notes_text_frame.text, "No tocar")
        self.assertEqual([s.name for s in slide.shapes][1:], ["Fondo", "Indicador", "Conclusión"])
        ids = [s.shape_id for s in slide.shapes]
        self.assertEqual(len(ids), len(set(ids)))
        _, _, shape, text = list(slide.shapes)
        self.assertEqual(shape.shape_id, int(res["applied"][0]["id"]))
        self.assertEqual(shape.text, "2026")
        self.assertEqual(str(shape.fill.fore_color.rgb), "12387A")
        self.assertEqual(str(shape.line.color.rgb), "203A8A")
        self.assertAlmostEqual(shape.line.width.pt, 1.5)
        self.assertEqual((shape.left.mm, shape.top.mm, shape.width.mm, shape.height.mm), (22.75, 46, 84, 28))
        style = shape.text_frame.paragraphs[0].runs[0].font
        self.assertTrue(style.bold)
        self.assertEqual(style.size.pt, 20)
        self.assertEqual(str(style.color.rgb), "FFFFFF")
        self.assertEqual(text.text, caption["text"])
        self.assertEqual(text.shape_type, MSO_SHAPE_TYPE.TEXT_BOX)
        self.assertEqual(shape.auto_shape_type, MSO_SHAPE.ROUNDED_RECTANGLE)
        self.assertEqual(text.text_frame.vertical_anchor, MSO_ANCHOR.MIDDLE)
        for p in text.text_frame.paragraphs:
            self.assertEqual(p.alignment, PP_ALIGN.CENTER)
            self.assertEqual(p.runs[0].font.name, "Liberation Sans")
            self.assertTrue(p.runs[0].font.italic)
        data = office.inspect(str(self.dst), query="Indicador")["slides"][0]["shapes"]
        self.assertEqual(len(data), 1)
        self.assertEqual(data[0]["alt"], card["alt"])
        self.assertEqual(data[0]["x_mm"], 22.75)
        self.assertEqual(data[0]["preset"], "roundRect")
        self.assertEqual(slide_data(self.src), [("Balance 2024", "No tocar")])

    def test_rejects_invisible_ambiguous_invalid_and_off_slide_additions(self):
        deck(self.src)
        start = {"op": "insert_shape", "name": "Tarjeta", "slide": 1, "x_mm": 30, "y_mm": 61, "w_mm": 76, "h_mm": 46,
                 "fill": "1F4560", "preset": "rect"}
        for bad in ({"x_mm": -1}, {"w_mm": 400}, {"h_mm": 0}, {"x_mm": float("nan")}, {"w_mm": "20"},
                    {"y_mm": True}, {"size_pt": 0}, {"fill": "#aaa"}, {"fill": "none"}, {"name": "Tarjeta"},
                    {"before_shape": "Ausente"}, {"preset": "noSuchGeometry"}, {"line_width_pt": 48},
                    {"op": "insert_textbox", "text": ""}, {"align": "edge"}, {"bold": "true"},
                    {"text": "\u0000"}, {"text": "a" * 5001}, {"name": "2"}):
            with self.subTest(opts=str(bad)[:50]):
                self.apply([start, {**start, "name": "Detalle", **bad}], invalid=True)

    def word_table(self):
        self.src = self.base / "original.docx"
        self.dst = self.base / "ajuste.docx"
        doc = Document()
        doc.add_paragraph("Conservar antes")
        table = doc.add_table(rows=4, cols=3)
        table.style = "Table Grid"
        table.autofit = False
        for r, values in enumerate([["Sede", "Base", "Final"], ["Sur", "24", "47"],
                                    ["Sur", "24", "47"], ["Norte", "35", "27"]]):
            for c, text in enumerate(values):
                table.cell(r, c).paragraphs[0].add_run(text).bold = r == 0 or c == 1
        doc.add_paragraph("Conservar después")
        doc.add_table(rows=1, cols=1).cell(0, 0).text = "Otra tabla"
        doc.save(self.src)
        return doc

    def test_add_word_rows_columns_and_multiline_values_without_replacing_the_original_table(self):
        original = self.word_table()
        info = office.inspect(str(self.src))["tables"][0]
        self.assertTrue(info["structural_editable"])
        self.assertEqual((info["rows"], info["cols"]), (4, 3))
        result = self.apply([
            {"op": "insert_row", "table": 0, "row": 3, "values": ["Lima\nCentro", " 31 ", "27"]},
            {"op": "insert_column", "table": 0, "col": 2, "values": ["Delta", "+23", "+23", "=5+8", "-8"]},
            {"op": "set_cell_text", "table": 0, "row": 4, "col": 3, "text": "28", "expected_text": "27"},
        ])
        self.assertEqual(result["changed_parts"], ["word/document.xml"])
        saved = Document(self.dst)
        table = saved.tables[0]
        self.assertEqual([p.text for p in saved.paragraphs], ["Conservar antes", "Conservar después"])
        self.assertEqual([[cell.text for cell in row.cells] for row in table.rows], [
            ["Sede", "Base", "Delta", "Final"], ["Sur", "24", "+23", "47"], ["Sur", "24", "+23", "47"],
            ["Lima\nCentro", " 31 ", "=5+8", "27"], ["Norte", "35", "-8", "28"],
        ])
        self.assertEqual(table.style.name, "Table Grid")
        self.assertTrue(table.cell(3, 1).paragraphs[0].runs[0].bold)
        self.assertTrue(table.cell(0, 2).paragraphs[0].runs[0].bold)
        self.assertEqual(saved.tables[1].cell(0, 0).text, "Otra tabla")
        self.assertEqual(sum(c.width for c in table.columns), sum(c.width for c in original.tables[0].columns))
        for row in table.rows:
            self.assertEqual([c.width for c in row.cells], [c.width for c in table.columns])
        with ZipFile(self.src) as before, ZipFile(self.dst) as after:
            for name in before.namelist():
                if name != "word/document.xml":
                    self.assertEqual(before.read(name), after.read(name))
        self.assertEqual(len(Document(self.src).tables[0].rows), 4)

    def test_deleting_one_identical_row_uses_the_requested_position_and_preserves_width(self):
        original = self.word_table()
        original.tables[0].cell(2, 0).paragraphs[0].runs[0].italic = True
        original.save(self.src)
        self.apply([
            {"op": "delete_row", "table": 0, "row": 2, "expected": ["Sur", "24", "47"]},
            {"op": "delete_column", "table": 0, "col": 1, "expected": ["Base", "24", "35"]},
            {"op": "insert_row", "table": 0, "row": 3, "values": ["Oeste", "11"]},
        ])
        table = Document(self.dst).tables[0]
        self.assertFalse(table.cell(1, 0).paragraphs[0].runs[0].italic)
        self.assertEqual([[cell.text for cell in row.cells] for row in table.rows],
                         [["Sede", "Final"], ["Sur", "47"], ["Norte", "27"], ["Oeste", "11"]])
        self.assertEqual(sum(c.width for c in table.columns), sum(c.width for c in original.tables[0].columns))
        for row in table.rows:
            self.assertEqual([c.width for c in row.cells], [c.width for c in table.columns])

    def test_stale_and_unsafe_structural_ops_never_partially_publish(self):
        doc = self.word_table()
        first = {"op": "insert_row", "table": 0, "row": 4, "values": ["Centro", "15", "19"]}
        rm = {"op": "delete_row", "table": 0, "row": 1}
        self.apply([first])
        for bad in (rm, {**rm, "expected": ["Sur", "25", "47"]}, {**first, "values": ["A"]},
                    {**first, "row": -1}, {**first, "row": 1.2}, {**first, "table": False},
                    {**first, "values": ["A", None, "C"]}, {**first, "values": ["\0", "", ""]},
                    {"op": "delete_column", "table": 0, "col": 2, "expected": ["Final", "47", "47", "27"]},
                    {"op": "delete_row", "table": 1, "row": 0, "expected": ["Otra tabla"]},
                    {"op": "delete_column", "table": 1, "col": 0, "expected": ["Otra tabla"]},
                    {"op": "set_cell_text", "table": 0, "row": 1, "col": 1, "text": "23", "expected_text": "25"}):
            with self.subTest(args=bad):
                self.apply([first, bad], invalid=True)
        self.apply([first], track_changes=True, invalid=True)
        doc.tables[0].cell(1, 0).merge(doc.tables[0].cell(1, 1))
        doc.save(self.src)
        self.assertFalse(office.inspect(str(self.src))["tables"][0]["structural_editable"])
        self.apply([first], invalid=True)
        for tag in ["fldSimple", "hyperlink", "bookmarkStart", "commentRangeStart", "sdt", "ins", "del", "drawing"]:
            doc = self.word_table()
            doc.tables[0].cell(1, 0)._tc.find(office.W("p")).append(etree.Element(office.W(tag)))
            doc.save(self.src)
            with self.subTest(protected=tag):
                self.assertFalse(office.inspect(str(self.src))["tables"][0]["structural_editable"])
                self.apply([first], invalid=True)

    def test_empty_cells_paragraphs_and_tracked_changes_are_recoverable(self):
        doc = self.word_table()
        doc.tables[0].cell(1, 1).text = ""
        doc.add_paragraph("")
        doc.save(self.src)
        empty = office.inspect(str(self.src))["paragraphs"][-1]
        self.assertEqual(empty["text"], "")
        write = {"op": "set_cell_text", "table": 0, "row": 1, "col": 1, "text": "Relleno", "expected_text": ""}
        self.apply([write, {"op": "set_paragraph_text", "paragraph": empty["i"], "text": "Aprobado"},
                    {**write, "text": "Primera línea\nSegunda línea", "expected_text": "Relleno"}])
        saved = Document(self.dst)
        self.assertEqual(saved.tables[0].cell(1, 1).text, "Primera línea\nSegunda línea")
        self.assertEqual(saved.paragraphs[-1].text, "Aprobado")
        self.apply([write, {**write, "col": 0, "text": "Centro", "expected_text": "Sur"}], track_changes=True)
        root = office.OfficePackage(str(self.dst)).xml("word/document.xml")
        row = next(root.iter(office.W("tbl"))).findall(office.W("tr"))[1]
        deleted = list(row.iter(office.W("delText")))
        self.assertEqual([v.text for v in deleted], ["Sur"])
        inserted = list(row.iter(office.W("ins")))
        self.assertEqual([v.find(".//" + office.W("t")).text for v in inserted], ["Centro", "Relleno"])
        self.assertEqual(len({v.get(office.W("id")) for v in inserted + list(row.iter(office.W("del")))}), 3)
        self.assertEqual(Document(self.src).tables[0].cell(1, 1).text, "")
        self.apply([{**write, "text": "No\ncompatible"}], track_changes=True, invalid=True)

    def test_blocked_nested_fields_and_hidden_content_are_not_replaced_by_an_empty_cell_edit(self):
        for tag in ("fldChar", "drawing", "object", "pict"):
            doc = self.word_table()
            cell = doc.tables[0].cell(1, 0)
            cell.text = ""
            cell.paragraphs[0].add_run()._r.append(etree.Element(office.W(tag)))
            doc.save(self.src)
            self.apply([{"op": "set_cell_text", "table": 0, "row": 1, "col": 0, "text": "Texto"}], invalid=True)

    def test_column_insert_delete_roundtrips_first_middle_and_last_positions(self):
        doc = self.word_table()
        expected = [[c.text for c in row.cells] for row in doc.tables[0].rows]
        values = ["Nota", "A\tB", "Ø", " 34 "]
        for pos in range(4):
            self.apply([{"op": "insert_column", "table": 0, "col": pos, "values": values},
                        {"op": "delete_column", "table": 0, "col": pos, "expected": values}])
            result = Document(self.dst).tables[0]
            self.assertEqual([[c.text for c in row.cells] for row in result.rows], expected)
            self.assertEqual([c.width for c in result.columns], [c.width for c in doc.tables[0].columns])

    def test_text_selectors_keep_original_unicode_offsets_in_word_and_powerpoint(self):
        text = "İzmir · Mayo / Mayo."
        deck(self.src, notes="Mayo")
        pres = Presentation(self.src)
        pres.slides[0].shapes[0].text = text
        pres.save(self.src)
        op = dict(op="replace_text", find="MAYO", replace="Junio", ignore_case=True, occurrence=2)
        for bad in [dict(op, occurrence=0), dict(op, slide=1.5), dict(op, occurrence=True),
                    dict(op, occurrence=2.9), dict(op, all=True), dict(op, all="false"),
                    dict(op, ignore_case="false")]:
            with self.subTest(operation=bad):
                self.apply([bad], invalid=True)
        self.apply([op])
        self.assertEqual(Presentation(self.dst).slides[0].shapes[0].text, "İzmir · Mayo / Junio.")
        self.src, self.dst = self.base / "texto.docx", self.base / "resultado.docx"
        doc = Document()
        doc.add_paragraph(text)
        doc.save(self.src)
        self.apply([op])
        self.assertEqual(Document(self.dst).paragraphs[0].text, "İzmir · Mayo / Junio.")
        self.apply([dict(op, op="set_format", paragraph=0, bold=True)])
        runs = Document(self.dst).paragraphs[0].runs
        self.assertEqual("".join(r.text for r in runs if r.bold), "Mayo")
        self.assertEqual(runs[0].text, "İzmir · Mayo / ")

    def test_presentation_style_readback_marks_incomplete_fragments_and_bounds_the_result(self):
        doc = phrase_deck()
        frame = doc.slides[0].shapes[1].text_frame
        frame.clear()
        first = frame.paragraphs[0].add_run()
        first.text = "X" * 800
        for i in range(120):
            frame.paragraphs[0].add_run().text = str(i)
        doc.save(self.src)
        normal = office.inspect(str(self.src), query="XXXX")
        self.assertNotIn("style_runs", normal["slides"][0]["shapes"][0])
        item = office.inspect(str(self.src), query="XXXX", detail=True)["slides"][0]["shapes"][0]
        self.assertTrue(item["style_runs_truncated"])
        self.assertEqual(len(item["style_runs"]), 60)
        self.assertEqual(len(item["style_runs"][0]["text"]), 120)
        self.assertTrue(item["style_runs"][0]["text_truncated"])
        self.assertEqual(item["style_runs"][1]["offset"], 800)

    def test_presentation_style_checks_require_every_selected_character_and_validate_others(self):
        phrase_deck().save(self.src)
        spec = dict(slide=1, shape="Plan", find="En revisión", occurrence=2, bold=True, size_pt=25, color="C12D4E")
        self.apply([dict(op="set_text_format", **spec)])
        before = office.OfficePackage(str(self.src))

        def verified(case, original=before):
            checks = office._slide_style_checks(office.OfficePackage(str(self.dst)), original, case)
            return bool(checks) and all(item["ok"] for item in checks)
        require = dict(spec, preserve_others=True)
        self.assertTrue(verified([require]))
        self.assertTrue(verified([dict(require, shape=3)]))
        self.assertTrue(verified([spec], None))
        self.assertFalse(verified([require], None))
        for bad in [None, [], [spec] * 51, [{}], [dict(spec, size_pt=True)], [dict(spec, bold=1)],
                    [dict(spec, occurrence=0)], [dict(spec, occurrence=1)], [dict(spec, all=True)],
                    [dict(spec, shape="Nombre")], [dict(spec, slide=2)], [dict(spec, color="FFFFFF")],
                    [dict(spec, italic=False)], [dict(spec, other=True)], [dict(spec, preserve_others=1)],
                    [dict(slide=1, shape="Plan", find="En revisión", occurrence=2)]]:
            with self.subTest(spec=bad):
                self.assertFalse(verified(bad))
        # The label appears three times. Checking only the selected letters
        # could miss accidental formatting of the two neighboring rows.
        all_op = dict(op="set_text_format", **spec, all=True)
        all_op.pop("occurrence")
        self.apply([all_op])
        self.assertTrue(verified([spec]))
        self.assertFalse(verified([require]))
        self.apply([dict(op="set_text_format", **dict(spec, find="En rev"))])
        self.assertFalse(verified([spec]))

    def test_presentation_format_matches_only_the_requested_phrase_across_runs(self):
        deck(self.src, notes="El mismo título")
        doc = Presentation(self.src)
        box = doc.slides[0].shapes[0]
        box.name = "Resumen"
        frame = box.text_frame
        frame.clear()
        frame.paragraphs[0].text = "El mismo título"
        p = frame.add_paragraph()
        a, b = p.add_run(), p.add_run()
        a.text = "İzmir · El mis"
        a.font.italic = True
        b.text = "mo título / Texto final"
        b.hyperlink.address = "https://example.invalid/informe"
        frame.add_paragraph().text = "El mismo título"
        doc.save(self.src)
        op = dict(op="set_text_format", slide=1, shape="Resumen", find="EL MISMO TÍTULO", ignore_case=True,
                  occurrence=2, bold=True, color="D62737", size_pt=21)
        result = self.apply([op])
        revised = Presentation(self.dst)
        ps = revised.slides[0].shapes[0].text_frame.paragraphs
        self.assertEqual(revised.slides[0].shapes[0].text, box.text)
        self.assertEqual([r.text for r in ps[1].runs], ["İzmir · ", "El mis", "mo título", " / Texto final"])
        self.assertEqual([bool(r.font.bold) for p in ps for r in p.runs], [False, False, True, True, False, False])
        self.assertEqual([bool(r.font.italic) for r in ps[1].runs], [True, True, False, False])
        self.assertEqual([r.hyperlink.address for r in ps[1].runs], [None, None, b.hyperlink.address, b.hyperlink.address])
        for r in ps[1].runs[1:3]:
            self.assertEqual(str(r.font.color.rgb), "D62737")
            self.assertEqual(r.font.size.pt, 21)
        self.assertEqual(result["changed_parts"], ["ppt/slides/slide1.xml"])
        self.assertEqual(result["applied"][0]["matches"], 1)
        self.assertEqual(result["applied"][0]["runs_formatted"], 2)
        self.assertEqual(revised.slides[0].notes_slide.notes_text_frame.text, "El mismo título")
        common = {k: v for k, v in op.items() if k != "occurrence"}
        for bad in [common, dict(op, slide=True), dict(op, slide=1.1), dict(op, occurrence=0), dict(op, occurrence=4), dict(op, all=True),
                    dict(op, find=""), dict(op, size_pt=0), dict(op, bold="false"),
                    dict(op, color="#red"), dict(op, whole_paragraph="false")]:
            with self.subTest(op=bad):
                self.apply([bad], invalid=True)
        self.apply([dict(common, all=True)])
        all_ps = Presentation(self.dst).slides[0].shapes[0].text_frame.paragraphs
        self.assertEqual(["".join(r.text for r in para.runs if r.font.bold) for para in all_ps],
                         ["El mismo título"] * 3)

    def test_presentation_format_rejects_a_dynamic_field_without_touching_other_runs(self):
        deck(self.src)
        doc = Presentation(self.src)
        shape = doc.slides[0].shapes[0]
        shape.name = "Números"
        p = shape.text_frame.paragraphs[0]
        p.text = "N.º 20, página "
        field = etree.SubElement(p._p, office.A("fld"), id="{99E657C4-A9C8-4001-9435-E2113D398CDA}", type="slidenum")
        etree.SubElement(field, office.A("t")).text = "20"
        doc.save(self.src)
        op = dict(op="set_text_format", slide=1, shape="Números", find="20", all=True, bold=True)
        self.apply([op], invalid=True)
        result = office.edit(str(self.src), str(self.dst), [
            {"op": "set_slide_notes", "slide": 1, "text": "Notas nuevas"}, op], partial=True)
        self.assertTrue(result["written"])
        self.assertFalse(result["ok"])
        self.assertNotIn("error interno", result["errors"][0]["error"])
        with ZipFile(self.dst) as revised, ZipFile(self.src) as original:
            def paragraph(z):
                root = etree.fromstring(z.read("ppt/slides/slide1.xml"))
                return etree.tostring(next(root.iter(office.A("p"))))
            self.assertEqual(paragraph(revised), paragraph(original))

    def test_presentation_format_splits_several_matches_and_keeps_outer_text_intact(self):
        deck(self.src)
        doc = Presentation(self.src)
        shape = doc.slides[0].shapes[0]
        shape.name = "Puntos"
        shape.text = "Mayo:Mayo / Mayo."
        doc.save(self.src)
        op = dict(op="set_text_format", slide=1, shape="Puntos", find="Mayo", all=True, underline=True)
        self.apply([op])
        runs = Presentation(self.dst).slides[0].shapes[0].text_frame.paragraphs[0].runs
        self.assertEqual([r.text for r in runs if r.font.underline], ["Mayo"] * 3)
        self.assertEqual([r.text for r in runs if not r.font.underline], [":", " / ", "."])
        self.apply([dict(op, whole_paragraph=True)])
        runs = Presentation(self.dst).slides[0].shapes[0].text_frame.paragraphs[0].runs
        self.assertEqual([r.text for r in runs if r.font.underline], [shape.text])

    def test_word_scope_never_expands_a_selected_paragraph(self):
        self.src, self.dst = self.base / "hoja.docx", self.base / "resultado.docx"
        doc = Document()
        doc.add_paragraph("Mayo Mayo")
        header = doc.sections[0].header
        header.paragraphs[0].text = "Mayo"
        header.add_paragraph("Mayo")
        doc.save(self.src)
        op = dict(op="replace_text", find="Mayo", replace="Junio", paragraph=0)
        for bad in [
            dict(op, scope="all", all=True), dict(op, occurrence=0),
            dict(op, occurrence=1, all=True), dict(op, occurrence=1.5),
            dict(op, paragraph=-0.5, occurrence=1), dict(op, paragraph=False, occurrence=1),
            dict(op, occurrence=1, part="word/styles.xml"),
            dict(op, occurrence=1, all="false"),
            dict(op="set_format", paragraph=0, find="Mayo", occurrence=0, bold=True),
            dict(op="set_format", paragraph=0, find="Mayo", occurrence=3, bold=True),
            dict(op="set_paragraph_text", paragraph=0.2, text="Otro dato"),
        ]:
            with self.subTest(operation=bad):
                result = self.apply([bad], invalid=True)
                self.assertNotIn("error interno", result["errors"][0]["error"])
        self.apply([dict(op, part="word/header1.xml", paragraph=1, all=True)])
        saved = Document(self.dst)
        self.assertEqual(saved.paragraphs[0].text, "Mayo Mayo")
        self.assertEqual([p.text for p in saved.sections[0].header.paragraphs], ["Mayo", "Junio"])
        self.apply([dict(op, occurrence=2)])
        saved = Document(self.dst)
        self.assertEqual(saved.paragraphs[0].text, "Mayo Junio")
        self.assertEqual([p.text for p in saved.sections[0].header.paragraphs], ["Mayo", "Mayo"])

    def test_multiline_fields_and_controlled_paragraphs_are_not_editable_matches(self):
        W = office.W
        self.src = self.base / "fuente.docx"
        self.dst = self.base / "copia.docx"
        doc = Document()
        begin = doc.add_paragraph()
        etree.SubElement(begin.add_run()._r, W("fldChar"), {W("fldCharType"): "begin"})
        etree.SubElement(begin.add_run()._r, W("instrText")).text = ' TOC \\o "1-3" '
        etree.SubElement(begin.add_run()._r, W("fldChar"), {W("fldCharType"): "separate"})
        begin.add_run("Introducción")
        doc.add_paragraph("El mismo título")
        table = doc.add_table(rows=1, cols=1)
        table.cell(0, 0).text = "En la tabla"
        end = doc.add_paragraph("Resumen")
        etree.SubElement(end.add_run()._r, W("fldChar"), {W("fldCharType"): "end"})
        protected = doc.add_paragraph("Un dato del control")._p
        control = etree.Element(W("sdt"))
        protected.addprevious(control)
        etree.SubElement(control, W("sdtContent")).append(protected)
        doc.add_paragraph("El mismo título")
        doc.add_paragraph("Notas")
        doc.save(self.src)
        report = office.docx_inspect(office.OfficePackage(str(self.src)))
        self.assertEqual([bool(p.get("read_only")) for p in report["paragraphs"]],
                         [True] * 5 + [False, False])
        for operation in [
            {"op": "replace_text", "find": "El mismo título", "replace": "Junio", "occurrence": 1},
            {"op": "replace_text", "find": "El mismo título", "replace": "Junio", "all": True},
            {"op": "set_paragraph_text", "paragraph": 1, "text": "Otra sección"},
            {"op": "set_format", "paragraph": 1, "bold": True},
            {"op": "set_paragraph_format", "paragraph": 1, "align": "left"},
            {"op": "delete_paragraph", "paragraph": 3},
            {"op": "insert_paragraph_after", "paragraph": 1, "text": "No insertar"},
            {"op": "set_cell_text", "table": 0, "row": 0, "col": 0, "text": "Otra"},
            {"op": "replace_text", "find": "dato del control", "replace": "Otra"},
        ]:
            with self.subTest(operation=operation):
                error = self.apply([operation], invalid=True)
                self.assertIn("campo", error["errors"][0]["error"])
        self.apply([{"op": "replace_text", "find": "El mismo título", "replace": "Junio", "occurrence": 2}])
        after = office.docx_inspect(office.OfficePackage(str(self.dst)))
        self.assertEqual(after["paragraphs"][1]["text"], "El mismo título")
        self.assertEqual(after["paragraphs"][5]["text"], "Junio")

    def test_word_checks_cannot_match_the_right_text_in_the_wrong_cell_or_ignore_invalid_constraints(self):
        doc = self.word_table()
        long_text = "dato " * 100
        doc.tables[0].cell(3, 1).text = long_text
        doc.save(self.src)
        row = office.inspect(str(self.src), table=0, row=3)
        self.assertEqual(row["values"], ["Norte", long_text, "27"])
        self.assertEqual(office.inspect(str(self.src), table=0, row=3, col=1)["values"], [long_text])
        package = office.OfficePackage(str(self.src))
        cell = {"row": 3, "col": 1, "text": long_text}
        spec = {"table": 0, "rows": 4, "cols": 3, "cells": [cell]}
        self.assertTrue(office._word_table_checks(package, [spec])[0]["ok"])
        for bad in ([], [spec, spec], [{"table": 1}], [{**spec, "table": 1}], [{**spec, "rows": 3}],
                    [{**spec, "cols": 3.0}], [{**spec, "cells": []}], [{**spec, "cells": [cell, cell]}],
                    [{**spec, "cells": [{**cell, "row": 1}]}], [{**spec, "cells": [{**cell, "text": "35"}]}],
                    [{**spec, "cells": [{**cell, "col": True}]}], [{**spec, "typo": "x"}]):
            with self.subTest(args=str(bad)[:140]):
                self.assertFalse(all(c["ok"] for c in office._word_table_checks(package, bad)))
        with self.assertRaises(office.EditError):
            office.inspect(str(self.src), table=0, row=5)



class SpreadsheetTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="sira-calc-")
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.src, self.dst = self.base / "ventas.xlsx", self.base / "revisado.xlsx"
        ledger(self.src)

    def edit(self, ops, *, partial=False):
        before = digest(self.src)
        result = office.edit(str(self.src), str(self.dst), ops, partial=partial)
        self.assertEqual(digest(self.src), before)
        return result

    def reject(self, *ops):
        prior = digest(self.dst) if self.dst.exists() else None
        out = self.edit(list(ops))
        self.assertFalse(out["written"], out)
        self.assertNotIn("error interno", out["errors"][0]["error"])
        self.assertEqual(digest(self.dst) if self.dst.exists() else None, prior)

    def test_sheet_name_precedes_ordinal_and_expected_value_checks_its_type(self):
        out = self.edit([{"op": "set_cell", "sheet": "1", "ref": "B2", "value": 55, "expected": 2}])
        self.assertTrue(out["ok"], out)
        wb = load_workbook(self.dst)
        self.assertEqual(wb["1"]["B2"].value, 55)
        self.assertIsNone(wb["Inicio"]["B2"].value)
        snapshot = office.inspect(str(self.dst), sheet="1")
        self.assertEqual([s["name"] for s in snapshot["sheets"]], ["1"])
        self.assertEqual(office.inspect(str(self.dst), sheet=1)["sheets"][0]["name"], "Inicio")
        for ref, stale in [("B2", "2"), ("C3", 6), ("G1", 1), ("H1", True), ("G2", None),
                           ("G2", {"formula": "=C3"}), ("I1", 1)]:
            with self.subTest(cell=ref):
                self.reject({"op": "set_cell", "sheet": "1", "ref": ref, "expected": stale, "value": 77})
        self.assertTrue(self.edit([{"op": "set_cell", "sheet": "1", "ref": "G2",
                                    "expected": {"formula": "=C2"}, "value": 77}])["ok"])

    def test_grid_bounds_ambiguous_values_and_protected_sheet(self):
        for ref in ("A0", "A01", "XFE1", "XFD1048577", "A-1", "A1:B3", "AA", "b" + "1" * 5000):
            self.reject({"op": "set_cell", "sheet": "Inicio", "ref": ref, "value": 1})
        for params in ({"value": 1, "formula": "A2+1"}, {"value": {"type": "foo"}}, {"formula": None},
                       {"value": float("inf")}, {"value": "No\0"}, {"value": "a" * 32768}):
            self.reject({"op": "set_cell", "sheet": "1", "ref": "F2", **params})
        wb = load_workbook(self.src)
        wb["1"].protection.sheet = True
        wb.save(self.src)
        for op in ({"op": "set_cell", "ref": "B2", "value": 3},
                   {"op": "set_range", "range": "D2:E2", "values": [[2, 3]]},
                   {"op": "set_cell_style", "range": "B2:B3", "bold": True},
                   {"op": "fill_formula", "range": "D2:D4", "formula": "=B2*C2"}):
            self.reject({"sheet": "1", **op})

    def test_range_atomicity_preserves_siblings_styles_comments_and_strings(self):
        batch = [
            {"op": "set_range", "sheet": "1", "range": "B2:C3", "values": [[5, 6], [4, 20]],
             "expected": [[2, 6], [3, 11]]},
            {"op": "set_range", "sheet": "1", "range": "A5:C6",
             "values": [["=B2*C2", True, 2.5], [" abril ", -1, None]]},
            {"op": "set_range", "sheet": "1", "range": "F3:F4", "values": [[1], [2]]},
        ]
        result = self.edit(batch)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["applied"][0]["cells"], 4)
        wb = load_workbook(self.dst)
        ws = wb["1"]
        self.assertEqual(ws["C3"].value, 20)
        self.assertTrue(ws["C3"].font.bold)
        self.assertEqual(ws["C3"].number_format, "#,##0.00")
        self.assertEqual((ws["A5"].value, ws["A5"].data_type), ("=B2*C2", "s"))
        self.assertEqual(ws["B5"].data_type, "b")
        self.assertEqual(ws["A6"].value, " abril ")
        self.assertEqual(ws["C5"].value, 2.5)
        self.assertEqual(ws["A3"].comment.text, "Mantener")
        self.assertIsNone(ws["C6"].value)
        self.assertEqual(ws["G2"].value, "=C2")
        self.assertEqual(ws["F4"].value, 2)
        with ZipFile(self.src) as before, ZipFile(self.dst) as after:
            for part in set(before.namelist()) - {"xl/workbook.xml", "xl/worksheets/sheet2.xml"}:
                self.assertEqual(before.read(part), after.read(part), part)
        self.reject(*batch, batch[0])
        self.reject({**batch[0], "expected": [[2, 6], [3, 1]]})
        self.reject({k: v for k, v in batch[0].items() if k != "expected"})
        for bad in ([], [[1], [2]], [[1, 2], [3]], [[1, 2], [3, {"formula": "=A1"}]],
                    [[1, 2], [3, "x\u0000"]], [[1, 2], [3, float("nan")]]):
            self.reject({**batch[0], "values": bad})
        partial = self.edit([batch[1], {**batch[0], "expected": [[2, 6], [3, 88]]}], partial=True)
        self.assertTrue(partial["written"])
        wb = load_workbook(self.dst)
        self.assertEqual([wb["1"][k].value for k in ("B2", "C3", "A6")], [2, 11, " abril "])

    def test_fill_translates_each_axis_without_rewriting_literals_absolute_or_quoted_references(self):
        formula = '=IF($B2>0,ROUND($B2*C2,2),"B2")'
        tax = "=D2*$F$1+'O''Brien! Plan'!$C$2"
        result = self.edit([
            {"op": "fill_formula", "sheet": "1", "range": "D2:D4", "formula": formula},
            {"op": "fill_formula", "sheet": "1", "range": "E2:E4", "formula": tax},
            {"op": "fill_formula", "sheet": "1", "range": "H5:I6", "formula": "=SUM(B$2:C3)+$B3"},
            {"op": "set_range", "sheet": "1", "range": "E4", "expected": [[{"formula": tax.replace("D2", "D4")}]],
             "values": [[None]]},
        ])
        self.assertTrue(result["ok"], result)
        ws = load_workbook(self.dst)["1"]
        self.assertEqual(ws["D3"].number_format, "0.00")
        self.assertEqual(ws["D4"].value, '=IF($B4>0,ROUND($B4*C4,2),"B2")')
        self.assertEqual(ws["E3"].value, "=D3*$F$1+'O''Brien! Plan'!$C$2")
        self.assertEqual(ws["I6"].value, "=SUM(C$2:D4)+$B4")
        self.assertIsNone(ws["E4"].value)
        detail = office.inspect(str(self.dst), sheet="1", range="D3:E4")["sheets"][0]
        self.assertEqual([c["ref"] for c in detail["cells"]], ["D3", "E3", "D4", "E4"])
        self.assertEqual(detail["cells"][1]["formula"], ws["E3"].value)
        self.assertIsNone(detail["cells"][3]["value"])
        with self.assertRaises(office.EditError):
            office.inspect(str(self.dst), sheet="1", range="D1:E6000")
        with self.assertRaises(office.EditError):
            office.inspect(str(self.dst), sheet="No existe", range="A1")

    def test_reject_unbounded_malformed_or_external_expressions_before_writing(self):
        formula = {"op": "fill_formula", "sheet": "1", "range": "D2:D4", "formula": "=B2*C2"}
        for area in ["D2:D5002", "D4:D2", "D2:F1", "XFD1:XFE1", "D1:D", 123, "I3:J3"]:
            self.reject({**formula, "range": area})
        for expr in ["=XFD1048575", "=XFE2", "=A0+1", "=", "==1", "=B2*", "=D2+1", "=SUM(D1:D4)",
                     "=B2 (C2)", "=B2 C2", "=SUM(B2:C4", "=Other!A1", "=[Book.xlsx]Plan!A1", "=Table[Amount]",
                     '=INDIRECT("A2")', '=WEBSERVICE("invalid")', '=HYPERLINK("invalid")', "=CUSTOM(B2)", "=#REF!",
                     "=SUM(1,2))", "=B2+1;2", "=\x00", "=B2+" + "1" * 8200]:
            with self.subTest(expr=expr[:50]):
                self.reject({**formula, "formula": expr})
        self.reject({"op": "fill_formula", "range": "A2:A4", "formula": "=2"})
        self.reject({**formula, "range": "B2:B3"})
        self.reject({**formula, "range": "D2:E2", "formula": "=XFD2"})
        self.reject({**formula, "range": "D2:E2", "expected": [[None]]})
        self.reject({**formula, "range": "D2:E2", "values": [[1, 2]]})
        self.reject({"op": "set_range", "sheet": "1", "range": "J3:K3",
                     "expected": [["Grupo", None]], "values": [["x", "y"]]})

    def test_blocks_shared_or_matrix_formula_groups_and_table_headers(self):
        wb = load_workbook(self.src)
        wb["1"].add_table(Table(displayName="Datos", ref="A1:C4"))
        wb.save(self.src)
        self.reject({"op": "set_range", "sheet": "1", "range": "A1:B1", "values": [["X", "Y"]],
                     "expected": [["Zona", "Unidades"]]})
        pkg = office.OfficePackage(str(self.src))
        part = office._xl_sheet_part(pkg, 2)
        for kind, row in (("array", 12), ("shared", 13), ("dataTable", 14)):
            anchor = office._xl_get_cell(pkg.xml(part), f"A{row}", True)
            etree.SubElement(anchor, office.S("f"), t=kind, ref=f"A{row}:D{row}").text = "2"
        pkg.touch(part)
        pkg.save(str(self.src))
        for row in (12, 13, 14):
            self.reject({"op": "set_range", "sheet": "1", "range": f"C{row}:D{row}", "values": [[10, 11]]})
        self.assertTrue(self.edit([{"op": "set_range", "sheet": "1", "range": "A2",
                                    "expected": [["Centro"]], "values": [["Lima"]]}])["ok"])


    def test_last_legal_cell_and_5000_formulas_on_a_sparse_grid(self):
        result = self.edit([
            {"op": "fill_formula", "sheet": "Inicio", "range": "C6:D2505", "formula": "=A5+$B$1"},
            {"op": "set_range", "sheet": "Inicio", "range": "XFC1048576:XFD1048576", "values": [["X", 55]]},
        ])
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["applied"][0]["changed"], 5000)
        ws = load_workbook(self.dst)["Inicio"]
        self.assertEqual(ws["D2505"].value, "=B2504+$B$1")
        self.assertEqual(ws["XFD1048576"].value, 55)
        self.assertEqual(ws.max_row, 1048576)
        self.assertEqual(len(office.inspect(str(self.dst), sheet="Inicio")["sheets"][0]["cells"]), 300)
        self.assertTrue(office.inspect(str(self.dst), sheet="Inicio")["truncated"])
        detail = office.inspect(str(self.dst), sheet="Inicio", range="C2505:D2505", limit=2)
        self.assertEqual(detail["sheets"][0]["cells"][-1]["formula"], "=B2504+$B$1")
        self.assertFalse(detail.get("truncated"))


    def test_native_value_changes_keep_types_and_checks_do_not_accept_empty_or_missing_ranges(self):
        result = self.edit([{"op": "set_cell", "sheet": "1", "ref": "G1", "value": 1, "expected": True}])
        self.assertTrue(result["ok"], result)
        changes = office.semantic_changes(str(self.src), str(self.dst))
        self.assertEqual([c["cell"] for c in changes], ["1!G1"])
        self.assertIs(changes[0]["before"], True)
        self.assertIs(type(changes[0]["after"]), int)
        for wanted in ({}, [], {"1!G2": "C2"}, {"1!B2": None}, {"90!G2": "=C2"}, {"A0": "=4"},
                       {"1!G2": "=C2", "1!$G$2": "=C2"}):
            checks = office._xl_verify(str(self.src), "xlsx", "formulas", wanted)
            self.assertFalse(all(c["ok"] for c in checks))
        self.assertTrue(office._xl_verify(str(self.src), "xlsx", "formulas", {"1!G2": "=C2"})[0]["ok"])


if __name__ == "__main__":
    unittest.main()
