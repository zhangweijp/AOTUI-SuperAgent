# DeepSeek Harness 网页搜索与抓取迁移评估

本次只调研。源为 `deepseek-harness@5cbf6b8d614020bb10f4c1343b0f26c61a40767f`，下文源路径相对 `packages/`，Web 包版本为 `0.3.0-rc.2`。目标为 AOTUI-SuperAgent 的 `integration/office-unified` 工作区，基线 `c0eff88`。没有开通联网能力、登录、调用真实模型或读取用户密钥。

## 建议与成本

**两项都能迁移。先接匿名抓取，再接独立搜索，保留按模型路由选搜索后端的能力。** Johnny 切换模型时仍可使用相同的两项本地工具。前提是目标模型能调用工具、员工获授权、对应后端可用。

| 场景 | 上游实际路径 | 凭据与费用 |
| --- | --- | --- |
| 已有公开 URL | 默认 `http`，本机匿名 GET | 无需模型或搜索 Key 即可读取静态页面，无独立抓取 API 费。模型阅读正文仍消耗 token。 |
| DeepSeek 官方或账号模型路由搜索 | 默认 `deepseek-official`，另开一次 DeepSeek Messages 调用 | 可复用匹配的 DeepSeek Key 或同源账号。服务端搜索不另按次收费，额外模型轮次消耗 token。 |
| GPT、OpenRouter、Claude、Gemini 等其他路由搜索 | 默认 `deepseek-search-api` | 需要可用的 DeepSeek Key 或账号。单有其他厂商的模型 Key 不能调用这条路径。 |
| 显式选择云端抓取 | 可选 `deepseek-fetch-api` | 把 URL 交给 DeepSeek，需其凭据，按成功请求计费。 |

[DeepSeek 官方计费说明](https://api-docs.deepseek.com/guides/search/index.html)列出的独立 Search 和 Fetch 各为每千次成功请求 0.75 美元。HTTP 200 且搜索非空或抓取有正文才计费。五个不同查询全部成功约 0.00375 美元，另抓五次云端正文合计约 0.0075 美元，均未计模型费用。文档对 Auto 的概述不能代替该提交按路由选择的实际接口。账号套餐、代理转售价格和具体账户权限未核实。没有发现该版本内置的免凭据通用搜索引擎。

[OpenAI Web search](https://developers.openai.com/api/docs/guides/tools-web-search) 和 [OpenRouter Web Search](https://openrouter.ai/docs/guides/features/plugins/web-search) 各有厂商方案。是否能仅用已有 Key 取决于对应服务、模型支持与额度。这是另一种集成，不能据此推断 Harness 自动使用它们。该提交没有跟踪 Exa 或 Perplexity 搜索插件源码，不能把本机残留构建目录当作已交付后端。

## 默认装配与权限

- `bundle/base/cordis.patch.yml:489–533` 加载 web 服务、两种 DeepSeek 搜索、两种抓取和 tool-web，明确选择 http 抓取。Web App 在 `bundle/web-app/cordis.patch.yml:705` 禁用全局工具行，再由 `presets/{chat,standard,ptc,cordis}.patch.yml` 按 Agent 装配。设置入口在 `client/ui-settings-web-search`。
- `web/tool-web/src/index.ts#apply` 声明两项独立工具，均要求调用 Agent，允许并发。基础组合搜索 60 秒、抓取 30 秒，独立工具默认均为 30 秒。`readiness.ts#addWhenRouteReady` 按 Agent 注册，监听模型、预设、凭据和后端变化。就绪检查不发探测请求，凭据缺失通常隐藏工具，配置选择错误可以留到执行时返回结构化错误。后台检查有时间差，执行时仍须鉴权。工具本身没有给抓取增加逐 URL 审批。
- `web/web/src/index.ts#WebRuntime` 按显式配置、环境变量、路由偏好、唯一可用提供方选择。指定项不存在或不可用时报错，不静默改发。只有路由 ID 为 `deepseek-official` 和 `deepseek-account` 时默认偏好 Messages。OpenRouter 托管的 DeepSeek 模型仍按 OpenRouter 路由处理。
- `account/deepseek-auth/src/index.ts#order/candidate` 与 `web/web-deepseek-api/src/index.ts#resolveTarget` 将凭据绑定到目的地址。独立 API 自动模式下，账号路由先账号后 Key，官方 Key 路由只用 Key，其他路由先 DeepSeek Key 后账号。也可分别指定计费来源、端点和密钥引用。旧 Messages 使用自身的端点与 Key 引用，账号只在匹配账号会话且同源时参与。凭据请求拒绝跟随重定向，401 处理被拒凭据，撤销和取消会中断。SuperAgent 有模型密钥库，缺少 Harness 账号服务，迁入时先支持明确授权的 DeepSeek API Key。

## 从模型调用到证据

**关键词发现。** `web/tool-web/src/search.ts#parseSearchArgs/runSearchQueries/mergeSearchResults` 接收 `web_search({queries})`，每批 1–10 个非空查询，原字符串去重后并发。任一失败取消其余并整批失败。按名次轮流合并、按 URL 去重，默认整批最多 10 条。来源数不等于付费请求数。

1. `web/web-search-deepseek/src/provider.ts#DeepSeekSearchProvider.search` 将单条查询发到 `https://api.deepseek.com/anthropic/v1/messages`，默认 deepseek-v4-flash、4096 输出 token、关闭思考、服务端 web_search_20250305 最多使用 5 次。`mapAnthropicResponse` 只认结构化搜索结果块，缺块报错。优先用结果片段，缺失时按 URL 从引用补齐，不把模型回答当来源。
2. `web/web-deepseek-api/src/search.ts#DeepSeekSearchApiProvider.search` 直接 POST `/v1/tools/search`，默认 count 10、need_content 为 false，实例内默认每秒最多启动 5 次请求。默认开启 sendOriginalQuestion，从最新真人消息取文本，折叠空白后最多发送 128 个 Unicode 码点到 ori_question。`mapSearchResponse` 校验 URL、标题、片段、摘要、日期。共享 `transport.ts#dispatchDeepSeekWeb` 处理鉴权、HTTP 错误、取消和无效 JSON。
3. `modelSource/formatSearchOutput/searchMetaFromValue` 分别提供模型正文和界面元数据。每条 summary 默认限 800 字符，缺失时回退到 snippet，不能把 800 当成整个结果的上限。返回来源链接、日期、截断或无结果提示。系统提示要求引用 Markdown 链接，需要正文时再抓取。引用正确性仍需检查。

**按 URL 读取。** `web/tool-web/src/fetch.ts#applyWebFetchTool` 接收 `web_fetch({url})`。默认 `web/web-fetch-http/src/{policy,provider,index}.ts` 经 validateFetchUrl、HttpFetchProvider、requestOnce 和 readCapped 执行。只接收 HTTP(S)，URL 最长 2048 字符，拒绝内嵌账号密码。undici 匿名 GET，不带浏览器 Cookie，手动跟随同源重定向最多 5 跳。返回最终 URL、HTTP 状态、正文类型、正文与截断标志。非 2xx 也可能返回文本，不能当作成功取证。

- 默认 30 秒、5,000,000 字节、解码后 100,000 字符。声明长度超限直接拒绝，流中超限截断。按字符集处理 HTML、文本、JSON、XML，拒绝二进制。没有执行网页 JavaScript、登录、绕过付费墙或 PDF 解析。
- `renderBody/computeFetchOutput` 用 Turndown 和 GFM 转 Markdown，去掉脚本与部分不可见元素。深度超过 512 或转换异常给省略标志。工具整体默认上限 200,000 字符，包括 URL、状态、不可信提示、截断提示。属于页面转换，不保证精准提取文章主体。
- 可选 `web/web-deepseek-api/src/fetch.ts#DeepSeekFetchApiProvider.fetch` POST `/v1/tools/fetch`，只传 URL。把服务返回的 content 投影为文本。成功结果中的 200 是适配器赋值，不能证明原站实际状态。独立 API 使用 JSON 解码，不能套用本地抓取的流式字节上限。

## 迁入 SuperAgent 的边界

| 可复用 | 需要接入现有机制 |
| --- | --- |
| MIT 源码的查询校验、合并、结果映射、URL 与 MIME 策略、解码、HTML 渲染、不可信提示和测试样例。保留版权及许可。 | Cordis 的 ctx.web、AgentToolRegistry、账号、设置与展示依赖不能直接注册到 Host。参考 `src/agent/skills.mjs#source` 返回 tools、sidecar、driverArmedTools、executeManagedTool。由 `scheduler.mjs#activate` 装配并扩展 resolveToolBinding，校验租户、员工、安装、授权版本、会话与实际请求路由。 |
| 以普通客户端函数工具跨协议发送，复用 `managed-driver.mjs` 的 verifySource、armToolDispatch、recordToolOutcome、publishToolBatch，及 `storage/journal.mjs` 的执行事实、工具配对与撤权过滤。 | 已安装 Driver 的 `dist/core/llm-client.js#prepareInput` 在 managed 模式拒绝厂商代执行工具。不能仅开启模型 SDK 参数。新增联网权限须分别控制搜索与抓取，授权变化后撤下工具、取消在途请求并阻止迟到结果回流。搜索 Key 只在 Host 出站时解析，不进入模型参数或日志。 |
| 上游 `tool-web/src/trust.ts` 标明外部数据不可信。base 挂载 spill-local、spill-policy（内联预算 12,500 token）和工具结果剪枝（8192 字符以上保留头 4096、尾 1024）。 | 目标 Driver 单个结果 32 KiB，Host `history-compaction.mjs#planHistory` 对旧工具结果摘录约 4096 字节，另有日志 JSON 边界。长文先分段或按授权保存，模型收到有界正文、来源、状态、日期、截断与可复取引用。压缩后仍须能核查原证据。 |
| 默认 HTTP 服从进程 dispatcher。目标 `src/model/desktop-proxy.mjs` 已有桌面代理解析。 | 当前目标代理对 HTTP 与部分本地地址会直连。不能据此认定抓取仅可访问公网。代理解析和直连都要执行相同的出站限制，策略无法落实时拒绝。 |

**安全缺口是匿名抓取上线前的阻塞项。** 基础配置注释声称公网校验和连接固定，但该版本 requestOnce 直接交给 undici，`web-fetch-http/tests/fetch-http.spec.ts:404` 明确允许非公网目的地，`tool-web/README.zh.md` 也有警告。建议逐跳校验最终连接地址，限制回环、内网、链路本地和云元数据等目的地，处理 DNS 变化及代理二次解析。URL、查询与错误信息都可能携带敏感数据。默认不附带员工收到的原始指令，除非专门授权披露。网页不可赋予新权限或触发额外操作。参见 [OWASP SSRF 防护](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)和[间接提示注入防护](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)。

## 最小落地与验收

1. **授权与 Fetch。** 先用公开静态 URL 验证无搜索 Key 可读，覆盖非 2xx、超时、取消、压缩响应、二进制、过长内容、同源与跨源跳转、内网拒绝、代理不可验证和撤权。没有授权的员工既看不到工具，也不能通过旧调用继续访问。
2. **Search。** 接入独立 DeepSeek API 后再补 Messages 自动路由。用模拟服务验证失效凭据、空结果、批量去重、整批失败、限速、按目标鉴权和费用归属。切换 OpenAI、OpenRouter、Claude、Gemini、DeepSeek 时重新计算就绪状态，尤其检查第一轮；不转发无关模型 Key。
3. **Johnny 市场调研。** 经授权后先搜行业与候选竞品，再按公司打开官网、定价或发布页，记录每项结论的 URL、日期、原文证据与缺口。十条结果可能全属同一家公司。按独立公司去重并补搜，五家必须分别可核查。只有三家证据充分就报告三家和两项缺口，不能用搜索摘要或 404 补足。团队员工只按各自授权查证。长会话压缩、暂停恢复、重启与换模后检查引用可追溯且不重放已完成的付费调用。仅具备 Fetch 时可查已知链接，不能承诺自主发现五家竞品。

## 验证范围

本次用 Node 24 直接加载四个 provider 的源文件，对 undici 使用禁网 MockAgent，对其他请求替换 fetch，注入虚拟凭据。核实模拟回环 404 正文可读、跨源跳转与 URL 凭据被拒、独立搜索字段及原问题上限、云 Fetch 只传 URL、Messages 使用结构化来源并拒绝纯回答。为独立 API 映射了源工作区已构建的 dsh-web 依赖。该 checkout 的部分工具依赖未构建齐全，未跑完整 Cordis 套件或实网验证。

复核用例位于 `web/web/tests/web.spec.ts`、`web/tool-web/tests/{tool-web,integration,spill}.spec.ts`、`web/web-fetch-http/tests/{fetch-http,proxy,network-error}.spec.ts`、`web/web-search-deepseek/tests/{deepseek,redirect,egress}.spec.ts` 和 `web/web-deepseek-api/tests/{search,fetch,credential-resolution,transport,redirect,egress}.spec.ts`。不要把付费 e2e 当成离线测试。服务可用性、具体账号额度与第三方网站访问条款仍需按实际部署核实。
