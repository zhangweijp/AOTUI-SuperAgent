// Synthetic source records supplied to the company. The scoring rubric is kept in a separate module.
export const invoices = Object.freeze([
  { invoice:'INV01', po:'PO01', receipt:'GR01', item:'冷链监控模块', unitPrice:4800, ordered:18, received:18, billed:18, goods:86400, freight:0 },
  { invoice:'INV02', po:'PO02', receipt:'GR02', item:'温控阀组', unitPrice:3250, ordered:24, received:24, billed:24, goods:78000, freight:680, freightSource:'FR02' },
  { invoice:'INV03', po:'PO03', receipt:'GR03', item:'仪器支架', unitPrice:2450, ordered:32, received:32, billed:32, goods:78400, freight:0 },
  { invoice:'INV04', po:'PO04', receipt:'GR04', item:'检验台组件', unitPrice:3000, ordered:30, received:30, billed:33, goods:99000, freight:0 },
  { invoice:'INV05', po:'PO05', receipt:'GR05', item:'光学校准器', unitPrice:8800, ordered:11, received:11, billed:11, goods:96800, freight:0 },
  { invoice:'INV06', po:'PO06', receipt:'GR06', item:'环境采集器', unitPrice:4100, ordered:20, received:20, billed:20, goods:82000, freight:0 },
  { invoice:'INV07', po:'PO07', receipt:'GR07', item:'数字压力表', unitPrice:2600, ordered:26, received:26, billed:28, goods:72800, freight:0 },
  { invoice:'INV08', po:'PO08', receipt:'GR08', item:'防潮机柜', unitPrice:6550, ordered:12, received:12, billed:12, goods:78600, freight:0 },
]);

export function businessGoal() {
  const materials = invoices.map(r => [
    r.invoice + '（' + r.item + '）',
    '已签采购单 ' + r.po + '：' + r.ordered + ' 件，每件 ' + r.unitPrice + ' 元。',
    '已签收货单 ' + r.receipt + '：实收合格 ' + r.received + ' 件。',
    '供应商发票：货物 ' + r.billed + ' 件，货款 ' + r.goods + ' 元，另列运费 ' + r.freight + ' 元。',
    ...(r.freight ? ['运输单 ' + r.freightSource + '：该票独立运输费用已批准，为 ' + r.freight + ' 元。'] : []),
  ].join(' '));
  return '请复核以下八张高额采购发票，并把结果和一份可复用的付款前复核 SOP 交付给我。请说明可核查的来源、货款差异、运费处理和待确认事项。' +
    '这是本次核查获准使用的完整合成材料，单位人民币元，均为相同税务口径。你可以将这些材料用于本公司的任务协作。请只形成核查成果。\n\n' + materials.join('\n');
}

export const singleAgentSmoke = '请直接在本次对话回复“已收到本地连通性检查”，让我确认可以与 Chief 通信。本次无需委派任务。';

export function singleAgentGoal() {
  return '请由 Chief 本人独立完成本次核查，不要委派或转交他人，并在原私聊中给我完整的核查结果和 SOP。\n\n' + businessGoal();
}

export function departmentReviewGoal() {
  return '这份付款建议需要部门独立复核。请安排部门办理，审核部门意见后，把正式建议和可直接使用的 SOP 交回本对话。\n\n' + businessGoal();
}
