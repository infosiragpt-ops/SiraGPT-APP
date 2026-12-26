'use strict';

const assert = require('node:assert/strict');
const { describe, test } = require('node:test');

const { run, SCRUB_MARKER } = require('../src/jobs/scrub-deleted-user-content');
const metrics = require('../src/utils/metrics');

function buildPrismaStub() {
  const state = {
    users: [
      { id: 'u-old', email: 'alice@example.com', deletedAt: new Date('2026-01-01T00:00:00Z') },
      { id: 'u-recent', email: 'recent@example.com', deletedAt: new Date() }, // inside grace
    ],
    chats: {
      'u-old': [{ id: 'c-1' }, { id: 'c-2' }],
      'u-recent': [{ id: 'c-3' }],
    },
    messages: {
      'c-1': [
        { id: 'm-1', content: 'call me at +14155552671', metadata: { note: 'reach carol@example.com' }, files: JSON.stringify([{ originalName: 'dave@example.com.pdf' }]) },
        { id: 'm-2', content: 'no pii', metadata: { piiScrubbed: true } }, // skipped
      ],
      'c-2': [
        { id: 'm-3', content: 'email me at bob@example.com', metadata: null },
      ],
      'c-3': [
        { id: 'm-4', content: 'inside grace, should not be touched', metadata: {} },
      ],
    },
    files: {
      'u-old': [
        { id: 'f-1', filename: 'a@b.com.pdf', originalName: 'a@b.com.pdf', extractedText: 'ssn 123-45-6789', processingError: null },
      ],
      'u-recent': [
        { id: 'f-2', filename: 'safe.pdf', originalName: 'safe.pdf', extractedText: 'nothing', processingError: null },
      ],
    },
    updatedMessages: [],
    updatedFiles: [],
    preferenceEvents: {
      'u-old': [
        {
          id: 'pe-1',
          promptText: 'mail ada@example.com',
          responseText: 'sure, ada@example.com',
          notes: 'call +14155552671',
          reasonCode: 'invented',
          judgeScore: null,
        },
      ],
      'u-recent': [],
    },
    updatedPrefs: [],
  };

  return {
    user: {
      async findMany({ where }) {
        // emulate `deletedAt: { lt: cutoff, not: null }`
        const cutoff = where.deletedAt.lt;
        return state.users.filter((u) => u.deletedAt && u.deletedAt < cutoff);
      },
    },
    chat: {
      async findMany({ where }) {
        return state.chats[where.userId] || [];
      },
    },
    message: {
      async findMany({ where }) {
        const ids = where.chatId.in;
        const out = [];
        for (const id of ids) out.push(...(state.messages[id] || []));
        return out;
      },
      async update({ where, data }) {
        state.updatedMessages.push({ id: where.id, data });
        return { id: where.id, ...data };
      },
    },
    file: {
      async findMany({ where }) {
        return state.files[where.userId] || [];
      },
      async update({ where, data }) {
        state.updatedFiles.push({ id: where.id, data });
        return { id: where.id, ...data };
      },
    },
    preferenceEvent: {
      async findMany({ where }) {
        return state.preferenceEvents[where.userId] || [];
      },
      async update({ where, data }) {
        state.updatedPrefs.push({ id: where.id, data });
        return { id: where.id, ...data };
      },
    },
    _state: state,
  };
}

describe('scrub-deleted-user-content', () => {
  test('scrubs PII from soft-deleted users past the window', async () => {
    const prisma = buildPrismaStub();
    const result = await run({
      prisma,
      scrubAfterDays: 27,
      now: new Date('2026-05-19T00:00:00Z'),
      logger: { info() {}, warn() {}, error() {} },
    });

    assert.equal(result.users, 1);
    // m-1 (phone) + m-3 (email); m-2 already scrubbed, m-4 inside grace.
    assert.equal(result.messages, 2);
    assert.equal(result.files, 1);

    const m1 = prisma._state.updatedMessages.find((u) => u.id === 'm-1');
    assert.ok(m1, 'm-1 should have been updated');
    assert.match(m1.data.content, /<PHONE>/);
    assert.equal(m1.data.metadata.piiScrubbed, true);

    const m3 = prisma._state.updatedMessages.find((u) => u.id === 'm-3');
    assert.ok(m3);
    assert.match(m3.data.content, /<EMAIL>/);

    // m-4 should not be in the updates
    assert.ok(!prisma._state.updatedMessages.find((u) => u.id === 'm-4'));

    const f1 = prisma._state.updatedFiles.find((u) => u.id === 'f-1');
    assert.ok(f1);
    assert.match(f1.data.originalName, /<EMAIL>/);
    assert.match(f1.data.extractedText, /<SSN>/);
    assert.equal(f1.data.processingError, SCRUB_MARKER);

    // GDPR: user content inside the message metadata + files JSON must be
    // masked too, not just the message text.
    assert.match(m1.data.metadata.note, /<EMAIL>/, 'metadata JSON is deep-scrubbed');
    assert.equal(m1.data.metadata.piiScrubbed, true, 'control flag preserved');
    assert.match(m1.data.files, /<EMAIL>/, 'files JSON (originalName) is scrubbed');
    assert.ok(!/dave@example\.com/.test(m1.data.files), 'raw email no longer present in files');

    const pe1 = prisma._state.updatedPrefs.find((u) => u.id === 'pe-1');
    assert.ok(pe1, 'preference_events notes/prompt must be scrubbed');
    assert.doesNotMatch(pe1.data.promptText, /ada@example.com/);
    assert.doesNotMatch(pe1.data.notes, /\+14155552671/);
    assert.match(pe1.data.notes, /<PHONE>/);
  });

  test('dry-run does not call update', async () => {
    const prisma = buildPrismaStub();
    const result = await run({
      prisma,
      scrubAfterDays: 27,
      now: new Date('2026-05-19T00:00:00Z'),
      dryRun: true,
      logger: { info() {}, warn() {}, error() {} },
    });

    assert.equal(result.dryRun, true);
    assert.equal(prisma._state.updatedMessages.length, 0);
    assert.equal(prisma._state.updatedFiles.length, 0);
    assert.ok(result.messages >= 1);
  });

  test('their skills go too, and a dry run leaves them', async () => {
    const erased = [];
    const once = (dryRun) => run({
      prisma: buildPrismaStub(),
      scrubAfterDays: 27,
      now: new Date('2026-05-19T00:00:00Z'),
      dryRun,
      skillsStore: { eraseUserSkills: ({ userId }) => erased.push(userId) },
      logger: { info() {}, warn() {}, error() {} },
    });
    await once(true);
    assert.deepEqual(erased, []);
    await once(false);
    assert.deepEqual(erased, ['u-old'], 'the account inside its grace period keeps them');
  });

  test('skips messages already marked as scrubbed', async () => {
    const prisma = buildPrismaStub();
    await run({
      prisma,
      scrubAfterDays: 27,
      now: new Date('2026-05-19T00:00:00Z'),
      logger: { info() {}, warn() {}, error() {} },
    });
    assert.ok(!prisma._state.updatedMessages.find((u) => u.id === 'm-2'));
  });

  test('increments siragpt_gdpr_content_scrubbed_total with kind=message|file', async () => {
    metrics._reset();
    const prisma = buildPrismaStub();
    await run({
      prisma,
      scrubAfterDays: 27,
      now: new Date('2026-05-19T00:00:00Z'),
      logger: { info() {}, warn() {}, error() {} },
    });
    const txt = metrics.renderText();
    assert.match(txt, /siragpt_gdpr_content_scrubbed_total\{kind="message"\} 2/);
    assert.match(txt, /siragpt_gdpr_content_scrubbed_total\{kind="file"\} 1/);
  });

  test('dry-run does not bump siragpt_gdpr_content_scrubbed_total', async () => {
    metrics._reset();
    const prisma = buildPrismaStub();
    await run({
      prisma,
      scrubAfterDays: 27,
      now: new Date('2026-05-19T00:00:00Z'),
      dryRun: true,
      logger: { info() {}, warn() {}, error() {} },
    });
    const txt = metrics.renderText();
    assert.doesNotMatch(txt, /siragpt_gdpr_content_scrubbed_total\{kind="message"\} [1-9]/);
    assert.doesNotMatch(txt, /siragpt_gdpr_content_scrubbed_total\{kind="file"\} [1-9]/);
  });

  test('returns zero when there are no candidates', async () => {
    const prisma = buildPrismaStub();
    const result = await run({
      prisma,
      scrubAfterDays: 365 * 10, // very far future cutoff
      now: new Date('2026-05-19T00:00:00Z'),
      logger: { info() {}, warn() {}, error() {} },
    });
    assert.deepEqual(
      { u: result.users, m: result.messages, f: result.files },
      { u: 0, m: 0, f: 0 },
    );
  });
});
