# Human Console (`@aotui/human-console`)

Local single-Owner Electron desktop application for **AOTUI Super Agent** (macOS 26 Tahoe native Liquid Glass × Vercel Geist architectural precision, with Dark Mode, Light Mode, and Reduced Transparency accessibility parity).

For first-run UX and acceptance criteria, see [模型配置与首次对话](docs/model-setup-and-first-conversation.md). This supersedes the company-first onboarding flow in earlier journey documents.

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

### Opening an existing desktop profile

Fresh installations and compatible profiles continue to use `~/Library/Application Support/AOTUI Super Agent/space`. The December 11 build used Host 9 and Office 4. The current Host 11 and Office 21 require a different database layout.

The packaged application checks for this particular legacy pair before taking its Electron instance lock. When recognized, it uses the private `desktop-v21` subdirectory for both Electron storage and the new backend. Open the original version to view old conversations and tasks. Configure a model in the new version. No credentials, messages or pending work are copied. Keep the old directory in place because its identity is bound to the original path and files.

Explicit backend launches retain strict schema checks. An unknown or damaged profile must surface an error. The separate profile is not a fallback for failed launches.

To exercise both releases on macOS, set `AOTUI_LEGACY_DESKTOP_TEST_APP` to the December 11 application and `AOTUI_DESKTOP_TEST_APP` to the current application, then run `node --test --test-name-pattern="Host 9" scripts/acceptance/desktop-ui.test.mjs`. The test uses its own temporary profile.

### System proxy for model requests

The packaged app resolves remote HTTPS destinations through Electron's default session. The Node Host requests the proxy decision for each origin, then uses it for discovery, inference and streamed tool calls. No shell proxy variables are required when launching from Finder. Local model servers and the local Human API stay direct.

The Host uses the first returned route (direct, HTTP, HTTPS or SOCKS5). A failed lookup or failed connection does not trigger a separate direct replay of a model request. Proxies requiring an interactive sign-in are not supported. The CLI and externally supplied backends keep their own network settings.

If a previous request was interrupted, check its status before sending another message. After reconnecting, use **运行治理 → 运行与授权 → 恢复运行** for a model still blocked by a transport failure. Resuming a pending request can incur provider charges.

### Opt-in Office preview

Finder launch leaves Calendar, Knowledge and private Channels off. To try them with the bundled Host, launch the app executable from a terminal with only the following switches you need:

```sh
"/absolute/path/to/AOTUI Super Agent.app/Contents/MacOS/AOTUI Super Agent" \
  --aotui-office-calendar --aotui-office-knowledge \
  "--aotui-office-channels=/absolute/path/to/private-channels.json"
```

Channel setup uses [a local Owner-only manifest](../../docs/apps/02-chat.md) (`0600`, no symlinks). You can start with `[]`, create a company in the preview, quit, then configure explicit employee memberships. These switches cannot be combined with an external backend, dev renderer or fixture mode. They are read only at process start; a second launch cannot change a running profile.

Any of the switches uses a separate `office-preview` profile with its own company, model credentials, local database and browser data. No company or keys are copied from the normal app. Quit fully before changing flags; keep passing the switches for features already enabled in that profile. Omitting a previously enabled feature is not a database rollback. The ordinary app still opens its own data with all three features off.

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
