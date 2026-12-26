# preview-plus（增强预览）

在 Kimi Code 桌面端会话中点击文件路径，直接调用 **Kimi Code 原生文件预览** 打开文件。

插件只负责“识别路径 + 解析路径 + 调用原生预览接口”，不自行绘制预览面板或渲染文件内容；代码高亮、Markdown、图片、PDF、CSV 等均由 Kimi Code 客户端自带预览提供。对于客户端原生不支持的 Office 文件（docx/xlsx/pptx 等），插件在本地转换为 PDF 后交给原生 PDF 预览打开。

## 功能

- 会话内点击识别：
  - 行内 `<code>` 文件路径（支持 `path:line`、`path:line:col`、`path#L12`）；
  - 本地文件链接（`file://`、相对路径、绝对路径）；
  - 文件卡片 `[data-file-path]`、文件提及 `.mention-pill`；
  - 不改变普通正文文本，不拦截 `http(s)` 链接、编辑器输入区域，也不拦截原生文件树 / 原生预览面板内的点击。
- 路径解析（本地只读桥 `127.0.0.1:18933`）：
  - 绝对路径 / `~/`；
  - 当前会话 cwd 与工作区根目录/附加目录；
  - `~/.kimi-code/projects.json` 最近项目；
  - 有限深度的同名文件查找（多个匹配时显示小型候选菜单，选择后用原生预览打开）。
- 打开方式：调用 Kimi Code 提供的原生 `panelApi.openFile({ path, line })`，即与文件树、diff、文件卡片相同的右侧原生预览标签；`:行号` 会传给原生预览定位。
- Office 文件（`.docx/.doc/.rtf/.odt`、`.xlsx/.xls/.xlsm/.xlsb/.ods`、`.pptx/.ppt/.pptm/.ppsx/.odp`）：
  - 本地桥调用 Microsoft Office COM（Windows，PowerShell 隐藏窗口）或 LibreOffice headless 转换为 PDF；
  - 转换结果按「路径 + 修改时间 + 大小」缓存到 `~/.kimi-code/preview-plus/cache/office/`（最多保留 60 份 / 7 天）；
  - 转换完成后调用原生预览打开该 PDF，转换期间显示「正在转换 Office 文件…」提示。
  - 需要本机安装 Microsoft Office 或 LibreOffice。
- 失败提示：文件不存在、找不到原生预览接口时显示简短 toast。

## 启动

- 打开或新建 Kimi Code 会话时，`SessionStart` / `UserPromptSubmit` hook 自动拉起本地路径解析桥（`127.0.0.1:18933`，Bearer token 存放在 `~/.kimi-code/preview-plus/state.json`）。
- 面板注入（客户端更新后需要重新执行）：

  ```sh
  node "$HOME/.kimi-code/plugins/managed/preview-plus/scripts/install-panel.mjs"
  ```

  随后在 Kimi Code 窗口按 `Ctrl+R` 重载。移除注入使用 `--uninstall`。

- 状态检查：`curl -s http://127.0.0.1:18933/healthz`
- 日志：`~/.kimi-code/preview-plus/logs/bridge.log`

## 安全

- 本地桥只绑定 `127.0.0.1`，所有 `/api/*` 接口要求 Bearer token，并拒绝来自非本机来源的浏览器 `Origin`。
- 普通文件只做只读路径解析，不读取或传输文件内容；文件内容由 Kimi Code 原生预览自行读取。
- Office 转换仅在本机进行（Office COM / LibreOffice headless），生成的 PDF 保存在本机缓存目录，不会上传到任何外部服务。

## 许可

MIT。聊天链接识别思路参考了 `1977807206/kimicode-office-preview`（MIT），独立实现，不依赖 KimiCode+。
