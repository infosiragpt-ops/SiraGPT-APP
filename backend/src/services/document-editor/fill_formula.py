"""One bounded, local A1 column fill. No workbook code or formulas are executed."""
from decimal import Decimal, localcontext
from hashlib import sha256
import json
import math
from pathlib import Path
import re
from zipfile import ZipFile

from lxml import etree
from sira_office import OfficePackage, S, xl_sheets, xlsx_apply, idx_to_col
from sira_sheet import coordinates, rectangle, formulas, _tokens

SOURCE = Path("uploads/source.xlsx")
OUTPUT = Path("outputs/copy.xlsx")
AGGREGATE = re.compile(r"(SUM|AVERAGE|MIN|MAX)\(([^()]+)\)")
MAX_INPUTS = 32000
MAIN = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"


class Decline(Exception):
    pass


def require(condition, reason="unsupported"):
    if not condition:
        raise Decline(reason)


def select_book(name):
    with ZipFile(SOURCE) as archive:
        entries = archive.infolist()
        require(len(entries) <= 512 and sum(p.file_size for p in entries) <= 32 * 1024 * 1024)
    book = OfficePackage(str(SOURCE))
    require(not any(re.search(r"signature|vba|macro|^xl/(?:activeX|embeddings|pivot|charts|external|connections|calcChain|metadata)",
                              part, re.I) for part in book.names))
    types = book.xml("[Content_Types].xml")
    require([part.get("ContentType") for part in types if part.get("PartName") == "/xl/workbook.xml"] == [MAIN])
    for part in book.names:
        if part.endswith(".rels"):
            require(all(link.get("TargetMode", "Internal") == "Internal" for link in book.xml(part)))
    wb = book.xml("xl/workbook.xml")
    protection = wb.find(S("workbookProtection"))
    require(protection is None or not protection.attrib, "protected")
    calc = wb.find(S("calcPr"))
    require(calc is None or (calc.get("calcMode", "auto") == "auto" and calc.get("iterate", "0") in ("0", "false")))
    sheets = xl_sheets(book)
    require(0 < len(sheets) <= 32 and len({s["part"] for s in sheets}) == len({s["name"].casefold() for s in sheets}) == len(sheets))
    matches = [s for s in sheets if name is None or s["name"] == name]
    require(len(matches) == 1, "sheet")
    return book, sheets, matches[0]


def read_cells(book, sheets, dest):
    """Clear stale formula results only, including dependants in other tabs."""
    cells, hidden, spans, previous = {}, set(), [], {}
    remaining, formula_budget = 100000, 5000
    names = {sheet["name"].casefold() for sheet in sheets}
    for sheet in sheets:
        part = sheet["part"]
        root = book.xml(part)
        require(root.tag == S("worksheet") and len(root.findall(S("sheetData"))) == 1)
        require(sheet["state"] == "visible" and root.find(S("sheetProtection")) is None, "protected")
        if sheet == dest:
            require(all(node.get("zeroHeight", "0") in ("0", "false") for node in root.findall(S("sheetFormatPr"))), "protected")
            require(root.find(S("protectedRanges")) is None and root.find(S("extLst")) is None, "protected")
            for col in root.iter(S("col")):
                if col.get("hidden", "0") not in ("0", "false") or float(col.get("width", 1)) <= 0:
                    spans.append((int(col.get("min")), 1, int(col.get("max")), 1048576))
            for merge in root.iter(S("mergeCell")):
                spans.append(rectangle(merge.get("ref")))
        for row in root.find(S("sheetData")):
            index = int(row.get("r"))
            if sheet == dest and (row.get("hidden", "0") not in ("0", "false") or float(row.get("ht", 1)) <= 0):
                hidden.add(index)
            for cell in row.findall(S("c")):
                remaining -= 1
                require(remaining >= 0)
                if sheet == dest:
                    key = coordinates(cell.get("r"))
                    require(index == key[1] and key not in cells and cell.get("r") == idx_to_col(key[0]) + str(index))
                    cells[key] = cell
                formula = cell.find(S("f"))
                if formula is not None:
                    formula_budget -= 1
                    require(formula_budget >= 0 and formula.get("t", "normal") == "normal" and not formula.get("ref"))
                    _tokens(formula.text, sheet["name"], names)
                    # Detach all caches. Only the simplest numeric cells on the
                    # target sheet can qualify for independent verification.
                    if (sheet == dest and cell.get("t", "n") == "n" and set(cell.attrib) <= {"r", "s", "t"}
                            and len(cell) == 2 and cell[0] is formula and not formula.attrib and not len(formula)
                            and cell[1].tag == S("v") and not cell[1].attrib and not len(cell[1]) and cell[1].text):
                        previous[key] = cell[1]
                    for cached in cell.findall(S("v")):
                        if cached.text:
                            cell.remove(cached)
                            book.touch(part)
    require(len(spans) <= 128)
    return cells, hidden, spans, previous


def check_formats(book, root, cells, touched):
    # A numeric value can be concealed by its number format (for example
    # ";;;") even if the row and column are displayed. Include inherited styles
    # for destinations that have no cell element yet.
    used = {int(cells[key].get("s", 0)) for key in touched if key in cells}
    rows, columns = {y for _, y in touched}, {x for x, _ in touched}
    for row in root.find(S("sheetData")):
        if int(row.get("r")) in rows and row.get("s"):
            used.add(int(row.get("s")))
    for col in root.iter(S("col")):
        if col.get("style") and any(int(col.get("min")) <= x <= int(col.get("max")) for x in columns):
            used.add(int(col.get("style")))
    if not book.has("xl/styles.xml"):
        require(used <= {0}, "protected")
        return
    styles = book.xml("xl/styles.xml")
    records = styles.find(S("cellXfs"))
    custom = {int(n.get("numFmtId")): n.get("formatCode", "") for n in styles.iter(S("numFmt"))}
    for index in used:
        require(records is not None and 0 <= index < len(records), "protected")
        style = records[index]
        lock = style.find(S("protection"))
        require(lock is None or lock.get("hidden", "0") in ("0", "false"), "protected")
        require(style.get("quotePrefix", "0") in ("0", "false"), "protected")
        fmt = int(style.get("numFmtId", 0))
        if fmt not in custom:
            require(0 <= fmt <= 11 or fmt in (37, 38, 39, 40, 48), "protected")
            continue
        # Explicit zero placeholders in all numeric sections. Leave quoted
        # currency symbols alone, but reject conditional, date and hidden forms.
        code = re.sub(r'"[^"]*"|\[\$[^]]*\]', '', custom[fmt])
        sections = code.split(";")
        require(len(sections) <= 4 and all("0" in section and
                re.fullmatch(r"[0#,.% ()$€£+-]+", section) for section in sections[:3]), "protected")


def source_value(cells, key, touched, bounds):
    col, first, _, last = bounds
    require(not (key[0] == col and first <= key[1] <= last), "formula")
    touched.add(key)
    cell = cells.get(key)
    require(cell is not None and cell.get("t", "n") == "n" and len(cell) == 1 and
            cell[0].tag == S("v") and not len(cell[0]) and cell[0].text, "inputs")
    return cell[0].text


def excel_precision(number):
    # Numeric XML can contain more digits than Excel can faithfully import.
    # Never round a long identifier, a subnormal or an overflowing input.
    require(not number or -307 <= number.adjusted() <= 307, "precision")
    require(Decimal(format(float(number), ".15g")) == number, "precision")
    return number


def decimal_value(raw):
    require(len(raw) <= 64 and re.fullmatch(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[Ee][+-]?[0-9]{1,3})?", raw), "inputs")
    return excel_precision(Decimal(raw))


def aggregate_cache(expr, request, cells, touched, bounds, readings):
    """One translated horizontal range. No expressions, text coercion or cached inputs."""
    match = AGGREGATE.fullmatch(expr)
    require(match and match[1] == request["aggregate"], "aggregate")
    try:
        area = rectangle(match[2])
        left, y, right, bottom = area
    except ValueError:
        raise Decline("aggregate")
    width = right - left + 1
    require(y == bottom and 2 <= width <= 128, "aggregate")
    require(width * request["count"] <= MAX_INPUTS, "budget")
    numbers = [decimal_value(source_value(cells, (x, y), touched, bounds)) for x in range(left, right + 1)]
    readings.append((area, numbers))
    return aggregate_value(match[1], numbers)


def aggregate_value(function, numbers):
    if function in ("MIN", "MAX"):
        value = min(numbers) if function == "MIN" else max(numbers)
    else:
        # Cover the entire supported exponent span and 128 addends before
        # division. Reject cancellation that makes a binary sum unreliable.
        with localcontext() as context:
            context.prec = 650
            total = excel_precision(sum(numbers, Decimal(0)))
            running = 0.0
            for number in numbers:
                running += float(number)
            require(math.isclose(running, float(total), rel_tol=1e-14), "precision")
            value = total / len(numbers) if function == "AVERAGE" else total
        require(not value or -307 <= value.adjusted() <= 307, "precision")
    return repr(float(value)) if value else "0"


def visible(key, hidden, spans):
    x, y = key
    return y not in hidden and not any(a <= x <= c and b <= y <= d for a, b, c, d in spans)


def restore_verified(book, root, cells, hidden, spans, previous, readings):
    """Keep only unchanged results over direct inputs that this edit just validated."""
    if not readings or not previous:
        return
    verified = dict(readings)
    remaining = MAX_INPUTS - sum(len(numbers) for _, numbers in readings)
    keep = set()
    for key, cached in previous.items():
        match = AGGREGATE.fullmatch(cells[key][0].text)
        if not match or not visible(key, hidden, spans):
            continue
        try:
            # A matching rectangle also excludes the destination, formulas,
            # other sheets, hidden cells and stale or indirect inputs.
            numbers = verified.get(rectangle(match[2]))
            if numbers is None:
                continue
            remaining -= len(numbers)
            if remaining < 0:
                return
            if aggregate_value(match[1], numbers) == cached.text:
                keep.add(key)
        except (ValueError, Decline):
            continue
    if keep:
        try:
            check_formats(book, root, cells, keep)
        except (ValueError, Decline):
            return
        for key in keep:
            cells[key].append(previous[key])


def plan(request, book, sheet, root, cells, hidden, spans, previous):
    try:
        bounds = rectangle(request["range"])
        col, first, last_col, last = bounds
        require(col == last_col and 1 <= last - first + 1 == request["count"] <= 500, "range")
        expression = request["formula"]
        require(len(expression) <= 256 and expression.startswith("="), "formula")
        grid = formulas(expression, bounds, sheet, [sheet])
    except ValueError:
        raise Decline("formula")
    for rule in root.iter(S("dataValidation")):
        for ref in rule.get("sqref", "").split():
            x, y, xx, yy = rectangle(ref)
            require(not (x <= col <= xx and y <= last and yy >= first), "protected")
    if request.get("aggregate"):
        calc = book.xml("xl/workbook.xml").find(S("calcPr"))
        require(calc is None or calc.get("fullPrecision", "1") in ("1", "true"), "precision")
    touched = set()
    targets = {}
    readings = []
    for row, (expr,) in enumerate(grid, first):
        cell = cells.get((col, row))
        if cell is not None:
            require(set(cell.attrib) <= {"r", "s", "t"} and cell.get("t", "n") == "n" and
                    all(node.tag == S("v") and not node.text for node in cell), "occupied")
        touched.add((col, row))
        cached = aggregate_cache(expr, request, cells, touched, bounds, readings) if request.get("aggregate") else None
        targets[idx_to_col(col) + str(row)] = (expr, cell.get("s") if cell is not None else None, cached)
        if cached is not None:
            continue
        has_reference = divisor = False
        for token in _tokens(expr, sheet, {sheet.casefold()}):
            if token.type == "WHITE-SPACE":
                continue
            if token.type == "OPERAND" and token.subtype == "RANGE":
                require("!" not in token.value and ":" not in token.value, "formula")
                raw = source_value(cells, coordinates(token.value), touched, bounds)
                value, has_reference = float(raw), True
            elif token.type == "OPERAND" and token.subtype == "NUMBER":
                require(re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", token.value) and len(token.value.replace(".", "")) <= 15, "formula")
                value = float(token.value)
            else:
                # A denominator must be a single number or direct cell, so a zero
                # can be detected without evaluating an arbitrary expression.
                require(not divisor and token.value in ("(", ")", "+", "-", "*", "/"), "formula")
                divisor = token.value == "/"
                continue
            require(math.isfinite(value) and (not divisor or value != 0), "formula")
            divisor = False
        require(has_reference and not divisor, "formula")
    require(all(visible(key, hidden, spans) for key in touched), "protected")
    check_formats(book, root, cells, touched)
    restore_verified(book, root, cells, hidden, spans, previous, readings)
    return targets


def other_cells(book, sheets, part, targets):
    result = sha256()
    for sheet in sheets:
        for cell in book.xml(sheet["part"]).iter(S("c")):
            if sheet["part"] != part or cell.get("r") not in targets:
                result.update(etree.tostring(cell, with_tail=False))
    return result.digest()


def main():
    request = json.loads(Path("tmp/request.json").read_text(encoding="utf-8"))
    book, sheets, sheet = select_book(request["sheet"])
    part, name = sheet["part"], sheet["name"]
    targets = plan(request, book, name, book.xml(part), *read_cells(book, sheets, sheet))
    preserved = other_cells(book, sheets, part, targets)
    result = xlsx_apply(book, {"op": "fill_formula", "sheet": name, "range": request["range"],
                               "formula": request["formula"]}, {})
    require(result["changed"] == len(targets))
    if request.get("aggregate"):
        for cell in book.xml(part).iter(S("c")):
            target = targets.get(cell.get("r"))
            if target is not None:
                require(len(cell) == 1 and cell[0].tag == S("f") and cell[0].text == target[0])
                etree.SubElement(cell, S("v")).text = target[2]
    book.xml("xl/workbook.xml").find(S("calcPr")).set("forceFullCalc", "1")
    book.touch("xl/workbook.xml")
    modified = book.save(str(OUTPUT))
    reopened = OfficePackage(str(OUTPUT))
    require(book.names == reopened.names and set(modified) <= {"xl/workbook.xml", *(s["part"] for s in sheets)})
    require(all(book.data[p] == reopened.data[p] for p in book.names if p not in modified))
    require(reopened.xml("xl/workbook.xml").find(S("calcPr")).get("fullCalcOnLoad") == "1")
    require(preserved == other_cells(reopened, sheets, part, targets))
    found = set()
    cached = 0
    for cell in reopened.xml(part).iter(S("c")):
        ref = cell.get("r")
        if ref in targets:
            expr, style, value = targets[ref]
            require(ref not in found and cell.get("t", "n") == "n" and len(cell) == (2 if value is not None else 1))
            require(cell[0].tag == S("f") and cell[0].text == expr)
            if value is not None:
                require(cell[1].tag == S("v") and cell[1].text == value)
                cached += 1
            require(style is None or cell.get("s") == style)
            found.add(ref)
    require(found == targets.keys())
    return {"ok": True, "input": sha256(SOURCE.read_bytes()).hexdigest(), "output": sha256(OUTPUT.read_bytes()).hexdigest(),
            "range": request["range"], "count": len(targets), "cached": cached}


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Decline as error:
        print(json.dumps({"ok": False, "reason": str(error)}))
    except Exception:
        # Never return cell values, formulas, sheet names or parser diagnostics.
        print(json.dumps({"ok": False, "reason": "unsupported"}))
