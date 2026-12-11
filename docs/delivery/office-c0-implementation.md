# Office C0 实现与验收记录

2026-12-10 · IM06 · 对应 Raft #AOTUI_SuperAgent:#7。Office 已能让 Chief 从原私聊委托根任务，部门主管派发子任务，员工提交、按新要求修订，主管与 Chief 逐层验收，最后在原私聊收到有业务回执的正式成果。依据 C0 范围，现有 Memory 作为独立 App 按 C1 接入，频道与 Thread、Knowledge 和 Calendar 按 E1 接入。[IM06](batches/06-office-c0.md) · [D01](01-integration-acceptance.md)

## 安装与交接

- `@aotui/office-app` 的员工入口为 `dist/entry.js`，构建产出 `aoapp.json`。入口使用 SDK 声明 Root、MyRole、Home、SearchResults、OrganizationDetail、TaskDetail 与 Conversation。MyRole 和动态视图由一次 P01 发布提交。员工根据当前视图选择类型化引用，领域服务按当前身份、权限和版本再次校验操作。[员工入口](../../apps/office-app/src/entry.ts) · [视图与工具](../../apps/office-app/src/app/views.ts)
- Office 的专用 Node Worker 持有独立 SQLite WAL 连接。组织档案、私聊、任务版本、取消记录和交付事实归 Office 所有。需要通知的业务写入、原操作回执、受影响员工的发布水位及 Outbox 同事务提交。可信 Host 通过 `@aotui/office-app/service` 调用，Electron 通过 Host 的本地 Human API 取值。[服务公开入口](../../apps/office-app/src/service/index.ts) · [X07/X08 交接](contracts/x01-x07-x08-host-office-contracts.md)
- 首启先以同一个操作键调用 `provisionTenant`，再给每名员工调用 `configureInstallation`。启动员工时，`prepareWorker` 生成限定本次启动的配置，Host 把 Runtime 发现的实际 `instanceId` 交给 `bindWorkerInstance`，然后等员工打开。首帧和后续帧提交后，Office 记录当前登记、水位和 SDK 从实际提交返回的 `sourceEpoch`。Host 用 `readPublishedAttention` 将原请求和同一次实际采样关联。[Worker 登记、释放和发布](../../apps/office-app/src/service/workers.ts) · [发布协调](../../apps/office-app/src/app/application.ts)
- 原 Outbox 请求按 `createdAt` 毫秒时间和 `requestId` 排序。Host 真实持久受理后确认受理，提交满足覆盖条件的模型响应后确认交接。撤权同步使旧凭证、旧登记和待发通知失效。对同一安装代际重新授权时，`restoreInstallation` 要求原撤销的 grant 和新 grant。重启时只有当前可核对的旧资源记录可被实际释放证明更新。[持久迁移与授权事务](../../apps/office-app/src/service/database.ts) · [X07/X08 交接](contracts/x01-x07-x08-host-office-contracts.md)

## 本地验证

首轮产品仓以 Node 24.24.0 构建 Office 并生成清单，服务回归 9 项通过。独立消费者以同样的 Node 和 `better-sqlite3@13.2.0` 安装下列同批候选，Office 构建、清单生成和两份测试共 10 项通过。

| 本地候选包 | 输入 tarball SHA-256 |
| --- | --- |
| `@aotui/core@0.2.0-rc.2` | `0a366d2ae9c56d7f12c7e875ab2bc22e6aabc03ab957c824d08747855ccc4bd9` |
| `@aotui/sdk@0.11.0-rc.2` | `b7b9f41a3213aadbd485d09ca838a6ddfba14a126f48dc416a063e6cd9dc7788` |
| `@aotui/runtime@9.0.0-rc.2` | `1860b76f1c8438c49d0296bab97dd30d678de997e216a5b979d1e2bb5156e563` |

| 证据 | 本地观测 |
| --- | --- |
| 建司与私聊 | 幂等建司，同键并发发送只保存一条消息，改写同键参数报冲突。原请求可以分页确认，重启后消息和未受理请求可恢复。 |
| 员工闭环 | 启动三名真实 Runtime Worker，经真实 Turn observe/adopt 和 Ref 选择来源与下属。旧需求下的提交被拒绝，退回后重提并逐层验收。根任务和子任务分别结算，原 Chief 私聊保留同一条唯一正式回执。 |
| 取消和改派 | 根自己的核查结算后仍等待未结束的子任务。原 Worker 撤权后无法写，可信替代者只能履行授权的清理职责。外部效果未知保留待核查，独立确认后才允许正式取消交付。改派在同一任务上记录原负责人、新负责人、理由和任务版本。 |
| 读取权限和历史 | 第二租户相同局部身份不能查询第一租户任务。百条以上未读时保留近期与选定历史，已读水位停在实际观察连续区间，人类审计读取不推进员工的已读水位。 |
| 发布及恢复 | 冷启动的已受理原请求只在当前发布达到要求水位后得到覆盖证据，Office 持久的 sourceEpoch 与 Runtime 实际采样一致。失租后拒发原请求，当前物理 Worker 重登并发布后恢复。迟到发布及释放不覆盖新状态，真实前任退出可确认不存在旧 Office Worker。 |

本地业务与协议测试使用合成发票、受控 Tool 调用和本机 SQLite。补齐 B01 和 V10-EXT-02 后，正式 RC 产品仓和独立候选消费者各通过 12 项。可执行下列命令复验。[服务回归](../../apps/office-app/test/service.test.ts) · [真实 Runtime Worker 测试](../../apps/office-app/test/runtime.test.ts) · [正式 RC 发布记录](validation/managed-platform-rc.md)

```bash
pnpm build
pnpm test:run
```

### 执行员工的 Native 导航与提交

第二轮真实验收中，执行员工成功搜索两次，37 次打开请求进入 Office 后返回 `NOT_FOUND`，未出现 `submit_work`。本地重放已将打开路径和独立的版本冲突问题分开验证。真实运行的参数形状以集成记录为准。

- 员工的 Home 和 SearchResults 可发布指向同一子任务的完整 `EntityRef`。真实 Home XML 中的 `office.home.tasks[0]` 可作为 `open_detail` 的整个 `target`，并在 `refSlots` 中标记 `target`。TaskDetail 已打开时，从搜索结果选择同一任务会复用原页面。无效业务 ID 与无读权的私聊均返回同样的 `NOT_FOUND`，提示回到当前 Home 或 SearchResults 选择完整引用。隔离实验把另一已打开员工档案设为不可读，整帧保留其不可用提示和正常任务页。[页面与示例](../../apps/office-app/src/app/views.ts) · [Native 回归](../../apps/office-app/test/runtime.test.ts)
- 生产入口将提交发布为 `office-TaskDetail-submit_work`。外层 `view_id` 使用当前任务页的 XML ID，`args` 必填 `result` 和 `operation_key`。正文材料的来源编号写在成果里。实际存在且有权读取的 Office 对象可选作 `links`。错误接收页返回 `TOOL_UNAVAILABLE`，把 Ref 地址当普通值传入会在 `$.args.links[0]` 返回 `TOOL_INVALID_ARGS`。有效的 `links[0]` 解析后由 SQLite 保存为业务引用。[提交参数](../../apps/office-app/src/app/schemas.ts) · [Native 回归](../../apps/office-app/test/runtime.test.ts)
- 主管更新需求后，旧采样的合法调用到达 Office 并得到 `REVISION_CONFLICT`。修复前，紧接的采样仍看到需求 v1。Office 现在先刷新页面，再返回原冲突。修复后首次采样已看到 v2，有效的新提交进入待审。整个测试保留真实版本检查和证据写入。[发布协调](../../apps/office-app/src/app/application.ts) · [Native 回归](../../apps/office-app/test/runtime.test.ts)

### Owner 委托的根任务来源

第三轮真实验收已观察到执行员工提交和主管审核。该轮 Chief 创建的是 `internal_only` 根任务，原私聊没有关联的任务。现在 Chief 的原私聊和消息搜索会把 Owner 发出的消息 Ref 标为 `Owner message`。为 Owner 委托建根时，`create_task.origin_message` 选择实际提出委托的那条消息，用于追溯与原会话交付。公司自发的根使用 `internal_only`。主管用 `parent_task` 关联已分派给自己的根，原私聊只向会话成员开放。[页面与工具](../../apps/office-app/src/app/views.ts) · [创建参数](../../apps/office-app/src/app/schemas.ts)

真实 Native 回归同时呈现两条 Owner 消息和一条 Chief 回复。根任务显式选择第一条 Owner 消息，只有该消息出现关联任务，最终收据指向同一根任务与原私聊。缺来源、双来源、选择 Chief 自己的回复、为子任务覆盖来源均被拒绝。合法内部根保留空来源，尝试将它作为正式交付目标时被拒绝。[Native 回归](../../apps/office-app/test/runtime.test.ts)

### 两级委托的材料交接

建单与更新要求共用 `brief` 的字段说明。每一级在任务详情的要求区交付可执行的工作说明、验收标准，以及获准向同公司任务读者披露的必要材料。获准转交的记录应保留原单据编号和核对所需的具体行或值。材料不足时向委托人请求获准分享的摘录。[创建参数](../../apps/office-app/src/app/schemas.ts) · [Office 引用与权限](../apps/00-business-suite.md#32-执行时授权和引用)

Raft #AOTUI_SuperAgent:#5 的本机回归用三名真实 Runtime Worker 和固定工具调用验证。Owner 明确批准两条合成单据行用于任务，Chief 将它们写入根任务，主管从根任务详情读取原值并写入子任务。员工在子任务中读到 `PO-104 line 2` 的 12 件和 `GR-104 line 1` 的 10 件，提交了少收 2 件的核查结果及两条来源。原请求消息中的私有备注和同会话另一条私有消息均只在该私聊可见。主管与员工搜索无结果，按三个已知 ID 直接打开会话及两条消息均得到与不存在消息相同的 `NOT_FOUND`。Node 24.24.0 构建和清单生成成功，Office 的服务与 Runtime 测试共 16 项通过。[Runtime Worker 回归](../../apps/office-app/test/runtime.test.ts)

### B01 与 V10-EXT-02

- **B01 独立委托。** Chief 预置一条内部根任务并释放 Worker。主管和执行人在独立 Desktop 上完成子任务的委托、提交及验收。两台 Desktop 各自从搜索选中同一个子任务 ID，读到相同的接受决定、审核人、任务修订 3 和提交 v1。修复前，没有评语的验收只显示 `accepted`，现从持久记录显示完整决定。验收完成时审计会话列表为空。之后两人单发一条私聊，审计读回该消息，前后的任务列表完全相同。[任务页](../../apps/office-app/src/app/views.ts) · [B01 回归](../../apps/office-app/test/runtime.test.ts)
- **V10-EXT-02 主管退出。** 通过公开服务撤销主管的 Office 安装授权，并以真实 Runtime 回执确认 Worker 已释放。原凭证无法继续写任务。可信 Owner 分别授予两名在职员工根任务的停止报告职责和子任务的独立确认职责。子任务仍可进入清理，缺少独立证据的结算被拒绝。核查后，根自身先确认，继续等待子任务，直至子任务结算才合并结清。审计记录了真实替代者、各自 grant 和确认所绑定的报告与核查记录。根和子的原 assignee/reviewer 保留，替代者仅取得各自任务的清理操作，不能操作同租户的另一任务，也不能打开主管原私聊或 Owner 来源消息。[V10-EXT-02 回归](../../apps/office-app/test/runtime.test.ts) · [验收目录](03-acceptance-catalog.md)

Astra 负责实际免费 Provider 的三 Agent 自主工作、打包后的 Electron 整机、完整 D01 矩阵和最终代码审查。本记录提供 Office 领域和运行交接的本地证据，真实模型与桌面整机验收以相应集成记录为准。[IM07 联验](batches/07-c0-system-acceptance.md) · [整机验收](07-prestart-friction-resolution-and-mvp-plan.md)
