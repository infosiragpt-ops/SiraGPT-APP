'use strict';

const { load } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');

async function seedProjects(sql) {
  await seedConversation(sql);
  await sql.query('ALTER TABLE files ALTER COLUMN "createdAt" SET DEFAULT now(); ' +
    'ALTER TABLE projects ALTER COLUMN "createdAt" SET DEFAULT now(), ALTER COLUMN "isStarred" SET DEFAULT false');
  await sql.query("INSERT INTO projects (id,\"userId\",name,type,\"hostingProvider\",\"updatedAt\") VALUES " +
    "('a','owner','Selva','general','sira-cloud',now()),('b','owner','Laguna','general','sira-cloud',now())");
}

// The caller assigns req.actor from an isolated fixture, never a real account.
// Each replica must capture its own client and retain the production handler.
function projectRouter(db) {
  if (process.env.NODE_ENV !== 'test' || !db) throw Error('Requires a private project database');
  const originals = new Map();
  function replace(name, value) {
    const key = load.resolve('./src/' + name);
    originals.set(key, require.cache[key]);
    if (value === undefined) delete require.cache[key];
    else require.cache[key] = { id: key, filename: key, loaded: true, exports: value };
  }
  try {
    replace('config/database', db);
    replace('middleware/auth', {
      authenticateToken(req, _res, next) { req.user = { id: req.actor }; next(); },
    });
    replace('routes/projects');
    return load('./src/routes/projects');
  } finally {
    for (const [key, entry] of originals) {
      if (entry) require.cache[key] = entry;
      else delete require.cache[key];
    }
  }
}

module.exports = { seedProjects, projectRouter };
