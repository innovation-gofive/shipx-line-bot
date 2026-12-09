const test = require('node:test');
const assert = require('node:assert/strict');
const { ShipXClient, SEARCH_ENDPOINT } = require('../src/shipx');
const { SHIPPING_HISTORY_ENDPOINT, batch, history, detail } = require('./fixtures/shipping-history');
const cutoff = new Date('2026-12-03T18:00:00+07:00');
const config = { shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'test-key' };
const search = (rows, hasMore = false, pageNumber = 1) => Response.json({ data: { data: rows, hasMore, pageNumber, pageSize: 100 } });
const reportWithReference = (ids = [1]) => {
  const value = batch(ids); value.items.forEach(item => item.platformOrderId = 'PLATFORM-' + item.orderId);
  return Response.json({ data: { batches: [value] } });
};

test('the original shipping-history endpoint uses the working scoped order-search API for marketplace details', async () => {
  const calls = [];
  const client = new ShipXClient(config, async (url, options) => {
    calls.push(url.pathname); assert.equal(options.method, 'GET');
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return reportWithReference([1, 2]);
    assert.equal(url.pathname, SEARCH_ENDPOINT, 'The incomplete V2 detail endpoint and Timeline are not needed');
    assert.equal(url.searchParams.get('companyIds'), '101');
    const id = Number(url.searchParams.get('searchText').replace('PLATFORM-', ''));
    return search([detail(id, { platformOrderId: 'PLATFORM-' + id, expressDelivery: id === 2, customerPhone: 'PRIVATE' })]);
  });
  const report = await client.dailyShippedOrders(101, cutoff);
  assert.equal(report.total, 2); assert.equal(report.shopee, 1); assert.equal(report.express, 1);
  assert.deepEqual(report.orders.map(row => row.orderNo), ['PLATFORM-1','PLATFORM-2']);
  assert.deepEqual(calls, [SHIPPING_HISTORY_ENDPOINT, SEARCH_ENDPOINT, SEARCH_ENDPOINT]);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|shippedAt/);
});

test('nullable or missing identity fields in V2 details are resolved through search without reusing unverified fields', async () => {
  for (const incomplete of [null, {}, detail(1, { orderId: null, expressDelivery: true }), { order: detail(1) }]) {
    const calls = [];
    const client = new ShipXClient(config, async url => {
      calls.push(url.pathname);
      if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return history([1]);
      if (url.pathname.endsWith('/detail')) return Response.json({ data: incomplete });
      assert.equal(url.pathname, SEARCH_ENDPOINT); assert.equal(url.searchParams.get('searchText'), '1');
      return search([detail(1, { orderType: 1, expressDelivery: false })]);
    });
    const report = await client.dailyShippedOrders(101, cutoff);
    assert.equal(report.total, 1); assert.equal(report.b2b, 1); assert.equal(report.express, 0);
    assert.equal(calls.length, 3);
  }
});

test('search references from duplicate report entries are preserved even when the known platform arrives later', async () => {
  const first = batch([1], { platform: 'Other' }); first.items[0].platformOrderId = 'PLATFORM-1';
  const second = batch([1], { summaryPlatformBatchId: 2, platform: 'Shopee' });
  const client = new ShipXClient(config, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return Response.json({ data: { batches: [first, second] } });
    assert.equal(url.pathname, SEARCH_ENDPOINT); assert.equal(url.searchParams.get('searchText'), 'PLATFORM-1');
    return search([detail(1)]);
  });
  const report = await client.dailyShippedOrders(101, cutoff);
  assert.equal(report.total, 1); assert.equal(report.shopee, 1);
});

test('a platform reference must still resolve to the exact internal order and company, not a similar order number', async () => {
  const searched = [];
  const client = new ShipXClient(config, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return reportWithReference();
    assert.equal(url.pathname, SEARCH_ENDPOINT);
    const reference = url.searchParams.get('searchText'); searched.push(reference);
    return reference === 'PLATFORM-1' ? search([detail(99, { platformOrderId: 'PLATFORM-1' })]) : search([detail(1)]);
  });
  assert.equal((await client.dailyShippedOrders(101, cutoff)).total, 1);
  assert.deepEqual(searched, ['PLATFORM-1','1']);
});

test('marketplace entries can use verified V2 details if neither search reference finds an order', async () => {
  const client = new ShipXClient(config, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return reportWithReference();
    if (url.pathname === SEARCH_ENDPOINT) return search(null);
    assert.equal(url.pathname, '/api/v2/Order/1/detail'); return Response.json({ data: detail(1) });
  });
  assert.equal((await client.dailyShippedOrders(101, cutoff)).total, 1);
});

test('ambiguous, malformed and incomplete search results never become customer totals', async () => {
  const examples = [
    [() => search([detail(1, { companyId: null })]), 'missing_company_id'],
    [() => search([detail(1), detail(1)]), 'search_identity_ambiguous'],
    [() => search([detail(1, { expressDelivery: 'true' })]), 'invalid_express_flag'],
    [() => Response.json({ data: {} }), 'search_response_not_verified'],
    [() => search([], false, 9), 'search_response_not_verified'],
  ];
  for (const [response, diagnostic] of examples) {
    const client = new ShipXClient(config, async url => {
      if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return reportWithReference();
      assert.equal(url.pathname, SEARCH_ENDPOINT); return response();
    });
    await assert.rejects(client.dailyShippedOrders(101, cutoff), { reason: 'shipping_order_access_not_verified', endpoint: SEARCH_ENDPOINT, diagnostic });
  }
});

test('mixed-company scans exclude only exact foreign orders through detail and scoped search', async () => {
  for (const withReference of [false, true]) {
    const calls = [];
    const client = new ShipXClient(config, async url => {
      calls.push(url.pathname);
      if (url.pathname === SHIPPING_HISTORY_ENDPOINT) {
        assert.equal(url.searchParams.get('companyId'), '14');
        const value = batch([10, 20], { companyId: 14 });
        if (withReference) value.items.forEach(item => item.platformOrderId = 'PLATFORM-' + item.orderId);
        return Response.json({ data: { batches: [value] } });
      }
      let id;
      if (withReference) {
        assert.equal(url.pathname, SEARCH_ENDPOINT);
        assert.equal(url.searchParams.get('companyIds'), '14');
        id = Number(url.searchParams.get('searchText').replace('PLATFORM-', ''));
      } else {
        assert(url.pathname.endsWith('/detail'));
        id = Number(url.pathname.split('/').at(-2));
      }
      const order = detail(id, { companyId: id === 20 ? 15 : 14,
        platformOrderId: id === 20 ? 'FOREIGN-PRIVATE-ORDER' : 'OWNED-ORDER', customerPhone: 'PRIVATE' });
      return withReference ? search([order]) : Response.json({ data: order });
    });
    const report = await client.dailyShippedOrders(14, cutoff);
    assert.equal(report.total, 1); assert.equal(report.shopee, 1);
    assert.deepEqual(report.orders.map(order => order.orderNo), ['OWNED-ORDER']);
    assert.doesNotMatch(JSON.stringify(report), /FOREIGN|PRIVATE|companyId/);
    assert.equal(calls.length, 3, 'No fallback or extra request for a confirmed foreign order');
  }
});

test('an unverified owner or a foreign detail for a different internal ID still blocks completion', async () => {
  for (const changes of [{ companyId: null }, { companyId: '15' }, { companyId: 0 },
    { companyId: 15, orderId: 99 }, { companyId: 15, orderId: null }]) {
    const client = new ShipXClient(config, async url => {
      if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return history([1]);
      if (url.pathname === SEARCH_ENDPOINT) return search([]);
      return Response.json({ data: detail(1, changes) });
    });
    await assert.rejects(client.dailyShippedOrders(101, cutoff), { reason: 'shipping_order_access_not_verified' });
  }
});

test('the same scan item is included only in its actual owning company report', async () => {
  const client = new ShipXClient(config, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return history([20], { companyId: Number(url.searchParams.get('companyId')) });
    assert.equal(url.pathname, '/api/v2/Order/20/detail');
    return Response.json({ data: detail(20, { companyId: 15 }) });
  });
  assert.equal((await client.dailyShippedOrders(14, cutoff)).total, 0);
  const ownerReport = await client.dailyShippedOrders(15, cutoff);
  assert.equal(ownerReport.total, 1); assert.deepEqual(ownerReport.orders.map(order => order.orderNo), ['ORDER-20']);
});

test('a missing detail and an empty search fail explicitly instead of returning a zero or partial summary', async () => {
  const client = new ShipXClient(config, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return history([1]);
    if (url.pathname.endsWith('/detail')) return Response.json({ data: null });
    return search([]);
  });
  await assert.rejects(client.dailyShippedOrders(101, cutoff), { reason: 'shipping_order_access_not_verified', diagnostic: 'search_order_not_found' });
});

test('permission rejections are never retried through another detail API', async () => {
  for (const [status, withReference] of [[401,true],[403,true],[401,false],[403,false]]) {
    const client = new ShipXClient(config, async url => {
      if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return withReference ? reportWithReference() : history([1]);
      assert.equal(url.pathname, withReference ? SEARCH_ENDPOINT : '/api/v2/Order/1/detail'); return new Response(null, { status });
    });
    await assert.rejects(client.dailyShippedOrders(101, cutoff), { endpoint: withReference ? SEARCH_ENDPOINT : '/api/v2/Order/1/detail', statusCode: status });
  }
});

test('a missing V2 detail route can use verified scoped search instead of breaking the whole report', async () => {
  const client = new ShipXClient(config, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return history([1]);
    if (url.pathname.endsWith('/detail')) return new Response(null, { status: 404 });
    assert.equal(url.pathname, SEARCH_ENDPOINT); return search([detail(1)]);
  });
  assert.equal((await client.dailyShippedOrders(101, cutoff)).total, 1);
});

test('search pagination is bounded and abortable, and a later exact match is verified before use', async () => {
  const pages = [];
  const client = new ShipXClient(config, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return reportWithReference();
    assert.equal(url.pathname, SEARCH_ENDPOINT); const page = Number(url.searchParams.get('pageNumber')); pages.push(page);
    return search(page === 1 ? [detail(99)] : [detail(1)], page === 1, page);
  });
  assert.equal((await client.dailyShippedOrders(101, cutoff)).total, 1); assert.deepEqual(pages, [1,2]);
  let count = 0;
  const unbounded = new ShipXClient(config, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return reportWithReference();
    count++; return search([], true, Number(url.searchParams.get('pageNumber')));
  });
  await assert.rejects(unbounded.dailyShippedOrders(101, cutoff), { diagnostic: 'search_limit' }); assert.equal(count, 5);
});

test('missing current status from the search API stays an explicit error with its real endpoint', async () => {
  const client = new ShipXClient(config, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return reportWithReference();
    assert.equal(url.pathname, SEARCH_ENDPOINT); return search([detail(1, { status: null })]);
  });
  await assert.rejects(client.dailyShippedOrders(101, cutoff), { reason: 'shipping_order_status_not_verified', endpoint: SEARCH_ENDPOINT, diagnostic: 'missing_status' });
});
