# Tauri / WebView2 研究宿主

本工具以同一份 Vite 产物验证 Windows WebView2 的兼容性，并让 #728 驱动器连接单个窗口采样。使用 Windows x64、已安装的 Evergreen WebView2 Runtime、Rust MSVC 工具链（至少 1.92）、Visual Studio C++ x64 Build Tools 和 Windows SDK。[Tauri 的 Windows 环境要求](https://v2.tauri.app/start/prerequisites/)

先按 #728 实验清单构建包含已核验 WASM 的 `frontend/dist`。从本目录在 x64 开发者终端运行以下命令。Cargo 会将该目录中的前端资源嵌入 EXE。重新构建前端后需重新构建宿主，并记录新 EXE 的摘要。

若受测构建位于其它 worktree，先将其相对于本目录的 `dist` 路径赋给 `$dist`，然后用 `$env:TAURI_CONFIG = @{ build = @{ frontendDist = $dist } } | ConvertTo-Json -Compress` 指定嵌入目录。Tauri 会将带 Windows 盘符的路径解析为 URL，宿主启动时会拒绝这类配置。四组使用同一轮登记的前端、Worker 与 WASM。

```powershell
cargo build --locked --release
Get-FileHash target/release/wotb-tauri-probe.exe -Algorithm SHA256
.\target\release\wotb-tauri-probe.exe
```

默认窗口打开 `https://tauri.localhost/`，使用本机临时配置目录。此模式用于检查随包路由、Worker、WASM、WebGL2 和浏览器文件输入。CSP 允许同源脚本、Worker 及固定业务/资产来源，远程请求仍受 CORS 限制。窗口仅允许当前首选 origin 的导航，拒绝弹窗和原生权限请求。宿主没有注册应用命令或插件，Tauri capability 的权限列表为空。[Tauri 窗口 API](https://docs.rs/tauri/2.13.0/tauri/webview/struct.WebviewWindowBuilder.html) [Tauri 权限模型](https://v2.tauri.app/security/capabilities/)

## #728 采集

- `wotb-tauri-probe.exe --bench` 加载同一个随包前端，并开启本地 CDP。驱动器的 `ORIGIN` 设为 `https://tauri.localhost`。
- `wotb-tauri-probe.exe --bench-loopback` 连接固定的 `http://127.0.0.1:5190/`。须先成功启动本轮 #728 的 `scratch/dev-server.mjs --preview`，并给驱动器登记其实际入口摘要。该模式只测共用本地预览服务的渲染负载。随包 CSP、正式资产域和 OAuth 需用随包 origin 单独验收。

两个采集模式都使用系统临时目录下新建的独占 WebView2 profile，以随机端口监听回环。窗口启动时终端会输出 `rootPid=...` 和 `profile=...`。在另一终端把本轮打印的目录、PID 分别赋给 `$probeProfile` 和 `$probePid`，之后从 #728 的 `scratch` 工作目录运行。按实验清单设置 `BENCH_ENTRY_SHA256`、`BENCH_ASSET_ROOT`、制品和配对身份字段。

```powershell
$portFile = (Get-ChildItem -LiteralPath $probeProfile -Filter DevToolsActivePort -File -Recurse).FullName
$env:ORIGIN = 'https://tauri.localhost'
node run.mjs follow-mid 1 --runtime=tauri "--cdp-port-file=$portFile" "--root-pid=$probePid" --run-id=tauri-first --repetition=1
```

退出窗口后宿主清理本次 profile。异常强杀可能留下终端中打印的临时目录。每次采集均需启动新宿主，记录实际 WebView2 版本、EXE 摘要、运行模式与参数。该 EXE 是研究工具。
