'use strict';

// Keep the gate's decision and full report unchanged. The check summary
// identifies which locked dependency needs updating, even with no log access.
function reportBlockedDependencies(workspace, names, env = process.env, log = console.log) {
  if (env.GITHUB_ACTIONS !== 'true') return;
  const file = workspace === 'backend' ? 'backend/package-lock.json' : 'package-lock.json';
  for (const name of new Set(names)) {
    if (typeof name !== 'string' || name.length > 214 || !/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name)) continue;
    log(`::error file=${file},title=Production dependency check::Review locked dependency ${name}`);
  }
}

module.exports = { reportBlockedDependencies };
