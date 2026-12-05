# Team AI review evaluation

## 默认 CI / 本地测试

默认测试只运行 deterministic contract、synthetic prompt harness 和真实回放 offline harness，不访问任何外部模型，也不需要 `AI_API_KEY`：

```powershell
mvn -f java/pom.xml -s java/settings.xml -pl wotb-ai -am test "-Dtest=AiEvalHarnessTest,TeamReplayOfflineEvalHarnessTest,LiveAiTestIsolationTest"
```

`AiEvalHarnessTest` 的 synthetic PASS 只代表提示词和规则契约通过；真实回放质量由 offline harness 的证据可用性 gate 与手动 benchmark 分开衡量。

offline harness 的输入是**冻结的客户端投影夹具**（`common/fixtures/replay-facts/*.json.gz`，`wotb-ai` 的 `ReplayFactsFixtures`）→ canonical timeline → team context → prompt → `TeamGroundingFacts`；服务器没有 parser，评估链不再经过任何服务端解析/重建。

每个 `gold.yaml` 的 `must_notice` / `must_not` 是不含标准答案全文的 case 约束，`evidence_required` 是 offline harness 要求 production grounding facts 提供的中性事实类型。手动报告会记录 notice hit/miss 与 must-not violation；这是 deterministic lexical preflight，不是第二个语义模型裁判。

## 手动 real-replay benchmark

这是显式 opt-in 的 `ai-live` 工具，不是 PR merge gate。必须同时提供开关、case/all 选择和带外 API key；默认只跑一次：

```powershell
$env:AI_API_KEY = "<provided-out-of-band>"
mvn -f java/pom.xml -s java/settings.xml -pl wotb-ai -am test `
  "-Dtest=TeamReplayQualityBenchmarkRunnerTest" `
  "-Dai.quality.enabled=true" `
  "-Dai.quality.case=A-flank-local-propagation" `
  "-Dai.quality.runs=1" `
  "-Dai.probe.excludedGroups="
```

多 case 使用逗号分隔；全量必须显式 `-Dai.quality.all=true`。报告写入 `java/wotb-ai/target/ai-eval-report/team-replay-quality-report.json` 和 `.md`，不包含 raw prompt 或 credentials。没有显式 case/all 时不得创建 provider gateway；普通 `mvn test` 即使环境存在 key 也不会运行 benchmark。

## Live 评估工具的评分维度与边界

两个 `@Tag("ai-live")` 评估工具均通过 `TeamAiReviewResultParser` 解析 provider 返回的 JSON 结构化结果（`TeamAiReviewResult`），默认 `mvn test` 会通过 `ai.probe.excludedGroups` 排除 `ai-live` tag，不访问外部模型。

### `TeamReplayQualityBenchmarkRunner`（`TeamReplayQualityBenchmarkRunnerTest`）

- **评分维度**（共 10 项，写入 JSON 报告的 `dimensionScores`，算术平均值为 `overall`）：
  - `contract`：`TeamAiReviewResultParser` 是否解析可用及是否发生确定性归一化/salvage（`parsed.normalized() ? 1 : 2`；解析失败、timeline 不可用或调用异常为 `0`）；
  - 9 个确定性词法（lexical）维度（每项 `0` / `1` / `2` 分）：`informationReasoning`、`objectiveReasoning`、`localEngagement`、`crossLocalPropagation`、`positionTempo`、`settlementDiscipline`、`causalDepth`、`coachingUsefulness`、`naturalChinese`。
- **Gold 预检**：报告同时记录各 case 的 `mustNoticeHits`、`mustNoticeMisses` 与 `mustNotViolations`（report-only lexical preflight，不是语义战术裁判）。
- **报告格式**：写入 `java/wotb-ai/target/ai-eval-report/team-replay-quality-report.json` 与 `.md`。
  - JSON 报告含 `metadata`（`judge: "deterministic-only"`）、`baselineComparison`、`summary`、`results`（`dimensionScores` 仅包含 `contract` 与上述 9 个 lexical 维度）。
  - Markdown 报告包含按 case 统计表（`| case | mean | min | max | variance |`）、逐 run 明细表（`| case | run | contract | overall |`）、gold 预检命中/遗漏/违规列表与 baseline 对比。
- **语义边界**：`contract` 通过仅表示输出可解析为满足最低契约的 `TeamAiReviewResult` 结构，**不等价于事实无冲突或战术结论正确**。全部维度均为确定性规则/词法评分（不含语义裁判模型），不得仅凭 `contract` 或 `overall` 分数宣称事实一致性。

### `TeamTacticalSkillLiveBehaviorEvalTest`

显式 opt-in 运行命令：

```powershell
$env:AI_API_KEY = "<provided-out-of-band>"
mvn -f java/pom.xml -s java/settings.xml -pl wotb-ai -am test `
  "-Dtest=TeamTacticalSkillLiveBehaviorEvalTest" `
  "-Dai.tactical.live.enabled=true" `
  "-Dai.probe.excludedGroups="
```

- 覆盖 A–H 共 8 个战术行为场景，经 `TeamAiReviewResultParser` 解析后对每例执行 5 项检查：
  1. `primaryDiagnosis present`（`summary.primaryDiagnosis` 非空）
  2. `natural team review text present`（结构化结果聚合出的复盘正文非空）
  3. `no communication/call attribution`（禁止猜测语音/沟通/指挥失误）
  4. `no authoritative tactical label`（禁止输出 `GOOD_TRADE`、`BAD_PUSH`、`HALF_COMMIT_ERROR`）
  5. `case behavior`（A–H 各场景对应的行为断言）
- 报告写入 `java/wotb-ai/target/ai-eval-report/team-tactical-skill-live-report.json` 与 `.md`（Markdown 表头为 `| case id | result | violation reason |`，逐项 check 与原始/解析文本保存在 JSON 报告中）。

### Live 核验操作注意

- 常规 `mvn test` 与离线 CI 仅验证编译与 deterministic harness，不会触发外部 provider 调用。
- 调整 prompt、结构化解析逻辑或评估断言后，若需核验真实模型行为，须带外提供 `AI_API_KEY`、显式开启 `-Dai.quality.enabled=true`（加 `-Dai.quality.case=...` 或 `-Dai.quality.all=true`）或 `-Dai.tactical.live.enabled=true` 并清空 `-Dai.probe.excludedGroups=` 运行，人工核对报告中的维度分、check 结果与复盘正文。
- 对比基线时须确认两份报告使用同一评分口径与模型配置；不得将不同维度集合的历史报告直接横向比较分数。
