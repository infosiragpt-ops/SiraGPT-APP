'use strict';

// Only the columns exercised by this route, on a fresh private test DB.
async function createTextTables(sql) {
  await sql.query(`
    CREATE TABLE files (
      id text PRIMARY KEY, "userId" text NOT NULL, filename text NOT NULL, "originalName" text NOT NULL,
      "extractedText" text, "deletedAt" timestamp(3), "projectId" text
    );
    CREATE TABLE chats (id text PRIMARY KEY, "userId" text NOT NULL, "deletedAt" timestamp(3), "projectId" text);
    CREATE TABLE projects (id text PRIMARY KEY, "userId" text NOT NULL, "deletedAt" timestamp(3));
    CREATE TABLE file_versions (
      id text PRIMARY KEY, "fileId" text NOT NULL, "userId" text NOT NULL, version integer NOT NULL,
      "artifactId" text, filename text NOT NULL, summary text, "editPlan" jsonb,
      "validationPassed" boolean NOT NULL DEFAULT true, "createdByChatId" text,
      content text CHECK (content <> 'Synthetic storage rejection'),
      "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE ("fileId", version)
    );
  `);
}

module.exports = { createTextTables };
