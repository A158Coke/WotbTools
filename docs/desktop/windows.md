# Windows x64 发行与验收

正式宿主、测试、安装器和更新器由 `desktop/windows/` 维护。版本只改该目录的 package.json 并同步 npm lock。首发 1.0.0，Electron 45.6.1，electron-builder 26.18.1，electron-updater 6.8.12。研究目录只负责实验和历史预览。保留系统浏览器登录、回环回跳和包内 UI。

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

稳定 appId 为 com.wotbtools.desktop。NSIS 按用户安装到 LocalAppData 下的 Programs，应用数据固定在 %APPDATA%\WoTBTools。预览凭据不会迁移。正常卸载保留该目录。需要彻底清理时先登出并退出，备份后仅删除该目录。删除本地文件不会注销浏览器会话。

用户从应用菜单检查更新，确认后下载全量安装器，再次确认才退出安装。普通退出不安装。启动成功回执要求包内 Vue 已挂载、登录和打印桥已就绪。升级前先从不可变归档取回当前版本，验签后保留在用户数据下的 Recovery。交接记录保留原版本和目标。下载或校验失败时继续使用当前安装。安装中断或新版不能启动时，退出应用，备份数据，核对 Recovery 中原版本签名与摘要后重新安装该版本。若无法覆盖，先正常卸载再装恢复包。恢复仅限升级前版本，在线更新始终拒绝降级。不可恢复时发布更高版本修复包。首发前实测数据兼容性。

## 签名和信任

按 [#1177](https://github.com/A158Coke/WotbTools/issues/1177) 隔离三种制品。不能通过替换元数据把预览包变成正式包。

| 制品 | 安装身份与数据 | 信任与分发 |
| --- | --- | --- |
| candidate | com.wotbtools.desktop.candidate，WoTBTools Desktop Candidate | 普通 PR 的未签名测试包，仅供 CI 验证，无应用内更新 |
| preview | com.wotbtools.desktop.preview，WoTBTools Desktop Preview | 受保护的 preview 操作，独立项目自签，仅归档在 preview/<源码 SHA>，手动分发，不读写 stable 指针 |
| stable | com.wotbtools.desktop，WoTBTools | 仅接受 Windows 原生验证有效、非自签、有时间戳、完整主体和证书指纹均匹配的签名。未配置时关闭 |

预览签名环境 windows-preview-signing 使用独立 runner、归档目录和项目证书。预期主体为 `CN=WotBTools, OU=WotBTools, O=WotBTools`。签名机须由管理员预先核验其隔离信任配置。工作流不修改证书库。交付预览时必须附上 NOTICE 和 release.json，明确来源、文件摘要、指纹及 Windows 可能拦截。不得要求用户关闭 SmartScreen 或安装自签根。正式版可用后手动安装，重新登录，不自动迁移预览凭据。

正式代码签名使用 electron-builder 调用 Windows SDK 10.0.26100.0 SignTool、证书库/CSP、SHA-256 和 RFC 3161 时间戳。环境变量 WINDOWS_PUBLISHER 为实际完整证书主体，WINDOWS_CERT_SHA256 为独立核对过的 DER 小写指纹，WINDOWS_CERT_SHA1 仅用于选择证书。预览身份不能满足正式验签。未指定任何公信服务商。SignPath 申请和审批由 #1177 跟踪，尚未接入其远程签名服务。若未来签名服务不提供本地证书库/CSP，须先适配并验证其签名调用。

发行记录签名和 Windows 二进制签名分开。前者用受保护环境的 RSA 密钥，配置 WINDOWS_RECORD_CERT_SHA1 和 WINDOWS_RECORD_CERT_SHA256。最终签名安装器的版本、架构、来源、发布者和摘要都在签名记录中。客户端对新下载和缓存文件均核对记录签名、实际文件、Windows 信任链与时间戳，安装前再验。缺失配置、证书不匹配或验证不可用时拒绝更新。轮换需受控过渡版本或独立核验后手动重装。

官网独立部署 frontend/public/windows-trust.json。默认关闭。审核后填入 enabled=true、正式发布者 publisher、代码签名证书 pin 和发行记录公钥 DER SPKI 的 Base64 字段 spki。不得从下载源自动采信。官网仅在配置和签名记录一致时显示正式下载。

## 阿里云与权限

复用 assets.wotbtools.com。资产机预建 /srv/wotb-downloads/windows/stable/x64，只将 windows 子树只读挂给 Caddy。专用发布身份仅能写 stable/x64，不得写 Android 或 Agent 数据。受保护分发机通过专用文件系统挂载访问该目录，须支持同目录原子 rename、排他创建和读回。配置单写者，预检空间、权限、跨区吞吐、CORS 和 Range。现有 APK 上传权限不能代替该配置。未部署时官网保持关闭。

仅允许受保护 main 手工运行 windows-release.yml。仓库管理员须为 windows-signing、windows-stage、windows-promote、windows-withdraw 配置分支限制和独立审批。两个专用 runner 组仅允许该受保护工作流，不接收 PR 负载。签名机可写私有归档但无公网发布权限，分发机只读归档且无签名私钥。环境变量 WINDOWS_ARCHIVE_ROOT 指向私有归档，WINDOWS_CERT_SHA256 为审核后的指纹。签名机另配 WINDOWS_CERT_SHA1，分发机另配 WINDOWS_ORIGIN_ROOT，精确指向上述 x64 目录。未配置时不得发行。

1. sign 仅接受已审核且 CI 通过的精确 main SHA 和版本。核对锁、WASM、宿主和前端身份。保留私有归档中的签名安装器和 release.json。禁止同版本重新签名覆盖。
2. stage 将同一批字节写入不可变路径，验证真实 HTTPS 回读、签名、大小、摘要、缓存和分段请求。此时不切换推荐。知道完整 URL 的人可以访问暂存制品，执行前须有对应授权。
3. 在干净 Windows 上验证最终包，首发用相同安装身份的受控较低测试版本验证升级。私有归档的 SHA 目录写入 acceptance.json，含 source、version、sha256、previous，以及 cleanInstall、firstLaunch、upgrade、interruptedDownload、damaged、wrongSigner、downgrade、interruptedInstallRecovery、dataRetention、uninstall、originCapacity、publicReadback 各项 HTTPS 证据链接。审批人须查阅实际证据，脚本只检查关联和必填字段。
4. promote 重新验证同一制品和官网信任配置，先替换 latest.yml，再开放 download.json。两者使用同一签名记录，分别原子替换并读回。上线后实查 /download/windows 和客户端升级。缓存与多个请求之间没有全局原子性。
5. withdraw 关闭两项推荐并回读。若中途失败，立即重试并核对两条公网路径。保留不可变制品、最高版本记录和事故证据。撤回不删除已安装应用。保留所有仍受支持版本的恢复包。

未执行生产签名、部署或公开发布。生产证书、受保护环境、挂载、容量和最终签名制品均待核实。
