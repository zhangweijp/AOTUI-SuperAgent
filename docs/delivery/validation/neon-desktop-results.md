# Neon 桌面端验收结果（AOTUI Super Agent · Human Console）

- **验收日期**：2026-12-11
- **执行人**：`@AOTUISuperAgent_Neon`
- **验收计划**：[desktop-acceptance-handoff.md](desktop-acceptance-handoff.md)

---

后续签名包 c0b2f8d0 的真实回执及窗口复核已归档。[负责人的联合结论](desktop-acceptance-decision.md) · [第 3 代窗口回执](neon-acceptance-2026-12-11/real-three-agent-window/formal-receipt.json)

## 一、候选 A 和 B 的执行摘要

### 1. 通过了什么
- **首启、建司与离线/真实免费模型对话（含退出重开持久化）**：
  - 离线首启（空用户目录 → 弹窗保存合成模型配置 → 建司并见到 3 名员工 → 发 Chief 消息 → macOS 原生退出 → 重开）：**PASS**（`firstEpoch=1 → secondEpoch=2`，原消息 ID `b4c0b9a3-174e-4a90-94d5-7f8f63265e6c` 一致）。
  - 真实免费模型冒烟（`nvidia/nemotron-3-ultra-550b-a55b:free`，OpenRouter 官方入口，私有凭据文件仅经本地回环写入 Host）：**PASS**（`11.34s` 在原私聊收到 Chief 匹配回复，`http200=2`，`acceptedChiefRequests=2`，`exactChiefHandoffs=1`，`successfulChiefMessageTools=1`，退出重开后 `firstEpoch=1 → secondEpoch=2`，原目标与回复 ID 及数量逐项一致）。
- **原生窗口正式交付卡与同一根任务证据抽屉**：
  - 在受控三员工流程产出的真实 Office 交付中，原生窗口主界面唯一呈现 1 条正式交付消息，点击「查看证据链」精确打开对应 `data-task-id` 根任务抽屉，核对任务 ID、终态版本（`terminalRevision=3`）与唯一回执一致：**PASS**（前后两份签名包均通过）。
- **六个工作区、多公司切换隔离与后台断连 Fail-Closed 恢复**：
  - 在签名包中创建两家独立公司（`星河验证公司 Alpha` 与 `海王对照公司 Beta`），实查概览、Chief、任务、消息审计、团队、运行治理全部呈现真实后台数据；切换公司后前一家公司消息零残留；模拟 `127.0.0.1` 断连后界面诚实显示不可用横幅并保留重试入口，恢复连接点击重试后立即读回实时数据：**PASS**。
- **Apple macOS 26 液态玻璃 × Vercel Geist 可读性、对比度与随包字体授权**：
  - 修复候选 08 的暗色人类消息低对比度（由 `2.14:1` 提升至 **暗色 `15.40:1`** / **浅色 `18.07:1`**）与暗色侧栏在亮色壁纸下对比度（**`8.42:1` 次级 / `~13.5:1` 主文本**）；全界面占位符、时间戳、侧栏 `⌘1–⌘6` 快捷键列均通过 WCAG AA `≥ 4.5:1` 像素实测；修复首页右下角 Chief 悬浮球与临期提醒碰撞（留出 `+36.0pt` 净空）及运行时切换明暗主题时 `NSGlassEffectView` 重复挂载问题。
  - `impeccable detect --json` 0 告警；独立 Finish Reviewer 终审判定 **`ship`**。
  - 已核验 `.app` 内打包 4 个自托管 Geist / Geist Mono `.woff2` 文件，以及 `Contents/Resources/licenses/geist/{OFL.txt,PROVENANCE.md}`（SIL OFL 1.1）。
  - 已补齐 HTTP `429`（模型服务限流）与 `502`/`503`（模型服务暂不可用）与 `401`/`403` 凭证错误的细分展示及单测，前端 `25/25`、验收脚本 `31/31`、Host `69/69`、Office/Memory 全量通过。

### 2. 还卡在哪里
- **桌面端 / Human Console 自身**：无已知阻塞项。
- **整机 C0 关联缺口**：真实免费模型三员工端到端正式交付（关联对照项）尚未产出原私聊正式成果，当前停在主管三次模型响应因工具调用解析差异被 Driver 拒收（详见 [sol-office-results.md](sol-office-results.md)）。因此桌面端“对照真实三员工正式交付”这一联调项处于等待上游复通状态（受控三员工正式交付的原生窗口链路已实测通过）。

### 3. 是否建议交付该候选
- **桌面端模块（Human Console）**：**建议通过**，可作为后续复验与正式交付的桌面基线。
- **整机 C0 正式交付**：**建议暂缓签发**，待三员工真实模型工具调用拒收原因定位修复并跑通原私聊正式交付后，再用同一基线补验真实三员工成果的原生窗口对照。

---

## 二、候选包身份与可复核指纹

本次验收按「Node `v24.24.0` + pnpm `10.15.1`」构建了递进修复的签名候选（后端 Office `dist/app/views.js` 字节完全一致，均与 Sol 指纹匹配）：

| 项目 | 候选 A（全仓 check + 真实免费模型冒烟 + 首次正式窗口验收） | 候选 B（补充单次挂载 `NSGlassEffectView` 防重复叠层修补） |
| --- | --- | --- |
| **应用绝对路径 (`C0_APP`)** | `/Users/zhangwei/JSWorkSpace/learning_code/AOTUI-SuperAgent/release/mac-arm64-2026-12-10T18-23-31-901Z/AOTUI Super Agent.app` | `/Users/zhangwei/JSWorkSpace/learning_code/AOTUI-SuperAgent/release/mac-arm64-2026-12-10T18-55-55-372Z/AOTUI Super Agent.app` |
| **版本 / Bundle ID** | `0.1.0` / `dev.aotui.superagent` (arm64) | `0.1.0` / `dev.aotui.superagent` (arm64) |
| **签名核验 (`codesign --verify --deep --strict`)** | PASS (`adhoc`) | PASS (`adhoc`) |
| **CDHash** | `bab64b3f6edc1c5a2caf90119500a3202967008c` | `05c282c7ae3c09644fd59ac2404c9686dedcc35a` |
| **基准 Git Commit** | `2214c681f57bcebcfeb106d9d985c68ba462cc15` (+ 工作树改动) | `2214c681f57bcebcfeb106d9d985c68ba462cc15` (+ `window-glass.ts` 单次挂载修补) |
| **`pnpm-lock.yaml` SHA-256** | `a955f5db2c0da4dff27b6727c29d452d6fac79be00c067815239943fe585429c` | `a955f5db2c0da4dff27b6727c29d452d6fac79be00c067815239943fe585429c` |
| **包内 Office `dist/app/views.js` SHA-256** | `faf72a5678d8dcf752ab430bbf32c8d124cf0bfcb47d4c3b4d3850f2da01d4f7` | `faf72a5678d8dcf752ab430bbf32c8d124cf0bfcb47d4c3b4d3850f2da01d4f7` |
| **包内 Geist 字体与授权** | 4 个 `.woff2` + `licenses/geist/{OFL.txt,PROVENANCE.md}` | 4 个 `.woff2` + `licenses/geist/{OFL.txt,PROVENANCE.md}` |

> 注：构建期间发现并当场修复了两处桌面问题：（1）侧栏新增 `⌘1–⌘6` 文本曾导致 `desktop-ui.mjs` 的 `page.click('Chief')` 无法匹配纯文本，已改为 CSS `::after` + `aria-label={item.label}`；（2）`nativeTheme.on('updated')` 在运行时切换明暗外观时会重复调用 `liquidGlass.addView`，已在候选 B 通过 `WeakSet<BrowserWindow>` 约束单窗体仅挂载一次并补充单测。

---

## 三、执行命令与分项结果

| 场景 / 检查项 | 受测候选 | 状态 | 实测结论与关键指标 |
| --- | --- | --- | --- |
| `codesign --verify --deep --strict "$C0_APP"` | A / B | **PASS** | 签名完整、无外部软链逃逸，包内 `licenses/geist/{OFL.txt,PROVENANCE.md}` 与 4 份 `geist-*.woff2` 均已就位 |
| `AOTUI_DESKTOP_TEST_APP="$C0_APP" pnpm run check` | A | **PASS** | 全仓构建 + Host 平台类型检查 + 前端物理隔离守卫 + `probe-driver` + `scripts/acceptance/*.test.mjs` **31/31** + `super-agent-host` **69/69** + `human-console` **24/24** + Office/Memory 全通过 |
| `pnpm --filter @aotui/human-console run check` & `AOTUI_DESKTOP_TEST_APP="$C0_APP" node --test scripts/acceptance/desktop-ui.test.mjs` | B | **PASS** | `human-console` **25/25**（新增 `NSGlassEffectView` 单次挂载回归测试）+ `desktop-ui.test.mjs` **5/5** 通过 |
| 离线首启建司与原生退出重开 (`desktop-ui.mjs --out .../native-onboarding`) | A | **PASS** | `employees=3`，`firstEpoch=1 → secondEpoch=2`，`persistedChiefMessage=true`，`originalMessageId=b4c0b9a3-174e-4a90-94d5-7f8f63265e6c` |
| 真实免费模型冒烟 (`desktop-ui.mjs --free-smoke --model nvidia/nemotron-3-ultra-550b-a55b:free`) | A | **PASS** | `replyElapsedMs=11339`，`http200=2`，`acceptedChiefRequests=2`，`exactChiefHandoffs=1`，`successfulChiefMessageTools=1`，`idleBeforeQuit=true`，退出重开 `firstEpoch=1 → secondEpoch=2`，`originalMessageId=620a1165-d33a-4ae6-ae32-5e3d4bdb10ea`，`replyMessageId=1b2ca8d5-156a-4124-963c-3aa5b73322d5` |
| 受控三员工正式交付卡 → 打开同一根任务 (`normal-review-journey.test.mjs`) | A & B | **PASS** | 候选 A：`rootTaskId=18edc7f6-66d3-4d01-a5bb-608800435d20`，`terminalRevision=3`，`visibleFormalMessages=1`，`openedDeliveredTask=true`；候选 B：`rootTaskId=2650ade0-e49e-4610-a4e5-238f2fca3cea`，`terminalRevision=3`，`receiptId=3b3b19f6-f18d-4872-a498-5281908b1dec`，`openedDeliveredTask=true` |
| 六个工作区 + 跨公司切换隔离 + 后台断连 Fail-Closed 恢复 | A & B | **PASS** | 两家真实公司（Alpha/Beta）6 工作区全部读到实时数据；切司后 Alpha 标记零残留；拦截 `127.0.0.1/api/v1` 后诚实展示不可用横幅，解除拦截点击重试后恢复实时数据 |
| 液态玻璃与明暗可读性 + 对比度像素复测 | A & B | **PASS** | 独立 Finish Reviewer 终审 `ship`、`impeccable detect --json` `[]`（0 告警）；全部关键元素均通过 WCAG AA `≥ 4.5:1`（见下表） |
| 真实三员工正式交付的原生窗口对照（签名包 `c0b2f8d0` + `nvidia/nemotron-3-ultra-550b-a55b:free`） | `c0b2f8d0` | **PASS（窗口核对通过）** | 已核对 Sol 交付的真实三员工回执 `4deff25c-bf1e-468b-a172-5e64a550f522`（`hostEpoch=3`、`originalMessageId=67fa70f3-6687-4b75-a9c5-5dad768976c9`、`deliveryMessageId=808005d3-429e-4494-8e25-7a0bdabb9fd1`、`rootTaskId=eb281d4b-ab06-45d8-abbc-953fe1c9cb79`、`terminalRevision=3`、`visibleFormalMessages=1`、`openedDeliveredTask=true`）；该真实回执继续归属于 `c0b2f8d0` |
| 宽表修复离线原生窗口显示复核（签名包 `da77d07f`，样本为已归档八票正式稿 `SHA-256: 6af5352c...`） | `da77d07f` | **PASS（离线显示复核）** | 签名 `codesign --verify --deep --strict` 通过（`CDHash=da77d07fc168084328a18e03a4a646170bb8be71`）。在最窄原生窗口 `1040×760`（二栏）和最窄三栏 `1280×775`（显示右侧关联栏）下，消息滚动区与消息气泡均未被撑宽（`scrollArea.scrollWidth === clientWidth`，气泡严格保持 `82%` 列宽）；10 列发票核查表（`tableWidth=851px`）在容器内独立横向滚动到底（`1040`：`558px`，`scrollLeft 0→293`；`1280`：`518px`，`scrollLeft 0→333`），最右列 `数量核对` 及 `超收3件（发票33 vs PO/GR 30）` 完整可见，全部 **90/90** 单元格零折行（`INV01–INV08`、`86,400`、`+9,000`、`FR02 680` 等均保持单行），正文内其余 5 张宽表（含 SOP 引用块内 4 张）同样被约束在气泡内独立滚动 |
| 新签名包实时双人委托原生窗口核对（`da77d07f` 经 `AOTUI_HUMAN_API_DESCRIPTOR` 直连 Sol 在线测试 Host） | `da77d07f` | **PASS（在线直连窗口核对）** | 在 `handoff` 在线测试到期前，使用 `release/mac-arm64-2026-12-10T21-02-46-570Z/AOTUI Super Agent.app` 直连同一运行中 Host（`hostEpoch=1`，`tenantId=50746204-bca3-486d-adbc-516c0c4f0270`，不另起后台），确认原私聊消息 `b2a94c22-733f-40b6-a8e5-ca78ddcec6a5` 与唯一正式交付卡 `9a3d4228-0bc0-43d5-8791-267e801d9123` 同会话可见（回执 `de7e458c-3bcc-4847-9009-a29da0561542`、`visibleFormalMessages=1`），点击 `查看证据链` 打开同一根任务抽屉 `57b2a36b-071d-47d1-a6da-2c07a71ca32a`（`核查8张高额采购发票并输出复核SOP`，`已验收 · 已交付 · rev 3 · req v1`），气泡与抽屉内宽表均正常横向滚动且零折行 |
| 治理页 429/502/503 重试耗尽恢复入口 + 签名 Mac 窗口全链路恢复实测（签名包 `8832dfc9`） | `8832dfc9` | **PASS（桌面恢复实测）** | 签名包 `release/mac-arm64-2026-12-10T22-28-45-189Z/AOTUI Super Agent.app`（`CDHash=8832dfc99e68fad1362f56d97d1a8772f38e8402`，`codesign --verify --deep --strict` PASS，Office `projections.js` 与 `e4485785` 逐字节一致 `5f7da794...`）。本地受控服务在 Chief 验收后返回 3 次 HTTP 429：**自动退避对照**（`Epoch #1`，`provider_retrying`、`PROVIDER_HTTP_429`、`nextRetryAt` 非空）及**正常员工对照**（Executor/Router）均不显示「恢复运行」；429 耗尽且原生退出重开（`Epoch #2`，`paused=false`、`nextRetryAt=null`、`PROVIDER_HTTP_429_RETRIES_EXHAUSTED`）后治理页直接展示「恢复运行」（`rev 1`）。从签名窗口点击「恢复运行」后，`controlRevision` 推进 `1→2`、阻塞清除，原 Chief 复用原审核结果一次完成交付：原任务 `829a4839-e049-43ff-a6a2-41676a9b57d2` 仍仅 **1 笔**审核（`Epoch #1` `office-TaskDetail-review_work`）、原私聊仅 **1 张**正式交付卡 `06e175f0-1679-4d20-9318-42033073d15f`（回执 `17e6ae0a-c3b3-4b18-bfc5-cdf8a6959527`，`terminalRevision=3`），点「查看证据链」打开同一根任务抽屉；同包回归 `human-console` 26/26、`office-post-review-recovery.test.mjs` 1/1、`desktop-ui.test.mjs` 5/5 全绿 |

---

## 四、亮暗界面对比度与版面实测（修复前后对照）

| 测量项 | 旧版候选 08 | 本轮实测（深色） | 本轮实测（浅色） | WCAG AA (`≥ 4.5:1`) |
| --- | --- | --- | --- | --- |
| 人类长消息气泡文字 / 底色 | `2.14:1`（白字叠 `#38bdf8`） | **15.40:1** (`#FAFAFA` / `rgb(33,33,35)`) | **18.07:1** (`#FAFAFA` / `#111113`) | PASS |
| 悬浮玻璃侧栏主导航 / 次级文字 | 亮壁纸下偏灰发雾 | **~13.5:1** / **8.42:1** | **~15.2:1** / **6.98:1** | PASS |
| 侧栏 `⌘1–⌘6` 快捷键列 | 未渲染且顺序不匹配 | **8.27:1**（与 `tabOrder` 1:1 对齐） | **6.68:1**（与 `tabOrder` 1:1 对齐） | PASS |
| 输入框占位符 / 搜索框占位符 | `3.69:1` / `3.74:1` | **5.94:1** / **6.66:1** | **5.94:1** | PASS |
| 概览时间戳与卡片次级元数据 | `3.90:1–4.11:1` | **6.37:1–6.62:1** | **5.37:1+** | PASS |
| 概览首屏底边与 Chief 悬浮球间距 | 重叠遮挡 `临期提醒` | **`+36.0pt` 净空**（零重叠、零裁切） | **`+36.0pt` 净空**（零重叠、零裁切） | PASS |

---

## 五、可复核证据链接

- **真实签名包验收产物**：
  - 离线首启结果 JSON：[neon-acceptance-2026-12-11/native-onboarding/desktop-result.json](neon-acceptance-2026-12-11/native-onboarding/desktop-result.json)
  - 真实免费模型冒烟结果 JSON：[neon-acceptance-2026-12-11/native-smoke/desktop-result.json](neon-acceptance-2026-12-11/native-smoke/desktop-result.json)
  - 原生窗口受控正式交付卡（候选 B）：[neon-acceptance-2026-12-11/formal-window-v2/formal-delivery.png](neon-acceptance-2026-12-11/formal-window-v2/formal-delivery.png)
  - 原生窗口从正式交付卡打开的同一根任务抽屉（候选 B）：[neon-acceptance-2026-12-11/formal-window-v2/formal-task.png](neon-acceptance-2026-12-11/formal-window-v2/formal-task.png)
  - 六工作区 / 多租户隔离 / 断连恢复结果 JSON 与断连截图：[neon-acceptance-2026-12-11/six-workspaces-v2/six-workspaces-result.json](neon-acceptance-2026-12-11/six-workspaces-v2/six-workspaces-result.json) · [ws-fail-closed.png](neon-acceptance-2026-12-11/six-workspaces-v2/ws-fail-closed.png)
- **macOS 原生 `screencapture` 亮暗同内容视觉证据**：
  - 概览（暗 / 亮）：[overview-dark.png](human-console-ui/overview-dark.png) · [overview-light.png](human-console-ui/overview-light.png)
  - Chief 对话与正式交付（暗 / 亮）：[chief-dark.png](human-console-ui/chief-dark.png) · [chief-light.png](human-console-ui/chief-light.png)
  - 任务树与液态玻璃证据抽屉（暗 / 亮）：[tasks-drawer-dark.png](human-console-ui/tasks-drawer-dark.png) · [tasks-drawer-light.png](human-console-ui/tasks-drawer-light.png)
  - 消息审计 / 运行治理 / 首启弹窗：[conversations-dark.png](human-console-ui/conversations-dark.png) · [governance-dark.png](human-console-ui/governance-dark.png) · [first-launch-dark.png](human-console-ui/first-launch-dark.png) · [first-launch-light.png](human-console-ui/first-launch-light.png)
- **真实三员工正式交付原生窗口核对证据（`c0b2f8d0`，真实回执归属本包）**：
  - 真实正式交付卡截图：[real-three-agent-window/formal-delivery.png](neon-acceptance-2026-12-11/real-three-agent-window/formal-delivery.png)
  - 真实同一根任务证据抽屉截图：[real-three-agent-window/formal-task.png](neon-acceptance-2026-12-11/real-three-agent-window/formal-task.png)
  - 真实回执核对 JSON：[real-three-agent-window/formal-receipt.json](neon-acceptance-2026-12-11/real-three-agent-window/formal-receipt.json)
- **新签名包宽表离线显示复核证据（`da77d07f`，仅离线显示样本）**：
  - 最窄原生窗口 `1040×760` 左端 / 滚至最右列实拍：[narrow-1040-left.png](neon-acceptance-2026-12-11/wide-table-da77d07f/narrow-1040-left.png) · [narrow-1040-right.png](neon-acceptance-2026-12-11/wide-table-da77d07f/narrow-1040-right.png)
  - 最窄三栏 `1280×775` 左端 / 滚至最右列实拍：[narrow-3pane-1280-left.png](neon-acceptance-2026-12-11/wide-table-da77d07f/narrow-3pane-1280-left.png) · [narrow-3pane-1280-right.png](neon-acceptance-2026-12-11/wide-table-da77d07f/narrow-3pane-1280-right.png)
  - 逐单元格与容器实测 JSON：[measurements.json](neon-acceptance-2026-12-11/wide-table-da77d07f/measurements.json)
- **新签名包实时双人委托在线直连窗口核对证据（`da77d07f`，`hostEpoch=1`）**：
  - 在线原私聊与正式交付卡实拍：[live-formal-delivery.png](neon-acceptance-2026-12-11/live-handoff-da77d07f/live-formal-delivery.png)
  - 从交付卡点开同一根任务抽屉实拍：[live-formal-task.png](neon-acceptance-2026-12-11/live-handoff-da77d07f/live-formal-task.png)
  - 在线直连核对 JSON：[live-window-result.json](neon-acceptance-2026-12-11/live-handoff-da77d07f/live-window-result.json)
- **治理页 429 重试耗尽恢复实测证据（`8832dfc9`，`Epoch #1 → #2`）**：
  - 自动退避中与正常员工对照：[01-governance-retrying-backoff.png](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/01-governance-retrying-backoff.png)
  - 重启后 429 耗尽待恢复（`paused=false` 显示「恢复运行」）：[02-governance-429-exhausted-before-resume.png](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/02-governance-429-exhausted-before-resume.png)
  - 窗口点击恢复后（`rev 2` 阻塞清除）：[03-governance-after-resume.png](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/03-governance-after-resume.png)
  - 唯一正式交付卡与同一根任务抽屉（仅 1 笔审核）：[04-chief-formal-delivery.png](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/04-chief-formal-delivery.png) · [05-root-task-drawer.png](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/05-root-task-drawer.png)
  - 完整时间线、DOM 对照与停机账本 JSON：[recovery-window-evidence.json](neon-acceptance-2026-12-11/desktop-429-recovery-8832dfc9/recovery-window-evidence.json)
  - **可复现驱动脚本与通过条件**：
    - 仓内标准可执行入口（相对导入仓内依赖，每次运行自动在 `--out-root` / 系统临时目录下创建并打印全新输出目录，绝不覆盖历史归档；`SHA-256: 1ce98a9f39ff4455b9e38cb657d4d01e439358cba189fa86fca6ac1446135bfa`）：[scripts/acceptance/desktop-429-recovery.mjs](../../../scripts/acceptance/desktop-429-recovery.mjs)
    - 首次归档采集脚本指纹留痕：`SHA-256: de32cbab485f07a49e75119fed06fc6d83fa2c3023885deccf497a2a804a4212`（产出上述 6 份原始证据文件，复跑后逐项核验原 6 份文件 SHA-256 完全未变：`01` `935f1f61...`、`02` `d6eaa0d7...`、`03` `97249f27...`、`04` `cb5aaca2...`、`05` `b5446f0a...`、`recovery-window-evidence.json` `121c0840...`）。
    - 新入口同包复跑验证（`8832dfc9`）：自动新建输出目录 `aotui-desktop-429-evidence-N516q5`，新公司 `tenantId=89a88816-53ec-4951-9686-5c77f322559a` 产生独立根任务 `e19cd682-153f-42b3-9874-e70d2fa86d8b`、原消息 `d2787101-5312-4141-9c01-9d010c4b2f58`、唯一正式交付消息 `e5f9f555-772c-4327-a014-41ffee065759` 与回执 `1fb6945f-fd7f-4631-a68e-0d61fb076e62`（`terminalRevision=3`，`reviewCount=1`）。
    - 入口命令：
      ```bash
      eval "$(fnm env)" && fnm use 24.24.0
      node scripts/acceptance/desktop-429-recovery.mjs \
        --app "release/mac-arm64-2026-12-10T22-28-45-189Z/AOTUI Super Agent.app"
      ```
    - 通过条件（脚本以退出码 `0` 结束并产出 `recovery-window-evidence.json` + 5 张原生实拍）：
      1. **自动退避对照（`Epoch #1`）**：Chief 收到首个受控 HTTP 429 后进入 `blockingReason='provider_retrying'`、`blockingDetail='PROVIDER_HTTP_429'`、`nextRetryAt !== null`，治理页展示「自动重试中」且 Chief 行**不渲染**「恢复运行」按钮；正常员工（Executor / Router）对照行同样不渲染「恢复运行」。
      2. **耗尽与重启持久化（`Epoch #1 → #2`）**：连续 3 次 429 耗尽后原生退出重开同一公司（`hostEpoch=2`），在本地受控模型服务恢复后保持 **0 次**未授权自动请求；Chief 保持 `paused=false`、`controlRevision=1`、`blockingReason='provider_auth_or_config_error'`、`blockingDetail='PROVIDER_HTTP_429_RETRIES_EXHAUSTED'`、`nextRetryAt=null`。
      3. **治理页按钮可见性**：重启后 Chief 行渲染恰好 **1 个**可用「恢复运行」按钮（仍保留「暂停准入」），Executor / Router 正常对照行无「恢复运行」按钮。
      4. **真实窗口点击恢复与控制版本推进**：在签名窗口内点击 Chief 行的「恢复运行」后，`controlRevision` 由 `1 → 2`、`blockingReason='none'`、`blockingDetail=null`、「恢复运行」按钮消失；原 Chief 收到的恢复模型请求包含原已提交的 `review_work` 工具结果（且详情页不再提供 `review_work`）。
      5. **唯一审核、唯一正式交付卡与同一根任务抽屉**：原私聊仅存在 **1 张**正式交付卡（`visibleFormalCards=1`），点击「查看证据链」打开同一 `data-task-id` 根任务抽屉（`已交付`、`rev 3`）；API `reviewsAndChanges.length === 1`。
      6. **停机 SQLite 账本核对**：原生退出后只读校验 `host.sqlite` 与 `office.sqlite`，确认 `office-TaskDetail-review_work` 恰有 **1 条**（`hostEpoch=1`）、`office-Conversation-send_message` 恰有 **1 条**（`hostEpoch=2`）、`human_deliveries` 恰有 **1 条**且 `receiptId`/`deliveryMessageId`/`terminalRevision=3` 与窗口完全一致。
- **规范化设计与架构文档（`docs/delivery/`）**：
  - [Human Console Design System](../human-console-design.md) · [Product Truth](../human-console-product.md) · [Frontend Architecture](../human-console-frontend-architecture.md) · [apps/human-console/README.md](../../../apps/human-console/README.md)
