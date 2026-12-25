# 多模型会话压缩迁移

源代码基线为本地 deepseek-harness 的 `5cbf6b8d61`。目标为 AOTUI-SuperAgent 的 `integration/office-unified` 工作区（基线 `c0eff88`），实际安装的 `@aotui/agent-driver` 为 `0.4.0-rc.4`。以下源路径相对 deepseek-harness，目标路径相对 super-agent-host。源项目只读，未复制其 Migration 目录或修改依赖。

## 为什么多模型能共用压缩

Harness 把协议编解码留给模型适配器，压缩层只看路由后的模型信息、计量结果和会话当前可见消息。先读 `docs/subsystems/compaction.zh.md`，再沿以下路径核对。

| 问题 | Harness 实际路径与行为 | Host 映射 |
| --- | --- | --- |
| 如何接入模型 | `packages/llm/llm-pi-ai/src/{catalog,provider,adapter}.ts` 从内建目录、显式覆盖或默认值解析模型，按 API 选实现。一次调用冻结路由、配置和凭据。模型通过 resolveModelInfo 暴露 contextWindow 等能力，流经统一消息块和 usage 契约。 | `src/model/provider-catalog.mjs` 先按原始 route、model、接收地址查目录，再由 catalogDriverConfig 转为适配器 ID。凭据和许可仍来自 `src/agent/scheduler.mjs`。 |
| 当前用了多少 | `packages/llm/token-meter/src/{index,measurement-projection,route-pricing,turn-usage}.ts` 在同一日志 revision 计算工具、消息和路由图片价格。最近成功请求的规范化头一致且用量不低于完整估算才采用实测基线，再加可见历史有符号差值。实测合计为非缓存输入、缓存读写和输出，推理属于输出。无匹配时重新估算。 | 模型驱动用相同的协议编码器预检和发送。目录中地址、路由和模型均匹配的常规请求会依据前一次已提交输入的实测用量和当前输入的变化估算。历史记录无法复用时沿用 UTF-8 字节估算。详见下文。 |
| 何时自动处理 | `packages/compaction/compaction-basic/src/{index,config,region}.ts` 在 agent/pre-step 读取有效路由，默认 auto 开启。W 是窗口，O 是请求输出上限或适配器默认值，默认阈值 floor(min(0.8W, W−O−65536))，尾部预算 0.16(W−O)。达到阈值先剪工具结果再复测，默认允许一次追加压缩。agent/request-error 对确认溢出跳过通常阈值和保留策略，只有可见历史确实改变才允许重试，默认一次。 | `src/agent/history-compaction.mjs` 和 `managed-driver.mjs` 使用 Driver managed.recovery。沿用已验证的显式预算，其他精确匹配目录的模型预留 min(maxTokens, floor(W/2))，避免最大输出等于窗口时挤掉全部输入。以 min(W−O, 显式 maxInputTokens) 为预检界限。字节估算本身偏保守，小窗口不再扣固定 65536。自定义地址、模板未匹配、未知模型不猜窗口，等待明确的 HTTP 400 上下文错误。鉴权、限流、通用 413 和网络错误不触发。 |
| 哪些内容进入摘要 | 源按可见位置选择平衡范围，首条系统消息除外。默认 `summarizer.ts` 复用前缀、工具声明与工具历史，追加摘要指令，用最新作答模型调用 ctx.llm.stream。可配置独立摘要模型。 | H03 要求无工具、无当前授权投影的独立纯文本请求。Host 按 publicationSeq 分页，沿用旧检查点，选择完整发布前缀。总估算低于输入界限的 1.5 倍时尽量保留 16% 的近期历史，更高压力或确认溢出时至少保留最新完整单元。按字节和配对边界选择，不按消息数截断。系统、实时视图、Office Active Tail 和新通知重新采样。 |
| 提交和失败 | `packages/compaction/compaction/src`、`packages/session` 和 `snapshots/session/compaction-{output-reserve,recovery,summary-headroom}/session.v4.jsonl` 可核对 start、summary、带 replace 的 user/message、end。锁与摘要审计事件不直接发给模型。被遮蔽 seq 按可见位置列举，替换后可能不单调。失败记录 end，已持久剪枝可以保留。 | `src/storage/{journal,checkpoints}.mjs` 保留原始交互、执行事实与模型请求。摘要通过原 Run 和 permit 的 transportGate，零 Attention 交接，验证完整响应、缩小幅度、未决操作、控制版本、模型版本、原检查点和发布序号。原子更新同一 Session 的 activeCheckpointId。失败、取消、未提交即退出时原指针有效，已提交后重启从新指针加载。撤权沿用 registry 的指针失效及 journal 的隐藏投影。 |

## 协议、工具和边界

- 基础组合 `packages/bundle/base/cordis.patch.yml` 已挂载 token-meter、basic、手动 compact、工具剪枝和图片卸载。能力本身可选。基础组合工具文本超过 8192 字符保留头 4096 和尾 1024，富块顺序不变。图片超额时按出现位置替换旧图片，原附件不变。手动范围、模型级策略、另选摘要模型、切换预压缩依赖具体组合或设置。
- Harness 的 `llm-pi-ai/src/{replay,prefix-binding,adapter}.ts` 维护协议重放信息。Anthropic 有前缀签名绑定和延迟工具更新占位，Responses 有项目身份和签名，Gemini 有 thoughtSignature，Chat 按调用 ID 关联结果。目标保留 Driver 的原生消息编码、验签和调用校验。Chat 使用 messages，Responses 使用 input，Anthropic 使用 messages 和分离系统内容，Gemini 使用 contents 和 generationConfig。OpenAI 已完成轮次仅在压力下移除可识别的空文本加密推理，活跃链与数据库不变。
- Driver 先尝试省略工具载荷、拟合视图，仍超限才调用 Host。配对和原始结果在日志保留，压力下模型可能只收到结果占位。Host 对同一发布内的调用和结果逐一配对，跨请求允许 ID 重复。旧结果摘录保留工具名和有界首尾文本，附件为占位，排除原始调用参数、签名和推理。未知结构、未配对、未决恢复事实不能穿越。撤权隐藏占位不回查底层内容。已交接通知仅保留通用历史标志。
- 摘录受 192 KiB 和输入界限 75% 的双重限制，超大文本按 UTF-8 边界摘取，极长历史可能省略中间细节。摘要标明覆盖边界，避免重复调用 ID 和相同摘要造成输入去重误判。每次压缩只能调用一次 runSummary。Driver 先核验完整响应，再投影正文，拒绝工具和非完整结束。无第二个许可或嵌套 Driver。rc.4 在工具后通过 onCompactHistory 是否存在判断能否推迟预检，真正的提交只在 managed.recovery 发生。
- 对确认超限，存储事务核对最初业务发送的摘要哈希、运行许可和候选责任，重建后必须更短。压缩过程中新增的 Attention 保留到重新采样。暂停中断模型请求，恢复沿用原会话。换模前先按目标预算预检，需要时由最近一次成功回复的模型摘要。隔离验证不启用历史恢复。
- 未增加普通用户选项、数据库迁移或手动命令。单个不可压缩的最新交互、实时视图或工具声明本身超限、摘要失败或供应商不返回受支持错误时，仍可能有界失败。实际字节估算可能比 tokenizer 更早触发。未使用真实线上模型验证费用、响应质量或私有网关错误格式。

## 用量校准

`src/agent/context-meter.mjs` 在每个会话内读取上一条已发布的普通业务请求。只接受与本次模型配置及版本、员工、控制版本、会话、检查点、历史位置匹配的记录。运行和发送尝试必须已成功提交。系统指令、工具声明、模型及其他非对话字段的摘要也必须一致。已有运行记录只增加请求配置的 SHA-256 摘要和一个数字，计量模块不另存请求正文或工具定义。

对编码后的 JSON，T 是 UTF-16 长度的四分之一加上 UTF-8 字节数与 UTF-16 长度差的 0.625 倍，整体向上取整。这是参考源项目对文本的估算方式并提高非 ASCII 文本权重的近似算法。设上一次输入用量为 U，前后两份请求的估算值为 T₀、T₁。优先读取模型报告的 inputTokens。缺失该字段但有完整的 totalTokens 和 outputTokens 时，按两者之差还原输入。单独的总量不能作为输入。预估输入为 `U + (T₁ − T₀)`。这里按产品要求放宽 Harness 的下限，即使 U 小于 T₀，也以实测为准。大量删除导致校准结果非正或数值越界时，改用 T₁。由于上次返回的内容已在本轮输入中计量，不再额外加输出用量。驱动统一加上至少 256 个 token 或 5% 的余量，取较大值，另为每个消息和工具留出 8 个 token。余量和消息条数上限无关。

`patches/agent-driver-catalog.patch` 让预检与最终发送共用这个估算入口，原始字节数仍用于发送校验和确认溢出后的缩短检查。冷启动无有效用量、旧版记录、请求头变更、媒体输入和摘要请求沿用原字节估算。显式预算、切换首包、隔离验证和未知端点沿用各自的原有路径。这个估算没有调用精确分词器，仍可能提前压缩或遇到服务商窗口拒绝。升级工作区后需要按照锁文件更新依赖以应用补丁。

## 复现

在目标仓库根目录、已安装当前工作区依赖的 Node 24 环境运行。第二组需要允许监听本机回环地址。测试创建内存 SQLite 或独立临时 Host 目录，无需生产密钥。

```sh
cd super-agent-host
node --test test/managed-driver.test.mjs test/history-compaction.test.mjs test/context-meter.test.mjs
node --test test/context-compaction.test.mjs test/pause-resume.test.mjs test/static-presentation.test.mjs test/model-switch*.test.mjs test/storage-host.test.mjs test/office-attention-context.test.mjs test/owner-active-tail.test.mjs test/provider-catalog.test.mjs
```

本次分别通过 94 和 33 项。第一组验证中文长历史在实测值比估算值低时保留原文、四类协议跨重启校准、高用量提前压缩、基线失效与回退，并检查短会话各目录路线、四类长请求、300 个发布单元跨页、重复 ID 的十轮工具循环、失败回滚、暂停摘要后重开、媒体及权限。第二组用回环模型向真实 Office Host 返回上下文拒绝，摘要期间插入另一条 Owner 消息，验证两条交接、同一会话、一次检查点以及重启后仍使用摘要，另回归暂停、视图、模型切换和存储。没有运行源仓库测试或全仓测试。

## Responses 混合摘要与失败恢复

### 根因与证据

安装版 `@aotui/agent-driver 0.4.0-rc.4` 的 `AgentDriver.runSummary` 在流结束后用 `content.every(p => p.type === 'text')` 判定整个响应，只要有 reasoning 项就令正文变为空串。它还独立拒绝超过 32 KiB 的正文。相同 Luna Responses 模拟流的纯正文对照通过，增加 encrypted reasoning 后修复前得到 `E_SUMMARY_OUTPUT`。此前 `scheduler.markFailure` 将此错误归到应用不可用，触发三次调度。HTTP 200 和 token 计数不能证明正文为空、混排或过长，现场六次中断未存原始响应，无法判断每一次具体原因。

### 上游默认链路

对照 deepseek-harness `5cbf6b8d61`。基础组合 `packages/bundle/base/cordis.patch.yml` 挂载 compaction-basic。以下路径相对 `packages/`。

- `llm/llm-pi-ai/src/stream.ts` 的 toStreamChunks 将 thinking、正文与结束事件分开。 `llm/llm/src/assembler.ts` 的 BlockAssembler 按块收集。
- `compaction/compaction-basic/src/summarizer.ts` 的 summarizeWithLlm 调用一次 stream，finishError 拒绝 error、aborted 和 max-tokens。summaryText 拒绝图片，仅留下 text。空白和纯推理失败，工具混入正文只保留正文。rawOutput 与给后续模型的摘要分开。 `config.ts` 默认 maxTokens 继承 65,536 的 headroomTokens，不按 32 KiB 截断。 `region.ts` 的 summarizeCompaction 拒绝加框后不再缩小的结果。
- `compaction/compaction-basic/src/index.ts` 普通压力失败时记警告后继续本轮。换模预检失败则保留原路由。收到明确的上下文超限后，必须有持久化缩减且未取消才能重试业务，默认一次。不会在同一次 summarizeWithLlm 内循环请求相同摘要。对照 `tests/compaction-basic.spec.ts` 的终止、纯推理、图片及无进展用例。

### 适配边界

- Harness 的 Cordis stream 和 Host 的托管 AI SDK 传输、执行许可、日志协议不通用。直接用上游函数对照，不额外引入第二条网络调用链。通过仓库 `patches/agent-driver-catalog.patch` 在原始流校验之后、request.accept 之前只交付按顺序拼接的正文，删除摘要的推理项、签名和远端 ID。普通业务的协议重放不变。Host 摘要请求无工具权限，即使夹有正文也拒绝未经声明的工具调用。检查点只保存文本，不保存 rawOutput。
- 已知预算的摘要上限取 65,536 和当前适配器限额中较小者。未知预算沿用接口默认。继续遵守 journal 单次模型结果 JSON 256 KiB、checkpoint JSON 512 KiB 的既有存储边界。用加框后实际字节检查是否缩小，未引入截断。
- 本地进入恢复时已经超出安全发送预算或遭服务端拒绝，不能像可选提前压缩那样直接再发超限原包。无可用正文或无缩减时保留原指针与待办。原始请求的校验原因留在 attempt，调度层使用 E_SUMMARY_OUTPUT 或 E_SUMMARY_NOT_SMALLER，显示上下文压缩未完成，不自动反复扣费。治理页恢复后重新采样。此阻塞沿用进程内调度状态，重启可重新评估。业务请求的 429、503 和配置错误策略不变。

### 复验

在仓库根目录运行，源目录需已安装并构建工作区依赖。上游对照脚本使用模拟流，不发模型请求。打包测试从 App 中启动实际的 Node、Host 和 Driver，只使用临时数据库与本地模拟服务。

```sh
node scripts/verify-harness-summary.mjs /path/to/deepseek-harness
(cd super-agent-host && node --test test/managed-driver.test.mjs test/scheduler-lifecycle.test.mjs test/context-compaction.test.mjs test/composer-selection.test.mjs)
(cd apps/human-console && pnpm run typecheck && pnpm run test:run)
pnpm run build && node scripts/package-mac.mjs
AOTUI_DESKTOP_TEST_APP="<上一步最后输出的 .app 绝对路径>" node --test super-agent-host/test/context-compaction.test.mjs
```

期待 Chat 与 Responses 都只提交一个纯文本检查点，并发消息及重启后新消息继续正常交接。混排摘要后 followup_pending 自动恢复到 idle，原工具只执行一次。纯推理、空白、工具、断流和未缩短的摘要不替换检查点。调度测试推进模拟时钟，在用户主动恢复之前不再发起相同请求。
