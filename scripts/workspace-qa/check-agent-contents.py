"""Cross-check a browser-produced DOCX with the isolated Office editor."""
from hashlib import sha256
from pathlib import Path
import sys
from zipfile import ZipFile
from lxml import etree

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend/src/services/agent-runner"))
import sira_office as office

W = office.W
part = "word/document.xml"
old = "El mismo título"
new = "Informe de junio"


def check(folder):
    src = folder / "revised.docx"
    dst = folder / "agent.docx"
    digest = sha256(src.read_bytes()).digest()
    matches = office.docx_inspect(office.OfficePackage(str(src)), query=old)["paragraphs"]
    assert [(p["i"], bool(p.get("read_only"))) for p in matches] == [(2, True), (4, True), (8, False), (12, False)]
    op = dict(op="replace_text", paragraph=12, find=old, replace=new)
    for bad in [dict(op, paragraph=2), dict(op, paragraph=4),
                dict(op, replace=""), dict(op, track=True), dict(op, replace="A" * 501),
                dict(op="delete_paragraph", paragraph=12),
                dict(op="insert_paragraph_after", paragraph=8, text="Otro título")]:
        result = office.edit(str(src), str(dst), [bad])
        assert not result["ok"] and not result["written"] and not dst.exists(), (bad["op"], result)
    result = office.edit(str(src), str(dst), [op])
    assert result["ok"] and result["written"] and result["changed_parts"] == [part], result
    assert result["index_updates"] == 1
    with ZipFile(src) as before, ZipFile(dst) as after:
        assert before.namelist() == after.namelist()
        assert all(before.read(n) == after.read(n) for n in before.namelist() if n != part)
        original = etree.fromstring(before.read(part))
        revised = etree.fromstring(after.read(part))
        targets = list(original.iter(W("t")))
        assert [t.text for t in targets].count(old) == 4
        same = [t for t in targets if t.text == old]
        for t in [same[1], same[3]]:
            t.text = new
        assert etree.tostring(original) == etree.tostring(revised)
    # An external editor may have changed the cached label, styling or a
    # destination without changing the tag. No partial copy is acceptable.
    for number in range(5):
        mutated = folder / f"other-{number}.docx"
        failed = folder / f"unsafe-{number}.docx"
        with ZipFile(src) as source, ZipFile(mutated, "w") as altered:
            doc = etree.fromstring(source.read(part))
            links = list(doc.iter(W("hyperlink")))
            starts = list(doc.iter(W("bookmarkStart")))
            if number == 0:
                next(links[3].iter(W("t"))).text = "Etiqueta de otra persona"
            elif number == 1:
                links[1].set(W("anchor"), links[3].get(W("anchor")))
            elif number == 2:
                next(links[2].iter(W("color"))).set(W("val"), "bbbbbb")
            elif number == 3:
                starts[3].set(W("id"), starts[2].get(W("id")))
            else:
                starts[3].getparent().remove(starts[3])
            for item in source.infolist():
                altered.writestr(item, etree.tostring(doc) if item.filename == part else source.read(item.filename))
        result = office.edit(str(mutated), str(failed), [
            dict(op="set_paragraph_text", paragraph=7, text="Primer dato"), op], partial=True)
        assert not result["ok"] and not result["written"] and not failed.exists(), (number, result)
        preserved = folder / f"unrelated-{number}.docx"
        result = office.edit(str(mutated), str(preserved), [dict(op="set_paragraph_text", paragraph=7, text="Primer dato")])
        assert result["ok"] and result["written"] and not result.get("index_updates")
        saved = office.OfficePackage(str(preserved)).xml(part)
        assert etree.tostring(next(saved.iter(W("sdt")))) == etree.tostring(next(doc.iter(W("sdt"))))
    assert sha256(src.read_bytes()).digest() == digest
    print("Verified exact second heading and index update")


if __name__ == "__main__":
    check(Path(sys.argv[1]))
