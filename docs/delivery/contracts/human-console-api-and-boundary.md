# Human Console 物理隔离边界与 C0 API / 状态契约

- **状态**：开工前契约收口冻结候选稿（对应任务 `#AOTUI_SuperAgent:#15`）
- **责任人**：`@AOTUISuperAgent_Neon`（统筹：`@AOTUISuperAgent_Carbon` `#12`；服务端配套契约：`@AOTUISuperAgent_Astra` `#14` `docs/delivery/contracts/x01-x07-x08-host-office-contracts.md`；平台执行屏障契约：`@AOTUISuperAgent_Sol` `#13` `docs/delivery/contracts/x02-x06-platform-contracts.md`）
- **适用范围**：C0（Human Console 首版必保）
- **上游权威基线**：`H01–H06`、`P01`、`A00–A03`、`D05`（`docs/delivery/05-human-console-architecture.md`）、`D06`（`docs/delivery/06-human-console-journeys-and-wireframes.md`）、`docs/delivery/human-console-owner-alignment.md`（HC-01–HC-09）、`apps/human-console/ARCHITECTURE.md`
- **变更约束**：本契约不修改任何已冻结 `H/P/A` 原文或根 `package.json`；正式启动 `apps/human-console` 代码开发时作为硬性工程与联调门禁。

---

## 1. Electron 与 Node 24 后端的物理隔离与依赖边界纪律

本节根治“Electron 内置 Node ABI 与系统 Node 24 `better-sqlite3` 双 ABI 冲突”及“前端引入 `jsdom`/`happy-dom` 破坏根 Workspace 锁定”两类工程摩擦。

### 1.1 双进程物理拓扑（纯 Loopback HTTP + SSE 客户端）

本地单机运行采用严格的**两进程物理分离**：

```mermaid
flowchart LR
  subgraph Electron["apps/human-console (Electron Client — 零原生 SQLite)"]
    R["Renderer (React UI + HumanApiClient)"]
    P["Preload (contextBridge 白名单)"]
    M["Electron Main (窗口 / 生命周期 / 托盘)"]
    R <-->|"受控 IPC"| P
    P <-->|"受控 IPC"| M
  end

  subgraph Daemon["Node 24 LTS Local Backend Daemon (受可信父启动器监管)"]
    API["LocalHumanApiServer (127.0.0.1 HTTP + SSE /api/v1)"]
    HOST["SuperAgentHost (H01–H06)"]
    OFF["OfficeService (A00–A03)"]
    API --> HOST
    API --> OFF
    OFF -->|"单向 requestAttention"| HOST
    HOST -.->|"单向 onAppInstanceReleased"| OFF
  end

  subgraph SQLite["三库独立 SQLite (仅 Node 24 进程唯一持锁)"]
    HDB[("host.sqlite (EXCLUSIVE + WAL)")]
    ODB[("office.sqlite (WAL + BEGIN IMMEDIATE)")]
    MDB[("C1 memory.sqlite (Tenant x Agent 独立)")]
  end

  R -->|"127.0.0.1 HTTP + SSE (/api/v1)"| API
  HOST --> HDB
  OFF --> ODB
  HOST -.-> MDB
```

核心隔离纪律：
1. **唯一原生数据库宿主**：全部 `better-sqlite3@13.2.0` 原生调用与三库 SQLite 锁边界由独立运行的 **Node 24 LTS 本地守护进程**（受可信父启动器监管）独占承担；Electron 进程永不针对自身 Node ABI 重新编译或加载 `better-sqlite3`。
2. **纯网络客户端边界**：`apps/human-console` 与后端的唯一数据通道是 `127.0.0.1` loopback 上的 `HTTP + SSE`（`/api/v1`）。严禁通过共享内存、临时 SQLite 旁路直读、文件系统嗅探或直连 Host 内部类的方式绕过 Local Human API。

### 1.2 硬性依赖禁令（Main / Preload / Renderer 全栈适用）

`apps/human-console` 的 `package.json`（含 `dependencies`、`devDependencies`、`optionalDependencies`、`peerDependencies`）以及全部源码（Main / Preload / Renderer / 测试脚本）**严禁直接或传递依赖**以下任何包或路径：

| 禁止类别 | 明确禁止项 | 违背后果 |
| --- | --- | --- |
| 原生数据库驱动 | `better-sqlite3` 及任何 SQLite/原生数据库绑定 | 触发 Electron/Node 24 双 ABI 崩溃或绕过 `X01`/`X08` 锁纪律 |
| 本地后端与业务包 | `@aotui/super-agent-host`、`@aotui/office-app`、`@aotui/system-memory` | 破坏物理进程边界，泄漏内部状态与私钥路径 |
| AOTUI 平台五包 | `@aotui/core`、`@aotui/sdk`、`@aotui/runtime`、`@aotui/agent-driver`、`@aotui/agent-driver-adapter` | 前端无权直接构造 Desktop/Worker/Driver 或篡改版本锁定 |
| 磁盘数据库与锁文件 | 任何 `.sqlite`、`.sqlite-wal`、`.sqlite-shm`、`owner.lock.sqlite`、`space.identity`、Host 私有密钥文件的直接路径读写 | 破坏 H04/H05 单主连接与密钥最小暴露边界 |

**正式开工时的自动静态守卫（CI / `check` 必跑门禁）**：
1. **依赖图零出现校验**：执行 `pnpm --filter @aotui/human-console list --depth Infinity --json`，断言上述全部禁止包名在直接及传递依赖树中出现次数严格等于 `0`。
2. **源码静态导入校验**：扫描 `apps/human-console/src/**` 与 `apps/human-console/electron/**`，禁止出现针对上述禁止包的 `import`/`require` 及 `.sqlite` 文件访问路径。

### 1.3 Electron Main / Preload / Renderer 安全边界

1. **`BrowserWindow.webPreferences` 强制锁定**：
   - `contextIsolation: true`
   - `nodeIntegration: false`
   - `sandbox: true`
   - `webSecurity: true`
2. **Preload 最小白名单**：仅通过 `contextBridge.exposeInMainWorld('humanConsoleBridge', ...)` 暴露最小必要能力：
   - 获取由可信启动器注入的后端连接配置（`apiBaseUrl`，强制校验为 `http://127.0.0.1:<port>/api/v1`；以及可选的本机进程级认证头，不暴露系统其他环境变量或 Model API Key）；
   - 窗口控制与本地外观偏好（最小化/最大化/关闭、macOS vibrancy 模式）；
   - 受控外部链接打开（仅允许 `https://` / `http://` 经安全校验后交由 `shell.openExternal`，拦截 `file:` / `javascript:` / `data:`）。
3. **Markdown 与内容渲染安全**：Task Brief、Submission、Review 反馈、Chief 对话与只读审计会话均使用严格无原始 HTML 注入的安全 Markdown 渲染器（禁用 raw HTML passthrough 与 `dangerouslySetInnerHTML`），防止恶意 Agent 输出或外部文档触发 XSS。
4. **Loopback 强约束**：客户端 HTTP/SSE 发起层强制校验目标主机仅为 `127.0.0.1`（或明确绑定 loopback 地址），拒绝向公网或局域网非 loopback 地址发送任何控制请求或 `apiKey`。

### 1.4 根 Workspace 工程保护与双层测试策略

当前根 `package.json`（`aotui-superagent@0.1.0`）与 `super-agent-host/package.json` 已确立以下硬基线，前端接入**严禁破坏**：

| 保护项 | 现有精确锁定值 | 前端接入保护规则 |
| --- | --- | --- |
| Node 与包管理器 | `engines.node: ">=24.0.0 <25"`、`packageManager: "pnpm@10.15.1"` | 保持不变；后端守护进程与测试命令运行于 Node 24 |
| `pnpm-workspace.yaml` | `super-agent-host`、`apps/*` | `apps/human-console` 自然归入 `apps/*`，无需修改 workspace 根路径 |
| 平台五包 + SQLite 锁定 | `@aotui/core@0.2.0-rc.1`、`@aotui/sdk@0.11.0-rc.1`、`@aotui/runtime@9.0.0-rc.1`、`@aotui/agent-driver@0.3.2`、`@aotui/agent-driver-adapter@0.6.0-rc.1`、`better-sqlite3@13.2.0` | 前端不引用、不升级、不覆盖这六个精确版本 |
| `pnpm.patchedDependencies` | `"@ai-sdk/provider-utils@4.0.65": "patches/provider-utils-4.0.65.patch"` | 原样保留 |
| `pnpm.overrides` | `"picomatch": "4.0.4"`、`"rollup": "^4.60.1"`、`"brace-expansion@2.0.2": "2.0.3"`、`"brace-expansion@1.1.12": "1.1.13"`、`"esbuild": "^0.25.11"`、**`"vitest>jsdom": "-"`、`"vitest>happy-dom": "-"`** | **严禁删除或覆盖**；尤其是禁用 `jsdom` / `happy-dom` 的规则必须完整保持 |

**正式开工时的 `pnpm.onlyBuiltDependencies` 放行约定**：
- 当前根配置为 `["better-sqlite3", "esbuild"]`。
- 正式启动 `apps/human-console` 工程搭建时，经统筹人核查后向 `pnpm.onlyBuiltDependencies` 追加 `"electron"`（用于拉取 Electron 预编译二进制，不触碰 `better-sqlite3` 的 Node 24 编译产物）。
- **原生 macOS 26 液态玻璃放行约定**：采用 `electron-liquid-glass@1.1.1`（`Meridius-Labs/electron-liquid-glass`）作为 Electron 主进程的原生 `NSGlassEffectView` 窗口桥接层。该包随包附带 `darwin-arm64` / `darwin-x64` 预编译 N-API 二进制（`node-gyp-build` 加载，零本机 C++ 编译、仅在 Electron 主进程加载，绝不触碰 Node 24 后端 `better-sqlite3` ABI 137）；仅调用其公开稳定的 `addView` 接口（禁用 `unstable_*` 私有实验方法），并在旧版 macOS 自动降级为原生 `NSVisualEffectView`、在系统开启“降低透明度”时自动增强底面对比度。

**双层测试分层纪律（严禁绕过 `jsdom`/`happy-dom` 禁令）**：
1. **Layer A — Node 环境 Vitest 纯逻辑契约测试（`environment: 'node'`）**：
   - 完全兼容根 `pnpm.overrides` 的 `"vitest>jsdom": "-"` / `"vitest>happy-dom": "-"`；
   - 覆盖：`HumanApiClient` HTTP/SSE 协议解析与错误映射、幂等键与建司 `unknown` 续建状态机、`switchTenant` 原子 `AbortController.abort()` 与缓存隔离、SSE 序列断层/换 `streamEpoch` 全量重查、Chief 主入口与浮窗互斥状态机、§3 全部枚举到中文文案与 `Needs You` 判定的确定性快照测试、按 `tenantId` 隔离的本地 Pin 存储逻辑。
2. **Layer B — Electron 真实 Chromium 窗口端到端验证（Playwright `_electron` / 真实渲染窗口）**：
   - 在真实 Electron 窗口中验证首启配模型 → 建司引导、飞书式全宽布局与可拖拽/可 Pin Chief 浮窗、真实 SSE 失效更新、多公司切换防串租户、以及 30 秒无后端日志卡点定位闭环；
   - 严禁以新增 `jsdom`/`happy-dom` 或修改根 `pnpm.overrides` 替代真实窗口验证。

---

## 2. `HumanApiClient` C0 完整 TypeScript 接口与 DTO 契约

本节全部路径、字段名、幂等规则及枚举与服务端契约 `#14`（`docs/delivery/contracts/x01-x07-x08-host-office-contracts.md`）保持 1:1 严格对齐。

### 2.1 通用传输、错误信封、幂等与分页基元

- **Base URL**：`http://127.0.0.1:<port>/api/v1`
- **编码**：请求与响应均为 `application/json; charset=utf-8`（SSE 为 `text/event-stream; charset=utf-8`）。
- **时间与标识**：所有时间戳为 ISO 8601 UTC 字符串（`IsoUtcString`，形如 `2026-12-10T12:00:00.000Z`）；所有业务 ID 与游标 `cursor` 为不透明字符串；序列号 `seq` 为非负安全整数（`Number.isSafeInteger`）。
- **幂等写规则**：所有写操作（`POST`）必须在请求体携带客户端生成的 `operationKey`（UUID v4 / ULID）。同一 `operationKey` + 相同规范业务参数重复提交时服务端幂等返回原结果；同一 `operationKey` + 不同业务参数返回 `409 IDEMPOTENCY_CONFLICT`。
- **错误状态码与信封**：错误响应体至少为 `{ error: { code, message } }`；参数校验错误 `400`，无权或跨租户不可见对象按入口统一返回 `403` 或 `404`（不泄露跨租户对象存在性），版本冲突或同键异参冲突 `409`，后端/存储暂不可用 `503`；网络断连严禁由客户端直接判定写入失败（需用原 `operationKey` 对账或重发）。
- **只读零副作用规则**：所有 `GET` 接口必须严格只读，不修改业务状态、不修改 Agent `lastReadSeq`/订阅、不推进建司阶段、不自动唤醒休眠 Agent。

```ts
export type IsoUtcString = string;

export type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'CONFLICT'
  | 'REVISION_CONFLICT'
  | 'IDEMPOTENCY_CONFLICT'
  | 'PROVISIONING_CONFLICT'
  | 'CLEANUP_SEPARATION_VIOLATION'
  | 'CLEANUP_EVIDENCE_REQUIRED'
  | 'HOST_UNAVAILABLE'
  | 'STORAGE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface ApiErrorDetail {
  code: ApiErrorCode;
  message: string;
  retryable?: boolean;
  details?: Record<string, unknown>;
}

export interface ApiErrorResponse {
  error: ApiErrorDetail;
}

export interface RequestOptions {
  /** 用于 switchTenant 原子中止或视图卸载取消在途请求 */
  signal?: AbortSignal;
}

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
  prevCursor?: string | null;
  hasMore: boolean;
  asOf: IsoUtcString;
}
```

### 2.2 C0 完整 HTTP / SSE 路由与客户端方法 1:1 映射表

| 域 | HTTP Method & Path | `HumanApiClient` 方法 | 写幂等 / 副作用语义 | 上游依据 |
| --- | --- | --- | --- | --- |
| 首启状态 | `GET /api/v1/system/bootstrap-status` | `getBootstrapStatus(opts?)` | 只读，不唤醒 Agent | `H05 §7.1` / `GAP-H08` |
| 首启配模型 | `POST /api/v1/system/model-profiles` | `upsertModelProfile(input, opts?)` | `operationKey` 幂等；写入受保护密钥存储，不回读明文 | `H05 §7.1` / `GAP-H06(C0 边界)` |
| 幂等建司 | `POST /api/v1/companies` | `createCompany(input, opts?)` | `operationKey` 幂等；原键原参重发用于 `unknown`/中断续建 | `GAP-H08` / `A01` |
| 建司对账 | `GET /api/v1/companies/provisioning/:operationKey` | `getCompanyProvisioning(operationKey, opts?)` | **严格只读**，不触发推进或重试 | `GAP-H08` |
| 公司全景 | `GET /api/v1/tenants/:tenantId/overview` | `getCompanyOverview(tenantId, opts?)` | 只读；分域 `availability` 支撑 fail-closed | `D05 §5.3` / `HC-04` |
| Chief 消息列表 | `GET /api/v1/tenants/:tenantId/chief/messages` | `listChiefMessages(tenantId, query?, opts?)` | 只读；含根任务锚点与真实 `HumanDeliveryReceipt` | `A02 §5` / `HC-04` |
| Chief 发送消息 | `POST /api/v1/tenants/:tenantId/chief/messages` | `sendChiefMessage(tenantId, input, opts?)` | `operationKey` 幂等；正文用 `content`；`quotedContext` 不授原会话读权 | `A02` / `HC-01` |
| 审计会话列表 | `GET /api/v1/tenants/:tenantId/conversations` | `listAuditConversations(tenantId, query?, opts?)` | **只读零副作用**（不改 `lastReadSeq`、不加 Member） | `GAP-H01` / `HC-06` |
| 审计会话消息 | `GET /api/v1/tenants/:tenantId/conversations/:conversationId/audit-messages` | `readAuditMessages(tenantId, conversationId, window?, opts?)` | **只读零副作用**；支持游标与 `aroundMessageId` | `GAP-H01` |
| 任务树列表 | `GET /api/v1/tenants/:tenantId/tasks` | `listTaskTree(tenantId, filter?, opts?)` | 只读；最多两级父子树，无虚构进度 | `A03 §2` |
| 任务详情 | `GET /api/v1/tenants/:tenantId/tasks/:taskId` | `getTaskDetail(tenantId, taskId, opts?)` | 只读；含需求/提交/评审/取消清理完整证据链 | `A03 §2–§4` |
| 授予清理替代 | `POST /api/v1/tenants/:tenantId/tasks/:taskId/cleanup-grants` | `grantCleanupRole(tenantId, taskId, input, opts?)` | `operationKey` + 目标任务自身 `expectedTaskRevision` | `A03 §4.1` |
| 撤销清理替代 | `POST /api/v1/tenants/:tenantId/tasks/:taskId/cleanup-grants/:grantId/revoke` | `revokeCleanupRole(tenantId, taskId, grantId, input, opts?)` | `operationKey` + 目标任务自身 `expectedTaskRevision` | `A03 §4.1` |
| 录入人工核查 | `POST /api/v1/tenants/:tenantId/tasks/:taskId/human-verifications` | `recordHumanVerification(tenantId, taskId, input, opts?)` | `operationKey` + `expectedTaskRevision`；仅记录证据，不代签确认 | `A03 §4.2` |
| 提交清理动作 | `POST /api/v1/tenants/:tenantId/tasks/:taskId/cleanup-actions` | `submitAuthorizedCleanupAction(tenantId, taskId, input, opts?)` | `operationKey` + `expectedTaskRevision`；强校验报告者 ≠ 确认者 | `A03 §4.2` |
| 组织架构 | `GET /api/v1/tenants/:tenantId/organization` | `getOrganization(tenantId, opts?)` | C0 只读；含离任/撤权态标注 | `A01` / `D05 §6` |
| Owner 公司资料（组织增量） | `POST /api/v1/tenants/:tenantId/organization/company` | `editCompany(tenantId, input, opts?)` | 只更新名称和简介；当前 revision 与原 `operationKey` | `A01 §3.1` |
| Owner 部门简介／员工资料（AD-023） | `POST /api/v1/tenants/:tenantId/organization/text` | `editOrganizationText(tenantId, input, opts?)` | 只更新普通资料；沿用资源 revision 与人类原操作键，不改权限 | `A01 §3` |
| Owner 更换员工首次调用前的模型 | `POST /api/v1/tenants/:tenantId/organization/employees/:employeeId/initial-model` | `setInitialEmployeeModel(tenantId, employeeId, input, opts?)` | 仅已暂停、未发送、资源已释放的在职员工，保持暂停 | `H03` / `A01 §3` |
| Owner 更正部门／员工名称 | `POST /api/v1/tenants/:tenantId/organization/names` | `renameOrganization(tenantId, input, opts?)` | 仅现行显示名；同资源 revision、原键原参 | `A01 §3` |
| Owner 新增执行人（已有部门） | `POST /api/v1/tenants/:tenantId/organization/employees` | `addExecutor(tenantId, input, opts?)` | 固定 Executor 与现有两 App；原键原参恢复，已完成只回读原身份 | `A01 §3` |
| Owner 新建部门及一名主管 | `POST /api/v1/tenants/:tenantId/organization/departments` | `createDepartment(tenantId, input, opts?)` | 复用持久分配及精确回执；不自动增员或授权旧数据 | `A01 §3` |
| 员工主页 | `GET /api/v1/tenants/:tenantId/organization/employees/:employeeId` | `getEmployeeInspector(tenantId, employeeId, opts?)` | C0 只读；仅点亮 `Profile / Tasks / Chat` | `D05 §6`（策略 A） |
| Host 治理快照 | `GET /api/v1/tenants/:tenantId/governance/host` | `getGovernanceSnapshot(tenantId, opts?)` | 只读；含容量、控制态、授权、`CloseReport` | `H02 §10.2` / `H05` |
| Host 控制动作 | `POST /api/v1/tenants/:tenantId/governance/host/actions` | `executeHostControl(tenantId, input, opts?)` | `operationKey` + 可选 `expectedControlRevision`；返回真实收敛态 | `H02 §10` / `H05` |
| Watchdog 报告 | `GET /api/v1/tenants/:tenantId/governance/watchdog` | `listWatchdogReports(tenantId, query?, opts?)` | 只读受限摘要；含 `asOfSeq` 与 `coverageGaps` | `H06 §8`（W01） |
| 租户失效流 | `GET /api/v1/tenants/:tenantId/events` | `subscribeTenantEvents(tenantId, handlers, opts?)` | SSE 只读失效通知；断线/换代/跳号全量重查 | `GAP-H08` |

### 2.3 `HumanApiClient` 完整 TypeScript 接口

```ts
export interface HumanApiClient {
  // 1) 首启第一公里与建司引导（System-scoped）
  getBootstrapStatus(opts?: RequestOptions): Promise<BootstrapStatusResponse>;
  upsertModelProfile(
    input: UpsertModelProfileInput,
    opts?: RequestOptions,
  ): Promise<UpsertModelProfileResponse>;
  createCompany(
    input: CreateCompanyInput,
    opts?: RequestOptions,
  ): Promise<CompanyProvisioningResult>;
  getCompanyProvisioning(
    operationKey: string,
    opts?: RequestOptions,
  ): Promise<CompanyProvisioningResult>;

  // 2) 公司全景（Tenant-scoped）
  getCompanyOverview(
    tenantId: string,
    opts?: RequestOptions,
  ): Promise<CompanyOverviewResponse>;

  // 3) Chief 主对话与人类交付
  listChiefMessages(
    tenantId: string,
    query?: ChiefMessagesQuery,
    opts?: RequestOptions,
  ): Promise<CursorPage<ChiefMessageItem>>;
  sendChiefMessage(
    tenantId: string,
    input: SendChiefMessageInput,
    opts?: RequestOptions,
  ): Promise<SendChiefMessageResponse>;

  // 4) 全员只读审计会话（GAP-H01）
  listAuditConversations(
    tenantId: string,
    query?: AuditConversationsQuery,
    opts?: RequestOptions,
  ): Promise<CursorPage<AuditConversationSummary>>;
  readAuditMessages(
    tenantId: string,
    conversationId: string,
    window?: AuditMessagesWindowQuery,
    opts?: RequestOptions,
  ): Promise<AuditMessagesWindowResponse>;

  // 5) 两级任务树与 A03 §4 取消清理兜底
  listTaskTree(
    tenantId: string,
    filter?: TaskTreeFilter,
    opts?: RequestOptions,
  ): Promise<CursorPage<TaskTreeItem>>;
  getTaskDetail(
    tenantId: string,
    taskId: string,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse>;
  grantCleanupRole(
    tenantId: string,
    taskId: string,
    input: GrantCleanupRoleInput,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse>;
  revokeCleanupRole(
    tenantId: string,
    taskId: string,
    grantId: string,
    input: RevokeCleanupRoleInput,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse>;
  recordHumanVerification(
    tenantId: string,
    taskId: string,
    input: RecordHumanVerificationInput,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse>;
  submitAuthorizedCleanupAction(
    tenantId: string,
    taskId: string,
    input: SubmitAuthorizedCleanupActionInput,
    opts?: RequestOptions,
  ): Promise<TaskDetailResponse>;

  // 6) 组织与员工主页（C0 只读）
  getOrganization(
    tenantId: string,
    opts?: RequestOptions,
  ): Promise<OrganizationSnapshot>;
  getEmployeeInspector(
    tenantId: string,
    employeeId: string,
    opts?: RequestOptions,
  ): Promise<EmployeeInspectorResponse>;
  renameOrganization(tenantId: string, input: RenameOrganizationInput, opts?: RequestOptions): Promise<{ revision: number }>;

  // 7) Governance（Host 控制 + H06 W01 Watchdog 只读报告）
  getGovernanceSnapshot(
    tenantId: string,
    opts?: RequestOptions,
  ): Promise<GovernanceHostSnapshot>;
  executeHostControl(
    tenantId: string,
    input: HostControlActionInput,
    opts?: RequestOptions,
  ): Promise<HostControlActionResult>;
  listWatchdogReports(
    tenantId: string,
    query?: WatchdogReportsQuery,
    opts?: RequestOptions,
  ): Promise<WatchdogReportsResponse>;

  // 8) 租户级 SSE 失效订阅
  subscribeTenantEvents(
    tenantId: string,
    handlers: TenantEventHandlers,
    opts?: RequestOptions,
  ): TenantEventSubscription;
}
```

### 2.4 分域 DTO 与前端契约不变量

#### 2.4.1 首启第一公里：配置模型与幂等建司（System-scoped）

为解决 `H05 §7.1` 禁止 `process.env` 密钥回退下的空目录首次启动问题，前端启动时首先调用 `getBootstrapStatus()`，按以下确定性路径引导：
- `hostOnline === false` → 进入本地守护进程不可达降级页（明确提示排查本地 Node 24 后端，严禁假装空公司列表）；
- `hasValidModelProfile === false` → 强制优先展示首启模型配置向导（调用 `upsertModelProfile`）；
- `hasValidModelProfile === true && companies.length === 0` → 进入首次建司向导（调用 `createCompany`）；
- `companies.length > 0` → 进入上次选定或首个已就绪公司（仍保留随时新建公司入口）。

```ts
export interface ModelProfileSummary {
  profileId: string;
  configurationRevision?: number;
  label: string;
  providerId: string;
  modelId: string;
  /** 仅展示解析后的非敏感端点地址；绝不含 apiKey、token 或密钥文件路径 */
  baseURL: string | null;
  status: 'valid' | 'invalid_or_revoked';
  updatedAt: IsoUtcString;
}

export interface CompanySummary {
  tenantId: string;
  name: string;
  overview: string;
  /** 当前 Office 公司资料的 revision；旧 Host、未完成建司或 Office 资料不可读时无此字段。 */
  revision?: number;
  status: 'active' | 'provisioning_incomplete';
  createdAt: IsoUtcString;
}

export interface BootstrapStatusResponse {
  hostOnline: boolean;
  hostVersion?: string;
  hasValidModelProfile: boolean;
  /** 缺省表示不支持按角色覆盖；客户端发覆盖前向同一 Host 确认。 */
  supportsRoleModelProfileIds?: true;
  modelProfiles: ModelProfileSummary[];
  companies: CompanySummary[];
  asOf: IsoUtcString;
}

export interface UpsertModelProfileInput {
  operationKey: string;
  profileId?: string;
  label?: string;
  providerId: string;
  modelId: string;
  /** H05 §7.1 要求显式 endpoint（含官方默认端点由前端显式预填或用户输入），不可依赖隐式环境变量回退 */
  baseURL: string;
  /** 仅通过 127.0.0.1 本地请求写入受保护密钥存储；前端不持久化到 localStorage，也不提供 C0 原值回读 UI */
  apiKey: string;
}

export interface UpsertModelProfileResponse {
  profile: ModelProfileSummary;
  hasValidModelProfile: boolean;
  asOf: IsoUtcString;
}

export type ProvisioningStage =
  | 'tenant_allocated'
  | 'host_agents_bound'
  | 'office_ready';

export type ProvisioningStatus =
  | 'in_progress'
  | 'ready'
  | 'unknown'
  | 'failed';

export interface CreateCompanyInput {
  operationKey: string;
  name: string;
  overview: string;
  /** 既有公司默认模型配置；未覆盖的角色沿用它。 */
  modelProfileId: string;
  roleModelProfileIds?: Partial<Record<'chief' | 'router' | 'executor', string>>;
  employeeNames: {
    chief: string;
    router: string;
    executor: string;
  };
  /** 可选默认首部门名；省略时由服务端填充默认部门名 */
  departmentName?: string;
}

export interface CompanyProvisioningResult {
  operationKey: string;
  tenantId: string | null;
  /** 尚未达到首个已证实阶段时为 null，否则取最新已证实阶段 */
  stage: ProvisioningStage | null;
  status: ProvisioningStatus;
  error?: ApiErrorDetail | null;
  asOf?: IsoUtcString;
}
```

**首启与建司硬不变量**：
1. **C0 无密钥回读 UI**：`ModelProfileSummary` 与 `UpsertModelProfileResponse` 严禁返回 `apiKey`（连掩码前缀亦不强制依赖）；表单提交成功后前端立即清空内存中的 `apiKey` 输入框。完整凭证原值查看与轮换中心留待 `GAP-H06`。
2. **建司 `unknown` 续建纪律**：`POST /api/v1/companies` 正常可返回 `200/201` 或 `202`（处理中，携带 `status: 'in_progress'`）。若请求超时、网络断开或返回 `status: 'unknown' | 'in_progress'`：
   - 前端先调用只读 `getCompanyProvisioning(operationKey)` 对账三阶段进度；
   - 需要继续推进或重试时，**必须复用原 `operationKey` 与完全相同的原始参数重新发起 `POST /api/v1/companies`**，绝不静默生成新 `operationKey` 造成重复建司。
   - 若前端引导流程未完结即意外刷新，允许将当前未结建司的 `operationKey` + 非密钥表单参数暂存于本地草稿（绝不存 `apiKey`），待 `status === 'ready'` 或用户主动放弃后立即清除。
3. **建司按角色选模型（Owner 批准的增量）**：仅在创建新公司时可选现有可信配置。省略覆盖或传 `{}` 时，沿用原语义与原输入摘要；只允许这三个角色键。Host 在持久分配公司前验证默认和所有显式选择均存在且有可用的本地 Vault 凭证；这不等于已联系 Provider 验证。覆盖 ID 与原参数一起持久化，同键改变覆盖返回 `IDEMPOTENCY_CONFLICT`，不以新默认补齐原覆盖。续办未结覆盖请求时，如原选项已不可用，返回验证错误，不推进、不重选；已结束的原键仍可按原参读回结果。选择的是配置 ID，不是凭证副本、Provider 快照或授权。
4. **旧 Host 配对**：旧 Host 会忽略不认识的覆盖字段，客户端仅在向同一个 Host 确认 `supportsRoleModelProfileIds === true` 后发送覆盖；否则可以只读对账，但不得隐式剥掉原覆盖继续。切回旧 Host 前完成或隔离新版的未结操作。新旧入口均不提供修改在职员工模型或绕过现有权限的能力。

#### 2.4.2 公司全景 `Overview`（含分域 Fail-Closed 降级）

```ts
export type DomainAvailability = 'ok' | 'degraded' | 'unavailable';

export interface DomainSection<T> {
  availability: DomainAvailability;
  data: T | null;
  asOf: IsoUtcString;
  error?: ApiErrorDetail | null;
}

export type NeedsYouKind =
  | 'human_decision_requested'
  | 'cleanup_fallback_required'
  | 'cleanup_verification_unknown'
  | 'delivery_unknown'
  | 'agent_blocking_intervention'
  | 'watchdog_warning'
  | 'host_offline_unknown';

export interface NeedsYouItem {
  id: string;
  kind: NeedsYouKind;
  severity: 'warning' | 'critical';
  title: string;
  summary: string;
  responsibleEmployeeId?: string | null;
  responsibleEmployeeName?: string | null;
  blockingReason?: BlockingReason;
  relatedTaskId?: string | null;
  relatedConversationId?: string | null;
  relatedIncidentId?: string | null;
  occurredAt: IsoUtcString;
  /** 前端确定性深链目标 */
  targetView: 'chief' | 'tasks' | 'conversations' | 'organization' | 'governance_host' | 'governance_watchdog';
}

export interface ActiveTaskBrief {
  taskId: string;
  title: string;
  status: TaskStatus;
  assigneeId: string;
  assigneeName: string;
  reviewerId: string;
  reviewerName: string;
  cancellationCleanupStatus: CancellationCleanupStatus | null;
  deliveryStage: RootTaskDeliveryStage;
  deliveryReceipt: HumanDeliveryReceipt | null;
  childCounts: TaskChildCounts;
  dueAt: IsoUtcString | null;
  updatedAt: IsoUtcString;
}

export interface UpcomingDueItem {
  source: 'task'; // C0 仅 Task dueAt；E1 扩展 'calendar'
  taskId: string;
  title: string;
  assigneeId: string;
  assigneeName: string;
  dueAt: IsoUtcString;
  status: TaskStatus;
}

export interface RecentDeliveryItem {
  rootTaskId: string;
  title: string;
  terminalStatus: 'accepted' | 'cancelled';
  deliveryReceipt: Exclude<HumanDeliveryReceipt, null>; // 仅 status === 'delivered' 进入 Recent Deliveries
  chiefMessageId: string;
  deliveredAt: IsoUtcString;
}

export interface CompanyOverviewResponse {
  tenant: CompanySummary;
  hostOnline: boolean;
  asOf: IsoUtcString;
  sections: {
    needsYou: DomainSection<NeedsYouItem[]>;
    activePulse: DomainSection<AgentActivitySummary[]>;
    activeTasks: DomainSection<ActiveTaskBrief[]>;
    upcoming: DomainSection<UpcomingDueItem[]>;
    recentDeliveries: DomainSection<RecentDeliveryItem[]>;
  };
}
```

**责任与预览分开。** `activePulse.data[].associatedTasks` 对每位员工按 Office 当前责任一任务一条，不从员工最近 100 条记录推算；父取消的未结子任务只列实际清理人，不再计普通执行或审核。暂缓仍是责任。临期列表与 Agent 委托使用相同的未结工作口径，不改写旧截止日。应由 Owner 核对的当版 `delivery_unknown` 直接进入 `needsYou`，不受 `activeTasks` 24 条预览限制；`pending` 不作未知告警。用 `relatedTaskId` 直接打开原件，不重发。

**Overview Fail-Closed 红线（`HC-04` / `AD-024`）**：任一分域 `availability !== 'ok'` 时，前端必须在该区块渲染明确的“数据源不可用 / 降级（截至 `asOf`）”提示与具体错误摘要，**严禁将 `null` 或报错降级渲染成 `0 条待办`、`暂无告警` 或 `全部正常`**。

#### 2.4.3 Chief 主对话、真实交付回执与两段式引用分享

```ts
export type HumanDeliveryReceiptStatus = 'pending' | 'delivered' | 'unknown';

export interface HumanDeliveryReceipt {
  receiptId: string;
  rootTaskId: string;
  terminalRevision: number;
  status: HumanDeliveryReceiptStatus;
  deliveryMessageId?: string | null;
  updatedAt: IsoUtcString;
}

export interface ChiefRootTaskAnchor {
  rootTaskId: string;
  title: string;
  status: TaskStatus;
  assigneeId: string;
  assigneeName: string;
  cancellationCleanupStatus: CancellationCleanupStatus | null;
  deliveryStage: RootTaskDeliveryStage;
  /** 尚未创建真实回执时严格为 null，严禁伪造 'pending' */
  deliveryReceipt: HumanDeliveryReceipt | null;
  childCounts: TaskChildCounts;
  updatedAt: IsoUtcString;
}

export interface ChiefQuotedContextInput {
  sourceKind: 'audit_message' | 'task';
  sourceConversationId?: string;
  sourceMessageId?: string;
  sourceTaskId?: string;
  /** 仅用于展示定位，如 "与 Router-A 私聊 · msg #42" */
  sourceLabel: string;
  /** Owner 主动选中的静态摘录文本 */
  excerpt: string;
  capturedAt: IsoUtcString;
}

export interface ChiefQuotedContextSnapshot extends ChiefQuotedContextInput {
  /** 明确标注该引用仅作为当条 DM 的 Owner 分享摘录，不授予原会话持续读权 */
  accessGrantCreated: false;
}

export type ChiefMessageDispatchState =
  | 'saved'
  | 'host_accepted'
  | 'handoff_completed'
  | 'unknown';

export interface ChiefMessageItem {
  messageId: string;
  conversationId: string;
  seq: number;
  sender: {
    kind: 'human_owner' | 'agent';
    employeeId?: string | null;
    displayName: string;
  };
  content: string;
  createdAt: IsoUtcString;
  quotedContext?: ChiefQuotedContextSnapshot | null;
  linkedRootTasks: ChiefRootTaskAnchor[];
  /** 若该消息本身即某根任务的正式最终交付消息，提供绑定信息 */
  deliveredForRootTaskId?: string | null;
  /** 针对 Human 发出的消息，严格区分消息落库、Host 受理与认知交接，不混同业务完成 */
  dispatchState?: ChiefMessageDispatchState | null;
}

export interface ChiefMessagesQuery {
  cursor?: string;
  limit?: number; // 1..100
  direction?: 'before' | 'after';
}

export interface SendChiefMessageInput {
  operationKey: string;
  /** 正文字段严格命名为 content（与服务端 #14 对齐） */
  content: string;
  quotedContext?: ChiefQuotedContextInput;
}

export interface SendChiefMessageResponse {
  message: ChiefMessageItem;
  asOf: IsoUtcString;
}
```

**Owner 主动引用分享 `quotedContext` 两段式契约（`HC-01`）**：
1. **阶段一 · 草稿预览（零副作用）**：Owner 在审计阅读器或任务详情点击“引用并带给 Chief”时，前端仅把 `ChiefQuotedContextInput` 写入当前 `tenantId` 的内存草稿状态并展示可移除的引用预览卡——**不发任何网络请求、不写入数据库、Chief 不可见**。
2. **阶段二 · 明确发送（最小静态摘录落地）**：Owner 补充说明文字并主动点击发送后，前端校验 `draftTenantId === activeTenantId` 并调用 `sendChiefMessage`。服务端仅把该静态摘录写入该条 Human↔Chief DM，**绝不为 Chief 增加原私聊会话的成员资格或历史读取权限**（响应中恒为 `accessGrantCreated: false`）。
3. **Chief 主入口与浮窗互斥规则（`D05 §8.1`）**：全宽 `Chief` 主 Tab 与非 `Chief` Tab 下的悬浮 Icon / 浮窗共享同一 `['tenant', tenantId, 'chief_messages']` 查询源与草稿态；进入 `Chief` 主 Tab 时悬浮 Icon/浮窗立即隐藏，切出到其他主 Tab 时才按状态呈现。

#### 2.4.4 全员只读审计会话（`GAP-H01` + `GAP-H07`）

```ts
export type EmployeeRole = 'chief' | 'department_router' | 'executor';

export interface AuditParticipant {
  kind: 'human_owner' | 'agent';
  employeeId?: string | null;
  displayName: string;
  role?: EmployeeRole | null;
  employmentStatus?: 'active' | 'inactive' | 'revoked';
}

export interface AuditConversationSummary {
  conversationId: string;
  kind: 'dm'; // C0 仅全员 Agent DM；E1 扩展 'public_channel' | 'private_channel'
  participants: AuditParticipant[];
  latestMessageSeq: number;
  latestMessagePreview: string | null;
  latestActivityAt: IsoUtcString;
  isChiefDirect: boolean;
}

export interface AuditConversationsQuery {
  cursor?: string;
  limit?: number; // 1..100
  query?: string;
}

export interface AuditMessageItem {
  messageId: string;
  conversationId: string;
  seq: number;
  sender: AuditParticipant;
  content: string;
  createdAt: IsoUtcString;
  redacted?: boolean;
  redactionReason?: string | null;
}

export interface AuditMessagesWindowQuery {
  cursor?: string;
  direction?: 'before' | 'after';
  limit?: number; // 1..100
  aroundMessageId?: string;
}

export interface AuditMessagesWindowResponse {
  conversation: AuditConversationSummary;
  items: AuditMessageItem[];
  nextCursor: string | null;
  prevCursor: string | null;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  asOf: IsoUtcString;
}
```

**只读审计与本地 Pin 隔离纪律（`GAP-H01` / `HC-06`）**：
- `listAuditConversations` 与 `readAuditMessages` 严格只读零副作用：不加入 Member、不推进任何 Agent 的 `lastReadSeq`、不提供原私聊回复框。
- 会话列表默认按 `latestActivityAt` 静默实时排序，置顶（Pin）状态仅保存在前端本地偏好存储，**严格按 `tenantId` 命名空间隔离**：
  - 存储键规范：`human-console:v1:tenant:${tenantId}:pinned-conversations`（存储 `string[]` `conversationId` 列表），绝不跨公司共享，也不写回 Office 业务库。

#### 2.4.5 两级任务树与 `A03 §4` 取消清理兜底

```ts
export type TaskStatus =
  | 'assigned'
  | 'pending_review'
  | 'revision_requested'
  | 'accepted'
  | 'cancelled';

export type CancellationCleanupStatus = 'cleanup_pending' | 'settled';

export type ExternalEffectsAssessment = 'none' | 'settled' | 'unknown';

export type CleanupRole = 'report' | 'confirm';

export type CleanupActorRef =
  | { kind: 'agent'; employeeId: string; displayName?: string }
  | { kind: 'human_owner'; displayName?: string };

export interface TaskChildCounts {
  total: number;
  assigned: number;
  pendingReview: number;
  revisionRequested: number;
  accepted: number;
  cancelledPendingCleanup: number;
  cancelledSettled: number;
}

export interface TaskTreeItem {
  taskId: string;
  parentId: string | null;
  level: 'root' | 'child';
  title: string;
  departmentId: string | null;
  departmentName: string | null;
  assignee: AuditParticipant;
  reviewer: AuditParticipant;
  status: TaskStatus;
  currentReqVersion: number;
  latestSubmissionId: string | null;
  revision: number;
  dueAt: IsoUtcString | null;
  originMessageRef: { conversationId: string; messageId: string } | null;
  internalOnly: boolean | null;
  cancellationCleanupStatus: CancellationCleanupStatus | null;
  /** 仅 root 任务携带；child 任务为 null */
  deliveryStage: RootTaskDeliveryStage | null;
  /** 仅 Human-origin root 任务携带真实回执或 null */
  deliveryReceipt: HumanDeliveryReceipt | null;
  childCounts: TaskChildCounts;
  children?: TaskTreeItem[];
  updatedAt: IsoUtcString;
}

export interface TaskTreeFilter {
  status?: TaskStatus;
  cleanupStatus?: CancellationCleanupStatus;
  departmentId?: string;
  assigneeId?: string;
  rootOnly?: boolean;
  cursor?: string;
  limit?: number; // 1..100
}

export interface TaskRequirementVersion {
  reqVersion: number;
  briefMarkdown: string;
  reason?: string | null;
  author: AuditParticipant;
  links: string[];
  createdAt: IsoUtcString;
}

export interface TaskSubmissionVersion {
  submissionId: string;
  subVersion: number;
  reqVersion: number;
  submitter: AuditParticipant;
  resultMarkdown: string;
  evidenceLinks: string[];
  createdAt: IsoUtcString;
}

export interface TaskReviewOrChangeRecord {
  recordId: string;
  kind: 'accept' | 'revise' | 'update_requirements' | 'reassign';
  reqVersion: number;
  subVersion?: number | null;
  actor: AuditParticipant;
  feedbackOrReason?: string | null;
  fromAssignee?: AuditParticipant | null;
  toAssignee?: AuditParticipant | null;
  taskRevision: number;
  createdAt: IsoUtcString;
}

export interface CleanupGrantRecord {
  grantId: string;
  taskId: string;
  role: CleanupRole;
  originalActor: CleanupActorRef;
  substituteActor: CleanupActorRef;
  grantedBy: CleanupActorRef;
  reason: string;
  incapacityEvidence: string;
  grantedAtRevision: number;
  active: boolean;
  revokedAt?: IsoUtcString | null;
  revokedReason?: string | null;
  createdAt: IsoUtcString;
}

export interface HumanVerificationRecord {
  verificationRecordId: string;
  taskId: string;
  recordedBy: { kind: 'human_owner' };
  externalEffects: ExternalEffectsAssessment;
  conclusion: string;
  evidenceRefs: string[];
  observedTaskRevision: number;
  createdAt: IsoUtcString;
}

export interface CancellationEntry {
  entryId: string;
  phase:
    | 'cancel_request'
    | 'assignee_report'
    | 'reviewer_confirmation'
    | 'grant'
    | 'revoke';
  actor: CleanupActorRef;
  actorRole: string;
  grantId?: string | null;
  reason: string;
  externalEffects?: ExternalEffectsAssessment | null;
  partialResult?: string | null;
  links: string[];
  boundReportEntryId?: string | null;
  verificationRecordId?: string | null;
  operationKey: string;
  taskRevision: number;
  createdAt: IsoUtcString;
}

export interface TaskCancellationRecord {
  cancelledBy: CleanupActorRef;
  reason: string;
  ownCleanupConfirmed: boolean;
  waitingOnChildren: boolean;
  effectiveReportActor: CleanupActorRef | null;
  effectiveConfirmActor: CleanupActorRef | null;
  activeGrants: CleanupGrantRecord[];
  humanVerifications: HumanVerificationRecord[];
  entries: CancellationEntry[];
  /** 服务端实时计算的当前 Human Owner 可执行兜底资格与禁用原因（前端展示用，提交仍由服务端强校验） */
  humanActionEligibility: {
    canGrantReport: boolean;
    canGrantConfirm: boolean;
    canRecordVerification: boolean;
    canCancelRootUnavailableReviewer: boolean;
    canSubmitCleanupAction: ('cancel_child_cleanup' | 'assignee_report' | 'reviewer_confirmation')[];
    separationConstraintNote?: string | null;
  };
}

export interface TaskDetailResponse {
  task: TaskTreeItem;
  parentSummary: TaskTreeItem | null;
  children: TaskTreeItem[];
  requirements: TaskRequirementVersion[];
  submissions: TaskSubmissionVersion[];
  reviewsAndChanges: TaskReviewOrChangeRecord[];
  cancellationRecord: TaskCancellationRecord | null;
  asOf: IsoUtcString;
}

// A03 §4 四项取消清理兜底写请求
export interface GrantCleanupRoleInput {
  operationKey: string;
  /** 必须传入当前目标 Task（或子任务）自身的最新 revision */
  expectedTaskRevision: number;
  role: CleanupRole;
  substituteActor:
    | { kind: 'agent'; employeeId: string }
    | { kind: 'human_owner' };
  reason: string;
  incapacityEvidence: string;
}

export interface RevokeCleanupRoleInput {
  operationKey: string;
  expectedTaskRevision: number;
  reason: string;
}

export interface RecordHumanVerificationInput {
  operationKey: string;
  expectedTaskRevision: number;
  /** 前端严禁默认勾选 'settled' */
  externalEffects: ExternalEffectsAssessment;
  conclusion: string;
  evidenceRefs?: string[];
}

export interface SubmitAuthorizedCleanupActionInput {
  operationKey: string;
  expectedTaskRevision: number;
  action:
    | 'cancel_root_unavailable_reviewer'
    | 'cancel_child_cleanup'
    | 'assignee_report'
    | 'reviewer_confirmation';
  /** 每次调用必填，前端严禁默认选中 'settled' */
  externalEffects: ExternalEffectsAssessment;
  reason: string;
  partialResult?: string;
  links?: string[];
  verificationRecordId?: string;
  /** reviewer_confirmation 时绑定当前有效停止报告条目 ID */
  reportEntryId?: string;
}
```

**Task 与 `A03 §4` 前端强纪律**：
1. 严禁渲染虚构的 `in_progress` 状态或百分比进度条；只呈现真实的 `TaskStatus`、子任务计数 `childCounts` 与 `cancellationCleanupStatus`。
2. 对子任务发起清理授权、核查或动作时，`:taskId` 与 `expectedTaskRevision` 必须取该**子任务自身**的 ID 和 `revision`；冲突返回 `409 REVISION_CONFLICT` 时前端强制刷新该任务详情后由用户复核再操作。
3. 任何 `externalEffects` 表单控件初始值必须为空（未选择），严禁默认勾选 `'settled'`，并在选项旁标注 `A03 §4` 精确含义（`none`＝有依据确认未启动；`settled`＝有依据确认已终结≠已撤销；`unknown`＝存在无法确认项，保持 `cleanup_pending`）。
4. 明确展示 `reportActor !== confirmActor` 分离原则（Human 本人亦受同一任务不可自报自审的约束）；提交 `recordHumanVerification` 后界面明确说明“已登记人工核查依据，仍需合法确认者提交确认”，绝不伪装已结算。

#### 2.4.6 组织与员工主页（C0 只读 + 策略 A 零空壳）

**后续增量：Owner 公司编辑。** 团队头部仅在已就绪公司的 `CompanySummary.revision` 可用时显示编辑入口。旧 Host 不受影响；Office 不可读时保留公司 ID／建司状态，明确资料不可读，不能把初始建司资料冒作当前值。旧 POST 建司仍按其原回执重放。

```ts
interface EditCompanyInput {
  operationKey: string;
  expectedRevision: number;
  name: string;
  overview: string;
}
// editCompany(tenantId, input, opts?): Promise<CompanySummary>
```

成功返回写入回执对应的当前版本；同键同参可能读回较早的原回执，页面应重查当前组织、概览及公司列表，不拿原回执覆盖更新更晚的记录。编辑期间保留原租户与原意图；同键变参或过期 revision 各按现有错误码冲突。上面的建司资料入口不修改员工、部门或权限。

**AD-023 普通组织资料。** 可信 Owner 可写本公司部门简介或在职员工普通 Profile（非 System 指令）。`DepartmentNode` 新增可选 `overview`、`revision`；`EmployeeInspectorResponse.profile` 新增仅在在职时可用的 `profileRevision`。旧 Host 缺少版本时不显示写入口。重新读取较新版本，不用旧回执覆盖它。

```ts
interface EditOrganizationTextInput {
  operationKey: string;
  expectedRevision: number;
  target: { entity_type: 'department' | 'employee'; id: string };
  text: string;
}
// editOrganizationText(tenantId, input, opts?): Promise<{ revision: number }>
```

Tenant 取当前受信路径，主体只取已认证本机 Owner；跨租户、未知或离任对象不得写。仅变动当前普通文本，空值合法，最多 8192 UTF-8 字节。过期 revision 不推进，原键原参读原回执，原键变参冲突。错误回复不允许把草稿隐式套到另一资源。

**Owner 在首个模型请求前更换员工配置。** `GET .../organization/employees/:employeeId` 的 `profile.initialModelControlRevision?: number` 只在当前员工依现有治理暂停、无模型发送记录或旧会话内容、实际资源已释放且没有未决恢复时出现；旧 Host 省略。现有 ModelProfile 摘要的 `configurationRevision?: number` 标识配置代次，只有已知版本且可用的现有配置可选。请求 `{operationKey,expectedControlRevision,modelProfileId,expectedProfileRevision}`，成功 `{agentId,modelProfileId,controlRevision}`。原键原参先返回原回执，不重新改绑，即使其后已开跑或配置已失效；同键改参、过期配置或已经进入发送准入均拒绝。前端读取当前事实，保持暂停、不自动恢复。此路径不适用于已有模型请求的会话，不是热切换。

**Owner 明确扩大已审定知识的公司内受众。** 只在当前 `OrganizationSnapshot.supportsCompanyKnowledgeRelease === true` 时显示，公司隔离仍由可信本机会话与路由检查。已有的部门主管审核不受此能力改变。接口仅处理本公司已审定快照：
- `GET .../organization/published-knowledge`，可给 `limit` 与 `cursor`，回复 `{items,nextCursor}`。条目为 `{knowledgeId,title,departmentId,publishedVersion,audience}`。
- `GET .../organization/published-knowledge/:knowledgeId`，回复条目加 `{revision,body,sourceTasks,publishedAt}`；私有待审/工作稿与不存在同态，不从旧列表推断权限。
- `POST .../organization/published-knowledge/:knowledgeId/company-release`，输入准确 `{operationKey,expectedRevision,publishedVersion}`，回执 `{knowledgeId,publishedVersion,revision,audience:"company"}`。只可批准读过的正文、版本和受众，不编辑正文、不广播、不自动推广后续版本；未知结果保留原键、目标和版本，不保存正文为浏览器草稿。明确过期要重新读，不用新版本替换原意图。

**Owner 准备已用员工的隔离模型切换。** 员工详情可读 `profile.modelCutover?: {status:"available"|"awaiting_source_approval",controlRevision,modelProfileId,canRestore?}`；详情同时有独立的 `supportsModelCutover?: true`，用于已经失去当前资格却只回读旧操作；可用性来自当前 Host 与原配置，不把休眠当作已完成资源释放。
- 普通 `POST /api/v1/system/model-profiles` 更新共享配置时遵从 H03 的既有请求和隔离恢复保护。禁止的执行收件方变更返回 `CONFLICT`，不保存新凭据；原精确回执和非执行标签可继续。不要把新建配置或重新保存凭据理解为批准把现有业务源发送给它。
- `POST .../organization/employees/:employeeId/model-cutover` 原参 `{operationKey,expectedControlRevision,modelProfileId,expectedProfileRevision}`。原会话和事实保留归档，原收件配置先经旧真实接纳记录验证，在没有在飞、未知状态或未交接原责任时才建隔离后继。结果 `{agentId,modelProfileId,controlRevision,status:"awaiting_source_approval"}`。仍暂停，普通 Resume 不能给新配置打开既有内容。
- `POST .../organization/employees/:employeeId/model-cutover/restore` 原参 `{operationKey,expectedControlRevision}`。只有当原接收配置、原会话、授予且后继未发都可证，才能显式恢复到原会话与精确原配置，仍暂停；回执 status 为 `restored`，不自动发新请求。两路原操作只读重放均不重新变更，不接受客户端声称的静默、受权或授权来源。
- `POST .../organization/employees/:employeeId/model-cutover/validate` 仅在真实 Host 明确 `modelCutover.canValidate === true` 且目标版本仍精确、兼容的纯文本传输可验证时接受。输入 `{operationKey,expectedControlRevision,modelProfileId,expectedProfileRevision,content}`，其中 content 是 Owner 此次手动明确交给已选收件方的一段新文本，非空、最多 2048 UTF-8 字节、不含 NUL。回执 `{agentId,modelProfileId,controlRevision,status:"queued"}` 不提升控制版本，也不是实际已发；真正状态从员工详情读回，`validation.status` 分为 queued、sent-unconfirmed、answered、not-sent、rejected，只有实际接纳纯文本响应才返回 text。浏览器不持久化新正文、不自动重发；失联只核对已存事实。实际发送准入之后不能再用原恢复入口。该单次验证不恢复员工运行，不启用旧 Session、Office、Memory、App、Tool 或自动回放。

**只读单任务交接（H03 §9.3）。** `profile.modelCutover` 可给 `canHandoff:true,targetProfileRevision` 和独立 `handoff?:{status,text?}`（同验证状态词，不能混用两次结果）。只在当前明确可用时显示操作；已用的普通隔离验证只有确已回答且结算后才能继续。下列路径相对员工的 `model-cutover`：
- `GET /handoff/source/:taskId`：从现有 asAssignee/asReviewer 选择一个合格任务。返回 `{taskId,revision,reqVersion,brief,evidence:[{taskId,revision,reqVersion,brief}]}`，仅本机展示。不能把整个来源对象提交或当作许可。
- `POST /handoff/preview`：输入 `{operationKey,expectedControlRevision,modelProfileId,expectedProfileRevision,task,evidence?}`。task 和可选的单条 evidence 各为 `{taskId,revision,reqVersion,excerpt}`；excerpt 为对应当前 brief 非空连续原文，单段至多 4096 UTF-8 字节。只读、不排队；返回 `{approval,target:{profileId,configurationRevision,providerId,baseURL,modelId},system,content,budget:{estimated,inputLimit,outputReserved,contextWindow}}`。Owner 核对确切收件方和两段完整出站文本（含版本和选定片段）；未知上限、超限或过期均不出站。approval 为当前 Host 绑定原数据、目标、预算和身份的预览凭据，不是业务权限。
- `POST /handoff`：Owner 确认后，以上同一选择再带 approval 和本次 operationKey；只返回验证同形的 queued 回执。失联只通过详情读取 handoff 状态，不重新提交。内容与预览不存浏览器，修改任一选项须重新预览；只有实际接纳建议才在 handoff.text 返回。拒绝保持原权限/业务事实不变；不开放 Resume。

**Owner 更正显示名称。** 仅 `OrganizationSnapshot.canRenameOrganization === true` 且目标有当前 revision 时显示入口，缺能力的旧 Host 没有写入口。仍用原部门/员工 ID；名称为去首尾空白后非空且至多 200 UTF‑8 字节的合法文本，不能带 ASCII 控制字节。这不是普通资料写入。Owner、作用域、版本与重放规则同上；刷新当前名称，不以旧回执显示旧名称。

```ts
export interface RenameOrganizationInput {
  operationKey: string;
  expectedRevision: number;
  target: { entity_type: 'department' | 'employee'; id: string };
  name: string;
}
```

**Owner 新增执行人。** 仅 `DepartmentNode.canAddExecutor === true` 时显示入口；旧 Host 不提供此字段。请求 `{operationKey,departmentId,name,modelProfileId}`，成功 `{employeeId,agentId}`；未确认的结果允许同键原参续办，不把原操作套到新角色、部门或模型。前端可暂存这四个非密钥字段和所属 Tenant，重开时仍按原意图，明确拒绝则重新核对，不复制模型密钥或把未知结果当成功。

**Owner 新建部门。** 只在 `OrganizationSnapshot.canCreateDepartment === true` 提供按钮。请求 `{operationKey,name,routerName,modelProfileId}`，成功 `{departmentId,employeeId,agentId}`。未确认响应保留同公司、原名、原模型与原键原参，已完成回原结果，不修订旧岗位/旧授权。部门和主管同事务可见，没有半个空部门。

**Owner 审阅协调结果后提交在职执行人员调部门。** `OrganizationSnapshot.supportsExecutorTransfer?: true` 缺省不支持。可信入口 `POST .../organization/employees/:employeeId/department-transfer`，输入严格为 `{operationKey,departmentId,expectedRevision,planTaskId,expectedPlanRevision}`，回执 `{employeeId,departmentId,revision}`。只核对真正被 Chief 验收的同公司当前内部计划及其确切员工/目标部门链接，Owner 仍明确提交，不在聊天、审核或草稿中自动生效。旧版本须重读；未结责任、尚运行或无法验证旧资源释放时拒绝本次改变，不替其他工作上 Pause。重复已提交的原键在后续工作继续后仍回原回执；不信来自客户端的静默证明。

**新增员工的可信岗位工作说明。** 只有 `OrganizationSnapshot.supportsStaffingPositionBrief === true` 时，两条新增路由才接受可选 `positionBrief`。去首尾空白后非空、上限 2048 UTF-8 字节、无 NUL；未填写就省略，不改变旧请求或回执。提交含说明的新请求或重试前，要从同一本机连接重新确认当前公司的能力；旧 Host 可以忽略未知字段，因此缺能力时保留原草稿但不 POST、不删说明后暗中重试。说明加入原意图指纹；原键同参回原永久 ID，改参冲突。Owner 员工详情可在 `profile.positionBrief` 只读核对；普通 Profile 写入仍不能设置或变更此字段。在使用过这一功能的 Office 空间，旧版程序必须拒读。

**在职说明编辑仅走受信 Owner 路径。** `EmployeeInspectorResponse.profile.canEditPositionBrief?: true` 声明入口，未声明只显示资料。 `POST .../organization/employees/:employeeId/position-brief` 仅 `{operationKey,expectedRevision,positionBrief}`，返回 `{employeeId,revision}`。明确空字符串是删除该岗位补充，不触及普通 Profile、任职或安装。以当前员工资料 revision 判旧写入；运行未自然释放、需要恢复对账或没有当前授予时先不写，原键已提交仍只返回旧回执；读取最新事实而不是用历史回执改屏幕。

**新增员工时不安装个人 Memory。** 当前 Tenant 的 `OrganizationSnapshot.supportsStaffingMemoryOptOut === true` 才可把显式 `memoryEnabled: false` 交给上述两条新增路由；开启（默认）时不要发送字段，显式其他值拒绝。Office 始终安装，旧操作和旧员工原样。只在原入职操作固定选择，成功回执同前。若同时选说明和不安装，提交或重试前一次读取同时核对当前 Tenant 的两项能力；后端未确认其中任一就保留原意图而不提交，不以删除字段降级。


```ts
export interface EmployeeProfileSummary {
  employeeId: string;
  agentId: string;
  displayName: string;
  role: EmployeeRole;
  departmentId: string | null;
  departmentName: string | null;
  employmentStatus: 'active' | 'inactive' | 'revoked';
  modelProfile: ModelProfileSummary | null;
  activity: AgentActivitySummary;
}

export interface DepartmentNode {
  departmentId: string;
  name: string;
  router: EmployeeProfileSummary | null;
  executors: EmployeeProfileSummary[];
  inactiveMembers: EmployeeProfileSummary[];
}

export interface OrganizationSnapshot {
  tenant: CompanySummary;
  canCreateDepartment?: true;
  canRenameOrganization?: true;
  supportsStaffingPositionBrief?: true;
  supportsStaffingMemoryOptOut?: true;
  supportsCompanyKnowledgeRelease?: true;
  supportsExecutorTransfer?: true;
  chief: EmployeeProfileSummary | null;
  departments: DepartmentNode[];
  unassignedOrInactiveEmployees: EmployeeProfileSummary[];
  asOf: IsoUtcString;
}

export interface EmployeeInspectorResponse {
  /** C0 严格仅点亮 Profile / Tasks / Chat，不为 Desktop/Memory/Trace/Calendar 渲染空壳 */
  supportsModelCutover?: true;
  profile: EmployeeProfileSummary & {
    bioOrInstructionsSummary?: string | null;
    initialModelControlRevision?: number;
    modelCutover?: {
      status:'available'|'awaiting_source_approval'; controlRevision:number; modelProfileId:string;
      canRestore?:boolean; originalModelProfileId?:string; canValidate?:true; targetProfileRevision?:number;
      validation?:{status:'queued'|'sent-unconfirmed'|'answered'|'not-sent'|'rejected';text?:string};
    };
    positionBrief?: string;
    canEditPositionBrief?: true;
    createdAt: IsoUtcString;
  };
  tasks: {
    asAssignee: TaskTreeItem[];
    asReviewer: TaskTreeItem[];
    cleanupResponsibilities: TaskTreeItem[];
  };
  recentConversations: AuditConversationSummary[];
  asOf: IsoUtcString;
}
```

#### 2.4.7 治理：Host 控制与 `H06 W01` Watchdog 只读报告

```ts
export interface CloseReportSummary {
  resourcesReleased: boolean;
  unresolvedInvocationCount: number;
  failureCount: number;
  closedAt: IsoUtcString;
  summary?: string | null;
}

export interface AgentAppGrantStatus {
  installationId: string;
  appDefinitionId: string;
  appName: string;
  grantId: string;
  status: 'active' | 'revoking' | 'revoked';
  updatedAt: IsoUtcString;
}

export interface GovernanceAgentHostState {
  employeeId: string;
  agentId: string;
  displayName: string;
  role: EmployeeRole;
  activity: AgentActivitySummary;
  operationalControl: {
    paused: boolean;
    pauseReason?: string | null;
    controlRevision: number;
    recoveryBlocked: boolean;
    recoveryBlockReason?: string | null;
    revocationConverging: boolean;
    /** 真时不提供普通 Resume；缺省保持旧 Host 显示行为。不是新的治理操作。 */
    modelCutoverPending?: true;
  };
  appGrants: AgentAppGrantStatus[];
  lastCloseReport: CloseReportSummary | null;
  pendingAttentionCount: number;
}

export interface GovernanceHostSnapshot {
  hostOnline: boolean;
  hostEpoch: number | null;
  storageHealth: 'healthy' | 'degraded' | 'unavailable';
  capacity: {
    maxConcurrentRuns: number;
    activeRuns: number;
    queuedRuns: number;
    maxWorkers: number;
    activeWorkers: number;
    hotIdleWorkers: number;
  } | null;
  agents: GovernanceAgentHostState[];
  asOf: IsoUtcString;
}

export type HostControlActionType =
  | 'pause'
  | 'resume'
  | 'retry_close'
  | 'revoke_app_grant'
  | 'restore_app_grant'
  | 'clear_recovery_blocker';

export interface HostControlActionInput {
  operationKey: string;
  agentId: string;
  action: HostControlActionType;
  expectedControlRevision?: number;
  installationId?: string;
  grantId?: string;
  reason: string;
}

export interface HostControlActionResult {
  agent: GovernanceAgentHostState;
  asOf: IsoUtcString;
}

// H06 §8.2 W01 只读最小化报告（严禁返回完整参数、Prompt、ToolResult 正文或内部 HMAC digest）
export interface WatchdogCoverageGap {
  gapId: string;
  fromSeq: number;
  toSeq: number;
  reason: string;
  affectedScope: 'space' | 'agent';
  agentId?: string | null;
  recordedAt: IsoUtcString;
}

export interface WatchdogIncidentSample {
  operationId: string;
  requestCorrelation?: string | null;
  callOrdinal?: number | null;
  outcomeClass:
    | 'valid_success'
    | 'terminal_rejected_not_dispatched'
    | 'terminal_rejected_after_admission_or_uncertain'
    | 'terminal_failed'
    | 'unresolved_accepted'
    | 'unresolved_unknown'
    | 'intent_or_unobserved_attempt'
    | 'closed_uncertain'
    | 'insufficient_evidence';
  factVersion: number;
  safeErrorCode?: string | null;
  observedAt: IsoUtcString;
}

export interface WatchdogIncidentReport {
  incidentId: string;
  ruleVersion: string;
  patternKind: 'repeated_non_success_A' | 'reissued_while_unresolved_B';
  severity: 'notice' | 'warning';
  highestSeverity: 'notice' | 'warning';
  sealed: boolean;
  evidenceStatus: 'terminal_only' | 'unresolved' | 'evidence_reconciled' | 'incomplete';
  agentId: string;
  employeeId?: string | null;
  displayName?: string | null;
  targetInstallationRef: string;
  publicToolName: string;
  firstObservedAt: IsoUtcString;
  lastObservedAt: IsoUtcString;
  uniqueMemberCount: number;
  triggerCount: number;
  samples: WatchdogIncidentSample[];
  asOfSeq: number;
}

export interface WatchdogReportsQuery {
  cursor?: string;
  limit?: number; // 1..100
  agentId?: string;
}

export interface WatchdogReportsResponse {
  /** Watchdog V1 永远不自动干预 */
  autoInterventionEnabled: false;
  asOfSeq: number;
  committedCursorSeq: number;
  gcFloorSeq: number;
  coverageStatus: 'complete' | 'partial_with_gaps' | 'unavailable';
  coverageSummary: {
    processedCount: number | null;
    matchableCount: number | null;
    excludedCount: number | null;
    excludedReasonCounts?: Record<string, number>;
  };
  coverageGaps: WatchdogCoverageGap[];
  items: WatchdogIncidentReport[];
  nextCursor: string | null;
  hasMore: boolean;
  asOf: IsoUtcString;
}
```

**Governance 前端强纪律**：
- App 授予为 `revoking` 时只显示「撤权中」，只有当前 Host 明确给 `revoked` 才可提供原安装「恢复授权」；不是增加安装入口。
- 严禁对 `executeHostControl` 做乐观假装成功；`pause` / `revoke_app_grant` 后必须如实区分“控制门禁已拒绝新派发”与“`CloseReport.resourcesReleased === true` 旧资源已释放”。
- Watchdog 视图必须常驻只读声明，并把 `asOfSeq`、`coverageStatus`、`excludedCount` 与 `coverageGaps` 置于报告列表顶部：**0 条报告 + 存在 `coverageGaps` 或 `excludedCount > 0` 时，必须提示“仅代表可比对范围内未发现模式，不等于全量无异常”**。

#### 2.4.8 SSE 失效流与 `switchTenant` 原子切换纪律

```ts
export type TenantInvalidationResource =
  | 'overview'
  | 'chief_messages'
  | 'conversations'
  | 'tasks'
  | 'organization'
  | 'governance_host'
  | 'governance_watchdog';

/** SSE event: invalidation 的精确 JSON 载荷（与服务端 #14 完全对齐） */
export interface TenantInvalidationEvent {
  tenantId: string;
  /** 服务端单调流代际标识（守护进程重启或流重置必换新值） */
  streamEpoch: string;
  /** 该 (tenantId, streamEpoch) 内严格单调递增的安全整数 */
  seq: number;
  asOf: IsoUtcString;
  resources: TenantInvalidationResource[];
}

export type SseConnectionState =
  | 'connecting'
  | 'open'
  | 'reconnecting'
  | 'offline';

export interface TenantEventHandlers {
  onInvalidation: (event: TenantInvalidationEvent) => void;
  onConnectionStateChange?: (state: SseConnectionState, error?: Error) => void;
}

export interface TenantEventSubscription {
  close: () => void;
}
```

**SSE 断线重查与防跳号纪律**：
1. 服务端仅推送“提交后的轻量失效信号”，载荷不含消息正文、引用摘录、凭证、恢复 Note 或原始 Watchdog 证据，也不替代领域读接口；客户端收到 `invalidation` 后按 `resources` 触发对应 `['tenant', tenantId, resource, ...]` 缓存失效重拉。**客户端严禁通过统计事件条数来推断任务数或消息数**，也不将 SSE `seq`、Office `homeProjectionSeq` 与 Watchdog `asOfSeq` 混作跨库全局提交序。
2. 客户端为当前活跃连接记录 `(tenantId, streamEpoch, lastSeq)`，并利用服务端 SSE `id`（编码 `(streamEpoch, seq)`）支持同租户、同代际、有界窗口内的 `Last-Event-ID` 重连续传：
   - **首次建立订阅或断线重连成功**（`connecting -> open` / `reconnecting|offline -> open`）：立即触发当前租户已挂载视图的快照重查；**在权威快照拉取进行期间缓冲新到的 `invalidation` 并按 `resources` 合并，待首拉落盘后补查合并域**，确保窗口期提交绝不漏看；
   - 若 `event.tenantId !== activeTenantId`：静默丢弃；
   - 若 `event.streamEpoch !== lastStreamEpoch`（守护进程重启或流换代）：**旧代际的 `seq` 不参与比较**，直接以 `(event.streamEpoch, event.seq)` 重置基线并触发当前租户已挂载视图的全量重拉（full refetch）；
   - 若同一 `streamEpoch` 内 `event.seq > lastSeq + 1`（发生事件缺口或超出服务端重放窗口）：更新基线并无条件触发全量重拉；
   - 若同一 `streamEpoch` 内 `event.seq <= lastSeq`：幂等忽略。
3. SSE 处于 `reconnecting` / `offline` 时，界面顶栏显示非阻塞式“实时同步已断开，正在重连（数据截至 `<asOf>`）”，并提供手动立即刷新按钮；若既无有效回放也无可用快照，对应区域必须显示不可用态，**严禁伪装成“没有新任务”或静默在线**。

**`switchTenant(nextTenantId)` 原子切换 5 步铁律（反串租户与防竞态）**：
1. **原子中止**：立即调用旧租户共享 `AbortController.abort('tenant_switched')`，同步终止全部旧租户在途 HTTP 请求及旧 SSE 连接；
2. **代际令牌防护**：客户端递增单调 `tenantSwitchGeneration`，任何迟到异步回调或响应若 `generation !== currentGeneration` 或载荷 `tenantId !== activeTenantId` 直接丢弃；
3. **缓存键强制命名空间隔离**：全部状态/查询缓存 Key 必须以 `['tenant', tenantId, resource, ...]` 开头，严禁存在无 `tenantId` 前缀的业务缓存键；
4. **瞬态视图状态清零**：同步重置当前租户绑定的临时上下文（关闭旧 Task Detail 抽屉、清除当前选中的审计会话与 `Employee Inspector` 目标、清空或隔离未发送的 Chief `quotedContext` 预览草稿——**绝不允许把 A 公司审计摘录带入 B 公司 Chief 输入框**）；
5. **新租户冷挂载**：仅在步骤 1–4 同步完成后，为 `nextTenantId` 创建新 `AbortController`、挂载新 `subscribeTenantEvents(nextTenantId)` 并拉取新租户 Overview / 当前主 Tab 数据。

---

## 3. 真实等待 / 阻塞原因透出与 UI 状态映射表

本节消除“用户发消息后界面只有加载圈或长时间静默、必须翻后端日志才能知道卡在谁身上”的异步黑盒问题。以下全部枚举值与服务端 `#14` 保持字符级一致。

### 3.1 标准化联合类型定义

```ts
export type HostPrimaryState =
  | 'Dormant'
  | 'Activating'
  | 'Resident'
  | 'Closing'
  | 'ResourceBlocked'
  | 'OfflineUnknown';

export type ResidentSubstate =
  | 'WaitingPermit'
  | 'Running'
  | 'HotIdle';

/** 判别联合：仅 Resident 携带子态，杜绝模糊组合 */
export type HostRuntimeStatus =
  | { primary: 'Resident'; substate: ResidentSubstate }
  | { primary: Exclude<HostPrimaryState, 'Resident'>; substate?: never };

export type BlockingReason =
  | 'none'
  | 'waiting_permit'
  | 'waiting_worker_capacity'
  | 'provider_retrying'
  | 'provider_auth_or_config_error'
  | 'app_unavailable_retrying'
  | 'context_blocked'
  | 'recovery_blocked'
  | 'resource_blocked'
  | 'admin_paused'
  | 'revocation_converging'
  | 'offline_unknown';

export type RootTaskDeliveryStage =
  | 'in_execution'
  | 'cleanup_pending'
  | 'accepted_awaiting_chief_delivery'
  | 'cancelled_awaiting_chief_delivery'
  | 'delivery_pending'
  | 'delivery_unknown'
  | 'delivered';

export interface AssociatedTaskRef {
  taskId: string;
  title: string;
  relation: 'assignee' | 'reviewer' | 'cleanup_actor' | 'chief_delivery';
  status: TaskStatus;
  cancellationCleanupStatus: CancellationCleanupStatus | null;
}

export interface AgentActivitySummary {
  employeeId: string;
  agentId: string;
  displayName: string;
  role: EmployeeRole;
  employmentStatus: 'active' | 'inactive' | 'revoked';
  hostStatus: HostRuntimeStatus;
  blockingReason: BlockingReason;
  /** 服务端给出的受限非敏感可读补充信息（如错误类别、受阻安装名、安全错误码） */
  blockingDetail?: string | null;
  blockingSince?: IsoUtcString | null;
  /** 仅在瞬态退避重试类 blockingReason 时有值 */
  nextRetryAt?: IsoUtcString | null;
  pendingAttentionCount: number;
  /** 仅表达真实关联负责/待验收任务，绝不把 Host Running 伪造成“正在执行某任务” */
  associatedTasks: AssociatedTaskRef[];
  asOf: IsoUtcString;
}
```

### 3.2 Host 运行主态 / 子态 UI 映射表

| `hostStatus` | 视觉色阶 | `Overview` (`Active Pulse`) 展示文案 | `Chief` 顶栏状态条文案 | `Employee Inspector` 状态卡文案 | 真实性红线（严禁违背） |
| --- | --- | --- | --- | --- | --- |
| `Dormant` | Neutral | `已休眠`（无待办则附“待命中”；有 `pendingAttentionCount > 0` 则附“待唤醒”） | `Chief 已休眠 · 发消息后将自动唤醒` | `已休眠（无常驻执行包）` | 绝不能把 `OfflineUnknown` 或 `ResourceBlocked` 渲染成 `Dormant` |
| `Activating` | Info / Active | `正在激活环境` | `Chief 正在唤醒与装配运行环境…` | `正在冷激活（加载 Desktop 与授权应用）` | 不伪装已开始推理 |
| `Resident(WaitingPermit)` | Info / Queued | `排队等待运行许可` | `Chief 已入队 · 正在等待调度许可` | `常驻排队中 · 等待 Run Permit` | 明确与模型卡死区分 |
| `Resident(Running)` | Brand / Running | `正在运行` + 若有关联任务附 `关联任务：<标题>` | `Chief 正在思考与处理…` | `正在运行中 · 关联负责/待验收任务：<列表>` | **严禁写成“正在执行任务 X”**，只能写“正在运行 · 关联任务 …” |
| `Resident(HotIdle)` | Success / Idle | `热驻留待命` | `Chief 在线待命` | `热驻留中（已归还运行许可，可快速响应）` | 不冒充持续占算力 |
| `Closing` | Neutral / Transition | `正在安全休眠收敛` | `Chief 正在安全收尾与休眠…` | `正在关闭执行包并核验资源释放` | 收尾未确认前不提前写 `已休眠` |
| `ResourceBlocked` | Danger | `资源未释放阻塞` | `Chief 旧资源未释放 · 需治理介入` | `资源释放阻塞（旧执行资源未确认释放）` | 必须引导至 Governance 查看 `CloseReport` |
| `OfflineUnknown` | Danger / Offline | `后端离线 / 状态未知` | `本地守护进程未连接 · 无法获取 Chief 状态` | `无法连接 Host · 当前运行状态未知` | **严禁降级显示为 `已休眠` 或 `空闲`** |

### 3.3 `blockingReason` 全量 12 枚举确定性 UI 映射与 `Needs You` 判定表

> **说明**：下表中“自动置入 `Needs You`”为确定性客户端/服务端联合规则（服务端在 `overview.sections.needsYou` 产出，前端在各视图保持一致判定与高亮，确保 30 秒内无需翻日志即可定位）。

| `blockingReason` | 级别与性质 | `Overview` 卡片精确提示文案 | `Chief` 顶栏 / 对话态提示文案 | `Employee Inspector` 详情文案与行动引导 | 自动置入 `Needs You`？ |
| --- | --- | --- | --- | --- | :---: |
| `none` | 正常 | 不展示阻塞标签；按 §3.2 展示真实 `hostStatus` | 按 §3.2 展示 Chief 真实运行态 | `当前无阻塞` | **否** |
| `waiting_permit` | 正常并发排队 | `等待并发运行许可（其他员工正在运行）` | `Chief 排队中：等待并发运行许可` | `正在 FIFO 队列等待 Run Permit（受全局并发上限调度），通常自动推进，无需人工干预` | **否** |
| `waiting_worker_capacity` | 容量排队 | `等待应用工作槽位（Worker 容量已满）` | `Chief 等待应用工作槽位释放…` | `当前活跃 Worker 已达上限，正等待热闲置回收或槽位释放；可前往治理页查看容量占用` | **否**（若持续并伴随 `resource_blocked` 则由后者触发） |
| `provider_retrying` | 瞬态技术退避 | `模型接口暂态异常，自动重试中`（若有 `nextRetryAt` 附倒计时） | `Chief 模型请求暂态重试中…`（附下次重试时间） | `模型接口返回可重试错误，系统按有界退避重试中（不重复执行已派发工具）；若多次失败将转为人工阻塞` | **否**（退避耗尽转错误/阻塞时升级） |
| `provider_auth_or_config_error` | **配置/凭证阻断（高危）** | `模型凭证或配置失效，无法继续运行` | `Chief 模型配置或密钥失效 · 需修正后恢复` | `当前绑定的 ModelProfile 密钥失效、被撤销或端点不可用（Host 不回退环境变量）；请更新有效模型配置`（一键跳设置/治理） | **是（立即置入，Critical）** |
| `app_unavailable_retrying` | 瞬态应用恢复 | `业务应用暂不可用，正在退避重试` | `Chief 所需业务应用暂不可用，正在恢复…` | `目标业务应用（如 Office）启动或就绪暂态失败，系统正按有界退避重试（详情见 blockingDetail）` | **否**（退避耗尽转 `recovery_blocked`/`resource_blocked` 时升级） |
| `context_blocked` | **认知窗口阻断（高危）** | `上下文预算阻塞，无法交接新待办` | `Chief 上下文窗口受阻 · 需查看并介入` | `当前 Session 上下文超限或安全清理后仍无法纳入待办批次，系统已停止空转；请检查任务/治理状态` | **是（立即置入，Critical）** |
| `recovery_blocked` | **Host 恢复阻断（高危）** | `重启恢复受阻，已暂停自动续跑` | `Chief 异常恢复受阻 · 需人工核查` | `Host 检测到未决执行或恢复条件未满足，已 fail-closed 暂停自动激活；请前往治理页核查并解除阻塞` | **是（立即置入，Critical）** |
| `resource_blocked` | **资源释放阻断（高危）** | `旧执行资源未确认释放，已隔离等待核查` | `Chief 旧资源未释放 · 需治理页核查` | `旧执行包关闭返回 resourcesReleased=false，已保留安全栅栏防止重入冲突；请前往治理页查看 CloseReport 或重试关闭` | **是（立即置入，Critical）** |
| `admin_paused` | 管理员手动暂停 | `已被管理员暂停`（有待办时追加 `· 积压 N 项待办`） | `Chief 已被管理员暂停 · 新消息将暂存队列` | `管理员已手动暂停该员工运行（原因：<pauseReason>）；当前待办保留在队列中，可在治理页恢复` | **条件置入**：仅当 `pendingAttentionCount > 0` 或存在未结负责/待验收/待清理任务时置入（Warning）；无待办静默暂停不置入 |
| `revocation_converging` | 权限撤销收敛中 | `权限撤销收敛中（已停新派发，等待旧资源释放）` | `Chief 权限变更收敛中，暂缓新派发…` | `已生效撤权门禁并停止新工具派发，正等待在途调用收敛与旧应用关闭释放` | **否**（若释放失败转为 `resource_blocked` 则立即置入） |
| `offline_unknown` | **系统离线/未知（高危）** | `本地后端离线，无法获取运行状态` | `无法连接本地后端守护进程 · 状态未知` | `127.0.0.1 本地守护进程不可达或主库存储不可用；请检查守护进程运行态，切勿误判为已休眠` | **是（立即置入 + 全局顶部横幅，Critical）** |

### 3.4 根任务交付阶段 `deliveryStage` × `HumanDeliveryReceipt` 联合映射表

| `deliveryStage` | 合法 `deliveryReceipt` | `Overview`（Active Tasks / Recent Deliveries）文案 | `Chief` 任务锚点卡片文案 | `Task Detail` 顶部交付栏文案 | 自动置入 `Needs You`？ |
| --- | --- | --- | --- | --- | :---: |
| `in_execution` | `null` | `推进中`（同时列出当前责任人及责任人若非 `none` 的 `blockingReason`） | `执行推进中 · 责任人：<姓名>`（附阻塞原因徽标） | `任务推进中（当前状态：<TaskStatus> · 子任务完成统计）` | **否**（若责任人触发 §3.3 需介入阻塞态，由员工阻塞项进入） |
| `cleanup_pending` | `null` | `已取消 · 清理核查中` | `任务已取消 · 等待外部效果核查与结算` | `取消清理未结清（需停止报告与独立确认；当前报告/确认责任人见下）` | **条件置入（Critical）**：当 `humanActionEligibility` 提示需人类替代授权/核查或存在 `externalEffects='unknown'` 阻塞时**立即置入** |
| `accepted_awaiting_chief_delivery` | `null` | `成果已验收 · 等待 Chief 汇总交付` | `内部已验收 · 等待 Chief 向你正式交付`（附 Chief 实时运行/阻塞态） | `全部成果已验收，等待 Chief 组织最终交付消息（尚无交付回执）` | **否**（若 Chief 处于需介入阻塞态，由 Chief 阻塞项进入；**严禁伪造 `deliveryReceipt='pending'`**） |
| `cancelled_awaiting_chief_delivery` | `null` | `取消已结清 · 等待 Chief 汇报` | `取消清理已结清 · 等待 Chief 向你汇报最终结果` | `取消清理已全部结算，等待 Chief 发送最终取消交付汇报（尚无交付回执）` | **否**（同上） |
| `delivery_pending` | `{ status: 'pending', ... }` | `Chief 交付发送中` | `Chief 正在发送最终交付回执…` | `已创建交付回执（pending），等待送达确认` | **否** |
| `delivery_unknown` | `{ status: 'unknown', ... }` | `交付状态未知 · 需人工核对` | `最终交付回执状态未知 · 请核对下方消息` | `交付回执处于 unknown 状态（未能确认是否成功送达），请人工核查 Chief 会话，严禁当作已完成` | **是（立即置入，Critical）** |
| `delivered` | `{ status: 'delivered', ... }` | 进入 `Recent Deliveries`：`已交付`（新交付高亮，非未读红点） | `已正式交付`（一键定位到交付消息） | `已正式交付给老板（回执时间：<updatedAt>）` | **否** |

### 3.5 组合展示优先级与“30 秒无需翻后端日志”验收清单

当单个对象或全局同时出现多个状态信号时，前端按以下固定优先级呈现主提示（次要事实折叠入详情，不丢失）：
1. **P0 系统不可达**：`hostOnline === false` / `offline_unknown` / `storageHealth === 'unavailable'`；
2. **P1 必须人工介入阻塞**：`provider_auth_or_config_error`、`resource_blocked`、`recovery_blocked`、`context_blocked`、`delivery_unknown`、清理缺少可用责任人或外部效果 `unknown`；
3. **P2 受控暂停（有待办）**：`admin_paused`（且 `pendingAttentionCount > 0` 或有关联未结任务）；
4. **P3 收敛与瞬态等待**：`revocation_converging`、`provider_retrying`、`app_unavailable_retrying`、`waiting_worker_capacity`、`waiting_permit`；
5. **P4 常规运行与静默**：`Activating`、`Resident(Running)`、`Closing`、`Resident(HotIdle)`、`Dormant`。

**C0 可观察性硬验收清单（30 秒内无需翻后端日志必须全部直接答出）**：
1. **空目录首次启动**：打开界面 5 秒内明确看到“未配置有效模型（`hasValidModelProfile=false`）”，引导录入模型后直接进入建司；不出现无意义的空页面或隐性 `process.env` 报错。
2. **建司中途异常**：若 `POST /api/v1/companies` 遇 `unknown`，页面直接展示当前停留在三阶段中的哪一阶段（`null` / `tenant_allocated` / `host_agents_bound`），并提供“用原操作键安全续建”按钮。
3. **发消息给 Chief 后未立刻回复**：Chief 顶栏与 `Overview` 在 3 秒内清楚显示是“消息已存/等待许可（`waiting_permit`）”、“等待 Worker 槽位（`waiting_worker_capacity`）”、“模型接口退避重试中（`provider_retrying` + 下次尝试时间）”，还是“模型密钥失效（`provider_auth_or_config_error`）”。
4. **任务内部已验收但尚未收到 Chief 汇报**：`Overview` 与 Chief 任务锚点卡明确显示 `accepted_awaiting_chief_delivery`（“成果已验收 · 等待 Chief 汇总交付”）并同步给出 Chief 当前运行/阻塞态，绝不静默卡死，也绝不假称已交付。
5. **取消任务出现外部效果 `unknown` 或责任人失能**：`Needs You` 立即置顶标出缺失的报告/确认角色与任务深链；进入 `Task Detail` 后可直接执行 `A03 §4` 替代授权、人工核查录入与合规动作，全程显式展示目标子任务 `revision` 与报告/确认主体分离约束。
6. **旧资源释放失败或后端进程离线**：`Overview` 与 `Governance` 立刻呈现 `ResourceBlocked`（带 `CloseReport.resourcesReleased=false` 证据与 `retry_close` 入口）或 `OfflineUnknown` 全局离线横幅，绝不伪装成 `Dormant` 或 `0 条告警`。

### 同部门主管交接（A01 §3.3）

组织快照明确返回 `supportsRouterHandoff:true` 才显示。复用既有 Chief 对话与内部任务；不得通过通用任务 API、搜索、事件或日志分发正文。以下两项均为经认证的本机 Owner，路径 `/api/v1/tenants/:tenantId/organization/router-handoffs/:taskId`：

- GET 只读：仅精确接任人认可、Chief 验收且仍匹配现任关系的当前稿，返回 `{departmentId,taskId,taskRevision,submissionId,documentVersion,body,outgoingEmployeeId,outgoingRevision,incomingEmployeeId,incomingRevision}`。原文按不可信纯文本呈现。部门、任务或租户变化即丢弃旧预览。
- POST：提交上述字段中除 `taskId`（来自路径）及 `body`（永不由页面回写）之外的全部字段和原 `operationKey`。只回读同组标识、任务与文档版本及变更后的两名员工 revision，不返回正文。未决时只能以原键原参核对回执，不能凭超时重发新操作或按新的主管反向对调。

### 同一接收方自然换模（H03 §9.4）

- 员工档案可返回 `profile.modelSwitch = {controlRevision, switchRevision, currentProfileId, currentProfileRevision, status, targetProfileId?, reason?}`。状态为 `available | pending | blocked | applied`；选择版本从 0 开始；原因只用安全的短说明。没有这个能力时不放开入口。
- 可信 Owner 经 `POST /api/v1/tenants/:tenantId/organization/employees/:employeeId/model-switch` 提交 `{operationKey, expectedControlRevision, expectedSwitchRevision, currentProfileId, currentProfileRevision, modelProfileId, expectedProfileRevision}`。只选现有配置，不提交端点、密钥、上下文或权限。服务器校验租户、当前员工、当前控制与选择版本、双方配置及同接收方证明；旧版本拒绝。同键同参回原回执，改参冲突。
- 回执 `{status:'pending',modelProfileId}` 表示已预约，不代表已发。等待或受阻时可以新选择替换；明确选回现配置则取消等待，回 `{status:'available',modelProfileId}`。按当前档案核实生效，不靠乐观 UI 或自动重试。控制、隔离与跨接收方人工路径各自独立。
