# AOTUI-SuperAgent Documentation Index

## Current project state

- GitHub: https://github.com/zhangweijp/AOTUI-SuperAgent (Public).
- Platform: https://github.com/zhangweijp/AgentOrientedTUI.
- Product consumes exact published AOTUI versions from the root pnpm workspace.
- Initial repository setup and full local Memory migration are complete; .env and .tmp are ignored by Git.
- Current implementation stage: IM00 engineering baseline, followed by IM01 Host storage/identity and parallel platform IM02 work.
- No Host, Office C0 or real three-Agent implementation is claimed complete.

## Architecture and decisions

- [Architecture Baseline](AOTUI-Super-Agent-Architecture-Baseline.md)
- [Application Architecture Decision](decisions/application-architecture.md)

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

## Product directories

- super-agent-host/: generic Host implementation, starting with IM01.
- apps/office-app/: All-in-One Office, C0 begins at IM06.
- apps/memory-app/: fully migrated Memory App, including local-only benchmark artifacts.
