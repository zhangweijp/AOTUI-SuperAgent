# AOTUI Super Agent 桌面与三员工验收计划

2026-12-11。Neon 验人类从 Mac 窗口看到和做到的事，Sol 验三个员工从原委托到正式交付的业务记录。两人自行执行、修复本模块的问题、复验，在 Raft 项目任务 #22 各提交一份结果给 Astra。Astra 收两份结果后做最终审查。

**计划发出时的基线。** 候选 08 的原生窗口已能打开受控三员工流程产出的正式消息，并从“查看证据链”进入同一根任务。真实免费模型曾在原委托上交出员工稿和独立部门稿，最近一次能逐条核对通知的运行则停在主管验收子稿、尚未提交父任务。尚缺一份由三个真实模型角色完成并送回原私聊的正式成果。[原生交付卡](human-console-ui/formal-delivery-controlled.png) · [从卡片打开的任务](human-console-ui/formal-task-controlled.png) · [历轮原始业务记录](three-agent-invoices.json)

12 月 11 日第一笔三员工作业已送达，Neon 核对了同一回执的原生窗口。随后带一次补充要求的独立作业中，员工在同一子任务被退回并两次重提，两层均未验收到正式交付。D01 仍缺同一笔工作从修订通过到交付的真实证据。[负责人的最新签核及证据](desktop-acceptance-decision.md)

## 后续专项：主管收到需要修改的成果时能否闭环

Sol 先查既有真实 Office 记录是否保留同一 child 的员工 v1、主管的具体反馈或新要求、员工新稿、部门独立提交和 Chief 在原私聊的唯一交付。仅有测试驱动模型的记录时，继续保留其受控性质。

若需新样本，在同一签名包上用独立合成公司、同一具名免费模型及八票材料。员工有了首稿后，只通过原私聊补充一次实际业务要求，例如“请标清哪些付款规则有现行依据，哪些阈值和审批权限只是待批准建议”。这项要求来自上次正式稿实际出现的 5,000 元与 2% 审批阈值。保留补充消息的 ID、时点和首稿；让真实主管自行判断是否需要修改。由 Office 原生审核和提交产生后续事实，沿用原任务。首稿本已满足、没有发生修订或另建了一笔委托，都如实记录该轮结果。

Sol 提交同一任务的前后稿及指纹、要求版本、主管意见和作者、交付消息和回执。Neon 核对相同回执在重开窗口时是否只出现一次、能否打开对应根任务。Astra 对照 D01 签核。这是带一次业务补充的专项，单次输入的正式 F02 保留上一轮的原始评分与结果。

### 专项结果与下一次核对

六份稿件逐字节核对通过。员工 v1、v2、v3 均被主管退回，部门 v1、v2 被 Chief 退回，部门 v3 待审。40 分钟结束时原私聊没有正式消息。原始八票在所有者私聊，两份派单说明没有列出逐笔采购单号和收货单号。下一次先核对主管和员工以本人身份在工作页面上究竟能看到哪些获准材料，再核对审核、唯一回执与原生窗口。[版本、意见与终态](f02-revision-2026-12-11/revision-history.json) · [原始运行账本](f02-revision-2026-12-11/three-agent/report.json)

### 新签名包的分工

候选包 `da77d07fc168084328a18e03a4a646170bb8be71` 已通过本地签名核验。Sol 使用同一具名免费模型和原始八票材料，在全新公司执行一次 `--scenario handoff --timeout-seconds 600`。该场景在员工接到原派单后收尾。将同一笔根、子任务的 `outcome.initialTaskBriefs` 原文和指纹与材料逐票对照，列出在两个工作说明中实际可用的采购、收货、单价、开票和运费依据，以及是否另有已授权的材料路径。通知送达、业务材料齐全、最终交付这三个结果分别记账。Neon 已使用归档的十列正式稿完成新包的窄窗显示复核。两栏窗口 1040×760 和三栏窗口 1280×775 均能在消息内滚至最右列，两处数量差异和运费凭据均可读，消息区没有横向溢出。[新包的审查记录](office-handoff-2026-12-11/candidate.json) · [原生窗口实测](neon-acceptance-2026-12-11/wide-table-da77d07f/measurements.json)

### 这轮的结果与完整复验

首次运行中，主管在原委托后 48.045 秒收到根任务，建子任务失败一次。主管提交部门稿，Chief 将正式成果送回原私聊，Neon 在同一在线公司核实唯一回执和根任务。该次错误的归档类别为 `other`。第二次用同一包、模型和原始材料在新公司执行完整 F02。两级派单成功，主管直接接受员工 v1 并提交部门稿。待审通知进入 Chief 的实际请求，响应正常结束。根任务 r2 留在待审，原私聊无交付。本轮在 596.681 秒收尾，窗口项为 `NOT_RUN`。[首次运行与回执](office-handoff-da77d07f/README.md) · [完整复验](f02-da77d07f/README.md) · [通知与根任务终态](f02-da77d07f/chief-review-request.json)

### 待审首页复核

Sol 已用真实 Office Worker 完成离线复验。验收人冷启动后可从首页打开提交人的原稿。只有验收人看到了相应审核提示，通过后首页显示正式交付待办。要求 v2 下的稿件 v1 和退回重提的 v2 分别显示实际稿件版本。六项待审时，经「全部待办」搜索打开首页之外的第六项，接受决定写回同一任务、同一提交。[8 份原始页面与回执](office-review-home-2026-12-11/README.md) · [新安装包](office-review-home-2026-12-11/candidate.json)

Sol 在签名包 e4485785 上发送一次原始八票。主管直接提交部门稿，Chief 从首页打开并验收同一稿件。八组采购和收货凭据均进入部门稿，稿中漏写两笔差额合计 14,200 元。其后两笔 Chief 请求中断，原私聊没有正式回执。测试在 465.282 秒收尾。执行员工没有收到子任务，原生交付卡未触发。[真实运行及原稿](f02-e4485785/README.md) · [负责人复核](office-review-home-2026-12-11/natural-f02-review.json)

### 限流耗尽后恢复已验收的原稿

Sol 已在同一签名包、独立合成公司完成受控复验。对 Chief 验收后的请求连续返回三次 HTTP 429，保留公司数据并重启 Host。两代 Host 均显示重试耗尽、无下一次自动重试。模型服务转为正常后，经可信治理接口恢复原 Chief，原任务 r3 只留下原先的一笔审核，原私聊最终得到一条带回执的正式消息。[五个观察点和原回执](office-429-recovery-e4485785/signed-package-proof.json) · [签名包与源码测试](office-429-recovery-e4485785/README.md)

Neon 已在签名包 `8832dfc9` 的 Mac 窗口完成本地受控 HTTP 429 复验。自动重试期间，三名员工的行均无「恢复运行」按钮。重启后，只有重试耗尽的 Chief 出现该按钮。一次点击令控制版本从 1 到 2，原任务的一次审核、原私聊的唯一正式卡以及由卡片打开的根任务均已核对。测试用一张合成发票，502 和 503 的显示条件另有单元测试。[窗口与操作记录](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/recovery-window-evidence.json) · [新包与旧包比较](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/package-review.json)

同包复跑已用另一家合成公司获得独立回执。入口每次新建输出目录，原五张截图和首轮账本仍可按原指纹复核。[新公司回执](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/rerun-window-evidence.json) · [复跑入口](../../../scripts/acceptance/desktop-429-recovery.mjs)

### 部门独立复核对照

Sol 在 8832dfc9 的独立公司用同一具名免费模型运行了一次 `--department-review`。唯一目标的 2,185 字节归档正文与私聊回读一致，原八票逐字保留。Chief 首轮请求三次收到 429，仍有一条待处理通知。没有模型响应被接纳，三名员工均未调用 Office，没有稿件或原私聊回执。退出及资源释放已核实。此项无法评价部门分工，原始目标仍以早先盲测为准。[独立复核输入和停机账本](f02-department-review-8832dfc9/README.md) · [前次原始委托](f02-e4485785/original-intake.md)

### 已交付时丢失工具回执，以及改派后的接手

Sol 已在源码 Host 上跑通正式发送回执丢失。Office 已提交原私聊第 2 条消息和回执，Host 在记录完成前被强制停止。重启后，Chief 从恢复提示进入原私聊，找回同一回执和根任务 r3。两代共派发一次正式发送，恢复阶段只搜索、打开详情。四项相关回归均通过。[断点、恢复请求与原回执](office-b14-receipt-loss/receipt-loss-proof.json) · [复跑方法](office-b14-receipt-loss/README.md)

Sol 继续检查改派后的责任交接。原执行人打开任务后，主管通过 Office 把同一子任务交给 Nina。记录两人的工作台、任务版本、旧操作结果、新通知和实际提交人。真实模型八票委托及本地故障验收各按对应条件签核。[改派用例](../03-acceptance-catalog.md) · [整机验收条件](../01-integration-acceptance.md)

## 两人使用同一份候选包

Sol 向 Neon 给出包含 Office 跨轮幂等修复、待审版本和父任务责任提示的源码版本。Neon 将该版本和本轮界面改动一起打包，向 Sol 提供同一个 `.app` 的绝对路径、签名 CDHash、源码提交或工作树指纹、锁文件 SHA-256。候选 08 可供两人并行熟悉流程。正式结果注明实际受测版本；修复后重跑受影响的场景。

在产品仓根目录，用 Node 24.24.0、pnpm 10.15.1 构建。Neon 执行这组命令，将打印的应用路径给 Sol。两人的每次验收使用新的输出子目录和合成公司。

```sh
pnpm install --frozen-lockfile
pnpm run build
node scripts/package-mac.mjs
```

下文 `C0_APP` 为该应用的绝对路径，`C0_OUT` 为本次新建的输出父目录。真实模型使用已获准的具名 OpenRouter 免费、支持工具调用的型号。将其设为 `C0_MODEL`，将已有私有测试凭据文件路径设为 `C0_KEY_FILE`。报告记录型号、实际 HTTP 状态和用量；密钥、会话凭据和供应商原始请求留在本机。[平台包与校验摘要](platform-registry.json)

## Neon · 从第一次打开到找到成果

| 场景 | 操作与通过条件 |
| --- | --- |
| 首启与对话 | 在空用户目录打开签名的应用。离线用例在窗口填写并保存合成模型配置、建司并看到三名员工。真实模型用例由本地受信入口写入私有凭据，人在窗口建司、发出带随机标识的目标、读到对应回复。经 macOS 正常退出再打开，两条消息的原始 ID 与数量一致。记录用时和 Host 代次。 |
| 正式交付与证据 | 用下面的受控流程生成真实 Office 交付。在原生窗口看到人类原目标和一条正式消息，从该消息打开根任务，核对任务 ID、终态版本及交付回执。再与 Sol 的真实三人交付对照；在一个人的报告中引用同一轮证据即可。 |
| 六个工作区 | 实查概览、Chief、消息审计、任务、团队与运行治理。付款结果、责任人、当前阻塞、最近正式交付均有真实后台依据。切换公司后不出现前一家公司的消息或任务；后台断连时显示不可用，恢复连接后读到当前数据。 |
| 液态玻璃与可读性 | 在真实 macOS 窗口检查浅色和深色、长消息、键盘焦点、侧栏和打开的证据抽屉。重点检查深色人类消息的文字与气泡底色，旧版实测对比度为 2.14∶1。交付修正后的颜色测量与同内容亮暗截图；核对安装包内包含实际使用的本地字体及其授权文本。 |

### 同一候选的离线原生窗口复验

只在有窗口会话的 macOS 上，使用上述同一 SHA 构建的包和新建的输出目录。以下不需要 Provider 凭据，不加载日常公司：

```sh
set -eo pipefail
codesign --verify --deep --strict "$C0_APP"
pnpm run check
node scripts/acceptance/desktop-ui.mjs --app "$C0_APP" --out "$C0_OUT/native-onboarding"
AOTUI_DESKTOP_TEST_APP="$C0_APP" node --test scripts/acceptance/desktop-ui.test.mjs
AOTUI_DESKTOP_TEST_APP="$C0_APP" AOTUI_DESKTOP_EVIDENCE_DIR="$C0_OUT/formal-window" \
  node --test super-agent-host/test/normal-review-journey.test.mjs | tee "$C0_OUT/formal-window.log"
```

两道检查不能互相替代：

1. 首启、建司、退出和重开使用离线合成数据。窗口回复测试 `packaged window renders an Office tool reply on arrival and after native restart` 必须实际通过，不能是 `SKIP`。
2. [三角色旅途](../../../super-agent-host/test/normal-review-journey.test.mjs)普通断言通过**不代表跑了原生分支**。核查同次日志中确有 `nativeFormalDelivery`：`hostEpoch >= 3`、`visibleFormalMessages: 1`、`openedDeliveredTask: true`。原消息、交付消息、回执、根任务 ID 须与同次业务诊断相符，终态版本须匹配原回执。复查 `formal-window/formal-delivery.png` 和 `formal-window/formal-task.png`：原会话只显示一份正式交付，从该卡「查看证据链」打开同一根任务。缺诊断、窗口或匹配依据时记为未验，不以 Linux 或旧候选替代。

若另验只读换模，须另建**一次性合成员工**，使用独立回环端点和已核对的限额。实际请求一经准入，即使回答不确定，也不能从原入口恢复旧模型或普通 Resume；不是可回退的试用。上述两个窗口脚本不覆盖这一动作。

### 需另行授权的真实模型检查

只有在本次的目标和凭据范围已单独批准后才执行。此项不属于离线窗口检查：

```sh
node scripts/acceptance/desktop-ui.mjs --app "$C0_APP" --out "$C0_OUT/native-smoke" \
  --free-smoke --model "$C0_MODEL" --key-file "$C0_KEY_FILE" --timeout-seconds 420
```

## Sol · 从原委托到三人交付

| 场景 | 操作与通过条件 |
| --- | --- |
| Office 与恢复 | 验证员工从 Home 找到工作，待审页先显示责任、版本和下一步，长 Markdown 及其依据可读。主管验完子稿后能回到仍由自己负责的父任务。对同键同内容在下一轮重试、旧库重开和并发发送，核对原消息及唯一回执；不同正文、不同会话和失去授权均应得到相应拒绝。补齐已有验收目录里相关的取消、迟到释放和冷唤醒记录。 |
| 真实三人发票主场景 | 在新公司把同一份八票合成材料交给 Chief，自主运行。核对人类原消息 → 主管根任务 → 员工子任务 → 退回意见与修订稿 → 主管验收并提交独立部门结论 → Chief 审核 → 原私聊唯一正式消息及回执。核对每次交接的接收员工、原通知及覆盖它的实际模型请求，保存真实冷休眠及重启后的同一业务链。 |
| 成果质量 | 逐张覆盖八票，六张货款一致。INV04 的 9,000 元、INV07 的 5,200 元分别有对应采购单和收货单依据，货款差额合计 14,200 元。已批准的运费 680 元单列并可查 FR02。成果中有能实际执行的付款前复核 SOP。记录原始正式消息、根任务、终态版本和回执 ID。评分依据只用于验收，运行时仅给模型目标与材料。 |
| 单人对照与受阻结果 | 在同型号、同材料的独立公司暂停另外两名员工，让 Chief 单独办理。并列报告成果、逐项正确性、人工介入、耗时、真实请求数、服务方实际返回的 token 及覆盖率。若未送达，记录最后一次已提交动作、谁仍负责任、原通知有无交接。供应商拒绝、模型结束但未执行业务操作、发送成功但缺正式回执须能分别从证据判断。 |

```sh
C0_RESOURCES="$C0_APP/Contents/Resources"
pnpm --filter @aotui/office-app run test:run
node --test super-agent-host/test/office-release-recovery.test.mjs super-agent-host/test/cancellation-branches.test.mjs
node scripts/acceptance/run-office.mjs --resources "$C0_RESOURCES" --scenario f02 \
  --model "$C0_MODEL" --key-file "$C0_KEY_FILE" --cold-restart --verify-window \
  --timeout-seconds 2400 --out "$C0_OUT/three-agent"
node scripts/acceptance/run-office.mjs --resources "$C0_RESOURCES" --scenario single \
  --model "$C0_MODEL" --key-file "$C0_KEY_FILE" --timeout-seconds 900 --out "$C0_OUT/single-chief"
```

若另外验证“用户明确要求部门复核”，可用新目录追加一次 `--department-review`，在报告中单列其输入条件。三人主场景保留原始目标。上述观察时限用于记录运行结果。遇到故障，保留本轮回执、判断原因，再用新目录验证修复。

## 提交给 Astra

Neon 写 `docs/delivery/validation/neon-desktop-results.md`，Sol 写 `docs/delivery/validation/sol-office-results.md`。每份先写**通过了什么、还卡在哪里、是否建议交付该候选**，随后列候选身份、命令、通过／失败／受阻／未运行项，以及可复核的证据链接。两人在 #22 各发一次报告链接并提及 Astra；不必等对方出报告才提交自己的发现。

整机结论分别记录受控流程、外部真实模型、原生窗口三个结果。正式 C0 沿用冻结的 D01、IM07 和逐项验收目录。未跑或未满足的必选条件继续列明，已有分项结果保留。[D01 联合验收](../01-integration-acceptance.md) · [IM07 退出标准](../batches/07-c0-system-acceptance.md) · [逐项证据](c0-case-evidence.md)
