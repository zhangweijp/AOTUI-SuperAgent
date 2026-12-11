# SuperAgent 新组织方案 · 实施计划（待评审）

基于 [组织与认知设计](../decisions/agent-organization-and-cognition-design.md)、[D02](02-implementation-plan.md) 和产品基线 `b4b4e93566b67a4a1b172a4819a458227dd54a90`。这是增量路线和接力顺序，不修改冻结契约，不代表已开始产品代码或获得发布授权。

## 先交什么

先在**现有三人、单部门、Office、原私聊回执**上证明岗位行为与普通资料可以安全分离，再证明角色分工确实改变结果。第一刀不造 Position 表，不新增管理界面，不换模型、不动平台包，也不把 Work Loop 变成程序状态机。如果更短的可信岗位说明、现有 View 和现有授权已足够，不再加字段或重构。如果有确定的 C0 回归，不用新设计掩盖，先停分片查清。

当前代码锚点：

- [建司](../../super-agent-host/src/human-api/companies.mjs) 把同一角色文本放入 Profile 与 Host instructions；[Host 发送链](../../super-agent-host/src/agent/managed-driver.mjs) 已按 Agent controlRevision 组装可信 System Message。两边缺的不是新 ContextRegion。
- [Office 组织服务](../../apps/office-app/src/service/organization.ts) 允许 Chief 和有范围的主管改普通 Profile，并已推进 MyRole 版本；[Home](../../apps/office-app/src/service/projections.ts) 已按角色筛员工、待办和委托。已有差异先复用，不增第二套页面/ACL。
- [Host Registry](../../super-agent-host/src/storage/registry.mjs) 有身份、模型配置、安装授权和控制版本，`ensureAgentBinding` 是绑定/重放能力，不是现人员工的通用编辑 API；[Human API](../../super-agent-host/src/human-api/service.mjs) 已读组织并提供有限控制。不能把这些能力表述成已有任意调岗、任意安装或岗位编辑。

## 两条工作线，不互相替代

**C0 线（原样保留）**：按 [IM07](batches/07-c0-system-acceptance.md) 和 [候选包记录](validation/desktop-acceptance-decision.md) 收口。先核对角色自己的合法任务页能否读到逐项材料；真模型同一笔退回、修订、独立部门稿、两级验收、原私聊唯一正确交付，以及正式故障、权限、签发项，各依据原证据标准。新组织实验不改变原评分、入口或冻结用例，也不把它们标为已通过。复用已通过的受控分支，不重建。新组织设计/受控离线验证可并行，但不替代 C0 生效门，不在原验收中混入未批准的行为变动。

**组织增量线**（下表为依赖，不是工期承诺）：

| 分片 | 最小改动与文件责任 | 可交接的退出条件 |
| --- | --- | --- |
| **1. 可信行为与普通资料分离** | Astra 确认最小行为文本：通用原则＋每 Role 的职责、权责提示与 Work Loop；在产品可信组合处提供，不让 Office Profile、聊天、任务或 Memory 拼入 system。Host Sol 从 `human-api/companies.mjs` 与现有 Host context/registry 边界入手，复用当前 instructions/版本约束；Office Sol 仅负责 MyRole 展示与对应回归，如已有发布足够则不改。先只在合成、独立数据域证明首片；建司兼容按下一节验证后再决定启用。 | 真实发往受控模型的请求中，可信文本只出现于预期 system 槽且仅一次，普通 Profile 更新只在恰当的 App 数据区域；冷重启、当前 grant、P01 版本、回执与既有 C0 同条件对照。未加入新表、依赖、区域或工具。 |
| **2. 用现有 Office 验证角色分工**（1 的来源签清后） | Office Sol 负责 `service/projections.ts`、应用 Views 和对应测试；仅在已存在的 Home/TaskDetail 中补无法行动的明确缺口，例如给当前审核人突出当前稿和下一步，给当前执行人显示获准依据与反馈。保持实际 ACL、Ref 和任务版本；正常更新不制造新唤醒。复用真实 Worker/合成材料和受控旅途。 | 三角色各能在本页选择正确下一步，非责任人没有操作权，私聊/Memory 不扩读。用真实模型分别看简单目标不必派单、需要专业复核的目标是否有独立增益、受阻是否按权责升级；禁用固定 Tool 顺序伪造自主工作。失败先在材料、文案、现有交互中定位，不先加工具或层级。 |
| **3. 可信 Owner 最小编辑**（1–2 给出实际问题后） | 分开小提交：优先验证已存在的 ModelProfile 选择和单员工配置边界，再设计一段经授权的岗位行为说明；Office 持组织事实，Host 持模型、准入与 grants，Console 只调受信 API。先选一个可独立提交的写入口；改岗/调部门、应用安装和跨双库变更分开审，先不提供任意综合 PATCH 或自由 Prompt 编辑。 | 对任一启用的编辑，当前租户、身份、幂等、旧版本与在途准入有实际负例；恢复后新请求只用当前版本，旧回执和未决任务仍在，降权不会延续旧 grant。Endpoint、密钥和内部说明不进入普通 App 或公开证据。 |
| **4. 有实际需求再扩协作**（独立评审） | C1 仍走 [IM08](batches/08-memory-c1.md)，E1 仍走 [IM09](batches/09-office-e1.md)。先选一个场景验证现有 Task/DM 明确不足，再选最小私有 Channel/Thread 或明确协调负责人；不扩大普通消息读权或破坏两级责任，不因收信自动广播唤醒。Knowledge、Calendar、按岗接入专业 App 各自有需求才做。 | 语义、可见性、精准 Attention、撤权、验收和回执用已有业务路径验证；没有法定权限或可复用平台边界，不接入。每个扩展可独立启用并回归 C0；不预设 C1/E1 排期。 |

### 分片 1 不能跳过的兼容性

`beginProvisioning` 会持久化请求和 allocation；Office 用 `operationKey` 对包括 Profile 的请求做幂等，Host 同 Agent 绑定也校验 instructions。**旧请求可能在 Office 已写入、Host 尚未推进阶段时中断**；直接换默认文案再重放会冲突。拟用现有私有 allocation JSON：新操作在任何副作用前持久化每名员工的**准确种子快照**（独立的 Host instructions 和 Office Profile，非密钥、非长期组织事实），之后只按该原操作快照重放，不用当前模板重算；真正缺快照的旧请求仅重放固定的 `b4b4e93` 旧种子，字段存在但不完整或非法则停止，不降级。这个快照只为恢复准确输入，不是另一个岗位配置来源；不改表、不创建模板服务。不能按文本相同、时间或当前阶段猜旧来源。

先验证：存入种子后未开始、Office 已提交但 ACK 丢失、Host 已绑定一部分后三个点逐一重启；同一键实际只建一家公司，每个 ID、绑定和授权不变。保持已完成公司的原资料，不把旧 Profile 提升/清空，也不静默改历史；新建启用与旧数据迁移分别签核。旧二进制未证明能重放新格式之前，不在尚有新格式未结操作的同一数据目录降级；不能靠恢复数据库快照抹掉后来产生的业务记录。

## 最小改动与审批界线

- 当前提交的内容仅为方案；冻结 [H01](../host/01-host-architecture.md)、[H03](../host/03-session-context.md)、[H05](../host/05-security-permission.md)、[A01](../apps/01-organization.md)、[A02](../apps/02-chat.md)、[A03](../apps/03-task.md)、[P01](../platform/01-versioned-static-view.md) 不变。可先用现有 API、测试夹具与公开源码做对照、设计与只读取证。
- **待决定／先批准**：可信岗位说明由谁编辑及用哪个权威存储；旧建司与控制版本的迁移/回退；新的组织角色关系和跨部门授权；真实 Provider 或签名候选启用；任何冻结行为、API、Schema、依赖或平台公开包合同变化。由 Astra 把原因、最小差异、失败边界、回退和验收写回相应唯一契约，Review 后再施工。普通 Profile 仍是数据，授权不足明确拒绝；不新增兜底提权、强制 Workflow、中央业务 Engine、权限引擎、自动花费治理或第二套运行循环。

## 同一分支接力

- 方案分支 `plan/agent-organization-cognition`。每人一个不重叠的文件范围，Astra 负责公共契约、接口、锁文件及合流；同一文件只有一个写者。并行工作使用各自工作树；不动 Owner 的本地未提交内容。
- 写前同步远端。一个完整可独立接手的文件改动就做一次最小核对并立刻 commit、push，核验远端 SHA，不等全批或统一签发。用正常 fast-forward；并发冲突时取最新远端、核对自己路径、重放自己的提交，绝不覆盖别人或 force push。若 GitHub 直接写文件，成功即为远端提交，读回核验。
- 每次交接记 SHA、范围、已跑/未跑/已知失败、接下一个动作；额度不足时保持远端最后一个接手点，不把未发布工作说成已完成。可 pull 不等于可合并/签发；未过门不合并、不自动改主分支。

## 当前交付顺序（接续 `3f51c22`）

1. **先关闭可验证的业务缺口。** 已交付的可信岗位指导分离、角色待办和新建按岗选模型按[已有证据](agent-organization-acceptance-plan.md)复用。并行先修修订要求的来源对接收人的可读性，以及 Memory C1 的原库迁移和新记忆理由；一项完成不等另一项。
2. **Owner 管理按风险展开。** 先只改公司名与简介（[A01 §3.1](../apps/01-organization.md)），再补同一可信入口的部门／员工资料与有实测依据的最小组织操作；不把普通资料变成系统指令。新增成员、岗位生效和各 App 授权按 H05/A01/A03 核对待办责任及安装身份。单员工在职换模保持独立：先证明同披露域、回放兼容和在途结算；跨域必须有干净后继，不靠编辑现有共享配置绕过。
3. **Memory 与协作不混到 C0。** 按 IM08 补稳定空间、版本化 Resident 和真实接入；按 IM09 拆 Channel/Thread、Knowledge、Calendar，各自独立启用，先从可审计的现有授权与一个真实用例起步。跨部门负责人或额外应用若无现行关系规则与实证需求，先定义 A01/A02/A03 或 H05 的最小差异，不预建引擎、服务或权限。
4. **统一验收时保留证据分层。** 产品能力、合成离线证据、未授权/未运行的真实模型与 Mac 原生门分列；一次历史首稿与一次未完成退回不合并成真 F02。独立工作继续推进，不因一个外部门停工；可接手提交立即推送，不要求 Owner 每小项确认。
