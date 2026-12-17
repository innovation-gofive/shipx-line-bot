const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient, SHIPPING_ENDPOINT } = require('../src/shipx');
const { SHIPPING_HISTORY_ENDPOINT, history } = require('./fixtures/shipping-history');
const { ShippingScanQueue } = require('../src/shipping-scan');
const { answerCommand } = require('../src/bot');
const { createNotifications } = require('../src/notifications');
const { createApp } = require('../src/app');
const { LineClient, LINE_PUSH_ENDPOINT } = require('../src/line');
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
  expressDelivery: id === 27, orderType: 0, status: 2005, shippingDate: '2026-01-01' });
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
    assert.fail('Shipping reports must not request Timeline');
  });
  fixture.queue = new ShippingScanQueue({ config, store, shipx: fixture.shipx, line: { push: async (...args) => sent.push(args) }, clock: () => fixture.now });
  fixture.tick = async () => { await fixture.queue.tick(); fixture.now = new Date(fixture.now.getTime() + 1000); };
  fixture.drain = async id => { for (let i = 0; i < 100 && ['listing','details'].includes(fixture.queue.get(id).state); i++) await fixture.tick(); return fixture.queue.get(id); };
  return fixture;
}

test('LINE answers immediately with plain waiting text before ShipX, without cards, links or an Admin case', async t => {
  const f = setup(t); f.queue.runFast = async job => job;
  const reply = await answerCommand({ store: f.store, shipx: f.shipx, shippingReports: f.queue, groupId, text: 'รายงานการจัดส่งวันนี้',
    actor: 'USER', question: '@Shiny รายงานการจัดส่งวันนี้', escalate: true, requestId: 'instant-report', quickReplyEnabled: true,
    present: () => assert.fail('Waiting messages need no AI presentation') });
  assert.equal(f.calls.length, 0); assert.match(reply.text, /กำลังรวบรวม/); assert.doesNotMatch(reply.text, /Total: 0/);
  assert.equal(f.store.support.list().total, 0);
  assert.deepEqual(reply.message, { type: 'text', text: 'รอสักครู่ กำลังรวบรวมรายการจัดส่งจ้าาา' });
  assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM shipping_reports').get().n, 0);
  assert.equal(f.store.db.prepare('SELECT notify FROM shipping_scans').get().notify, 1);
});

test('report discovery and detail progress survive worker restarts and one complete card is pushed with the exact list', async t => {
  const f = setup(t), group = f.store.group(groupId), job = f.queue.request(group, cutoff, 'reply', true, 'USER', 'รายงานจัดส่ง');
  await f.tick(); assert.equal(f.queue.get(job.id).listed, 29);
  const firstCalls = f.calls.length;
  f.queue = new ShippingScanQueue({ config, store: f.store, shipx: f.shipx, line: { push: async (...args) => f.sent.push(args) }, clock: () => f.now });
  await f.tick(); assert.equal(f.queue.get(job.id).listed, 29); assert.equal(f.calls.length, firstCalls + 8);
  const partial = f.queue.view(f.queue.get(job.id)); assert.equal(partial.checked, 8); assert.equal(partial.ready, false);
  assert.match(renderShippingScan('ABC', partial), /ORDER-27/);
  f.queue = new ShippingScanQueue({ config, store: f.store, shipx: f.shipx, line: { push: async (...args) => f.sent.push(args) }, clock: () => f.now });
  assert.equal((await f.drain(job.id)).state, 'ready');
  const view = f.queue.view(f.queue.get(job.id));
  assert.equal(view.job.listed, 29); assert.equal(f.calls.filter(path => path === SHIPPING_HISTORY_ENDPOINT).length, 1);
  assert.equal(view.report.total, 29); assert.deepEqual(view.report.orders.map(order => order.orderNo), Array.from({length:29},(_,i)=>'ORDER-'+(i+1)));
  assert.equal(f.calls.filter(path => path.endsWith('/status-history')).length, 0);
  assert.equal(f.sent.length, 1); assert.match(f.sent[0][1].altText, /29 ออเดอร์/);
  await f.tick(); assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0][1].contents.footer.contents.at(-1).text, 'ABC Logistics x APF');
});

test('a third failed report push opens one Admin case and a separate notice retries when LINE recovers', async t => {
  const f = setup(t), pushes = [];
  const responses = [
    'You have reached your monthly limit.',
    'The API rate limit has been exceeded. Try again later.',
    'You have reached your monthly limit.',
    'You have reached your monthly limit.',
  ];
  const line = new LineClient(config, async (url, options) => {
    assert.equal(new URL(url).pathname, LINE_PUSH_ENDPOINT);
    pushes.push({ key: options.headers['X-Line-Retry-Key'], ...JSON.parse(options.body) });
    return responses.length ? Response.json({ message: responses.shift() }, { status: 429 }) : Response.json({});
  });
  f.queue.line = line;
  const question = '@Shiny รายงานการจัดส่งวันนี้';
  const job = f.queue.request(f.store.group(groupId), cutoff, 'reply', true, 'USER', question);
  assert.equal((await f.drain(job.id)).notify_state, 'pending');

  for (const delay of [60000, 120000]) {
    assert.equal(f.store.support.list().total, 0);
    const next = f.queue.get(job.id).notify_next;
    assert.equal(next, f.now.getTime() - 1000 + delay);
    f.now = new Date(next);
    await f.tick();
  }
  assert.equal(f.queue.get(job.id).notify_state, 'failed');
  assert.equal(f.queue.get(job.id).notify_attempts, 3);
  assert.deepEqual(pushes.map(push => push.key), Array(3).fill(job.retry_key));
  const [item] = f.store.support.list().rows;
  assert.equal(item.reason, 'line_report_delivery_failed');
  assert.equal(item.status, 'open');
  assert.equal(item.company_id, 101);
  assert.equal(item.question, question);
  assert.match(item.detail, new RegExp(`SCAN-${job.id}.*HTTP 429`));
  assert.equal(f.store.support.settings().enabled, false);
  const notice = () => f.store.db.prepare('SELECT * FROM shipping_delivery_notices WHERE scan_id=?').get(job.id);
  assert.equal(notice().case_id, item.id);
  assert.notEqual(notice().retry_key, job.retry_key);

  f.queue = new ShippingScanQueue({ config, store: f.store, shipx: f.shipx, line, clock: () => f.now });
  f.now = new Date(notice().next_attempt);
  await f.tick();
  assert.equal(notice().attempts, 1);
  f.now = new Date(notice().next_attempt);
  await f.tick();
  await f.tick();
  assert.equal(notice(), undefined);
  assert.equal(pushes.length, 5);
  const [apology, retry] = pushes.slice(3);
  assert.deepEqual(apology, retry);
  assert.equal(retry.to, groupId);
  assert.deepEqual(retry.messages, [{ type: 'text',
    text: 'ขออภัยที่ทำให้รอนานค่ะ หนูติดลิมิตจาก Line เดี๋ยวแจ้งแอดมินช่วยดูต่อให้ค่ะ' }]);
  assert.equal(f.store.support.list().total, 1);
  const audit = f.store.audits().filter(row => row.action === 'report.daily_shipped' && row.endpoint === LINE_PUSH_ENDPOINT);
  assert.deepEqual(audit.map(row => [row.outcome, row.detail]), [
    ['send_failed', 'HTTP 429 (โควตาข้อความ LINE ไม่พอ)'],
    ['retry_pending', 'HTTP 429 (ส่งข้อความ LINE ถี่เกินไป)'],
    ['retry_pending', 'HTTP 429 (โควตาข้อความ LINE ไม่พอ)'],
  ]);
  assert.deepEqual(f.store.audits().filter(row => row.action === 'report.delivery_notice').map(row => row.outcome),
    ['sent', 'retry_pending']);
});

test('transient page timeouts retry the same page and retain finished detail work', async t => {
  let failed = false;
  const f = setup(t, async (url, options) => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) {
      if (!failed) { failed = true; throw Object.assign(new Error('Timeout'), { name: 'TimeoutError' }); }
      return history([2]);
    }
    if(url.pathname.endsWith('/detail')) return Response.json({data:row(2)});
    assert.fail('Timeline must not be requested');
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
  f.now = new Date();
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
  assert.equal(f.sent.length, 1); assert.match(f.sent[0][1][0].altText, /29 ออเดอร์/);
  assert.match(JSON.stringify(f.sent[0][1][0]), /18:00/);
  await scheduler.tick(); assert.equal(f.sent.length, 1);
});

test('the worker cancels an old scheduled scan on a warehouse holiday but processes a requested report', async t => {
  const f = setup(t), original = f.store.group(groupId);
  f.now = new Date('2026-12-05T18:00:00+07:00');
  f.store.mapGroup(groupId, { companyId: 101, active: true, orderEnabled: true, reportEnabled: true, shippingSummaryEnabled: true,
    name: original.name, revision: original.revision }, 'admin');
  const group = f.store.group(groupId);
  const scheduled = f.queue.request(group, f.now, 'notification');
  await f.tick();
  assert.equal(f.queue.get(scheduled.id).state, 'cancelled');
  assert.deepEqual(f.calls, []);

  const requested = f.queue.request(group, f.now, 'reply', true);
  assert.equal((await f.drain(requested.id)).state, 'ready');
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0][1].altText, /29 ออเดอร์/);
});

test('unverifiable results fail visibly without claiming a partial report is complete', async t => {
  const f = setup(t, async url => {
    if(url.pathname === SHIPPING_HISTORY_ENDPOINT) return history([1,2]);
    const id=Number(url.pathname.split('/').at(-2));
    assert(url.pathname.endsWith('/detail')); return Response.json({data:{...row(id),orderId:id===1?1:99,companyId:id===1?101:202}});
  });
  const job = f.queue.request(f.store.group(groupId), cutoff);
  assert.equal((await f.drain(job.id)).state, 'failed');
  const view = f.queue.view(f.queue.get(job.id)); assert.equal(view.ready, false);
  const html = renderShippingScan('ABC', view); assert.match(html, /ยังรวบรวมรายงานไม่ครบ/); assert.doesNotMatch(html, /ยอดรวมสุดท้าย.*0/);
});

test('interactive and scheduled scans finish with only owned orders and audit foreign exclusions once', async t => {
  for (const source of ['reply', 'notification']) {
    const f = setup(t, async url => {
      if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return history([1,2]);
      const id = Number(url.pathname.split('/').at(-2));
      assert(url.pathname.endsWith('/detail'));
      return Response.json({ data: { ...row(id), companyId: id === 1 ? 101 : 202,
        ...(id === 2 ? { platformOrderId: 'FOREIGN-ORDER', customerPhone: 'PRIVATE' } : {}) } });
    });
    const current = f.store.group(groupId);
    f.store.mapGroup(groupId, { companyId: 101, active: true, orderEnabled: true, reportEnabled: true,
      shippingSummaryEnabled: true, revision: current.revision, name: current.name }, 'admin');
    const group = f.store.group(groupId);
    const job = f.queue.request(group, cutoff, source, source === 'reply', 'USER', 'รายงานจัดส่ง');
    assert.equal((await f.drain(job.id)).state, 'ready');
    const view = f.queue.view(f.queue.get(job.id));
    assert.equal(view.checked, 2); assert.equal(view.report.total, 1);
    assert.deepEqual(view.report.orders.map(order => order.orderNo), ['ORDER-1']);
    assert.equal(f.store.support.list().total, 0);
    const exclusion = f.store.audits().filter(item => item.outcome === 'excluded_company');
    assert.equal(exclusion.length, 1); assert.equal(exclusion[0].company_id, 101);
    assert.equal(exclusion[0].endpoint, '/api/v2/Order/2/detail');
    assert.match(exclusion[0].detail, /orderId=2; company_mismatch/);
    const saved = f.store.db.prepare('SELECT state,result FROM shipping_scan_orders WHERE scan_id=? AND order_id=2').get(job.id);
    assert.equal(saved.state, 'done'); assert.equal(saved.result, null);
    if (source === 'notification') assert.equal(f.queue.scheduled(group, cutoff).total, 1);
    else { assert.equal(f.sent.length, 1); assert.match(f.sent[0][1].altText, /1 ออเดอร์/); }
    assert.doesNotMatch(JSON.stringify({ view, audits: f.store.audits(), sent: f.sent }) + renderShippingScan('ABC', view), /FOREIGN-ORDER|PRIVATE/);
    await f.tick(); assert.equal(f.store.audits().filter(item => item.outcome === 'excluded_company').length, 1);
  }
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

test('the signed LINE webhook replies with waiting text before ShipX and later pushes the complete report card', async t => {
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
  assert.deepEqual(replies[0][2], { type: 'text', text: 'รอสักครู่ กำลังรวบรวมรายการจัดส่งจ้าาา' });
  assert.equal(f.store.support.list().total, 0);
  const job = f.store.db.prepare('SELECT * FROM shipping_scans').get(); assert.equal(job.notify, 1);
  await f.drain(job.id); assert.equal(f.sent.length, 1); assert.match(f.sent[0][1].altText, /29 ออเดอร์/);
});

test('fast report verification returns the final LINE card directly without a duplicate Push or progress card', async t => {
  const f = setup(t);
  const reply = await answerCommand({ store: f.store, shipx: f.shipx, shippingReports: f.queue, groupId,
    text: 'รายงานการจัดส่งวันนี้', actor: 'USER', escalate: true, requestId: 'fast-report' });
  assert.match(reply.text, /Total: 29/); assert.doesNotMatch(reply.text, /กำลังรวบรวม/);
  const job = f.store.db.prepare('SELECT * FROM shipping_scans').get();
  assert.equal(job.state, 'ready'); assert.equal(job.notify, 0); assert.equal(job.notify_state, 'cancelled');
  assert.equal(f.calls.filter(path => path === SHIPPING_HISTORY_ENDPOINT).length, 1);
  assert.equal(f.calls.length, 30); assert.equal(f.store.support.list().total, 0);
  const link = reply.message.contents.body.contents.find(item => item.action?.type === 'uri').action.uri;
  assert.equal(f.store.shippingReport(new URL(link).hash.slice(1), f.now.getTime()).orders.scanId, job.id);
  await f.tick(); assert.equal(f.sent.length, 0);
});

test('reports, cards and links complete even when Timeline is unavailable, with no pickup timestamps', async t => {
  const f = setup(t, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) {
      const cutoff = new Date(url.searchParams.get('toDate'));
      return history([2], { dateCreated: cutoff.toISOString() });
    }
    assert.equal(url.pathname, '/api/v2/Order/2/detail', 'No Timeline request is allowed');
    return Response.json({ data: row(2) });
  });
  const reply = await answerCommand({ store: f.store, shipx: f.shipx, shippingReports: f.queue, groupId,
    text: 'รายงานการจัดส่งวันนี้', actor: 'USER', escalate: true, requestId: 'shipping-history-report' });
  assert.match(reply.text, /Total: 1/); assert.doesNotMatch(reply.text, /รอแอดมิน|Timeline/);
  assert.equal(f.store.support.list().total, 0); assert.equal(f.calls.length, 2);
  const job = f.store.db.prepare('SELECT * FROM shipping_scans').get(), view = f.queue.view(job);
  assert.equal(job.state, 'ready'); assert.equal(job.mode, 'platform_history_in_transit');
  assert.deepEqual(view.report.orders, [{ orderNo: 'ORDER-2', channel: 'shopee', type: 'B2C', statusCode: 2005, status: 'กำลังขนส่ง' }]);
  const html = renderShippingScan('ABC Logistics', view);
  assert.match(html, /ORDER-2/); assert.doesNotMatch(html, /datetime=|ขนส่งเข้ารับ/);
  await f.tick(); assert.equal(f.sent.length, 0);
});

test('LINE reports use scoped order search for platform entries and return the final card without calling V2 detail', async t => {
  const f = setup(t, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) {
      const response = await history([2], { dateCreated: url.searchParams.get('toDate') }).json();
      response.data.batches[0].items[0].platformOrderId = 'PLATFORM-2';
      return Response.json(response);
    }
    assert.equal(url.pathname, '/api/v2/Order/search');
    assert.equal(url.searchParams.get('companyIds'), '101');
    assert.equal(url.searchParams.get('searchText'), 'PLATFORM-2');
    return Response.json({ data: { data: [{ ...row(2), platformOrderId: 'PLATFORM-2' }], hasMore: false } });
  });
  const reply = await answerCommand({ store: f.store, shipx: f.shipx, shippingReports: f.queue, groupId,
    text: 'ขอดูรายงานจัดส่งวันนี้หน่อย', actor: 'USER', escalate: true, requestId: 'search-shipping-report' });
  assert.match(reply.text, /Total: 1/); assert.equal(f.store.support.list().total, 0); assert.equal(f.calls.length, 2);
  const job = f.store.db.prepare('SELECT * FROM shipping_scans').get(), view = f.queue.view(job);
  assert.equal(job.state, 'ready'); assert.equal(job.error_endpoint, null);
  assert.match(renderShippingScan('ABC Logistics', view), /PLATFORM-2/);
  await f.tick(); assert.equal(f.sent.length, 0);
});

test('interactive and scheduled reports count only current status 2005 with matching status columns and platform totals', async t => {
  for (const source of ['reply','notification']) {
    const statuses = { 1: 2004, 2: 2005, 3: 4002, 4: 4001, 5: 2005, 6: 3001, 7: 2005 };
    const f = setup(t, async url => {
      if (url.pathname === SHIPPING_HISTORY_ENDPOINT) {
        const response = await history(Object.keys(statuses).map(Number), { dateCreated: url.searchParams.get('toDate') }).json();
        response.data.batches[0].items.forEach(item => { item.platformOrderId = 'PLATFORM-' + item.orderId; });
        return Response.json(response);
      }
      assert.equal(url.pathname, '/api/v2/Order/search'); assert.equal(url.searchParams.get('companyIds'), '101');
      const id = Number(url.searchParams.get('searchText').replace('PLATFORM-', ''));
      return Response.json({ data: { data: [{ ...row(id), platformOrderId: 'PLATFORM-' + id, status: statuses[id], expressDelivery: id === 5, orderType: id === 7 ? 1 : 0 }], hasMore: false } });
    });
    if (source === 'reply') {
      const reply = await answerCommand({ store: f.store, shipx: f.shipx, shippingReports: f.queue, groupId,
        text: 'รายงานการจัดส่งวันนี้', actor: 'USER', escalate: true, requestId: 'current-status-report' });
      assert.match(reply.text, /สรุปออเดอร์กำลังขนส่ง/); assert.match(reply.text, /Total: 3/);
      assert.equal(f.store.support.list().total, 0);
    } else {
      const group = f.store.group(groupId);
      f.store.mapGroup(groupId, { companyId: 101, name: 'Test', active: true, orderEnabled: true, reportEnabled: true,
        shippingSummaryEnabled: true, shippingSummaryTime: '18:00', revision: group.revision }, 'admin');
      const scheduler = createNotifications({ config, store: f.store, shipx: f.shipx, shippingReports: f.queue,
        line: { push: async (...args) => f.sent.push(args) }, clock: () => f.now });
      await scheduler.tick(); const job = f.store.db.prepare('SELECT id FROM shipping_scans').get();
      await f.drain(job.id); f.now = new Date(f.now.getTime() + 5000); await scheduler.tick();
      assert.equal(f.sent.length, 1); assert.match(f.sent[0][1][0].altText, /3 ออเดอร์/);
      assert.match(JSON.stringify(f.sent[0][1][0]), /สรุปออเดอร์กำลังขนส่ง/);
    }
    const job = f.store.db.prepare('SELECT * FROM shipping_scans').get(), view = f.queue.view(job);
    assert.deepEqual(view.report.orders.map(order => order.orderNo), ['PLATFORM-2','PLATFORM-5','PLATFORM-7']);
    assert.deepEqual([view.report.total, view.report.shopee, view.report.express, view.report.b2b], [3,1,1,1]);
    assert(view.report.orders.every(order => order.statusCode === 2005));
    const html = renderShippingScan('ABC Logistics', view);
    assert.match(html, /สถานะเมื่อตรวจข้อมูล/); assert.doesNotMatch(html, /PLATFORM-[1346]\b/);
    assert.equal(f.calls.length, 8);
  }
});

test('failed report audits and Admin handoffs retain the actual detail endpoint and sanitized field reason', async t => {
  const f = setup(t, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return history([2], { dateCreated: url.searchParams.get('toDate') });
    assert.equal(url.pathname, '/api/v2/Order/2/detail');
    return Response.json({ data: { ...row(2), orderId: 99, companyId: 202, customerPhone: 'PRIVATE' } });
  });
  const reply = await answerCommand({ store: f.store, shipx: f.shipx, shippingReports: f.queue, groupId,
    text: 'รายงานจัดส่งวันนี้', actor: 'USER', escalate: true, requestId: 'diagnostic-shipping-report' });
  assert.match(reply.text, /แอดมิน/); assert.equal(f.store.support.list().total, 1);
  const job = f.store.db.prepare('SELECT * FROM shipping_scans').get();
  assert.equal(job.error_endpoint, '/api/v2/Order/2/detail'); assert.match(job.error, /company_mismatch/);
  const audits = f.store.audits().filter(item => item.action === 'report.daily_shipped' && item.outcome === 'upstream_error');
  assert(audits.length >= 2);
  for (const audit of audits) { assert.equal(audit.endpoint, job.error_endpoint); assert.match(audit.detail, /company_mismatch/); }
  assert.doesNotMatch(JSON.stringify(reply), /PRIVATE|company_mismatch/);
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
    assert.fail('Timeline must not be requested');
  });
  const job = f.queue.request(f.store.group(groupId), cutoff);
  const partial = await f.queue.runFast(job, 80);
  assert.equal(partial.state, 'details'); assert.equal(partial.attempts, 0); assert.equal(partial.error, null);
  assert.equal(f.queue.view(partial).checked, 1); assert.equal(f.queue.view(partial).ready, false);
  assert.equal(f.queue.view(partial).report.total, 1);
  block = false; await f.drain(job.id);
  assert.equal(f.queue.view(f.queue.get(job.id)).report.total, 2);
  assert.equal(f.calls.filter(path => path === SHIPPING_HISTORY_ENDPOINT).length, 1);
  assert.equal(f.calls.filter(path => path === '/api/v2/Order/1/detail').length, 1);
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
  const active = Number(insert.run(groupId, 101, group.revision, day, instant.toISOString(), 'details', 'old-active', now, now + 86400000).lastInsertRowid);
  const ready = Number(insert.run(groupId, 101, group.revision, day, instant.toISOString(), 'ready', 'old-ready', now, now + 86400000).lastInsertRowid);
  const token = store.saveShippingReport(group, day, '18:00', { kind: 'shipped_scan', source: 'reply', scanId: ready, revision: group.revision }, now);
  store.db.prepare(`INSERT INTO shipping_summary_notifications(group_id,company_id,revision,day,retry_key,payload,attempts,next_attempt)
    VALUES(?,?,?,?,?,'old-payload',2,123)`).run(groupId, 101, group.revision, day, 'scheduled-retry');
  // Recreate the previously deployed schema, before the new source discriminator existed.
  store.db.exec('ALTER TABLE shipping_scans DROP COLUMN mode; ALTER TABLE shipping_scans DROP COLUMN error_endpoint'); store.close(); store = null;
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
  assert.notEqual(replacement.id, active); assert.notEqual(replacement.id, ready); assert.equal(replacement.mode, 'platform_history_in_transit');
  store.db.prepare("UPDATE shipping_summary_notifications SET payload='new-payload',attempts=1,next_attempt=456").run();
  store.close(); store = null; store = new Store(filename);
  assert.deepEqual({ ...store.db.prepare('SELECT payload,attempts,next_attempt FROM shipping_summary_notifications').get() },
    { payload: 'new-payload', attempts: 1, next_attempt: 456 });
});

test('switching report lookup restarts only unsent summaries once and preserves already-sent notifications', t => {
  const directory = mkdtempSync(join(tmpdir(), 'shipx-history-return-'));
  const scenarios = ['history_latest','platform_history','platform_history_search','order_status_history']
    .flatMap(mode => ['pending','failed','sent'].map(state => ({ mode, state })));
  const filenames = scenarios.map(({ mode, state }) => join(directory, mode + '-' + state + '.sqlite'));
  let store;
  t.after(() => {
    store?.close();
    for (const filename of filenames) for (const suffix of ['', '-shm', '-wal']) rmSync(filename + suffix, { force: true });
    rmdirSync(directory);
  });
  for (const [index, { mode, state }] of scenarios.entries()) {
    const filename = filenames[index], now = Date.now(), instant = new Date(now);
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(instant);
    store = new Store(filename); store.seedDemo();
    const group = store.group(groupId);
    const scanState = mode === 'order_status_history' && state === 'pending' ? 'details' : 'failed';
    const oldId = Number(store.db.prepare(`INSERT INTO shipping_scans(group_id,company_id,revision,day,cutoff,source,state,notify_state,retry_key,created_at,expires_at,mode)
      VALUES(?,?,?,?,?,'notification',?,'pending','old-scan',?,?,?)`)
      .run(groupId, 101, group.revision, day, instant.toISOString(), scanState, now, now + 86400000, mode).lastInsertRowid);
    store.db.prepare(`INSERT INTO shipping_summary_notifications(group_id,day,company_id,revision,retry_key,state,payload,attempts,next_attempt)
      VALUES(?,?,101,?,'old-summary',?,'old-payload',2,123)`).run(groupId, day, group.revision, state);
    store.close(); store = null; store = new Store(filename);
    const migrated = store.db.prepare('SELECT * FROM shipping_summary_notifications').get();
    const oldScan = store.db.prepare('SELECT state,notify_state FROM shipping_scans WHERE id=?').get(oldId);
    assert.equal(oldScan.notify_state, 'cancelled');
    assert.equal(oldScan.state, scanState === 'details' ? 'cancelled' : 'failed');
    if (state === 'sent') {
      assert.equal(migrated.state, 'sent'); assert.equal(migrated.payload, 'old-payload'); assert.equal(migrated.retry_key, 'old-summary');
    } else {
      assert.equal(migrated.state, 'pending'); assert.equal(migrated.payload, null); assert.equal(migrated.attempts, 0); assert.equal(migrated.next_attempt, 0);
      assert.notEqual(migrated.retry_key, 'old-summary');
      assert.match(migrated.retry_key, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
      store.db.prepare("UPDATE shipping_summary_notifications SET payload='new-payload',attempts=1,next_attempt=456").run();
      store.close(); store = null; store = new Store(filename);
      const restarted = store.db.prepare('SELECT * FROM shipping_summary_notifications').get();
      assert.equal(restarted.payload, 'new-payload'); assert.equal(restarted.attempts, 1); assert.equal(restarted.next_attempt, 456);
      assert.equal(restarted.retry_key, migrated.retry_key);
    }
    store.close(); store = null;
  }
});
