# WotBTools 文档索引

> 本索引的唯一职责：**今天该读哪份文档？**

## 文档分层与权威归属

持久文档按用途分层，任何改动都不得把「改动故事」写进 canonical 文档：

- `HISTORY.md`：**仅产品/业务演进**——用户可见或商业能力为何引入、变化、退役，以及产品方向决策。不是技术架构史。
- `docs/architecture/TECHNICAL_EVOLUTION.md`：**仅技术演进**——架构迁移、数据流/权威归属变化、基础设施与拓扑、身份模型、被引入又退役的技术方案。不是产品 changelog。
- **当前状态文档**：`README.md`、`docs/DEVELOPER_GUIDE.md`、架构现状文档、功能契约、运维 runbook、认证文档、Android 文档、前端文档、`docs/reference/**`、`contracts/**`，以及 `.agents/skills/**` / `.agents/playbooks/**`。它们只描述合并后的当前系统；维护者打开任一份都应能假设「这就是 WotBTools 现在的工作方式」。`README.md` 是仓库唯一当前 canonical README；不维护英文镜像副本。
- **例外**：
  - `docs/research/**`：实验、逆向证据、被否证假设与样本来源；证据史本身就是目的，但不得把已退役架构描述成当前生产状态。
  - `docs/current-plan.md`：ephemeral 当前已批准任务状态（gitignore），不是架构/行为权威。
  - `docs/android/releases/**`：**临时版本化发布记录**，豁免当前状态要求；其中 `## 更新内容` 是 `version.json:releaseNotes` 的作者入口，发布链从 immutable tag target 读取。待 GitHub Release / tag / APK / `version.json` 的发布记录迁移落地后删除；在此之前，发布引用的记录不得删除。
  - `docs/announcements/**`：**已发布用户公告快照**，豁免当前状态要求；保留发版当时的用户可见变更记录，不作为当前功能或主题状态权威。
- **future-only 内容不持久化为 repository docs**：属于当前 approved task → `docs/current-plan.md`；已经是明确独立 follow-up → GitHub Issue；其它 uncommitted / speculative wishlist → 删除，不保存。不得为 wishlist 新建 future/backlog/ideas 类文档，也不得塞进历史或 current-state owner。
- **更新文档 = 描述结果状态，不是追加变更日记**：行为从 A 变成 B 再变成 C 时，canonical 文档只写「系统使用 C」；A/B 只在不写就会丢失产品/技术决策理由时分别进入 `HISTORY.md` 或 `TECHNICAL_EVOLUTION.md`，否则删除。禁止在 canonical 文档写「本 PR / 本次 / 审查基线 / Step / review P1 / 当前候选 / 未来 Kx / 以最终实现为准 / 迁移完成」等实现过程叙事。
- **存量偏差过渡**：本治理规则首次进入仓库之前已经存在、且未被当前变更触及的 current-state / 历史文档偏差，在对应偏差被实际修复或登记为例外前按整改债务保留；新增或修改的持久文档必须满足本规则。

语言规范、current-plan 引用门禁与禁用历史堆放目录是三条 BLOCKER：持久开发者 / 维护者 / 运维文档正文使用简体中文（类名、函数/类型名、源路径、API path、HTTP method、配置 key、error code、enum、event、schema 字段、命令、外部产品名与上游原文保留规范英文）；永久源码、配置、文档不得把 `docs/current-plan.md` 当作架构/行为权威；禁止 `archive/`、`old/`、`legacy-docs/`、`historical/` 等历史堆放目录与 “Historical” 标签。current-plan 引用门禁与历史堆放目录由 `scripts/ci/check-repository-hygiene.sh` 在 PR gate 强制（结构性例外见 `is_current_plan_allowlisted()`）；语言规范由 review-with-docs 复核。

## 入口

| 文档 | 何时读 |
|---|---|
| `DEVELOPER_GUIDE.md` | 找环境、构建、结构或架构时读取相关章节；全仓接手 / onboarding / architecture-wide 任务全文 |
| `frontend/local-testing.md` | **本机全功能测试 runbook**：起环境（Agent 引擎 / 资产面 / 认证门禁）、自检探针、故障对照、自动化门禁时（本机测试最先读） |
| `frontend/local-production-dev.md` | 本地前端连接生产后端 / Keycloak 链路与安全边界时 |
| `../.agents/playbooks/ui-design-review.md` | 用 Refactoring UI + Apple Design 进行 UI 设计或只读 Design Audit；查看可直接使用的模式、输入和输出标准 |
| `../README.md` | 了解当前产品是什么、功能与工程取舍 |

## 开发与性能

| 文档 | 何时读 |
|---|---|
| `development/aoci-code.md` | 在维护者本机接入 AOCI-CODE、构建/验证 AI 认知索引、检查 MCP 配置及索引回滚边界时 |
| `development/contribution-map.md` | 想加新功能、找后端/前端/契约入口或判断贡献点归属时 |
| `development/pr-preflight.md` | 运行 PR 本地预检（`plan` / `quick` / `prepush`）入口、本地环境准备与命令清单时 |
| `development/ai-virtual-thread-benchmark.md` | 运行真实 provider 的 Platform vs Virtual blocking-call A/B 时 |

## 架构

> 这一节描述当前架构；技术历史在 `architecture/TECHNICAL_EVOLUTION.md`。

| 文档 | 何时读 |
|---|---|
| `frontend/architecture.md` | 改 Vue 应用壳、路由、依赖方向或状态 ownership 时 |
| `frontend/replay-workspace.md` | 改 Replay Workspace capability、selection 或 dataset 边界时 |
| `frontend/ui-system.md` | 改 UI Profile、token、layout primitive 或响应式规则时 |
| `frontend/design-language.md` | Design Contract：改界面前定位相关章节，查带稳定 ID、强度与验证方式的颜色 / 字号 / 间距 / 组件 / 选择控件 / 状态 / 文案规则 |
| `frontend/tank-catalog-assets.md` | 改车辆目录图标、国别旗、封面裁剪、类别派生与 CN 素材契约时 |
| `architecture/TECHNICAL_EVOLUTION.md` | 查技术架构决策、authority / boundary、分布式 Replay 与双云拓扑的 canonical 技术演进时（历史，不是当前契约） |
| `architecture/backend-modules.md` | 查 `wotb-web` 的 Spring Modulith 模块边界、模块集成测试与架构文档生成方式时 |
| `architecture/ai-review.md` | 改 AI 复盘 / 证据链 / prompt / 双 Call / 结构化团队结果（`TeamAiReviewResult`）时 |
| `ai-coach/README.md` | 改团队 AI 复盘或随机战个人复盘的战术判定规则（Coach Lab 争霸赛复盘规范、随机战个人复盘规范、RULE-001–020、案例索引、版本车辆定位）时 |
| `architecture/replay-pipeline.md` | 改客户端回放管线（上游 Rust Core WASM → 批次计算 / 导出 / 2D）、名人堂客户端事实或匿名 Battle Data Collector 时 |
| `architecture/battle-timeline.md` | 改 battle timeline 事件模型 / 时间轴聚合时 |
| `architecture/http-contracts.md` | 改 HTTP OpenAPI 契约、生成 transport 或 runtime schema 时 |
| `architecture/engineering-metrics.md` | GitHub engineering exporter、classification、freshness 与 Engineering Overview |
| `architecture/grafana-opentofu.md` | 改 Grafana OpenTofu API 管理方式时 |
| `architecture/opentofu-postgres-keycloak.md` | 改 TX Keycloak PostgreSQL OpenTofu root、state 或本地执行边界时 |
| `architecture/opentofu-postgres-business.md` | 改 TX Business PostgreSQL OpenTofu root、state、ownership 或本地执行边界时 |
| `architecture/tankopedia-reference-data.md` | 改 Tankopedia reference data 同步 / 单一来源时 |
| `api/error-contract.md` | 新增/修改 API error code、Security 401/403、前端错误展示或 traceId 时 |

## 功能契约

| 文档 | 何时读 |
|---|---|
| `features/onboarding.md` | 改新手引导、匿名官方示例、引导版本与账号完成记录时 |
| `features/battle-playback.md` | 改地图鸟瞰 / 战局回放 / 双层坦克标记时 |
| `features/battle-playback-hp-authority.md` | 改战局回放 HP 权威来源 / settlement 优先级时 |
| `features/hall-of-fame.md` | 改名人堂时 |
| `features/user-profile.md` | 改 Profile、WoTB 账号绑定/验证、WG 登录同步或「用回放验证」时 |
| `features/tournament-points.md` | 改积分赛规则、截图识别、共享草稿、正式榜单、修正或证据生命周期时 |
| `features/league-broadcasts.md` | 改全服联赛直播回放目录、同页管理、季赛／分类／根节点与回放时 |
| `features/bilibili-creators.md` | 改 bilibili UP/优秀作品推荐、类型隔离、手动星级、站点头像/封面、实力评估或管理权限时 |
| `features/team-ai-review.md` | 改团队复盘产品语义时 |
| `features/league-rating.md` | 改训练赛/联赛评分（League Rating）公式 / 模式 / 完整性门槛 / 导出时 |
| `WotBTools_League_Rating_V6.md` | 改 League Rating V6 批次 pooled sum/count 算法 / 回放解析「算法说明」入口正文时 |

## 研究证据

> 本目录刻意保留实验、被否证假设与证据来源；其中已退役架构不作为当前生产描述。

| 文档 | 何时读 |
|---|---|
| `research/replay/README.md` | 进入 replay protocol 逆向研究前；按其中权威读取顺序继续读 |
| `research/replay/WOTB_REPLAY_PROTOCOL_11_19_BILINGUAL_COMPLETE_REFERENCE.md` | 查 11.19 replay protocol 中英双语顶层权威参考时；与英文旧综合参考冲突时优先读它 |
| `research/replay/protocol.md` | 逆向 data.wotreplay 包类型 / 协议时 |
| `research/replay/assault-base-state.md` | 查 11.20 Assault wrapper8/root8 字段解析、raw/canonical 边界与受控样本证据时 |
| `research/replay/turret-direction.md` | 查炮塔相对方向证据时 |
| `research/replay/visibility.md` | 查可见性 / 点亮证据时 |
| `research/replay/capture-probe.md` | 查占点时间线探测结论时 |
| `research/maps/3d-playback-client-map-research.md` | 查 3D playback 客户端地图研究时 |
| `research/tier-xi-mechanics.md` | 查 XI 车辆机制客户端字段核对、副武器弹药与配置面板验证证据时 |
| `research/testing/2026-11-11-retest-report.md` | 查测试效力复测、源码文本断言分类与探针基线时（替代 `2026-11-test-effectiveness.md` 作为当前参照） |
| `research/testing/2026-11-test-effectiveness.md` | 查早期测试检测力、变异得分与文本断言审计证据时（当前参照见 `2026-11-11-retest-report.md`） |
| `research/testing/3d-perf-728/research-report.md` | 查 3D 回放性能研究、跟随视角 CPU 复测与批量切场实验证据时 |
| `research/testing/admin-contract-808/README.md` | 查管理页设计契约逐条核验记录与对照样本时 |
| `research/broadcast-seed-2025-2026/README.md` | 查 2025–2026 联赛回放初始化核验快照与暂缓明细时 |
| `research/armor-heatmap-711.md` | 查 KRV 续飞噪点根因、固定像素 GPU/CPU 对照和回归边界时 |
| `research/armor-inspector-mixed-color-investigation.md` | 查装甲检视器 KRV 跳弹投影区混色带几何根因与复现证据时 |
| `research/armor-inspector-he-damage.md` | 查 Armor Inspector HE 伤害公式、首面 3× 规则、R 内采样域与实验归档时 |

## Android

| 文档 | 何时读 |
|---|---|
| `android/architecture.md` | 改 Android 运行时（GeckoView / 本机 LocalRuntimeServer）、native bridge 或启动流程时 |
| `android/replay-intent.md` | 改 Android 外部回放交接 / pending replay 消费时 |
| `android/release-process.md` | 改 Android 发布流程或版本门禁时 |
| `android/version-manifest.md` | 改 APK version manifest / update contract 时 |
| `android/delta-replay.md` | 查 Android 正式 APK 差分补丁离线回放实测与 staging 核验时 |

## 运维

| 文档 | 何时读 |
|---|---|
| `operations/observability.md` | 监控 / 日志 / Grafana / 保留策略 / 排障时 |
| `operations/observability-runbook.md` | 生产观测链路排障和人工 runbook 时 |
| `operations/business-postgres.md` | TX Business PostgreSQL runtime/OpenTofu ownership、凭据、备份/恢复与当前运行验证时 |
| `operations/opentofu-local-state.md` | OpenTofu owner-host persistent local state、bootstrap/adoption 与备份时 |
| `operations/security-log-retention.md` | 安全日志 190 天留存边界、脱敏规则、合规查询与投诉举报渠道（公安自评估事实源）时 |
| `operations/ai-evaluation.md` | 运行 / 复盘 AI evaluation 运维流程时 |
| `operations/agent-asset-origin.md` | 部署/更换 Agent 3D 静态资产源（GLB/地图/坦克数据）时 |
| `operations/android-agent-consumers.md` | 核验 Android APK 对远端 Agent 资产源（Alibaba / 旧 COS）的消费范围与退场边界时 |
| `operations/ci-supply-chain.md` | 查 CI 供应链加固基线、Action SHA pin、SAST（CodeQL）与例外清单时 |
| `operations/league-broadcast-covers.md` | 配置联赛直播封面 COS、权限、上传失败和孤立对象回收时 |
| `operations/sponsor-runtime-content.md` | 更新/轮换赞助收款码、关闭赞助入口，或排查「赞助页显示暂未配置」时 |
| `operations/ai-service.md` | Yecao 独立 AI 服务的生产运行、私网边界与健康验收时 |
| `operations/komodo-public-ingress.md` | Komodo 控制平面公网入口 ownership、DNS/TLS/Caddy、验证与回滚时 |
| `operations/komodo-periphery.md` | Komodo Periphery agent（Yecao / TX1 / TX2）owner、一套 lifecycle + 多宿主 profile、二进制 pin、身份文件、凭据生命周期、三把宿主锁、TX2 WireGuard MTU 1380 前置条件与恢复时 |
| `operations/app-worker-bootstrap.md` | 从空 Ubuntu 24.04 amd64 主机接入 WireGuard、Komodo 和 Loki，预览、验证与 SSH 失联恢复时 |
| `operations/komodo-server-lifecycle.md` | 新增/迁移/下线服务器、Komodo Stack/Deployment/容器迁移、持久数据 inventory/cutover/rollback 时 |
| `operations/komodo-resource-sync.md` | 声明式 Komodo 资源层 `infra/komodo/resources/**` ownership、ResourceSync `wotbtools-main` 安全设置、Server 期望状态、手工 bootstrap、可逆 drift 验证与只读 diff → 人工 apply 流程时 |
| `operations/tx-service-plane.md` | TX1 WireGuard service plane：current placement matrix、K7C TX1+TX2 Frontend pool、loopback 管理、canonical endpoint contract、runtime gate 与 rollback 值时 |
| `operations/komodo-k7c-frontend-cutover.md` | 当前 TX1 / TX2 Frontend 双实例生产拓扑、发布 ownership、运行时内容归属与回滚边界时 |
| `operations/tx2-production-worker.md` | TX2 production worker 与 Frontend replica：独立 host 前置条件、Compose/镜像/凭据生命周期、K7C 双实例 ownership 边界、fail-closed 矩阵与从零重建流程时 |

## 参考

| 文档 | 何时读 |
|---|---|
| `reference/replay-data.md` | 深入回放格式 / 字段 / protobuf 结构时 |
| `reference/replay-parsed-fields.md` | 查已确认字段含义时 |
| `reference/maps.md` | 加地图素材 / 查内部 code ↔ 展示名映射时 |
| `assets/tier-x-models/README.md` | 改 Tier X 专属车型系统 / 资产交接 / 生成资产时 |
| `assets/tier-x-models/information-loss-audit.md` | 审查 Tier X 资产生成信息损失或渲染保真时 |
| `assets/tier-x-models/svg-generation-spec.md` | 生成/修复车型资产（WebP bake）时（唯一全局规则） |
| `assets/tier-x-models/tier-x-inventory.md` | 查 Tier X 清单 / baseModelKey / 参考链接时 |

## AI 工程

| 文档 | 何时读 |
|---|---|
| `ai-eval/feedback-checklist.md` | 登记 AI 复盘评估反馈时 |
| `ai-lessons/*.md` | 查阅 AI 复盘经验教训时（对应 `java/wotb-ai/src/test/resources/ai-eval/cases/*.json` 与 `ai-eval/feedback-checklist.md`，区别于 `ai-coach/casebook.md` 引用的外部 Coach Lab 目录） |

## 项目历史

| 文档 | 何时读 |
|---|---|
| `../HISTORY.md` | 查产品/业务能力为何引入、变化或退役，以及产品方向决策时（产品历史，不是当前契约） |
| `architecture/TECHNICAL_EVOLUTION.md` | 查技术架构、数据流、authority、身份模型与生产拓扑的演进时（技术历史，不是当前契约） |

## 认证

| 文档 | 何时读 |
|---|---|
| `auth/wargaming-asia-deployment.md` | 改 WG 登录身份 / 安全契约、上线或排障时 |
| `auth/keycloak-login-theme.md` | 改 Keycloak 登录页主题或 realm theme 配置时 |
| `auth/keycloak-mapper-guide.md` | JWT 缺 claim / 改 claims 时 |
| `auth/keycloak-tx-bootstrap.md` | TX 新 Keycloak realm / IdP 启动与凭据交接时 |
| `auth/keycloak-admin-user-search.md` | 改 Keycloak Admin 用户检索 / Admin Users 分页与 IdP 过滤时 |
| `auth/web-qq-diagnostics.md` | 排查 Web QQ 登录故障（`cookie_not_found` 取证清单与 SPA 诊断事件 schema）时 |

## 测试

| 文档 | 何时读 |
|---|---|
| `test/test-framework.md` | 了解测试框架约定时 |
