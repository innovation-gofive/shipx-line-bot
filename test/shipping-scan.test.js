const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient, SHIPPING_ENDPOINT, SHIPPING_REPORT_MODE } = require('../src/shipx');
const { catalog, event, timeline } = require('./fixtures/shipping-history');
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
  expressDelivery: id === 27, orderType: 0, status: 2005, shippingDate: '2026-01-01' });
const transitFor = url => event(1, { timestamp: url.searchParams.get('startDate'), previousStatusCode: 2003 });
function setup(t, fetcher) {
  const store = new Store(':memory:'); store.seedDemo(); t.after(() => store.close());
  const sent = [], fixture = { store, sent, now: new Date(cutoff), calls: [] };
  fixture.shipx = new ShipXClient(config, async (url, options) => {
    fixture.calls.push(url.pathname);
    if (fetcher) return fetcher(url, options, fixture);
    if (url.pathname === SHIPPING_ENDPOINT) {
      assert.deepEqual(JSON.parse(options.body).companyIds, [101]);
      return catalog(Array.from({ length: 29 }, (_, i) => row(i + 1)));
    }
    assert.match(url.pathname, /\/status-history$/);
    const id = Number(url.pathname.split('/').at(-2));
    return timeline(id, [transitFor(url)]);
  });
  fixture.queue = new ShippingScanQueue({ config, store, shipx: fixture.shipx, line: { push: async (...args) => sent.push(args) }, clock: () => fixture.now });
  fixture.tick = async () => { await fixture.queue.tick(); fixture.now = new Date(fixture.now.getTime() + 1000); };
  fixture.drain = async id => { for (let i = 0; i < 100 && ['listing','details'].includes(fixture.queue.get(id).state); i++) await fixture.tick(); return fixture.queue.get(id); };
  return fixture;
}

test('LINE answers immediately with plain waiting text before ShipX, without cards, links or an Admin case', async t => {
  const f = setup(t); f.queue.runFast = async job => job;
  let classifierCalls = 0;
  const reply = await answerCommand({ store: f.store, shipx: f.shipx, shippingReports: f.queue, groupId, text: 'รายงานการจัดส่งวันนี้',
    actor: 'USER', question: '@Shiny รายงานการจัดส่งวันนี้', escalate: true, requestId: 'instant-report', quickReplyEnabled: true,
    classify: () => { classifierCalls++; return 'daily_shipped'; },
    present: () => assert.fail('Waiting messages need no AI presentation') });
  assert.equal(f.calls.length, 0); assert.equal(classifierCalls, 0);
  assert.match(reply.text, /กำลังรวบรวม/); assert.doesNotMatch(reply.text, /Total: 0/);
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
  assert.equal(view.job.listed, 29); assert.equal(f.calls.filter(path => path === SHIPPING_ENDPOINT).length, 1);
  assert.equal(view.report.total, 29); assert.deepEqual(view.report.orders.map(order => order.orderNo), Array.from({length:29},(_,i)=>'ORDER-'+(i+1)));
  assert.equal(f.calls.filter(path => path.endsWith('/status-history')).length, 29);
  assert.equal(f.sent.length, 1); assert.match(f.sent[0][1].altText, /29 ออเดอร์/);
  await f.tick(); assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0][1].contents.footer.contents.at(-1).text, 'ABC Logistics x APF');
});

test('transient page timeouts retry the same page and retain finished detail work', async t => {
  const pages = [];
  const f = setup(t, async (url, options) => {
    if (url.pathname === SHIPPING_ENDPOINT) {
      const { pageNumber } = JSON.parse(options.body);
      pages.push(pageNumber);
      if (pageNumber === 1) return catalog([row(1)], { hasMore: true, totalCount: 2 });
      if (pages.length === 2) throw Object.assign(new Error('Timeout'), { name: 'TimeoutError' });
      return catalog([row(2)], { hasMore: false, totalCount: 2 });
    }
    assert.match(url.pathname, /\/status-history$/);
    return timeline(Number(url.pathname.split('/').at(-2)), [transitFor(url)]);
  });
  const job = f.queue.request(f.store.group(groupId), cutoff);
  await f.tick();
  assert.equal(f.queue.get(job.id).listed, 1);
  f.queue = new ShippingScanQueue({ config, store: f.store, shipx: f.shipx, line: {}, clock: () => f.now });
  await f.tick();
  assert.equal(f.queue.get(job.id).state, 'listing');
  assert.equal(f.queue.get(job.id).attempts, 1);
  assert.equal(f.queue.view(f.queue.get(job.id)).ready, false);
  f.now = new Date(f.now.getTime() + 6000);
  assert.equal((await f.drain(job.id)).state, 'ready');
  assert.equal(f.queue.view(f.queue.get(job.id)).report.total, 2);
  assert.deepEqual(pages, [1, 2, 2]);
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

test('queued reports share ShipX reads and keep separate days, cutoffs and totals', async t => {
  const f = setup(t, async url => {
    if (url.pathname === SHIPPING_ENDPOINT) return catalog([row(1), row(2), row(3)]);
    assert.match(url.pathname, /\/status-history$/);
    assert.equal(url.searchParams.get('startDate'), '2026-12-02T00:00:00+07:00');
    assert.equal(url.searchParams.get('endDate'), cutoff.toISOString());
    const id = Number(url.pathname.split('/').at(-2));
    const histories = {
      1: [event(1, { timestamp: '2026-12-02T20:00:00+07:00' })],
      2: [event(1, { timestamp: '2026-12-03T16:00:00+07:00', previousStatusCode: 2003 })],
      3: [event(1, { timestamp: '2026-12-03T17:30:00+07:00' })],
    };
    return timeline(id, histories[id]);
  });
  const current = f.store.group(groupId);
  f.store.mapGroup(groupId, { companyId: 101, active: true, reportEnabled: true, orderEnabled: true,
    shippingSummaryEnabled: true, revision: current.revision, name: current.name }, 'admin');
  const group = f.store.group(groupId);
  const yesterday = f.queue.request(group, new Date('2026-12-02T23:59:59.999+07:00'));
  const scheduled = f.queue.request(group, new Date('2026-12-03T17:00:00+07:00'), 'notification');
  const today = f.queue.request(group, cutoff);
  await f.drain(today.id);
  const orderNos = job => {
    const view = f.queue.view(f.queue.get(job.id));
    assert.equal(view.ready, true);
    return view.report.orders.map(order => order.orderNo);
  };
  assert.deepEqual(orderNos(yesterday), ['ORDER-1']);
  assert.deepEqual(orderNos(scheduled), ['ORDER-2']);
  assert.deepEqual(orderNos(today), ['ORDER-2', 'ORDER-3']);
  assert.equal(f.calls.filter(path => path === SHIPPING_ENDPOINT).length, 1);
  assert.equal(f.calls.filter(path => path.endsWith('/status-history')).length, 3);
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

test('unverifiable results fail visibly without claiming a partial report is complete', async t => {
  const f = setup(t, async url => {
    if (url.pathname === SHIPPING_ENDPOINT) return catalog([row(1), row(2)]);
    const id = Number(url.pathname.split('/').at(-2));
    return timeline(id === 1 ? 1 : 99, [transitFor(url)]);
  });
  const job = f.queue.request(f.store.group(groupId), cutoff);
  assert.equal((await f.drain(job.id)).state, 'failed');
  const view = f.queue.view(f.queue.get(job.id)); assert.equal(view.ready, false);
  const html = renderShippingScan('ABC', view); assert.match(html, /ยังรวบรวมรายงานไม่ครบ/); assert.doesNotMatch(html, /ยอดรวมสุดท้าย.*0/);
});

test('interactive and scheduled scans finish with only owned orders and audit foreign exclusions once', async t => {
  for (const source of ['reply', 'notification']) {
    const f = setup(t, async url => {
      if (url.pathname === SHIPPING_ENDPOINT) return catalog([row(1), {
        ...row(2), companyId: 202, platformOrderId: 'FOREIGN-ORDER', customerPhone: 'PRIVATE',
      }]);
      assert.equal(url.pathname, '/api/v1/Order/1/status-history');
      return timeline(1, [transitFor(url)]);
    });
    const current = f.store.group(groupId);
    f.store.mapGroup(groupId, { companyId: 101, active: true, orderEnabled: true, reportEnabled: true,
      shippingSummaryEnabled: true, revision: current.revision, name: current.name }, 'admin');
    const group = f.store.group(groupId);
    const job = f.queue.request(group, cutoff, source, source === 'reply', 'USER', 'รายงานจัดส่ง');
    assert.equal((await f.drain(job.id)).state, 'ready');
    const view = f.queue.view(f.queue.get(job.id));
    assert.equal(view.checked, 1); assert.equal(view.report.total, 1);
    assert.deepEqual(view.report.orders.map(order => order.orderNo), ['ORDER-1']);
    assert.equal(f.store.support.list().total, 0);
    const exclusion = f.store.audits().filter(item => item.outcome === 'excluded_company');
    assert.equal(exclusion.length, 1); assert.equal(exclusion[0].company_id, 101);
    assert.equal(exclusion[0].endpoint, SHIPPING_ENDPOINT);
    assert.match(exclusion[0].detail, /company_mismatch; excluded=1/);
    const saved = f.store.db.prepare('SELECT state,result FROM shipping_scan_orders WHERE scan_id=? AND order_id=2').get(job.id);
    assert.equal(saved, undefined);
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
    return catalog([row(1)]);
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
  assert.equal(f.calls.filter(path => path === SHIPPING_ENDPOINT).length, 1);
  assert.equal(f.calls.length, 30); assert.equal(f.store.support.list().total, 0);
  const link = reply.message.contents.body.contents.find(item => item.action?.type === 'uri').action.uri;
  assert.equal(f.store.shippingReport(new URL(link).hash.slice(1), f.now.getTime()).orders.scanId, job.id);
  await f.tick(); assert.equal(f.sent.length, 0);
});

test('interactive and scheduled reports count transit before later delivery or cancellation', async t => {
  for (const source of ['reply', 'notification']) {
    const f = setup(t, async url => {
      if (url.pathname === SHIPPING_ENDPOINT) {
        return catalog([
          row(1), { ...row(2), status: 4002 }, row(3),
          { ...row(4), status: 3001 }, { ...row(5), status: 3001 },
        ]);
      }
      assert.match(url.pathname, /\/status-history$/);
      const id = Number(url.pathname.split('/').at(-2));
      const cancelled = previousStatusCode => event(2, {
        statusCode: 3001, previousStatusCode, timestamp: url.searchParams.get('endDate'),
      });
      const histories = {
        1: [transitFor(url)],
        2: [transitFor(url)],
        3: [],
        4: [transitFor(url), cancelled(2005)],
        5: [cancelled(2003)],
      };
      return timeline(id, histories[id]);
    });
    if (source === 'reply') {
      const reply = await answerCommand({ store: f.store, shipx: f.shipx, shippingReports: f.queue, groupId,
        text: 'ออเดอร์ไหนเปลี่ยนเป็นกำลังขนส่งวันนี้', actor: 'USER', escalate: true, requestId: 'transit-report' });
      assert.match(reply.text, /นับออเดอร์ที่เปลี่ยนเป็นกำลังขนส่ง/);
      assert.match(reply.text, /Total: 3/);
      assert.equal(f.store.support.list().total, 0);
    } else {
      const group = f.store.group(groupId);
      f.store.mapGroup(groupId, { companyId: 101, name: 'Test', active: true, orderEnabled: true, reportEnabled: true,
        shippingSummaryEnabled: true, shippingSummaryTime: '18:00', revision: group.revision }, 'admin');
      const scheduler = createNotifications({ config, store: f.store, shipx: f.shipx, shippingReports: f.queue,
        line: { push: async (...args) => f.sent.push(args) }, clock: () => f.now });
      await scheduler.tick();
      const job = f.store.db.prepare('SELECT id FROM shipping_scans').get();
      await f.drain(job.id);
      f.now = new Date(f.now.getTime() + 5000);
      await scheduler.tick();
      assert.equal(f.sent.length, 1);
      assert.match(f.sent[0][1][0].altText, /3 ออเดอร์/);
    }
    const job = f.store.db.prepare('SELECT * FROM shipping_scans').get(), view = f.queue.view(job);
    assert.equal(job.mode, SHIPPING_REPORT_MODE);
    assert.deepEqual(view.report.orders.map(order => order.orderNo), ['ORDER-1', 'ORDER-2', 'ORDER-4']);
    const html = renderShippingScan('ABC Logistics', view);
    assert.match(html, /วัน–เวลาเข้า “กำลังขนส่ง”/);
    assert.doesNotMatch(html, /ORDER-[35]\b/);
    assert.equal(f.calls.length, 6);
  }
});

test('failed report audits and Admin handoffs retain the actual Timeline endpoint and sanitized reason', async t => {
  const f = setup(t, async url => {
    if (url.pathname === SHIPPING_ENDPOINT) return catalog([row(2)]);
    assert.equal(url.pathname, '/api/v1/Order/2/status-history');
    return timeline(2, [event(1, { timestamp: null, triggeredBy: 'PRIVATE' })]);
  });
  const reply = await answerCommand({ store: f.store, shipx: f.shipx, shippingReports: f.queue, groupId,
    text: 'รายงานจัดส่งวันนี้', actor: 'USER', escalate: true, requestId: 'diagnostic-shipping-report' });
  assert.match(reply.text, /แอดมิน/); assert.equal(f.store.support.list().total, 1);
  const job = f.store.db.prepare('SELECT * FROM shipping_scans').get();
  assert.equal(job.error_endpoint, '/api/v1/Order/2/status-history'); assert.match(job.error, /shipping_transition_time_not_verified/);
  const audits = f.store.audits().filter(item => item.action === 'report.daily_shipped' && item.outcome === 'upstream_error');
  assert(audits.length >= 2);
  for (const audit of audits) { assert.equal(audit.endpoint, job.error_endpoint); assert.match(audit.detail, /shipping_transition_time_not_verified/); }
  assert.doesNotMatch(JSON.stringify(reply), /PRIVATE|shipping_transition_time_not_verified/);
});

test('the fast response budget preserves completed orders and resumes only unfinished work without a timeout retry', async t => {
  let block = true;
  const f = setup(t, async (url, options) => {
    if (url.pathname === SHIPPING_ENDPOINT) return catalog([row(1), row(2)]);
    const id = Number(url.pathname.split('/').at(-2));
    if (id === 2 && block) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 2000);
        options.signal.addEventListener('abort', () => { clearTimeout(timer); reject(options.signal.reason); }, { once: true });
      });
    }
    assert.match(url.pathname, /\/status-history$/);
    return timeline(id, [transitFor(url)]);
  });
  const job = f.queue.request(f.store.group(groupId), cutoff);
  const partial = await f.queue.runFast(job, 80);
  assert.equal(partial.state, 'details'); assert.equal(partial.attempts, 0); assert.equal(partial.error, null);
  assert.equal(f.queue.view(partial).checked, 1); assert.equal(f.queue.view(partial).ready, false);
  assert.equal(f.queue.view(partial).report.total, 1);
  block = false; await f.drain(job.id);
  assert.equal(f.queue.view(f.queue.get(job.id)).report.total, 2);
  assert.equal(f.calls.filter(path => path === SHIPPING_ENDPOINT).length, 1);
  assert.equal(f.calls.filter(path => path === '/api/v1/Order/1/status-history').length, 1);
  assert.equal(f.calls.filter(path => path === '/api/v1/Order/2/status-history').length, 2);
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
  assert.notEqual(replacement.id, active); assert.notEqual(replacement.id, ready); assert.equal(replacement.mode, SHIPPING_REPORT_MODE);
  store.db.prepare("UPDATE shipping_summary_notifications SET payload='new-payload',attempts=1,next_attempt=456").run();
  store.close(); store = null; store = new Store(filename);
  assert.deepEqual({ ...store.db.prepare('SELECT payload,attempts,next_attempt FROM shipping_summary_notifications').get() },
    { payload: 'new-payload', attempts: 1, next_attempt: 456 });
});

test('switching report lookup restarts only unsent summaries once and preserves already-sent notifications', t => {
  const directory = mkdtempSync(join(tmpdir(), 'shipx-history-return-'));
  const scenarios = ['history_latest','platform_history','platform_history_search','platform_history_in_transit'].flatMap(mode => ['pending','failed','sent'].map(state => ({ mode, state })));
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
    const oldId = Number(store.db.prepare(`INSERT INTO shipping_scans(group_id,company_id,revision,day,cutoff,source,state,notify_state,retry_key,created_at,expires_at,mode)
      VALUES(?,?,?,?,?,'notification','failed','pending','old-scan',?,?,?)`)
      .run(groupId, 101, group.revision, day, instant.toISOString(), now, now + 86400000, mode).lastInsertRowid);
    store.db.prepare(`INSERT INTO shipping_summary_notifications(group_id,day,company_id,revision,retry_key,state,payload,attempts,next_attempt)
      VALUES(?,?,101,?,'old-summary',?,'old-payload',2,123)`).run(groupId, day, group.revision, state);
    store.close(); store = null; store = new Store(filename);
    const migrated = store.db.prepare('SELECT * FROM shipping_summary_notifications').get();
    assert.equal(store.db.prepare('SELECT notify_state FROM shipping_scans WHERE id=?').get(oldId).notify_state, 'cancelled');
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
