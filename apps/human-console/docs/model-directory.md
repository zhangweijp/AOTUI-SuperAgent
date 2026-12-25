# 模型目录与演示环境

## 两个入口

在启动台打开「设置 → 模型库 → 添加模型」，或在「新建 SuperAgent → 配置模型」选择「添加新模型」。这两处读取同一份启动信息中的 `modelProviders`，按所选协议的路由 ID 读取模型。服务商搜索支持名称、区域、ID 与常用别名。创建页面的快捷模型只显示前几项，输入框提供所选路由的完整候选列表。

## 数据来源

- 原项目为 DeepSeek Harness，核对版本为 `9e7a095561`。服务商来自 `packages/llm/llm-pi-ai/src/provider-data.generated.ts`，聊天目录来自它安装的 pi-ai 1.10.0。推理配置取自同一包的 `models.ts`、`catalog.ts`、Harness 设置页的协议规则和原生 DeepSeek 序列化实现。
- [Host 目录](../../../super-agent-host/src/model/catalog-routes.mjs) 保留源目录的 44 个服务商标识，并增加自定义接口。原生 DeepSeek Messages 与 Chat 有独立路由。现有配置继续按已保存的路由 ID 解析。来源有 1,693 条聊天记录，经过协议适配、账户要求、OpenRouter 免费模型过滤及原生 DeepSeek 条目合并后，演示环境有 40 个可选项、54 条路由、1,605 条模型记录。不同提供商可能供应同一模型。
- GitHub Copilot、OpenAI Codex、Google AI Ultra、Radius、TypeSafe 在模型库标注不可用及原因。前四者需要特定登录或额外协议，TypeSafe 只提供分类模型。
- 正式环境由 [Host](../../../super-agent-host/src/model/provider-catalog.mjs) 根据本机驱动能力筛选，旧版后端没有目录时使用兼容预设。在线发现使用用户选中的服务商、端点与凭据，返回的模型取决于账号权限。切换服务商或端点会清除已填密钥和旧列表。
- [演示客户端](../src/renderer/services/fixture-client.ts) 只在演示模式加载生成的目录快照，保留协议、端点模板、内置模型、推理选项和不可用原因。读取模型不访问外网，保存仅模拟配置，不验证凭据或真实推理。自定义接口没有内置列表，需手填模型 ID。

## 复核与更新

从仓库根目录使用 Node 24 运行。将 DSH 指向本地已安装依赖的 Harness 源码目录。

```sh
DSH=/path/to/deepseek-harness
PI="$DSH/packages/llm/llm-pi-ai/node_modules/@earendil-works/pi-ai"
node scripts/generate-model-catalog.mjs "$DSH" "$PI" --check
node scripts/generate-reasoning-levels.mjs "$DSH" "$PI" --check
node scripts/generate-console-fixture-catalog.mjs --check
node --test super-agent-host/test/provider-catalog.test.mjs super-agent-host/test/reasoning.test.mjs
pnpm -C apps/human-console exec vitest run tests/model-settings.test.ts
```

更新目录时按以上顺序去掉三个生成命令的 `--check`，核对生成差异，再重新构建应用。若只更新 Host 路由或显示名称，仅重新生成演示快照即可。三条检查均无需真实服务商密钥。
