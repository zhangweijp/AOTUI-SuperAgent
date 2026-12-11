# D05 / D06 · Human Console 架构与契约评审 R1

2026-12-10 · Application Architect → Human Experience & Frontend Lead / Project Owner

**APPROVE WITH CONDITIONS：0 P0 / 5 P1 / 4 P2。** 接受 Owner 已明确的最高透明性原则、双消费者、五条旅途、八组线框和策略 A；不重开 Agent 侧产品范围。Stage 1–3 的方向通过，P1 尚未关闭；修订语义并审核 C0 增量契约后方可正式冻结。Stage 4 可在已通过的视觉骨架上并行探索，不接真实数据；Stage 5 可建立消费端骨架、合约测试及标明 mock 的 fixtures，真实接线需相应 API 契约通过。本文是独立评审裁定/建议，不是修改冻结正文或发布新 API。

## 0. 审阅依据与证据边界

- 完整读取 D05 v0.3（224 行，SHA-256 46a019d2eae45bad56ed26552dc8008ec7925da37cfc19bc740326b1bb92d251）与 D06 v1.1（536 行，SHA-256 cb8a8518ad9e5211d0bcab1a33de61186ebbfdcd161377391b51b9cfaa37ff84），路径为当前 AgentOrientedTUI/docs/delivery/。本文行号指这两个固定版本及同仓冻结文档。
- 核对 H01–H06、P01、A00–A06、AD-001–025、D02 §2/3/4/6 与 IM06/07 的相关权威条款；核实 Runtime worker-host.ts:224–227 的 preview 实际调用 observe；Memory repository 持有实际 DB connection/space identity。
- AOTUI-SuperAgent 已建仓（核验 HEAD 2214c68，工作区 clean）；D05/06 尚在平台仓暂存，产品仓 D02 已记录发布/迁移进度。两仓 14 篇 H/P/A 和 Decision Log 比对，差异只在历史引用路径（H06/P01 含行内文字路径）而非本轮涉及的契约。部分历史原稿缺失，不伪造。最终产品设计以产品仓为编辑权威，P01 通用规范仍由平台维护。
- 不修改 D05/06、任何 H/P/A/Decision Log、D01/D02 或源码（仅新增本独立报告，不提交/推送）；不运行实现、前端、Provider 或 E2E 测试。

## 1. 问题与关闭条件

### HC-01 · P1：Human 审计资料经“引用给 Chief”泄漏到 Agent 侧

位置：D05 §1.1 L21、§3.4 L90–94、§5.1 L141；D06 U2 L53、U4 L106–110、W4 L305/322/325、W5 L355/360、W8 L528/533/536。A00 §3.2 L85–92，A02 §1–2/4，AD-007；A05 §2–3。

反例：人类读到 Alex↔David 的私聊并点引用，Chief 非成员；若把消息原文、卡片标题、作者/时间、摘要或可解析审计 locator 随 Human Message 自动送到 Chief，则读接口虽然独立，发送/附件/历史或 Projection 又将秘密转授权。Knowledge 部门稿、Memory、Trace 同理。审计可见不等于有权代表原作者向任意 Agent 披露；Owner 自主用自己的话下达目标与自动转发审计对象不同。

裁定：保留跨视图引用入口，但两段操作分开。审计/引用草稿准备只在 Human UI，零消息、零 Attention；发送时后端按当前 Human 发言权与 Chief 的**独立普通接收者 ACL**复核对象、来源及当前权限；只有双方有权时可生成正常业务链接，发送/后续解析均复核。无权时不发送原文/摘要/标题/私密 locator/附件，不制造模型可解析 Audit Ref；提示“Chief 无权查看该来源”，允许人类另行撰写自己的指导，或请获准披露者整理合法业务事实。不能用自动摘录、LLM 摘要或客户端先复制到隐藏字段绕过。Human 自己主动输入的普通消息仍按 A02 处理，不声称能审查其全部语义。若 Owner 将来需要显式对 Chief 分享原私聊/稿件，应作为独立主动披露操作及新权限提案审核，而非本次只读审计默认能力。

验收 HC01：Human 看 R↔E 原文成功，Chief 直接搜/猜 ID/打开/预览/附件/引用失败；点引用→草稿→取消零消息/零 Attention；有权 Task 引用可发送，私聊和稿件的自动引用拒绝；选择与发送之间撤权仍拒绝，不在 Message/Outbox/Frame/最终 Provider wire 或浏览器给 Chief 的结果中泄漏；普通 Human 指示可发送。保留 B06/B13/B16/V03 负例，不以 Human 正例替代。

### HC-02 · P1：Web 可信入口、租户路由及流式查询的信任边界未定

位置：D05 §1–2、§5.1、GAP-H01/07/08；D06 W1 L26–34/204，W2–W8 各实时区。H05 §1–2/5/7，H06 §8.1，A00 §3.1 L67–77，H04 §2.2/4.1/10。

裁定：同意 Human Trusted API，首版可信本地部署、默认同源本地 Web/受控本地管理入口；本机地址、浏览器、tenantId、Chief 角色文字均不是身份。单人可信认证会话即可，不新增 User/Owner/Membership/RBAC；服务端从可信 principal 与允许的 Tenant/Host 目标集合解析授权。显式 Tenant 路由，每次查询、分页、附件、命令、回执、搜索、计数、stream subscribe/resume/实际出站均核验作用域及授权；Host 不读取组织树决定权限，按受信映射及 H05 目标许可再查。公司选择器可列允许 Tenant 的独立轻量摘要，不提供跨 Tenant 联合业务搜索或可转授的全局令牌。首版独立 Host 数据空间/可信部署，不宣称共享 Host 安全。

浏览器使用独立 Human 会话（例如本地受信 bootstrap 后短期 session，具体签名/凭证载体待 IM00/IM10 选择）；验证 Origin/Host、CSRF/会话固定、关闭跨源信任/无公网直通 Admin；Agent/App/Helper 凭证不能兑换 Human session；管理员、审计、Office 业务操作分别校验能力。所有业务 Markdown/模型消息为不可信数据，禁执行任意 HTML/脚本、危险链接/自动外部资源请求；CSP、转义、隔离渲染与附件鉴权。浏览器不能持有 Host 管理 proof 或库连接。Public GitHub 不是公开管理端点。未验证部署/profile 不启用。

实时首版推荐 HTTP 查询/命令 + SSE（WebSocket 不是必需），以已提交事实为准；Office/Host 版本独立，服务端可用受限 cursor + scope/version、断线全量重查、重复去重与 gap/reset；不得以 SSE/WS 送达等同 Host ACK/H03 HandedOff/HumanDelivery。长连接实际发送复核授权，撤权停止旧流；不能持 Host 主库 read tx/iterator 跨 await。无全局 Event Bus/第二日志。可采用提交后 invalidation + snapshot refetch，避免为 C0 预建全量跨域事件仓库。Tenant 切换立即 abort/关闭旧订阅、清空 drawer/选中项/引用/草稿（或隔离保存不自动恢复），所有缓存键带 principal+Tenant；旧请求结果、迟到事件和旧分页 token 不得写入新工作区。已经提交的旧 Tenant 命令仍属于原 Tenant，不能因切换而取消/重发或改投。

审计记录：Office 域负责业务审计访问；Host 管理/Trace 查询使用其原 audit/受权入口。记录可信 actor、Tenant、动作/目标/查询范围、时间、成功或拒绝及关联 ID，不复制正文、原搜索字符串/秘密。列表/搜索、窗口、附件、stream 注册/重连与实际返回范围纳入，采用有界页/批次审计，不要求每 Token 一笔写；必要日志不可可靠提交则该审计返回 fail-closed。与 H04 §10 保留/GC 一致，不能造成执行路径长锁。

验收 HC02：模拟同 ID 两租户；伪造 Human header/旧 session/Agent token、恶意网页 CSRF、Markdown XSS、审计者调用 Admin、退役/失权后旧页/旧 SSE、A→B→A 切换迟到数据、断线重连漏事件；拒绝越权且合法查询正常、无跨租户存在性/计数泄漏。只读观察不发业务命令、不创建 Attention。

### HC-03 · P1：建司/增员/撤权的跨域可靠性、配置和真实启用能力

位置：D05 U1/GAP-H08、§5.2 Governance；D06 W1 L25/29/33/193–204，W7 L131/136/138/462–473/497。A01 §2–3/ORG-06/07；A00 §3.1 L75–77、§5.4；H01 §3/6、H05 §5–7、H04 I/management_ops。

W1 创建时录入 Tenant Overview、创建后 UI 只读，兼容现有契约；首验默认一个 Chief、一个部门、一个 Router、一个 Executor；第二 Executor 是改派 fixture/明确增员，不将 1–2 个自动扩大为默认。姓名/Profile 可在可信初始化指定。现有 A01 只定义可信预置，缺的是人类可调用、可恢复的复合业务命令，不是前端直接调用三个 createAgent 即可。

最小增量：A01 增补 Company bootstrap 受信管理入口语义；复用 H01/H05 公开逻辑管理操作及 H04 I，Office owns bootstrap operation（候选：provisioning_intent），不把 Tenant 组织数据写入 Host。初次建司尚无 tenantId，先验证可信人类有 create Tenant/目标 Host 管理权，以稳定 humanPrincipal+operation_key 及规范化意图 digest 唯一保留初始化 ID/预分配 Tenant ID；之后步骤用固定 ID、稳定子键和真实 receipt 绑定相同预期配置。初始化短事务记录意图，外部 Host 调用在锁外执行，结果可靠入账，重启可恢复；不宣称 Host/Office 跨库原子。若 Host 已建 Agent 而响应丢失，凭原管理操作记录与固定目标对账，不能按名字猜或重新创建。Office 建立组织/稳定 binding/业务 credential 与安装 grant 核实、合法 Chief DM 可用、首版必需服务就绪才标 ready；部分失败/unknown 挂起并显式核查/受权续建，停止错误新工作；无自动重复创建/无自动回滚已成功创建的身份。关闭弹窗只取消等待/草稿，不取消已提交的初始化；实际放弃/清理另行管理，不能删除证据。Owner 可配置的初始 Model Profile/AppDefinition 必须来自已批准且当前可用目录；无有效 Profile/credential/可信来源则明确阻塞或引导可信配置，不能默认从 env fallback。C0 可以用既有 CLI/受信配置准备 credential，不依赖后续原值查看 UI。公司“就绪”与三个 Agent 已运行不同；不为首次浏览启动模型。

W7 增员同理复用可信初始化，业务离任/安装撤权按 A00 §3.1：Office credential/registration/Outbox 先拒绝，再请求 Host control/I gate、收敛实际资源；部分成功保持已生效限制。纯 Host pause 不自动等同离任或撤业务 credential。复用控制管理的 expectedRevision、operation_key/真实身份、原目标代际、真实 CloseReport；幂等、超时与 unknown 对账，不绕过 H05。重试关闭是针对原仍归属的资源取得新证据的有界管理命令，不轮询冻结旧 report、不盲重开/kill、不清除其他 blockers。Chief 自治三态是配置语义，不等于 V1 授权自主可执行；D01/IM02 当前未证逐调用 proof 的自主管理应 DISABLED_PROFILE（仅禁止/人工执行可用）；createAgent 永久 C0 禁自主，所有未证选项后端拒绝、UI 不启用。模型配置只选择获准 profile/应用来源，不接受任意路径、endpoint、secret 读出；敏感净化走 H05/H03/H04 原 gate/J。H06 只读，不由报告直接重试 Tool/核销 unknown。

验收 HC03：每个跨系统提交前后丢响应/强退，原 key 并发/同 key 不同意图冲突、缺 profile/无管理权、Office 未就绪不能接目标；固定身份无重复，续建只推进原操作；增员/撤权两域失败、旧凭证拒绝、resourcesReleased=false 不启动后继，后续真实释放才收敛；自动管理关闭证明。保留 ORG-04/06/07、B10、H05、T07/13/15、R13–16/17/21 与 OFF-R3.1-01。

### HC-04 · P1：读模型的事实与状态语义

位置：D05 §4 U2/U3、§5.2 L146；D06 U2 L50–60、U3 L75–85、W2 L212/219–229/242、W3 L251–287、W6 L386–405、W7 L476。H01 §3/6 L191、H02 §3 L48–67、H04 §3.2/3.4、A00 AD-024/§5.3 L309–315、A02 §4–5、A03 §2/4.3、H06 §8.2。

1. 运行态：后端真实主态 Dormant/Activating/Resident/Closing/ResourceBlocked，Resident 子态 WaitingPermit/Running/HotIdle，加独立 control reasons、是否在线、as-of。UI 可以汇总但不得吞等待、关闭/控制阻塞；Idle 指 HotIdle，Dormant 是真实无包（不等于没任务），失联/重启未知不叫 Dormant；active=false 是业务离任，不是 Host 状态。Running 与 Task.assigned 没有因果一对一关系；C0 无 start_work 或可靠 currentTaskId，Active Pulse 展示“关联负责/待验收任务”，不能写“正在执行 T20-1”或“已委派后休眠”除非有真实相关事实。Task 状态按 A03 assigned/pending_review/revision_requested/accepted/cancelled + 独立 cleanupStatus，进度按子任务实际状态计数，不造 in_progress/精确百分比。
2. Chief DM：sendHumanMessage 通过 A02 人机领域入口，绑定 Tenant + 合法原 Human/Chief 对话、Human 作者、operation_key；消息与必要 Outbox 同事务。分别展示未提交/已提交/unknown，Host Attention 待受理/已 ACK/阻塞/失效及真实可查 HandedOff，不以消息保存或 SSE 到达冒充 ACK/处理完成。只对明确需要响应/新目标的合法发送创建既有 Attention，浏览/展开/Pin 不触发；发送失败凭原 key 核查。Root Task 锚点从真实 origin_message 关联，可能一消息多 root；internal_only 不假绑对话，不靠 Chief 文本解析/最近时间猜关系。终态送达按 rootTaskId+terminalRevision+humanTarget+receipt，sub/req version 不是 terminalRevision；accepted/cancelled 但尚无 receipt 显示“待 Chief 交付”，已有 receipt 才显示 pending/delivered/unknown；取消 cleanup_pending 不显示最终交付。delivered 不等于用户已读/查收；不因打开页新增签收或自动结算。现有合法原会话/Chief 权限失效时明确待核实，不自动改投新 Chief。
3. Overview：Needs You 只来自当前已提交且对该 Human 有权的具体事实（人工核查/管理 blocker、可验证明确请求、近期 delivered 作为“新交付”）。现有契约没有独立审批/人类已阅字段；Chief 普通自然语言提问仍在 DM，不凭 LLM 解析造持久待审批或计数。若要可靠“待人类拍板”索引，最小可选后续定义显式请求标记/完成语义并另审；C0 不因缺该标记阻塞。Host/Watchdog 仅在对应管理员 read grant 下显示。近期交付不是未读状态，不用重复计数暗示未处理。聚合来自各域有界真实查询，分别标记版本/时间/可用性；Task 列表/计数稳定分页，数字仅在受权完整可读域可信。AD-024 严格保持 Agent 完整 Home fail-closed；Human Overview 也是必要源失效即不宣称整页 healthy/全量计数，明确 unavailable/stale/unknown，已核实独立部分可在故障横幅下标注来源/时点只读，不授权、不代表完整 Home、不推进业务覆盖；安全关键写依据本域当前授权和 revision 决定，不能用 stale 聚合执行。Host 断开不把所有 Agent 当休眠，也不把 Office 可用读误称完整运行；未启用 E1 不挡 C0。真实事件不是“保证实时”，标 lag/gap/reconnect。
4. W7 H06 匹配比例需已知、同一覆盖口径的分母和范围；无证据显示 unknown/数量和 gap，不能默认 98%。B 的样本 rejected 只有真实历史重叠切点成立才报告，注明重复意图/可能派发/预拒绝；不等于重复外部效果。保持脱敏、有限成员与样本区分。

验收 HC04：实际状态组合与掉线/restart、部分域故障/未启用域、普通更新无唤醒；消息 commit→ACK 丢失→原 key 对账，receipt 不存在/unknown/真实 delivered，多个根、internal_only、父取消未结；相同任务 assigned 但 Agent 正在其他工作。Watchdog 缺口/未知覆盖不呈健康。UI 不伪造任何关键事实。

### HC-05 · P1：取消清理界面需要真实角色、证据与状态约束

位置：D06 U5 L129–144、W5 L333–363（Root rev9 的抽屉中操作 Child，且默认 settled、仅授权按钮；“仅 cancelled·cleanup_pending”与父取消但 Child 未取消冲突）；D05 §4/6。A03 §4 L58–97、§5；A02 §5。

裁定：Task 抽屉保留业务兜底，不新建审批中心。每个需要行动的 own/Child 清理项展示本 Task ID/当前整对象 revision/父状态、原/现 report actor 与 confirm actor、grantId/历史/当前有效报告版本、缺失证据与服务端可执行动作。只有原角色离任、安装撤权或有可信失能证据时授予 cleanup-only；限制单任务/单职责，当前替代合法同 Tenant 员工或实际承担的可信 Human，最多一有效替代，撤销/替换/原人恢复显式且 revision CAS。已取消父下仍未取消的未结 Child 也须有停止/授权入口；不替父递归改写。允许 A03 已定义的可信 Human 根 reviewer 失活且人类明确撤回的特殊取消入口，正常取消仍走 Chief/合法 reviewer。Human 只在自身明确获准角色时提交相应 Case，不冒签。

人工核查结论、report、confirm、父聚合是四个不同事实。表单不默认勾选 settled，支持 unknown/无法核实；none 需要未启动证据，settled 是所有已启动效果已终结而非必然撤销，来源可查回执或真实受权人工核查；依据绑定具体任务/外部操作及报告版本，写读时当前源 ACL。记录证据不自动清除 unknown 或结算。独立确认者对当前有效报告和 revision 作确认，不能同人双签（包括 human），证据不足保持 pending；已经合法 own 确认不因 Child 未结重开。操作校验当前 actor、grant/role、Task revision、父状态，非天然幂等写用原业务 operation_key；授权与核查变更使用新键，不拿根 rev 代子 rev。事务推进父聚合与真实责任 Outbox；只有 root own 已确认且各 child accepted-before 或 cancelled+settled 才有最终交付资格，Chief 仍须实际 send_message(delivery_for)；UI 不承诺自动交付。

验收 HC05：父先取消而 Child 尚 assigned，已离任报告者替代、Root/Child 任意顺序、grant/revoke 与旧请求竞态、同主体报告确认、无证据/unknown、提交核查后确认者尚未确认、旧 child revision 与根 rev 混用、回执 unknown 原键对账、无独立主体保持阻塞。无 Host 管理权、无他人私聊/源 App 授权扩张。继承 V10 + 增量，UI 与后端断言同测。

### HC-06 · P2：Human 视图偏好、列表与搜索

接受 GAP-H07，无需创建领域角色。以稳定可信 Human principal + Tenant + conversationId/threadId + kind 唯一，desired-state setPinned/setFollowedThread，幂等、只影响 UI 偏好，实时读取仍鉴权；服务端持久化建议存产品 Console preferences 小模块，可和 Office 存储共部署但不是 Agent Subscription/ReadState，也不新增 Human User 表。Pin 区与 Live 区同 ID 去重，活动排序使用真实最后消息序号/时间+稳定 tie-breaker；翻页用固定 cursor、失效重查。E1 Thread 默认不入合集 ≠ 不可审计：Human 仍可通过根帖/搜索/直接定位读取未关注 Thread，不改变成员权限或自动订阅。W4 只读审计历史与 Agent 40 条模型窗口不同，Human 用有界 cursor 分页，不复用 mark_read；软删除/已清理内容显示 tombstone/缺失，不重建原文。静默排序/Pin 无红点、无消息/Attention。阶段 E1 加入前验收订阅。

### HC-07 · P2：全栈观察的真实数据来源及未来保留

接受 GAP-H03/04/05 产品方向，不能假设历史可完整回放。H04 §3.4 L110 明确全量 Projection、Turn/Ref grant、每 Token delta 非可靠状态源；§10 L387–397 允许安全 GC。P01 §5.2/6.2/7.1 区分作者 publish、实际 observe、Adopt、实际 final wire/normal D；preview 真实发 observe（worker-host.ts:224–227），不是无副作用的管理员缓存读取。A04 §2–4 独立 DB 单活 owner、P01 Resident 持久 R/v。

- Desktop：未来提供 Host/Runtime 受控观察 facade，订阅现有已发生的合法状态/已提交只读副本；不要为 Inspector 调 openApp/createDesktop/preview/observe/Adopt、触发 SDK/Source 更新、申请 Run permit、延长 idleTimeout 或创建认知责任。即使 HotIdle 仍有真实包也只能读取现有可验证快照；无当前证据时显示 last-known（as-of、实际 incarnation/epoch/instance、source version）、历史缺失或不可用。区分当前 Runtime 布局、采样/采用 Frame、实际 wire 中选择/省略、D 接受与历史记录；可用 Tool 只显示对应时点名称/描述，不发可执行 grant，不能把历史 Tool 按钮变成调用。无快照时不能假造 Dormant 桌面。回放是只读记录，不是执行重放。
- Memory：人类只读检查指定稳定 Tenant×Agent 当前获准的独立空间（不从 Office search、其他 Agent Tool、任意 dbPath 访问），沿原 owner/单活规则用受控读边界。不能打开休眠 Memory App 或启动它的写 owner 来查看；不能另开影响 SQLite 排他锁的连接/复用 Host 主库。后续按可证明安全的 Memory 自有只读接口、受控一致快照或安全独立读方案评审，缺可读证据明确 unavailable。Stored/Resident 来自真实持久数据，Recall 仅当前临时集合或已留存历史，不保证冷态可还原；reason 旧记录可能缺失，forget 后不能要求恢复已删正文；H05/H03 净化不向 Agent 回流，Owner 归档读权需受控显式授权。
- Trace：H03/H04 原 requests、attempt、responses、operations/facts、run settlements、resource_runs、publicationSeq、checkpoint、Note/coverage 支持结构化追溯；真实 accepted 与 possible send/失败/未提交分别显示；L2 是实际事件时间线（可分支、重复、遗漏），不固定 Observe→Final→Attention→Recovery 顺序，不拼合两个请求。L1 只以可信运行/业务事实和可说明来源的摘要展示，不能推断模型内部意图。L3 仅展示实际保留且允许披露的数据（请求体/响应可得字段、Provider reasoning 或 reasoning summary，按原类型和来源区分），不保证未返回/未采集/GC/受限的记录完整；明确 unavailable/not_captured/expired/redacted，绝不补造。原始记录入口不等于原始 secrets，认证头、凭证、不可披露的第三方数据和危险执行 metadata 需服务端安全过滤；归档按 H03 §9.3/H04 §8.3/10 当前授权，普通业务审计不能自动查询所有 Host Journal。W01 最小报告保持不变，Raw Trace 为单独权限入口。
- 现在最小准备：IM01 保留原稳定 IDs、epoch/请求/attempt/operation/原可信 fact seq 与 H04 保留策略，IM02 的 X03/X04 已有真实 capture 位置与 opaque provenance，IM03/04 有实际 Frame 与 D 关联；只保证未来可订阅/关联，不能为了前端提前新增必需写、全量快照表/每 Token 日志/重放权限。若 Owner 另要求从首个运行起完整历史回放，必须在相关采集实现之前明确 opt-in 采集粒度、保留/脱敏/限额/访问和丢失语义，另审 H04 §3.4/10 的有界诊断扩展；不阻塞 C0。后续诊断 hook 必须保持已有真实 C/E/F gate 无额外可重入等待、不影响 durable recovery、可失败/有界/与业务权威分离，故障显示诊断缺口而非伪造。没有实际采集就不能事后补齐。

### HC-08 · P2：人类凭证管理与原值查看

接受 GAP-H06，不把 Human 隔离在其有权管理的凭证资产之外。C0 建司与管理仍须存在可信 Model Profile/credential provision/选择/轮换途径（可用可信 CLI/配置）；UI 完整 Credentials Tab 与原值查看延后。H05 §7.1 与 H04 §3.1 允许 credential_ref/verifier；有些是不可逆校验摘要或外部服务不允许导出，明确不可取回、支持重新配置/轮换，不承诺每个 secret 可逆。后续明确 Human credential-management 与 reveal 权限分开，绑定具体 secret/目标/当前授权，重新认证或等效可信二次证明（不是纯前端 confirm），短时一次性受限返回；服务器禁 cache/log/telemetry/analytics、禁随普通 JSON/SSE 批量返回或进入 Agent、前端默认掩码/短时清空；不暴露其他 Tenant 或外部服务无权访问的资产。可查看授权 scope/对象/状态，不把 metadata 暴露当原值权限。真实轮换/撤销仍走 H05/H02/H04 gate，旧凭证不复活，不把 secret 写入 Host process.env。IM01 先有 credential_ref/revision/resolver/可信 audit 能力；不为将来 reveal 把单向 token 改成明文保存。启用前必须修订 H05/H04 对应受控查询、存储策略与 D01 负例。

### HC-09 · P2：分期与文档同步

策略 A 保持；W2/W3/W4/W6/W7 图中 E1/C1/后续占位是设计注释，不是 C0 渲染元素；C0 只有真实启用的授权入口。W3 悬浮球和浮窗互斥的图应分成两种状态，W2 全宽与右关联栏是同一会话数据源；切换 Tenant 不带旧引用/浮窗数据；双入口同一草稿/send key，切 Tab 不重复订阅/发送。W6-B “零重构”改为可扩展骨架，不承诺未来零代码变更。D06 第二部分 W1–W7 标题修为 W1–W8。D05 §8.3 L224 已过时：产品仓已存在，本轮审阅的是平台暂存稿，修订/复核后迁到产品仓，H/P/A 镜像引用不并行双写。现有 AD-023 允许 Human/Chief 编辑但 C0 Web 只读是界面交付取舍，不撤销可信管理入口及 Agent edit。D02 产品仓版本应继承已发生发布/迁移，不恢复旧“待建仓”状态；历史路径缺失不假称原稿可查。

## 2. GAP-H01–H09 逐项裁定（建议增量，不直接写冻结正文）

| GAP | 裁定 / 目标阶段 | 归属 | 冻结文档修订 | 实施前置 |
| --- | --- | --- | --- | --- |
| H01 全量会话审计 | ACCEPT WITH HC-01/02；C0 全部保留的 Agent DM，E1 全部 Channel/Thread | Office Chat + Human API | 必须 A00 §3.1/3.2/3.3、A02 §1–4/6、AD-007 补充主体；B16/V03 加 Human 正负例，不削 Agent 负例 | IM06-B，可信 Human auth、历史/搜索/附件/流式与引用、审计、当前 Tenant grant；IM10 联验 |
| H02 Calendar | ACCEPT；E1 | Calendar + Human API | A00 §3.2、A06 §3 补 Human 只读范围；Decision Log 新决策覆盖该例外 | IM09-C；当前 owner 与来源授权是 Agent 触发权限，不自动等于 Human 审计权限；来源当前无权同态不可用，已失效/取消/到期真实状态；不 resolve/代改/触发 |
| H03 Memory | ACCEPT；C1 或后续 | Memory App 自有可信只读接口 + Human API | A00 §3.2/A04 §2–4/AD-020 加 Human 例外；P01 不改；若改变单活或 Host/存储边界再专审 | IM08 真实 Memory/P01；稳定 scope、可信只读路径、Recall 可用性、单活证明、零唤醒；不混入 Office Search |
| H04 Desktop | ACCEPT 原则；后续 | Host/Runtime/Adapter | 后续 H01/H02/H04 定义观察 facade/诊断保留；涉及采集接口时平台最小公开增量另审；P01 不改其供给语义 | IM02/03/04 真实观测关联；HC-07；不为 UI 增加 observe 或新执行协议 |
| H05 Trace | ACCEPT 原则；后续 | Host Session/Context/Persistence + 平台可信 capture | H03/H04 增加受权查询及可选保留语义，H05 明确管理授权；H06 报告不扩大 | IM01–05 原事实/X03/X04/X06；原请求/结果与保留、净化、可用性、安全过滤；未采集不补 |
| H06 Credential | ACCEPT 原则；完整 UI 后续 | Host/H05/H04、可信 Secret resolver | 后续 H05 §7/H04 配置与 audit 补权限/显式 reveal；H01 既有非敏感查询不扩大为无条件明文 | IM01/03 C0 可信配置/选择；专门 reveal 权限、二次证明、可取回性、不泄漏负例；不预先改变不可逆校验材料 |
| H07 Pin/Thread | ACCEPT；C0 Pin、E1 follow | Human Console preferences | 消费层接口 + 独立存储，A02 无需改 Member/ReadState/Subscription；Decision Log 记边界可选 | HC-02/06；idempotent desired-state；零 Attention |
| H08 初始化/聚合/Chief 流 | ACCEPT WITH HC-02/03/04/05；C0 | Office Org/Chat/Task + Host 公共管理；Human API composition | A01 §3 增补可靠 bootstrap/增员/就绪/核查；A00 人类授权与消费语义补充；A02/A03 已有写/交付/取消规则只新增消费接口，不扩 Tool；H01–H06 不改原事务/运行不变量 | X01–08 原契约，IM01/03/05 与 IM06 域接口；IM10 接线，IM07 联验 |
| H09 Knowledge | ACCEPT；E1 | Knowledge + Human API | A00 §3.2、A05 §2–3、AD-022 明确 Human 可读当前工作稿及已保留历史；不修改 audience/review | IM09-B 唯一 WorkingRevision/aggregateRevision、真实 PublishedVersion 历史；来源独立 ACL，不能自动转发稿件、发布/编辑/代审；初投无 publishedVersion、工作稿/发布版分别呈现 |

### 2.1 C0 最小正式补充条款（供 Architect 发起定向冻结修订）

建议新增 AD-026（候选号，正式登记前检查冲突），统一记录 Owner 已确认的观察原则：授权 Tenant 的 Human 可只读审计保留的全部公司业务事实与后续受控员工记录，Agent 隔离不构成人类保密边界；观察、业务写、Host 运行管理分别授权；人类单入口、跨 Tenant 隔离、外部源授权与受控秘密传输继续成立。对后续阶段的实际接口/采集另审。AD-007 保留原 Agent ACL，新增交叉引用 AD-026 的 Human Audit 例外而非删除旧决策；AD-017 不新增人类业务实体。AD-020/022 后续实施增量补入 Human read exception，保留私有 Memory/Knowledge 审核语义。AD-023 不因 Web 只读删除已有维护权。

A00 §3.1：Human principal 由可信入口认证并物化允许 Tenant 与各权限范围，Agent credential/install/Turn 与 Human session 不互换；读取、分页、搜索、附件、流式及引用发送均由目标域校验；授权当前有效。§3.2 Chat 行：Agent 侧 DM/Channel/Thread 读权限完全不变；Human 以独立 Audit Access 读取授权 Tenant 的全部保留 Agent 会话（C0 DM、E1 公私频道和 Thread），不受 Agent Member/历史入群起点限制；保留删除/归档、外部源当前 Human 授权限制，不能从 Office 访问 Host/Memory 私库。§3.3 补充人类读不改变 read/subscription、Member/ACL、Agent Projection、Attention，审计结果与可执行 Ref/Tool 隔离。§3.2 引用增补 HC-01 的接收者再校验与无自动披露规则。§8 B16/V03 增加 Human 双租户与引用/读取零副作用测试。

A02 §1–2 增补单独 Human Audit Access，不是 Member；正常 Human↔Chief DM 是既有参与关系与可发言通道，不因 Audit 扩展写权，Messages Tab 可以只展示 Agent 间 DM。§3 加 Human 有界历史查询、按员工/会话/消息定位与搜索，稳定 cursor、审计访问记录，独立于 Agent View/40 窗口。§4 审计不创建 Message/Outbox 或推进读水位；正常 Chief 发送按原规则与幂等。§5 保留 HumanDeliveryReceipt；无已阅、确认签收字段。§6 继承原负例并新增 HC01/02/04。

A01 §3 增补可信公司 bootstrap/受控增员原操作语义、固定身份与子键、未知核查、部分状态与 ready 前置、配置批准；初始 Overview 输入合法、Web 创建后只读，不新增 Agent Tool。A03 取消治理完全继承 §4 的授权/证据/确认；无需新增取消状态或放宽普通角色，仅人类 API 调相同领域服务，若为证据查询/录入补消费说明即可。P01、H02–H06 C0 核心冻结契约不重新定义，不为 Human 新增 Agent View/Tool（保持 C0 7 呈现/14 mounts）。

## 3. D05 / D06 的精确修订清单

| 文档位置 | 必须修改 |
| --- | --- |
| D05 §1.1/1.2 L17–35 | 保留完整透明性原则；注明授权、保留与真实可用性；区分业务观察、Host 管理观察、凭证 reveal；Agent 私聊 ACL 不变。 |
| D05 §2 L43–59 | 图改为 Human Trusted API 分别调用 Office 与 Host，二者并列权威；未来 Memory 单独只读 adapter；Agent Desktop 仅其普通域调用，Host 不从 Office 推导权限。补 HC-02，部署先可信本地。 |
| D05 §3.1–3.3 L65–88 | HC-07/08：采样/采用/wire/D、实时/历史/不可用、非零副作用 preview 禁用；Trace 按事实而非固定序列；凭证显式权限与可取回性。 |
| D05 §3.4、§5.1 L141、§7 | HC-01/06：引用草稿与发送分开、Chief 接收者 ACL；Pin/Thread 独立，不隐藏审计可见性；更新九项裁定。 |
| D05 §4–6 | 真实状态/能力门与 Overview 的必要源健康条件；人机发送/送达分开；C0 管理可用性受实际 profile；保留 A03 兜底与策略 A。 |
| D05 §8.2/8.3 | Stage 4/5 交接门与已创建产品仓的真实状态；修订/审核完迁入产品仓。 |
| D06 U1 / W1 | 保留只读 Overview；明确固定三 Agent、已批准 Profile、可信初始化原 key/子步骤/unknown/部分失败与 ready，跨租户切换隔离。 |
| D06 U2 / W2 | 单一对话源/草稿 key、发送 commit 与 ACK/交接分离、origin_message 与真实终态 receipt、无签收；引用二次授权；阻塞与不可用状态。 |
| D06 U3 / W3 | 五区排序通过；真实关联任务而非推断正在执行、独立控制原因/as-of；Needs You 仅真实事实，避免虚构请示/未阅计数；全景降级不可伪健康；浮窗/球分态与 E1 注释。 |
| D06 U4 / W4 | 审计分页、搜索、附件/stream 当前授权，静默、审计日志、引用无自动披露；E1 关注 Thread 只影响集合显示。 |
| D06 U5 / W5 | Child 目标与自身 revision、原/现两角色、grant/revoke/证据/确认的不同操作、unknown 不自动 settled、父未结 Child 可操作；终态交付真实 gate。 |
| D06 W6-A/B/C | C0 只读 Profile/Tasks/Chat，真实状态与离任历史；未来页签不显示；Desktop/Memory/Trace 无唤醒/历史与权限边界、缺数据明确 unavailable。 |
| D06 W7 | H05 管理权限、Office revoke 顺序、真实状态及 bounded retry；未证授权自主禁用，H06 计数/分母/阶段/coverage 真实，原值查看后续独立授权。 |
| D06 W8 | E1 接受；PublishedVersion/WorkingRevision 只读分别展示（初投可能无发布版），来源 ACL；引用给 Chief 不自动传播受限稿/正文，不代审或改政策。 |

## 4. Human Trusted API 工程归属与前端下一阶段

**建议新增 IM10 独立任务书，但不是等 IM09 后才开发。** 这是 C0 的并行 Consumer work package；IM06 提供领域能力，IM03/05 提供真实 Host/Watchdog 能力，IM10 只负责 Human 可信入口、组合读与 Web、独立偏好/实时订阅及前端测试。IM07 增加 Human Console 子门 G5-Human（候选命名）作为 C0 产品发布的强制部分；原三 Agent G5 仍必须通过，不以 UI 测试替代。IM00/01/02 不需因 UI 暂停基础实施；IM06 业务 Schema 开始前关闭 H01/H08 语义与 Human auth/stream 交接。可先定义 DTO/接口和开发 UI fixtures，实际 IM10 依赖相应已发布平台能力，不用 fake Host API 或私有导入提前宣布完成。

候选布局：AOTUI-SuperAgent/apps/human-console（Web） + 产品可信 composition 中的 human-api 模块（可独立 package 供测试，非新业务微服务）；API 通过明确受权本地 service/Host public facade 调用，Office 业务库归 Office，Host 主库仅唯一主连接，Memory 自有库。入口可以共部署，若不同进程使用可信 IPC，Human API 不 import private host/runtime/SDK impl。前端不持有 DB/管理 secret/Agent Tool。Owner 尚未指定 UI 库、HTTP 框架、部署方式，本文不选定。最小传输建议 REST-ish HTTP command/query + SSE invalidation，具体 path/status/JSON schema 在实现接口联审定。

| 候选接口组（逻辑名，不是已存在 REST 或 Tool） | 生产者 / 关键语义 |
| --- | --- |
| getHumanSession / listAuthorizedTenants / getEnabledCapabilities | IM10 auth+可信配置；显式 Tenant 与当前权限、profile；不信任客户端 actor，不列无权对象。 |
| createCompany / getProvisioningOperation / resumeProvisioning / addEmployee | IM06-A + IM01/03 管理；固定原操作/子键、phase、ready/blocker、unknown；HC-03。 |
| getCompanyOverview / listEmployees / getEmployee / listEmployeeTasks / listRootTasks / getTaskTree / getTaskEvidence | Office 各域有界读 + IM03 HostStatus/IM05 Watchdog 受权聚合；返回稳定 ID、revision/as-of、cursor、可用性和错误；无新 Task 状态。 |
| getChiefConversation / readChiefMessages / sendHumanMessage / getOwnReceipt / getHumanDelivery | IM06-B；实际合法 DM、operation_key、消息+Outbox、origin_message 与终态 receipt 分离；回执按当前主体/授权。 |
| listTenantConversations / searchTenantMessages / readConversationAuditWindow / readAuthorizedAttachment | IM06-B Audit；同 Tenant 全量保留记录、审计、分页、零副作用、接收者 ACL；审计 locator 非 Agent Ref。 |
| setPinned / listPreferences / setFollowedThread(E1) | IM10 小型独立偏好；desired-state、无 Agent ReadState/Subscription。 |
| grant/revokeCleanupRole / recordHumanVerification / submitAuthorizedCleanupAction | IM06-C；原 A03 领域校验，expected Task revision、role/grant/当前报告/真实证据、operation_key；无通用 Task 修改权。 |
| list/getHostStatus / 管理 Agent/安装/授权/关闭 / listWatchdogReports | IM01/03/05；H05 独立 read/control 授权、受信目标、原控制/release 事实；H06 脱敏；不可绕过 profile。 |
| subscribe / resync | IM10 有界实时读；按 scope、可信水位和 cursor，断线重查、过期/撤权拒绝、迟到旧事件丢弃；不当可靠业务事件总线或 ACK。 |

X09（候选）Human scope / business consumer：IM06/IM10 联审 Human principal、审计范围与接收者 ACL、各 DTO、bootstrap/消息/cleanup 的幂等及版本、零副作用。X10（候选）Human host consumer：IM01/03/05/IM10 联审可信目标/权限、真实状态/管理回执/资源释放/Watchdog、数据可用性和授权变化；未来 trace/desktop 扩展保持独立。IM10-A 在 IM00 基线后即可完成 auth/contract/mock shell 与视觉；IM10-B 随 IM06 接 Office；IM10-C 随 IM03/05 接 Host；IM10-D 与 IM07 联验。E1/C1 Human 审计随 IM08/09 的相应功能启用，不把 GAP-H02–06/09 加入 C0 的依赖。

### Stage 4/5 冻结清单

- Stage 4 可以依赖：已确认导航、策略 A、Chief 全屏/浮窗/球互斥、跨视图 Inspector、只读 vs 显式操作、三权独立、Tenant 切换清空、真实业务状态语义；先修订 W1–W8 的 HC-01–05。视觉组件库/色彩/响应式不是后端契约，不必等所有 HTTP 路径；不得把占位数据包装成实现。
- Stage 5 在真实接线前至少冻结：Human principal/Tenant/权限与 feature manifest、实体稳定 ID 与版本、各 DTO 状态/错误与可用性（forbidden/not found 同态、conflict/unknown/blocked/stale/unavailable）、读分页/stream scope+cursor/reconnect、原 key 与 mutation 的真实 receipt、引用接收者 ACL、bootstrap readiness、cleanup role/report 与 Host release。明确 H05 当前禁用自主管理、W01 read-only、C0 凭证准备入口。具体端点/JSON 字段及 transport 验证后端共同定稿；前端可先 contract fixtures，不自行定义另一状态机。
- 后续 Desktop/Memory/Trace/Credentials 只预留路由扩展与 DTO namespace，未启用不渲染；不要求实现或长期保存所有数据才交付 C0。
- D01/Catalog 增加 HC01–09 对应验收（实际拆分 ID 由 D01 统一登记），不替代原 196 条；L1 领域 ACL/幂等，L2/L3 真实进程/SQLite/断连/撤权，L4 实际 wire 无审计泄漏，L5 浏览器真实建司/切换/Chief 下目标/审计/取消/交付/治理。两 Tenant 负例、正常冷态观察零 Worker/Run/Attention、临时授权撤销、来源状态与拒绝同态等真实取证。所有新增验收目前 NOT_RUN。

## 5. 最终交接

Neon 可以继续已通过的产品骨架，并形成 D05 v0.4 / D06 v1.2（候选版本）；Application Architect 根据 HC-01–05 形成 A00/A01/A02/AD 的最小定向变更及 X09/X10/D02/IM10 草案，Owner + 独立定点复核后合并权威。GAP-H02–06/09 接受方向但实现前分别审核，不因本次通过宣称全部技术能力已经冻结。无需再进行整个 H/P/A 的全面设计 Review。原冻结正文、原评审报告和用户草案保留，正式批准后在 AOTUI-SuperAgent 统一管理；平台通用接口仍由 AgentOrientedTUI 发布。
