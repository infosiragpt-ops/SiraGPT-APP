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
  assert.equal(calmText('x'.repeat(LONGEST_WORD + 1)), `${'x'.repeat(LONGEST_WORD)}…`);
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
