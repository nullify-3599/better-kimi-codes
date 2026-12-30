---
name: capability-viewer
description: 查看 Kimi Code 当前安装的 Skills 与 MCP 配置。当用户询问“装了哪些 skills / MCP”“查看能力列表”“某个 MCP 怎么配置”时使用。
---

读取本地只读服务返回的当前能力列表，并把关键内容告诉用户（保持简短）：

- 列表接口：`http://127.0.0.1:18934/api/capabilities?session=<当前会话 id>`
- SKILL.md 详情：`http://127.0.0.1:18934/api/skill?session=<当前会话 id>&path=<SKILL.md 绝对路径>`

也可以在 Kimi Code 桌面端会话顶部工具栏点击「能力」图标按钮，在弹层中切换 Skills / MCP 标签查看，搜索并展开 MCP 配置。环境变量与请求头只显示键名，值不会返回。该组件只读，不修改任何 Skills 或 MCP 配置。
