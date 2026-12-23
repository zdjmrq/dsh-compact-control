export function validatePercent(percent) {
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
    throw new RangeError('自动压缩阈值必须是 1 至 100 之间的整数百分比');
  }
  return percent;
}

// Only the automatic trigger threshold is controlled. DSH 0.4's native engine
// owns retention, quoted dialogue, pruning, summaries and recovery; every other
// resolved field (including retainTail, retainRatio, retainTokens, quoteRatio
// and quoteTokens) is preserved verbatim, even when retainTail is true. Never
// mutate the native frozen config.
function withThreshold(policy, ratio) {
  return Object.freeze({ ...policy, thresholdRatio: ratio });
}

export function controlledConfig(base, percent) {
  const ratio = validatePercent(percent) / 100;
  return Object.freeze({
    ...withThreshold(base, ratio),
    modelPolicies: Object.freeze(base.modelPolicies.map(policy => withThreshold(policy, ratio))),
  });
}

// Read-only policy view. The native engine remains the sole owner of pressure
// measurement, pruning, summary transactions, locking, retries and /compact.
const attachedEngines = new WeakSet();

export function attachControl(engine, getControl) {
  if (attachedEngines.has(engine)) return true;

  const descriptor = Object.getOwnPropertyDescriptor(engine, 'config');
  const base = descriptor?.value;
  if (!descriptor?.configurable || !base || !Object.isFrozen(base)
    || !Number.isFinite(base.thresholdRatio) || !Array.isArray(base.modelPolicies)) {
    return false;
  }
  let lastPercent;
  let resolved;
  Object.defineProperty(engine, 'config', {
    configurable: descriptor.configurable,
    enumerable: descriptor.enumerable,
    get() {
      const control = getControl();
      if (!control) return base;
      const percent = validatePercent(control.percent());
      if (percent !== lastPercent) {
        resolved = controlledConfig(base, percent);
        lastPercent = percent;
      }
      return resolved;
    },
  });
  attachedEngines.add(engine);
  return true;
}
