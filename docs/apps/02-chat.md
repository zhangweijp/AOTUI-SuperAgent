# A02 · Chat · 会话、消息与人机交付

2026-12-10 · 权威合并版 R1（首份领域规范）· 基于已获 Astra / Carbon 双 APPROVE 的固定 R3 + R3.1。已完成设计合并，待 Owner 确认本次合并文本冻结；尚未实现或执行测试。C0 DM；E1 预置 Channel/Thread。Office 内独立权威。

上游：[A00](00-business-suite.md)、[A01](01-organization.md)。评审历史：[最终交接](../archive/README.md)；决策：[Decision Log](../decisions/application-architecture.md)。逻辑对象/接口用于实施设计，不是已存在的 SDK API、SQL DDL 或已通过测试的功能。

## 1. 产品责任与对象模型
Chat 拥有会话、成员、消息、阅读水位与人机送达事实。与 Task 解耦；消息不自动建 Task/Thread（频道根帖的 Thread 入口除外），Task 不强制创建会话。Human 可信入口与 Chief DM；普通专业问题优先主管，重大公司级且需 Chief 行动时直接沟通，不改变责任。

| 对象 | 必要信息 |
| --- | --- |
| Conversation | id, kind(dm/channel/thread), visibility, title?/purpose Markdown, channelId?/rootMessageId? |
| Member | 会话、主体、有效访问范围及获准历史起点；DM 唯一双方，Thread 继承 Channel 合法读权。 |
| Message | id, conversationId, server seq, author, body Markdown, time, links?, mentions?, delivery_for? |
| ReadState / Subscription | 主体+会话的连续已读水位；订阅独立于会话 ACL。 |
| HumanDeliveryReceipt | rootTaskId, terminalRevision, humanTarget, operation_key, status(pending/delivered/unknown), messageRef?；按租户/根任务/终态版本/人类目标唯一。 |

C0 DM 即足够，不强制 Task 绑定 Chat Thread。E1 推荐预置频道与 Thread：Public 通过可信配置给公开范围内合法成员/预授权读者，允许获准未订阅者按需读；不是没有读权就能看。Private 仅当前获准成员，CEO 不例外；Thread 继承源会话权限，订阅不授读权。初始历史范围由受信预置关系明确，尚未确认的邀请/退出/新成员历史不先开发完整治理。不能经搜索、计数、预览、跨域引用、附件或 Attention 暴露无权原文。

**Thread 可发现性：** 每条 Channel 根消息在创建事务中同时创建一个 Thread Conversation 头，即使当前回复数为 0。该根消息在 Conversation Frame 中分别发布两个独立 Ref：Message Ref 用于定位根消息，Thread Ref 用于打开 Thread；两个 Ref 各自都是闭合 {entity_type,id}，例如 recent[i]={entity_type:"message",id:msgId} 与 threads[i]={entity_type:"thread",id:threadId}，不能把两种实体编码进同一个 Ref。打开 Thread 不发送消息、不自动订阅。历史数据迁移/惰性补建必须在 rootMessageId 上有唯一约束，确保并发打开只得到一个 Thread。Channel Conversation 的 send_message 创建根帖并返回独立 Thread Ref；Thread Conversation 的 send_message 创建回复。这样 0 回复根帖也有明确的首条回复路径，不增加 MessageDetail 或新 Tool。

### 启用私有频道后的权限与验收边界

既有频道仍由本机受信服务明确 Tenant、频道、当前员工和读历史起点；Worker 不能修改已有频道的成员。Chief 没有例外；既有 Owner DM 审计入口不自动看到新私有频道。移除成员立即停止其所有 Channel/Thread 的搜索、计数、读、Ref、订阅和发送；若以后重新授权，不从旧订阅、原读水位或已持有的 ID 推导历史读权。原作者和已提交记录不因撤权被重写。

启用先行切片：普通桌面启动不启用；受信启动器显式传入 `--office-channels` 和绝对路径的私有 JSON 文件（当前用户拥有的普通文件，建议 `0600`）。文件是一组 `{tenantId,channelId,title,purpose?,members:[{employeeId,readFromSeq}]}`。只更新列出的频道，未列出不影响现有配置；用 `members:[]` 明确移除全部成员。历史起点必须明确，用 1 允许读取该频道从第一条起的历史，或当前末序号加 1 只允许新帖；Thread 仅当根帖在授权历史内才可读。启动时配置验证与存储升级同事务，拒绝时不会因坏配置提前改变 Office 库版本。

沿用原 Conversation 边界、发送幂等和读窗口，开关关闭时不增加 Tool 或可见对象。根帖和恰一个 Thread 头同事务提交；未订阅的合法成员仍有权限，普通根帖／回复／订阅都不唤醒 Agent。显式 `request_attention=true` 只准提及一位非本人、当前获准读该消息且有当前 Office 安装的人；真实 Home 能打开原消息才可据原 Attention 交接。成员变化废止尚未交接的旧候选，重新取得同一历史读权不恢复通知。若 Host 先前已接纳，保留原记录且不得声称已经撤回或已经交接；当前不合法的来源仍不呈现。不作全员广播或回退到 DM。人机正式交付只在原 Owner DM，频道记录不替代任务、审核或唯一结果回执。公开频道预授权、对已有频道追加或移除成员、指定负责人跨部门的执行和最终验收关系另由本规范与 A03 确认，不从该私有切片推定。

**新建跨部门私有频道。** 仅在同公司启用私有频道后，当前 Chief 可从本人已采用的 Office Home 或当次 SearchResults 明确选择 2–8 名不同部门的当前主管，一次性新建空频道。授权来自当前 Worker 身份和 Office 安装授权，不来自模型声明的 Role。Home 的当前观察中须有目标员工的真实任职与原 Office 安装绑定，服务于写入时复核仍是同租户的在职部门主管，原化身及授权未变；不采用旧观察或跨公司/非主管引用。Tool 只接受新标题（非空单行且最多 240 UTF-8 字节）、当前主管 EmployeeRef 集合和操作键；不接受由模型给定的频道 ID、历史起点、开场正文、来源消息/任务或公开范围。当前 Chief 自身和确切获选主管从第一条新帖可读，其他人没有权限。唯一路径不变更任何旧频道、不复制历史或资料，也不增加看旧私聊、改任务、建跨部门任务或批权。既有 Tenant、成员及 Task 规则原样适用。

**事务与重试。** 一个新服务生成 ID 的 Channel 头、成员与写入回执原子提交，当前成员的工作台更新，不建消息、任务、订阅或 Outbox，不自动叫醒任何人。模型按当前权限独立决定是否显式给单人发通知。相同操作键和标题、同一主管集合（顺序不敏感）只回原频道 Ref；不同有效意图冲突。回执及任何导航用当前调用者的频道 ACL；丢去访问时原键不能使其取得频道、再建成员或读出标题。移除和重新授权仍只走原可信配置及其历史边界；不加入自助邀请、加入、退出和群治理。

## 2. 交互入口与权限

Home 展示需要行动的合法会话；Home.search(entity_types=[dm/message]，E1 增 channel/thread) 受权搜索消息，Home.open_detail(message) 定位原 Conversation 并加中心窗口；OrganizationDetail.open_dm 进入本人与员工的合法 DM。Conversation multiple key=conversationId；Tool 为 send_message、mark_read、load_more、E1 set_subscription（参数见 A00 §4.3）。每条合法 Channel 根消息给独立 Message 与 Thread EntityRef；无新 MessageDetail。导航不发送、不标已读、不自动订阅。Public 为可信预授权读者，不是无限开放；Private/DM 成员 ACL 不因 Chief 职位或同 Tenant 身份扩大。待审批申请不授读权；成员历史范围由预置授权或上述空频道创建事务判定，自助邀请/加入/退出治理留后续。来源链接写时及读时 ACL 按 A00 §3。

## 3. Conversation 近期与历史窗口

默认最近 5 条合法消息（Thread 固定根帖，另显示最近 5 条回复；Channel 为根消息流）；不足显示全部。每条消息有作者、时间（必要时）、read/unread/sent 和可定位 Ref。未读不是唯一上下文。搜索命中 message 后，同一 Conversation 增加中心消息及前后各 2 条可读消息，保留近期窗口；多个历史区间相交/相邻合并，按稳定消息 ID 去重，明确缺口。

~~~xml
<view view_id="conv_alex" view_type="Conversation" view_name="Alex · DM" app_id="office" app_name="office" tools="send_message,mark_read,load_more">
# Alex · DM
## Recent (5/40) · 2 unread
- [m36](recent[0]:EntityRef) · Alex · read: 先核对高额供应商。
- [m37](recent[1]:EntityRef) · David · sent: 已整理合同。
- [m38](recent[2]:EntityRef) · Alex · read: 下午导出可用。
- [m39](recent[3]:EntityRef) · Alex · unread: 注意合同折扣。
- [m40](recent[4]:EntityRef) · Alex · unread: 有问题直接找我。
## Selected history · around m18
- [m16](history[0]:EntityRef) · David · sent: Vendor B 折扣在哪里？
- [m17](history[1]:EntityRef) · Alex · read: 主合同没有完整表。
- [m18](history[2]:EntityRef) · Alex · read · MATCH: 阶梯折扣以附录 C 为准。
- [m19](history[3]:EntityRef) · David · sent: 核对折扣基数。
- [m20](history[4]:EntityRef) · Alex · read: 保留条款号与行号。
Earlier / later available; m21–m35 not loaded.
</view>
~~~

T1 Home.search(query="附录 C",entity_types=["message"],within=当前合法会话 Ref)；T2 Home.open_detail(搜索命中 Ref)；T3 才看到上例并调用 Conversation.load_more(anchor=@conv_alex.history[0],direction="before",count=3)；T4 再从新观察选 m20 调 after。before/after 以服务端稳定会话顺序严格取锚点前/后最多 count 条合法消息，锚点本身不重复；count 默认 5，范围 1–20。ACL 在搜索、定位、邻接查询、发送及读取时复核；无权/删除的命中不可用，不泄露相邻无权消息。普通新消息使近期窗口前移，已选择历史不自动消失。

**连续已读水位：** Conversation ViewContext 固定 lastReadSeq 与 observedContiguousSeq。后者只覆盖从 lastReadSeq+1 起连续满足以下条件的序号：消息已在当前 Frame 实际呈现、此前已读，或由当前 Agent 自己发送；任何未呈现且未读的序号都会截断水位。软删除保留序号 tombstone，避免因缺号跳过未读。mark_read 无参数，只将服务端水位推进到 max(currentLastReadSeq, observedContiguousSeq)，不读取调用时的最新最大序号。新消息在观察后到达不会被误标已读。send_message 只有在新消息序号紧接 observedContiguousSeq 时才可顺带推进到该新消息；否则只写消息，不跨越未观察的缺口。本人消息可作为连续序号桥接，但不能跳过更早未读。

**积压与容量：** 每会话最多 40 条展开消息（含 Recent 5）并受全帧字节预算约束。load_more 在有剩余容量时按剩余槽位截断返回，不因请求 count 超过容量直接失败。窗口满时，允许 FIFO 淘汰最早的、已读且不属于 Recent 5 / 当前活动锚点窗口的历史区间；绝不淘汰未读消息。若无安全可淘汰区间，明确返回容量不足。Agent 可以通过 search(scope="unread",within=...) 定位最早未读，展开、观察、mark_read，再继续滑窗；不需要反复关闭重开 Conversation。长消息不得静默截断；超长正文若不能完整读取须明确提示并按真实需求再设计分段。读水位不代表业务处理或 H02 交接。

## 4. 持久发送、已读与订阅

发送时持久 Message + 必要通知记录。Human 可信入口的明确新目标进入与 Chief 的 DM 并请求 Attention；普通 Agent DM 仅在明确 request_attention 且有权目标需要行动时请求。频道/Thread 显式 @ 合法目标才可请求，不无目标广播全部订阅者；普通回复只更新当前合法未读。作者/回复者/明确提及者自动订阅可作为 E1 候选，不产生成员读权。Chat、Task 独立，消息中同意、结果或批准均不自动变更 Task/Host 配置。

Message 与必要 Outbox 同事务；send_message 带 operation_key，mark_read 与 set_subscription 采用单调水位/desired-state 幂等规则。读水位、消息写入、通知、实际交接独立。订阅不授予读权限；重复同状态不发新可靠通知。所有查询/操作包括 anchors、mentions、links、线程来源和预览实时验权。当前读取失败按 A00 §5 fail closed。普通 view_updated 不唤醒。

## 5. Human Delivery（B14）

**人类交付 B14：** Human 目标转正式根 Task 时，Chief 创建任务必须显式提供原始 Human DM 的 origin_message；如果任务是公司内部自主工作，则显式提供 internal_only=true。二者必须且只能选一个，不能漏填后让交付责任消失。该来源由 Chat 校验为当前 Chief 有权读取的 Human 会话消息，并在 Task 中持久保存。子任务不重复携带来源。

Chief 验收 Human-origin 根 Task 后，通过原合法 DM 调用 send_message(delivery_for=根 TaskRef) 明确交付，不能以 Final 代替。取消的根任务只有在子任务清理与未决外部效果收敛后才能交付取消结果。Chat 检查真实 Chief、原始来源、当前终态/terminalRevision、cleanup settled 与可披露内容；持久 HumanDeliveryReceipt 状态为 pending/delivered/unknown。若同一持久会话可靠对 Human 可见，以实际可见证据为送达标准；外部渠道需真实回执/对账。唯一约束防止同一 terminalRevision 重复最终交付。普通进度消息不使用 delivery_for。Home 从 Human-origin 根任务派生待交付/待核实事项，直到 receipt 为 delivered；Task 不因 accepted/cancelled 从行动索引提前消失。未知先核查原 operation_key，不假称送达或盲重发。不另建交付引擎、User 表或 Tool。

**取消后的交付边界：** 未清理完成仍可用普通合法 Human DM 报告“已撤回、外部事项尚待核实”，但不得使用 delivery_for 宣称最终结算。最终取消交付仍要求根 own 已确认、全部 Child 责任收敛（父取消前 accepted 或 cancelled+settled）及当前合法的原 Human 会话/receipt 约束。替代 cleanup grant 不赋 Human DM 权限。若 Chief 自身已撤权且不存在合法原渠道，保留交付待核实并由可信 Human 管理入口处理交付授权/对账；不能借替代清理授权读取原 Chief 私聊、恢复旧凭证或假称已送达。此处不设计换帅后的通用人机渠道迁移。

## 6. 验收与边界

继承 A00 B01/B06/B07/B11/B14/B15/B16/B17、V01/V03/V04/V07/V10；验证 DM 唯一双方与无权同态错误、并发新消息、100+ 未读、历史多窗口/去重、0 回复 Thread、订阅无授权副作用、明确求助通知及冷恢复。人机最终送达按真实可见/外部回执，unknown 先对账，不以 LLM Final 代替。E1 自助群治理、长消息分段、跨渠道通用投递和换帅通用人机迁移不在本版；需要时重新设计。
