---
name: preview-plus
description: Kimi Code 桌面端增强预览：会话中文件引用荧光笔高亮，点击或右键调用原生预览、本地 Office 或 PDF 预览打开。
---

# 增强预览（preview-plus）

- 本地桥只监听 `127.0.0.1:18933`，仅做路径解析、Office 转换和打开外部程序，不自行渲染预览。
- 会话中可点击/右键的目标：行内代码文件路径（已实测）；指向本地文件的链接、文件卡片 `[data-file-path]` 按页面结构识别（未逐项实测）；插件识别的行内代码路径以黄色荧光笔高亮，客户端原生 `.mention-pill` 文件胶囊以及助手消息里的 `.md-file-link` 文件引用都会被插件替换：已启用扩展名的改为插件高亮引用（支持带目录路径与不含空格的裸文件名），其余（未启用扩展名等）还原为普通文字，预览与点击全部由插件负责。扩展名列表（`.js/.py/.ps1`）等非路径文本不标记；默认启用文档（Word/Excel/PPT/PDF/文本/电子书）、图片/设计、音视频三类共 60 个扩展名，其余类型可在设置侧板中手动开启。
- 打开决策（隐式，不弹菜单）：普通文件调用 Kimi Code 原生 `panelApi.openFile({ path, line })`；Office 文件在检测到本地 Office 时直接用本地 Office 打开原文件，否则转 PDF 后用原生预览打开。
- 右键菜单：「打开」（走上述隐式决策）、「显示文件位置」（在系统文件管理器中选中该文件）、「打开方式」（Windows 下列出系统为该扩展名注册的打开方式并标记默认程序，可点击用指定程序打开或选择其他应用）、「复制路径」。
- Office 转换缓存：`~/.kimi-code/preview-plus/cache/office/`，按「路径 + 修改时间 + 大小」复用；最多 60 份 / 7 天；源文件被用户修改过的缓存不参与清理。
- 路径解析顺序：绝对路径 → 当前会话目录 → 当前项目工作区根目录/附加目录 → 会话访问记录（`agents/*/wire.jsonl` 中工具调用过的文件，用于同名文件消歧）→ 仅在当前会话目录与当前项目工作区内做有限深度同名查找（不搜索父目录、其它最近项目或全盘；多匹配时弹出候选菜单）；未提供 cwd 时回退到最近打开的一个项目目录。
- 环境检测：`GET /api/settings` 返回 `{ engines: { office, libreoffice } }`；Windows 打开方式：`POST /api/associations`、`POST /api/open-with`。
- 状态检查：`curl -s http://127.0.0.1:18933/healthz`；面板注入由统一插件 `better-kimi-codes` 的 `scripts/install-panel.mjs` 负责；组件启停在会话顶部工具栏「better-kimi-codes」面板统一管理。
