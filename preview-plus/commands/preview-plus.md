---
description: 查看增强预览本地路径解析服务状态
---

运行下面的命令查看本地服务状态：

```sh
curl -s -m 2 http://127.0.0.1:18933/healthz
```

- 正常返回 `{"ok":true,"app":"preview-plus",...}`：服务运行中。
- 无返回：可运行 `node "$HOME/.kimi-code/plugins/managed/preview-plus/hooks/ensure-bridge.mjs"` 拉起，或重启 Kimi Code。
- 面板注入：`node "$HOME/.kimi-code/plugins/managed/preview-plus/scripts/install-panel.mjs"`（`--uninstall` 移除，`--app <客户端目录>` 指定安装位置），注入后按 Ctrl+R 重载客户端。

使用方式：在会话中点击行内代码路径、本地文件链接、文件卡片或文件提及标签，即可用 Kimi Code 原生文件预览打开。
