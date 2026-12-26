import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic';
import ControlledCompactionEngine from '../engine.js';
import { apply } from '../index.js';

const WINDOW = 1_000_000;
const OUTPUT_CAP = 32_000;

function fixtureSession(model) {
  const events = new Map([
    [1, { seq: 1, type: 'user/message', data: { message: { role: 'user', content: [] } } }],
    [2, { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [] } } }],
    [3, { seq: 3, type: 'user/message', data: { message: { role: 'user', content: [] } } }],
  ]);
  return {
    seq: 0,
    surface: { nodes: [1, 2, 3], replaceGeneration: 0 },
    requestHeader: () => ({ config: model }),
    eventAt: seq => events.get(seq),
    deriveEventMessage: event => ({
      role: event.type === 'assistant/message' ? 'assistant' : 'user',
      content: [],
    }),
  };
}

function fakeResult() {
  return {
    compactionId: 'test-compaction',
    startSeq: 1,
    summarySeq: 2,
    endSeq: 3,
    summary: [],
    shadowedRange: { start: 1, end: 2 },
    shadowedSeqs: [1, 2],
    shadowedTokenCount: 0,
  };
}

async function fixture(percent = 80, options = {}) {
  const { enableFirst = true, ...policyOptions } = options;
  let current = percent;
  let total = 0;
  let compactionCalls = 0;
  const ctx = new Context();
  ctx.provide('llm', { resolveModelInfo: async () => ({ context: { contextWindow: WINDOW }, defaultMaxTokens: OUTPUT_CAP }) });
  ctx.provide('sessions', {});
  ctx.provide('tokenMeter', {
    measure: () => ({
      totalTokens: total,
      nodes: [
        { seq: 1, tokens: total },
        { seq: 2, tokens: 1 },
        { seq: 3, tokens: WINDOW },
      ],
    }),
  });
  ctx.provide('sessionProjections', { register: () => Promise.resolve({ stateOf: () => null }) });
  async function enable() {
    const fiber = ctx.plugin(ctx => apply(ctx, { thresholdPercent: { get: () => current } }));
    await fiber.inertia;
    return fiber;
  }
  if (enableFirst) await enable();
  const scope = ctx.isolate('compaction');
  const native = scope.plugin(BasicCompactionEngine, { auto: false, ...policyOptions });
  await native.inertia;
  const engine = scope.get('compaction');
  assert.ok(engine, native._error ? String(native._error) : 'native compaction engine should activate');
  // The real pressure decision runs through compactIfNeeded; only the summary
  // transaction is stubbed so the test can observe exactly when it is entered.
  engine.compactRange = async () => {
    compactionCalls += 1;
    total = 0;
    return fakeResult();
  };
  const session = fixtureSession({ provider: 'test', model: 'model', maxTokens: OUTPUT_CAP });
  const agent = { session, options: {} };
  return {
    engine, agent, enable,
    setPercent: value => { current = value; },
    setTotal: value => { total = value; },
    compactionCalls: () => compactionCalls,
  };
}

test('uses the actual native pressure loop: below threshold untouched, equality triggers compaction', async () => {
  const f = await fixture(42);
  f.setTotal(419999);
  assert.equal(await f.engine.compactIfNeeded(f.agent, 'pressure'), null);
  assert.equal(f.compactionCalls(), 0);
  f.setTotal(420000);
  assert.ok(await f.engine.compactIfNeeded(f.agent, 'pressure'));
  assert.equal(f.compactionCalls(), 1);
});

test('live changes apply to an existing engine; 100% stops at native headroom, not output cap', async () => {
  const f = await fixture(80);
  assert.equal(f.engine.config.headroomTokens, 32768);
  assert.equal(f.engine.config.maxTokens, 65536);
  f.setTotal(500000);
  assert.equal(await f.engine.compactIfNeeded(f.agent, 'pressure'), null);
  assert.equal(f.compactionCalls(), 0);
  f.setPercent(50);
  assert.ok(await f.engine.compactIfNeeded(f.agent, 'pressure'));
  assert.equal(f.compactionCalls(), 1);
  f.setPercent(100);
  f.setTotal(967231);
  assert.equal(await f.engine.compactIfNeeded(f.agent, 'pressure'), null);
  assert.equal(f.compactionCalls(), 1);
  f.setTotal(967232); // 1,000,000 - 32,768
  assert.ok(await f.engine.compactIfNeeded(f.agent, 'pressure'));
  assert.equal(f.compactionCalls(), 2);
});

test('default quote mode only controls the threshold on the real alpha.2 engine', async () => {
  const f = await fixture(5, { retainTail: false, retainRatio: 0.16, quoteRatio: 0.16, quoteTokens: 32768 });
  assert.equal(f.engine.config.retainTail, false);
  assert.equal(f.engine.config.thresholdRatio, 0.05);
  assert.equal(f.engine.config.retainRatio, 0.16);
  assert.equal(f.engine.config.quoteRatio, 0.16);
  assert.equal(f.engine.config.quoteTokens, 32768);
  assert.equal(f.engine.config.retainTokens, undefined);
  assert.equal(f.engine.config.auto, false);
  assert.equal(f.engine.config.headroomTokens, 32768);
  assert.equal(f.engine.config.maxTokens, 65536);
  assert.equal(f.engine.config.minSummaryTokens, 16384);
  assert.equal(f.engine.config.maxPressureFailures, 3);
  f.setTotal(49999);
  assert.equal(await f.engine.compactIfNeeded(f.agent, 'pressure'), null);
  assert.equal(f.compactionCalls(), 0);
  f.setTotal(50000);
  assert.ok(await f.engine.compactIfNeeded(f.agent, 'pressure'));
  assert.equal(f.compactionCalls(), 1);
});

test('explicit retainTail true and its ratio are left untouched while the threshold still applies', async () => {
  const f = await fixture(10, { retainTail: true, retainRatio: 0.03, quoteRatio: 0.08, quoteTokens: 4096 });
  assert.equal(f.engine.config.retainTail, true);
  assert.equal(f.engine.config.thresholdRatio, 0.10);
  assert.equal(f.engine.config.retainRatio, 0.03);
  assert.equal(f.engine.config.retainTokens, undefined);
  assert.equal(f.engine.config.quoteRatio, 0.08);
  assert.equal(f.engine.config.quoteTokens, 4096);
  f.setTotal(99999);
  assert.equal(await f.engine.compactIfNeeded(f.agent, 'pressure'), null);
  assert.equal(f.compactionCalls(), 0);
  f.setTotal(100000);
  assert.ok(await f.engine.compactIfNeeded(f.agent, 'pressure'));
  assert.equal(f.compactionCalls(), 1);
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
  assert.ok(await f.engine.compactIfNeeded(f.agent, 'pressure'));
  assert.equal(f.compactionCalls(), 1);
});

test('manual compaction, summarization, region transactions and overflow path are inherited', () => {
  for (const method of ['compactNow', 'compactRegion', 'summarize', 'compactIfNeeded', 'compactStepPressure', 'compactPressure', 'routedBudgets', '_registerAutomaticCompaction']) {
    assert.equal(ControlledCompactionEngine.prototype[method], BasicCompactionEngine.prototype[method]);
  }
});

test('native model-switch pressure checks use the live threshold for the proposed header', async () => {
  const f = await fixture(80);
  const proposed = { config: { provider: 'test', model: 'other-model', maxTokens: OUTPUT_CAP } };
  f.setTotal(500000);
  assert.equal(await f.engine.compactPressure(f.agent, proposed, undefined, true), null);
  assert.equal(f.compactionCalls(), 0);
  f.setPercent(50);
  assert.ok(await f.engine.compactPressure(f.agent, proposed, undefined, true));
  assert.equal(f.compactionCalls(), 1);
});

test('keeps native minSummaryTokens validation for tight headroom; lowering the slider restores a valid threshold', async () => {
  const f = await fixture(100, { headroomTokens: 4096, maxTokens: 4096 });
  assert.equal(f.engine.config.headroomTokens, 4096);
  assert.equal(f.engine.config.maxTokens, 4096);
  await assert.rejects(
    () => f.engine.compactIfNeeded(f.agent, 'pressure'),
    error => error instanceof Error && /minSummaryTokens/.test(error.message),
  );
  assert.equal(f.compactionCalls(), 0);
  f.setPercent(90);
  f.setTotal(900000);
  assert.ok(await f.engine.compactIfNeeded(f.agent, 'pressure'));
  assert.equal(f.compactionCalls(), 1);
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

test('ControlledCompactionEngine subclass also attaches to the real alpha.2 engine', async () => {
  let total = 0;
  let compactionCalls = 0;
  const ctx = new Context();
  ctx.provide('llm', { resolveModelInfo: async () => ({ context: { contextWindow: WINDOW }, defaultMaxTokens: OUTPUT_CAP }) });
  ctx.provide('sessions', {});
  ctx.provide('tokenMeter', {
    measure: () => ({
      totalTokens: total,
      nodes: [
        { seq: 1, tokens: total },
        { seq: 2, tokens: 1 },
        { seq: 3, tokens: WINDOW },
      ],
    }),
  });
  ctx.provide('sessionProjections', { register: () => Promise.resolve({ stateOf: () => null }) });
  ctx.provide('compactControl', { percent: () => 42 });
  const scope = ctx.isolate('compaction');
  const fiber = scope.plugin(ControlledCompactionEngine, { auto: false });
  await fiber.inertia;
  const engine = scope.get('compaction');
  assert.ok(engine, fiber._error ? String(fiber._error) : 'ControlledCompactionEngine should activate');
  assert.equal(engine.config.thresholdRatio, 0.42);
  assert.equal(engine.config.headroomTokens, 32768);
  assert.equal(engine.config.quoteRatio, 0.16);
  assert.equal(engine.config.quoteTokens, 32768);
  engine.compactRange = async () => {
    compactionCalls += 1;
    total = 0;
    return fakeResult();
  };
  total = 420000;
  const session = fixtureSession({ provider: 'test', model: 'model', maxTokens: OUTPUT_CAP });
  assert.ok(await engine.compactIfNeeded({ session, options: {} }, 'pressure'));
  assert.equal(compactionCalls, 1);
});
