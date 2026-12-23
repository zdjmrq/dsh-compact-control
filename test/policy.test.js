import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attachControl, controlledConfig, validatePercent } from '../policy.js';

const summaryToolResultLimits = Object.freeze({ thresholdChars: 2048, headChars: 1536, tailChars: 448 });
const base = Object.freeze({
  thresholdRatio: 0.8,
  headroomTokens: 65536,
  retainTail: false,
  retainRatio: 0.16,
  quoteRatio: 0.16,
  quoteTokens: 32768,
  quoteBeforeSummary: false,
  includeFailedToolCalls: false,
  summarizationProvider: '',
  summarizationModel: '',
  maxTokens: 65536,
  minSummaryTokens: 16384,
  maxSummaryOmissions: 3,
  summaryToolResultLimits,
  maxPressureFailures: 3,
  maxOverflowRetries: 1,
  modelPolicies: Object.freeze([]),
  auto: true,
});

test('every slider position changes only thresholdRatio in the default quote mode', () => {
  for (let percent = 1; percent <= 100; percent++) {
    const config = controlledConfig(base, percent);
    assert.deepEqual(config, { ...base, thresholdRatio: percent / 100 });
    assert.equal(config.retainTail, false);
    assert.equal(config.retainRatio, base.retainRatio);
    assert.equal(config.quoteRatio, base.quoteRatio);
    assert.equal(config.quoteTokens, base.quoteTokens);
    assert.equal(config.retainTokens, undefined);
  }
  assert.equal(Object.isFrozen(controlledConfig(base, 50)), true);
  assert.equal(Object.isFrozen(controlledConfig(base, 50).modelPolicies), true);
});

test('explicit retainTail true keeps every native retention and quote field verbatim', () => {
  const tailBase = Object.freeze({ ...base, retainTail: true, retainRatio: 0.3, quoteRatio: 0.05, quoteTokens: 4096 });
  for (const percent of [1, 10, 42, 80, 100]) {
    const config = controlledConfig(tailBase, percent);
    assert.deepEqual(config, { ...tailBase, thresholdRatio: percent / 100 });
    assert.equal(config.retainTail, true);
    assert.equal(config.retainRatio, 0.3);
    assert.equal(config.quoteRatio, 0.05);
    assert.equal(config.quoteTokens, 4096);
  }
});

test('explicit retainTail true with retainTokens keeps the absolute tail and invents no ratio', () => {
  const tokensBase = Object.freeze({ ...base, retainTail: true, retainRatio: undefined, retainTokens: 75000, quoteRatio: 0.05, quoteTokens: 4096 });
  for (const percent of [10, 42, 80]) {
    const config = controlledConfig(tokensBase, percent);
    assert.deepEqual(config, { ...tokensBase, thresholdRatio: percent / 100 });
    assert.equal(config.retainTokens, 75000);
    assert.equal(config.retainRatio, undefined);
    assert.equal(config.quoteRatio, 0.05);
    assert.equal(config.quoteTokens, 4096);
  }
});

test('model overrides follow the global threshold while retaining native tail, quote and summary settings', () => {
  const modelPolicies = Object.freeze([
    { provider: 'local', model: 'tail', thresholdRatio: 0.9, retainTail: true, retainRatio: 0.3, retainTokens: 75000, quoteRatio: 0.05, quoteTokens: 4096, maxTokens: 4096, headroomTokens: 2048 },
    { provider: 'local', model: 'quote', thresholdRatio: 0.7, retainTail: false, quoteRatio: 0.1, quoteTokens: 2048 },
  ]);
  const config = controlledConfig({ ...base, retainTail: true, retainRatio: 0.25, modelPolicies }, 5);
  assert.deepEqual(config.modelPolicies, modelPolicies.map(policy => ({ ...policy, thresholdRatio: 0.05 })));
  assert.equal(config.retainTail, true);
  assert.equal(config.retainRatio, 0.25);
  assert.equal(Object.isFrozen(config.modelPolicies[0]), true);
  assert.equal(Object.isFrozen(config.modelPolicies[1]), true);
});

test('reject non-integer and out-of-range values', () => {
  for (const invalid of [0, 101, 1.5, NaN, Infinity, '80', null]) assert.throws(() => validatePercent(invalid), RangeError);
});

test('live changes do not mutate an already captured native policy or frozen base', () => {
  let value = 80;
  let control = { percent: () => value };
  const engine = { config: base };
  attachControl(engine, () => control);
  const before = engine.config;
  value = 42;
  assert.equal(engine.config.thresholdRatio, 0.42);
  assert.equal(before.thresholdRatio, 0.8);
  assert.equal(base.thresholdRatio, 0.8);
  assert.equal(engine.config.retainRatio, base.retainRatio);
  assert.equal(engine.config.quoteRatio, base.quoteRatio);
  assert.equal(engine.config.quoteTokens, base.quoteTokens);
  assert.equal(engine.config, engine.config);
  control = undefined;
  assert.equal(engine.config, base);
});

test('an incompatible engine keeps its original config and can continue running', () => {
  const config = Object.freeze({ thresholdRatio: 0.8 });
  const engine = { config };
  assert.equal(attachControl(engine, () => ({ percent: () => 42 })), false);
  assert.equal(engine.config, config);
});
