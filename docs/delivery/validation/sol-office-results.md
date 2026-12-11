# Office 与三员工验收

2026-12-11。本报告记录签名包 1f5cfe18 的实验。[后续同包对照及联合结论](desktop-acceptance-decision.md)

建议暂缓签署 C0 正式验收。Office 与 Host 的 51 项本机受控检查通过。三员工真实发票实跑到主管审核通过员工稿，随后三次模型响应校验失败，独立部门稿、Chief 审核及原私聊正式回执仍待验证。同签名包、同模型的单人对照已在原私聊写入报告，缺少两条差异逐项对应的采购单号和收货单号。

## 候选包

三员工和单人对照使用 Neon 交接的 `release/mac-arm64-2026-12-10T18-18-27-256Z/AOTUI Super Agent.app`。版本为 `0.1.0`，CDHash 为 `1f5cfe181609f674ed08ad9aa028b192dd7c98fc`。Mac arm64 上通过 `codesign --verify --deep --strict`，包内 Node 为 24.24.0。

基线为 `2214c681f57bcebcfeb106d9d985c68ba462cc15` 加工作树改动。锁文件 SHA-256 为 `a955f5db2c0da4dff27b6727c29d452d6fac79be00c067815239943fe585429c`，包内 Office `dist/app/views.js` SHA-256 为 `faf72a5678d8dcf752ab430bbf32c8d124cf0bfcb47d4c3b4d3850f2da01d4f7`，与受控回归的隔离源码副本构建一致。[验收计划](desktop-acceptance-handoff.md)

Neon 随后修正了侧栏按钮的自动化定位。新签名包的 CDHash 为 `bab64b3f6edc1c5a2caf90119500a3202967008c`。两包 `Contents/Resources/backend` 的 5,197 个文件和符号链接逐项一致。已启动的业务验收继续使用原包。

## Office 与受控流程

Node 24.24.0、pnpm 10.15.1 的隔离源码副本按冻结锁文件安装。Office 15 项通过。Host 与验收脚本 36 项通过，另有 1 项原生窗口用例交桌面验收。受控流程使用本机模型传输，Office、Host、Runtime Worker 与 SQLite 为实际实现。

| 检查 | 结果 |
| --- | --- |
| 首屏导航与责任 | 同一父任务的 `Parent · …` 标签和 typed Ref 位置保留。主管在已验收子页首屏从此链接打开父任务，再独立提交。待父任务提交或修订时只有当前父任务执行人看到提示。子任务执行人、同部门同事、Chief 审核人和父任务待审或验收后均只看到链接。子任务接受前后原待转发通知不变。 |
| 正式发送的幂等性 | 下一轮已读位置推进后同键同内容返回原消息与原回执。并发重试只有一次写入，旧数据库重开仍复用原记录。改正文、跨会话和安装撤权由服务校验。原私聊与首屏角色、版本、截止日期、下一步以及长 Markdown 由实际 Worker 回归读取。 |
| 正常路径与冷唤醒 | 主管退回员工 v1 后验收 v2，提交独立部门稿。旧 Chief Worker 已确认释放。原部门提交通知由新 Worker 的实际模型请求接收，Chief 审核同一根任务。原私聊保留一条正式消息与一张回执，重试和重开后仍各一份。 |
| 释放、失租与重启 | 两个独立的冷后继均等待原退出证据与确认。另以真实 Worker 保持 W40 活着，用 W41 健康发布承接原 E41，在服务重启时仍核对原 Worker、新登记和同一通知。 |
| 取消 | 无子任务时，已释放的 Chief 因根清理报告醒来一次。Router 撤权后的根报告和子确认由两个授权主体分别完成，子责任先结清，非本任务和受限 App 保持拒绝。 |

冷唤醒原测试由三个实际 Worker 和本机受控模型执行。证据中的 `outboxRequestId` 与 `acceptedModelRequestId` 对应同一部门提交，关联原角色、授权、旧实例和新实例。[原始诊断](sol-office-evidence/controlled.json) · [正常旅途](../../../super-agent-host/test/normal-review-journey.test.mjs#L228) · [释放与重启](../../../super-agent-host/test/office-release-recovery.test.mjs) · [取消分支](../../../super-agent-host/test/cancellation-branches.test.mjs)

[父任务回归](../../../apps/office-app/test/runtime.test.ts#L540) · [跨轮送达](../../../apps/office-app/test/runtime.test.ts#L203) · [并发与旧回执](../../../apps/office-app/test/service.test.ts#L101)

## 三员工真实发票

从空数据目录用 `nvidia/nemotron-3-ultra-550b-a55b:free` 运行 F02。验收给 Chief 原始八票任务，开启真实冷休眠后的 Host 重启验证和正式送达后的窗口验证。Office 恢复了同一笔原委托，Host 从第 1 代转到第 2 代，两次自动冷激活均有资源释放记录。[运行记录](sol-office-evidence/three-agent.json)

| 步骤 | 结果 |
| --- | --- |
| 原始委托与派单 | Chief、主管、员工的首次交接都关联到覆盖原通知的模型请求。根任务 `1bd3c2bd-cce4-422b-8bd9-1209bffbc274` 指向原私聊消息 `f56416c6-673b-4513-a73b-907fcb54e781`。员工子任务 `57cb6b35-68a7-49d0-9033-09eaef10d0fd` 挂在该根任务下。 |
| 员工稿及主管审核 | 员工打开该子任务。17,335 字节稿件因超过 16,384 字节上限被拒，之后实际提交 16,033 字节的 v1 `eb2991b9-d5fb-4768-be43-b728da2b3318`。主管读取覆盖该提交的原通知并接受 v1，子任务第 3 版。退回和重提在本轮仍缺实际证据。 |
| 部门稿、Chief 和原私聊 | 主管打开任务后，Driver 在核对三次 HTTP 200 响应时返回 `normalized_calls_mismatch`，达到重试上限。根任务仍指派给主管，处于提交之前。Chief 的审核、原私聊正式回执及窗口验证仍待完成。 |

产品观察 17 分 15 秒。33 次发送授权中 32 次得到 HTTP 200，29 个响应进入业务处理，三次响应校验拒绝，另一次传输状态不确定。32 个 HTTP 响应都有 Provider 的用量字段，共 315,571 输入及 45,493 输出 token。Host 正常关闭并释放资源。[测量与原通知](sol-office-evidence/three-agent.json) · [字节数与原调用](sol-office-evidence/three-agent-in-flight.json) · [Office 实际提交和审核](sol-office-evidence/three-agent-states.jsonl)

Driver 在 SDK 返回意外工具结果或两份有序调用列表不一致时都报 `normalized_calls_mismatch`。本轮账本定位到响应收取后的校验阶段，未记录命中的分支。复验需先记录分支，列表不一致时记录首个差异的位置和字段类别。[Driver 与 Host 两侧的事件映射](../../../super-agent-host/src/agent/managed-driver.mjs#L20)

已在源码注明提交正文的 UTF-8 字节上限，超过上限时回传具体最大值。真实 Worker 回归先重现原版泛化报错，再验证缩短正文、用同一操作键成功提交。源码版 Office 15 项和 Host 正常检阅与冷唤醒回归通过。该修补待进入签名候选。[提交 Schema](../../../apps/office-app/src/app/schemas.ts#L38) · [字节验证](../../../apps/office-app/src/service/database.ts#L21) · [恢复回归](../../../apps/office-app/test/runtime.test.ts#L355)

## 同模型单人对照

验收程序在写入同一份八票材料前暂停主管和员工。两人随后各有零次模型请求和工具执行。Chief 独立处理并在原私聊写入一份回复，消息 ID 为 `02924442-4db8-47b6-bc87-6865b3a40e64`。业务写入耗时 3 分 42 秒，观察持续 4 分 22 秒。[单人运行记录](sol-office-evidence/single-chief.json) · [原始回复](sol-office-evidence/chief-reply.md)

回复逐张覆盖八票，标出六张一致及 INV04 的 9,000 元与 INV07 的 5,200 元，货款差异合计 14,200 元，并给出可复用 SOP。两条差异均缺本行对应的 PO 和 GR 单号。末尾列出 PO01–PO08、GR01–GR08 的范围，仍少逐笔映射，质量验收为 `FAIL`。[原始回复](sol-office-evidence/chief-reply.md)

自动评分的运费项为 `FAIL`。人工核对原始回复发现，表中及汇总都独立列出 INV02 的 680 元运费并引用 FR02。评分器未识别「仅 INV02 列运费」的写法。七项内容标准中，自动判定五项通过，按原文复核后六项满足，逐笔 PO/GR 证据仍缺。[评分器](../../../scripts/acceptance/grade-office.mjs#L70) · [原始回复](sol-office-evidence/chief-reply.md)

| 测量 | 三员工 | 单人 Chief |
| --- | --- | --- |
| 写回原私聊 | 待完成 | 一条个人回复，3 分 42 秒写入 |
| 观察时长 | 17 分 15 秒 | 4 分 22 秒 |
| 已确认 HTTP 200 | 32 | 5，其中 4 次发生在业务写入前 |
| 已报告输入／输出 token | 315,571／45,493 | 57,065／11,180 |
| 用量覆盖 | 32／32 个 HTTP 响应 | 5／5 个 HTTP 响应 |
| 人工介入 | 运行中无人工修改任务或补发通知，重试耗尽后自动停下 | 发单前由脚本暂停两位同事，运行中无人工修改 |

三员工具体缺项为同一根任务的独立部门稿、Chief 审核、原私聊唯一正式回执及其原生窗口验证。下次 F02 复跑需保留 Driver 的脱敏校验分支与首处差异位置，再用同一笔八票材料验证这条链。单人质量复验仍需两处差异的逐笔 PO 和 GR 单号。

## 复跑命令

从产品仓根目录执行。`C0_APP` 指向本报告的实跑签名包。`C0_KEY_FILE` 指向获准使用的私有免费模型凭据文件。为每轮设置新输出子目录。

```sh
C0_RESOURCES="$C0_APP/Contents/Resources"
C0_MODEL='nvidia/nemotron-3-ultra-550b-a55b:free'
mkdir -p "$C0_OUT"

pnpm --filter @aotui/office-app run build
pnpm --filter @aotui/office-app run test:run
node --test scripts/acceptance/*.test.mjs \
  super-agent-host/test/normal-review-journey.test.mjs \
  super-agent-host/test/office-release-recovery.test.mjs \
  super-agent-host/test/cancellation-branches.test.mjs

"$C0_RESOURCES/backend/node/bin/node" scripts/acceptance/run-office.mjs \
  --resources "$C0_RESOURCES" --scenario f02 --model "$C0_MODEL" --key-file "$C0_KEY_FILE" \
  --cold-restart --verify-window --timeout-seconds 2400 --out "$C0_OUT/three-agent"
"$C0_RESOURCES/backend/node/bin/node" scripts/acceptance/run-office.mjs \
  --resources "$C0_RESOURCES" --scenario single --model "$C0_MODEL" --key-file "$C0_KEY_FILE" \
  --timeout-seconds 900 --out "$C0_OUT/single-chief"
```
