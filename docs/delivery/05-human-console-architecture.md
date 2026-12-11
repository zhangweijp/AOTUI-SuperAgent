# D05 · Human Console 产品体验与前端架构设计（草案）

- **日期**：2026-12-10
- **状态**：v0.4 · Owner 定向对齐稿（本地 Desktop App；Stage 1–3 骨架通过，可继续 Stage 4–5；真实接口随后端实施接线）。
- **关联交付件**：完整用户旅途与全链路低保真原型见 [D06 · Human Console 完整用户旅途与低保真原型规格](06-human-console-journeys-and-wireframes.md)
- **维护协作**：Human Experience & Frontend Lead × Application Architect × Project Owner
- **边界声明**：本文件记录 Human Console 的产品设计原则、用户旅途、信息架构及契约提案。**不直接修改**已冻结的 `H01–H06`、`P01`、`A00–A06` 与 `Decision Log`，也不提前扩大 C0 实施范围；涉及后端或已冻结契约的变更均以 `GAP-H01–H09` 提案登记，待联合评审与 Owner 正式批准。

---

## 1. 最高产品设计原则（已确立）

### 1.1 双视角透明性原则

数字公司的透明性必须区分 **Agent 视角** 与 **Human Owner 视角** 两套完全独立的权限关系：

> **核心原则**：Agent 拥有独立的工作空间、记忆、认知上下文和受限权限。Human Owner 对其拥有的数字公司（授权 Tenant）具有完整的业务、认知记录、工作空间、运行过程和资源授权的观察与管理能力。**Agent 之间的隔离不构成对 Human Owner 的保密边界。** 同时，**可见性（Observation）、修改权（Mutation）、运行控制权（Operational Control）仍然分别设计，互不混淆。**

- **私有是相对于其他 Agent 而言，而不是相对于公司的 Human Owner 而言。**
- **Tenant（公司）之间仍然严格隔离**，任何 Human 观察或审计接口均不可跨 Tenant 查询。
- **不把 Human 加为 Agent 会话成员**：独立观察入口；Owner 可主动将所见内容分享给 Chief，Chief 不因此取得原对象的持续读取权。仅观察不自动发送或触发 Attention。

### 1.2 全维度透明性矩阵（Agent 之间 vs Human Owner）

| 信息维度 | Agent 之间 | Human Owner（同授权 Tenant） | 关键安全与行为边界 |
| --- | --- | --- | --- |
| 组织架构、部门 Overview、员工 Profile | 透明 | 完全可见 | V1 前端只读浏览；Tenant Overview V1 只读 |
| Task、委托、成果、验收与取消记录 | 高度透明（AD-021） | 完全可见 | 写操作按责任与受限业务兜底分离 |
| DM、Private Channel | 成员 ACL 隔离（AD-007） | 完全可见（只读审计；可主动分享） | 不改 lastReadSeq、不在原私聊发言；仅观察不自动回流 Agent Context |
| 个人 Memory（A04） | 按 Agent 绝对隔离 | 可查看 | 只读检查；不与公共 Knowledge 混淆 |
| AOTUI Desktop（工作空间） | 各自独立 | 可观察（实时与回放） | 被动观察不得唤醒休眠 Agent 或改变其工作态 |
| Session / Context（H03） | 各自独立 | 可查看 | 按真实留存记录查看，不篡改上下文 |
| Tool 调用及执行结果（H04） | 按权限隔离 | 可追溯 | 结合 H04 Execution Journal 真实事实 |
| 模型请求与响应 | 各自独立 | 可查看实际记录 | 仅展示 Provider 真实返回，严禁由其他 LLM 补全虚构推理 |
| 凭证与授权（H05） | 最小必要权限 | Owner 直接管理、查看可取回原值 | 不自动进入 Agent 桌面、普通日志或模型上下文；不新增人类查看授权体系 |

---

## 2. 系统边界：Human Console 与 Agent Desktop 双消费者架构

Human Console 是人类管理和观察数字公司的**本地 Desktop App**，不是另一个 AOTUI App，也不把人类包装成 Agent。单人 Owner，无登录认证或人类角色系统。

```text
Human Console (本地 Desktop UI · 单人 Owner)
        ↓
Human Local API (可信本地应用入口 · 当前 Tenant · 领域操作)
        ↓
   ├── Office Domain Services (Organization · Chat · Task · Knowledge · Calendar)
   ├── Host Management (Lifecycle / Installation / Watchdog / Credentials)
   └── Memory Inspection (后续 · 独立 Memory 服务)
```

### 架构关键边界
1. **双消费者共享领域事实**：Human Console 通过本地入口消费各自领域服务与 Host；Agent Desktop 仅走自己的普通 App 权限。Office 和 Host 是并列权威，不将 Agent Markdown View 机械翻译为 GUI。
2. **不借 Agent Tool 实现人类操作**：Human Trusted API 直接与受权领域服务或 Host 公共管理边界协作，不模拟 Agent 调用业务 Tool。
3. **三权严格分离**：
   - 只读观察不会自动修改领域状态或触发 Agent 执行；Owner 可以主动分享所见内容、显式管理公司，不新增人类权限角色。
   - Office 业务兜底与 Host 运行控制分别调用其原有领域入口；三类操作语义分开，不等于为单一 Owner 创建三套授权体系。
4. **前端只做 API Consumer**：后端负责实际 Tenant 路由、Agent ACL、状态、事务和实时数据正确性。前端负责公司切换、清空旧页面状态、显示回执和调用接口。不直连业务库/Host SQLite。Human Trusted API 是本地应用调用边界，不是公网管理 API；具体 Desktop 技术栈与 IPC/HTTP 方式随后端接线决定。

---

## 3. 核心差异化产品能力设计

### 3.1 Agent Desktop Inspector（打破黑盒的核心差异化能力）
点击任意员工进入 **Agent 个人主页（Employee Inspector）** 后，人类可观察该数字员工的真实工作空间与运行过程：
- **核心观察维度**：
  1. 当前 AOTUI Desktop 中已打开的 App（如 `Office`、`Memory`、`IDE`）及当前打开的 View；
  2. Agent 实际观察到的信息（当时采用的 Frame）与当前可用 Tool；
  3. 历史 Tool Call、参数、执行结果与错误；
  4. Agent 如何搜索、召回、写入、常驻（Resident）和管理自己的个人 Memory；
  5. 每轮模型请求、响应以及上下文（Context）变化；
  6. Attention、休眠、唤醒、恢复的真实过程（后续可演进为工作过程回放）。
- **核心技术约束**：
  - 必须严格区分 **实时 Desktop 状态**、**Agent 当时实际采用的 Frame** 与 **历史记录**；
  - **被动观察零副作用**：人类打开或浏览 Desktop Inspector 本身，**绝不唤醒休眠中的 Agent，也不改变其工作状态或消耗其认知配额**。

### 3.2 推理过程与原始日志的三层渐进式披露
为兼顾 CEO 日常快进快出与深度排障/开发者检查，Trace 视图固定采用三层渐进式披露：
- **Level 1 · 工作动态（默认视角）**：当前在做什么、正在处理什么任务、执行到哪一步。
- **Level 2 · 执行轨迹（按需展开）**：`Observe → Model Request → Tool Call → Tool Result → Final → Attention → Recovery` 结构化时间线。
- **Level 3 · Raw Trace（深入检查入口）**：实际模型输入、Provider 返回内容、Provider 实际返回的 `reasoning` / `reasoning summary` 等字段、协议事件与原始执行记录。
- **真实性红线**：仅展示真实可获得、合法保留的记录；Provider 未返回的内部推理无法取得，**绝不让另一个 LLM 凭空补全或生成看似完整的推理过程**。

### 3.3 凭证管理（Credential Management）
模型 API Key、GitHub Token、邮箱授权、第三方服务账号属于人类配置给数字公司的资产：
- **Human Console 治理能力**：查看凭证范围、使用对象、配置状态和系统可取回的原值，替换或撤销。Owner 可以直接查看，不需要独立 reveal 权限、二次认证或专门的人类查看传输机制。不可逆或外部服务不提供的原值注明不可取回。
- 凭证是 Owner 的本地资产，不自动送入 Agent Desktop、普通执行日志或模型上下文。

### 3.4 会话合集（Conversations）观察规则
- **合集结构**：C0 纳入全公司 Agent 间 DM（只读审计）；E1 扩展纳入 Public / Private Channel 与 Thread。
- **活跃度实时排序 + 默认静默**：按最新活跃度实时排序更新，**默认不向人类推送通知或打扰红点**；人类可主动 **关注 / Pin** 置顶特定会话。
- **Thread 显式订阅策略（E1）**：Thread 默认不出现在合集列表中，仅当人类主动订阅该 Thread 后，才按活跃度排序展示。
- **普通 UI 偏好**：Pin/关注/Thread 订阅按当前 Tenant 保存在本地界面设置即可，不新增领域服务或表，不修改 Agent ReadState、Subscription 或触发 Attention。

---

## 4. 人类核心用户旅途（Stage 1 修订定稿 · U1–U5）

| 旅途 ID | 名称 | 核心目标与关键范围 / 修订要点 | 阶段 |
| --- | --- | --- | --- |
| **U1** | 建立与切换数字公司 | 多 Tenant 切换；创建与可信初始化由后端负责幂等、绑定和失败核查，前端展示实际进度；Tenant Overview 创建后 V1 只读。 | C0 |
| **U2** | 与 Chief 对话下达目标与查收交付 | 产品核心常驻交互（类 Dots 体验 + 透明任务锚点卡片 + 正式交付卡片）；**严格依据 A02 `HumanDeliveryReceipt` 真实送达态（`pending / delivered / unknown`）展示，不虚构“人工确认查收”字段**；对话同意不自动建任务或改授权。 | C0 |
| **U3** | 公司现状全景（Company Overview） | 首页默认落点，先回答 4 个 CEO 问题（有无待拍板 / 运转正常否 / 核心目标推进否 / 有无新交付），按 `Needs You → Active Pulse → Active Tasks → Upcoming → Recent Deliveries` 排序，避免沦为 BI 仪表盘。 | C0 主体 + E1 扩展 |
| **U4** | 打破黑盒的全栈透明下钻 | **两层下钻**：① 组织与员工（完整三层架构，首版只读不做编辑；点员工进入 **Agent 个人主页 / Employee Inspector**）；② 业务与运行透明（Task 两级证据链、全员 Agent DM 只读审计；后续在同一主页平滑接入 **Desktop / Memory / Trace / Calendar**）。 | C0 核心 + C1/E1/后续演进 |
| **U5** | 精准异常介入与可信治理 | Task 抽屉展示业务清理状态、原因与后端允许的兜底动作；Host 治理独立入口，按实际支持能力展示启停/安装/授权、资源阻塞及 Watchdog。凭证管理后续。 | C0 |

---

## 5. 最小信息架构（Stage 2 · 统筹完整蓝图，策略 A 干净落地）

**已选定落地策略：策略 A（骨架预留，C0 干净落地）**——在信息架构上一次性规划好 C0 + C1 + E1 + Desktop/Trace/Credential 的扩展位，确保后期能力接入无需重构前端；但 **C0 第一版前端只渲染 C0 已有真实数据的入口与页签**，绝不渲染空壳或置灰占位菜单。

### 5.1 全局空间骨架（飞书式左侧导航 + Chief 主入口与跨 Tab 浮窗互斥机制）

采用 **飞书（Feishu / Lark）风格极窄左侧主导航栏（68px）+ 全宽主工作区 + Chief 主入口/浮窗智能切换**，释放主工作区完整视野，同时保持与 Chief 的零阻力沟通：

```text
┌───────┬──────────────────────────────────────────────────────────────────────┐
│ [公司] │  主工作区（全宽，随左侧主导航切换）                                    │
│ ───── │  · Chief（主入口）：全宽类 Dots 对话（左）+ 关联目标与交付侧栏（右）    │
│ Chief │      → 处于 Chief 主 Tab 时，悬浮球与浮窗自动隐藏（避免重复入口）      │
│ 全景   │  · Overview（全景）：Needs You / Active Pulse / Active Tasks / 临近   │
│ 消息   │  · Conversations（消息）：飞书双栏只读审计（左活跃列表 + 右只读窗口） │
│ 任务   │  · Tasks（任务）：两级父子任务树 + 上下文证据链与业务兜底抽屉          │
│ 组织   │  · Organization（组织）：完整三层架构 → Agent 个人主页 Inspector      │
│ 知识*  │  · Knowledge*（知识 · E1 只读）：全公司/全部门已发布知识与待审稿查阅  │
│ ───── │  ┌─ 仅在「非 Chief 主 Tab」显示 ─────────────────────────┐            │
│ 治理   │  │ · Chief 悬浮 Icon（App 内任意拖拽，点击呼出浮窗）      │            │
│       │  │ · Chief 对话浮窗（可拖拽、可 Pin 固定、可放大、可最小化）│            │
│       │  │ · 支持在消息/任务/组织/知识中一键「引用给 Chief」唤起   │            │
│       │  └──────────────────────────────────────────────────────┘            │
└───────┴──────────────────────────────────────────────────────────────────────┘
  * 注：知识（Knowledge）属于 E1 扩展能力（A05）；遵循策略 A，信息架构与低保真原型（W8）
    已完整定型，C0 首版前端默认不渲染空壳菜单，待 E1 后端就绪后直接点亮。
```

#### Chief 主入口与浮窗的状态联动规则（已确认）
1. **互斥显隐**：当用户点击左侧栏 **Chief 主入口** 进入全宽 Chief 视图时，悬浮 Icon 与 Chief 浮窗**立即消失**；切换到任意非 Chief 主 Tab（全景 / 消息 / 任务 / 组织 / 治理）时，恢复展示悬浮 Icon 或用户上次保持的浮窗状态。
2. **浮窗自由态**：在非 Chief Tab 下，浮窗支持 **自由拖拽移动**、**Pin 住常驻**（未 Pin 时点击主工作区外部自动收起为悬浮 Icon）、**一键跳转至 Chief 主入口全屏视图**、以及 **最小化为 App 内可任意拖动的悬浮 Icon**。
3. **跨视图上下文引用**：点击「引用给 Chief ↗」弹出浮窗并带入 Owner 选中的内容作为可预览草稿；明确发送时可以分享其所见信息，不因 Chief 非原会话成员而禁止分享。分享不是授予原对象读取权，普通链接按 Agent 原权限解析。仅浏览/取消草稿无消息和 Attention。主入口与浮窗共享同一对话源。

### 5.2 核心子视图的零重构扩展骨架

1. **Agent 个人主页（Employee Inspector，位于 `Organization → 点击任意员工`）**
   - 顶部固定身份头：姓名、角色、部门/汇报关系、Host 实际主态及 Resident 子态；控制原因和离线未知独立显示；一键向 Chief 提及。
   - 完整 6+1 页签骨架（按能力交付分期点亮，架构一次定型）：
     - **`Profile`** `[C0]`：Markdown 职责档案（首版只读）、组织关系与当前运行概览。
     - **`Tasks`** `[C0]`：该员工负责（assignee）与验收（reviewer）的全部正式任务及截止节点 `dueAt`。
     - **`Chat`** `[C0]`：该员工最近活跃会话（只读审计列表，按活跃度排序；E1 扩展纳入 Channel/Thread）。
     - **`Calendar`** `[E1]`：员工身上挂的个人 Calendar 安排与 `dueAt` 合并视图（C0 暂并入 `Profile/Tasks` 的临近节点区）。
     - **`Desktop`** `[后续 · GAP-H04]`：左侧打开的 App 列表（`Office / Memory / IDE` 等）+ 右侧当前打开 View / 当时采用 Frame / 可用 Tool + 底部 Recent Activity（被动观察，绝不唤醒休眠 Agent）。
     - **`Memory`** `[C1/后续 · GAP-H03]`：只读检查该员工私有 Stored / Recall / Resident（P01）记忆及写入/召回记录。
     - **`Trace`** `[后续 · GAP-H05]`：三层渐进式披露（Level 1 工作动态 / Level 2 执行轨迹 / Level 3 Raw Trace），与 Desktop 支持联动回放。

2. **左侧导航底部入口：`Governance`（Host 独立治理空间 · 独立于业务审计权）**
   - **Host 与授权 [C0]**：手动增员/启停/退役、App 安装、实际运行状态与资源未释放阻塞；自治配置按已启用能力展示，未实现的自主动作不开放。
   - **`Watchdog 报告`** `[C0]`：H06 W01 只读 ToolCall 异常报告、脱敏样本与 `coverage gap` 说明（无自动干预）。
   - **Credentials [后续 · GAP-H06]**：本地凭证列表、使用范围、状态、轮换/撤销与直接查看可取回原值。

---

### 5.3 真实状态表达（C0）

Host 真实状态：Dormant（无执行包）、Activating、Resident（WaitingPermit / Running / HotIdle）、Closing、ResourceBlocked；独立展示控制原因、离任与离线/未知。Running 不等于正在执行某项 assigned Task，展示关联负责/待验收任务。Task 使用实际状态、子任务计数与 cleanupStatus，不造 in_progress 或精确进度百分比。消息保存、Host ACK、交接、业务完成、最终交付分别显示；无 HumanDeliveryReceipt 是待交付，不能伪造 pending 或已阅。Overview 缺源显示不可用/未知，不以 0 或健康态代替；Needs You 只呈现实际可查请求与阻塞，新交付不是未读计数。前端只呈现后端事实，不实现可靠性算法。

## 6. 交付分期边界（严格控制 C0 范围）

| 能力 | C0（首版必保） | C1 / E1 / 后续演进 |
| --- | :---: | --- |
| 多 Tenant 切换 + 公司创建与可信初始化（Tenant Overview 只读） | 是 | 后续评估 Tenant Overview 编辑 |
| Company Overview（Needs You / Active Pulse / Active Tasks / Upcoming `dueAt` / Recent Deliveries） | 是 | E1 在 Upcoming 融合全员 Calendar |
| Chief 主入口与跨 Tab 浮窗系统（全宽 Chief 对话 + 非 Chief Tab 悬浮 Icon/可拖拽可 Pin 浮窗 + 任务锚点与真实 `HumanDeliveryReceipt` 交付卡片） | 是 | — |
| Organization 完整三层架构 + Agent 个人主页（Profile / Tasks / 最近活跃会话，首版只读） | 是 | 后续开放组织/Profile 编辑；E1 接入 Calendar |
| Task 两级完整证据链 + C0 `cancel_task` 清理兜底（`cleanup-only` / `unknown` 人工核查） | 是 | — |
| 全员 Agent DM 只读审计 + Conversations 静默活跃排序与 Pin | 是 | E1 接入 Public/Private Channel 与按订阅展示的 Thread |
| Governance：Host 授权与启停管理（H05）+ Watchdog 只读报告（H06） | 是 | — |
| Knowledge 公司/部门知识库 | — | E1 |
| 全员 Calendar / 员工个人日程审计 | — | E1 |
| Agent 私有 Memory 只读查看（Memory Inspector） | — | C1 / 后续（仍对其他 Agent 绝对隔离） |
| Agent Desktop 实时观察与历史回放（Desktop Inspector） | — | 后续（GAP-H04） |
| Session / Context / 三层 Execution Trace（含真实 Raw Trace） | — | 后续（GAP-H05） |
| Human 凭证管理与原值查看（Credential Management） | — | 后续（GAP-H06） |

---

## 7. 契约变更与后端接口缺口提案（GAP-H01 – GAP-H09）

以下提案按 Owner 最新裁定分期；不改变 Agent 侧原有 ACL。正式领域增量、初始化和本地 API 实现由后端负责，不作为前端设计门禁。

| 编号 | 提案名称 | 归属 | 目标阶段 | 最小能力与核心不变量 |
| --- | --- | --- | --- | --- |
| **GAP-H01** | Human 全量会话只读审计 | Application（A00 / A02 + AD-007 增补） | **C0 必选**（DM）；E1 扩展 Channel/Thread | 独立观察入口，不加 Member、不改 lastReadSeq、不在原私聊发言、不跨 Tenant；仅观察不自动回流；Owner 可主动引用其所见信息给 Chief，不授原对象读权。 |
| **GAP-H02** | Human 全员 Calendar 审计 | Application（A06） | E1 | 面向 Human Trusted Ingress 提供同 Tenant 全员 Reminder 只读聚合与按员工查询；禁代为 `resolve_reminder`，撤权来源保持同态脱敏。 |
| **GAP-H03** | Human 查看员工私有 Memory | Application（A04） | C1 / 后续 | 仅面向 Human Owner 提供指定员工 Stored / Recall / Resident 的只读检查接口；对所有其他 Agent（含 Chief）保持绝对隔离。 |
| **GAP-H04** | Agent Desktop 实时观察与历史回放 | Host / Runtime | 后续 | 暴露只读 Desktop 观察流与快照查询（已开 App、View、当时采用 Frame、可用 Tool）；严格区分实时态/当时 Frame/历史回放；**观察绝不唤醒休眠 Agent 或改变状态**。 |
| **GAP-H05** | Session、Context、Execution Trace 检查 | Host（H03 / H04） | 后续 | 支撑三层披露（工作动态 / 执行轨迹 / Raw Trace）；仅返回真实留存的输入、Provider 响应与实际 `reasoning` 字段，严禁补全伪造。 |
| **GAP-H06** | Human 凭证管理与原值查看 | Host（H05） | 后续 | Owner 直接查看可取回原值、替换、撤销；不增加独立人类授权或二次认证，不自动进入 Agent/日志/上下文。 |
| **GAP-H07** | Human Console 本地视图偏好 | Frontend | **C0**（Pin）；E1（Thread 关注） | 按 Tenant 保存本地偏好，不修改 Agent Subscription 或 ReadState。 |
| **GAP-H08** | C0 公司创建与常规聚合读接口 | 后端 Application（A01–A03）+ Host | **C0 必选** | 后端负责创建幂等、绑定、失败核查、Tenant 路由及实时数据；前端只显示实际状态并消费接口。 |
| **GAP-H09** | Human 全量 Knowledge 只读查看 | Application（A05） | E1 | 面向 Human Owner 只读查看同 Tenant 内全部公司级（`company`）与部门级（`department`）已发布知识、历史版本及当前待审/修订工作稿（含审核评语与来源 Task 引用）；不修改 Agent 侧 A05 受众与审核权限，不混入个人 Memory。 |

---

## 8. 设计阶段进度与待决策项（防丢失锚点）

### 8.1 已完成与已确认结论
- **Stage 0（Onboarding）**：已完成，对齐 `H01–H06`、`P01`、`A00–A06` 与 `D01–D03` 冻结边界。
- **Stage 1（Human User Journeys）**：已定稿 U1–U5（含双视角透明原则、Tenant Overview V1 只读、`HumanDeliveryReceipt` 真实送达态、组织首版只读、Agent 个人主页与 Conversations 静默活跃规则）。
- **Stage 2 & Stage 3（IA & 交互原型验证 · 已确认方向）**：
  - **否决方案**：此前讨论的“右侧常驻 35% Chief 栏挤压主工作区”方案与“列表↔阅读器单栏来回切换”方案均已放弃。
  - **选定方案（飞书式全宽布局 + Chief 主入口/浮窗互斥机制）**：
    1. 左侧 68px 飞书风格极窄主导航栏，包含顶部公司切换器 + `Chief` 主入口 + `全景（Overview）`、`消息（Conversations）`、`任务（Tasks）`、`组织（Organization）` + 底部 `治理（Governance）`。
    2. `消息（Conversations）` 采用飞书双栏布局（左活跃列表 + 右只读审计阅读器），全宽展开，按活跃度静默实时排序、支持 Pin/关注，E1 Thread 默认隐藏直至用户订阅。
    3. **Chief 互斥显隐规则**：点击左侧 `Chief` 主入口进入全宽对话时，悬浮 Icon 与 Chief 浮窗**立即消失**；切换至任意非 `Chief` 主 Tab 时才展示悬浮 Icon / 浮窗。
    4. **浮窗自由态**：在非 Chief Tab 下，点击悬浮 Icon 浮出 Chief 对话窗，支持自由拖拽、Pin 住固定、一键放大跳转至 Chief 主入口、最小化为 App 内可任意拖动的悬浮 Icon，并与左侧视图共享同一对话源、支持一键带上下文引用。
  - **零重构扩展预留（策略 A）**：C0 干净落地，不渲染空壳菜单；`Employee Inspector`（`Desktop / Memory / Trace / Calendar`）、`Knowledge`、`Credentials` 扩展位已一次定型。

### 8.2 Stage 4–5 交接
- 当前 HTML 原型仅用于验证布局骨架与核心交互流程，**视觉表现尚未定稿（当前原型偏糙，不作为视觉基准）**。
- 按 Owner 定向对齐继续视觉设计及前端架构；使用真实状态语义和明确标注的 fixture。后端未实现能力不伪装接线完成；UI 库与 Desktop 框架由前端负责人提出。

### 8.3 Owner 对齐与仓库归属
1. 本地单人 Desktop App，无人类登录、角色权限或凭证二次查看机制；Owner 主动分享所见信息合法。
2. 公司创建、Tenant 路由、实时流、取消清理规则归后端；前端显示状态、收集输入、消费回执。
3. Desktop/Memory/Trace/Credentials 完整能力后续待办，不作为当前前端门禁。
4. 前端文档、原型、开发和测试统一归 AOTUI-SuperAgent；详见 [Owner 定向裁定](human-console-owner-alignment.md)。
5. 当前产品仓 D05/D06 是后续维护入口，平台仓旧稿仅作历史输入。原冻结 H/P/A、Decision Log 未改。
