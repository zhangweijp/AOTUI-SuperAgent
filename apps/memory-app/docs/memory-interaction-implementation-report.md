# Memory App v0.5 实施与定向回归报告

日期：2026-12-07。状态：已实现，定向工程回归 PASS；真实 Agent 自主策略验收 NOT_RUN。设计：[memory-interaction-design.md](memory-interaction-design.md)。

## 1. 实际实现

按用户批准的 v0.5 推荐方向选择 D11（两个集合页复用 read 调节披露）、D12（search 精确 ID）、D13（公开 Memory 投影）、D14-A（对象选择参数）。不新增业务操作、View 或持久化字段。

| View | 实际可用业务 Tool | Ref |
| --- | --- | --- |
| MemoryHome | search, write | 无 |
| SearchResults | read, load_more, clear | results: Memory[] |
| RecalledMemories | read, update, remove, forget, pin | recalledMemo: Memory[] |
| ResidentMemories | read, update, unpin, forget | residentMemo: Memory[] |

4 个普通 Single View、10 种业务操作、最多 14 个 qualified routes（以当前采纳及 enabled 为准）。空结果不提供 read，无更多候选不提供 load_more；关闭 Search 后不能调用旧 Search 路由。

- Home：完整英文认知策略、业务区域关系、Memory Atom/SEO、When/Why/What；无 AOTUI 通用 Ref 教程。
- Tool Description：纯业务目标、效果、约束。Home 不再有 read。
- read 业务入口：Search 只接受当前 generation/pageVersion 的已加载候选；Recall/Resident 只调整本集合已观察成员的披露深度，复用原 target/revision 检查。批次全成或全不成。不存在历史 ID 绕过当前候选的路径。
- search 可选 ids 精确过滤，与原 query OR 召回、时间条件取交集；不存在/删除/其他空间 UUID 返回无候选。SQL 使用绑定参数；过滤发生在排序与候选上限之前。
- 公开 Memory Schema 以正常 JSON Schema title:'Memory' 声明。每个数据 View 的根数组及元素链接由 SDK handle 生成，实际模型请求已观察到 Memory[] / Memory 类型后缀。普通一级 Markdown 标题即语义强调，不向 SDK link(label) 输入双星号让其被转义或手拼类型后缀。当前框架的类型修复由其他工作完成；本任务仅构建并消费当前公开实现。
- Ref 值由同一 RenderSnapshot 派生：Search=id、preview、实际展示的时间字段；content=id、content、可见 occurredAt；full 再加已经披露的关键词、时间、来源。不存在的可选字段省略；不公开 revision、membership、scope、DB 路径或隐藏正文。整根可读的公开值与实际披露层一致。
- read/remove/pin/unpin 使用 memories: Memory[]；update/forget 使用 memory: Memory。正常 Schema 校验后 handler 仅从对象取 id，复用 MemoryService 现有业务 ID 输入；对象内伪造正文不能变更业务事实。只有 patch 可更新记录。旧 memo/string[] 与 Home-read 调用合同明确不兼容，不保留隐式兼容层。
- Data Views 使用具名一级标题根链接、二级元素链接、Markdown 引用、粗体字段、列表、Metadata 小节；删除重复 footer。Search 根标题包含有效查询词，因此省略重复 Query 行；精确 IDs/时间条件仍真实显示。普通文本逐行引用和字面转义；含反引号、需精确保留的空白/控制字符等走现有长 fence 路径。数据不能新增真实 Ref。Store 字符串不改变。
- 原 SQLite DDL、路径、锁、索引结构、存储记录、收据形状、容量常量不改。新公开对象计入原 frame 64 KiB 局部估算；较大的 frame 更早到达上限，拒绝时不自动释放或删除任何已有记忆。

源码修改：
`src/app.ts`、`src/ui/schemas.ts`、`src/ui/presentation.ts`、`src/model.ts`、`src/service/memory-service.ts`、`src/storage/search.ts`、`src/storage/repository.ts`；对应 App tests、2 个 Memory 集成测试、README、验收脚本及文档。未增加依赖；保留开发包 0.1.0，设计版本 v0.5（未发布新 npm 版本）。

## 2. 实际工程回归

环境：macOS arm64；Node v24.15.0，pnpm 10.15.1；Electron 45.3.1 / Node v24.22.2。使用当前工作树中匹配的 Core/SDK/Runtime/Agent Driver/Adapter 构建产物。

最终结果：44 项单测、8 项集成测试，**52/52 PASS**。此外 Electron Node 模式真实 Worker 冒烟 PASS。

证据目录（从项目根目录）：`docs/memory-acceptance-workspace/evidence/interaction-v05/`。
- REGRESSION-RESULT.md：一键回归结论。
- build-*.log、build.log：实际编译。
- unit-node24.log、integration-node24.log：完整选定测试结果。
- provider-requests.json：12 次实际 HTTP 本地 fixture Provider 请求与工具结果；另有 3 轮 resident collapse/expand 集成测试，不使用真实外部 LLM。
- electron.log：write/search/read/pin/clear + 真实资源关闭。
- boundaries.log、regression-platform-before/after.json：最终回归期间平台源码内容未改变。
- context-cost-comparison.json：历史与本次相同旅途标签的原始 JSON 字节对比，非模型 token 测量；历史 fixture、当前 Driver/框架同时存在变化，不能作严格单变量因果实验。
- unit-first-failure.log：下划线被 Markdown 正确转义，旧 sentinel 字符串断言不适配；换无 Markdown 特殊字符的合成 sentinel，并保留显式转义回归。
- integration-first-failure.log：首次 PTC 在 Node 23 下环境不满足；改用机器已有 Node 24.15.0，真实 Seatbelt Console 测试通过。未降低沙箱或变更全局 Node。

已通过的定向断言包括：真实类型后缀；根/元素 Native 和 PTC 选择；原 Turn 索引冻结；未加载、无关、旧观察和跨区域目标拒绝；空结果无 read；原 View 退出后新 Turn 工具/Ref 不可用；完整公开 Ref 不泄露隐藏字段；精确 ID 联合查询；存储与重开恢复；Markdown 恶意标题/假链接不产生额外登记资格；原预算下近边界 load_more 明确失败且保留原 frame。

并行工作树说明：开始时 Host/Driver/SDK 等已存在其他修改；期间另观察到 sdk/README.md、sdk/src/tools/schema-export.test.ts、runtime/src/adapters/desktop-presentation.test.ts 的外部并行变化，均保留。本任务没有编辑任何这些源码或测试。最终脚本对该次运行前后平台文件做哈希对比，结果为空差异；不声称整个仓库相对 HEAD 干净。重新构建现有框架产物是为了使用当前匹配合同，不是新增框架源码。

## 3. Context 成本与限制

实际采用 Home body 从历史 1100 UTF-8 bytes 增至本轮 3248 bytes；相同 “keep C full and clear” fixture 标签，三个 data View XML 总字节约从 1375 变为 1352；Memory native tool JSON 从 11128 增至 23924。整请求 JSON 字节也增加。新对象 Schema、额外披露控制路由、丰富策略文字和并行框架变更都有可能贡献成本；未获得真实模型 token，不能称节省 token。保留此结果用于后续评审；若需降低开销应从真实使用收益、公开字段/Schema 与策略内容中判断，而不是提高预算或加入 Host 特判。

## 4. 使用与下一步

Memory 已重新 build；本机原安装仍使用本地包路径，无需重新安装。没有主动重启用户 GUI、打开真实会话、调用 DeepSeek 或修改真实业务库。当前框架版本也有并行变化；建议按项目既有 run.sh 正常重启，以匹配新 SDK/Runtime/Driver 构建。需要 PTC 时使用可信 Node 24。

验收使用独立 AOTUI_DATA_DIR 与合成 Topic。旧版验收 Prompt 含 Home-read/string[]/memo 等旧合同，保留为历史，不用于新版本。新自主策略任务文件：`docs/memory-acceptance-workspace/DEEPSEEK-STRATEGY-V05.md`。下一阶段观察 Agent 是否自主决定记忆使用时机、原子写入质量、SEO、更新与释放，而不是重复指定工具调用步骤。

本次不是全量仓库测试、完整 PRD 质量/性能/跨平台发行验收。跨 Topic 自动 Agent scope、真实模型策略质量、实际生产模型 token 成本仍未完成。

