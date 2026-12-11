---
name: AOTUI Super Agent · Human Console
description: Apple macOS 26 optical Liquid Glass fused with Vercel Geist architectural monochrome precision.
colors:
  obsidian-canvas: "#09090b"
  obsidian-elevated: "#111114"
  obsidian-grouped: "#0d0d10"
  obsidian-subtle: "#16161b"
  porcelain-canvas: "#ffffff"
  porcelain-grouped: "#fafafa"
  porcelain-subtle: "#f4f4f5"
  ink-light-primary: "#09090b"
  ink-light-secondary: "#4a4a53"
  ink-light-tertiary: "#63636e"
  ink-dark-primary: "#fafafa"
  ink-dark-secondary: "#b4b4be"
  ink-dark-tertiary: "#94949f"
  signal-light: "#0070f3"
  signal-dark: "#38bdf8"
  state-success-light: "#15803d"
  state-success-dark: "#4ade80"
  state-warning-light: "#b45309"
  state-warning-dark: "#fbbf24"
  state-danger-light: "#b91c1c"
  state-danger-dark: "#f87171"
  state-info-light: "#0369a1"
  state-info-dark: "#7dd3fc"
typography:
  display:
    fontFamily: "Geist, -apple-system, BlinkMacSystemFont, SF Pro Display, PingFang SC, sans-serif"
    fontSize: "21px"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Geist, -apple-system, BlinkMacSystemFont, SF Pro Display, PingFang SC, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Geist, -apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, sans-serif"
    fontSize: "13.5px"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Geist, -apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  mono:
    fontFamily: "Geist Mono, SF Mono, ui-monospace, monospace"
    fontSize: "11.5px"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "0em"
rounded:
  window: "22px"
  sheet: "16px"
  panel: "14px"
  card: "10px"
  control: "8px"
  row: "8px"
  pill: "9999px"
spacing:
  shell-inset: "10px"
  sidebar-width: "236px"
  toolbar-height: "48px"
  section-gap: "10px"
  canvas-pad-x: "32px"
components:
  button-primary-light:
    backgroundColor: "{colors.ink-light-primary}"
    textColor: "{colors.ink-dark-primary}"
    rounded: "{rounded.pill}"
    padding: "0 14px"
    height: "32px"
  button-primary-dark:
    backgroundColor: "{colors.ink-dark-primary}"
    textColor: "{colors.ink-light-primary}"
    rounded: "{rounded.pill}"
    padding: "0 14px"
    height: "32px"
  input-field:
    backgroundColor: "{colors.porcelain-canvas}"
    textColor: "{colors.ink-light-primary}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
  telemetry-rail:
    backgroundColor: "{colors.obsidian-grouped}"
    textColor: "{colors.ink-dark-primary}"
    rounded: "{rounded.card}"
    padding: "8px 16px"
---

# Design System: AOTUI Super Agent · Human Console

## Overview

**Creative North Star: "Obsidian & Crystal Precision Instrument"**

Human Console fuses native Apple macOS 26 Tahoe optical Liquid Glass with Vercel Geist architectural monochrome precision. Rather than wrapping an entire dashboard in blurry glassmorphism or defaulting to blue-button B-side SaaS chrome, the interface draws a hard physical line between **translucent optical navigation/controls** and **razor-sharp architectural reading surfaces**.

In Dark Mode, true obsidian surfaces framed by 1px structural hairlines let luminous smoked-crystal glass edges, inverted stark monochrome actions, and tiny high-signal status dots command attention with developer-instrument clarity. In Light Mode, architectural porcelain and high-luminance crystal glass keep long-session supervision crisp and fatigue-free. Both modes achieve full WCAG AA contrast across every placeholder, timestamp, muted label, and chat message, and degrade cleanly to opaque high-contrast surfaces when macOS Reduced Transparency is enabled.

**Key Characteristics:**
- Native macOS 26 `NSGlassEffectView` outer shell (`electron-liquid-glass` public `addView` API only, zero private `unstable_*` calls, zero third-party SVG warp filters).
- Strict three-layer material separation: floating optical Liquid Glass sidebar & overlays vs. high-contrast opaque-feel architectural content canvas.
- Inverted high-contrast monochrome primary actions (`#09090B` / `#FAFAFA`), never generic royal-blue SaaS buttons or royal-blue chat bubbles.
- Unified 1px-hairlined Vercel telemetry rails (`divide-x`) replacing generic multi-card hero KPI boxes.
- Self-hosted variable `Geist` and `Geist Mono` (`SIL OFL 1.1`, 100% offline `default-src 'self'` CSP compliant) paired with macOS `PingFang SC`.

## Colors

Restrained architectural monochrome forms 95% of every viewport; chromatic accents exist exclusively to carry machine-truth runtime semantics and focus state.

### Primary
- **Inverted Monochrome Action** (Light `#09090b` with `#fafafa` ink; Dark `#fafafa` with `#09090b` ink): Primary confirmation CTAs (`处理`, `保存配置`, `创建公司`), active workspace monograms, Chief squircle avatar plates, and active send controls.
- **Precision Signal Blue** (Light `#0070f3`; Dark `#38bdf8`): Strictly reserved for active `Running` telemetry, focus rings, and quiet active-state accents—never painted onto full-width buttons or owner message bubbles.

### Neutral
- **Obsidian Architectural Scale (Dark)**: Canvas `#09090b`, grouped rail `#0d0d10`, elevated surface `#111114`, subtle surface `#16161b`, primary ink `#fafafa`, secondary ink `#b4b4be`, tertiary/placeholder ink `#94949f` (all ≥ 5.9:1 against `#17171d`–`#09090b`).
- **Porcelain Architectural Scale (Light)**: Canvas `#ffffff`, grouped rail `#fafafa`, subtle surface `#f4f4f5`, primary ink `#09090b`, secondary ink `#4a4a53`, tertiary/placeholder ink `#63636e` (all ≥ 5.3:1 against `#f4f4f5`–`#ffffff`).
- **Semantic Status Palette**: Emerald (`#15803d` / `#4ade80`) for verified formal deliveries and HotIdle; Amber (`#b45309` / `#fbbf24`) for rate-limited (`429`), gateway unavailable (`502`/`503`), paused, and cancellation cleanup pending; Crimson (`#b91c1c` / `#f87171`) for `401`/`403` auth errors, `ResourceBlocked`, `OfflineUnknown`, and `delivery_unknown`; Sky (`#0369a1` / `#7dd3fc`) for `WaitingPermit` and `in_execution`.

### Named Rules
**The Monochrome Authority Rule.** Primary interactive actions, workspace emblems, and human owner chat bubbles use inverted monochrome contrast (`> 15:1`) rather than saturated brand blue, reserving color purely for machine-truth telemetry.
**The Wallpaper-Proof Glass Rule.** Dark floating sidebars maintain `0.75–0.80` smoked obsidian tint with `rgba(250,250,250,0.68–0.88)` ink so contrast stays WCAG AA compliant even when macOS `NSGlassEffectView` sits over a bright white desktop wallpaper.

## Typography

**Display & UI Font:** Self-hosted `Geist` variable font (weights 400–700, `latin` + `latin-ext`), falling back to `-apple-system, SF Pro Display/Text, PingFang SC` for CJK.
**Technical Telemetry & Code Font:** Self-hosted `Geist Mono` variable font (weights 400–600, `tabular-nums`), falling back to `SF Mono, ui-monospace`.

**Character:** Geometric, razor-sharp Latin glyphs and tabular numerals from Vercel Geist anchor technical IDs, revisions (`rev 4`), request versions (`req v1`), timestamps (`12/10 20:24`), model IDs, and keyboard hints (`⌘1`–`⌘6`, `⌘↩`), while PingFang SC delivers effortless Chinese scanability.

### Hierarchy
- **Workspace Display** (600, `21px`, line-height `1.25`, tracking `-0.03em`): Top-level company header on Overview.
- **Toolbar / Sheet Headline** (600, `16px`, line-height `1.3`, tracking `-0.02em`): Top toolbar titles and inspector/modal headers.
- **Section Title** (600, `13.5px`, line-height `1.4`, tracking `-0.01em`): Clean sentence-case section headings with zero uppercase eyebrow kickers.
- **Body & Prose** (400, `13.5px`, line-height `1.5` / `1.62` in Markdown, max measure `66ch`–`75ch`): Messages, task briefs, submissions, and audit entries.
- **Mono Telemetry** (500, `10.5px–11.5px`, `tabular-nums`): Sidebar shortcut rail (`⌘1–⌘6`), timestamps, revision stamps, sequence markers (`#01`), capacity ratios (`1/1`), and URI chips.

### Named Rules
**The Earned Monospace Rule.** `Geist Mono` is used strictly for structured machine data—revisions, timestamps, ratios, model IDs, evidence links, and shortcuts—never as a decorative costume for Chinese prose or headings.

## Layout

The desktop shell opens at `1380×880` (`minWidth: 1040`, `minHeight: 680`), inset by `10px` from the native `22px` window radius so the native `NSGlassEffectView` perimeter frames two concentric `14px` regions:
- **Left Floating Glass Sidebar (`236px` fixed)**: `44px` top macOS traffic-light drag zone, workspace switcher popover, grouped navigation (`工作区` + `治理与系统`) with a dedicated `22px` right-aligned `⌘1–⌘6` column, and a quiet sync/appearance footer.
- **Right Architectural Content Canvas (`flex: 1`)**: `48px` translucent draggable `GlassToolbar`, scrollable body topped by a `22px` Tahoe scroll-edge fade mask (`--canvas-scroll-fade`), max reading width `1040px` for dashboards/tables and `740px`–`780px` for conversations/audit streams.
- **Resting Viewport Discipline**: On Overview, all five sections fit cleanly within standard MacBook viewport heights (`775pt`–`880pt`) above the bottom-right `40px` floating Chief glass dock (`right: 22px; bottom: 18px`) with zero overlap or clipped glyphs. When the `540px` right-side Task Detail Drawer opens, the Chief dock shifts smoothly to `right: 572px`.

## Elevation & Depth

Elevation follows a hybrid **hairline-first** discipline inside the content canvas and **optical specular glass** on floating chrome:
- **Content Layer (Layer 2)**: Flat by default. Structure comes strictly from `1px` architectural hairlines (`rgba(9,9,11,0.08)` Light / `rgba(255,255,255,0.085)` Dark) and subtle tonal steps (`#09090b` → `#0d0d10` → `#111114`). No ghost cards combining borders with wide shadows.
- **Floating Glass Layers (Layers 1 & 3)**: Convey physical lift through `backdrop-filter: blur(30px–42px) saturate(195%–210%)`, a crisp `1px` perimeter hairline, a `inset 0 1px 0` top specular catch-light, and soft ambient depth shadows.

### Named Rules
**The Single-Elevation Rule.** Inside the content canvas, declare separation once with a `1px` hairline border—never stack soft drop shadows beneath bordered content cards.

## Shapes

Strict concentric corner geometry prevents visual jitter across nested surfaces:
- Window outer radius: `22px` (`NSGlassEffectView` cornerRadius)
- Shell inset gap: `10px`
- Sidebar & main content canvas: `14px`
- Floating sheets & modals: `16px`
- Hairlined content frames & telemetry rails: `10px`
- Controls, inputs, nav rows & squircle avatar plates: `8px` (`7px` small squircles)
- Floating interactive pills, status badges & segmented controls: `9999px` full pill

## Components

### Buttons (`GlassButton`)
- **Shape**: Full pill (`9999px`) for toolbar/action controls; `8px` rounded square for compact icon buttons inside sheet headers.
- **Primary (`prominent`)**: Inverted high-contrast monochrome (`#09090b`/`#fafafa` Light, `#fafafa`/`#09090b` Dark) with subtle top specular rim; disabled state shifts to a crisp hairlined neutral surface (`--canvas-surface-subtle` + `--text-tertiary`) instead of low-contrast faded white.
- **Glass (`glass`)**: Optical frosted control capsule (`backdrop-filter: blur(30px) saturate(195%)`) with top catch-light for floating toolbar and audit quote actions.
- **Subtle / Ghost / Danger**: Hairline neutral surface, borderless inline action, and semantic crimson confirmation button.

### Architectural Telemetry Rail (`.vercel-telemetry-rail`)
- Unified `1px`-hairlined horizontal bar divided cleanly by vertical `divide-x` seams (`grid-cols-3` on Overview, `grid-cols-4` on Governance, `grid-cols-2` in Task Inspector). Replaces multi-card KPI stacks.

### Floating Liquid Glass Sidebar (`GlassSidebar`)
- `236px` floating smoked/crystal glass panel with native traffic-light headroom, monochrome workspace switcher popover, active luminous crystal bevel pill, right-aligned `⌘1–⌘6` mono column matching `App.tsx` `tabOrder` 1:1, and quiet theme segmented control.

### Chief Conversation & Floating Dock (`ChiefConversationPanel`, `ChiefFloatingSystem`)
- Owner messages render in high-contrast monochrome (`#111113` Light → `18.1:1`, luminous smoked glass Dark → `15.4:1`), preserving `data-message-id={msg.messageId}` on every row.
- Formal deliveries render in an emerald-hairlined architectural dossier with direct `查看证据链` navigation.
- Floating Chief dock uses `.glass-floating-bar` with an inverted monochrome icon badge and live status ring; strictly mutually exclusive with the full Chief tab.

### Task Evidence Inspector & Onboarding Sheets (`TaskDetailDrawer`, `OnboardingModals`)
- `540px` floating refractive `.glass-sheet` inspector preserving `data-task-id={taskId}`, hairline responsibility strip, monospace evidence URI tags, and explicit A03 §4 cancellation cleanup forms (never pre-selecting `settled`).
- Onboarding modals sit over a frosted `.modal-scrim` with zero background error bleed and monospace technical inputs (`Provider ID`, `Model ID`, `Base URL`, `API Key`).

## Do's and Don'ts

### Do:
- **Do** keep Liquid Glass strictly on Layer 0 (`NSGlassEffectView`), Layer 1 (`GlassSidebar`), and Layer 3 (floating toolbars, popovers, Chief dock, composer, inspector sheet, and modals).
- **Do** maintain `≥ 4.5:1` WCAG AA contrast on every placeholder, timestamp, muted label, shortcut hint, and chat bubble across both Light and Dark themes.
- **Do** pass `blockingDetail` into `describeBlockingReason` everywhere so HTTP `429` (`模型服务限流`) and `502`/`503` (`模型服务暂不可用`) stay clearly distinct from `401`/`403` credential errors.
- **Do** keep `data-message-id` on Chief message roots and `data-task-id` on the Task Detail Drawer root for deterministic desktop verification.
- **Do** bundle self-hosted Geist fonts with `OFL.txt` and `PROVENANCE.md` under `Contents/Resources/licenses/geist/` in packaged Mac builds.

### Don't:
- **Don't** apply glass blur or translucent fills to primary reading lists, task trees, audit streams, or evidence content frames.
- **Don't** paint primary buttons or owner message bubbles in saturated blue/cyan (`#007AFF` / `#38BDF8`) or stack white text on light cyan backgrounds.
- **Don't** use eyebrow kickers above headings, nested card stacks, ghost card shadows on bordered boxes, or third-party SVG warp glass libraries.
- **Don't** call any `electron-liquid-glass` `unstable_*` private API or load remote web fonts outside `default-src 'self'`.
