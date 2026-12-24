"""Independently check the locally downloaded interview, its evidence and its REFI-QDA dictionary."""

import hashlib
import json
import sys
from io import BytesIO
from pathlib import Path
from uuid import UUID
from xml.etree import ElementTree

from docx import Document
from openpyxl import load_workbook


def verify(source, workbook, dictionary, hierarchy=False):
    doc = Document(BytesIO(source))
    assert [p.text for p in doc.paragraphs] == [
        "Entrevista" if hierarchy else "Entrevista revisada", "", "🪻 La espera. Pasó. La espera. No seleccionado.", "La espera. =1+1"
    ]
    assert doc.sections[0].header.paragraphs[0].text == "La espera."
    runs = doc.paragraphs[2].runs
    assert runs[1].bold and runs[2].italic
    book = load_workbook(BytesIO(workbook), data_only=False)
    assert book.sheetnames == ["Evidencias", "Códigos", "Documento"]
    for sheet in book:
        for row in sheet:
            for cell in row:
                assert cell.data_type != "f" and not cell.hyperlink
                assert "No seleccionado." not in str(cell.value)
    document, checksum, count, total = list(book["Documento"].values)[1]
    assert document == hashlib.sha256(source).hexdigest()
    assert (count, total) == ((3, 1) if hierarchy else (2, 4))

    def rows(name):
        return [[value if value is not None else "" for value in row] for row in list(book[name].values)[1:]]

    codes = rows("Códigos")
    links = rows("Evidencias")
    if hierarchy:
        group = "6bc8756c-0200-464a-826f-444dad691101"
        wait = "098ba0cc-54af-4471-9c11-5e60a9316368"
        treatment = "ec56cada-fb56-4613-961d-a83bccab7969"
        assert codes == [
            [group, "Atención al público", "", 0, "", "", "false"],
            [wait, "Tiempo de espera", "Demoras descritas en la entrevista.", 1, group, "#157A62", "true"],
            [treatment, "Calidad del trato", "Relación con el personal.", 0, group, "#B2682C", "true"],
        ]
        assert links == [[3, 20, 30, "La espera.", wait, "Tiempo de espera", "Solo la segunda mención."]]
    else:
        one, two = (row[0] for row in codes)
        assert one != two and UUID(one).version == UUID(two).version == 4
        first = "Atención & respeto"
        second = "=1+1"
        assert codes == [[one, first, "Caso <demora>", 1], [two, second, "", 3]]
        assert links == [
            [3, 20, 30, "La espera.", one, first, "=2+2"],
            [3, 20, 30, "La espera.", two, second, ""],
            [3, 23, 29, "espera", two, second, ""],
            [4, 11, 15, "=1+1", two, second, ""],
        ]
    for paragraph, start, end, quote, *_ in links:
        text = doc.paragraphs[paragraph - 1].text.encode("utf-16-le")
        assert text[2 * start:2 * end].decode("utf-16-le") == quote
    data = json.dumps([document, codes, links], ensure_ascii=False, separators=(",", ":"))
    assert checksum == hashlib.sha256(data.encode("utf-8")).hexdigest()

    ns = "{urn:QDA-XML:codebook:1.0}"
    root = ElementTree.fromstring(dictionary)
    assert root.tag == ns + "CodeBook"
    items = root.findall(f".//{ns}Code")
    assert len(items) == len(codes)
    parents = {child: node for node in root.iter() for child in node}
    for node, (guid, label, description, _, *extra) in zip(items, codes):
        parent, tint, codable = extra if hierarchy else ("", "", "true")
        assert parents[node].get("guid", "") == parent
        assert parents[node].tag == ns + ("Code" if parent else "Codes")
        attributes = {"guid": guid, "name": label, "isCodable": codable}
        if tint:
            attributes["color"] = tint
        assert node.attrib == attributes
        assert node.findtext(ns + "Description", "") == description
    assert b"La espera" not in dictionary and b"=2+2" not in dictionary and b"Solo la segunda" not in dictionary


if __name__ == "__main__":
    hierarchy = sys.argv[1:2] == ["--hierarchy"]
    paths = sys.argv[2:] if hierarchy else sys.argv[1:]
    verify(*(Path(path).read_bytes() for path in paths), hierarchy=hierarchy)
