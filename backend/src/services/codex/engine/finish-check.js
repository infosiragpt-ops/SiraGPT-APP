'use strict';

/**
 * codex/engine/finish-check — what the user is told against what was done.
 *
 * The engine ends when its model has nothing else to say. Once, this asks for
 * what is missing (the change, a check, the preview, the pull request). And it
 * never accepts a success that no action shows: after a few tries the answer
 * goes out with a line, written here, that says what was not checked.
 */

const { normalize } = require('../../agents/software-build-intent');
const { extractClaims } = require('../../agents/completion-claim-verifier');
const { taskContract, testSummary } = require('../coding-finalize-guard');

const MAX_REFUSALS = 3;
const CODE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|css|scss|sass|less|html?|json|py|rb|go|rs|java|kt|php|cs|sql|prisma|sh)$/i;

const NAMES = {
  tests: 'las pruebas', build: 'la compilación', types: 'los tipos', lint: 'el lint', syntax: 'la sintaxis',
  preview: 'la vista previa', pullRequest: 'el pull request', deploy: 'la publicación', files: 'los cambios en los archivos',
};
const list = (kinds) => {
  const names = kinds.map((kind) => NAMES[kind]);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names.at(-1)}` : names[0];
};

const ZERO_TESTS = /\bno tests? (?:found|ran|specified|to run|files? found)\b|\bno test files\b|^\s*[#ℹ]\s*tests 0\s*$|\bran 0 tests\b|\bcollected 0 items\b|\b0 passing\b/im;
const SOME_TESTS = /\b[1-9]\d* (?:passed|passing|tests?|examples?)\b|^\s*[#ℹ]\s*pass [1-9]\d*\s*$|^ok\s+\S+/im;
/** What a check says when it finds errors, and when it finds none. An empty output is said by most compilers. */
const SAYS = {
  build: [/build failed|failed to compile|compilation failed|error TS\d+|error during build/i, /built in|compiled successfully|build (?:succeeded|successful|completed)|✓.*built/i],
  types: [/error TS\d+|found [1-9]\d* errors?/i, /^\s*$|found 0 errors/i],
  lint: [/\([1-9]\d* errors?|\b[1-9]\d* errors?\b/i, /^\s*$|\b0 errors?\b/i],
  syntax: [/SyntaxError/, /^\s*$/],
};

/** true: it passed. false: it found errors. null: the output does not say. */
function outcomeIn(kind, output) {
  if (kind === 'tests') {
    if (testSummary(output)) return true;
    return /\b[1-9]\d* (?:failed|failing|failures?)\b|^\s*[#ℹ]\s*fail [1-9]\d*\s*$|^not ok \d|^FAIL\b/im.test(output) ? false : null;
  }
  const [bad, good] = SAYS[kind];
  return bad.test(output) ? false : good.test(output) ? true : null;
}

/** What the actions of the turn show, in order. */
function proofOf(actions) {
  const proof = { passed: new Map(), failed: new Map(), codeChange: -1, change: -1, preview: -1, pullRequests: new Set() };
  actions.forEach(({ tool, args, reading, observation }, index) => {
    const ok = observation?.ok === true && !observation.error;
    if (tool === 'project_write' || tool === 'project_edit') {
      if (!ok) return;
      proof.change = index;
      if (CODE_FILE.test(args.path)) proof.codeChange = index;
    } else if (tool === 'project_exec' && reading) {
      if (reading.mayChange && observation?.exitCode != null) proof.change = index;
      if (observation?.exitCode == null) return;
      const output = String(observation.output || '');
      for (const { kind, masked } of reading.checks) {
        const said = outcomeIn(kind, output);
        const none = kind === 'tests' && ZERO_TESTS.test(output) && !SOME_TESTS.test(output);
        const passed = observation.exitCode === 0 && !masked ? !none && (said ?? true) : said === true;
        if (passed) {
          proof.passed.set(kind, index);
          proof.failed.delete(kind);
        } else if (said === false || observation.exitCode !== 0) {
          proof.failed.set(kind, index);
          proof.passed.delete(kind);
        }
      }
    } else if (tool === 'project_preview_start' || tool === 'project_preview_status') {
      proof.preview = ok && observation.status?.ready === true && !observation.status.error ? index : -1;
    } else if (tool === 'project_preview_stop') {
      proof.preview = -1;
    } else if (tool === 'project_open_pull_request' && ok && observation.prUrl) {
      proof.pullRequests.add(observation.prUrl);
    }
  });
  return proof;
}

const GOOD = '(?:pasan|pasaron|pasa|paso|pasando|pass(?:ed|es|ing)?|superad[oa]s?|correct[oa]s?|correctamente|exitos[oa]s?|verdes?|green|ok|limpi[oa]s?|clean|sin errores|no errors)';
const near = (subject) => new RegExp(`\\b(?:${subject})\\b.{0,60}\\b${GOOD}\\b|\\b(?:pasaron|pasan|passed|passing|superad[oa]s)\\b.{0,40}\\b(?:${subject})\\b`);
const CLAIMS = {
  tests: near('tests?|pruebas?|specs?'),
  build: /\b(?:compila(?:n|do|da)?|compilo|compiles|compiled|compilacion|build)\b.{0,40}\b(?:sin errores|correctamente|correct[oa]|exitos[oa]|exito|limpi[oa]|pasa|paso|ok|successfully|success|passes|passed|clean|no errors)\b/,
  types: new RegExp(`\\b(?:typecheck|type check|tipos|tsc|typescript)\\b.{0,40}\\b${GOOD}\\b|\\bsin errores de (?:tipos?|typescript)\\b`),
  lint: new RegExp(`\\b(?:lint|linter|eslint)\\b.{0,40}\\b${GOOD}\\b`),
  preview: /\b(?:vista previa|preview)\b.{0,60}\b(?:list[oa]|disponible|activa|abierta|corriendo|funcionando|funciona|ready|running|available|live)\b/,
  pullRequest: /\b(?:abri|cree|creado|creada|abierto|opened|created)\b.{0,60}\b(?:pr|pull request)\b/,
  deploy: new RegExp('\\b(?:desplegue|publique|i (?:have )?(?:deployed|published))\\b'
    + '|\\b(?:he|hemos|ya|fue|quedo|esta|queda|sido|been|was|is|now)\\s+(?:desplegad|publicad|deployed|published|live\\b)'
    + '|\\b(?:desplegad[oa]|publicad[oa]|deployed|published|live)\\s+(?:en|on|to|in)\\s+(?:produccion|production|internet|linea|vercel|netlify|la web)\\b'
    + '|\\b(?:fusione|fusionad[oa]|merged)\\b.{0,30}\\b(?:pr|pull request|main|master|rama|branch|produccion|production)\\b'),
};
/** With the accents it has: «cambié» says what was done, «cambie» asks for it. */
const CHANGED = new RegExp('(?<!\\p{L})(?:'
  + 'cambié|actualicé|modifiqué|agregué|añadí|creé|corregí|edité|implementé|refactoricé|eliminé|borré|renombré|reemplacé|moví|ajusté|integré|escribí|arreglé|apliqué|incorporé|reescribí|separé|extraje|quité|configuré|instalé'
  + '|hice (?:[\\p{L}\\d]+ ){0,3}cambios?'
  + '|h(?:e|emos) (?:cambiado|actualizado|modificado|agregado|añadido|creado|corregido|editado|implementado|refactorizado|eliminado|borrado|renombrado|reemplazado|movido|ajustado|integrado|escrito|arreglado|aplicado|incorporado|reescrito|separado|extraído|quitado|configurado|instalado)'
  + "|i(?:'ve| have)? (?:also |now )?(?:changed|updated|added|created|fixed|implemented|removed|deleted|renamed|replaced|moved|refactored|edited|modified|rewrote|wrote|installed)"
  + ')(?!\\p{L})', 'u');
/** A wish, an instruction or a negation says nothing about what happened. */
const NOT_A_CLAIM = /^\s*(?:ejecuta|corre|verifica|comprueba|run|check)\b|\b(?:no|nunca|ni|tampoco|sin (?:ejecutar|probar|comprobar|publicar|desplegar)|aun|todavia|falta|faltan|pendientes?|si|cuando|para que|hasta que|debe|deben|deberia|deberias|puedes|podrias|quieres|not|never|yet|if|when|until|should|must|can|could|want|pending|fallo|fallaron|falla|fallan|failed|fails|failing)\b/;
const NO_ERRORS = /\b(?:no (?:hay |tiene |has )?(?:errors?|errores)|has no errors|without (?:any )?errors?|(?:zero|cero|0) (?:errors?|errores))\b/g;

function claimsIn(answer) {
  // Code and commands are shown, not claimed.
  const prose = String(answer).toLowerCase().replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/`[^`\n]*`/g, ' … ');
  const said = prose.split(/[.!?;\n,]|\s+(?:y|and|pero|but|aunque|though)\s+/)
    .map((clause) => ({ clause, plain: normalize(clause).replace(NO_ERRORS, 'sin errores') }))
    .filter(({ plain }) => !NOT_A_CLAIM.test(plain));
  const clauses = said.map(({ plain }) => plain);
  const kinds = Object.keys(CLAIMS).filter((kind) => clauses.some((clause) => CLAIMS[kind].test(clause)));
  if (said.some(({ clause }) => CHANGED.test(clause)) || extractClaims(answer).some(({ kind }) => kind === 'file_created' || kind === 'doc_edited')) kinds.push('files');
  // «Publiqué el PR» is about the pull request.
  if (kinds.includes('deploy') && clauses.filter((clause) => CLAIMS.deploy.test(clause)).every((clause) => /\b(?:pr|pull request)\b/.test(clause))) {
    kinds[kinds.indexOf('deploy')] = 'pullRequest';
  }
  return [...new Set(kinds)];
}

/** What the user asks for, under the name `taskContract` gives it. */
const ASKED = { pullRequest: 'pr', files: 'mutation' };

const PR_URL = /https?:\/\/github\.com\/[^\s/)]+\/[^\s/)]+\/pull\/\d+/g;

/**
 * @param {object} turn
 * @param {string} turn.query
 * @param {object[]} turn.actions   the live list of what the engine did: `{ tool, args, observation, reading? }`
 * @param {boolean} turn.resumed    the conversation had earlier turns: they may be talking about those
 * @param {string} turn.known       what was already said in the chat
 * @param {boolean} turn.readOnly   the user allowed no changes
 * @returns {(answer: string) => { ok: true, answer: string } | { ok: false, category: string, message: string }}
 */
function createFinishCheck({ query, actions, resumed = false, known = '', readOnly = false }) {
  const contract = taskContract(query);
  let refusals = 0;

  function unproven(answer, proof) {
    const says = {
      tests: () => proof.passed.get('tests') > proof.codeChange,
      build: () => Math.max(proof.passed.get('build') ?? -1, proof.passed.get('types') ?? -1) > proof.codeChange,
      types: () => Math.max(proof.passed.get('build') ?? -1, proof.passed.get('types') ?? -1) > proof.codeChange,
      lint: () => proof.passed.get('lint') > proof.codeChange,
      preview: () => proof.preview >= 0,
      pullRequest: () => proof.pullRequests.size > 0,
      deploy: () => false,
      files: () => proof.change >= 0,
    };
    // Without a change, a chat that goes on may be talking about what an earlier turn showed.
    const earlier = resumed && proof.change < 0;
    const kinds = claimsIn(answer).filter((kind) => !says[kind]() && !(earlier && kind !== 'deploy' && !contract[ASKED[kind] ?? kind]));
    const links = String(answer).match(PR_URL) ?? [];
    if (links.some((link) => !proof.pullRequests.has(link) && !known.includes(link) && !query.includes(link))) kinds.push('pullRequest');
    return [...new Set(kinds)];
  }

  function missing(proof) {
    const asks = [];
    if (contract.mutation && proof.change < 0) asks.push('No cambiaste ningún archivo del proyecto. Si el usuario pidió un cambio, hazlo ahora o explica con claridad por qué no se puede. Si solo preguntaba, responde sin cambiar nada.');
    if (proof.failed.size) asks.push(`La última ejecución de ${list([...proof.failed.keys()])} terminó con errores. Corrige la causa y vuelve a ejecutarla. Si no se puede, dilo con el error exacto.`);
    else if (proof.codeChange >= 0 && Math.max(proof.preview, ...proof.passed.values()) < proof.codeChange) {
      asks.push('Cambiaste código y no lo comprobaste después. Ejecuta las pruebas, el compilador o el build del proyecto y corrige lo que falle. Si el proyecto no tiene ninguno, dilo.');
    } else if (contract.tests && !proof.passed.has('tests')) asks.push('El usuario pidió las pruebas y no se ejecutaron.');
    if (contract.preview && proof.preview < 0) asks.push('Abre la vista previa con project_preview_start y confirma con project_preview_status que responde.');
    if (contract.pr && !proof.pullRequests.size) asks.push('El usuario pidió un pull request. Ábrelo con project_open_pull_request, o explica qué lo impide.');
    return asks;
  }

  return (answer) => {
    const proof = proofOf(actions);
    const claims = unproven(answer, proof);
    const asks = refusals || readOnly ? [] : missing(proof);
    if (!String(answer).trim()) asks.push('Falta la respuesta para el usuario.');
    if (claims.length) {
      asks.push(`Tu respuesta da por hecho algo que ninguna acción demuestra: ${list(claims)}. Compruébalo ahora, o escribe la respuesta sin afirmarlo. Ejecuta cada comprobación sola, sin «|| true», «;» ni «|», para que cuente su código de salida.`
        + (claims.includes('deploy') ? ' Aquí no hay ninguna herramienta que publique ni fusione.' : ''));
    }
    if (!asks.length) return { ok: true, answer };
    if (refusals >= MAX_REFUSALS) return { ok: true, answer: claims.length ? `${answer}\n\n**Sin comprobar:** ${list(claims)}.` : answer };
    refusals++;
    return {
      ok: false,
      category: claims.length ? 'E_VERIFICATION_REJECTED' : 'missing_tools',
      message: ['[Comprobación de SiraGPT. El usuario no ve este mensaje.]', ...asks,
        'Cuando termines, escribe otra vez la respuesta completa para el usuario: es la única que leerá.'].join('\n'),
    };
  };
}

module.exports = { claimsIn, createFinishCheck, proofOf };
