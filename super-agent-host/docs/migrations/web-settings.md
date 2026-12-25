# 设置与联网工具交付记录

依据 [源代码调研](deepseek-web-search-fetch-research.md) 的 DeepSeek Harness `5cbf6b8d61`。本次迁移范围为员工使用的网页工具和桌面设置。

## 使用

- 从侧栏「设置」进入「模型」「搜索」「外观」。旧的 models 路由、配置修复、首启配置和输入框入口仍打开模型页。外观与侧栏快捷切换共用 ui-preferences 和 Electron nativeTheme，浅色、深色、跟随系统即时生效。
- 首次默认自动搜索、本机匿名读取、自动复用有效的官方 DeepSeek 模型密钥。没有 Key 仍可读取已知公开网页。联网设置为本机工作空间级，适用于各团队获得 Office 授权的员工，新员工默认随设置。可在「员工权限」取消指定员工的联网权限，或分别关闭搜索和读取。保存会取消在途的网页操作。
- 可以手选已有的官方 DeepSeek 配置、独立 Key 或「不使用密钥」。手选配置绑定到版本，发生变化需重新确认。独立 Key 由现有 Host 私有密钥文件保存，设置只储存引用。离开密钥输入框并保存后不回显原文。保存仅确认本地配置，不发联网探测。
- 自动模式对官方 DeepSeek 端点使用 Messages 服务端搜索，其他主模型用 Search API。可强制手选任一路径，包括用 GPT-6 Luna 调用 DeepSeek 服务端搜索。网页读取可选本机 HTTP 或 DeepSeek Fetch API。服务端搜索另耗模型 token，独立接口按成功请求计费，见 [DeepSeek 计费说明](https://api-docs.deepseek.com/guides/search/index.html)。没有迁入 DeepSeek 账号登录。

## 实现与差异

- `scripts/generate-harness-web.mjs` 从上游 `packages/web` 提取 web-search-deepseek、web-deepseek-api、web-fetch-http 和 tool-web 的实际查询合并、来源解析、HTML 转换和输出格式。利用源工作区 esbuild 和锁定的 Turndown、GFM、Domino、ipaddr.js 生成 `src/web/harness.cjs` 和 LICENSES.txt。替换 Cordis 注册、超时与错误依赖，注入受控 GET，并限制远端 JSON 解码字节。运行时无须上游仓库。项目原 pnpm overrides 指向的部分相邻 SDK tarball 缺失，因此使用已有安装构建，未验证全新依赖安装。
- `src/web/service.mjs` 通过本机鉴权 API 的 GET/POST `system/web-settings` 保存配置，按 revision 防止过期覆盖。`agent/scheduler.mjs` 在员工的 managed source 上暴露普通函数工具，复用 Office 授权、操作准入、结果事实、历史配对和压缩。隔离验证与 free-model-test 不注入工具。按目标配置选路，不附带上游默认的 ori_question 或无关模型 Key。模型生成的查询仍会出站，敏感模式拦截不能替代人工数据分类。
- `src/web/network.mjs` 限定标准端口及公开 HTTP(S)，检查全部 DNS 结果，固定直连或 HTTP(S) 代理 CONNECT 的目标 IP。仅同源跳转最多五次，每跳重查。系统代理不可解析、无法安全固定的 SOCKS 代理会拒绝本机抓取，无自动改走直连。云抓取先在本地筛选地址，但远端 DNS 与后续行为由服务商控制。默认超时搜索 60 秒、读取 30 秒。本机不使用浏览器 Cookie，不执行 JavaScript。
- 延用不可信网页提示和 Markdown 引用。模型侧按现有 32 KiB 工具预算预留包装空间，长文有截断标记。长网页交给下述 Spill 机制保留，历史压缩后可通过本地引用续读。搜索结果不能证明已查阅正文。

## 自动选择与计费归属

没有保存设置时采用 `credential=auto`。已保存的空串表示用户明确不使用密钥，保留原有关闭、独立凭据和手选配置。只接受官方 provider ID 与官方地址同时匹配、能从密钥库读取的配置。不会用 OpenAI、第三方转发地址或环境变量替代。就绪状态不代表远端接受凭据。

员工使用官方 DeepSeek 模型时优先其当前配置。其他模型仅在候选凭据一致时自动复用。相同密钥的多份配置仅显示一份作为来源。多个不同凭据时，设置页提示手选，其他模型不自动搜索或云读取。工具出现前和实际取用凭据时都复核，不回显密钥或摘要。按请求异步上下文隔离并发员工。选择只决定向谁计费，不自动附带用户原始问题。

## 长网页与本地续读

- 本轮核对上游 `9e7a0955611d0ce6ad198b8b750cbb90ee1d120b`。入口为 `packages/spill/spill-policy/src/index.ts#bound`，在执行后保留完整结果，给模型首尾预览。直接生成复用 `retention.ts#retainContent`、`notice.ts#formatSpillNotice` 和 `util/output-retention/src/index.ts#describeOmitted`。对照 `spill-policy/tests/{retention,notice,spill-policy}.spec.ts`、`spill-local/tests/spill-local.spec.ts` 与 `web/tool-web/tests/spill.spec.ts`。源本地后端用 `spill-local/src/store.ts#saveTextFile` 和 `cleanup.ts#sweepSpillRoots`。本项目不向模型提供文件系统，改由 Host 受管引用承接。
- `src/web/spill.mjs` 在工具预览预算应用前保存长网页的已解码页面及来源，续读时沿用原 HTML 安全转换，以免泄露隐藏脚本。搜索也保留长结果。按序列化字节计价，超过约 16,000 字节时提供首尾合计约 12,000 字节的预览和省略字节数。原始网络限制仍然适用。本地上限 5,000,000 字节及 100,000 个解码字符，云接口 JSON 最多 5,000,000 字节。超长网络流截断时明确标识，声明超限或云响应超限会失败。缓存不能补回上游未返回、传输截断或 HTML 安全转换省略的内容。
- `web_read({ref,offset})` 以格式化文本的 UTF-16 位置续读，每次最多 4096 个代码单元，保持代理对完整，返回 nextOffset 或 end。传入 ref 为 list、offset 为 0 可分页找回同会话来源。压缩后重新投影最多八个有效引用，不依赖摘要模型复制 ID。读取不再抓取网页，不产生额外网页服务费，主模型仍消耗 token。
- 私有目录 `web-spill` 权限 0700，文件 0600，不接受调用方提供的路径。范围包含租户、员工、会话、Office 实例与授权、撤权代次。暂停、重启和换模不改变同一会话的范围。员工被取消联网权限再恢复，也不能读取旧代次引用。关闭一项联网能力或明确取消密钥会使旧引用失效。已交付的历史内容不因缓存清理而消失。
- 沿用上游默认 30 天清理周期，启动和访问时按创建时的修改时间清理，保留最新至多 256 项、总计至多 64 MiB。缓存为本机私有明文；写入失败只返回带警告的有限预览。引用失效时不自动补发付费请求。

## 验收

在已安装依赖的目标根目录运行。构建与 Host 测试串行执行。所有测试使用临时数据和虚拟凭据。

```sh
# 仅在更新上游快照时需要，参数为上述版本已安装依赖的源仓库
node scripts/generate-harness-web.mjs "$HARNESS_ROOT"
# Spill 源使用 9e7a095561 工作区
node scripts/generate-web-spill.mjs "$SPILL_HARNESS_ROOT"
pnpm run build
(cd apps/human-console && pnpm run check:boundaries && pnpm run typecheck && pnpm run test:run)
(cd super-agent-host && node --test test/web-tools.test.mjs test/desktop-proxy.test.mjs test/composer-selection.test.mjs test/context-compaction.test.mjs)
node scripts/package-mac.mjs
# APP 为上一条命令输出的绝对路径，PLAYWRIGHT_ENTRY 可指向本机 playwright/index.mjs
codesign --verify --strict --deep "$APP"
AOTUI_DESKTOP_TEST_APP="$APP" node --test super-agent-host/test/web-tools.test.mjs
node scripts/acceptance/settings-window.mjs "$APP"
```

验收观察包括首启配置直达模型、独立 Key 保存后无需重输可继续更改设置、主题与搜索配置重启保持、无密钥读取、跨模型自动及强制选路、权限撤回、敏感查询、代理跳转和 DNS 拒绝。打包版测试以模拟 Responses 请求触发 web_search，再 web_fetch，检查正文回到原模型、凭据分离和重启持久化。未验证线上付费接口、网站内容质量或真实企业代理。截图位于 `output/playwright/settings-{model,search,appearance}.png`。


新增验收验证同一长中文网页从搜索、云抓取到中段和末尾两次本地续读。暂停并重启 Host 后恢复，模拟一次上下文超限和不含引用的摘要，再从授权缓存取回中段。全程只有一次搜索和一次云抓取。另验本地 HTML、跨员工和会话隔离、撤权、过期及数量清理、同密钥多配置、跨账号选择与显式关闭。截图见 `output/playwright/settings-search-auto.png` 和 `settings-search-multiple.png`。
