---
description: 查看增强预览本地路径解析服务状态
---

运行下面的命令查看本地服务状态：

```sh
curl -s -m 2 http://127.0.0.1:18933/healthz
```

- 正常返回 `{"ok":true,"app":"preview-plus",...}`：服务运行中。
- 无返回：在会话顶部工具栏「better-kimi-codes」面板中确认「增强预览」已启用，或重启 Kimi Code / 按 Ctrl+R 重载，让 better-kimi-codes 的 hook 自动拉起组件。
- 面板注入：`node "$HOME/.kimi-code/plugins/managed/better-kimi-codes/scripts/install-panel.mjs"`（`--uninstall` 移除，`--app <客户端目录>` 指定安装位置），注入后按 Ctrl+R 重载客户端。

使用方式：在会话中点击行内代码文件路径即可打开（本地文件链接、文件卡片、文件提及按页面结构识别，未逐项实测）：普通文件用 Kimi Code 原生预览；Office 文件检测到本地 Office 时直接用 Office 打开，否则转 PDF 后原生预览。右键文件引用可「打开」「显示文件位置」或「复制路径」。
