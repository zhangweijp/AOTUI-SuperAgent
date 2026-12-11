# X02–X06 平台公开 TypeScript 契约

2026-12-10 · 开工前联审草案。第一节是实物核对结果。第二节至第六节是拟公开签名，调用点按 `AgentOrientedTUI@1532a5e7` 定位。第七节是正式开工后的跨仓验证顺序。冻结语义以 H02–H06 与 P01 R2 为准，工作划分与编号以 D01–D03、IM02、IM04 为准。拟议声明已用本机已安装的公开类型作内存类型检查。平台实现和跨仓运行验证仍按第七节执行。

| 接口 | 平台公开入口 | 产品消费边界 |
| --- | --- | --- |
| X02 | `@aotui/agent-driver` | 一次 Run 的许可、执行屏障和完整结算 |
| X03 | `@aotui/core/host`、`@aotui/runtime`、`@aotui/runtime/adapters` | 原调用真实派发、阶段及回执、受控关闭与资源释放 |
| X04 | `@aotui/agent-driver`、`@aotui/agent-driver-adapter` | 采样、最终编码、原请求同批响应、历史保护和受控重建 |
| X05 | `@aotui/core`、`@aotui/core/producer`、`@aotui/sdk`、Runtime、Adapter | v9 协商、完整 Static 快照、取消采样与可信呈现确认 |
| X06 | Core/Runtime/Adapter 可信捕获、Driver 的原意图关联 | Host 从同一 D/E/F 事务生成紧凑事实，H06 消费原事实 |

平台持有执行中的原对象和真实效果证据。Host 持有持久事务、当前政策、Agent/安装代际、队列和恢复责任。Driver 维持零 `@aotui/*` 依赖。所有新增接口经现有入口或明确公开的导出交付。类型块用增量形式标出既有接口的新增成员，已有成员按当前声明。受管模式完整配置生效后校验已启用路径，缺失实际执行契约时拒绝该路径。普通消费者继续使用原入口。

## 1. 五包已发布元数据归位

基线取 `git show 1532a5e7421689fc64537ec999cedc6fa07e9f31:<path>`。发布侧取产品仓 `super-agent-host/node_modules/@aotui/<目录>`。已用无凭证的公开 Registry 请求验证五个精确版本的 `dist.integrity`，并在内存下载对应五个 tarball 重算 SHA-512 和 SHA-256。五个 SHA-512 均匹配产品锁定值。下列涉及归位的清单、许可证和说明文件，以及所列两个补丁和第三方许可，均与 tarball 对应文件逐字节一致。 [产品 pnpm 锁文件](../../../pnpm-lock.yaml#L134) · [D03 发布记录](../04-platform-release-and-repository-split.md#5-实际执行记录2026-12-10)

| 平台目录 | 精确版本 | Registry tarball SHA-256 | 原 tarball |
| --- | --- | --- | --- |
| `core` | `0.2.0-rc.1` | `eac9b7f6f58a3b7370a99b27e9f160a06fa6d0edd65700171ab2b4f96862bf14` | [Core](https://registry.npmjs.org/@aotui/core/-/core-0.2.0-rc.1.tgz) |
| `sdk` | `0.11.0-rc.1` | `d5cadf94f31fc7e362a881821780883a2f1a24468ab383bc41f560b04968c3cf` | [SDK](https://registry.npmjs.org/@aotui/sdk/-/sdk-0.11.0-rc.1.tgz) |
| `runtime` | `9.0.0-rc.1` | `7a2a0210c1290fc2ac8149c3b712e8f39a5abeebb0570a158dd4212d9fd998f6` | [Runtime](https://registry.npmjs.org/@aotui/runtime/-/runtime-9.0.0-rc.1.tgz) |
| `agent-driver` | `0.3.2` | `e81c7b5137d7f00a6adc06923fb71cfb6debc4b62bb2fd074cbaadfee1bba020` | [Driver](https://registry.npmjs.org/@aotui/agent-driver/-/agent-driver-0.3.2.tgz) |
| `agent-driver-adapter` | `0.6.0-rc.1` | `3bd22dd026dd498a4784cf88af4387b490f12d34f60a1d956b55b3f6042f2046` | [Adapter](https://registry.npmjs.org/@aotui/agent-driver-adapter/-/agent-driver-adapter-0.6.0-rc.1.tgz) |

### 开工第 0 步

逐字段比较五份 `package.json`，唯一差异都是基线缺少以下三个字段。按各包目录填入确切值。下表与文件清单合计 **13 个平台路径**，可在正式开工后独立做一笔元数据归位提交。

| 字段 | 已发布值 |
| --- | --- |
| `repository.type` | `git` |
| `repository.url` | `git+https://github.com/zhangweijp/AgentOrientedTUI.git` |
| `repository.directory` | 各为 `core`、`sdk`、`runtime`、`agent-driver`、`agent-driver-adapter` |
| `homepage` | `https://github.com/zhangweijp/AgentOrientedTUI/tree/main/<repository.directory>` |
| `bugs.url` | `https://github.com/zhangweijp/AgentOrientedTUI/issues` |

| 平台路径 | 归位动作与核对条件 |
| --- | --- |
| `core/package.json`、`sdk/package.json`、`runtime/package.json`、`agent-driver/package.json`、`agent-driver-adapter/package.json` | 添加上表三个字段。归位提交与已发布包清单的其余字段逐项相等，版本升级留给后续独立 RC 变更。 |
| `sdk/LICENSE`、`runtime/LICENSE`、`agent-driver/LICENSE`、`agent-driver-adapter/LICENSE` | 新增四份包级 Apache-2.0 文件，内容与已发布包、平台根 `LICENSE` 和 `core/LICENSE` 均字节相同，SHA-256 为 `124bbf684e1ffecd7cb62de77f35e5650a94c77dac0f3d815e8a24c2d98b6a25`。 |
| `runtime/README.md`、`agent-driver/README.md`、`agent-driver-adapter/README.md` | 恢复已发布的 `Release candidate consumer profile` 段，记载 Node 24 LTS、精确兼容矩阵及 Driver 严格类型补丁说明。 |
| `agent-driver/STRICT_TYPES.md` | 恢复精确 npm 版本的公开 tarball 取补丁及产品根 `patchedDependencies` 指引，保留本地 tarball 的严格消费者指引。 |

本地 Git 当前无法解析原候选 `ec3f89b463832812fc793668ca54a558ae79eb20`。本清单可从已核对的发布字节恢复元数据。归位结果以新提交及上述 tarball 摘要追踪。 [D03 未解决事项](../04-platform-release-and-repository-split.md#未解决事项)

### 后续 RC 必复核的随包资产

| 包 | 公开入口与关键资产 |
| --- | --- |
| Core | `.`、`./producer`、`./host` 与两份公开 JSON 合同向量。保留 `core/package.json#bundleDependencies` 的 `typebox`，检测包内实际解析的 TypeBox 1.4.3 及 `patches/typebox-1.4.3.patch` 的实际行为。当前 `core/README.md` 与包内主许可证一致于基线。 |
| SDK | 根声明与 ESM import、`generate-aoapp`、examples，精确 Core 依赖。当前 `sdk/README.md` 与基线一致。 |
| Runtime | 根、`./adapters`、`./stdio`，实际 `aotui-stdio` 与 Worker 入口，精确 Core 依赖。 |
| Driver | 根 `main/types`，并保留 `STRICT_TYPES.md` 与 `patches/provider-utils-4.0.65.patch`（SHA-256 `833211a1fb9d1cb1fd2e62464757d31855f00600a98f0f1a69760a699cb1e65e`）。产品根现有补丁与包内相同。消费者须显式配置该补丁或使用经验证的上游修复。 |
| Adapter | 根声明与 ESM import，精确 Core 依赖、Driver/Runtime 精确 peer，验证 `LICENSE.deepseek-harness` 随包。该第三方许可与基线一致。 |

校验实际安装图与包公开文件。平台清单里几个 `pnpm.overrides` 的 `link:../core` 是仓内开发设置。产品发布依赖由精确 Registry 版本和产品锁文件解析。本地候选替换只放在隔离消费者中。

## 2. X02 受管 Driver

### 2.1 许可与真实静默

以下类型由 `@aotui/agent-driver` 根入口导出。Driver 取得许可后等待 Host 对当前 Run 的有界 App 准备，并在进入 Run 前复核。

~~~ts
export type Awaitable<T> = T | Promise<T>;
export type DriverIssue = Readonly<{ code: string; message: string; path?: string }>;
export type GateRejected = Readonly<{ status: 'rejected'; issue: DriverIssue }>;
export type ArmDecision =
  | Readonly<{ status: 'armed'; authorizationRef: string }>
  | GateRejected;
export type JournalCommit =
  | Readonly<{ status: 'committed'; recordRef: string }>
  | Readonly<{ status: 'unconfirmed'; issue: DriverIssue }>;

export interface RunPermit {
  readonly permitId: string;
  isCurrent(): boolean;
  release(): void;
}

export type RunAdmission =
  | Readonly<{ status: 'granted'; permit: RunPermit }>
  | Readonly<{ status: 'parked'; issue: DriverIssue }>;

export interface ManagedRun {
  readonly runId: string;
  readonly permitId: string;
}

export interface DriverWorkState {
  readonly running: boolean;
  readonly paused: boolean;
  readonly sealed: boolean;
  readonly debounceArmed: boolean;
  readonly pending: boolean;
  readonly demand: 'update' | 'explicit' | null;
  readonly waitingAdmission: boolean;
  readonly preparing: boolean;
  readonly runInFlight: boolean;
  readonly settling: boolean;
}

export interface ManagedWorkLoop {
  readonly autoStart?: false;
  readonly maxWaitMs: number;
  acquireRunPermit(signal: AbortSignal): Promise<RunAdmission>;
  prepareRun(run: ManagedRun, signal: AbortSignal):
    Awaitable<Readonly<{ status: 'ready' }> | GateRejected>;
  onWorkChanged?(snapshot: DriverWorkState): void;
  readonly execution: ManagedExecutionHooks;
  readonly recovery: ManagedBudgetRecovery;
}

export interface AgentDriverConfig {
  readonly managed?: ManagedWorkLoop;
}

export interface DriverCleanupEvidence {
  readonly stage: 'model' | 'tool' | 'feedback' | 'context' | 'preview' | 'runtime' | 'delivery';
  readonly resourceRef?: string;
  readonly issue?: DriverIssue;
  readonly state: 'released' | 'failed' | 'unconfirmed';
}

export type DriverQuiescence =
  | Readonly<{ status: 'quiescent'; sealed: boolean; evidence: readonly DriverCleanupEvidence[] }>
  | Readonly<{ status: 'unconfirmed'; sealed: boolean; evidence: readonly DriverCleanupEvidence[]; issue: DriverIssue }>;

export interface DriverDrainOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface AgentDriver {
  getWorkState(): DriverWorkState;
  waitForQuiescence(options?: DriverDrainOptions): Promise<DriverQuiescence>;
  closeAndDrain(options?: DriverDrainOptions): Promise<DriverQuiescence>;
}
~~~

- 在 `agent-driver/src/core/agent-driver.ts` 的 `requestRun → drainPendingRuns → run` 路径加准入。受管构造订阅并保留需求，由 Host 显式启动。现有 `workLoop.debounceMs` 仍控制合并。首个信号的 `maxWaitMs` 封顶本批入队等待，后续信号不延时。等待许可及准备均保留需求，显式需求优先。最后同步校验许可、控制、暂停、取消及当前需求后同一执行段消费本批并进入 Run。
- 暂停撤销该次待许可并保留需求。seal 取消防抖/等待/新派发并解绑 Source。许可分配和取消竞态以原许可幂等归还。park 等待真实条件更新，不循环排队。Run 完成后清理原 drain owner 并重查待办。冷启动预留票经同一入口移交，避免两次计算容量。
- 一张票覆盖一次实际 Run，含采样、真实发送及其受控重试、工具、结果交付、反馈、可选摘要、旧 Context 释放与 H。归还由 Driver 一处协调，要求 H 可靠提交及相应本地静默。释放原许可不能释放新执行代的许可。仍有真实在途工作或 H 未提交时保留相关责任和栅栏。
- `waitForQuiescence` 观察本地已归属实际工作与累计证据。`closeAndDrain` 永久 seal 后等待，可在等待超时后重新取得收敛结果。两者保留先前失败和其后真实释放事实。`closeToolTurn()` 的当前公开交付完成、`ToolResult.accepted` 和被取消的等待均不足以证明静默。真实外部未决和本地执行持有分别记录。 [H02 §6](../../host/02-scheduler-attention-lifecycle.md#6-agentdriver-集成最小通用生命周期扩展) · [H04 §6.3](../../host/04-persistence-recovery.md#63-f-真实执行事实模型结果保真与本地静默)

### 2.2 C/D/E/F/G/H 接口

以下采用 Driver 既有 `ToolResult`、`ModelFinish` 及其 AI SDK `ModelMessage`、`ToolModelMessage` 类型。Host 将这些通用关联映射到其 epoch、Session、history/control revision。平台从实际输入和回执构造证明，原模型参数不能提供这些凭据。

~~~ts
import type { ModelMessage, ToolModelMessage } from 'ai';

export interface ModelRequestRef {
  readonly run: ManagedRun;
  readonly requestCorrelation: string;
  readonly purpose: 'business' | 'compaction';
  readonly mode: 'normal' | 'managementOnly';
}

export interface ModelAttempt extends ModelRequestRef {
  readonly attemptOrdinal: number;
  readonly inputDigest: string;
}

export interface FinalWireAttempt {
  readonly attempt: ModelAttempt;
  readonly encodedBody: string;
  readonly inputBytes: number;
  readonly expectedProjectionText?: string;
  readonly sources: readonly SourceContribution[];
}

export type TransportPreparation =
  | Readonly<{ status: 'prepared'; commitBeforeSend(): ArmDecision }>
  | GateRejected;

export interface ModelToolIntent {
  readonly ordinal: number;
  readonly toolCallId: string;
  readonly publicToolName: string;
  readonly args: unknown;
}

export interface AcceptedToolIntent extends Omit<ModelToolIntent, 'args'> {
  readonly attempt: ModelAttempt;
  readonly batchRef: string;
  readonly operationId: string;
}

export interface ResponseCandidate {
  readonly attempt: ModelAttempt;
  readonly finish: ModelFinish;
  readonly classification: 'final' | 'tool-round' | 'unacceptable';
  readonly issue?: DriverIssue;
  readonly assistant?: ModelMessage;
  readonly calls: readonly ModelToolIntent[];
  readonly providerToolMessages: readonly ToolModelMessage[];
}

export type ResponseAcceptance =
  | Readonly<{
      status: 'committed';
      batchRef: string;
      intents: readonly AcceptedToolIntent[];
      presentations: readonly Readonly<{ captureRef: object; finalWireProof: object }>[];
    }>
  | Readonly<{ status: 'not-accepted'; issue: DriverIssue }>;

export interface DriverDispatchEvidence {
  readonly intent: AcceptedToolIntent;
  readonly executor: object;
}

export type DriverExecutionFact =
  | Readonly<{ kind: 'not-dispatched'; issue: DriverIssue }>
  | Readonly<{ kind: 'source-result'; dispatch: 'attempted' | 'uncertain'; proof: object }>;

export type ManagedToolExecution =
  | Readonly<{ status: 'needs-recording'; result: ToolResult; fact: DriverExecutionFact }>
  | Readonly<{ status: 'recorded'; result: ToolResult; executionRecordRef: string }>
  | Readonly<{ status: 'unconfirmed'; issue: DriverIssue }>;

export type ModelResultPart = Extract<ToolModelMessage['content'][number], { type: 'tool-result' }>;

export type ToolOutcomeRecord =
  | Readonly<{ phase: 'execution'; intent: AcceptedToolIntent; result: ToolResult; fact: DriverExecutionFact }>
  | Readonly<{ phase: 'delivery'; intent: AcceptedToolIntent; executionRecordRef: string; part: ModelResultPart }>;

export interface CompleteToolBatch {
  readonly attempt: ModelAttempt;
  readonly batchRef: string;
  readonly toolMessage: ToolModelMessage;
  readonly deliveryRecordRefs: readonly string[];
}

export interface ModelAttemptSettlement {
  readonly attempt: ModelAttempt;
  readonly transport: 'not-dispatched' | 'attempted' | 'uncertain';
  readonly acceptance: 'committed' | 'not-accepted' | 'unconfirmed' | 'not-applicable';
  readonly issue?: DriverIssue;
}

export interface RunSettlement {
  readonly run: ManagedRun;
  readonly kind: 'normal-final' | 'tool-round' | 'input-skipped' | 'denied-or-cancelled' |
    'incomplete-or-failed' | 'cleanup-incomplete';
  readonly attempts: readonly ModelAttemptSettlement[];
  readonly committedBatchRefs: readonly string[];
  readonly unresolvedOperationIds: readonly string[];
  readonly cleanup: readonly DriverCleanupEvidence[];
  readonly omittedEvidence: readonly object[];
  readonly issue?: DriverIssue;
}

export interface ManagedExecutionHooks {
  transportGate(input: FinalWireAttempt, signal: AbortSignal): Awaitable<TransportPreparation>;
  acceptResponse(input: ResponseCandidate, signal: AbortSignal): Awaitable<ResponseAcceptance>;
  armToolDispatch(input: DriverDispatchEvidence): ArmDecision;
  recordToolOutcome(input: ToolOutcomeRecord): Awaitable<JournalCommit>;
  publishToolBatch(input: CompleteToolBatch): Awaitable<JournalCommit>;
  settleRun(input: RunSettlement): Awaitable<JournalCommit>;
}

export interface DrivenSourceContext {
  executeManagedTool?(
    intent: AcceptedToolIntent,
    args: unknown,
    signal: AbortSignal,
  ): Promise<ManagedToolExecution>;
}
~~~

| 屏障 | 源码落点与先后 |
| --- | --- |
| C | `agent-driver/src/core/llm-client.ts` 的 `guard(send)` 在实际编码、Provider 重写及工具/预算检查后每次进入 `transportGate`。异步准备返回后复核取消及原许可，`commitBeforeSend` 同步复核全来源、当前授权/控制/Profile 后持久提交 C，同一执行段调用 `send`。重试沿用同一逻辑关联且每次有独立尝试号。输入实质变化的 overflow 重建另建逻辑关联。测量只用捕获编码。旧 `beforeRequest` 一次 Adopt 与 `onModelRequest` 观察各管原职责。 |
| D | 真实返回后、`executeToolCalls` 前提交。先在真实协议归一化边界检查完整终止与同响应 ID 唯一，覆盖被 Provider SDK 预处理/过滤的调用，保留原有序调用。缺头尾、空响应、截断、非法多步协议、跨请求错配拒绝接受。一次提交原响应、全 intents 和合法 Note 交接/续跑，正常 Final 可同事务发布。只有 D 提交成功才推进成功输入去重基线。失败尝试由原可靠责任上有界授权重试。 |
| E | `executeToolCalls` 用 D 的原 ordinal/ID/名称及实际捕获路由调用 `executeManagedTool`。Driver 拥有且验证的本地执行入口在实际执行前调用 `armToolDispatch`。AOTUI Tool 将原 operation 交给 Runtime/Adapter，在真实入口调用 X03 的已绑定 arm。单个调用实际入口只 arm 一次。无管理执行入口、取消、未派发参数拒绝等走 F。 |
| F-execution | Runtime 真实事实从 X03 取得可靠原记录引用。Driver 对原未派发和本地分支逐项落盘，取得当前调用的可靠结果或明确未决事实后才进入下一 Tool。原结果与关联不完整、存储不明均停止新派发。初次 pending 与原 Worker 后续终态按不同事件追加到同一 operation。 |
| F-delivery / G | 在 `createToolMessage`、`toolOutput` 和已有结果预算逻辑保留每个完整合法有界 part。预算、反馈和模型包装与派发事实分开。批末完整合法 Tool 消息与所有持久 part 的原关联通过 G 发布，普通 History Source 才可见。旧 `onToolResult` 保留相应观察用途。 |
| H | Run 的 finally 处理对应原 toolTurn、反馈、所有采样/Context 及仍可执行的本地工作。累计后提交结算和遗漏原因，再按 §2.1 归还。持久未知外部效果可留对账责任。本地未静默仍须保留执行栅栏。 |

接受回调结果必须与原响应一一对应，跨请求相同 `toolCallId` 合法。持久原调用以 `operationId` 为键，定位用实际逻辑关联、transport attempt 和响应 ordinal。输入摘要按实际发送候选的 UTF-8 编码字节计算。C/E 授权只证明允许本次尝试，发送和外部效果分别保留实际证据。有界重试资格由 Host 原持久责任给出。 [H04 §6](../../host/04-persistence-recovery.md#6-execution-journal从真实模型请求到副作用与历史发布) · [IM02-A](../batches/02-managed-core-runtime.md#im02-a2--真正-transport--accepted-response)

## 3. X03 真实派发、阶段和释放

### 3.1 原调用与出站事实

Core 只透传可信调用者的关联，不在 wire 中传送 Host 凭据。`InvocationOptions` 由 Core 根入口公开，`InvocationContext` 保持 `@aotui/core/host` 入口，Runtime 可继续重导出。以下是对两处接口的增量。

~~~ts
// @aotui/core
export type ExecutionOperationRef = Readonly<{ operationId: string }>;

export interface InvocationOptions extends WaitOptions {
  readonly operation?: ExecutionOperationRef;
}

export interface Turn<App = InstanceInteraction> {
  invoke(request: Invocation, options?: InvocationOptions): Promise<InvokeResult>;
}

// @aotui/core/host
export interface InvocationContext {
  readonly operation?: ExecutionOperationRef;
}
~~~

实际派发与生命周期接口由 `@aotui/runtime` 根入口公开。受管的 `BoundPresentation.invokeNative` 在原 `@aotui/runtime/adapters` 增加 overload。类型块使用 Core 的公开 `AppID`、`DesktopID`、`Issue`、`JsonObject`、`ReceiptLocator`、`RefPath` 和 `@aotui/core/host` 的 `ExecutionFact`、`InvocationContext`。

~~~ts
export interface AppExecutionIdentity {
  readonly desktopId: DesktopID;
  readonly installationId: string;
  readonly registrationId: string;
  readonly appId: AppID;
  readonly instanceId: string;
}

export type InvocationLocator = ReceiptLocator & Readonly<{ desktopId: DesktopID }>;

export type RuntimeGateDecision =
  | Readonly<{ status: 'armed'; authorizationRef: string }>
  | Readonly<{ status: 'rejected'; issue: Issue }>;

export type RuntimeFactCommit =
  | Readonly<{ status: 'committed'; recordRef: string }>
  | Readonly<{ status: 'unconfirmed'; issue: Issue }>;

export type NativeDispatchTarget =
  | Readonly<{ scope: 'desktop'; desktopId: DesktopID }>
  | Readonly<{ scope: 'app'; app: AppExecutionIdentity }>
  | Readonly<{
      scope: 'view'; app: AppExecutionIdentity;
      viewId: string; viewInstanceId: string;
    }>
  | Readonly<{
      scope: 'ref'; app: AppExecutionIdentity;
      viewId: string; viewInstanceId: string; refId: string; path: RefPath;
    }>;

export type NativeLocalKind = 'inspect_ref' | 'read_window_budget' |
  'collapse_app' | 'expand_app' | 'collapse_view' | 'expand_view';
export type NativeSystemKind = NativeLocalKind | 'open_app' | 'close_app' | 'close_view';

export interface DispatchCall {
  readonly operation: ExecutionOperationRef;
  readonly desktopId: DesktopID;
  readonly turnId: string;
  readonly invocationId: string;
}

export type RuntimeDispatchEvidence = DispatchCall & (
  | Readonly<{
      entry: 'worker';
      target: AppExecutionIdentity;
      source: InvocationContext['source'];
      effectiveArgs: JsonObject;
      originalViewContext?: JsonObject;
      backendRequestId: string;
      nativeCloseViewInput?: JsonObject;
    }>
  | Readonly<{
      entry: 'native-local';
      kind: NativeLocalKind;
      target: NativeDispatchTarget;
      effectiveArgs: JsonObject;
      originalViewContext?: JsonObject;
    }>
  | Readonly<{
      entry: 'app-lifecycle-tool';
      kind: 'open_app';
      installationId: string;
      registrationId: string;
      effectiveArgs: JsonObject;
    }>
  | Readonly<{
      entry: 'app-lifecycle-tool';
      kind: 'close_app';
      target: AppExecutionIdentity;
      effectiveArgs: JsonObject;
    }>
);

export interface LifecyclePhaseEvidence {
  readonly target: AppExecutionIdentity;
  readonly phase: 'backend_start' | 'initialize' | 'open' | 'stop' | 'close';
  readonly operation?: ExecutionOperationRef;
  readonly backendRequestId?: string;
}

export type RuntimeToolFact = Readonly<{
  eventId: string;
  operation: ExecutionOperationRef;
  locator?: InvocationLocator;
  matching: MatchingCapture;
}> & (
  | Readonly<{ kind: 'rejected-before-dispatch'; admitted?: boolean; issue: Issue }>
  | Readonly<{
      kind: 'pending' | 'result-unavailable';
      admitted: true;
      dispatch: 'attempted' | 'uncertain';
      issue?: Issue;
    }>
  | Readonly<{
      kind: 'terminal';
      dispatch: 'attempted' | 'uncertain';
      admitted?: boolean;
      result: ExecutionFact;
      removal?: 'unconfirmed';
    }>
);

export type LifecycleFact = Readonly<{
  eventId: string;
  phase: LifecyclePhaseEvidence;
  status: 'not-dispatched' | 'completed' | 'failed' | 'unknown';
  issue?: Issue;
}>;

export type AppResourcesReleased = AppExecutionIdentity & Readonly<{
  resourcesReleased: true;
}>;

export interface ManagedRuntimeExecution {
  armDispatch(input: RuntimeDispatchEvidence): RuntimeGateDecision;
  armLifecyclePhase(input: LifecyclePhaseEvidence): RuntimeGateDecision;
  recordExecutionFact(fact: RuntimeToolFact | LifecycleFact): RuntimeFactCommit;
  onAppResourcesReleased?(proof: AppResourcesReleased): void;
}

export interface RuntimeConfig {
  readonly managedExecution?: ManagedRuntimeExecution;
}

// @aotui/runtime/adapters
export type ManagedNativeInvocationOptions = NativeInvocationOptions & Readonly<{
  operation: ExecutionOperationRef;
}>;

export type ManagedNativeInvocationResult =
  | Readonly<{ status: 'recorded'; result: StandardInvocationResult; executionRecordRef: string }>
  | Readonly<{ status: 'needs-local-apply'; transition: WindowTransition }>
  | Readonly<{ status: 'unconfirmed'; issue: Issue }>;

export interface BoundPresentation {
  invokeNative(name: string, args: unknown, callId: string, options: ManagedNativeInvocationOptions):
    Promise<ManagedNativeInvocationResult>;
  invokeNative(name: string, args: unknown, callId: string, options?: NativeInvocationOptions):
    Promise<StandardInvocationResult>;
}
~~~

在 `RuntimeConfigInput` 中将 `managedExecution` 与 `executionBackends` 同样作为完整可选配置传入。启用后需提供必选钩子。受管 `invokeNative` 通过原绑定携回当前 F 引用。Adapter-owned 窗口 transition 使用 `needs-local-apply`，实际改变窗口并完成自身 F 后才返回 Driver。pending 的首次交付记录与晚到 Worker 终态分别取证。受管回执引用只供可信 executor 使用。

- **Worker 业务操作。** `BoundPresentation.deriveInvocationId` 按原 Desktop/Turn/callId 关联，Adapter 从 D 带入 `operationId`。`standard-invocation.ts` 的原路由进入 `Turn.invoke`。Core 在 `prepareViewTypeParameters → validateResolvedInput` 后交出真实 `effectiveArgs` 与私有原 Context。Runtime 在 `WorkerHost.invoke` 的实际 `connection.transport.send(request)` 前复核原目标/Turn/取消及 Host 当前控制，并同步调用 `armDispatch`。现有 `checkDispatch` 在有效参数最终校验前也可被调用。它不能冒充该真实执行屏障。 [Core 实际入口](https://github.com/zhangweijp/AgentOrientedTUI/blob/1532a5e7/core/src/invocation/app-interaction.ts#L370-L455) · [Worker 实际派发](https://github.com/zhangweijp/AgentOrientedTUI/blob/1532a5e7/runtime/src/engine/app/worker-host.ts#L316-L329)
- **确定未发的归类。** E 拒绝、同步检查或存储异常如果发生在可证从未调用 `transport.send` 的边界内，在 Worker handler 捕获并返回结构化 `{ status: 'rejected', issue }` 的 `ExecutionFact`。保留 Core 已 admitted 的事实及真实未派发证据。该分支的普通抛错会被 Core 执行层映射为 unknown，必须避免。已尝试 send、无法排除执行或通道丢失，记录相应不确定事实。存储故障同时 seal 新派发。已知未发的内存结果仍须按原事实补记 F。
- **Native 本地与系统操作。** `standard-invocation.ts` 的 Ref 真实读入口、Adapter `readBudget` 和 `nativeResult` 的实际窗口变更点，均在复核当前 Turn、window/报告及目标后同步 arm。仅返回 `windowTransition` 此刻还未改变窗口。`system-open_app/close_app` 在真实生命周期操作入口记录原调用，内部可能有独立 phase。原 registration 或 instance 失效且没有执行时走原 F 预拒绝，已有阶段的真实结果仍归原 operation。 [实际本地处理](https://github.com/zhangweijp/AgentOrientedTUI/blob/1532a5e7/agent-driver-adapter/src/semantic-aotui-driven-source.ts#L648-L735)
- **原回执。** 由 `WorkerHost.finishBusiness` 在丢弃原 business owner 及交付前保存可得真实终态，并绑定原 operation、来源、locator 和事件 ID。Core 的首次等待已返回 pending、或原 Turn 已释放时，仍按同一原 operation 追加真实迟到终态。相同事件幂等，冲突要求保留事实并阻塞。没有实收终态时保留不确定。关闭通道或公共等待结束不补造回执。Runtime 的同步 F 钩子返回可信记录引用，Adapter 核对后传给 Driver。同一已记录事实不因首次交付再重复落盘。若 F 写入失败，保留有界内存证据并停止新派发。只有补记成功或按恢复契约结算才可继续。
- **模型结果保真。** Worker F 保存原实际 envelope 及足以恢复模型结果的局部名称、call ID、可信 outcome、错误 code 和业务结果/定位，Adapter 保留转换语义（包括 `close_view` 成功时的 `removal: 'unconfirmed'`）。F-delivery 使用同一规范化规则和有界 payload。跨进程恢复使用已持久证据及 App 自有对账能力，原 locator 仅作关联。 [H04 §6.2–6.3](../../host/04-persistence-recovery.md#62-两道屏障意图与每次真实执行)

### 3.2 自动/显式生命周期和 terminate-only

| phase | 唯一同步屏障位置 |
| --- | --- |
| `backend_start` | `WorkerHost.start → startExecutionBackend → backend.start` 的实际入口。Host 先以当前资源身份立 B 基线、绑定当前控制和容量，再在真实入口提交 phase E。复用当前 running/starting 时按已有实例记录，避免再次实际 start。 |
| `initialize` | `externalAppProtocol.negotiate` 收到并验证真实 hello、构造并检查 initialize packet 后，写该 packet 之前。发 WorkerHost 的 `request('initialize')` 会先发 hello，不能用这个早期调用覆盖后阶段。拒绝在真实 write 前生效并报告结构化结果。 |
| `open` | 获 ready 后的 `WorkerHost.request('open')` 真实 write 前，复核原注册、实例和授权。 |
| `stop`、`close` | `WorkerHost.closeAttempt` 的各实际控制包前，分别提交 E 并使用当前可信资源收敛权限。启动失败触发的内部关闭也走相同 gate。 |

在每个 await 后与真实入口前复核原目标。E phase 的提交与实际调用间无可重入 await。受控紧急止损使用原资源的真实 backend terminate。无法认证该安全路径的 backend 保留隔离责任。 [H04 紧急止损](../../host/04-persistence-recovery.md#95-存储失败紧急止损与离线恢复)

~~~ts
// @aotui/runtime
export interface CloseOptions {
  readonly terminateOnly?: true;
}

export type ReleaseWaitResult =
  | Readonly<{ status: 'released'; report: CloseReport & { resourcesReleased: true } }>
  | Readonly<{ status: 'unconfirmed'; report: CloseReport; issue?: Issue }>;

export interface CloseHandle {
  waitForResourcesReleased(options?: WaitOptions): Promise<ReleaseWaitResult>;
}

export interface RunningApp {
  beginClose(options?: CloseOptions): CloseHandle;
}

export interface IDesktop {
  beginCloseApp(appId: AppID, instanceId: string, options?: CloseOptions): CloseHandle;
  beginClose(options?: CloseOptions): CloseHandle;
}

export interface IKernel {
  beginClose(options?: CloseOptions): CloseHandle;
}
~~~

`terminateOnly: true` 先 seal 新控制和业务派发，再终止真实执行器。止损路径只调用经验证的 backend 终止入口。已经跨越真实边界的旧阶段仍按原证据结算。失败进入受控隔离。存储异常在普通关闭中发生时，从拒绝的下一 phase 起转此路径。既有 `CloseHandle.completion/wait/inspect` 保留本次关闭尝试的语义。实际执行退出、接收及持有的交互资源结清后才兑现 `waitForResourcesReleased` 并通知真实 App 释放。超时/取消只结束本次等待。Host 用原 `desktopId/installationId/registrationId/appId/instanceId` 匹配 B/安装代际后形成 X07 的组合层事件。其中 X07 的 `runtimeInstanceId` 来自原 `instanceId`，Runtime 注册标识和 Office Worker 的业务租约登记经可信映射关联。Host 通知失败时仍可按原资源重取释放证据。父启动器的真正 OS 退出另由 X01/X07 核对。 [X07 组合契约](x01-x07-x08-host-office-contracts.md#2-office-冷释放桥接x07off-r31-01)

SDK v9 `ToolCall.input/context` 与基础执行回调保持原 wire 边界。原 operation/permit/Host 授权关联通过可信代码 sidecar。首验采用验证过的 Native 路径。Provider 自执行 Tool、PTC 子调用、Agent 自主管理或无法证明真实阶段的自定义 backend 按其各自验收范围启用。

## 4. X04 采样、最终编码与预算恢复

### 4.1 原采样证据与目标预备

Driver 在 context 装配、窗口拟合及最终实际编码之间传递同一次采样的证据。以下接口由 `@aotui/agent-driver` 根入口公开，`evidence` 和 `proof` 是可信代码生成的不可变关联，Driver 只携带其原归属。

~~~ts
export interface SourceSidecar {
  readonly captureRef: object;
  readonly messages: readonly Readonly<{
    index: number;
    proof: object;
    retention?: 'protected' | 'settled';
  }>[];
}

export interface SourceContribution {
  readonly captureRef: object;
  readonly proof: object;
  readonly messageIndex: number;
  readonly contentIndex?: number;
  readonly textRange?: Readonly<{ startUtf8: number; endUtf8: number }>;
}

export interface ConfirmedPresentation {
  readonly attempt: ModelAttempt;
  readonly batchRef: string;
  readonly captureRef: object;
  readonly finalWireProof: object;
}

export interface DrivenSourceContext {
  readonly sidecar?: SourceSidecar;
  confirmAcceptedPresentation?(confirmation: ConfirmedPresentation): void;
}
~~~

`SourceSidecar.messages.index` 按当前 context 消息数组，`SourceContribution` 按组装后的消息和片段定位。区间为该文本片段的 UTF-8 左闭右开范围。Driver 在 `assembleContextRegions` 保留实际贡献源与预期完整 Projection，最终 wire gate 校验确切角色/顺序/结构与全文块，包括借用的 Host history/system、Static、Note 和当前动态窗口。Provider 合并、重写或插入角色时，由已验证的 profile 证明对应关系。同文历史和全文子串不构成证明。无法证明覆盖的成员进入遗漏，全输入授权本身无法证明则拒发。sidecar 留在可信代码，实际编码文本仅供本次验证，不把完整 Prompt 或认证头用作持久证据。 [H03 §6](../../host/03-session-context.md#6-精确请求关联与-coverage-manifest)

`@aotui/agent-driver-adapter` 的候选配置和证据如下。使用 Runtime 公开的 `AppDiscoveryInfo`、`AppExecutionIdentity`、`ManagedRuntimeExecution` 与 Core 的 `Issue`、`SnapshotEvidence`。Host 来源键在相同可信安装代际内稳定，App/模型内容不提供此键。

~~~ts
export interface AotuiSourceBinding {
  readonly sourceRef: string;
  readonly authorizationProof: object;
}

export interface ManagedAotuiSource {
  resolveSourceBinding(app: AppDiscoveryInfo): AotuiSourceBinding | undefined;
  readonly localExecution: Pick<ManagedRuntimeExecution, 'armDispatch' | 'recordExecutionFact'>;
}

export interface SemanticAOTUIDrivenSourceOptions {
  readonly managed?: ManagedAotuiSource;
}

export interface AttentionTargetPreparation {
  readonly target: AppExecutionIdentity;
  readonly source: AotuiSourceBinding;
  readonly permitId: string;
}

export type AttentionTargetResult =
  | Readonly<{ status: 'ready'; changed: boolean }>
  | Readonly<{ status: 'blocked'; issue: Issue }>;

export interface SemanticAOTUIDrivenSource {
  prepareAttentionTarget(input: AttentionTargetPreparation, signal: AbortSignal): Promise<AttentionTargetResult>;
}

export interface RenderedViewEvidence {
  readonly viewId: string;
  readonly viewInstanceId: string;
  readonly presentation: 'body' | 'hint' | 'collapsed' | 'omitted';
  readonly hasBusinessBody: boolean;
  readonly toolNames: readonly string[];
  readonly refIds: readonly string[];
  readonly blockProof?: object;
}

export type AotuiSampleEvidence = Readonly<{
  target: AppExecutionIdentity;
  source: AotuiSourceBinding;
}> & (
  | Readonly<{
      status: 'observed';
      sample: SnapshotEvidence;
      views: readonly RenderedViewEvidence[];
      staticProofs: readonly object[];
    }>
  | Readonly<{ status: 'preview'; sample: SnapshotEvidence; staticProofs: readonly object[] }>
  | Readonly<{ status: 'last-known' }>
  | Readonly<{ status: 'unavailable'; issue: Issue }>
);
~~~

- `prepareAttentionTarget` 在已授许可、`captureContexts` 前，由 Host 针对原热目标有界调用一次。按当前 registration/instance、来源代际、授权和取消复核，仅清理该目标本次需展开的 appCollapsed 和动态折叠状态。复用现有 Adapter 窗口决策，保留 Workspace 持久偏好。无副作用的 `getContext`、fit 及 feedback 继续只取样和呈现。
- `getContext → Turn.observe → projectDesktop → render/fit` 按最终候选产生不可变 sidecar。观察证据列出原样本所有 View（含本次 omitted/hint），并绑定实际业务工具与 Ref、Static 和对应文本块。预览和缓存保持各自来源状态。换代、故障、撤权、已确认更高样本在实际发送及重试前复核。 [IM02-C](../batches/02-managed-core-runtime.md#im02-c1--真实采样授权与覆盖)
- **H03 R3 完整供给。** 只有真实授权的健康原观察、当前完整合法业务供给、当前 Note 的精确成员及最终 wire 证明才可在 D 交接 Attention。健康但 `views=[]` 且无业务供给的初帧、只含通用指令/诊断/包装、仅折叠预览、缓存及部分省略均进入遗漏。App 明示的业务空态或实际编码的有效 Static-only 业务观察可作为当前完整供给。只读观察允许零业务工具。Management-only/独立摘要不交接临时 Note。Crash 和 Governance 按各自真实事实和授权证据核对。普通 `view_updated` 只供已有责任有界重查。 [H03 R3 空首帧](../../host/03-session-context.md#r3-定向修订仅-c04-健康空帧交接判据)

### 4.2 历史保护、可控摘要与呈现重建

~~~ts
export type RecoveryDisposition =
  | Readonly<{ kind: 'presentation_rebuild'; hint: object }>
  | Readonly<{ kind: 'history_compaction'; hint: object }>
  | Readonly<{ kind: 'no_progress'; issue: DriverIssue }>;

export interface BudgetRecoveryInput {
  readonly run: ManagedRun;
  readonly reason: 'pre-send-budget' | 'confirmed-provider-overflow';
  readonly normalAttempt?: ModelInputMeasurement;
  readonly candidateEvidence: readonly object[];
}

export interface ManagedSummaryInput {
  readonly excerpt: string;
  readonly sourceEvidence: readonly object[];
}

export type ManagedSummaryResult =
  | Readonly<{ status: 'ready'; attempt: ModelAttempt; text: string }>
  | GateRejected;

export interface HistoryCompactionContext {
  readonly run: ManagedRun;
  readonly hint: object;
  readonly signal: AbortSignal;
  runSummary(input: ManagedSummaryInput): Promise<ManagedSummaryResult>;
}

export interface ManagedBudgetRecovery {
  choose(input: BudgetRecoveryInput): RecoveryDisposition;
  rebuildPresentation(run: ManagedRun, hint: object, signal: AbortSignal):
    Awaitable<Readonly<{ status: 'rebuilt' }> | GateRejected>;
  compactHistory(context: HistoryCompactionContext):
    Awaitable<Readonly<{ status: 'checkpoint-committed'; checkpointRef: string }> | GateRejected>;
}
~~~

- 先保护 activeTail、未消费必要结果和 continuation。只裁已结算、可替代的旧 payload，再窗口 fit。`prepareConverged` 与确认 overflow 的两个入口共享本 Run 恢复机会。即使 management-only 测量通过，也保留 normal 不足的测量和原因。选择恢复后先等待旧 Context、Turn、preview 和 feedback 的真实清理。无法证明安全收敛则阻塞。
- 同 Session 的 `presentation_rebuild` 最多一次，重置 Adapter 呈现代与 Driver 对应排序，保留合法历史指针和已验证版本证据。刷新仍授权的运行/最小化 App 后重新真实测量。本路径保持历史不变，无摘要请求及 J。历史压缩先可靠提交 J 再刷新有效历史和 Static。保留现有 `onCompactHistory` 的成功语义。
- `runSummary` 只在当前受管 Run 内提供一次独立逻辑摘要机会。输入为有界可信纯文本摘录，保持 Session/revision/控制授权，排除原 Tool 消息、旧 Static、业务帧和 Provider 工具重放元数据。真实编码和测量共用显式 `compaction` 零工具路径，关闭 Provider/SDK 自动注入和历史注册，最终 wire 复核 `tools`、`additional_tools`、deferred 声明及等效工具能力。每次 transport 仍走 C。只接受合法完整终止的非空有界纯文本，遇到 Tool 响应原样分类为异常，业务覆盖恒零。J 前的摘要只供形成候选，J 失败保留原指针。 [H03 §8.2](../../host/03-session-context.md#82-两处-oncompacthistory-调用点的安全衔接)

## 5. X05 P01 发布、预览与实际呈现

### 5.1 v9 完整帧与 SDK

~~~ts
// @aotui/core (generic values)
export type AppCapability = 'attention' | 'versioned-static-view';

export interface VersionedStaticEntry {
  readonly key: string;
  readonly version: number;
  readonly content: string;
}

export interface VersionedStaticSnapshot {
  readonly snapshotRevision: number;
  readonly entries: readonly VersionedStaticEntry[];
}

export interface SnapshotEvidence {
  readonly snapshotId: string;
  readonly sourceEpoch: number;
}

export interface AppObservation {
  readonly sample?: SnapshotEvidence;
  readonly vstatic?: VersionedStaticSnapshot;
}

// @aotui/core/producer
export interface AppProjectionFrame {
  readonly vstatic?: VersionedStaticSnapshot;
}

// @aotui/sdk (ViewFrame and PublishResult are the existing types)
export interface CreateAppConfig {
  readonly capabilities?: readonly AppCapability[];
  readonly requires?: readonly AppCapability[];
}

export interface VersionedAppFrame {
  readonly views: readonly ViewFrame[];
  readonly vstatic?: VersionedStaticSnapshot;
}

export interface AppAuthorContext {
  readonly capabilities: readonly AppCapability[];
  publish(build: () => readonly ViewFrame[]): PublishResult;
  publish(build: () => VersionedAppFrame): PublishResult;
}
~~~

- 新 SDK 在现有 hello 的 `capabilities`/ `requires` 位声明可选或必需 P01。Runtime 以原 v9 交集作为 initialize 的协商集合。当前旧双方均接受 hello 中格式合法的未知可选名称，并核对所需能力，原字段白名单保留。新 Runtime 对可信注册可追加 `requires?: readonly AppCapability[]`。任一方所需能力不在交集，实际 initialize 写出前明确拒绝。只有协商到 P01 的路径接受 frame 内 `vstatic`，位置与 `sourceEpoch/views/refs` 同级。旧双方的包结构使用原 v9，旧 Runtime 与新 SDK 的可选行为仅在 App 显式提供可用降级时成立。自定义 backend 同样须证明协商及帧校验，首验覆盖获准组合。 [Runtime 协商](https://github.com/zhangweijp/AgentOrientedTUI/blob/1532a5e7/runtime/src/transport/external-app-protocol.ts#L106-L145) · [SDK 协商及初始化](https://github.com/zhangweijp/AgentOrientedTUI/blob/1532a5e7/sdk/src/app-factory/connect-app.ts#L38-L49)
- 作者首次启用时显式发布完整集合。required 首个健康帧必须包含。Producer 最近成功 immutable prepared draft 锁存 sidecar。之后作者省略字段从该 draft 继承，显式带新 revision 的空集合清除。完成启用后每份实际 full draft、wire、StoredSnapshot 含完整 sidecar，包括合并通知跳过过渡帧的情形。Receiver 不拼接旧 sidecar。`unchanged(sourceEpoch)` 仅复用同实例已知健康完整样本。
- Producer 与 Receiver/Store 各自校验正安全整数 R/v、`1 <= v <= R`、稳定唯一 key 及确定性顺序。按最近接受的完整集合校验单调转换，同 R 要求完全等价。当前较低 R、同 v 异文、重新出现时沿用过期 v 等均报冲突。失败不污染成功锁存或验证证据。相同 incarnation 重开采用现有可信完整来源基线，拒绝无授权的静默降级。冷恢复由可信 App 的可靠业务库供给。Sidecar 纳入规范相等、revisions、水位和 retained bytes，Static-only 变化能形成新样本。候选限制按 P01 的完整 32 KiB/128 key 实测。现有 legacy `staticText` 保持原声明和独立 namespace。 [P01 §4–5](../../platform/01-versioned-static-view.md#4-versioned-static-的身份与版本语义)

### 5.2 只读预览

Core 根入口重导出既有的结构化 `CancellationSignal`，沿用 `WaitOptions.signal` 的形状。

~~~ts
// @aotui/core exports the successful variant; the existing rejected variant is retained.
export type SampledPreview = Readonly<{
  status: 'previewed';
  appId: AppID;
  instanceId: string;
  views: readonly Pick<ViewSnapshot, 'id' | 'type' | 'name' | 'viewInstanceId' | 'static' | 'body'>[];
  sample?: SnapshotEvidence;
  vstatic?: VersionedStaticSnapshot;
}>;

// @aotui/runtime
export interface RunningApp {
  preview(options?: Readonly<{ signal?: CancellationSignal }>): Promise<PreviewResult>;
}
~~~

`PreviewResult` 的成功分支采用上型。新受管路径校验样本证据是否齐全。preview 在 `WorkerHost.request('observe', signal)` 的有界实际采样后，从同一已接受快照返回，旧消费者不传参数仍可用。同一 sidecar 随实际样本可查。最小化 App 只取合法 legacy/vstatic 静态供给，动态页面无需展开，Ref/Tool 权限沿原 Turn 选择生成。取消后晚到报文只由原请求收敛，真实槽位释放另据累计清理。 [P01 §6.2](../../platform/01-versioned-static-view.md#62-最小化-app-两类-static-的重采样)

### 5.3 已验证当前 Static 与已确认呈现

以下状态形状归 Adapter 内部。公开确认接口是 §4.1 的 `confirmAcceptedPresentation`。

~~~ts
interface ActiveStaticBySource {
  readonly sample: SnapshotEvidence;
  readonly status: 'current' | 'last-known' | 'unavailable';
  readonly legacy: readonly Readonly<{ key: string; digest: string; content: string }>[];
  readonly verified?: VersionedStaticSnapshot;
}

type EmittedStaticBlock = Readonly<{
  sourceRef: string;
  key: string;
  digest: string;
  rendered: string;
}> & (
  | Readonly<{ kind: 'legacy'; namespace: 'legacy' }>
  | Readonly<{ kind: 'version'; namespace: 'vstatic'; version: number }>
  | Readonly<{ kind: 'invalidation'; namespace: 'vstatic'; observedRevision: number }>
);

interface EmittedStaticLog {
  readonly generation: number;
  readonly blocks: readonly EmittedStaticBlock[];
}

interface DynamicProjectionEvidence {
  readonly target: AppExecutionIdentity;
  readonly viewInstanceId: string;
  readonly mode: 'body' | 'hint' | 'collapsed';
  readonly renderedDigest: string;
  readonly blockProof: object;
}
~~~

- `activeStaticBySource` 按可信绑定保存最近验证的完整 R/v 集合。`emittedStaticLog` 保留当前 Session 呈现代中已确认的版本与失效块。以最新完整集合对比已确认 log 有效集合，生成本次拟追加内容，试算或 Adopt 不改 log。例如已经事务性观察到删除、但上一请求尚未 D 接受，下一轮仍须发出该失效标记。关闭且仍授权的 last-known 只在现世代保留，重建只供给最新合法版本。撤权/不可证明清该来源全部仍拟发送的块。reset 清呈现 log 并保留必要验证证据。高水位按 P01 候选 256 KiB 做安全重建测试。
- 当前每个应呈现的动态 block 以原来源/registration/实例/View opening 和真实渲染摘要比较同 Session 最近已确认集合。未出现在本次集合时不保留其上次标记。未变和变化各输出一次完整当前 block。以原 metadata 顺序之后的 `<unchanged_views>`、`<updated_views>` 形成同一普通 Projection。存在动态 blocks 时两个区都输出，零动态且有 metadata 时省略两区。使用现有 XML 转义和实际 renderer 测量完整字节，沿实际选择绑定 Tool/Ref。
- D 成功可靠提交后，Driver 将该请求/attempt 的真实 wire 证明、batchRef 和原 captureRef 送到对应 context 的确认接口。仅对已证明 actual normal 业务输入推进拟确认的静态追加与动态比较基线。管理-only、摘要、试算、反馈、普通 HTTP 成功、拒绝或未提交结果无法确认。旧执行包/Session/呈现代以及落后于更新确认的通知拒绝。对账不明时重置比较基线。确认缓存错误和丢失保留已提交 D，重新由真实输入建立基线。 [P01 §6–7](../../platform/01-versioned-static-view.md#6-adapter-呈现授权与预算重建)

## 6. X06 从真实捕获到 H06 紧凑事实

以下捕获只在 Runtime 可信 E/F 入口或 Driver/Adapter 原可证预拒绝分支交付给 Host。Core 复用原 route、receiver、私有 Context 与验证完成的参数，公开类型可由 Runtime 重导出。

~~~ts
export type StableToolIdentity =
  | Readonly<{ kind: 'view-tool'; viewType: string; toolName: string }>
  | Readonly<{ kind: 'system'; operation: NativeSystemKind }>;

export type MatchingReceiver = NativeDispatchTarget | Readonly<{
      scope: 'installation'; desktopId: DesktopID;
      installationId: string; registrationId: string;
}>;

export interface MatchingTarget {
  readonly tool: StableToolIdentity;
  readonly receiver: MatchingReceiver;
  readonly originalViewContext?: JsonObject;
}

export type MatchingCapture =
  | Readonly<{ mode: 'effective'; target: MatchingTarget; effectiveArgs: JsonObject }>
  | Readonly<{
      mode: 'raw_rejected'; target: MatchingTarget; rawArgs: JsonObject;
      refSlots: readonly string[]; originalTurnId: string;
    }>
  | Readonly<{ mode: 'insufficient_evidence'; issue: Issue }>;
~~~

- `effective` 取验证成功且将实际执行的值。在可信分支已证明完整等价的拒绝输入也可使用此模式。视图工具的稳定名称来自绑定声明的 viewType + 局部 toolName，接收目标基于原 App 实例和 View opening，私有 Context 纳入比较。系统工具基于实际路径与受权的 view/ref/窗口目标，临时选择器只能在可信解析后换成身份元组。对 `close_view` 同时保留 Native 路由已验证的 `retained_note` 等有效系统参数，Worker 控制包仍沿原协议。
- `raw_rejected` 仅供可确定未派发且有完整原有界参数及可信同 scope 的拒绝，原 Ref 槽和 Turn 关联一并保留。原许可不足、缺失目标、超限、无法证明完整语义时记 `insufficient_evidence`。同字符串 Ref 地址不能跨 Turn 代替真实对象。较早的拒绝不回头解析过期 Ref。禁止把 `raw_rejected` 和 `effective` 混算或伪造匹配。读回的晚到事实继续绑定原稳定身份，冲突留明确记录。
- Host 按原 D/E/F 时点把安装代际、真实 operationId/ordinal、证据生效时点、可信 phase/outcome 与捕获材料联结。密钥化摘要由 Host 完成，平台只交付有界输入。候选容量为 64 KiB 规范化数据、4096 节点、深度 32，实测后确认。全量输入超过限制只标记缺证，已验证业务调用沿原授权和可靠事务执行。密钥与原材料留可信边界，观察报告只读有限事实头。 [H06 §3](../../host/06-watchdog.md#3-观察范围与真实调用身份r2)

Host 按 H04/H06 从权威 D/E/F 同事务分配全局单调且不复用的 `fact_seq`。序号、原 D 顺序/时间、operationId、真实 phase/outcome、原匹配证据版本/生效 seq 组成可有界扫描的紧凑头。无需复制 Provider、原 args、Ref、Context 或 F-delivery payload。记录已知原身份的最早可信生效切点，后到证据不可倒改当时知识。H04 仍持有完整结果/未决保护，H06 只拥有有界软保留依赖。扫描与 GC 分别推进 cursor 与 floor，缺口由 H04 在解除观察保留前可靠记录，二者取有效续读位置但被放弃区间仍可识别。无可信退出事务时继续保持原依赖。 [H06 §6–7](../../host/06-watchdog.md#6-最小持久证据与报告模型)

在 Host 可信内部，候选紧凑头与水位接口如下。整数用 `bigint` 保住 SQLite 的序列精度。这些类型留给同进程内部读取接口。

~~~ts
interface CompactFactHead {
  readonly factSeq: bigint;
  readonly factVersion: number;
  readonly operationId: string;
  readonly intentSeq: bigint;
  readonly intentLogicalMs: number;
  readonly ordinal: number;
  readonly phase: 'intent' | 'dispatch' | 'result' | 'reconciliation';
  readonly dispatch: 'not-dispatched' | 'attempted' | 'uncertain' | 'not-applicable';
  readonly outcome?: 'rejected' | 'failed' | 'succeeded' | 'pending' | 'unknown' | 'closed_uncertain';
  readonly matchingEvidence?: Readonly<{
    mode: 'effective' | 'raw_rejected';
    encodingVersion: number;
    keyId: string;
    digest: string;
    effectiveFromSeq: bigint;
  }>;
}

interface ObservationCoverage {
  readonly committedCursor: bigint;
  readonly gcFloor: bigint;
  readonly gaps: readonly Readonly<{ fromSeq: bigint; throughSeq: bigint; reason: string }>[];
}
~~~

## 7. REL05 跨仓发包门禁

下面顺序适用于正式开工之后。本文的已发布产物核对不代表这些候选接口已存在或工序已执行。

1. **归位**。平台从经过审查的元数据基线开始，执行 §1 的独立归位。版本改动与后续契约实现分别审查。
2. **平台实现和回归**。IM02/IM04 按冻结条件落真实钩子，保留旧 consumer 路径。先通过平台 check/contracts、包测试、Adapter 集成及相关 IM02/IM04 回归。明确本次启用的 profile 与五包精确候选版本。
3. **本地 tarball**。在已审平台输入上，使用 Node 24 LTS、锁定工具链及仓库外新的空绝对目录。脚本的双构建、payload 比较、Core-only/SDK-only/完整 Host 三组的独立安装与冻结重装都应通过。核对 `release-manifest.json` 的每个要求阶段及实际退出状态。保留输入提交、payload 清单、五包摘要和验证日志。

   ~~~bash
   release_out="$(mktemp -d "${TMPDIR:-/tmp}/aotui-rel05.XXXXXX")"
   node scripts/release-local.mjs --out "$release_out"
   ~~~

4. **隔离产品联编与契约冒烟**。使用 `release_out/artifacts` 的同一批精确 tarball，在临时产品消费者中验证真实 Host 接口层，覆盖组合 X01/X07 的原资源与授权关联。仅临时消费者的装包清单/override 指向候选，完整安装图解析到该临时目录。检查公开导入和 `pnpm exec tsc --noEmit -p <consumer-tsconfig>` 执行结果，开启严格类型检查并检查库声明。产品端严格 Provider patch 使用相同验证方案。类型冒烟后，用同一批已安装产物跑普通 SDK Probe、真实 Worker、受控 Provider fixture 和故障边界断言。
5. **Owner 审核与 Registry 复验**。前述关卡通过后提交平台输入、精确版本/兼容矩阵、tarball 摘要和证据，提请 Owner 对 REL05 下的新 RC 发布授权。获授权后按 D03 REL03 发布对应已验证字节，再以真实 Registry 精确版本独立安装验证。产品独立升级 lockfile，执行 D01/PBR08 和适用 G gate。

| 冒烟必须展示 | 关联边界 |
| --- | --- |
| Legacy 消费者公开导入与旧 v9 交互，Core bundle 与 Driver patch 切实生效 | REL02，旧 consumer 首装及冻结重装 |
| 许可取消竞态、debounce 可见、实际 retry 逐次 C、重复 ID/截断/拒绝后零 Client Tool、摘要真实零工具、有界回复/清理 | X02/X04，T01–04、S03/S06–10、R06–07、K01/K02 |
| E 确证未发的结构化拒绝、已尝试异常不确定、同原 operation 的迟到 F、完整预算后结果、数据库故障时下一阶段零作者回调以及资源实释放 | X03/X06，R08–11/R20，W01 捕获边界 |
| v9 可选/必需兼容组合、D2/S2 后 D3 省略仍完整（含显式空 S2）、preview 取消持有、空初帧零业务供给、D 后才确认真实呈现、同 Session Static 重建 | X04/X05，S09、P01-01–21 与冻结的两个 Conditions |

类型和受控冒烟确认跨仓接口可用。真实 Provider 和持久 Host 联验依 IM03/IM04 与 D01 的适用证据等级另验。 [REL05](../04-platform-release-and-repository-split.md#rel05--双仓持续迭代) · [D01](../01-integration-acceptance.md) · [IM04](../batches/04-versioned-static.md)
