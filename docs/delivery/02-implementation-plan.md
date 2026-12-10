# D02 · Super Agent 实施总计划（R2 · 双仓发布路线）

2026-12-10 · 阶段一至四已冻结，阶段五实施准备。**Astra/Carbon R3 均为 APPROVE WITH CONDITIONS；Owner 已批准 Public 双仓路线。REL03/REL04 已执行，产品仓已创建并完成初始配置与 Memory 本地迁移；IM00/IM01 尚未完成。** [D01](01-integration-acceptance.md) 定义证据标准，[Case 索引](03-acceptance-catalog.md) 继承原验收；[Index](../index.md) 及冻结 H/P/A 为权威。[D03 发布与独立仓库](04-platform-release-and-repository-split.md) 是实施前置任务书。Owner 已同意双仓路线；具体发布/建仓动作待单独批准。

## 1. 目标与工程策略

采用“先建立可验证的通用运行最小纵切，再实现应用”的路线。不先堆完整 UI、业务 Schema 或重写底层；H/P 仍独立于 Office。优先确定真实执行/持久化边界与跨包公开接口，再集成。分阶段增加能力，每个工作包有实际可运行的退出测试。以下路径、模块名、技术选择是实施候选，不是已存在 package/已批准 DDL/API；具体签名经 IM00/IM01/IM02 小范围接口审查确认，冻结不变量不改。

### 1.1 已存在的工程基线
- 实查 HEAD 1532a5e7421689fc64537ec999cedc6fa07e9f31，本轮文档修改前工作区 clean；此前 34 个修改文件已不再是当前基线阻塞。平台发布基线使用 Node 24.24.0、pnpm 10.15.1；产品仓也固定该版本。Memory workspace frozen install/build/test 已通过，Host/Runtime 原生 ABI 与真实 Worker Harness 仍需 IM00 验证。
- 平台仓根目录没有 pnpm-workspace.yaml；产品仓 AOTUI-SuperAgent 已建立独立 workspace/lockfile。平台仍保留独立 package/lockfile 与 scripts/release-local.mjs。AGENTS.md 指定 core → sdk/runtime → adapter → host；Driver 独立构建且 Adapter 消费其实际公开版本。
- 当前 package scripts：根 pnpm check / pnpm test:contracts / pnpm test:adapter-integration；core/sdk/runtime/adapter/host/memory/planning 有 test:run；agent-driver 用 pnpm -C agent-driver exec vitest run（其 package script 是 test）。产品仓已新增根 build/test/check，当前明确覆盖 Memory App；Host 后续增加实现和脚本后再扩展。
- 已有 legacy host/（Electron/sql.js）不是新 Host 基础；当前 Driver 默认自动启动、真实 lifecycle/持久屏障、P01 sidecar 均须按冻结设计扩展。不从现有 onModelFinish/onAssistantMessage 观察回调推断可靠提交。

### 1.2 双仓实施路线（Owner 确认方向）

AgentOrientedTUI 保持平台五包与通用能力权威，保留 legacy host/ 与 demo。先执行 D03 REL00–03 形成已发布精确 RC 矩阵，再经授权 REL04 创建独立 AOTUI-SuperAgent。产品仓自有 workspace/lockfile，仅依赖正式公开平台包；不引用平台源码、私有路径、旧 host/ 或本地 link/file override。IM02/04 通用能力按 REL05 持续发布新 RC，产品独立升级；初始 RC 不冒充 managed Host/P01 已实现。H01 同仓目录仅为旧工程建议，不改变冻结设计。

Host 仍为一个进程/共享 Kernel/唯一 Host 主连接与独立生命周期锁。产品候选 super-agent-host/、apps/office-app/、apps/memory-app/，独立业务存储。Memory 从已审 demo 源码/许可/测试迁入，产品单一权威。Node worker+Native/可信本地部署首验；具体 IPC/Office SQLite 由 IM01/06 实证，不承诺共享 Host 生产隔离。不引入中央业务 Engine、第二 Driver Loop 或自动治理。

## 2. 任务拆分与顺序

| 批次 / 任务书 | 前置 / 并行许可 | 可交付出口 |
| --- | --- | --- |
| [IM00 工程基线](batches/00-engineering-baseline.md) | D03 REL00–04 已执行初始配置；IM00 剩余工程 Harness/ABI/边界验证 | 干净可复现开发基线、依赖/ABI、契约边界、测试 harness 与 profile 决策 |
| [IM01 Host 持久化与身份](batches/01-host-storage-identity.md) | 产品仓；IM00 后与平台 IM02 并行，先审接口 | 可信 provision、双锁、Registry、权限与 A–J 事务持久层/恢复证据 |
| [IM02 通用基础包扩展](batches/02-managed-core-runtime.md) | 平台仓；初始 RC 后与 IM01 接口联审，REL05 发布增量 | Managed Driver、真实 send/dispatch/lifecycle hook、可信结果/cleanup 与通用采样关联，旧 consumer 兼容 |
| [IM03 Host 纵切集成](batches/03-host-integration.md) | IM01 + IM02 已发布的兼容矩阵 | 新 Host 两 Agent Probe 真实可靠运行、安全、恢复与自动休眠 |
| [IM04 P01](batches/04-versioned-static.md) | IM02 相关接口稳定后可开发；正式联验依 IM03 | 完整 sidecar/版本/呈现代/真实 D 确认，安全 budget rebuild |
| [IM05 H06 Watchdog](batches/05-watchdog.md) | IM01 事实 Schema、IM02 capture；正式验收依 IM03 | 可信有界只读异常报告，H04 独立 gap/GC 出口 |
| [IM06 Office C0](batches/06-office-c0.md) | IM00 后可先做纯域模型；完整 Worker/P01/桥接依 IM03+IM04 | Office C0 所有领域、View/Tool、可靠投影、取消、交付；业务探针与实际桥接 |
| [IM07 C0 联验](batches/07-c0-system-acceptance.md) | IM03+IM04+IM05+IM06 | 真实三 Agent C0 正式验收和启用矩阵，D01 证据齐全 |
| [IM08 Memory C1](batches/08-memory-c1.md) | IM04；纯存储迁移可先做，正式 E2E 需真实 Host/P01；C1 排期由 Owner 确认 | 真实私有 reason/Resident、静态与动态管理 |
| [IM09 Office E1](batches/09-office-e1.md) | IM06；最终以 IM07 稳定 C0 为基础，E1 排期待确认 | 三个独立可启用扩展：频道/Thread、Knowledge、Calendar |

~~~mermaid
flowchart TD
 REL[D03 初始 RC 与独立产品仓] --> IM00
 IM00 --> IM01
 IM00 --> IM02
 IM01 --> IM03
 IM02 --> IM03
 IM02 --> IM04
 IM03 --> IM04
 IM01 --> IM05
 IM02 --> IM05
 IM03 --> IM05
 IM03 --> IM06
 IM04 --> IM06
 IM03 --> IM07
 IM04 --> IM07
 IM05 --> IM07
 IM06 --> IM07
 IM04 --> IM08
 IM03 --> IM08
 IM06 --> IM09
 IM07 --> IM09
~~~

图中是正式验收依赖，不禁止提早做纯逻辑单元测试。平台仓 IM04/IM02 同改 Driver/Adapter 时必须先合入已审通用接口或分支后 rebase，不能两个 Agent 同时编辑同文件；产品仓经已发布版本接入。IM05 不能引入另一主库连接；其 D/E/F 事实字段在 IM01/IM02 一次定义。IM06 不重复 Host 生命周期协调；真实释放桥接是 IM03 + IM06 共同边界，IM07 实测。IM08/IM09 不因图顺序视为已确认发布时间。

## 3. 关键接口交接（实施评审，不先冻结具体 API 签名）

| 合同 | 生产者 → 消费者 | 必须证明的内容 |
| --- | --- | --- |
| X01 存储/真实资源 | IM01 → IM03 | provision 配对、双锁、hostEpoch/ownership、短事务 A–J、commit unknown、真实退出/释放证据、恢复/GC 依赖 |
| X02 Driver managed mode | IM02 → IM03 | autoStart=false、待需求/有限防抖、每 Run permit、awaitable C/D/E/F/G/H 边界、完整 quiescence、拒绝/取消 |
| X03 Runtime 执行证据 | IM02 → IM01/03/05 | 原 route/receiver/context/effective args、可信真实派发/phase、结果/预拒绝/unknown、累计资源证据；无 Host 依赖 |
| X04 Context / final wire | IM02/03 → IM04 | opaque source/correlation、全输入授权、真实 provider attempt、coverage、D 接受、activeTail/continuation、budget cleanup |
| X05 P01 | IM04 → IM06/08 | 协商 sidecar、R/v 规则、自包含 full frame、preview、只读呈现代、静态/动态确认与安全重建 |
| X06 H04 紧凑事实/GC | IM01/02/03 → IM05 | 不可复用 seq、D/E/F 时点、受限摘要输入、原 payload 与紧凑头分离、独立 gap/floor |
| X07 Office 生命周期桥接 | IM03 → IM06/07 | 实际资源释放与可信 incarnation/实际实例/registration 绑定；Office Service 条件更新，Helper 无 Host 管理权 |
| X08 Office 权威领域事务 | IM06 → IM07/09 | 可信业务身份/ACL/revision、operation_key、homeProjectionSeq、完整 Home、领域 Outbox、E1 manifest 裁剪 |

每项合同先写可失败的类型/API 草案、真实调用边界、取消/未知/失败状态、兼容策略、负例测试，再实现。不得把通用 Hook 的返回值当业务事实或 proof，不对 frozen H/P 增加业务字段。接口需要破坏兼容或变更不变量时记录具体反例、最小补充及 Owner/Reviewer 决策。

## 4. 推荐代码边界

| 所有者 | 目录 / 现有依据 | 禁止 |
| --- | --- | --- |
| Core | core/src/{producer.ts,projection,snapshot,invocation,tool,app} | Node 内置模块、SQLite、Host/业务类型 |
| SDK | sdk/src/app-factory、tools | Node 内置模块、Runtime/Host 反向依赖、模型可写可信 metadata |
| Runtime | runtime/src/{engine,transport,kernel,spi,adapters} | 业务状态、Host SQLite、私有跨包导入 |
| Driver | agent-driver/src/core | @aotui/* 依赖、Host Scheduler/业务知识、第二循环 |
| Adapter | agent-driver-adapter/src | Host 私有库、复制业务 ACL、额外管理 Tool Source |
| 新 Host | AOTUI-SuperAgent/super-agent-host/（候选） | 依赖旧 host 内部实现、中央 Task/Chat/Memory Engine、把 App 当沙箱 |
| Office/Memory | 产品仓 apps/；SDK-only App 作者代码；受信 Node Service/Helper 单独边界 | App import Runtime（测试 harness 可用）、Host 数据库、业务凭证泄漏 |
| 测试 | 各包 tests + 新 Host/Office 集成 harness | 生产数据/凭证、固定 sleep 代替证据 |

对现有文件只作契约需要的最小变更；新增 public exports/协议 capability 必须有旧 consumer 对照。基础包发布仍保持五包顺序/consumer 证明，不强制平台仓改成 workspace；产品仓独立 workspace。新 Host 的 package-contract scanner 单独允许 Node/SQLite；不得放宽 Core/SDK/Driver 层次规则。

## 5. 构建、交付、Review 工作方式

每批从明确、已保存的基线开始，先跑受影响测试建立失败/通过对照；独立 branch/worktree，记录可重放 commit。禁止 stash/reset/checkout 覆盖 Owner 工作或混入无关 diff。当前 docs 已由 Git 跟踪；冻结/计划以已审 commit 与哈希保存。历史 reviews/noise 当前不在工作区，按 D03 核实归档，不重造。

平台仓基准命令（当前存在）：

~~~bash
pnpm check
pnpm test:contracts
pnpm -C core build && pnpm -C core test:run
pnpm -C sdk build && pnpm -C sdk test:run
pnpm -C runtime build && pnpm -C runtime test:run
pnpm -C agent-driver build && pnpm -C agent-driver exec vitest run
pnpm -C agent-driver-adapter build && pnpm -C agent-driver-adapter test:run
pnpm -C host build && pnpm -C host test:run
pnpm test:adapter-integration
~~~

SDK/Runtime 可并行 build 在 Core 成功后；Driver 独立，可提前；Adapter 等三依赖；Host 最后。新 Host/Office 的 build/test 脚本新增后运行，不能现在假装存在。对 Memory/IDE/Planning 改动或共享契约影响，按实际 package scripts 执行。release-local consumer profile 使用实际脚本选项及隔离临时目录，核验产物依赖，不默认全仓发布。

每批交付：变更文件和接口 diff、编译/测试实际退出码、Case ID 证据、故障注入与未运行项、已知限制、可安全回退步骤（业务/Host DB 不盲回滚）。Architect 负责跨批契约，Astra 偏产品/安全，Carbon 偏源码/并发/可靠性，均独立 Review。建议一个包一个主责任 Agent，不并行写同一文件；只在共享接口 review 通过后交给下游。P0/P1 不合并，不为了通过测试修改冻结语义。D01 的失败状态必须如实保留。

## 6. 阶段质量门（不是时间估算）

G0 初始 Registry RC + 独立产品消费可复现（D03 REL00–04、PBR01–07、IM00）；后续版本升级 PBR08；G1 Host 存储/执行真实接口合格（IM01/02）；G2 通用运行可靠（IM03）；G3 P01+W01 合格（IM04/05）；G4 Office C0 真实业务域与 Worker/桥接合格（IM06）；G5 三 Agent 联合验收（IM07）；G6/G7 C1/E1 各自选择的完整门（不强制先 G6 再 G7）。未通过 G2 不能靠 Office 模拟 Host；未通过 P01 不能宣布正式 C0 MyRole；未验证桥接不能声明自动冷唤醒。各 G 独立记录证据，最终发布必须含所有当前启用能力的 gate。

## 7. 待实施决定与停止条件

| 事项 | 最晚决定 | 规则 |
| --- | --- | --- |
| Node/ABI/本地 FS、锁行为、可靠 SQLite 组合 | IM00/01 | 真实文件/进程测试；不靠预期版本号 |
| 具体 TS 接口与 capability/DDL/索引 | IM01/02/04 | X01–X06 评审，旧 consumer 对照；不破坏冻结边界 |
| 可信本地 auth / 配置/IPC | IM01/03/06 | 真实隔离、签发/撤销、无 secret 泄漏；不能验证则 fail-closed |
| 第一个实际 Provider/profile 与资源预算 | IM00/03/07 | Owner/实施选择；真实 wire 证明，不启用未验证路径 |
| C1/E1 排期 | IM07 前后 Owner 裁定 | 不把建议依赖关系当排期批准 |
| 生产共享 Host 多租户 / 特权 profile | 另行验收 | 先受控本地独立 Host；真实 OS/网络隔离和 JC03 证明 |

没有日历承诺：各批根据实际失败复杂度、审查与测试证据收敛，不以猜测开发时长代替质量门。本 R2 计划待审，未执行代码。先完成审核，再推进 D03 无凭证准备、单独授权发布与创建仓库，进入产品 IM00。
