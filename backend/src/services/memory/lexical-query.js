'use strict';

const { fold, linkText } = require('./fact-identity');

const MAX_QUERY_CHARS = 200;

// Exact bookmark addresses use the same limit as a saved fact. Truncating
// a path or silently using its prefix would give it a different identity.
function validSearchQuery(value, maxAddressChars) {
  if (typeof value !== 'string' || value.includes('\0')) return false;
  const q = value.trim();
  return q.length <= (linkText(q) ? maxAddressChars : MAX_QUERY_CHARS);
}

// PostgreSQL ILIKE does not generally equate "producción" and "produccion".
// Match within the account before limiting candidates. No unaccent extension,
// generated columns or user-provided SQL patterns. A short query such as "IA"
// needs a literal match even when there are no words of three characters.
async function lexicalRows(db, { userId, category, excluded, query, words }) {
  const wanted = fold(query);
  const marks = '[\u0300-\u036f]';
  const needles = JSON.stringify(words.length ? words : [wanted]);
  return db.$queryRaw`
    WITH facts AS (
      SELECT id, user_id, content, category, source, importance_score, confidence, created_at, updated_at,
        lower(regexp_replace(normalize(content, NFD), ${marks}, '', 'g')) AS searchable
      FROM user_memories
      WHERE user_id = ${userId}
        AND (source IS NULL OR source NOT LIKE 'chat:%')
        AND (category IS NULL OR category NOT IN (
          SELECT jsonb_array_elements_text(${JSON.stringify(excluded)}::jsonb)
        ))
        AND (${category}::text IS NULL OR category = ${category})
    )
    SELECT id::text, user_id AS "userId", content, category, source,
      importance_score AS "importanceScore", confidence, created_at AS "createdAt", updated_at AS "updatedAt"
    FROM facts
    CROSS JOIN LATERAL (
      SELECT count(*) AS hits FROM jsonb_array_elements_text(${needles}::jsonb) AS terms(word)
      WHERE strpos(facts.searchable, terms.word) > 0
    ) AS matches
    WHERE matches.hits > 0
    ORDER BY (strpos(facts.searchable, ${wanted}) > 0) DESC, matches.hits DESC,
      importance_score DESC, updated_at DESC, id
    LIMIT 300
  `;
}

module.exports = { validSearchQuery, lexicalRows };
