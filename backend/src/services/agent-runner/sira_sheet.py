"""Pure input checks and A1 formula filling. Never opens or executes a workbook."""
from __future__ import annotations

import math
import re

_GRID = re.compile(r"^\$?([A-Za-z]{1,3})\$?([1-9][0-9]{0,6})$")
_BAD_XML = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
_FUNCTIONS = frozenset("""
ABS ACOS ASIN ATAN ATAN2 AVERAGE AVERAGEA AVERAGEIF AVERAGEIFS AND ADDRESS
CEILING CHAR CHOOSE CLEAN CODE COLUMN COLUMNS COMBIN CONCATENATE COS
COUNT COUNTA COUNTBLANK COUNTIF COUNTIFS CORREL COVAR DATE DATEDIF DATEVALUE DAY DAYS360
DEGREES DOLLAR EDATE EOMONTH EVEN EXACT EXP FACT FALSE FIND FIXED FLOOR FV
GEOMEAN HLOOKUP HOUR IF IFERROR INDEX INT IPMT IRR ISBLANK ISERR ISERROR ISEVEN ISLOGICAL
ISNA ISNONTEXT ISNUMBER ISODD ISTEXT LARGE LEFT LEN LN LOG LOG10 LOOKUP LOWER
MATCH MAX MAXA MEDIAN MID MIN MINA MINUTE MOD MODE MONTH MROUND N NETWORKDAYS NOT NOW
NPER NPV OR ODD PEARSON PERCENTILE PI PMT POWER PPMT PRODUCT PROPER PV QUARTILE QUOTIENT
RADIANS RANK RATE REPLACE REPT RIGHT ROUND ROUNDDOWN ROUNDUP ROW ROWS RSQ
SEARCH SECOND SIGN SIN SLOPE SMALL SQRT STDEV STDEVP SUBSTITUTE SUBTOTAL SUM SUMIF SUMIFS
SUMPRODUCT SUMSQ T TAN TEXT TIME TIMEVALUE TODAY TRIM TRUE TRUNC UPPER VALUE VAR VARP
VLOOKUP WEEKDAY WEEKNUM WORKDAY XIRR XNPV YEAR YEARFRAC
""".split())


def coordinates(ref):
    match = _GRID.fullmatch(ref) if isinstance(ref, str) else None
    if not match:
        raise ValueError("usa referencias A1 completas dentro de la hoja")
    col = 0
    for char in match[1].upper():
        col = col * 26 + ord(char) - 64
    row = int(match[2])
    if col > 16384 or row > 1048576:
        raise ValueError("dirección fuera de A1:XFD1048576")
    return col, row


def rectangle(area):
    ends = area.split(":") if isinstance(area, str) else []
    if not 1 <= len(ends) <= 2:
        raise ValueError("se necesita un rango rectangular A1, por ejemplo B2:C5")
    x, y = coordinates(ends[0])
    x2, y2 = coordinates(ends[-1])
    if x2 < x or y2 < y:
        raise ValueError("indica el rango desde la esquina superior izquierda")
    if (x2 - x + 1) * (y2 - y + 1) > 5000:
        raise ValueError("máximo 5000 celdas por rango")
    return x, y, x2, y2


def checked_scalar(value):
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        if isinstance(value, int) and abs(value) > 999999999999999:
            raise ValueError("usa texto para enteros de más de 15 cifras")
        if not math.isfinite(value) or abs(value) > 9.99999999999999e307:
            raise ValueError("número fuera del rango de Excel")
        return value
    if not isinstance(value, str) or _BAD_XML.search(value) or len(value.encode("utf-16le")) > 65534:
        raise ValueError("valor de celda inválido, usa un escalar o texto de hasta 32767 caracteres")
    return value


def same_scalar(value, expected, *, recalc=False):
    # A boolean is an int in Python. In Excel they have different types.
    if type(value) in (int, float) and type(expected) in (int, float):
        try:
            if not math.isfinite(expected) or not math.isfinite(value):
                return False
            return math.isclose(value, expected, rel_tol=1e-12, abs_tol=1e-8) if recalc else value == expected
        except OverflowError:
            return False
    return (value is None or type(value) in (str, bool)) and type(value) is type(expected) and value == expected


def matches(value, formula, expected):
    if formula is None:
        return same_scalar(value, expected)
    return (isinstance(expected, dict) and list(expected) == ["formula"]
            and isinstance(expected["formula"], str) and expected["formula"] == "=" + formula)


def matrix(op, key, width, height):
    rows = op.get(key)
    if not isinstance(rows, list) or len(rows) != height or any(
            not isinstance(r, list) or len(r) != width for r in rows):
        raise ValueError(f"«{key}» debe ser una matriz de {height} filas y {width} columnas")
    return rows


def _reference(token, sheet, sheets):
    # Separate the final exclamation mark only. A quoted tab may contain
    # exclamation marks, spaces and doubled apostrophes.
    name, sep, coords = token.rpartition("!")
    if sep:
        if re.fullmatch(r"'(?:[^']|'')+'", name):
            name = name[1:-1].replace("''", "'")
        elif not re.fullmatch(r"[\w.]+", name):
            raise ValueError("referencia externa o nombre de hoja inválido")
        if name.casefold() not in sheets or any(ch in name for ch in "[]|"):
            raise ValueError("la referencia debe apuntar a una hoja de este libro")
    else:
        name = sheet
    ends = coords.split(":")
    if len(ends) > 2:
        raise ValueError("referencia no rectangular")
    x1, y1 = coordinates(ends[0])
    x2, y2 = coordinates(ends[-1])
    return name.casefold() == sheet.casefold(), x1, y1, x2, y2


def _tokens(formula, sheet, sheets):
    try:
        from openpyxl.formula.tokenizer import Tokenizer, TokenizerError
    except ImportError as exc:
        raise ValueError("necesito openpyxl para comprobar fórmulas") from exc
    if not isinstance(formula, str) or _BAD_XML.search(formula) or len(formula) > 8193:
        raise ValueError("fórmula de Excel inválida")
    formula = formula.strip()
    text = formula[1:] if formula.startswith("=") else formula
    if not text or len(text.encode("utf-16le")) > 16384:
        raise ValueError("la fórmula debe tener entre 1 y 8192 caracteres")
    try:
        tokens = Tokenizer("=" + text).items
    except (TokenizerError, IndexError, ValueError) as exc:
        raise ValueError("no se pudo analizar la fórmula") from exc
    if not tokens or len(tokens) > 2048:
        raise ValueError("expresión demasiado compleja")

    # Tokenizer detects operand boundaries. It is not a grammar and accepts
    # names, DDE links, arrays and incomplete expressions. Keep a deliberately
    # small, explicit A1 subset and leave existing formulas outside the edit alone.
    stack, need_term = [], True
    for token in tokens:
        kind, sub, value = token.type, token.subtype, token.value
        if kind == "WHITE-SPACE":
            continue
        if kind in ("FUNC", "PAREN") and sub == "CLOSE":
            if not stack or stack[-1][0] != kind:
                raise ValueError("paréntesis sin apertura")
            _, function, pos = stack.pop()
            if need_term and not (pos == 0 and function in ("NOW", "TODAY", "PI", "TRUE", "FALSE", "ROW", "COLUMN")):
                raise ValueError("expresión o argumento incompleto")
            need_term = False
        elif kind in ("FUNC", "PAREN") and sub == "OPEN" and need_term:
            function = value[:-1].upper() if kind == "FUNC" else None
            if len(stack) >= 64 or (function is not None and function not in _FUNCTIONS):
                raise ValueError("función no admitida o demasiados niveles de anidación")
            stack.append((kind, function, 0))
        elif kind == "OPERAND" and need_term and sub in ("RANGE", "NUMBER", "TEXT", "LOGICAL"):
            if sub == "RANGE":
                _reference(value, sheet, sheets)
            if sub == "NUMBER" and not math.isfinite(float(value)):
                raise ValueError("número fuera de rango")
            need_term = False
        elif kind == "OPERATOR-PREFIX" and need_term and value in ("+", "-"):
            continue
        elif kind == "OPERATOR-POSTFIX" and not need_term and value == "%":
            continue
        elif kind == "OPERATOR-INFIX" and not need_term and value in ("+", "-", "*", "/", "^", "&", "=", ">", "<", ">=", "<=", "<>"):
            need_term = True
        elif kind == "SEP" and value == "," and not need_term and stack and stack[-1][0] == "FUNC":
            kind, function, pos = stack[-1]
            stack[-1] = (kind, function, pos + 1)
            need_term = True
        else:
            raise ValueError("expresión no admitida, usa referencias A1 y funciones de Excel en inglés")
    if stack or need_term:
        raise ValueError("fórmula incompleta")
    return tokens


def formulas(formula, bounds, sheet, sheet_names):
    names = {name.casefold() for name in sheet_names}
    tokens = _tokens(formula, sheet, names)
    from openpyxl.formula.translate import Translator, TranslatorError
    left, top, right, bottom = bounds
    output, size = [], 0
    if len(tokens) * (right - left + 1) * (bottom - top + 1) > 250000:
        raise ValueError("divide este relleno de fórmulas en rangos menores")
    for row in range(top, bottom + 1):
        line = []
        for col in range(left, right + 1):
            parts = []
            for token in tokens:
                value = token.value
                if token.type == "OPERAND" and token.subtype == "RANGE":
                    try:
                        value = Translator.translate_range(value, row - top, col - left)
                    except (TranslatorError, ValueError, IndexError) as exc:
                        raise ValueError("una referencia ajustada sale de la hoja") from exc
                    same_sheet, x, y, x2, y2 = _reference(value, sheet, names)
                    if same_sheet and min(x, x2) <= col <= max(x, x2) and min(y, y2) <= row <= max(y, y2):
                        raise ValueError("la fórmula se refiere a su propia celda")
                parts.append(value)
            text = "".join(parts)
            size += len(text.encode("utf-8"))
            if len(text.encode("utf-16le")) > 16384 or size > 2_000_000:
                raise ValueError("fórmulas demasiado largas, divide el rango")
            line.append(text)
        output.append(line)
    return output
