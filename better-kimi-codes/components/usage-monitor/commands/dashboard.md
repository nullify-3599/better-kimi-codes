---
description: 显示当前会话与全局用量摘要（左侧「用量监控」面板 + 会话顶部工具栏「本会话」图标按钮弹层）
---

运行下面的命令，并把输出的用量摘要告诉用户（保持简短，不要展开无关内容）：

```sh
node "$HOME/.kimi-code/plugins/managed/better-kimi-codes/components/usage-monitor/bin/summary.mjs"
```

如果脚本提示本地统计服务未运行，告诉用户在会话顶部工具栏的「better-kimi-codes」面板中确认「用量监控」已启用，或重启 Kimi Code / 按 Ctrl+R 重载，让 better-kimi-codes 的 hook 自动拉起组件。
