# 输入框添加文件

主对话、首次对话及浮窗共用 ChiefConversationPanel。「+」直接调用系统文件选择器，支持多选、移除、重复选择、仅发文件和附带消息发送。原有团队协作能力、团队页、模型和推理等级入口保持原样。草稿按工作空间暂存在内存，关闭应用后未发送的文件需要重选。

## 来源与边界

运行 `node scripts/generate-harness-attachments.mjs /path/to/deepseek-harness` 从 DeepSeek Harness 9e7a095561 生成以下文件，仓库保留上游 MIT 许可证。运行 App 无需另装 Harness。

- `packages/client/ui-attachment/src` 的 AttachmentRail、FileCard 及 CSS 模块用于草稿和历史气泡。复用 ui-primitives 的文件大小与后缀函数。图标替换为项目的 Lucide，颜色接入现有主题，已发送卡片隐藏移除按钮。ComposerFiles 沿用 ui-conversation 的 InputBar 多选和清空逻辑，仅提供添加文件。
- `packages/attachment/attachment-local/src/file-store.ts` 和 store.ts 的原件保存、文件名清理、SHA-256 内容寻址、不可变别名、完整性校验及流读取打包为 `src/attachments/files.mjs`。未引入 Sharp 图像转码。
- 文件在用户发送时通过已有鉴权的 Chief 消息接口上传。携带文件时使用 multipart/form-data。普通 JSON 请求保持原样。本机 Host 使用内存解析，每次合计文件上限 32 MiB，另预留 256 KiB 表单开销。原 Office 单条消息的 16384 字符校验包含文件名及引用。文件存放于工作空间 attachments/v1，随消息历史保留。文件会先于 Office 消息落盘，若提交失败可能留下未引用的本地副本。
- 以工作空间和收件 Agent 隔离原件和清单。Office 保存可读的文件名、引用和原文字段，沿用已有操作键和注意力通知。Host 读取清单验证可见正文后将其还原为附件卡片。其他审计视图仍会看到文件名和引用。模型通过授权工具 read_attachment 按引用、文件序号和字节偏移读取，沿用 Office 授权和工具日志，不开放系统路径。每段最多 4096 字节，按 nextOffset 继续。UTF-8 文本直接传回，二进制按 Base64 返回。文件内容在工具调用后会进入模型上下文。此版未做图片视觉输入、OCR、PDF 或 Office 文档专用解析。

## 验收

- 在 apps/human-console 执行 `pnpm run check`。覆盖草稿隔离、同一意图重试、替换同名文件、消息附件及选择器。
- 在仓库根执行 `node --test super-agent-host/test/attachments.test.mjs`。使用真实隔离 Host 和模拟 Responses 模型检查文件独立发送、跨中文字符边界续读、相同操作键去重、内容变更冲突、重启、隔离和撤权。可设置 AOTUI_DESKTOP_TEST_APP 测试包内 Node 和 Host。
- macOS 打包后执行 `node scripts/acceptance/attachments-window.mjs "/path/to/AOTUI Super Agent.app"`，可设置 PLAYWRIGHT_ENTRY 指向 Playwright 的 index.mjs。临时工作空间暂停测试员工。验证大文件提示、文件移除及重选、主对话与浮窗共享草稿、断线重试、仅发送文件、刷新后回显。截图输出至 output/playwright/attachments-*.png。
