# Super Agent Host

The Host is the generic Agent runtime owner. It does not implement Office business rules (Chat, Task, Organization, Knowledge or Calendar).

Implementation follows the delivery plan:
- IM00: engineering baseline and test harness.
- IM01: trusted identity, storage ownership and durable transactions.
- IM02: platform-side Managed Driver and actual execution hooks are developed in the AOTUI Platform repository and consumed here only through published package versions.
- IM03: integrate the real two-Agent generic runtime loop.

The packaged Electron app starts this Host through its bundled Node 24 launcher. The Host stores local identities, schedules employee sessions, journals model and tool execution, and exposes the authenticated loopback Human API. Run `pnpm --filter @aotui/super-agent-host test:run` for the Host tests. [Desktop setup and integration evidence](../docs/delivery/validation/desktop-c0.md)
