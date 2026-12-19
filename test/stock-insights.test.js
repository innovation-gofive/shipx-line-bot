const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient } = require('../src/shipx');
const { stockMetrics, stockCoverage } = require('../src/stock-report');
const { stockReportLink } = require('../src/stock-page');
const { stockOverviewReply } = require('../src/replies');
const { answerCommand } = require('../src/bot');
const { helpReply } = require('../src/menus');
const { conversationReply } = require('../src/conversation');
const { createApp } = require('../src/app');
const { createNotifications } = require('../src/notifications');
const groupId = 'C' + '1'.repeat(32);
const config = { origin: 'https://bot.example.test', adminPassword: 'long-test-password', shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'test-key' };
function setup(t) { const store = new Store(':memory:'); store.seedDemo(); t.after(() => store.close()); return store; }
function map(store, extra = {}) { return store.mapGroup(groupId, { companyId: 101, active: true, orderEnabled: false, stockEnabled: true, reportEnabled: false, name: 'Stock only', revision: store.group(groupId).revision, ...extra }, 'admin'); }
const actions = reply => reply.message.contents.footer.contents.flatMap(component => component.contents || [component]).filter(component => component.action?.type === 'postback');

test('stock cover uses ShipX days, calculates only with a positive rate, and never invents a zero for missing usage', () => {
  assert.deepEqual(stockMetrics({ avgDay: 5, avgMonth: 120, stockDays: 3, qtyToOrder: 40, incoming: 999 }), { avgDay: 5, avgMonth: 120, stockDays: 3, qtyToOrder: 40 });
  assert.equal(stockCoverage({ ready: 12, avgDay: 5, stockDays: 3 }).days, 3);
  assert.equal(stockCoverage({ ready: 12, avgDay: 0, stockDays: 60 }).days, 60);
  assert.equal(stockCoverage({ ready: 12, avgDay: 5 }).days, 2);
  assert.equal(stockCoverage({ ready: 12, avgDay: 0, stockDays: 0 }).days, null);
  assert.equal(stockCoverage({ ready: 12 }).days, null);
  assert.equal(stockCoverage({ ready: 12, stockDays: 0 }).days, null);
  assert.equal(stockCoverage({ ready: 0 }).label, 'หมดแล้ว');
  assert.equal(stockCoverage({ ready: 1, avgDay: 10, stockDays: 0 }).label, 'น้อยกว่า 1 วัน');
  for (const invalid of [{ avgDay: '5' }, { stockDays: -1 }, { avgMonth: NaN }, { qtyToOrder: -4 }]) assert.throws(() => stockMetrics(invalid), { reason: 'stock_metrics_not_verified' });
});

test('analytics copies only documented usage fields after product ownership verification', async () => {
  const client = new ShipXClient(config, async url => {
    if (url.pathname.includes('/Product/variant')) return Response.json({ data: { pageNumber: 1, totalPages: 1, variants: [{ variant: { productVariantId: 1, productMasterId: 10, sku: 'SKU-A' }, productMaster: { productMasterId: 10, companyId: 101 } }] } });
    return Response.json({ items: [{ productVariantId: 1, productMasterId: 10, companyId: 101, sku: 'SKU-A', currentStock: 12, reorderPoint: 20, avgDay: 5, avgMonth: 120, stockDays: 3, qtyToOrder: 40, incoming: 999, privateNote: 'PRIVATE' }], pagination: { currentPage: 1, totalPages: 1, totalCount: 1 } });
  });
  const report = await client.stockOverview(101);
  assert.equal(report.items[0].stockDays, 3); assert.equal(report.items[0].avgDay, 5);
  assert.doesNotMatch(JSON.stringify(report), /incoming|PRIVATE|999/);
  const reply = stockOverviewReply(report, true, 'Company A');
  assert.match(reply.text, /ประมาณ 3 วัน/); assert.match(reply.text, /พร้อมขาย: 12 หน่วย/);
  assert.doesNotMatch(reply.text, /แนะนำเติม|ใช้เฉลี่ย/); assert.equal(report.items[0].qtyToOrder, 40);
  assert.doesNotMatch(reply.text, /12 \/ 20/);
});

test('stock cards offer only related stock actions and neutral customer-side postback text', async t => {
  const store = setup(t); map(store, { orderEnabled: true, reportEnabled: true });
  const demo = new ShipXClient({ demo: true, origin: config.origin });
  for (const [question, expected] of [['ภาพรวมสต็อก', ['reorder']], ['สต็อกไหนถึงจุด reorder', ['stock']]]) {
    const reply = await answerCommand({ store, shipx: demo, groupId, text: question });
    const buttons = actions(reply);
    assert.deepEqual(buttons.map(button => store.botAction(button.action.data, groupId)), expected);
    assert(buttons.every(button => !/ค่ะ|คะ|ครับ/.test(button.action.displayText)));
    const link = reply.message.contents.body.contents.find(component => component.action?.type === 'uri');
    const saved = store.stockReport(new URL(link.action.uri).hash.slice(1));
    assert.equal(saved.items.length, 3); assert(saved.items.every(item => item.sku !== 'FOREIGN'));
  }
});

test('introductions, greetings and help never advertise disabled business permissions', t => {
  const store = setup(t);
  for (let mask = 0; mask < 8; mask++) {
    const group = map(store, { orderEnabled: !!(mask & 1), stockEnabled: !!(mask & 2), reportEnabled: !!(mask & 4) });
    for (const text of ['แนะนำตัวหน่อย', 'ตอบอะไรได้บ้าง']) {
      const reply = conversationReply({ text, group, store });
      assert.match(reply, /Shiny.*ค่ะ.*ShipX/);
      assert.equal(reply.includes('สถานะออเดอร์'), !!(mask & 1));
      assert.equal(reply.includes('สต็อก'), !!(mask & 2));
      assert.equal(reply.includes('ยอดขาย'), !!(mask & 4));
    }
    const help = helpReply(store, group).text;
    assert.equal(help.includes('สถานะออเดอร์'), !!(mask & 1)); assert.equal(help.includes('สต็อก'), !!(mask & 2)); assert.equal(help.includes('ยอดขาย'), !!(mask & 4));
    const greeting = conversationReply({ text: 'สวัสดีครับ', group, store });
    if (!(mask & 2)) assert.doesNotMatch(greeting, /สต็อก/);
    if (!(mask & 4)) assert.doesNotMatch(greeting, /รายงาน/);
  }
});

test('public stock snapshots require stock permission and expire independently of report or notification permission', async t => {
  const store = setup(t); const group = map(store);
  const report = await new ShipXClient({ demo: true }).stockOverview(101);
  const issue = (at = Date.now()) => stockReportLink(store, store.group(groupId), report, config.origin, at);
  const { app, worker } = await createApp({ config, store, shipx: {}, line: {} });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await worker.stop(); await new Promise(resolve => server.close(resolve)); });
  const url = `http://127.0.0.1:${server.address().port}/stock-details`;
  const open = (link, suffix = '') => fetch(url + suffix, { method: 'POST', headers: link ? { Authorization: `Bearer ${new URL(link).hash.slice(1)}` } : {} });
  const download = link => open(link, '/export.xlsx?companyId=202');
  const link = issue();
  const shell = await fetch(url + '?companyId=202'), html = await shell.text();
  assert.doesNotMatch(html, /SKU001|SKU999/);
  assert.match(html, /Export Excel/);
  const response = await open(link); assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
  const data = await response.json(); assert.equal(data.companyName, group.company_name); assert.equal(data.items.length, 3); assert.equal(data.items[1].coverage.days, 2);
  assert.equal(data.items[2].status, 'สินค้าหมด');
  const workbook = await download(link);
  assert.equal(workbook.status, 200);
  assert.match(workbook.headers.get('content-type'), /spreadsheetml/);
  assert.match(workbook.headers.get('content-disposition'), /^attachment; filename="?shipx-stock-[\d_-]+\.xlsx"?$/);
  assert.equal(workbook.headers.get('cache-control'), 'no-store');
  assert.equal(Buffer.from(await workbook.arrayBuffer()).subarray(0, 4).toString('hex'), '504b0304');
  const blocked = async link => {
    assert.equal((await open(link)).status, 404);
    assert.equal((await download(link)).status, 404);
  };
  await blocked();
  await blocked(issue(Date.now() - 86400001));
  map(store, { stockEnabled: false }); await blocked(link);
  map(store); await blocked(link);
  const remapped = issue(); map(store, { companyId: 202 }); await blocked(remapped);
  map(store); const current = issue(); store.discover(groupId, Date.now() + 10, true); await blocked(current);
  store.cleanup(); assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM stock_reports').get().count, 0);
});

test('stock snapshots are discarded if permission changes during the upstream request', async t => {
  const store = setup(t); map(store);
  const demo = new ShipXClient({ demo: true, origin: config.origin });
  const reply = await answerCommand({ store, groupId, text: 'ภาพรวมสต็อก', shipx: { config, stockOverview: async () => { const report = await demo.stockOverview(101); map(store, { stockEnabled: false }); return report; } } });
  assert.match(reply.text, /การตั้งค่ากลุ่มเปลี่ยน/); assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM stock_reports').get().count, 0);
});

test('scheduled stock alerts retain the exact full snapshot and retry link without requiring report rights', async t => {
  const store = setup(t); map(store, { stockAlertsEnabled: true, stockAlertsTime: '09:00' });
  let now = new Date('2026-12-09T09:00:00+07:00'), calls = 0;
  const reorder = Array.from({ length: 9 }, (_, index) => ({ sku: 'ALERT-SKU-' + index, ready: index, reorderPoint: 20, avgDay: 5, qtyToOrder: 50 }));
  const report = { totalSkus: 9, reorderSkus: 9, reorder, items: reorder, missingThresholdSkus: 0 };
  const hour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  map(store, { stockAlertsEnabled: true, stockAlertsTime: hour });
  const messages = [];
  const deps = { config, store, clock: () => now, shipx: { stockOverview: async () => { calls++; return report; } }, line: { push: async (_id, message, key) => { messages.push({ message, key }); if (messages.length === 1) throw new Error('Retry'); } } };
  const scheduler = createNotifications(deps); await scheduler.tick(); now = new Date(now.getTime() + 61000); await scheduler.tick();
  assert.equal(calls, 1); assert.deepEqual(messages[0], messages[1]);
  assert.equal(messages[0].message.quickReply, undefined, 'scheduled stock alerts must not open Quick Reply');
  const link = messages[0].message.contents.body.contents.find(component => component.action?.type === 'uri');
  assert.equal(new URL(link.action.uri).searchParams.get('filter'), 'reorder');
  assert.equal(messages[0].message.contents.body.contents.filter(component => component.contents?.[0]?.text?.startsWith('ALERT-SKU-')).length, 3);
  assert(!JSON.stringify(messages[0].message).includes('ALERT-SKU-8'));
  assert.equal(store.stockReport(new URL(link.action.uri).hash.slice(1), now.getTime()).items.length, report.items.length);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM stock_reports').get().count, 1);
});

test('large replenishment reports show only three items and remain within LINE Flex payload size', () => {
  const reorder = Array.from({ length: 8 }, (_, i) => ({ sku: 'SKU-' + i + 'X'.repeat(100), name: 'ชื่อสินค้า'.repeat(15), ready: 10, reorderPoint: 20, avgDay: 5, stockDays: 2, qtyToOrder: 50 }));
  const reply = stockOverviewReply({ totalSkus: 8, reorderSkus: 8, reorder, missingThresholdSkus: 0 }, true, 'Company');
  assert.equal(reply.view.sections.length, 3); assert.match(reply.text, /แสดงตัวอย่าง 3 จาก 8 SKU/);
  assert(!reply.text.includes('SKU-3')); assert.doesNotMatch(reply.text, /ดูในลิงก์/);
  const linked = stockOverviewReply({ totalSkus:8, reorderSkus:8, reorder, missingThresholdSkus:0 },true,'Company',0,'https://example.test/stock-details#example');
  assert.match(linked.text,/อีก 5 รายการดูในลิงก์/);
  assert(Buffer.byteLength(JSON.stringify(reply.message.contents)) < 30000);
});
