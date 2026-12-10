# AOTUI-SuperAgent · R3 独立实施准备与双仓启动审核报告（Carbon）

- **审核者：** Carbon（独立架构与工程实施审核：跨仓依赖与 Registry 发布溯源、pnpm Workspace 与原生模块/Patch 可复现性、IM00–IM09 代码边界与并发故障可实施性、196 项验收门禁）
- **审核日期：** 2026-12-10
- **审核基线与证据核验：**
  - **平台仓库（`AgentOrientedTUI`）`HEAD`：** `1532a5e7421689fc64537ec999cedc6fa07e9f31`（平台源码文件 `0` 未提交改动；`docs/` 下 14 个已跟踪修改文件与 3 个新增交付文档与 `docs/delivery/review-manifest-r2.md` 所列 **47 项 SHA-256 全部逐一校验 `OK`**）。
  - **已发布候选提交与证据包：** `/Users/zhangwei/JSWorkSpace/learning_code/AOTUI-release-evidence/2026-12-10-ec3f89b4/`
    - 候选元数据提交：`ec3f89b463832812fc793668ca54a558ae79eb20`（经 `git bundle verify` 验证父提交确为 `1532a5e7421689fc64537ec999cedc6fa07e9f31`，仅含 13 个包元数据/许可证/文档文件的 `+870 / -1` 变更，无业务/平台源码差异）。
    - 五包 Registry 实发矩阵（`candidate-20261210`）：`@aotui/core@0.2.0-rc.1`、`@aotui/sdk@0.11.0-rc.1`、`@aotui/runtime@9.0.0-rc.1`、`@aotui/agent-driver@0.3.2`、`@aotui/agent-driver-adapter@0.6.0-rc.1`，`registry-published-verified.json` 与 `candidate-artifact-inventory.json` 的 SHA-512 / SHA-256 一致；`release-local` 34/34 阶段在 `Node v24.24.0` + `pnpm 10.15.1` 下通过；`registry-consumer` 与 `registry-consumer-patched`（`TypeScript 7.0.2` `strict + exactOptionalPropertyTypes`）安装及 `--frozen-lockfile` 重装通过。
  - **独立性与安全声明：** 本报告由 Carbon 独立完成（取证与形成结论时 `docs/delivery/` 下尚无 `review-astra-r3.md`，落盘时亦未读取该文件）；未读取任何 `.env` 或认证文件（注：仅在文件树巡检中发现 `demo-apps/memory-app/benchmark/.env` 存在于磁盘并记录迁移隔离风险，未读取其内容）；未执行 `npm publish` / `dist-tag` 修改、未创建新仓库、未运行测试。所有 `D01` 196 项验收当前状态均为 `NOT_RUN`（其中 `PBR01–05` 已有本地与公开 Registry 预检证据待在 `IM00/G0` 正式归档封签）。

---

## 1. 总体结论

**总体裁定：`APPROVE WITH CONDITIONS`（0 P0 / 3 P1 执行前置硬条件 / 4 P2 批次门禁精化 / 1 P3 文档同步）**

- **核心结论：** 现有冻结架构（`H01–H06`、`P01`、`A00–A06`、`AD-001`–`AD-025`）、已发布的五个平台包候选矩阵，以及 `D01 / D02 / D03` + `IM00–IM09` 实施计划**不存在需要重开架构设计或重新发布首轮五个 npm 包的 P0 缺陷**。**当前已具备创建独立仓库 `AOTUI-SuperAgent` 并启动 `IM00`、`IM01`（以及并行启动平台仓 `IM02` 接口对齐）的条件**，但须在建仓与初始化动作中同步落实下文 **3 项 P1 级工程前置硬条件（`DEL-R3-01`～`DEL-R3-03`）**，防止发布源码溯源断链、`memory-app` 历史 `.env` 秘密文件误迁入新仓、以及 `pnpm` 多包 Workspace 根配置失效。

---

## 2. P0 / P1 / P2 / P3 问题清单

本轮审核未发现 **P0** 问题；共识别 **3 项 P1**、**4 项 P2**、**1 P3**。

### [DEL-R3-01] P1 · 已发布候选提交 `ec3f89b4` 尚未合入平台仓主分支，若直接从当前 `1532a5e7` 切出 `IM02` 会导致下次 `REL05` 发布丢失许可证与包元数据并破坏溯源链

- **具体文档及章节：** `D03`（`docs/delivery/04-platform-release-and-repository-split.md` §1、§2 `REL00–03`、`REL05`）、`D02`（`docs/delivery/02-implementation-plan.md` §1.1、§5）、证据目录 `candidate-commit.bundle` / `candidate-metadata.patch`
- **触发场景：** 五个已发布到 npm 的 tarball 构建自隔离提交 `ec3f89b463832812fc793668ca54a558ae79eb20`（新增 `sdk`、`runtime`、`agent-driver`、`agent-driver-adapter` 四个包的 `LICENSE` 文件，补齐五包 `package.json` 的 `repository / homepage / bugs` 字段，并在 `README.md` 与 `agent-driver/STRICT_TYPES.md` 中写入 Node 24 LTS 消费规范），而当前平台仓 `AgentOrientedTUI` 仍停留在父提交 `1532a5e7`，同时工作区带有 17 个 `docs/` 修改/新增文件。
- **实际影响：** 若平台侧开发 Agent 直接基于当前 `1532a5e7` 提交 `docs/delivery` 并开分支实施 `IM02`（`Managed Driver / Core / Runtime`），则：① 已公开发布在 npm 上的 5 个版本在平台 Git 历史中成为无 Tag、无分支引用的孤儿提交，违背 `PBR01 / PBR04` 可追溯要求；② `IM02 / IM04` 后续通过 `REL05` 发布 `*-rc.2` 时，会倒退丢失上述 4 份 Apache-2.0 `LICENSE` 文件和 `repository` 元数据。
- **为什么现有设计不足：** `D03` 编写于真实发布完成前，尚未规定如何将隔离预检生成的 `candidate-commit.bundle` 与当前包含 `D01–D03` 文档修改的工作区合流。
- **最小必要修改（不重发任何包）：**
  1. 在 `AgentOrientedTUI` 中保留当前 17 个 `docs/` 文件变更（不触碰源码），通过 `git fetch <evidence>/candidate-commit.bundle main:refs/tags/aotui-platform-candidate-20261210` 导入 `ec3f89b463832812fc793668ca54a558ae79eb20`，建立不可变 Annotated Tag `aotui-platform-candidate-20261210`；
  2. 将平台仓 `main` 快进（fast-forward）至 `ec3f89b4`，随后将审定后的 `docs/delivery` 及本轮审核报告作为新提交落盘在 `ec3f89b4` 之上并推送远端。
- **可执行验收标准：** `git merge-base --is-ancestor ec3f89b463832812fc793668ca54a558ae79eb20 HEAD` 退出码为 `0`；`git rev-parse aotui-platform-candidate-20261210^{commit}` 输出 `ec3f89b463832812fc793668ca54a558ae79eb20`；五个包目录下的 `LICENSE` 与 `repository` 字段均存在于 `HEAD`。
- **阻塞范围：** **不阻塞创建 `AOTUI-SuperAgent` 本地骨架，但阻塞平台仓启动 `IM02` 代码修改及 `G0`（`PBR01/PBR04`）正式封签。**

---

### [DEL-R3-02] P1 · `demo-apps/memory-app` 目录下现存 `benchmark/.env` 与 `.tmp/` 产物，且缺少包级 `LICENSE` 与去 `link:` 清洗清单，整目录迁移会造成秘密入仓与越界链接

- **具体文档及章节：** `D03` §2 `REL04`（L75–79）、`D02` §1.2（L19）、`IM08`（`docs/delivery/batches/08-memory-c1.md` §1）
- **触发场景：** 执行 `REL04` 创建 `AOTUI-SuperAgent` 并按计划将 `demo-apps/memory-app` 迁入 `AOTUI-SuperAgent/apps/memory-app/`。
- **实际影响与源码核查事实：** 实查当前平台仓 `demo-apps/memory-app/` 目录结构发现四项具体隐患：
  1. **秘密文件泄露风险：** `demo-apps/memory-app/benchmark/.env` **真实存在于当前磁盘上**。若实施脚本对 `demo-apps/memory-app` 执行目录级复制，会把 `.env` 带入新产品仓库，违背 `PBR03` 与 `PBR06` 安全红线。
  2. **临时测试垃圾与旧压缩包：** `demo-apps/memory-app/.tmp/` 下存有大量历史评测日志（`amb/`、`longmemeval/`）及历史 `.tgz` 包（`packed/`、`packed-host-decoupled/`）。
  3. **许可证文件缺失：** `demo-apps/memory-app/` 下无 `LICENSE` 文件，`demo-apps/memory-app/package.json` 也未声明 `"license": "Apache-2.0"`（许可证仅在平台仓根目录 `AgentOrientedTUI/LICENSE`）。
  4. **残留兄弟目录 `link:` 覆盖：** `demo-apps/memory-app/package.json` 第 31–34 行含有 `"pnpm": { "overrides": { "@aotui/sdk": "link:../../sdk", "@aotui/core": "link:../../core" } }`，迁入新仓后会导致 `pnpm install` 报路径不存在或逃逸回旧仓。
- **为什么现有设计不足：** `D03 REL04` 虽原则性声明了“迁入必要源码/许可证/测试及 provenance…禁止迁入 `.env`”，但未给出基于真实目录现状的白名单文件清单与 `package.json` 清洗步骤。
- **最小必要修改：** 在 `REL04` / `IM00-05` 中采用**白名单导出（`git archive` 指定路径）**而非文件系统目录拷贝：
  1. 仅从已审平台提交导出 `demo-apps/memory-app/{src,test,package.json,tsconfig.json,README.md,aoapp.json}`（显式排除 `benchmark/`、`.tmp/`、`docs/`、`node_modules/`、`dist/` 及一切 `.env*`；另将平台根 `tests/agent-driver-adapter/memory-app.integration.test.ts` 按公开包导入改造后迁入产品仓 `tests/integration/`）；
  2. 从平台仓根复制 Apache-2.0 `LICENSE` 至 `AOTUI-SuperAgent/LICENSE`（并在 `apps/memory-app/package.json` 补齐 `"license": "Apache-2.0"`，写入 `PROVENANCE.md` 记录源仓库 URL、源提交 SHA 与迁入文件哈希）；
  3. 删除 `apps/memory-app/package.json` 中的整个 `pnpm` 块（`link:../../sdk`、`link:../../core` 等覆盖交由产品仓根 Workspace 统一锁定 `"@aotui/sdk": "0.11.0-rc.1"`）。
- **可执行验收标准：** 在 `AOTUI-SuperAgent` 执行秘密与路径扫描：`find . -name '.env*' -o -name '.tmp'` 输出为空；`grep -rn 'link:\|file:' .`（除 lockfile 标准字段外）输出为空；`LICENSE` 与 `PROVENANCE.md` 齐全且 `pnpm --filter @aotui/system-memory test:run` 在 `AOTUI_CONSUMER_ROOT` 隔离钩子下通过。
- **阻塞范围：** **直接阻塞 `REL04` 新产品仓库初始化提交（创建 `AOTUI-SuperAgent` 首提时须同步执行）。**

---

### [DEL-R3-03] P1 · `AOTUI-SuperAgent` 采用 `pnpm-workspace.yaml` 多包结构时，子包级 `patchedDependencies` 会被忽略、`STRICT_TYPES.md` 的 `npm pack` 命令会撞上 npm 404，且 `check-repo-contracts.mjs` 存在平台私有相对导入

- **具体文档及章节：** `D03` §2 `REL01(4)` & `REL04`（L57–75）、`IM00`（`batches/00-engineering-baseline.md` `IM00-02` / `IM00-03` / `IM00-05`）、`ec3f89b4` 中 `agent-driver/STRICT_TYPES.md`、`scripts/check-repo-contracts.mjs` L6、`scripts/release-local.mjs` L236–258
- **触发场景：** 开发 Agent 在新建的 `AOTUI-SuperAgent`（含 `pnpm-workspace.yaml` 管理 `super-agent-host`、`apps/office-app`、`apps/memory-app`）中执行 `IM00` 工程基线搭建。
- **实际影响与源码依据：**
  1. **Workspace 根配置作用域限制：** 证据包中的 `registry-consumer-patched` 是**单包根目录**（无 `pnpm-workspace.yaml`）；而在多包 `pnpm` Workspace 中，`pnpm` **只会读取仓库根 `package.json` 中的 `pnpm.patchedDependencies`、`pnpm.overrides` 与 `pnpm.onlyBuiltDependencies`**，写在 `super-agent-host/package.json` 内会被静默忽略，导致 `@ai-sdk/provider-utils@4.0.65` 补丁未生效、`tsc` 严格模式（`exactOptionalPropertyTypes: true`）编译报错。
  2. **`npm pack` 提取补丁在无凭证环境下返回 `E404`：** `ec3f89b4` 更新后的 `STRICT_TYPES.md` 指导消费者执行 `npm pack @aotui/agent-driver@0.3.2 --ignore-scripts` 提取 `provider-utils-4.0.65.patch`；但如 `registry-consumer/install.log` 所示，无凭证 `npm 11.21.3` 请求 `@aotui/agent-driver` packument 会直接返回 `404 Not Found`。
  3. **`@aotui/agent-driver@0.3.2` 内部 `^` 依赖漂移风险：** `agent-driver/package.json` 第 16–21 行对 `@ai-sdk/anthropic`（`^3.0.39`）、`@ai-sdk/google`（`^3.0.22`）、`@ai-sdk/openai-compatible`（`^2.0.28`）、`@openrouter/ai-sdk-provider`（`^2.2.3`）使用了脱帽 `^` 范围（`scripts/release-local.mjs` L236–240 专门通过 `overrides` 固定了子版本）。若新仓首次生成 `pnpm-lock.yaml` 时解析到更新的 `@ai-sdk/*` 次版本，可能引入不匹配 `4.0.65` 的 `@ai-sdk/provider-utils` 版本。
  4. **契约检查脚本私有导入与 Node 版本基线差异：** `scripts/check-repo-contracts.mjs` 第 6 行使用了 `import { buildAoappManifest } from '../sdk/bin/generate-aoapp.mjs'`（`@aotui/sdk` 的 `exports` 仅导出 `"."`，深层导入 `@aotui/sdk/bin/...` 会被 Node `ERR_PACKAGE_PATH_NOT_EXPORTED` 拒绝）；且 `D02` §1.1 记载开发机当前默认 `Node v23.11.0`，而 `@aotui/agent-driver-adapter` 构建脚本（`--target=node24`）及发布验证基线均为 **`Node 24.24.0 LTS`**。
- **最小必要修改：** 在 `IM00-02 / IM00-03 / IM00-05` 任务书中明确规定：
  1. **根 `package.json` 统一承载 `pnpm` 策略：** 在 `AOTUI-SuperAgent/package.json` 根级声明 `"engines": { "node": "^24.0.0" }`、`"packageManager": "pnpm@10.15.1+sha512.34e538c3..."`、`pnpm.patchedDependencies`（`"@ai-sdk/provider-utils@4.0.65": "patches/provider-utils-4.0.65.patch"`）、`pnpm.onlyBuiltDependencies`（`["esbuild", "better-sqlite3"]`，确保无预编译二进制的平台或 Node 升级时允许 `better-sqlite3` 本地编译），并同步 `release-local.mjs` 验证过的 `@ai-sdk/*` 版本约束写入 `pnpm-lock.yaml` 提交锁定。
  2. **不用 `npm pack` 提取补丁：** 在 `pnpm install` 后直接从 `node_modules/@aotui/agent-driver/patches/provider-utils-4.0.65.patch`（或经固定 tarball URL 下载校验 SHA-512）提取补丁提交至 `AOTUI-SuperAgent/patches/`，校验 SHA-256 等于 `833211a1fb9d1cb1fd2e62464757d31855f00600a98f0f1a69760a699cb1e65e`。
  3. **契约扫描器走公开 CLI：** 新仓的 `check-repo-contracts.mjs` 通过公开 CLI bin（`pnpm --filter <app> exec generate-aoapp`）校验 `aoapp.json`，不深层导入 `@aotui/sdk/bin/*`，并复用 `scripts/consumer-boundary.mjs`（`AOTUI_CONSUMER_ROOT`）验证模块解析不逃逸出新仓目录。
- **可执行验收标准：** 在加载 `consumer-boundary.mjs` 且无 `.env` / `NPM_TOKEN` 的 `Node 24 LTS` 环境中，`AOTUI-SuperAgent` 执行 `pnpm install --frozen-lockfile && pnpm build && pnpm check && pnpm test` 全部退出码为 `0`，且 `super-agent-host` 在 `strict: true, exactOptionalPropertyTypes: true, skipLibCheck: false` 下编译通过。
- **阻塞范围：** **不阻塞创建空仓库，但直接作为 `IM00`（`G0` / `PBR07`）必须落地的配置规范。**

---

### [DEL-R3-04] P2 · `IM01`（产品仓）与 `IM02`（平台仓）并行开发期间，`X01–X04 / X06` 跨仓接口需先冻结一份 TypeScript 类型契约草案以避免二次发包返工

- **具体文档及章节：** `D02` §2–3（`X01–X06`）、`IM00-07`、`IM01-05`、`IM02`
- **触发场景：** `IM01` 基于首轮 5 个基础 RC 在 `AOTUI-SuperAgent` 编写 `C/D/E/F/G/H` 事务层，同时 `IM02` 在 `AgentOrientedTUI` 扩展 `ManagedDriver` 与 `Runtime` 派发/生命周期 Hook。
- **实际影响与为什么现有设计不足：** 首轮 5 个 RC 尚不包含 `ManagedDriver`、`armDispatch`、`F-execution` 原始 envelope 或 `H06` 路由摘要捕获辅助类型。若两边仅凭文字描述并行编码，容易在同步/异步返回形态（例如 `H04 R09` 要求 `WorkerHost` 同步 `arm` 门禁拒绝时**返回结构化 `{ status: 'rejected', issue }` 而不得 `throw` 落入 `Core` `unknownOutcome`**）或 `requestCorrelation / continuation` sidecar 结构上出现偏差，导致 `REL05` 发包后在 `IM03` 返工重发 RC。
- **最小必要修改：** 在 `IM00-07` 退出（`IM01-05` 与 `IM02` 动手写实现代码前），先输出一份仅含公开边界类型签名的契约文件（如 `x02-x06-contracts.d.ts`），明确：① `ManagedDriver` 许可/静默/结算回调签名；② `Runtime` `armDispatch` 非抛错返回契约与 `hello -> initialize write` 阶段钩子；③ `H06` 路由与参数摘要输入结构。且在 `IM02` 正式执行 `REL05` 发布 npm RC 前，先用 `release-local.mjs` 产出的本地 tarball 与 `IM01` 分支在临时隔离目录做一次联编冒烟。
- **可执行验收标准：** `IM00-07` 产出经审定的跨包 TS 类型定义草案；`REL05` 发布前本地隔离 consumer 联编一次通过。
- **阻塞范围：** 不阻塞建仓与 `IM00` / `IM01-01..04`（双锁、Schema、Registry、事务 A/B/I），阻塞 `IM01-05` 与 `IM02` 合流进入 `IM03`（`G1`）。

---

### [DEL-R3-05] P2 · 迁入新仓的 `A00–A06` 与 `Decision Log` 中仍保留指向当前缺失的 `reviews/` 与 `archive/README.md` 归档的 Markdown 相对链接

- **具体文档及章节：** `D03` §2 `REL04`（L75–77）、`docs/apps/00-business-suite.md` L5、`docs/apps/01..06` L5、`docs/decisions/application-architecture.md` L39/57/91、`docs/delivery/03-acceptance-catalog.md` §3
- **触发场景：** `REL04` 将 `docs/` 迁入 `AOTUI-SuperAgent/docs/` 并建立新仓的文档链接检查。
- **实际影响与核查事实：** `docs/index.md` 已将缺失的 `archive/README.md*` 和 `reviews/*` 改为纯文本标注，但 `A00–A06` 页首（`../archive/README.mdfinal-review-handoff.md`）与 `Decision Log`（`../archive/README.mduser-journeys.md`、`../archive/README.mdH02-H03-H04-Joint-Review-Summary.md`、`../archive/README.mdauthority-merge-record.md`）中仍保留着 **4 处悬空 Markdown 超链接**（当前平台仓 `check-repo-contracts.mjs` L237 因排除了 `docs/` 目录而未触发报错）。经逐条核对，`JC01–JC06 / K01–K06`、`H04` 两项专项、`P01` 两项 Conditions、`H06` 六项门槛及 `OFF-R3.1-01 / V08-EXT / V10-EXT` 的**全部实质规范与验收断言均已合入当前冻结的 `H01–H06`、`P01`、`A00–A06` 及 `03-acceptance-catalog.md` 正文中**，无实质规范缺失。
- **最小必要修改：** 在 `REL04` 迁入 `AOTUI-SuperAgent/docs/` 时，若 Owner 本地保有原审核归档副本则按原 SHA-256 归入只读归档目录；若不随产品仓分发历史过程稿，则在新仓 `docs/` 下放置简短的归档说明页（注明历史评审过程稿未随产品仓分发及其原始哈希记录，不虚构缺失原文、不改动冻结正文条款），使新仓链接检查完整闭合。
- **可执行验收标准：** `AOTUI-SuperAgent` 中对 `docs/` 运行相对路径存在性检查无未说明的悬空链接。
- **阻塞范围：** 不阻塞建仓、`IM00` 或 `IM01`；在 `REL04` 文档迁入收尾时一并处理。

---

### [DEL-R3-06] P2 · `npm 11.21.3` 无凭证 full packument `404` 与首发的三个包自动占用 `latest` 标签的后续 Registry 治理

- **具体文档及章节：** `publication-verification.md` §1 & §3、`D03` §2 `REL03`
- **触发场景：** 外部用户在无凭证环境下使用 `npm install`（而非 `pnpm`）安装 `@aotui/core`、`@aotui/agent-driver` 或 `@aotui/agent-driver-adapter`，或未锁版本使用默认 `latest` 标签。
- **实际影响分析：**
  1. `pnpm 10.15.1` 请求 `application/vnd.npm.install-v1+json` 缩写元数据与直接 tarball URL，匿名安装与 `--frozen-lockfile` 重装均已实测 `200 PASS`，因此 **该问题对使用 `pnpm` + 精确版本锁定的 `AOTUI-SuperAgent` 不构成阻塞**。
  2. 由于 `core`、`agent-driver`、`agent-driver-adapter` 为首次发布，npm 默认为其设置了 `latest`，而 `sdk`（`latest -> 0.2.0`）和 `runtime`（`latest -> 2.0.0`）保留旧 `latest`，当前公开 `latest` 矩阵不一致。
- **最小必要修改：** 不重发任何包、不阻塞新仓开发。由 Owner 在本地受控终端异步跟进两步：① 用认证账号核查 `@aotui` scope 下三包的公开访问与 npmjs CDN full packument 同步状态；② 待确认后为五包统一添加 `next` dist-tag 指向本次 `candidate-20261210` 矩阵（`AOTUI-SuperAgent` 内部统一写死精确版本号，不依赖 `next` 或 `latest`）。
- **可执行验收标准：** `AOTUI-SuperAgent` 所有 `package.json` 均无 `latest / next / ^ / ~` 平台包依赖；后续推进 `next` tag 前 `curl -fsSI https://registry.npmjs.org/@aotui%2fagent-driver` 返回 `200`。
- **阻塞范围：** **不阻塞建仓、`IM00`、`IM01` 或后续产品仓开发批次**；仅阻塞对外宣称“支持 `npm` CLI 默认安装”及 `next` 标签切换。

---

### [DEL-R3-07] P2 · `X07`（`OFF-R3.1-01` 自动冷休眠到 `verified-cold` 生命周期桥接）宜在 `IM03` 与 `IM06` 接口评审时选定极简本地单向回调形态

- **具体文档及章节：** `D02` §3 `X07`、`IM03` §4、`IM06-E2`、`D01` `E2E-OFFICE-03`
- **触发场景：** `E2E-OFFICE-01 / 03` 执行“Agent 空闲超时自动冷休眠（`H02 §8.2`）→ 释放 Worker → 下一阶段业务事件自动冷唤醒”。
- **为什么现有设计需收敛：** `IM03` 与 `IM06` 均已纳入 `OFF-R3.1-01`，但将具体桥接传输留待后续确定。为避免实施时设计成双向 RPC 或侵入通用 `Kernel`，建议在 `X07` 接口评审中直接收敛为最小形态：`super-agent-host` 组合根仅提供一个受控只读生命周期观察钩子（仅在 `H02 §10.2` 确认 `CloseReport.resourcesReleased === true` 或启动期父启动器确认前任进程已退出时触发，携带 `{ agentId, installationId, incarnationId, instanceId }`），由产品仓内的轻量受控桥接模块单向调用 `Office Service` 管理接口将匹配 `(incarnationId, workerRegistration)` 的旧登记推进为 `verified-cold`（`Office Helper` 仍只持普通 Attention `grant`，无 Host 查询/控制权）。
- **可执行验收标准：** `E2E-OFFICE-03` 实测：`CloseReport.resourcesReleased === false` 或失租断连时保持 `unverified` 阻断冷路径；`resourcesReleased === true` 经桥接确认后下一笔 `Outbox` 自动走冷路径唤醒成功，且迟到的旧实例释放通知不会把新登记的 `opening/ready` Worker 误改为 `verified-cold`。
- **阻塞范围：** 不阻塞 `IM00–IM02`；属于 `IM03 / IM06`（`G2 / G4`）联调入口条件。

---

### [DEL-R3-08] P3 · 更新 `D03` / `D02` 中的未发布措辞，并在 `IM00` 中裁掉重复跑旧 Electron `host/` 与平台五包内部单测的冗余任务

- **具体文档及章节：** `D03` §1 & §3、`D02` §1.1、`IM00`（`IM00-01`、`IM00-04`）
- **问题与减负建议：** `D03` 仍保留“未执行发布”的表述，而 `REL00–03`（至 `candidate-20261210` 发布与 `publication-verification.md`）实际已完成；同时 `IM00-04` 要求再跑一遍平台仓全套包单测与旧 Electron `host/` 测试。既然 `2026-12-10-ec3f89b4` 证据包已在 `Node 24.24.0` 下完整跑通 1,729 项包单测、1,233 项旧 Host 测试、68 项 Adapter 集成测试与 34/34 `release-local` 阶段，在完成 `DEL-R3-01` 提交归位后可直接引用该证据结清 `PBR01–05`，**将 `IM00` 聚焦于新仓库 `AOTUI-SuperAgent` 自身的环境基线、原生 `better-sqlite3` Worker 探针与测试夹具（`PBR06–07`）**，减少跨仓重复工作。
- **阻塞范围：** 无阻塞（纯工程提效与文档状态同步）。

---

## 3. 六大重点审核专题逐项答复（A–F）

### A. 平台发布与跨仓依赖
1. **五个已发布包是否足以作为第一版依赖基础：** **足以支撑建仓、`IM00`、`IM01` 及 `IM06` 纯业务域/SDK 视图探针开发。** 同时计划已区分清楚：首轮 5 个包是**现有基础平台基线**，尚不包含 `ManagedDriver` 执行准入/持久屏障钩子（`IM02`）与 `P01 Versioned Static` sidecar（`IM04`）；后两者由平台仓后续通过 `REL05` 发布 `*-rc.2` 增量包交付给 `IM03 / IM04 / IM06-E / IM07`。
2. **精确版本锁定合理性：** **合理且必需。** `0.x / rc` 阶段且 `sdk`、`runtime` 的 `latest` 仍指向旧大版本（`0.2.0` / `2.0.0`），`agent-driver-adapter@0.6.0-rc.1` 亦精确锁定了 `peerDependencies`（`runtime@9.0.0-rc.1`、`agent-driver@0.3.2`），精确版本锁定可避免非预期升级。
3. **TypeBox 与 Driver Provider Patch 消费可靠性：** `@aotui/core` 通过 `bundleDependencies: ["typebox"]` 将打过补丁的 `typebox@1.4.3` 内置在 tarball 中，消费者无需额外配置；`@aotui/agent-driver` 的 `provider-utils@4.0.65` 类型补丁随包分发在 `patches/` 下，按 **`DEL-R3-03`** 将 `pnpm.patchedDependencies` 上提至 `AOTUI-SuperAgent` 根 `package.json` 并锁死 `pnpm-lock.yaml` 即可稳定生效。
4. **后续 `IM02 / IM04` 跨仓协同：** 按 `REL05` 执行“接口契约先行（`DEL-R3-04`）→ 平台仓实现与 `release-local.mjs` 隔离验证 → 发布新 `rc` → 产品仓单 PR 升级精确版本号与 lockfile → 跑通 `PBR08` 与对应 `G2/G3` 门禁”。
5. **`npm` CLI 404 是否阻塞：** **不阻塞**（见 `DEL-R3-06`，产品仓固定使用 `pnpm 10.15.1`，仅需规避 `npm pack` 提取脚本）。
6. **`ec3f89b4` 元数据提交溯源：** 按 **`DEL-R3-01`** 从 `candidate-commit.bundle` 导入平台仓、打不可变 Tag 并快进 `main` 即可闭合，无需重发包。

### B. 独立产品仓库设计
- 仓库布局（`super-agent-host/`、`apps/office-app/`、`apps/memory-app/`、`tests/integration/`、`docs/`、`patches/`）职责清晰，三个 SQLite 存储域（Host `host.sqlite + owner.lock.sqlite`、Office 租户业务库、Memory `Tenant×Agent` 私有库）物理隔离。
- 按 **`DEL-R3-02`**（白名单导出 `memory-app` 剔除 `benchmark/.env` 与 `.tmp/`、补齐 Apache-2.0 `LICENSE` 与 `PROVENANCE.md`、剥离旧 `link:` overrides）和 **`DEL-R3-03`**（根级 `pnpm` 配置、契约脚本改调公开 `generate-aoapp` bin、挂载 `consumer-boundary.mjs`）执行后，**无隐式依赖平台 Monorepo 源码目录的条件**。

### C. Host 实施计划（`IM00–IM05`）
- `IM01` 覆盖了 `H04 R2` 的 `space.identity` 显式初始化、双独占锁（sidecar `DELETE` 长事务 + 主库 `WAL + EXCLUSIVE + FULL`）、`lstat` 防软硬链接与同 PID 额外 fd 禁令、单调 `dedup_gc_cutoff_ms`、十类短同步事务 `A–J`、以及 `fact_seq` 紧凑事实头与 `32 KiB` `F-delivery` 模型载荷分离。
- `IM02` 与 `IM03` 对齐了阶段二联合契约 `JC01–JC06`（含 `G → releaseContexts → H → permit release` 屏障、`activeTail` 免于前置历史省略、`hello` 与 `initialize` 真实写出间 `phase E`、失盘 `terminate-only`、以及 `H03 R3 §3` `[HostSource, SemanticAOTUIDrivenSource]` 采样定序）。
- 两 Agent + 普通 SDK Probe App 的 `IM03`（`G2`）可在不依赖 Office 代码的前提下独立验证通用 Host 的单活跃认知、冷唤醒、崩溃恢复与休眠竞态；随后推进 `IM04`（`P01`）与 `IM05`（`H06 W01` 只读异常报告，复用唯一主库连接与独立 `gc_floor / coverage-gap` 逃生阀）顺序合理。

### D. Office C0 与三 Agent 验收（`IM06–IM07`）
- `IM06` 严格遵循已冻结 `A00–A03` 与 `AD-020`–`AD-025`：固定 5 个动态 `ViewType` + 2 个静态区 + 14 个工具挂载入口（`C0` 启动清单物理裁剪 `E1` 类型枚举与工具），完整包含 `TaskDetail.cancel_task` 两阶段清理、`cleanup-only` 单任务替代职责（禁止同主体双签、不读 `host.sqlite`）、`PublicationCoordinator` 单调水位、`current / unverified / verified-cold` 放行栅栏与 `OFF-R3.1-01` 释放桥接、写时+读时同态引用 ACL、以及 `HumanDeliveryReceipt` 唯一投递证明。
- `IM07`（`E2E-OFFICE-01` 8 张发票对账与 SOP 沉淀）要求在合成业务证据上由三个真实 Agent 自主推理、沟通、退回修订与逐级验收（核对 ¥14,200 商品差额 + ¥680 单列运费及真实 Human DM 交付回执），禁止使用 Mock Agent 或预设固定工具调用脚本替代真实协作验收。

### E. Memory C1 与 Office E1（`IM08–IM09`）
- `IM08`（独立私有 `Memory`，含 `reason` 迁移与单聚合 key `P01 Resident` + 紧凑动态管理摘要）与 `IM09`（`Channel/Thread`、`Knowledge` 单一 `aggregateRevision`、`Calendar` 独立到期 Helper 三个可独立启用子包）均不向 Host 引入业务概念，不污染 `C0` 最小闭环，且未将依赖图解释为已获 Owner 批准的排期。

### F. 验收与工程可执行性
1. **196 项追踪完整性：** 经脚本独立逐节核算：`H02(19) + H03(18) + H04(21) + P01(21) + H06(26) + A00-B(18) + A00-V(11) + A01-ORG(8) = 142` 原编号项，`D01-H01(9) + D01-SEC(10) + 联合与专项门槛(17) + V08/V10 增量(10) = 46` 补充项，加 `PBR01–08(8)`，**合计为 196 项**，无遗漏。
2. **`L0–L5` 分层与故障切点：** 六层测试边界清晰，故障注入表锚定在 `provision`、`A`、`C`、`hello->initialize write`、`D`、`E`、`F-execution/F-delivery`、`G->H`、`I`、`J` 及 `DB FULL terminate-only` 真实代码切点，禁止用 `sleep` 或低层 Fake 测试替代高层真实进程/Provider 门禁（注：证据包中 IDE 原生 Go LSP 仅复用了冻结哈希二进制而未重新源码编译的事实已在发布记录中如实标注，后续产品仓不依赖 IDE Demo）。
3. **开发 Agent 独立执行缺口与冗余裁剪：** 补齐 `DEL-R3-01..04` 后，各批次输入、输出、代码边界与退出门明确，开发 Agent 可独立执行；按 `DEL-R3-08` 可裁掉在 `IM00` 重复运行旧 Electron Host 与已验证平台单测的冗余工作。

---

## 4. 独立的实施顺序评价

`D02` 设计的双轨渐进顺序（**`D03/IM00 (G0)` → `IM01 ∥ IM02 (G1)` → `IM03 通用两 Agent 纵切 (G2)` → `IM04 P01 ∥ IM05 H06 (G3)` + `IM06 Office C0 领域与桥接 (G4)` → `IM07 真实三 Agent C0 总验 (G5)` → 按 Owner 排期推进 `IM08 C1 / IM09 E1 (G6/G7)`**）**结构稳健，建议保持**：
- 把风险较高的“跨进程双锁 SQLite + Managed Driver 准入/持久屏障”提前在仅有简单 Probe App 的 `IM01–IM03` 中先行验证，避免将 Host 并发故障与 Office 多域业务状态混杂排查；
- 同时允许 `IM06-A/B/C`（Office 纯领域存储、ACL、Task/Cancel 状态机与 DM 水位逻辑）在 `IM00` 完成后利用纯业务测试并行推进，无需空等 `IM03/IM04`，兼顾关键路径推进与低返工率。

---

## 5. 可直接开始执行的批次 vs 必须先解决的事项

### 5.1 建仓与初始化同步须完成的 3 件最小事项
1. **平台仓归位 `ec3f89b4`（`DEL-R3-01`）：** 在 `AgentOrientedTUI` 导入 `candidate-commit.bundle`，为 `ec3f89b4` 打上不可变 Tag 并快进 `main`，再提交 `docs/delivery` 文档（零重发包）。
2. **白名单净室初始化 `AOTUI-SuperAgent`（`DEL-R3-02` + `DEL-R3-05`）：** 创建新仓时仅按白名单迁入 `memory-app` 跟踪源码/测试、补齐根 `LICENSE` 与 `PROVENANCE.md`、剥离旧 `link:` overrides，**排除 `demo-apps/memory-app/benchmark/.env` 与 `.tmp/`**，并闭合迁入文档中的 4 处历史归档相对链接。
3. **根级 `pnpm` Workspace 锁定（`DEL-R3-03`）：** 在 `AOTUI-SuperAgent/package.json` 根级配置 Node 24 LTS、`pnpm@10.15.1`、`pnpm.patchedDependencies`（`provider-utils@4.0.65`，从已安装包或固定 tarball 提取而非 `npm pack`）、`pnpm.onlyBuiltDependencies` 与公开 CLI 契约检查脚本。

### 5.2 各批次启动放行状态
- **可立即启动（按上述建仓规范同步推进）：**
  - **`REL04` + `IM00`**（创建 `AOTUI-SuperAgent`，建立 Node 24 + `pnpm 10.15.1` 冻结锁基线、原生 `better-sqlite3` 多 Worker 探针与 D01 测试夹具，完成 `G0`）；
  - **`IM01`（`IM01-01`～`IM01-04`、`IM01-06`）**（新仓 `super-agent-host` 数据空间 `provision`、双锁、SQLite DDL、可信 Registry 与事务 A/B/I）；
  - **`IM00-07` 接口对齐 → `IM02`（平台仓，基于 `ec3f89b4` 之后分支）+ `IM01-05`**（对齐 `X01–X04/X06` 类型草案后并行开发）；
  - **`IM06-A/B/C` 纯领域服务层**（在 `IM00` 完成后可独立开发 Office SQLite 事务、ACL、DM 水位与 Task 取消状态机单测）。
- **须待前置 Gate 通过后启动：**
  - **`IM03`、`IM05`**：须待 `IM02` 通过 `REL05` 发布第二批平台 RC 且与 `IM01` 通过 `G1` 后启动；
  - **`IM04`（`P01`）**：须待 `IM02` 相关 Context/Driver 接口稳定后在平台仓合入并发布 RC，与 `IM03` 联验 `G3`；
  - **`IM06-D/E/F` 正式 Host/P01 接入与 `IM07`（三 Agent C0 总验 `G5`）**：须待 `G2`（`IM03`）与 `G3`（`IM04/05`）实测通过后执行；
  - **`IM08`（`C1`）与 `IM09`（`E1`）**：待 `IM04 / IM06` 稳定并由 Project Owner 确认排期后交付验收。

---

## 6. 最终回答：我们现在是否可以创建 `AOTUI-SuperAgent`，并从 `IM00`、`IM01` 开始实施？

**可以。**

当前架构已完整冻结，五个平台基础包的公开 Registry 产物与本地双构建审批产物 SHA-512 一致，无须重发首轮平台包，也无须等待 `npm` CLI 无凭证 packument 404 的外部排查结果。只需在执行建仓与初始化时同步落实 **`DEL-R3-01`**（平台仓导入并标记 `ec3f89b4` 提交）、**`DEL-R3-02`**（白名单净室迁移 `memory-app`，物理隔离 `benchmark/.env` 与 `.tmp/` 并补齐 `LICENSE`）和 **`DEL-R3-03`**（在 `AOTUI-SuperAgent` Workspace 根 `package.json` 锁定 Node 24 LTS、精确平台包版本与 `provider-utils` 补丁），即可创建 `AOTUI-SuperAgent`，并从 **`IM00`** 与 **`IM01`**（及平台侧 **`IM02`** 接口联审）开始实施。
