# Astra 独立实施准备审核 — AOTUI-SuperAgent / R3

- **总体结论：APPROVE WITH CONDITIONS**
- **P0：0 / P1：0 / P2：4 / P3：0**
- 审核对象：D01《集成验收与证据规范》R2、D02《实施总计划》R2、D03《平台发布与独立产品仓库》R1、196 项验收索引、IM00–IM09 十份任务书及实际平台源码/发布证据。
- 实际 Git HEAD：`1532a5e7421689fc64537ec999cedc6fa07e9f31`。
- 审核方式：独立静态架构、实施顺序、源码/Registry/本地证据核验；没有创建仓库、发布包、修改源码或运行新的测试。

## 1. 总体判断

**现有方案已具备创建独立产品仓库、启动 IM00 工程基线和随后启动 IM01 Host 存储/身份工作的条件。** 我建议 Owner 可以授权执行 D03 REL04 创建仓库；仓库创建后按 IM00 建立独立 workspace、精确 Registry 依赖与 harness。IM01 应在 IM00 基线确认后，与平台仓 IM02 按 X01/X03/X06 接口审查并行，而不是在接口事实尚未对齐时先冻结完整 DDL。

这不是无条件批准实施计划，也不是授权本会话执行建仓。D03 明确将 REL04 仓库创建设为独立授权动作；本轮任务也禁止创建。**本次 Review 通过后，Owner 仍需单独授权仓库创建。**

R3 实施准备没有发现 P0/P1 级架构缺口。双仓路线、精确版本消费、IM00→IM01/IM02→IM03 的质量门、H/P/A 冻结边界和 C0 三 Agent 验收可以共同形成可执行计划。需要保留四项 P2 级实施前/实施中控制：发布候选 commit 的源码溯源闭合、目标 Node/ABI/SQLite 环境探针、npm CLI 的非阻塞异常记录、RC dist-tag 与精确版本消费纪律。

### 核心结论

| 问题 | Astra 判断 |
|---|---|
| 五个 Registry Package 是否足以作为新仓初始依赖 | **是，作为工程基线与现有 SDK/Runtime/Driver consumer；不是完整 Managed Host。** |
| pnpm 精确版本消费 | **可行，已有真实 Registry consumer 证据。** |
| npm CLI 11 的部分 full-packument 404 | **不阻塞选定 pnpm 的产品工作流；不宣称 npm CLI 已全面兼容。** |
| TypeBox / Provider patch | **可行，但产品仓必须显式继承 Driver patch 和兼容 lock。** |
| 新产品仓布局/边界 | **合理，不隐式依赖平台 Monorepo。** |
| IM00 / IM01 | **可启动，但按 D03 REL04、IM00 G0、X01/X03/X06 先后门禁。** |
| IM02 Managed Driver / P01 | **必须在平台仓实现并发布新 RC；初始五包不包含这些未来能力。** |
| IM03 Host 核心 | **必须等 IM01 + IM02 G1 及实际兼容矩阵。** |
| IM06/07 Office C0 | **计划范围与冻结 A00–A03、H/P 契约一致；不能由 Probe 或 Mock Agent 代替真实三 Agent。** |
| C1/E1 | **独立交付；排期未获 Owner 批准，不推导为实施承诺。** |

## 2. P2 问题与最小处置

### P2-01 · 已发布产物与平台候选元数据 commit 尚未在主仓形成可达引用

**位置：** D03 §1–2 REL01–03、REL05；PBR01/PBR04/PBR08。

Registry 核验和 tarball 证据是正面的：五个精确版本均可从 Registry 读取；发布 verification 记录 Registry SHA-512 integrity、下载 tarball SHA-256/SHA-1 与候选 tarball 一致。发布候选元数据 commit `ec3f89b463832812fc793668ca54a558ae79eb20` 是源码基线 `1532a5e7421689fc64537ec999cedc6fa07e9f31` 的直接子提交，bundle 要求的 prerequisite 正是该基线；patch/bundle 可保留可重放的元数据和许可证变更。它目前尚未合并或推送到平台仓分支。

**影响：** 已发布 tarball 并非不可追溯；bundle、patch、manifest、Registry integrity 共同保留了来源。但若后续平台开发直接在旧主分支上继续并发布新 RC，包元数据/License/版本声明可能与实际 Registry 产物脱节，后续版本基线难以审计。

**最小处置：**
1. 保留原候选 commit ID、bundle、patch、release manifest 和五包 SHA-512/SHA-256，不重建或重发当前包。
2. 在下一次平台源码变更/新 RC 前，由平台仓 Owner 将该精确候选 commit 导入并合并（当前父子关系允许在基线未变化时 fast-forward；若基线已变化则按审核后的冲突策略合并，保留原候选 commit 作为来源）。
3. 建立一份 release provenance 记录：source base commit、metadata candidate commit、每包精确版本/Registry integrity、candidate tag、构建环境与验证证据目录。
4. 产品仓记录所消费的精确版本与 lockfile，不 vendor 平台源码。

**验收：** 从平台仓可达 commit 能定位候选元数据；对照 Registry tarball integrity；不重建、不改变已发布版本；下一 RC 从合并后的明确基线构建。此项**不阻塞创建产品仓或使用已发布精确版本**，但阻塞后续平台 RC 的清晰溯源门。

### P2-02 · Node/ABI/SQLite/目标文件系统仍须在 IM00/IM01 实际确定

**位置：** D03 §1、REL01/02、REL04；IM00-02/03；IM01-01/02；D01 F04、R01/R02/R18。

已核实的发布 consumer profile 为 Node 24.24.0、pnpm 10.15.1、macOS arm64。Adapter 构建 target 为 node24；这足以证明该发布/consumer profile，不足以宣称所有目标平台均受支持。release-local host consumer 的依赖检查明确没有 better-sqlite3；新 Host 的 H04 主库和双锁需要实际原生 SQLite/文件系统能力。

**最小处置：** 保留 IM00-03 的真实 better-sqlite3 原生安装/构建、SQLite 版本、Node ABI、真实 Worker、目标文件系统双进程锁探针；IM01 再做主库 WAL/FULL、锁文件 inode/替换、迁移/强退与 commit unknown 验证。先选首验部署 profile，不在 IM00 前虚写 engines 或跨平台保证。

**验收：** 记录 Node/pnpm/OS/arch/ABI/SQLite/FS；真实文件 DB、两个 OS 进程和 Worker；不使用内存 DB 替代锁与恢复证明。此项不阻塞仓库创建或 IM00，**阻塞 IM01 G1 与 IM03 G2**，直到目标环境实证。

### P2-03 · npm CLI full-packument 异常是兼容性待办，不阻塞 pnpm 路线

**位置：** D03 REL02/03/04；PBR02/PBR05/PBR07。

发布证据记录 npm 11.21.3 无凭证 `npm install` 对 Core、Driver、Adapter 的 full-packument 请求 404；同一 Registry 的 pnpm 10.15.1 安装五包、冻结锁重装、依赖树、ESM import 和 patched consumer 均成功。此次审核另作只读 Registry 查询：五包精确版本及 dist-tags 可读取，Core、Driver、Adapter 的 `npm view <package> versions` 当前也返回版本列表。因此原始异常不能简单归因为包不存在或公开 tarball 不可读，也不能据此断言 npm CLI 完全正常。

**结论：** 产品仓明确选用 pnpm 10.15.1 并锁定 `packageManager` 和 pnpm lockfile 后，该异常**不构成新仓或 IM00 阻塞**。不要把 npm CLI 安装兼容写成已通过；若未来支持 npm，另用干净无凭证环境复测相同 Accept/packument 请求并归因。不要为迁就 npm CLI 改坏已验证的 Registry 产物或改动 dist-tags。

### P2-04 · RC dist-tags 与 Provider patch 必须由产品仓显式管理

**位置：** D03 REL01–05；IM00-02/05；PBR03/PBR07。

实际 Registry tag 状态：
- Core：`latest=0.2.0-rc.1`，`candidate-20261210=0.2.0-rc.1`
- SDK：`latest=0.2.0`，`candidate-20261210=0.11.0-rc.1`
- Runtime：`latest=2.0.0`，`candidate-20261210=9.0.0-rc.1`
- Driver：`latest=0.3.2`，`candidate-20261210=0.3.2`
- Adapter：`latest=0.6.0-rc.1`，`candidate-20261210=0.6.0-rc.1`

没有创建 `next`，没有后续修改 `latest`。这不影响精确版本安装，但 Core/Adapter 的首次公开版本成为 latest RC，意味着不能在产品仓使用浮动 tag、`*` 或默认“最新版本”。

Core 发布包的 TypeBox patched bundle 已有实际 consumer 校验；Driver 的 `provider-utils@4.0.65` patch 作为包内资产提供，但 pnpm patch 配置不会自动从依赖包传递给产品根 workspace。独立 patched consumer 已证明在产品根配置 `pnpm.patchedDependencies` 可安装并验证。

**最小处置：**
- 产品仓对五个包使用 manifest 指定的精确版本，根 `pnpm-workspace.yaml` 只管理产品包。
- 将 Driver patch 从发布 tarball 中提取/核对 SHA-256，纳入产品仓 `patches/`，根 `package.json` 声明 `pnpm.patchedDependencies`，lockfile 固定结果。
- Core 不额外重复 patch TypeBox；验证其包内 bundle 与 Registry consumer 行为。
- `candidate-20261210` 可用于人工识别；`next` 是否创建由 Owner 按 D03 单独批准，精确锁不依赖该 tag。

**验收：** 新产品仓独立 clone/frozen-lockfile reinstall；依赖树没有 file/link/workspace/兄弟仓路径；patch hash 与已发布 Driver 资产一致；实际解析路径落在产品仓 node_modules；旧 consumer 继续通过。

## 3. 平台发布与依赖基础核验

### 3.1 五包当前 Registry 状态

| Package | 精确版本 | Registry SHA-512 integrity（前缀） | 本轮只读查询 |
|---|---|---|---|
| `@aotui/core` | `0.2.0-rc.1` | `A37nEhIx12HsvGvd…` | version/integrity 可读 |
| `@aotui/sdk` | `0.11.0-rc.1` | `fbYdjbVM9exr0G9o…` | version/integrity 可读 |
| `@aotui/runtime` | `9.0.0-rc.1` | `goFH4EGVDLzlzjUi…` | version/integrity 可读 |
| `@aotui/agent-driver` | `0.3.2` | `aHsv5mHtyCUudGpo…` | version/integrity 可读 |
| `@aotui/agent-driver-adapter` | `0.6.0-rc.1` | `Wj+51IiInCL5nrh…` | version/integrity 可读 |

五包 Registry integrity 与 release manifest 相同；manifest 还记录每个 tarball SHA-256、payload digest、两次独立构建 `identicalTarBytes=true`。这构成比单纯版本号更强的交付证据。

### 3.2 已完成的发布验证（证据读取，不是本轮重跑）

`release-local/release-manifest.json` 状态为 `pass`，34 个 stage 全部 pass，包括：
- 两轮五包独立构建及 payload/tarball 比较；
- Core-only、SDK-only author、完整 Host consumer 首装和 frozen reinstall；
- 实际依赖解析路径、TypeBox bundle、Driver patch；
- W10/lifecycle consumer 检查。

另有报告记录：
- 五包测试合计 1,729 PASS（Core 850、SDK 122、Runtime 422、Driver 247、Adapter 88）；
- 旧 Host 1,233 PASS；
- Adapter integration 68 PASS；
- repository contracts 15/15 PASS；
- TypeScript 7 strict consumer 编译成功；
- Node 24.24.0 / pnpm 10.15.1 独立 Registry consumer 五包安装、冻结重装和 ESM import 成功。

这些是已有证据目录中的历史执行结果，本轮未重新运行。它们证明已发布五包可被选定 pnpm consumer 使用，不证明 Managed Driver、P01、H04 Host 或 Office 已实现。

### 3.3 LSP 例外必须如实保留

IDE 原生 LSP 的首次 Go 模块下载超时；后续回归使用了已有二进制，且其 SHA-256 与冻结 Profile 一致。IDE TypeScript rebuild 成功。**没有证据证明本次从源码重新编译 LSP 成功。** 该例外不阻塞 Super Agent 的初始 Host/Office 工程基线；若将 IDE LSP 作为未来产品依赖，应另行补充源码构建验证。

## 4. 双仓边界与独立产品仓评价

D03 的责任分割正确：
- 平台仓唯一拥有 Core/SDK/Runtime/Driver/Adapter、P01 通用实现和公开执行接口；legacy Host 与 demo 作为兼容消费者/示例保留。
- 产品仓拥有 Super Agent Host、Office App/Service/Helper、产品 Memory、产品集成测试和实施文档。
- Host 仍是单进程/共享 Kernel/唯一 Host 主库和生命周期锁；拆仓不等于微服务化。
- Office/Memory 业务库与 Host 主库分离；App 作者代码只依赖公开 SDK，不 import Runtime 或 Host 私有实现。
- 产品 workspace 自己的 `pnpm-workspace.yaml`、`package.json`、`pnpm-lock.yaml` 与 patch；平台仓无需改成 workspace。
- Memory 从已审 demo commit 迁入必要源码、许可证、测试和 provenance；旧 demo 留兼容例，产品 Memory 单一权威，避免双写。
- 文档迁入以冻结 H/P/A/D01/D02 为权威；缺失的 reviews/noise 不得伪造。D03 已明确在可信归档不可核实时保留缺失说明，并继承 D01 catalog 的原验收与专项，不丢 K/P01/H06/OFF-R3.1-01。

没有发现未来必须引用平台 Monorepo 相对路径的隐式依赖。正式产品依赖边界可以由 PBR07 的独立 clone 和 consumer-boundary 验收证明。

## 5. IM00–IM09 实施顺序评价

| 批次 | Astra 判断 | 可开始条件 / 退出边界 |
|---|---|---|
| **D03 REL00–02** | **已有证据支持通过** | 无凭证准备、双构建和 Registry consumer 证据齐备；本轮未重跑。 |
| **REL03 发布** | **已完成（以新 Registry 证据为准）** | 五包已存在、integrity 可读、candidate tag 指向精确版本；不再按旧 approval 的 NOT_PUBLISHED 描述。 |
| **REL04 建仓** | **可授权执行，尚未执行** | Owner 单独确认远端 owner/name/visibility 并授权创建；创建后做独立 clone/Registry install/frozen lock/patch/Probe，完成 PBR06/07。 |
| **IM00 工程基线** | **可在 REL04 后开始** | 先固定基线、工具链、Node/ABI/SQLite、包边界、测试 harness、Provider/Native profile；G0 需 PBR01–07 实际证据。 |
| **IM01 Host 存储/身份** | **可在 IM00 后开始；与 IM02 接口审查后并行** | A/B/I、双锁、真实 SQLite、identity/grant、事务与恢复模型按 H04；X01/X03/X06 的 D/E/F 与事实字段先对齐，未对齐字段不得假定。G1 存储侧必须真实文件/双进程/强退。 |
| **IM02 Managed Core Runtime** | **平台仓可与 IM01 并行** | 五包现状不含 managed mode、逐次 send/dispatch/phase hook、awaitable H/quiescence、P01 sidecar。先 X02–X06 API/失败语义评审，平台仓实现、旧 consumer 回归、发布新 RC；产品 IM03 锁定该 RC。 |
| **IM03 Host 纵切** | **暂不能开始完整实现** | 必须等 IM01 + IM02 G1、公开兼容版本。两 Agent Probe 不依赖 Office，真实存储/Permit/真实派发/休眠恢复/关闭证据。 |
| **IM04 P01** | **可在 IM02 接口稳定后开发；正式 D 确认联验依 IM03** | sidecar/preview/Static rebuild/dynamic projection 需新平台 RC，不能从当前 RC 推断已有。 |
| **IM05 H06** | **事实 schema 和 capture 稳定后开发；正式集成依 IM03** | 不创建第二数据库连接/第二事件系统；H04 原事实与独立 gap/floor 是前置。 |
| **IM06 Office C0** | **纯领域 fixture 可在 IM00 后先做；完整 Worker/Attention/P01 依 IM03/04** | 业务身份/ACL/Task/Chat 纯事务可先行；不能把纯 Service 测试标成真实 Host 交接通过。 |
| **IM07 C0 系统验收** | **最后的 C0 Gate** | 真实三 Agent、实际 Provider、Human Delivery、取消清理、OFF-R3.1-01、P01 MyRole/H06 与第二租户负例全部按 D01 适用层级通过。 |
| **IM08 Memory C1** | **独立门** | 私有 Tenant×Agent、reason/Resident/P01；先后顺序不由 D02 图强行批准。 |
| **IM09 Office E1** | **独立可启用子域** | Channel/Thread、Knowledge、Calendar 可分别交付；不成为 C0 的隐式依赖，排期待 Owner。 |

### 5.1 IM01 与 IM02 并行的边界

我认可并行，但必须先进行 X01/X03/X06 的字段和真实调用点审查。IM01 可以先完成空间 provision、身份/installation/grant、基础 schema 骨架和 A/B/I 的事务设计；D/E/F 实际事实表、attempt/fact 序号、原 route/receiver/context、H06 紧凑头等，不能在 IM02 的真实 Hook 契约未对齐前擅自定死。反过来，IM02 不能依赖 Host SQLite 或 Host 业务类型。

### 5.2 P01 与 H06 顺序合理

P01 由平台仓实现，H06 由 Host 消费 H04 事实；两者不应阻塞 IM03 的基础两 Agent Probe。C0 MyRole 的正式验收必须等 P01；H06 V1 正式 Host gate 依真实 D/E/F capture。此安排与冻结架构一致。

## 6. C0、三 Agent、C1/E1 评价

### 6.1 C0 范围正确

IM06 将 Organization、DM、Task、Home/actionable、MyRole、通用 Edit、取消清理和 Human Delivery 作为统一 Office C0；C0 manifest 不注册 E1 Tool/EntityType。没有将 Memory、Knowledge、Calendar、Channel 强塞进 C0。

### 6.2 真实三 Agent 验收不是脚本化 Tool 演示

D01 E2E-OFFICE-01 / IM07 要求 C/R/E 三个真实稳定 Agent，输入合成发票证据但不告诉模型答案、不指定固定 Tool 序列；Router 退回/修订、Executor 重新提交、Chief 独立终验，并以真实 Human Message/Receipt 证明交付。这个设计能区分“Agent 自主判断”与“测试脚本转发”。

E2E-HOST-01 的两个 Agent Probe 则验证通用 Host 不依赖 Office，不能拿它代替三 Agent C0。两类验收分开是正确的。

### 6.3 取消、权限与租户隔离

IM06-C2 继承 R3.1 cleanup-only 授权、不同主体报告/确认、可信外部证据、unknown 不清除、Root/Child 聚合、Home/Outbox 与 Human Delivery。第二 Tenant 同形 ID、写时/读时 ACL、Ref/搜索/计数/链接/回执负例均进入 D01。Host 进程级隔离与 Office Tenant 业务隔离分开表达，没有宣称单 Host 本身就是租户安全边界。

### 6.4 C1/E1 不形成隐式依赖

Memory 独立 App/独立业务库；Knowledge/Calendar/Channel 作为独立 E1 manifest；未启用域不注册 schema，未交付域不阻塞 C0。Owner 尚未批准 C1/E1 具体排期，D02 正确将其保留为决策。

## 7. D01 / 196 项验收与工程执行能力

D01 的 L0–L5 分层合理：纯契约和 fake provider 不能证明真实 SQLite/OS 退出；L2/L3 使用真实文件 DB/进程/Worker/故障切点；L4 证明实际 Provider wire；L5 才证明三 Agent 产品体验。故障注入矩阵覆盖 A–J、hello→initialize、E/F/G/H、I/J、DB FULL、实际资源释放和跨崩溃。用 deferred barrier/真实事件而不是固定 sleep，是正确的可重复性要求。

Catalog 结构可核对为：
- 原 142 组编号矩阵；
- 46 组 H01/H05/联合契约/专项与 Office 增量；
- 原追踪合计 188；
- PBR01–08 新增 8；
- 总计 **196 项，全部 NOT_RUN**。

每项保留原 ID、预期和归属；V01–V11、ORG、H01/SEC、K01–K06、P01 Conditions、H04 专项、H06 增量、OFF-R3.1-01 均有追踪。D01 允许一个测试覆盖多个断言，但不允许漏掉未执行子断言。这个结构足以驱动开发 Agent 逐项工作；不需要再增加一套测试计划数据库。

D02 的十份任务书有代码边界、输入依赖、交付物和退出门；任务书明确模块/API/DDL 是候选而非现有实现。IM00-07 有清晰的 G0–G5 质量门。未发现需要 Architect 先补充一个新的中央模块才能让开发 Agent 开始的缺口。

## 8. 允许直接开始与必须等待的事项

### 可以直接推进（在 Owner 授权范围内）

1. **D03 REL04：** 创建独立产品仓；这是一项单独授权动作，本轮没有执行。
2. **IM00：** 新仓创建后开始工程基线、独立 workspace/lockfile、consumer contract、ABI/SQLite 探针与 D01 harness。PBR07 完成后才关闭 G0。
3. **IM01：** IM00 基线确认后，先做数据根/双锁、身份与可信配置、A/B/I 持久模型；X01/X03/X06 对齐后与 IM02 并行。
4. **平台 IM02：** 在 AgentOrientedTUI 仓库单独工作，先做 X02–X06 公共接口评审，再扩展 Driver/Core/Runtime/Adapter；通过新 RC 和产品仓精确升级交付。
5. **IM06 纯领域部分：** 可在 IM00 后用独立业务库/fixture 做 Service/ACL/Task/Chat 纯事务，不宣称 Host/Attention 已通过。

### 必须等待相应质量门

- **IM03：** IM01 + IM02 G1、真实兼容 RC、X01–X04 接口和退出证据。
- **IM04 正式启用：** IM02 新 RC、IM03 的真实 D 确认与 P01 联验。
- **IM05 正式集成：** H04 原 D/E/F Schema 和 IM02 capture；Host 正式 Gate 依 IM03。
- **IM06 完整 Office Worker/Attention：** IM03 + IM04 + X07/X08。
- **IM07：** IM03/04/05/06 全部通过，真实 Provider + 三 Agent + Human Delivery。
- **IM08/09：** 分别由 Owner 选择交付顺序与启用范围。

## 9. 最终问题：现在能否创建 AOTUI-SuperAgent 并从 IM00、IM01 开始？

**架构准备：可以。执行授权：仍需 Owner 对 REL04 创建仓库作明确批准。**

具体建议顺序：

1. Owner 批准创建 `AOTUI-SuperAgent`（远端 owner/visibility/name 已确认后）。
2. REL04 只建立产品 workspace/lockfile/目录和精确 Registry consumer；不迁入平台源码、不迁移真实业务 DB、不复制秘密。
3. 运行 IM00，完成 Node24/ABI/SQLite/FS、产品包依赖、patch、contract scanner、harness 与 PBR07。
4. IM00 G0 通过后，IM01 与平台 IM02 按 X01/X03/X06 接口审查并行。
5. IM01/IM02 各自 G1 通过并发布/锁定兼容 RC 后，进入 IM03。

**不要把“现在可以创建仓库”理解为“现在可以直接实现完整 Host”。** 初始五个 RC 是可靠的公开依赖起点，但 Managed Driver、真实 A–J hook、P01 sidecar、H06 capture 仍需要平台侧新版本。这个边界在 D02/D03 中写得足够清楚。

## 10. 核验记录与未验证事项

### 10.1 实际仓库状态

- Git HEAD：`1532a5e7421689fc64537ec999cedc6fa07e9f31`。
- 送审 manifest 实际有 **47 个文件哈希条目，47/47 匹配**（含送审文档、冻结 H/P/A、包 metadata/lockfiles、脚本和源码基线）。
- 当前工作区有 14 个已跟踪文档修改（`+95 / -52`），另有 D03、manifest、review request 三个未跟踪文档；暂存区为空。未发现源码变更。
- 这与 manifest 声明的“文档修改前 clean”相容；不能把当前未提交文档当作 HEAD 内容。
- D01、D02、D03、Acceptance Catalog 的 SHA-256 分别为：
  - D01 `92aafafa3fde2ffaa5106c658d33f5846576c20c6aa060468d9bacbea60ea5dc`
  - D02 `1a2777e560ef7039cf6a064e8480130399fb06b084c38ae0d7ff01af5fb7c6cf`
  - D03 `6d100fec686a506f3c04c202b23a403ffbcefc7a391911b06631086487727fa0`
  - Catalog `b076a06aa2e0319f3f8e8ccc93b21635afe7a216e1e6cab7cbc34d91225972af`

### 10.2 本轮实际执行的只读核验

- 读取 D01/D02/D03、196 项索引、IM00–IM09、R2 review manifest 和 review request。
- 对 manifest 的 47 个路径逐一重算 SHA-256，全部匹配。
- 检查 D01/D02/D03/Catalog 相对 Markdown 链接，未发现失效链接。
- 检查真实 Registry 五个精确版本、dist.integrity 与 dist-tags；读取发布 verification、release-local manifest、registry consumer、patched consumer 和候选 commit bundle。
- 只读查询确认五个包的版本与 Registry integrity 可读，candidate tag 均指向送审版本；没有修改任何 tag。
- 验证 release-local manifest 为 `pass`，两次构建的五包 tarball 一致；阅读已有测试汇总和 LSP 例外记录。
- 验证候选 metadata commit `ec3f89b463832812fc793668ca54a558ae79eb20` 的父提交为当前基线 `1532a5e7421689fc64537ec999cedc6fa07e9f31`；bundle 可验证，patch 为 13 个 metadata/license 文件变更。该候选 commit 目前未合入/推送平台仓。

### 10.3 未执行或不能宣称通过

- 没有重跑 1,729 个包测试、旧 Host 1,233、Adapter integration 68、contracts 15/15；这些数字来自已有证据。
- 没有执行 `pnpm check`、构建、Registry consumer install 或 TypeScript 编译作为本轮新测试。
- 没有执行 npm install 重现 full-packument 404；本轮 `npm view <package> versions` 只读查询成功，不等于 npm install 问题已解决。
- 没有重新编译 IDE 原生 LSP Go 源码；已有二进制 SHA-256 与冻结 Profile 相同，IDE TS rebuild 成功，Go 源码编译仍未证明。
- 没有验证 better-sqlite3 在最终目标 Node/ABI/OS/FS 下的真实锁与崩溃行为；留 IM00/IM01。
- 没有创建新仓库、执行真实产品 clone、运行 IM00–IM09、Managed Host、P01、Office、Memory 或三 Agent E2E。
- 当前所有 196 项验收仍为 NOT_RUN；计划通过不等于代码实现或产品验收通过。

## 11. 最终建议

**Astra 裁定：APPROVE WITH CONDITIONS。**

实施计划具备启动条件；可以由 Owner 授权创建独立仓库，随后开始 IM00。IM00 G0 通过后，IM01 与平台 IM02 按公开接口合同并行。初始五包依赖、pnpm 选择和发布验证不构成阻塞。

四项 P2 按本报告处理即可，不要求重写 D01/D02/D03 或增加新架构：
- 发布候选 commit 在下一 RC 前完成源码溯源合并；
- IM00/IM01 实证目标 Node/ABI/SQLite/FS；
- npm CLI 异常记录为非阻塞兼容待办；
- 产品仓精确锁版本并显式应用 Driver patch。

**本轮没有授权或执行发布、dist-tag 修改、建仓、文件迁移或实现。**
