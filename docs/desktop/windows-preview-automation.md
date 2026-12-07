# Windows Preview 自动发布与恢复

仅适用于 x64 Preview。保持 `WINDOWS_PREVIEW_AUTO_ENABLED` 未设置或为 `false`，直到以下检查通过。关闭开关不会撤回当前版本，也不会中止已运行的发布。先等写入队列排空再迁移。

## 首次配置

1. 保留 main 审核保护，检查所有能读取仓库 Secrets 的工作流。运行 `desktop/windows/release/setup-repository.ps1` 清点名称。继续使用 Preview PFX、密码和独立证书指纹。不要安装自签根。Stable 继续使用原来的手动签名、发布密钥和队列。
2. Windows 和 Android 共用仓库 Secret `TSINGHUA_CLOUD_TOKEN`。Windows 单独配置资料库 ID 和绝对目录，分别使用 Secrets `WINDOWS_PREVIEW_CLOUD_REPO`、`WINDOWS_PREVIEW_CLOUD_DIR`。变量 `WINDOWS_PREVIEW_SHARE_URL` 仅存公开只读目录。核对目录映射、精确查询和禁止覆盖上传，不能用临时网页写链接或个人 Cookie。更换目录时，两端策略同时保留当前及可回退目录。
   - 两条流水线共享该令牌的实际云盘权限。目录配置只决定写入目标，不能隔离权限。轮换或撤销令牌会同时影响两端，需要分别验证。若要强制隔离，需改用独立授权并调整工作流和配置检查。签名密钥与接收器权限仍按平台和角色分开。
3. 在获准的目录做一次真实探测。在已有授权的执行环境中，将共享令牌、Windows 资料库 ID 和目录依次注入 `CLOUD_TOKEN`、`CLOUD_REPO`、`CLOUD_DIR`，公开目录到 `DOWNLOAD_URL`。若令牌只保存在 GitHub Secrets 中，在可信 Actions runner 的探针步骤内注入，禁止打印、导出或复制令牌。用 Node 24 执行 `node desktop/windows/release/probe-cloud.cjs --write-probe`。它上传唯一小文件并匿名比对，核实归属后由管理员仅删除提示的探针。若遇登录验证、API 不兼容、无读取权限或目录不对应，保持关闭。不要把秘密放在命令行、日志或工单。
4. **在官网部署新信任策略前先安装接收器并停用旧 Preview 写入入口。** 备份现有 download.json、.highest.json 和独立核验的当前原包记录。将 deploy/assets 下的 windows-release-receive.py 和 windows_preview.py 同目录安装到管理员持有、发布账号不可写的目录。Linux Python 3.11+。独立核对后将 frontend/public/windows-trust.json 安装为管理员只写的 /etc/wotb-preview.json。保留 Caddy 精确路径白名单。发布账号可写 preview/x64，私有 .preview 为 0700。禁止其他账号写入、符号链接和交互 shell。
5. 在管理员控制的 authorized_keys 中，原 Stable 公钥绑定不带参数的新接收器。另发两把密钥，分别绑定 `restrict,command="/usr/bin/python3 -E /opt/wotb/windows-release-receive.py auto"` 和相同命令的 `operator` 参数。沿用已核验的 WINDOWS_ORIGIN_HOST、PORT、USER 和 HOST_KEY 配置。私钥分别存入 `WINDOWS_PREVIEW_AUTO_KEY`、`WINDOWS_PREVIEW_OPERATOR_KEY`。禁止 SSH 绑定 local。用两把新密钥分别确认 Stable 命令被拒，自动密钥也应拒绝 resume 和 withdraw。检查旧命令无法覆盖 Preview。
6. 从真实公网指针匿名下载并核对两个摘要、大小、签名、原草稿 provenance、来源和旧 exact 信任。核对当前 enabled 为 true，且 .highest.json 的版本和摘要相同。若历史下界更高、缺失、暂停或身份有差异，停止迁移并保留原水位，先查明并恢复一致的可信记录。不要删水位或重签。把已核验的完整公网指针保存为 reviewed.json。在接收主机以发布账号从安装目录运行以下一次性导入。接收器锁内重新比对，重复迁移会拒绝。

```sh
python3 -E -c 'import json,windows_preview as w; r=json.load(open("reviewed.json")); assert r.pop("enabled") is True; print(json.dumps(dict(protocol=2,op="migrate",identity=w.identity(r))))' |
  python3 -E windows-release-receive.py local
```

7. 通过固定主机公钥的 SSH 向两种 Preview 身份发送命令 `preview-v2`，标准输入 `{"protocol":2,"op":"status"}`。核对 ready、revision、当前身份及公网 download.json 一致，私有登记、锁和暂存路径不可下载。部署官网并回读 /windows-trust.json。旧无 schema 的 exact 仍逐项匹配。新 schema 2 显式固定渠道、证书、发布者、清华目录，逐版摘要和来源由受保护流水线与接收器授权。旧客户端仍只提示并打开官网。检查当前直链和备用入口后再启用开关。

## 发布与失败恢复

- 一次 main push 按 before 和 after 比较 Windows package 与 lock。仅合法 0.x 提升进入签名。相同版本跳过，降级或异常历史拒绝，1.x 转手动 Stable。启用本身不补发。构建及推广前检查 main，新提交保持同版本时沿用原 SHA。
- 原工作流签名并证明 EXE、NOTICE、release.json。签名后先预留空草稿，再保存按版本、source、run 和 attempt 命名的不可覆盖 Actions 制品（30 天，公开仓库读者可获取，仅包含上述三项），再逐件写入长期私有草稿。归档中断时核对工作流、main、事件和来源，按唯一制品 ID 下载并验摘要和逐件证明，只补缺件。已存在草稿优先复用。上传归档中断时先检查原草稿，完整则重跑。缺件只能补回同次已证明的原字节，无法恢复就提新版本。禁止删除草稿后重签同版本。仅在确认尚未签名时重跑原始 run。若签名后连预留记录都未能写入，必须先人工核查，原包丢失时提新版本。
- 临时 Windows runner 分别验证全新安装和从当前低版本覆盖升级，检查 started.json、标记保留和卸载。相同版本或已撤回无升级基线时仅验证新装。GitHub 读取私有草稿要求写权限，恢复步骤使用短期令牌，运行安装器的步骤不注入发布凭证。
- 清华上传前查询目录，存在就只回读。replace=0 仍可能自动改名，必须检查返回名。写入超时后只核对精确路径。匿名回读完整文件，限制大小，核对双摘要和签名。冲突时保留现有文件，排查后提新版本。
- 接收器锁内核对 revision 和当前身份，一次替换 download.json。提交前失败保留旧指针。回执不明先查 status 和公网。确认失败仅在本次提交仍生效且前版重新验签成功时按条件回退。状态未知时先核对两端，禁止盲目撤回。回退或撤回保留最高版本，自动重跑无法解除暂停。
- 在 Windows protected release 的 main 手动入口，preview-retry 填原 source 和版本，修复配置后重新验证并继续。preview-rollback 填 status.previous 的 source 和版本，仅允许回到上一已生效记录。preview-withdraw 填当前 source 和版本以停止推荐。核对操作后 revision、公开指针和实际文件。需要恢复暂停的最高版本时显式 retry。若无可信前版，保持暂停并人工核对。
- 首次合法提版后留存 run、source、版本、签名、大小、摘要、前后 revision 和官网匿名实测。另核对普通合并跳过、失败留旧、恢复和权限隔离。未部署或缺真实证据时保持 #1212 开放。
