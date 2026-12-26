'use strict';

class GmailUserClientError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'GmailUserClientError';
    this.code = code;
    this.status = status;
  }
}

async function loadGmailClientForUser({
  prisma,
  userId,
  now = () => Date.now(),
  createClient = () => require('./gmail').createGmailService(),
  decrypt = null,
  encrypt = null,
}) {
  if (!prisma?.user?.findUnique || !userId) {
    throw new GmailUserClientError('gmail_user_required', 'Gmail user is required.', 400);
  }
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { gmailTokens: true },
  });
  if (!user?.gmailTokens) {
    throw new GmailUserClientError(
      'gmail_not_connected',
      'Gmail no está conectado. Conecta la cuenta en Recursos.',
      409,
    );
  }
  const decryptToken = decrypt || require('../utils/encryption').decrypt;
  const encryptToken = encrypt || require('../utils/encryption').encrypt;
  let tokens;
  try {
    tokens = JSON.parse(decryptToken(user.gmailTokens));
  } catch {
    throw new GmailUserClientError(
      'gmail_tokens_invalid',
      'Las credenciales de Gmail no son válidas. Vuelve a conectar la cuenta.',
      409,
    );
  }

  let client = createClient();
  const expiry = Number(tokens.expiresAt || tokens.expiry_date) || 0;
  if (expiry && expiry <= now()) {
    const refreshed = await client.refreshTokens(tokens);
    if (!refreshed) {
      throw new GmailUserClientError(
        'gmail_tokens_expired',
        'La conexión de Gmail expiró. Vuelve a autorizarla.',
        409,
      );
    }
    tokens = refreshed;
    await prisma.user.update({
      where: { id: userId },
      data: { gmailTokens: encryptToken(JSON.stringify(tokens)) },
    });
    // Keep one OAuth client per request even across refresh.
    client = createClient();
  }
  client.setCredentials(tokens);
  return { client, tokens };
}

/**
 * What a model can do with the Gmail of the person: search and read. Nothing
 * here writes, sends or deletes.
 * @param {(search: { query: string, emails: object[] }) => void} [onEmails]  what the last search found, for the cards of the answer
 */
function gmailReadTools(client, onEmails = () => {}) {
  return [
    {
      name: 'search_emails',
      description: 'Searches the Gmail of the person, newest first. `query` takes the operators of Gmail: from:, to:, subject:, after:2026/12/01, before:, is:unread, has:attachment, in:sent, label:. Empty for the latest.',
      parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 25 } } },
      execute: async ({ query = '', limit = 10 }) => {
        const emails = await client.getEmails({ query, maxResults: limit });
        onEmails({ query, emails });
        return emails.map(({ id, threadId, subject, from, to, date, body, snippet, isUnread }) => (
          { id, threadId, subject, from, to, date, isUnread, text: (body || snippet || '').slice(0, 300) }));
      },
    },
    {
      name: 'read_thread',
      description: 'The whole conversation of an email, by the threadId that search_emails gave.',
      parameters: { type: 'object', properties: { threadId: { type: 'string' } }, required: ['threadId'] },
      execute: async ({ threadId }) => {
        const { messages } = await client.getThread({ threadId });
        const room = Math.floor(6000 / Math.max(1, messages.length));
        return messages.map(({ subject, from, to, date, body, snippet }) => ({ subject, from, to, date, text: (body || snippet || '').slice(0, room) }));
      },
    },
  ];
}

module.exports = {
  GmailUserClientError,
  loadGmailClientForUser,
  gmailReadTools,
};
