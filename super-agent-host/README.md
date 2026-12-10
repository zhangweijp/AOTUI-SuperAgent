# Super Agent Host

The Host is the generic Agent runtime owner. It does not implement Office business rules (Chat, Task, Organization, Knowledge or Calendar).

Implementation follows the delivery plan:
- IM00: engineering baseline and test harness.
- IM01: trusted identity, storage ownership and durable transactions.
- IM02: platform-side Managed Driver and actual execution hooks are developed in the AOTUI Platform repository and consumed here only through published package versions.
- IM03: integrate the real two-Agent generic runtime loop.

No Host implementation is claimed by this scaffold. This package consumes the exact published AOTUI RC matrix pinned in the workspace lockfile.
