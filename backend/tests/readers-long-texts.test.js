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
const { asksForAFile, formatAsked } = require('../src/services/file-request');
const { readDocumentRequest } = require('../src/services/document-request');
const { readComputerRequest } = require('../src/services/computer/computer-request');
const { readCodingRequest, chatGithubRepository } = require('../src/services/agents/coding-request');
const { readNeeds } = require('../src/services/agents/request-needs');
const { buildRequestBrief } = require('../src/services/request-brief');
const { buildUniversalTaskContract } = require('../src/services/agents/universal-task-contract');

const READERS = {
  readOrders,
  askedIn,
  tells,
  asksForAFile,
  formatAsked,
  readDocumentRequest,
  readComputerRequest,
  readCodingRequest,
  chatGithubRepository,
  readNeeds,
  buildRequestBrief: (prompt) => buildRequestBrief({ prompt }),
  buildUniversalTaskContract: (said) => buildUniversalTaskContract({ rawUserRequest: said.slice(0, 12_000) }), // the most it takes
};
const REPEATED = ['.', '-', '…', '`', '```', '```js\n', '~~~\n', '«', '“', '"', "'", '(', '- ', '. ', ', ', ': ', '\n', ' ', '\t', '|', '> ', '👍 ', '0', '0 ', '1.000 ', 'x', 'A', 'a ', 'en un ', 'el la los las ', 'un una el la ', 'hoja de ', 'formato para ', 'hazme ', 'hazme una tabla de ', 'necesito un excel ', '«crea un word» ', 'no me des ni ', 'me dijo que haga ', '¿qué ', 'código html ', 'cambia la cita ', 'abre www.a.com/ ', 'https://a.com/a?b=c ', 'github.com/a/b ', 'a.b.c/d '];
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
