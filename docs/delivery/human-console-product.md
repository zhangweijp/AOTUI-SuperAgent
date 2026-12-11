# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Single local Owner operating an AI-staffed digital company on macOS via Electron desktop app (`apps/human-console/`). The Owner delegates high-level goals to a Chief Router agent, monitors team execution and blockers without micromanaging, audits internal agent conversations read-only, inspects verifiable task evidence chains and formal delivery receipts, and intervenes when an agent is blocked or cancellation cleanup requires human verification.

## Product Purpose

Lower the cognitive cost of supervising autonomous AI employees on a local Mac. The Owner hands a goal to Chief and can step away; the console surfaces honest runtime state, verifiable evidence chains, formal delivery receipts, and actionable blockers within seconds so the Owner always knows who owns what, what is blocked, and whether a deliverable was genuinely delivered.

## Positioning

Fail-closed, evidence-first local desktop control plane for AOTUI Super Agent. Unlike chat wrappers or generic SaaS dashboards, Human Console strictly separates domain truth from UI state, distinguishes all 8 Host runtime states and 12 blocking reasons (never mislabeling offline or rate-limited agents as dormant or credential-broken), separates task acceptance from formal `HumanDeliveryReceipt`, enforces two-stage zero-side-effect citation to Chief, and never touches SQLite or backend runtime packages directly.

## Operating Context

- Runs locally on macOS (primary target macOS 26 Tahoe arm64, Electron 45+, Node 24) connected exclusively to a loopback `127.0.0.1` Local Human API over HTTP + SSE, or in explicit `Fixture Mode` for UI verification.
- Six primary workspaces: Overview (`概览`), Chief direct workspace (`Chief`), Tasks & Evidence Chain (`任务`), Read-only Conversations Audit (`消息审计`), Team & Employee Inspector (`团队`), and Runtime Governance & Watchdog (`运行治理`), plus a cross-tab floating Chief dock/panel (strictly mutually exclusive with the Chief main workspace) and first-run Model Profile + idempotent Company Provisioning modals.
- Chinese UI copy (`zh-CN`), with technical identifiers (model IDs, revisions, sequence numbers, timestamps, operation keys) rendered accurately without translation distortion.

## Capabilities and Constraints

- Strict physical isolation: zero `better-sqlite3`, zero `@aotui/*` backend/platform imports, zero direct `.sqlite` paths, zero `jsdom`/`happy-dom`, zero `dangerouslySetInnerHTML`, zero private `electron-liquid-glass` `unstable_*` calls.
- Strict CSP (`default-src 'self'`; no remote network fetches for fonts or assets).
- Strategy A (C0 clean scope): render only real C0 domains and controls; no empty shell menus for future E1/E2 features.
- Fail-closed honesty: unavailable domain sections render explicit failure banners with retry; `deliveryStage=delivered` without a `delivered` receipt never renders as delivered; cancellation cleanup forms never pre-select `settled`.
- `blockingDetail` distinguishes upstream rate-limit exhaustion (`PROVIDER_HTTP_429_RETRIES_EXHAUSTED` → 模型服务限流) and gateway unavailability (`PROVIDER_HTTP_502_RETRIES_EXHAUSTED` / `PROVIDER_HTTP_503_RETRIES_EXHAUSTED` → 模型服务暂不可用) from 401/403 credential errors.

## Brand Commitments

- Name: `AOTUI Super Agent` (Human Console).
- Owner-pinned aesthetic direction: Apple macOS 26 Liquid Glass fused with Vercel Geist precision engineering aesthetic (`液态玻璃 + Vercel 科技感`), unmistakable native Liquid Glass translucency and specular edges, zero AI slop, full parity across Dark Mode, Light Mode, and Reduced Transparency accessibility mode.

## Evidence on Hand

- Upstream architecture and API contracts: `docs/delivery/05-human-console-architecture.md`, `docs/delivery/06-human-console-journeys-and-wireframes.md`, `docs/delivery/human-console-owner-alignment.md`, `docs/delivery/contracts/human-console-api-and-boundary.md`.
- Real fixture and live Local Human API consumer (`apps/human-console/src/renderer/services/fixture-client.ts`, `apps/human-console/src/renderer/services/local-api-client.ts`), 24 Node Vitest tests, and real macOS Electron screenshots under `docs/delivery/validation/human-console-ui/`.

## Product Principles

1. **Fail-closed honesty over comforting illusions**: every runtime status, blocking reason, delivery receipt, and read-only audit boundary reflects authoritative machine truth.
2. **Operate-mode speed and scanability**: the Owner grasps active goals, blockers, team runtime status, and formal deliveries within seconds without digging through logs.
3. **Strict material separation**: native Liquid Glass belongs to floating chrome, navigation, and overlays; primary reading and evidence surfaces stay razor-sharp and high-contrast.
4. **Long-term minimal kernel**: clean design tokens, reusable primitives, zero brittle third-party warp libraries or decorative bloat.

## Accessibility & Inclusion

- Full support for macOS `prefersReducedTransparency` (switches glass layers to crisp solid high-contrast surfaces with `backdrop-filter: none`), `prefers-reduced-motion`, keyboard navigation (`⌘1–⌘6`, `⌘↩`, `Esc`), visible focus rings, and ≥4.5:1 text contrast across Light and Dark themes.
