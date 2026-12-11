# 本地 Host、Office 与 Human API 的开工契约

2026-12-10 · C0 · 服务端设计交接，待实现。X01 管数据空间的所有权，X07 管旧应用实例的释放证据，X08 管 Office 业务事务。本文用 X09、X10 分别指本地人机请求和事件订阅。前后端共用同一份线上字段拼写。类型和路由均为拟实施的接口。依据见 [H02](../../host/02-scheduler-attention-lifecycle.md)、[H04](../../host/04-persistence-recovery.md)、[H05](../../host/05-security-permission.md)、[A00](../../apps/00-business-suite.md)、[D02](../02-implementation-plan.md) 与 [Owner 对控制台的裁定](../human-console-owner-alignment.md)。

## 1. 本地进程和存储所有权（X01、X08）

| 执行位置 | 负责什么 | 可访问的持久状态 |
| --- | --- | --- |
| 可信父启动器 | 从受保护的非敏感配置启动独立 Node 24 LTS 后台进程，维护 `spaceId/pairId/launchId/hostEpoch` 与真实子进程的对应关系，等待该子进程的 OS `exit` | 独立于子进程的可信启动记录。在旧进程异常时仍能保存退出事实 |
| Node 24 后台，首验版本 24.24.0 | 同一进程组合 `SuperAgentHost`、`OfficeService`、`LocalHumanApiServer`。Host 主线程拥有 Kernel、员工桌面、调度器和 Host 唯一连接。Office 把短同步数据库工作放在自己专属的执行线程，避免一次 SQLite 锁等待占住 Host 调度和续租的事件循环 | Host 与 Office 分别拥有各自的事务和连接。API 在所属服务上调用方法，Office Worker 以可信绑定访问 OfficeService |
| 每位员工的 Node Office Worker | 用该员工自己的安装、凭证和有效登记读写获准业务，向自己的桌面发布完整页面 | 多个 Worker 与 Human API 经 OfficeService 共享相应业务库。Worker、Helper 与界面均不打开 Host 文件 |
| Electron 主进程、preload、renderer | 从受控的本地启动信息取得 `127.0.0.1` 实际端口，通过 HTTP/JSON 与 SSE 访问上述后台。关闭或刷新窗口可重新连接同一后台 | Electron 的三层均无 `better-sqlite3` 或 Host、Runtime、Office 运行时依赖，无 SQLite 路径访问。只有界面偏好按租户在本地保存 |

Node 24 装载与其 ABI 匹配的原生模块。首验以本机文件系统、同一用户的可信部署、Native 工具及同一 Node 进程中的应用 Worker 为前提。一个 Tenant 代表一家公司，后端从可信配置解析 Tenant、Host 空间、Office 库与员工绑定。物理库的选择不能代替当前租户及主体检查。

| 库与作用域 | 打开方式、锁和写入纪律 | 失败时如何处理 |
| --- | --- | --- |
| `host.sqlite` 与同一空间的 `owner.lock.sqlite` | 仅 Host 主线程唯一主连接。锁库固定 `journal_mode=DELETE`、`timeout=0`，持有 `BEGIN IMMEDIATE` 长事务。主库在首次 WAL 访问**前**设置 `locking_mode=EXCLUSIVE`，使用 `journal_mode=WAL`、`synchronous=FULL`、`foreign_keys=ON`，以实际启动事务确认独占和所设参数。Host 业务事务为短同步事务 | 任一文件、锁或配对异常即停止准入。同进程治理接口、Worker、健康检查、备份程序都不能另开主库或锁库文件描述符 |
| `office.sqlite` | 同一 OfficeService 的 Worker 请求和 Human API 请求共享租户业务事实。初始化 WAL，逐连接核查 `journal_mode=WAL`、`locking_mode=NORMAL`、`synchronous=FULL`、`busy_timeout=5000`、`foreign_keys=ON`。读使用一致快照；写使用短同步 `BEGIN IMMEDIATE`，禁止 `EXCLUSIVE`。事务内无网络、发布、外部 IPC 或 `await` | 取得写锁前 `BUSY` 可带原操作键有界退避。提交结果未知时，先以原键核查回执。业务数据、操作回执、受影响员工的 `homeProjectionSeq` 及必要 Outbox 在同一提交；向 Host 的请求在提交后发送 |
| `memory.sqlite`（C1） | `Tenant × Agent` 独立文件、单活实例和独占连接，沿用已交付 Memory 的存储纪律 | 私人 Memory 不参与 Host 或 Office 的事务。本契约对 C0 没有新增 Memory 工作 |

### X01 启动、接管和关闭顺序

1. 启动器在显式初始化全新空间时建立 `space.identity`，绑定 canonical 根、`spaceId/pairId` 和两文件真实身份。既有空间先核查前任的真实退出证据。`clean`、PID 不存在、租约到期或能拿到锁均不能单独证明退出。启动器自身重启且无法重建受信的前任生命周期时，保留恢复阻塞，走 H04 §9.2 的受权离线核查。
2. 在打开任何数据库文件前，以 `lstat/stat` 核验普通文件、根路径、无别名/符号链接、`nlink=1` 和匹配的 `dev/ino`，并建立进程级唯一占位。对既有两库均使用 `fileMustExist:true`，先取得锁库长事务，再取得主库独占并核查两库配对与 schema。半初始化、文件被替换或只剩 WAL/SHM 时保留现场。
3. 两锁成立后，用可信启动记录核对 `host_runs`，提交新 `hostEpoch`，先恢复权限、控制栅栏、未决资源和原操作，再开放受理及调度。首验允许自动接管的前提是此前资源全由证实退出的子进程承载。同进程 Worker 随之消失，外部已经发出的业务效果仍可能未知。遗留独立执行器另需其真实退出证据。
4. 关闭时先封住新准入和派发，排空 Driver 与上下文，取得实际关闭报告并保存可证明的事实。永久封住旧入口，关闭主库和 IPC，最后释放锁库和进程内占位。父启动器等对应子进程真实退出后才准许后任打开已有库。`CloseHandle.wait()` 超时或完成但 `resourcesReleased=false` 时，按原所有权重取报告或由父启动器证明退出。

## 2. Office 冷释放桥接（X07、OFF-R3.1-01）

Office Helper 只能用原授权调用 `requestAttention(auth, {requestId, agentId, installationId, incarnationId, grantId})`。`auth` 由可信通道提供；Host 在提交受理记录后 ACK。正文、任务版本、登记租约与业务回执均留在 Office。可信产品组合层将 Host 的释放事实单向交给 OfficeService。通用 Host 无需访问 `office.sqlite`，Helper 无需调用 Host 管理接口。

```ts
type ReleaseScope = {
  hostEpoch: number;
  agentId: string;
  installationId: string;
  incarnationId: string;
  releasedAtMs: number;
};
type AppReleaseProof = ReleaseScope & (
  | { reason: 'close_released'; runtimeInstanceId: string }
  | { reason: 'predecessor_host_exited'; runtimeInstanceId?: string }
);
type OnAppInstanceReleased = (proof: AppReleaseProof) => Promise<void>;
```

注入点命名为 `onAppInstanceReleased(proof)`。`hostEpoch` 是被证明释放的原 Host 代际，`releasedAtMs` 为证据时间，不用于排序代际。调用者是持有受信资源记录的组合层。登记时以可信连接固化 `spaceId/launchId`、Tenant、Agent、安装及代际、实际 Runtime 实例、`registrationId` 的映射。简短回调通过该映射定位目标；这些身份不能由 App 自报、可猜 ID 或“最后一次打开的员工”补齐。`close_released` 仅在原实例的真实 `CloseReport.resourcesReleased === true` 后签发。父启动器的变体只涵盖有可信真实 OS 退出证据的前任及其同进程资源。

Office `worker_registrations` 至少保存 `tenantId, agentId, installationId, incarnationId, hostEpoch, runtimeInstanceId, registrationId, state, leaseExpiresAtMs, lastPublishedSeq, lastAttemptNo`，另存当前绑定/grant、健康状态与本次受信登记身份。服务端裁定租约是否过期，Worker 用本地单调时钟及保守裕量停止使用未核实租约；Service 重启时保留登记历史，无法核实的归入 `unverified`。每个安装代际至多一个有效登记。`state` 的 `opening / ready / invalid / released_verified` 属于单条登记；`current / unverified / verified-cold` 是 Office 据全部相关事实对**当前目标**的放行判断。两个维度分别更新。

| 事件与前置条件 | 在同一 Office 事务中的变化 | 原待发通知怎样继续 |
| --- | --- | --- |
| 首次可信绑定有“从未存在旧实例”的正向证据，或当前目标所有可采样旧实例均已真实释放 | 得出 `verified-cold`。释放记录保留原绑定、实例和登记身份 | 先做只读健康预检，在放行排序点再次核验当前授权、原请求、登记状态与目标。仍为冷时用原请求交 Host。随后新 Worker 必须先登记再读首帧 |
| Worker 在当前授权和可信实例下建立登记 | CAS 建新 `registrationId`，`opening`、有限 TTL、`lastPublishedSeq=0`。先登记及订阅，后在一致快照中读完整 Home | 已有活登记即走 `current` 路径；`opening` 或低于事件水位继续等待，不能在这里改走冷路径 |
| 当前有效登记经唯一发布队列生成完整帧，`app.publish().ok === true` | `projection_published(registrationId, attemptNo, asOfSeq)` 成功确认后才成 `ready`。尝试号有序，成功水位单调，较旧成功不能盖过较新故障。重复同一确认幂等 | 当前健康发布覆盖该事件的 `homeProjectionSeq` 后才允许热请求。已受理请求保留原 ID 继续有限重评；业务送达单独取证 |
| 超时失租、连接丢失、关闭未证实或 Worker 收到 `LEASE_EXPIRED` | 保留 `invalid` 登记与未决事实，分类 `unverified`。服务端拒绝旧登记的写与 ACK。Worker 停止正常发布并令旧投影失效；未证实的新旧实例不同时获得写资格 | 保留原 Outbox，有限退避。仅凭 TTL、PID、`close` 回调、健康预检成功或缺一条心跳都不能转冷 |
| 同一物理 Worker 恢复且当前授权、实例身份和可重登资格仍成立 | 旧登记永不复活。申请新 `registrationId`，经 `opening` 重读一致快照，用同一 Coordinator 发布最新完整帧，再发新的成功 ACK。不得倒退该实例本地已发布水位。撤权、已释放或已有更新实例时拒绝旧 Worker 重登 | 新登记健康且覆盖所需水位后恢复 `current` 热交接；旧登记迟到的续租、ACK、故障均无效，无需重放原业务写 |
| 收到 `close_released`，原空间、租户、员工、安装代际、`hostEpoch`、`runtimeInstanceId` 及受信登记映射均吻合 | 条件更新对应的非终态旧登记为 `released_verified`。重复为幂等无变化；存在新实例/新代际/新登记时保留它及其健康水位，迟到旧证明不改变当前目标为冷 | 只有当前目标已无可复用 Worker 且证据齐全才转 `verified-cold`，否则按当前有效登记照常热交接 |
| 继任 Host 持有父启动器所证实的前任 OS `exit` | 只批量结清当前可信空间内 `hostEpoch < currentHostEpoch` **且被对应退出证明实际覆盖**的遗留登记。多代须逐代可核查；本代/更高代、其他空间和外部未受管资源均不在范围 | 无可复用 Worker 时回到 `verified-cold`。作用域或实例归属不可证时保留 `unverified`，不凭整数大小制造退出证据 |

桥接可重复投递。先把可信资源事实可靠保存，再异步交给 Office；Office 提交后回 ACK。组合层对未确认的同一证明有界重投，启动/重连时可凭 H04 资源记录或受信父启动器记录重建。Office 用原归属和条件更新去重；只有更新已提交，或能证实该证明是已处理/已被取代的旧事件，才结束这次投递。暂时找不到受信映射时保留待核查。两库不合并事务，不在关闭回调里持锁等 Office。两条自动出口分别依赖“活 Worker 重新登记并健康发布”和“真实释放证据可用”。两种证据都缺失时，明确显示阻塞并保留有权核查入口。授权失效以原绑定查证，不换 `grantId` 或 `requestId` 绕过限制。

## 3. Local Human API（X09）和事件水位（X10）

接口以本地单 Owner 为前提。启动器将受控本地端点交给桌面客户端，服务端只监听 `127.0.0.1`，验证本地入口与允许的应用来源。回环地址、URL 中的 `tenantId` 或请求内自称的角色均不授管理权。系统配置、Host 治理和 Office 业务分别使用各自的可信主体与授权校验。普通 App、Helper 及模型无权调用 Human 管理入口。产品沿用既有受信入口，用户无需登录或二次认证。

HTTP 读写使用 JSON，ID 与操作键为字符串，界面时间为 ISO 8601 UTC。资源 URL、游标、订阅和链接在服务端绑定当前可访问的租户，跨租户与无权对象统一采用不泄露其存在的响应。列表分页游标绑定租户、资源、筛选与稳定排序。翻页不改读状态、业务状态或通知。全部 POST 的请求体含 `operationKey`。错误至少为 `{error:{code,message}}`；字段错误返回 400，无权/不可见按入口统一为 403 或 404，版本或同键异参冲突为 409，暂不可用为 503。已受理但业务仍待核实，回传原操作及可核查状态。网络断连不能让客户端判定写入失败。

### 首次配置与建司

| 方法与路由 | 请求 | 成功响应及服务端保证 |
| --- | --- | --- |
| `GET /api/v1/system/bootstrap-status` | 可信本地入口 | 返回 `{hostOnline,hasValidModelProfile,modelProfiles,companies,asOf,hostVersion?}`，只列非敏感配置摘要与可访问公司。`hasValidModelProfile` 要求模型、provider、显式 endpoint 和凭证引用在本地有效，不承诺外部模型此刻可用。守护进程不可连接时显示离线未知，不能合成“尚无公司” |
| `POST /api/v1/system/model-profiles` | `{operationKey,providerId,modelId,baseURL,apiKey,profileId?,label?}`。`baseURL` 显式给定，更新以 `profileId` 指定原 Profile | 返回 `{profile,hasValidModelProfile,asOf}`。`profile.profileId` 用作建司的 `modelProfileId`。受保护凭证存储先接收密钥，Host 配置只持凭证引用；新凭证可解析且配置安全提交后才标记可用。半途失败时旧可用版本继续有效，按原操作核查未完成的新版本。`apiKey` 只出现于受信写请求和受保护的密钥处理路径，不进 JSON 响应、日志、SSE、Agent 或 `process.env`；显式 endpoint/凭证缺失即报配置错。C0 提供首启写入，完整凭证管理见 GAP-H06 |
| `POST /api/v1/companies` | `{operationKey,name,overview,modelProfileId,employeeNames:{chief,router,executor},departmentName?}`；省略部门名时使用产品缺省值 | 返回下述 `CompanyProvisioningResult`。后台统一建立一个 Tenant、一个部门、Chief、Router、Executor 三名员工和各自有效 Office 安装。处理中可返回 202，已完成的重试返回原结果 |
| `GET /api/v1/companies/provisioning/:operationKey` | 原 Owner 的同一操作键 | 返回同形已确认进度。查询无写入；可信查无记录与暂时无法读取分别返回。需要接续时以原键、原参数重发 `POST /api/v1/companies` |

```ts
type CompanyProvisioningResult = {
  operationKey: string;
  tenantId: string | null;
  stage: null | 'tenant_allocated' | 'host_agents_bound' | 'office_ready';
  status: 'in_progress' | 'ready' | 'unknown' | 'failed';
  error?: ApiErrorDetail | null;
  asOf?: string;
};
```

`stage` 只向前记到已经确证的阶段。`tenant_allocated` 对应唯一 Tenant 及初始化记录。`host_agents_bound` 要求三个固定员工位的 Agent、配置和安装/授权均能从可信注册表核实，部分绑定只记子项。`office_ready` 要求 Office 核实员工、部门、主管、Chief 原始沟通入口和授权绑定，才可同时返回 `status=ready`。未能判定某次提交时保留最后已证实的 `stage`，返回 `unknown`。按原键、当前 Owner、规范化原始参数及 `(tenantId,role)` 的固定子操作核查现有对象，逐项接续。同键异参返回冲突；并发同键取得同一初始化记录，无新增第二套员工或公司。这里没有跨库事务，任一阶段都可在原业务对象上重查。只有确定的不可继续错误才记 `failed`。受保护配置不可读、绑定缺失或提交结果无法确认时保留原账。`office_ready` 允许无任务员工保持休眠，首次模型响应与建司完成分开记录。

### 六个公司域与细分端点

`ApiErrorDetail` 与下表的请求、响应类型在 [HumanApiClient 契约](human-console-api-and-boundary.md) 中给出。表中给服务端必须能举证的事实，完整 DTO 由两端按同名字段交换。

| 方法与路由 | 请求、返回及业务语义 |
| --- | --- |
| `GET /api/v1/tenants/:tenantId/overview` | `CompanyOverviewResponse`。读出 Needs You、人员实际动态、活跃任务、临期任务和正式交付。按域标出健康、更新时间及不可用原因。故障域不伪装为空或零，正常域可独立显示 |
| `GET /api/v1/tenants/:tenantId/chief/messages` | `CursorPage<ChiefMessageItem>`。`cursor?,limit?,direction?`。从该公司合法 Human↔Chief 会话读取稳定消息序列，回分页条目和后续游标。域内 `origin_message` 在线上映射为 `linkedRootTasks`，每个根锚点含 `deliveryStage,deliveryReceipt`；正式消息的 `deliveredForRootTaskId` 依据真实 `delivery_for`、终态版本和持久回执 |
| `POST /api/v1/tenants/:tenantId/chief/messages` | `SendChiefMessageResponse`。`{operationKey,content,quotedContext?}`。真实提交消息、作者、关联字段、操作回执及必要 Outbox 后返回 `{message,asOf}`。有证据时 `message.dispatchState` 可为 `saved`、`host_accepted`、`handoff_completed` 或 `unknown`，不能从发出请求推断受理或交接。`quotedContext` 只在 Owner 明确发送时作为**这一条新 DM 的摘录**持久化；服务端重新校验同 Tenant、当前 Owner 可见来源与选定范围。草稿、预览无写入，原会话成员及 Chief 对原对象的持续读权均按原 ACL。消息提交、Host 受理、业务交付是三件独立的事 |
| `GET /api/v1/tenants/:tenantId/conversations` | `CursorPage<AuditConversationSummary>`。`cursor?,limit?,query?`。返回 Owner 同租户可审计的 DM 轻量列表，按活跃度稳定排序。Pin 属界面本地偏好 |
| `GET /api/v1/tenants/:tenantId/conversations/:conversationId/audit-messages` | `AuditMessagesWindowResponse`。`cursor?,direction?,limit?,aroundMessageId?`。返回该会话获准摘要/消息窗口。与普通 Agent 成员接口分开；打开、翻页和定位均无加成员、改已读、发言或 Attention 副作用 |
| `GET /api/v1/tenants/:tenantId/tasks` | `CursorPage<TaskTreeItem>`。`status?,cleanupStatus?,departmentId?,assigneeId?,rootOnly?,cursor?,limit?`。返回有权看的根/子关系、当前责任人、版本及清理/交付状态 |
| `GET /api/v1/tenants/:tenantId/tasks/:taskId` | `TaskDetailResponse`。返回版本化要求、提交、审核/退回、子责任、`origin_message`、清理证据、允许的下一动作及当前交付状态。只读查看不触发调度 |
| `POST /api/v1/tenants/:tenantId/tasks/:taskId/cleanup-grants` | `GrantCleanupRoleInput → TaskDetailResponse`。当前 Task 的 `expectedTaskRevision,operationKey` 及受领主体、`report` 或 `confirm` 职责、原因和可核实的原责任人失能依据。按 A03 §4.1 记录当前 `grantId` 和新 revision |
| `POST /api/v1/tenants/:tenantId/tasks/:taskId/cleanup-grants/:grantId/revoke` | `RevokeCleanupRoleInput → TaskDetailResponse`。原 grant、当前 Task 的 `expectedTaskRevision,operationKey` 和原因。撤销推进版本并收回原授权；历史记录保留 |
| `POST /api/v1/tenants/:tenantId/tasks/:taskId/human-verifications` | `RecordHumanVerificationInput → TaskDetailResponse`。当前 Task 的 `expectedTaskRevision,operationKey`、核查依据、外部操作定位与人工结论。持久记录真实核查者及证据；该记录单独不结清任务 |
| `POST /api/v1/tenants/:tenantId/tasks/:taskId/cleanup-actions` | `SubmitAuthorizedCleanupActionInput → TaskDetailResponse`。当前 Task 的 `expectedTaskRevision,operationKey`、合法动作、原因、明确的 `externalEffects` 及所需报告/核查引用。由服务端据真实主体执行原 A03 `cancel_task` 规则，返回真实状态及新版本 |
| `GET /api/v1/tenants/:tenantId/organization` | `OrganizationSnapshot`。返回公司、一个或多个部门、员工和真实汇报关系。C0 只读 |
| `GET /api/v1/tenants/:tenantId/organization/employees/:employeeId` | `EmployeeInspectorResponse`。返回该员工 Profile、当前业务责任和有权读取的最近会话，以及带来源的实际运行摘要。进入员工页不打开其桌面或唤醒员工 |
| `GET /api/v1/tenants/:tenantId/governance/host` | `GovernanceHostSnapshot`。返回该租户可治理的 Agent、安装授权、当前控制和后端允许的动作，经 Host 唯一连接查询 |
| `POST /api/v1/tenants/:tenantId/governance/host/actions` | `HostControlActionInput → HostControlActionResult`。含操作键、动作及服务端当前允许的目标与版本/代际。支持 `pause, resume, retry_close, revoke_app_grant, restore_app_grant, clear_recovery_blocker`。Host 验证当前管理权限，返回 `{agent,asOf}`，由真实控制、关闭与释放事实表达结果。重新授权生成新 grant；清除恢复阻塞须先有解除原因的可信证据。暂停不取消 Office 任务，撤权必须等旧实例真实收敛 |
| `GET /api/v1/tenants/:tenantId/governance/watchdog` | `WatchdogReportsResponse`。`cursor?,limit?,agentId?`。只读返回授权范围内 W01 报告、`asOfSeq`、`coverageStatus` 及 `coverageGaps` 数组。每个 `coverageGap` 说明缺失范围/原因/影响，整体还列 `coverageSummary.excludedCount`；空报告列表不能说明所有运行正常，查看不执行治理 |
| `GET /api/v1/tenants/:tenantId/events` | `text/event-stream`，事件名 `invalidation`，字段按下节 `TenantInvalidationEvent`。 |

消息按服务端 `seq` 稳定排序，`direction` 取 `before/after`，每页 1–100 项。`CursorPage<T>` 带 `items,nextCursor,hasMore,asOf`，可带 `prevCursor`；审计定位窗口独立给出两侧游标和剩余标志。写操作的重试复用原 `operationKey`。Office 以 `(tenantId, authenticatedPrincipalId, operation_key)` 作为唯一键，HTTP 的 `operationKey` 原样映射到业务键。回执绑定动作、目标、观察版本及规范化有效参数；同一键换动作、换目标或换参数均返回冲突。返回已提交结果前再次检查当前权限。前端携带的 `expectedTaskRevision` 对应路径中的 Task 本身；操作 Child 必须使用 Child 的版本。原样重试据授权返回已确认结果，收到版本冲突后先重查，新的业务意图使用新键。人工核查、授予、撤销及确认各自留独立记录。同一 Task 的**实际报告者与实际确认者必须是不同主体**；同一人切换角色也无法双签。只有 `none` 或 `settled` 且有可核查的对应证据时才能确认。`unknown` 保留待清理。所有 Child 符合 A03 的结算条件且根自身已确认后，Chief 才有资格交付取消结果。[A03 取消清理](../../apps/03-task.md) · [A02 人类送达](../../apps/02-chat.md)

### 员工运行和人类收件分别取证

`AgentActivitySummary.hostStatus.primary` 的 Host 主态取 `Dormant | Activating | Resident | Closing | ResourceBlocked`，只有 `Resident` 才有 `hostStatus.substate`，取 `WaitingPermit | Running | HotIdle`。无法读取可信 Host 时对外表示 `OfflineUnknown`。`blockingReason` 由实际阻止下一步的控制、调度、模型或资源事实给出。一次失败并不一定意味着仍在重试；`*_retrying` 需有已安排的有限重试。

| `blockingReason` | 返回它所需的事实 |
| --- | --- |
| `none` | Host 状态可查，当下无可证阻塞；正常休眠或热空闲亦可如此 |
| `waiting_permit` / `waiting_worker_capacity` | 分别等待调度许可 / Runtime 的实际 Worker 槽位，两个计数独立 |
| `provider_retrying` / `provider_auth_or_config_error` | 已登记模型重试 / 当前可信模型配置或鉴权失败、需修复 |
| `app_unavailable_retrying` | 必需应用不可用且已有待执行的重试 |
| `context_blocked` / `recovery_blocked` / `resource_blocked` | 分别有上下文准备阻塞 / 未决恢复栅栏 / 旧物理资源或执行器释放未证实 |
| `admin_paused` / `revocation_converging` | 当前持久管理暂停 / 当前撤权正在收敛 |
| `offline_unknown` | 该公司所依赖的 Host 事实不可取得；之前的 `Running` 不能继续当作现状 |

根任务 `deliveryStage` 由 Office 对当前 `terminalRevision` 的事实推导。非终态为 `in_execution`；已取消且根或子责任未清为 `cleanup_pending`。终态可交付但尚无回执时，根据根的结论分别为 `accepted_awaiting_chief_delivery`、`cancelled_awaiting_chief_delivery`。真正的 `HumanDeliveryReceipt.status` 只有 `pending | unknown | delivered`，在该版本下分别映射为 `delivery_pending | delivery_unknown | delivered`。**尚无回执用 `null`。** “待 Chief 交付”属于任务阶段。只有能证明消息已在原 Human 会话持久可见，或外部渠道有可靠送达证明，才能标记 `delivered`。对同一根和终态版本约束唯一正式交付；普通进度消息、员工 Final 或 SSE 收到均不能替代回执。

### SSE 水位、重连和租户切换（X10）

```ts
type TenantInvalidationEvent = {
  tenantId: string;
  streamEpoch: string;
  seq: number;
  asOf: string;
  resources: Array<'overview' | 'chief_messages' | 'conversations' | 'tasks' |
    'organization' | 'governance_host' | 'governance_watchdog'>;
};
```

1. 事件仅在相应权威提交或运行事实生效后发出，载荷只含上列字段。`asOf` 是 ISO 8601 UTC 生成时间。`seq` 是**该租户、该流代际**内严格递增的安全整数。SSE `id` 编码 `(streamEpoch,seq)`，服务端在当前租户解释它。流重置、序号即将超界或后台重启则换 `streamEpoch`。流序号、Office `homeProjectionSeq`、Watchdog `asOfSeq` 各有作用域，均不充当跨库提交序号。
2. 新订阅建立后立即告知当前流与全量失效，客户端随后读取权威快照；读取期间缓冲失效，按资源合并后再查。读响应只在仍为同一租户和当前请求代际时应用，避免慢响应盖掉刚切换的公司。事件可合并，一次派单可能同时失效 tasks、overview 和 chief_messages，客户端不能数事件来推断任务数。
3. 重连携 `Last-Event-ID` 时只在同租户、同代际、仍在有界保留窗口内重放。重复 `seq` 可丢弃；跳号、超窗、代际不符或服务端无法证明覆盖时作全量失效。每次重连都重新读取实际关注的资源。服务端按源端已有持久版本/事实水位有界对账；通知遗漏或覆盖不明就发送失效重查，进程崩溃重启自动换代。心跳只说明连接存活。既无回放也无可用快照时显示不可用，不能显示“没有新任务”。
4. 切换公司时先取消旧订阅及在途 HTTP，再建立新租户的订阅，隔离缓存、游标和未发送引用。服务端检查每一条事件的租户归属和观察权限。消息正文、引用摘录、凭证、恢复 Note 与原始 Watchdog 证据都不出现在事件中。

### 交接时的可判定场景

| 场景 | 成立条件 |
| --- | --- |
| 旧 Host 仍活、锁文件被替换 / 旧 Host 已被受信启动器收割 | 前者即使能打开一个新锁库仍拒绝接管；后者只有空间配对、两锁、控制恢复均通过才激活新代际 |
| 真释放、重复释放、旧证明迟到 | 原登记按真实报告结清；重复无副作用；新实例或新登记的热帧与水位保持有效。`resourcesReleased=false` 维持未证实 |
| 心跳超时但 Worker 仍活 / Worker 随前任进程退出 | 前者旧授权登记失效，通过新登记、完整发布及 ACK 自愈；后者凭前任真实退出证据冷启。两种路径都使用原始 Outbox 与请求键 |
| 业务已写入却在回执前断开 | Office 查回原业务回执和唯一待发责任。恢复 Note 说明已知系统事实、原操作和未知效果，Agent 进当前获准应用核查 |
| 空数据初启，建司中途掉线 | 经受信首启显式配置有效 Profile，同一操作重查并续建，得到唯一一家公司和三个绑定。`ready` 后从原私聊发首个目标，凭正式回执收件 |
| Owner 审计私聊、引用给 Chief，再清理一笔外部效果未知的任务 | 打开审计页无副作用；显式发送只披露摘录。人工核查持久留据，报告与确认主体独立。动作未完成前没有正式取消交付 |
| A/B 公司含相同局部 ID，断线时切公司，或流丢一条失效 | 旧连接和旧响应不能回填新公司；按新租户/流代际重查时看见真实变更。后端不可用与真实空结果清楚区分 |

这些场景规定开工后的判定条件。本次交付是设计契约，尚无该 Host、Office 及 HTTP 服务的集成运行结果。
