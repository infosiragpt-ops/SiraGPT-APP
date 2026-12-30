'use strict';

/**
 * The readers of a message run on the thread that serves everyone: a text of
 * thousands of repeated signs or words has to take twice as long when it is
 * twice as long, never four times. 80,000 back quotes stopped the server for
 * eighteen seconds.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { readOrders, askedIn, tells } = require('../src/services/orders-in-text');
const { asksForAFile, formatAsked, codeFileAsked } = require('../src/services/file-request');
const { readDocumentRequest } = require('../src/services/document-request');
const { readComputerRequest } = require('../src/services/computer/computer-request');
const { readCodingRequest, chatGithubRepository, isCodeOnlyRequest } = require('../src/services/agents/coding-request');
const { readNeeds, goesOnToToday } = require('../src/services/agents/request-needs');
const { buildRequestBrief } = require('../src/services/request-brief');
const { buildUniversalTaskContract } = require('../src/services/agents/universal-task-contract');
const { needsFreshWebContext } = require('../src/orchestration/web-search-tools');
const { withoutRefused } = require('../src/services/request-negation');
const { routeTurn } = require('../src/services/turn-router');
const { extractConcepts } = require('../src/services/concept-extractor');
const pictureFormat = require('../src/services/media/picture-format');
const { formatReadings } = require('../src/services/media/format-doubts');
const { pictureCount, pictureDoubt, saysHowItShouldBe } = require('../src/services/media/media-request');
const { recalledPictures } = require('../src/services/media/picture-recall');
const { readableText } = require('../src/services/media/chat-pictures');
const { backgroundIntent } = require('../src/services/media/image-cutout');
const { leansOnTheLast } = require('../src/services/media/whole-request');
const agentic = require('../src/services/agents/agentic-trigger');
const { fileConversionIntent } = require('../src/services/agent-runner/conversion-intent');
const { documentOutputIntent } = require('../src/services/document-editing/document-output-intent');
const { parseDocxPrecisionRequest } = require('../src/services/document-editing/docx-precision-intent');
const { resolveSlideScope, parsePresentationTitleEdit } = require('../src/services/document-editing/presentation-title-intent');
const { isReadOnlyDocumentReview, wordReviewScope } = require('../src/services/document-editing/review-intent');
const { localWordInstruction, isContentGeneratingOfficeRequest } = require('../src/services/document-editor/chat-document-editor');
const { isSectionReplacement } = require('../src/services/docx-engine/section-request');
const { isSourcePreservingEditRequest } = require('../src/services/source-preserving-document-edit');
const { parseHighlightRequest } = require('../src/modules/doc-sandbox/shared/pdf-highlight-intent');
const { claimsARun, tellWhatRan } = require('../src/services/agents/execution-record');

// The turn that ran a program: what it gave, the program and the answer are as long as they come.
const MEAN = 'Calcula con Python la media de 3, 5, 8 y 13';
const record = ({ goal = MEAN, source = 'print((3+5+8+13)/4)', stdout = '7.25', answer = 'La media es 7,25.' }) => tellWhatRan(answer, { ordersToRun: 'calculation' }, {
  goal, steps: [{ actions: [{ tool: 'python_exec', args: JSON.stringify({ source }), observation: { ok: true, exitCode: 0, stdout } }] }],
});

const WORD = [{ originalName: 'informe.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }];

const READERS = {
  readOrders,
  askedIn,
  tells,
  asksForAFile,
  formatAsked,
  codeFileAsked,
  readDocumentRequest,
  readComputerRequest,
  readCodingRequest,
  chatGithubRepository,
  aboutARepository: (said) => readCodingRequest(`${said} https://github.com/acme/tienda, ${said}`),
  isCodeOnlyRequest: (said) => isCodeOnlyRequest(`crea una app con ${said}`), // of what is not an order to make something it reads nothing
  readNeeds,
  goesOnToToday,
  buildRequestBrief: (prompt) => buildRequestBrief({ prompt }),
  buildUniversalTaskContract: (said) => buildUniversalTaskContract({ rawUserRequest: said.slice(0, 12_000) }), // the most it takes
  needsFreshWebContext,
  withoutRefused,
  routeTurn: (said) => routeTurn({ text: said }),
  extractConcepts,
  readFormat: pictureFormat.readFormat,
  readFormats: (said) => pictureFormat.readFormats(said, pictureFormat.readFormat),
  readFileTypes: pictureFormat.readFileTypes,
  formatReadings: (said) => formatReadings(said, pictureFormat.readFormat),
  formatReadingsOfAChange: (said) => formatReadings(said, pictureFormat.readNewFormat),
  recalledPictures,
  pictureCount,
  pictureDoubt: (said) => pictureDoubt(said, { inView: true }),
  saysHowItShouldBe,
  readableText,
  backgroundIntent,
  leansOnTheLast,
  isAgenticActionRequest: agentic.isAgenticActionRequest,
  isArtifactDeliverableRequest: agentic.isArtifactDeliverableRequest,
  isDocumentEditRequest: (said) => agentic.isDocumentEditRequest(said, WORD),
  fileConversionIntent,
  documentOutputIntent,
  parseDocxPrecisionRequest,
  resolveSlideScope,
  parsePresentationTitleEdit,
  isReadOnlyDocumentReview,
  wordReviewScope,
  localWordInstruction,
  isContentGeneratingOfficeRequest,
  isSectionReplacement,
  isSourcePreservingEditRequest: (said) => isSourcePreservingEditRequest(said, WORD),
  parseHighlightRequest,
  claimsARun,
  programThatRan: (source) => record({ source }),
  programThatIsCut: (source) => record({ source: `x = "${source}` }),
  whatItGave: (stdout) => record({ stdout }),
  answerOfARun: (answer) => record({ answer }),
};
const REPEATED = ['.', '-', '\\', 'a\\', '…', '`', '```', '```js\n', '~~~\n', '«', '“', '"', "'", '(', '- ', '. ', ', ', ': ', '\n', ' ', '\t', '|', '> ', '👍 ', '0', '0 ', '1.000 ', 'x', 'A', 'a ', 'en un ', 'el la los las ', 'un una el la ', 'hoja de ', 'formato para ', 'hazme ', 'hazme una tabla de ', 'necesito un excel ', '«crea un word» ', 'no me des ni ', 'me dijo que haga ', '¿qué ', 'código html ', 'cambia la cita ', 'abre www.a.com/ ', 'https://a.com/a?b=c ', 'github.com/a/b ', 'a.b.c/d ', 'a.', 'a-', 'a\n', 'a/', 'de ', 'no ', 'la imagen ', '#', '[', '![', '<', 'una historia de mi bar ', 'gracias ', 'con mi logo y ', 'a 25 soles '];
const LONG = 12_000;
const SLOW = 60; // milliseconds: what takes less than this at the double cannot be growing too fast

const LENGTH = { buildUniversalTaskContract: 5_900 };
// Glued to a letter on both sides: a pattern that looks for signs at the edge of a word finds none.
const text = (unit, length) => `revisa a${unit.repeat(Math.ceil(length / unit.length)).slice(0, length)}fin ¿qué te parece?`;
// Of the processor, not of the clock: what else the machine is doing does not count.
const takes = (read, said, times = 1) => Math.min(...Array.from({ length: times }, () => {
  const from = process.cpuUsage();
  read(said);
  const { user, system } = process.cpuUsage(from);
  return (user + system) / 1000;
}));
const growsTooFast = (read, unit, length, times) => {
  const [once, twice] = [takes(read, text(unit, length), times), takes(read, text(unit, length * 2), times)];
  return twice > SLOW && twice > once * 3 ? [unit, Math.round(once), Math.round(twice)] : null;
};

for (const [name, read] of Object.entries(READERS)) {
  test(`${name}: a text twice as long takes about twice as long`, () => {
    const grows = [];
    for (const unit of REPEATED) {
      const length = LENGTH[name] || LONG;
      if (takes(read, text(unit, length * 2)) < SLOW) continue;
      const slow = growsTooFast(read, unit, length, 3) && growsTooFast(read, unit, length, 7);
      if (slow) grows.push(slow);
    }
    assert.deepEqual(grows, []);
  });
}
