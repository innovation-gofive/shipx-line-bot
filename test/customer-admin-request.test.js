const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { Store } = require('../src/store');
const { answerCommand } = require('../src/bot');
const { adminRequest } = require('../src/admin-request');
const { shippingReply } = require('../src/replies');
const { presentationSpec, applyPresentation } = require('../src/ai-response');
const { createApp } = require('../src/app');
const groupId = 'C' + '1'.repeat(32), adminGroup = 'C' + 'a'.repeat(32), actor = 'U' + 'b'.repeat(32);
const config = { origin: 'http://localhost:3000', adminPassword: 'test-password-long-enough', lineSecret: 'synthetic-secret' };
function setup(t) {
  const store = new Store(':memory:'); store.seedDemo(); store.discover(adminGroup, Date.now()); store.rename(adminGroup, 'ทีม Admin');
  t.after(() => store.close()); return store;
}
const ask = (store, text, extra = {}) => answerCommand({ store, groupId, actor, text, escalate: true, requestId: text, shipx: new Proxy({}, { get: () => assert.fail('Explicit Admin messages must not call ShipX') }), classify: () => assert.fail('Explicit Admin messages must not call AI'), ...extra });

test('explicit Thai and English Admin requests are recognized before business order parsing', () => {
  for (const text of ['ฝากถึง admin ให้ช่วยดูออเดอร์หลังจากเที่ยงเป็นพิเศษ', 'ฝากแจ้ง admin กรุณาติดตาม SO001',
    'แจ้งadmin: ช่วยติดต่อกลับ', 'รบกวนแจ้งแอดมิน ช่วยดูสต็อกให้หน่อย', 'ขอฝากข้อความถึงทีม admin: กรุณาติดตามงาน',
    'ช่วยแจ้งผู้ดูแล ต้องการเปลี่ยนรอบส่ง', 'notify admin Please review SO001', 'ฝาก admin ช่วยตรวจรายการ\nSO001 และ SO002']) {
    assert(adminRequest(text)?.message, text);
  }
  for (const text of ['ไม่ต้องแจ้ง admin', 'อย่าแจ้ง admin', 'ถ้าจะฝากแจ้ง admin ต้องพิมพ์อะไร', 'ชื่อ admin คืออะไร', 'สถานะออเดอร์ ADMIN123', 'แจ้ง administrator ช่วยดูให้หน่อย']) assert.equal(adminRequest(text), null, text);
});

test('a customer request opens one case with the original message and sends it only to the configured Admin group', async t => {
  const store = setup(t); store.support.saveSettings({ enabled: true, groupId: adminGroup }, 'admin');
  const text = 'ฝากถึง admin ให้ช่วยดูออเดอร์หลังจากเที่ยงเป็นพิเศษ', question = '@Shiny ' + text;
  const reply = await ask(store, text, { question, requestId: 'customer-event' });
  assert.match(reply.text, /เปิดเรื่องให้แอดมินตรวจสอบแล้วจ้าาา/); assert.match(reply.text, /SH-000001/);
  assert.doesNotMatch(reply.text, /ไม่พบ Order|ยังยืนยันคำตอบ/);
  await ask(store, text, { question, requestId: 'customer-event' });
  const rows = store.support.list().rows; assert.equal(rows.length, 1);
  assert.equal(rows[0].question, question); assert.equal(rows[0].actor, actor); assert.equal(rows[0].company_id, 101); assert.equal(rows[0].reason, 'customer_request');
  const sent = [];
  await store.support.flush({ push: async (to, message) => sent.push({ to, message }) }, config.origin);
  assert.equal(sent.length, 1); assert.equal(sent[0].to, adminGroup);
  assert.match(JSON.stringify(sent[0].message), /ลูกค้าฝากข้อความ/); assert(JSON.stringify(sent[0].message).includes(question));
  assert.equal(store.support.list().rows[0].alert_state, 'sent');
});

test('bare requests ask for the message, and Admin previews never create a case or notify anyone', async t => {
  const store = setup(t);
  for (const text of ['แจ้ง admin', 'ฝากแจ้งแอดมินครับ', 'แจ้ง admin ด้วยนะ']) {
    const reply = await ask(store, text); assert.match(reply.text, /ต้องการฝากข้อความอะไร/);
  }
  const preview = await ask(store, 'แจ้ง admin กรุณาตรวจ SO001', { escalate: false });
  assert.match(preview.text, /ตัวอย่าง.*ยังไม่ได้ส่ง/s); assert.equal(store.support.counts().pending, 0);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM admin_alert_jobs').get().n, 0);
});

test('customer messages are queued when Admin LINE is not configured without claiming delivery', async t => {
  const store = setup(t), reply = await ask(store, 'แจ้ง admin กรุณาติดตามออเดอร์');
  assert.match(reply.text, /เปิดเรื่องให้แอดมินตรวจสอบแล้ว/); assert.doesNotMatch(reply.text, /ส่งสำเร็จ|ส่งแล้ว|ส่งข้อความแล้ว/);
  let sends = 0; await store.support.flush({ push: async () => sends++ }, config.origin);
  assert.equal(sends, 0); assert.equal(store.support.list().rows[0].alert_state, 'pending');
});

test('inactive customer groups cannot open Admin requests', async t => {
  const store = setup(t), group = store.group(groupId);
  store.mapGroup(groupId, { companyId: 101, active: false, orderEnabled: true, name: 'Disabled', revision: group.revision }, 'admin');
  const reply = await ask(store, 'แจ้ง admin กรุณาติดตามออเดอร์');
  assert.match(reply.text, /ยังไม่ได้เปิดใช้งาน/); assert.equal(store.support.counts().pending, 0);
});

test('LINE receives only explicit Shiny Admin requests and webhook redelivery cannot duplicate them', async t => {
  const store = setup(t), replies = [];
  const { app, worker } = await createApp({ config, store, shipx: {}, line: { reply: async (_token, _text, message) => replies.push(message) } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await worker.stop(); await new Promise(resolve => server.close(resolve)); });
  const message = (id, text) => ({ webhookEventId: id, type: 'message', timestamp: Date.now(), replyToken: id, source: { type: 'group', groupId, userId: actor }, message: { type: 'text', text } });
  const event = message('explicit', 'Shiny ฝากถึง admin ให้ช่วยดูออเดอร์หลังจากเที่ยงเป็นพิเศษ');
  const body = JSON.stringify({ events: [message('not-invoked', 'แจ้ง admin ช่วยดูออเดอร์'), event, event] });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Line-Signature': createHmac('sha256', config.lineSecret).update(body).digest('base64') }, body });
  assert.equal(response.status, 200); await worker.tick(); assert.equal(replies.length, 1);
  assert.equal(store.support.counts().pending, 1); assert.match(replies[0].altText, /ฝากเรื่องถึงแอดมิน/);
});

test('follow-up order numbers stay on a full-width line and retain their layout after AI presentation', () => {
  const ids = ['261203V0YR706H', '587540238443054502'];
  const report = { date: '2026-12-03', scheduled: 2, due: 2, cancelled: 0, packed: 0, toPack: 2, readyToShip: 0, shipped: 0, returns: 0, unknown: 0, problems: ids.map(orderNo => ({ orderNo, status: 'สร้างออเดอร์แล้ว' })) };
  const original = shippingReply(report, true), spec = presentationSpec(original, 'shipping_issues');
  const presented = applyPresentation(original, 'shipping_issues', { title: spec.titles[0], summaryTemplate: spec.templates[0], density: 'compact', sectionOrder: spec.sections.map(section => section.id), rowOrder: spec.sections.flatMap(section => section.rows) });
  for (const reply of [original, presented]) {
    const nodes = []; const visit = node => { if (node?.type === 'text') nodes.push(node); for (const child of node?.contents || []) visit(child); }; visit(reply.message.contents.body);
    for (const id of ids) {
      const label = nodes.find(node => node.text.includes(id)); assert(label);
      assert.equal(label.wrap, false); assert.equal(label.maxLines, 1); assert.equal(label.adjustMode, 'shrink-to-fit');
    }
  }
});
