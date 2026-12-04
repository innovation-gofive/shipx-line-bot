const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient, SHIPPING_ENDPOINT } = require('../src/shipx');
const { SHIPPING_HISTORY_ENDPOINT, history } = require('./fixtures/shipping-history');
const { ShippingScanQueue } = require('../src/shipping-scan');
const { answerCommand } = require('../src/bot');
const { createNotifications } = require('../src/notifications');
const { createApp } = require('../src/app');
const { renderShippingScan } = require('../src/shipping-report');
const { createHmac } = require('node:crypto');
const { mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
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
    assert.notEqual(url.pathname, SHIPPING_ENDPOINT, 'Never scan the whole company order list');
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) {
      assert.equal(url.searchParams.get('companyId'), '101');
      fixture.reportCutoff = new Date(url.searchParams.get('toDate'));
      fixture.reportFrom = Date.parse(url.searchParams.get('fromDate'));
      return history(Array.from({ length: 29 }, (_, i) => i + 1), { dateCreated: new Date(Math.max(fixture.reportFrom, fixture.reportCutoff.getTime()-1000)).toISOString() });
    }
    const id = Number(url.pathname.split('/').at(-2));
    if (url.pathname.endsWith('/detail')) return Response.json({data:row(id)});
    const timestamp = new Date(Math.max(fixture.reportFrom, fixture.reportCutoff.getTime() - 1000)).toISOString();
    return Response.json({ data: { orderId: id, timeline: [2, 5, 27].includes(id) ? [{ ...event(), timestamp }] : [] } });
  });
  fixture.queue = new ShippingScanQueue({ config, store, shipx: fixture.shipx, line: { push: async (...args) => sent.push(args) }, clock: () => fixture.now });
  fixture.tick = async () => { await fixture.queue.tick(); fixture.now = new Date(fixture.now.getTime() + 1000); };
  fixture.drain = async id => { for (let i = 0; i < 100 && ['listing','timelines'].includes(fixture.queue.get(id).state); i++) await fixture.tick(); return fixture.queue.get(id); };
  return fixture;
}

test('LINE answers immediately with a progress link before any ShipX request and does not open an Admin case', async t => {
  const f = setup(t); f.queue.runFast = async job => job;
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

test('report discovery and timeline progress survive worker restarts and one complete card is pushed with the exact list', async t => {
  const f = setup(t), group = f.store.group(groupId), job = f.queue.request(group, cutoff, 'reply', true, 'USER', 'รายงานจัดส่ง');
  await f.tick(); assert.equal(f.queue.get(job.id).listed, 29);
  const firstCalls = f.calls.length;
  f.queue = new ShippingScanQueue({ config, store: f.store, shipx: f.shipx, line: { push: async (...args) => f.sent.push(args) }, clock: () => f.now });
  await f.tick(); assert.equal(f.queue.get(job.id).listed, 29); assert.equal(f.calls.length, firstCalls + 16);
  const partial = f.queue.view(f.queue.get(job.id)); assert.equal(partial.checked, 8); assert.equal(partial.ready, false);
  assert.match(renderShippingScan('ABC', partial), /ORDER-27/);
  f.queue = new ShippingScanQueue({ config, store: f.store, shipx: f.shipx, line: { push: async (...args) => f.sent.push(args) }, clock: () => f.now });
  assert.equal((await f.drain(job.id)).state, 'ready');
  const view = f.queue.view(f.queue.get(job.id));
  assert.equal(view.job.listed, 29); assert.equal(f.calls.filter(path => path === SHIPPING_HISTORY_ENDPOINT).length, 1);
  assert.equal(view.report.total, 3); assert.deepEqual(view.report.orders.map(order => order.orderNo), ['ORDER-2','ORDER-5','ORDER-27']);
  assert.equal(f.calls.filter(path => path === '/api/v1/Order/2/status-history').length, 1);
  assert.equal(f.sent.length, 1); assert.match(f.sent[0][1].altText, /3 ออเดอร์/);
  await f.tick(); assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0][1].contents.footer.contents.at(-1).text, 'ABC Logistics x APF');
});

test('transient page timeouts retry the same page and retain finished timeline work', async t => {
  let failed = false;
  const f = setup(t, async (url, options) => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) {
      if (!failed) { failed = true; throw Object.assign(new Error('Timeout'), { name: 'TimeoutError' }); }
      return history([2]);
    }
    if(url.pathname.endsWith('/detail')) return Response.json({data:row(2)});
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
  const f = setup(t, async url => {
    if(url.pathname === SHIPPING_HISTORY_ENDPOINT) return history([1,2]);
    const id=Number(url.pathname.split('/').at(-2));
    if(url.pathname.endsWith('/detail')) return Response.json({data:row(id)});
    return Response.json({data:{orderId:id===1?1:999,timeline:[event()]}});
  });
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

test('changing group permissions during a shipping-report lookup cancels data and notifications', async t => {
  const f = setup(t, async (_url, _options, fixture) => {
    fixture.store.mapGroup(groupId, { companyId: 202, active: true, orderEnabled: true, reportEnabled: true, name: 'Other', revision: fixture.store.group(groupId).revision }, 'admin');
    return history([1]);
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
  t.after(() => worker.stop()); f.queue = shippingReports; shippingReports.clock = () => f.now; shippingReports.runFast = async job => job;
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

test('fast report verification returns the final LINE card directly without a duplicate Push or progress card', async t => {
  const f = setup(t);
  const reply = await answerCommand({ store: f.store, shipx: f.shipx, shippingReports: f.queue, groupId,
    text: 'รายงานการจัดส่งวันนี้', actor: 'USER', escalate: true, requestId: 'fast-report' });
  assert.match(reply.text, /Total: 3/); assert.doesNotMatch(reply.text, /กำลังรวบรวม/);
  const job = f.store.db.prepare('SELECT * FROM shipping_scans').get();
  assert.equal(job.state, 'ready'); assert.equal(job.notify, 0); assert.equal(job.notify_state, 'cancelled');
  assert.equal(f.calls.filter(path => path === SHIPPING_HISTORY_ENDPOINT).length, 1);
  assert.equal(f.calls.length, 59); assert.equal(f.store.support.list().total, 0);
  const link = reply.message.contents.body.contents.find(item => item.action?.type === 'uri').action.uri;
  assert.equal(f.store.shippingReport(new URL(link).hash.slice(1), f.now.getTime()).orders.scanId, job.id);
  await f.tick(); assert.equal(f.sent.length, 0);
});

test('LINE shipping reports accept timezone-less Thai API timestamps without opening an Admin case', async t => {
  let localTime;
  const f = setup(t, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) {
      localTime = new Date(Date.parse(url.searchParams.get('toDate')) + 7 * 3600000).toISOString().replace(/Z$/, '');
      return history([2], { dateCreated: localTime });
    }
    if (url.pathname.endsWith('/detail')) return Response.json({ data: row(2) });
    return Response.json({ data: { orderId: 2, timeline: [
      { ...event(), eventId: 2, statusCode: 4002, previousStatusCode: 2005, timestamp: null },
      { ...event(), timestamp: localTime },
    ] } });
  });
  const reply = await answerCommand({ store: f.store, shipx: f.shipx, shippingReports: f.queue, groupId,
    text: 'รายงานการจัดส่งวันนี้', actor: 'USER', escalate: true, requestId: 'thai-timeline-report' });
  assert.match(reply.text, /Total: 1/); assert.doesNotMatch(reply.text, /รอแอดมิน|กำลังรวบรวม/);
  assert.equal(f.store.support.list().total, 0);
  const job = f.store.db.prepare('SELECT * FROM shipping_scans').get();
  assert.equal(job.state, 'ready');
  const view = f.queue.view(job);
  assert.equal(view.report.orders[0].shippedAt, localTime + '+07:00');
  const html = renderShippingScan('ABC Logistics', view);
  assert(html.includes('datetime="' + localTime + '+07:00"'));
  await f.tick(); assert.equal(f.sent.length, 0);
});

test('an unsorted shipping timeline produces one final card and its exact detail list without an Admin handoff', async t => {
  let latest, earlier, created;
  const orderId = 7000001;
  const f = setup(t, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) {
      const cutoff = Date.parse(url.searchParams.get('toDate'));
      const start = Date.parse(url.searchParams.get('fromDate'));
      latest = new Date(Math.max(start, cutoff - 1000)).toISOString();
      earlier = new Date(Math.max(start, cutoff - 3000)).toISOString();
      created = new Date(Math.max(start, cutoff - 2000)).toISOString();
      return history([orderId], { dateCreated: created });
    }
    if (url.pathname.endsWith('/detail')) return Response.json({ data: row(orderId) });
    assert.equal(url.searchParams.get('pageSize'), '100');
    return Response.json({ data: { orderId, timeline: [
      { ...event(), eventId: 1, timestamp: earlier },
      { ...event(), eventId: 2, timestamp: latest },
      { ...event(), eventId: 3, statusCode: 4002, previousStatusCode: 2005, timestamp: created },
    ] } });
  });
  const reply = await answerCommand({ store: f.store, shipx: f.shipx, shippingReports: f.queue, groupId,
    text: 'รายงานการจัดส่งวันนี้', actor: 'USER', escalate: true, requestId: 'unsorted-timeline-report' });
  assert.match(reply.text, /Total: 1/); assert.doesNotMatch(reply.text, /รอแอดมิน|กำลังรวบรวม/);
  assert.equal(f.store.support.list().total, 0); assert.equal(f.calls.length, 3);
  const job = f.store.db.prepare('SELECT * FROM shipping_scans').get();
  assert.equal(job.state, 'ready');
  const view = f.queue.view(job);
  assert.deepEqual(view.report.orders, [{ orderNo: 'ORDER-' + orderId, channel: 'shopee', type: 'B2C', shippedAt: latest }]);
  const html = renderShippingScan('ABC Logistics', view);
  assert(html.includes('datetime="' + latest + '"'));
  assert.match(html, /ORDER-7000001/);
  await f.tick(); assert.equal(f.sent.length, 0);
});

test('the fast response budget preserves completed orders and resumes only unfinished work without a timeout retry', async t => {
  let block = true;
  const f = setup(t, async (url, options) => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return history([1, 2]);
    const id = Number(url.pathname.split('/').at(-2));
    if (id === 2 && block) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 2000);
        options.signal.addEventListener('abort', () => { clearTimeout(timer); reject(options.signal.reason); }, { once: true });
      });
    }
    if (url.pathname.endsWith('/detail')) return Response.json({ data: row(id) });
    return Response.json({ data: { orderId: id, timeline: [event()] } });
  });
  const job = f.queue.request(f.store.group(groupId), cutoff);
  const partial = await f.queue.runFast(job, 80);
  assert.equal(partial.state, 'timelines'); assert.equal(partial.attempts, 0); assert.equal(partial.error, null);
  assert.equal(f.queue.view(partial).checked, 1); assert.equal(f.queue.view(partial).ready, false);
  assert.equal(f.queue.view(partial).report.total, 1);
  block = false; await f.drain(job.id);
  assert.equal(f.queue.view(f.queue.get(job.id)).report.total, 2);
  assert.equal(f.calls.filter(path => path === SHIPPING_HISTORY_ENDPOINT).length, 1);
  assert.equal(f.calls.filter(path => path === '/api/v1/Order/1/status-history').length, 1);
  assert.equal(f.calls.filter(path => path === '/api/v2/Order/2/detail').length, 2);
  assert.equal(f.store.support.list().total, 0);
});

test('upgrading cancels old catalog scans but preserves ready links and does not reset new notification retries on restart', t => {
  const directory = mkdtempSync(join(tmpdir(), 'shipx-shipping-upgrade-')), filename = join(directory, 'app.sqlite');
  let store;
  t.after(() => {
    store?.close();
    for (const suffix of ['', '-shm', '-wal']) rmSync(filename + suffix, { force: true });
    rmdirSync(directory);
  });
  store = new Store(filename); store.seedDemo();
  const now = Date.now(), instant = new Date(now), day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(instant);
  const group = store.group(groupId);
  const insert = store.db.prepare(`INSERT INTO shipping_scans(group_id,company_id,revision,day,cutoff,source,state,notify,retry_key,created_at,expires_at)
    VALUES(?,?,?,?,?,'reply',?,1,?,?,?)`);
  const active = Number(insert.run(groupId, 101, group.revision, day, instant.toISOString(), 'timelines', 'old-active', now, now + 86400000).lastInsertRowid);
  const ready = Number(insert.run(groupId, 101, group.revision, day, instant.toISOString(), 'ready', 'old-ready', now, now + 86400000).lastInsertRowid);
  const token = store.saveShippingReport(group, day, '18:00', { kind: 'shipped_scan', source: 'reply', scanId: ready, revision: group.revision }, now);
  store.db.prepare(`INSERT INTO shipping_summary_notifications(group_id,company_id,revision,day,retry_key,payload,attempts,next_attempt)
    VALUES(?,?,?,?,?,'old-payload',2,123)`).run(groupId, 101, group.revision, day, 'scheduled-retry');
  // Recreate the previously deployed schema, before the new source discriminator existed.
  store.db.exec('ALTER TABLE shipping_scans DROP COLUMN mode'); store.close(); store = null;
  store = new Store(filename);
  assert.equal(store.db.prepare('SELECT state FROM shipping_scans WHERE id=?').get(active).state, 'cancelled');
  const saved = store.db.prepare('SELECT * FROM shipping_scans WHERE id=?').get(ready);
  assert.equal(saved.state, 'ready'); assert.equal(saved.notify_state, 'cancelled');
  assert.equal(store.shippingReport(token, now).orders.scanId, ready);
  const queue = new ShippingScanQueue({ config, store, shipx: {}, line: {} });
  assert.equal(queue.view(saved).ready, true);
  const retry = store.db.prepare('SELECT payload,attempts,next_attempt FROM shipping_summary_notifications').get();
  assert.deepEqual({ ...retry }, { payload: null, attempts: 0, next_attempt: 0 });
  const replacement = queue.request(store.group(groupId), instant);
  assert.notEqual(replacement.id, active); assert.notEqual(replacement.id, ready); assert.equal(replacement.mode, 'history_latest');
  store.db.prepare("UPDATE shipping_summary_notifications SET payload='new-payload',attempts=1,next_attempt=456").run();
  store.close(); store = null; store = new Store(filename);
  assert.deepEqual({ ...store.db.prepare('SELECT payload,attempts,next_attempt FROM shipping_summary_notifications').get() },
    { payload: 'new-payload', attempts: 1, next_attempt: 456 });
});
