# Observability 运行手册

## 首要检查

Grafana：https://monitor.wotbtools.com。Home 为 **Active users**；所有 dashboard 默认显示北京时间最近 24 小时。选择 Today 表示本地自然日。永远不要把 No data 解释为已验证的零用量。

在 Yecao 上：

```bash
cd /opt/wotb
docker compose -f docker-compose.yml ps
docker compose -f docker-compose.yml logs --tail=100 alloy loki prometheus ai-service
```

在 TX 上：

```bash
cd /opt/wotb-tx/deploy
docker compose -p deploy -f docker-compose.yml ps
docker compose -p deploy -f docker-compose.yml logs --tail=100 alloy-tx business-api keycloak
```

Prometheus 必须有七个 UP job：wotb-backend（WireGuard `10.20.0.1:8088`）、ai-service、node-exporter、prometheus、loki、grafana、dev-metrics（工程 exporter `dev-metrics-exporter:9108`）。Node-exporter 只覆盖 Yecao；其他宿主资源视图使用既有 Komodo。Keycloak 没有 Prometheus job，也没有独立的管理端点契约；使用 OIDC discovery 与日志。

## Business API 指标压缩

独立管理端口 8088 上的 `/actuator/prometheus` 支持 `text/plain` 和 `application/openmetrics-text`。容器对这两种类型使用 2 KiB 默认压缩门槛。客户端接受 gzip 时检查 `Content-Encoding: gzip` 和 `Vary: Accept-Encoding`，请求 identity 或禁止 gzip 时仍可读取明文。8087 业务端口与管理 JSON 不在此设置范围内。

从 Yecao 经 WireGuard 检查同一格式的请求。下面只输出长度和协商状态，指标正文留在内存中。

```bash
python3 - <<'PY'
import gzip
from urllib.request import Request, urlopen

for encoding in ("gzip", "identity"):
    headers = {"Accept": "application/openmetrics-text", "Accept-Encoding": encoding}
    with urlopen(Request("http://10.20.0.1:8088/actuator/prometheus", headers=headers), timeout=10) as response:
        data = response.read()
        actual = response.headers.get("Content-Encoding", "identity")
        plain = gzip.decompress(data) if actual == "gzip" else data
        print(encoding, actual, len(data), len(plain), plain.rstrip().endswith(b"# EOF"))
PY
```

发布后核对 `up`、`scrape_duration_seconds` 和 `scrape_samples_scraped`（均限制 `job="wotb-backend"`）。分别统计发布切换期和稳定期，对比相同时间段的失败率、10 秒超时数与成功抓取的 p50、p95、p99。应用重启后已出现的标签组合会减少，应同时比较相近的样本量，并在 24～48 小时后复核。回滚按原业务镜像发布流程执行，告警规则和抓取配置保持不变。

## 活动或功能数据缺失

1. 确认客户端包含新的 telemetry producer；旧的 Web bundle/APK 无法发出这些事件。
2. 在 DevTools 中确认 `/api/observability/events` 返回 204。永远不要把 bearer header 或请求标识复制进工单。
3. 若 active-user 返回 503，确认 business-api 运行时配置了至少 32 个字符的 `WOTB_OBSERVABILITY_HASH_KEY`，且不要打印它。配置 repository 级 Actions secret，并按常规部署 owner。401 表示没有有效的已验证身份；不要绕过认证。
4. 检查 business-api 结构化日志中的 `event=product_telemetry`，再检查 TX Alloy → WireGuard → Yecao Loki。
5. 事件是尽力而为的；离线/被阻止的上传与关机都会造成少计。查询序列上限错误是显式失败，不是部分总体。在提高限额之前先检查 Loki 日志与查询成本。

```logql
{container_name="wotb-backend"} |= "event=product_telemetry " | json | line_format "{{.message}}" | logfmt
```

## 定位错误

打开 **Backend error logs**，选择时间/来源，然后输入字面关键词或 Error ID。功能行覆盖登录、HoF、积分赛、AI、客户端解析及其他错误。展开记录可查看 path、稳定 error code、来源 service 与安全的服务器诊断。客户端解析行是用户设备上报，不是服务器故障的证据。原始回放名称或异常文本被有意省略。

对于 Keycloak 回调，使用登录行加 Caddy/Keycloak 来源与 OIDC discovery；保留既有 deployment E2E auth-token 探针。永远不要为了让探针通过而降低 TLS 校验。

对于 AI，搜索 correlation/error ID 并跟踪 `ai_upstream_call_failed`、`ai_review_contract_failed`、`ai_review_recovery_triggered`、`ai_review_recovery_failed`、`team_review_completed`，以及安全的 `ai_review_error` 事件。这些事件来自 `container_name="ai-service"`，不是 backend stream。旧版 `ai_review_started/finished/failed` 生命周期名称没有 producer；不要依赖它们。

```logql
{container_name="ai-service"} | json | line_format "{{.message}}" | logfmt | event=~"ai_token_usage|ai_review_usage|ai_review_error"
```

## 下载与 token 问题

- Android downloads 统计 Web `/download/android` 页面最终「下载 APK」按钮点击，不统计后续 HTTP 200/206、网盘传输或安装。若缺少点击事件，确认新 Web bundle 已部署，并检查 `/api/observability/events` 与 backend/Loki 中的 `android_download_click`。
- AI 总量统计接收时刻的已知用量。平均值统计完成时刻的终态评审。在与 provider 账单比较之前先检查 usage-missing 调用；取消/超时会隐藏 provider 从未返回的计费用量。
- 页面浏览不是成功操作。回放解析按文件统计独立的启动与结果，而不是打开工作区。

## 保留与恢复

普通 telemetry stream 的可查询历史限制为七天；`{compliance="security"}` stream 保留 4560h（190 天），查询回看可到 190 天，但单次查询长度仍限制在 7 天。Loki 物理 compaction 是异步的；原始 Docker 日志仍按大小轮转，可能比查询窗口活得更久。不要声称严格的七天物理擦除，不要添加长期 telemetry 备份，不要删除活跃的 Docker 日志文件，也不要使用 `docker compose down -v`。

dashboard 变更通过 `infra/tofu/grafana` 与 observability owner workflow 应用。任何 dashboard 都可以无 allowlist 地删除/替换；datasource 删除仍然禁止。从 Git 恢复内容的方式是恢复声明并 apply 经评审的 plan，而不是覆写线上 state。部分 apply 需要先检查当前 state 并重新 plan；不要自动恢复旧 state。

生产验收：验证真实用户活动、一批十个回放文件的成功/失败/取消路径、页面重新进入、一次最终 APK 下载按钮点击及对应 telemetry event，以及 AI 已知/缺失用量。仅靠 deployment canary 不能证明这些用户流程。
## Battle Data Collector

Collector 是在线、匿名、尽力而为的旁路，不影响回放解析、Workspace 或 HoF。先部署带新增 Flyway 表的
Business API，再部署前端；旧前端没有请求，新前端遇旧后端 404 或关闭入口 503 也静默丢弃，无重试。
隐私与可信度边界由 [Replay Pipeline](../architecture/replay-pipeline.md#匿名-battle-data-collector) 拥有。

TX `business-api.compose.yml` 转发以下运行配置：

| 变量 | 默认值 | 生效范围 |
|---|---|---|
| `BATTLE_DATA_ENABLED` | `true` | false 时 503、零写入 |
| `BATTLE_DATA_PER_SOURCE_PER_MINUTE` | `60` | 每来源固定分钟请求额度 |
| `BATTLE_DATA_PER_INSTANCE_PER_MINUTE` | `3000` | 单进程分钟额度；不是部署级全局限额 |
| `BATTLE_DATA_MAX_SOURCE_KEYS` | `4096` | 来源 hash 内存状态上限 |

紧急停止写入时，在既有 Business API 重建环境设置 `BATTLE_DATA_ENABLED=false`，使用原有精确镜像 digest
和其余部署环境，通过 `bash /opt/wotb-tx/deploy/with-deploy-lock.sh <既有 business-api 重建命令>`
重新创建应用容器；确认实际容器 environment 为 false，匿名 POST 返回 503，DB 行数停止增长。
单纯 `docker compose restart` 不更新容器环境；配置不热刷新。后续正常发布若未继续传 false，会按默认重新启用。
该开关不停止旧浏览器中的 CPU 工作；旧请求可能已经提交，不能通过关闭入口撤回已提交数据。

停止前端计算需重新构建并发布：本地 Vite 设置 `VITE_BATTLE_DATA_COLLECTOR_ENABLED=false`；
Docker 构建使用 `--build-arg BATTLE_DATA_COLLECTOR_ENABLED=false`。默认构建启用；
现有发布流程未传该可选参数时仍采用默认值。新 bundle 在刷新后生效，不新增热配置 API。

站点管理员可以从 Battle Data 页面只读审查当前持久化数据及单场车辆；该页面的数量不含重复、拒绝、
限流或失败尝试，也不等价于 JVM counters。地图分布受审校与采集条件选择偏差影响，不应用作公开全地图统计。
3.22.0 之前的 APK 与未刷新的旧 bundle 仍按相反方向采集 `neptune`，first-write-wins 不会覆盖这些行；`client_version` 是游戏版本，无法据此区分新旧行，不要手工翻转。
无新记录只表示未观察到新的持久化行，不单独证明 Collector 故障；结合下列 metrics 与运行配置排查。

先查看 `battle_data_created_total`、`battle_data_duplicate_total`、`battle_data_rejected_total`、
`battle_data_rate_limited_total` 与数据库增长。rejected/rate-limited 增加时先核对版本、来源代理和配额，
不要以丢弃数据为由添加重试或放宽出生方向证据。未知地图跳过是预期行为。

匿名 dataset 默认长期保留，没有自动清理任务。确需按时间删除时先关闭接收、备份 Business PostgreSQL，
由操作者选择并核对 UTC cutoff，然后在数据库执行显式事务；不涉及 HoF 或回放文件。
以下仅展示 SQL 形状，执行前替换 cutoff 并确认 count：

```sql
BEGIN;
SELECT count(*) FROM battle_data_battle WHERE received_at < TIMESTAMPTZ '2026-01-01 00:00:00+00';
SELECT count(*) FROM battle_data_vehicle v JOIN battle_data_battle b ON b.id = v.battle_id
  WHERE b.received_at < TIMESTAMPTZ '2026-01-01 00:00:00+00';
DELETE FROM battle_data_battle WHERE received_at < TIMESTAMPTZ '2026-01-01 00:00:00+00';
-- 核对删除数量后 COMMIT；不符合预期则 ROLLBACK。
COMMIT;
```

子表由 FK ON DELETE CASCADE 同事务删除；应用回滚只关闭/revert Collector，不降级 Flyway、不删除表或 dataset。

## DSH 生产健康调查

Prometheus 将主配置、告警规则和健康检查脚本分别只读挂载。单独发布 AI 服务时，即使宿主部署目录被替换，已有 Prometheus 容器仍使用原来的三个文件。Prometheus 自身发布并重建后加载新版本。

Prometheus 每 15 秒评估 `wotb-production-anomalies`。当两个预期业务 job 中任一抓取失败持续 2 分钟，或某个 job 全部消失持续 2 分钟，分别产生不可达和缺测告警。核对抓取端和服务端可以区分二者。业务 HTTP 在同一组非探针 URI 上先按序列计算 5 分钟增量，再求和。Prometheus 的 `increase` 会按抓取间隔外推，报告中的请求增量可以是小数。以下为首版阈值。

| 告警 | 触发条件 | 证据和解释 |
| --- | --- | --- |
| WotbBackendHighErrorRate | 5xx 占比 >5%，至少 20 次请求，持续 5 分钟 | 保留 5xx 增量和请求增量。低流量时检查样本量。 |
| WotbBackendHighLatency | p95 >2 秒，同口径至少 20 次请求，持续 5 分钟 | 核对 histogram bucket。缺失或覆盖不足时，p95 无法判断。 |
| WotbAiQueuePressure | 同一抓取目标队列深度与工作中任务数均 >0，持续 5 分钟 | 代表积压持续存在。排查 worker 完成速率与依赖延迟。 |

**受管任务。** 从经审查的 Git 提交装载 `deploy/observability/production-health/`。在 DSH 内部任务登记该提交、官方 MCP 版本及安装摘要，任务入口是固定的 Linux 命令。运行时使用 Python 3.11 或更高版本，工作目录和程序由维护者管理，运行账号只写自己的状态目录与内部报告目的地。用一个私有定时器每 5 分钟运行一次，单实例，采集与调查保留 60 秒上限，只有可选模型步骤拥有额外时间。整轮程序上限 245 秒，systemd 在 250 秒超时，错过的轮次直接跳过。标准输出是一条 JSON，非零退出或超时应报告调查不可用。报告保存期限沿用已有内部目的地的短期策略。

```sh
python3 investigate.py --state-dir /var/lib/wotb-health/state
```

**systemd 装载。** 没有独立 DSH 调度平台时使用同目录的单实例模板。安装要求 Linux x86-64、systemd 255、IPv4、本机 DNS 存根和 cgroup BPF。不要同时启用两套调度。

1. 将 `investigate.py`、`health_contract.py`、`grafana_mcp.py`、`openai_analysis.py`、`mcp-tools.yml` 和已校验的 `mcp-grafana` 安装至 root 管理的 `/opt/wotb-health/`，仅二进制需要执行权限。登记来源提交并逐文件核对 SHA-256。
2. 以 0700 创建 `/etc/wotb-health/`。对 Grafana Viewer 令牌与专用 OpenAI Key 分别使用 `systemd-creds encrypt --with-key=host --name=名称 - 输出路径`，通过受保护的标准输入注入。名称分别为 `grafana` 和 `openai`，同名文件加 `.cred` 后缀，权限 0600。换机需重新注入。轮换时先验证新令牌，切换后撤销旧令牌。缺失指定的加密凭据可能阻止 systemd 启动。仅保留确定性功能时一并移除单元内 OpenAI 的 LoadCredentialEncrypted 和 Environment 两行。
3. 将 `wotb-health.service` 和 `wotb-health.timer` 安装到 `/etc/systemd/system/`，`journald@wotb-health.conf` 安装到 `/etc/systemd/`。执行 `systemd-analyze verify /etc/systemd/system/wotb-health.{service,timer}` 和 `systemctl daemon-reload`。任务使用动态用户和独立的私有状态子目录，拒绝直接访问 Docker socket、回环及私网数据源，DNS 例外为 127.0.0.53。验证网络限制生效后，先执行 `systemctl start wotb-health.service` 并核对报告。
4. 完成下文演练后执行 `systemctl enable --now wotb-health.timer`。用 `systemctl list-timers wotb-health.timer` 查下一轮，用 `journalctl --namespace=wotb-health -u wotb-health.service -o cat` 查内部报告。日志按天轮转，保留目标为 7 天、32 MiB，禁用 syslog 转发。启动失败另查系统日志。停用时执行 `systemctl disable --now wotb-health.timer` 并停止在途服务。

**模型判断。** 仅当配置 `WOTB_HEALTH_OPENAI_KEY_FILE` 且本轮有新调查时，将最多三个告警合并为一次 [OpenAI Responses 结构化输出](https://developers.openai.com/api/docs/guides/structured-outputs) 请求。仅传固定告警字段、窗口、阈值、数值、普通事件分类计数、版本核验状态计数及缺口。排队信号先按同一抓取目标配对等待数和执行数，再移除目标标识。缺失、重复或目标集合不一致时不发送该组数值。实测未见同一目标同时满足两个条件时也标记证据缺口。原始日志、主机标识、revision 和 digest 留在内部。使用 [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)（`gpt-6.2-sol`）。当本轮实际选中的调查里包含 `critical` 告警时，整个批次设置 `reasoning.effort=max`，其余批次使用 `xhigh`。未知、冷却和延后处理的告警不参与分档。关闭工具和响应存储，禁止重定向、重试和自动切换到其他模型。模型不能触发查询或修复。

每轮请求体上限 8192 字节，最多 25,000 个输出 token（含推理），子进程限时 180 秒，剩余时间不足 182 秒时跳过。持锁在发送前记账，同一状态目录滚动 24 小时最多 12 次尝试，失败也计入。不要清空 `model-attempts.json` 重置配额。项目级费用预算由 OpenAI 项目管理员另行管理。报告的 `model.name` 和 `model.effort` 标明目标模型与推理档位，`model.status` 标记预算耗尽、拒绝、超时或响应异常。仅接受同一模型和档位的完整结构化响应，跳过推理项，不记录推理内容。成功时附输入与输出 token 数，API 提供的 `reasoning_tokens` 已包含在输出中，不要重复计费。各项 `model_analysis` 是供人工核对的建议，有证据缺口时仅接受低置信度。模型失败保留确定性报告和冷却状态，不把建议作为执行指令。

Linux x86-64 运行环境使用官方 v2.4.0 的 `mcp-grafana_Linux_x86_64.tar.gz`，归档 SHA-256 为 `6758ec29de0c300f662a4c74682048e7ab34722515296095928dd0d9c9bfc01f`。先校验归档，再由维护者解压并设置只读安装路径。每次启动调查都核对可执行文件摘要、协议版本和实际工具清单。[官方发行包](https://github.com/grafana/mcp-grafana/releases/tag/v2.4.0)

为专用 Grafana Viewer 服务账户创建只读令牌，放入仅可信任务账号可读的凭据文件。为任务配置 `WOTB_HEALTH_TOKEN_FILE`、`WOTB_HEALTH_GRAFANA_URL` 和 `WOTB_HEALTH_MCP_BINARY`。Grafana 使用固定的受信 HTTPS 地址，隔离演练可走回环 HTTP。调查器以 stdio 启动固定的官方 MCP，允许的工具只有 `query_prometheus` 和 `query_loki_logs`。生产 datasource UID 分别为 `prometheus` 和 `loki`。模型只消费投影后的 JSON，在其执行环境关闭 shell、网络、文件访问与 MCP 工具。启动前从模型运行环境核对上述限制，尤其是原始 Grafana 路由与 Loki；普通 Grafana Viewer 在其他客户端仍可能查询整个单租户数据源，因此令牌和对应网络访问必须留在可信桥侧。私有运行环境无法提供边界时，调度保持关闭。

**读取与报告。** 第一个数据查询固定为 `ALERTS{alertstate="firing"}`，由可信桥直接调用 Grafana 的 Prometheus 数据源 instant API。官方 MCP v2.4.0 会为原生空向量额外读取标签，使用固定首查可以保证空告警只向数据源发出一次读取。后续证据通过 stdio MCP 取得。Loki 的索引开销预检和空结果统计使用相同的流选择器与时间窗，共享该次证据读取的 5 秒时限。空向量返回 `no_alerts`。认证、超时及协议错误返回 `monitor_unavailable`。当报告为空时还要关注独立的规则组与抓取健康检查。未知告警登记稳定指纹供维护者与内部告警列表核对。每轮最多深查三个告警，每个最多两次指标读取、一次普通事件读取和一次实例版本读取。默认回看 15 分钟，上限 30 分钟。每次读取上限 5 秒。日志最多 50 条，投影上限 16 KiB。报告中的 target 是脱敏抓取目标标识。Business API 和 AI 部署在各自的部署锁内等待就绪，再核对运行容器的 image ID、镜像仓库 RepoDigest 和内置 BUILD_COMMIT。应用通过只读挂载的 `/run/wotb/deployment-facts/<hostname>.properties` 核对进程身份并输出 `wotb_deployment_timestamp_seconds`，同一容器重复验证保留原部署时间。版本列出每个可观察实例的部署时间、观测时间、revision、digest 和来源。抓取过期、身份缺失或冲突时查部署 owner；混合版本按实例核查。时间接近一次发布仅提供调查线索。

手动运行生产部署脚本时，在宿主准备 Python 3，暂存与该次发布同版的 `deploy/record-running-deployment.py`。TX 的 `deploy/tx/` 和 Yecao 的 Compose 输入均按原发布目录结构暂存。Business API 传入已核验的 `TX_BUSINESS_API_IMAGE_REF`，AI 传入构建流程冻结的 `WOTB_AI_DEPLOY_DIGEST`，两者均使用同次发布的 `WOTB_DEPLOY_CONFIG_SHA`。

### AI 调查报告看板

在 Grafana 打开 [AI 调查报告](https://monitor.wotbtools.com/d/wotbtools-ai-investigations/ai)，默认显示北京时间最近 24 小时。先看最近巡检和回执数，再在异常记录中按服务、状态、类型筛选。表格每行是一次**进入**状态的历史记录，级别表示正式触发时的严重程度。规则每 15 秒评估一次，按相同告警标签与前 15 秒对比，不将连续样本累计成多次异常。已在所选范围开始前进入的状态不重复计数。历史断档后重新出现可能计为一次新进入，不能用它推断故障次数或持续时长。

- 待确认（pending）只从 Prometheus 读取，不会触发 AI。持续满足条件后进入正式告警（firing）。五分钟巡检、冷却、轮转与短时恢复都会影响实际调查数。
- 调查报告按告警计数，AI 成功调用按通过校验的批次计数。模型未返回时仍可阅读规则建议。若调查报告数为 0，详情区的 No data 表示该范围没有调查。若最近巡检也无数据或明显过期，先排查数据链。巡检异常区也包含手动试跑。
- 报告仅展示规则、阈值、数值、证据缺口提示、模型结论与人工建议。原始记录仍留在独立 journal。受信任的汇总程序仅向 Loki 普通流写入白名单字段，使用固定标签 `{job="wotb-health",component="investigations"}`。只有原始调查进程持有 Grafana 和 OpenAI 凭据。

**安装与排查。** 从同版 `deploy/observability/production-health/` 将 `publish_reports.py` 放入已有的 `/opt/wotb-health/`，复用 `health_contract.py`。将 `wotb-health-report.service`、`wotb-health-report.timer` 装入 `/etc/systemd/system/`。摘要服务通过只读挂载读取独立日志，隐藏其他系统日志和凭据，不改调查服务的网络边界。若本机 Docker DNAT 需要，核对 Loki 端口与容器地址，仅在 `wotb-health-report.service.d/loki.conf` 的 `[Service]` 下补充对应的单个 `IPAddressAllow=<Loki IPv4>/32`。重建 Loki 后重新核验地址。禁止放行整个容器网段。

执行 `systemctl daemon-reload`、`systemctl start wotb-health-report.service`，确认实际写入和数据源可读后执行 `systemctl enable --now wotb-health-report.timer`。每 5 分钟同步一次，计划触发时间比巡检启动晚约 75 秒。推理尚未完成的报告会在写入日志后的下一周期补齐，首次读取近 7 天内仍留存的巡检记录。按时间顺序补传，每批跨度小于 30 分钟且不超过 64 条。每批仅在 Loki 返回 204 后持久化推进 `/var/lib/wotb-health-report/last-us`。收到确认并保存进度后才发送下一批。重试保留原时间戳，避免跨小时重发超出 Loki 乱序窗口。不要手动清空进度文件。超过 10 分钟未更新时，分别检查两个定时器、`journalctl -u wotb-health-report.service`、Loki 就绪与网络地址。停用该同步单元不影响原调查任务。回退看板时移除新增声明，走正常 OpenTofu 发布，不删除日志或监控卷。

**演练与灰度。** 在隔离 Linux 主机运行 `bash deploy/test-production-health.sh`，检查双哨兵和两轮触发、持续、恢复的调用轨迹。CI 中的部署身份测试独立核对运行镜像与管理指标。首次启用前由 DSH owner 在保留窗口内回放候选规则，记录同口径分母、触发时段和误报，在受控端比对当前服务实例与报告。保留 UTC、规则与任务提交、MCP 版本及脱敏结果。确认同一调查身份能看到普通哨兵且看不到独立控制身份已确认存在的安全哨兵。确认后开启调度；公开回执只放脱敏汇总。生产 DSH 的实际绑定、灰度日期和运行证据由该环境 owner 登记。

**回滚。** 停止 DSH 周期任务并撤销专用令牌。规则或挂载异常时由 observability 发布流程恢复上一版，重新检查七个抓取 job、七个看板与 Loki 留存。版本记录异常时停止投影并按未知处理，保留审计记录。

## 校验脚本契约与 gate 分层（canonical 摘要）

- **Gate 分层**：blocking production health 只有 Yecao `ai-service` readiness
  （`http://10.20.0.2:8089/actuator/health/readiness`）；观测栈（Prometheus、Loki、Alloy、
  Grafana、datasources、dashboards、metrics 与 log ingestion）是 non-blocking——
  Yecao 观测失败只输出 `OBSERVABILITY DEGRADED`。
- `deploy/verify-observability.sh` 必须 fail-closed；deploy orchestration 负责把失败记录为
  degraded，而不是用 `|| true` 改写 verifier 语义。
- `deploy/grafana-api-request.sh`：Grafana 生产 API 校验的执行位置是 Yecao 观测网络
  （`wotb_internal`）中的**一次性 disposable Alpine 3.22 容器**（`docker run --rm`，
  不依赖已退役的 Yecao `wotb-backend`，也不在 TX 业务后端容器内执行）——那里只有
  BusyBox `wget` 可用。调用方只传 `/api/...`，helper 在该容器内唯一拼接 Grafana
  hostname 并生成 `Authorization: Basic` header（不得把密码放 URL、命令输出或日志）；
  datasource health 的唯一成功值是 JSON `status=OK`。CI runtime smoke 在 Alpine 3.22 中
  验证正确凭据通过、错误凭据失败，防回退到 GNU-only `wget` 参数或 double URL prefix。
- **Loki canary**：emitter 启动前固定 `start`，重试时只推进 `end`；响应必须是
  `status=success`、至少一个 result stream、至少一个 values 样本并包含 marker。Keycloak
  canary 是加入 `wotb_internal` 网络的独立 Alpine emitter，只验证 Alloy 的 ownership
  采集路径，不得把 Keycloak 镜像当 shell 执行。
- **Keycloak runtime smoke**：`deploy/test-keycloak-runtime.sh` 独立验证运行时契约——自定义
  镜像必须以 `start --optimized` 启动，保留 PostgreSQL 与应用 OIDC discovery；不启用/暴露
  management health/metrics 端口，且不得出现启动时 Quarkus augmentation。启动日志必须报告
  **运行镜像自身注入的** build commit（`runtime-contract`＝脚本自建一次性镜像，或 40 位源码
  SHA＝已发布生产镜像），期望值从容器 env 推导。main push 上 `.github/workflows/keycloak.yml`
  的 `smoke` 验证 published digest；PR 上 `ci-keycloak.yml` 的 `keycloak_runtime` 跑真实 Docker
  smoke。
- **Alloy `stage.match` 转义**：Alloy Android 下载 `stage.match` selector 使用 LogQL 安全的
  `[.]`，禁止回退到会触发 `invalid char escape` 的 `\.` 写法。
- **排障入口**：Yecao 宿主 `ssh -i "$env:USERPROFILE\.ssh\wotb_vps_deploy"
  -o IdentitiesOnly=yes root@45.136.14.101 -p 58361`，`docker logs ai-service --tail 100`；
  业务后端日志在 TX。也可运行仅 `workflow_dispatch` 的
  `.github/workflows/prod-diagnostics.yml` 只读采集同一批日志。
