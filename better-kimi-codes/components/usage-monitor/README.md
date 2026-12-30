# usage-monitor（用量监控）

统计 `~/.kimi-code/sessions` 下的会话日志，在 Kimi Code 桌面端展示 token 用量与当前会话指标。

## 功能

- **左侧侧栏「用量监控」面板**：总用量统计（累计 Token、输入、输出、今日、会话数、首 token、生成速度、轮次/步数、近 7 天趋势；不含缓存数据）。
- **会话顶部工具栏「本会话」图标按钮弹层**：总 Token、输入、输出、缓存命中率、上下文占用（带进度条）、首 token、速度、轮次 / 步数。
- 只读本地会话文件，不上传任何数据。

## 性能说明

- **增量解析**：`lib/collect.mjs` 按字节偏移增量解析每个 `wire.jsonl`，只读取上次之后新增的字节（4MB 分块读取，保留未完成行并处理 UTF-8 边界）；文件被截断/重建时自动回退全量解析。
- **缓存**：每个会话按 `state.json` 与 `wire.jsonl` 的 size/mtime 签名缓存摘要；`/api/summary` 与 `/api/sessions` 共享同一份快照，汇总结果按快照签名缓存；解析缓存只保留必要字段并设 LRU 上限。
- **实测**：50MB 活跃会话文件追加后重算从约 235–238ms 全量重解析降到 **3–19ms**；桥常驻内存从 316–483MB 降到 **约 80MB**；桥空闲 CPU 从 1.6–2% 降到 **0.2%**。
- **前端轮询**：左侧面板可见或「本会话」弹层打开且页面可见时每 3 秒刷新；否则降为每 15 秒；`render()` 内容未变时不重写 `innerHTML`。

## 运行方式

- 本地只读服务：`http://127.0.0.1:18932`（`USAGE_MONITOR_PORT` 可改端口）。
- `SessionStart` / `UserPromptSubmit` / `Stop` hook 在会话事件时自动拉起服务（Windows 用 WMI 无窗口启动，其他平台 detached spawn）。
- 状态目录：`~/.kimi-code/usage-monitor/`（`active.json` 记录最近会话 cwd）。

## 安装与注入

本组件已整合进统一插件 `better-kimi-codes`，由 `better-kimi-codes` 的控制面板与本地管理服务托管，不再单独安装：

```sh
# 在仓库根目录执行
node scripts/install.mjs
```

面板注入由统一脚本 `better-kimi-codes/scripts/install-panel.mjs` 负责；注入后按 Ctrl+R 重载（macOS 快捷键未实测）。启用 / 停用、重启在会话顶部工具栏的「better-kimi-codes」面板中操作。

## 命令行摘要

```sh
node "$HOME/.kimi-code/plugins/managed/better-kimi-codes/components/usage-monitor/bin/summary.mjs"
```

## 文件

| 文件 | 说明 |
| --- | --- |
| `kimi.plugin.json` | 组件元数据（版本 / 名称；由 `better-kimi-codes` 统一注册） |
| `lib/collect.mjs` | 读取会话日志并聚合统计 |
| `server/server.mjs` | 本地只读 HTTP 服务（`/api/health`、`/api/summary`、`/api/sessions`、`/api/session/:id`） |
| `hooks/on-event.mjs` | 原会话事件 hook（保留；现由 `better-kimi-codes/hooks/ensure-hub.mjs` 统一记录并拉起服务） |
| `panel/` | 左侧侧栏面板 + 会话顶部工具栏「本会话」弹层（loader.js / panel.js / panel.css） |
| `bin/summary.mjs` | 命令行摘要 |
