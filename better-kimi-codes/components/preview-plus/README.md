# preview-plus（增强预览）

在 Kimi Code 桌面端会话中点击文件路径，直接调用 **Kimi Code 原生文件预览** 打开文件；会话中的文件引用以荧光笔样式常驻高亮，右键提供打开、显示文件位置、复制路径。

插件只负责“识别路径 + 解析路径 + 调用原生预览接口”，不自行绘制预览面板或渲染文件内容；代码高亮、Markdown、图片、PDF、CSV 等均由 Kimi Code 客户端自带预览提供。对于客户端原生不支持的 Office 文件（docx/xlsx/pptx 等），采用隐式决策：检测到本机 Microsoft Office 时直接用本地 Office 打开原文件，否则转换为 PDF 后交给原生 PDF 预览打开。

> 核心功能（行内代码路径高亮、点击/右键打开、Office 隐式决策、资源管理器定位、缓存保护）在 **Windows 11 + Kimi Code 桌面端 + Node.js 24 + 本机 Microsoft Office** 上验证；原生文件引用替换已在真实客户端 DOM 中核对（重载后 `.js` 路径替换为普通文字 `a.pvpp-file-plain`，白名单路径保留为 `code.pvpp-file-ref` 黄色荧光笔，无残留 `.md-file-link`）。macOS / Linux、LibreOffice 相关分支、文件卡片与部分回退路径解析未在真实会话中逐项实测；`file://` 绝对路径链接与客户端 `.mention-pill` 原地改写的处理已按客户端渲染代码核对逻辑，未做逐项视觉实测。

## 功能

- 会话内文件引用高亮：
  - 行内 `<code>` 文件路径（支持 `path:line`、`path:line:col`、`path#L12`）以荧光笔涂抹样式常驻高亮，悬停加深（已实测）；
  - 裸扩展名（如 `.docx`）、扩展名列表（如 `.js/.py/.ps1`、`.docx,.xlsx`）、版本号（如 `v1.2.3`）、`pre` 代码块、普通代码（如 `npm install`）不标记；默认启用文档（Word/Excel/PPT/PDF/文本/电子书）、图片/设计、音视频三类共 60 个扩展名（其余类型可在设置侧板中手动开启），支持带目录路径或裸文件名（裸文件名不含空格），`hardware.encoder`、`req.body`、`panel.js`（`.js` 默认未启用）这类非启用扩展名写法不标记、不启用预览；`01_封面.png`、`dir/report.docx` 这类已启用扩展名的写法可标记并点击解析（已实测）；
  - 启用哪些扩展名可在设置侧板中手动调整（见下方「设置面板」）：默认启用文档/图片/音视频三组共 60 个扩展名，其余新增分组默认关闭；取消勾选后该扩展名不再高亮、不启用预览，重新勾选后恢复（已替换为普通文字的引用也会同步恢复高亮）；
  - 客户端原生渲染的文件引用胶囊 `.mention-pill`、助手消息中行内代码/链接被客户端渲染成的 `.md-file-link` 文件引用（蓝色文字 + 文件图标），以及带 `file://` 绝对路径的本地文件链接（客户端不会把它们转成文件胶囊），都会被插件按扩展名白名单统一处理：已启用扩展名的改为插件自己的黄色荧光笔引用（点击/右键由插件接管，支持带路径与不含空格的裸文件名），其余（未启用的扩展名如默认关闭的 `.js` / `.mjs` 等）还原为普通文字（不带 `href`），不再保留原生蓝色链接样式与原生预览入口；
  - 客户端会把消息里已渲染的本地链接原地改写成 `.mention-pill.mention-file`（只改 class 并替换子节点，不新增链接节点）；插件在子节点变化时同步重扫其宿主引用元素，避免先被标记的链接被抗闪烁样式覆盖而丢失高亮；
  - 通过 `MutationObserver` 只监听会话消息区域（`.a-msg` / `.u-turn`）的 childList 与 characterData 变化并增量补标；不监听 class 属性，避免接收客户端高频同值 class 写入（未针对流式输出做专门实测）。
- 点击识别：
  - 行内 `<code>` 文件路径（已实测）；
  - 插件替换后的文件引用 `a.pvpp-file-ref`（带 `data-pvpp-raw` 保存原始路径）；
  - 本地文件链接（`file://`、相对路径、绝对路径，扩展名需已启用；未启用的还原为普通文字）、文件卡片 `[data-file-path]`（按页面结构实现，未在真实会话中逐项实测）；
  - 不改变普通正文文本，不拦截 `http(s)` 链接、编辑器输入区域，也不拦截原生文件树 / 原生预览面板内的点击。
- 路径解析（本地只读桥 `127.0.0.1:18933`）：
  - 绝对路径 / `~/`；
  - 当前会话 cwd 与工作区根目录/附加目录；
  - 会话感知消歧：面板把当前会话 id 传给桥，桥读取该会话 `agents/*/wire.jsonl` 中 Read/Edit/Write 等工具调用记录的文件路径，仅写文件名或短路径时优先在本会话访问过的文件里匹配（唯一命中直接打开，多个匹配时弹出候选菜单并按最近访问排序）；
  - 仅在当前会话 cwd 与当前项目工作区根目录内做有限深度同名查找（跳过 `node_modules`/`.git`/`dist` 等目录，不搜索父目录、其它最近项目或全盘；多个匹配时显示小型候选菜单，选择后用原生预览打开）；未提供 cwd 且无工作区时回退到 `~/.kimi-code/projects.json` 中最近打开的一个项目目录。
- 打开方式（Windows，右键菜单）：
  - 右键文件引用时，桥通过 Windows `SHAssocEnumHandlers` 枚举该扩展名在系统注册的打开方式（与资源管理器「打开方式」同一数据源），列出推荐程序并标记系统默认程序；
  - 点击某个打开方式时通过 `IAssocHandler::Invoke` 用该程序打开文件；另有「选择其他应用…」调用系统「打开方式」对话框；
  - 列表按扩展名缓存 60 秒；非 Windows 平台不显示该分组。
- 打开方式（隐式决策，不弹选择菜单）：
  - 普通文件：调用 Kimi Code 提供的原生 `panelApi.openFile({ path, line })`，即与文件树、diff、文件卡片相同的右侧原生预览标签；`:行号` 会传给原生预览定位。
  - Office 文件（`.docx/.doc/.rtf/.odt`、`.xlsx/.xls/.xlsm/.xlsb/.ods`、`.pptx/.ppt/.pptm/.ppsx/.odp`）：
    - Windows 检测到本机 Microsoft Office 时，直接用本地 Office 打开原文件（不转换、不预览 PDF），已实测；
    - 未检测到本地 Office 时，本地桥通过 Microsoft Office COM（Windows，PowerShell 隐藏窗口）或 LibreOffice headless 转换为 PDF，再调用原生预览打开该 PDF，转换期间显示「正在转换 Office 文件…」提示（Office COM 路径已实测；LibreOffice 路径与无 Office 机器上的分支未实测）。
  - 左键点击和右键「打开」都走同一套隐式决策。
- 右键菜单：在会话文件引用处右键，提供「打开」「显示文件位置」「打开方式」（Windows 下列出系统为该扩展名注册的打开方式与默认程序，另有「选择其他应用…」）「复制路径」；「显示文件位置」在 Windows 下由 `bridge/reveal.ps1` 打开资源管理器、选中该文件并将窗口强制置前（已实测）；macOS / Linux 分别调用 `open -R` / `xdg-open`，未实测。
- Office 转换缓存：
  - 位置 `~/.kimi-code/preview-plus/cache/office/<hash>.pdf`，键为「绝对路径 + 修改时间 + 大小 + 类型」，重复点击同一未修改文件直接命中缓存；
  - 元数据索引 `cache/office/index.json` 记录每个缓存对应的源文件、转换时的修改时间与大小；
  - 清理规则：最多保留 60 份 / 7 天，桥启动时和每次成功转换后执行；**源文件在转换后被用户修改过的缓存不参与清理**（既不删除，也不计入 60 份上限和 7 天期限），已在隔离环境用临时状态目录验证；
  - 缓存命中前校验 PDF 文件头；转换失败或超时时删除不完整输出（清理逻辑已编写，未做专门的失败场景实测）。
- 失败提示：文件不存在、找不到原生预览接口、打开失败时显示简短 toast。

## 设置面板

- 入口：统一管理面板（会话顶部工具栏「better-kimi-codes」图标）中「增强预览」卡片内的滑块 SVG 图标按钮，位于图标正下方（纯图标无文字，悬停提示「打开 / 收起增强预览设置」）。
- 位置与外观：点击后从软件右侧展开停靠侧板（与平台聚合侧板同风格、互斥打开），右上角「×」收起。
- 内容：顶部为搜索框（支持按扩展名或分组名称过滤，搜索时自动展开匹配分组并只展示匹配项）；下方为 14 个类型的下拉折叠菜单（标题显示箭头、已选数/总数、全选/全不选）：「文档办公 / 图片设计 / 音视频」默认勾选（共 60 个），其余默认关闭——前端代码（13）、Python（3）、脚本与 Shell（8）、后端语言（19）、配置与数据（13）、构建与工程（6）、压缩文件（9）、可执行与库（10）、数据文件（11）、字体文件（5）、3D 与 CAD（10）；底部提供「恢复默认」（清空手动覆盖，回到默认启用三组）。
- 保存与生效：勾选变化后约 180ms 自动保存到本地桥（`POST /api/settings/extensions`，写入 `~/.kimi-code/preview-plus/state.json` 的 `extensionOverrides` 覆盖表，兼容旧 `disabledExtensions`），随后立即重新扫描消息 DOM 应用高亮变化，无需重载客户端。

## 性能说明

- **DOM 监听**：`MutationObserver` 只观察 `childList` 与 `characterData`，并在回调中先按 `.a-msg / .u-turn` 过滤节点；已移除整页 `attributes: class` 监听。优化前空闲 5 秒窗口内会收到约 2239 条变更记录（客户端自身会以约 485 次/秒重写同值 `inline-code` class），优化后同窗口约 6 条。
- **增量补标**：变更节点经 120ms 防抖合并后只对受影响的子树执行 `querySelectorAll` 与 `markRefElement`，不会全页重扫。
- **路径解析缓存**：面板侧对解析结果缓存 15 秒、对「打开方式」枚举缓存 60 秒；桥端 `resolve.mjs` 按会话读取 `wire.jsonl` 工具调用记录做消歧。
- **本地桥**：只读路径解析与 Office 转换缓存，空闲 CPU 接近 0%，常驻内存约 65 MB。

## 启动

- 本组件已整合进统一插件 `better-kimi-codes`，由本地管理服务 `127.0.0.1:18930` 托管；打开或新建 Kimi Code 会话时，`better-kimi-codes` 的 hook 会拉起管理服务并自动启动已启用的组件（`127.0.0.1:18933`，Bearer token 存放在 `~/.kimi-code/preview-plus/state.json`）。
- 启用 / 停用、重启在会话顶部工具栏的「better-kimi-codes」面板中操作。
- 面板注入由 `better-kimi-codes` 统一负责（`node "$HOME/.kimi-code/plugins/managed/better-kimi-codes/scripts/install-panel.mjs"`，客户端更新后需要重新执行），随后按 `Ctrl+R` 重载；卸载使用 `--uninstall`。

- 状态检查：`curl -s http://127.0.0.1:18933/healthz`
- 日志：`~/.kimi-code/preview-plus/logs/bridge.log`
- 环境检测：`GET /api/settings`（需 Bearer token）返回 `{ engines: { office, libreoffice } }`，用于面板判断 Office 文件的隐式打开方式。

## 安全

- 本地桥只绑定 `127.0.0.1`，所有 `/api/*` 接口要求 Bearer token，并拒绝来自非本机来源的浏览器 `Origin`。
- 普通文件只做只读路径解析，不读取或传输文件内容；文件内容由 Kimi Code 原生预览自行读取。
- `open-external` 只接受存在的本地文件，并拒绝可执行/脚本类扩展名（`.exe/.bat/.cmd/.ps1/.js/.py` 等）；`reveal` 只接受存在的本地路径。
- `open-with` 只接受服务端为该扩展名枚举到的打开方式，拒绝可执行/系统文件类型（`.exe/.bat/.cmd/.lnk` 等），并过滤脚本宿主类程序（`wscript/cscript/mshta/cmd/powershell` 等），通过系统 `IAssocHandler::Invoke` 调用指定程序；脚本源码类文件（`.js/.py/.ps1` 等）可用推荐的编辑器打开。
- Office 转换仅在本机进行（Windows 下为 Office COM；LibreOffice 路径未实测），生成的 PDF 保存在本机缓存目录，不会上传到任何外部服务。

## 未实测 / 已知限制

- macOS / Linux：面板注入脚本、路径解析、`open -R` / `xdg-open` 显示位置均按跨平台方式编写，未在真实设备验证；「打开方式」列表仅 Windows 提供。
- LibreOffice headless 转换分支未实测（开发机未安装 LibreOffice）。
- 未安装 Microsoft Office 的机器上，Office 文件转 PDF 的分支未实测。
- 深色模式高亮样式已编写，但未做视觉验证。
- 流式输出过程中的增量高亮未做专门实测。

## 许可

MIT。聊天链接识别思路参考了 `1977807206/kimicode-office-preview`（MIT），独立实现，不依赖 KimiCode+。
