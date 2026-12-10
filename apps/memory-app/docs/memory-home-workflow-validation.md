# Memory Home 业务导航与 DeepSeek Thinking 参数修正

日期：2026-12-07。状态：实现完成；定向本地回归通过；新真实模型考试未运行。

## 依据

真实 DeepSeek Flash J03 run-UEM6yU 中，第二题先搜索三次，然后误认为当前没有 update 工具即无法更新，新增重复知识；直到第八轮读取成功才出现 RecalledMemories 的 update 工具。参照 IDE 和 Planning Root 的操作路径表达，优化 Memory Home 业务说明。

## 修改边界

- Memory Home 采用 What it is / How to use / Views / Memory Strategy，保留记忆哲学，说明 search 后 read 进入 Recall，才能在相应集合中 update 或按授权 forget；如果目标已在 Recall 或 Resident，则直接操作。说明预览充分时可以直接回答。原子性强调独立变化事实不互相复制。保留主动释放与永久删除的区分。
- 仅修改 Home 正文及对应测试/文档；不改变四个 ViewType、业务工具、选择 Schema、存储、容量常量或通用 Ref 提示词。Home UTF-8 3239 → 3743 bytes（+504）。
- Agent Driver 在本地编码测量与真实发送共用 requestTemperature()。根据实际安装的 @ai-sdk/deepseek 2.0.81 对默认 Thinking 模型的分类，原生 DeepSeek reasoner 和 V4/更新模型不传 temperature。原生 DeepSeek chat/V3 等非默认 Thinking 模型及其他 Provider 保留原有显式值或 0.7 默认值。不添加 thinking 参数、不关闭 Thinking、不屏蔽警告。不改 Host 或 provider route。该判断与当前 SDK 版本行为绑定，升级 SDK 时由 Provider 路由回归验证。
- Benchmark 仍配置 temperature=0，证据新增 temperatureMeaning，明确它是配置值而非有效采样温度。未修改题库、轮次、模型、费用配置或 .env。

## 实际本地验证

- Agent Driver build PASS；Provider 路由 52/52（含 6 个新增参数场景，真实 SDK 编码、本地预算与 wire byte 一致、无 temperature warning、Thinking 未改写）；final-request 67/67。
- Memory build PASS；Memory 单测 45/45；Runtime / Native / PTC / AppCatalog 集成 8/8；Electron Worker/SQLite 冒烟 PASS。
- AMB smoke 16 合成任务、23 次 Driver 请求、13/13 检查通过；评分器自检通过。
- 实际 D 组每个模型请求都包含新版业务说明；题库和 AOTUI 通用 Ref 指令哈希与上次 DeepSeek run-UEM6yU 一致。
- 日志：apps/memory-app/.tmp/amb/home-workflow-v06/
- AMB 本地证据：apps/memory-app/.tmp/amb/smoke-HW9Hsj/results.json
- 新 App 构建 SHA-256：e9c831413e0b9f36413e305679735b1fff839511f893550864a5925038e715dc
- 新 Driver 构建 SHA-256：37f57d97f9a3fd164738db08c54b26ba84eccd0164fb1056e6d8c5dd607f9b12

真实 DeepSeek API 未重新调用，未消耗用户 API 额度。以上证明编码与交互工程合同，不代表 J03 自主任务成绩提升。现有并行工作树改动保持，不提交、不恢复他人修改。
