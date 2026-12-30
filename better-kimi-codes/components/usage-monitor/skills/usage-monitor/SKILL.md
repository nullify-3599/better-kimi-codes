---
name: usage-monitor
description: 查看 Kimi Code 的 token 用量、缓存命中率、上下文占用与当前会话指标。当用户询问用量、token 消耗、缓存命中、上下文占用，或说“看下 token 用量”时使用。
---

运行摘要脚本，把关键数字（总 token、缓存命中率、当前会话上下文占用）告诉用户：

```sh
node "$HOME/.kimi-code/plugins/managed/better-kimi-codes/components/usage-monitor/bin/summary.mjs"
```

用量数据也实时显示在 Kimi Code 桌面端：左侧侧栏「用量监控」面板为总用量统计，会话顶部工具栏的「本会话」图标按钮弹层显示当前会话的 token 用量、缓存命中率与上下文占用。用量监控的启停由会话顶部工具栏的「better-kimi-codes」面板统一管理。
