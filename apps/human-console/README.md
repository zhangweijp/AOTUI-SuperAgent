# Human Console (`@aotui/human-console`)

Local single-Owner Electron desktop application for **AOTUI Super Agent** (macOS 26 Tahoe native Liquid Glass × Vercel Geist architectural precision, with Dark Mode, Light Mode, and Reduced Transparency accessibility parity).

## Quick Start (Source)

Run from the repository root (`Node 24`, `pnpm 10.15.1`):

```sh
# 1) Install workspace dependencies
pnpm install --frozen-lockfile

# 2) Run boundary guard, TypeScript check, 24 unit tests, and production bundle
pnpm --filter @aotui/human-console run check

# 3) Launch Human Console in Fixture Mode (offline UI preview, zero backend required)
pnpm --filter @aotui/human-console run dev:fixture

# 4) Launch connected to a local Host daemon descriptor
AOTUI_HUMAN_API_DESCRIPTOR=/path/to/human-api.descriptor.json pnpm --filter @aotui/human-console run dev
```

## Packaging a Signed macOS `.app`

From the repository root:

```sh
pnpm run build
node scripts/package-mac.mjs
```

The generated `AOTUI Super Agent.app` under `release/mac-arm64-<timestamp>/` bundles the built Electron renderer (including self-hosted `Geist` & `Geist Mono` fonts), the Node 24 runtime, `super-agent-host`, `office-app`, `system-memory`, and third-party font/runtime licenses under `Contents/Resources/licenses/` (including `licenses/geist/OFL.txt` and `licenses/geist/PROVENANCE.md`).

## Design, Architecture & Evidence (`docs/`)

All authoritative product, architecture, visual design, API contract, and visual verification records live under `docs/delivery/`:

- [Human Console Design System (Liquid Glass × Vercel Geist)](../../docs/delivery/human-console-design.md)
- [Human Console Product Truth](../../docs/delivery/human-console-product.md)
- [Human Console Frontend Architecture](../../docs/delivery/human-console-frontend-architecture.md)
- [D05 · Human Console Architecture](../../docs/delivery/05-human-console-architecture.md)
- [D06 · Human Console Journeys & Wireframes](../../docs/delivery/06-human-console-journeys-and-wireframes.md)
- [Human Console Owner Alignment (HC-01–HC-09)](../../docs/delivery/human-console-owner-alignment.md)
- [Human Console API & Isolation Boundary Contract](../../docs/delivery/contracts/human-console-api-and-boundary.md)
- [Live macOS UI Captures & Validation Evidence](../../docs/delivery/validation/human-console-ui/)
