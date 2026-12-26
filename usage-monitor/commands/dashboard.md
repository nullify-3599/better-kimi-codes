---
description: 显示当前会话与全局用量摘要（左侧「用量监控」面板 + 会话窗口上方统计条）
---

运行下面的命令，并把输出的用量摘要告诉用户（保持简短，不要展开无关内容）：

```sh
node "$HOME/.kimi-code/plugins/managed/usage-monitor/bin/summary.mjs"
```

如果脚本提示本地统计服务未运行，告诉用户重启 Kimi Code 或按 Ctrl+R 重载，让 SessionStart hook 自动拉起。
