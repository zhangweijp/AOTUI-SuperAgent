# AOTUI Super Agent 桌面与三员工验收结论

2026 年 12 月 11 日，Sol 执行真实模型业务验收，Neon 独立核对原生窗口，Astra 复核账本、正式原稿和安装包。

**Mac 桌面可本地试用。限流后的窗口恢复已通过，整机 C0 暂缓签发。** 在签名包 `8832dfc9` 上，两家独立的测试公司都从「运行治理」恢复了原 Chief。两次均将已验收的稿件送回原私聊，每家只有一张正式交付卡。这两次使用本机受控模型。该包另做了一次真实模型对照，首轮三次限流，停在派单之前。上次原始八票盲测中，只有 Chief 和主管参与，稿件已审核，原私聊无交付。正式签发仍缺三名员工在同一笔真实委托完成修订、审核并交付合格成果的连续记录。[桌面两轮复核](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/package-review.json) · [真实模型对照](f02-department-review-8832dfc9/README.md) · [原始八票盲测](f02-e4485785/README.md) · [正式验收标准](../01-integration-acceptance.md)

## 交付已经写入，后台在记录工具结果前退出

Sol 用本机受控模型和真实 Office Worker 完成了一笔合成发票委托。员工和主管各提交一稿，两级均通过审核。Chief 向原私聊发送正式稿后，测试父进程独立读到 Office 已提交的第 2 条消息和交付回执。此时 Host 已实际派发发送操作，还没有写入完成结果。父进程在这里强制停止 Host。[断点两侧的原始账本](office-b14-receipt-loss/receipt-loss-proof.json)

重开同一家公司后，Chief 的首个恢复请求带有原发送操作、工具名及“结果未知”提示，旧发送操作键没有出现在请求中。Chief 按现有权限搜索私聊、打开原对话，再从正式消息打开同一根任务。两代 Host 合计只派发一次发送。用户始终只有一份成果，回执 `5f730a5d…` 仍指向同一任务的第 3 版。Office 据原事务确认已交付，Host 据自己的日志保留旧工具结果为未知。实际恢复请求的指纹与 Host 交接记录一致。[恢复请求、原消息及任务](office-b14-receipt-loss/receipt-loss-proof.json)

这是源码 Host 上的本地故障注入。四项相关源码回归通过。我核对了归档指纹，并将受测仓库的 27 个 Host 源文件和 42 个 Office 构建文件逐个与签名包 `8832dfc9` 对读，内容全部一致。真实模型的八票修订与交付仍按同一笔委托验收。[复跑方法与范围](office-b14-receipt-loss/README.md) · [回归日志](office-b14-receipt-loss/source-regressions.log)

## 新包上的部门复核对照停在派单前

Sol 用同一具名免费模型在新公司发送一条八票委托，只增加了「部门独立复核」这一项业务要求。归档正文与首条私聊消息指纹一致，八票原文逐字相同。首个模型请求三次收到 HTTP 429，发出目标后 10.281 秒观察到自动重试耗尽。Host 已接收通知，但没有已接纳的模型响应。三个员工的 Office 操作数均为零，原私聊只有用户的目标。11.674 秒后测试正常退出，临时公司已清理。这个样本无法判断新增的业务要求能否改变分工，也没有产生可评分的稿件。[唯一用户输入](f02-department-review-8832dfc9/original-intake.md) · [实际阻塞码、用量与收尾](f02-department-review-8832dfc9/report.json) · [私聊与任务记录](f02-department-review-8832dfc9/task-history.json)

## 上次原始八票委托走过了审核，停在向人交付之前

原始八票只在新公司发送一次。Maya 给 Alex 的根任务保留了全部采购和收货单号、逐票数值及 FR02 运费批准记录。Alex 打开任务并提交部门 v1。David 的模型请求和业务操作均为零。交稿后 3.818 秒，Maya 的已接受请求覆盖了该根任务的待审通知，并选中首页第一条待办。它打开了 `task_3`。下一次请求在同一 Worker 对同一页执行验收。Office 将 Alex 原提交记为获批，根任务从修订号 2 进入 3。此次实际请求的完整首页文字没有单独留存。[两份原始请求及操作回执](f02-e4485785/chief-review-sequence.json) · [任务和提交历史](f02-e4485785/task-history.json)

**原私聊只留下了最初的委托。** 验收之后，Chief 又发起两个逻辑请求，均以中断结束。逐角色请求数和原账本可将五次 HTTP 429 限流与一次传输未确认归到这两笔后续请求。存档无法进一步分出每一笔遇到哪些响应。Chief 没有调用发送工具。7 分 45 秒收尾时，Host 显示需要处理模型服务阻塞，自动重试已停止。这次没有正式回执可供窗口复核，窗口项为 `NOT_RUN`。21 个已接受响应报告了 268,183 个 token，其余六次没有可计的用量。[Chief 请求与操作](f02-e4485785/chief-ledger-proof.json) · [原私聊记录](f02-e4485785/chief-live-evidence.json) · [负责人的逐项复核](office-review-home-2026-12-11/natural-f02-review.json)

部门稿八行的单号、数量、货款和运费逐项核对通过。INV04 多开 9,000 元，INV07 多开 5,200 元。部门稿漏写了两笔差额的合计 14,200 元。稿中明列的五个金额都与原单一致，其中六张相符票货款 500,200 元，加获批运费 680 元共 500,880 元。两张差异票按实收调整为 157,600 元，八票调整后含运费合计 658,480 元。三日整改、十年留档和审批层级是稿中拟出的流程，输入材料没有规定这些制度。唯一的实际成果是内部部门稿。[原始八票](f02-e4485785/original-intake.md) · [部门获批稿](f02-e4485785/department-accepted.md) · [原单复算](f02-e4485785/recomputed-totals.json)

本轮归档保留了通用阻塞类别，细分码为空。原验收脚本会滤掉 Host 已定义的限流、网关不可用及其重试耗尽码。另一项旧评分只凭名册里的三个不同身份就记作“三人参与”。修正后的验收脚本保留已定义的服务阻塞码，并逐人检查是否有模型响应被接受、是否有 Office 操作成功。用新口径复核原账本，实际参与者是 Maya 和 Alex。原始报告及其总判定保留。[负责人按新口径复算](office-review-home-2026-12-11/natural-f02-review.json) · [原始账本](f02-e4485785/report.json) · [阻塞码导出](../../../scripts/acceptance/journal-evidence.mjs) · [参与判定](../../../scripts/acceptance/run-office.mjs)

## 模型限流后，已验收的稿件能否继续交付

Sol 在同一签名包、另一家合成公司里用本机受控模型重现了这段故障。Chief 验收后，服务连续三次返回 HTTP 429。Host 重启后仍保留原 Chief、原稿和同一次验收，原私聊只有委托。服务恢复后，通过现有治理接口恢复原 Chief，下一次模型请求带回了先前的审核结果。重启前后的两份账本核对为一次审核、一条正式消息和一张绑定原任务修订号 3 的回执。此次恢复覆盖了这家测试公司。上一笔真实八票委托的回执仍为空。[停机、重启、恢复和送达五个观察点](office-429-recovery-e4485785/signed-package-proof.json) · [测试条件及源码回归](office-429-recovery-e4485785/README.md)

旧包只给手动暂停的员工显示「恢复运行」。新包 `8832dfc9` 中，Chief 若仍在自动重试，治理页会给出下次尝试的时间。重试耗尽后，只有受影响的 Chief 出现「恢复运行」。Neon 在本机服务恢复后重开同一家公司，从签名窗口点了一次。Chief 的控制版本由 1 变为 2，阻塞清除，原私聊出现一张交付卡。打开「查看证据链」可见主管提交的 v1 和 Chief 的一笔审核，根任务仍是 r3。此项用一张合成发票验证了 HTTP 429。HTTP 502、503 的按钮条件有单元测试覆盖。[自动重试中](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/01-governance-retrying-backoff.png) · [重启后的按钮](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/02-governance-429-exhausted-before-resume.png) · [恢复后的工作状态](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/03-governance-after-resume.png) · [唯一交付卡](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/04-chief-formal-delivery.png) · [卡片打开的原任务](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/05-root-task-drawer.png)

我核对了签名、五张窗口截图，以及两代 Host 的原操作和回执。第 1 代只有一笔成功审核，第 2 代只有一笔成功发送，回执 `17e6ae0a-c3b3-4b18-bfc5-cdf8a6959527` 绑定终态版本 3。和 e4485785 相比，5,197 个后台文件及链接逐项相同，前端变更集中在渲染脚本及其 HTML 引用。窗口使用既有的恢复动作和员工当前控制版本。[签名与逐项复核](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/package-review.json) · [两代操作与窗口记录](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/recovery-window-evidence.json)

在同包的新公司再跑一次，仍是前一代 Host 审核一次、重启后一代 Host 交付一次。两次回执不同，首轮五张图和账本的六个文件指纹均保持一致。可复跑入口每次新建输出目录。[第二次原始窗口与回执记录](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/rerun-window-evidence.json) · [原生窗口复验命令与条件](neon-desktop-results.md)

## 待审提示已进入新的 Mac 安装包

冷启动的 Chief 现在能直接从 Office 首页看到「Alex 提交的 v1 轮到你审核」，选中原任务即可打开详情。提交人 Alex 的首页没有审核待办。Maya 验收后，同一任务从修订号 2 变为 3，首页接着提示向原私聊正式交付。Sol 还复验了六项待审的情况：首页预览五项，搜索「全部待办」可选中第六项，打开并审核的任务 ID 和稿件 ID 都与原记录一致。[Chief 首页](office-review-home-2026-12-11/01-home-reviewer-cold.xml) · [提交人首页](office-review-home-2026-12-11/02-home-submitter-pending.xml) · [审核后首页](office-review-home-2026-12-11/03-home-reviewer-accepted.xml) · [第六项搜索结果](office-review-home-2026-12-11/05-actionable-search.xml) · [第六项业务记录](office-review-home-2026-12-11/overflow-task-state.json)

这组页面来自真实 Office Worker 上的受控调用。17 项 Office 测试及一项 Host 冷启动审核回归通过。我核了八份页面原文、打开回执和两笔前后状态，随后构建了 Mac 包 `e4485785`。和上一包逐文件比较，5,197 个后台文件及链接里只有 Office 待办投影的实现发生变化，70 个桌面前端条目完全一致。新包内该文件与 Sol 离线验证的编译结果逐字节相同，签名通过本地严格核验。[离线复验及原始记录](office-review-home-2026-12-11/README.md) · [安装包位置、签名与差异](office-review-home-2026-12-11/candidate.json)

## 上一包的三人委托停在哪里

Sol 在签名包 `da77d07f`、同一具名免费模型和全新公司使用原始八票，只发一条人类委托。Chief 与主管各建单成功一次。David 在第 4 分 59 秒交 v1，Alex 在第 5 分 31 秒接受该稿，第 8 分 01 秒交部门 v1。员工稿在这一笔没有经历退回与重提。[两层任务、版本与实际审核意见](f02-da77d07f/task-history.json)

第 8 分 11 秒，部门稿的待审通知进入 Chief 的模型请求 `59b35c12-d674-4b83-9206-6830d7eb0ba1`，其完整响应以 `stop` 结束。全轮 Chief 的审核和发送工具调用均为零。根任务保留部门 v1，状态为待审、修订号 2。三人休眠后继续观察了 61 秒，整轮历时 596.681 秒。原私聊没有正式消息或回执，这次没有可供 Neon 核对的交付卡。57 个模型响应均被受理，HTTP 均为 200，合计 600,821 个 token。[Chief 的原通知、请求及终态](f02-da77d07f/chief-review-request.json) · [完整运行账本](f02-da77d07f/report.json)

**通知已经交接，审核责任仍在 Chief 名下。** Host 核对原通知、身份、授权及实际请求中 Office 首页的有效内容，并在完整响应提交时记录交接。Office 依据当前验收人在任务详情提交的决定推进业务状态。该请求当时的逐字页面没有留存，现有证据无法解释 Chief 为何结束。检查这版 Office 源码可见，待办行只列「待审、要求 v1、Alex」，最后一项是执行人姓名。进入详情才明确列出验收人、当前提交版和审核动作。[Host §4.3、§8.1](../../host/02-scheduler-attention-lifecycle.md) · [Office 任务职责](../../apps/03-task.md) · [首页待办摘要](../../../apps/office-app/src/service/projections.ts) · [详情操作](../../../apps/office-app/src/app/views.ts)

我用原始八行分别重算货款和运费，并核对员工获批稿、部门待审稿与业务库保存的正文。两稿给出了正确货款差额 14,200 元，却又写下两处错误合计。两层派单说明逐字相同，均保留八票数量、价格和 FR02，均遗漏原有的八个采购单号和八个收货单号。两份内部稿也缺这些编号。用户只委托核查，两稿中的付款建议超出了委托，系统没有执行付款。[原始委托与八行单据](f02-da77d07f/original-intake.md) · [员工获批稿](f02-da77d07f/employee-accepted.md) · [部门待审稿](f02-da77d07f/department-v1.md)

| 人民币元 | 按原单重算 | 两份稿件所列 | 多列 |
| --- | ---: | ---: | ---: |
| 八张发票货款，不含运费 | 672,000 | 692,000 | 20,000 |
| 六张货款相符发票，含 FR02 运费 680 | 500,880 | 585,480 | 84,600 |

## 同一安装包的上一笔双人交付

新包 `da77d07f` 上，原私聊在 3 分 38 秒收到正式报告。主管 Alex 收到派单后尝试创建子任务一次，工具返回失败。他随后提交了部门稿 v1，Chief 验收并交付。执行员工 David 没有收到子任务，模型请求和业务操作均为零。Neon 连接同一公司仍在线的第 1 代 Host，确认私聊中只有一张正式卡，能点击打开同一根任务 r3。本轮两级派单未通过。10 分钟观察期结束时 Host 已正常释放资源，15 个响应全部为 HTTP 200，合计 150,605 token。[业务记录与原始账本](office-handoff-da77d07f/README.md) · [原私聊实拍](neon-acceptance-2026-12-11/live-handoff-da77d07f/live-formal-delivery.png) · [点开的根任务](neon-acceptance-2026-12-11/live-handoff-da77d07f/live-formal-task.png)

从原委托到任务说明，八票的品名、采购数、实收数、开票数、单价、货款和运费逐行一致。原私聊列出的八个采购单号和八个收货单号，在任务说明、主管稿和正式稿中均为零。主管与 Chief 的八行结果逐字相同，差额 14,200 元和 FR02 运费 680 元正确。两稿同时把发票多开 3 件、2 件写成了“超收”。原单显示两笔分别订购并收到 30、26 件，供应商却开了 33、28 件。这个区别决定了复核人该查发票还是查仓库。[用户原材料](office-handoff-da77d07f/live-evidence/original-owner-message.md) · [主管收到的任务说明](office-handoff-da77d07f/live-evidence/root-brief-v1.md) · [交给用户的正式稿](office-handoff-da77d07f/live-evidence/formal-delivery.md)

此前我报告第一笔三人稿的七项内容检查通过，漏报了那份稿件中相同的“超收”表述。七项规则覆盖金额、单据引用和 SOP 等条件，对这处业务定性需要另作判断。新包的稿件按这七项离线复核为六项通过，缺两笔差额的采购单号和收货单号；SOP 中使用的“采购订单”与“采购单”均已被评分器识别。[逐笔对照与评分](office-handoff-2026-12-11/review.json) · [第一笔正式稿](f02-formal-2026-12-11/formal-delivery.md)

## 上一签名包的三人正式交付

- 正式稿逐张核对八票。六张货款一致。INV04 对应 PO04、GR04，多开 9,000 元。INV07 对应 PO07、GR07，多开 5,200 元。货款差额共 14,200 元。INV02 的 680 元运费有 FR02 确认，运费差异为零。稿件列出付款前待确认事项和一份含操作步骤、异常处理、审批及留档的 SOP。[正式稿及逐项依据](f02-formal-2026-12-11/formal-delivery.md)
- Sol 的记录显示，员工首稿通过时，父任务仍为“已分派”。随后主管提交自己的部门稿，Chief 审核通过，两层任务各停在修订号 3。Host 在中途从第 1 代重启到第 2 代后找回原消息，账本记录 3 次可靠冷唤醒。[任务、提交与审核的先后顺序](f02-formal-2026-12-11/state-transitions.jsonl) · [运行账本](f02-formal-2026-12-11/three-agent.json)
- Neon 对照 Sol 的两张原生截图、回执及窗口记录，确认第 3 代 Host 打开原私聊时只有一张正式交付卡。点击“查看证据链”打开根任务 `eb281d4b-ab06-45d8-abbc-953fe1c9cb79`，终态修订号 3，对应回执 `4deff25c-bf1e-468b-a172-5e64a550f522`。[正式交付卡](neon-acceptance-2026-12-11/real-three-agent-window/formal-delivery.png) · [同一根任务](neon-acceptance-2026-12-11/real-three-agent-window/formal-task.png) · [窗口与回执字段](neon-acceptance-2026-12-11/real-three-agent-window/formal-receipt.json)

## 第二笔委托为什么停在审核

Sol 在独立公司用同一具名免费模型发送同一份八票材料。员工首稿入账、子任务仍待审时，原私聊收到一条补充要求，请区分有材料依据的现行规则与待批准的建议。这是第二次人类输入。账本显示 Chief 的一次真实模型请求已接到它，根任务与子任务沿用原 ID，两层正式要求都保留在第 1 版。[补充消息与发送时点](f02-revision-2026-12-11/revision-history.json) · [实验条件](f02-revision-2026-12-11/experiment.json)

| 对象 | 核实的事实 | 观察结束时 |
| --- | --- | --- |
| 员工子任务 | 主管退回 v1 后，原员工提交 v2。主管再次要求用原单填实表格，员工提交 v3，主管第三次退回。三稿有不同的提交 ID 和正文指纹。 | 子任务修订号 7，仍待员工修改。v2、v3 有核查表和 SOP，未给出逐票采购单号、收货单号。[员工 v2](f02-revision-2026-12-11/employee-v2-98f7a4b1-4716-4573-84d0-24db58c54eea.md) · [员工 v3](f02-revision-2026-12-11/employee-v3-85632e5f-e18b-4295-919d-c974e483e09f.md) |
| 部门根任务 | Chief 两次退回部门稿，指出缺逐票结果与可直接使用的 SOP。主管在原根任务先后提交 v2、v3。 | 根任务修订号 6，部门 v3 待审。两层获验收稿均为空，原私聊正式消息和回执均为零。[部门 v3](f02-revision-2026-12-11/department-v3-2c34b9b9-d27e-40fa-adcd-6937f1c5e363.md) · [六份稿件和五次退回的复核](f02-revision-2026-12-11/evidence-review.json) |

原私聊有八个采购单号、八个收货单号及逐票数量和金额，用户明确允许用于本公司任务协作。根任务和子任务的工作说明均保留了运费与两组数量差异示例，具体采购单号和收货单号各为零。两份说明都让接手人去所有者消息找材料。那段私聊只有成员能读。员工的五次私聊发送成功；另有五条消息通知都被交给了 Chief 的真实模型请求。Chief 两次退回部门稿时仍让主管去原私聊取数。现有记录可以确认通知到达及材料缺口，不能据此还原模型的判断过程。[原消息、两层工作说明和意见](f02-revision-2026-12-11/revision-history.json) · [按来源核对的单据编号](f02-revision-2026-12-11/evidence-review.json)

专项中有 439 次模型发送获准，438 次 HTTP 200，437 个响应返回用量，已报告 9,908,891 token。工具和业务发布账本通过。40 分钟上限到达时业务仍未完成。退出时确认资源已释放，验收程序未确认正常退出。[原始运行账本、用量与退出字段](f02-revision-2026-12-11/three-agent/report.json)

## 业务评分与平台结论

第一笔单次输入实验的原始账本中，执行记录通过，业务评分有两项失败。该笔的退回修订一项维持原判。主管接受了员工 v1，Chief 接受了部门 v1，全程没有退回意见和修改后的员工稿。受控流程曾在同一任务走完退回、v2 验收及交付。上面的第二笔真实委托现已取证退回和重提，仍缺修订稿验收并送达。[原始评分](f02-formal-2026-12-11/three-agent.json) · [受控流程](sol-office-evidence/controlled.json) · [正式验收标准](../01-integration-acceptance.md)

运费一项更正为通过。旧评分器要求运费金额和“单列”等词出现在同一句，漏掉了实际呈现方式。正式稿将货款和运费分列，并在 INV02 条目核对了运输单 FR02 及金额。对回执所指原文重新运行七项内容检查，七项通过。正式稿把 5,000 元和 2% 写成强制审批阈值，并称 SOP 发布后即时生效。八票材料没有给出这些制度授权，人可以把它作为待审批建议。三员工运行时的部门稿和员工稿留下了各自提交 ID 及正文指纹，临时公司清理后无法从这轮证据逐字重算两份内部稿。交付给人的正式稿指纹已与回执逐字节核对。[原文复评分项与指纹](f02-formal-2026-12-11/content-review.json) · [正式原文](f02-formal-2026-12-11/formal-delivery.md) · [内容评分及负例](../../../scripts/acceptance/acceptance.test.mjs)

44 次请求收到 HTTP 200，42 个响应通过执行前校验。两次拒收都在该请求的工具声明中找不到模型所选的工具，SDK 各产生一个工具错误结果。Host 保留原有校验，后续合法请求完成了委托。较早安装包上的三次拒收只有共用错误码，现有记录无法确定其具体分支。当前证据支持保留 Driver 的执行边界。服务商为本轮全部 44 次响应报告 562,583 个输入 token、44,046 个输出 token，共 606,629 个，包含正式送达后的收尾，送达时已收到 43 次响应。[本轮校验分类和用量](f02-formal-2026-12-11/three-agent.json) · [第一处拒收的现场记录](f02-formal-2026-12-11/live-diagnostics.json)

## 候选包与单人对照

以下版本均为 Apple Silicon 0.1.0 本地 ad hoc 签名，使用同一依赖锁文件。每条结论归入实际运行的包。

| 12 月 10 日构建时间（UTC） | CDHash | 验证结果 |
| --- | --- | --- |
| 18:18:27 | `1f5cfe181609f674ed08ad9aa028b192dd7c98fc` | 上一对实验。三员工接受员工初稿后停在主管提交前；单人 3 分 42 秒交回原稿，用量 68,245 token。经同一内容规则复核，单人六项通过，缺两笔差额各自的采购及收货单号。[三员工账本](sol-office-evidence/three-agent.json) · [单人账本](sol-office-evidence/single-chief.json) · [单人原稿](sol-office-evidence/chief-reply.md) |
| 18:23:31 | `bab64b3f6edc1c5a2caf90119500a3202967008c` | 全新公司中 Chief 在 11.339 秒内答复，原生退出重开后原消息及回复各一条。5,197 个后台文件及链接与上一包相同。[窗口冒烟结果](neon-acceptance-2026-12-11/native-smoke/desktop-result.json) |
| 18:55:55 | `05c282c7ae3c09644fd59ac2404c9686dedcc35a` | 六工作区、切公司、断连恢复及受控正式交付卡通过。Office 增加超长稿限值提示。[六工作区](neon-acceptance-2026-12-11/six-workspaces-v2/six-workspaces-result.json) · [桌面报告](neon-desktop-results.md) |
| 19:20:57 | `c0b2f8d081999a4faf622ea73ac278d7be272f49` | 三员工真实八票交付和同一回执原生核对通过。与上一包逐文件比对，仅两个 Host 诊断文件变化。Neon 后续的宽表横向滚动改动已通过源码测试，本次截图来自改动前的签名包。[真实回执](neon-acceptance-2026-12-11/real-three-agent-window/formal-receipt.json) |
| 21:02:46 | `da77d07fc168084328a18e03a4a646170bb8be71` | 首次双人送达并经原生窗口核实，同一笔主管建子单失败。第二次两级建单均成功，主管交部门稿后根任务停在 Chief 待审。两次均遗漏原始采购和收货编号。Neon 另以归档稿核实两种窗口均可读到宽表最右列。[双人交付](office-handoff-da77d07f/README.md) · [三人复验](f02-da77d07f/README.md) · [安装包审查](office-handoff-2026-12-11/candidate.json) · [两种布局实测](neon-acceptance-2026-12-11/wide-table-da77d07f/measurements.json) |
| 21:58:27 | `e4485785146b62fecaec0218139a9439abae03cb` | 真实 Chief 从首页打开并验收 Alex 的原稿，随后两次请求中断。无员工子任务，无原私聊交付。三人验收未通过。另有受控的冷启动及第六项搜索记录。[实际打开和审核](f02-e4485785/chief-review-sequence.json) · [离线页面](office-review-home-2026-12-11/README.md) · [安装包核对](office-review-home-2026-12-11/candidate.json) |
| 22:28:45 | `8832dfc99e68fad1362f56d97d1a8772f38e8402` | Mac 窗口在 429 耗尽并重启后能直接恢复原 Chief。受控复验回到原私聊，只有一次审核、一条正式消息和一张回执。[恢复前窗口](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/02-governance-429-exhausted-before-resume.png) · [签名与账本](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/package-review.json) |

同包单人对照已结束。原私聊明确要求 Chief 独立完成，另外两名员工在发单前均已暂停，整轮各有 0 个模型请求、0 次业务操作。Chief 仍在 58.723 秒内派了根任务，验收按单人条件停止，没有个人稿可评分。Chief 的 5 次发送授权中有 4 次 HTTP 200，已确认响应共 28,768 token，还有 1 次传输结果未知。三员工在这个样本中交付了成果；单人请求耗时和用量只到派单为止，无法据此比较完成同等质量工作的成本。[原始单人委托](f02-formal-2026-12-11/single/original-user-message.json) · [同包单人账本](f02-formal-2026-12-11/single/single-chief.json)

## 正式签发前还要证明什么

1. Office 的建单说明已修正并打入新包。模型调用建单时能看到，任何在职公司员工都能读任务正文，原消息的关联用于交付，私聊成员资格决定谁能阅读。新建和更新任务要求时均提示保留获准转交的具体单据。三台真实 Worker 在固定调用下验证了两级传递，员工能从自己的任务读到采购单 12 件、收货单 10 件并按两笔来源提交少收 2 件。只写入获准摘录后，原私聊的另外两段内容对主管和员工仍不可见。本机 Office 16 项、验收脚本定向 22 项通过。[原生 Worker 回归](../../../apps/office-app/test/runtime.test.ts) · [安装包审查](office-handoff-2026-12-11/candidate.json)

   在 da77d07f 的两次自然派单中，Chief 写入的根任务都遗漏了原始采购和收货单号。第二次主管把这份要求逐字传给了员工。在 e4485785 的这次运行中，八组凭据进入了根任务和部门稿，主管直接办理。执行员工实际收到完整材料仍有待核验。原始私聊按成员授权，正式任务的要求可由本公司在职员工复核。验收材料交接时，应在各接手人自己的页面上打开一份获准披露的逐项依据，再与原单对读。任务本身已有可版本化的要求，子任务保留可打开的父任务。关联原私聊用于回到原对话交付，各读者按自身权限打开关联资料。[两层初版要求](f02-da77d07f/task-history.json) · [Office 的可见范围与引用规则](../../apps/00-business-suite.md)
2. Sol 接着核验改派。原执行人先打开子任务，主管随后改派给 Nina。用两人的实际工作台和同一任务的版本记录，检查旧操作是否被拒、Nina 是否收到新待办，以及最终由谁提交。已完成的正式发送回执丢失试验单独计入本地故障验收。[发送恢复报告](office-b14-receipt-loss/README.md) · [改派与回执要求](../03-acceptance-catalog.md)
3. Astra 按 D01、IM07 逐案签核。同一任务重交、回执丢失、旧轮次改派、接手员工和各层冷唤醒等剩余组合保留各自的证据要求。当前实验足以证明一次完整的三层交付，可靠性及协作的平均成本收益仍需更多证据。[逐案记录](c0-case-evidence.md) · [D01](../01-integration-acceptance.md) · [IM07 退出条件](../batches/07-c0-system-acceptance.md)
