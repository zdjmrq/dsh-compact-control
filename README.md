# 自动压缩阈值

使用 DSH 原生上下文压缩功能，仅调整触发自动上下文压缩的阈值。

在插件详情页通过滑块设置百分比，支持方向键按 1% 微调，默认 80%。

```powershell
dsh plugin --profile desktop add dsh-compact-control
```

安装后重启 DSH。当前版本面向 DSH `^0.4.0-alpha.2`，已在 `0.4.0-alpha.2` 上对照实际引擎源码与隔离环境回归验证。插件直接接入 DSH 加载的原生压缩引擎，预设和其他压缩参数由 DSH 管理；引擎配置接口发生不兼容变化时，继续使用原生压缩配置。

## 在 0.4.0-alpha.2 中的行为

- 插件只控制自动压缩的触发阈值 `thresholdRatio`，其余原生配置字段原样透传，不主动改写引用配额或尾部预算。
- DSH 0.4.0-alpha.2 的触发点为 `floor(min(模型窗口 × thresholdRatio, 模型窗口 − headroomTokens))`：请求输出上限不再从触发阈值中扣除，原生默认值为 `thresholdRatio: 0.9`、`headroomTokens: 32768`。插件的滑块仍以 80% 为默认值。
- 所有保留与引用策略（包括 `retainTail`、`retainRatio`、`retainTokens`、`quoteRatio`、`quoteTokens`）、摘要生成、模型切换检查、溢出恢复与 `/compact` 均由 DSH 原生引擎负责；即使显式配置 `retainTail: true`，插件也不会改写其保留预算或恢复旧尾部语义。
- 0.4.0-alpha.2 的步骤压力路径不再在生成摘要前先裁剪工具结果；溢出恢复中的工具结果裁剪仍由原生引擎管理。
- 滑块范围仍为 1%–100%。较低阈值会受系统提示、工具定义等不可压缩开销限制，可能无法一次降到阈值以下；`100%` 仍保留原生余量保护（触发点为窗口减去 `headroomTokens`）。若未配置摘要模型，窗口在触发点之上留给摘要的输出空间不足 `minSummaryTokens`，DSH 会视为原生配置错误并跳过自动压缩，此时请降低比例或调整原生压缩配置。

维护者发布新版本：运行 `npm version patch`，再运行 `git push --follow-tags`，GitHub Actions 会自动测试并发布到 npm 和 GitHub Releases。
