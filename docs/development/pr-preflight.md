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

## Business API 后端预检

日常修改先在 Java 模块运行相关测试。命中 `business_api` 时，`quick` 只做适用的快检，Maven 显示 `profile_quick`。干净提交的 `prepush` 自动加入完整后端验证。也可以用 `--owner business_api` 追加范围，已命中的其他 owner 仍会保留。计划和快检都不启动 Maven 或容器。

```sh
node scripts/pr-preflight.mjs plan --mode prepush --base origin/main --owner business_api
node scripts/pr-preflight.mjs prepush --base origin/main --owner business_api --json
# 仅针对当前干净提交验收后端工具链，差异为空，仍执行通用检查及 HTTP 契约
node scripts/pr-preflight.mjs prepush --base HEAD --owner business_api --json
```

使用 Linux 或 WSL2，在同一个环境准备 Node 24、固定版 pnpm、前端依赖、Bash、Python 3、JDK 25、Maven 3.9.x 和 Testcontainers 可访问的 Docker。Windows 原生 Maven 启动器未经验证。首次下载依赖和镜像需要网络。容器测试自行启动临时 PostgreSQL。若使用非默认 Docker 套接字，检查 `DOCKER_HOST` 与容器内可挂载的 `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE`。只安装 Docker CLI 无法证明集成测试已运行。

CI 和本地共用 [Business API 命令清单](../../scripts/ci/business-api.json)。预检在隔离提交的 `java/` 先执行 `mvn --version`，核对 Maven 实际使用的 JDK，再执行以下命令，限时 30 分钟。

```sh
mvn --batch-mode --no-transfer-progress -s settings-ci.xml -Dmaven.repo.local=.m2repo -pl wotb-web -am verify
```

- 验证 parent、core、web，包括现有 Enforcer、Invoker 负例、Surefire、ArchUnit、Modulith 和 SpotBugs。依赖分析告警及 SpotBugs 阈值遵从 POM。先运行 Maven，再安装和构建前端，避免混入旧 dist。提交中只使用已跟踪的共享夹具，忽略本地样本和构建产物。
- 每次从空缓存开始。可选设置 `WOTB_PREFLIGHT_MAVEN_CACHE` 指向可信 Maven 仓库目录，预检只复制依赖到副本的 `java/.m2repo`，不会写回。不要指向整个用户主目录或工作区。
- `maven_override` 表示启动参数可能改变验证范围。排查摘要指出的环境变量、`.mvn/maven.config`、`.mvn/jvm.config` 或 Maven 启动文件。可用干净的终端重试。常见内存、代理及证书设置可以保留。不要把密钥放在命令行或会回显的 JVM 参数中。
- 在 `maven-verify` 查看 `rawExitCode` 与 `maven`，在报告目录查看 `maven-version.log`、`maven-verify.log` 和 `surefire.json`。进程非零或报告含失败、错误时检查原始日志。预检要求 parent 的 `target/invoker-reports/BUILD-lombok-ban.xml` 记录 Lombok 负例成功，core 和 web 各自的 `target/spotbugsXml.xml` 可解析为 SpotBugs 报告。即使 Maven 返回 0，缺失或损坏的报告、容器或回放夹具不足、无法确认的跳过也会让本地计划不完整。按具体原因修复环境或补回夹具后重新运行。
- `httpContract` 引用实际负责的四项检查。仅后端命中时运行 lint、生成物对比、共享夹具和 runtime 契约测试。前端也命中时使用同一组前三项及完整 `pnpm test` 中的 runtime 结果。依赖安装失败或缺少运行证据时保留缺口。Maven 和 HTTP 独立报告。

## 覆盖与结果

owner 由同一份路径表逐项匹配（dot、任一命中），不支持的新语法会报错。全局 prepush 验证本地计划文件政策、历史卫生及自测、Zero-Debt 自测与 head/合并双树、重复扫描自测及 fork-point 报告。重复候选供人工审查。合并冲突仍保留 head 诊断。临时合并提交只存在于一次性副本。

前端 CI 和本地读取同一 [命令清单](../../scripts/ci/preflight/frontend.json)。prepush 串行执行 builder、契约、类型与样式、单测、构建、产物检查及全部矩阵、fast、medium 浏览器项。生成差异保留补丁并恢复副本，构建失败阻断产物检查。浏览器使用真实夹具，可独立于构建运行。CI 继续并行、每次下载上游、构建 Docker 和验证镜像。Business API 的镜像与启动就绪检查，以及 AI Service、Android、部署和 OpenTofu 等未接入的 owner 仍需远端执行。纯 Business API 的本地必跑项通过后返回 0，镜像和启动就绪检查单列为远端待验。若还命中未接入的 owner，例如同时命中 AI Service，即使 `localProfileStatus=passed`，运行仍返回 2。仅命中 Android 的 quick 没有本地必跑项，状态为 `no_local_checks`，同样返回 2。只打印计划时不受此限制。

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

运行 `node --test scripts/ci/preflight/tests/*.test.mjs` 检查真实 workflow、分流、Git 隔离、冲突、超时和中断。前端 CI 安装依赖后也会执行这组测试。部署 CI 另跑不依赖真实 JDK 或容器的后端故障夹具。

在干净提交上运行 `node scripts/ci/preflight/tests/evidence.mjs` 可单独复核真实生成器、Stylelint 和 Chrome 正反例。它在临时副本制造生成差异、硬编码和页面溢出，并检查空场景返回失败。diagnostic 只运行指定场景，不计入完整分片通过。
