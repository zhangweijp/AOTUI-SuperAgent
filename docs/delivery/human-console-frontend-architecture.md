# Human Console — Frontend Architecture

- **日期**：2026-12-10
- **状态**：C0 已落地（Electron 45+ + React 19 + Apple macOS 26 Liquid Glass × Vercel Geist 精密美学，24 项纯逻辑/边界单测 + 真机实测验收）
- **上游权威文档**：
  - [D05 · Human Console 产品体验与前端架构设计](05-human-console-architecture.md)
  - [D06 · Human Console 完整用户旅途与低保真原型规格](06-human-console-journeys-and-wireframes.md)
  - [Owner 定向裁定与前端交接](human-console-owner-alignment.md)（HC-01–HC-09）
  - [API 与隔离边界契约](contracts/human-console-api-and-boundary.md)
  - [设计系统规范](human-console-design.md)
  - [产品真相记录](human-console-product.md)

## 1. 产品定位与物理隔离边界

Human Console（`apps/human-console/`）是面向单人 Owner 的本地 Electron 桌面客户端，只作为 `127.0.0.1` Local Human API 的 HTTP + SSE Consumer：
- **零后端/平台依赖**：由 `scripts/check-boundaries.mjs` 静态与传递依赖树守卫，严禁引入 `better-sqlite3`、`@aotui/*` 后端/平台包、直接 `.sqlite` 路径、`jsdom`/`happy-dom`、`dangerouslySetInnerHTML` 以及 `electron-liquid-glass` 的任何 `unstable_*` 私有方法。
- **策略 A（C0 干净落地）**：仅渲染 6 个真实 C0 工作区（概览、Chief、任务、消息审计、团队、运行治理）与跨工作区 Chief 悬浮控制条、右侧任务证据抽屉及首启建司弹窗，不展示空壳菜单。

## 2. 视觉架构：Apple macOS 26 Liquid Glass × Vercel Geist

完整的设计 Token、三层材质纪律、WCAG AA 对比度标准、自托管 Geist/Geist Mono 字体与组件规范见 [human-console-design.md](human-console-design.md) 及 `.impeccable/design.json`。

- **Layer 0（窗口底层）**：Electron `transparent: true` + `titleBarStyle: 'hiddenInset'` + `electron-liquid-glass` 公开稳定接口 `addView({ cornerRadius: 22, opaque: reducedTransparency })`，低版本 macOS 降级为 `under-window` vibrancy，非 macOS 降级为 Web 材质；监听 `nativeTheme.prefersReducedTransparency` 实时切换高对比实色模式。
- **Layer 1 & 3（光学液态玻璃浮层）**：`236px` 悬浮侧栏（`GlassSidebar`）、顶部可拖动玻璃工具栏（`GlassToolbar`）、悬浮 Chief 玻璃 Dock 与浮窗（`ChiefFloatingSystem`）、右侧任务证据链抽屉（`TaskDetailDrawer`）与首启配置弹窗（`OnboardingModals`）。
- **Layer 2（建筑级高对比内容画布）**：深色 `#09090b` 曜石 / 浅色 `#ffffff` 建筑白底面，统一 `1px` 精密发丝线与统一遥测栏（`.vercel-telemetry-rail`），绝不对内容列表施加玻璃模糊。

## 3. 技术栈与目录结构

- **桌面壳与构建**：Electron 45+ + `electron-vite` 6 + Vite 8 + TypeScript 7 + Tailwind CSS v4
- **状态与通信**：TanStack Query（按 `['tenant', tenantId, ...]` 隔离缓存）+ `LocalHumanApiClient` / `FixtureHumanApiClient` + `TenantStreamTracker`（X10 SSE 序列号/代际追踪与断线重连）+ Zustand（仅存纯前端视图偏好与按租户隔离的本地置顶）
- **自托管字体与安全**：`Geist`（400–700）与 `Geist Mono`（400–600）本地 `.woff2` 打包进渲染产物，完全满足 `default-src 'self'` CSP，并随附 SIL OFL 1.1 授权与 SHA-256 来源说明至 `.app/Contents/Resources/licenses/geist/`。

```text
apps/human-console/
├── src/main/           # Electron 主进程：原生 NSGlassEffectView 桥接、本地回环 Token 注入、随包后台启停
├── src/preload/        # 最小 contextBridge（窗口控制、主题/无障碍状态、受控外部链接）
├── src/shared/         # 进程间 IPC 契约类型
├── src/renderer/
│   ├── assets/fonts/   # 自托管 Geist / Geist Mono .woff2 + OFL.txt + PROVENANCE.md
│   ├── contracts/      # API 契约与 HC-04 确定性映射（含 429/502/503 与 401/403 区分）
│   ├── services/       # LocalHumanApiClient、FixtureHumanApiClient、TenantStreamTracker
│   ├── stores/         # Zustand 视图偏好与 switchTenant 原子清理
│   ├── styles/         # fonts.css / tokens.css / themes.css / materials.css / globals.css
│   ├── components/     # glass/、chief/（含 data-message-id）、status/
│   └── features/       # overview/、tasks/（含 data-task-id）、conversations/、organization/、governance/、onboarding/
└── tests/              # 24 项 Node Vitest 单元与隔离边界测试
```

## 4. 关键工程不变量

1. **HC-04 状态诚实性**：完整区分 8 种 Host 运行态、12 种阻塞原因及 `blockingDetail`（明确区分 `PROVIDER_HTTP_429_RETRIES_EXHAUSTED` 模型服务限流、`PROVIDER_HTTP_502/503_RETRIES_EXHAUSTED` 模型服务暂不可用与 401/403 凭证失效）、7 种交付阶段，绝不将离线误标为休眠，绝不在无 `delivered` 回执时渲染已交付。
2. **切公司原子清理**：`switchTenant` 同步递增代际令牌、`AbortController.abort()` 取消旧租户在途请求、清空任务抽屉/选中会话/员工详情/未发送引用草稿。
3. **Chief 主工作区与悬浮入口严格互斥**：切入 `Chief` 主 Tab 时隐藏悬浮胶囊/浮窗，离开后恢复并共享同一数据源与草稿。
4. **整机验证锚点**：Chief 每条消息根元素保留 `data-message-id={msg.messageId}`，任务详情抽屉根元素保留 `data-task-id={taskId}`，支持桌面端确定性验收。
