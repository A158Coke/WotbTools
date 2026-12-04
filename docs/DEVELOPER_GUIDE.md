# Developer Guide

> 开发索引。普通任务定位相关章节；全仓接手 / onboarding / architecture-wide 任务全文阅读。维护者与 AI 都适用。

联赛回放统一使用无版本路径；Bilibili UP/视频推荐统一使用 recommendations 接口。旧 APK 内容接口适配及前端回退已移除，现代数据结构以 OpenAPI 为准；历史迁移、归档及图片 URL 保留。旧接口仅供内部测试使用；当前发布版本与最低支持门槛见 [联赛回放](features/league-broadcasts.md#停止旧-apk-支持与部署切换) 与 [推荐目录](features/bilibili-creators.md)。Android 版本与兼容性由 [Android release process](android/release-process.md) 声明。

---

## ✦ 给接手的一句话

WotbTools 是 WoT Blitz `.wotbreplay` 回放分析工具集：Java 25 + Spring Boot 4 业务与 AI 服务、Vue 3 Web/Android 客户端、上游 Rust/WASM 回放引擎、Keycloak + PostgreSQL。

动手前读当前 lifecycle Skill 与相关目录文档；本文件和专题文档按任务主题定位，跨层改动按 `.agents/playbooks/wotb-sync.md`。真实代码始终是 source of truth；与当前改动有关的文档漂移同步修正，未触及且不影响验收的无关漂移只报告。

---

## 文档地图

| 文档 | 作用 | 何时读 |
|---|---|---|
| `docs/DEVELOPER_GUIDE.md` | 开发入口、环境、结构、架构约束 | 按任务读取相关章节；全仓接手时全文 |
| `.agents/playbooks/wotb-sync.md` | 跨层改动检查单 | 增删列、改解析、导出、前端时 |
| `java/README.md` | Java/Web 运行、接口、构建 | 跑后端时 |
| `docs/README.md` | 全部专题文档索引 | 查专项设计时 |
| [WG 车辆资产候选](../deploy/assets/README.md#wg-车辆资产候选) | 固定 WGC 实包、Agent 工具与资源基线，全量构建及隔离回滚 | 导出车辆、审核差异或发布独立 dataset 时 |

产品/能力演进见 [`HISTORY.md`](../HISTORY.md)，技术/架构演进见 [`architecture/TECHNICAL_EVOLUTION.md`](architecture/TECHNICAL_EVOLUTION.md)；两者是历史，不是当前契约。

---

车辆目录共用 `TankCatalogMenu`，包含国家/系别、等级、车种与普通/金币/典藏筛选。车辆类别在原始缓存归一化时投影，URL 与清除白名单由 `tankopediaQuery` 和 `tankopediaQueryKeys` 维护。图标来源及 CN 素材处理见 [车辆目录素材](frontend/tank-catalog-assets.md)。

## 环境与工具链

- **JDK 25** 必需（parent Enforcer 限制 `[25,26)`）；Maven 3.9.0 或更新的 Maven 3 版本（Maven 4 不在支持范围内）。Maven 必须显式使用 settings 文件：在 `java/` 下为 `-s settings.xml`，仓库根为 `-s java/settings.xml`；容器构建使用 `java/settings-docker.xml`，其插件解析以 Central 优先、Aliyun 备用，备用源校验和不符直接失败。Parent POM 会拒绝重复 dependency 声明与 `org.projectlombok:lombok`（enforcer `bannedDependencies`，不引入 Lombok），并在 `mvn test` 执行 advisory dependency analysis；analysis warnings 不会令构建失败，当前未启用 `dependencyConvergence`。SpotBugs Maven Plugin 4.10.5.0 在 `verify` 分析 production classes：High 阻断、Medium/Low 报告但不阻断，分析进程/执行失败会阻断；测试 class 排除。SpotBugs 对可恢复的单 class 扫描诊断会记录后继续。Targeted/module `test` 不执行 SpotBugs，Business API 与 AI Service PR owner 使用 `verify`。Suppression 仅用于经证据确认的 false positive，限定到最小 class/member 范围并记录原因和安全 invariant。
- **Node 24**：`frontend/.nvmrc` 固定版本。前端使用 TypeScript 与 `vue-tsc`（`strict`）做独立类型检查；新 production 模块使用 TypeScript，新 SFC 使用 `lang="ts"`，存量 JavaScript 列在 `frontend/typescript.legacy.json`。
- **pnpm**：版本由 `frontend/package.json` 的 `packageManager` 钉住；Node 24 自带 corepack，执行一次 `corepack enable` 后，`frontend/` 下的 `pnpm` 自动使用该版本。本地安装依赖用 `pnpm install`，CI 与 Docker 用 `pnpm install --frozen-lockfile`；`frontend/pnpm-lock.yaml` 是唯一 lockfile。`node_modules` 使用 pnpm 默认的隔离布局，代码只能 import `package.json` 中声明的依赖。
- **依赖安装安全策略**（`frontend/pnpm-workspace.yaml`）：依赖的安装脚本默认禁止，只有 `allowBuilds` 中显式为 `true` 的包可以执行；存在未审查的安装脚本时安装失败（`strictDepBuilds`）；发布不足 24 小时的版本不会被解析（`minimumReleaseAge`，紧急安全补丁按包写入 `minimumReleaseAgeExclude` 并在 PR 中说明）。新增带安装脚本的依赖时，在同一 PR 里把它写进 `allowBuilds` 并说明理由；不得启用 `dangerouslyAllowAllBuilds`，也不得关闭 `strictDepBuilds`。
- **Python 3**：`common/python/update_tankopedia.py` 使用标准库从 BlitzKit 客户端定义同步车辆数据。
  命令行与已有导入入口保持稳定，内部由相邻 `_tankopedia_*` 模块分别拥有 protobuf、车型、物资装备、数据保留/完整性和名册投影；测试按同一职责拆分。地图研究工具也保留原入口，`inspect_map_scene.py` 的 archive/data/scene/auxiliary 职责与 `export_map_geometry_poc.py` 的 scene/buffers 职责位于各自相邻私有模块。
- **ripgrep（`rg`）**：Agent / Skill 的仓库搜索、reuse audit 与 review gate 的本地前置，必须在 `PATH` 中可调用（自检 `rg --version`）；这里只声明能力依赖，不固定具体二进制版本。搜索必须显式列出目标路径：默认根递归会跳过 `.github/`、`.agents/`、`.opencodereview/` 等隐藏目录，所以零命中不能证明「无引用」。不要用无差别的 `rg --hidden .` 替代定向搜索——它会把 `.worktrees/**` 等工作副本带进结果，产生重复证据。
- 不要使用任何公司 token、凭据或基础设施。

### 重复代码检测（jscpd）

仓库使用 frontend pnpm 工具链中的固定开发依赖 `jscpd@5.4.3`，为 Review With Docs 提供跨语言重复代码证据；它不是 CI 阈值或独立质量判定。依赖只在 `frontend/package.json` 和唯一锁文件 `frontend/pnpm-lock.yaml` 中维护，沿用 pnpm 的 `strictDepBuilds` 与 `minimumReleaseAge` 策略。

```bash
cd frontend
pnpm install
pnpm run review:duplicates                         # 当前源码基线
pnpm run review:duplicates --baseline-from-ref <fork-point-ref>    # Review 中比较候选树与PR fork-point
pnpm run test:jscpd                                # 六语言、排除和失败语义 smoke 验证
```

配置 `.jscpd.json` 扫描 Java、Kotlin、JavaScript、TypeScript、Vue 与 Python 源码，包括测试代码；使用 jscpd mild 模式，最小候选为 5 行与 50 tokens（沿用工具默认最小克隆尺寸，不是重复率门槛）。Generated/generated-sources、vendor、node_modules、target/build/dist、minified/bundle/map 文件排除；二进制及配置未列入扫描语言的资产不参与检测。报告写到 gitignored 的 `tmp/jscpd/review-with-docs.json`，含行范围、片段、类型、行/token 数及统计；Review 报告中引用仓库相对路径。

全树报告同时包含 production 与 test 文件。按路径把候选分为 production-production、test-test、mixed；测试夹具/setup 的重复单独评估，不让大量测试命中掩盖 production 候选。PR Review 使用 `--baseline-from-ref <fork-point-ref>`，通过 `isNew` 标记相对 PR fork-point 的新增候选并仅审查与 candidate 文件相关的 pair。该模式扫描完整候选树和基线树，不是增量扫描；本机首次基线对比约 8 秒。历史候选不会仅因存在而阻断。

PR 的现有 `CI / Required Gate` 无条件使用已验证的 base/head SHA 执行基线扫描，报告单独上传为 `duplicate-candidates` artifact，不覆盖本地 Review 报告。扫描、基线比较、报告缺失或报告结构无效均使门禁失败；匹配本身不自动失败。Review 必须检查新增候选，对已确认的第二 SSOT 或不合理业务复制提出阻断；合理重复应记录依据。重构清零后才能以清理后的树建立正式基线并评估自动阻断的误报。

阅读命中时确认双方真实源码、owner、领域语义、第二 SSOT/行为漂移风险与抽取成本。相似结构可能有独立含义，协议和测试也可能需要重复；jscpd 不判 Bug、不触发自动抽象、不设置全仓重复率阈值。报告缺失、CLI 错误或空扫描（`failOnEmpty`）必须作为检测失败报告，不可解释成零重复。
常用命令：

```bash
# Java 分层测试
# 以下 Maven 命令均从 java/ 执行，并使用 -s settings.xml。
# Targeted（改单个 class/function）：mvn -s settings.xml -pl wotb-core -Dtest=<TestClass> test
# Module（单模块/一个 feature）：mvn -s settings.xml -pl wotb-core test 或 mvn -s settings.xml -pl wotb-web -am test
# Full（PR Java owner authoritative validation，Agent 默认不跑）：cd java && JAVA_HOME=<jdk25> mvn -s settings.xml verify
# JAVA_HOME 指向 JDK 25 安装目录（主工程 JDK 25；只有 keycloak provider 子工程用 JDK 21）。
# 注意：wotb-ai 的真实外部 AI probe 标记为 ai-live，默认被 Surefire 排除；不要仅因环境存在 AI_API_KEY 就解除排除。

# 前端分层测试
# Targeted：cd frontend && pnpm exec vitest run <related-test-files>
# Type check：cd frontend && pnpm run typecheck
# Browser geometry gate（Playback 布局/形态）：cd frontend && pnpm run test:browser-layout
# 机动读数交互（滑轨几何、Alt、鼠标/触屏、大屏）：cd frontend && pnpm run test:browser-mobility-readings
# Browser interaction gate（Playback / Replay Workspace 交互）：cd frontend && pnpm run test:browser-interaction
# 反馈流程浏览器门禁：cd frontend && pnpm run test:browser-feedback
# 代表页面浮层/遮挡/触控可达矩阵：cd frontend && pnpm run test:browser-interaction --occlusion
# Build（仅当改动涉及 build 范围）：cd frontend && pnpm run build
# Local Frontend → Production Backend / Keycloak（开发代理，谨慎使用真实数据）
# cd frontend && pnpm run dev:production-remote
# 说明与验收边界见 docs/frontend/local-production-dev.md；普通 pnpm run dev 仍代理 localhost:8087。

# Keycloak realm 集成验证（独立 disposable PostgreSQL + Keycloak + local OpenTofu state）
bash deploy/test-keycloak-tofu.sh
```

后端没有“无数据库” profile。测试 Keycloak Admin 写操作时需要 `wotbtools-admin-api` 服务账号与 `KEYCLOAK_ADMIN_CLIENT_SECRET`。
本机全功能联调（Agent 引擎产物、资产服务、认证门禁、自检探针）以 [`frontend/local-testing.md`](frontend/local-testing.md) 为准；仓库不提供本地完整 Docker Compose 开发环境。上述 smoke 不访问 production COS state，也不要求 production secrets。

Wargaming ASIA/EU/NA 登录使用 Keycloak 的 `WG_APPLICATION_ID`；backend 不需要该配置。账号绑定与验证行为见 [`features/user-profile.md`](features/user-profile.md)。

真实回放 CI fixture 位于 `common/fixtures/replays/*.wotbreplay`；本地可用 gitignored `common/data/*.wotbreplay` 扩展样本。

---

## 硬性约定

- **改动即更新文档**：影响界面、导出、数据、构建或用法的改动，同一次提交更新相关文档。
- **API 纯英文**：成功 DTO 返回 raw enum 与数据；失败返回 canonical `ApiErrorResponse`（唯一错误 `id`、稳定 `errorCode`、可选 `errorMsg`、status、retryable、details、timestamp），不返回本地化 `*Label/message` 或 exception message。完整契约见 [`api/error-contract.md`](api/error-contract.md)。
- **HTTP Contract First**：FE ↔ BE 的序列化契约以 [`contracts/http/openapi.yaml`](../contracts/http/openapi.yaml) 为唯一事实源；前端 generated transport、Ajv runtime schema 与 fixture 由它生成/校验。修改 HTTP shape 时按 [`architecture/http-contracts.md`](architecture/http-contracts.md) 的顺序执行，不让 Java domain enum 或 Vue view model 直接泄漏到 wire。
- **显示名分两类出口**：前端三语 locale + Excel 导出中文标签；改列必须同步两边。
- **单一数据源**：车辆库为 `common/tankopedia-tier{1..10}.json`，地图名为 `common/map_names.json`；禁止模块内复制一份。坦克百科搜索别名 `common/tank_aliases.json` 是独立的**搜索 metadata**（开发者审校维护，允许有来源记录的客户端名称批量导入；稀疏存储、只扩搜索召回，不参与车辆身份与显示名）；按任意 `tank_id` 离线校验/查询用生成的完整名册 `common/tank_ids.json`（全 tier，只有 id ↔ 名字，不是属性来源）。两者契约见 [`architecture/tankopedia-reference-data.md`](architecture/tankopedia-reference-data.md)。
- 不引入 Lombok；record 用于不可变模型；Controller 只处理 HTTP，业务逻辑进入 service/core。
- 跨层联动必须执行 `.agents/playbooks/wotb-sync.md`。
- **UI Profile（四季主题）**：春 `spring` / 夏 `summer`（默认）/ 秋 `autumn`（深色）与冬 `winter`（浅色）共用同一套业务组件、布局、状态与 API，只换语义 token 与氛围插槽（`frontend/src/styles/tokens/color.css`）。业务组件不得按 Profile fork，禁止 `:key="uiProfile"` 触发组件重建。详见 [`docs/frontend/ui-system.md`](frontend/ui-system.md)。

---

## 仓库结构

```text
.
├── android/                    # GeckoView APK、Native bridge 与发布辅助
├── common/                     # 共享车辆/地图/资产/回放 fixture
├── contracts/                  # FE ↔ BE HTTP OpenAPI、Agent、Android bridge 契约
├── docker/                     # backend/frontend/keycloak/ai-service 镜像与 Keycloak 主题
├── deploy/                     # production compose/nginx/备份、回滚与部署脚本
├── docs/                       # 当前状态文档、专题契约与 research 证据
├── frontend/                   # Vue 3 SPA；src/replay-local 为本机解析/计算/导出
├── infra/                      # OpenTofu roots 与 Komodo 声明式资源
├── java/                       # Java Maven 根：wotb-core、wotb-ai、wotb-web
├── keycloak-*-provider/        # 自定义 Keycloak IdP / session SPI
├── map-semanticizer/           # 地图语义化独立工具
├── scripts/                    # Agent WASM、CI 与发布辅助脚本
└── .agents/                    # Agent 规则与 skills
```

`frontend/` 的主要目录：`src/app/`（视图注册、导航、路由）、`src/components/`、`src/composables/`、`src/api/`（transport 与 generated）、`src/replay-local/`（WASM 解析、批次计算、导出、2D/AI 投影）、`src/styles/`、`src/locales/`。Java 按 domain 分包；Hundred 与 Mark3 的 leaderboard、admin query、moderation service 各自留在所属 domain，submission service 持有创建/取消及 replay hash/storage 流程。入口见 [`java/README.md`](../java/README.md)。

### HTTP Contract workflow

HTTP shape 变更遵循 `OpenAPI → generated FE transport → backend mapper/serialization → runtime validation → contract tests → affected tests → PR CI`。在 `frontend/` 使用 `pnpm run api:lint`、`pnpm run api:generate`、`pnpm run api:check`、`pnpm run api:fixture`；生成文件位于 `frontend/src/api/generated/`，不可手改。Playback 数据由客户端投影并使用同一 generated schema 校验；HTTP status 依具体 endpoint 契约解释，本地 Playback unavailable 与 schema violation 必须区分。完整边界与兼容规则见 [`architecture/http-contracts.md`](architecture/http-contracts.md)。

### PR CI 与 owner 路由

`.github/workflows/ci-gate.yml` 是唯一 PR 入口：校验 PR/base/head SHA 身份，用 `dorny/paths-filter` 将变更映射到 owner，调用相应 reusable CI workflow，最后由稳定的 `CI / Required Gate` 汇总。未受影响的 owner 跳过；五个 OpenTofu root 只在各自 owner 受影响时验证。PR trigger 不设置 paths，确保 required check 始终产生。PR CI 不接触 production credentials、host、state 或 authenticated plan。

仓库 hygiene 是同一 PR gate 的无条件前置检查：`scripts/ci/check-repository-hygiene.sh` 默认拒绝超过 5 MiB 的 tracked file，并拒绝 `Python/`、`.deepseek/`、`common/assets/wasm/`、`frontend/dist/`、`frontend/dist-android/`、`dist/`、`dist-desktop/`、`target/`、`node_modules/` 等生成/运行时路径，同时拒绝 `archive/`、`old/`、`legacy-docs/`、`historical/` 历史堆放目录路径段，并拒绝 PR `base..head` 变更文件把 ephemeral 计划载体当作权威引用（结构性例外见脚本内 `is_current_plan_allowlisted()`，遗留引用在被触及的 PR 中迁移）；确属 source-of-truth 且应继续使用普通 Git 的超限文件，只能把 exact path 加到 `scripts/ci/large-file-allowlist.txt` 并在 PR 解释理由。检查同时覆盖最终 tree 和 PR `base..head` 中每个 commit tree，防止“先提交大 blob 再删除”把对象带入历史；路径遍历使用 NUL-safe Git 输出以支持合法特殊文件名。源码 LOC 检查使用 `python scripts/ci/check-source-lines.py --base <verified-base-sha> --head <verified-head-sha>`，共用 `scripts/ci/source-line-policy.json` 的生产上限 500 行、测试上限 1500 行及分类排除。检查是严格全树执行：gate 先由 base+head 构造 merge tree 并对合并结果完整 tree 判定，同时对候选 HEAD tree 单独扫描；base 自身不洁净不再阻塞，但 base/head 必须无冲突合并。无任何 grandfathering、fork-point 豁免或 allowlist 机制（历史遗留的 `source-line-allowlist.txt` 已删除），遗留超限文件在 head tree 中同样失败。分类是结构化 path 约定：已应用的 Flyway migration（`java/**/src/main/resources/db/migration/**`）按 immutable history 排除在生产预算之外，但形似路径（如 `db/migrations/`）内的维护代码不享受豁免。门禁 fail-closed：策略缺失、JSON 非法、limits 无效或 git 历史缺失都以 exit 2 终止而不是通过。规则测试使用独立 Git fixture：`python scripts/ci/test-source-lines.py`。Bash hygiene 仍负责文件大小、ignore/history 与计划引用等门禁；生产 LOC 默认上限从同一策略文件读取。开发者可运行 `bash scripts/ci/check-repository-hygiene.sh` 和 `python scripts/ci/test-source-lines.py`。main 上另有 push-only `repository-hygiene-main.yml` 对 bypass/direct push 做事后审计。

三个数据更新 workflow 在创建/更新 PR 时分别执行来源数据的真实同步与验证，再 dispatch CI 验证精确 open PR head。生产发布继续由 service owner workflow 的原生路径规则独立触发。

[`ci-owner-paths.yml`](../.github/ci-owner-paths.yml) 是 PR 路由表；生产 owner workflow 的 `on.push.paths` 与 `PRODUCTION_INPUT_PATHS` 必须逐项相同。共享输入按真实依赖 fan-out，未列出的普通文档变更只执行 PR gate。下表是维护边界索引，具体路径以 workflow 为准；完整 owner 清单与运行时不变量见 [`.github/workflows/`](../.github/workflows/) 与 [`ci-owner-paths.yml`](../.github/ci-owner-paths.yml)。

| Owner | Source / shared inputs | Runtime inputs | PR validation | OpenTofu root | Production workflow |
|---|---|---|---|---|---|
| Business API | Java web/core modules、HTTP contract、shared common data | business-api image、TX Compose、dependency readiness | Maven、HTTP contract | — | `business-api.yml` |
| AI Service（生产） | `java/wotb-ai`、shared core | GHCR image、Yecao Compose、TX ingress `/api/ai/**` 反代（不重写 path）、WireGuard readiness；前端已解除维护（`AiReviewWorkspacePane` 直接挂载，无维护门） | Maven、AI image build、Compose | — | `ai-service.yml` |
| Frontend | Vue、HTTP contract、shared assets/map/tier/replay-fixture data | frontend image、nginx、TX Compose | typecheck、unit/browser、bundle | — | `frontend.yml` |
| Keycloak | QQ/Wargaming/session providers、Keycloak image | realm runtime、TX Compose | provider/runtime、Tofu | `keycloak` | `keycloak.yml` |
| Android | Android source、native bridge、release helpers、Agent WASM pin | APK release | JVM/assemble、bridge/version | — | `android-release.yml` |
| Business PostgreSQL | root config、backup/restore | TX Compose、local state | disposable PostgreSQL、Tofu | `postgres-business` | `business-postgres.yml` |
| Keycloak PostgreSQL | root config、backup | TX Compose、local state | backup safety、Tofu | `postgres-keycloak` | `keycloak-postgres.yml` |
| Observability | Prometheus/Loki/Alloy/Grafana config | Yecao Compose、local state | config/runtime、Tofu | `grafana` | `observability.yml` |
| Caddy / TX Alloy | gateway / TX shipper config | TX Compose | config validation | — | `caddy.yml` / `alloy-tx.yml` |
| Komodo 控制平面 | Core/Mongo Compose、plan guard | Yecao Core/Mongo runtime、`/opt/komodo` local state、DNSPod | Compose 契约、Tofu validation | `komodo` | `komodo-controller.yml` |
| 新无状态 app worker | `ops/add-node`、`infra/ansible/` inventory 与 SOPS 节点信封 | Ubuntu 24.04 amd64 的 Docker、管理网、Periphery 和 Alloy | `ci-app-worker.yml` 校验输入和角色，可销毁 VM 独立验收 | [操作手册](operations/app-worker-bootstrap.md) | 运维人员通过 SSH 执行 |
| Komodo Periphery (Yecao / TX1 / TX2) | pinned release manifest、每宿主 target profile、共享 config/unit | 各宿主 `/usr/local/bin/periphery`、`/etc/komodo`、systemd unit；Yecao `/opt/periphery`、TX1 `/opt/wotb-tx/periphery`、TX2 `/opt/wotb-tx2/periphery` 暂存 | release/config/unit/target 契约、onboarding 生命周期与 lock fixture | — | `komodo-periphery.yml` |
| Komodo 声明式资源 | `infra/komodo/resources/**` 的 ResourceSync 与 Server 期望状态 | Komodo 控制面（只由人工在 UI apply，CI 不 apply） | `scripts/ci/test-komodo-resources.py`（tomllib 结构契约） | — | —（仅 deployment PR gate） |
| Deployment / Python | shared deploy policy / common Python tools、map-semanticizer 与 tools 的 stdlib unittest | shared scripts | contract smokes / unit tests | — | — |

另有 `frontend-replica.yml`、`production-worker.yml`、`asset-origin.yml`、`tx-runtime-check.yml`、`database-backup.yml`、`cleanup-images.yml`、`prod-diagnostics.yml` 与 `android-offload-probe.yml` 等独立发布、运维与诊断入口，职责以其 workflow 定义与 [`ci-owner-paths.yml`](../.github/ci-owner-paths.yml) 为准。

---

## 后端架构速览

**服务器没有 parser。** 回放解析与对解析结果的一切计算都在客户端（见下方「客户端 Replay Engine」与 [`architecture/replay-pipeline.md`](architecture/replay-pipeline.md)）；服务端只负责存储、去重键、授权、名人堂记录与 AI 编排。

```text
 wotb-core     model（Battle / PlayerResult 事实形状）/ ref（Tankopedia）/ util /
               replay/{event,evidence,facts,feature,map,processing,projection,reconstruction,timeline}（AI 复盘的客户端投影解码与分析）
       ↓
 wotb-ai       独立 ai-service（AI 复盘，消费客户端投影）
 wotb-web      single Spring Boot composition root：controller → feature service → mapper → dto
       ↓
 Vue SPA（frontend/src/replay-local：WASM 解析 + 批次计算 + 导出 + 2D 数据）
```

API 错误由 `GlobalExceptionHandler` 与 Security 的 canonical entry point/access-denied handler 汇合到同一 envelope。新后端异常使用 `ApiException(id, ApiErrorCode enum, errorMsg)`；响应携带唯一错误 `id`（写入安全日志，可用 `id=<value>` 检索到同一异常/请求），可选 `errorMsg` 为安全诊断。前端 transport 统一经 `ApiError` parser，`errorCode -> i18n` 本地展示错误并显示 `id` 诊断 ID，Retry 由 `retryable` 决定。新增码必须同步 [`api/error-contract.md`](api/error-contract.md)、后端测试与 zh/en/ru locale。

主要业务域：

- `hof` / `hundred` / `mark3`：单场名人堂、百场名人堂、Tier X 三环排行榜；提交事实由浏览器本机解析，原始回放作为证据附件，服务端只做结构校验与持久化权限控制。当前规则与删除语义见 [`features/hall-of-fame.md`](features/hall-of-fame.md)。
- `user`：个人主页、WoTB 账号绑定与「用回放验证」；契约见 [`features/user-profile.md`](features/user-profile.md)。
- `admin`：用户与名人堂治理（查看/搜索/删除/审计），不是数据编辑器；见下方 Admin 边界与 [`auth/keycloak-admin-user-search.md`](auth/keycloak-admin-user-search.md)。
- `creator`：bilibili UP/优秀作品共用五表目录，按类型隔离分类和 UID/BV 标识；统一 recommendations API、服务和事务锁；管理使用 `content-admin`。契约见 [`features/bilibili-creators.md`](features/bilibili-creators.md)。
- `tournament`：按年份/区服/季赛配置积分规则、截图排名的共享草稿、CSV 整表替换、正式榜单、修正与审计；同域 `Broadcast*` 管理五服联赛直播目录。契约见 [`features/tournament-points.md`](features/tournament-points.md) 与 [`features/league-broadcasts.md`](features/league-broadcasts.md)。
- `replay`：只剩 `/api/health` 与名人堂共用的 `ReplayCapacityLimiter`。
- 生产健康调查入口位于 `deploy/observability/production-health/`。改动规则或告警标签时同步核对 `health_contract.py` 以及 promtool 和隔离演练。部署身份由各服务的部署脚本写入并通过私有管理面暴露。改动 Yecao 发布流程或 Prometheus 挂载时，运行 `bash deploy/test-ai-deploy-isolation.sh` 验证单独发布 AI 对运行实例的影响。[值班手册](operations/observability-runbook.md#dsh-生产健康调查)
- `battledata`：匿名接收最小化 Random/Rating 战斗观察，站点管理员可只读审计持久化数据；验证后按 arenaId 首次有效写入，不解析回放、不关联用户。客户端隔离、隐私与数据归属见 [Replay Pipeline](architecture/replay-pipeline.md#匿名-battle-data-collector)，配额与开关见 [运维手册](operations/observability-runbook.md#battle-data-collector)。
- `sitefeedback`：认证用户从首页页脚和「更多」提交站点反馈（原因标签、说明、当前 view id）；提交时记录作者身份（keycloak user id + 用户名/显示名快照）。作者与站点管理员构成一对一回复线程：作者端点在 `/api/users/site-feedback*`（列表、线程、回复、已读、未读计数，`/api/users/**` 统一要求登录），管理员端点在 `/api/admin/site-feedback*`（详情含 replies、回复、已读、状态 PATCH）。状态为 `PENDING`/`REPLIED`/`FIXED`/`CLOSED`（V51 扩态；V52 为回复增加 `client_key` 幂等键）：管理员回复自动置 `REPLIED`，作者回复自动回 `PENDING`；回复请求必须携带发送方生成的 `clientKey`（按 feedback + role + sender 唯一），同一 key 的重试返回原回复，201 丢失后重试不会重复入库；未读按各侧 last-read 回复 id 计算（`*_last_read_id` 单调推进，只接受对方角色的回复；回复 id 插入顺序即读位置依据，不依赖事务时间戳；发送回复不推进读位置——发送方尚未看到的对方回复必须保持未读，读位置只由显式已读端点按已看到的回复推进），回复事务先 `SELECT … FOR UPDATE` 锁反馈行，串行化同一线程的回复与状态更新；详情（行投影 + 聚合回复列表）由单条 SQL 读取，状态/计数与 replies 来自同一语句快照，并发回复不会产生混合结果。无作者的历史匿名行只读，不可回复。站点管理员在独立的 `admin-site-feedback` 页查询、改状态和硬删除（级联删除回复）。文本规则与 `aireviewfeedback` 共用 `util.text.UserText`；HTTP 字段以 OpenAPI 为准。
- `aireviewfeedback`：认证用户提交 AI 复盘反馈及复制回复快照，站点管理员可查询、切换 `PENDING`/`FIXED` 状态和硬删除；不保存用户 ID 或回放。详情见 [AI Review](architecture/ai-review.md#用户反馈)。

### 客户端 Replay Engine

`.wotbreplay` 的唯一解析器是上游 [fanypcd/WoT-Blitz-Agent](https://github.com/fanypcd/WoT-Blitz-Agent) 的 Rust Core（作者同为 WotbTools 贡献者，可以直接改上游、发版）。本仓库**不维护第二份解析器**：此前的 `replay-engine/` 移植已退役；服务端 Java `ReplayParser`、parser-worker、parser MQ、processing-jobs、导出任务与 2D 产物已删除。当前解析链路见 [replay-pipeline.md](architecture/replay-pipeline.md)。

- **产物锁定（content-addressed）**：`deploy/agent/source.json` 是 Agent identity 的**唯一来源**（`ref` = 上游完整 commit，`artifact.release` = Release tag，`artifact.sha256` = 附件校验）。`scripts/fetch-agent-wasm.sh` 下载 Release 附件、校验 sha256 与产物自带 `fingerprint.json` 后落位到 `common/assets/wasm/<ref>/`；`scripts/build-agent-wasm.sh` 是按源码自建的后备路径，产出同一形状。落位目录名就是 URL identity：运行期加载 `/wasm/<ref>/wotb_replay_wasm.js`（wrapper 从同目录取 `_bg.wasm`），**stable `/wasm/wotb_replay_wasm.js` 必须不存在且由测试/构建/发布三处断言**。`frontend/vite.config.js:agentWasmIdentity()` 在 build 时把 `ref`/`release` 注入 `__AGENT_WASM_COMMIT__` / `__AGENT_WASM_RELEASE__`，装载器据此拼 URL 并先校验 fingerprint，不一致抛 `AgentWasmVersionMismatchError`（fail closed，UI 提示刷新）。缓存失效靠 URL identity，`/wasm/<40 位 commit>/` 因此是长期 `immutable`。CI（`ci-frontend.yml`）与发布（`frontend.yml`）执行同一校验；细节见 [`architecture/replay-pipeline.md`](architecture/replay-pipeline.md)「Agent 产物身份」。
- **消费契约**：`contracts/agent/replay-facets-v2.md`。四个独立的 WASM 入口：`parseResult`（结算，毫秒级，适合批量与 HoF 投影；可选 `tankNamesJson` 注入车型名）、`parsePlayback`（时序与花名册；可选 `tankNamesJson`）、`parseShotReplays`（射击复现；可选俯仰锚定表与弹种反解表）、`parseAiReview`（AI 事件数据）。前端唯一装载与校验边界是 `frontend/src/api/agent-replay-facets.ts`。
- **独立炮塔**：可选 `PlaybackData.detached_turrets` 由上游 class-8 实体初始化和 Type10 产出权威 owner、AoI 区间及完整三轴位姿。本仓只校验和呈现：原模型炮塔/炮管以枢轴重心化，独立世界位姿按回放时钟插值；缺字段保持旧行为，不按 HP 推断，也不增加二进制解析器。当前正式 pin 以 `deploy/agent/source.json` 为准，见 [`features/battle-playback.md`](features/battle-playback.md)。
- **消费方**：回放工作台（数据 / 导出 / 2D 回放 / 3D 回放 / 射击分析 / AI 复盘五能力同一工作台）、装甲查看器、名人堂 / 百场 / 三环提交、个人主页账号验证、Android（APK 自带 GeckoView 运行同一套前端）。五个 Replay capability 对匿名、普通用户与管理员永久可见：数据 / 2D 匿名可用，个人回放的 3D / 射击分析与复现 / AI 登录后使用；已验证的官方示例开放匿名 3D/射击；admin role 不改变工作台能力。装甲查看器匿名可用（Tankopedia 详情入口卡对全员开放），OIDC 返回仍保留完整 scene query。详见 [`frontend/replay-workspace.md`](frontend/replay-workspace.md)。
- **一致性基线**：`frontend/src/replay-local/__golden__/` 固定客户端全链路的逐字段输出，CI 常驻断言解析/批次计算/导出/2D 投影与 golden 一致（2D 时序按文档化容差）；上游升级后重新导出 `wasm-*` 再跑同一组测试。
- **缺字段**：一律向上游要（改上游 → 发版 → 升级 `source.json`），不在客户端启发式推导，也不在服务端解析。

### League Rating

训练房 `arenaBonusType=2` 与联赛/锦标赛 `=4` 才启用 0–1000 League Rating。普通回放不显示 Rating；混合普通 + League 批次 League Rating 不聚合（`league=null` + `leagueUnavailableCode=MIXED_LEAGUE_AND_STANDARD_REPLAYS`，battles 仍按普通回放语义成功返回）。评分、完整性校验、V6 pooled sum/count 批次汇总与 Excel 导出都在客户端 `frontend/src/replay-local/compute/` 与 `export/`（移植自已删除的 Java core，逐字段对齐 golden），必须复用这一份公式，禁止为某个 UI 再造第二套。

选手 Drawer 的「最常使用坦克」是纯展示（不参与 Rating / 七维 / MVP / Team Rating）：批次计算在 rated-only 循环里按 accountId 关联 `tankId` 累计 `vehicleUsage`，Preview 投影用 Tankopedia 选最常使用（场次降序 → 官方名忽略大小写升序 → tankId 升序；无可靠名称返回 null）生成 `mostUsedVehicle`。前端 Drawer 渲染贴图（本地 Tier X WebP，缺图/非 Tier X 文字降级）与占比。

### Hall of Fame / Hundred Battles

单场 HoF 仅允许录像者本人随机战 `arenaBonusType=1` 或游戏内 Rating `=7`，其它模式拒绝且零持久化。

**服务器没有 parser**：三个提交入口（单场 `POST /api/hof/upload`、百场、三环）都由浏览器本机解析回放，把结算事实按 `Battle` 形状放进 `facts` 字段（多回放时一份回放一份、同序），原始回放作为证据附件一并上传存档。服务端 `ClientReplayFacts` 只做结构校验（`INVALID_REPLAY_FACTS` / `REPLAY_FACTS_COUNT_MISMATCH`），准入策略、SHA-256 去重、`(arena_id, account_id)` 唯一键照旧作用于这份事实；无法从字节验证事实，防伪造靠管理员审核与回放附件。

百场域生命周期为 `PENDING/CURRENT/SUPERSEDED/REJECTED/CANCELLED/DELETED`：

- MANUAL：截图 + 5 个 replay，管理员审核；WG 登录用户同样使用此流程。
- 管理员只能通过、拒绝或删除，不能改写成绩。
- 管理员百场摘要列表只展示通过后的值；申报值仅在详情保留。
- V20 的 `verification_source` / 官方 snapshot 列是历史 schema residue，应用不再映射；发布新版本前须先备份数据库，在旧版本/schema 上运行 `tools/cleanup-hundred-wargaming-api.py` dry-run，核对数量后再用精确确认 token apply。工具只删除 `WARGAMING_API` 来源，并按 MANUAL 与单场 HoF 的共享回放引用保护物理文件。

三环域只走人工审核：1–2 张截图、5 个已验证 replay，按 approved battleCount 升序 competition rank；CURRENT 不可替换，REJECTED/CANCELLED/DELETED 可重提。三环 replay 证据落盘通过共享 `ReplayCapacityLimiter`，容量满沿用 `REPLAY_BUSY`。

**HoF identity 按业务域分别定义**：单场 HoF 的身份键仅为 `accountId`，跨服相同 ID 视为同一身份，这是已确认的业务决策；百场 / 三环 submission 的身份键各自为 `(server, accountId)`，区服与账号共同标识 owner。百场和三环均不以 Keycloak 用户作为记录 owner。其 `(wotb_server, wotb_account_id)` 快照、partial unique index 与查询索引按 `(wotb_server, wotb_account_id, vehicle_id)` 定义（Flyway `V22__hof_ownership_by_wotb_account.sql`；`wotb_account_id` 在 V22 前名为 `game_account_id_snapshot`，`wotb_server` 是 V22 新增的 `varchar(16) NOT NULL` 快照列，CHECK 取值 `CN|ASIA|EU|NA`），`user_keycloak_id` 已删除。百场 / 三环的归属解析入口是 `UserProfileService.currentWotbIdentity(keycloakUserId)` → `Optional<WotbAccountIdentity(server, accountId)>`；`cancelSubmission` / `userStatus` 同时比较区服与账号（任一不符或未绑定 → 403 `HUNDRED_FORBIDDEN` / `MARK3_FORBIDDEN`；未绑定账号时 status 返回三个空列表）。

**V22 是 fail-fast preflight，不含任何自动消解**：执行顺序为「加 `wotb_server`（先可空）→ 从 `user_profile` 回填（仅当旧 `user_keycloak_id` 对应的 profile 当前仍绑定同一账号时取其所服）→ preflight（区服无法解析 / 新 ownership 键下重复 active 记录均抛错并给出诊断）→ 收紧 NOT NULL 与 CHECK → 重建索引 → 删 `user_keycloak_id`」。迁移**不选 winner、不改任何 `status`、不删任何 replay evidence、不清空任何截图、不为无法解析的历史行猜区服**；Flyway 在 PostgreSQL 上把迁移包在单一事务里，因此 preflight 失败时全部 DDL/DML 回滚，数据库停留在 V21。冲突判定口径两域不同：百场是两个独立 partial index（按 `(区服, 账号, 车辆, 状态)`），三环是单个跨状态组合索引（按 `(区服, 账号, 车辆)` 跨 `PENDING`/`CURRENT`）。冲突只能由管理员**有意**处置后重跑迁移（见下方 runbook 与缺口说明）。

**迁移 runbook（V22 preflight 失败）**：

**前提**：preflight 失败时 V22 已整体回滚，schema 停留在 V21，因此检查命令只能用 V21 列
（`user_keycloak_id` / `game_account_id_snapshot`）；`wotb_account_id` / `wotb_server` 此刻不存在，
候选区服通过 `LEFT JOIN user_profile` 反推。

```text
1) 读 Flyway 报错的 message / detail / hint：detail 直接列出前 20 个样例 id 或全部冲突键
2) 区服无法解析（百场；三环把表名与列换成 mark3_submission）：
     select s.id, s.user_keycloak_id, s.game_account_id_snapshot, s.status,
            p.wotb_server as candidate_server
       from hundred_battle_submission s
       left join user_profile p
         on p.keycloak_user_id = s.user_keycloak_id
        and p.wotb_account_id = s.game_account_id_snapshot
      where p.wotb_server is null;
   → 恢复 / 重绑该行所属 profile（让回填能取到区服），或有意删除这些行
3) ownership 冲突：按 候选区服 + game_account_id_snapshot + vehicle_id [+ status] 自行分组后
   人工比对 approved_average_damage / submitted_at 等，由人决定保留哪一条
4) 有意清理其余记录，然后重跑迁移（Flyway 重新执行 V22）
```

**失败时刻的处置工具可用性**：新版本起不来，当前 bulk-delete 端点不可用；只有旧版本提供的
`POST /api/admin/hof/{hundred,mark3}/submissions/{id}/delete` 可用，且只接受 `CURRENT`。非 `CURRENT` 的行
（如被点名的 `PENDING`）需要运维显式 DB 动作，且 evidence 外键为 `RESTRICT`，删 submission 前先删证据行。

> 已知缺口（待产品决策）：被 preflight 点名的 `PENDING` 行目前没有受支持的 admin 处置路径。

详细契约见 `docs/features/hall-of-fame.md`（含三个域的删除语义对照与 IAM≠HoF 不变量）。

### Admin（Admin Users / Admin HoF 治理）

**删除用户 ≠ 删除 HoF 记录**：HoF 数据属于 WotB 游戏账号（百场/三环为 `(区服, 账号)`，单场为 `account_id`），仓库中没有任何 FK 指向 `user_profile`（`on delete cascade` 只出现在 replay processing 权威状态的域内组合关系上）。因此**删除 Keycloak 用户必须走 WotBTools admin API**（`AdminUserService` 先删本地 profile 再删 Keycloak 用户）；绕过它直连 Keycloak 会留下孤儿 profile 并阻塞后续重绑，需用 Admin Users 的 `segment=local` 清理。

业务规则不在这里复制，按域读对应文档：

| 主题 | 权威文档 |
|---|---|
| `segment=keycloak`（默认） | 权威源是 Keycloak realm users（Keycloak Admin API `first/max` 分页 + 权威 count），本地 profile 只按当前页做一次 IN 查询增强。**没有任何本地 profile 的 Keycloak-only 用户也能被找到并删除**（历史第三方 IdP 用户清理的前提）；支持 `idpAlias` 过滤 |
| `segment=local` | 权威源是本地 `user_profile`（DB 分页 + 权威总数），用于暴露 Keycloak 侧已不存在的**孤儿绑定**（行上 `keycloakUserMissing=true`），删除它可释放 `(wotb_server, wotb_account_id)` 唯一槽位。传 `idpAlias` → 400 `IDP_FILTER_REQUIRES_KEYCLOAK_SEGMENT`；未知 segment → 400 `INVALID_USER_SEGMENT` |

列表行 DTO（`AdminUserListItemDto`，旧的 `AdminUserDto` 已删除）：`keycloakUserId, keycloakUsername, keycloakEmail, keycloakEnabled, profileId, displayName, wotbAccountId, wotbNickname, wotbServer, profileCreatedAt, hasLocalProfile, keycloakUserMissing`。两个 segment 都不做「拉一页再在内存里筛」的伪造分页。`segment=local` 的代价是每页产生 N（≤ size）次 Keycloak Admin 调用——**Keycloak 没有按 ids 批量查询用户的能力**，这是客户端/服务端的能力事实，见 [`docs/auth/keycloak-admin-user-search.md`](auth/keycloak-admin-user-search.md)（该文档同时记录 admin-client 26.0.9 的重载缺口与「IdP 过滤在 CI 端到端验证前不得宣称生产可用」的局限）。

**Admin DTO 的 WotB 身份字段**：百场/三环的 admin DTO 现在都携带 `wotbServer`，与 `wotbAccountId` 一起表示归属身份，避免管理页只显示账号 ID 时把跨服同号看成同一个账号。

| DTO | 身份字段 | 前端渲染 |
|---|---|---|
| `AdminUserListItemDto`（user 域） | `wotbServer` + `wotbAccountId` | 用户列表 |
| `HundredAdminListItemDto` / `HundredAdminDetailDto` | `wotbServer` + `wotbAccountId` | 百场审核列表 + 详情（`{{ wotbServer }}·{{ wotbAccountId }}`） |
| `Mark3AdminListItemDto` / `Mark3AdminDetailDto` | `wotbServer` + `wotbAccountId` | 三环审核列表 + 详情（同上） |

`HoFAdminModeration.vue`（百场 / 三环审核分区共用）在审核详情中以 `wotbServer·wotbAccountId` 展示；`wotbServer` 的取值域是 `CN|ASIA|EU|NA`（DB CHECK 约束）。

League Rating 的适用范围、完整性门槛、公式、批次汇总与导出语义由 [`features/league-rating.md`](features/league-rating.md) 与 [`WotBTools_League_Rating_V6.md`](WotBTools_League_Rating_V6.md) 拥有。实现只在客户端 `frontend/src/replay-local/compute/` 与 `export/`；必须复用这一份，禁止为某个 UI 再造第二套。

| 端点 | 请求体 | 响应 |
|---|---|---|
| `DELETE /api/admin/users?confirm=true` | body 为 Keycloak sub 数组（单条 = 长度 1） | `{requested, deleted, failed, results:[{userId, deleted, errorCode}]}` |
| `POST /api/admin/hof/records/bulk-delete` | `{ids}`（单场无 reason） | `{requested, deleted, failed, results:[{id, deleted, errorCode}]}` |
| `POST /api/admin/hof/hundred/submissions/bulk-delete` | `{ids, reason, reasonText}` | 同上 |
| `POST /api/admin/hof/mark3/submissions/bulk-delete` | `{ids, reason, reasonText}` | 同上 |

共同语义：每个目标跑在**独立事务**中（`TransactionTemplate`，禁止 `this.method()` 自调用绕过 Spring 代理），因此允许 partial success；单批去重后上限 100 → 400 `BULK_LIMIT_EXCEEDED`。用户批量删除的 `confirm` 缺失/false → 整批 400 `CONFIRMATION_REQUIRED`，且逐用户复用 `deleteOneInternal` 的全部业务保护（self-delete 保护、打手依赖阻断、先删本地 profile 再删 Keycloak、审计日志）。HoF 批量删除**逐条复用权威单条删除语义**：单场仍是 hard delete（audit 快照 + 真删行 + commit 后引用计数清理物理文件），三环仍是 soft delete（仅 CURRENT 可删，`CURRENT` → `DELETED`）；百场自 V50 起改为**状态无关 hard delete**（同事务 `hundred_admin_log` 审计快照（删除前原始状态）+ 删 evidence 行（FK RESTRICT）+ 真删 submission 行 + commit 后引用计数清理物理文件）；三环非 CURRENT 逐条失败于 `MARK3_NOT_CURRENT` 而不阻塞其他记录，百场无状态门、不存在的 id 以 `HUNDRED_SUBMISSION_NOT_FOUND` 逐条失败。百场/三环的 reason 是批次级参数，先整体校验一次（参数错误整批 400，不表现为逐条失败）。

新增错误码（`util/ErrorCode.java`）：`BULK_LIMIT_EXCEEDED`、`INVALID_USER_SEGMENT`、`IDP_FILTER_REQUIRES_KEYCLOAK_SEGMENT`。

**契约覆盖范围**：`contracts/http/openapi.yaml` 包含 `GET /api/admin/users`（服务端分页）、`DELETE /api/admin/users`（body 为 Keycloak sub 数组，单条即长度 1）、`POST /api/admin/hof/records/bulk-delete`（单场，无 reason）、`POST /api/admin/hof/mark3/submissions/bulk-delete`，以及 6 个 schema（`AdminUserListItem`、`AdminUserPage`、`DeleteUserResult`、`DeleteUsersResponse`、`BulkDeleteModerationRequest`、`BulkDeleteRecordsRequest`）；百场 admin 的 `gameAccountIdSnapshot` 已改名为 `wotbAccountId` 并新增 `wotbServer`，`HundredAdminListItem` / `HundredAdminDetail` 两个 schema 覆盖该字段。

**管理端 HTTP 契约**：`contracts/http/openapi.yaml` 包含 Mark3 admin 列表/详情和单场 HoF admin 列表/详情，以及用户管理和各 HoF 域的 bulk-delete 请求/响应。生成产物 `frontend/src/api/generated/*` 由 `pnpm run api:generate` 重建，禁止手改。

**Admin HoF 治理边界**：admin 是 governance，不是数据编辑器——`/api/admin/hof/**` 只做查看 / 搜索 / 筛选 / 下载 / 删除 / 审计，禁止人工修改 replay-derived authoritative facts。

---

## 前端架构

坦克配置器的升级、技能与资产版本边界见 [`frontend/architecture.md`](frontend/architecture.md#xi-车辆升级)：条件技能默认不模拟触发，XI 机制基础值只消费同版客户端物品与 `vehicleAbilities` 绑定。超测物品修复属于资产通道更新，前端不维护等级规则副本。字段来源、旧包兼容和验证示例见[机制研究记录](research/tier-xi-mechanics.md#副武器弹药与配置面板)。

新手引导与匿名官方示例见 [`features/onboarding.md`](features/onboarding.md)。AppShell 持有唯一 `useOnboarding`，Replay session 持有可信示例选择；真实页面通过 typed `ONBOARDING_KEY` 和稳定锚点参与。完成/跳过由当前用户 `GET/PUT /api/users/onboarding` 同步。

Replay Workspace 的 Data 批次分析与 2D/3D/Shots/AI 单场目标共享同一 selection；多文件先选首个有效 battle，`sourceId` 保留原始文件索引。布局所有权与浏览器验收矩阵见 [`frontend/replay-workspace.md`](frontend/replay-workspace.md)。

### UI Profile 与主题（四季，冬为浅色）

**`data-theme` 不是独立主题偏好，而是 UI Profile 唯一派生。**

- `spring` / `summer`（默认）/ `autumn` → `data-theme="dark"`；`winter` → `data-theme="light"`。只改 Presentation 层，不改 layout/density/spacing/结构/业务组件。
- `frontend/index.html` 首屏内联脚本按 `wotb-ui-profile` 同时设置 `data-ui-profile`、派生的 `data-theme` 与 `theme-color`（无 FOUC）；四套主题的语义 token 与氛围插槽在 `src/styles/tokens/color.css`，`src/styles/tokens.css` 的旧变量投影到语义 token。
- 唯一持久化偏好 `wotb-ui-profile`；读取边界把旧值 `showcase` / `classic` / `auto` 映射为 `summer` 并写回。不保存独立主题状态。
- 手机顶栏为内容让出 `--header-block`（48px，另加安全区），吸顶偏移读 `--header-h`（普通页面滚动收起顶栏时归零）；平板/桌面使用左侧导航。旧 `--topbar-h` 只是兼容别名，不能作为独立布局 authority。
- Sponsor 页面使用 `/sponsor` Vue Router path，在共享 AppShell 中消费主题和三语 locale。

约定：`data-theme` 由 `useUiProfile.themeForProfile` 派生；禁止手工 set `data-theme` 或另立 theme 状态；禁止 `filter:invert` / 全局 opacity / `html *` / 双套业务组件 / `:key="uiProfile"` 触发重建。

### i18n

基础 locale：

```text
frontend/src/locales/zh.json
frontend/src/locales/en.json
frontend/src/locales/ru.json
```

按功能追加的消息使用 `feature-messages.json`、`tournament-messages.json`、`creator-messages.json`，由 `messages.js` 非破坏性 deep merge 基础 JSON。禁止在 `main.js` 或组件初始化阶段直接修改 imported locale 对象；已有 key（例如 `workspace.single_replay_required`）必须保留。`src/i18n/locale-preference.js` 独占 `wotb-lang` storage key 的读取、规范化与持久化；Vue i18n 是唯一 reactive locale owner，显示 helper 通过参数接收 locale，不能隐式读取 browser storage。

### Layout primitives

- `layout-content`：Profile / Settings / 普通内容。
- `layout-wide`：HoF / Rating / 数据页。
- `layout-data-workspace`：Replay Parser / 大表格。
- `layout-full-workspace`：Battle Reconstruction / Map / Strategy。

Replay/管理宽表必须保持高 information density；允许横向滚动，但不能因为页面容器过窄而制造无意义滚动。

全站使用统一页面标题、按钮、提示与表格样式；首页内容按正常文档流排列，更多页复用可滚动分段导航，文档页限制阅读宽度并允许代码/表格局部横滚。`showcase-regressions.css` 只保留既有布局 guard；共享外壳与回放样式在其后导入；颜色全部取当前主题的语义 token。新增规则应写入实际组件或样式 owner，避免继续叠加全局覆盖。

### 回放能力

`?view=replay` 专注批量解析、结果预览和汇总；`?view=battle-playback` 是同一工作台的 2D 模式，`?view=ai-review` 为 AI 复盘。工作台持有唯一一份文件选择与本机分析结果（`useReplaySession` + `useLocalReplayAnalysis`）：共享 selection/session，但不保证所有能力只解析一次。3D-first 时 scene playback facet 可被 canonical projection 复用；2D-first 后首次打开 3D 仍会重新加载/解码 scene facet；数据/导出/2D/3D/射击/AI 共享选择，但按各自 facet 边界加载。

规则：

- 分析在本机进行（Worker 跑 WASM → 批次计算），匿名即可用、不等登录；失败只显示原因（引擎不可用 / 无有效回放 / 意外错误），不回退服务端。
- 2D 回放解析单场：单文件直接用；多文件须先在场次选择器选一场（`sourceId = r{文件序号}`）。
- 导出直接复用最近一次分析的批次结果，客户端生成 xlsx / zip，不重新解析。
- 解析后的 Aggregate/Summary 不代表某一场 battle；结果 toolbar 的 battle-level shortcut 只在具体 battle tab 出现。
- League 模式的汇总人数读取 `league.playerSummaries.length`；普通模式读取 `aggregate.length`。

### SPA views

`frontend/src/app/navigation.js` 是 view allowlist/query 契约，`viewRegistry.js` 是 view → 组件与 Replay 能力映射的唯一入口。主要入口：

- 回放工作台：`replay`、`battle-playback`、`ai-review`、`agent-replay`、`agent-shots` 共用 `ReplayWorkspace`，仅初始能力不同；坦克百科/装甲查看器为 `agent-tankopedia` / `agent-armor`。
- 业务页：`home`、`hof`、`tournament-points`（含 `tournament-points-config` / `tournament-points-admin`）、`league-broadcasts`、`recommendations` / `creators`（含 `recommended-videos` / `creators-config`）、`profile`、`admin-users`、`hof-admin`。
- 信息页：`history` 渲染仓库根 `HISTORY.md`；`technical-evolution` 渲染技术演进；`rating-docs` 构建期以 `?raw` 读取 [`WotBTools_League_Rating_V6.md`](WotBTools_League_Rating_V6.md)（canonical 单一事实源，与 `history` / `technical-evolution` 同用 `MarkdownDocPage` 文档模板，ReplayPage League 模式「算法说明」跳转进入，返回时经 KeepAlive 保留解析状态）；`contact`、`android`、`sponsor`、`more`。

旧 view alias：`leaderboard → hof`、`extended → replay`、`reconstruction → battle-playback`；未知 view 回落到默认视图。

Web 登录回程先由 `useAuth` / keycloak-js 处理，再动态加载 Router：启动入口仅判断 query/fragment 是否同时存在 `state` 和 `code` / `error`，不自行校验或信任其值。认证落定后才构造 history、转换旧 view，避免重定向丢掉原回调或 Router 留下已消费的认证参数。生产 SDK 仍使用默认 fragment 模式；query 形状检测只是保守等待，不代表新增 query-mode 支持。失败 / 12s watchdog 后正常挂载原有失败恢复界面；普通访问与 APK 不等待此 Web 回程路径。回归入口为 `frontend/src/main.test.js`、`frontend/src/App.test.js`；职责详见 [`frontend/architecture.md`](frontend/architecture.md)。

### AI Review / Battle Playback

`ReplayWorkspace` 是回放**四个能力标签**（赛后数据 / 回放（统一面板内 2D/3D 切换 + 默认隐藏、可开关的事件流）/ 射击分析 / AI 复盘）的唯一统一载体：这些能力不是各自独立页面，深链只是能力入口（`app/viewRegistry.js` 的 `replayInitialCapability` 解析深链初始能力，`ReplayWorkspace.vue` 的 `viewFor` 为能力切换选择路由）。它通过唯一 `useReplay` 组合并消费 `useReplaySession` 持有的 selection / 分析状态 / 结果，分析生命周期由 `useLocalReplayAnalysis` 持有（Worker 解析 → 批次计算 → 提交结果；选择变化/取消即作废在途分析）。能力切换不重新选文件、不重建 session；能力面板首次激活才挂载（`useMountedWhenActive`）并按需异步加载，切走只隐藏（3D 停帧不销毁）。Workspace 的标题、能力切换、上传面、回放集合与当前场次 selector 分别由 `ShowcaseHero`（compact，section=replay）、`ReplayCapabilityTabs`、`FileDrop`、`ReplayCollectionManager`、`BattlePicker` 展示；这些子组件只接收派生状态并发出命令，session 仍是唯一 selection owner。`ReplayPage` 只作为 data 结果 tab 嵌入，渲染结果/列系统/Export/Drawer。

**匿名可用**：服务器没有 parser，分析全部在本机，数据分析与 2D 挂载即可用，不等 Keycloak init。个人回放的 3D、射击与 AI 有登录门禁；可信官方示例可匿名使用 3D/射击，AI 仍需登录。3D 与 AI 还须满足对应的联网可用性门禁；名人堂等写操作另行鉴权。
**能力解耦**：AI 与 Playback 不做跨 capability 状态 handoff；tab 切换经 Vue Router navigation 形成可 Back/Forward 的 history，返回时 selection/分析结果不丢，只恢复 activeCapability。
**车辆环线**：已有 WASM `parseResult.players[].gun_marks` → `battleFacts.gunMarks` → 单场 `gun_marks` 列/中文 Excel；缺失和非法保留未知。专用标志共用于数据表、手机卡片、详情、2D/3D 名册与车型标签，回放读取 owner 的 `LocalPlayback.result` 按账号匹配，generic HTTP dataset 不增加字段。实体重入的活动身份选择与场景共用 canonical 首次观测映射（LocalPlayback 内部 sidecar），按时间而非 eid 排序；环线 SVG 显式内联图集以保留 PNG 导出。成就不按玩家跨车汇总，不推断精确百分位或获得时刻；3D 炮管贴花暂未实现。详见 [`字段字典`](reference/replay-parsed-fields.md#车辆环线gun-marks)。
**2D 回放**：`BattlePlaybackPanel` 接收目标文件，本机 `parseLocalPlayback`（parseResult + parsePlayback + parseAiReview 伤害事件 → `BattlePlaybackDataset` + `MapOverview`）；多文件未选场次时给出明确提示。
**组件所有权**：Battle Playback 的页面编排保留在 `BattlePlayback.vue`；地图 SVG/标记/瞬时反馈与 canonical 2 秒轨迹由 `BattleMap.vue` 渲染，通用 HUD 由 `BattlePlaybackHud.vue` 渲染，播放控制与标注工具由 `PlaybackControls.vue`/`AnnotationToolbar.vue` 渲染。`PlaybackTimeline.vue` 是纯 seek bar，事件列表位于 Display 面并通过 root command 执行 seek + pause；当前车辆详情仍由 `VehicleDetailsPanel.vue` 渲染。车辆状态投影与时钟推进的纯函数由 `utils/playbackVehicleState.ts`、`utils/playbackClock.ts` 提供；相机（MapRenderRect SSoT）、手势、标注编辑、选中/详情、回放数据/位姿、播放时钟与车辆呈现投影的状态 owner 分别是 `composables/usePlaybackCamera.ts`、`usePlaybackMapGestures.ts`、`usePlaybackAnnotationEditor.ts`、`usePlaybackVehicleSelection.ts`、`usePlaybackReplayData.ts`、`usePlaybackClock.ts` 与 `usePlaybackVehicleProjection.ts`，组件只保留 props/顶层 wiring、模板组合与页面级生命周期。对应测试按 ownership 分层：地图/标记/手势、控制、时间线、详情面板及时钟/车辆投影各有 focused suite，共享 fixture 位于 testing-only `playbackTestHarness.js`；`BattlePlayback.test.js` 与 `BattlePlayback.integration` 套件（part01–03 / hud，共享 harness）只验证无法由单组件证明的跨组件协作与回归。

基地 runtime state、Assault/Supremacy 字段判据、2D/3D presentation 与地图语义契约见 [`features/battle-playback.md`](features/battle-playback.md)；AI 双 Call、Team Review、Evidence/Validator 契约见 [`architecture/ai-review.md`](architecture/ai-review.md) 与 [`features/team-ai-review.md`](features/team-ai-review.md)。

### Android runtime

APK 由自带 GeckoView 渲染同一套 Vue 产品，从固定 loopback `http://127.0.0.1:21653/index.html` 启动；Native `LocalRuntimeServer` 把 `/` 映射到 APK `assets/web/`。离线冷启动不等待更新 manifest；联网后 Native 最佳努力检查版本，已确认 mandatory update 仍阻断。

`src/platform/runtime.js` 只把 Android 业务 `/api/**` 与下载 metadata URL 解析为 `https://wotbtools.com`；Web 保持同源。Native Bearer 请求不发送 cookies，Caddy 对 exact 本机 origin（loopback 与 appassets）放行实际方法/headers，先响应匿名 OPTIONS。Android 新版本远端 3D 资产使用 `/agent-assets/` 本机路径，由 Native `AgentAssetProxy` 直连 Web 同用的 Alibaba origin `https://assets.wotbtools.com`；旧 APK 继续使用编译时 COS origin，COS 与 legacy gateway 仅供旧客户端兼容和回滚。本地 JS/WASM、2D 地图和射击参数快照始终从 APK 读取；Native 过期 token 无法离线刷新时保留 encrypted session，前端只清 API token，离线不会清 replay selection。

- **文件选择与目录导入**：Gecko file prompt 的系统 picker URI 先在后台复制到独立 private cache，整批成功后才确认本地文件给 Gecko（1h TTL）；`FileDrop` 按可选 Native bridge capability `replay-folder-picker` 使用 SAF `ACTION_OPEN_DOCUMENT_TREE`，取消、超限或读取失败保留当前回放，目录不触发自动分析，授权不持久化。未提供该 capability 的 APK 保留文件多选，普通 Web 使用 `webkitdirectory`。详见 [`Android 架构`](android/architecture.md)。
- **外部 replay 自动解析**：仅 Android external intent 触发——Native 以固定同源 `__native/replay-pending` stream 缓存字节，Web 构造 `File` 后替换 selection 并本机分析一次（完成后 data tab 展示结果，绝不自动启动 AI）。读取用 `X-Wotb-Pending-Id` 校验 metadata 与文件 identity；无 pending 404、identity 不匹配 409、读取失败 500，禁止网络 fallback，响应 no-store。ACK 边界是「本机分析已完成」，回放引擎装载失败不 ACK；pending metadata（1h TTL）持久化并跨 process death 恢复。认证不参与页面导航。生命周期与验收见 [`Android Replay Intent`](android/replay-intent.md#app-手动目录导入独立于-external-pending)。
- **应用更新**：Native 管理可恢复的系统下载、增量重建与安装前 SHA 校验；增量条件不满足或校验失败时回退完整包。排查发布端空补丁或设备全包选择时，参照[差分诊断与验收](android/release-process.md#差分诊断与验收)。构建需要固定版本的 Android NDK 和 CMake，发布产物与不可变补丁的校验和保留规则见 [`Android 版本清单`](android/version-manifest.md) 与 [`发布流程`](android/release-process.md)。
- **资产**：Tier X 车型图位于 `frontend/src/assets/tank-portraits/tier-x/<tankId>.webp`，由 BlitzKit 确定性生成，production 不访问 BlitzKit；规则见 [`assets/tier-x-models/README.md`](assets/tier-x-models/README.md)。

发布与 Bridge 契约见 [`android/release-process.md`](android/release-process.md)；逐版本发布说明在 `docs/android/releases/`，每个递增版本必须写「## 更新内容」小节（发布时生成 `version.json:releaseNotes`，缺失或为空会阻断 stage/publish）。

---

## 认证与用户

每个 Keycloak 用户都有 `region`：`CN/ASIA/EU/NA`。

WG broker 身份以 `wg:{region}:{account_id}` 隔离区服；`account_id` 必须来自 WG 服务端 token prolongate 响应，浏览器回调提供的 accountId/nickname/expiresAt 只能做一致性检查，不能作为信任源。

JWT mapper 提供 `wotb_region / wotb_account_id / wotb_nickname / wotb_verified`。WG Profile 为只读来源；Profile 不存在时 `PUT /api/users/wotb-account/from-login` 可以原子创建/同步 WARGAMING 资料。

`WG_APPLICATION_ID` 只注入 Keycloak 侧，用于 WG IdP；backend 不需要该配置。GitHub Secrets `WG_APPLICATION_ID` 是这份凭据的唯一来源，同时供 Keycloak runtime env（自定义 SPI）与 TX-local OpenTofu 的 `wargaming-asia`/`wargaming-eu`/`wargaming-na` IdP `client_id` 使用；不新增第二个 Wargaming 凭据。部署步骤见 [`auth/wargaming-asia-deployment.md`](auth/wargaming-asia-deployment.md)。

### 绑定账号的验证状态（`wotb_account_verified_at`）

`user_profile.wotb_account_verified_at` 的语义、绑定 / 解绑 / WG 登录同步 / 「用回放验证」的信任模型与错误码，见 [`features/user-profile.md`](features/user-profile.md)。本文件只保留实现入口：`UserProfileService`、`POST /api/users/wotb-account/verify-replay`、`ProfilePage.vue`。

### 身份两层与 profile self-heal

```text
Keycloak User  = 认证 / IAM 身份（谁登录了）
user_profile   = WotBTools 业务用户投影（这个人在业务上是谁）
```

稳态不变量：**每个活跃、已认证并成功进入 WotBTools 的用户都拥有 `user_profile`。** 实现方式是 **eventual self-healing**，不是跨系统强事务：

```text
Keycloak 认证成功
  → 进入 SPA（任意 view）
  → AppShell 触发 useBusinessUserBootstrap()
  → PUT /api/users/profile（幂等 ensure）
  → 已有 profile 原样返回；没有则按 canonical provisioning 创建
```

- **身份隔离**：全局 bootstrap 的缓存/在途请求按 `authEpoch` 作废；登出和直接切换账号均清理账户页旧投影，迟到成功/失败不得覆盖当前身份。
- **canonical owner 只有全局 bootstrap**（`frontend/src/composables/useBusinessUserBootstrap.ts`）。页面只等待其结果，不得各自实现「读不到资料 → 自己创建」。
- **个人中心区分连通性与业务失败**：`whenBusinessUserSettled` 返回 false 时，`ACCOUNT_PROFILE` 不可用进入中性 connectivity 状态；仍可用则显示资料错误与显式重试，不停在 loading，也不自动循环重试。只有连通性不可用状态恢复可用时自动加载一次。真正调用 backend 前再次检查对应 capability；回放解析仍完全本地。
- **KC-only 是允许的临时状态**：broker 刚注册但浏览器还没回站、用户回站前关掉浏览器、bootstrap 暂时失败、legacy 数据、管理员手工建 KC user。任何 KC-only 用户下一次成功进入 WotBTools 都会被自动补齐。
- **不做强一致声明**：Keycloak 与业务 DB 之间没有分布式事务，也不在 Keycloak First Broker Login 里写业务库；provisioning 失败**不删除 Keycloak 用户**、**不回退认证状态**、**不永久缓存失败**（刷新/重新 bootstrap/页面重试都会重新 ensure）。
- **`PUT /api/users/profile` 是 ensure 而非 create**：已存在时不改写 `wotb_server` / `wotb_account_id` / `wotb_nickname` / `wotb_account_source` / `wotb_account_verified_at`。并发 ensure 靠唯一约束**按约束名**区分：`keycloak_user_id` 冲突（同一 sub 的并发创建）重读胜者并幂等成功；`(wotb_server, wotb_account_id)` 冲突是真实账号占用，仍返回 409 `WOTB_ACCOUNT_ALREADY_USED`，绝不吞掉。
- **Admin Users 仍以 KC 为权威**（`segment=keycloak` 默认）并显式暴露 `hasLocalProfile=false`，作为 IAM 清点与 legacy/不完整状态的观测能力；self-heal 不改变这一点。

**删除用户 ≠ 删除 HoF 记录**：HoF 数据属于 WotB 游戏账号（百场/三环为 `(区服, 账号)`，单场为 `account_id`），仓库中没有任何 FK 指向 `user_profile`（`on delete cascade` 只出现在 replay processing 权威状态的域内组合关系上）。因此**删除 Keycloak 用户必须走 WotBTools admin API**（`AdminUserService` 先删本地 profile 再删 Keycloak 用户）；绕过它直连 Keycloak 会留下孤儿 profile 并阻塞后续重绑，需用 Admin Users 的 `segment=local` 清理。

**Admin Users 列表（服务端分页 + 合并数据源）**：`GET /api/admin/users?query=&segment=&idpAlias=&page=0&size=25` 返回 `{items, page, size, totalItems, totalPages}`；`size` clamp 到 1..100，`page` 为 0-based。

| 参数 | 语义 |
|---|---|
| `segment=keycloak`（默认） | 权威源是 Keycloak realm users（Keycloak Admin API `first/max` 分页 + 权威 count），本地 profile 只按当前页做一次 IN 查询增强。没有任何本地 profile 的 Keycloak-only 用户也能被找到并删除；支持 `idpAlias` 过滤 |
| `segment=local` | 权威源是本地 `user_profile`（DB 分页 + 权威总数），用于暴露 Keycloak 侧已不存在的孤儿绑定（行上 `keycloakUserMissing=true`），删除它可释放 `(wotb_server, wotb_account_id)` 唯一槽位。传 `idpAlias` → 400 `IDP_FILTER_REQUIRES_KEYCLOAK_SEGMENT`；未知 segment → 400 `INVALID_USER_SEGMENT` |

两个 segment 都不做「拉一页再在内存里筛」的伪造分页。`segment=local` 的代价是每页产生 N（≤ size）次 Keycloak Admin 调用——Keycloak 没有按 ids 批量查询用户的能力；这是能力事实，见 [`auth/keycloak-admin-user-search.md`](auth/keycloak-admin-user-search.md)。

前端分页控件在上一页 / 下一页之外提供直接跳页：输入的是 UI 页码（1-based），提交时转换成后端 0-based `page`；非法页码与当前页不发请求，非 online 时控件禁用。Admin Users 不把页码写入 URL（HoF 公开榜会把 `page` 写进 query）。

Admin DTO 在百场/三环的列表与详情携带 `wotbServer` + `wotbAccountId` 表示归属身份，避免把跨服同号看成同一个账号。`wotbServer` 的取值域是 `CN|ASIA|EU|NA`（DB CHECK 约束）。

**批量删除契约（三个域共用形状，partial success）**：每个目标跑在**独立事务**中（`TransactionTemplate`，禁止 `this.method()` 自调用绕过 Spring 代理），允许 partial success；单批去重后上限 100 → 400 `BULK_LIMIT_EXCEEDED`。用户批量删除的 `confirm` 缺失/false → 整批 400 `CONFIRMATION_REQUIRED`，且逐用户复用 `deleteOneInternal` 的全部业务保护（self-delete 保护、打手依赖阻断、先删本地 profile 再删 Keycloak、审计日志）。HoF 批量删除**逐条复用权威单条删除语义**：单场仍 hard delete（audit 快照 + 真删行 + commit 后引用计数清理物理文件），三环仍 soft delete（仅 CURRENT 可删，`CURRENT` → `DELETED`）；百场自 V50 起改为**状态无关 hard delete**（同事务 `hundred_admin_log` 审计快照（删除前原始状态）+ 删 evidence 行（FK RESTRICT）+ 真删 submission 行 + commit 后引用计数清理物理文件）；三环非 CURRENT 逐条失败于 `MARK3_NOT_CURRENT` 而不阻塞其他记录，百场无状态门、不存在的 id 以 `HUNDRED_SUBMISSION_NOT_FOUND` 逐条失败。百场/三环的 reason 是批次级参数，先整体校验一次（参数错误整批 400，不表现为逐条失败）。

当前 OpenAPI 覆盖 `GET/DELETE /api/admin/users`、单场/百场/三环的管理列表、详情、操作与 bulk-delete，以及对应 JSON schema。生成产物 `frontend/src/api/generated/*` 由 `pnpm run api:generate` 重建，禁止手改。

**Admin HoF 治理边界**：admin 是 governance，不是数据编辑器——`/api/admin/hof/**` 只做查看/搜索/筛选/下载/删除/审计，禁止人工修改 replay-derived authoritative facts。删除语义与 IAM≠HoF 不变量见 [`features/hall-of-fame.md`](features/hall-of-fame.md)。

Keycloak 登录页为 V8 Unified Theme（深色=Battlefield/浅色=Minimal、深色登录卡局部毛玻璃 dark-only、浅色无 blur、IdP 动态渲染、`registrationAllowed:false`）；主题文件在 `docker/keycloak/themes/wotbtools/login/`，覆盖 `login.ftl`、`template.ftl`、`background-rotation.ftl` 与 `messages/`、`resources/`（其余认证页经 `registrationLayout` 共享），生产 realm 需手动设 `loginTheme=wotbtools` 并关闭 Registration（见 [`auth/keycloak-login-theme.md`](auth/keycloak-login-theme.md)）。

---

## API / DTO / 权限约定

积分赛应用只检查 `tournament-admin`；全站 `wotbtools-admin` 由 Keycloak 复合角色继承此权限，前端入口、业务管理 API 和独立 AI 识别共用此权限边界；内容域管理使用独立的 `content-admin`（与积分赛 `tournament-admin` 完全分离）。该专属角色不授予其它管理权限，也不是默认角色。规则细节见 [`features/tournament-points.md`](features/tournament-points.md) 与 [`features/bilibili-creators.md`](features/bilibili-creators.md)。

API 只输出稳定英文 key/enum。前端 `player_labels` / `agg_labels` 渲染三语；Excel 继续使用中文表头。新增任何 `code/error/warningCode` 必须同步三语 `api_codes/api_errors`。

站内通知的 Boost 服务端子系统已随域退役删除：其唯一写入方 `UserNotificationService` 随 `com.wotb.web.boost` 一并删除后该子系统不再有任何生产者；其 Controller / Repository / DTO 与数据表由 forward-only `V26__drop_user_notification.sql` 永久删除。5.0 起前端另以本机通知中心形态提供通知能力（`composables/useNotifications.ts` + `app/NotificationPanel.vue`，storage `wotb-notifications`、上限 20 条、不做服务端推送，文案走三语 `notifications.*`），与已删除的 Boost 服务端通知不是同一子系统。

---

## CI/CD 与生产部署

### OpenTofu production baseline

Production OpenTofu roots 按 owner 在所属主机使用固定 local-state 文件；per-SHA staging 只承载
source，不能承载 state。TX state 位于 `/opt/wotb-tx/{postgres-business,postgres-keycloak,keycloak}-tofu-state/`，
Yecao Grafana state 位于 `/opt/wotb/grafana-tofu-state/`，Komodo 控制平面 state 位于
`/opt/komodo/tofu-state/`。Business PostgreSQL 保留现有 authoritative local
state；postgres-keycloak、Keycloak 与 Grafana 的新 local state 需由 owner 手工 adopt 既有生产对象、
验证 zero-change plan 并创建 bootstrap marker 后才能部署；Komodo 是全新 root，首次 bootstrap 直接
create DNSPod 记录，同样要求 zero-change second plan 后才写 marker。正常 workflow 在 init 前拒绝未 bootstrap 的 state。历史 COS state 被放弃，不执行
读取或迁移。COS state backend、legacy COS artifact root、Lighthouse 和 firewall IaC ownership 已从仓库移除，
不会触发真实云资源 destroy。详见 `docs/operations/opentofu-local-state.md`。

PR 侧只做 validation：五个 OpenTofu root 均运行 `tofu fmt -check`、`tofu init -backend=false`、
`tofu validate` 与适用的本地 safety fixture。PR 不 SSH 任何生产宿主、不读取生产 local
state、也不接收 host-local 生产凭据；五个需要 production-local provider 的 root，其 plan 只在
对应 main-only service workflow 运行中产生。PR workflow 与
production apply 不共享 binary plan；main 始终重新 plan。Local state、plan、真实 tfvars 不得提交，
provider lockfile 必须提交。
production maintenance workflows 不因新 push 取消正在执行的写入。

Grafana dashboard root 仍管理 `deploy/observability/grafana/dashboards` 中的六个 dashboard；
Prometheus/Loki datasource 仍由 file provisioning 管理。删除或替换必须通过
`infra/tofu/grafana/validate-plan.sh` 的 safety guard，认证仅使用 GitHub Actions secret
`GRAFANA_PAT`。

### TX application runtime boundary

Phase 1 将 `wotb-frontend`、`keycloak` 与其专用 `keycloak-postgres` 路由到
TX；Yecao 宿主在 cutover 后只承载 AI service 与观测服务，不再运行任何业务应用（服务器没有 parser：解析执行面、MinIO、RabbitMQ 已于 2026-10-02 删除）。
TX 的业务运行时是
Compose 服务 `business-api`（Tencent TCR `<TCR_REGISTRY>/<TCR_NAMESPACE>/wotbtools-business-api` 的 digest-pinned 镜像；TX release 只发布 TCR，不声明 GHCR 恢复副本）：
单个 Spring Boot 进程承载全部 public business endpoint（不再有任何回放解析 / 计算端点），
app :8087 与 management :8088 分别发布在 TX1 WireGuard `10.20.0.1` 上；现有生产访问仍来自
TX-internal frontend nginx、Caddy readiness surface 与 deployment-owned `health-probe`（app `/api/health` + management
`/actuator/health`，管理端口 8088）。由 `business-api.yml` 独立 owner 部署
`business-api`（target `tx`）；Yecao 侧的 `wotb-backend`/`wotb-frontend`/`keycloak`/`postgres`
已随退役 PR 从 Compose 与 deploy 白名单中删除，不再是可选项。
公开 API 路由由 TX service plane 终结：`wotb-frontend` 的 nginx upstream 通过
`TX_BACKEND_UPSTREAM` 表达 logical endpoint，允许 Docker-local `http://business-api:8087`
或 reviewed TX1/TX2 WireGuard `:8087`；公网 host、错误端口与已退役 Yecao
`10.20.0.2:8087` 一律 fail-closed。K6B-2A–2F 已把六个 TX consumer 依次切到 TX1 WireGuard：
Frontend → Business API `http://10.20.0.1:8087`、Business API → Business PostgreSQL
`10.20.0.1:25432`、Business API → Keycloak Admin `http://10.20.0.1:8080`、Keycloak → Keycloak
PostgreSQL `10.20.0.1:15432`、Caddy → Frontend `10.20.0.1:8081`、Caddy → Keycloak
`10.20.0.1:8080`（同一套 canonical validator 的已评审值）。**K6B-2 与 K6B 均已 COMPLETE**：
六个 TX placement 都是 reviewed WireGuard 值，Docker-local 值只剩生产事故 rollback 用途，
TX2 等价地址仍是 canonical allowlist 里的未来 placement——三者语义见
`docs/operations/tx-service-plane.md` 的「三类合法值」；`K6B_FINAL_PLACEMENT_MATRIX` 是冻结的
K7 baseline，请勿弱化或改成 repository variable。Caddy 的 upstream 由容器 env 经只读
bind-mounted Caddyfile 的 `{$VAR}` 替换决定，
没有渲染中间层，所以 runtime gate 读运行容器 env 即实际生效的 upstream；Caddyfile 的 route、
`header_up Host`、TLS 与公开 hostname 都不随 placement 改变，2F 只改 Caddy 的私有 upstream，
Keycloak 的 `--hostname`、公开 issuer 与 OIDC redirect 语义不变。
service-plane 端口不可互换：8081 Frontend、8080 Keycloak、8087 Business API、
25432 Business PostgreSQL、15432 Keycloak PostgreSQL。`KEYCLOAK_ISSUER_URI` 仍是公开 realm URL：issuer 不是 placement endpoint，
`dependency-readiness.py` 还会对已校验的 admin endpoint 断言 discovery 报告的 issuer 等于它。
2C 的凭据顺序是 resolve → validate → 才发 `KEYCLOAK_ADMIN_CLIENT_SECRET`，探针只打印
`label: PASS` 或异常类型名，secret/access token 不进日志。全部 logical endpoint 由同一组 canonical validator
（`deploy/tx/deploy.sh`）守护：staged deploy、只读 `dependency-readiness.sh`（在任何
secret-bearing 连接之前）与 runtime gate 共用，仓库不存在第二份 allowlist。TX deploy staging
与只读 `TX_RUNTIME_READY` 分别用 `assert_routing_boundary`、`tx-logical-endpoints-declared`、
`tx-logical-endpoints-active`、`retired-replay-switches` 守护 routing/placement 不变量
（declared = render 出的 Compose，active = `docker inspect` 读到的运行容器真实 env，两者都必须
等于 deploy helper 当前会选择的 placement）；K6A published bindings 仍由
`wireguard-service-plane` 守护。frontend owner deploy 另外用 `frontend-api` 探针**穿过
frontend**（nginx → `BACKEND_UPSTREAM`）请求 `/api/health`，因此切到不可达端点会立刻让该次
frontend 部署失败，而不必等手工 runtime gate。端点、验收与回滚见
`docs/operations/tx-service-plane.md`。

**全业务运行时 E2E 检查**：`deploy/tx/runtime-check.sh` 加载独立只读校验库
`deploy/tx/runtime-check-lib.sh`；除基础设施与路由 token 外，还用
Keycloak 的 `wotbtools-e2e` 机器身份（client_credentials，唯一 realm role `wotbtools-user`，secret 由
`KEYCLOAK_E2E_CLIENT_SECRET` 注入）驱动真实业务链并逐项给出 PASS/FAIL：`hof-replay-storage`、`admin-authz`、匿名访问拒绝等
（回放解析相关检查随服务端解析一起删除），以及公网
边缘断言（`public-tls-web` / `public-tls-auth`，要求 host 解析到 TX 地址 + 受信任证书 + 2xx）。
`business-data-integrity` 已随 cutover machinery 退役（其 Yecao 冻结行数快照输入不可再生），
不保留替代检查。检查全程不关闭 TLS 校验、不使用 `-k`；对基础设施与用户数据只读。
任一 token 失败即 `TX_RUNTIME_NOT_READY`。
Caddy 已是生产公网入口（默认 `0.0.0.0:80` / `0.0.0.0:443`
tcp + udp），但没有固定容器地址：readiness surface 通过 Docker service DNS
（`http://caddy/_wotb/...`）访问，frontend 的 `set_real_ip_from` 信任 `wotb_tx_internal`
子网；DNS 切换仍是 operator 的受控外部操作，仓库不写任何 DNS 变更。
`KEYCLOAK_ISSUER_URI` 保持 public URL（Keycloak 的 `iss` 由 hostname 决定）。
`TX_KEYCLOAK_ADMIN_SERVER_URL` 默认 `http://keycloak:8080`，仅允许 reviewed TX1/TX2
WireGuard Keycloak endpoint，永不允许用公网 hostname 代替 Admin path；K6B-2C 后 active value 为
`http://10.20.0.1:8080`（TX1 WireGuard），公开 issuer 与 hostname 不变。
Business/Keycloak
PostgreSQL 同样以 host/port logical endpoint 表达：Business PostgreSQL 在 K6B-2B 后 active value
为 `10.20.0.1:25432`，Keycloak PostgreSQL 在 K6B-2D 后为 `10.20.0.1:15432`（两者端口不可互换）；
Keycloak 的 `KC_DB_URL` 仍由 `TX_KEYCLOAK_DB_HOST/PORT` 生成，库名/账号/密码/驱动/连接池不变，
`10.20.0.1:15432` 是 WG-only 发布（loopback 仅供宿主管理）。
HoF 回放原件是永久内容寻址文件，挂 TX
`replay_data` 卷到 `HOF_REPLAY_DIR`（服务端唯一的回放文件存储）。
TX 与 Yecao 的每个服务都由自己的 workflow 路径规则及手动入口拥有，不再通过 release planner
路由。TX Keycloak PostgreSQL 保留
`127.0.0.1:15432:5432` 给 TX-local OpenTofu，并增加 `10.20.0.1:15432:5432` 私有 WG endpoint；GitHub runner 只 SSH 触发，绝不
直连数据库、建立 SSH tunnel 或使用 Terraform `remote-exec`。详见
`docs/architecture/opentofu-postgres-keycloak.md`。

TX Business PostgreSQL 与 Keycloak PostgreSQL 完全独立：主 Compose 通过
`include` 使用 `business-postgres.compose.yml` 和 `keycloak-postgres.compose.yml` 两个 owner 文件。
二者使用固定 Compose project `deploy`，生产 Docker volumes 分别是
`deploy_business_postgres_data` 与 `deploy_keycloak_postgres_data`。Business PostgreSQL 为
`postgres:18-alpine`，使用 `business_postgres_data`、
`127.0.0.1:25432:5432` loopback administration + `10.20.0.1:25432:5432` WG service、`pg_isready` 健康检查）；`infra/tofu/postgres-business`
只管理 `wotb` 数据库、`control_api` 应用角色与 database-level grant，用独立 local
state `/opt/wotb-tx/postgres-business-tofu-state`，provider 经
`/opt/wotb-tx/tofu-provider-mirror` 的 filesystem mirror fail-closed 安装。业务表仍
由 Flyway 单一拥有，OpenTofu 不声明任何表/索引/序列。`business-postgres`-only
部署不需要 Keycloak/frontend/Caddy 输入；`infra/tofu/postgres-business/**`
变更只选择该部署路径，不重建应用镜像。备份/恢复（`pg_dump` + SHA-256 + 恢复到一次性库）与名人堂 schema 兼容性不变量见
`docs/operations/business-postgres.md`，架构边界见
`docs/architecture/opentofu-postgres-business.md`。

TX Compose 先启动 PostgreSQL，再由 TX-local OpenTofu 创建 database/role/grant；
随后 `infra/tofu/keycloak` 在 `127.0.0.1:18080` 声明 fresh realm、`wotbtools-web`、
`wotbtools-admin-api`、realm role、mapper 和 IdP；`wotbtools-web` 的浏览器客户端契约
（login theme、front-channel logout、PKCE、consent）也在该 root 显式声明，字段映射见
`docs/auth/keycloak-tx-bootstrap.md`。backend 使用
`KEYCLOAK_ADMIN_CLIENT_ID=wotbtools-admin-api` 与 runtime-only
`KEYCLOAK_ADMIN_CLIENT_SECRET`，service account 只授予
`manage-users`、`query-users`、`view-realm`；secret 通过 write-only OpenTofu 输入传递，
不写入 HCL/tfvars/log 或普通 state attribute。只有成功 apply 写入 provision marker
后才允许 Keycloak/frontend 启动。TX 的 Caddy 是生产公网入口，默认在 TX 所有接口上监听
80/443（Compose 保留 UDP 443 映射，但 `deploy/tx/Caddyfile` 只启用 h1/h2，HTTP/3 已关闭；
可用 `CADDY_HTTP_BIND` / `CADDY_HTTPS_BIND` 覆盖）。应用 owner 不修改 DNS；
Komodo 域名 DNSPod 记录由独立 `infra/tofu/komodo` root 管理。旧 Yecao 业务服务已退役，
不把 Phase 1 的旧迁移审批清单作为当前启动步骤；启动细节见 `docs/auth/keycloak-tx-bootstrap.md`。

Frontend 的 TX1/TX2 发布在切换线上文件或容器前，校验实际 Business API 上游 `/api/health` 的 `broadcast-season-contents-v1` 能力；只读探测有超时，旧健康响应、能力缺失或网络失败均保留旧前端并立即退出，释放部署锁。后端成功后重跑 Frontend。校验由 `deploy/tx/runtime-check-lib.sh` 复用，属于 Frontend trigger/freshness 输入；独立服务 workflow 的完成先后不作为兼容性保证。

生产 CI/CD 使用唯一 PR 验证入口和独立的 service owner workflows：

- `.github/workflows/ci-gate.yml` 是唯一 PR 入口；按 changed paths 调用受影响的 `ci-<owner>.yml`，
  `CI / Required Gate` 汇总受影响结果。Backend 运行 Maven，frontend 运行类型检查、单测、两套真实浏览器回归和 build；
  OpenTofu 每个 owner 只验证自己的 root。PR 验证不 push 镜像。
  完整 HTTP 契约检查（`api:lint`、`api:check`、`api:fixture` 与 `contract-runtime.test.ts`）由
  Frontend owner 承担：Frontend 受影响的 PR（无论 Business API 是否同时受影响）都在 `ci-frontend.yml`
  内执行这一整套；仅 Business API 受影响时仍由 `ci-business-api.yml` 的 `http_contract` job 执行。
  Required Gate 保证受影响 owner 的检查不能被意外跳过。
- Business API 镜像采用 Spring Boot 默认四层（dependencies / spring-boot-loader /
  snapshot-dependencies / application），tools 提取后运行精简 `wotb-web.jar`。
  `ci-business-api.yml` 在一次性 PostgreSQL 下验证默认启动命令、readiness、`/api/health`
  和 `BUILD_COMMIT`。第二次普通业务代码发布时应确认依赖层复用；生产 exact-SHA / digest
  发布链不变，回滚可恢复旧 Dockerfile 后通过现有流程发布新 SHA。
- `.github/workflows/business-api.yml`、`frontend.yml`、`keycloak.yml` 与 `ai-service.yml`
  分别拥有一个应用发布闭环。TX business-api/frontend 按 GitHub reviewed exact SHA 物化源
  （Gitee 是唯一生产 Git 来源，等待耗尽即失败），再由 TX 从该 SHA 构建并发布 immutable TCR tag
  （Business API 在 TX1，Frontend 在 TX2），生产只消费输出的 `repo@sha256:<digest>`
  （`TX_BUSINESS_API_IMAGE_REF` / `TX_FRONTEND_IMAGE_REF`），禁止 `latest` 回退。
  Business API 通过就绪检查后还须写入经核对的实例身份；失败时停止本次服务并输出部署诊断。
  Keycloak 与 Yecao ai-service 仍保留各自 SHA tag + latest/freshness 契约；Keycloak runtime 后
  继续执行自己的 OpenTofu 与最终验证。各应用的服务级 concurrency 会取消过期 main workflow。
- `frontend.yml` 的 GitHub runner 只负责 release authority、下载校验 pinned Agent
  WASM/可选 Sponsor bundle 与 staging；不构建 Frontend Docker 镜像或上传 TCR 大镜像。
  GitHub 是唯一 SSOT / review / release authority；Gitee main 是国内生产源码 transport，
  TCR 是生产 image transport。独立 `gitee-mirror.yml` 在 main push/manual 时 checkout event SHA，
  只通过普通 push 创建或 fast-forward 更新 Gitee `refs/heads/main`，并复验远端等于该 SHA；不推 tags/其他分支，
  不 prune，不触碰 asset-origin。旧事件被拒绝；既有分叉或竞争导致的非 fast-forward 更新均 fail closed，不自动改写历史。
  两应用 run 不依赖 mirror job graph；构建侧的 source 物化只等待 Gitee main 历史包含 requested SHA（`deploy/tx/build-frontend-from-gitee.sh` / `build-business-api-from-gitee.sh`），
  保留 `GITEE_WAIT_ATTEMPTS=12` / `GITEE_WAIT_INTERVAL_SECONDS=15`，随后创建 exact-SHA worktree。
  等待耗尽即失败，不使用 runner 源码包或 TX→GitHub fallback；日志记录
  `gitee_sync result=PASS` / `source_transport=gitee-mirror`。Git fetch 本身另有 timeout，
  因此 12次/15秒配置不是严格的180秒 wall-clock 总上限。
  正常同步只传 main 增量；历史重写属于异常恢复：正常同步可能失败时，人工一次性修复 Gitee
  main（只更新该 ref，使用明确 lease），验证 GitHub main SHA == Gitee main SHA 后重跑生产 workflow。
  恢复不使用 broad mirror，也不纳入正常 CI。Frontend Replica 仍只在 Frontend run 成功后更新。
  Frontend 镜像在 **TX2** 构建（TX1 的 1.9 GiB 生产宿主不足以承载当前 `vite build`；
  测量与迁移证据见 `docs/architecture/TECHNICAL_EVOLUTION.md` §24）。
  `deploy/tx/build-frontend-from-gitee.sh` 在 TX2 使用自己的持久 Gitee clone 与 host build lock
  （与 TX1 的 Business API builder 分离），创建 exact-SHA worktree。镜像 identity 包含 source SHA、
  `ASSET_BASE_URL` 与 Sponsor bundle SHA256
  （无 pin 为留空）；existing immutable tag 先 pull digest 并核验，缺失才执行本机 `docker build`。
  Web 生产 3D 资产 origin 固定为 `https://assets.wotbtools.com`，由 `frontend.yml` 与
  `frontend-replica.yml` 共同传入构建与镜像 identity；Android 仍通过 Native `AgentAssetProxy`
  使用与 Web 相同的 Alibaba origin `https://assets.wotbtools.com`。旧 APK 可继续使用编译时的 COS origin；COS 仅供 legacy/rollback。Web 的 URL/localStorage override 优先级不变。
  内容/BUILD_COMMIT/Agent/Sponsor 校验全部在 registry 写入前完成；push 使用 per-attempt timeout
  与有界瞬态重试，发布后回读 digest、pull digest 并再次校验。构建使用 TX2 本地 Docker 缓存，
  不设置 GHA build cache；build/publish 在同一 remote builder 调用中，deploy 是单独 job。
- `.github/workflows/caddy.yml` 独立负责 TX 网关：staged Caddy 配置与 assets 校验后只 reconcile
  Caddy，并验证 trusted TLS、redirect、前端/API、Keycloak、auth asset 与 Komodo
  （`komodo.wotbtools.com` → `10.20.0.2:9120`，先验私有上游语义版本，再要求公网值与私有值一致，
  不读任何 Komodo 版本 pin）路由。它不 build 应用镜像、
  不依赖数据库或 Keycloak admin credentials。
- `.github/workflows/business-postgres.yml`、`keycloak-postgres.yml` 与
  `observability.yml` 分别拥有两个 PostgreSQL 和 Yecao 观测运行时/Grafana root。
  各 workflow 自己执行 root 专属 safety guard、apply 后 clean second-plan/readiness；observability
  失败仍按现有契约显示为 degraded，不改变应用服务结果。
- SAST workflow `codeql.yml`（issue #738）：push main + 每周 + dispatch，observe 阶段不进 required gate；第三方 action 全部 pin 到 immutable SHA
- 三个数据更新 workflow (`update-tankopedia.yml`、`update-equipment.yml`、`update-crew-skills.yml`)
  保持独立，PR 发布协议收敛在受限 helper `scripts/ci/publish-data-update.sh`：无变化即退出、
  拒绝非预期 staged 内容、只提交调用方白名单路径；生成 PR 后核对 open PR 的 main base、
  自动化 head branch 和精确 head SHA，再 dispatch `ci-gate.yml`；CI 通过只读 GitHub API 核对
  该 run 仍验证同一 PR head。它们不自动 merge。
- main 是应用的唯一目标状态；生产镜像按各 owner 契约选取：business-api/frontend 使用 exact digest，
  Keycloak/ai-service 使用各自 latest/freshness。TX 服务定义按 owner 分离，
  各部署只渲染所属服务和通用探针。固定基础设施使用既有 volume、network 与 OpenTofu state，
  不读取应用镜像发布记录。运行中的版本通过 `docker inspect`、镜像 digest 与 `BUILD_COMMIT` 查询。


Android 发布同样采用仓库内 Version-as-Code：`android/gradle.properties` 的
`wotbVersion` 是唯一版本来源，`versionCode` 由 SemVer 确定性计算；stage 不允许输入覆盖源码版本；publish 的 version 输入只选择已 staged 的不可变候选，不重建或改写其版本。发布将版本、bridge version、源 commit SHA 写入
`version.json`。`contracts/android-native-bridge.json` 是 Native/Web bridge
契约 SSOT；运行时变更必须 bump Android 版本，breaking bridge 变更必须同步 bump
bridge version、Native 实现和前端兼容门禁。CI 会比较 PR base/head 的版本与契约，
生产发布前还会校验 APK、manifest 和 `version.json` 的 SHA/版本一致性。

发布分两阶段（`android-release.yml`）：main 合并后自动 **stage**（构建/签名/上传 immutable APK、
建 tag、写 staging evidence，**不碰** production `version.json`）；stage 技术门全部成功后
`android-auto-publish.yml` 自动续跑 `mode=publish, version=<已 staged 版本>, auto_publish=true`
**publish**（显式版本决定 tag/APK/evidence 名，tag target 源码给出 versionCode/bridge/Agent pin，
再校验 staged 身份 + Keycloak client + APK bundled frontend 身份/Bridge/native-auth + API exact-origin
CORS/对象存储匿名可读就绪 + minSupported 至少 2000001 的 local-first cutover，最后才写 `version.json`）。
stage/publish 共用 `android-release` concurrency group 且 `queue: max`：生产 mutation 串行，但 stage /
publish 请求互不取消；publish 开始执行时 `publish_gate` 只对自动续跑按 Version-as-Code 判定是否已被更新的
Android candidate 取代，被取代则安全 skip（不写 `version.json`）。手动
`workflow_dispatch(mode=publish, version=X)` 是 recovery/rerun 入口，不受该策略限制。
**stage preflight 同样执行 cutover 守卫**
（`guard_min_supported` / `guard_local_first_cutover` / `guard_bridge_covered`），所以 major / bridge
cutover 的 `ANDROID_MIN_SUPPORTED_VERSION_CODE` 必须在**合并之前**设好，而不是等到 publish。
major cutover 顺序：设 floor → 合并 → main 上自动运行 stage 与随 PR 带来的基础设施 workflow（如 3.0 的
`caddy.yml` / `@androidLoopback`，只能从 fresh main 部署，不在合并前手工部署）→ stage 成功即自动请求
guarded publish（**不等待**基础设施 workflow；基础设施未就绪时 publish 的 runtime readiness fail-closed、
不写 `version.json`）→ 基础设施成功后对同一 immutable candidate 做 recovery publish → production
`version.json` readback（Android 客户端 rollout / `version.json` 强制更新状态的唯一 commit point）。物理真机 B13/B14 矩阵仍有价值，但不再是 `version.json` 之前的人工审批门：
它在 rollout 之后做 smoke / regression，发现问题按版本规则发布更高版本。版本号在**任一** immutable artifact 出现时即被消耗（tag、任意一台
origin 上 no-clobber 落位并核验的 APK、staging evidence、production `version.json`）；stage 失败不代表版本可复用，
判定方法见 `docs/android/release-process.md`「版本号递增规则」。
候选身份与当前 main 分离：main 前进
不会改变要发布的版本，只提供 ancestry/minSupported/compatibility 策略。Web build commit 不再是
Android publish 的运行时依赖；schema2 staging evidence 从实际 APK 内 manifest 核验并在 publish
再验证。细节见 `docs/android/release-process.md`。

发布前的卸载链路体检（`android-offload-probe.yml`，手工 dispatch，只写删一个探针对象）测
runner → 上海 COS → TX1 → 清华网盘 这条候选链路，现状与判据见 `docs/android/release-process.md`「卸载链路体检」。

**Flyway 迁移不可变**：`java/wotb-web/src/main/resources/db/migration/V*.sql` 中已存在的 versioned migration 是 immutable historical artifact——禁止修改、重命名、删除、格式化、改注释、转换换行或编码；schema 变化只能新增更高版本 forward-only `V<N>__*.sql`。仅当 Git history 证明生产已执行且文件发生 checksum drift 时，才允许恢复 exact deployed blob；该恢复不改变 migration 的 immutable 语义。CI 在 `ci-deployment.yml` 的「Deployment and infrastructure contracts」job 用 `deploy/check-flyway-immutability.sh` 以 PR base SHA 做 diff 检测，任何既有 migration 的 M/D/R 一律失败，新 migration 版本号必须高于 base 最大版本。

Deploy job、固定基础设施的 Tofu/runtime workflows 与 database backup 共用
`production-maintenance` concurrency（`cancel-in-progress: false`、`queue: max`）。应用 workflow
自身仍使用 `deploy-<service>` + `cancel-in-progress: true`，因此新 main 可以取消旧应用 workflow；
不能把 job 队列设置描述为绝不取消应用部署的保证。Gitee main sync（`gitee-mirror.yml`）
独占 `production-gitee-main-sync`；asset-origin 保留独立的 `production-gitee-mirror`，不得阻塞 main
同步。TX build jobs 共用 `tx-production-build`；这些 job 队列均不取消运行项并最大排队。
TX builders 还共用 host build lock；production mutation 另由各宿主 deploy `flock` 串行化。
应用 lane 在 mutation 前执行 current-main/freshness 校验，固定基础设施仍使用各自 maintenance 契约。
TX 人工 mutation 必须通过 `bash /opt/wotb-tx/deploy/with-deploy-lock.sh <command...>`
（源文件 `deploy/tx/with-deploy-lock.sh`）让锁 FD 只存在于命令进程树，禁止在交互 SSH shell
直接 `exec 9>` 持锁；冲突时 wrapper 先有界等待（`WOTB_TX_DEPLOY_LOCK_WAIT_SEC`，默认 900s），
超时后输出当前 holder 诊断并失败。这不是 distributed lock。

生产数据库每日香港时间 03:15 由独立 `database-backup.yml` 调用 TX owner 的 `deploy/tx/business-postgres-backup.sh` 与 `deploy/tx/keycloak-postgres-backup.sh` 备份；两者只访问已运行的 owner service，并在 pg_dump 前核对固定 Compose project、卷标签与实际挂载卷。同一维护队列随后备份 TX/Yecao/Komodo 三个 owner-host local Tofu states 到本机 root-only 目录并生成 SHA-256（`deploy/tofu-local-state-backup.sh tx|yecao|komodo`）。Business PostgreSQL 归档只能用 `deploy/tx/business-postgres-restore.sh` 校验并恢复到经确认的 disposable 数据库；Keycloak PostgreSQL 归档不能传给 Business restore 工具。

Sponsor QR 不进仓库：配置与收款码作为 **GitHub Release 资产**发布，由 `deploy/sponsor/content.json` 钉住 release/asset/sha256（与 Agent WASM 同一模式），构建期下载校验后注入 publicDir（`common/assets/`），随 **Frontend 镜像**（Web 同源伺服）与 **APK bundle**（本机 origin，离线可用）两个发布面一起出去；TX 不挂载也不下发。轮换步骤、不变量与回滚见 `docs/operations/sponsor-runtime-content.md`。二维码加载失败时页面必须隐藏失败方式；全部方式不可用时回退到“暂未配置”，不得显示 broken image。

---

## Git / 提交

- 执行前先 `git remote -v`，不要写死本机 remote/SSH alias。
- 仓库账号 `A158Coke`。
- 提交信息使用中文；工具支持时可带 `Co-Authored-By`。
- bash 不要使用 PowerShell 的 `git commit -m @'...'` here-string 写法。
- LF/CRLF 转换提示通常只是警告。

---

## 测试策略

- Java：JUnit 5 / Mockito；业务单测不要启动真实 Keycloak。
- Keycloak Admin API 通过 `KeycloakAdminUserService` 封装后 mock。
- **架构测试**：ArchUnit 守护 core 禁 Spring Web/Boot、HTTP transport 与反向依赖 web，以及 Web
  domain 分包、分层、ownership、禁字段注入/Lombok。Spring Modulith 的 `WebModuleArchitectureTest`
  验证 Web 十二个业务域和 `config/exceptionhandler/replayfile/util` 四个支持模块的显式依赖、公开边界及循环，
  覆盖所有应用直接子包；各模块均为 CLOSED，根包和 named interfaces 是对外入口。
  user 的跨域契约仅在 `user.api`：`UserProfiles` 提供有限的资料查询、身份、可信登录同步与管理操作，
  `UserProfileSnapshot` / `WotbAccountIdentity` 提供值；四个消费者域只声明 `user :: api`。
  管理员资料检索仅传查询词、页码和大小，排序字段与方向由 user 模块内部拥有。
  user 的 service/dto/controller/repository/entity 保持模块内部，原 `UserProfileService` Bean 实现接口，
  HTTP DTO 与绑定/徽章逻辑仍由 user 拥有。`UserProfileApiTransactionTest` 验证实际 Boot 代理接线和事务语义，
  `MyHallOfFameRecordsControllerTest` 验证 snapshot 查询后的个人记录响应。
  `UserModuleIntegrationTest` 与 `ReplayModuleIntegrationTest` 分别验证 user、replay 模块的独立启动和公开边界；
  `WebModuleDocumentationTest` 从已验证的模块模型生成架构图与文档，输出至 `wotb-web/target/spring-modulith-docs/`。
  测试范围、生成命令与产物说明见 [`后端模块文档`](architecture/backend-modules.md)。
  模块图由源码 package-info.java 声明，Modulith core 只在测试 classpath，生产只引入 api 注解；不启用
  runtime/events/outbox。实际模块图与正反向架构夹具随 `mvn test` 执行，失败即构建失败。
  仅验证架构时，在 `java/` 运行
  `mvn -s settings.xml -pl wotb-web -am "-Dtest=CoreArchitectureTest,WebArchitectureTest,WebArchitectureRuleMutationTest,WebModuleArchitectureTest,WebModuleArchitectureMutationTest" -Dsurefire.failIfNoSpecifiedTests=false test`。
- 前端：Vitest + happy-dom（按需声明）；浏览器 gate 的命令与覆盖范围见 [`frontend/package.json`](../frontend/package.json) 的 `test:browser-*` scripts 与 [`frontend/scripts/`](../frontend/scripts/) 下的 gate 脚本。
- Replay/League/UI regression 必须补针对真实 invariant 的测试，而不是只验证函数被调用。
- **[PR 本地预检](development/pr-preflight.md)** 开工先 plan，开发中和提交前 quick，干净提交推送前显式 prepush。逐项说明未运行检查，推送后核对最新 head 的 Required Gate 和审查状态。prepush 是一次提交级检查，开发循环无需反复跑全量。
- **职责分层（Fast Feedback First）**：开发过程中 Agent 只跑 targeted / module / feature regression，不重复跑 repository-level full test；仓库级 full validation 由 PR CI 统一执行（authoritative gate）。仅在 Full-test 例外下才跑全量（用户明确要求 full test；改 Maven parent / dependencyManagement / plugin 配置、Node/Vite/Vitest 全局配置、跨 module 公共 contract、architecture rules、test infrastructure，或 build infrastructure 且 targeted 无法判断影响面；CI 不可用但需高置信验证或 affected scope 无法可靠确定；CI 前必须用 full suite 复现 / 排查，或安全上无法用 targeted/static 确认）；此时跑 `cd java && mvn -s settings.xml verify` / `cd frontend && pnpm test && pnpm run build`。
- `wotb-ai` 的真实 DeepSeek/provider probe 使用 `@Tag("ai-live")`，普通 `mvn test` 默认不执行；仅在明确选择 probe、清空 `-Dai.probe.excludedGroups=` 且通过环境变量提供 key 时手动运行。gateway mock、loopback 与 deterministic AI eval 仍属于普通测试。
- 涉及 Docker/部署时同时跑对应 Docker build 与 deployment smoke；Deploy 不重复运行测试套件。

---

## 专题文档

| 主题 | 文档 |
|---|---|
| 前端应用架构 / Replay Workspace / UI system | [`frontend/architecture.md`](frontend/architecture.md)、[`frontend/replay-workspace.md`](frontend/replay-workspace.md)、[`frontend/ui-system.md`](frontend/ui-system.md) |
| 回放解析管线 / Agent 产物身份 | [`architecture/replay-pipeline.md`](architecture/replay-pipeline.md) |
| AI 复盘架构 | [`architecture/ai-review.md`](architecture/ai-review.md) |
| Team AI Review | [`features/team-ai-review.md`](features/team-ai-review.md) |
| 地图鸟瞰 / 战局回放 | [`features/battle-playback.md`](features/battle-playback.md) |
| 战斗表现 / 回放数据字典 | [`reference/replay-data.md`](reference/replay-data.md)、[`features/league-rating.md`](features/league-rating.md) |
| 已确认解析字段 | [`reference/replay-parsed-fields.md`](reference/replay-parsed-fields.md) |
| 地图目录 | [`reference/maps.md`](reference/maps.md) |
| 名人堂 / 百场 / 三环 | [`features/hall-of-fame.md`](features/hall-of-fame.md) |
| League Rating | [`features/league-rating.md`](features/league-rating.md)、[`WotBTools_League_Rating_V6.md`](WotBTools_League_Rating_V6.md) |
| 积分赛 / 联赛直播 | [`features/tournament-points.md`](features/tournament-points.md)、[`features/league-broadcasts.md`](features/league-broadcasts.md) |
| bilibili 推荐 | [`features/bilibili-creators.md`](features/bilibili-creators.md) |
| Android 架构 / 发布 | [`android/architecture.md`](android/architecture.md)、[`android/release-process.md`](android/release-process.md) |
| 认证 / Keycloak | [`auth/wargaming-asia-deployment.md`](auth/wargaming-asia-deployment.md)、[`auth/keycloak-tx-bootstrap.md`](auth/keycloak-tx-bootstrap.md) |
| 观测运维 | [`operations/observability.md`](operations/observability.md) |
| 逆向协议与证据 | [`research/replay/README.md`](research/replay/README.md)、[`reference/replay-data.md`](reference/replay-data.md) |
| Tier X 车型资产 | [`assets/tier-x-models/README.md`](assets/tier-x-models/README.md) |

修改任何专项能力时，以对应专题文档 + 实际代码共同作为验收基线。

## 产品可观测性

Grafana 现有六个由 TF 管理的 dashboard：WotbTools Engineering Overview，以及五个产品 dashboard：Active users (home)、Feature usage、Android downloads、AI token usage 和 Backend error logs。客户端遥测使用有界的 `/api/observability/events` 契约；已认证活动需要仅在运行时提供的 `WOTB_OBSERVABILITY_HASH_KEY`。Yecao Alloy 同时采集 ai-service 日志。dashboard 删除或替换没有允许名单；datasource 删除仍受保护。可查询历史保留七天，Loki 异步删除，Docker 原始日志按大小轮转。精确计数、隐私、用量缺失与保留限制见 `docs/operations/observability.md`。

工程健康：Yecao `dev-metrics-exporter` 每 15 分钟刷新 GitHub 数据，使用内存快照，Prometheus 每 15 秒独立抓取。权威语义与恢复方式见[工程指标](architecture/engineering-metrics.md)。不提供开发者排名或生产力评分。

少数重要 business operation boundary 可使用 Spring Boot / Micrometer `@Observed` 显式 opt-in（当前为 `wotb.creator.avatar.upload`）。operation metric 名称、label 边界、`error_code` taxonomy 与四类 PromQL 见 [`operations/observability.md`](operations/observability.md)。不要给 Controller/Repository 重复注解，也不要对 Service 包做全局 AOP；Spring AI provider observation 保持 `ObservationRegistry.NOOP`。

回放分片定向测试：在 `frontend` 执行 `pnpm exec vitest run src/components/Replay3DPane.part src/components/BattlePlayback.integration.part src/scene/playbackScene.part`。各分片由 Vitest 独立发现。
