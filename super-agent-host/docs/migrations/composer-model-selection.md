# 输入框模型选择与推理等级

源为 deepseek-harness 5cbf6b8d61 的 `packages/client/ui-model-selection`（catalog、ModelSelect、model-menu-pane 与测试）、`packages/llm/llm-pi-ai/src/{models,adapter,catalog}.ts` 和 `llm-deepseek/src/{model-info,serialize}.ts`。本次迁移输入框入口。保留 SuperAgent 原有团队协作机制，未加入协作模式开关、斜杠命令或独立的模型配置系统。

## 使用与边界

- 完整对话和浮窗共用 `ChiefConversationPanel → ComposerModel`。菜单按服务商分组，展示已有有效配置和配置名徽标。超过四项可按模型名称、ID 或配置名模糊搜索。方向键循环，Enter 或 Tab 选择，Escape 或 Shift+Tab 返回。错误留在菜单内。选项来自 Host，缺少可靠推理能力时隐藏等级行。默认等级来自对应适配器。
- `requestModelSwitch` 沿用 Owner API、员工身份、控制版本、配置版本和操作幂等键。配置不变时，等级从下一次 Run 读取，已采样请求及重试不变。变更模型时，预约保存在该员工会话的 managementOps 决策，原工具链和恢复先完成。下一次业务请求通过完整预算和授权检查后，随发送许可原子应用。可选回原配置，阻塞时检查页面提示。未修改团队其他成员、模型密钥或全局默认。
- 在输入框选中目标配置即授权该员工把当前可见的会话和工作上下文交给目标。允许跨账号、服务商和协议。只切换推理等级不会改变接收方。原请求和工具结算仍归本轮采样的模型。
- 新建 DeepSeek 配置优先使用 Harness 原生 `deepseek-official`（DeepSeek Messages，`https://api.deepseek.com/anthropic/v1/messages`）。模型列表、窗口、输出预留、等级和发送参数直接来自上游 DEFAULT_MODELS、modelInfo 和 serialize。Flash、Pro 均默认 High，选择器按 ModelSelect.tsx 隐藏非默认的 Off，展示 Low、High、Max，保留解读已保存 Off 的能力。未加入 DeepSeek 账号登录流程。
- 已有 `deepseek` 仍用原 Chat Completions 接口和凭据，遵循 Harness 的 pi-ai 路径。无自定义配置时，支持 Off 的模型默认 Off，其他模型在没有声明默认等级时显示 Default。Chat Flash 支持 Off、Low、High、Max，Chat Pro 支持 Off、High、Max。切换配置时只使用新模型声明的默认等级，不沿用前一个模型的等级。
## 多模型等级来源与发送

在 Node 24 下执行 `node scripts/generate-reasoning-levels.mjs <Harness 根目录> <已安装依赖的 @earendil-works/pi-ai 1.10.0 包目录>`。生成器读取源项目和锁定版本的模型数据，产出 `super-agent-host/src/model/reasoning-levels.json`。运行时无需访问源仓库或探测服务商。更新目录、pi-ai 或 Driver 编码器后需重新生成并跑下方全量测试。

1. `catalog-routes.mjs` 与 Host 共用路由。执行上游 `resolveRouteModels` 合并模型目录和协议配置，再用 `getSupportedThinkingLevels` 读取 reasoning 和 thinkingLevelMap。映射为 null 的档位不可选，Xhigh、Max 必须显式声明。没有推理能力就隐藏菜单。共核对 1,605 条可路由记录，按服务商和模型计，含 1,406 条 pi-ai 推理记录和 2 条原生 DeepSeek 推理记录。
2. 对每一档执行 pi-ai 的 `streamSimple`，在 `onPayload` 处仅截取生成参数并中止发送。OpenAI Responses 使用 reasoning，Chat 根据适配器使用 reasoning_effort、开关或模板参数，Claude 使用 thinking 和适用的 output_config，Gemini 使用 thinkingConfig 的等级或预算。不同档位可产生相同参数。Cloudflare 的 7 条和 NVIDIA 的 13 条记录在上游允许选择，但兼容标记禁止发送强度参数，保留空参数行为。
3. 配置页 `ModelReasoningEfforts` 遵循 Harness 的 `ui-settings-models/src/client/protocol-rules.ts`。自建接收地址不按同名官方模型猜测。用户可声明该接口支持的等级和请求值，Google 只允许固定等级。Host 按配置版本保存并验证，未知等级被拒。显式关闭、还原目录和 Off 分开处理。配置别名只能替换上游生成的标量值。
4. `reasoning.mjs` 按会话、配置版本和模型选取参数。`managed-driver.mjs` 和 `patches/agent-driver-catalog.patch` 保证预检和实际发送使用同一参数，核验 Anthropic 签名，按本地 SDK 实测上限预留 Claude 输出。Gemma 请求在校验前还原被 SDK 并入用户消息的系统指令。没有修改相邻仓库或手动编辑依赖缓存。
5. 沿用 Host 已接入的传输和授权。OpenRouter 的非 Chat 模型和 Bedrock 使用 Harness 的协议覆盖路径适配项目现有 Chat 接口。Mistral 仍用 Chat，Vertex 仍用 Express。没有新增 Converse 签名、OAuth 或专用登录协议。Azure 部署别名与模型 ID 不一致时需要显式声明等级。离线编码通过不代表服务商允许该部署或接受请求。

## 会话换模

| Harness 入口 | SuperAgent 落点 | 行为 |
| --- | --- | --- |
| `ui-model-selection/src/client/service.ts`、`api/session-controller/src/commands.ts#selectModel` | ComposerModel、Owner API、registry、scheduler、model/switch | 选已配置的 provider、model、effort。切换服务商无需同账号或同端点证明。目标选择立即回显，持久化到会话，首个新业务请求准入时更新员工绑定。 |
| `compaction-basic/src/index.ts#switchedHeader` 和 pre-step | managed-driver、Driver 补丁、context-meter | 重新取目标输出预留和窗口，先对完整历史预检。使用目标协议编码，旧配置的服务商私有推理与引用仅在发送副本中移除。 |
| `compaction-basic` 的 compactionAnsweredRoute 和 overflow recovery | journal、checkpoints、managed-driver 的 compactHistory | 从同会话最后已发布的业务响应恢复摘要归属。按原版本和凭据发摘要，沿用同一许可。单独记录摘要实际接收方。目标首次报超限时先摘要再重试，未成功回复的目标不能接管摘要。 |

Host 通过已有事务和检查点保存状态，无数据库迁移。与 Harness 的全局默认不同，员工绑定只影响本人。已准入的工具链先结算，未派发的消息继续排队。原摘要配置不可用或版本失效时拒绝把摘要转交给猜测的服务商。既有 compatible 的私有容量记录可继续限制该接口，无记录也可直接选择。未知容量没有可靠的提前阈值，仍可按服务端确认的超限恢复。Host 只支持已接入的协议、可验证的历史内容和工具。未引入专用登录、全局默认模型覆盖或协作开关。

## 验收

在当前依赖已安装的 macOS、Node 24 工作区根目录执行。Host 测试仅用临时数据目录和模拟模型。

```sh
(cd super-agent-host && node --test test/reasoning.test.mjs test/model-discovery.test.mjs test/composer-selection.test.mjs test/managed-driver.test.mjs test/context*.test.mjs test/history-compaction.test.mjs test/pause-resume.test.mjs test/static-presentation.test.mjs test/model-switch*.test.mjs test/storage-host.test.mjs test/office-attention-context.test.mjs test/owner-active-tail.test.mjs test/provider-catalog.test.mjs test/scheduler-lifecycle.test.mjs test/native-model*.test.mjs)
(cd super-agent-host && AOTUI_VERIFY_REASONING_CATALOG=1 node --test --test-name-pattern='all reasoning selections' test/managed-driver.test.mjs)
(cd apps/human-console && pnpm run typecheck && pnpm run check:boundaries && pnpm run test:run)
pnpm run build && node scripts/package-mac.mjs
```

本轮 Host 189 项、Console 126 项全部通过，类型、边界、打包和签名检查通过。构建会重写 Office 产物，请与 Host 进程测试串行执行。独立 Host 拦截模型请求，验证同凭据切换 DeepSeek Flash 到 Pro、重启后首包 Max、下一轮 High、其他员工仍用 Flash，以及跨账号选择成功、不支持的等级被拒。另验证原生 Messages 和 Chat 两条路径、各协议实际编码、签名缺失不派发工具、压缩、Usage、Active Tail 和暂停恢复。

实际打包窗口使用全新 user-data-dir、虚拟凭据和五个配置。打开菜单核对初始 High，键盘下钻，验证 Flash 和 Pro 均只有 Low、High、Max，先选 Low 再选 High，搜索后选择 Pro 和 Max。转到团队页打开浮窗，核对暗色菜单。退出测试实例再打开同一测试目录，确认下轮选择仍在。截图见仓库 `output/playwright/deepseek-{model,efforts,search,floating,full}.png`。未验证在线服务商返回质量、账号可用性、真实计费或公证分发。

全量测试在本地 SQLite 和模拟 fetch 上遍历 1,408 条推理记录的默认值和 6,577 个等级，共 7,985 次请求编码检查。Vercel 的 spacexai/grok-voice-3.0 窗口只有 4,096，完整 Office 测试输入放不下。先断言原预算拒发，再仅对这条记录用模拟窗口检查 6 次编码。生产窗口保持不变。

打包版另用四个隔离目录验证 GPT-5.4 的 Xhigh、Claude Opus 4.6 的 Max、Gemini 3.1 Pro Preview 的 High 和自建 Chat 代理的 Max。配置页保存自定义映射 Max → ultra，重启后检查菜单。截图在 `output/playwright/reasoning-{openai,anthropic,google,compatible,settings}.png`。


跨服务商验收使用真实 Host 进程和模拟传输，按 OpenRouter Nemotron → GPT-6 Luna → Claude → Gemini → OpenRouter 发送，第一次选择后重启 Host。检查每步凭据、前一轮正文、加密推理隔离和最终员工绑定。另用 SQLite 和真实 Driver 验证预检摘要、HTTP 400 上下文超限、摘要失败、同一许可和三种目标协议工具历史不重放。打包验收使用虚拟凭据选择 GPT-6 Luna，刷新后核对，再点「继续当前模型」撤回。截图见 `output/playwright/cross-provider-switch.png`。
