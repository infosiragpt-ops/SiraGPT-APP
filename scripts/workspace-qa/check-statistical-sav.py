"""Check Studio's compiled .sav writer and editor with PyReadStat using generated data only.

Run with python3 -IB scripts/workspace-qa/check-statistical-sav.py in a local
environment with pyreadstat. This neither starts nor tests IBM SPSS Statistics.
"""
from datetime import date, timedelta
import json
import math
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

import pyreadstat

ROOT = Path(__file__).resolve().parents[2]
WRITE_SAMPLES = """
const fs = require('node:fs')
const assert = require('node:assert/strict')
const { statisticalSav } = require('./statistical-sav')
const { openStudioSav } = require('./statistical-sav-reader')
const { statistics } = require('./statistics')
async function main() {
  const samples = JSON.parse(fs.readFileSync(0, 'utf8'))
  for (const [index, {rows, force}] of samples.entries()) {
    const choices = new Map(force.map(column => [column, 'nominal']))
    const output = statisticalSav(rows, choices)
    fs.writeFileSync(index + '.sav', Buffer.from(await output.arrayBuffer()))
    const doc = await openStudioSav(new File([output], 'generated.sav'))
    const data = { ...statistics(rows, choices), cells: doc.blocks.map(block => block.text) }
    fs.writeFileSync(index + '.json', JSON.stringify(data))
    if (index === 0) {
      // Change both the first category and its last occurrence. Code 1
      // must remain available although only code 2 occurs in the new cases.
      const edited = await doc.save(new Map([[3, '-0.25'], [4, 'Ñandú fuerte'], [10, '']]))
      fs.writeFileSync('edited.sav', Buffer.from(await edited.arrayBuffer()))
      const reopened = await openStudioSav(new File([edited], 'edited.sav'))
      assert.deepEqual(reopened.sav, doc.sav)
      assert.deepEqual(reopened.blocks.slice(3, 6).map(block => block.text), ['-0.25', 'Ñandú fuerte', ''])
      const back = await reopened.save(new Map([[3, '3.45'], [4, 'Lima'], [10, 'Lima']]))
      assert.deepEqual(Buffer.from(await back.arrayBuffer()), Buffer.from(await output.arrayBuffer()))
    }
  }

  // Explicit day columns, including more distinct days than the category
  // dictionary supports. Both paths must use seconds, never row numbers.
  const days = JSON.parse(fs.readFileSync('days.json', 'utf8'))
  const sourceRows = [['Día'], ...days.map(day => [day || ''])]
  const calendar = statisticalSav(sourceRows, undefined, new Set([0]))
  const reader = await openStudioSav(new File([calendar], 'days.sav'))
  assert.deepEqual(reader.blocks.map(block => block.text), sourceRows.flat())
  const revised = await reader.save(new Map([[1, '2024-02-29'], [2, ''], [days.length, '2000-02-29']]))
  const reread = await openStudioSav(new File([revised], 'revised.sav'))
  assert.deepEqual(reread.sav, reader.sav)
  fs.writeFileSync('days.sav', Buffer.from(await calendar.arrayBuffer()))
  fs.writeFileSync('revised.sav', Buffer.from(await revised.arrayBuffer()))

  // A ReadStat-authored fixture, independent of Studio's uncompressed writer.
  const bytes = fs.readFileSync('compressed.sav')
  const original = new File([bytes], 'compressed.sav')
  const doc = await openStudioSav(original)
  const changes = new Map([[3, '152.25'], [4, 'Ñandú'], [5, ''], [6, '-0'], [7, ''], [8, '151']])
  const review = doc.savStudy(changes)
  assert.deepEqual(review.variables.map(v => v.name), ['ingreso', 'zona', 'peso_extra'])
  assert.deepEqual(review.cases.slice(0, 2), [['152.25', '2', '.'], ['-0', '.', '151']])
  const saved = await doc.save(changes)
  const checked = await openStudioSav(new File([saved], 'checked.sav'))
  assert.deepEqual(checked.sav, doc.sav)
  assert.deepEqual(checked.savStudy(new Map()), review)
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), bytes)
  fs.writeFileSync('compressed-edited.sav', Buffer.from(await saved.arrayBuffer()))
  for (const invalid of [fs.readFileSync('ordinal.sav'), bytes.subarray(0, -1)]) {
    await assert.rejects(openStudioSav(new File([invalid], 'unsupported.sav')), { code: 'savUnsupported' })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
"""


def samples():
    # Known scale indices are checked independently of Studio's type inference.
    yield ([["Peso (kg)", "Región", "Ninguno"], ["3.45", "Lima", ""],
            ["-0.20", "Ñandú fuerte", ""], ["", "Lima", ""]], {0}, [])
    yield ([["Ítem d'Oro", "Número", "Categoría 🪻", "Árabe", "Todo vacío", "Clave"],
            ["0.00", "1", "Puno", "مصر", "", "0002"],
            ["-0.0", "1.00", "Norte / Ñ", "قطر", "", "01"],
            ["999999999999999", "-1", "L'Oeste", "áéíóúç", "", "01"],
            ["0.00000000000001", "0", "A\u0301", "空", "", "-"],
            ["-99999999999999.9", "", "=1+1", "Málaga 🏫", "", ""]], {0}, [1])
    wide = [[f"Nº {i}" for i in range(64)]]
    for row in range(186):
        wide.append(["" if (row + col) % 7 == 0 else
                     f"á{row % 117}" if col % 3 else str(row - col) for col in range(64)])
    yield wide, set(range(0, 64, 3)), []
    yield [["a"]] + [[str(i) if i % 3 else ""] for i in range(11999)], {0}, []
    yield [["ú" * 60]] + [["🗺" * 29 + f"{i:04d}"] for i in range(500)], set(), []
    yield [["Vacío", "Todos"], ["", ""], ["", ""]], set(), []
    yield [["Grupo", "Escala"]] + [["a" * i, str(i)] for i in range(1, 121)], {1}, []


def write(folder, tables):
    env = {"PATH": os.environ["PATH"], "LANG": "C.UTF-8", "HOME": str(folder), "NODE_ENV": "test",
           "NODE_OPTIONS": "--require=" + str(ROOT / "scripts/workspace-qa/loopback.cjs")}
    config = folder / "tsconfig.json"
    config.write_text(json.dumps({
        "compilerOptions": {
            "target": "ES2022", "module": "commonjs", "moduleResolution": "node",
            "strict": True, "allowJs": True, "esModuleInterop": True, "skipLibCheck": True,
            "noEmitOnError": True, "rootDir": str(ROOT), "outDir": str(folder),
            "paths": {"@/*": [str(ROOT / "*")]},
        },
        "files": [str(ROOT / "lib/documents/statistical-sav-reader.ts")],
    }), encoding="utf-8")
    subprocess.run(["node", "node_modules/typescript/bin/tsc", "--project", str(config)],
                   cwd=ROOT, env=env, check=True, timeout=120)
    work = folder / "lib/documents"
    (work / "days.json").write_text(json.dumps([d and d.isoformat() for d in days()]), encoding="utf-8")
    source = (ROOT / "tests/fixtures/studio-sav-compressed.sav").read_bytes()
    (work / "compressed.sav").write_bytes(source)
    # Change the second variable's documented measure from nominal to ordinal.
    ordinal = bytearray(source)
    position = source.index(struct.pack("<iiii", 7, 11, 4, 9), 176) + 16 + 12
    assert struct.unpack_from("<i", ordinal, position) == (1,)
    struct.pack_into("<i", ordinal, position, 2)
    (work / "ordinal.sav").write_bytes(ordinal)
    data = [{"rows": rows, "force": force} for rows, _, force in tables]
    subprocess.run(["node", "-e", WRITE_SAMPLES], cwd=work, env=env,
                   input=json.dumps(data).encode(), check=True, timeout=60)
    return work


def check(path, rows, scales, model):
    data, meta = pyreadstat.read_sav(str(path), output_format="dict", user_missing=True)
    heading, *body = rows
    names = [f"v{i + 1}" for i in range(len(heading))]
    assert meta.file_encoding == "UTF-8" and not meta.missing_ranges
    assert meta.number_rows == len(body) and meta.number_columns == len(heading)
    assert meta.column_names == names == list(data) and meta.column_labels == heading
    assert len(model["variables"]) == len(names) and len(model["cases"]) == len(body)
    assert len(model["cells"]) == len(rows) * len(names) and model["cells"][:len(names)] == heading
    labels = {}
    missing = 0
    for i, name in enumerate(names):
        values = [row[i] for row in body]
        scale = i in scales
        # Dict insertion order preserves the first occurrence of exact strings.
        levels = [] if scale else list(dict.fromkeys(value for value in values if value))
        if levels:
            labels[name] = dict(enumerate(levels, 1))
        codes = {value: index for index, value in enumerate(levels, 1)}
        measure = "scale" if scale else "nominal"
        width = 32 if scale else 8
        decimals = max(len(value.partition(".")[2]) for value in values) if scale else 0
        variable = model["variables"][i]
        assert variable["name"] == name and variable["label"] == heading[i]
        assert variable["categories"] == levels and variable["missing"] == values.count("")
        assert variable["measure"] == measure == meta.variable_measure[name]
        assert variable["decimals"] == decimals
        assert meta.variable_display_width[name] == width
        assert meta.original_variable_types[name] == f"F{width}.{decimals}"
        assert len(data[name]) == len(body)
        for row, (value, actual) in enumerate(zip(values, data[name])):
            token = model["cases"][row][i]
            cell = model["cells"][(row + 1) * len(names) + i]
            if not scale or not value:
                assert cell == value, (row, i)
            else:
                assert struct.pack("<d", float(cell)) == struct.pack("<d", float(value)), (row, i)
            if not value:
                assert token == "." and (actual is None or math.isnan(actual)), (row, i)
                missing += 1
            else:
                expected = value if scale else str(codes[value])
                assert token == expected, (row, i)
                assert actual is not None and struct.pack("<d", actual) == struct.pack("<d", float(expected)), (row, i)
    assert meta.variable_value_labels == labels
    return len(heading) * len(body), missing, sum(map(len, labels.values()))


def check_compressed(work):
    def read(name):
        return pyreadstat.read_sav(str(work / name), output_format="dict", user_missing=True)

    raw = (work / "compressed.sav").read_bytes()
    assert raw == (ROOT / "tests/fixtures/studio-sav-compressed.sav").read_bytes()
    result = (work / "compressed-edited.sav").read_bytes()
    terminator = struct.pack("<iiiiqqii", 7, 16, 8, 2, 1, 9, 999, 0)
    start = raw.index(terminator, 176) + len(terminator)
    assert raw[:4] == b"$FL2" and struct.unpack_from("<i", raw, 72) == (1,)
    assert raw[:start] == result[:start] and raw[start:] != result[start:]
    source, meta = read("compressed.sav")
    changed, review = read("compressed-edited.sav")
    _, other = read("ordinal.sav")
    assert other.variable_measure["zona"] == "ordinal"
    assert meta.column_names == ["ingreso", "zona", "peso_extra"]
    assert meta.column_labels == ["Ingreso neto", "Zona", "Peso □"]
    assert meta.variable_measure == {"ingreso": "scale", "zona": "nominal", "peso_extra": "scale"}
    assert meta.variable_value_labels == {"zona": {1: "Árbol", 2: "Ñandú"}}
    for field in ("column_names", "column_labels", "variable_measure", "variable_value_labels", "file_encoding",
                  "original_variable_types", "variable_display_width", "missing_ranges", "number_rows"):
        assert getattr(review, field) == getattr(meta, field)
    source["ingreso"][:2] = [152.25, -0.0]
    source["zona"][:2] = [2, None]
    source["peso_extra"][:2] = [None, 151]

    def exact(values):
        return [None if value is None or math.isnan(value) else struct.pack("<d", value) for value in values]

    for name in meta.column_names:
        assert exact(changed[name]) == exact(source[name]), name


def days():
    # Century boundaries, leap years, long gaps, missing cases and both
    # endpoints of the editor's supported date range. Independent of JS.
    fixed = [date(1582, 10, 14), date(9999, 12, 31), date(1900, 2, 28),
             date(1900, 3, 1), date(1904, 1, 1), date(2000, 2, 29), date(2024, 2, 29)]
    return fixed + [date(1800, 1, 1) + timedelta(days=59 * i) for i in range(5000)] + [None]


def check_calendar(work):
    source = days()
    revised = [date(2024, 2, 29), None] + source[2:-1] + [date(2000, 2, 29)]
    for name, expected in [("days.sav", source), ("revised.sav", revised)]:
        path = str(work / name)
        values, meta = pyreadstat.read_sav(path, output_format="dict")
        assert meta.original_variable_types == {"v1": "SDATE10"}
        assert meta.variable_measure == {"v1": "scale"} and not meta.variable_value_labels
        assert values["v1"] == expected
        raw, _ = pyreadstat.read_sav(path, output_format="dict", disable_datetime_conversion=True)
        assert len(raw["v1"]) == len(expected)
        for n, day in zip(raw["v1"], expected):
            if day is None:
                assert n is None or math.isnan(n)
            else:
                assert n == (day - date(1582, 10, 14)).days * 86400
    print(f"OK {len(source)} SDATE10 cases and an edited copy, dates and raw seconds")


def main():
    if not __debug__:
        raise RuntimeError("Checks require Python assertions")
    tables = list(samples())
    with tempfile.TemporaryDirectory(prefix="sira-sav-") as folder:
        work = write(Path(folder), tables)
        check_compressed(work)
        check_calendar(work)
        results = []
        for i, (rows, scales, _) in enumerate(tables):
            path = work / f"{i}.sav"
            model = json.loads(path.with_suffix(".json").read_text(encoding="utf-8"))
            results.append(check(path, rows, scales, model))
            if i == 0:
                raw = path.read_bytes()
                edited = work / "edited.sav"
                expected = bytearray(raw)
                start = len(raw) - 9 * 8
                struct.pack_into("<dd", expected, start, -0.25, 2)
                struct.pack_into("<d", expected, start + 7 * 8, -sys.float_info.max)
                assert edited.read_bytes() == expected
                changed, meta = pyreadstat.read_sav(str(edited), output_format="dict", user_missing=True)
                assert changed["v1"][:2] == [-0.25, -0.2] and changed["v2"][:2] == [2, 2]
                assert changed["v2"][2] is None or math.isnan(changed["v2"][2])
                assert meta.variable_value_labels == {"v2": {1: "Lima", 2: "Ñandú fuerte"}}
                assert meta.original_variable_types == {"v1": "F32.2", "v2": "F8.0", "v3": "F8.0"}
                # Leave a structurally valid file. Both independent semantic
                # corruptions must be detected even when the reader succeeds.
                for bad in [raw[:-8] + struct.pack("<d", 999), raw.replace(b"Lima", b"Roma", 1)]:
                    target = work / "negative.sav"
                    target.write_bytes(bad)
                    try:
                        check(target, rows, scales, model)
                    except AssertionError:
                        continue
                    raise AssertionError("A corrupted case or dictionary went undetected")
    cells, missing, labels = map(sum, zip(*results))
    print(f"OK {len(tables)} SAV round trips, {cells} cells, {missing} missing, {labels} value labels, "
          "1 edited copy with original codes, 2 negative controls, "
          "1 ReadStat byte-compressed round trip, 2 compressed rejections")


if __name__ == "__main__":
    main()
