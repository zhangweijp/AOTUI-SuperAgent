# A01 · Organization · 最小组织与员工目录

2026-12-10 · 权威合并版 R3（替代原 A01 R2）· 基于已获 Astra / Carbon 双 APPROVE 的固定 R3 + R3.1。已完成设计合并，待 Owner 确认本次合并文本冻结；尚未实现或执行测试。Office C0 领域；不单独安装。

上游：[A00](00-business-suite.md)、[H01](../host/01-host-architecture.md)、[H05](../host/05-security-permission.md)、[P01](../platform/01-versioned-static-view.md)。评审历史：[最终交接](../archive/README.md)；决策：[Decision Log](../decisions/application-architecture.md)。逻辑对象/接口用于实施设计，不是已存在的 SDK API、SQL DDL 或已通过测试的功能。

## 1. 目标与范围

让 Agent 知道自己是谁、公司及部门做什么、同事是谁、谁适合协作以及遇到问题应该找谁。首验是一家公司、一个部门、Chief / Department Router / Executor 三个 Agent 和可信人类入口。沿用 A00 的跨层级沟通例外、Chat 会话成员权限及多租户约束。

Organization 拥有业务员工身份、角色、组织关系及 Profile；Task 负责工作责任与验收，Chat 负责会话，Host 负责 Agent 与安装的真实运行和系统权限。不做完整 HR、职级、岗位字典、矩阵组织、自动招聘、通用 IAM/RBAC、任务/运行状态副本或强制 Prompt 同步。

## 2. 领域模型

| 对象 | 必要信息 |
| --- | --- |
| Tenant | id, name, overview Markdown |
| Department | id, tenantId, name, overview Markdown |
| Employee | id, tenantId, name, role(chief/department_router/executor), departmentId(Chief 无), profile Markdown, active, revision |
| Agent Binding | tenantId, employeeId ↔ 可信 Host 身份域 + agentId；有效性与安装绑定/路由另核查，不要求独立表。 |

一个可用 Tenant 一名 Chief；一个可用部门一名 Department Router；Executor 属一个部门；主管由 role+departmentId 派生，不重复 headId/managerId 或成员列表。采用独立 employeeId、单 Agent/单 Tenant 与一对一绑定的逻辑默认（实际持久键在实施时确定），不复用离任身份。人类通过可信配置预置公司与三个 Agent/安装，绑定、授权、关系完整才启用；不设 Human Membership、User/Owner 表或多人认证系统。单用户可信入口确定人类作者及目标 Tenant/Chief。人类管理权限不自动等于 Host 管理权限。

Overview/Profile 为 Markdown，自由描述目标、专业能力和职责，不新增 mission、skills、expertise 或固定章节。Tenant Overview 为可信业务背景；本版没有 Tenant 详情编辑 Tool。关系及角色仅以结构化事实为准；Department/Employee 等可编辑资源需持久 revision，受影响 P01 集合同事务更新。有效性、版本、租户约束与幂等属于必要工程元数据。

### 2.1 单一人类用户（AD-017）

Owner 已确认当前仅一名人类用户，砍掉 Human Membership；不新增 User/Owner 表、ownerId、成员邀请、独立认证或多人角色体系。该用户通过现有可信人类入口使用配置允许的 Tenant，与 Chief 协作，不进入首验 Agent 执行链。入口确定可信作者及目标租户，不凭消息自称身份授权；可用现有受信主体标识记录人类作者，无须独立业务用户实体。保留 Tenant 隔离与 Host 管理授权、会话成员权限。多用户/人机混合组织若未来有真实需求另议，不预建兼容框架。

## 3. 可信配置、编辑权限及离任

首验可信 Human 通过既有受信配置/CLI/API 预置一 Tenant、一 Department、三 Agent及 Office 安装。Host 创建/安装授权按 H01/H05/H04；关系/唯一绑定/当前有效授权成立后才接收正式工作。重复初始化去重；创建或绑定 unknown 先核查可信记录。部门增员通过普通沟通向 Chief 提出，Human 实际执行；Chat 同意不授 Host 权，V1 不开放 Agent 自主创建，不建招聘审批引擎。

**AD-023 已确认：** Human trusted admin / Chief 可维护本 Tenant Department Overview / Employee Profile；Department Router 可维护本部门 Executor Profile，本部门 Overview 只有明确维护授权才可 edit；Executor 默认不能自改持久 Profile。普通组织目录本租户在职获准员工可读；Profile 文本不改变角色、部门归属、Binding 或权限，后者仅由可信管理入口变更。无写权时不暴露 edit，执行端仍实时验权。

离任/转岗保留历史身份、作者与业务责任；撤业务 credential 先于 Host 收敛，按 A00 §3 执行。未结 Task 由 A03 收敛，必要时可信 Human 仅为指定取消任务配置 cleanup-only 替代职责；不自动迁移旧 Task reviewer/assignee、原员工私聊或 Memory。冷休眠不等于离任。

### 3.1 Owner 更新公司资料（组织增量）

- 只允许现有可信本机人类入口更新当前已就绪 Tenant 的名称、简介 Markdown；Owner 身份和 Tenant 从可信入口路由确定，不读请求内角色/主体。Agent/Office Worker 不获得公司编辑 Tool，普通目录及现有员工/主管编辑权不变。
- Office 为当前名称、简介及单调 revision 的唯一权威。写入需要当前 revision 和 `operationKey`，同键同参数返回原回执，同键改参冲突；实质变化在同一事务更新公司记录与所有活跃员工的 `MyRole` 版本及 Home 投影序号。无变化不推进版本；不新增 Attention、权限、安装、Session 变更或系统指令。旧建司输入/回执留作原请求凭据，不充当当前资料或被本操作改写。
- 增量只增加现有 Tenant 行的 revision（旧记录起始为 1）；迁移在现有事务内保留业务记录。旧程序不可读取升级的 Office 库，不把覆盖旧备份当作无损回退。端到端验收：授权及旧 revision 负例、丢回执同键、跨租户隔离、三角色当前 `MyRole` 与业务状态不变。

**Owner 的普通组织资料。** AD-023 已授权可信人类维护部门 Overview 与在职员工 Profile。编辑的是原有文本，允许空值；用现有各自 revision 与人类操作账本。只受理这两类资源；目录关系、Agent 身份、系统指令与旧任务不写，普通资料也不授权限。不扩现有 Worker Tool 或主管授权，不增加库表。部门变化只推进本部门相关 MyRole，员工 Profile 变化只推进本人 MyRole；沿用现有组织 Home 序号，无新增 Attention。

**Owner 在现有部门新增执行人。** 仅认证本机 Owner；目标公司已就绪、已有在职且具备当前有效 Office 授权主管的合法部门、现存可用模型。只创建一名 Executor，首次使用固定可信执行指导、普通资料为空、现有 Office／私有 Memory 安装；不开放模型自行增员、其他角色/部门创建或旧任务自动改派。先在 Host 现有管理操作账本保存原输入、身份和安装授权分配；确认两个 Host 绑定后，由 Office 在同一事务插入员工、Office 绑定、投影更新和写入回执。失败不得留下可见未获授权员工，不发新增 Attention。Console 原键原参重试；已完成重复请求先按原指纹核对 Office 原回执，绝不恢复其后被撤销的授权、覆盖目前资料或重选模型。未完成且原模型当前不可用就停止，不自动用默认模型。同公司后续管理轮次不动过去历史。

**Owner 创建一个新部门。** 仅在自己的就绪公司，输入部门名、主管名及已有可用模型。只创建一个部门与唯一 Department Router，沿同一 Host 预分配、Office 同事务入职及精确回执路线；初始简介为空并经现有普通资料入口维护。已有部门、员工、任务、授权、身份及 Session 不改；无自动 Attention。Chief 经已有 A03 可以委托这位合法主管；新主管只能向自己部门员工分派子任务。新增执行人仍是独立已有操作，不隐式组队或跨部门提权。

**Owner 为新员工写岗位工作说明（§5.3 的最小增量）。** 只能随上述新增执行人或新部门首位主管的原操作提交一段可选、非空且不超过 2048 UTF-8 字节的岗位说明；请勿在其中填写密钥、敏感业务记录或复制的私聊正文。这不是普通 Profile，也不是通用 Prompt 编辑。Office 在同一新增事务保存岗位说明、员工与原回执；管理界面只在该员工详情回读，目录、MyRole、Search、普通 Worker 读写和其他员工都不新增此字段。Host 在建立当前员工 Driver 前经受信 Office 服务按租户、空间和在职 Agent 身份读取，无法读取即不按缺省假装成功。首次及重开后只给目标本人一处 System 补充，既有通用职责和真实授权规则没变。历史未填员工原样不补写；这不自动履行任何业务操作；新入职之后如有变更，只能走下面单独的受信入口。

**Owner 可在新增时不安装个人 Memory。** 只适用于新增的执行人或新部门的首任主管；取消勾选「安装个人记忆」时，本次只分配 Office。默认仍安装各自私有 Memory，建司、已经入职或已绑定的员工均不改，不把不安装解释为撤销其他员工授予、删除旧数据或自动替换 App。原键重试保留原安装选择和身份，不补装、省掉原授权或复活已撤销授予。不开放任意 App 列表、自助安装或特权 App。

**Owner 更正部门或在职员工的显示名称。** 仅限已认证本机 Owner，经当前 Tenant 及现有资源 revision 校验。Office 的现行名称是目录、任务显示和会话人员展示的唯一来源；不改历史作者/绑定/任务/会话/记忆 ID、原建司或增员回执、Host 初始注册记录、授权或 System。姓名不参与准入、不得伪装为可信指令。实质变化按现有操作账本只写一次，Home 在本租户失效；MyRole 只对确实引用该名称的在职员工推进（部名影响部门成员，员工名影响本人和直接下属）。不发 Attention、不增 Worker Tool；同键原参回原 revision，未知/离任/跨租户或较新 revision 下的迟到新请求拒绝，无变化不推进。

**Owner 更改或清空独立的现行岗位说明。** 使用本机可信入口、当前员工 revision 与原操作键，最长 2048 UTF-8 字节；明确清空只移除补充说明，不影响产品内置通用角色行为。仅原员工和 Office 正常授权、旧实际工作与资源自然收敛后可执行。Host 只在原事务期间短暂拒绝该员工再开始新运行，Office 同事务验证无未释放启动记录，既不要求 Pause 或终止其他员工，也不会增任何权限、修改普通 Profile 或业务历史。当前值只由 Office 保存；下一次真实准备读该员工的当前值，原键回执不会撤销之后更改。

### 3.2 在职执行人员调部门（协作后再落地）

- 先用既有 Office 工作方式拟计划。Chief 以内部根任务指定原主管协调；直接相关的员工和拟接收主管各自通过合法私聊/指定消息得到通知和参与。需要等待时，由当前有权 reviewer 显式暂挂受影响的任务，不停 Agent、不自动改派或扩大资料读权。未被选择的工作，包括应结清的旧子任务，照常办理。
- 真实角色关系只由可信本机 Owner 明确提交。在同一公司把仍在职的 **Executor** 调至另一个已有在职主管的部门；使用当前员工资料 revision，还须引用 Chief 已实际验收的当前内部根任务及它的原主管有效当前提交。提交必须用已有类型链接明确指向该员工与该目标部门，而不是依据自由文本、建议或他人的聊天授权。
- 该 Agent 的运行和资源须已自然释放；提交事务期间只暂缓该 Agent 发起下一运行，不暂停协商或其他员工。Office 在同一提交事务复核员工/合法当前安装、两部门主管、准备和启动证明；任务、清理、工作稿或待交接的相关责任未结，或者已有独立的受信岗位说明不能跟随当前变更，均拒绝且明确原因。先由实际责任人协商处理，不自动转移、不丢弃。无关普通聊天、已有的已结历史或明确安装/成员授权不被重写。
- 只改该员工所属部门和当前组织版本；刷新其 MyRole 和实际受影响的部门目录。原 Employee、Agent、App grant、Memory、旧任务与历史不重新分配，不唤醒无关成员。原键同参返回原回执，不因后来开始新的工作而重复生效；改参冲突。

### 3.3 在职主管交接（同部门、两人明确置换）

**交的是岗位文档，不是人。** Chief 将公司内部根任务委托给现任主管，在当前要求里用唯一的员工引用指定本部门在职执行人。普通任务仍按 [A03](03-task.md) 对同租户员工可读，所以只放协商事项，不放交接正文。双方可经已有合法私聊商议；只在需要时由负责人暂挂受影响的任务。不得停止全员、转移旧责任、以聊天视为批准，或以交接二字解除审核和清理。

1. 原任在当前任务详情主动提交一份明确分享的岗位文档，仅写可交接事实，不附私聊、个人记忆或隐藏摘录。以现有不可变提交为版本锚点，普通成果只说明提交事实。正文单独存放，**不得**进入普通任务、材料搜索、工作台、通知、员工档案、常驻背景、隔离换模的单任务披露或普通换模输入。只有同一任务当前合法的原任、指定接任人及 Chief 可按需在任务详情阅读，Owner 另经下述入口核对。无关人不获通知或新增读权。
2. 接任者阅读后可先协商，在本人实际采用的任务详情认可**这一版**。是否记录、记住哪部分由本人通过原已安装的 [私有 Memory](04-memory.md) 决定，未装也能完成交接。认可本身不写入 Memory，不拷贝、扫描、重挂或清空双方的私有库。Chief 仍从当前任务审核；未认可不得验收该稿，可以退回。修订或换人后不得沿用旧认可。
3. 可信 Owner 在团队页核对原任、接任、部门、对应版本和完整正文后确认。双方角色、人员版本、绑定和任务均仍须有效。不能沿用独立岗位说明、未结分派、审批、清理、知识稿、待处理旧通知、未释放资源、未决副作用或受隔离模型时拒绝，不清空、不暗中重试。
4. Office 在同一事务将原任降为本部门执行人、指定接任人升为唯一主管，保留两人的 Employee、Agent、旧历史、原始安装与私人关系，更新实际受影响的 MyRole 和目录。已提交文档只能生效一次；原键同参只回原回执，不反向置换。没有离任、跨部门、改 Chief、补装或模型变更。
5. [H05](../host/05-security-permission.md) 收权：双方原 Session 和摘要留存归档，旧上下文不进新任职的请求；只从当前真实角色形成产品岗位指令和合法 Office 视图。Host 在下一次准入前须按 Office 生效凭据完成同一隔离，即使确认回执丢失或中途重启也不恢复旧上下文。核对失败即不运行。原任不再具有主管写权，继任者不继承原任私聊或个人记忆。

换任后，仍在原部门且 Office 身份与授权绑定未变的双方，可从现有任务搜索主动重开已生效版本；不是常驻注入，也不以本人安装 Memory 为前提。旧任务、岗位文档和个人记忆各有自己的读取边界。只有特定版本的专用提醒可以按已认可、明确退修／取消、被新版替换或当事人版本已失效等不可逆事实终止，暂缓或暂时不可读不算。终止不是阅读、验收或交付回执，不清除普通任务通知。

## 4. 各角色视角与操作

Root 介绍应用工作方式；MyRole 供应稳定背景；Home 按 Chief 部门/负责人、Router 团队 Profile 摘要、Executor 自己/主管提供 Ref。目录可按需 search/open_detail；OrganizationDetail 为 multiple key=kind+id，Employee 或 Department 模式。复用同一 View 实例，不要求打开主管 Profile 才能用已知 Ref 委托；从 Task 可反向打开员工资料。

Employee 模式有权时挂载 open_dm（无参），仅进入本人有权的 DM，下一 Turn 才能发送。Department 模式不提供 open_dm。详情完整可写时挂载通用 edit(old_text,new_text,operation_key)，目标从冻结 ViewContext resourceKind/resourceId/observedRevision 获取，不接收任意 ID/path；具体 Schema、唯一匹配、容量和可见性按 A00 §4.3–4.5。写成功后直接新 revision，相关 MyRole 同事务推进。无权打开/预览不给私聊读权，不自动发送、指派或授权。

## 5. MyRole Versioned Static View（P01）

每个 Office 安装按 P01 以单个聚合逻辑 key=my_role 供给低频业务背景：本人 name/role/Profile、Tenant Overview、所属 Department Overview（Chief 无部门）和直属主管必要名称/身份。普通只读 role=user 数据，不作为 system 授权、Ref、Tool 或可关闭动态 View；不重复全目录、Task 或消息，不强制 Host System Prompt 复制角色职责。

Root legacy staticText 与 MyRole P01 sidecar 分开。按 P01 持久每安装代际完整集合 snapshotRevision R 与每条 v；业务变化导致静态规范正文/集合变化时同一可靠事务推进受影响安装的 R，条目进入/修改取 R，未变条目保留 v；删除从完整集合移除。共同 Company/Department Overview 或主管变化影响多个员工，不能只增本对象 revision 或使用内存计数/时间戳。冷恢复生成最新合法完整 sidecar；未变化不推进，重建只输出当前合法版本；静态无 Ref/Tool，普通变化不触发认知。P01 冻结版的 D01/D02 条件全部继承，当前 SDK staticText 不是 Versioned Static 的实现。

动态探针不等于 P01 通过；正式 C0 MyRole 需真实 P01 及 D01/D02 联验。静态副本不可当当前权限，失权、净化、重建按冻结 P01/H03/H05。

## 6. 安全与恢复

可信主体、Tenant、installation/incarnation、业务 credential、登记、实际 ACL 与 revision 按 A00 §3/5。Binding 不等于 Host 管理 proof；Markdown 不授角色。具体存储键、签发、共享 Host 安全隔离在 D02，当前不宣称已实现。P01 版本受影响范围须覆盖共享 Overview/主管变动导致的全部合法安装，不使用内存时间戳计数。

## 7. 最小验收（设计，未运行）

| ID | 验收 |
| --- | --- |
| ORG-01 | 预置 C/R/E 和一个部门；三个 Desktop 从各自视角读取同一组织事实与当前 Profile，冷重开不重复创建员工。 |
| ORG-02 | 自由修改 Department Overview / Employee Profile，不新增业务字段、不改变角色及权限；Agent 能据此选择合适部门或员工。 |
| ORG-03 | 从主管 Profile 进入获准会话，从 Task 进入获准员工资料；无需切换 App 或重复找人，未授权会话仍不可见。Home.open_detail → OrganizationDetail.open_dm → 下一 Turn Conversation.send_message；Task 内的员工 Ref 可直接 open_detail。 |
| ORG-04 | 重复/并发绑定、无效主管、第二个 Chief、旧角色或跨租户身份不能产生非法组织或授权操作。正常冷恢复保留身份；离任不抹除历史。 |
| ORG-05 | 普通员工问题优先由主管解决，重大公司级且确需 Chief 行动时保留直接升级能力；不自动改变 Task 责任。 |
| ORG-06 | 人类可信入口完成创建及授权，不借业务批准执行 Agent 自主创建；未知结果先核实。 |
| ORG-07 | 单人可信入口无需 Membership；目标 Tenant 路由明确，Agent 伪造其他 Tenant 身份或访问无权对象均被拒绝。 |
| ORG-08 | 按 P01 测角色静态供给：修改 Profile、Overview、部门/主管关系，覆盖受影响安装版本；冷重开/安全重建取得最新合法正文，旧授权不复活，普通修改不自动唤醒；Static 无 Tool/Ref。动态探针不代替本项。 |
