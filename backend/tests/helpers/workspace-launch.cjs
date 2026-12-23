'use strict';

// Exercises a real disconnect between task admission and headers. The
// browser must recover through two authenticated GETs without a second POST.
const { createLaunchFixture } = require('./agent-launch.cjs');
const report = data => { if (process.connected) process.send(data); };
let dropped = false;
const fixture = createLaunchFixture({
  actor: 'followup',
  onRun: executed => report({ executed }),
  beforeRoute(req, res, next) {
    const origin = req.get('origin');
    if (origin && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) return res.sendStatus(403);
    if (origin) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Allow-Credentials', 'true');
      res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.set('Access-Control-Allow-Headers', req.get('access-control-request-headers') || 'content-type');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    if (!/^\/api\/agent\/task(?:-launch|\/[0-9a-f-]+\/events)?$/.test(req.path)) return res.sendStatus(404);
    report({ method: req.method, path: req.path, keyed: Boolean(req.body?.idempotencyKey) });
    if (req.method === 'POST' && !dropped) {
      res.flushHeaders = () => {
        dropped = true;
        report({ dropped });
        res.destroy();
      };
    }
    next();
  },
});
const server = fixture.app.listen(0, '127.0.0.1', () => report({ port: server.address().port }));
process.once('disconnect', () => {
  server.close(() => { fixture.close(); process.exit(0); });
  server.closeAllConnections();
});
