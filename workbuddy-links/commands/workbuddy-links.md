---
description: 查看 WorkBuddy / Trae 链路状态（右侧「WorkBuddy / Trae」面板）
---

运行下面的命令查看本地桥与账号状态，并把结果简要告诉用户：

```sh
node "$HOME/.kimi-code/plugins/managed/workbuddy-links/bridge/status.mjs"
```

账号设置与模型开关在 Kimi Code 桌面端右侧的「WorkBuddy / Trae」停靠面板中操作；面板同时显示各账号剩余积分、每日自动签到状态与免费模型额度状态。如果桥未运行，告诉用户重启 Kimi Code 或按 Ctrl+R 重载，让 SessionStart hook 自动拉起桥。
