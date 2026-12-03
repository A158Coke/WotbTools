# Windows 在线预览验收与发行草案

在线包默认以受限 Electron 窗口打开 `https://wotbtools.com/?view=replay`，沿用官网 API、Web 客户端与资产来源。官网和包内离线页使用独立 Electron session。离线页仅使用随包文件，官网不可用时可回到本地回放。两条入口都保留 Electron 沙箱、Node 隔离、TLS 校验和 webSecurity。

官网窗口校验主帧、子帧和重定向目标。主帧允许官网及第一方 Keycloak 的指定登录路径。Keycloak Cookie 探针与 silent SSO 路径可在子帧完成。官网文档附加 CSP，服务端原有 CSP 一并生效。两个内联脚本分别使用固定摘要，首页引导脚本变化需要重跑验收。任意弹窗被拒绝。第三方公开链接只通过用户选择的原生菜单打开，并限于 `hosted-policy.cjs` 中的 HTTPS 来源。

现有 Web 客户端使用网站回跳和 S256。QQ 和 Wargaming 页面属于外部提供方。系统浏览器中的会话与 Electron 独立，桌面壳没有接管这两条回跳。玩家如需使用这两种登录方式，可从应用菜单打开官网并在系统浏览器完成整段会话。


## Windows 手工功能验收

维护者使用 Electron 45.6.1 x64 便携预览在普通 Windows 窗口从应用内登录生产 Keycloak。回跳后，应用的个人中心显示已登录。另一次功能检查在该预览的 3D 回放中打开了完整地图场景并绘制车辆。原始证据保留在本机。

受测 ZIP 的 SHA-256 为 `97741b2da1f9be7c430dead515ab3382c3d704c640be93a4badd786389fe60d9`。该包的宿主和打包源来自本地候选 `f87195345d2512b431da53d521d70489bb105830`，其内置离线前端构建来自 `ba85801cc4b14d7e12ed1f5470fdce0b4eabf8cb`。官网界面由服务端独立更新。未来从本 PR 重建的离线前端需要独立验收。

公开发布前仍需验收系统浏览器的桌面回跳、QQ/Wargaming 登录专项、签名及下载渠道。此记录没有性能对照结论。

## 正式桌面登录

- 复用 #1145 的系统浏览器 OAuth 方案，在测试环境新增专用公开客户端。使用授权码与 PKCE S256、精确回跳与登出 URI，保留服务端现有 Web 和 Android 客户端契约。桌面端拥有交易状态、超时和取消。首次上线前用授权测试账号覆盖 QQ 与 Wargaming，测试 refresh 轮换、重复和过期回跳、登出、失效会话与断网。原生 OAuth 的外部浏览器要求见 [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252)。
- 如果成品仍由 HTTPS 网站界面承载，需为桌面授权结果明确服务端会话建立方式。授权码只由对应客户端处理，refresh token 留在桌面认证组件的受保护存储中。页面经约束的认证适配器访问现有 API。服务端不信任通过普通网址传入的登录状态。
- 若改为本地打包界面承载在线能力，资产和 API 需各自确认精确授权边界。适用时增加项目控制的明确桌面来源，或逐接口使用项目认可的受控传输。测试认证与公共资产各自的请求方法、CORS、重定向、资源内容和正确租户。
- 测试环境先行。功能开关失败时撤回 Windows 下载指针，关闭新增客户端入口，不改 Web/Android 客户端。旧包保留人工可取回的精确版本和校验和。

## 产物和签名

```powershell
.\package-preview.ps1 -Hosted -ElectronArchive $electronZip -RcEditPath $rceditExe `
    -FrontendDist $dist -FrontendSource $frontendSha -Destination $newOutput
```

便携包含 `WoTBTools.exe`，并带原 Vite 构建验证和 WASM 清单。脚本固定 Electron 45.6.1 上游 ZIP 的 SHA-256，并核验 rcedit。包和校验和由本地命令生成。 [Electron 上游发布](https://github.com/electron/electron/releases/tag/v45.6.1)

`windows-preview-artifact.draft.yml` 是未启用的人工触发草案，仅暂存 ZIP 与 SHA-256，工作流权限为读取仓库内容。Windows 独立首发仍需确认签名主体、批准的签名服务及下载渠道。签名并加时间戳后重新计算制品校验和，从实际分发路径下载，检查 Authenticode、发布者、SmartScreen、普通窗口首启、退出、重启与目录权限。若对外提供安装器，则还要验证卸载、升级、中断恢复及用户数据清理规则。内部便携版本可按不同目录手动回退，公开更新政策由维护者确定。 [微软 SmartScreen 说明](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)
