# WoTBTools Windows x64 集成预览

此包供维护者在 Windows 11 x64 测试。解压全部文件，从 `Start-WoTBTools.cmd` 进入。它使用 Electron 45.5.0、正式 Web 认证代码和内置 WASM，启动时为每次运行创建独立本机配置。完整制品身份见 `build.json`，下载校验见同目录的 `SHA256SUMS.txt`。

- 当前验证范围为构建和打包完整性。旧研究包已验证公共回放解析、WASM、WebGL 和应用协议路由。此包的正常启动、真实登录和生产 3D 端到端仍待验证。
- 本地应用协议的登录回跳和生产资产跨源授权有待接通。请使用公开样本检验本地功能，保留网站作为已知可用的登录和在线回放入口。
- 这是未签名的便携测试包。公开发行需要可信签名和干净 Windows 的安全策略验收。关闭程序后可删除解压目录。测试配置位于 `%LOCALAPPDATA%\WoTBTools\WindowsIntegrationPreview\profiles`，可按需保留。
- 上一批实测使用同一宿主基线与固定回环前端。两轮 Electron 均为前台 30 分钟，末五分钟整进程树私有提交中位数分别为 2113.8 和 2149.7 MiB，rAF p95 均为 8.4 ms。Chrome 两轮分别为 2350.0 和 2341.1 MiB，rAF p95 同为 8.4 ms。该证据只覆盖研究制品与工作负载。Edge 主基线缺逐循环动态画布证据，预览版暂无性能承诺。[实验记录](https://github.com/A158Coke/WotbTools/pull/1151#issuecomment-7374571424)
