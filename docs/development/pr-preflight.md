# PR 本地预检

先确认目标分支并自行更新本地 base。以下示例从仓库根目录运行。也可以从任意目录用入口的绝对路径，或在 frontend 运行 `pnpm pr-preflight …`。

```sh
node scripts/pr-preflight.mjs plan --mode quick --base origin/main
node scripts/pr-preflight.mjs quick --base origin/main --tests frontend/src/utils/tierFormat.test.js
node scripts/pr-preflight.mjs quick --base origin/main --check armor-mobile
node scripts/pr-preflight.mjs plan --mode prepush --base origin/main
node scripts/pr-preflight.mjs prepush --base origin/main --json
```

## 人和 Agent 的操作顺序

1. 开始修改前看 plan。它只读本地输入，不安装、不测试、不写报告。默认按唯一 merge-base 估算 PR 文件，重命名展开为删除和新增。手动 dispatch 对照用 `--event workflow_dispatch` 的 base 到 head 两点差异。本地无法确认远端 base 新鲜度、PR files API 或 GitHub 候选树。
2. 开发中和提交前跑 quick。它复制 index 仍跟踪的最终磁盘内容和未忽略新文件。前端运行样式、类型、基线、只读契约和定向 Vitest。可重复提供仓库相对测试路径。相关测试依赖静态导入分析，空选择需补测。触摸布局追加 armor-mobile 三片。普通文档仍有全局提交检查，quick 可能没有可执行项。
3. 形成干净提交后显式跑 prepush。完整历史、单一合并基点、正常 checkout 必需。明确处理 dirty、缺依赖、未运行项。base、head、工作区、配置或 lock 改变后重跑。不要引用旧报告代替新输入。
4. 推送后核对当前 PR head、对应 run 和 **CI / Required Gate**，继续遵守审查要求。视觉、交互和真机验收单独记录。

## 本地准备

- Node 24、Git（支持 merge-tree --write-tree）、frontend/package.json 固定的 pnpm。在 frontend 预先运行 `pnpm install --frozen-lockfile`，提供 YAML、picomatch 和离线 store。隔离安装沿用 lock 与构建脚本策略。缓存缺失先补齐。Windows 使用 PATH 中可直接启动的 pnpm.exe、Git Bash、python3 和 UTF-8，推荐与 CI 一致的 Linux 环境。
- 全局和 builder 需要 Bash、Python 3、PyYAML 和现有脚本使用的 Unix 工具。Chrome/Chromium 可由 CHROME_BIN 指定。设置 WOTB_AGENT_ARTIFACT_FILE 为与 deploy/agent/source.json 匹配的本地 ZIP，仍经原脚本校验摘要和 fingerprint。缺 ZIP 时保留可独立运行的检查。
- 不需要 GitHub token。预检不 fetch 远端、不自动安装系统工具。预检信任本机 PATH、CHROME_BIN 和工具安装目录。不要继承不可信的环境或浏览器路径。迁移至共享或低信任 runner 时需单独限制可执行程序来源。仅对可信代码运行，副本隔离文件和 Git 状态，子脚本仍是本机普通进程。留出临时磁盘空间。Windows 换行、文件模式、浏览器和 Linux CI 可能不同。

### Windows 上运行部署回归

两项部署测试会从 Python 调用 Bash。原生 Python 可能选中 System32 下的 WSL 启动器，也可能把传给 Bash 的脚本转成 CRLF。可在当前 PowerShell 窗口显式选择一个已安装的 WSL 发行版，再运行上面的 plan 和 prepush。

```powershell
$env:WOTB_PREFLIGHT_WSL_DISTRO = 'Ubuntu-24.04'
```

只有 `test_frontend_builder` 和 `test_frontend_image_identity` 使用该发行版。它须能访问 Windows 临时目录，并在系统路径中提供 Bash、Git、Python 3、PyYAML 和常用 Unix 工具。plan 会探测工具版本，报告中的 `@checkout` 在执行时替换为隔离副本路径。缺工具时报告未运行。清除该变量即可恢复原生命令。其他检查仍需 Windows 本地工具，Git Bash 的 bin 目录应排在 System32 前面。

`api:check` 发现生成差异时，报告目录的 `generated.patch` 包含修改、删除和未被忽略的新增文件。预检恢复副本后继续执行，保留已安装依赖。可在对应提交上用 `git apply --check <补丁路径>` 验证补丁。

## 覆盖与结果

owner 由同一份路径表逐项匹配（dot、任一命中），不支持的新语法会报错。全局 prepush 验证本地计划文件政策、历史卫生及自测、Zero-Debt 自测与 head/合并双树、重复扫描自测及 fork-point 报告。重复候选供人工审查。合并冲突仍保留 head 诊断。临时合并提交只存在于一次性副本。

前端 CI 和本地读取同一 [命令清单](../../scripts/ci/preflight/frontend.json)。prepush 串行执行 builder、契约、类型与样式、单测、构建、产物检查及全部矩阵、fast、medium 浏览器项。生成差异保留补丁并恢复副本，构建失败阻断产物检查。浏览器使用真实夹具，可独立于构建运行。CI 继续并行、每次下载上游、构建 Docker 和验证镜像。其他 owner（包括 Java、Android、部署和 OpenTofu）仍需远端执行，HTTP 契约只跑一次。

`--json` 给出单份 schemaVersion 1 报告。运行证据在忽略的 `tmp/pr-preflight/<run>/`，含 summary.txt、report.json、独立日志和适用产物。分享前检查路径和日志。每项区分 passed、failed、not_applicable、not_run，结合 reasonCode、rawExitCode 和 remediation 阅读。localProfileStatus 只描述所选本地范围，同时查看 coverage、unsupportedOwners 和 remoteRequired。remoteValidation 始终待核实。

| 退出 | 含义 |
|---|---|
| 0 | 计划生成或本地档位完成 |
| 1 | 实际检查失败，同时可能存在缺口 |
| 2 | 输入、工具、选测或 owner 覆盖不完整 |
| 3 | 参数、配置或报告内部错误 |
| 130 | 中断 |

每项有超时，总执行上限六小时。中断或异常时查看最后一次报告，running 不能作为通过证据。新增 owner 或命令时更新路径表、实际 workflow、共享清单和契约测试，复核原命令、参数、分片、依赖和远端职责。回退时同步恢复 workflow 和脚本。

## 复核工具本身

运行 `node --test scripts/ci/preflight/tests/*.test.mjs` 检查真实 workflow、分流、Git 隔离、冲突、超时和中断。前端 CI 安装依赖后也会执行这组测试。

在干净提交上运行 `node scripts/ci/preflight/tests/evidence.mjs` 可单独复核真实生成器、Stylelint 和 Chrome 正反例。它在临时副本制造生成差异、硬编码和页面溢出，并检查空场景返回失败。diagnostic 只运行指定场景，不计入完整分片通过。
