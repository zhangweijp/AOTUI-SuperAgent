# 平台候选发布与独立产品验证

2026-12-10，在 Apple Silicon、Node 24.24.0、pnpm 10.15.1 下验证。平台源提交为 `ced7b41e3756cfa70737d8b2bacdd6ac47a6ffea`。干净的独立工作树生成两次构建。五包的文件内容逐一一致。Core、SDK 和完整 Host 三组独立消费者首次安装及冻结重装均通过，发布验证脚本的 34 个阶段全部通过。

| 候选包 | 可发布 tarball 的 SHA-256 |
| --- | --- |
| `@aotui/core@0.2.0-rc.2` | `726250a2f7072dab2f588d59d3408fe4437260e547179527a9d1af4e77308270` |
| `@aotui/sdk@0.11.0-rc.2` | `b7b9f41a3213aadbd485d09ca838a6ddfba14a126f48dc416a063e6cd9dc7788` |
| `@aotui/runtime@9.0.0-rc.2` | `4aa6c40200bb78af58a9e72e3ac3e142fc2884ddb29a290fc311226ee81e5240` |
| `@aotui/agent-driver@0.4.0-rc.1` | `3a30073bd069d2d132ec910be2b994b13ba42d2881f631150b622686ea1e15f9` |
| `@aotui/agent-driver-adapter@0.6.0-rc.2` | `593e264d17093daacb0af1cd360df21b56874c22c263cdf60765d789f0e4cb84` |

平台全仓约束检查通过，仓库契约测试 15 项，跨包 Adapter 集成测试 68 项。五包中 Core 的 852 项、SDK 的 122 项、Runtime 的 433 项、Driver 的 273 项、Adapter 的 93 项包测试通过。SDK/Runtime 兼容旧视图协议，产品的员工入口使用带发布水位的 P01。Driver 普通消费者保留旧入口，受管模式在真实传输、工具和结果交付位置记录证据。[平台跨仓契约](../contracts/x02-x06-platform-contracts.md)

独立产品只从上述 tarball 装包，先安装、冻结离线重装，再构建 Office、Memory、Host 和 Electron。Host 的 TypeScript 消费者打开 `strict`、`exactOptionalPropertyTypes` 与库声明检查，公开入口联合类型检查通过。Office 的 10 项服务及真实 Worker 测试通过。打包后的 Node、SQLite 和实际 SDK 额外验证了 OpenRouter 带用量尾帧的流式工具响应，完整工具只执行一次。[公开类型消费测试](../../../super-agent-host/test/platform-consumer.mts) · [Office 记录](../office-c0-implementation.md)

打包候选在真实免费模型 `nvidia/nemotron-3-ultra-550b-a55b:free` 上收到了所有者发给 Chief 的消息。三次模型请求都返回 HTTP 200，并由 Host 接受。两次工具执行成功，一次在实际派发前被拒绝；三份工具结果都得到记录。Chief 在原私聊提交了一条持久的回复，测试总耗时 35.6 秒。该次测试在业务回复出现后关闭 Host，一次 Run 在关闭时以未完成结算。八张发票的三人业务交付和整个产品的验收另有运行记录。[单员工验证程序](../../../scripts/acceptance/run-office.mjs)

2026-12-10，Owner 通过 Raft 授权本批五包使用专用标签 `superagent-c0-rc` 发布到官方 npm Registry。五包均已上线。逐包匿名读回精确版本和标签，下载公开 tarball，SHA-256、SHA-512 与双构建记录一致。产品锁文件已改用这五个精确版本。公开包的地址、大小和完整校验值见[下载核验记录](platform-registry.json)。

从一份排除依赖、构建输出和本地配置的产品源码副本，按公开包锁文件冻结安装，再离线冻结重装。完整 `pnpm run check` 通过，包含 Office、Memory、Electron 构建和类型检查、严格平台声明消费、11 项验收程序自检以及 39 项 Host 测试（零跳过）。本次锁文件 SHA-256 为 `d668a3a05c11880bba23807ce0e574c72c14cb8d1c1f6eb688743a49a0a4a430`。

## 真实工具历史与 OpenRouter SDK 配对

八张发票的后续运行暴露了 Driver 与 OpenRouter SDK 之间的编码差异。产品原锁解析到 `@openrouter/ai-sdk-provider@2.10.0`。该版本在重放函数调用时排序 JSON 对象属性。一次独立诊断取得三份拒绝记录，均为一个已捕获的调用，原始调用 ID、工具名、参数值逐一相同。Driver 在发出下一次请求前拒绝该历史。离线回归用合成对象重现同一处拒绝。[真实 SDK 重放探针](../../../scripts/acceptance/probe-driver.mjs)

产品将 `@aotui/agent-driver@0.4.0-rc.1` 的 OpenRouter 依赖限定为平台原始验证过的公开版本 `2.2.3`。当前锁的 SHA-256 为 `645bc66c54eae872df5172fcf44daf4040507c07e90179946733a9fb0bab3ecd`。独立目录冻结安装后，原始嵌套参数与工具回执、实际请求摘要、零价限制、带使用量尾帧的单次工具执行都已通过。工程预览继续使用先前已发布的五个 AOTUI 包。

平台本地提交 `b472b2b9a60abf450ed92351af5106be3d01f6d9` 同时支持两种编码。它校验调用顺序、原始 ID 和工具名，逐值核对 JSON，拒绝重复键、字段更改和数组重排。该提交通过 276 项 Driver 测试，并与产品的 2.10.0 编码器单独组成诊断环境重跑了同一个探针。该段记录首批公开版本。


## 后续公开 Driver 与 Adapter

Owner 在 Raft 的发布选择中批准了提交 `77861f4dd2a6b5bac17752b11053af1adf26f233` 的两个归档。已发布 `@aotui/agent-driver@0.4.0-rc.2` 和 `@aotui/agent-driver-adapter@0.6.0-rc.3`，两者使用 `superagent-c0-rc` 标签。逐包匿名下载和两份独立构建的 SHA-256 与 SHA-512 一致。Driver 的 SHA-256 是 `d522614f5a5f35243b79122493df8a5aba28202d6d530c5db7abbe501cceaa7d`，Adapter 是 `403251b4ac0f77c0f9eb692c8580e519d07652cd230d83db117811549f67c2fe`。其余三包的归档与首批公开字节相同。[公开下载记录](platform-registry.json)

新版 Driver 支持历史工具参数的对象字段换序，保留原始调用 ID、工具名、数组顺序和逐值校验，能将预算异常和实际返回的用量归到原 Run 和请求。Adapter 精确依赖新版 Driver。34 个发布验证阶段全部通过，包括三个独立消费者首次安装与冻结重装。Driver 282 项、Adapter 93 项和平台契约 15 项通过。
