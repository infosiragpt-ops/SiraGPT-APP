"""Synthetic fixtures for the isolated validator's geometry and reference writer.

Calls individual library functions on the host. Does not bypass or simulate the
mandatory qpdf check for admitting real files.
"""
from copy import deepcopy
import hashlib
import importlib.util
from pathlib import Path
import shutil
import tempfile
import unittest

from pypdf import PdfReader, PdfWriter
from pypdf.generic import RectangleObject
from reportlab.pdfgen import canvas

SCRIPT = Path(__file__).parents[1] / 'src/modules/doc-sandbox/validation/validator.py'
spec = importlib.util.spec_from_file_location('validator', SCRIPT)
validator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(validator)
recipe_spec = importlib.util.spec_from_file_location('recipe', SCRIPT.parents[1] / 'agent/prompts/pdf_highlight.py')
recipe = importlib.util.module_from_spec(recipe_spec)
recipe_spec.loader.exec_module(recipe)
request = {'kind': 'pdf_highlight', 'scope': {'page': 2, 'occurrence': 2, 'every': False},
           'needle': 'Meta de ventas', 'color': 'mint', 'comment': 'Revisar la cifra 🧭'}


class Highlights(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        base = self.root / 'base.pdf'
        pdf = canvas.Canvas(str(base), pagesize=(480, 680), invariant=1)
        pdf.drawString(42, 410, 'Meta de ventas')
        pdf.showPage()
        pdf.setFont('Helvetica', 16)
        pdf.drawString(46, 222, 'Control original')
        pdf.drawString(46, 354, 'Meta de ventas / Meta de ventas')
        pdf.save()
        self.source = self.root / 'source.pdf'
        writer = PdfWriter()
        writer.clone_document_from_reader(PdfReader(base))
        writer.pages[1].cropbox = RectangleObject([20, 25, 450, 625])
        writer.pages[1].rotate(90)
        writer.write(self.source)
        writer.close()
        self.inputs = [{'path': str(self.source), 'id': 'one', 'name': 'one.pdf'}]

    def locate(self, req=request):
        return validator.highlight_operations(self.inputs[0], req)

    def test_native_color_comment_and_geometry(self):
        source_hash = hashlib.sha256(self.source.read_bytes()).hexdigest()
        edits = self.locate()
        self.assertEqual(len(edits), 1)
        edit = edits[0]
        self.assertEqual(edit['page'], 2)
        self.assertEqual(edit['occurrence'], 2)
        self.assertEqual(edit['id'], 'hl-1')
        self.assertEqual(edit['inputId'], 'one')
        self.assertEqual(edit['text'], request['needle'])
        self.assertEqual(edit['comment'], request['comment'])
        left, bottom, right, top = edit['rect']
        self.assertGreater(left, 154)
        self.assertLess(right, 300)
        self.assertTrue(348 < bottom < 354 < top < 370)
        output = validator.expected_pdf(self.inputs, edits, self.root / 'copy.pdf')
        reader = PdfReader(output)
        self.assertEqual(len(reader.pages[0].get('/Annots', [])), 0)
        marks = reader.pages[1]['/Annots']
        self.assertEqual(len(marks), 1)
        mark = marks[0].get_object()
        self.assertEqual(mark['/Contents'], request['comment'])
        self.assertEqual(mark['/Subtype'], '/Highlight')
        self.assertEqual(reader.pages[1].rotation, 90)
        self.assertEqual(PdfReader(self.source).pages[1].extract_text(), reader.pages[1].extract_text())
        self.assertEqual(validator.pdf_pages(output), 2)
        self.assertEqual(source_hash, hashlib.sha256(self.source.read_bytes()).hexdigest())

    def test_writer_renders_only_the_second_occurrence_on_rotated_page(self):
        from PIL import Image, ImageChops
        edits = self.locate()
        expected = validator.expected_pdf(self.inputs, edits, self.root / 'expected.pdf')
        candidate = self.root / 'candidate.pdf'
        recipe.write_highlights(self.source, candidate, edits)
        validator.pdf_structure(expected, candidate, preserve_streams=True)
        measured = validator.visual(expected, candidate, [], self.root)
        self.assertEqual([page['changedFraction'] for page in measured['pages']], [0, 0])
        # Even a valid source must fail as a substitute for the highlighted copy.
        with self.assertRaises(validator.ValidationFailure) as failed:
            validator.visual(self.source, candidate, [], self.root)
        self.assertEqual(failed.exception.code, 'VISUAL_UNAUTHORIZED_CHANGE')
        with Image.open(self.root / 'before-2.png') as a, Image.open(self.root / 'after-2.png') as b:
            left, top, right, bottom = ImageChops.difference(a, b).getbbox()
            self.assertTrue(336 < left < right < 381, (left, right))
            self.assertTrue(150 < top < bottom < 304, (top, bottom))
            self.assertGreater(bottom - top, 95)

    def test_writer_rejects_overwriting_original_and_preserves_old_marks(self):
        edits = self.locate()
        before = self.source.read_bytes()
        with self.assertRaises(ValueError):
            recipe.write_highlights(self.source, self.source, edits)
        self.assertEqual(self.source.read_bytes(), before)
        older = self.root / 'earlier.pdf'
        recipe.write_highlights(self.source, older, edits)
        inputs = [{**self.inputs[0], 'path': str(older)}]
        with self.assertRaises(validator.ValidationFailure):
            validator.expected_pdf(inputs, edits, self.root / 'overlaid.pdf')
        addition = self.locate({**request, 'scope': {'page': 2, 'occurrence': 1}, 'color': 'blue'})
        second = self.root / 'second.pdf'
        expected = validator.expected_pdf(inputs, addition, self.root / 'expected.pdf')
        recipe.write_highlights(older, second, addition)
        validator.pdf_structure(expected, second, preserve_streams=True)
        reader = PdfReader(second)
        self.assertEqual(len(reader.pages[1]['/Annots']), 2)
        self.assertEqual(reader.pages[1]['/Annots'][0].get_object()['/Contents'], request['comment'])

    def test_rejects_nonvisual_content_changes_and_wrong_annotation_ownership(self):
        from pypdf.generic import NameObject, DecodedStreamObject
        edits = self.locate()
        expected = validator.expected_pdf(self.inputs, edits, self.root / 'expected.pdf')
        for change in ('content', 'ownership', 'removed'):
            writer = PdfWriter()
            writer.clone_document_from_reader(PdfReader(expected))
            page = writer.pages[1]
            mark = page['/Annots'][0].get_object()
            if change == 'content':
                stream = DecodedStreamObject()
                stream.set_data(page.get_contents().get_data() + b'\n% unplanned\n')
                page.replace_contents(stream)
            elif change == 'ownership':
                mark[NameObject('/P')] = writer.pages[0].indirect_reference
            else:
                del mark['/P']
            candidate = self.root / (change + '.pdf')
            writer.write(candidate)
            writer.close()
            with self.subTest(change=change), self.assertRaises(validator.ValidationFailure):
                validator.pdf_structure(expected, candidate, preserve_streams=True)

    @unittest.skipUnless(shutil.which('qpdf'), 'Requires the real qpdf executable')
    def test_inspection_and_all_four_levels(self):
        inspected = validator.run({'command': 'inspect', 'inputs': self.inputs, 'highlight': request})
        inventory = inspected['inventories'][0]
        edits = inventory['pdfHighlights']
        self.assertEqual(edits, self.locate())
        output = self.root / 'candidate.pdf'
        recipe.write_highlights(self.source, output, edits)
        plan = {'schemaVersion': 1, 'mode': 'preserve', 'outputName': 'one.pdf',
                'inputHashes': {'one': inventory['sha256']}, 'edits': edits, 'notPossible': []}
        args = {'command': 'validate', 'inputs': self.inputs, 'plan': plan, 'outputPath': str(output)}
        report = validator.run(args)['report']
        self.assertTrue(report['passed'], report['levels'])
        self.assertEqual([result['level'] for result in report['levels'] if result['passed']], [1, 2, 3, 4])
        self.assertFalse(validator.run({**args, 'outputPath': str(self.source)})['report']['passed'])

    def test_ambiguity_and_explicit_page_selectors(self):
        self.assertEqual(self.locate({**request, 'scope': {}}), [])
        self.assertEqual(self.locate({**request, 'scope': {'page': 2}}), [])
        self.assertEqual(self.locate({**request, 'scope': {'page': 2, 'occurrence': 3}}), [])
        self.assertEqual(self.locate({**request, 'needle': 'de vent'}), [])
        self.assertEqual(self.locate({**request, 'scope': {'page': 'last', 'occurrence': 'last'}}), self.locate())
        every = self.locate({**request, 'scope': {'every': True}})
        self.assertEqual([(item['page'], item['occurrence']) for item in every], [(1, 1), (2, 1), (2, 2)])
        self.assertLess(every[1]['rect'][0], every[2]['rect'][0])
        self.assertEqual(self.locate({'kind': 'highlight_clarify'}), [])

    def test_no_forged_positions_or_mixed_edits(self):
        edits = self.locate()
        for patch in ({'rect': [1, 2, 3, 4]}, {'occurrence': 1}, {'inputId': 'other'}, {'page': 1}, {'text': 'Control'}):
            with self.subTest(patch=patch), self.assertRaises(validator.ValidationFailure):
                validator.expected_pdf(self.inputs, [{**edits[0], **patch}], self.root / 'wrong.pdf')
        with self.assertRaises(validator.ValidationFailure):
            validator.expected_pdf(self.inputs, edits + [{'kind': 'pdf_rotate', 'inputId': 'one', 'pages': [1],
                                                         'degrees': 90}], self.root / 'wrong.pdf')
        with self.assertRaises(validator.ValidationFailure):
            validator.expected_pdf(self.inputs, edits + deepcopy(edits), self.root / 'duplicate.pdf')
        self.assertFalse((self.root / 'wrong.pdf').exists())
        self.assertFalse((self.root / 'duplicate.pdf').exists())

    def test_structure_ignores_no_missing_or_different_highlight(self):
        edits = self.locate()
        expected = validator.expected_pdf(self.inputs, edits, self.root / 'reference.pdf')
        wrong = validator.expected_pdf(self.inputs, [{**edits[0], 'color': 'blue'}], self.root / 'other.pdf')
        with self.assertRaises(validator.ValidationFailure):
            validator.pdf_structure(expected, self.source)
        with self.assertRaises(validator.ValidationFailure):
            validator.pdf_structure(expected, wrong)


if __name__ == '__main__':
    unittest.main()
