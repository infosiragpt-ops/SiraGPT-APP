'use strict';

/** A text that a person can send is read at once, however long or repetitive it is. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { calmText, calmFile, inOrder, LONGEST_WORD } = require('../src/utils/calm-text');
const { deriveChatTitleFromPrompt, shouldUpgradePersistedChatTitle } = require('../src/services/chat-title');
const { stripCreationWrapper } = require('../src/services/media/image-prompt-fidelity');
const { extractFilePaths } = require('../src/services/document-file-paths');
const { extractIndexMentions } = require('../src/services/searchBrain/index-mentions');
const { buildEnrichedFileContext } = require('../src/services/document-professional-analyzer');
const { analyzeDeep } = require('../src/services/deep-document-analyzer');
const { answerWords } = require('../src/services/chat-thread');
const { extractRegexFlags } = require('../src/services/document-regex-flags');
const { extractWebCrypto } = require('../src/services/document-web-crypto');
const { detectLanguage } = require('../src/services/language-policy');
const { canSearch } = require('../src/services/web/public-target');
const { looksLikePii } = require('../src/services/memory-document');
const { redactUrlsWithCredentials } = require('../src/services/agent-runner/engine-adapter');
const { canonicalizeImageTypos } = require('../src/services/agents/image-directive');
const { isStructuredContent } = require('../src/services/auto-file-bridge');
const { chatGithubRepository } = require('../src/services/agents/software-build-intent');
const { buildUniversalTaskContract } = require('../src/services/agents/universal-task-contract');
const { parseContextRequest } = require('../src/services/docx-engine/context-request');
const { chunkCode } = require('../src/services/code-chunker');
const { parseStacktrace } = require('../src/services/agents/debug-agent');
const { prepareDocumentTextForProfessionalSynthesis } = require('../src/services/message-attachments');
const { sanitizeFinalAnswerDiagnostics } = require('../src/services/react-agent');
const { readChecks } = require('../src/services/media/picture-checks');
const { readLook } = require('../src/services/media/picture-review');
const { readCopy, answersIn } = require('../src/services/media/picture-reading');
const { wrongWords, wordsOf, quotedIn, changesIn } = require('../src/services/media/picture-words');
const { directImagePrompt } = require('../src/services/media/image-rag-director');
const { takePart } = require('../src/services/media/picture-instruction');
const usage = require('../src/services/usage-service');
const { encoding_for_model } = require('tiktoken');

/** What it gives, and never in more than a moment. */
async function atOnce(read, most = 1000) {
  const start = performance.now();
  const given = await read();
  const spent = performance.now() - start;
  assert.ok(spent < most, `${Math.round(spent)} ms`);
  return given;
}

/** A picture pasted as text: one word of `kb` thousand letters. */
const picture = (kb) => 'QWxhZGRpbjpvcGVuIHNlc2FtZQ9fK3xZ'.repeat((kb * 1000) / 32);
const PROSE = 'La gestión administrativa requiere planificación y control. En 2026, el 45,3 % de las PYME mejoró sus ventas.\n';

test('courtesy said many times is still courtesy', async () => {
  const please = ' por favor'.repeat(25);
  assert.equal(await atOnce(() => deriveChatTitleFromPrompt(`ayúdame con mi tarea de historia${please}`)), 'Ayúdame con mi tarea de historia');
  assert.equal(await atOnce(() => deriveChatTitleFromPrompt(`resume${' porfavor'.repeat(25)} el texto`)).then((title) => title.slice(0, 15)), 'Resume porfavor');
  await atOnce(() => shouldUpgradePersistedChatTitle(`ayuda${' porfavor'.repeat(25)} ya`));
  assert.equal(await atOnce(() => stripCreationWrapper(`${'por favor '.repeat(24)}crea una imagen de un perro celeste`)), 'un perro celeste');
  assert.equal(await atOnce(() => stripCreationWrapper(`${'oye '.repeat(26)}un perro`)), `${'oye '.repeat(26)}un perro`);
});

test('a folder with a long name is found in a document', async () => {
  const { paths } = await atOnce(() => extractFilePaths('Guarda en ~/proyecto-de-tesis-2026-final#v2 y lee ~/docs/tesis/capitulo-1.docx, por favor.'));
  assert.deepEqual(paths.filter(({ kind }) => kind === 'home').map(({ path }) => path), ['~/docs/tesis/capitulo-1.docx']);
});

test('an answer that is only the address of a file has no words', async () => {
  assert.equal(answerWords({ content: '![Imagen](/uploads/images/a.png)\n\nhttps://siragpt.com/api/files/1' }), '');
  const nested = `/uploads${'/api/uploads'.repeat(18)}/a.png`;
  assert.equal(await atOnce(() => answerWords({ content: `${nested} listo` })), `${nested} listo`);
});

test('code pasted in a document is read at once', async () => {
  const pattern = '/[a][b]c+/gi';
  assert.deepEqual(extractRegexFlags(`const re = ${pattern};`).entries.length, 1);
  await atOnce(() => extractRegexFlags(`ver /${'[1]'.repeat(26)} y ${pattern}`));
  const usages = "crypto.subtle.importKey('raw', k, a, false, ['encrypt', 'decrypt'])";
  assert.ok(extractWebCrypto(usages).totals.usage > 0);
  await atOnce(() => extractWebCrypto(`${usages}\n[${"'sign'         ".repeat(8)}x`));
});

test('the words around a named index go, and the topic stays', async () => {
  const known = { scielo: 1, scopus: 1, pubmed: 1 };
  assert.equal(extractIndexMentions('clima laboral en scielo y scopus.', known).topicQuery, 'clima laboral.');
  assert.equal(extractIndexMentions('tesis sobre estrés, en scielo, scopus o pubmed', known).topicQuery, 'tesis sobre estrés');
  assert.equal(await atOnce(() => extractIndexMentions(`tesis en scielo${' '.repeat(9000)}sobre estrés`, known)).then(({ topicQuery }) => topicQuery), extractIndexMentions('tesis en scielo sobre estrés', known).topicQuery);
});

test('a document with thousands of blanks, or with a picture inside its text, is analysed at once', async () => {
  const texts = {
    'empty lines': `${PROSE}${'\n'.repeat(2000)}${PROSE}`,
    'empty cells': `Mes\tVentas${'\t'.repeat(2000)}\nEnero\t120\n${PROSE}`,
    'a long blank': `Firma:${' '.repeat(2000)}Fecha: 2026-12-26\n${PROSE}`,
    'a picture in its text': `<img src="data:image/png;base64,${picture(42)}">\n${PROSE}`,
  };
  await buildEnrichedFileContext({ processedFiles: [{ id: 'first', originalName: 'a.txt', mimeType: 'text/plain', extractedText: PROSE }] });
  for (const [name, extractedText] of Object.entries(texts)) {
    const context = await atOnce(() => buildEnrichedFileContext({ processedFiles: [{ id: name, originalName: 'informe.txt', mimeType: 'text/plain', extractedText }] }), 3000);
    // Its size is the one it has.
    assert.match(context.profileBlock, new RegExp(`${extractedText.length.toLocaleString('en-US')} chars`), name);
    await atOnce(() => analyzeDeep(extractedText), 3000);
  }
});

test('a picture pasted as text in a message is read at once', async () => {
  const said = `¿qué es esto y para qué sirve? data:image/png;base64,${picture(60)}`;
  assert.equal(await atOnce(() => detectLanguage(said)), 'es');
  assert.equal(await atOnce(() => canSearch(said)), false);
  await atOnce(() => canSearch(`qué significa ${picture(60)}`));
  assert.equal(await atOnce(() => looksLikePii(said)), false);
  assert.deepEqual([canSearch('escríbeme a ana@correo.pe'), canSearch('abre ftp://a.b/c'), looksLikePii('ana.perez@correo.pe')], [false, false, true]);
  assert.match(String((await atOnce(() => redactUrlsWithCredentials(`https://ana:1234@sitio.pe ${picture(60)}`))).text), /^https:\/\/\[redacted\]@sitio\.pe/);
});

test('a long text pasted in a message is read at once', async () => {
  // Each word is corrected once, however many times it is said.
  const chapter = PROSE.repeat(600);
  const start = performance.now();
  for (let reader = 0; reader < 6; reader += 1) canonicalizeImageTypos(chapter);
  assert.ok(performance.now() - start < 1000);
  assert.equal(canonicalizeImageTypos('crea una imgen de un perro'), 'crea una imagen de un perro');
  assert.equal(await atOnce(() => isStructuredContent(`${'código\n'.repeat(4)}${'uno dos tres\n'.repeat(12_000)}`)), true);
  assert.equal(isStructuredContent(`${'respuesta abierta '.repeat(60)},si,3`), true);
  await atOnce(() => isStructuredContent(`${'respuesta abierta\n'.repeat(12_000)}.`));
  assert.equal(await atOnce(() => chatGithubRepository(`${'`'.repeat(3000)} en github.com/ana/tesis`)).then(Boolean), true);
});

test('while a long document is analysed, the server attends to the rest', async () => {
  let attended = 0;
  const others = setInterval(() => { attended += 1; }, 5);
  await buildEnrichedFileContext({ processedFiles: [{ id: 'long', originalName: 'tesis.txt', mimeType: 'text/plain', extractedText: PROSE.repeat(700) }] });
  clearInterval(others);
  assert.ok(attended > 1, `${attended}`);
});

test('an ordinary text is searched as it is', () => {
  const text = `# Título\n\n\n${PROSE}\n  - uno\t\tdos\n\n| a | b |\n|---|---|\nhttps://siragpt.com/${'a'.repeat(1500)}\n`;
  assert.equal(calmText(text), text);
  assert.equal(calmText(`a${' '.repeat(500)}b${'\n'.repeat(500)}c`), `a${' '.repeat(80)}b${'\n'.repeat(5)}c`);
  // Of an endless word, its start and its end: what follows it is still read.
  const half = 'x'.repeat(LONGEST_WORD / 2);
  assert.equal(calmText(`${half}${half}y`), `${half}…${half.slice(1)}y`);
  assert.ok(calmText('😀'.repeat(LONGEST_WORD)).isWellFormed());
  // A paragraph in a language without spaces is not one word.
  const chinese = '行政管理需要计划和控制，负责人是王先生（wang@example.com）。'.repeat(200);
  assert.equal(calmText(chinese), chinese);
  assert.deepEqual([calmText(null), calmText(undefined), calmText(7)], ['', '', '7']);
  const broken = { id: 'x', get extractedText() { throw new Error('gone'); } };
  assert.equal(calmFile(broken), broken);
  assert.equal(calmFile(null), null);
});

test('the code of a document is quoted with its own lines and indentation', async () => {
  const code = `def main():\n    if ready:\n${' '.repeat(24)}run()\n\n\n${' '.repeat(40)}wait()`;
  const { codeBlocksBlock } = await buildEnrichedFileContext({ processedFiles: [
    { id: 'code', originalName: 'guia.md', mimeType: 'text/markdown', extractedText: `# Guía\n\n\`\`\`python\n${code}\n\`\`\`\n${'\n'.repeat(900)}Fin.` },
  ] });
  for (const line of code.split('\n').filter(Boolean)) assert.ok(codeBlocksBlock.split('\n').some((quoted) => quoted.endsWith(line)), JSON.stringify(line));
});

test('two words of a question are related whatever is said between them', async () => {
  const between = 'para una empresa pequeña con diez empleados, facturación mensual, almacenamiento compartido, '.repeat(4);
  const contract = (rawUserRequest) => buildUniversalTaskContract({ rawUserRequest });
  for (const text of [`¿Cuál es el precio de Slack ${between} hoy?`, `Hoy, ${between} ¿qué precio tiene?`]) assert.equal(contract(text).pipeline, 'ResearchGroundingPipeline', text);
  assert.equal(inOrder(/\bcrea\b/i, /\bweb\b/i).test(`Crea ${between}una web`), true);
  assert.deepEqual(['web y crea', 'crea\nweb', 'recrea web', '', null].map((text) => inOrder(/\bcrea\b/i, /\bweb\b/i).test(text)), [false, false, false, false, false]);
  assert.equal(await atOnce(() => inOrder(/\bcrea\b/i, /\bweb\b/i).test('crea '.repeat(100_000))), false);
});

test('a change to a Word asked for among thousands of empty lines is read at once', async () => {
  const change = `reemplaza «uno${' '.repeat(40)}dos» por «tres»`;
  const read = await atOnce(() => parseContextRequest(`${change}${'\n'.repeat(4000)}`));
  assert.deepEqual(read, parseContextRequest(change));
  await atOnce(() => parseContextRequest(`${PROSE}${'\n'.repeat(4000)}${PROSE}`));
});

test('the tokens of a table of empty cells are counted at once', async () => {
  const count = (text) => usage.calculateTextTokens(text, 'gpt-4');
  // The same tokens as when they are read in one piece.
  const encoder = encoding_for_model('gpt-4');
  const runs = ['\t', ' ', '\n', ' \n', '\t\t\t\n', 'a', 'gestión', 'ACGTTGCA', '─', '=', '😀', '行政管理需要', '\ufffd', '\ufeff'];
  for (const run of runs) for (const [before, after] of [['', ''], ['Firma:', 'Fecha 12']]) {
    const text = `${PROSE}${before}${run.repeat(Math.ceil(1700 / run.length))}${after}\n${PROSE}`;
    assert.equal(count(text), encoder.encode(text).length, JSON.stringify(run));
  }
  encoder.free();
  for (const run of ['\t', ' ', '\n', 'a']) await atOnce(() => count(run.repeat(60_000)));
});

test('a document, or an answer, with thousands of lines of blanks loses only the blanks', async () => {
  const blanks = ' \n'.repeat(20_000);
  const [first, ...rest] = [2022, 2023, 2024, 2025, 2026].map((year) => PROSE.replace('2026', year));
  assert.equal(await atOnce(() => prepareDocumentTextForProfessionalSynthesis(`${first}${blanks}${rest.join('')}`)), [first, ...rest].join('').trim());
  assert.equal(await atOnce(() => sanitizeFinalAnswerDiagnostics(`Uno.${' '.repeat(60_000)}Dos.  \nTres.`)), `Uno.${' '.repeat(60_000)}Dos.\nTres.`);
});

test('the functions of a file are found however long their line is', async () => {
  const names = (file, source) => chunkCode(file, source).filter(({ nodeType }) => nodeType === 'function').map(({ name }) => name);
  const many = Array.from({ length: 90 }, (_, at) => `int argument_${at}`).join(', ');
  assert.deepEqual(names('a.c', `int one(void) {\n  return 1;\n}\n\nstatic int two(${many}) {\n  return 2;\n}\n`), ['one', 'two']);
  assert.deepEqual(names('A.java', `class A {\n}\npublic static int two(${many}) throws IOException, SQLException {\n  return 2;\n}\n`), ['two']);
  assert.deepEqual(names('a.rs', "pub async fn go<'a>(x: &'a str) {\n}\nfn stop () {\n}\n"), ['go', 'stop']);
  for (const name of ['a.c', 'A.java', 'a.rs']) for (const line of ['a b '.repeat(50_000), `fn a${' '.repeat(100_000)}`, `public void a() throws ${' '.repeat(100_000)}`]) await atOnce(() => chunkCode(name, `${line}\n`));
  const file = `${'carpeta/'.repeat(60)}ventas.js`;
  assert.deepEqual(parseStacktrace(`fallo en ${file}:12`), [{ file, line: 12 }]);
  await atOnce(() => parseStacktrace('a.'.repeat(60_000)));
});

test('a request for a picture is directed at once, however long it is', async () => {
  const asked = (again, length) => `crea una imagen de un perro ${again.repeat(length / again.length)}`;
  for (const again of ['a-', 'estilo de la ', '-style ', '1,', ' ']) {
    const request = asked(again, 100_000);
    await atOnce(() => directImagePrompt({ prompt: request, rawUserPrompt: request, aspectRatio: '1:1', quality: '2K', model: 'gpt-image-2', count: 1 }), 2000);
  }
  for (const again of ['a-', '«a» ', 'a, ', ',', ';:', '1,', '0', 's/', '7pm ', ' ', '1 ', '987 654 ', '1/', '28·', '14 | ', 'S/ 9', '12:00 m. ', 'HORA: ']) {
    const request = asked(again, 200_000);
    await atOnce(() => { wordsOf(request); quotedIn(request); });
  }
});

test('what a model says of a picture is read at once, also when it repeats itself without end', async () => {
  const checks = readChecks('MUST a cat\nCOUNT 3 llamas\nWORDS "Mistura 2027"');
  for (const [starts, again] of [
    ['', ' '], ['', 'MUST a\n'], ['WORDS ', '«a»'], ['1: ', '[1,2,3,4]'], ['1: a. NO: ', '['], ['', '1: '], ['', '<think>'],
    ['WORDS "a"', ' instead of "b"'], ['WORDS "a"', ' instead of'], ['WORDS ', 'becomes "a" '], ['WORDS a ', 'instead of '],
    ['READ 1,1,1,1: ', 'a '], ['READ ', '1.'], ['COUNT 1', ' 1'], ['ONLY ', '1,'], ['ONLY ', '1,2,3,4 a|'], ['ONLY', ' '], ['', '«'],
  ]) {
    const reply = starts + again.repeat(60_000 / again.length);
    await atOnce(() => {
      const { read } = readCopy(reply, [{ what: 'llamas' }]);
      changesIn([{ text: 'Mistura 2027', was: 'Mistura 2026' }], read, read);
      readChecks(reply); readLook(reply, checks); answersIn(reply); takePart(reply); wrongWords('Mistura 2027', [{ text: reply }]);
    });
  }
});
