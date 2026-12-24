"""Compare a reviewed, local SAV with the two reports downloaded before its save."""

from io import BytesIO
from math import isclose, isnan
from pathlib import Path
from statistics import correlation, linear_regression, mean, median, stdev
import sys

import pyreadstat
from openpyxl import load_workbook


def report(path):
    book = load_workbook(BytesIO(Path(path).read_bytes()), data_only=False)
    assert book.sheetnames == ["Resumen", "Resultados", "Casos", "Diccionario"]
    for sheet in book:
        for row in sheet:
            for cell in row:
                assert cell.data_type != "f" and cell.hyperlink is None
                assert cell.value not in ("Clave", "Reserva", "=1+1")
    return {sheet.title: list(sheet.values)[1:] for sheet in book}


def verify(original, saved, groups_path, fit_path):
    source, initial = pyreadstat.read_sav(original, output_format="dict")
    revised, meta = pyreadstat.read_sav(saved, output_format="dict")
    for key in ("column_names", "column_labels", "variable_measure", "variable_value_labels",
                "original_variable_types", "variable_display_width", "file_encoding", "missing_ranges"):
        assert getattr(meta, key) == getattr(initial, key)
    labels = meta.variable_value_labels["v1"]
    assert labels == {1: "Lima", 2: "Sur"}
    assert source["v1"][0] == 1 and source["v2"][0] == 4.12
    assert revised["v1"][:3] == [2, 2, 2] and revised["v2"][:2] == [6, 8.24]

    def data(name):
        return [None if value is None or isnan(value) else value for value in revised[name]]

    groups = report(groups_path)
    assert groups["Diccionario"] == [
        ("v1", "Sede", "Nominal", 1, "Lima"), ("v1", "Sede", "Nominal", 2, "Sur"),
        ("v2", "Importe", "Escala", None, None),
    ]
    complete = []
    for i, (code, value) in enumerate(zip(data("v1"), data("v2")), 1):
        included = code is not None and value is not None
        status = "Incluido" if included else "Excluido"
        assert groups["Casos"][i - 1] == (i, status, labels.get(code), value)
        if included:
            complete.append(value)
    assert len(groups["Resultados"]) == 1
    row, = groups["Resultados"]
    assert row[:2] == ("Sur", len(complete))
    expected = [mean(complete), median(complete), stdev(complete), min(complete), max(complete)]
    assert len(row) == 7 and all(isclose(a, b) for a, b in zip(row[2:], expected))
    summary = dict(groups["Resumen"])
    assert (summary["Casos incluidos"], summary["Casos excluidos"]) == (2, 2)

    fit = report(fit_path)
    assert [row[0] for row in fit["Diccionario"]] == ["v2", "v5"]
    metrics = dict(fit["Resumen"])
    pairs = [(x, y) for x, y in zip(data("v2"), data("v5")) if x is not None and y is not None]
    x, y = zip(*pairs)
    assert (metrics["Casos incluidos"], metrics["Casos excluidos"]) == (3, 1)
    assert [tuple(row[2:]) for row in fit["Casos"] if row[1] == "Incluido"] == pairs
    slope, intercept = linear_regression(x, y)
    assert isclose(metrics["Pendiente"], slope)
    assert isclose(metrics["Intercepto"], intercept)
    assert isclose(metrics["r de Pearson"], correlation(x, y))
    assert isclose(metrics["R²"], correlation(x, y) ** 2)


if __name__ == "__main__":
    verify(*sys.argv[1:])
