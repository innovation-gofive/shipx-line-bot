const { card } = require('./replies');
const { permittedCapabilities } = require('./capabilities');
const choices = [
  { key: 'orders', label: 'มอนิเตอร์ออเดอร์', command: 'ภาพรวมออเดอร์วันนี้', permission: 'report_enabled' },
  { key: 'stock', label: 'ภาพรวมสต็อก', command: 'ภาพรวมสต็อก', permission: 'stock_enabled' },
  { key: 'delivery', label: 'รายงานการจัดส่ง', command: 'รายงานการจัดส่งวันนี้', permission: 'report_enabled' },
  { key: 'reorder', label: 'สินค้าใกล้หมด', command: 'สต็อกไหนถึงจุด reorder', permission: 'stock_enabled' },
  { key: 'packing', label: 'ความคืบหน้าแพ็ค', command: 'วันนี้ต้องส่งกี่ออเดอร์ แพ็คแล้วเท่าไหร่', permission: 'report_enabled' },
];
function addChoices(reply, store, group, keys = ['orders', 'stock', 'delivery'], compact = false) {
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
const choiceByKey = key => {
  const page = /^reorder:([1-9]\d{0,2})$/.exec(key || '');
  return page ? { ...choices.find(c => c.key === 'reorder'), page: Number(page[1]) } : choices.find(c => c.key === key);
};
function addReorderPage(reply, store, group, page) {
  reply.message.contents.footer.contents.unshift({type:'button',style:'primary',height:'sm',action:{type:'postback',label:'ดู SKU ถัดไป',displayText:'ขอดู SKU ถึงจุด Reorder หน้าถัดไป',data:store.saveBotAction(group,'reorder:'+page)}});
  return reply;
}
function relatedChoices(type) {
  if (type === 'stock_overview') return ['reorder'];
  if (type === 'stock_reorder') return ['stock'];
  if (type === 'stock') return ['stock', 'reorder'];
  if (type === 'overview') return ['packing', 'delivery'];
  if (type === 'daily_shipped') return ['orders', 'packing'];
  return ['orders', 'packing', 'delivery'];
}
module.exports = { helpReply, addChoices, choiceByKey, addReorderPage, relatedChoices };
