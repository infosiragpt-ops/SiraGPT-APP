"""Build an editable, offline XLSX from a bounded JSON input.

Only this renderer writes formulas. User text, model output and references
are literal strings, including values that start with an Excel operator.
"""

import csv
import io
import json
import re
import sys
import unicodedata
from decimal import Decimal
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from openpyxl import Workbook
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.formatting.rule import ColorScaleRule, FormulaRule
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter, quote_sheetname
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.table import Table, TableStyleInfo
from openpyxl.worksheet.page import PageMargins

BLUE = '175AC4'
NAVY = '142948'
SLATE = '435875'
PALE = 'EDF5FF'
NUMBER = '#,##0.00;[Red](#,##0.00);0.00'
PERCENT = '0.0%;[Red](0.0%);0.0%'
MONTHS = 'Ene Feb Mar Abr May Jun Jul Ago Sep Oct Nov Dic'.split()
LABELS = {
    'sample': 'Datos de ejemplo · Sustituye las cifras antes de tomar decisiones',
    'template': 'Plantilla editable · Completa las celdas de entrada',
    'table': 'Datos de la tabla aportada · Los cálculos se actualizan al editarla',
}


def key(value):
    return ''.join(c for c in unicodedata.normalize('NFD', value.lower()) if not unicodedata.combining(c)).strip()


def put(ws, row, column, value):
    """Never let openpyxl infer formula or error types from untrusted text."""
    cell = ws.cell(row=row, column=column)
    if isinstance(value, str):
        cell.value = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', ' ', value)
        cell.data_type = 's'
    else:
        cell.value = value
    return cell


def append(ws, values):
    target = ws.max_row + 1 if ws['A1'].value is not None else 1
    for column, value in enumerate(values, start=1):
        put(ws, target, column, value)


def typed(value, header, delimiter):
    stripped = value.strip()
    if not stripped:
        return None
    if re.search(r'\b(id|codigo|dni|ruc|telefono|postal|sku|code|phone|identifier)\b', key(header)):
        return value
    if delimiter in (';', '\t') and re.fullmatch(r'-?(?:0|[1-9]\d*),\d{1,2}', stripped):
        stripped = stripped.replace(',', '.')
    if re.fullmatch(r'-?(?:0|[1-9]\d*)(?:\.\d+)?', stripped) and sum(c.isdigit() for c in stripped) <= 15:
        return float(stripped) if '.' in stripped else int(stripped)
    return value


def read_table(selection):
    delimiter = selection['delimiter']
    if 'cells' in selection:
        # The shared Markdown reader already resolved escaped separators
        # and empty edge cells. Apply the same bounds and type checks below.
        rows = selection['cells']
    else:
        text = selection['text'].lstrip('\ufeff')
        rows = [row for row in csv.reader(io.StringIO(text, newline=''), delimiter=delimiter, strict=True) if row]
    if not 2 <= len(rows) <= 2001:
        raise ValueError('rows')
    headers = [h.strip() for h in rows[0]]
    if not 2 <= len(headers) <= 80 or len({h.casefold() for h in headers}) != len(headers):
        raise ValueError('headers')
    if any(not h or len(h) > 255 for h in headers):
        raise ValueError('header')
    if any(len(row) != len(headers) for row in rows):
        raise ValueError('shape')
    data = [[typed(value, headers[i], delimiter) for i, value in enumerate(row)] for row in rows[1:]]
    return headers, data


def numbers(rows, i):
    values = [row[i] for row in rows if row[i] not in ('', None)]
    return bool(values) and all(type(value) in (int, float) for value in values)


def base_dataset(opts):
    """Return name, columns, rows, numeric input indexes, money and annotations."""
    if opts['table']:
        headers, rows = read_table(opts['table'])
        numeric = [i for i in range(len(headers)) if numbers(rows, i)]
        money = [i for i in numeric if re.search(r'ventas|costos|importe|precio|precio unitario|ingreso', key(headers[i]))]
        return 'Datos', headers, rows, numeric, money, []
    sample = opts['example']
    if opts['kind'] == 'inventory':
        names = ['Carpetas', 'Cuadernos', 'Sobres', 'Tijeras', 'Lápices', 'Reglas', 'Marcadores', 'Cintas']
        rows = [[name, 12 + i * 3, 20, round(1.2 + i * 0.3, 2)] for i, name in enumerate(names)]
        return ('Inventario', ['Producto', 'Stock', 'Mínimo', 'Precio unitario'],
                rows if sample else [[None] * 4 for _ in range(12)], [1, 2, 3], [3], [])
    if opts['kind'] == 'budget':
        items = ['Vivienda', 'Alimentación', 'Movilidad', 'Salud', 'Educación', 'Servicios', 'Ocio', 'Otros']
        rows = [[name, 600 - i * 55, 550 - i * 43] if sample else [name, None, None]
                for i, name in enumerate(items)]
        return 'Presupuesto', ['Categoría', 'Presupuesto', 'Gasto real'], rows, [1, 2], [1, 2], []
    if opts['kind'] == 'sales':
        rows = [[month, 12000 + i * 850, 7000 + i * 430] if sample else [month, None, None]
                for i, month in enumerate(MONTHS)]
        return 'Ventas', ['Mes', 'Ventas', 'Costos'], rows, [1, 2], [1, 2], []
    suggested = opts.get('suggested')
    if suggested and suggested.get('headers') and suggested.get('rows'):
        headers = suggested['headers']
        rows = suggested['rows']
        width = len(headers)
        if (2 <= width <= 8 and len({h.casefold() for h in headers}) == width and all(headers)
                and all(len(r) == width for r in rows)):
            valid = [i for i in range(width) if numbers(rows, i)]
            return (suggested.get('sheetName') or 'Datos', headers, rows if sample else [[None] * width for _ in range(12)],
                    valid, [i for i in suggested.get('currencyColumns', []) if i in valid],
                    suggested.get('insights', []) if sample else [])
    rows = [['Elemento ' + str(i), 3 * i, None] if sample else [None, None, None] for i in range(1, 13)]
    return 'Datos', ['Elemento', 'Valor', 'Observaciones'], rows, [1], [], []


def prepare(ws, accent, freeze='A2'):
    ws.sheet_view.showGridLines = False
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.sheet_properties.tabColor = accent
    ws.sheet_view.zoomScale = 95
    ws.page_setup.orientation = 'landscape'
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.page_margins = PageMargins(left=0.35, right=0.35, top=0.55, bottom=0.55, header=0.25, footer=0.25)
    ws.oddFooter.right.text = 'Página &P de &N'
    ws.freeze_panes = freeze


def stripe(ws, row, count, color=NAVY):
    ws.row_dimensions[row].height = 26
    for j in range(1, count + 1):
        cell = ws.cell(row=row, column=j)
        cell.fill = PatternFill('solid', fgColor=color)
        cell.font = Font(name='Calibri', size=11, color='FFFFFF', bold=True)
        cell.alignment = Alignment(horizontal='left', vertical='center', indent=1)


def calculated(opts, headers, numeric):
    kind = opts['kind']
    if not opts['table'] and kind == 'inventory':
        return [
            ('Valor del stock', '=IF(COUNT(B{n},D{n})=2,B{n}*D{n},"")', NUMBER),
            ('Estado', '=IF(COUNT(B{n}:C{n})=2,IF(B{n}<C{n},"Reponer","OK"),"")', None),
        ]
    if not opts['table'] and kind == 'budget':
        return [
            ('Saldo', '=IF(COUNT(B{n}:C{n})=2,B{n}-C{n},"")', NUMBER),
            ('Ejecución', '=IF(OR(COUNT(B{n}:C{n})<2,B{n}=0),"",C{n}/B{n})', PERCENT),
        ]
    keys = [key(h) for h in headers]
    if not opts['table'] and kind != 'sales':
        return []
    if opts['table'] and (not opts['margin'] or any('margen' in h for h in keys)):
        return []
    sales = next((i for i in numeric if keys[i] in ('venta', 'ventas', 'ingresos', 'sales')), None)
    cost = next((i for i in numeric if keys[i] in ('costo', 'costos', 'coste', 'costes', 'costs')), None)
    if sales is None or cost is None:
        return []
    a, b = (get_column_letter(i + 1) + '{n}' for i in (sales, cost))
    diff = get_column_letter(len(headers) + 1) + '{n}'
    delta = a + '-' + b
    if opts['table'] or not opts['example']:
        delta = 'IF(COUNT(' + a + ',' + b + ')=2,' + delta + ',"")'
    return [
        ('Margen', '=' + delta, NUMBER),
        ('Margen %', '=IF(OR(' + a + '=0,' + diff + '=""),"",' + diff + '/' + a + ')', PERCENT),
    ]


def validate_inputs(ws, headers, numeric, inventory):
    last = ws.max_row
    for index in range(len(headers)):
        col = get_column_letter(index + 1)
        if inventory and index in (1, 2):
            rule = DataValidation(type='whole', operator='greaterThanOrEqual', formula1='0')
            hint = 'Usa un entero igual o mayor que cero.'
        elif index in numeric:
            rule = DataValidation(type='custom', formula1=f'ISNUMBER({col}2)')
            hint = 'Escribe un número o deja la celda vacía.'
        else:
            rule = DataValidation(type='textLength', operator='lessThanOrEqual', formula1='32767')
            hint = 'No se admiten más de 32 767 caracteres por celda.'
        rule.allow_blank = True
        rule.showErrorMessage = True
        rule.errorStyle = 'stop'
        rule.errorTitle = 'Revisa el valor'
        rule.error = hint
        ws.add_data_validation(rule)
        rule.add(f'{col}2:{col}{last}')


def data_sheet(wb, opts, dataset, mode):
    sheet_name, headers, rows, numeric, money, _ = dataset
    computed = calculated(opts, headers, numeric)
    fields = headers + [item[0] for item in computed]
    ws = wb.active
    safe_name = re.sub(r'[\\/*?:\[\]\x00-\x1f]', ' ', sheet_name).strip(" '")[:31].rstrip(" '")
    ws.title = 'Datos' if not safe_name or key(safe_name) in ('dashboard', 'interpretacion', 'guia', 'referencias', 'history') else safe_name
    prepare(ws, BLUE, 'B2')
    ws.oddHeader.left.text = LABELS[mode]
    ws.print_title_rows = '1:1'
    append(ws, fields)
    stripe(ws, 1, len(fields))
    for i, header in enumerate(fields):
        width = max([len(str(header)) + 6, 16] + [len(str(r[i])) + 3 for r in rows if i < len(r)])
        ws.column_dimensions[get_column_letter(i + 1)].width = min(width, 44)
    for n, row in enumerate(rows, start=2):
        ws.row_dimensions[n].height = 22
        for col, value in enumerate(row, start=1):
            cell = put(ws, n, col, value)
            cell.font = Font(name='Calibri', color='1E4B87', size=11)
            cell.alignment = Alignment(vertical='center', indent=1)
            if n % 2 == 0:
                cell.fill = PatternFill('solid', fgColor='F0F5FD')
            if col - 1 in money:
                cell.number_format = NUMBER
        for col, (_, formula, fmt) in enumerate(computed, start=len(headers) + 1):
            cell = ws.cell(row=n, column=col, value=formula.format(n=n))
            cell.font = Font(name='Calibri', color='0C655D', bold=True)
            if fmt:
                cell.number_format = fmt
    end = ws.max_row
    validate_inputs(ws, headers, numeric, opts['kind'] == 'inventory' and not opts['table'])
    table = Table(displayName='TablaDatos', ref=f'A1:{get_column_letter(len(fields))}{end}')
    table.tableStyleInfo = TableStyleInfo(name='TableStyleMedium2', showRowStripes=True)
    ws.add_table(table)
    for index in numeric:
        col = get_column_letter(index + 1)
        ws.conditional_formatting.add(f'{col}2:{col}{end}', ColorScaleRule(
            start_type='min', start_color='FFF2DF', mid_type='percentile', mid_value=50,
            mid_color='EFF5FF', end_type='max', end_color='ACDCD4'))
    if computed and computed[-1][0] == 'Estado':
        ws.conditional_formatting.add(f'F2:F{end}', FormulaRule(
            formula=['$F2="Reponer"'], fill=PatternFill('solid', fgColor='FAD7CB')))
    return ws


def dashboard(wb, ws, title, dataset, mode):
    _, headers, _, numeric, money, _ = dataset
    dash = wb.create_sheet('Dashboard')
    prepare(dash, '129285', 'A5')
    dash.merge_cells('A1:J1')
    dash.merge_cells('A2:J2')
    put(dash, 1, 1, title[:112])
    stripe(dash, 1, 10)
    dash['A1'].font = Font(name='Calibri', size=19, color='FFFFFF', bold=True)
    dash.row_dimensions[1].height = 39
    put(dash, 2, 1, LABELS[mode])
    stripe(dash, 2, 10, BLUE)
    for i, label in enumerate(['Campo', 'Total' if numeric else 'Registros', 'Promedio' if numeric else 'En blanco'], 1):
        put(dash, 4, i, label)
    stripe(dash, 4, 3)
    dash.column_dimensions['A'].width = 26
    for col in 'BC':
        dash.column_dimensions[col].width = 18
    for col in 'DEFGHIJ':
        dash.column_dimensions[col].width = 11
    indexes = (numeric or list(range(len(headers))))[:20]
    for row, index in enumerate(indexes, 5):
        col = get_column_letter(index + 1)
        span = f'{quote_sheetname(ws.title)}!{col}2:{col}{ws.max_row}'
        put(dash, row, 1, headers[index])
        dash.row_dimensions[row].height = 25
        dash.cell(row, 2, f'=SUM({span})' if numeric else f'=COUNTA({span})')
        dash.cell(row, 3, f'=IF(COUNT({span})=0,"",AVERAGE({span}))' if numeric else f'=COUNTBLANK({span})')
        for cell in dash[row][:3]:
            cell.fill = PatternFill('solid', fgColor=PALE if row % 2 else 'F8FBFF')
            cell.font = Font(name='Calibri', bold=cell.column == 2, color=NAVY)
            cell.alignment = Alignment(indent=1, vertical='center')
            if numeric and cell.column > 1:
                cell.number_format = NUMBER if index in money or cell.column == 3 else 'General'
    banner = len(indexes) + 6
    dash.merge_cells(start_row=banner, end_row=banner + 2, start_column=1, end_column=3)
    summary = 'Los valores se calculan sobre las filas de la tabla. '
    if mode == 'sample':
        summary += 'Las cifras son ilustrativas.'
    if mode == 'template':
        summary += 'Introduce los primeros datos en la hoja ' + ws.title + '.'
    if len(numeric or headers) > len(indexes):
        summary += ' Se muestran los primeros 20 campos.'
    cell = put(dash, banner, 1, summary)
    cell.font = Font(size=11, color=SLATE)
    cell.alignment = Alignment(wrap_text=True, vertical='center', indent=1)
    chart = LineChart() if ws.title == 'Ventas' else BarChart()
    chart.style = 10
    chart.width, chart.height = 15.2, 8.8
    if numeric:
        # Never include an intervening text column as a numeric series.
        series = (money or numeric)[:3]
        chart.title = ' · '.join(str(headers[i])[:26] for i in series)
        for i in series:
            chart.add_data(Reference(ws, min_col=i + 1, max_col=i + 1, min_row=1, max_row=ws.max_row), titles_from_data=True)
        category = next((i for i in range(len(headers)) if i not in numeric), None)
        if category is not None:
            chart.set_categories(Reference(ws, min_col=category + 1, min_row=2, max_row=ws.max_row))
    else:
        chart.title = 'Registros por campo'
        chart.add_data(Reference(dash, min_col=2, min_row=4, max_row=4 + len(indexes)), titles_from_data=True)
        chart.set_categories(Reference(dash, min_col=1, min_row=5, max_row=4 + len(indexes)))
    chart.legend.position = 'b'
    dash.add_chart(chart, 'D4')
    dash.print_area = 'A1:J' + str(max(25, banner + 2))
    dash.page_setup.fitToHeight = 1


def text_sheet(wb, name, rows):
    sheet = wb.create_sheet(name)
    prepare(sheet, SLATE)
    sheet.column_dimensions['A'].width = 35
    sheet.column_dimensions['B'].width = 86
    for i, row in enumerate(rows, 1):
        append(sheet, row)
        sheet.row_dimensions[i].height = max(34, 17 * (1 + max(len(str(row[0])) // 29, len(str(row[1])) // 74)))
        for cell in sheet[i]:
            cell.font = Font(name='Calibri', bold=cell.column == 1, color=NAVY if cell.column == 1 else SLATE)
            cell.fill = PatternFill('solid', fgColor='F1F6FC' if i % 2 == 0 else 'FFFFFF')
            cell.alignment = Alignment(vertical='center', wrap_text=True, indent=1)
    stripe(sheet, 1, 2)


def cached_values(wb, dataset, opts):
    """Initial results for viewers without a calculation engine.

    Populate only cells generated by calculated() and dashboard(). Never
    evaluate formulas supplied in the input. Excel recalculates on edit.
    """
    ws = wb.active
    _, headers, rows, numeric, _, _ = dataset
    values = {}
    result = {}
    if ws.max_column > len(headers):
        first = get_column_letter(len(headers) + 1)
        second = get_column_letter(len(headers) + 2)
        inventory = ws.cell(1, len(headers) + 2).value == 'Estado'
        budget = ws.cell(1, len(headers) + 2).value == 'Ejecución'
        cols = [1, 2]
        if opts['table']:
            keys = list(map(key, headers))
            cols = [next(i for i in numeric if keys[i] in names) for names in (
                ('venta', 'ventas', 'ingresos', 'sales'), ('costo', 'costos', 'coste', 'costes', 'costs'))]
        for n, row in enumerate(rows, 2):
            a, b = (Decimal(str(row[i])) if type(row[i]) in (int, float) else None for i in cols)
            value, ratio = None, None
            if inventory:
                if a is not None and type(row[3]) in (int, float):
                    value = a * Decimal(str(row[3]))
                if a is not None and b is not None:
                    ratio = 'Reponer' if a < b else 'OK'
            elif a is not None and b is not None:
                value = a - b
                if a != 0:
                    ratio = (b if budget else value) / a
            values[first + str(n)] = value
            values[second + str(n)] = ratio
    for n, i in enumerate((numeric or list(range(len(headers))))[:20], 5):
        items = [row[i] for row in rows if row[i] not in ('', None)]
        count = len(items)
        if numeric:
            total = sum(Decimal(str(item)) for item in items)
            result['B' + str(n)] = total
            result['C' + str(n)] = total / count if count else None
        else:
            result['B' + str(n)] = count
            result['C' + str(n)] = len(rows) - count
    return {'xl/worksheets/sheet1.xml': values, 'xl/worksheets/sheet2.xml': result}


def with_results(payload, cached):
    ns = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
    root = ET.fromstring(payload)
    for cell in root.iter(ns + 'c'):
        if cell.get('r') not in cached or cell.find(ns + 'f') is None:
            continue
        value = cached[cell.get('r')]
        node = cell.find(ns + 'v')
        if node is None:
            node = ET.SubElement(cell, ns + 'v')
        if isinstance(value, str) or value is None:
            cell.set('t', 'str')
            node.text = value or ''
        else:
            cell.set('t', 'n')
            node.text = format(value, '.15g') if isinstance(value, Decimal) else str(value)
    return ET.tostring(root, encoding='utf-8')


def save(wb, path, cached):
    """ExcelJS requires xdr:wsDr, not openpyxl's default drawing namespace."""
    raw = io.BytesIO()
    wb.save(raw)
    for name, ns in {
        '': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
        'xdr': 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing',
        'a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
        'c': 'http://schemas.openxmlformats.org/drawingml/2006/chart',
        'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    }.items():
        ET.register_namespace(name, ns)
    with ZipFile(raw, 'r') as source, ZipFile(path, 'w') as target:
        for part in source.infolist():
            payload = source.read(part)
            if cached.get(part.filename):
                payload = with_results(payload, cached[part.filename])
            elif re.fullmatch(r'xl/drawings/drawing[0-9]+\.xml', part.filename):
                payload = ET.tostring(ET.fromstring(payload), encoding='utf-8')
            elif re.fullmatch(r'xl/worksheets/_rels/sheet[0-9]+\.xml\.rels', part.filename):
                # Keep equivalent package-relative table/drawing targets.
                # ExcelJS matches tables by the relationship string.
                payload = payload.replace(b'Target="/xl/tables/', b'Target="../tables/')
                payload = payload.replace(b'Target="/xl/drawings/', b'Target="../drawings/')
            target.writestr(part, payload)


def build(opts, output):
    mode = 'table' if opts['table'] else ('sample' if opts['example'] else 'template')
    dataset = base_dataset(opts)
    wb = Workbook()
    wb.properties.creator = 'SiraGPT'
    wb.properties.title = opts['title']
    wb.properties.description = LABELS[mode]
    wb.calculation.fullCalcOnLoad = True
    ws = data_sheet(wb, opts, dataset, mode)
    dashboard(wb, ws, opts['title'], dataset, mode)
    details = [[it['finding'], it['interpretation']] for it in dataset[-1]]
    if not details:
        details = [['Procedencia', LABELS[mode]], ['Cobertura', f'{ws.max_row - 1} filas en la hoja {ws.title}.']]
        if opts['kind'] == 'inventory' and not opts['table']:
            details.append(['Reposición', 'Cuando el stock es inferior al mínimo indicado, la columna Estado señala el producto.'])
        if opts['kind'] == 'sales' and not opts['table']:
            details.append(['Margen', 'Ventas menos costos. El porcentaje se calcula sobre las ventas cuando son distintas de cero.'])
        if opts['kind'] == 'budget' and not opts['table']:
            details.append(['Saldo', 'Un saldo negativo señala una partida con gasto superior al importe previsto.'])
    text_sheet(wb, 'Interpretación', [['Aspecto', 'Lectura de los datos']] + details)
    guide = [
        ['Guía del libro', 'Cómo trabajar con las hojas'],
        ['Origen', LABELS[mode]],
        ['Entradas', 'Edita las celdas azules en ' + ws.title + '. Los valores calculados se muestran en verde.'],
        ['Resumen', 'Dashboard usa fórmulas sobre las filas actuales. Revisa los rangos al insertar nuevos registros fuera de la tabla.'],
        ['Celdas de texto', 'El texto importado se conserva literalmente, incluso si comienza por un signo igual.'],
    ]
    text_sheet(wb, 'Guía', guide)
    if opts.get('references'):
        text_sheet(wb, 'Referencias', [['Archivo', 'Extracto de referencia']] +
                   [[ref['name'], ref['excerpt']] for ref in opts['references']])
    save(wb, output, cached_values(wb, dataset, opts))


if __name__ == '__main__':
    try:
        build(json.loads(Path(sys.argv[1]).read_text(encoding='utf-8')), sys.argv[2])
    except (csv.Error, ValueError, TypeError) as exc:
        # No row, embedded string, prompt or source path in an HTTP error.
        sys.exit(65)
