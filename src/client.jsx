import React, { useEffect, useState, useSyncExternalStore } from 'react';

export const inject = ['slots', 'configForms'];
export function apply(ctx) {
  const scope = ctx.configForms.get('compact-control');
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: 'dsh-compact-control',
  }, ({ view } = {}) => view === 'summary' ? '按百分比调整自动 Compact 的触发阈值。' : <ControlCard scope={scope} />));
}

const css = `
.dcc-card{color:var(--dsw-alias-label-primary,inherit);border:1px solid var(--dsw-alias-border-l3,#8885);border-radius:16px;background:var(--dsw-alias-bg-module-platform,transparent);overflow:hidden;font-size:14px}
.dcc-card summary{cursor:pointer;list-style:none;padding:20px 24px;display:flex;align-items:center;justify-content:space-between;gap:16px}.dcc-card summary::-webkit-details-marker{display:none}
.dcc-card h3{font-size:16px;margin:0 0 7px;font-weight:600}.dcc-muted{color:var(--dsw-alias-label-secondary,#888);font-size:13px;line-height:1.65;margin:0}
.dcc-chevron{transition:transform .15s}.dcc-card[open] .dcc-chevron{transform:rotate(180deg)}.dcc-body{padding:0 24px 22px}.dcc-divider{border-top:1px solid var(--dsw-alias-border-l3,#8884);padding-top:22px}
.dcc-label{display:flex;justify-content:space-between;align-items:center;gap:16px;margin-bottom:18px}.dcc-percent{font-size:30px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1.2}.dcc-range{width:100%;accent-color:var(--dsw-alias-state-business-primary,#3478f6);cursor:pointer;margin:0;height:24px;display:block}.dcc-range:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#3478f6);outline-offset:5px;border-radius:8px}.dcc-range:disabled{cursor:default;opacity:.5}
.dcc-scale{display:flex;justify-content:space-between;font-size:12px;color:var(--dsw-alias-label-tertiary,#888);margin:7px 0 15px}.dcc-note{margin-top:18px;padding:13px 16px;border-radius:10px;background:var(--dsw-alias-bg-module-secondary,#8881)}
.dcc-footer{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:22px}.dcc-button{font:inherit;border:1px solid var(--dsw-alias-border-l3,#8885);border-radius:9px;padding:8px 14px;cursor:pointer;color:inherit;background:transparent}.dcc-button:disabled{cursor:default;opacity:.45}.dcc-button-primary{background:var(--dsw-alias-state-business-primary,#3478f6);border-color:transparent;color:white}.dcc-status{font-size:12px;color:var(--dsw-alias-label-secondary,#888);margin-left:auto}.dcc-error{color:var(--dsw-alias-state-error-primary,#e55353);margin-top:12px}
@media(max-width:480px){.dcc-card summary{padding:18px}.dcc-body{padding:0 18px 18px}.dcc-status{width:100%;margin-left:0}}
`;

export function ControlCard({ scope }) {
  const snapshot = useSyncExternalStore(cb => scope.subscribe(cb), () => scope.getSnapshot());
  const accepted = snapshot.value?.thresholdPercent ?? 80;
  const [percent, setPercent] = useState(accepted);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => { setPercent(accepted); setSaved(false); }, [accepted]);
  const writable = snapshot.status === 'ready' && snapshot.writable;
  const dirty = percent !== accepted;
  async function save(value = percent) {
    setSaving(true); setError(''); setSaved(false);
    try {
      const ok = await scope.mutate([{ op: 'set', path: ['thresholdPercent'], value }], snapshot.revision);
      if (!ok) throw new Error('保存未成功，设置可能已在其他窗口变更，请重试。');
      setPercent(value); setSaved(true);
    } catch (e) { setError(e.message || '保存失败，请重试。'); }
    finally { setSaving(false); }
  }
  return <details className="dcc-card" open>
    <style>{css}</style>
    <summary><div><h3>自动压缩阈值</h3><p className="dcc-muted">设置自动 Compact 使用的窗口比例；实际触发点由 DSH 原生余量共同决定。</p></div><span className="dcc-chevron" aria-hidden="true">⌄</span></summary>
    <div className="dcc-body"><div className="dcc-divider">
      <div className="dcc-label"><label htmlFor="dcc-threshold">触发比例</label><output className="dcc-percent" htmlFor="dcc-threshold">{percent}<span style={{fontSize:18}}> %</span></output></div>
      <input id="dcc-threshold" className="dcc-range" type="range" min="1" max="100" step="1" value={percent}
        aria-label="自动压缩触发比例" aria-valuetext={`${percent}%`} disabled={!writable || saving}
        onChange={e => { setPercent(Number(e.target.value)); setSaved(false); setError(''); }} />
      <div className="dcc-scale" aria-hidden="true"><span>1%</span><span>50%</span><span>100%</span></div>
      <p className="dcc-muted">拖动滑块，或聚焦后用 ← / → / ↑ / ↓ 每次微调 1%。默认值为 80%。</p>
      <div className="dcc-note"><p className="dcc-muted">保存后，已接入插件的会话从下一次执行步骤开始使用新比例。DSH 0.4.0-alpha.2 按 min(模型窗口 × 比例, 模型窗口 − headroomTokens) 计算触发点，不再扣除请求输出预留；100% 时触发点为窗口减去原生余量。</p><p className="dcc-muted" style={{marginTop:8}}>插件只控制自动压缩的触发阈值。保留与引用预算（包括 retainTail 等设置）、摘要生成和溢出恢复均由 DSH 0.4 原生管理，插件不改写任何压缩策略字段。较低比例可能受系统提示、工具定义等固定开销限制而无法一次降到位；若原生 headroomTokens 很小，过高比例可能无法给摘要留出 minSummaryTokens，DSH 会报配置错误并跳过自动压缩，此时请降低比例或调整原生压缩配置。</p></div>
      <div className="dcc-footer">
        <button type="button" className="dcc-button dcc-button-primary" disabled={!writable || saving || !dirty} onClick={() => save()}>{saving ? '保存中…' : '保存设置'}</button>
        <button type="button" className="dcc-button" disabled={!writable || saving || (percent === 80 && accepted === 80)} onClick={() => save(80)}>恢复默认 80%</button>
        <span className="dcc-status" role="status">{snapshot.status !== 'ready' ? '等待插件配置加载…' : !snapshot.writable ? '当前设置只读' : saving ? '正在保存…' : dirty ? '有未保存的修改' : saved ? '已保存，下一次检查生效' : `当前已保存 ${accepted}%`}</span>
      </div>
      {error && <p className="dcc-error" role="alert">{error}</p>}
    </div></div>
  </details>;
}
