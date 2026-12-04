const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient, SHIPPING_ENDPOINT } = require('../src/shipx');
const { ShippingScanQueue } = require('../src/shipping-scan');
const { answerCommand } = require('../src/bot');
const { createNotifications } = require('../src/notifications');
const { createApp } = require('../src/app');
const { renderShippingScan } = require('../src/shipping-report');
const { createHmac } = require('node:crypto');
const groupId = 'C' + '1'.repeat(32);
const config = { origin: 'http://localhost:3000', shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'fake',
  shippingDateIsDueDate: false, adminPassword: 'test-password-long-enough', lineSecret: 'fake', lineToken: 'fake' };
const cutoff = new Date('2026-12-03T18:00:00+07:00');
const row = id => ({ orderId: id, companyId: 101, platformOrderId: 'ORDER-' + id, shippingPlatform: id === 5 ? 'TikTok Shop' : 'Shopee',
  expressDelivery: id === 27, orderType: 0, status: 4002, shippingDate: '2026-01-01' });
const event = () => ({ eventId: 1, previousStatusCode: 2004, statusCode: 2005, eventType: 'STATUS_CHANGED', timestamp: '2026-12-03T11:00:00+07:00' });
function setup(t, fetcher) {
  const store = new Store(':memory:'); store.seedDemo(); t.after(() => store.close());
  const sent = [], fixture = { store, sent, now: new Date(cutoff), calls: [] };
  fixture.shipx = new ShipXClient(config, async (url, options) => {
    fixture.calls.push(url.pathname);
    if (fetcher) return fetcher(url, options, fixture);
    if (url.pathname === SHIPPING_ENDPOINT) {
      const filter = JSON.parse(options.body); assert.equal(filter.pageSize, 25); assert.equal(filter.sortOrder, 'asc');
      assert.deepEqual(filter.companyIds, [101]); assert(!('status' in filter)); assert(!('shippingStartDate' in filter)); assert(!('startDate' in filter));
      const all = Array.from({ length: 29 }, (_, i) => row(i + 1));
      return Response.json({ data: { data: all.slice((filter.pageNumber - 1) * 25, filter.pageNumber * 25), totalCount: all.length, hasMore: filter.pageNumber === 1 } });
    }
    const id = Number(url.pathname.split('/').at(-2));
    const timestamp = new Date(Math.max(Date.parse(url.searchParams.get('startDate')), Date.parse(url.searchParams.get('endDate')) - 1000)).toISOString();
    return Response.json({ data: { orderId: id, timeline: [2, 5, 27].includes(id) ? [{ ...event(), timestamp }] : [] } });
  });
  fixture.queue = new ShippingScanQueue({ config, store, shipx: fixture.shipx, line: { push: async (...args) => sent.push(args) }, clock: () => fixture.now });
  fixture.tick = async () => { await fixture.queue.tick(); fixture.now = new Date(fixture.now.getTime() + 1000); };
  fixture.drain = async id => { for (let i = 0; i < 100 && ['listing','timelines'].includes(fixture.queue.get(id).state); i++) await fixture.tick(); return fixture.queue.get(id); };
  return fixture;
}

test('LINE answers immediately with a progress link before any ShipX request and does not open an Admin case', async t => {
  const f = setup(t);
  const reply = await answerCommand({ store: f.store, shipx: f.shipx, shippingReports: f.queue, groupId, text: 'รายงานการจัดส่งวันนี้',
    actor: 'USER', question: '@Shiny รายงานการจัดส่งวันนี้', escalate: true, requestId: 'instant-report',
    present: () => assert.fail('Pending cards need no AI presentation') });
  assert.equal(f.calls.length, 0); assert.match(reply.text, /กำลังรวบรวม/); assert.doesNotMatch(reply.text, /Total: 0/);
  assert.equal(f.store.support.list().total, 0);
  const link = reply.message.contents.body.contents.find(item => item.action?.type === 'uri').action.uri;
  const saved = f.store.shippingReport(new URL(link).hash.slice(1), f.now.getTime());
  assert.equal(saved.orders.kind, 'shipped_scan'); assert.equal(f.queue.get(saved.orders.scanId).notify, 1);
  assert.equal(reply.message.contents.header.contents[2].text, 'ABC Logistics');
});

test('catalog and timeline progress survive worker restarts and one complete card is pushed with the exact list', async t => {
  const f = setup(t), group = f.store.group(groupId), job = f.queue.request(group, cutoff, 'reply', true, 'USER', 'รายงานจัดส่ง');
  await f.tick(); assert.equal(f.queue.get(job.id).listed, 25);
  const firstCalls = f.calls.length;
  f.queue = new ShippingScanQueue({ config, store: f.store, shipx: f.shipx, line: { push: async (...args) => f.sent.push(args) }, clock: () => f.now });
  await f.tick(); assert.equal(f.queue.get(job.id).listed, 25); assert.equal(f.calls.length, firstCalls + 4);
  const partial = f.queue.view(f.queue.get(job.id)); assert.equal(partial.checked, 4); assert.equal(partial.ready, false);
  for (let i = 0; i < 5; i++) await f.tick();
  const early = f.queue.view(f.queue.get(job.id)); assert.equal(early.job.listed, 25); assert.equal(early.ready, false);
  assert.match(renderShippingScan('ABC', early), /ORDER-5/);
  f.queue = new ShippingScanQueue({ config, store: f.store, shipx: f.shipx, line: { push: async (...args) => f.sent.push(args) }, clock: () => f.now });
  assert.equal((await f.drain(job.id)).state, 'ready');
  const view = f.queue.view(f.queue.get(job.id));
  assert.equal(view.job.listed, 29); assert.equal(f.calls.filter(path => path === SHIPPING_ENDPOINT).length, 2);
  assert.equal(view.report.total, 3); assert.deepEqual(view.report.orders.map(order => order.orderNo), ['ORDER-2','ORDER-5','ORDER-27']);
  assert.equal(f.calls.filter(path => path === '/api/v1/Order/2/status-history').length, 1);
  assert.equal(f.sent.length, 1); assert.match(f.sent[0][1].altText, /3 ออเดอร์/);
  await f.tick(); assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0][1].contents.footer.contents.at(-1).text, 'ABC Logistics x APF');
});

test('transient page timeouts retry the same page and retain finished timeline work', async t => {
  let failed = false;
  const f = setup(t, async (url, options) => {
    if (url.pathname === SHIPPING_ENDPOINT) {
      if (!failed) { failed = true; throw Object.assign(new Error('Timeout'), { name: 'TimeoutError' }); }
      assert.equal(JSON.parse(options.body).pageNumber, 1);
      return Response.json({ data: { data: [row(2)], hasMore: false } });
    }
    return Response.json({ data: { orderId: 2, timeline: [event()] } });
  });
  const job = f.queue.request(f.store.group(groupId), cutoff);
  await f.tick(); assert.equal(f.queue.get(job.id).state, 'listing'); assert.equal(f.queue.get(job.id).attempts, 1);
  assert.equal(f.queue.view(f.queue.get(job.id)).ready, false);
  f.now = new Date(f.now.getTime() + 6000);
  assert.equal((await f.drain(job.id)).state, 'ready'); assert.equal(f.queue.view(f.queue.get(job.id)).report.total, 1);
  assert.equal(f.sent.length, 0); assert.equal(f.store.support.list().total, 0);
});

test('in-flight questions share one scan while preview reports never notify LINE', async t => {
  const f = setup(t), group = f.store.group(groupId);
  const first = f.queue.request(group, cutoff);
  assert.equal(f.queue.request(group, new Date(cutoff.getTime() + 60000)).id, first.id);
  await f.drain(first.id); assert.equal(f.sent.length, 0);
  assert.equal(f.queue.get(first.id).notify, 0);
  const again = f.queue.request(group, cutoff, 'reply', true); assert.equal(again.notify, 0);
  await f.tick(); assert.equal(f.sent.length, 0);
});

test('HTTP progress links return 202 and later the full report, and revoke on remapping', async t => {
  const f = setup(t), { app, worker, shippingReports } = await createApp({ config, store: f.store, shipx: f.shipx, line: {} });
  t.after(() => worker.stop());
  shippingReports.clock = () => f.now; f.queue = shippingReports;
  const job = f.queue.request(f.store.group(groupId), cutoff), url = f.queue.link(job), token = new URL(url).hash.slice(1);
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}/shipping-orders`;
  const open = value => fetch(endpoint, { method: 'POST', headers: value ? { Authorization: `Bearer ${value}` } : {} });
  assert.equal((await open()).status, 404);
  const pending = await open(token); assert.equal(pending.status, 202); assert.match(await pending.text(), /ยังตรวจไม่ครบ/);
  await f.drain(job.id);
  const ready = await open(token); assert.equal(ready.status, 200); assert.match(await ready.text(), /ORDER-27/);
  f.store.mapGroup(groupId, { companyId: 202, active: true, orderEnabled: true, reportEnabled: true, revision: f.store.group(groupId).revision, name: 'Other' }, 'admin');
  assert.equal((await open(token)).status, 404);
});

test('a slow scheduled scan completes beyond the 15-minute trigger window without exhausting delivery retries', async t => {
  const f = setup(t), group = f.store.group(groupId);
  f.store.mapGroup(groupId, { companyId: 101, active: true, orderEnabled: true, reportEnabled: true, shippingSummaryEnabled: true, shippingSummaryTime: '18:00', revision: group.revision, name: 'Test' }, 'admin');
  const scheduler = createNotifications({ config, store: f.store, shipx: f.shipx, shippingReports: f.queue, line: { push: async (...args) => f.sent.push(args) }, clock: () => f.now });
  await scheduler.tick(); assert.equal(f.calls.length, 0); assert.equal(f.sent.length, 0);
  assert.equal(f.store.db.prepare('SELECT attempts FROM shipping_summary_notifications').get().attempts, 0);
  const job = f.store.db.prepare('SELECT id FROM shipping_scans').get();
  f.now = new Date(cutoff.getTime() + 20 * 60000); await scheduler.tick(); assert.equal(f.sent.length, 0);
  await f.drain(job.id); await scheduler.tick();
  assert.equal(f.sent.length, 1); assert.match(f.sent[0][1][0].altText, /3 ออเดอร์/);
  assert.match(JSON.stringify(f.sent[0][1][0]), /18:00/);
  await scheduler.tick(); assert.equal(f.sent.length, 1);
});

test('cross-company or unverifiable results fail visibly without claiming a partial report is complete', async t => {
  const f = setup(t, async url => url.pathname === SHIPPING_ENDPOINT ? Response.json({ data: { data: [row(1),row(2)], hasMore: false } }) :
    Response.json({ data: { orderId: url.pathname.includes('/1/') ? 1 : 999, timeline: [event()] } }));
  const job = f.queue.request(f.store.group(groupId), cutoff);
  assert.equal((await f.drain(job.id)).state, 'failed');
  const view = f.queue.view(f.queue.get(job.id)); assert.equal(view.ready, false);
  const html = renderShippingScan('ABC', view); assert.match(html, /ยังรวบรวมรายงานไม่ครบ/); assert.doesNotMatch(html, /ยอดรวมสุดท้าย.*0/);
});

test('LINE retries the completed card with the same link, payload and retry key', async t => {
  const f = setup(t), original = f.queue.line.push;
  f.queue.line.push = async (...args) => { await original(...args); if (f.sent.length === 1) throw new Error('Retry'); };
  const job = f.queue.request(f.store.group(groupId), cutoff, 'reply', true);
  await f.drain(job.id); assert.equal(f.sent.length, 1);
  f.now = new Date(f.now.getTime() + 61000); await f.tick();
  assert.equal(f.sent.length, 2); assert.deepEqual(f.sent[0], f.sent[1]);
});

test('changing group permissions during a catalog lookup cancels data and notifications', async t => {
  const f = setup(t, async (_url, _options, fixture) => {
    fixture.store.mapGroup(groupId, { companyId: 202, active: true, orderEnabled: true, reportEnabled: true, name: 'Other', revision: fixture.store.group(groupId).revision }, 'admin');
    return Response.json({ data: { data: [row(1)], hasMore: false } });
  });
  const job = f.queue.request(f.store.group(groupId), cutoff, 'reply', true);
  await f.tick(); await f.tick(); assert.equal(f.queue.get(job.id).state, 'cancelled');
  assert.equal(f.queue.view(f.queue.get(job.id)), null); assert.equal(f.sent.length, 0);
});

test('the signed LINE webhook replies with the pending card before ShipX and later pushes the complete report', async t => {
  const f = setup(t), replies = [];
  f.now = new Date();
  const { app, worker, shippingReports } = await createApp({ config, store: f.store, shipx: f.shipx,
    line: { reply: async (...args) => replies.push(args), push: async (...args) => f.sent.push(args) } });
  t.after(() => worker.stop()); f.queue = shippingReports; shippingReports.clock = () => f.now;
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const body = JSON.stringify({ destination: 'BOT', events: [{ type: 'message', webhookEventId: 'async-shipping-event', timestamp: Date.now(),
    source: { type: 'group', groupId, userId: 'USER' }, replyToken: 'fake-reply', message: { type: 'text', text: '@Shiny รายงานการจัดส่งวันนี้' } }] });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/webhook`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-line-signature': createHmac('sha256', config.lineSecret).update(body).digest('base64') }, body });
  assert.equal(response.status, 200); await worker.tick();
  assert.equal(replies.length, 1); assert.match(replies[0][1], /กำลังรวบรวม/); assert.equal(f.calls.length, 0);
  assert.equal(f.store.support.list().total, 0);
  const job = f.store.db.prepare('SELECT * FROM shipping_scans').get(); assert.equal(job.notify, 1);
  await f.drain(job.id); assert.equal(f.sent.length, 1); assert.match(f.sent[0][1].altText, /3 ออเดอร์/);
});
