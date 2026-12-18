const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const semanticIntentRouter = require('../src/services/agents/semantic-intent-router');
const { buildSemanticIntentAnalysis, INTERNAL } = semanticIntentRouter;
const { buildDomainSignals, applyNegationGuards } = INTERNAL;

test('semantic router compiles research plus Excel into agentic execution', () => {
  const analysis = buildSemanticIntentAnalysis({
    rawUserRequest: 'busca 40 artículos científicos reales y entrégalos en Excel con DOI clicables',
  });

  assert.equal(analysis.intent, 'agent_task');
  assert.equal(analysis.contract.pipeline, 'SpreadsheetPipeline');
  assert.equal(analysis.contract.required_extension, '.xlsx');
  assert.equal(analysis.contract.source_requirements.verification_policy, 'strict');
  assert.ok(analysis.routing.required_tools.includes('web_search'));
  assert.ok(analysis.routing.required_tools.includes('create_document'));
  assert.equal(analysis.structured_intent.intent_primary, 'spreadsheet_generation');
  assert.ok(analysis.skill_plan.selected_skills.some((skill) => skill.id === 'excel_dashboard'));
  assert.ok(analysis.skill_plan.selected_skills.some((skill) => skill.id === 'web_research'));
  assert.ok(analysis.model_routing.selection.model.id);
  assert.equal(analysis.product_os_plan_validation.ok, true);
  assert.ok(analysis.execution_graph.nodes.some((node) => node.id === 'tool_runtime_gateway'));
});

test('semantic router preserves format sovereignty for SVG', () => {
  const analysis = buildSemanticIntentAnalysis({
    rawUserRequest: 'créame un SVG de una casa con dos ventanas',
  });

  assert.equal(analysis.intent, 'doc');
  assert.equal(analysis.contract.pipeline, 'VisualArtifactPipeline');
  assert.equal(analysis.contract.required_extension, '.svg');
  assert.equal(analysis.contract.mime_type, 'image/svg+xml');
  assert.equal(analysis.structured_intent.final_output, 'svg_artifact');
  assert.ok(analysis.skill_plan.quality_rules.includes('format_sovereignty'));
  assert.ok(analysis.contract.validation_plan.some((item) => item.check === 'parses_as_svg'));
});

test('semantic router routes web building to webdev without UI heuristics', () => {
  const analysis = buildSemanticIntentAnalysis({
    rawUserRequest: 'crea una web de una empresa de carros',
  });

  assert.equal(analysis.intent, 'webdev');
  assert.equal(analysis.contract.pipeline, 'CodePipeline');
  assert.equal(analysis.routing.source, 'UniversalTaskContract+ExecutionGraph');
  assert.equal(analysis.structured_intent.intent_primary, 'web_app_build');
  assert.equal(analysis.final_output, 'web_artifact');
  assert.equal(analysis.semantic_profile.output_format, 'web_artifact');
  assert.ok(analysis.skill_plan.selected_skills.some((skill) => skill.id === 'app_builder'));
  assert.ok(analysis.product_os_plan.nodes.some((node) => node.id === 'frontend.build'));
  assert.ok(analysis.confidence >= 0.55);
});

test('semantic router does not advertise html_file for una web de ventas', () => {
  const analysis = buildSemanticIntentAnalysis({
    rawUserRequest: 'créame una web de ventas',
  });

  assert.equal(analysis.intent, 'webdev');
  assert.equal(analysis.final_output, 'web_artifact');
  assert.equal(analysis.semantic_profile.output_format, 'web_artifact');
  assert.notEqual(analysis.final_output, 'html_file');
});

test('semantic router keeps Word sales reports on the document path', () => {
  const analysis = buildSemanticIntentAnalysis({
    rawUserRequest: 'rédactame un informe de ventas en Word',
  });

  assert.equal(analysis.intent, 'doc');
  assert.equal(analysis.contract.required_extension, '.docx');
});

test('semantic router maps repository delivery requests to CI-watch skill without app scaffolding', () => {
  const analysis = buildSemanticIntentAnalysis({
    rawUserRequest: 'toma github.com/openclaw/openclaw, reescribe la idea sin copiar, no cambies la interfaz, haz commit, sube a main y vigila CI verde',
  });

  const selected = analysis.skill_plan.selected_skills.map((skill) => skill.id);

  assert.equal(analysis.intent, 'agent_task');
  assert.equal(analysis.structured_intent.intent_primary, 'code_generation');
  assert.ok(analysis.structured_intent.intent_secondary.includes('repo_delivery'));
  assert.ok(analysis.structured_intent.intent_secondary.includes('ci_watch'));
  assert.ok(analysis.structured_intent.intent_secondary.includes('preserve_ui_scope'));
  assert.ok(analysis.structured_intent.intent_secondary.includes('source_rewrite_not_copy'));
  assert.ok(selected.includes('repo_delivery_ci'));
  assert.equal(selected.includes('app_builder'), false);
  for (const tool of ['git.clone', 'repo.inspect', 'test.run', 'github.actions.monitor']) {
    assert.ok(analysis.skill_plan.required_tools.includes(tool), `missing ${tool}`);
  }
  assert.ok(analysis.skill_plan.quality_rules.includes('watch_newest_main_ci'));
  assert.ok(analysis.skill_plan.quality_rules.includes('no_unrelated_diffs'));
  assert.ok(analysis.product_os_plan_validation.ok);
});

test('semantic router keeps scholarly source requests in grounded chat when no file is requested', () => {
  const analysis = buildSemanticIntentAnalysis({
    rawUserRequest: 'dame 5 artículos científicos sobre estrategias multisensoriales sin ningún formato',
  });

  assert.equal(analysis.intent, 'web_search');
  assert.equal(analysis.contract.pipeline, 'ResearchGroundingPipeline');
  assert.equal(analysis.contract.required_extension, null);
  assert.equal(analysis.contract.artifact_required, false);
});

test('semantic router detects quantitative tasks before generic chat', () => {
  const analysis = buildSemanticIntentAnalysis({
    rawUserRequest: "Calcula el Cronbach's alpha de estas respuestas Likert: [[4,5,3],[5,5,4]]",
  });

  assert.equal(analysis.intent, 'math');
  assert.equal(analysis.contract.pipeline, 'DirectAnswerPipeline');
  assert.ok(analysis.routing.domain_signals.math);
});

test('semantic router keeps explanatory technical prompts as text answers', () => {
  const code = buildSemanticIntentAnalysis({
    rawUserRequest: "qué hace este SQL: SELECT * FROM users WHERE created_at > '2026-01-01'",
  });
  const stats = buildSemanticIntentAnalysis({
    rawUserRequest: '¿Qué es el coeficiente alpha de Cronbach?',
  });
  const finance = buildSemanticIntentAnalysis({
    rawUserRequest: 'cómo calcular el Cap Rate en una inversión inmobiliaria',
  });

  assert.equal(code.structured_intent.intent_primary, 'text_answer');
  assert.equal(stats.structured_intent.intent_primary, 'text_answer');
  assert.equal(finance.structured_intent.intent_primary, 'text_answer');
});

test('semantic router detects deliverables without explicit generation verbs', () => {
  const web = buildSemanticIntentAnalysis({
    rawUserRequest: 'app web con Next.js, TailwindCSS y autenticación con Clerk',
  });
  const sheet = buildSemanticIntentAnalysis({
    rawUserRequest: 'modelo financiero a 3 años con asunciones de churn 5%/mes',
  });
  const thesis = buildSemanticIntentAnalysis({
    rawUserRequest: 'tesis universitaria sobre IA en educación, 30 páginas, capítulos, intro y marco teórico',
  });

  assert.equal(web.structured_intent.intent_primary, 'web_app_build');
  assert.equal(sheet.structured_intent.intent_primary, 'spreadsheet_generation');
  assert.equal(sheet.contract.required_extension, '.xlsx');
  assert.equal(thesis.structured_intent.intent_primary, 'complex_academic_document_generation');
  assert.equal(thesis.contract.required_extension, '.docx');
});

test('semantic router prioritizes explicit output format over uploaded-context answering', () => {
  const doc = buildSemanticIntentAnalysis({
    rawUserRequest: 'analiza este dataset CSV adjunto, dame estadísticas, gráficos clave en PNG y un Word con conclusiones',
  });
  const math = buildSemanticIntentAnalysis({
    rawUserRequest: 'resuelve el sistema 2x+3y=10, 4x-y=5',
  });

  assert.equal(doc.structured_intent.intent_primary, 'complex_academic_document_generation');
  assert.equal(math.structured_intent.intent_primary, 'math_solving');
});

describe('negative-intent guards (improvement #2)', () => {
  test('"no busques en internet" suppresses realtimeLookup', () => {
    const on = buildDomainSignals('busca en internet el precio actual del dolar hoy');
    assert.equal(on.realtimeLookup, true, 'baseline: search request should trigger realtimeLookup');
    const off = buildDomainSignals('no busques en internet, dime tu mejor estimacion del precio actual del dolar hoy');
    assert.equal(off.realtimeLookup, false, 'guard: explicit "no busques" should suppress realtimeLookup');
  });

  test('"sin web" suppresses webdev', () => {
    const on = buildDomainSignals('crea una web para mi empresa de carros');
    assert.equal(on.webdev, true);
    const off = buildDomainSignals('sin web por favor, solo explicame como deberia ser una web para mi empresa de carros');
    assert.equal(off.webdev, false);
  });

  test('"no me hagas un video" suppresses video', () => {
    const on = buildDomainSignals('hazme un video corto sobre el producto');
    assert.equal(on.video, true);
    const off = buildDomainSignals('no me hagas un video, solo describelo en texto');
    assert.equal(off.video, false);
  });

  test('"no necesito un grafico" suppresses viz', () => {
    const on = buildDomainSignals('hazme una grafica de barras con estos datos');
    assert.equal(on.viz, true);
    const off = buildDomainSignals('no necesito un grafico, solo dame los numeros en texto plano');
    assert.equal(off.viz, false);
  });

  test('"no uses gmail" suppresses gmail signal', () => {
    const on = buildDomainSignals('redacta un correo para mi cliente');
    assert.equal(on.gmail, true);
    const off = buildDomainSignals('no uses gmail, solo dictame el correo que deberia escribir');
    assert.equal(off.gmail, false);
  });

  test('guards never invent signals (no false negatives turn into true)', () => {
    // Pure text request; nothing should be flipped on.
    const signals = buildDomainSignals('explicame que es la teoria de la relatividad');
    for (const value of Object.values(signals)) {
      assert.equal(typeof value, 'boolean');
    }
    assert.equal(signals.realtimeLookup, false);
    assert.equal(signals.webdev, false);
    assert.equal(signals.video, false);
  });

  test('"no" used inside an unrelated phrase does NOT spuriously suppress', () => {
    // "no me importa el resultado, pero busca en internet…" → still web_search.
    const signals = buildDomainSignals('no me importa nada mas, busca en internet el precio actual del dolar hoy');
    // The 32-char window between "no" and "internet" is ~40 chars, so the
    // guard correctly leaves realtimeLookup alone.
    assert.equal(signals.realtimeLookup, true);
  });

  test('contrastive "no solo X" does NOT suppress X (architect regression)', () => {
    // Each phrase must (a) fire the affirmative signal, and (b) NOT
    // be suppressed by the contrastive "no solo" / "no únicamente" /
    // "no sólo" construction. We include the freshness-trigger words
    // ("precio…hoy") for realtimeLookup since that's what the
    // affirmative regex requires.
    const s1 = buildDomainSignals('no solo busques en internet el precio actual del dolar hoy, tambien razona sobre los datos');
    assert.equal(s1.realtimeLookup, true, 'no solo busques → search must remain active');

    const s2 = buildDomainSignals('no unicamente crea una web para la empresa de carros, tambien explica la arquitectura');
    assert.equal(s2.webdev, true);

    const s3 = buildDomainSignals('no sólo hagas un video corto, también un resumen en texto');
    assert.equal(s3.video, true);
  });

  test('applyNegationGuards is idempotent and pure on the input shape', () => {
    const signals = { gmail: true, video: true, webdev: false, realtimeLookup: true };
    const out = applyNegationGuards({ ...signals }, 'no uses gmail y tampoco hagas un video');
    assert.equal(out.gmail, false);
    assert.equal(out.video, false);
    assert.equal(out.webdev, false);
    assert.equal(out.realtimeLookup, true);
  });
});

test('ordinary chat uses the same visual operation as Images for commands and contextual follow-ups', () => {
  const files = [{ fileId: 'brand', mimeType: 'image/png' }];
  for (const [text, primary] of [
    ['quitale el fondo a esta imagen', 'image_editing'],
    ['déjala sin fondo', 'image_editing'],
    ['haz transparente el fondo', 'image_editing'],
    ['quiero que le quites el fondo a esta imagen', 'image_editing'],
    ['usa esta foto para una portada de Facebook', 'image_editing'],
    ['reemplaza el fondo por un cielo azul', 'image_editing'],
    ['ahora en azul', 'image_editing'],
    ['crea un banner de un gato', 'image_generation'],
    ['un perro como portada de Facebook', 'image_generation'],
    ['¿Puedes hacerme una imagen de un perro?', 'image_generation'],
    ['Edita el PNG', 'image_editing'],
    ['crea una imagen de un perro como portada de Facebook', 'image_generation'],
  ]) {
    const result = buildSemanticIntentAnalysis({
      rawUserRequest: text,
      conversationHistory: [{ role: 'user', content: text, files: primary === 'image_editing' ? files : [] }],
    });
    assert.equal(result.intent, 'image', text);
    assert.equal(result.contract.primary_intent, primary, text);
  }
  assert.equal(buildSemanticIntentAnalysis({ rawUserRequest: 'Quítale el fondo' }).contract.primary_intent, 'image_editing');
});

test('discussing a picture, declining an edit or attaching a document does not request image work', () => {
  for (const text of [
    '¿Cómo quito el fondo de una imagen de un perro?', 'No le quites el fondo a esta imagen',
    'dame una descripción de una foto de un gato', 'quiero que me expliques cómo quitar el fondo a esta foto',
    'dame un prompt para una imagen de un perro', 'genera un texto alternativo para esta foto',
    '¿Qué dice esta foto?', 'quita el fondo de esta diapositiva', 'quítale el fondo a este documento',
    'traduce «crea una imagen de un perro» al inglés', 'ahora en azul', 'quita el fondo',
  ]) {
    const result = buildSemanticIntentAnalysis({ rawUserRequest: text, files: [{ fileId: 'doc', mimeType: 'application/pdf' }] });
    assert.notEqual(result.intent, 'image', text);
  }
});
