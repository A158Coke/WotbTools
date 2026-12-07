# Windows x64 发行与验收

正式宿主、测试、安装器和更新器由 `desktop/windows/` 维护。版本只改该目录的 package.json 并同步 npm lock。首个预览版为 0.9.0，下一版预览为 0.9.1。正式首发前将版本升至 1.0.0，Electron 45.6.1，electron-builder 26.18.1，electron-updater 6.8.12。研究目录只负责实验和历史预览。保留系统浏览器登录、回环回跳和包内 UI。

## 包内配置与脚本授权

在 `desktop/windows` 运行 `npm ci --ignore-scripts` 安装锁定的构建依赖。主进程与打包检查共用 `runtime-config.json`。变更服务地址、realm、Windows client ID 或本机回调时同步审查 `runtime-policy.cjs` 的独立约束。服务来源只接受指定 HTTPS 地址及可选的单个尾斜杠。回调保留固定的本机 HTTP 地址。

candidate、preview、stable 均使用 `windows-login`。构建脚本用 parse5 读取最终 UI，按文档生成 `windows-security-manifest.json`。新增 HTML 或特殊脚本类型需先审查并更新登记及测试。清单和配置位于 `resources/app`，协议只服务其下的 `ui`。包后校验将实际文件与打包前记录对照，日志输出提交和清单 SHA-256。运行时核对构建身份、配置摘要与每次 HTML 响应的原始字节，在线和离线会话仅使用对应文档的固定许可。远程官网独立维护 CSP。

校验失败时重新构建或重装同一已验证版本的整套文件。不要单独替换清单。可以同时改写主进程、清单和 UI 的攻击者也能改写校验逻辑，分发仍依赖受保护源码、来源证明、签名和安装包摘要。

## 本次交付状态

| 评审项 | 代码与自动化 | 仍需实机或生产证据 |
| --- | --- | --- |
| 坏会话恢复 | 9eaa157d4，显式恢复跳过旧会话，存储暂不可用时保留文件，模拟新授权及重启恢复 | Windows DPAPI |
| 积分打印 | 同提交，表格投影传给独立无 preload、无脚本的宿主打印窗，拒绝其他窗口及子帧 IPC | 普通 EXE 的 PDF 表头、分页、取消及重印 |
| 连续前台 | 同提交，失焦和可见性中断锁存，旧记录缺证据时不授予稳态资格 | 未重新开展性能实验 |
| 错误语言 | 同提交，受控错误码、三语提示、未知错误兜底与昵称对照 | 普通 EXE 多语言交互 |
| 安装和发行 | Windows owner 构建未签名候选并在一次性 runner 安装、核对首启、卸载。具体结果以该提交 Required Gate 和候选 release.json 为准 | 正式签名包、升级及失败恢复、公开链接和 SHA-256 均待验 |

QQ 实号按约定跳过。独显选卡待正式包上线后验证。旧登录验收只对应 a1311225。合并不关闭 #1145。

## 身份与恢复

稳定 appId 为 com.wotbtools.desktop。NSIS 按用户安装到 LocalAppData 下的 Programs，应用数据固定在 %APPDATA%\WoTBTools。方案 C 的公开预览和正式版共享此目录。更早的研究便携包和 CI 候选使用各自目录，不自动导入凭据。正常卸载保留该目录。需要彻底清理时先登出并退出，备份后仅删除该目录。删除本地文件不会注销浏览器会话。

用户从应用菜单检查更新，确认后下载全量安装器，再次确认才退出安装。普通退出不安装。启动成功回执要求包内 Vue 已挂载、登录和打印桥已就绪。升级前先从不可变归档取回当前版本，验签后保留在用户数据下的 Recovery。交接记录保留原版本和目标。下载或校验失败时继续使用当前安装。安装中断或新版不能启动时，退出应用，备份数据，核对 Recovery 中原版本签名与摘要后重新安装该版本。若无法覆盖，先正常卸载再装恢复包。恢复仅限升级前版本，在线更新始终拒绝降级。不可恢复时发布更高版本修复包。首发前实测数据兼容性。

## 签名和信任

采用方案 C。浏览器统一使用[客户端下载页](https://wotbtools.com/download)。原 /download/android 和 /download/windows 深链接分别打开对应平台，Android 应用内保留原 APK 页面。公开预览和正式版的安装身份、程序名、安装目录及用户目录相同。签名、下载元数据和更新权限分开。已有用户从官网手动覆盖安装更高版本，不需要先卸载。保留数据是迁移验收目标，不能据相同路径宣称实际换签已通过。

| 制品 | 安装身份与数据 | 信任与分发 |
| --- | --- | --- |
| candidate | com.wotbtools.desktop.candidate，WoTBTools Desktop Candidate | 普通 PR 的未签名测试包。一次性 runner 安装低版本，再覆盖升级，核对用户目录标记、首启和卸载。不能替代真实换签测试。 |
| preview，0.x | com.wotbtools.desktop，WoTBTools | 项目自签，应用菜单只检查版本并打开固定官网，用户手动安装。没有自动下载安装。 |
| stable，1.0.0 起 | com.wotbtools.desktop，WoTBTools | Windows 信任链、非自签、时间戳、完整发布者和指纹全部验证通过。正式版才启用受控更新。 |

预览使用独立自签证书，主体为 `CN=WotBTools, OU=WotBTools, O=WotBTools`。不复用 APK 私钥。下载页必须明确来源、摘要、指纹和系统可能拦截的风险。不要要求用户关闭 SmartScreen 或安装自签根。正式版从同一官网入口手动覆盖升级。

正式代码签名使用 electron-builder、Windows SDK 10.0.26100.0 SignTool、SHA-256 和 RFC 3161 时间戳。正式版要求 Windows 原生信任链有效、非自签、完整发布者和证书指纹匹配。安装器及记录使用 GitHub 构建来源证明。没有第二套项目签名密钥。正式更新校验新下载和缓存文件，安装前再验。证书轮换需受控过渡版本或独立核验后手动重装。当前适配可导入临时 Windows 证书库的身份。若未来由 SignPath 托管不可导出的密钥，仍要适配和验证其签名调用。未指定或开通公信服务。只有正式签名后端支持证书库导入时才能使用当前适配器。

## 首次配置

沿用 APK 模式，使用仓库级 Actions Secrets 和 Variables、一次性 windows-2025 以及手动 workflow_dispatch。无需 Environment、常驻 Runner 或每次 Owner 审批。普通 PR 工作流只运行测试与未签名候选构建，临时测试证书与真实签名材料无关。

**权限边界。** 仓库级 Secrets 没有 Environment 的强制分支隔离。当前发行工作流只接受本仓库 main 和指定的精确 SHA，并核验触发人和重跑人仍有仓库写权限。其他可修改工作流的写入者仍处在信任范围内，main 评审不能阻止其他分支修改工作流来引用仓库秘密。启用前须确认写入者和自动化均可信，限制协作者与发布密钥权限，定期审计工作流及轮换密钥。无法接受时保持签名关闭。

1. 在已授权的 GitHub CLI 会话运行 `pwsh -File desktop/windows/release/setup-repository.ps1`，默认只列缺少的名字。传入 `-VariablesFile` 指定仅含公开变量的本地 JSON，加 `-Apply` 可补齐缺项并回读，不覆盖已有不同值。与 APK 一样，有仓库写权限即可手动触发，不另设人员名单。使用 GitHub 官方 Secrets 页面或 gh 安全输入，不在聊天、仓库、日志或命令参数中提供秘密。只有当前授权无法管理对应 Actions 设置时才需要管理员协助。
2. 在家里可信 Windows 电脑使用 PowerShell 7.5+ 和已授权的 gh，执行下方一次性命令。目录必须是仓库外新的私有备份目录。仅在本地遮蔽提示中输入强口令，单独保存在密码管理器。脚本生成一套独立 Windows 代码签名密钥和自签证书，回读加密 PFX，写入仓库 Secrets WINDOWS_PREVIEW_PFX_BASE64、WINDOWS_PREVIEW_PFX_PASSWORD 和公开变量 WINDOWS_PREVIEW_CERT_SHA256。不会签署应用、部署、发布或更改系统信任。另存一份离线备份。中断时去掉 -Create 从现有备份继续，遇到不同指纹停止，不自动覆盖既有密钥。

   ```powershell
   pwsh -File ./desktop/windows/release/initialize-preview.ps1 -BackupDirectory D:\PrivateBackup\WoTBTools-Windows -Create -ConfigureGitHub
   ```

3. 后续 GitHub 托管 Windows Runner 自动读取签名材料，仅在构建步骤可用。预览用锁定摘要的 osslsigncode 2.16、独立证书文件和系统公开时间戳根核验，不改根证书库。PR 只用一次性测试身份。可信正式签名到位后再配置 WINDOWS_STABLE_PFX_BASE64、WINDOWS_STABLE_PFX_PASSWORD、WINDOWS_STABLE_CERT_SHA256 和实际 WINDOWS_PUBLISHER。两条路径不同时向同一作业步骤提供两种私钥。
4. 官网单独部署 frontend/public/windows-trust.json。未授权时仅保留 enabled=false。初始化输出的 windows-trust.disabled.json 只含公开数据。审核后填入 enabled=true、channel、完整发布者 publisher 与证书 pin。Preview 还需从已验证的 release.json 固定 version、source、sha256、size，并填写审核过的公开 url。官网要求指针中的包来源和包内前端来源都匹配信任配置中的 source，任一字段不匹配就不展示下载。部署此信任配置的官网提交可以晚于签名包构建提交。更换版本或公开目录时同步审核并部署信任文件。官网限制允许的下载域名和路径，版本元数据通过 HTTPS 提供。放行时重新下载、比对摘要、校验签名和来源，不能把下载页显示的摘要当成签名。

5. 阿里云资产机由 Komodo 管理。部署前由运维在 /srv/wotb-downloads/windows 下准备 preview/x64 和 stable/x64，允许专用 Windows 写入账号操作这些目录。Caddy 仅只读挂载 windows 子树。将 deploy/assets/windows-release-receive.py 作为只读、由管理员持有的强制命令安装，要求 Linux 和 Python 3.11+。专用公钥仅授权 restrict 和该固定接收命令，不授交互 shell、转发或 Android/Agent 目录权限。接收程序只写固定版本制品和两类指针，不能执行任意上传命令。不要复用 Android 的受限接收密钥。仓库 Secret WINDOWS_ORIGIN_KEY 放专用私钥，变量 WINDOWS_ORIGIN_HOST、WINDOWS_ORIGIN_PORT、WINDOWS_ORIGIN_USER、WINDOWS_ORIGIN_HOST_KEY 配置目标及独立核对的 ssh-ed25519 主机公钥。仅网盘回读时不需要写入权限。接收器安装命令固定为 /usr/bin/python3 加管理员维护的 windows-release-receive.py 绝对路径。先核对主机公钥、受限账号目录归属和存储空间，再独立批准部署。

## 手动操作表

| 操作 | 用途 | 所需材料 |
| --- | --- | --- |
| `preview` | 构建并签署预览及公告 | 预览签名 |
| `preview-link` | 验证原包与拟用链接 | GitHub 来源证明 |
| `preview-stage` | 匿名回读清华文件，或暂存并回读阿里云文件 | 原制品，仅阿里云暂存需写入密钥 |
| `preview-promote` | 验收后切换预览指针 | 原制品、写入密钥、验收证据 |
| `preview-withdraw` | 仅撤回预览 | 写入密钥 |
| `sign` | 构建并签署可信正式包 | 正式签名 |
| `stage` | 暂存正式包并回读 | 原制品、写入密钥 |
| `promote` | 切换正式更新和下载指针 | 原制品、写入密钥、验收证据 |
| `withdraw` | 仅撤回正式版 | 写入密钥 |

## 预览发行

官网统一入口为 /download/windows。阿里云 https://assets.wotbtools.com/windows/preview/x64/download.json 是版本和摘要来源。构建、公开上传、元数据放行分别需要授权。每次手动 dispatch 只执行选定动作。合并代码不会自动签名或发布。

官网下载页校验发布指针与官网信任配置后提供安装包直链。清华云盘分发的 Preview 使用已放行的目录和文件名生成单文件链接，公开目录同时出现在「历史版本／网盘备用下载」。用户点击直链后可留在原页查阅备用入口或核对文件摘要。若发布指针撤回、记录失配或查询失败，两处入口都收起。通过阿里云分发的 Preview 和 Stable 使用各自的安装包链接。

1. 执行 preview，指定已审核 main 的精确 SHA 和版本。默认 delivery=share，使用[清华云盘公开只读目录](https://cloud.tsinghua.edu.cn/d/205e5ddca10944d38a88/)。不要填写内部上传链接。工作流签署安装器，生成 NOTICE 与 release.json，通过 GitHub Actions 对最终字节生成构建来源证明。证明可能公开摘要和构建身份，安装器保存在只有仓库写入者可见的 GitHub Release 草稿。草稿以渠道和完整源码 SHA 定位，不发布该草稿。后续作业按同一 SHA 取回，核对仓库、main、工作流、来源提交、制品摘要和实际签名。无需 GPG、额外归档口令或每次重新提供私钥。
2. 获授权维护者在可信电脑用 GitHub CLI 登录后运行 `desktop/windows/release/download-preview.ps1`，提供 Source 和新的 Destination。核验通过后按授权手动上传原文件及说明。不要上传私钥、PFX 或内部链接。
3. 执行 preview-stage，指定相同源码 SHA、版本和下载配置。网盘方式按准确文件名匿名回读并检查最终字节，拒绝 HTML 和跨站重定向。delivery=aliyun 时上传不可变安装器并检查 Range、缓存和完整字节。切换承载时可用 preview-link 检查新地址格式与原包，再执行 stage 和 promote，无需重建。其他网盘须先适配回读规则。
4. 验收后执行 preview-promote。acceptance 输入公开 JSON，包含 source、version、sha256、url 和 cleanInstall、firstLaunch、upgrade、dataRetention、uninstall、publicReadback 的 HTTPS 证据链接。不得填写内部敏感信息。操作人核对实际证据，脚本复核下载、签名、官网配置并切换指针。失败则尝试关闭并须核对结果。preview-withdraw 单独撤回预览。链接变更后重新回读并验收，无需重建客户端。

仅对[0.9.0 首发记录](windows-preview-0.9.0-acceptance.md)列明的原包和公开目录，审核通过后，upgrade 与 dataRetention 可链接到各自的首版不适用说明。3D 渲染暂缓另记。后续版本仍需实际跨版本验收。

### 0.9.1 覆盖升级与客户端版本比较

[0.9.1 实机验收及匿名回读](windows-preview-0.9.1-acceptance.md)。

[跟踪 0.9.1 Preview 发布及验收](https://github.com/A158Coke/WotbTools/issues/1193)。Windows 构建检查 Vite 页面引用的比较 Worker、引擎 ZIP 的上游 SHA-256、锁定的 Pyodide 运行时和许可证。electron-builder 完成后，在 `resources/app/ui` 对这些文件重新核对 SHA-256，通过后才导出发布制品。

- 先对照 0.9.0 首发记录核验原安装器的来源、签名和摘要。在同一 Windows 用户下记录安装路径、有效 WG 身份与区服、主题、语言、回放偏好和已有持久业务样本。完全退出后备份 `%APPDATA%\WoTBTools`，保留原安装器。
- 用本版已暂存回读的签名包手动覆盖，沿用安装位置，确认只有一个卸载项。核对新版和来源回执，以及原设置和业务数据。保持原登录状态，完全退出重启后验证相同 WG 身份、会话续期和受保护访问。导入一份回放，确认 2D 播放推进；另用隔离 Windows 用户完成新装、首启和卸载。候选包的 CI 安装测试与这些结果分别记录。
- 用最终签名 EXE 验证版本比较摘要、有详情的一辆车及一张图。使用本机或预发静态数据另跑一次打包代码，旧比较路由返回 410。记录应用请求，核对 Worker、Pyodide、WASM 和引擎从包内加载，静态输入来自资产源，应用没有请求 `/compare/v1/*`。3D 实际渲染结果单列。
- 签名包通过暂存回读和核心实机验收后，用其原始源码、摘要和大小回填官网信任，再执行 `preview-promote`。匿名回读官网下载与指针，检查旧版应用的「检查更新」能引导到新安装器。公告注明 0.9.0 需要手动覆盖，旧接口退役后旧版动态比较将不可用。旧接口退役按 [#1192](https://github.com/A158Coke/WotbTools/pull/1192) 的顺序执行。

## 换签演练

在装有自签预览的干净测试账户中记录安装位置、配置及本地数据，保留原包并备份。退出应用后手动运行更高版本的可信签名安装器。核对只有一个卸载项、路径未变、数据可读、登录可恢复或重新核验、启动和后续正式更新正常。再验证安装中断后的原包修复。记录两次安装的版本、签名、摘要与结果，作为 previewMigration 证据。不得将预览包直接提升为 stable。

切换官网信任配置到 stable 后，预览客户端只校验官网授权的新版通知并引导手动安装，不接收新安装密钥。切换期间如果官网配置和指针暂未就绪，下载保持关闭。正式开放后撤回预览指针。可信签名申请继续由 [#1177](https://github.com/A158Coke/WotbTools/issues/1177) 跟踪。

## 正式发行

稳定目录为 https://assets.wotbtools.com/windows/stable/x64/。正式签名资源或验收缺失时保持关闭。分发使用相同的受限接收流程。

1. sign 从精确 main SHA 构建，签主程序和安装器，验证最终签名及时间戳后生成记录，附 GitHub 来源证明并存入草稿。正式签名策略和服务审批要求另行遵守。
2. stage 按完整源码 SHA 取回同一批字节，写入不可变路径并公开回读。知道 URL 的人可能取得文件，执行前须批准。核对容量、区域可达性、Content-Type、Range、缓存、哈希与签名。
3. promote 的 acceptance 包含 source、version、sha256、previous，以及 cleanInstall、firstLaunch、upgrade、interruptedDownload、damaged、wrongSigner、downgrade、interruptedInstallRecovery、dataRetention、previewMigration、uninstall、originCapacity、publicReadback 各项 HTTPS 证据。先切 latest.yml，再切 download.json，分别原子替换并读回。多对象之间没有全局原子性。
4. withdraw 关闭推荐。故障时重试并核对实际公网指针。保留所有仍受支持版本的不可变恢复包。已安装用户通过更高版本修复。

生产签名、部署和公开发布均未执行。环境配置、实际证书、写入权限及最终制品须独立核验。
