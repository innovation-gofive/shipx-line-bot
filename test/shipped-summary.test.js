const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient, SHIPPING_ENDPOINT } = require('../src/shipx');
const { createNotifications } = require('../src/notifications');
const { createApp } = require('../src/app');
const { dailyShippedReply } = require('../src/replies');

const groupId = 'C' + '1'.repeat(32), secondGroupId = 'C' + '2'.repeat(32);
const cutoff = new Date('2026-11-11T18:00:00+07:00');
const config = { shipxBaseUrl: 'https://example.test', shipxApiKey: 'test-key', origin: 'https://bot.example.test', shippingDateIsDueDate: true };
const row = (orderId, overrides = {}) => ({ orderId, companyId: 101, orderType: 0, shippingPlatform: 'Shopee', expressDelivery: false,
  orderDate: '2026-10-01T09:00:00+07:00', shippingDate: '2026-10-02T09:00:00+07:00', status: 2005, ...overrides });
const event = (eventId, overrides = {}) => ({ eventId, statusCode: 2005, previousStatusCode: 2004,
  timestamp: '2026-11-11T10:00:00+07:00', eventType: 'STATUS_CHANGED', ...overrides });
const response = data => Response.json({ data });

test('counts in-transit timeline transitions once across order pages, regardless of due date or current status', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => row(i + 1, {
    status: i === 0 ? 4002 : 2005, orderType: i === 1 ? 1 : i === 7 ? null : 0,
    expressDelivery: [1, 6].includes(i), shippingPlatform: ({ 3: 'Lazada', 4: 'TikTok Shop', 5: 'Manual' })[i] || 'Shopee',
    customerPhone: 'SECRET',
  }));
  const histories = {
    1: [event(1, { timestamp: '2026-11-10T17:00:00Z' })],
    2: [event(1, { timestamp: '2026-11-11T18:00:00+07:00' })],
    3: [event(1, { statusCode: 2004, previousStatusCode: 2003 })],
    5: [event(1), event(2, { timestamp: '2026-11-11T11:00:00+07:00' })],
    9: [event(1, { timestamp: '2026-11-11T18:00:00.001+07:00' })],
    10: [event(1, { timestamp: '2026-11-10T23:59:59.999+07:00' })],
    11: [event(1, { previousStatusCode: 2005 })],
    12: [event(1, { eventType: 'PACKED_STATUS_PRESERVED' })],
  };
  const fetched = []; let pages = 0;
  const client = new ShipXClient(config, async (url, options) => {
    if (url.pathname === SHIPPING_ENDPOINT) {
      assert.equal(options.method, 'POST'); const filter = JSON.parse(options.body);
      assert.deepEqual(filter, { companyIds: [101], pageNumber: ++pages, pageSize: 100, sortBy: 'orderId', sortOrder: 'asc' });
      return response({ data: pages === 1 ? rows.slice(0, 4) : rows.slice(4), hasMore: pages === 1, totalCount: rows.length });
    }
    assert.equal(options.method, 'GET'); assert.match(url.pathname, /^\/api\/v1\/Order\/\d+\/status-history$/);
    assert.deepEqual(Object.fromEntries(url.searchParams), { pageNumber: '1', pageSize: '100', sortDirection: 'asc',
      startDate: '2026-11-11T00:00:00+07:00', endDate: cutoff.toISOString() });
    const orderId = Number(url.pathname.split('/').at(-2));
    fetched.push(orderId);
    return response({ orderId, timeline: (histories[orderId] || [event(1)]).map(item => ({ ...item, triggeredBy: 'SECRET', reason: 'SECRET' })) });
  });
  const report = await client.dailyShippedOrders(101, cutoff);
  assert.deepEqual(fetched.sort((a, b) => a - b), rows.map(item => item.orderId)); assert.equal(pages, 2);
  const { orders, ...totals } = report;
  assert.deepEqual(totals, { date: '2026-11-11', basis: 'status_transition', shopee: 1, lazada: 1, tiktok: 1, lineShopping: 0, express: 1, b2b: 1, b2bExpress: 1, other: 1, unknownType: 1, total: 7 });
  assert.equal(orders.length, report.total);
  assert.deepEqual(orders.find(order => order.orderNo === '2'), { orderNo: '2', channel: 'b2bExpress', type: 'B2B', shippedAt: '2026-11-11T18:00:00+07:00' });
  assert.equal(orders.find(order => order.orderNo === '5').shippedAt, event(1).timestamp);
  assert.doesNotMatch(JSON.stringify(report), /SECRET/);
});

test('shipping summaries reject unverified ownership, duplicate IDs and incomplete lists before reading timelines', async () => {
  for (const data of [
    { data: [row(1, { companyId: 202 })], hasMore: false }, { data: [row(1, { companyId: undefined })], hasMore: false },
    { data: [row(1), row(1)], hasMore: false }, { data: [row(-1)], hasMore: false },
    { data: [row(1, { expressDelivery: 'true' })], hasMore: false },
    { data: [row(1)], totalCount: 2, hasMore: false }, { data: [], hasMore: true }, { data: [] },
  ]) {
    const client = new ShipXClient(config, async url => {
      assert.equal(url.pathname, SHIPPING_ENDPOINT); return response(data);
    });
    await assert.rejects(client.dailyShippedOrders(101, cutoff));
  }
});

test('LINE Shopping aliases are counted once and Express/B2B stay exclusive while using supplied platform artwork',async()=>{
  const client=new ShipXClient(config,async url=>{
    if(url.pathname===SHIPPING_ENDPOINT)return response({data:[row(1,{shippingPlatform:'LINE Shopping'}),row(2,{shippingPlatform:'LineMyShop'}),row(3,{shippingPlatform:'LINE Shopping',expressDelivery:true}),row(4,{shippingPlatform:'LINE Shopping',orderType:1}),row(5,{shippingPlatform:'TikTok Shop'})],hasMore:false});
    const orderId=Number(url.pathname.split('/').at(-2));
    return response({orderId,timeline:[event(1),event(2)]});
  });
  const report=await client.dailyShippedOrders(101,cutoff);
  assert.deepEqual([report.lineShopping,report.express,report.b2b,report.tiktok,report.total],[2,1,1,1,5]);
  assert.equal(report.orders.filter(order=>order.channel==='lineShopping').length,2);
  assert.equal(report.orders.find(order=>order.channel==='express').platform,'lineShopping');
  assert.equal(report.orders.length,report.total);
  const {message}=dailyShippedReply(report,'Company','18:00',config.origin);
  const json=JSON.stringify(message);
  assert(json.includes('/assets/platforms/line-shopping.png?v=2'));assert(json.includes('/assets/platforms/tiktok.png?v=2'));
  assert(json.includes('/assets/platforms/delivery.png?v=2'));assert(!json.includes('/assets/platforms/shopee.png'));
  const rows=dailyShippedReply(report,'Company','18:00',config.origin).view.sections[0].rows;
  assert(rows.some(([label,value,,style])=>label==='LINE Shopping (Express)'&&value==='1'&&style.logo.includes('/line-shopping.png')));
  assert.equal(rows.reduce((sum,[,value])=>sum+Number(value),0),report.total);
  const html=require('../src/shipping-report').renderShippingReport({companyName:'Company',day:report.date,time:'18:00',orders:{kind:'shipped',items:report.orders}});
  assert.match(html,/LINE Shopping \(Express\)/);
  assert.doesNotMatch(json,/Express \(B2C\)/);
});

test('Express summaries with missing platform metadata retain the total without inventing a marketplace',()=>{
  for(const orders of [undefined,[{channel:'express'},{channel:'express'}],[{channel:'express',platform:'shopee'}]]){
    const reply=dailyShippedReply({date:'2026-12-01',shopee:0,lazada:0,tiktok:0,lineShopping:0,express:2,b2b:0,total:2,orders},'Company','15:00',config.origin);
    assert.deepEqual(reply.view.sections[0].rows.map(([label,value])=>[label,value]),[['อื่น ๆ (Express)','2']]);
    assert.match(reply.text,/Total: 2/);
  }
});

test('LINE Flex includes the company, nonzero channels, B2B and highlighted total', async () => {
  const report = await new ShipXClient({ demo: true }).dailyShippedOrders(101, cutoff);
  const { message } = dailyShippedReply(report, 'Ikigai', '18:00');
  assert.equal(message.type, 'flex');
  assert.match(message.altText, /11\/11\/2026.*Ikigai.*352/);
  const [company, channels, total, note] = message.contents.body.contents;
  assert.equal(company.text, 'Ikigai');
  assert.deepEqual(channels.contents.filter(row => row.type === 'box').map(row => row.contents.map(cell => cell.text)), [
    ['Shopee', '120'], ['Lazada', '13'], ['TikTok', '215'], ['B2B', '4'],
  ]);
  assert.match(channels.contents.at(-1).text, /B2B รวม Express 1/);
  assert.notEqual(total.backgroundColor, channels.backgroundColor);
  const [totalLabel, totalValue] = total.contents[0].contents;
  assert.equal(totalLabel.text, 'Total');
  assert.equal(totalValue.text, '352');
  assert.equal(totalValue.size, 'xxl');
  assert.equal(totalValue.weight, 'bold');
  assert.match(note.text, /18:00 น\./);
});

test('follow-up lists due orders by pickup stage and order type across all pages', async () => {
  const order = (orderId, status, orderType) => ({
    orderId, companyId: 101, shippingDate: '2026-11-11T20:00:00+07:00', orderDocumentNo: `SO${orderId}`,
    status, orderType, customerPhone: 'SECRET',
  });
  let requests = 0;
  const client = new ShipXClient(config, async (url, options) => {
    assert.equal(url.pathname, SHIPPING_ENDPOINT);
    const filter = JSON.parse(options.body);
    assert.deepEqual(filter.companyIds, [101]);
    assert.equal(filter.shippingStartDate, '2026-11-11T00:00:00+07:00');
    assert.equal(filter.shippingEndDate, '2026-11-11T23:59:59.999+07:00');
    assert.equal(filter.pageNumber, ++requests);
    return requests === 1 ? response({ data: [order(1, 2004, 1), order(2, 2003, 1), order(3, 2002, 0)], hasMore: true }) :
      response({ data: [order(4, 2004, 0), order(5, 2005, 1), order(6, 3001, 0), order(7, 5001, 1), order(8, 9999, null)], hasMore: false });
  });
  const result = await client.shippingFollowUp(101, cutoff);
  const idsAndStages = groups => groups.map(({ orderNo, stage }) => [orderNo, stage]);
  assert.deepEqual(idsAndStages(result.b2c), [['SO3', 'notReady'], ['SO4', 'pickup']]);
  assert.deepEqual(idsAndStages(result.b2b), [['SO1', 'pickup'], ['SO2', 'notReady']]);
  assert.deepEqual(idsAndStages(result.unknown), [['SO8', 'unknown']]);
  assert.doesNotMatch(JSON.stringify(result), /SECRET/);
});

function setup(t) {
  const store = new Store(':memory:');
  store.seedDemo();
  t.after(() => store.close());
  const map = (id, extra) => store.mapGroup(id, {
    companyId: id === groupId ? 101 : 202, active: true, orderEnabled: true, reportEnabled: true,
    name: 'Test group', revision: store.group(id).revision, ...extra,
  }, 'admin');
  return { store, map };
}

test('separate group schedules and notification kinds dedupe independently across restarts', async t => {
  const { store, map } = setup(t);
  assert.equal(store.group(groupId).shipping_summary_enabled, 0);
  assert.equal(store.group(groupId).shipping_summary_time, '18:00');
  map(groupId, { alertsEnabled: true, alertsTime: '18:00', shippingSummaryEnabled: true });
  map(secondGroupId, { shippingSummaryEnabled: true, shippingSummaryTime: '18:02' });
  const demo = new ShipXClient({ demo: true });
  let now = new Date(cutoff.getTime() - 1000);
  const sent = [], requests = [];
  const deps = { config, store, clock: () => now, shipx: {
    shippingProgress: (companyId, time) => demo.shippingProgress(companyId, time),
    shippingFollowUp: (companyId, time) => demo.shippingFollowUp(companyId, time),
    dailyShippedOrders: (companyId, time) => { requests.push([companyId, time.toISOString()]); return demo.dailyShippedOrders(companyId, time); },
  }, line: { push: async (id, message, key) => sent.push({ id, message, key }) } };
  let scheduler = createNotifications(deps);
  await scheduler.tick();
  assert.equal(sent.length, 0);
  now = cutoff;
  await scheduler.tick();
  assert.deepEqual(sent.map(item => item.id), [groupId, groupId]);
  assert.notEqual(sent[0].key, sent[1].key);
  assert(sent.some(item => /ต้องติดตาม/.test(item.message.altText)));
  const daily = sent.find(item => Array.isArray(item.message)).message;
  assert.match(daily[0].altText, /ABC Logistics.*352/);
  assert.match(daily[1].altText, /ยังไม่ได้จัดส่ง.*6 ออเดอร์/);
  assert.equal(daily.length, 2);
  const shippedLink = daily[0].contents.body.contents.find(component => component.action?.type === 'uri');
  assert.equal(shippedLink.type, 'text');
  const shippedSnapshot = store.shippingReport(new URL(shippedLink.action.uri).hash.slice(1), cutoff.getTime());
  assert.equal(shippedSnapshot.orders.kind, 'shipped');
  assert.equal(shippedSnapshot.orders.items.length, 352);
  const button = daily[1].contents.body.contents.find(component => component.action?.type === 'uri');
  assert.match(button.action.uri, /^https:\/\/bot\.example\.test\/shipping-orders#[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(daily), /SO006|SO005/);
  const token = new URL(button.action.uri).hash.slice(1);
  const saved = store.shippingReport(token, cutoff.getTime());
  assert.deepEqual(saved.orders.b2b.map(({ orderNo }) => orderNo), ['SO005', 'SO006']);
  scheduler = createNotifications(deps);
  now = new Date('2026-11-11T18:02:30+07:00');
  await scheduler.tick();
  assert.equal(sent.length, 3);
  assert.equal(sent[2].id, secondGroupId);
  assert.match(sent[2].message[0].altText, /บริษัท สยามรีเทล จำกัด.*0 ออเดอร์/);
  assert.match(sent[2].message[1].altText, /ออเดอร์วันนี้จัดส่งทั้งหมดแล้ว/);
  assert(!sent[2].message[1].contents.body.contents.some(component => component.action));
  assert.deepEqual(requests, [[101, cutoff.toISOString()], [202, '2026-11-11T11:02:00.000Z']]);
  assert.equal(store.audits().filter(row => row.action === 'notification.shipping_summary' && row.outcome === 'sent').length, 2);
});

test('summary retries preserve payload and Bangkok report date through midnight without the due-date setting', async t => {
  const { store, map } = setup(t);
  map(groupId, { shippingSummaryEnabled: true, shippingSummaryTime: '23:59' });
  let now = new Date('2026-11-11T23:59:00+07:00'), lookups = 0;
  const sent = [];
  const demo = new ShipXClient({ demo: true });
  const deps = { config: { ...config, shippingDateIsDueDate: false }, store, clock: () => now, shipx: {
    dailyShippedOrders: async (companyId, time) => { lookups++; return demo.dailyShippedOrders(companyId, time); },
  }, line: { push: async (...args) => { sent.push(args); if (sent.length === 1) throw new Error('Timeout'); } } };
  await createNotifications(deps).tick();
  now = new Date('2026-11-12T00:00:01+07:00');
  await createNotifications(deps).tick();
  assert.equal(lookups, 1);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], sent[1]);
  assert.match(sent[1][1][0].altText, /11\/11\/2026/);
});

test('a group remapped during summary lookup receives no report', async t => {
  const { store, map } = setup(t);
  map(groupId, { shippingSummaryEnabled: true });
  const scheduler = createNotifications({ config, store, clock: () => cutoff, shipx: {
    shippingFollowUp: async (companyId, time) => new ShipXClient({ demo: true }).shippingFollowUp(companyId, time),
    dailyShippedOrders: async () => {
      map(groupId, { companyId: 202, shippingSummaryEnabled: true });
      return new ShipXClient({ demo: true }).dailyShippedOrders(101, cutoff);
    },
  }, line: { push: async () => assert.fail('sent a report for the previous company') } });
  await scheduler.tick();
  assert.equal(store.db.prepare('SELECT state FROM shipping_summary_notifications').get().state, 'cancelled');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM shipping_reports').get().count, 0);
});

test('daily summary retries a broken follow-up API and still sends verified shipped totals', async t => {
  const { store, map } = setup(t);
  map(groupId, { shippingSummaryEnabled: true });
  let now = cutoff;
  const demo = new ShipXClient({ demo: true }), sent = [];
  const scheduler = createNotifications({ config, store, clock: () => now, shipx: {
    dailyShippedOrders: (...args) => demo.dailyShippedOrders(...args),
    shippingFollowUp: async () => { throw Object.assign(new Error('private upstream body'), { statusCode: 403, endpoint: SHIPPING_ENDPOINT }); },
  }, line: { push: async (_group, messages) => sent.push(messages) } });
  await scheduler.tick();
  assert.equal(sent.length, 0);
  now = new Date(now.getTime() + 61000);
  await scheduler.tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0].type, 'flex');
  assert.match(sent[0][1].text, /ยังตรวจสอบข้อมูลออเดอร์ค้างส่ง/);
  assert(store.audits().some(row => row.endpoint === SHIPPING_ENDPOINT && row.detail === 'due: HTTP 403'));
  assert.doesNotMatch(JSON.stringify(store.audits()), /private upstream body/);
});

test('LINE retry uses the same link and the linked page contains the full group snapshot', async t => {
  const { store, map } = setup(t);
  map(groupId, { shippingSummaryEnabled: true });
  const orders = Array.from({ length: 170 }, (_, index) => ({
    orderNo: `ORDER-${String(index).padStart(4, '0')}-${'X'.repeat(125)}`, stage: 'notReady', status: 'กำลังแพ็คสินค้า',
  }));
  let now = new Date(), lookups = 0;
  const bangkokTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  map(groupId, { shippingSummaryEnabled: true, shippingSummaryTime: bangkokTime });
  const calls = [];
  const deps = { config, store, clock: () => now, shipx: {
    dailyShippedOrders: (companyId, time) => new ShipXClient({ demo: true }).dailyShippedOrders(companyId, time),
    shippingFollowUp: async () => { lookups++; return { b2b: orders, b2c: [], unknown: [] }; },
  }, line: { push: async (id, messages, key) => {
    calls.push({ id, messages, key });
    if (calls.length === 1) throw new Error('Timeout');
  } } };
  await createNotifications(deps).tick();
  now = new Date(now.getTime() + 61000);
  await createNotifications(deps).tick();
  assert.equal(lookups, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[0].id, groupId);
  assert.equal(calls[0].messages.length, 2);
  assert.doesNotMatch(JSON.stringify(calls[0]), /ORDER-0000/);
  const token = new URL(calls[0].messages[1].contents.body.contents.at(-1).action.uri).hash.slice(1);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM shipping_reports').get().count, 2);
  assert.deepEqual(store.shippingReport(token).orders.b2b, orders);
  assert.equal(store.db.prepare('SELECT state FROM shipping_summary_notifications').get().state, 'sent');
});

test('public report requires its valid token and revokes access on expiry, remapping, permission loss or bot departure', async t => {
  const { store, map } = setup(t);
  map(groupId, { shippingSummaryEnabled: true });
  map(secondGroupId, { shippingSummaryEnabled: true });
  const { app, worker } = await createApp({ config: { ...config, adminPassword: 'test-password-long-enough' }, store, shipx: {}, line: {} });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await worker.stop(); await new Promise(resolve => server.close(resolve)); });
  const url = `http://127.0.0.1:${server.address().port}/shipping-orders`;
  const issue = (id, orderNo, at = Date.now()) => store.saveShippingReport(store.group(id), '2026-11-11', '18:00', {
    b2b: [{ orderNo, status: 'พร้อมส่ง', stage: 'pickup' }], b2c: [], unknown: [],
  }, at);
  const open = token => fetch(url, { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const first = issue(groupId, 'SO-ABC<script>'), second = issue(secondGroupId, 'SO-OTHER');
  const shell = await fetch(url + '?companyId=202');
  assert.equal(shell.status, 200);
  assert.match(shell.headers.get('x-robots-tag'), /noindex/);
  assert.doesNotMatch(await shell.text(), /SO-ABC|SO-OTHER/);
  const report = await open(first);
  assert.equal(report.status, 200);
  assert.equal(report.headers.get('cache-control'), 'no-store');
  assert.equal(report.headers.get('referrer-policy'), 'no-referrer');
  const html = await report.text();
  assert.match(html, /B2B.*<span>1 ออเดอร์/);
  assert.match(html, /SO-ABC&lt;script&gt;/);
  assert.doesNotMatch(html, /SO-OTHER|<script>/);
  assert.match(await (await open(second)).text(), /SO-OTHER/);
  assert.equal((await open()).status, 404);
  assert.equal((await open('f'.repeat(64))).status, 404);
  const expired = issue(groupId, 'EXPIRED', Date.now() - 86400000);
  assert.equal((await open(expired)).status, 404);
  store.cleanup();
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM shipping_reports').get().count, 2);
  map(groupId, { shippingSummaryEnabled: false });
  map(groupId, { shippingSummaryEnabled: true });
  assert.equal((await open(first)).status, 404);
  const previousCompany = issue(groupId, 'PREVIOUS-COMPANY');
  map(groupId, { companyId: 202, active: false });
  map(groupId, { shippingSummaryEnabled: true });
  assert.equal((await open(previousCompany)).status, 404);
  store.discover(secondGroupId, Date.now(), true);
  assert.equal((await open(second)).status, 404);
});
