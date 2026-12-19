const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient } = require('../src/shipx');
const { answerCommand } = require('../src/bot');
const { orderReply, addCompanyHeader } = require('../src/replies');
const { presentationSpec, applyPresentation } = require('../src/ai-response');
const { createNotifications } = require('../src/notifications');
const groupId = 'C' + '1'.repeat(32);
const config = { origin: 'https://bot.example.test', shippingDateIsDueDate: true };
function setup(t) { const store = new Store(':memory:'); store.seedDemo(); t.after(() => store.close()); return store; }
function check(message, company) {
  assert.equal(message.type, 'flex');
  const header = message.contents.header.contents;
  const name = header[0].layout === 'horizontal' ? header[0].contents[1] : header[2];
  assert.equal(name.text, company);
  assert.equal(name.weight, 'bold'); assert(message.altText.startsWith(company + ' · '));
  assert.equal(message.contents.footer.contents.at(-1).text, `${company} x APF`);
}

test('every customer card has the mapped company in its header, including Help, Timeline and handoffs', async t => {
  const store = setup(t), company = store.group(groupId).company_name, shipx = new ShipXClient({ ...config, demo: true });
  for (const text of ['order SO001', 'order SO001 timeline', 'เช็กสต็อก SKU001', 'ภาพรวมสต็อก', 'สต็อกไหนถึงจุด Reorder',
    'ภาพรวมออเดอร์วันนี้', 'รายงานยอดขายวันนี้', 'วันนี้ต้องส่งกี่ออเดอร์ แพ็คแล้วเท่าไหร่', 'ออเดอร์ที่กำหนดส่งวันนี้ยังแพ็คไม่เสร็จ',
    'รายงานการจัดส่งวันนี้', 'help', 'ฝากถึง admin กรุณาตรวจออเดอร์']) {
    const reply = await answerCommand({ store, shipx, groupId, text }); check(reply.message, company);
  }
  const handoff = await answerCommand({ store, groupId, text: 'order SO001', shipx: { findOrder: async () => { throw new Error('Unavailable'); } } });
  check(handoff.message, company);
});

test('company headers survive AI reconstruction and preserve status colours and order facts', async t => {
  const store = setup(t), company = store.group(groupId).company_name;
  const reply = await answerCommand({ store, groupId, text: 'order SO001', shipx: new ShipXClient({ demo: true }),
    present: async (reply, { type }) => {
      const spec = presentationSpec(reply, type);
      return { outcome: 'generated', reply: applyPresentation(reply, type, { title: spec.titles[0], summaryTemplate: spec.templates[0], density: 'compact', sectionOrder: spec.sections.map(section => section.id), rowOrder: spec.sections.flatMap(section => section.rows) }) };
    } });
  check(reply.message, company); assert(reply.message.contents.body.contents.some(node=>node.backgroundColor==='#F3E8FF'));
  assert.match(reply.text, /กำลังแพ็คสินค้า/);
});

test('header stamping is idempotent and never invents a customer name when company metadata is missing', () => {
  const reply = orderReply({ orderNo: 'SO001', status: 'กำลังแพ็คสินค้า' });
  const action = { type: 'button', action: { type: 'uri', label: 'ดูรายละเอียด', uri: 'https://bot.example.test/details' } };
  reply.message.contents.footer.contents.unshift(action);
  addCompanyHeader(reply, 'Company A'); addCompanyHeader(reply, 'Company A');
  assert.equal(reply.message.contents.header.contents.length, 3); check(reply.message, 'Company A');
  assert.equal(reply.message.contents.footer.contents.length, 2);
  assert.deepEqual(reply.message.contents.footer.contents[0], action);
  assert.equal(reply.view.footerLabel, 'Company A x APF');
  assert(!reply.message.altText.startsWith('Company A · Company A'));
  const missing = orderReply({ orderNo: 'SO001', status: 'กำลังแพ็คสินค้า' });
  addCompanyHeader(missing, null); check(missing.message, 'ยังไม่ระบุชื่อบริษัท');
});

test('all scheduled customer cards include the correct company, including shipping follow-up and stock alerts', async t => {
  const store = setup(t), group = store.group(groupId), now = new Date('2026-12-09T16:00:00+07:00');
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  store.mapGroup(groupId, { companyId: 101, active: true, orderEnabled: true, stockEnabled: true, reportEnabled: true,
    alertsEnabled: true, alertsTime: time, shippingSummaryEnabled: true, shippingSummaryTime: time, stockAlertsEnabled: true, stockAlertsTime: time,
    name: 'This group name is not the company', revision: group.revision }, 'admin');
  const sent = [], shipx = new ShipXClient({ ...config, demo: true });
  const scheduler = createNotifications({ config, store, shipx, clock: () => now, present: null, line: { push: async (_id, payload) => sent.push(...(Array.isArray(payload) ? payload : [payload])) } });
  await scheduler.tick();
  assert.equal(sent.filter(message => message.type === 'flex').length, 4);
  for (const message of sent.filter(message => message.type === 'flex')) check(message, group.company_name);
});

test('a remapped group shows the new company while denied groups disclose no company header', async t => {
  const store = setup(t), original = store.group(groupId);
  store.mapGroup(groupId, { companyId: 202, active: true, orderEnabled: true, name: 'Group name', revision: original.revision }, 'admin');
  const reply = await answerCommand({ store, groupId, text: 'help', shipx: {} });
  check(reply.message, store.group(groupId).company_name); assert(!JSON.stringify(reply.message.contents.header).includes(original.company_name));
  store.mapGroup(groupId, { companyId: 202, active: false, orderEnabled: true, name: 'Disabled', revision: store.group(groupId).revision }, 'admin');
  const denied = await answerCommand({ store, groupId, text: 'help', shipx: {} });
  assert.equal(denied.message, undefined);
});
