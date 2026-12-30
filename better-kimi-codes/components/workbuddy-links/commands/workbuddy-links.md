---
description: 查看 平台聚合状态（右侧「平台聚合」面板）
---

运行下面的命令查看本地桥与账号状态，并把结果简要告诉用户：

```sh
node "$HOME/.kimi-code/plugins/managed/better-kimi-codes/components/workbuddy-links/bridge/status.mjs"
```

账号设置与模型开关在 Kimi Code 桌面端右侧的「平台聚合」停靠面板中操作；面板用平台下拉菜单（WorkBuddy / Trae / OpenCode / AMD Token Factory）与渠道子标签分组，显示各账号剩余积分、每日自动签到状态、免费模型额度状态与 OpenCode Go 用量。如果桥未运行，先检查会话顶部工具栏「better-kimi-codes」面板中「平台聚合」是否启用且运行中，或重启 Kimi Code / 按 Ctrl+R 重载，让 better-kimi-codes 的 hook 自动拉起组件。
