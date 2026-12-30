# 能力查看（capability-viewer）

在 Kimi Code 桌面端会话顶部工具栏添加「能力」图标按钮，点击弹出面板查看当前安装的 Skills 与 MCP 配置。

## 数据来源

- **Skills**：
  - 用户：`~/.kimi-code/skills`
  - 项目：当前会话工作区 `.kimi-code/skills`、`.agents/skills`
  - 全局：`~/.agents/skills` + Kimi Code 内置 Skills（从客户端 `resources/app.asar` 的 `out/controller-*.cjs` 中只读提取 `builtin/skills` 内容）
- **MCP**：
  - 用户：`~/.kimi-code/mcp.json`
  - 项目：`.mcp.json`、`.kimi-code/mcp.json`
  - 全局：插件 `kimi.plugin.json` 的 `mcpServers`

## 界面

- 顶部工具栏「能力」按钮打开弹层，Skills / MCP 两个标签页，支持搜索。
- 两个标签页顶部都有分类筛选：`全部 | 用户 | 项目 | 全局`，带数量，便于快速定位。
- Skills 点击后查看 `SKILL.md` 原文；内置 Skill 以 `builtin://<name>` 展示。
- MCP 点击展开配置：传输方式、启动命令或地址、环境变量与请求头键名（值隐藏）、允许/禁用工具、配置文件路径。

## 本地服务

- 只读服务：`127.0.0.1:18934`，仅监听本机回环地址。
- `GET /healthz`
- `GET /api/capabilities?session=<id>`
- `GET /api/skill?session=<id>&path=<SKILL.md 路径>`（仅允许读取扫描结果中的 Skill 文件）

## 性能说明

- 扫描结果按当前工作区 cwd 缓存，TTL 30 秒（`CACHE_TTL_MS`），避免每次打开弹层都递归遍历 Skills 目录；单次扫描约 65ms，目录遍历设 `MAX_DIRS` 上限并跳过 `node_modules`、`.git`、`dist` 等目录。
- 只读服务空闲 CPU 接近 0%，常驻内存约 58–73 MB。
- 面板头部按钮每 1500ms 检查一次并补挂按钮，避免高频 DOM 查询。

## 验证状态

- 扫描逻辑与接口在 Windows 11 + Kimi Code 桌面端本机环境验证。
- 面板在真实客户端中的视觉与交互尚未逐项实测。
