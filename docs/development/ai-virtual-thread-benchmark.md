# AI 阻塞调用基准测试：Platform Thread vs Virtual Thread

本文档说明 `wotb-ai` 模块中手动启用的真实上游 provider 基准测试（`java/wotb-ai/src/test/java/com/wotb/ai/review/AiVirtualThreadBenchmarkTest.java`），用于对比 `AiReviewWorkerExecutor` 在阻塞式 HTTPS 调用下的平台线程（Platform Thread）与虚拟线程（Virtual Thread）表现。该基准仅面向 AI 上游阻塞 I/O，与客户端回放解析吞吐相互独立，不得合并为同一项性能结论。

## 测试契约

每组 Platform / Virtual 对照均在相同的 Java 25 运行时、模型、Prompt、超时（`CALL_TIMEOUT_SEC = 75`）、`SpringAiChatGateway` 配置、请求数量、机器与堆内存参数下执行。Prompt 刻意保持极短，以降低大模型生成长度差异带来的噪声：

```text
Return exactly: OK
```

默认矩阵由 `AiVirtualThreadBenchmarkTest` 定义：并发度 `ai.vt.concurrencies` 为 `1,2,5,10`（每项须唯一且在 `[1, 10]` 内），每个变体预热 `ai.vt.warmupRequests = 2` 次（范围 `[1, 3]`），正式测量 `ai.vt.measurementRequests = 10` 次（范围 `[1, 20]`）。这些实验参数仅控制基准测试内部创建的 `AiReviewWorkerExecutor`，不修改 `wotb-ai` 生产准入配置（`wotb.ai.review-worker.max-concurrent`、`queue-capacity`、`virtual-threads`、`overall-deadline-sec`）、Token 策略，也不影响 `wotb-web` 的 `wotb.replay.max-concurrent-jobs` 或全局线程策略。

测试报告写入 `java/wotb-ai/target/ai-vt-benchmark/`（`ai-vt-benchmark.json` 与 `ai-vt-benchmark.md`，属于 gitignored 构建产物），记录以下指标：

- 端到端耗时、provider 调用耗时与排队等待的 p50 / p95 / p99；
- 墙钟总耗时（wall time）、峰值活跃请求数、虚拟/平台任务执行计数；
- 平台线程数与按变体重置后的平台线程峰值；
- Java 25 `VirtualThreadSchedulerMXBean` 的 parallelism / pool / mounted / queued 采样峰值；
- 进程 CPU、堆内存变化、GC 次数与耗时、失败分类计数、provider HTTP 状态码与非预期响应数。

## 运行方式

通过带外方式注入 `AI_API_KEY`，严禁将其写入仓库或命令历史。`wotb-ai` 的 Surefire 默认排除 `ai-live` 与 `ai-capture-probe` 分组（`ai.probe.excludedGroups`）。在 `java/` 目录下执行：

```powershell
$env:AI_API_KEY = "<provided out of band>"
$env:AI_MODEL = "deepseek-v4-flash"
mvn -s settings.xml -pl wotb-ai -am test `
  "-Dtest=AiVirtualThreadBenchmarkTest" `
  "-Dai.probe.excludedGroups=" `
  "-Dai.vt.enabled=true" `
  "-Dai.vt.jfrFile=target/ai-vt-benchmark/ai-vt.jfr" `
  "-DargLine=-XX:ActiveProcessorCount=2 -Xms4g -Xmx4g"
```

两种变体使用一致的业务准入边界：Platform 模式采用固定线程数 `ThreadPoolExecutor`；Virtual 模式通过 `Executors.newThreadPerTaskExecutor` 为每个准入任务创建一个虚拟线程，以 `activePermits` 信号量把活跃上游调用限制在 `maxConcurrent`，以 `admissionPermits` 信号量把活跃加排队任务总数限制在 `maxConcurrent + queueCapacity`。基准测试不运行完整 AI 复盘业务编排，也不触发 HTTP Controller。所有并发点的预热批次全部完成后，才启动可选的 JFR 录制（`profile` 配置），录制仅覆盖测量批次。

`wotb-web` 中的全局配置 `spring.threads.virtual.enabled`（`WOTB_VIRTUAL_THREADS_ENABLED` 默认 `true`）控制的是 Spring 托管请求/任务基础设施；`wotb-ai` 中 `AiReviewWorkerExecutor` 的显式有界准入配置（`wotb.ai.review-worker.*`）与之相互独立，不能混为一谈。`AiGatewayLifecycle` 的单次调用预算看门狗 `wotb-ai-budget-watchdog` 仍由独立的平台 `ScheduledExecutorService` 持有。

## JFR 分析与判读

使用与运行环境匹配的 JDK 25 `jfr` 命令检查录制文件（Surefire 在模块目录 `java/wotb-ai/` 下运行，因此上述相对路径 `-Dai.vt.jfrFile=target/ai-vt-benchmark/ai-vt.jfr` 对应 `java/` 下的 `wotb-ai/target/ai-vt-benchmark/ai-vt.jfr`）：

```powershell
jfr summary wotb-ai/target/ai-vt-benchmark/ai-vt.jfr
jfr view hot-methods wotb-ai/target/ai-vt-benchmark/ai-vt.jfr
jfr view thread-allocation-statistics wotb-ai/target/ai-vt-benchmark/ai-vt.jfr
jfr print --events jdk.VirtualThreadPinned wotb-ai/target/ai-vt-benchmark/ai-vt.jfr
```

核心验证问题是：阻塞式 HTTPS 等待能否正常挂起虚拟线程，而不产生实质性的 `jdk.VirtualThreadPinned` 事件。如果出现 pinning，只修复经调用栈证实持有锁的路径，不凭假设替换同步原语。

单纯的延迟差值不足以证明虚拟线程提速，因为外部 provider 负载、生成速率、网络 RTT 与输出长度本身存在波动。判读重点应放在同等阻塞并发下的资源行为：错误率、排队行为、堆/GC 与 pinning 均不得退化。

后端容器镜像使用 Eclipse Temurin 25（OpenJDK 25 发行版）。Docker Official 的 `openjdk:25-*` 标签并未发布，仓库不使用这些镜像名。

## 2026 基准实测结果（旧矩阵）

2026 年在 Java 25、模型 `deepseek-v4-flash`、固定 prompt `Return exactly: OK` 条件下，使用 `AiVirtualThreadBenchmarkTest` 执行过一组真实 provider 对照实测。该次实测采用较早的矩阵参数——预热 1 次、测量 5 次、配对并发 `1,2,4`——与当前默认矩阵（预热 2 次、测量 10 次、并发 `1,2,5,10`）不同，两组结果不可直接横向对比。

实测中全部请求均成功返回预期的 `OK`，无 provider 错误或状态异常；JFR 录制录得 0 条 `jdk.VirtualThreadPinned` 事件，表明阻塞式 HTTPS 调用能够正常挂起虚拟线程。

| Concurrency | Variant | Wall ms | Total p50/p95/p99 ms | Provider p50/p95/p99 ms | Platform count / peak | VT scheduler peak pool/mounted/queued |
|---:|---|---:|---|---|---:|---|
| 1 | Platform | 3,846.6 | 2,228.9 / 3,845.0 / 3,845.0 | 776.1 / 939.5 / 939.5 | 24 / 25 | 2 / 1 / 0 |
| 1 | Virtual | 5,294.2 | 3,363.5 / 5,293.6 / 5,293.6 | 990.5 / 1,367.5 / 1,367.5 | 24 / 24 | 2 / 2 / 1 |
| 2 | Platform | 2,365.6 | 1,377.2 / 2,364.0 / 2,364.0 | 867.3 / 1,444.2 / 1,444.2 | 24 / 26 | 2 / 1 / 0 |
| 2 | Virtual | 2,469.2 | 1,650.0 / 2,468.8 / 2,468.8 | 830.5 / 986.0 / 986.0 | 24 / 24 | 2 / 2 / 4 |
| 4 | Platform | 1,726.6 | 1,237.9 / 1,725.7 / 1,725.7 | 1,007.3 / 1,723.8 / 1,723.8 | 24 / 28 | 2 / 1 / 0 |
| 4 | Virtual | 1,504.5 | 1,163.5 / 1,504.0 / 1,504.0 | 938.6 / 1,329.6 / 1,329.6 | 24 / 24 | 2 / 2 / 1 |

小样本上游延迟存在抖动，该表不作为 DeepSeek 提速结论。该次实测可靠证明的是资源行为：Platform 模式不创建虚拟任务，且按变体重置后的平台线程峰值最多增加 4 个；Virtual 模式为每个请求创建 1 个虚拟线程，活跃并发保持在目标并发度，同时平台线程数维持在 24 线程基线，且不改变生产准入配置。
