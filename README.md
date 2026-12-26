# Kimi Code 插件合集（用量监控 / 转发链路 / 增强预览）

三个面向 **Kimi Code 桌面端** 的本地插件：

| 插件 | 作用 | 本地端口 | 界面位置 |
| --- | --- | --- | --- |
| `usage-monitor` | 总 Token 用量统计、缓存命中率、上下文占用、首 token 延迟、生成速度、轮次 | `127.0.0.1:18932` | 左侧侧栏底部「用量监控」+ 会话窗口上方「本会话」统计条 |
| `workbuddy-links` | 把 WorkBuddy（国内/国际）与 Trae 国内模型接入 Kimi Code；多账号登录/切换、剩余积分、免费额度状态、每日自动签到、会话级账号绑定 | `127.0.0.1:18931` | 右侧「WorkBuddy / Trae」停靠面板（可折叠为右缘把手）+ 输入框旁账号胶囊 |
| `preview-plus` | 点击会话里的文件路径，直接调用 Kimi Code **原生文件预览**打开；Office 文件（docx/xlsx/pptx 等）本地转 PDF 后交给原生 PDF 预览 | `127.0.0.1:18933` | 复用客户端右侧原生预览标签，无自绘预览器 |

三个插件互相独立，可以只装其中一个，也可以全部安装。

## 环境要求

- **Kimi Code 桌面端**（Windows / macOS；Linux 需要手动指定客户端目录）
- **Node.js 22.19+ 或 24+**（`workbuddy-links` 依赖的两个连接器包要求此版本；其余两个插件 Node 18+ 即可）
- `workbuddy-links` 首次安装需要联网执行一次 `npm install`（安装 MIT 许可的第三方连接器包）
- `preview-plus` 的 Office 预览：
  - Windows：调用本机 **Microsoft Office**（Word / Excel / PowerPoint）COM 导出 PDF；
  - macOS / Linux：需要安装 **LibreOffice**（`soffice`）做 headless 转换。
  - 未安装转换引擎时，其他格式不受影响，Office 文件会提示转换失败。

## 安装

```sh
git clone <本仓库地址> kimi-code-plugins
cd kimi-code-plugins
node scripts/install.mjs
```

安装脚本会：

1. 把三个插件复制到 `~/.kimi-code/plugins/managed/<插件名>/`；
2. 在 `~/.kimi-code/plugins/installed.json` 注册（首次安装会创建或合并）；
3. 为 `workbuddy-links` 执行 `npm install --omit=dev --no-audit --no-fund`；
4. 执行各插件的 `scripts/install-panel.mjs`，把面板注入 Kimi Code 桌面端的 `desktop-dist`（原文件会保留 `.bak-*` 备份）。

完成后在 Kimi Code 窗口按 **Ctrl+R**（macOS **Cmd+R**）重载客户端即可。

常用参数：

```sh
node scripts/install.mjs usage-monitor            # 只装指定插件
node scripts/install.mjs --app "D:/Apps/Kimi Code" # 客户端不在默认位置时指定
KIMI_CODE_DESKTOP_DIST=/path/to/desktop-dist node scripts/install.mjs  # 或用环境变量指定
node scripts/install.mjs --skip-panel             # 只复制插件和注册，不注入面板
node scripts/install.mjs --skip-deps              # 跳过 npm install
node scripts/install.mjs --uninstall              # 移除面板注入、插件副本与注册
```

单独卸载某个插件的面板注入（保留插件文件）：

```sh
node "$HOME/.kimi-code/plugins/managed/usage-monitor/scripts/install-panel.mjs" --uninstall
node "$HOME/.kimi-code/plugins/managed/workbuddy-links/scripts/install-panel.mjs" --uninstall
node "$HOME/.kimi-code/plugins/managed/preview-plus/scripts/install-panel.mjs" --uninstall
```

Kimi Code 客户端更新后 `desktop-dist` 可能被覆盖，重新执行一次 `node scripts/install.mjs --skip-deps`（或对应插件的 `install-panel.mjs`）再按 Ctrl+R 即可。

## 插件说明

- [usage-monitor/README.md](./usage-monitor/README.md)
- [workbuddy-links/README.md](./workbuddy-links/README.md)
- [preview-plus/README.md](./preview-plus/README.md)

### 端口与数据位置

| 插件 | 端口（可用环境变量修改） | 状态 / 数据目录 |
| --- | --- | --- |
| `usage-monitor` | `USAGE_MONITOR_PORT`，默认 `18932` | `~/.kimi-code/usage-monitor/`（只读 `~/.kimi-code/sessions`） |
| `workbuddy-links` | `WORKBUDDY_LINKS_PORT`，默认 `18931` | `~/.kimi-code/workbuddy-links/`（`state.json`、`credentials/`、`logs/`、`backups/`） |
| `preview-plus` | `PREVIEW_PLUS_PORT`，默认 `18933` | `~/.kimi-code/preview-plus/`（`state.json`、`logs/`、`cache/office/`） |

> 面板脚本中的端口目前与默认端口一致；如修改端口环境变量，面板需要相应调整，一般保持默认即可。三个端口都只监听 `127.0.0.1`。

## 安全与隐私

- 所有本地服务只绑定 `127.0.0.1`，不对外网开放；`workbuddy-links` 与 `preview-plus` 的 `/api/*` 需要本地随机 Bearer token，并拒绝非本机浏览器 `Origin`。
- 账号凭据（WorkBuddy / Trae 令牌）、状态、日志、Office 转换缓存都只保存在本机 `~/.kimi-code/` 下，**不会**写入本仓库；`.gitignore` 已排除 `node_modules/`、日志、状态与凭据目录。
- `workbuddy-links` 的登录由你在面板中手动完成（WorkBuddy 扫码 / Trae 浏览器 OAuth 或检测本机 Trae IDE 登录态），不会自动登录或删除账号。
- `preview-plus` 的 Office 转换完全在本机进行（Office COM 或 LibreOffice），生成 PDF 保存在本机缓存目录，不上传任何外部服务。

## 兼容性说明

- 已在 **Windows 11 + Kimi Code 桌面端 + Node.js 24** 上完整实测。
- macOS / Linux：路径解析、面板注入脚本与各服务按跨平台方式编写，但未在真实设备上运行验证；macOS 默认客户端目录为 `/Applications/Kimi Code.app/Contents/Resources/desktop-dist`，Linux 可用 `--app` 或 `KIMI_CODE_DESKTOP_DIST` 指定。
- hook 在 Windows 上优先用 WMI 启动无窗口后台服务（避免被宿主 Job Object 连带结束）；检测到自定义 `KIMI_CODE_HOME` / 端口 / 状态目录环境变量时改用 detached spawn 以继承环境变量。
- 面板依赖 Kimi Code 桌面端当前的页面结构（DOM 类名、原生 `panelApi` 等），客户端大版本更新后可能需要适配。

## 第三方与致谢

- `workbuddy-links` 依赖 npm 上的 `dsh-connect-trae`、`dsh-connect-workbuddy`（MIT，作者 dingminhua）及其 peer 依赖，详见该插件 README。
- Trae 浏览器 OAuth 协议与多账号思路参考了 `smart-open/TraeWorkAssistant`。
- 会话链接识别思路参考了 `1977807206/kimicode-office-preview`。
- 本项目为个人开源的第三方插件，与 Kimi Code、WorkBuddy、Trae 官方无关；使用相关模型通道时请遵守对应平台的服务条款，风险自负。

## 许可

[MIT](./LICENSE)
