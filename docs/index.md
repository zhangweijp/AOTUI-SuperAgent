# AOTUI-SuperAgent Documentation Index

## Current project state

- GitHub: https://github.com/zhangweijp/AOTUI-SuperAgent (Public).
- Platform: https://github.com/zhangweijp/AgentOrientedTUI.
- Product consumes exact published AOTUI versions from the root pnpm workspace.
- Initial repository setup and full local Memory migration are complete; .env and .tmp are ignored by Git.
- The desktop bundle runs the product Host and Office with three employee identities. The integration report tracks the real model journey and the remaining formal acceptance gates. [Mac desktop and C0 acceptance](delivery/validation/desktop-c0.md)

## Architecture and decisions

- [Architecture Baseline](AOTUI-Super-Agent-Architecture-Baseline.md)
- [Application Architecture Decision](decisions/application-architecture.md)
- [SuperAgent 组织权责、Agent 认知与工作方式设计](decisions/agent-organization-and-cognition-design.md) — Owner 于 2026-12-11 确认总体方向；岗位、授权、角色 Work Loop、System Prompt、角色化应用、协作与管理能力的后续设计总纲，不替代现有冻结契约或实施验收。
- 新组织增量（待评审）：[技术方案](decisions/agent-organization-technical-plan.md) · [实施计划](delivery/agent-organization-implementation-plan.md) · [验收计划](delivery/agent-organization-acceptance-plan.md)。不替代 C0 冻结门。

## Host

- [H01 Host Architecture](host/01-host-architecture.md)
- [H02 Scheduler, Attention and Lifecycle](host/02-scheduler-attention-lifecycle.md)
- [H03 Session and Context](host/03-session-context.md)
- [H04 Persistence and Recovery](host/04-persistence-recovery.md)
- [H05 Security and Permission](host/05-security-permission.md)
- [H06 Watchdog](host/06-watchdog.md)

## Platform contract reference

- [P01 Versioned Static View](platform/01-versioned-static-view.md)

P01 is copied here for product implementation convenience. Its authoritative contract and future edits remain in the AOTUI Platform repository.

## Business Applications

- [A00 Business Suite](apps/00-business-suite.md)
- [A01 Organization](apps/01-organization.md)
- [A02 Chat](apps/02-chat.md)
- [A03 Task](apps/03-task.md)
- [A04 Memory](apps/04-memory.md)
- [A05 Knowledge](apps/05-knowledge.md)
- [A06 Calendar](apps/06-calendar.md)

## Delivery and implementation

- [D01 Integration Acceptance](delivery/01-integration-acceptance.md)
- [D02 Implementation Plan](delivery/02-implementation-plan.md)
- [Acceptance Catalog](delivery/03-acceptance-catalog.md)
- [D03 Platform Release and Repository Split](delivery/04-platform-release-and-repository-split.md)
- [Astra R3 Review](delivery/review-astra-r3.md)
- [Carbon R3 Review](delivery/review-carbon-r3.md)
- [Memory Migration Provenance](../apps/memory-app/migration/PROVENANCE.md)

## Human Console · local Desktop App

- [D05 Architecture](delivery/05-human-console-architecture.md)
- [D06 Journeys and Wireframes](delivery/06-human-console-journeys-and-wireframes.md)
- [Owner Alignment](delivery/human-console-owner-alignment.md) — current review disposition.
- [API and Isolation Boundary Contract](delivery/contracts/human-console-api-and-boundary.md)
- [Frontend Architecture](delivery/human-console-frontend-architecture.md) — Electron + React 19 + Liquid Glass × Vercel Geist architecture.
- [Design System](delivery/human-console-design.md) — normative tokens, glass layering, WCAG AA contrast & Geist typography.
- [Product Truth](delivery/human-console-product.md) — users, boundaries, and fail-closed principles.
- [Application Architect R1 (historical)](delivery/review-human-console-application-architect-r1.md)

Human Console design, source, and tests live in [apps/human-console/](../apps/human-console/README.md); live macOS UI captures live under [delivery/validation/human-console-ui/](delivery/validation/human-console-ui/).


## Product directories

- super-agent-host/: generic Host implementation, starting with IM01.
- apps/office-app/: All-in-One Office, C0 begins at IM06.
- apps/human-console/: local Electron desktop frontend and Apple Liquid Glass integration.
- apps/memory-app/: fully migrated Memory App, including local-only benchmark artifacts.
