---
name: preview-plus
description: Kimi Code 桌面端增强预览：点击会话中的文件路径，调用 Kimi Code 原生文件预览打开。
---

# 增强预览（preview-plus）

- 本地桥只监听 `127.0.0.1:18933`，仅做路径解析，不自行渲染预览。
- 会话中可点击的目标：行内代码文件路径、指向本地文件的链接、文件卡片 `[data-file-path]`、文件提及 `.mention-pill`。
- 点击后调用 Kimi Code 原生 `panelApi.openFile({ path, line })`，在客户端自带的右侧文件预览标签中打开（与文件树 / diff 同一套预览）。
- Office 文件（docx/xlsx/pptx 等）：本地桥用 Microsoft Office COM 或 LibreOffice headless 转成 PDF（缓存在 `~/.kimi-code/preview-plus/cache/office/`），再用原生预览打开该 PDF。
- 路径解析顺序：绝对路径 → 当前会话目录 → 工作区根目录/附加目录 → `~/.kimi-code/projects.json` 最近项目 → 有限深度同名查找（多匹配时弹出候选菜单）。
- 状态检查：`curl -s http://127.0.0.1:18933/healthz`；面板注入脚本：`scripts/install-panel.mjs`。
