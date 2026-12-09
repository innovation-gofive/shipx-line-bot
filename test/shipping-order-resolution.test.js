const test = require('node:test');
const assert = require('node:assert/strict');
const { ShipXClient, SHIPPING_ENDPOINT } = require('../src/shipx');
const { catalog, detail, event, timeline } = require('./fixtures/shipping-history');

const cutoff = new Date('2026-12-03T18:00:00+07:00');
const config = { shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'fake' };

test('only verified company orders reach Timeline, including when upstream returns a foreign row', async () => {
  const client = new ShipXClient(config, async (url, req) => {
    if (url.pathname === SHIPPING_ENDPOINT) {
      assert.deepEqual(JSON.parse(req.body).companyIds, [14]);
      return catalog([detail(1, { companyId: 14 }), detail(2, { companyId: 15, platformOrderId: 'PRIVATE' })]);
    }
    assert.equal(url.pathname, '/api/v1/Order/1/status-history');
    return timeline(1, [event()]);
  });
  const report = await client.dailyShippedOrders(14, cutoff);
  assert.equal(report.total, 1);
  assert.deepEqual(report.orders.map(row => row.orderNo), ['ORDER-1']);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});

test('unverifiable order identity and inconsistent catalog pages prevent a final total', async () => {
  for (const [makePage, reason] of [
    [() => catalog([detail(1, { companyId: null })]), 'order_company_not_verified'],
    [() => catalog([detail(1, { orderId: null })]), 'order_identity_not_verified'],
    [() => catalog([detail(1), detail(1)]), 'order_identity_not_verified'],
    [() => catalog([], { totalCount: 1, hasMore: true }), 'incomplete_order_list'],
    [() => catalog([detail(1)], { totalCount: 2, hasMore: false }), 'incomplete_order_list'],
  ]) {
    const client = new ShipXClient(config, async url => {
      assert.equal(url.pathname, SHIPPING_ENDPOINT);
      return makePage();
    });
    await assert.rejects(client.dailyShippedOrders(101, cutoff), { reason });
  }
});

test('transit histories fail closed on an unrelated order, missing time or permission denial', async () => {
  for (const [makeHistory, expected] of [
    [() => timeline(99, [event()]), { reason: 'order_history_not_verified' }],
    [() => timeline(1, [event(1, { timestamp: null })]), { reason: 'shipping_transition_time_not_verified' }],
    [() => timeline(1, [event(), event()]), { reason: 'order_history_event_not_verified' }],
    [() => new Response(null, { status: 403 }), { statusCode: 403 }],
  ]) {
    const client = new ShipXClient(config, async url => {
      if (url.pathname === SHIPPING_ENDPOINT) return catalog([detail(1)]);
      assert.equal(url.pathname, '/api/v1/Order/1/status-history');
      return makeHistory();
    });
    await assert.rejects(client.dailyShippedOrders(101, cutoff), { endpoint: '/api/v1/Order/1/status-history', ...expected });
  }
});

test('per-order history reads respect the concurrency limit and cancellation', async () => {
  let active = 0, peak = 0, calls = 0;
  const client = new ShipXClient(config, async url => {
    calls++;
    if (url.pathname === SHIPPING_ENDPOINT) return catalog(Array.from({ length: 19 }, (_, i) => detail(i + 1)));
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 3));
    active--;
    return timeline(Number(url.pathname.split('/').at(-2)), [event()]);
  });
  assert.equal((await client.dailyShippedOrders(101, cutoff)).total, 19);
  assert(peak > 1 && peak <= 8);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(client.dailyShippedOrders(101, cutoff, controller.signal), { name: 'AbortError' });
  assert.equal(calls, 20);
});
