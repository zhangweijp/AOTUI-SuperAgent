# D03 · AOTUI 平台 RC 发布与独立产品仓库（R1）

2026-12-10 · Owner 已同意先发布五个平台包、再独立开发 AOTUI-SuperAgent。本文为 D02 R2 前置任务书，待实施计划审核与具体发布授权。未执行发布、建仓、凭证访问或测试。H01–H06、P01、A00–A06 不变。

## 1. 仓库责任与当前基线

| 仓库 | 唯一开发权威 |
| --- | --- |
| AgentOrientedTUI | Core/SDK/Runtime/Driver/Adapter、通用 P01 与执行接口；旧 host/、demo-apps 保留兼容消费者/示例。 |
| AOTUI-SuperAgent（拟建） | Super Agent Host、Office App/Service/Helper、产品 Memory、产品集成测试与实施文档。只消费公开平台包。 |

仓库拆分不等于微服务化。Host 仍是一个进程、共享 Kernel、唯一 Host 主库与生命周期锁；业务 App 独立拥有数据。初始 RC 不等于未来 H/P 能力已实现。IM02/04 通用增量在平台仓持续开发，通过新 RC 交付。

实查 HEAD 1532a5e7421689fc64537ec999cedc6fa07e9f31；本次文档修改前工作区 clean；Node v23.11.0、pnpm 10.15.1；最终支持 Node/ABI 待验证。

| Package | 当前源码版本 | 依赖要点 |
| --- | --- | --- |
| @aotui/core | 0.2.0-rc.1 | typebox 1.4.3 patched bundle |
| @aotui/sdk | 0.11.0-rc.1 | core 精确依赖 |
| @aotui/runtime | 9.0.0-rc.1 | core 精确依赖 |
| @aotui/agent-driver | 0.3.2 | AI SDK、provider-utils 4.0.65 patch |
| @aotui/agent-driver-adapter | 0.6.0-rc.1 | core 精确依赖，runtime/driver 精确 peer |

这是源码版本，不是 Registry 发布状态；现有版本、tags、scope 控制权与权限均未验证。

## 2. 发布任务 REL00–05

### REL00 · 基线与凭证隔离

- 仅从经过审核的干净源码提交、明确 lockfiles 生成候选；不覆盖 Owner 工作，不将无关修改混入发布。
- 项目根 .env 已检查：普通文件、0600、未跟踪且忽略。未读取 Token。构建、测试、pack、release-local、公开 Registry 预检均不加载它。发布前验证 Git/产物/日志没有凭证，秘密检测仅报告状态和文件定位，不打印命中值。发现泄露迹象立即停止并由 Owner 轮换。
- 真实发布单独授权后，仅受控发布进程加载必要 NPM_TOKEN，不将整份 .env source 到构建环境；不打印、复制、持久化 token，不放命令参数或新仓库，不绕过认证/2FA。目标 Registry 必须明确受信。

### REL01 · 版本矩阵与包元数据

1. 无凭证查询真实 Registry 五包 versions/dist-tags/integrity，区分不存在与网络/权限故障。不得覆盖已占版本；同版本复用须验证已发布产物与预期相同。
2. 选择未占用精确版本，优先 RC（各包不必同版本）；Driver 现有 0.3.2 不默认重发或改号。同步 dependencies、peerDependencies、override、lockfiles；发布依赖禁止 file/link/workspace/绝对路径。记录完整五包矩阵及 capability/未实现能力。
3. 核对 public exports、types、bin、files、repository/homepage/bugs、README、Apache-2.0 及第三方许可/notice、实际 Node engines。Adapter 当前 console target=node24，需实测运行范围；不得虚称支持。
4. Core 的 patched TypeBox bundle 必须真实随包交付；Driver provider-utils patch 必须提供可版本化的消费者配置与实测证明（或已验证上游修复），不可假设依赖包 pnpm 配置自动传递。新仓继承必要 patch 与兼容 lock，不强行全局统一不同 Provider 的不兼容依赖。Owner 审核确切版本/兼容边界。

### REL02 · 无凭证发布验证

执行 D02 已有 contracts、各包 build/test、Adapter integration 与旧 Host 回归；再复用现有 scripts/release-local.mjs：

~~~bash
# RELEASE_OUT 设为新的绝对目录；不要加载 .env
node scripts/release-local.mjs --out "$RELEASE_OUT"
~~~

真实双构建、比较 payload、五包 tarball、Core-only/SDK-only/完整 Host 独立 consumer 首装与冻结重装、依赖图/TypeBox/patch、真实生命周期必须通过。以实际 exit code 与 release-manifest.json 的全部 stage 为证。保留 SHA-256、payload inventory、lockfile、工具链、commit、测试命令、脱敏证据；检查 LICENSE/协议资产/Worker entrypoint/README/无秘密。只发布通过验证的同一 tarball，不在发布前隐式重新构建。dry-run 仅检查打包，不代表上传。任何失败定位并修复后重新验证。

### REL03 · 真实 Registry 发布（单独授权）

提交确切 package@version、tarball digest、REL02 结果、Registry 与 tag，取得 Owner 对公开发布的明确同意。验证 scope/最小权限与当时实际认证政策；使用必要短期 Token 或可信发布机制，不要求聊天提供密钥。不将 token 传入生命周期/构建/其他命令；只在受控发布入口为官方 Registry 使用环境变量占位的临时 npm 配置，结束清除。

顺序 Core → SDK/Runtime、独立 Driver → Adapter。用本批专用 prerelease tag 暂存，完整矩阵真实 Registry 安装验证后，经批准指向 next；不默认修改 latest。多包上传/tag 不是原子事务。逐包读回版本与 integrity，网络/提交 unknown 先查询原版本与摘要，不盲重发、覆盖版本、unpublish 或 deprecate；保留部分发布记录，未完成矩阵不可宣称可用。精确锁版本，移动 tag 不是兼容证明。

### REL04 · 新产品仓初始化（单独授权）

经 Owner 确认名称、远端归属与可见性后创建独立 sibling 仓。候选布局：

~~~text
AOTUI-SuperAgent/
  super-agent-host/
  apps/office-app/
  apps/memory-app/
  tests/integration/
  docs/
  patches/
  package.json
  pnpm-workspace.yaml
  pnpm-lock.yaml
~~~

产品 workspace 仅管理产品包；按 REL03 已验证的精确 Registry 版本安装。不使用兄弟仓源码相对路径、私有导入、symlink 或本地 file/link override 作为正式依赖。独立 clone/临时目录的安装、build/test、frozen-lock reinstall、真实 SDK/Runtime Probe、ABI 和公开依赖图均验证。

迁入 H/A/D、Decision Log、必要基线和 P01 固定引用，记录原 commit/哈希；P01 通用规范编辑权仍归平台，避免两份长期可编辑权威。当前 reviews/noise 不在工作区，须核实受信归档或可验证记录，完整继承原 D01 188 条追踪及专项（K、P01 Conditions、H06、OFF-R3.1-01）；不假称已核实缺失原稿。修复迁入文档链接。产品 Memory 已按 Owner 明确决定完整迁入：源目录中的源码、测试、文档、benchmark 脚本/数据、dist、.tmp 和 benchmark/.env 均完整保留在本地产品仓。benchmark/.env 保持 0600，.tmp 中的运行日志/SQLite/请求记录均为本地副本；根 .gitignore 在任意目录层级忽略真实 .env 与 .tmp，因此两者不会进入 Public Git。平台根 .env（含 NPM_TOKEN）未复制。node_modules 不迁移、由 workspace lock 重装；原 package.json/lock 作为 migration 历史 provenance 保存，活动 package 去掉 link: overrides 并消费发布的 SDK。产品仓根 LICENSE 与 migration/PROVENANCE.md 已补齐。Office 新建，不复制旧 Host。

### REL05 · 双仓持续迭代

IM01 产品 Host 存储和 IM02 平台接口可并行；IM02/04 及其他通用缺口先接口审核、平台回归、REL01–03 新 RC，产品独立 PR 升级精确版本/lockfile 后执行相应 X01–08、D01 联验。调试可短期使用本地候选 tarball，正式门必须 Registry 安装。不得 vendor 平台私有实现绕过缺口。回退旧矩阵先核对数据/schema 兼容与安全停机，不盲回滚 DB。冻结契约变更仍单独评审。

## 3. 退出条件

REL00–02 无凭证准备后提交真实证据；REL03/04 各自获明确授权才执行。D01 PBR01–08 与原 188 条并存；初始 RC/独立产品消费通过后进入产品 IM00/G0。当前没有验证 npm 权限或版本占用，不承诺任何发布/创建仓库成功。


## 5. 实际执行记录（2026-12-10）

### 平台发布 REL00–03

五个已批准版本均已发布并由公开 Registry 核验，Registry 下载的 tarball 与已审核本地 tarball SHA-512 / SHA-256 完全一致：

| Package | Version |
| --- | --- |
| @aotui/core | 0.2.0-rc.1 |
| @aotui/sdk | 0.11.0-rc.1 |
| @aotui/runtime | 9.0.0-rc.1 |
| @aotui/agent-driver | 0.3.2 |
| @aotui/agent-driver-adapter | 0.6.0-rc.1 |

五包均有 candidate-20261210。SDK 原 latest=0.2.0、Runtime 原 latest=2.0.0 保持不变；Core、Driver、Adapter 首次发布时 Registry 默认 latest 指向该首次版本。没有执行后续 latest 修改，next 尚未提升。npm CLI 11.21.3 无凭证 full packument 请求对 Core/Driver/Adapter 返回 404；pnpm 10.15.1 从 Registry 安装五个精确版本、frozen reinstall、依赖树、五包 ESM import 与 Provider Patch Strict TypeScript Consumer 均通过。产品统一使用 pnpm，不以此声明 npm CLI 全面兼容。

### 产品仓 REL04 与 Memory 迁移

- Public GitHub: https://github.com/zhangweijp/AOTUI-SuperAgent
- 本地路径：/Users/zhangwei/JSWorkSpace/learning_code/AOTUI-SuperAgent
- main 已克隆并初始化；本记录完成时尚未提交/推送初始内容。
- Node 24.24.0、pnpm 10.15.1；根 Workspace、Host consumer scaffold、Office 边界目录、根级 Provider Patch 与 CI 已配置。
- Memory App 完整本地迁移至 apps/memory-app：保留 88 MiB .tmp、benchmark/.env（0600）、benchmark、dist、src、test、docs 和配置；node_modules 不迁移。活动依赖切换到已发布 SDK，旧 link overrides 移除，原 package/lock 保存在 migration/。
- 根 .gitignore 忽略任意层级真实 .env、.env.* 和 .tmp/；本地文件存在且 git check-ignore 验证通过。平台仓根 .env / NPM_TOKEN 未迁移。
- Memory build PASS；Memory 单测 46/46 PASS；根 workspace frozen install PASS。根 pnpm check 脚本已改为显式调用 Memory build/test，避免空递归脚本假通过。
- PBR01–05 的 Registry、tarball、pnpm Consumer/patch 条件已有真实证据；PBR06 的 Public remote 和本地完整迁移已完成；PBR07 已通过 GitHub 首次 push 后的独立 clean clone：无 .env/.tmp，从公开 Registry 执行 frozen install、Memory build、46/46 tests 全部通过；GitHub Actions CI run 48487719966 conclusion=success。
- Host/Office 业务实现尚未开始；IM00 的全部工程 Harness、IM01/IM02 接口和 Host 真实 Probe Gate 尚未完成。

### 未解决事项

1. 平台发布元数据候选 commit ec3f89b463832812fc793668ca54a558ae79eb20 尚未合并/推送到 AgentOrientedTUI main；下一轮平台源码发布前必须按 R3 P1-01 归位。
2. 历史 reviews/noise 原始部分文件不在当前工作区；产品仓保留现有 R3 报告和 D01 原追踪，不伪造缺失原稿。
3. 本次本地 Memory build/test 不是 Host/C0/C1 的完整验收；不能标记 G0/G5 或 Memory C1 已交付。


GitHub clean-clone 复验提交：58bc3f2fd48aa74eb2477a338c78a19ab1391941；Actions run：48487719966（CI / success）。本地 Memory benchmark/.env 与 .tmp 均不在 Git commit，仍保留于本机。
