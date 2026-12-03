const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient, SHIPPING_ENDPOINT } = require('../src/shipx');
const { createNotifications } = require('../src/notifications');
const { renderShippingReport, shippedReportLink } = require('../src/shipping-report');

const cutoff = new Date('2026-12-03T18:00:00+07:00');
const config = { shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'fake', origin: 'https://bot.example.test', shippingDateIsDueDate: false };
const groupId = 'C' + '1'.repeat(32);
const order = (orderId, extra = {}) => ({ orderId, companyId: 101, platformOrderId: 'ORDER-' + orderId, shippingPlatform: 'Shopee',
  expressDelivery: false, orderType: 0, status: 4002, shippingDate: '2026-11-01', ...extra });
const event = (eventId, extra = {}) => ({ eventId, statusCode: 2005, previousStatusCode: 2004,
  timestamp: '2026-12-03T10:11:12+07:00', eventType: 'STATUS_CHANGED', ...extra });
const list = (rows, extra = {}) => Response.json({ data: { data: rows, hasMore: false, ...extra } });
const history = (timeline, orderId = 1) => Response.json({ data: { orderId, timeline } });
function setup(t) {
  const store = new Store(':memory:'); store.seedDemo(); t.after(() => store.close());
  store.mapGroup(groupId, { companyId: 101, active: true, orderEnabled: true, stockEnabled: true, reportEnabled: true, shippingSummaryEnabled: true, shippingSummaryTime: '18:00',
    revision: store.group(groupId).revision, name: 'Test' }, 'admin');
  return store;
}

test('daily shipping reads later timeline pages before counting an older order that is already delivered', async () => {
  const pages = [];
  const client = new ShipXClient(config, async url => {
    if (url.pathname === SHIPPING_ENDPOINT) return list([order(1)]);
    const page = Number(url.searchParams.get('pageNumber')); pages.push(page);
    assert.equal(url.searchParams.get('startDate'), '2026-12-03T00:00:00+07:00');
    assert.equal(url.searchParams.get('endDate'), cutoff.toISOString());
    return history(page === 1 ? Array.from({ length: 100 }, (_, i) => event(i + 1, { statusCode: 2004, previousStatusCode: 2003,
      timestamp: '2026-12-03T09:00:00+07:00' })) : [event(101)]);
  });
  const result = await client.dailyShippedOrders(101, cutoff);
  assert.deepEqual(pages, [1, 2]); assert.equal(result.total, 1);
  assert.equal(result.orders[0].shippedAt, event(101).timestamp);
});

test('unverifiable transition timestamps, cross-order histories, repeats and invalid histories never produce totals', async () => {
  const cases = [
    { data: { orderId: 2, timeline: [event(1)] }, reason: 'order_history_not_verified' },
    { data: { orderId: 1, timeline: null }, reason: 'order_history_not_verified' },
    { data: { orderId: 1, timeline: [event(1), event(1)] }, reason: 'order_history_event_not_verified' },
    { data: { orderId: 1, timeline: [event(1, { timestamp: '2026-12-03T12:00:00Z' }), event(2)] }, reason: 'order_history_sort_not_verified' },
    ...[null, 'not-a-time', '2026-02-30T09:00:00Z', '2026-12-03T10:11:12'].map(timestamp => ({
      data: { orderId: 1, timeline: [event(1, { timestamp })] }, reason: 'shipping_transition_time_not_verified',
    })),
    { data: { orderId: 1, timeline: [event(1, { previousStatusCode: null })] }, reason: 'shipping_transition_not_verified' },
  ];
  for (const { data, reason } of cases) {
    const client = new ShipXClient(config, async url => url.pathname === SHIPPING_ENDPOINT ? list([order(1)]) : Response.json({ data }));
    await assert.rejects(client.dailyShippedOrders(101, cutoff), { reason });
  }
});

test('one unreadable order rejects the whole report; a verified empty history is the only valid zero', async () => {
  const client = new ShipXClient(config, async url => {
    if (url.pathname === SHIPPING_ENDPOINT) return list([order(1), order(2)]);
    return url.pathname.includes('/2/') ? new Response('', { status: 403 }) : history([event(1)]);
  });
  await assert.rejects(client.dailyShippedOrders(101, cutoff), { statusCode: 403, endpoint: '/api/v1/Order/2/status-history' });
  const empty = new ShipXClient(config, async url => url.pathname === SHIPPING_ENDPOINT ? list([order(1)]) : history([]));
  assert.equal((await empty.dailyShippedOrders(101, cutoff)).total, 0);
});

test('timeline requests are bounded to eight at a time and cancellation stops the report', async () => {
  let active = 0, peak = 0, calls = 0;
  const client = new ShipXClient(config, async url => {
    calls++;
    if (url.pathname === SHIPPING_ENDPOINT) return list(Array.from({ length: 19 }, (_, i) => order(i + 1)));
    active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 5)); active--;
    return history([event(1)], Number(url.pathname.split('/').at(-2)));
  });
  assert.equal((await client.dailyShippedOrders(101, cutoff)).total, 19);
  assert(peak > 1 && peak <= 8); assert.equal(calls, 20);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(client.dailyShippedOrders(101, cutoff, controller.signal), { name: 'AbortError' });
  assert.equal(calls, 20);
});

test('a changed list count and a repeated full history page cannot return a partial total', async () => {
  let page = 0;
  const changed = new ShipXClient(config, async url => {
    assert.equal(url.pathname, SHIPPING_ENDPOINT);
    return ++page === 1 ? list([order(1)], { totalCount: 2, hasMore: true }) : list([order(2)], { totalCount: 3 });
  });
  await assert.rejects(changed.dailyShippedOrders(101, cutoff), { reason: 'order_count_changed_during_pagination' });
  const repeated = new ShipXClient(config, async url => url.pathname === SHIPPING_ENDPOINT ? list([order(1)]) :
    history(Array.from({ length: 100 }, (_, i) => event(i + 1))));
  await assert.rejects(repeated.dailyShippedOrders(101, cutoff), { reason: 'order_history_event_not_verified' });
});

test('shipping detail links retain exact transition times and render Bangkok dates without staff data', async t => {
  const store = setup(t);
  const client = new ShipXClient(config, async url => url.pathname === SHIPPING_ENDPOINT ? list([order(1, { customerPhone: 'PRIVATE' })]) :
    history([event(1, { timestamp: '2026-12-03T03:11:12Z', triggeredBy: 'PRIVATE', reason: 'PRIVATE' })]));
  const report = await client.dailyShippedOrders(101, cutoff);
  const url = shippedReportLink(store, store.group(groupId), report, '18:00', config.origin, cutoff.getTime());
  const saved = store.shippingReport(new URL(url).hash.slice(1), cutoff.getTime());
  assert.equal(saved.orders.basis, 'status_transition'); assert.equal(saved.orders.items.length, report.total);
  assert.equal(saved.orders.items[0].shippedAt, '2026-12-03T03:11:12Z');
  const html = renderShippingReport(saved);
  assert.match(html, /ORDER-1/); assert.match(html, /03\/12\/2026.*10:11:12/);
  assert.match(html, /วัน–เวลาขนส่งเข้ารับ \(เวลาไทย\)/); assert.match(html, /อ้างอิงเวลาใน Timeline/); assert.doesNotMatch(html, /PRIVATE/);
});

test('scheduled summaries preserve one timeline snapshot and pickup time when LINE delivery is retried', async t => {
  const store = setup(t), sent = []; let requests = 0, now = cutoff;
  const shipx = new ShipXClient(config, async url => {
    requests++;
    if (url.pathname === SHIPPING_ENDPOINT) return list([order(1), order(2, { shippingPlatform: 'Lazada' }), order(3)]);
    const id = Number(url.pathname.split('/').at(-2));
    return history([event(1, id === 3 ? { timestamp: '2026-12-03T18:00:00.001+07:00' } : {})], id);
  });
  const deps = { config, store, shipx, clock: () => now, line: { push: async (...args) => { sent.push(args); if (sent.length === 1) throw new Error('Retry'); } } };
  await createNotifications(deps).tick(); const firstRequests = requests;
  now = new Date(cutoff.getTime() + 61000); await createNotifications(deps).tick();
  assert.equal(requests, firstRequests); assert.equal(sent.length, 2); assert.deepEqual(sent[0], sent[1]);
  const message = sent[1][1][0]; assert.match(message.altText, /2 ออเดอร์/);
  assert.equal(message.contents.footer.contents.at(-1).text, 'ABC Logistics x APF');
  const uri = message.contents.body.contents.find(item => item.action?.type === 'uri').action.uri;
  const saved = store.shippingReport(new URL(uri).hash.slice(1), now.getTime());
  assert.deepEqual(saved.orders.items.map(item => item.orderNo), ['ORDER-1', 'ORDER-2']);
  assert(saved.orders.items.every(item => item.shippedAt === event(1).timestamp));
});

test('failed timeline reads generate a warning rather than a zero summary notification', async t => {
  const store = setup(t), sent = []; let now = cutoff;
  const shipx = new ShipXClient(config, async url => url.pathname === SHIPPING_ENDPOINT ? list([order(1)]) : new Response('', { status: 503 }));
  const deps = { config, store, shipx, clock: () => now, line: { push: async (_id, payload) => sent.push(...payload) } };
  await createNotifications(deps).tick(); assert.equal(sent.length, 0);
  now = new Date(cutoff.getTime() + 61000); await createNotifications(deps).tick();
  assert.equal(sent.length, 1); assert.equal(sent[0].type, 'text'); assert.match(sent[0].text, /ยังตรวจสอบยอดออเดอร์/);
  assert(store.audits().some(item => item.action === 'notification.shipping_summary' && item.outcome === 'upstream_error' && item.endpoint === '/api/v1/Order/1/status-history'));
});
