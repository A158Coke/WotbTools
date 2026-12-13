# Windows 0.9.1 Preview 验收

2026-12-06（香港时间）。测试使用同一份 Windows x64 签名安装器和 Windows 11 x64（10.0.26200）。对应 [#1193](https://github.com/A158Coke/WotbTools/issues/1193) 和 [#1194](https://github.com/A158Coke/WotbTools/pull/1194)。

| 项目 | 核对值 |
| --- | --- |
| 文件 | `WoTBTools-preview-0.9.1-x64-Setup.exe`，154873200 字节 |
| 源码 | `9253696071fc8bdbdb80e096dea99526b499396c` |
| SHA-256 | `efcdfdf112b9554fd13f29fe42a1b4f5b538030776b135ce0f169a7726902234` |
| 发布者 | `CN=WotBTools, OU=WotBTools, O=WotBTools` |
| 证书 SHA-256 | `108e9ccc8db87fbb159b01460729b72ee67387a1ddec6710f6fe0edd77c9287c`，沿用 0.9.0 |
| 使用的分发目录 | [清华云盘公开只读目录](https://cloud.tsinghua.edu.cn/d/205e5ddca10944d38a88/) |

## cleanInstall

在独立 Windows 标准用户下使用同一份安装器。安装前无应用登记、程序目录和用户数据；安装后仅显示一项 WoTBTools 0.9.1 登记，签名程序可正常启动。

## firstLaunch

新装用户和覆盖升级用户的首启回执均为 0.9.1、上表源码、x64、Electron 45.6.1。覆盖安装后进入回放工作台，第二次完全退出后重新启动同样成功。

## upgrade

起点为公开 0.9.0 Preview（源码 `8c1b3259a1de6986cbe3b70fe67408f1d6327224`，原安装器 SHA-256 `93f281cded2bd858b9f2394d5688d869b52924777d823eb982ed72c27cf78a23`）。完全退出并备份后，在同一 Windows 用户下原位覆盖安装，无预先卸载或清理配置。安装器退出码 0，沿用安装路径和唯一卸载登记，程序版本为 0.9.1。

## dataRetention

完全退出 0.9.0 前保存春季主题和英文作为样本。覆盖时这两项偏好和加密会话文件与备份一致；0.9.1 首启及二次冷启动均恢复原 WG 亚洲区身份，个人资料仍为已验证。两次冷启动中加密会话文件分别轮换，全程无需重新登录。春季主题和英文在重启后仍生效。

## uninstall

独立标准用户卸载退出码 0，安装程序和卸载登记已移除，启动回执仍保留在用户目录，随后回收临时测试账户。

## publicReadback

签名工作流已验证构建来源、原发布证书和时间戳。受保护的匿名暂存回读再次核对公开安装器全长、SHA-256、签名与来源；`NOTICE-0.9.1.txt` 匿名回读与签名草稿中的说明字节一致。旧版与新版使用不同的安装器文件名，旧版说明保留。[签名构建](https://github.com/A158Coke/WotbTools/actions/runs/47548069812) · [preview-stage 回读](https://github.com/A158Coke/WotbTools/actions/runs/47550676681)

## replay

签名客户端打开内置的公开 Ghost Factory 示例，解析后显示 2D 地图及两队车辆。点击播放后时间轴从 00:00 推进到 00:06，总长 04:27。

## versionComparison

签名客户端使用在线静态资产比较 `11.21.0_1 → 11.22.0`，显示新增车辆 3 辆、车辆变更 20 辆、装甲变更 5 辆、地图变更 36 张。逐车明细中 Concept 1B 的 AP 平均穿深为 258 → 248 mm，装填时间为 16.2 → 17.1 s。Rockfield 逐图明细显示场景物件 1416 → 1415，以及可破坏物变更明细。

另以正式安装目录的同一套包内宿主、Worker、Pyodide 和 WASM 在隔离测试进程运行对照。测试旧计算路由固定返回 410，客户端完成摘要、逐车与逐图计算，未请求该路由。

## 放行

0.9.0 用户从应用菜单检查更新后，需打开官网下载并手动覆盖安装。3D 实际渲染另行验收，旧比较接口的切换顺序仍按 [#1192](https://github.com/A158Coke/WotbTools/pull/1192) 执行。
