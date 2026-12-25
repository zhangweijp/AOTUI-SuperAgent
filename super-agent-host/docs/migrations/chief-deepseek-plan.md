# DeepSeek 动态工具与上下文复用

目标是让 Chief 在应用或视图打开时才见到相关工具，视图关闭时立即失去调用资格。对支持的 DeepSeek Messages 路由，尽量让稳定前缀不随屏幕刷新和业务工具开关变化。

## 从现有入口改起

- SuperAgent 的 scheduler.mjs 使用 SemanticAOTUIDrivenSource 原生工具。managed-driver.mjs 负责实际入模校验、预算、授权和压缩。模型目录已有 deepseek-official，discovery.mjs 目前只收集模型 ID。确认已安装的原生 Driver 和 patches/agent-driver-catalog.patch 的真实请求边界。
- 参考相邻 AgentOrientedTUI/plugins/dsh-plugin 的 desktop-controller.ts、dynamic-tools.ts、surface-projector.ts，及 AgentOrientedDSH 中的 tool-history.ts、llm/src/content.ts、llm-deepseek/src/serialize.ts。移植行为即可，不引入 DSH 宿主。

## 实现和验收

1. 固定可常驻的系统指令和系统工具排序。保持当前屏幕唯一，静态内容按版本复用，已完成的工具更新放在下一张移动屏幕之前。不能拆开并行工具调用和结果。只改造成缓存断点的路径。
2. 按路由和模型选能力。优先使用能可靠取得的 api_capabilities.anthropic_messages.tool_update，区分 system_prompt_update。为已验证的官方 Flash 路由提供可切换默认值，未知或非兼容端点保持原行为。不要每步查网络或转发密钥。验证实际序列化的增量声明、tool_addition、相关请求头及取消或失败时的状态，同名同定义不重复激活。
3. 在 addition-only 下，同一授权范围内只累加已见业务工具声明，停用时给出提示，重开同定义恢复。in-history 下按协议增删。执行只信当前视图、实例、对象与权限，不根据历史声明执行。压缩成功后从当前有效初始能力重建，历史累积清零。换模型、授权失效、异构同名及预算不够时保守重建，隔离不同公司与 Agent。
4. 保持预算、日志与实际请求一致。走产品真实 Driver 加本地可控端点验证初始、打开、关闭、误调无写入、重开、压缩、隔离与非目标路由。以未打开的文件无法 edit 或等价真实受限动作证明执行边界。给出优化前后实际请求稳定前缀、声明数、增量块和代价，不把本地前缀或模拟 usage 当线上命中率。
5. 交付可复现代码与测试，包含必要的持久 Driver 补丁，不能只修改 node_modules。结果写入同目录 chief-deepseek-report.md。
