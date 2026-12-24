'use strict';

// Test data for one project, another project of the same user and a second account.
const { seedConversation } = require('./agent-trace-tables.cjs');

async function seedProjectConversation(sql) {
  await seedConversation(sql);
  await sql.query(`
    ALTER TABLE users ADD COLUMN settings jsonb, ADD COLUMN locale text,
      ADD COLUMN "preferredTone" text, ADD COLUMN "customInstructions" text, ADD COLUMN name text;
    ALTER TABLE project_memories ADD COLUMN "sourceChatId" text,
      ALTER COLUMN "createdAt" SET DEFAULT now();
    INSERT INTO projects (id, "userId", name, instructions, type, "hostingProvider", "isStarred", "createdAt", "updatedAt")
      VALUES ('p', 'owner', 'Atlas', 'Estilo de ejemplo', 'general', 'sira-cloud', false, now(), now()),
             ('q', 'owner', 'Segundo', 'Breve', 'general', 'sira-cloud', false, now(), now()),
             ('r', 'other', 'Distinto', 'Formal', 'general', 'sira-cloud', false, now(), now());
    UPDATE chats SET "projectId" = CASE id WHEN 'chat-1' THEN 'p' WHEN 'other-chat' THEN 'q' ELSE 'r' END;
    INSERT INTO files (id, "userId", "projectId", filename, "originalName", "mimeType", size, path, "extractedText", "createdAt")
      VALUES ('f', 'owner', 'p', 'ejemplo.txt', 'ejemplo.txt', 'text/plain', 5, 'demo', 'Texto', now()),
             ('other-file', 'other', 'p', 'otro.txt', 'otro.txt', 'text/plain', 4, 'otro', 'Otro', now());
    INSERT INTO project_documents VALUES ('d', 'p', 'Documento', 'Hoja de ejemplo', '2025-12-01 01:02:03.456');
    INSERT INTO project_memories (id, "projectId", fact)
      VALUES ('m', 'p', 'Usar orden alfabético'), ('n', 'q', 'Otro proyecto'), ('o', 'r', 'Otra cuenta');
  `);
}

module.exports = { seedProjectConversation };
