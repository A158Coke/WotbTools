# CI 供应链加固基线

本文是 CI / supply-chain 加固的**当前状态与例外清单**（不是总账）：policy、pin 状态、
provenance 覆盖与各例外的理由。改动任何一条前先改这里。

## 1. Action pinning

**Policy**：`.github/workflows/*.yml` 里全部第三方 `uses:` 均已 pin 到 40-hex immutable commit
SHA，建议行尾附 `# v<版本>` 注释维持版本可读性（部分 workflow 如 `android-stage.yml`、
`android-publish.yml` 等尚未补全行尾注释）。第一方复用 workflow（如 `./.github/workflows/ci-*.yml`、
`./.github/workflows/android-*.yml`）**不 pin**——它们是仓库内文件，随提交天然不可变；PR CI 的
workflow 文件取自 merge ref，不存在 tag 漂移面。

- 契约守卫分布于两处脚本：
  - `scripts/ci/test-workflow-contract.sh` 锁核心 pin 形态：`dorny/paths-filter@[0-9a-f]{40}`、
    `actions/checkout@` 40-hex SHA，以及 `tx-runtime-check.yml` 中的 `appleboy/scp-action@[0-9a-f]{40}`
    与 `appleboy/ssh-action@[0-9a-f]{40}`；并调用 Android 契约检查脚本。
  - `scripts/ci/test-android-workflow-contract.py` 校验 Android 发布 workflow 契约：断言
    `android-stage.yml` 仅声明一次 `actions/setup-node@`、`android-publish.yml` 的
    `appleboy/scp-action@` 上传步骤、`android-release.yml` 各 job 精确 `permissions`，以及
    `workflow_call` 委托与步骤脚本清单。
- 升级 action 版本的流程：改 tag 注释与 SHA 一起提 PR（用 `git ls-remote` 取
  `refs/tags/<ver>^{}` 的 peeled commit）。

## 2. Permissions

全部顶层 workflow 均显式声明了 `permissions`；3 个 `workflow_call` 复用文件
（`android-stage.yml`、`android-publish.yml`、`android-publish-gate.yml`）不独立声明顶层
`permissions`，其权限由调用方 `android-release.yml` 的对应 job 显式授予（其余复用 workflow 如
`ci-*.yml`、`zero-debt.yml` 均显式声明 `contents: read`）。

**写权限清单**（未列出的 workflow 均为只读权限；例如 `gitee-mirror.yml` 仅声明 `contents: read`，
写入 Gitee 使用 `GITEE_TOKEN` secret）：

| Workflow / Job | 写权限 | 理由 |
|---|---|---|
| `android-release.yml` `stage` job | `contents: write`、`id-token: write`、`attestations: write` | 创建 release tag，并为 `android-stage.yml` 的 APK build provenance attestation 换取 OIDC 证明（见 §3） |
| `asset-origin.yml` `mirror_gitee` job | `contents: write` | 推送派生的 GitHub `asset-origin` 指针分支 |
| `update-{tankopedia,equipment,crew-skills}.yml` | `contents: write`、`pull-requests: write`、`actions: write` | 提交同步数据分支、创建/更新 PR，并显式触发该分支的 CI workflow |
| `android-auto-publish.yml` | `actions: write` | stage 成功后自动触发 `Release / Android` publish dispatch |
| `ai-service.yml` `build` job、`keycloak.yml` `build` job、`observability.yml` `observability` job | `packages: write` | 推送对应服务镜像至 GHCR |
| `cleanup-images.yml` | `packages: write` | 清理旧 GHCR 镜像版本 |
| `codeql.yml` `analyze` job | `security-events: write` | 上传 SARIF 到 code scanning |

## 3. Artifact provenance

**APK**：`actions/attest-build-provenance` 步骤位于 `.github/workflows/android-stage.yml`，
由 `android-release.yml` 的 `stage` job 调用并授权（`id-token: write` + `attestations: write`），
对已签名 release APK 生成构建来源证明。验证：

```bash
gh attestation verify <apk-file> --repo A158Coke/WotbTools
```

结果绑定 source commit 与 producing workflow run；docker 镜像走 TX 内网
digest-pinned 分发（`repo@sha256:<digest>`），不在 GitHub attestation 面内。

## 4. CodeQL SAST

`.github/workflows/codeql.yml`：Java（build-mode: none）+ JavaScript/TypeScript 双矩阵，
push main + 每周计划 + 手动 dispatch。**observe 阶段**：finding 只进 code scanning UI，
不进 required gate（稳定低误报后再评估是否接入）。

**受控 canary**：`scripts/codeql-probe/js-probe.js` 是刻意注入的注入模式（纯 Node 侧，
无消费方），其 `js/code-injection` alert 必须持续存在于 code scanning alerts——它是
「扫描真实工作」的持续证据；alert 消失 = 扫描链路断裂，先查 workflow 再查 query 套件。
扫描排除面：`frontend/dist/**`、`contracts/http/generated/**`、`frontend/src/api/generated/**`、
archfixture 测试资源。

## 5. TX digest-pinned 发布车道

- business-api 与 frontend 是 digest-pinned 车道：GitHub 只确定 release source/输入，
  Gitee 是唯一生产 Git 来源；TX 从 exact SHA 本机构建，生产 Compose 必须消费
  `repo@sha256:<digest>`（由 `TX_BUSINESS_API_IMAGE_REF` / `TX_FRONTEND_IMAGE_REF`
  提供），**禁止回退 `latest`**。尚未迁移到 digest pin 的 owner（Keycloak / AI service）
  仍沿用 `latest` freshness 契约。
- TX registry prefix 必须从 `vars.TCR_REGISTRY/TCR_NAMESPACE` 显式传给 host 脚本，
  不依赖默认 namespace；TX 镜像只用 TCR，Yecao 镜像只用 GHCR。
- **Immutable reuse 判定按 release lane 归属**：仍在 GitHub runner 发布镜像的 owner
  枚举 tag 必须走 `deploy/list-image-tags.sh`，只有 registry 明确返回 `NAME_UNKNOWN`
  才按首次发布继续；TX 本地构建的 business-api/frontend 由 `build-*-from-gitee.sh`
  的 `lookup_remote_digest` 解析 immutable tag → digest。两条路径都必须把
  401/403/5xx/网络/DNS 视为 fatal，禁止用 `... || true` 把 registry 故障伪装成
  「镜像不存在」。
