"""Check the synthetic workbook downloaded in statistics.spec with openpyxl."""
from io import BytesIO
from pathlib import Path
import statistics
import sys
from openpyxl import load_workbook


def main(filename):
    # Playwright's temporary path uses a UUID without the download extension.
    workbook = load_workbook(BytesIO(Path(filename).read_bytes()), data_only=False)
    try:
        assert workbook.sheetnames == ["Resumen", "Resultados", "Casos", "Diccionario"]
        for worksheet in workbook:
            assert worksheet.freeze_panes == "A2"
            assert worksheet.auto_filter.ref and not worksheet.tables
            assert all(cell.data_type != "f" for row in worksheet for cell in row)
        cases = list(workbook["Casos"].values)[1:]
        x, y = zip(*[(a, b) for _, included, a, b in cases if included == "Incluido"])
        assert x == (1, 3, 4, 6) and y == (7, 3, 1, -3)
        summary = dict(list(workbook["Resumen"].values)[1:])
        assert summary["Casos incluidos"] == 4 and summary["Casos excluidos"] == 3
        assert summary["Pendiente"] == -2 and summary["Intercepto"] == 9
        assert summary["r de Pearson"] == -1 and summary["R²"] == 1
        results = {label: values for label, *values in list(workbook["Resultados"].values)[1:]}
        assert results["Media"] == [statistics.mean(x), statistics.mean(y)]
        assert results["Mediana"] == [statistics.median(x), statistics.median(y)]
        for group, actual in zip((x, y), results["Desv. estándar muestral"]):
            assert abs(statistics.stdev(group) - actual) < 1e-12
    finally:
        workbook.close()
    print("OK")


if __name__ == "__main__":
    main(sys.argv[1])
