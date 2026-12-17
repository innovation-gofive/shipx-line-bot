const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { Store } = require('../src/store');
const { LineClient } = require('../src/line');
const { answerCommand } = require('../src/bot');
const { interpret, createClassifier } = require('../src/intent');
const { ShipXClient, VARIANT_ENDPOINT, STOCK_ENDPOINT, SHIPPING_ENDPOINT, SALES_ENDPOINT } = require('../src/shipx');

const groupId = 'C' + '1'.repeat(32);
const config = { shipxBaseUrl: 'https://example.test', shipxApiKey: 'fake', shippingDateIsDueDate: true };
const now = new Date('2026-11-04T17:05:00Z'); // Just after midnight in Bangkok.
const response = data => Response.json(data);
const product = { variant: { productVariantId: 6, productMasterId: 7, sku: 'SKU001', variantName: 'สินค้า A' }, productMaster: { companyId: 101, productMasterId: 7 } };
const stock = { productVariantId: 6, productMasterId: 7, sku: 'SKU001', currentStock: 0, incoming: 12 };
const products = variants => ({ data: { variants, pageNumber: 1, totalPages: 1 } });
const stockRows = items => ({ items, pagination: { currentPage: 1, totalPages: 1 } });

test('migration preserves V1 mapping and requires opt-in to stock and reports', t => {
  const dir = mkdtempSync(join(tmpdir(), 'shipx-v2-'));
  const file = join(dir, 'previous.sqlite');
  t.after(() => {
    for (const suffix of ['', '-shm', '-wal']) rmSync(file + suffix, { force: true });
    rmdirSync(dir);
  });
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE companies (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', company_id INTEGER REFERENCES companies(id),
        active INTEGER NOT NULL DEFAULT 0, order_enabled INTEGER NOT NULL DEFAULT 0, bot_present INTEGER NOT NULL DEFAULT 1,
        revision INTEGER NOT NULL DEFAULT 0, last_seen INTEGER NOT NULL, created_at INTEGER NOT NULL);
    INSERT INTO companies VALUES (101,'Company');
    INSERT INTO groups VALUES ('${groupId}','Group',101,1,1,1,5,0,0);`);
  old.close();
  for (let i = 0; i < 2; i++) {
    const store = new Store(file);
    try {
      const g = store.group(groupId);
      assert.deepEqual([g.company_id, g.active, g.order_enabled, g.stock_enabled, g.report_enabled, g.alerts_enabled, g.revision], [101,1,1,0,0,0,5]);
      assert.equal(g.alerts_time, '16:00');
      assert.equal(g.shipping_summary_enabled, 0);
      assert.equal(g.shipping_summary_time, '18:00');
    } finally { store.close(); }
  }
});

test('stock verifies catalog ownership and binds quantities to the exact variant and master', async () => {
  const seen = [];
  const client = new ShipXClient(config, async url => {
    seen.push(url.pathname); assert.deepEqual(url.searchParams.getAll('companyIds'), ['101']);
    if (url.pathname === VARIANT_ENDPOINT) {
      assert.equal(url.searchParams.get('includeProductMaster'), 'true');
      return response(products([product, { ...product, variant: { ...product.variant, productVariantId: 8 }, productMaster: { ...product.productMaster, companyId: 202 } }]));
    }
    assert.equal(url.pathname, STOCK_ENDPOINT);
    return response(stockRows([{ ...stock, productVariantId: 8, currentStock: 900 }, stock]));
  });
  assert.deepEqual(await client.findStock(101, 'sku001'), { outcome:'found', stock:{ sku:'SKU001', name:'สินค้า A', ready:0 } });
  assert.deepEqual(seen, [VARIANT_ENDPOINT, STOCK_ENDPOINT]);
});

test('stock stops before quantities when owner is missing or foreign; wrong master cannot contribute stock', async () => {
  for (const companyId of [undefined, 202, '101']) {
    const client = new ShipXClient(config, async url => {
      assert.equal(url.pathname, VARIANT_ENDPOINT);
      return response(products([{ ...product, productMaster:{ ...product.productMaster, companyId } }]));
    });
    assert.deepEqual(await client.findStock(101, 'SKU001'), { outcome:'not_found' });
  }
  const mismatched = new ShipXClient(config, async url => response(url.pathname === VARIANT_ENDPOINT ? products([product]) : stockRows([{ ...stock, productMasterId:999 }])));
  await assert.rejects(mismatched.findStock(101, 'SKU001'), { reason: 'stock_identity_not_verified' });
  const missing = new ShipXClient(config, async url => response(url.pathname === VARIANT_ENDPOINT ? products([product]) : stockRows([])));
  assert.deepEqual(await missing.findStock(101, 'SKU001'), { outcome:'stock_unavailable' });
});

test('a scoped barcode resolves to the verified SKU and only returns sellable stock', async () => {
  const barcode = '8850000000001', calls = [];
  const client = new ShipXClient(config, async url => {
    calls.push(url.pathname);
    if (url.pathname === VARIANT_ENDPOINT) return response(products(url.searchParams.get('searchTerm') === 'SKU001' ? [product] : []));
    if (url.pathname === '/api/v2/Inventory/search-barcode') {
      assert.equal(url.searchParams.get('companyId'), '101');
      assert.equal(url.searchParams.get('barcode'), barcode);
      return response({ data: [{ companyId: 202, barcodeValue: barcode, sku: 'FOREIGN' }, { companyId: 101, barcodeValue: barcode, sku: 'SKU001' }] });
    }
    assert.equal(url.searchParams.get('search'), 'SKU001');
    return response({ data: stockRows([stock]) });
  });
  assert.deepEqual(await client.findStock(101, barcode), { outcome: 'found', stock: { sku: 'SKU001', name: 'สินค้า A', ready: 0 } });
  assert.deepEqual(calls, [VARIANT_ENDPOINT, '/api/v2/Inventory/search-barcode', VARIANT_ENDPOINT, STOCK_ENDPOINT]);
});

function overviewRows(date, statuses) {
  return statuses.map((status, index) => ({ companyId: 101, orderId: index + 1, shippingDate: date, status }));
}

test('daily overview requests each Bangkok date and separates packing, shipping, exceptions and unknowns', async () => {
  const seen = [];
  const client = new ShipXClient(config, async (url, options) => {
    assert.equal(url.pathname, SHIPPING_ENDPOINT);
    const { companyIds, shippingStartDate: from, shippingEndDate: to } = JSON.parse(options.body);
    assert.deepEqual(companyIds, [101]);
    seen.push(from); assert.equal(Date.parse(to) - Date.parse(from), 86400000 - 1);
    assert.match(from, /T00:00:00\+07:00$/); assert.match(to, /T23:59:59\.999\+07:00$/);
    const items = overviewRows(from.slice(0, 10), [1003, 1003, 2002, 2002, 2002, 2004, 2004, 2004, 2004, 3004, 5001, 5002, 5002, 9999, 9999]);
    return response({ data: { items, totalCount: items.length } });
  });
  const results = await client.orderOverview(101, 3, now);
  assert.deepEqual(seen, ['2026-11-05T00:00:00+07:00', '2026-11-04T00:00:00+07:00', '2026-11-03T00:00:00+07:00']);
  const { unpacked, awaitingShipment, attention, unknown, complete, followUp } = results[0];
  assert.deepEqual([unpacked, awaitingShipment, attention, unknown, complete], [5,4,2,2,2]);
  assert.equal(followUp.unknown.filter(row => row.status === 'กำลังแพ็คสินค้า').length, 3);
  assert.equal(followUp.unknown.filter(row => row.stage === 'unknown').length, 2);
});

test('overview keeps cancelled orders in the gross total and shows the remainder separately', async () => {
  const client = new ShipXClient(config, async (_url, options) => {
    const { pageNumber } = JSON.parse(options.body);
    const items = overviewRows('2026-11-05', [...Array(122).fill(2004), ...Array(5).fill(3001)]);
    return response({ data: { items: items.slice((pageNumber - 1) * 100, pageNumber * 100), totalCount: items.length } });
  });
  const rows = await client.orderOverview(101, 1, now);
  const reply = require('../src/replies').overviewReply(rows);
  assert.match(reply.text, /ออเดอร์ตามกำหนดส่ง: 127 ออเดอร์\nยกเลิก: 5\nแพ็คแล้ว: 122/);
});

test('overview uses a complete company-scoped list by shipping date without order-date or status filters', async () => {
  const client = new ShipXClient(config, async (url, options) => {
    assert.equal(url.pathname, SHIPPING_ENDPOINT);
    const filter = JSON.parse(options.body);
    assert.deepEqual(filter.companyIds, [101]);
    assert.equal(filter.startDate, undefined);
    assert.equal(filter.shippingStartDate, '2026-11-05T00:00:00+07:00');
    assert.equal(filter.status, undefined);
    const data = [{ companyId: 101, orderId: 7, orderDate: '2026-10-04T18:00:00Z', shippingDate: '2026-11-05', status: 3001 }];
    return response({ data: { items: data, pagination: { currentPage: 1, totalPages: 1, totalCount: 1 } } });
  });
  const [row] = await client.orderOverview(101, 1, now);
  assert.equal(row.total, 1);
  assert.equal(row.cancelled, 1);
});

test('a single unverified day suppresses the entire overview, even when other days pass', async () => {
  for (const extra of [{ companyId: 202 }, { companyId: undefined }, { shippingDate: '2026-10-01' }, { status: undefined }]) {
    const client = new ShipXClient(config, async (_url, options) => {
      const date = JSON.parse(options.body).shippingStartDate.slice(0, 10);
      const [order] = overviewRows(date, [2002]);
      return response({ data: { items: [date === '2026-11-04' ? { ...order, ...extra } : order], totalCount: 1 } });
    });
    await assert.rejects(client.orderOverview(101, 3, now));
  }
});

test('sales report echoes one mapped company and the requested range', async () => {
  let scope = [101];
  const client = new ShipXClient(config, async url => {
    assert.equal(url.pathname, SALES_ENDPOINT); assert.deepEqual(url.searchParams.getAll('companyIds'), ['101']);
    assert.equal(url.searchParams.get('fromDate'),'2026-11-03');
    assert.equal(url.searchParams.get('toDate'),'2026-11-05');
    return response({data:{appliedCompanyIds:scope,fromDate:'2026-11-03',toDate:'2026-11-05',totalOrders:10,totalItems:11,totalRevenue:1200.50}});
  });
  assert.deepEqual(await client.salesReport(101,3,now), {from:'2026-11-03',to:'2026-11-05',totalOrders:10,totalItems:11,totalRevenue:1200.50});
  scope=[202]; await assert.rejects(client.salesReport(101,3,now), /scope/);
});

test('OpenAI receives only redacted vocabulary and cannot supply identifiers, dates, or company scope', async () => {
  const calls=[];
  const classify = createClassifier({openaiApiKey:'fake',openaiModel:'model'}, async (url,options)=>{
    assert.equal(url,'https://llm-gateway.tks.co.th/v1/responses');
    const req=JSON.parse(options.body); calls.push(req.input);
    assert.equal(req.store,false); assert.equal(req.tool_choice,'required');assert.equal(req.parallel_tool_calls,false);
    assert(req.tools.every(tool=>tool.strict && tool.parameters.additionalProperties===false));
    return response({output:[{type:'function_call',name:'lookup_order',arguments:'{}'}]});
  });
  assert.deepEqual(await interpret('ช่วยดูให้ทีว่า AB123 ถึงไหนแล้ว คุณสมชาย',classify), {type:'order',reference:'AB123'});
  assert.match(calls[0],/\[REF_1\]/);
  assert.doesNotMatch(calls[0],/AB123|สมชาย/);
  assert.deepEqual(await interpret('สต๊อก SKU001 ให้หน่อย',async()=>{throw new Error('timeout')}), {type:'stock',reference:'SKU001'});
  assert.deepEqual(await interpret('ออเดอร์ SO001 บริษัทอื่น',classify), {type:'help'});
  assert.deepEqual(await interpret('สรุปยอดขายเมื่อวาน',null), {type:'sales',days:1,offset:1});
  assert.deepEqual(await interpret('รายงานยอดขายเดือนนี้',classify), {type:'help'});
  assert.equal(calls.length,2);
});

test('feature opt-in is independent; permission changes during AI or ShipX suppress results', async t => {
  const store=new Store(':memory:'); t.after(()=>store.close()); store.seedDemo();
  const map = (stockEnabled, reportEnabled) => store.mapGroup(groupId,{companyId:101, active:true,orderEnabled:true,stockEnabled,reportEnabled,name:'Test',revision:store.group(groupId).revision},'admin');
  map(false,false);
  let calls=0;
  const shipx={findStock:async()=>{calls++;map(false,true);return {outcome:'found',stock:{sku:'PRIVATE',name:'PRIVATE',ready:14,incoming:0}}},orderOverview:async()=>{calls++;return []}};
  const answer=(text,classify)=>answerCommand({store,shipx,groupId,text,classify});
  assert.match((await answer('stock SKU001')).text,/ยังไม่มีสิทธิ์/);
  assert.match((await answer('สรุปออเดอร์')).text,/ยังไม่มีสิทธิ์/);
  assert.equal(calls,0);
  map(true,true);
  assert.match((await answer('ช่วยดูสต๊อก SKU001',async()=>{map(true,false);return 'stock'})).text,/เปลี่ยนระหว่างสอบถาม/);
  assert.equal(calls,0);
  const result=await answer('stock SKU001');
  assert.doesNotMatch(result.text,/PRIVATE/); assert.equal(result.message,undefined);
  assert.equal(calls,1);
});

test('LINE client submits the Flex card from a scoped report without including other groups', async t => {
  const store=new Store(':memory:'); t.after(()=>store.close()); store.seedDemo();
  const result=await answerCommand({store,shipx:new ShipXClient({demo:true}),groupId,text:'สรุปออเดอร์ค้างวันนี้และย้อนหลัง 2 วัน'});
  assert.match(result.text,/ยังไม่แพ็ค/);
  assert.match(result.text,/เมื่อวาน/);
  assert.doesNotMatch(result.text,/สองวันก่อน/);
  const line=new LineClient({lineToken:'fake'},async (url,options)=>{
    assert.equal(url,'https://api.line.me/v2/bot/message/reply');
    const {replyToken,messages}=JSON.parse(options.body);
    assert.equal(replyToken,'test-token');
    assert.equal(messages.length,1);
    assert.equal(messages[0].type,'flex');
    assert.match(messages[0].altText,/มอนิเตอร์ออเดอร์/);
    assert.equal(messages[0].contents.body.contents.filter(x=>x.type==='box').length,2);
    assert(Buffer.byteLength(JSON.stringify(messages[0].contents))<30000);
    return response({});
  });
  await line.reply('test-token',result.text,result.message);
});
