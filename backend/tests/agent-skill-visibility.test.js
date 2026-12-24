'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const registry = require('../src/services/skills-registry');
const executor = require('../src/services/skills-executor');
const cowork = require('../src/services/cowork-engine');
const router = require('../src/routes/cowork');
const { createGatewayRouter } = require('../src/services/agent-gateway/http');

// Express and the registry are real. The test injects a validated identity
// directly and never needs a token, payment API, database or model.
const plans = [null, 'FREE', 'PRO', 'PRO_MAX', 'ENTERPRISE', 'UNKNOWN', 'ADMIN'];
const tiers = ['public', 'authenticated', 'paid', 'enterprise', 'admin', 'undeclared'];
const positions = [0, 1, 2, 2, 3, 1, 1];
const key = level => 'qa-scope-' + level;
const expected = n => tiers.slice(0, n + 1).map(key);
const ids = entries => entries.map(skill => skill.id).filter(id => id.startsWith('qa-scope-')).sort();
const fake = level => ({
  id: key(level), label: 'Réplica ' + level, description: 'Validación ficticia del catálogo',
  tags: ['scope-fixture', 'tag-' + level], category: 'category-' + level, clearance: level,
});
function appFor(plan) {
  const app = express();
  app.use((req, res, next) => {
    if (plan) req.user = { id: 'fixture-listener', plan };
    next();
  });
  app.use('/api/cowork', router);
  app.use(createGatewayRouter({ startAgent() { throw new Error('unexpected start'); } }));
  return request(app);
}
function install(t) {
  for (const level of tiers) registry.registerSkill(fake(level));
  t.after(() => { for (const level of tiers) registry.unregisterSkill(key(level)); });
}

test('the same account boundary applies to both skill endpoints, tags and category counts', async t => {
  install(t);
  for (const [i, plan] of plans.entries()) {
    const api = appFor(plan);
    const want = expected(positions[i]).sort();
    const unsafeOptions = { clearance: 'admin', userClearance: 'admin', plan: 'ENTERPRISE' };
    const { body } = await api.get('/api/cowork/skills').query({ ...unsafeOptions, tag: 'scope-fixture' }).expect(200);
    assert.deepEqual(ids(body.skills), want, String(plan));
    for (const level of tiers) {
      const n = want.includes(key(level)) ? 1 : undefined;
      assert.equal(body.tags['tag-' + level], n, String(plan) + ' ' + level);
      assert.equal(body.categories['category-' + level], n);
    }
    assert.equal(body.tags['scope-fixture'], want.length);
    const rec = await api.get('/api/cowork/skills/recommend').query({ ...unsafeOptions, tags: 'scope-fixture' }).expect(200);
    assert.deepEqual(ids(rec.body.skills), want, String(plan));
    const query = await api.get('/api/cowork/skills').query({ ...unsafeOptions, query: 'replica' }).expect(200);
    assert.deepEqual(ids(query.body.skills), want);
  }
});

test('visibility is applied before ranking, metadata and limits, even after replacing a skill', t => {
  install(t);
  const descriptor = fake('public');
  registry.registerSkill({ ...descriptor, overwrite: true, label: 'reclasificada', category: 'retired',
    tags: ['solo-interna'], clearance: 'admin' });
  assert.equal(registry.getSkill(descriptor.id), null);
  assert.equal(registry.getSkill(descriptor.id, { clearance: 'admin' }).label, 'reclasificada');
  assert.equal(registry.getStats().categories['category-public'], undefined);
  assert.equal(registry.getStats().categories.retired, undefined);
  assert.equal(registry.getStats().tags['tag-public'], undefined);
  assert.equal(registry.getStats({ clearance: 'admin' }).tags['solo-interna'], 1);
  assert.equal(registry.getStats({ clearance: 'admin' }).tags['tag-undeclared'], undefined);
  assert.equal(registry.getSkill(key('undeclared'), { clearance: 'admin' }), null);
  assert.deepEqual(ids(registry.recommendSkills('replica', { limit: 1, clearance: 'authenticated' })), [key('authenticated')]);
  assert.deepEqual(registry.recommendSkills('replica', { limit: 0 }), []);
  assert.deepEqual(registry.searchSkills(''), []);
  assert.deepEqual(registry.searchSkills('   '), []);
  assert.deepEqual(registry.searchSkills(['replica']), []);
  assert.deepEqual(ids(registry.searchSkills('RéPLiCA', { clearance: 'paid', limit: 2 })), [key('authenticated'), key('paid')]);
  assert.deepEqual(ids(registry.searchSkills('scope-fixture', { clearance: 'mistyped' })), []);
  assert.equal(registry.recommendSkills('reclasificada').length, 0);
  assert.deepEqual(ids(registry.recommendSkills('reclasificada', { clearance: 'admin' })), [key('public')]);
});


test('the gateway searches the Spanish built-ins without mixing a user store into other results', async t => {
  const store = require('../src/services/skills-persist');
  const read = t.mock.method(store, 'searchPersistedSkills', ({ userId, query }) => [{ name: userId + '/' + query }]);
  await appFor(null).get('/api/gateway/skills?q=fuentes').expect(401);
  assert.equal(read.mock.callCount(), 0);
  for (const [plan, q, skill] of [
    ['FREE', 'Búsqueda web', 'web_research_citations'],
    ['FREE', 'analisis de documentos', 'deep_document_analysis'],
    ['FREE', 'memoria', 'memory_enhanced_qa'],
    ['FREE', 'pruebas de código', 'code_generation_tests'],
    ['PRO_MAX', 'presentación', 'presentation_generation'],
    ['ENTERPRISE', 'hermes_playbook_import', 'hermes_playbook_import'],
  ]) {
    const res = await appFor(plan).get('/api/gateway/skills').query({ q }).expect(200);
    assert.deepEqual(res.body.skills, [{ name: 'fixture-listener/' + q }]);
    assert.ok(res.body.registry.some(s => s.id === skill), q);
    const other = await appFor(plan).get('/api/cowork/skills/recommend').query({ intent: q }).expect(200);
    assert.ok(other.body.skills.some(s => s.id === skill), q);
  }
  const free = await appFor('FREE').get('/api/gateway/skills').query({ q: 'presentación', plan: 'PRO' }).expect(200);
  assert.equal(free.body.registry.some(s => s.id === 'presentation_generation'), false);
});

test('an unavailable skill cannot be selected directly or run as a recommendation', async t => {
  install(t);
  let calls = 0;
  for (const level of tiers) executor.HANDLERS[key(level)] = async () => { calls++; return 'fixture'; };
  t.after(() => { for (const level of tiers) delete executor.HANDLERS[key(level)]; });
  for (const level of tiers.slice(2)) {
    const id = key(level);
    const blocked = await executor.executeSkill(id, { userClearance: 'authenticated' });
    assert.equal(blocked.ok, false);
    assert.deepEqual(registry.verifyPrerequisites(id, { userClearance: 'authenticated' }), { ok: false, missing: ['skill_not_found'] });
  }
  assert.equal(calls, 0);
  const result = await executor.executeRecommendedSkills('replica', { userClearance: 'authenticated' }, { limit: 5 });
  assert.equal(calls, 2);
  assert.deepEqual(result.map(r => r.skillId), [key('public'), key('authenticated')]);
  assert.equal((await executor.executeSkill(key('paid'), { userClearance: 'paid' })).ok, true);
  assert.equal(calls, 3);
});

test('available skills in a model turn follow the account, including when no account is present', t => {
  const memory = require('../src/services/agents/hermes-curated-memory');
  t.mock.method(memory, 'getFrozenPromptBlock', () => '');
  const context = { memoryContext: { longTermFacts: [], shortTermFacts: [] } };
  const free = cowork.buildCoworkSystemPrompt('fixture', { ...context, plan: 'FREE' });
  const anonymous = cowork.buildCoworkSystemPrompt(null, { ...context, plan: 'ENTERPRISE' });
  const enterprise = cowork.buildCoworkSystemPrompt('fixture', { ...context, plan: 'ENTERPRISE' });
  assert.ok(!anonymous.includes('**Web Research with Citations**'));
  assert.ok(free.includes('**Web Research with Citations**'));
  assert.ok(!free.includes('**Hermes Agent Import + Adaptation**'));
  assert.ok(enterprise.includes('**Hermes Agent Import + Adaptation**'));
});


test('parallel account levels never reuse a wider result or fill the page before filtering', async t => {
  install(t);
  const apis = plans.map(appFor);
  const jobs = [];
  for (let j = 0; j < 28; j++) {
    const index = j % apis.length;
    const cap = positions[index];
    const limited = j % 2 === 0;
    jobs.push(apis[index].get('/api/cowork/skills').query({
      query: 'catalogo', tag: 'scope-fixture', limit: limited ? 1 : 4,
    }).expect(200).then(({ body }) => {
      assert.deepEqual(ids(body.skills), expected(limited ? 0 : cap).sort());
      assert.equal(body.tags['scope-fixture'], cap + 1);
      assert.equal(body.categories['category-enterprise'], cap === 3 ? 1 : undefined);
    }));
  }
  await Promise.all(jobs);
  assert.deepEqual(registry.recommendSkills('    '), []);
  assert.ok(registry.recommendSkills('', { needsAnalysis: true }).some(s => s.id === 'data_analysis_viz'));
  assert.deepEqual(registry.recommendSkills({ query: null, text: ['Array'] }, { tags: {} }), []);
});

test('a removed or reclassified skill disappears from both indexes and filtered counts', t => {
  const s = fake('public');
  t.after(() => registry.unregisterSkill(s.id));
  const opts = { tag: 'tag-public', category: 'category-public', clearance: 'public' };
  const get = () => ids(registry.listSkills(opts));
  registry.registerSkill(s);
  assert.deepEqual(get(), [s.id]);
  registry.registerSkill({ ...s, tags: ['nuevo'], category: 'nueva', overwrite: true });
  assert.deepEqual(get(), []);
  assert.deepEqual(ids(registry.listSkills({ tag: 'nuevo' })), [s.id]);
  assert.equal(registry.getCategories().nueva, 1);
  assert.equal(registry.getTags()['tag-public'], undefined);
  assert.equal(registry.unregisterSkill(s.id), true);
  assert.equal(registry.unregisterSkill(s.id), false);
  assert.deepEqual(registry.listSkills({ category: 'nueva' }), []);
  assert.equal(registry.getCategories().nueva, undefined);
  assert.equal(registry.getTags().nuevo, undefined);
});
