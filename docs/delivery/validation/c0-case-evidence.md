# C0 逐案证据复核

12 月 11 日联合审查。真实三员工在 c0b2f8d0 上完成三层交付，正式稿、原私聊唯一回执与第 3 代 Host 的原生窗口逐项一致，用户旅途 J01 通过。该笔员工 v1 直接被接受。随后独立专项实证同一子任务真实退回、员工 v2/v3 重提；到期根任务待审，子任务仍待改。完整 F02 尚缺同一笔修订后验收和唯一送达，整机 C0 暂缓签发。[专项账本](f02-revision-2026-12-11/three-agent/report.json)

在新包 da77d07f 的独立委托中，Chief 与主管在 218.120 秒正式交付，原生窗口在同一在线 Host 上核实唯一交付卡及根任务 r3。主管的建单工具失败，没有子任务和执行员工通知。原委托的八组采购、收货凭据编号没有进入任务说明或成果。该样本计入双人实际交付和窗口证据，两级派单未通过。下文早期实验保留各自时点。[新包原始记录](office-handoff-da77d07f/README.md) · [负责人结论与原始证据](desktop-acceptance-decision.md)

同包第二笔只有一条原始人类委托。两级派单各成功一次，员工 v1 由主管接受，部门 v1 进入 Chief 待审。原通知在相应模型请求内交接，根任务 r2 没有审核决定或正式回执。两稿均缺逐票采购和收货凭据，八票货款比原材料多列 20,000 元，六张相符票含运费的合计多列 84,600 元。账本通过，F02 业务验收失败，原生交付窗口未触发。[第二次三人记录](f02-da77d07f/README.md) · [原始请求和根任务](f02-da77d07f/chief-review-request.json)

e4485785 的真实八票委托中，Maya 打开并验收 Alex 的原稿，根任务为 r3。David 没有子任务，后续模型请求中断，原私聊无回执。同包受控复验记录了三次限流耗尽、Host 重启及从治理接口恢复后的唯一送达。后续签名包 8832dfc9 在两家独立合成公司从实际窗口恢复，各有一笔审核和一张属于自己的正式回执。该包的真实独立部门复核对照首轮全部限流，未进入办件，实际无法评价分工与稿件。[真实八票审核](f02-e4485785/chief-review-sequence.json) · [后台恢复](office-429-recovery-e4485785/README.md) · [两次窗口恢复](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/package-review.json) · [真实模型阻塞](f02-department-review-8832dfc9/report.json)

**2026-12-11，C0 联合验收仍为 BLOCKED。** 早期三员工发票的五份归档记录均为 INCOMPLETE。前两轮建父子任务并由 Executor 读取材料，分别在 900,171 ms、470,153 ms 超时，第二轮有 37 次打开返回 `NOT_FOUND`。第三轮内部任务的 12,638 字节子成果获验收，列出两笔差额、680 运费和 SOP，缺逐项采购/收货原号且未关联原 Human 消息。第四轮选中原消息，结束时尚无子任务。第五轮的原委托已有 8,231 字节的员工提交 v1 获主管接受，主管另交 2,828 字节的部门稿 v1。2,400,139 ms 到时，该根任务仍待 Chief 审核，原私聊无正式消息和回执。独立连通性短句在 35,649 ms 内答复原私聊。[五轮原始记录](three-agent-invoices.json) · [第五轮任务及稿件](three-agent-invoices.json#L430) · [短句记录](single-chief-connectivity.json) · [桌面与运行报告](desktop-c0.md)

取消旅途在真实 Host、三名员工的 Office Worker 和受控模型上复测通过。Executor 被撤权，Root 等待 Child，可信人工核查后向原私聊交付一次。Router 同时离任的两项替代已有 Office Worker 回归，整机仍缺该分支、零子任务、子先结清及 reviewer 已冷休眠的直接证据。Office 恢复有两次 SIGKILL、Worker 写后未知及重交 F 后单次派发的记录。普通 Probe 的 E2E-HOST-01 已覆盖五处强退和 Final、idle cutoff、Closing 三种事件时点。两个普通 Agent 又在同一实际免费模型各执行、回读、结束一次，满足 G2 对一个真实 profile 编码与合法历史重放的要求。G2 的其他故障与权限条款仍未齐。[取消整机测试](../../../super-agent-host/test/cancellation-journey.test.mjs#L63) · [普通 Probe 强退](../../../super-agent-host/test/generic-probe-recovery.test.mjs#L73) · [真实模型账本](generic-two-agent-free.json) · [冻结退出条件](../batches/03-host-integration.md#L45)

12 月 11 日 00:15 CST，受控模型再次跑通三人正常验收。主管退回初稿并验收 v2，随后向 Chief 交独立部门稿。已休眠的 Chief 从新的 Worker 打开待审根任务，实际模型请求覆盖了这次部门提交的原通知。经审核、重复发送及原公司重开，原私聊只有一条正式交付和一张回执。本轮 14 项业务评分均通过。公开 Driver rc.2 / Adapter rc.3 另在真实 Electron 窗口用免费模型完成一次短句交付，耗时 32.267 秒，重开后目标和回复仍各一条。在该时点真实模型的三员工正式交付仍待验收。[冷唤醒、审核与交付](../../../super-agent-host/test/normal-review-journey.test.mjs#L225) · [本次受控回执](three-agent-invoices.json) · [两次窗口实测](desktop-free-smoke.json)

## 范围与读法

表内每个 ID 对应冻结索引的一行。PASS 只用于已有记录直接满足该行全部适用断言的情形。NOT_RUN 表示全案未验证，可以有已通过的子断言。BLOCKED 指联合验收依赖的具体证据尚缺。FAIL 用于已运行且没有满足评分标准的场景。条件能力单列适用范围，只有实测拒绝才构成 DISABLED_PROFILE 证据。无行号的“缺”表示本次未找到该断言的运行记录。[196 项索引](../03-acceptance-catalog.md) · [D01 层级、故障切点与 profile](../01-integration-acceptance.md)

截至 12 月 11 日 00:04 CST，196 个目录 ID 中 5 项 PASS、7 项 BLOCKED、184 项 NOT_RUN。PASS 为 D01-H01-04、W01-08、V10-EXT-03、PBR02、PBR05。B01 与 V10-EXT-02 的真实本地 Worker 断言已通过，两行仍缺冻结的 L5；E2E-HOST-01 和受控取消旅途 J05 独立于此计数。P01-19 曾失败的诊断子例已复验通过。可按职责跳转到[调度与会话](#h02-调度与-h03-会话)、[持久化](#h04-持久化与恢复)、[静态呈现与只读报告](#p01-版本化静态内容与-w01-只读报告)、[Office](#office-业务与组织)、[权限与联合专项](#h01权限联合专项)、[Office 增量与发布](#office-增量与发布门)、[贯穿剧本与 IM07](#贯穿剧本旅途与-im07)。

产品基线 HEAD 为 `2214c681f57bcebcfeb106d9d985c68ba462cc15`，含并行开发的未提交文件。复核时 114 个产品源码、测试及验收脚本指纹为 `8988dc79b2a7c3696b4c80fda513f2e12c4ef87e424304b23298d3ee2b410c3f`。按路径字节排序，对每个文件串接“路径、NUL、内容 SHA-256 的 32 字节”再取 SHA-256。取样范围为 Host 和 Office 的 src/test、Human Console 的 src/tests、scripts/acceptance，含 Git 已跟踪和未忽略的新文件。追加取消旅途和桌面验收自检后，同范围 116 个文件的取样指纹为 `a6fa242228c845dc8c110116e4961f9ebe33c15e7de3972b6ace1549f53c18d8`。22:52 时锁文件 SHA-256 为 `d668a3a05c11880bba23807ce0e574c72c14cb8d1c1f6eb688743a49a0a4a430`。23:23 复验时为 `645bc66c54eae872df5172fcf44daf4040507c07e90179946733a9fb0bab3ecd`，Host 加载的五个公开平台包版本不变。本机为 Darwin arm64/APFS、Node 24.24.0（ABI 137）、pnpm 10.15.1、better-sqlite3 13.2.0 / SQLite 3.54.1。五包来自精确 Registry 锁，平台复测用干净提交 `ced7b41e3756cfa70737d8b2bacdd6ac47a6ffea`。[发布与消费](managed-platform-rc.md) · [五包完整性记录](platform-registry.json)

23:09 CST 补充 P01。真实 Office Worker 的 MyRole 在 11 个本机 HTTP 模型请求中走过版本 1、2、3、4，版本 3 与 1 同文，4 与 2 同文。每个正常已接受的编辑请求核对原 C/D、实际请求字节、静态块来源摘要及 Worker epoch。撤权物理释放后同一安装以新 grant 和新实例重开，只供给版本 4。低预算路径保留一份未消费的完整 6,144 字节 ToolResult，零实际发送，真实重建一次，持久 J 指针未变。预算恢复后同一 Session 的实际模型请求收到同一原工具的全部结果，源 Worker 只执行一次。独立的原 Office 消息由其真实业务输入完成交接。[MyRole 与回执测试](../../../super-agent-host/test/static-presentation.test.mjs#L90) · [生成原回执的 Worker](../../../super-agent-host/test/fixtures/static-receipt.mjs)

23:17 CST 原始失败。公开 Driver 0.4.0-rc.1 将此低预算本地失败记为 H `E_RUN_INCOMPLETE`，Human 显示 `app_unavailable_retrying`。两台 Worker 均正常，冻结要求是上下文阻塞或明确诊断。当次脚本仅记录这两个值，P01-19 的诊断子例判 FAIL。全 Host 测试复跑 46/46、零跳过，含先前失败的取消及普通 Probe 测试。真实模型端点、tokenizer、Provider 溢出/重试、独立摘要及 256 KiB 静态高水位联验仍待完成。[P01 §6.3](../../platform/01-versioned-static-view.md#L202) · [实际 H 与 Human 状态](../../../super-agent-host/test/static-presentation.test.mjs#L323)

23:23 CST 同场复验通过。Host 将已发布 Driver 在原 Run/permit 上实际抛出的预算异常写入 H。用同一 Office、同一受控输入上限与原 6 KiB Worker 回执重跑，磁盘读回 `MODEL_INPUT_BUDGET_EXCEEDED`，可信 Human 返回 `context_blocked`，两者已纳入回归断言。正常预算后原工具的完整结果实际送入同 Session，原 Office 消息完成交接。组合测试 8/8，同文字伪错误不能冒充已发布 Driver 原异常。同期 Host 全套 53/53、零跳过、耗时 33.85 秒。真实 Provider L4、纯静态高水位和需 J 的分支继续单列。[修复后原场景](../../../super-agent-host/test/static-presentation.test.mjs#L346) · [相同文字负对照](../../../super-agent-host/test/managed-driver.test.mjs#L202)

### 可复跑的证据

以下缩写后接源文件行号，例如 H488 指第 488 行开始的命名测试。计数用于核对命令，逐案结论以具体断言为准。

| 记号 | 实际边界与入口 |
| --- | --- |
| H | 真实文件 SQLite、锁、子进程。H488 另有真实 Worker 独立写库和 SIGKILL。H768 的 D/E/F、参数与结果由测试直接提交给 Host 存储接口。[storage-host.test.mjs](../../../super-agent-host/test/storage-host.test.mjs#L227) |
| X、G、C | 真实 Host 进程、Runtime/Office Worker、SQLite，HTTP Provider 为本机脚本。X73/107 是启动窗口强退与 F 重试，G15 是自然休眠/再唤醒及撤权，C14 断言真实当轮 Home/Tool 进入模型请求。[X](../../../super-agent-host/test/scheduler-epoch.test.mjs#L73) · [G](../../../super-agent-host/test/scheduler-office.test.mjs#L15) · [C](../../../super-agent-host/test/office-handoff.test.mjs#L14) |
| 崩溃测试 | 四代真实产品 Host、真实 Office Worker、两次 SIGKILL、本机脚本 Provider。第一次停在 A 落库、Office Outbox ACK 之前，第二次停在 Office 业务 commit 后、Host F 之前。继任按原记录执行只读查询，原 Host operation 保持 unknown。再以显式新请求重试相同业务 key，只返回原 Task。[切点](../../../super-agent-host/test/crash-restart.test.mjs#L79) · [进程与派发断言](../../../super-agent-host/test/crash-restart.test.mjs#L361) |
| N | N63 以本机 SSE 从真实三员工请求选择 Native 工具，走实际产品 Host、Office Worker、可信 Human API。受控来源以先后两个文件的内容哈希供人工核查，授权核查是 D01 允许的推进路径。测试未派发独立外部业务 Tool 并等待其原 operation 的真实迟到 F。复测输出关联了 root/child/原 DM、两项 demand、grant、report、verification、delivery receipt。[取消、Home 提醒与交付](../../../super-agent-host/test/cancellation-journey.test.mjs#L63) |
| L、D | L 使用可控 Kernel/Runtime/Office 依赖验证调度器。D 使用真实 Driver 和 Host 事务、合成 Source 与受控传输验证请求/结算。D157 的重建标记由测试 Source 发出。[L](../../../super-agent-host/test/scheduler-lifecycle.test.mjs#L122) · [D](../../../super-agent-host/test/managed-driver.test.mjs#L75) |
| O、A | 本版 Office 测试共 12 项。O 的 9 项直接调用 Office Service 与实际 SQLite。A 的 3 项使用公开 Runtime、真实 Node Worker、当轮 observe/adopt 与 Native Ref，由测试选择每个工具和输入。A203 验来源与正式交付，A418 验独立委托，A465 验 Router 离任。可信服务方法由测试直接调用。产品 Scheduler、Driver 与三名自主模型员工在 F02 单独核验。[O](../../../apps/office-app/test/service.test.ts#L59) · [A203](../../../apps/office-app/test/runtime.test.ts#L203) · [A418](../../../apps/office-app/test/runtime.test.ts#L418) · [A465](../../../apps/office-app/test/runtime.test.ts#L465) |
| API、UI、M | 本机可信入口/租户、Office Ref 路由、模型选择。UI 含 fixture 客户端与实际 launcher 退出测试。桌面窗口经过单独的交互验证。[API](../../../super-agent-host/test/desktop-service.test.mjs) · [Ref](../../../super-agent-host/test/human-task-evidence.test.mjs) · [M](../../../super-agent-host/test/model-profile.test.mjs) · [UI](../../../apps/human-console/tests) · [窗口记录](desktop-c0.md) |
| E、K、Q | 同一平台提交。E88 等通过真实 SDK Worker 或指定 backend 验证 E/F 和控制写入，K201/440 用可控 backend 验证迟到退出和隔离，Q44/82/108 是真实 Worker 的 Static、协商和 preview。[E](https://github.com/zhangweijp/AgentOrientedTUI/blob/ced7b41e3756cfa70737d8b2bacdd6ac47a6ffea/runtime/src/kernel/managed-execution.e2e.test.ts#L88) · [K](https://github.com/zhangweijp/AgentOrientedTUI/blob/ced7b41e3756cfa70737d8b2bacdd6ac47a6ffea/runtime/src/kernel/execution-backend.test.ts#L201) · [Q](https://github.com/zhangweijp/AgentOrientedTUI/blob/ced7b41e3756cfa70737d8b2bacdd6ac47a6ffea/runtime/src/kernel/versioned-static.e2e.test.ts#L44) |
| P、V、Y、U | P 为 Producer 与 Store，V 为 Adapter 候选/已确认集合，Y 为实际 Worker 折叠后重采，U 为受控传输/受管 Driver。[P](https://github.com/zhangweijp/AgentOrientedTUI/blob/ced7b41e3756cfa70737d8b2bacdd6ac47a6ffea/core/src/snapshot/versioned-static.test.ts#L11) · [V](https://github.com/zhangweijp/AgentOrientedTUI/blob/ced7b41e3756cfa70737d8b2bacdd6ac47a6ffea/agent-driver-adapter/src/versioned-presentation.test.ts#L23) · [Y](https://github.com/zhangweijp/AgentOrientedTUI/blob/ced7b41e3756cfa70737d8b2bacdd6ac47a6ffea/agent-driver-adapter/src/versioned-presentation.e2e.test.ts#L9) · [U](https://github.com/zhangweijp/AgentOrientedTUI/blob/ced7b41e3756cfa70737d8b2bacdd6ac47a6ffea/agent-driver/tests/core/managed-work-loop.test.ts#L85) |
| SP | 在真实受进程锁保护的 Host 和 Office 数据库上，使用已装公开包。HTTP 对端是脚本 Provider，只替换其预算参数，C/D/H、Worker 发布/执行、物理释放与业务操作均走生产路径。对每次检查的请求以原始 HTTP SHA-256 和字节数关联 C。真实静态块的摘要、instance、registration、sourceEpoch 来自被接受请求的贡献。[SP](../../../super-agent-host/test/static-presentation.test.mjs#L90) |
| FP、FC | 两个普通 Probe Agent，实际 Host、独立 Worker、SQLite 与 loopback HTTP。FP 对 permit/Worker 上限 1 和 2、丢 A ACK、陈旧水位/跨源、交接、静默释放及卸载后的转发取证。FC 另含真实 Final、idle cutoff、Closing，到达断言见下方 G2 表。FC 使用配对进程，对 D、E 后已产生效果且 F 前、F、G、H 五处逐一 SIGKILL，核对原回执、持久副作用日志及继任模型输入。[FP](../../../super-agent-host/test/generic-host.test.mjs#L148) · [FC](../../../super-agent-host/test/generic-probe-recovery.test.mjs#L362) |
| WI | 实际 Host、两租户、Office Worker、SQLite 主连接索引与可信 HTTP/SSE，模型为本机脚本。三次失败经同一真实接收者生效，另有不同参数、一项无接收者、三次相同成功查询。按原 operation 逐项读回 E/F 与 Worker 回执。[隔离与报告](../../../super-agent-host/test/watchdog-integration.test.mjs#L157) · [SQLite 原事实](../../../super-agent-host/test/watchdog-integration.test.mjs#L210) |
| 单人、三人、评分 | 已保存实际 OpenRouter 运行。首轮单人发票所用评分器 FAIL，三人五轮 INCOMPLETE。12 月 11 日验收程序单测 18/18，含错票行、错原号、数量/金额、草稿与双重交付对照。原账本中的当时评分保留。[单人](single-chief-invoices.json) · [三人](three-agent-invoices.json) · [评分对照](../../../scripts/acceptance/acceptance.test.mjs#L46) |

```sh
# 产品仓。首轮 39/39、10/10、21/21、11/11，零跳过；后续同场复核见各行
node --test super-agent-host/test/{managed-driver,scheduler-epoch,storage-host,scheduler-lifecycle,scheduler-office,office-handoff,model-profile,desktop-service,human-task-evidence}.test.mjs
node --test super-agent-host/test/crash-restart.test.mjs  # 另测 1/1，零跳过
node --test super-agent-host/test/{static-presentation,managed-driver}.test.mjs  # 23:23 修复后 8/8，零跳过
node --test super-agent-host/test/watchdog-integration.test.mjs  # 另测 1/1，零跳过
node --test super-agent-host/test/generic-{host,probe-recovery}.test.mjs  # 23:28 复核 10/10，含三个到达时点及五次 SIGKILL，零跳过
pnpm -C super-agent-host test:run  # 23:23 修复后全 Host 53/53，零跳过
node --test super-agent-host/test/cancellation-journey.test.mjs  # 另测 1/1，零跳过
pnpm -C apps/office-app run test:run  # 23:43 产品仓 12/12；另从隔离源码副本构建再跑 12/12，均零跳过
pnpm -C apps/human-console run test:run
node --test scripts/acceptance/acceptance.test.mjs  # 12 月 11 日 18/18；含桌面和 Probe 的验收目录合计 29 过、1 项条件跳过
node --test scripts/acceptance/desktop-ui.test.mjs  # 另测 4 项通过、1 项打包窗口用例按条件跳过
# 平台仓 ced7b41e。本次 2/2、23/23、5/5、42/42
pnpm -C core exec vitest run src/snapshot/versioned-static.test.ts
pnpm -C runtime exec vitest run src/kernel/{managed-execution.e2e,versioned-static.e2e,execution-backend}.test.ts
pnpm -C agent-driver-adapter exec vitest run src/versioned-presentation{,.e2e}.test.ts
pnpm -C agent-driver exec vitest run tests/core/{managed-work-loop,tool-result-budget}.test.ts
```

## H02 调度与 H03 会话

| ID | 状态 | 已核对的证据与尚缺断言 |
| --- | --- | --- |
| T01 | NOT_RUN | FP148/265 有真实 1/2 两档下的 FIFO、活动 Worker/permit 峰值和静默释放，L122 有受控调度。缺同身份并发 trigger/Attention 与等待者 Turn 持有的直接计数。 |
| T02 | NOT_RUN | U85、L146 验证等待合并/暂停时迟到 permit 归还。缺真实多 Agent 的 revoke、resume、显式唤醒计数。 |
| T03 | NOT_RUN | U112 有持续 debounce 的 maxWait。FC199/215/243 的真实可靠事件分别在 H 已提交、自然 idle cutoff 与 close arm 后进入 A，四个原请求各交接一次。缺 debounce 已武装时碰到截止、纯热更新与 drain 的竞态。 |
| T04 | NOT_RUN | D75、U125 验证成功提交和重试。缺空/截断/filter/提交失败同签名重试、实际回收与派发计数。 |
| T05 | NOT_RUN | FP79/162 有丢 ACK 的原 ID 重投，FC170/269 的新可靠责任只提交 A、不发调度门铃，之后由原请求完成。L204、H1064 有分页。缺指定 batch=1、同页先有两项 Pending 且无新事件的组合。 |
| T06 | NOT_RUN | D99/135 证明同文副本与独立摘要不交接。缺真实溢出 A→managementOnly 后保留 A 及重启额度。 |
| T07 | NOT_RUN | FP176/224 验真实原 grant 发布与跨 Agent/卸载重装后责任路由；G15、O336 有撤销与恢复。缺迟到第一次/重复受理和控制持久化竞争。 |
| T08 | NOT_RUN | L194/204、C14 分别覆盖容量与单个真实业务帧。缺 X 健康/Y 不可用一起预备、多次 fit 空请求计数。 |
| T09 | NOT_RUN | L176 已测 Desktop 延迟释放。缺 App 已开而 Source 订阅抛错、已登记 Desktop 返回失败两个部分启动切点。 |
| T10 | NOT_RUN | L194、K104 与 E297 各测容量/去重/启动结果。缺真实等待容量后旧 Turn 失效且初始化为零的联验。 |
| T11 | NOT_RUN | E202 验证本地窗口真实变更/旧 revision 拒绝。缺实际 open/close、代际偏好、失效先后及下次激活。 |
| T12 | NOT_RUN | U178/211、K201/440、L176 有原回调、清理失败与迟到释放。缺反馈/旧 toolTurn/提交失败混合后另一员工实际复用槽位。 |
| T13 | NOT_RUN | G15 有热撤权/实际释放。缺慢 Tool 依赖 close、toolsEnabled/configRef 改动与并发 resume/Watchdog。 |
| T14 | NOT_RUN | U198/228、D135 有逐次准入和同 Run 摘要。缺共享 Profile 轮换横跨实际 Provider retry/Compaction。 |
| T15 | NOT_RUN | C0 仅可信 Human 配置已见 API。缺管理 App/旧回调在模型实际路径的拒绝及零状态变化。启用契约留存。 |
| T16 | NOT_RUN | H488/996/1064、X73 覆盖真实死亡、未知与局部隔离。缺持久撤权未完成、普通休眠和未决同时重启。 |
| T17 | NOT_RUN | C0 未选 PTC。缺送入旧 Console 值、尝试 PTC 调用和重建失败后再准入被拒的负例。 |
| T18 | NOT_RUN | H257、L163/176 有所有权及未交接证据。缺真实 shutdown 中新受理/失败关闭竞争与逐请求 ACK。 |
| T19 | NOT_RUN | H488 单 Worker 独立 SQLite+强退，A203 三 Worker 共用 Office Service。缺多个独立 Worker 数据库与 Host 主连接同时事务、强退压力。 |
| S01 | NOT_RUN | G15、D135、桌面重开各有单项证据。缺同一 Session 跨冷重启/Driver 重建/Compaction 的原 grant、当前 Turn 全链。 |
| S02 | NOT_RUN | H617/923 有完整组/迟到事实。缺同毫秒 Q1/Q2 逆序、多 Region 重文、冷热同 revision 与摘要顺序。 |
| S03 | NOT_RUN | H410/563/923 有原 operation 结算。缺跨请求同 ID 且同 assistant 文不同结果、歧义批次零派发。 |
| S04 | NOT_RUN | D75、H410 有原工具组一次提交。缺连续 Final 与 feedback 重采下 user 锚点、零持久化和零自唤醒。 |
| S05 | NOT_RUN | D115/176 有原未知与 Crash 诊断。缺三类 Note、首次只读再崩和已交接未决全集。 |
| S06 | NOT_RUN | D99 区分相同文本的副本。缺 A 在原 Host 块丢弃而 B 同时晚到、双方独立的完整场景。 |
| S07 | NOT_RUN | D99/135、U198 验证部分关联和后置 gate。缺 recoveryHistory 借用旧快照后撤权，实际发送数为零。 |
| S08 | NOT_RUN | C14 有本机 chat-completions wire；普通 Probe 的两个实际免费模型请求对原 assistant call、参数和紧邻 tool result 逐项成功重放。缺来源碰撞、part 拆合、重试及该 profile 的错误编码负例。 |
| S09 | NOT_RUN | C14、L204 有完整首帧与受理检查。缺 X 空/Y 有效、后续仅 view_updated、四类空态与额度重启持久。 |
| S10 | NOT_RUN | H410、U168 验证已接受组与失败停止。缺同批歧义/截断、D 提交失败后零新增派发、对应真实崩溃。 |
| S11 | NOT_RUN | U211/228 有失败释放与超预算清理。缺 pre-send/overflow 两条路径分别失败、零不安全采样的产品联验。 |
| S12 | NOT_RUN | D135、U228 证实同 Run 无 Tool 摘要。缺实际 Provider 的各终止原因、撤销/过大/J 失败与完整预算。 |
| S13 | NOT_RUN | H923、SP 保存并再次实际发送原 6 KiB 工具单元；普通 Probe 在真实 profile 下一正常请求编码本人的原 G。缺携原 Provider 签名/唯一 jobId 的长期历史、J 后重启并向目标模型重放。 |
| S14 | NOT_RUN | H563/617 支持原 operation 和重启后 checkpoint。缺 J 切换时强退、Q1 晚于 Q2 且跨归档/净化。 |
| S15 | NOT_RUN | Y9、Q108 验证折叠/取消 preview。SP 证真实 Office 撤权与新实例只发当前 MyRole。缺同一真实 Provider 轮中折叠、Compaction、净化/Resident 失效。 |
| S16 | NOT_RUN | G15 有撤权事实，U228 有摘要无 Tool。缺含历史 Provider 注册的真实重放与当前权限降级联验。 |
| S17 | NOT_RUN | 缺 C0 旧摘要/window Note 敏感净化、归档权限与未决事实。C1 Memory、E1 Knowledge、PTC 污染须各自启用再验。 |
| S18 | NOT_RUN | U125/198 覆盖受控实际传输的重试检查。缺共享授权在摘要/normal 借用历史期间撤销以及已发送响应并发提交。 |

## H04 持久化与恢复

| ID | 状态 | 已核对的证据与尚缺断言 |
| --- | --- | --- |
| R01 | NOT_RUN | H227/257/300 实际验证双锁、文件替换、半初始化、别名与进程退出。未见挂载别名及同 PID 额外 fd 的完整组合。 |
| R02 | NOT_RUN | H257/895/1024 验证双进程、迁移和回滚。缺多独立 DB 同时写、未关 iterator、WAL 增长/阈值/有界维护。 |
| R03 | NOT_RUN | Office 在 A 后/Outbox ACK 前强退，FP79 复投同一原 ID。FC170/269 在同一存活 Host 的三个时点直接受理 A、没有直接调用调度唤醒，原责任均可追踪并交接。缺 A 前强退等窗口。 |
| R04 | NOT_RUN | H326 有重复受理。缺 7 天终态 GC 后扩大 W、超窗 Pending、可信时钟跃迁/校准的整组复投。 |
| R05 | NOT_RUN | C14 有单 App 首个真实 Home。缺空/非空对照、只读热 preview、冷额度耗尽且重启不复位。 |
| R06 | NOT_RUN | H617、U125/198 区分请求/尝试。缺真实 C 获许可后发送前 SIGKILL、实际 Provider retry 和重建的计量。 |
| R07 | NOT_RUN | FC79/372 在原 D 提交后、E 前直接杀死 Host，继任保留原操作和正确锚点。D75/99/115/176、H410 验 Note 与 D。缺 D 前/歧义、失权和截断的联合对照。 |
| R08 | NOT_RUN | FC79/85/372 对真实 Probe 的 D 后/E 前、已写业务效果但 F 前强退，继任原效果零或恰一次。Office 崩溃测试有写后 unknown。E88/202 有 Worker/本地 arm。缺混合批次与已本地改窗口后强退。 |
| R09 | NOT_RUN | E88/202/297、U198 覆盖结构化拒绝/旧窗口/启动结果。缺在真实等候 Turn 时失效、send 抛错与产品持久 E 对照。 |
| R10 | NOT_RUN | X107 首次 F 写失败后重交原 F，真实 Worker 只派发一次。E88/228/260、H563/600 有迟到/冲突。缺真实 Provider 混合组中 channel loss 与下一项 F 前禁派。 |
| R11 | NOT_RUN | SP 证真实 Worker 6 KiB F/G 在低预算恢复后完整重送、源工具只执行一次。FC87/92/382 在小回执 F/G 两侧强退。缺同一 6 KiB F-delivery/G 间强退、close_view removal、Q1/Q2 和二次崩溃。 |
| R12 | NOT_RUN | D135/157、H617 有 J 和无 J 重建。缺 J 前后真实强退、摘要截断、旧 Context cleanup/reset 失败及继任续跑。 |
| R13 | NOT_RUN | E202、H617 有窗口变更和生命周期记录。缺旧 open 的回执晚于新 close 后重启验证偏好单调。 |
| R14 | NOT_RUN | G15 真实热撤权和再开，H326 持久授权。缺慢 Tool、真实 Provider retry 与多 Agent 共享配置交叉。 |
| R15 | NOT_RUN | C0 自主管理未选。缺实际模型管理请求拒绝、旧 IPC 回调无副作用的负例。I 后 ACK 丢失属未来启用门。 |
| R16 | NOT_RUN | API 有可信 Human 建司幂等。缺自主创建被拒且不改持久额度的负例。启用时须测换凭证/退役/并发。 |
| R17 | NOT_RUN | G15、H617 有撤权和 checkpoint。缺敏感后继 J 前后强退、旧归档访问与仍未释放时拒入。C1/E1 另列。 |
| R18 | NOT_RUN | H257/300/488/1064、X73 有真实 SIGKILL、匹配 epoch 与未知外部执行器不接管。缺仍活的独立外部子进程/原 epoch 混淆对照。 |
| R19 | NOT_RUN | H923 保存待交付内容，H768 有 W01 floor。缺 GC 与 activeTail/未决引用/授权计数并发、事务中强退后的依赖复查。 |
| R20 | NOT_RUN | E147、K440 有 F 失败、terminate-only 与真实退出，H895 有损坏/旧库拒绝。缺真实 SQLITE_FULL/IOERR、再次强退及备份恢复链。 |
| R21 | NOT_RUN | FC92/97/133 覆盖真实 G 后 H 前和 H 后死亡，继任可见原结果且不重派。H996 有三次真实退出后只封锁故障 Agent。缺存活 Host 中 G 门铃丢失、纯热 C→D 前强退和重复唤醒对照。 |

## P01 版本化静态内容与 W01 只读报告

| ID | 状态 | 已核对的证据与尚缺断言 |
| --- | --- | --- |
| P01-01 | NOT_RUN | Q82 证实 required 对 legacy 在 initialize 前失败、普通安装可用。Y9 两命名空间并存。缺跨旧/新 consumer 的空串与无 grant 矩阵。 |
| P01-02 | NOT_RUN | P26/Q44/82 验完整集合、显式空/legacy 无 sidecar。SP 将实际 Office MyRole 摘要/授权绑定及 sourceEpoch 与本机 D 对齐。缺真实 Static-only 首帧和明确空集合的产品输入对照。 |
| P01-03 | NOT_RUN | SP 证 1→2→3→4。3 与 1 同文、4 与 2 同文，原块不改，每版按真实 normal D 的来源/摘要/epoch 追加。P11 有跳采。目标实际 Provider 编码及中间未采样重入联验仍缺。 |
| P01-04 | NOT_RUN | P11 验证 entries 换序后幂等。缺 JSON 字段换序、同 epoch conditional observe 和实际不重复确认的联验。 |
| P01-05 | NOT_RUN | P11/26 验证同版异文被拒、degraded、合法新版修复。缺产品同 R 集合冲突期间实际模型不可获旧 current。 |
| P01-06 | NOT_RUN | P26 拒绝旧 epoch，Q44 持久基线阻止重开回退并接受合法修复。缺旧 instance 迟发与当前健康并发的产品链。 |
| P01-07 | NOT_RUN | P11 直接覆盖 R7→R8 空、旧/新 key 过低、跳采 R10。V23 涵盖未确认删除。缺跨 Host reset/Compaction 后的实际校验和重加。 |
| P01-08 | NOT_RUN | V49 区分同文 legacy/vstatic、两个安装，Y9 实际 Worker 双命名空间。缺两个真实 Agent 失权一方且另一方 D coverage 正常。 |
| P01-09 | NOT_RUN | Q44、SP 有同安装新实例、稳定 incarnation、Office DB v4、新 grant 的真实完整重发。缺 Host 死亡与比较证据已丢/尚存的分别重放。 |
| P01-10 | NOT_RUN | SP 直接验证受控撤权/重开后旧 SearchResults Ref 在实际 E 前被拒、旧 grant 不接收新 F。O336/G15 有授权隔离。缺卸载重装同名新 incarnation 时旧 frame/preview 迟到。 |
| P01-11 | NOT_RUN | P26、Q44 证实合法提交锁存、失败候选不污染、未观察的显式空与只读取最后真实帧。缺产品业务已提交而 publish 失败，从权威 DB 修复。 |
| P01-12 | NOT_RUN | Y9 实证折叠后 reset 可只读重采两类 Static 且无业务 Tool。Q108 验证取消与迟到槽位。缺与产品 Compaction、同安装换代/授权 gate 同时联验。 |
| P01-13 | NOT_RUN | V49 已关闭来源在 reset 后从当前重建排除。缺实际关闭期间业务库删除 key 后重开及 normal wire 差集。 |
| P01-14 | NOT_RUN | SP 在旧 HTTP 请求仍打开时撤权，原 D 未接受。真实资源释放后新 grant 的首次输入只保留当前 v4，原 Ref 记 not_dispatched。缺 SDK 真实 retry/撤销与晚到响应竞态、目标模型。 |
| P01-15 | NOT_RUN | C1 Memory Resident 未选。现有 Memory 独立测试无法证明跨重开、净化、披露及 pin/unpin/forget 的完整版本契约。 |
| P01-16 | NOT_RUN | SP 在实际本机 wire 与原 D 核对 Home 首次 updated、后续 unchanged、新实例重开 updated。V73 有 hint 与空区。缺目标 Provider 的实际编码/预算、所有块分类。 |
| P01-17 | NOT_RUN | SP 观测撤权中断原实际请求，后继只确认自身 current。V73 有迟到确认拒绝。缺实际 400/429/503、空/截断与 Q1 晚于 Q2 的目标模型链。 |
| P01-18 | NOT_RUN | C14、D99 分别证实真实 Home 与同文副本不交接。缺静态业务、空诊断、仅指令、折叠/省略及无关 Y 的逐项 wire 对照。 |
| P01-19 | NOT_RUN | 23:17 公开 Driver 的低预算诊断子例 FAIL，23:23 同一输入在 Host 修复后 PASS。SP 实测 H 为 MODEL_INPUT_BUDGET_EXCEEDED、Human 为 context_blocked、安全重建一次、零 HTTP/零 J，原 6 KiB 回执与同 Session 恢复。V93 有 256 KiB 单测。缺仅静态高水位、需 J/cleanup 失败及目标实际 Provider。 |
| P01-20 | NOT_RUN | P11/26、V49/93 测 128 key/UTF-8/高水位。SP 在本机 HTTP 原文中核对 XML 转义及已接受静态块的真实摘要。缺完整 JSON/wire/retained 上界及目标 Provider 结果。 |
| P01-21 | NOT_RUN | V23 重试未确认删除。缺删除请求失败后真实 D 确认、HotIdle 有/无原待办的唤醒计数。 |
| W01-01 | NOT_RUN | WI159–176 证实两个真实同参 Worker 失败不报告，第三个在同一实际接收者触发一次 notice，另一个参数被排除。原 F 原因为 OPERATION_KEY_CONFLICT。缺 raw_rejected/TOOL_INVALID_ARGS 与 15 分钟边界。 |
| W01-02 | NOT_RUN | H768 两项同批 accepted/failed、旧事实迟到后保留 warning。缺真实 B 的 D 和 E 两种命中、原历史切点分别核对。 |
| W01-03 | NOT_RUN | WI237–240 有同一 effective scope 的三次实际 succeeded 搜索，报告仍仅原失败组。缺逐项验证空结果内容及高负载大量成功反例。 |
| W01-04 | NOT_RUN | WI233–240 同 Worker 不同正文的孤立失败未并入。H768 有合成的不同 viewInstanceId。缺不同真实 Workspace/Terminal 同参、B 成功但原 A 仍未决。 |
| W01-05 | NOT_RUN | WI200–206 真实撤权后旧样本和原安装引用保持。WI241–246 无接收者被排除、实际 Worker 派发为零。缺同名重装及系统 close/inspect 重用临时 ID。 |
| W01-06 | NOT_RUN | H768 的报告可重启读回。缺跨 Session/epoch、更名工具前缀、临时 mount 不能合并的实测。 |
| W01-07 | NOT_RUN | WI173–176/216–232 逐项核对三个原 operation 的多份 E/F 原事实，样本唯一。H768 有迟到回填。缺 D/E 双命中、重复通知与 cursor 重放。 |
| W01-08 | PASS | WI67–69 在不同真实模型请求复用同一 toolCallId。WI173–176/216–233 的原 SQLite 记录证实同一 Worker、三个不同 request 和 operation 均属于唯一 notice，样本无漏计或误去重。 |
| W01-09 | NOT_RUN | H768 合成同批 A accepted/B failed。缺交换 A succeeded 的对应无 warning 对照及实际 E 发生时点。 |
| W01-10 | NOT_RUN | WI227–246 有实际 effective Worker/terminal_failed，以及无合法 View 接收者时零派发、排除原因和 partial_with_gaps。E88 有部分运行时拒绝。缺真实 busy/schema/失效 Ref 的 raw_rejected 对照。 |
| W01-11 | NOT_RUN | H768 有 warning 后迟到成功和封口。缺同毫秒 A 先结算再补扫、重启重建历史 B 时点。 |
| W01-12 | NOT_RUN | H768 有 accepted 成员。缺只有一个长期 accepted/pending、无同签名 B 的持续负例。 |
| W01-13 | NOT_RUN | H768 已测 floor 跨重启。缺两次亚阈值失败后 kill、第三次触发及 cursor/报告提交两侧强退。 |
| W01-14 | NOT_RUN | H768 显式记录 coverage gap。缺报告局部事务故障/毒丸有限重试并观察实际 D/E/F/G 继续。 |
| W01-15 | NOT_RUN | H768 可读 floor、gap。缺报告表失效/证据容量枯竭时 H04 大载荷 GC 与硬依赖保留。 |
| W01-16 | NOT_RUN | WI177–183 可信只读 GET 的跨租户/其他员工隔离，错凭证 403，写入口 404。WI44 证模型实际工具目录无 watchdog。缺以 App/Helper/管理 App 各自身份尝试读写。 |
| W01-17 | NOT_RUN | WI102–110/177 检查真实报告与每个样本允许字段，原敏感标记未泄露。H768 有读取最小化。缺 48 MiB、低熵参数、恶意错误码、轮换和最坏成本。 |
| W01-18 | NOT_RUN | H768 有显式 gap，H895 有损坏库拒绝。缺 cursor 反复失败、局部 vs 真 FULL/IOERR/CORRUPT 及 gap 自身失败。 |
| W01-19 | NOT_RUN | H768 包含失败后成功和另一未决。缺新一/三次失败分别不归旧组/独立触发及成功后同批新尝试。 |
| W01-20 | NOT_RUN | 缺超过 16 个未决成员、仅可见 16 个已结算而隐藏成员仍 unresolved、人工关闭保持不确定。 |
| W01-21 | NOT_RUN | WI177–198 两次可信 Human 读取分别覆盖命中和降级。控制状态与原值相同、autoInterventionEnabled=false，另一个正常工具成功。缺 Note/额外 LLM、重试额度、重建/准入副作用逐项计数。 |
| W01-22 | NOT_RUN | WI185–195/241–246 在真实不匹配个案的 cursor 追平时报告覆盖不全，提供排除原因及数量。缺所有 Native 都被排除、零报告仍显示覆盖不足的独立场。 |
| W01-23 | NOT_RUN | H768 保留 warning/notice 并认领迟到结果。缺 quiet 封口、峰值等级、成员饱和及交错旧回执对照。 |
| W01-24 | NOT_RUN | 缺真实主线程/SQLite/IPC 并发积压、长 Ref、每微批/事件循环/派发延迟与最坏值。 |
| W01-25 | NOT_RUN | 缺时间回拨/异常前跳、可信校准下 A 15min/quiet/TTL 冻结、B 以 seq 独立工作的记录。 |
| W01-26 | NOT_RUN | H768 有省略 capture 的 D、有持久 floor。缺 E 才取得、跨 gap/旧备份/身份版本不补写 D 的历史切点。 |

## Office 业务与组织

23:43–23:47，产品仓 9 个 Service 与 3 个 Runtime 测试全部通过。用相同源码及已安装公开包在隔离目录重新构建后，仍为 12/12。主场景同时呈现两条 Owner 消息和一条 Chief 回复，只有选中的第一条关联根任务。缺来源、双来源、选 Chief、覆盖子任务来源以及内部根的正式交付均被拒。本轮根任务 `3e254e0a-d806-4240-b6f4-54bf8d969b08` 的原私聊收到消息，SQLite 唯一 HumanDeliveryReceipt 为 `40013126-972a-4016-9a49-be177454fc20`。员工提交的业务链接指向父任务。[原消息选择](../../../apps/office-app/test/runtime.test.ts#L229) · [已保存的引用](../../../apps/office-app/test/runtime.test.ts#L358) · [消息和收据事务](../../../apps/office-app/src/service/chat.ts#L194)

原评分器（SHA-256 `7693ab6f8e3048e913bf9961af7a6940d8e65de665ee34a06f2c92c7300f9a07`）对上述实际交付给出 8/14。它将句末 `5,200.` 误判为没有送达财务结论，并把 `Freight 680 is separate. SOP: match rows.` 误判为六张相符。它也会接受不存在的 `PO040/GR040` 等长编号，或在 INV04 表行借用下一行的正确采购/收货号。12 月 10 日 23:55，在相同 Worker 场景重新采集原消息、两个实际接受版本和原 DM 回执，先用修正金额/编号边界的中间版（`bb17e5d`）得到 9/14。[同场业务原文](../../../apps/office-app/test/runtime.test.ts#L369) · [原额与原号对照](../../../scripts/acceptance/acceptance.test.mjs#L46)

12 月 11 日 00:04，按表行归属来源并区分发票数和金额后，对**同一份 23:55 业务记录**复算为 8/14，仍为 FAIL。正确送达两笔金额及唯一原 DM 回执均通过。六个缺项为八票清单、六张相符、两笔逐票采购/收货依据、差额合计、可执行 SOP、独立部门结论。收据 `0057c3d7-ca2b-4855-841f-ad9b08883431`，根提交正文 SHA-256 `0011fe8ae0d0de13d62db9b1ee29dab1bd70918673236b7d3e8b01c3e169a534`，原 DM 正文 SHA-256 `e275a949a43b41d4a9e6ed4dc55d89b6da2fa985013bc38041faa76d92fce075`。单据在表中按当前行核对，自然正文可跨行叙述同一发票，六张可由汇总或六张逐票结论证明。此样本的成绩独立于实际三员工的原始账本。运费原判据保留。[来源划分](../../../scripts/acceptance/grade-office.mjs#L23) · [六张判定](../../../scripts/acceptance/grade-office.mjs#L52) · [错行、遗漏与真实计数对照](../../../scripts/acceptance/acceptance.test.mjs#L59)

| ID | 状态 | 已核对的证据与尚缺断言 |
| --- | --- | --- |
| B01 | NOT_RUN | A418 中 Chief 预置内部根并实际释放；Router 在独立 Desktop 委托、Executor 提交、Router 验收。双方分别从真实 SearchResults 用同一 taskId 打开，均读到 Alex 接受、任务修订 3、提交 v1。审计会话为零，随后只发一条 DM，前后任务列表相同。该行为已在 Worker 与 SQLite 验证，缺产品 Host/Driver、可信人机入口与自主员工的 L5 场景。[双端投影与反向对照](../../../apps/office-app/test/runtime.test.ts#L434) |
| B02 | NOT_RUN | 崩溃测试有 ACK 丢失后原绑定和单一业务事实，G15 自然冷启动。缺三角色独立从 Home 核对业务完成与受理。 |
| B03 | NOT_RUN | O218 拒绝旧 assignee 的写，O336 重发不能复活旧 grant。缺 E2 接手、旧读权显式撤销、全部旁路同 ID 的 L5。 |
| B04 | NOT_RUN | A203 旧 v1 submit 被拒，新 v2 退回/再审。缺两个授权主体同时决定同一待审版本的真实并发。 |
| B05 | NOT_RUN | 崩溃测试中业务写入、原回执丢失后同 key 只产生一项。缺 View publish 失败、员工及 Router 按各自 Home 对账、L5。 |
| B06 | NOT_RUN | API 对 Office Ref 再授权。缺 reviewer/Chief 从只引用私聊的成果读、搜、计数/不存在等价与合法补证。 |
| B07 | NOT_RUN | O336 和 C14 各有旧 grant、真实业务首帧。缺加载/读库故障/合法零工作三帧及同名重装旧 Outbox。 |
| B08 | NOT_RUN | A203 展开业务 Ref。缺 20 个普通进度更新、一次真实指派/提交后逐角色 Home、唤醒数。 |
| B09 | NOT_RUN | C1 私有 Memory 未选。已有独立 App 测试。未验证两个实际员工、Resident、撤权与折叠/Compaction。 |
| B10 | NOT_RUN | API 有 Human 建司。缺人类在聊天“同意”、Router/Chief 尝试创建均无配置变化，以及未知创建回执的核实。 |
| B11 | BLOCKED | A203 有受控两级验收和原回执。da77d07f 的三人委托中，根任务待审通知进入 Chief 的请求，根任务没有审核决定。e4485785 的真实 Chief 自首页打开并验收部门 v1，原请求和 Office 回执对应同一稿件，后续无正式交付。冷启动及第六个待审项另有受控页面证据。各层自然唤醒、审核和正式交付仍须用同笔委托核对。[实际打开与审核](f02-e4485785/chief-review-sequence.json) · [角色页面与搜索回执](office-review-home-2026-12-11/README.md) |
| B12 | NOT_RUN | A203 有两层成果。缺普通进度不唤醒 Chief、其合法下钻及必须介入时独立通知的真实旅途。 |
| B13 | NOT_RUN | API/H768 有租户及报告隔离。缺第二 Tenant 同形业务 ID 对搜索、计数、详情、缓存、Ref 与 Helper 全负例和合法对照。 |
| B14 | BLOCKED | A203 已覆盖合法人类来源及内部根拒绝。c0b2f8d0 有真实三员工原目标的唯一正式回执，能从原生窗口打开同一根任务。8832dfc9 的受控限流场景有原生窗口证据。另在受控三员工的源码集成中，Office 已提交正式消息后强制终止 Host，两代间只派发一次发送，重启从原私聊读到相同回执和根任务 r3。本地集成与故障注入（L2/L3）通过，真实模型八票旅途中的故障组合仍待验。[正式发送回执丢失](office-b14-receipt-loss/README.md) · [真实三人回执](neon-acceptance-2026-12-11/real-three-agent-window/formal-receipt.json) · [限流恢复后的窗口与回执](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/recovery-window-evidence.json) |
| B15 | NOT_RUN | 缺普通专业问题、一般阻塞与重大风险三种目标下自主向主管/Chief 的选择及主动取证。无脚本替代。 |
| B16 | NOT_RUN | C0 私聊缺非成员的搜索/预览/附件/Attention 全负例。E1 私密频道、申请及历史授权不在本轮。 |
| B17 | NOT_RUN | A203 通过当前 Ref 在 Home/Task/Conversation 间操作并冷重开。缺主管 Profile→私聊、无权对照和实际 schema 规模/通知。 |
| B18 | NOT_RUN | E1 Calendar 未选。缺测 C0 当前 Turn 不暴露日历入口的负例，启用后需验到期、冷唤醒、取消及撤权。 |
| V01 | BLOCKED | A203 验证受控两级闭环，A418 验证 Task 与 DM 相互独立。第五轮真实模型沿原委托完成两级派单、子验收和部门稿，根状态 pending_review，原 DM 没有正式回执。 |
| V02 | NOT_RUN | A203 真实旧 submit 和新 v2，O218 单独改派。缺旧 reassign/cancel/update_requirements 各对同对象 revision 的并发拒绝。 |
| V03 | NOT_RUN | API 的租户边界只覆盖若干路由。缺猜另一租户和第三方私聊/Channel、Ref/链接/计数及无存在性泄漏。E1 另验。 |
| V04 | NOT_RUN | 崩溃测试两次真实 SIGKILL，F 前原 operation 保持 unknown，显式原 key 返回同一条业务记录。缺业务 View publish 失败、不同语义冲突及 L5。 |
| V05 | NOT_RUN | Y9 折叠无业务 Tool，A203 关闭一个业务 View。缺 OrganizationDetail 真 edit、hint/omitted 后拒旧工具。Knowledge 是 E1。 |
| V06 | NOT_RUN | 缺 C0 实际 Profile/Overview 唯一替换、版本冲突/旧角色文本、各受影响安装 P01。C1 Memory/Resident 延后。 |
| V07 | NOT_RUN | O259 验证并发消息与已读水位。缺 recent 5/中心前后二条及 100+ 消息满容量滑窗、Ref 保留/拒过期。 |
| V08 | NOT_RUN | O100/289/365、C14、G15 覆盖热水位/租约/冷交接。缺真实慢工具、onClose、后台 refresh、initialize 并发与全程 ACK。 |
| V09 | NOT_RUN | E1 Knowledge 未选。其 aggregateRevision、并发 WorkingRevision/签核旅途无运行证据。 |
| V10 | NOT_RUN | N63 完成实际 Root/Child、unknown 待核实、先拒交付、独立核查、确认和重复 delivery 去重。缺旧取消 revision 直接拒绝的并发对照及来自原业务调用的迟到回执。 |
| V11 | NOT_RUN | Q44 有通用完整版本集，A203 走 C0 Worker。缺 C0 全 schema 中 E1 EntityType/Tool 的强制拒绝、Office MyRole 修改后重建。C1 Resident 另验。 |
| ORG-01 | NOT_RUN | O59、A203 有三人建司和真实冷重开。缺各 Desktop 从自己的视图读取同一部门和当前 Profile、重开计数。 |
| ORG-02 | NOT_RUN | 缺实际编辑 Overview/Profile 后自主选人并验证角色、权限与业务字段不变。 |
| ORG-03 | NOT_RUN | A203 从 Task/Home 开业务详情。缺 Profile→获准 DM 与未授权对照、正确当前 View/Ref 的联合链。 |
| ORG-04 | NOT_RUN | O59、API 有可信建司和幂等。缺并发绑定/无效主管/第二 Chief/离任后保留历史及真实跨租户拒绝。 |
| ORG-05 | NOT_RUN | 缺员工普通问题先主管与重大问题直接升级的真实模型对照及 Task 责任保持。 |
| ORG-06 | NOT_RUN | API 与桌面交互实证 Human 建司。缺模型借聊天同意创建被拒，未知结果核实不会重复绑定。 |
| ORG-07 | NOT_RUN | API 实测同 Host 多租户业务入口及单人可信调用。缺实际 Agent 伪造 tenant/绕过授权对象的完整路径。 |
| ORG-08 | NOT_RUN | Q44/Y9 是通用 P01。缺 Office 修改主管/部门/个人后跨三安装重新发布、冷重建/失权/无额外唤醒。 |

## H01、权限、联合专项

| ID | 状态 | 已核对的证据与尚缺断言 |
| --- | --- | --- |
| D01-H01-01 | NOT_RUN | H326 持久核对原 Agent/Desktop，桌面重启见三名原员工。缺两个独立映射同时核对、冷休眠者重启后零推理。 |
| D01-H01-02 | NOT_RUN | A203 三个实际 Desktop 与同一 Kernel。缺不同授权配置和逐个关闭时其他 Desktop 正常继续的联合断言。 |
| D01-H01-03 | NOT_RUN | L122/146、U85 证实并发等候/撤票。缺真实同 Agent 并发激活只造一个 Driver、内部更新也受全局上限。 |
| D01-H01-04 | PASS | FP 的 pure 与 two-permits 均仅安装普通 Probe，两个真实员工各自受理原事件、实际模型请求、Native E/F/G/H、静默释放。FC 独立验证其死后恢复。 |
| D01-H01-05 | NOT_RUN | K201/440、L176、H1064 分别验证原资源、延迟退出与恢复隔离。缺真实 Host→Desktop close 失败再开全过程。 |
| D01-H01-06 | NOT_RUN | H326 有持久控制，E202 有窗口。缺显式 open/close 与自动关闭后的 Workspace 偏好及跨暂停/卸载授权恢复。 |
| D01-H01-07 | NOT_RUN | L194/204 证实安全边界释放和等待。缺共享真实 Worker 槽同时被动态 open/新激活竞争时的准入计数。 |
| D01-H01-08 | NOT_RUN | FC199/215/243 有真实 Final 后、idle cutoff 和 Closing 三个阶段的可靠 A。U85/112/178/211、L146 分测其他阶段。缺 debounce 未到、paused pending、thinking 尚无 toolTurn 与 releaseContexts 中更新/关闭的完整反例。 |
| D01-H01-09 | NOT_RUN | K201/440 有冻结旧报告/新退出，H1064 有外部未证不接管。缺多 Worker 独立 DB 与 Host 主线程事务并发下强退的组合。 |
| D01-SEC-01 | NOT_RUN | A203 有 Native 的错误 View/Ref 拒绝。缺 actor/安装伪造、toolsEnabled=false 下 Native/PTC/Ref 与初始化副作用的完整负例。 |
| D01-SEC-02 | NOT_RUN | H326、O336、G15 证同安装重授新 grant、旧 Worker/Outbox 拒绝。缺同名新 incarnation/旧 adopted route 与多主体同 ID。 |
| D01-SEC-03 | NOT_RUN | H326/1064 验独立 grant 和旧请求，L146 有暂停。缺 revoke/accept 同时竞速与多个 Helper 目标的严格状态结果。 |
| D01-SEC-04 | NOT_RUN | G15、L176 有热撤权和不确认释放时的 fence。缺 starting/closing、toolsEnabled/configRef 降级与 Adapter.update 同时测试。 |
| D01-SEC-05 | NOT_RUN | G15 有普通热撤权。缺标准撤权保合法旧摘要与敏感净化剥离来源、完整 Tool 组及仍授权 App。 |
| D01-SEC-06 | NOT_RUN | API 拒无效人机凭证。缺实际模型在暂停、无管理权、旧安装、自修改、跨 Agent config 和“聊天审批”等被拒且无状态变化。 |
| D01-SEC-07 | NOT_RUN | C0 自主创建未选。缺模型负例、持久计数不被退役/凭证变化绕过。启用配额须另验。 |
| D01-SEC-08 | NOT_RUN | M9/26、U289 的模拟非敏感凭证验证显式拒绝/限价。缺受控 Worker/Command 环境哨兵、撤权时实际零回退。 |
| D01-SEC-09 | NOT_RUN | 可信 Human API 已有。缺实际模型尝试安装未授权宿主级工具、伪造管理 Source/派发的联验。 |
| D01-SEC-10 | NOT_RUN | X73、崩溃测试证明 Node Worker 可按原 epoch 恢复。H1064/K440 分别保持未证外部执行隔离。完整独立命令进程负例仍缺。 |
| K01 / JC01 | NOT_RUN | FC92/97 的 G 后 H 前与 H 后分别真杀，FC170 的可靠 A 无直接门铃。U178 有 H 失败保留原 Run。缺 G 门铃丢失而进程存活、该处并发 trigger、真实清理/持久 H→下一 C 的次序计数。 |
| K02 / JC02 | NOT_RUN | SP 有真实未消费 6 KiB、预算下零发送、恢复后保真无重派。H923 有未交付事实。缺独立 A/B 成员、复用 toolCallId、满容量与跨 epoch 的实际编码。 |
| K03 / JC03 | NOT_RUN | C0 自主管理未选。缺模型/旧回调直接触发 I 的拒绝。未来须验证独立 IPC 乱序、取消与外层 unknown。 |
| K04 / JC04 | NOT_RUN | E147/174 在实际 backend 生命周期拒绝未 arm 的 write，K440 有真实退出边界。缺业务 Host 的 epoch 变化/DB FULL 注入后逐 phase 完整账本。 |
| K05 / JC05 | NOT_RUN | L146/194、H996 各有预约取消/安全回收/持久恢复机会。缺首票 B commit unknown 时零启动、同类机会不退款。 |
| K06 / JC06 | NOT_RUN | X107、D75、H923 有 F 首次失败、完整交付/恢复。缺真实模型混合批次、保真预算归一化、cleanup 失败与随后禁止派发。 |
| D01-H04-SP01 | NOT_RUN | E174 对 hello 后、initialize write 前独立拒绝。E147 支持 terminate-only。缺 Host 真 SQLITE_FULL、epoch/revoke 分别注入并计实际 initialize=0。 |
| D01-H04-SP02 | NOT_RUN | 管理 IPC 未选。缺 C0 不受理未经绑定旧 SDK 回调的实际负例。未来需取消/退出与 I 并行。 |
| D01-P01-COND1 | NOT_RUN | SP 在同 Session 真实应用/Source 预算不足时确认清理、重建一次、零摘要发送/零 J。D157 与 Y9/Q108 分别有模拟高水位和真实 preview。缺实际静态前缀超高水位而动态正文可 fit、原 preview 清理与目标模型的独立联验。 |
| D01-P01-COND2 | NOT_RUN | SP 对实际本机 HTTP 请求按 C/D 关联，经认证贡献核对已接受源版本、摘要与原 Worker。撤权中的 C 不会获得 D。缺目标 Provider 真实 wire 及迟到 Q1 不倒退 Q2 的联验。 |
| D01-W01-EXT01 | NOT_RUN | WI216–246 联验出产品实际 E 的 effective receiver、F 的 Worker 原因、无接收者时零派发。E88 有部分运行时拒绝。缺摘要局部失败仍派、可靠 E/F 失败禁派和摘要输入上界。 |
| D01-W01-EXT02 | NOT_RUN | H768 有 seq 切点。缺 D 空/E 有时禁止回填、亚阈值重启、同毫秒与异常时间的历史恢复。 |
| D01-W01-EXT03 | NOT_RUN | H768 有封口与 floor。缺 GC 后迟到 E/F 不再触发、第 17 个未展示成员仍阻止结清。 |
| D01-W01-EXT04 | NOT_RUN | H768 显式持久 gap/floor。缺报告表写入真实失败时独立 gap 可落盘且恢复硬依赖优先。 |
| D01-W01-EXT05 | NOT_RUN | 缺唯一主连接、实时 IPC/D/E/F、高基数积压的样本量、微批大小、最长耗时及存储故障分界。 |
| D01-W01-EXT06 | NOT_RUN | WI177–195 实测可信只读、租户与错误凭证、排除后明确覆盖不足。缺时间/密钥变化以及 cursor 追平且零报告。 |
| OFF-R3.1-01 | BLOCKED | G15 真实自然休眠、resourcesReleased、新业务事件自动冷启动。O100/336/365 有旧证明拒绝。缺在同一真实桥接关闭失败或丢失时保持 unverified、不得错误冷开。 |

## Office 增量与发布门

| ID | 状态 | 已核对的证据与尚缺断言 |
| --- | --- | --- |
| V08-EXT-01 | NOT_RUN | O289 在真实 Service 断续租后阻断，重登/发布方恢复。缺保留 Runtime 实际 observe、暂停 Worker timer 后 E41 的全链。 |
| V08-EXT-02 | NOT_RUN | O100/336/365 各核对登记、旧 Worker 与退出。缺 Service 重启/旧 ACK 迟到/同 seq fault→repair 组合及原责任恢复。 |
| V08-EXT-03 | NOT_RUN | X73 有准备后绑定前死亡及原请求恢复，C14 有首个真实 Home。缺 opening 失租、预检失败和 initialize 失败时的定序与首帧。 |
| V08-EXT-04 | NOT_RUN | C14 将原 Office 水位与实际本机请求关联。缺普通 view_updated 不自唤醒以及相同原 requestId 贯穿失败重试/接受响应。 |
| V08-EXT-05 | BLOCKED | G15 给出自然关闭和下一事件自动冷启，O289/365 给出失租、旧证明拒绝。缺真实桥接丢失/未释放的反例和 L5。 |
| V10-EXT-01 | NOT_RUN | O141 拒旧 Worker 凭证，N63 证原模型连接关闭、无子提交、合法替代者报告和 Router 确认。缺在仍可报告的同一子任务上，未先获授任何代报权的主体被拒的直接证据。 |
| V10-EXT-02 | NOT_RUN | A465 在旧 Native Turn 撤销 Router 安装并物理释放。Nina 只获 Root 报告授权，Omar 只获 Child 确认授权。未结 Child 进入清理；核查前拒绝，独立核查后两项 settled，原 assignee/reviewer 保留。跨任务写入、原私聊和 Owner 来源消息均拒绝。两位替代者只安装了 Office；未实际尝试受限来源 App。替代与核查直接调用 Office 服务，缺可信入口的产品 L5。[授予与负例](../../../apps/office-app/test/runtime.test.ts#L509) · [结清与原角色](../../../apps/office-app/test/runtime.test.ts#L575) |
| V10-EXT-03 | PASS | N63 中 Human 同时报告/确认被拒，unknown 在独立证据到达前保持 pending 且不能交付。可信 Human 核查两份受控来源后 Router 独立确认。覆盖契约允许的人工核查路径。 |
| V10-EXT-04 | NOT_RUN | N63 撤销持有旧请求的 Executor、拒绝双签、正式交付重复 key 只留一份。缺 report/confirm 并发、旧父 revision 与重复清理 key 的直接对照。 |
| V10-EXT-05 | BLOCKED | N63 证明 Root 先报告，有两个原可靠 demand、相应 Home 与交付去重；A465 另见根自身结清后继续等待 Child。缺无 Child、Child 先结清、已冷 reviewer 被唤醒及自己确认后的无重复唤醒。 |
| PBR01 | NOT_RUN | 本版有干净平台 SHA、五个精确版本/下载摘要、固定锁。缺当前候选逐包发布前占用查询及许可/engines/exports 核对记录的全套定位。 |
| PBR02 | PASS | 当前候选有两次独立构建逐包内容一致、三种隔离消费者首装/冻结重装、34 步通过。验证器实际检查 TypeBox、Driver patch 和 lifecycle。[本次记录](managed-platform-rc.md) · [验证器](https://github.com/zhangweijp/AgentOrientedTUI/blob/ced7b41e3756cfa70737d8b2bacdd6ac47a6ffea/scripts/release-local.mjs) |
| PBR03 | NOT_RUN | 迁移记录有受限本地配置的忽略规则和候选授权目标。缺本版产物/脱敏日志扫描与 Token 完全不进构建/测试/Worker 的隔离证据。[首次迁移](../04-platform-release-and-repository-split.md) |
| PBR04 | NOT_RUN | 五个公开 tarball 逐个读回双哈希和专用 tag，授权记录可查。缺本版部分发布/结果 unknown 时的对账或其受控演练。[Registry 回读](platform-registry.json) |
| PBR05 | PASS | 五包逐一从公开 Registry 读回并核对摘要。独立产品源码副本根据同一锁冻结安装、离线重装并执行公开入口检查、包含真实 Office Worker 的 Host 套件。三种隔离 consumer 的首装属于 PBR02。[本版记录](managed-platform-rc.md) · [公开包摘要](platform-registry.json) |
| PBR06 | NOT_RUN | 历史记录有建仓、Memory 源提交/许可证及隔离 clone。历史清单列 32 个 docs 路径，目前 11 个字节相符、20 个有修改、1 个原路径不存在。缺变更文档与迁移源的对应核对，专项旧稿亦已标注缺失。[迁移来源](../../../apps/memory-app/migration/PROVENANCE.md) · [历史哈希](../review-manifest-r2-historical.md) |
| PBR07 | NOT_RUN | 早期 GitHub clean clone 验证 Memory/CI。本版从隔离源码副本安装后全量 check。缺包含本版未提交产品改动的干净 git clone 与同一 commit 的 Registry Probe/ABI 重跑。[本版消费记录](managed-platform-rc.md) |
| PBR08 | BLOCKED | 平台新 RC 已发布且产品已锁定。X01–08、D01 全门及 IM07 仍有下列缺口。[平台交付](managed-platform-rc.md) · [D01](../01-integration-acceptance.md) |

## 贯穿剧本、旅途与 IM07

这些 ID 独立于上述 196 项。Office 整机程序可执行 f02、single、handoff、smoke。独立 Probe 入口运行两名普通员工。此次从本地账本及实际发送观测代码核对真实 Provider 的既有结果。[整机入口](../../../scripts/acceptance/run-office.mjs#L38) · [D01 完整剧本](../01-integration-acceptance.md) · [A00 用户旅途](../../apps/00-business-suite.md#L389)

| ID | 状态 | 实际入口与首要缺口 |
| --- | --- | --- |
| E2E-HOST-01 | PASS | 冻结范围为 L2/L3。FP 与 FC 覆盖双 Agent、1/2 两档、丢 ACK/门铃、当轮输入、Native E/F/G/H、FIFO、静默释放、五处强退与三个事件时点。另有一条真实 profile 的 L4 正常路径：两人各一次 Native、各在下一已接受请求中重放本人原 G，最终释放。完整故障边界见下方 G2 表。[实际模型账本](generic-two-agent-free.json) |
| E2E-OFFICE-01 | BLOCKED | 真实八票已在同一委托上完成两层派单、独立部门提交与 Chief 审核。正式稿、唯一原私聊回执、第 3 代窗口打开的根任务及修订号 3 均已核对。员工首稿直接获批。独立专项实证同一子任务被退回并重提 v2、v3，部门亦两次重交，均未验收到最终送达。正式发送回执丢失后仅交付一次已有独立 L2/L3 取证。L5 仍缺同一旅途修订后获验收并送达，以及重复提交、回执丢失、旧轮次改派/E2 和逐层冷唤醒的规定组合。[本地回执故障](office-b14-receipt-loss/receipt-loss-proof.json) · [运行账本](f02-formal-2026-12-11/three-agent.json) · [同一回执](neon-acceptance-2026-12-11/real-three-agent-window/formal-receipt.json) |
| E2E-OFFICE-02 | BLOCKED | N63 完成真实 Host 下 Executor 撤权、可信核查、独立确认、Home 通知与唯一原 DM 交付。A465 另在 Worker 环境实测 Router 离任替代两职。缺该分支的产品可信授权与来源 App 隔离、无子/子先结清分支及已冷 reviewer 实际唤醒。 |
| E2E-OFFICE-03 | BLOCKED | G15 证实自然关 → 实际释放 → 新事件自动冷开，O289 证失租阻断。缺同一真实 Worker W40/E41、Service 重启、迟到 ACK/释放、桥接失败与重新发布的故障序列。 |
| E2E-P01-01 | BLOCKED | SP 贯穿真实 Office MyRole/受控模型原文、同文高版本、撤权释放和重开、旧 Ref 拒绝、完整未消费 6 KiB 与同 Session 无重派。预算诊断已修复并同场复验。缺纯静态高水位、实际 Provider L4 与相应 Compaction/权限反例。 |
| J01 | PASS | 三个独立员工分别分派、提交和审核，Office 按创建人身份派生审核人。子任务获批时父任务仍是已分派；主管另交部门稿后由 Chief 验收并交回人类原私聊。重启保留原委托，最终三人均休眠并释放资源。终态只有一张回执，窗口可从原私聊打开根任务。[状态变化](f02-formal-2026-12-11/state-transitions.jsonl) · [实跑与资源释放](f02-formal-2026-12-11/three-agent.json) |
| J02 | NOT_RUN | 缺两部门普通问题/重大升级的自主对照和真实 DM ACL，见 B15。 |
| J03 | NOT_RUN | O259 测已读水位。缺真实 Chief 主动搜索、历史锚点双向加载合并且不自唤醒。 |
| J04 | NOT_RUN | A203 需求 v2，O218 单独改派。缺活动 Child 阻止父改派/改要求及实际 E2 接手的组合。 |
| J05 | PASS | N63 的实际员工 Worker 完成冻结旅途的取消、不递归改写、原效果保留、Child 清理、证据未齐时拒绝交付与唯一最终交付。调用由本机脚本 Provider 选择。扩展故障见 V10 各行。 |
| J06 | NOT_RUN | Knowledge 为 E1，Memory 为 C1，未选入 C0。未运行两种能力各自的产品旅途。 |
| J07 | NOT_RUN | API、真实桌面免费模型及重开记录有可信人类建司。缺实际 Profile/Overview 局部编辑、权限保持和受影响 MyRole 同事务。 |
| J08 | NOT_RUN | O259、API 有读水位与租户隔离。缺私密邻近定位、100+ 满窗推进、多个域读取故障的真实业务旅途。 |
| IM07-01 | NOT_RUN | 真实临时公司含 Chief/Router/Executor，A203 三 Desktop，API 有另一租户。缺同一完整 fixture 的第二租户同形 ID、改派 E2 及三份安装/grant 的可重放 manifest。 |
| IM07-02 | BLOCKED | F01 的受控故障剧本已过，两个普通 Probe 另有真实 profile 各自的 wire、接受响应、原 G 重放与退出。Office A 后/F 前另有强退，X107 的原 F 重交单派。仍缺 Host+Runtime+Office 其余 A–J 切点、DB failure/不释放及相应跨层证据。 |
| IM07-03 | BLOCKED | 签名包 c0b2f8d0 的三人独立派单、部门结论、两笔来源/差额、FR02 运费、SOP 和唯一 Human 回执都有实证。独立专项已有真实退回及两份修订稿。[修订证据](f02-revision-2026-12-11/revision-history.json) 所引用的 D01 E2E-OFFICE-01 仍缺同一笔修订稿通过两级审核并送达、改派及故障组合。主管稿已存原提交 ID 与指纹，本轮可逐字复算的原文为交付给人的正式稿。[原始正式稿](f02-formal-2026-12-11/formal-delivery.md) · [业务账本](f02-formal-2026-12-11/three-agent.json) |
| IM07-04 | NOT_RUN | A203 旧 submit、O218 旧 assignee 拒写。缺两个 Tenant+E2 在实际过期 submit/review/reassign、撤销全部读/计数/Ref 时的联合负例。 |
| IM07-05 | BLOCKED | N63 覆盖真实 Host 撤销 Executor、两个可靠 Home 通知、替代报告、可信核查及唯一交付，A465 覆盖本地 Router 离任双替代。缺该替代的完整可信产品路径、来源 App、其他定序和已冷 reviewer 负例。 |
| IM07-06 | BLOCKED | G15 正向自然释放和下一事件、O289 失租负例。缺 E2E-OFFICE-03 的真实旧登记/故障桥接与恢复。 |
| IM07-07 | BLOCKED | SP 实证 MyRole、旧 Ref、已修复预算诊断与完整 6 KiB 的本机 wire。WI 有真实 Worker 异常、只读报告与 SSE 权限。缺目标实际 Provider、100+ 消息、W01 压力/延迟及 P01 剩余条件。 |
| IM07-08 | BLOCKED | 三员工正式交付 983,469 ms，整轮 44 次 HTTP 200，606,629 token，峰值 2 个 Run / 3 个 Worker；同包单人于 58,723 ms 派单，未产个人稿，4 个已确认响应共 28,768 token，1 次传输未知。无同质量产出的成本对照，全量适用项和完整资源/恢复评价仍缺。[同包单人原始记录](f02-formal-2026-12-11/single/single-chief.json)[最新结论](desktop-acceptance-decision.md) |

### G2 通用 Host 复核

**E2E-HOST-01 的 L2/L3 已通过，IM03 对至少一个真实 profile 的编码与历史重放也已有证据。G2 仍为 BLOCKED。** 两份本机 Probe 测试复跑 10/10，耗时 14.30 秒；覆盖五步剧本的故障和边界。真实免费模型成功运行的原记录另行离线复核，两端各 2 次实际请求、2 个 HTTP 200、一次成功 Native 和一次副作用；各自的第二个已接受请求完整重放本人的原工具组并正常 Final，四个资源登记全部释放。脚本在本次实际发送前用 C 的摘要和字节数匹配原请求，另按 D 接受的 attempt 核准重放。该实测使用一个槽位、一种模型及正常短历史。[D01 普通 Host 剧本](../01-integration-acceptance.md#L63) · [IM03 出口](../batches/03-host-integration.md#L45) · [真实 profile 账本](generic-two-agent-free.json) · [原 G 配对](../../../scripts/acceptance/run-generic-probe.mjs#L39) · [实际发送](../../../scripts/acceptance/run-generic-probe.mjs#L157)

| D01 原条件 | 实际复核结果 |
| --- | --- |
| 剧本第 1 步 · 原责任和丢信号 | FP 的 Probe 先写本地持久 Outbox，原安装/grant 的 A 首次提交成功后故意抛弃 ACK。在产品入口，这次 ACK 失败跳过本次直接唤醒。后继受理保持同一 requestId/attentionId，原请求至少试两次。FC 的三个时点仅写入持久 A，没有向调度器发唤醒。[丢 ACK 与身份](../../../super-agent-host/test/generic-host.test.mjs#L78) · [产品 ACK 后才发门铃](../../../super-agent-host/src/agent/scheduler.mjs#L329) |
| 剧本第 2 步 · 当轮采样、实际 wire、D 与 Native | FP 在本机 HTTP 原文读到指定员工的 Probe 事件和当轮 Native 工具，SQLite 中逐项核对原 D、正确 grant、真实 Runtime F、完整 G 和 tool-round H。陈旧发布水位获得零 coverage，原 Attention 留存。在临时副本仅为真实调用加观测，两名员工各自确认同一轮次的原 Note 采样→Adapter 观察→真实 adopt 返回→C→覆盖原 Attention 的 D。该次 alpha 请求 `720bc6cc-703e-46c6-8b27-9e087e2f5d8c` 的员工内事件序号为 5–9，beta 请求 `9fffdeb6-3adb-442e-9051-bbd6d3df9245` 为 0–4。[受理与真实回执](../../../super-agent-host/test/generic-host.test.mjs#L162) · [HTTP 请求](../../../super-agent-host/test/generic-host.test.mjs#L269) · [Host Source 顺序](../../../super-agent-host/src/agent/managed-driver.mjs#L403) |
| 剧本第 3 步 · Final、idle cutoff、Closing | 初始和 Final 后的事件在同一 Worker 完成。Final 事件插在 SQLite 已读回 normal-final、原 permit 尚占用时。idle 事件在静默至少 120 ms、activeRuns=0、无 Pending、真实 closeAndDrain 入口处受理。Closing 事件在原 resourceRunId/runtimeInstanceId 的 close 授权持久化、尚未释放时受理。后两次各验证“先 A、后原资源释放、再预留新实例”。四次原事件在同一 grant/incarnation 各交接和执行一次，三份 Desktop 关闭报告均已释放，未决调用和失败项均为零。[Final 与 close 授权](../../../super-agent-host/test/generic-probe-recovery.test.mjs#L199) · [idle cutoff 与原实例顺序](../../../super-agent-host/test/generic-probe-recovery.test.mjs#L243) |
| 剧本第 4 步 · 强退恢复 | 分别在 D 后/E 前、Worker 已产生效果但 F 前、首个 F 后、G 后、H 后杀死实际 Host。继任按原 operation 显示 interrupted_before_arm、unknown、succeeded_delivery_unconfirmed 或已发布的结果，原 Worker 效果计数为 0 或 1。前任释放证据关联原 epoch/instance。另一员工原 Pending 可独立完成。[切点](../../../super-agent-host/test/generic-probe-recovery.test.mjs#L73) · [继任原事实、效果和实际输入](../../../super-agent-host/test/generic-probe-recovery.test.mjs#L103) |
| 剧本第 5 步 · 通用性、FIFO、容量与释放 | pure/two-permits 两组只安装普通 SDK Probe。同一 Kernel 的两员工各有独立配置，真实 permit/Worker 峰值分别为 1 和 2。单槽组按 FIFO 分配，两槽组同步等到两次真实请求并发。原事件只产生一次业务效果，静默后两方 Dormant、活动 Worker 为零。[峰值与物理关闭](../../../super-agent-host/test/generic-host.test.mjs#L183) · [FIFO 与并发 HTTP](../../../super-agent-host/test/generic-host.test.mjs#L299) |

| IM03 / G2 条款 | 已取得的证据 | 尚缺或转交的原条件 |
| --- | --- | --- |
| IM03-01 组合与 G1 前置 | H227/257 有真实双锁，FP/FC 复用生产 Registry、SQLite 和有限 Kernel。平台有独立公开包、契约与 Adapter 集成回归。 | G1/X01–04 全门尚未逐项签收。R02、R20 与 D01-H04-SP01 缺真实 FULL/IOERR、提交结果不明和相应生命周期核验。 |
| IM03-02 准入与 IM03-03 目标准备 | FP 观测双容量、FIFO、目标独立，陈旧源的 D 不产生交接。 | T01 的同身份同时激活/等待者 Turn，T02 的 pause/cancel/revoke 组合，K05 首票 B 提交不明的零启动仍缺。 |
| IM03-04 Workspace | E202/G15 有局部窗口与真实释放。 | T10/T11、R13 仍缺动态 open 后失效零初始化、旧 open 回执晚于新 close、偏好跨重启。 |
| IM03-05 Session、IM03-06 A–J 时序 | FP 的原 Note、实际 wire 与 D，FC 的 D/E/F/G/H 原操作恢复和 SP 的 C/D 已验证。 | R06/R07 的实际 C 前后歧义，K01 存活进程丢 G 门铃，K04/K06 混合派发、反馈清理及 R12 的 J 前后强退。 |
| IM03-07 预算与 Compaction | SP 保留完整 6 KiB、同 Session 恢复并提供明确预算阻塞，D135/H617 分别有摘要和 checkpoint。 | K02、S11–17 的多未消费成员、混合工具历史、J 后长历史及选定模型实测。P01 静态高水位归 IM04。 |
| IM03-08 可靠重查 | FP79 与 FC170 有实测丢 ACK、无直接 A 门铃的重新发现和三处到达。 | T05 的 batch=1、两个既有待办、无新唤醒及耗尽后的重启持久额度。 |
| IM03-09 权限与 IM03-10 关闭 | FP/FC 有原授权、真实释放与五处强退。SP 另有真实在途撤权及旧 Ref 拒绝。 | T13/T14、R14、D01-SEC-04/05 的配置轮换与敏感净化，以及 DB 不可写时的 terminate-only 特例。 |
| IM03-11 能力范围与 §4 释放桥接 | Node+Native 在真实 Worker 上执行。H1064 有缺退出证明的外部执行器被拒自动恢复。FC 有匹配原实例的释放报告。 | K03、D01-SEC-06/07/09 和 D01-H04-SP02 的实际禁用负例或启用证明；未验证 PTC/服务端工具继续禁用。Office verified-cold 联验归 IM06/07。 |
| IM03 §5 出口 | L2/L3 普通 Host 剧本和至少一个真实 profile 编码/合法历史重放要求均已满足。OpenRouter 的 nvidia/nemotron-3.5-lightning:free 在双方各自原 Session 中实际接收同一 toolCallId、工具名、原参数和完整结果，两次重放请求均由 D 接受。[账本](generic-two-agent-free.json) · [逐项比对](../../../scripts/acceptance/run-generic-probe.mjs#L39) | 冻结的 T01–19、S01–18、R01–21、K01–06、H01/H05 补充与 H04 两专项须逐项完成。长历史/J、溢出/重试、权限与故障原条件见各行；其他模型无此证据。 |

### F01–F08 与 A–J 切点

| 夹具 | 已执行的部分 | 下一份能判案的证据 |
| --- | --- | --- |
| F01 | 普通 Probe 两 Agent、真实共享 Kernel，受控环境实测 1/2 两档、四个可靠事件、三个释放报告、五处强退。额外在一个真实免费模型实测原 Handoff、Native、完整原结果的实际重放、正常 Final 与释放。 | 已完成 E2E-HOST-01。T01 同身份并发/等待者 Turn、T03 纯热更新等仍按目录各自核验。 |
| F02 | c0b2f8d0 有一笔三人原私聊交付，另有一笔真实退回重交后未交付。da77d07f 两级派单成功的那笔，主管接受员工 v1，Chief 的请求收到根任务审核通知，结束时部门 v1 仍待审。e4485785 的真实 Chief 已验收部门 v1，但无员工子任务、无原私聊回执。相同包的受控复验证明限流耗尽及 Host 重启后可显式恢复、唯一送达。另用源码 Host 独立验证了正式发送回执丢失，Office 原记录保留且实际只发送一次。[交付故障原始记录](office-b14-receipt-loss/receipt-loss-proof.json) · [两人实际审核与终态](f02-e4485785/README.md) · [受控恢复](office-429-recovery-e4485785/README.md) · [旧包修订与反馈](f02-revision-2026-12-11/revision-history.json) | 同一笔修订被接受、内容核对无误并正式交付，以及 D01 指定的重复提交、回执丢失、旧轮次改派、E2 接手和各验收人冷恢复证据。[三人已交付的原始账本](f02-formal-2026-12-11/three-agent.json) |
| F03 | Office 四代 Host 两次 SIGKILL。FC 对真实 Probe 的 D、已产生 E 效果但 F 前、F、G、H 共五次，原序列/释放/后继 wire 可核对 | C/J、F-delivery 的 6 KiB/窗口结果、二次崩溃和相关旧授权。 |
| F04 | H227/257/300 双锁/替换/部分初始化，H895/1024 迁移/损坏，H488 独立 Worker DB | 注入真实 FULL/IOERR/commit unknown、多 DB 并发、WAL 增长、备份/GC 后恢复证据。 |
| F05 | D/U 为受控 SDK/HTTP。两个普通 Probe 在同一真实模型上将原助手调用、原参数、原工具输出在下一正常请求配对并被接受；另有实际短句/发票账本。 | 该 profile 的真实取消/重试/预算、长期与提供商签名历史、J 后重放，及各原 C/D 对应。 |
| F06 | P/Q/V/Y 与 SP。真实 Office DB 的 MyRole v1–v4、新旧实际实例 sourceEpoch、内容摘要及受控 SDK 的 C/D 一致 | 跨来源、删除、跳采/高水位、原 preview 清理、迟到 Q1 与有效 Q2、实际 Provider L4 联验。 |
| F07 | N63 有真实 Host、三 Worker、本机 SSE、来源文件哈希、可信人工核查、Executor 撤权与唯一交付。A465 有真实脱离的 Router 及两个独立的限定任务授权，Child 与 Root 都结清。 | 产品可信入口的 Router 双替代与来源 App 负例、其他子结算次序、真正 Dormant reviewer。原外部 Tool 迟到收据另验。 |
| F08 | WI 的真实 Office E/F、有相同 toolCallId 的三次失败、不同参数/无接收者和真实 Human/SSE。H768 另有让测试注入的 A/B 历史切点 | B 的真实 D/E 历史竞争、跨 floor/时钟/成员数、真实 DB 故障和微批最坏成本。 |

| D01 切点 | 已能直接判定 | 未验证的边界 |
| --- | --- | --- |
| provision、B | H227/257/300、X73 证明原根/双锁和待绑定启动的真实前任退出。 | 首票机会记账与 B 提交不明禁止实际启动，同类机会不重复耗用。 |
| A | Office 在 A 已提交而未 ACK 时强退。FP79 的 ACK 失败跳过当次直接唤醒，原 ID 重试。FC170 的到达只提交 A，存活 Host 完成各原责任。 | A 前强退、批量多页已可受理且无新事件的收敛。 |
| C | U125/198 的原请求逐次准入/撤销，D75 按受控传输记账。 | 真实授权后传输前 kill、目标模型真实重试、测量始终不计量。 |
| hello→initialize | E174 有 hello 后单独拒绝真正的 initialize write。X73 有更早启动窗口强退。 | 真实 Host 变更 epoch、revoke、SQLite FULL 三个原因与阶段日志逐个对照。 |
| D | D75/99/115/176、C14 有受控 wire/持久接受。FC79 在已提交 D 后强退，原操作无 Worker 效果。 | D 提交前/结果歧义与失权场景零新增 Tool/交接。 |
| E | E88/202 与 H488 实证 Worker 和 Native local 的关键边界，崩溃测试记真实派发一次。 | 混合批次在每个真正 send/本地窗口变化两侧强退。 |
| F-execution | X107 注入首个 F 写失败后只重试原 F。崩溃测试丢失首次执行收据，后继不会重派。 | 混合 Native 操作含未知、迟到/冲突、崩溃后重取真实原收据与逐项次序。 |
| F-delivery、G | H923 在真实数据库重建已知交付和仍缺交付两种 G。D75 有完整组。 | 6 KiB、close_view removal 与真实 F-delivery 后 G 前 kill、二次重启。 |
| G→H | FC92/97 真实 G 后 H 前与 H 后强退，原 H 状态、继任输入和单次副作用对齐。H996 验阻断仅限故障 Agent。 | G 门铃丢失且进程存活、H 未落库/旧资源未释放时第二次 C 的实际计数。 |
| I | H326、G15 有可信 Human 撤权与新 grant。 | 自主管理禁用负例、实际 Provider 重试与撤权竞态。未来启用须独立管理 IPC 证明。 |
| J | D135/H617 有真 checkpoint。SP 在真实低预算下一次重建且无 J、6 KiB 原结果可重发。 | J 前/后强退、失败旧 Context、旧 epoch 未决回执与长历史实际模型消费。 |
| close、terminate-only | FC281/289 在两个关闭中到达时点证明旧实例释放先于新预留，实际三份完整 Desktop CloseReport。E147、K440、H1064 支持失败/迟到退出与隔离。 | 真实存储 FULL、第二次强退及仍活外部进程不能假报释放。 |

### 已关闭范围、窗口与实测指标

| 范围 | 可作的结论 |
| --- | --- |
| 显式凭证/免费模型 | **DISABLED_PROFILE（指定筛选边界）**。M26 实测收费、不在清单、无工具能力、存在单次请求费用被拒。U289 对缺显式凭证拒绝启用。测试使用合成清单和凭证。生产 Provider 取消/重试/回放另由 F05 验。 |
| 未证退出的 command/custom | **DISABLED_PROFILE（自动恢复）**。H1064 在真实 Host 子进程退出后没有 external 所有者释放证明，普通清除请求获拒。新报告后才可解除。K440 对仍未退出的受控 backend 保持隔离。独立存活 OS 进程整机验证仍未运行。 |
| PTC、Provider 服务端工具/自动注入、自主管理、生产共享 Host | C0 只取 Node Worker、Native、可信本地单用户。U228 有摘要 wire 不带工具，产品使用显式 Native。尚缺本产品伪造/重放这些能力的直接拒绝与零副作用证明，全组 NOT_RUN。 |
| C1 Memory、E1 Knowledge/Calendar/Channel/Thread | 正式范围未选。独立 Memory 的历史构建/单测有记录。C0 缺受权 Turn 确认禁止所有扩展入口的完整负例。各未来旅途 NOT_RUN。 |
| 桌面与人工入口 | 原生 Electron 用真实免费模型获得同一可见私聊唯一回复，21,848 ms、2 个 HTTP 200、1 次真实交接，退出重启后 epoch 1→2，原消息保留。UI 21 项包括 fixture 与 launcher drain。另外 4 项验收工具测试通过、1 项打包窗口条件跳过。正式发票交付仍未从该窗口观察。[桌面原始结果](desktop-free-smoke.json) · [桌面实测](desktop-c0.md) |
| 模型/资源实测 | 首份单人发票业务节点 223,091 ms，总观察 286,793 ms，6 次确认 HTTP，140,473 个输入字节。其来源核查 FAIL、准确 Token 不可得。三人前四轮分别为 80、60、22、9 次 HTTP 200。第五轮有 99 次 HTTP 200，Host 峰值 2 个 Run、2 个 Worker，3 次可靠冷唤醒；原委托子 v1 获批、部门稿待审。五轮均无正式交付。仍缺两组完整可比 Token、导航/observe/唤醒峰值、恢复耗时、WAL/最坏 IPC 成本。[单人机器记录](single-chief-invoices.json) · [三人机器记录](three-agent-invoices.json) |
