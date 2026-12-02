const { card } = require('./replies');
const { permittedCapabilities } = require('./capabilities');
const { TIMELINE_MAX_PAGES } = require('./order-timeline');
const choices = [
  { key: 'orders', label: 'มอนิเตอร์ออเดอร์', command: 'ภาพรวมออเดอร์วันนี้', permission: 'report_enabled' },
  { key: 'stock', label: 'ภาพรวมสต็อก', command: 'ภาพรวมสต็อก', permission: 'stock_enabled' },
  { key: 'delivery', label: 'รายงานการจัดส่ง', command: 'รายงานการจัดส่งวันนี้', permission: 'report_enabled' },
  { key: 'reorder', label: 'สินค้าใกล้หมด', command: 'สต็อกไหนถึงจุด reorder', permission: 'stock_enabled' },
  { key: 'packing', label: 'ความคืบหน้าแพ็ค', command: 'วันนี้ต้องส่งกี่ออเดอร์ แพ็คแล้วเท่าไหร่', permission: 'report_enabled' },
  { key: 'help', label: 'ตัวอย่างคำถาม', command: 'help', permission: null },
  { key: 'order_help', label: 'วิธีเช็กออเดอร์', command: 'วิธีเช็กออเดอร์', permission: 'order_enabled' },
];
function addChoices(reply, store, group, keys = ['orders', 'stock', 'delivery'], compact = false) {
  if (reply.message.contents.type === 'carousel') return reply;
  const enabled = choices.filter(c => keys.includes(c.key) && group[c.permission]);
  const buttons = enabled.map((choice, index) => ({
    ...(compact ? { type: 'text', text: choice.label, size: 'xxs', color: '#0B62BE', align: 'center', flex: 1, wrap: false, maxLines: 1, adjustMode: 'shrink-to-fit' } :
      { type: 'button', style: index === 0 ? 'primary' : 'secondary', ...(index === 0 ? {color:'#172C49'} : {}), height: 'sm', margin: 'sm' }),
    action: { type: 'postback', label: choice.label, displayText: `ขอดู${choice.label}`, data: store.saveBotAction(group, choice.key) },
  }));
  if (buttons.length) reply.message.contents.footer.contents.unshift(...(compact ? [{ type: 'box', layout: 'horizontal', spacing: 'xs', margin: 'sm', contents: buttons }] : buttons));
  return reply;
}
function helpReply(store, group, clarification = false) {
  const allowed = permittedCapabilities(group);
  const reply = card('เลือกเรื่องที่อยากดู', clarification ? 'เลือกเรื่องที่อยากเช็กได้เลยน้า' : 'ให้ Shiny ช่วยเรื่องไหนดี 💛',
    allowed.length ? allowed.map(feature => ({ heading: feature.label, rows: [], detail: feature.detail })) :
      [{ rows: [], detail: 'กลุ่มนี้ยังไม่ได้เปิดสิทธิ์ดูข้อมูล ติดต่อแอดมินให้ช่วยเปิดสิทธิ์ได้เลย' }],
    'กดเลือกเรื่องที่อยากเช็กได้เลย');
  return addChoices(reply, store, group);
}
function questionExamplesReply(store, group) {
  const examples = {
    order_enabled: ['Shiny สถานะออเดอร์ SO001', 'Shiny ขอไทม์ไลน์ออเดอร์ SO001'],
    stock_enabled: ['Shiny ภาพรวมสต็อก', 'Shiny เช็กสต็อก SKU001', 'Shiny สต็อกไหนถึงจุด Reorder'],
    report_enabled: ['Shiny ภาพรวมออเดอร์วันนี้', 'Shiny วันนี้ต้องส่งกี่ออเดอร์ แพ็คแล้วเท่าไหร่', 'Shiny รายงานการจัดส่งวันนี้', 'Shiny รายงานยอดขายวันนี้'],
  };
  const allowed = permittedCapabilities(group);
  const reply = card('📘 ตัวอย่างคำถาม', 'เรียก Shiny แล้วพิมพ์ตามตัวอย่างได้เลยจ้าาา',
    allowed.length ? allowed.map(feature => ({ heading: feature.label, rows: [], detail: examples[feature.permission].map(example => `• ${example}`).join('\n') })) :
      [{ rows: [], detail: 'กลุ่มนี้ยังไม่ได้เปิดสิทธิ์ดูข้อมูล ให้แอดมินช่วยตั้งค่าสิทธิ์ก่อนจ้าาา' }],
    group.order_enabled || group.stock_enabled ? 'เปลี่ยน SO001 / SKU001 เป็นเลขออเดอร์หรือรหัสสินค้าจริงของบริษัทในกลุ่มนี้ได้เลยจ้าาา' :
      'ตัวอย่างจะแสดงตามสิทธิ์ที่แอดมินเปิดให้กลุ่มนี้จ้าาา', undefined, undefined, group.company_name);
  return addChoices(reply, store, group);
}
const choiceByKey = key => {
  if (typeof key === 'string' && key.startsWith('{')) {
    try {
      const value = JSON.parse(key);
      if (Object.keys(value).length === 3 && ['timeline', 'order'].includes(value.kind) && typeof value.reference === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(value.reference) && Number.isInteger(value.page) && value.page >= 0 && value.page < (value.kind === 'order' ? 1 : TIMELINE_MAX_PAGES)) {
        return { key: value.kind, label: value.kind === 'order' ? 'สถานะออเดอร์ล่าสุด' : 'ประวัติสถานะออเดอร์', command: `order ${value.reference}${value.kind === 'timeline' ? ' timeline' : ''}`, page: value.page, permission: 'order_enabled' };
      }
    } catch { /* Invalid server-side action is not executable. */ }
    return null;
  }
  const page = /^reorder:([1-9]\d{0,2})$/.exec(key || '');
  return page ? { ...choices.find(c => c.key === 'reorder'), page: Number(page[1]) } : choices.find(c => c.key === key);
};
function addTimelineNavigation(reply, store, group, reference) {
  if (reply.message.contents.type !== 'bubble' || !Number.isInteger(reply.timelinePages)) return reply;
  const { timelinePage: page, timelinePages: pages } = reply;
  const buttons = [];
  for (const [next, label] of [[page - 1, '‹ ดูประวัติที่ใหม่กว่า'], [page + 1, 'ดูประวัติก่อนหน้า ›']]) {
    if (next < 0 || next >= pages) continue;
    buttons.push({ type: 'text', text: label, color: '#0B62BE', size: 'xs', align: 'center', wrap: true, flex: 1,
      action: { type: 'postback', label: next > page ? 'ดูประวัติก่อนหน้า' : 'ดูประวัติที่ใหม่กว่า', displayText: `ขอดูประวัติสถานะออเดอร์ ${reference} ${next > page ? 'ก่อนหน้า' : 'ที่ใหม่กว่า'}`,
        data: store.saveBotAction(group, JSON.stringify({ kind: 'timeline', reference, page: next })) } });
  }
  if (buttons.length) reply.message.contents.footer.contents.unshift({ type: 'box', layout: 'horizontal', spacing: 'sm', margin: 'sm', contents: buttons });
  return reply;
}
function addReorderPage(reply, store, group, page) {
  reply.message.contents.footer.contents.unshift({type:'button',style:'primary',height:'sm',action:{type:'postback',label:'ดู SKU ถัดไป',displayText:'ขอดู SKU ถึงจุด Reorder หน้าถัดไป',data:store.saveBotAction(group,'reorder:'+page)}});
  return reply;
}
function relatedChoices(type) {
  if (type === 'order_timeline') return [];
  if (type === 'stock_overview') return ['reorder'];
  if (type === 'stock_reorder') return ['stock'];
  if (type === 'stock') return ['stock', 'reorder'];
  if (type === 'overview') return ['packing', 'delivery'];
  if (type === 'daily_shipped') return ['orders', 'packing'];
  return ['orders', 'packing', 'delivery'];
}

const quickChoices = [
  { key: 'orders', label: 'Order', displayText: 'ขอดูมอนิเตอร์ออเดอร์ของวันนี้' },
  { key: 'stock', label: 'Stock', displayText: 'ขอดูมอนิเตอร์สต็อกตอนนี้' },
  { key: 'delivery', label: 'Report', displayText: 'ขอดูรายงานการจัดส่งวันนี้' },
  { key: 'help', label: 'Help', displayText: 'ขอดูตัวอย่างคำถามสำหรับใช้งาน Shiny' },
];
function addQuickReplies(reply, store, group) {
  if (!group?.active || !group.bot_present || !group.company_id) return reply;
  const current = store.group(group.id);
  if (!current?.active || !current.bot_present || current.company_id !== group.company_id || current.revision !== group.revision) return reply;
  const issuedAt = Date.now();
  const actions = quickChoices.flatMap(({ key, label, displayText }) => {
    const choice = choices.find(item => item.key === key);
    if (choice.permission && !group[choice.permission]) return [];
    return [{ type: 'action', action: { type: 'postback', label, displayText, data: store.saveBotAction(group, key, issuedAt, 30000) } }];
  });
  reply.message ||= { type: 'text', text: reply.text.slice(0, 4500).toWellFormed() };
  reply.message.quickReply = { items: actions };
  return reply;
}
module.exports = { helpReply, questionExamplesReply, addChoices, choiceByKey, addReorderPage, addTimelineNavigation, relatedChoices, addQuickReplies };
