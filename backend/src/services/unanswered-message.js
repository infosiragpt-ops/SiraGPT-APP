'use strict';

/**
 * A message that got no answer stays in its chat with the reason, to be read,
 * corrected or sent again from any device. It lived only in the browser that
 * sent it: the chat opened anywhere else, or later, had lost it.
 */

// Another request is answering it, or whether it was answered cannot be known.
const OF_ANOTHER_RE = /^(?:stream_|turn_in_progress|turn_lookup_|idempotency_|duplicate_|chat_unavailable$|chat_not_found$)/;
// Its words would be read again by every later answer of the chat.
const NOT_KEPT = new Set(['security.prompt_injection']);
const oneText = (value) => String(value || '').replace(/\s+/g, ' ').trim();

// Looking something up, or working it out in the isolated computer, can be done again.
const REPEATABLE_RE = /^(?:web_|read_|rag_|docintel_|browse_page$|report_stage$|describe_image$|verify_artifact$|run_tests$|run_javascript$|(?:python|bash)_exec$|finalize$)|(?:search|recall|lookup|list|read|analyze|answer|documents)$/;
/** Whether a turn did something that sending its message again could do twice. */
const didWork = (steps) => (steps || []).some(({ type, toolName }) => type === 'tool_call' && toolName && !REPEATABLE_RE.test(toolName));

/** What is told of a turn that failed, or null when its message is not to be kept. */
function reasonOf({ code, message }, { acted = false, now = new Date() } = {}) {
  if (OF_ANOTHER_RE.test(code || '') || NOT_KEPT.has(code)) return null;
  return {
    code: code || null,
    message: String(message || 'No se pudo completar la respuesta. Vuelve a intentarlo.').slice(0, 400),
    at: now.toISOString(),
    ...(acted || code === 'turn_unconfirmed' ? { acted: true } : {}),
  };
}

/**
 * Leaves the message in its chat with the reason. The same message sent again
 * keeps its place, and one that was answered in the meantime is not touched.
 *
 * @param {{ prisma: object, chatId: string, userId: string, prompt: string, regenerate?: boolean, reason: object, parseMetadata: (value: unknown) => object,
 *   findSaved: () => Promise<{ userMessage?: object, assistantMessage?: object }|null>, save: (metadata: object) => Promise<object> }} turn
 * @returns {Promise<string|null>} the id of the message
 */
async function keepUnanswered({ prisma, chatId, userId, prompt, regenerate = false, reason, parseMetadata, findSaved, save }) {
  const mine = { chatId, deletedAt: null, chat: { userId, deletedAt: null } };
  let question;
  if (regenerate) {
    // An answer made again leaves its question last. Followed by something, it was answered.
    const last = await prisma.message.findMany({ where: mine, orderBy: { timestamp: 'desc' }, take: 6 });
    const at = last.findIndex(({ role, content }) => role === 'USER' && oneText(content) === oneText(prompt));
    if (at > 0) return null;
    question = last[at];
  } else {
    const saved = await findSaved();
    if (saved?.assistantMessage) return null;
    question = saved?.userMessage;
  }
  if (!question) return (await save({ turnFailure: reason }))?.id || null;
  await prisma.message.updateMany({
    where: { id: question.id, ...mine },
    data: { metadata: { ...parseMetadata(question.metadata), turnFailure: reason } },
  });
  return question.id;
}

/** What a model is told of a message of the thread that nobody answered. */
const UNANSWERED_NOTE = '[Nota de la app; no la escribió la persona: el mensaje de arriba quedó sin respuesta. Úsalo solo si el siguiente lo pide o lo necesita.]';

module.exports = { didWork, keepUnanswered, reasonOf, UNANSWERED_NOTE };
