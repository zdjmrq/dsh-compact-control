import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic';
import ControlledCompactionEngine from '../engine.js';
import { apply } from '../index.js';

async function fixture(percent = 80, options = {}) {
  const { enableFirst = true, retainTail, retainRatio, retainTokens, quoteRatio, quoteTokens } = options;
  let current = percent;
  let total = 0;
  let pruned = false;
  const ctx = new Context();
  ctx.provide('llm', { resolveModelInfo: async () => ({ context: { contextWindow: 1000000 }, defaultMaxTokens: 32000 }) });
  ctx.provide('sessions', {});
  ctx.provide('tokenMeter', { measure: () => ({ totalTokens: total, nodes: [] }) });
  ctx.provide('sessionProjections', { register: () => Promise.resolve({ stateOf: () => null }) });
  async function enable() {
    const fiber = ctx.plugin(ctx => apply(ctx, { thresholdPercent: { get: () => current } }));
    await fiber.inertia;
    return fiber;
  }
  if (enableFirst) await enable();
  const scope = ctx.isolate('compaction');
  const config = { auto: false };
  for (const [key, value] of Object.entries({ retainTail, retainRatio, retainTokens, quoteRatio, quoteTokens })) {
    if (value !== undefined) config[key] = value;
  }
  const native = scope.plugin(BasicCompactionEngine, config);
  await native.inertia;
  const engine = scope.get('compaction');
  assert.ok(engine, native._error ? String(native._error) : 'native compaction engine should activate');
  const session = { seq: 0, requestHeader: () => ({ config: { provider: 'test', model: 'model', maxTokens: 32000 } }), surface: { nodes: [] }, eventAt: () => undefined };
  const agent = { session, options: {} };
  ctx.provide('toolResultPruner', { pruneSession: () => { pruned = true; total = 0; } });
  return { engine, agent, enable, setPercent: v => { current = v; }, setTotal: v => { total = v; pruned = false; }, wasPruned: () => pruned };
}

test('uses the actual native pressure loop: below threshold untouched, equality triggers pruning', async () => {
  const f = await fixture(42);
  f.setTotal(419999);
  assert.equal(await f.engine.compactIfNeeded(f.agent, 'pressure'), null);
  assert.equal(f.wasPruned(), false);
  f.setTotal(420000);
  assert.equal(await f.engine.compactIfNeeded(f.agent, 'pressure'), null);
  assert.equal(f.wasPruned(), true);
});

test('live updates apply to an existing engine; 100% retains native output/headroom ceiling', async () => {
  const f = await fixture(80);
  f.setTotal(500000);
  await f.engine.compactIfNeeded(f.agent, 'pressure');
  assert.equal(f.wasPruned(), false);
  f.setPercent(50);
  await f.engine.compactIfNeeded(f.agent, 'pressure');
  assert.equal(f.wasPruned(), true);
  f.setPercent(100);
  f.setTotal(902463);
  await f.engine.compactIfNeeded(f.agent, 'pressure');
  assert.equal(f.wasPruned(), false);
  f.setTotal(902464); // 1,000,000 - 32,000 - 65,536
  await f.engine.compactIfNeeded(f.agent, 'pressure');
  assert.equal(f.wasPruned(), true);
});

test('default quote mode only controls the threshold on the real 0.4 engine', async () => {
  const f = await fixture(5, { retainTail: false, retainRatio: 0.16, quoteRatio: 0.16, quoteTokens: 32768 });
  assert.equal(f.engine.config.retainTail, false);
  assert.equal(f.engine.config.thresholdRatio, 0.05);
  assert.equal(f.engine.config.retainRatio, 0.16);
  assert.equal(f.engine.config.quoteRatio, 0.16);
  assert.equal(f.engine.config.quoteTokens, 32768);
  assert.equal(f.engine.config.retainTokens, undefined);
  assert.equal(f.engine.config.auto, false);
  assert.equal(f.engine.config.headroomTokens, 65536);
  assert.equal(f.engine.config.maxTokens, 65536);
  assert.equal(f.engine.config.maxPressureFailures, 3);
  f.setTotal(50000);
  await f.engine.compactIfNeeded(f.agent, 'pressure');
  assert.equal(f.wasPruned(), true);
});

test('explicit retainTail true and its ratio are left untouched while the threshold still applies', async () => {
  const f = await fixture(10, { retainTail: true, retainRatio: 0.03, quoteRatio: 0.08, quoteTokens: 4096 });
  assert.equal(f.engine.config.retainTail, true);
  assert.equal(f.engine.config.thresholdRatio, 0.10);
  assert.equal(f.engine.config.retainRatio, 0.03);
  assert.equal(f.engine.config.retainTokens, undefined);
  assert.equal(f.engine.config.quoteRatio, 0.08);
  assert.equal(f.engine.config.quoteTokens, 4096);
  f.setTotal(100000);
  await f.engine.compactIfNeeded(f.agent, 'pressure');
  assert.equal(f.wasPruned(), true);
});

test('explicit retainTail true with retainTokens keeps the absolute tail as-is while the threshold still applies', async () => {
  const f = await fixture(10, { retainTail: true, retainTokens: 3000, quoteRatio: 0.08, quoteTokens: 4096 });
  assert.equal(f.engine.config.retainTail, true);
  assert.equal(f.engine.config.thresholdRatio, 0.10);
  assert.equal(f.engine.config.retainTokens, 3000);
  assert.equal(f.engine.config.retainRatio, undefined);
  assert.equal(f.engine.config.quoteRatio, 0.08);
  assert.equal(f.engine.config.quoteTokens, 4096);
  f.setTotal(100000);
  await f.engine.compactIfNeeded(f.agent, 'pressure');
  assert.equal(f.wasPruned(), true);
});

test('manual compaction, summarization, region transactions and overflow path are inherited', () => {
  for (const method of ['compactNow', 'compactRegion', 'summarize', 'compactIfNeeded', 'compactStepPressure', 'compactPressure', 'routedBudgets', '_registerAutomaticCompaction']) {
    assert.equal(ControlledCompactionEngine.prototype[method], BasicCompactionEngine.prototype[method]);
  }
});

test('native model-switch pressure checks use the live threshold for the proposed header', async () => {
  const f = await fixture(80);
  const proposed = { config: { provider: 'test', model: 'other-model', maxTokens: 32000 } };
  f.setTotal(500000);
  await f.engine.compactPressure(f.agent, proposed, undefined, true);
  assert.equal(f.wasPruned(), false);
  f.setPercent(50);
  await f.engine.compactPressure(f.agent, proposed, undefined, true);
  assert.equal(f.wasPruned(), true);
});

test('attaches to an already mounted isolated engine and restores native policy when disabled', async () => {
  const { engine, enable } = await fixture(42, { enableFirst: false, retainTail: true, retainRatio: 0.05 });
  const original = engine.config;
  const control = await enable();
  assert.equal(engine.config.thresholdRatio, 0.42);
  assert.equal(engine.config.retainRatio, 0.05);
  await control.dispose();
  assert.equal(engine.config, original);

  const reenabled = await enable();
  assert.equal(engine.config.thresholdRatio, 0.42);
  assert.equal(engine.config.retainRatio, 0.05);
  await reenabled.dispose();
  assert.equal(engine.config, original);
});

test('ControlledCompactionEngine subclass also attaches to the real 0.4 engine', async () => {
  let total = 0;
  let pruned = false;
  const ctx = new Context();
  ctx.provide('llm', { resolveModelInfo: async () => ({ context: { contextWindow: 1000000 }, defaultMaxTokens: 32000 }) });
  ctx.provide('sessions', {});
  ctx.provide('tokenMeter', { measure: () => ({ totalTokens: total, nodes: [] }) });
  ctx.provide('sessionProjections', { register: () => Promise.resolve({ stateOf: () => null }) });
  ctx.provide('compactControl', { percent: () => 42 });
  ctx.provide('toolResultPruner', { pruneSession: () => { pruned = true; total = 0; } });
  const scope = ctx.isolate('compaction');
  const fiber = scope.plugin(ControlledCompactionEngine, { auto: false });
  await fiber.inertia;
  const engine = scope.get('compaction');
  assert.ok(engine, fiber._error ? String(fiber._error) : 'ControlledCompactionEngine should activate');
  assert.equal(engine.config.thresholdRatio, 0.42);
  assert.equal(engine.config.quoteRatio, 0.16);
  assert.equal(engine.config.quoteTokens, 32768);
  const session = { seq: 0, requestHeader: () => ({ config: { provider: 'test', model: 'model', maxTokens: 32000 } }), surface: { nodes: [] }, eventAt: () => undefined };
  total = 420000;
  await engine.compactIfNeeded({ session, options: {} }, 'pressure');
  assert.equal(pruned, true);
});
