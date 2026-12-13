# Android 正式 APK 差分离线回放

> 下文「2026-12-01 的实测」为对应日期的只读核验基线快照，记录指定历史版本对的实测数据与复现依据；当前线上版本与清单状态以 `https://wotbtools.com/download/android/version.json` 为准。

## 2026-12-01 的实测

两组输入均来自已发布的原始 APK。核验项目包括发布 tag 对应的源码、staging 身份、包名、版本、完整文件长度与 SHA-256，以及 Android 签名验证。5.7.1 与 5.7.2 来自已核验的稳定入口归档，5.11.0 于当日从稳定入口完整下载。对应记录见 [5.7.1 staging](https://wotbtools.com/download/android/wotbtools-android-v5.7.1.staging.json)、[5.7.2 staging](https://wotbtools.com/download/android/wotbtools-android-v5.7.2.staging.json)、[5.11.0 staging](https://wotbtools.com/download/android/wotbtools-android-v5.11.0.staging.json)。

| 已发布输入 | 版本号 | APK 字节 | APK SHA-256 | tag 对应的源码 |
| --- | ---: | ---: | --- | --- |
| 5.7.1 | 5007001 | 210283773 | `2c52316618cc2f448d6f1e98d70cff4343dcb8b0088dd9d5583869b8b9d08594` | `319aa87929af1d48f36d05cefbda88edb8145518` |
| 5.7.2 | 5007002 | 210171637 | `ccf34ee63c6cc4cd4f101e07d3e4d1775ee36a9c75bec43a3927733151b48c9f` | `ea4063d3581bf898bbb3239b38bea4224dbd0976` |
| 5.11.0 | 5011000 | 209461167 | `5f8a60fe4061392febceaa5f8caabdc2f27872561450486509828cabe33471c8` | `01d9d755647f6a22c209e93c34d074472911dd89` |

两组 `pairKind` 均为 `exploratory`，`historicalBaseVerified=false`。第一组跨一个 patch 版本；第二组跨多个前端功能版本，归档中的 bundle 条目数从 751 变为 759。该次实测未取得历史 run 当时读取的原始生产快照。这些配对测得发布参数能达到的大小和重建结果，实际用户下载量、回退率和安装成功率仍未知。

| 显式基线 → 目标 | 候选字节 / 准入上限 | 占全包 | 编码 / 解码 | 主机 JNI 重建 | patch SHA-256 |
| --- | ---: | ---: | --- | --- | --- |
| 5.7.1 → 5.7.2 | 4659521 / 21017163 | 2.217% | 4.934 s / 3.627 s | 4.425 s | `f87ba7a721486b58e24de86575c027585a8ab315d1a99e93b1fd3a9ed4d1f283` |
| 5.7.2 → 5.11.0 | 8446983 / 20946116 | 4.033% | 6.027 s / 3.579 s | 4.805 s | `8c08b5da2a29ef348d0419a841ae73c3b074bb7c30166da444849249e8f6d9b6` |

环境为 WSL Ubuntu 24.04 x86_64、Android Build Tools 37.0.0 和 xdelta3 3.2.2 的生产归档 `a8ce7d2c943ae2b3d308942643cb36d4805a1f16775abe1be64fee292d7c2506`。两组各执行一次带计时的生产编码与解码，两份输出的完整长度、SHA 均匹配表中目标。另以 JDK 21 通过 JNI 调用仓库的 `DeltaApplier.nativeApply`，使用 GCC -O2 及仓库的解码器编译参数构建 Linux x86_64 共享库。两个输出的 `Files.mismatch` 都为 -1，长度和 SHA 也一致。ARM64、32 位 ARM 的 Android 运行、正式补丁公网分发、系统覆盖安装及后续启动仍待 rollout 采证。

### 已重现的签名识别故障

[5.7.2 Stage](https://github.com/A158Coke/WotbTools/actions/runs/45642955064/job/139306226986) 和 [5.11.0 Stage](https://github.com/A158Coke/WotbTools/actions/runs/46603402079/job/142489990313) 的签名步骤均记录了 `V2 Signer: certificate SHA-256 digest:`，在基线准备步骤确认 xdelta 归档 SHA 后，最终写出空补丁列表。使用 Google Build Tools 37.0.0 的 `apksigner verify --print-certs` 对原 APK 复现了相同标签。Build Tools 35.0.0 则输出 `Signer #1 certificate SHA-256 digest:`。两种工具均验证签名成功，证书 SHA-256 同为 `bd1b669d799351a4e596bc116b8fae084329ac747af78def619748fcb42806ce`。历史 Stage 只匹配第二种标签，使用第一种输出时会在调用编码器之前失去 target 证书指纹，转为全包。修复后的解析器对两种输出保留一致的单一证书要求。

用同一组 5.7.1 → 5.7.2 正式签名 APK 做了一次 Stage 入口对照。隔离工作区以 5.7.1 已核验的 staging 身份构造本地 preflight 输入，将基线 APK、staging 与固定工具归档的三次 HTTP 读取映射到本地同字节文件。两次均执行实际的 SDK 37 `aapt`、`apksigner` 和发布准备脚本。修复前的 `main@c8983dd8` 在工具归档校验成功后输出 `patches: []`。修复后进入生产编码器，写出 **4,659,521 B** 的候选，SHA 与上表一致，编码用时 2.369 s，解码用时 0.315 s。重建文件的 210,171,637 B 和 SHA 均与原始目标 APK 一致。这次对照使用本地传输，正式分发及设备安装仍待验证。

## 复跑一个版本对

在 Linux x86_64 准备原始签名 APK、对应的可信 staging 记录、包含原始发布 tag 的本地 Git 仓库、可信发布证书指纹、Android SDK 的 `aapt`/`apksigner` 和固定归档 `xdelta3-3.2.2-linux-x86_64.tar.gz`。工具从本地读取输入，每次使用新目录保存输出。以下示例的工作目录内已放置所列文件，并已把 SDK 工具加入 PATH。

```sh
python3 scripts/android-release/replay_delta.py \
  --pair-kind exploratory \
  --stage-run-id 45642955064 --stage-attempt 1 \
  --base-apk wotbtools-android-v5.7.1.apk \
  --base-staging wotbtools-android-v5.7.1.staging.json \
  --target-apk wotbtools-android-v5.7.2.apk \
  --target-staging wotbtools-android-v5.7.2.staging.json \
  --cert-sha256 bd1b669d799351a4e596bc116b8fae084329ac747af78def619748fcb42806ce \
  --tool-archive xdelta3-3.2.2-linux-x86_64.tar.gz \
  --out replay-5.7.1-to-5.7.2
```

- `exploratory` 校验两个原始 tag 和发布身份。可选 run ID/attempt 用于指向目标发布上下文。
- `candidate` 用于已签名、尚未创建 tag 的目标，使用按发布工具生成的本地身份记录。基线必须通过原发布 tag 检查。
- `historical_verified` 另需 `--stage-run-id`、`--stage-attempt`、`--production-snapshot` 与 `--stage-diagnostics`。提交该次生成 attempt 的原始生产快照和 Stage 诊断附件。工具交叉核对快照原始字节 SHA、实际编码基线、编码步骤及目标源码、tag、APK 身份。只有后续复用记录或缺少当时快照时使用 `exploratory`。

先看 `report.json` 的 `result`。身份、签名或工具失败时命令返回非零。`candidate_ready` 写入已核验 patch 以及本地 metadata。`patch_too_large` 保留测量与空列表，并额外生成 `zip-comparison.json`。其中列出变化条目的名称、类别、内容/压缩流 SHA、顺序及偏移、时间戳、extra 摘要、压缩方式和大小，还记录签名块与 ZIP 记录间隙。条目变化有助于确定要单独实验的打包因素，各条目对 VCDIFF 的精确贡献要另作测量。

同一目标需要验证多条补丁时，可通过 `--base-list bases.json` 提供最多四组本地基线，取代两个
单基线输入选项。格式是 `{"bases":[{"apk":"base.apk","staging":"base.staging.json"}]}`。
工具依次写入 `pair-1/` 等独立目录，并在 `summary.json` 汇总身份、耗时和结果。
新诊断使用冻结候选与逐基线编码记录复核 `historical_verified`，旧诊断仍按单基线记录读取。

只检查工具链时运行 `python3 scripts/android-release/test_replay_delta.py --tool-archive xdelta3-3.2.2-linux-x86_64.tar.gz`。该命令用确定性样本执行真实编码、解码和 SHA 校验，并运行身份与 ZIP 回归测试。正式包输入、patch、大型差异明细留在受控测试目录。
