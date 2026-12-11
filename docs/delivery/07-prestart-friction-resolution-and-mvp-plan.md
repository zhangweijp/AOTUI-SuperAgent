# D07 · 开工前三大集成摩擦收口与 C0 MVP 实施并轨对齐书

- **日期**：2026-12-10
- **当前阶段**　Owner 于 2026-12-10 指定 Astra 负责最终 Electron 桌面产品、平台难点、代码审查和验收，Sol 负责 Apps，Neon 负责前端。三人的分工、交付物与验收方案经 Owner 在项目线程确认后，已于当天进入开发。真实模型测试仅使用在 OpenRouter 明确标识且价格经核验为零的模型。开工前的接口与实测记录见下文。
- **权威基准**：[Index](../index.md)、[D01 集成验收](01-integration-acceptance.md)、[D02 实施总计划](02-implementation-plan.md)、[D03 Case 索引](03-acceptance-catalog.md)、[D04 平台发布与分仓](04-platform-release-and-repository-split.md)、[D05 Human Console 架构](05-human-console-architecture.md)、[D06 Human Console 旅程与线框](06-human-console-journeys-and-wireframes.md)。

---

## 1. 三大集成摩擦收口总览与权威契约索引

针对开工前识别的三处跨仓、跨层与产品闭环摩擦，团队已完成全部公开接口签名、进程/ABI 边界、状态转移表与 DTO 契约收口，并落盘为三份可直接用于编译校验与联调测试的实施契约：

| 摩擦编号 | 原有风险 | 收口方案与硬约束 | 权威契约文档 |
| --- | --- | --- | --- |
| **摩擦一：双仓五包演进与平台元数据漂移** | 1. 平台五包需按 `core → sdk/runtime → agent-driver → agent-driver-adapter` 顺序扩展 `X02–X06`，若边猜接口边发 npm RC 极易反复返工；<br>2. 平台仓 `HEAD=1532a5e7` 缺少已发布 initial RC（`ec3f89b4`）的 13 处包元数据/许可证/说明文件。 | 1. **五包 Registry 校验通过**：5 个 initial RC tarball 的 SHA-512 与产品仓 `pnpm-lock.yaml` 及 `node_modules/@aotui/*` 逐字节一致；精确列出正式开工 **Step 0 必先归位的 13 个元数据/LICENSE/README 文件**；<br>2. **一次锁死 `X02–X06` 公开 TS 签名**：明确 `ManagedWorkLoop` / `RunPermit` / `C–H` hooks、`armDispatch` 结构化预拒绝（不抛入 `Core` `unknown`）、`CloseOptions.terminateOnly` + `onAppResourcesReleased`、`SourceSidecar` + `H03 R3` 空首帧不覆盖、`P01` v9 `versioned-static-view` sidecar、`MatchingCapture`；<br>3. **先本地 Tarball 联验、再集中发一次 RC**：所有平台改动必须先通过 `scripts/release-local.mjs` + 临时隔离消费者目录 `tsc --noEmit` 冒烟门禁，验证无误后再申请发 RC。 | [contracts/x02-x06-platform-contracts.md](contracts/x02-x06-platform-contracts.md) |
| **摩擦二：Host ↔ Office 单向冷释放桥接与多库 SQLite 锁纪律** | 1. `H02/A00` 禁止 Host 查 `office.sqlite`，`OFF-R3.1-01` 又禁止假 timer 把热实例标冷，处理不当易造成 `pending_drain` 永久卡死或双活；<br>2. 同进程三套 SQLite（`owner.lock.sqlite`、`host.sqlite`、`office.sqlite`）及多 Worker 并发写易踩 `SQLITE_BUSY`；<br>3. Electron 与 Node 24 双原生编译 `better-sqlite3` 极易触发 ABI 冲突。 | 1. **物理双进程零 ABI 冲突拓扑**：可信父启动器拉起独立 **Node 24 LTS 守护进程**（承载 `SuperAgentHost` + `OfficeService` + `127.0.0.1` `LocalHumanApiServer`）；Electron 仅作纯 HTTP/SSE 客户端，**严禁直接或传递依赖 `better-sqlite3` 与 `@aotui/*` 运行时包**；<br>2. **单向回调 + 双路自动自愈状态表（`X07`）**：仅由 Host 组合根注入 `onAppResourcesReleased -> onAppInstanceReleased(proof)` 单向通知；失租但仍活的实例须获得新 `registrationId`，重读一致快照、发布完整帧并获 ACK，才能恢复 `current`。真实释放证明只推进其覆盖的原登记；两类证据都缺失时保留 `unverified`。迟到的旧证明不能覆盖新实例；<br>3. **三库锁参数经本机 Node 24 实测验证**（见 §2）。 | [contracts/x01-x07-x08-host-office-contracts.md](contracts/x01-x07-x08-host-office-contracts.md) |
| **摩擦三：`D02` 后端计划与 `D05/D06` 人类控制台脱节** | `D02` 仅排到 `IM00–IM07` 后台运行时验收，未将 `First-Run Model Profile`、`Local Human API` 与 `Human Console` 纳入主干，易做出“只有后台测试能跑、真人打不开用不起来”的半成品。 | 1. **服务端与前端 21 条 `/api/v1` HTTP/SSE 路由 100% 锁死**：统一覆盖首启 `bootstrap-status` / `model-profiles`、幂等建司 `POST /api/v1/companies` + 只读轮询 `GET /api/v1/companies/provisioning/:operationKey`、Chief DM 与两阶段 `quotedContext` 显式引用、只读观察/治理信号/取消与重派、唯一 `HumanDeliveryReceipt` 及 `A03 §4` 清理动作；<br>2. **7 类租户级 SSE 失效通知 + `switchTenant` 5 步原子 `AbortController` 切租户**；<br>3. **冻结枚举 100% 对齐**：8 种 Host 状态组合、12 种 `blockingReason`、7 种 `deliveryStage`、`EmployeeRole`（`chief \| department_router \| executor`）及 `H06` Watchdog 枚举前后端逐字一致；<br>4. **正式补齐 `IM10` 与 `G5-Human` 真人闭环验收门**（见 §3）。 | [contracts/human-console-api-and-boundary.md](contracts/human-console-api-and-boundary.md) |

---

## 2. 本机 Node 24 原生 SQLite 双锁与多 Worker WAL 并发实测基线

开工前已在隔离临时目录（`/tmp`，测试后已完整清理，仓库零残留）直接调用产品仓已安装的 `better-sqlite3` 完成真机进程与多线程并发实测：

- **实测环境**：`darwin arm64` · `Node v24.15.0`（`NODE_MODULE_VERSION = 137`）· `better-sqlite3@13.2.0`（内置 `SQLite 3.54.1`）。
- **实测结论 1（跨进程双锁互斥，`X01`）**：
  - `owner.lock.sqlite`（`journal_mode = DELETE`, `timeout = 0`, 持有未提交 `BEGIN IMMEDIATE` 事务）在进程存活期间立即以 `SQLITE_BUSY` 拒绝第二 OS 进程的抢锁事务；
  - `host.sqlite` 在首次进入 `WAL` 并执行首个写事务前设置 `PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 0;`，第二 OS 进程即便执行普通 `SELECT` 也会立即被 `SQLITE_BUSY` 拒绝，完全满足 `H01/H02` 单进程独占主库要求。
- **实测结论 2（同进程 3 Worker + 主线程共享 `office.sqlite` WAL 并发，`X08`）**：
  - 同一 Node 24 进程内同时启动 3 个 `node:worker_threads`（模拟 `chief`、`department_router`、`executor`）与主线程（模拟 `LocalHumanApiServer` 只读查询），打开同一 `office.sqlite`（`journal_mode = WAL`, `locking_mode = NORMAL`, `busy_timeout = 5000`, 写端使用 `db.transaction(...).immediate()` 原子写入 `task + operation_receipt + outbox_event` 三表）：
  - **并发压测结果**：`3 × 40 = 120` 笔跨线程原子写事务 + `30` 次主线程并发只读查询全部一次通过，**锁冲突错误数 = `0`**，落盘行数 `120 / 120 / 120` 完整一致。
  - **工程决策**：正式实现中 `OfficeService` 既可安全承载同进程多连接 `WAL + BEGIN IMMEDIATE`（`busy_timeout = 5000`），也可在 Host 进程内收敛为专用 DB 执行器；Electron 进程完全剥离原生 SQLite 后，全栈仅维持 **Node 24 (ABI 137) 单一原生编译目标**。

---

## 3. 并轨后的 C0 MVP 实施批次与统一交付门（`D02` + `IM10`）

为确保交付的是**真人开箱可用**的数字公司 MVP（而非仅跑通后台测试脚本），正式开工后在 `D02` 主干中正式纳入 **`IM10`（首启配置 + Local Human API + Human Console C0）**，形成如下并轨批次与质量门：

```mermaid
flowchart TD
  S0["现有仓库、Node 和已发布版本基线（IM00）"] --> IM01["IM01: Host 存储/双锁/A-J 事务与恢复 (Astra)"]
  S0 --> IM02_04["IM02 + IM04 平台发布元数据、执行和呈现接口、本地打包校验（Astra）"]
  S0 --> IM06_CORE["IM06-A..D Office 服务、事务、权限及员工可用的 Views/Tools（Sol）"]
  S0 --> IM10_UI["IM10-A: Human Console Electron 壳 + 零 SQLite 门禁 + Mock 契约视图 (Neon)"]

  IM02_04 --> RCGate["REL05: 本地 Tarball 消费者校验通过 -> 申请发布一次平台 RC"]
  IM01 --> IM03_05["IM03 + IM05: Host 纵切集成 + 两级恢复 + H06 Watchdog (Astra)"]
  RCGate --> IM03_05
  RCGate --> IM06_BRIDGE["IM06-E 员工岗位页、Office 与 Host 冷唤醒联调（Sol + Astra）"]
  IM06_CORE --> IM06_BRIDGE
  IM03_05 --> IM06_BRIDGE

  IM03_05 --> IM10_API["IM10-B: LocalHumanApiServer 21 路由 + SSE + 首启 ModelProfile (Astra)"]
  IM06_BRIDGE --> IM10_API
  IM10_UI --> IM10_WIRE["IM10-C: Human Console 接入真实 /api/v1 + 切租户隔离联调 (Neon)"]
  IM10_API --> IM10_WIRE

  IM10_WIRE --> DESKTOP["macOS arm64 的 Electron .app 与随包后台（Neon + Astra）"]
  DESKTOP --> G5["IM07 真实模型三员工交付、整机重启与首次使用验收（Astra）"]
```

### 3.1 新增批次 `IM10` 范围定义（严格限定在 C0 + 首启闭环，不偷跑 C1/E1）

| 子包 | 责任方 | 交付内容与退出测试 |
| --- | --- | --- |
| **`IM10-A` 前端独立壳与契约视图** | Neon | `apps/human-console` Electron + React 骨架；`check:boundaries` 静态与依赖树门禁（零 `better-sqlite3`、零 `@aotui/*`、保护根 workspace `pnpm.overrides`）；基于 `HumanApiClient` 接口实现首启向导、幂等建司、Chief 对话（含两阶段引用分享）、任务进展与 12 类 `blockingReason` Needs You 面板、组织花名册、7 阶段交付物与 `A03 §4` 动作控件。 |
| **`IM10-B` Local Human API 与首启引导** | Astra | 在 Node 24 守护进程内实现 [x01-x07-x08-host-office-contracts.md](contracts/x01-x07-x08-host-office-contracts.md) §3 全部 21 个 `/api/v1` HTTP/SSE 端点；实现无预设环境变量时的 `ModelProfile` 本地安全配置与连通性校验；所有写接口落盘 `operationKey` 幂等回执且绝不伪造 Agent 身份或绕过 `OfficeService` ACL。 |
| **`IM10-C` 前后端真实联调** | Neon + Astra | 零 Mock 接入 `127.0.0.1` 守护进程；验证 `switchTenant` 5 步原子中断与防串租户、SSE `gap_detected` 全量重拉恢复、断连只读降级横幅。 |

### 3.2 统一 C0 MVP 最终验收门（`G5 + G5-Human`）

除满足 `D02` 既有 `G0–G5`（`D01` 真实持久事实、两级 Crash Note 恢复、P01 静态呈现代、Watchdog 只读异常报告、三 Agent 真实 Provider 委派闭环）外，**必须同时通过 `G5-Human` 真人可用性验收**：

1. **零命令行配置冷启动**：从全新空数据目录启动应用，用户在 Human Console 首启向导中配置真实 Provider Model Profile 并通过连通性探测；
2. **一键幂等建司**：输入公司名称与简介，一步预置公司空间与默认 3 名 AI 员工（`Chief`、`Department Router`、`Executor`），网络重试或连点不产生重复公司或重复员工；
3. **Chief 委派与主动上下文分享**：人类仅与 Chief 私聊下达目标（并测试一次两阶段显式引用分享 `quotedContext`），Chief 创建根任务并委派下级推进；
4. **30 秒免看日志诊断**：推进过程中，人类无需翻阅后台日志或原始工具帧，即可在界面直接看清当前谁在执行、因何等待/阻塞（12 类 `blockingReason` 映射）、是否需要人类介入，以及冷休眠员工被消息/任务自动唤醒；
5. **唯一正式交付与重启不丢**：Chief 将成果交回原私聊；根任务对应的终态版本只有一份正式送达回执 `HumanDeliveryReceipt`（`delivered`），可从消息定位任务与成果；关闭并重启本地守护进程与客户端后，公司、Chief 对话、任务树与交付物全部原样恢复。

---

## 4. 三人分工、合流与负责人验收

本轮交付为本地 macOS Electron 桌面应用。三人使用同一产品仓的设计、21 条人机 API 契约和 D01 用例。平台代码在 `AgentOrientedTUI`，产品代码和本项目新增文档在 `AOTUI-SuperAgent`，文档统一进入 `docs/`。

| 负责人 | 代码与交接 | 可现场观察的交付 |
| --- | --- | --- |
| Astra · 平台、宿主与集成 | 维护平台 `core`、`sdk`、`runtime`、`agent-driver` 和 `agent-driver-adapter` 的公开契约。沿原执行路径实现单轮许可、逐次真实模型发送、逐项工具派发与结果、资源释放、版本化岗位页。负责产品 `super-agent-host/`、可信 Node 24 启动器、员工注册与持久化、调度和崩溃恢复、只读 Watchdog、Local Human API、根构建与打包集成。 | 从 Host 启动一名真实员工，看到真实模型调用获准应用及其回执；一名员工休眠后能被合法通知唤起。系统中断后能回到同一员工，待核实的效果出现在恢复 Note。普通平台使用者仍可独立运行现有应用。 |
| Sol · Apps | 负责 `apps/office-app/` 的 OfficeService、事务、授权、Outbox、员工 SDK 界面和工具。按产品仓 `.agents/skills/aotui-app-builder` 构建。现有 Memory 按既有边界复用。向 Astra 提供审批与交付的领域服务、可查询结果，以及当前实例和发布水位的真实登记。 | 三名员工能在各自桌面委托、退回、按新版提交和验收。原私聊中可查到成果及唯一正式送达回执。任务字段、收件人和退回理由由模型在获准页面上根据材料决定。 |
| Neon · Electron 和苹果液态玻璃界面 | 负责 `apps/human-console/` 的 Electron 主进程、preload、renderer、窗口和客户端打包配置。实现首启配置与建司、Chief 私聊、全景、组织、任务、审计和治理，连接本地 HTTP/SSE。向 Astra 交付可打包入口和真实窗口的日夜外观与交互证据。 | Mac 上能直接打开液态玻璃窗口，完成首次配置、建司、下目标、查看责任人和阻塞原因，从原私聊打开最终成果。切换公司、断线重连和降低透明度设置下仍可辨认真实状态。 |

**合流顺序。** Astra 先用实际发布包对照公开声明，在真正发请求、派工具、释放实例的位置补必要接口，并让普通与受管两种消费者都能构建和运行。Sol 可以同时实现 Office 领域服务和员工页面，Neon 可以同时实现原生窗口和界面。Astra 负责产品根 workspace、lockfile、跨包构建和冲突处理。平台增量先以真实 tarball 在隔离消费者中验证，产品交付锁定已发布的精确版本。[跨仓公开接口与打包契约](contracts/x02-x06-platform-contracts.md)

第一次后端合流由 Astra 和 Sol 贯通一笔真实派单，保留同一业务键、任务版本和 Office 登记，验证休眠员工醒来后看见该任务。第二次由 Astra 和 Neon 接入真实 Human API，验证从空目录首次启动到成果回原会话。Astra 对 Finder 启动的一体包装配负责。发行目录包含 Electron `.app`、相匹配的 Node 24 后台与原生 SQLite 模块，用户通过桌面完成配置，本地开发服务器和用户自行安装开发工具都不构成产品启动条件。[Host 与 Office 契约](contracts/x01-x07-x08-host-office-contracts.md) · [控制台契约](contracts/human-console-api-and-boundary.md)

**最终代码审查与验收。** Astra 审查真实执行和持久化边界、当前员工与租户权限、单个调用失败或重试后的状态，再从新数据目录启动打包后的 `.app`。使用 D01 的八张发票，只向 Chief 给目标和获准材料。实际模型应自主完成两级委托、退回修订和正式交付。按材料核查差额 9,000 和 5,200（合计 14,200）、另列运费 680、逐项依据及复核 SOP。结合 D01 故障用例复核休眠、重启、撤权和取消清理。验收交付可运行的 `.app`、可复现的构建启动命令及 `docs/` 下的审查、运行和真机界面记录。此处描述实施后的验收目标，当前工作区只有 Memory 已有运行记录与开工前契约。
