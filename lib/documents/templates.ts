import type { WriteFormat } from "./model"

export const templates = {
  tplReport: "docx", tplSlides: "pptx", tplBudget: "xlsx", tplJira: "csv",
  tplConfluence: "html", tplAtlas: "json", tplSps: "sps", tplQda: "qdc", tplNotebook: "ipynb", tplBook: "epub",
} as const satisfies Record<string, WriteFormat>

export type Template = keyof typeof templates

/** Example content only. No client data, connector access or code execution. */
export function example(key: Template, spanish: boolean) {
  const pair = (es: string, en: string) => spanish ? es : en
  switch (key) {
    case "tplReport": return pair(
      "# Informe trimestral\n\n## Resumen\nEl piloto avanzó de **12** a **18** participantes.\n\n## Indicadores\n| Indicador | Anterior | Actual |\n| --- | --- | --- |\n| Participantes | 12 | 18 |\n| Sesiones | 4 | 6 |\n\n## Próximos pasos\n- Validar los resultados\n- Preparar la siguiente sesión",
      "# Quarterly report\n\n## Summary\nThe pilot grew from **12** to **18** participants.\n\n## Indicators\n| Metric | Previous | Current |\n| --- | --- | --- |\n| Participants | 12 | 18 |\n| Sessions | 4 | 6 |\n\n## Next steps\n- Review the results\n- Prepare the next session",
    )
    case "tplSlides": return pair(
      "# Proyecto Horizonte\n---\n# Qué aprendimos\n- Dieciocho participantes en dos sedes\n| Sede | Sesiones | Participantes |\n| --- | --- | --- |\n| Norte | 3 | 10 |\n| Sur | 3 | 8 |\n---\n# Próximos pasos\n- Validar las conclusiones\n- Programar el siguiente taller",
      "# Horizon project\n---\n# What we learned\n- Eighteen participants across two sites\n| Site | Sessions | Participants |\n| --- | --- | --- |\n| North | 3 | 10 |\n| South | 3 | 8 |\n---\n# Next steps\n- Review findings\n- Schedule the next workshop",
    )
    case "tplBudget": return pair(
      "Concepto,Cantidad,Precio,Total\nMateriales,12,20,=B2*C2\nTransporte,2,35,=B3*C3\nTotal,,,=SUM(D2:D3)",
      "Item,Quantity,Price,Total\nMaterials,12,20,=B2*C2\nTransport,2,35,=B3*C3\nTotal,,,=SUM(D2:D3)",
    )
    case "tplJira": return "Summary,Issue Type,Description,Priority,Labels\n" + pair(
      "Revisar informe,Task,Validar los indicadores,Medium,piloto\nPublicar guía,Task,Preparar la versión final,Low,piloto",
      "Review report,Task,Check the indicators,Medium,pilot\nPublish guide,Task,Prepare the final version,Low,pilot",
    )
    case "tplAtlas": return pair(
      "# Revisión del piloto\nAcuerdos para la siguiente semana.\n\n## Indicadores\n| Sede | Visitas |\n| --- | --- |\n| Norte | 18 |\n| Sur | 12 |\n\n## Siguientes pasos\n- Confirmar el horario\n- Revisar las notas",
      "# Pilot review\nDecisions for next week.\n\n## Indicators\n| Location | Visits |\n| --- | --- |\n| North | 18 |\n| South | 12 |\n\n## Next steps\n- Confirm the schedule\n- Review the notes",
    )
    case "tplConfluence": return pair(
      '<!doctype html>\n<html lang="es"><head><meta charset="utf-8"><title>Guía del equipo</title></head>\n<body>\n<h1>Guía del equipo</h1>\n<h2>Objetivo</h2>\n<p>Documentar las decisiones del piloto.</p>\n<h2>Acuerdos</h2>\n<ul><li>Revisar los datos cada viernes.</li></ul>\n</body></html>',
      '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Team guide</title></head>\n<body>\n<h1>Team guide</h1>\n<h2>Goal</h2>\n<p>Document pilot decisions.</p>\n<h2>Agreements</h2>\n<ul><li>Review the data every Friday.</li></ul>\n</body></html>',
    )
    case "tplBook": return pair(
      "# Apuntes del litoral\nUn recorrido por la costa.\n## El puerto\nAl **amanecer** se ven los primeros barcos.\n### Cuaderno de campo\n- Hora de salida\n- Lugar de observación\n## La bahía\nEn la orilla se distinguen huellas de aves.",
      "# Notes from the coast\nA trip along the shore.\n## The harbor\nThe first boats arrive at **dawn**.\n### Field notes\n- Departure time\n- Observation site\n## The bay\nBird tracks appear along the shoreline.",
    )
    case "tplNotebook": return pair(
      "# %% [markdown]\n# Visitas al museo\nDatos ficticios de tres salas.\n# %%\nvisitas = [12, 18, 15]\npromedio = sum(visitas) / len(visitas)\nprint(promedio)\n# %% [markdown]\n## Pregunta\n¿Qué sala superó el promedio?",
      "# %% [markdown]\n# Museum visits\nSynthetic counts for three galleries.\n# %%\nvisits = [12, 18, 15]\naverage = sum(visits) / len(visits)\nprint(average)\n# %% [markdown]\n## Question\nWhich gallery exceeded the average?",
    )
    case "tplSps": return "* " + pair("Ejemplo con datos sintéticos.", "Synthetic data example.") +
      "\nDATA LIST FREE / id score.\nBEGIN DATA\n1 12\n2 16\n3 14\nEND DATA.\nDESCRIPTIVES VARIABLES=score /STATISTICS=MEAN STDDEV MIN MAX.\n"
    case "tplQda": return '<?xml version="1.0" encoding="UTF-8"?>\n<CodeBook xmlns="urn:QDA-XML:codebook:1.0">\n  <Codes>\n' +
      '    <Code guid="e70fb1cf-b5a7-4461-ab97-b1d43ab8d481" name="' + pair("Participación", "Participation") +
      '" isCodable="true" color="#2355A6">\n      <Description>' + pair("Referencias a la asistencia.", "References to attendance.") +
      '</Description>\n    </Code>\n  </Codes>\n</CodeBook>\n'
  }
}
