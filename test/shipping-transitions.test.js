const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient, SHIPPING_ENDPOINT } = require('../src/shipx');
const { SHIPPING_HISTORY_ENDPOINT, batch, history, detail, event, timeline } = require('./fixtures/shipping-history');
const { renderShippingReport, shippedReportLink } = require('../src/shipping-report');
const cutoff = new Date('2026-12-03T18:00:00+07:00');
const config = { shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'fake', origin: 'https://bot.example.test' };
const groupId = 'C' + '1'.repeat(32);
function fixture({ ids = [1], batches, orders = {}, events = {} } = {}) {
  const calls = [];
  const client = new ShipXClient(config, async (url, options) => {
    calls.push(url.pathname); assert.notEqual(url.pathname, SHIPPING_ENDPOINT, 'The whole company catalog must never be scanned');
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) {
      assert.equal(url.searchParams.get('companyId'), '101');
      assert.equal(url.searchParams.get('fromDate'), '2026-12-03T00:00:00+07:00');
      assert.equal(url.searchParams.get('toDate'), cutoff.toISOString());
      return batches ? Response.json({data:{batches}}) : history(ids);
    }
    const id = Number(url.pathname.split('/').at(-2));
    assert(ids.includes(id), 'An order outside the report was requested');
    if (url.pathname.endsWith('/detail')) return Response.json({data:detail(id,orders[id])});
    assert.equal(options.method,'GET');
    assert.equal(url.searchParams.get('sortDirection'),'desc'); assert.equal(url.searchParams.get('pageSize'),'100');
    assert(!url.searchParams.has('startDate')); assert(!url.searchParams.has('endDate'));
    const values = events[id] || [event()];
    return typeof values === 'function' ? values(url) : timeline(id,values);
  });
  return {client,calls};
}

test('uses only completed shipping-report entries, deduplicates orders and verifies ownership before reading their latest transition', async () => {
  const reportBatch = batch([1,2,2,3,4]); reportBatch.items[3].isCancelled=true; reportBatch.items[4].newStatus=2003;
  const f=fixture({ids:[1,2,3,4],batches:[reportBatch],orders:{2:{orderType:1,expressDelivery:true,customerPhone:'PRIVATE'}}});
  const report=await f.client.dailyShippedOrders(101,cutoff);
  assert.equal(report.total,2); assert.equal(report.shopee,1); assert.equal(report.b2b,1); assert.equal(report.b2bExpress,1);
  assert.equal(f.calls.length,5); assert.equal(report.basis,'history_latest_transition');
  assert.deepEqual(report.orders.map(row=>row.orderNo),['ORDER-1','ORDER-2']); assert.doesNotMatch(JSON.stringify(report),/PRIVATE/);
});

test('excludes a later re-entry on another day but keeps a later delivered status when the latest transit date matches', async () => {
  const f=fixture({ids:[1,2,3,4],events:{
    1:[event(2,{timestamp:'2026-12-04T10:00:00+07:00'}),event(1)],
    2:[event(2,{statusCode:4002,previousStatusCode:2005,timestamp:'2026-12-04T11:00:00+07:00'}),event(1)],
    3:[event(1,{timestamp:'2026-12-02T10:00:00+07:00'})],
    4:[event(1,{timestamp:'2026-12-03T18:00:00.001+07:00'})],
  }});
  const report=await f.client.dailyShippedOrders(101,cutoff);
  assert.deepEqual(report.orders.map(row=>row.orderNo),['ORDER-2']); assert.equal(report.total,1);
});

test('the Bangkok day and exact cutoff are applied to the latest timestamp, not its UTC date or ShippingDate', async () => {
  const f=fixture({ids:[1,2,3],orders:{1:{shippingDate:'2026-11-01',status:4002}},events:{
    1:[event(1,{timestamp:'2026-12-02T17:00:00Z'})],
    2:[event(1,{timestamp:'2026-12-03T11:00:00Z'})],
    3:[event(1,{timestamp:'2026-12-03T11:00:00.001Z'})],
  }});
  const report=await f.client.dailyShippedOrders(101,cutoff);
  assert.deepEqual(report.orders.map(row=>row.orderNo),['ORDER-1','ORDER-2']);
  assert.equal(report.orders[0].shippedAt,'2026-12-02T17:00:00Z');
});

test('latest-transit lookup reads every page, even when the first page already has a transit transition', async () => {
  const pages=[];
  const f=fixture({events:{1:url=>{
    const page=Number(url.searchParams.get('pageNumber'));pages.push(page);assert(page<=2);
    return timeline(1,page===1?Array.from({length:100},(_,i)=>event(i+1,{timestamp:'2026-12-02T10:00:00+07:00'})):[event(101)]);
  }}});
  assert.equal((await f.client.dailyShippedOrders(101,cutoff)).total,1);assert.deepEqual(pages,[1,2]);
});

test('malformed, cross-order and repeated latest histories fail closed', async () => {
  const examples=[
    ()=>timeline(2,[event()]),()=>timeline(1,null),()=>timeline(1,[event(),event()]),
    ...[null,'not-a-time','2026-02-30T10:00:00Z'].map(timestamp=>()=>timeline(1,[event(1,{timestamp})])),
    ()=>timeline(1,[event(1,{previousStatusCode:null})]),
  ];
  for(const value of examples){const f=fixture({events:{1:value}});await assert.rejects(f.client.dailyShippedOrders(101,cutoff));}
  const f=fixture({ids:[1,2],events:{2:()=>timeline(999,[event()])}});await assert.rejects(f.client.dailyShippedOrders(101,cutoff));
});

test('out-of-order and mixed-timezone events select the latest real transit timestamp instead of the first returned event', async () => {
  const f=fixture({events:{1:[
    event(1,{timestamp:'2026-12-02T23:00:00'}),
    event(2,{timestamp:'2026-12-03T08:00:00Z'}),
    event(3,{statusCode:4002,previousStatusCode:2005,timestamp:'2026-12-04T10:00:00'}),
    event(4,{timestamp:'2026-12-03T10:00:00'}),
    event(5,{timestamp:'2026-12-03T14:00:00+07:00'}),
  ]}});
  const report=await f.client.dailyShippedOrders(101,cutoff);
  assert.equal(report.total,1); assert.equal(report.orders[0].shippedAt,'2026-12-03T08:00:00Z');
});

test('a newer transit event on a later page excludes an order from the requested day regardless of API sorting', async () => {
  const pages=[];
  const f=fixture({events:{1:url=>{
    const page=Number(url.searchParams.get('pageNumber'));pages.push(page);
    return timeline(1,page===1?Array.from({length:100},(_,i)=>event(i+1)):[event(101,{timestamp:'2026-12-04T10:00:00'})]);
  }}});
  assert.equal((await f.client.dailyShippedOrders(101,cutoff)).total,0);assert.deepEqual(pages,[1,2]);
});

test('an incomplete or repeated later page cannot turn an earlier match into a complete shipping total', async () => {
  const repeated=fixture({events:{1:()=>timeline(1,Array.from({length:100},(_,i)=>event(i+1)))}});
  await assert.rejects(repeated.client.dailyShippedOrders(101,cutoff),{reason:'order_history_event_not_verified'});
  const oversized=fixture({events:{1:()=>timeline(1,Array.from({length:101},(_,i)=>event(i+1)))}});
  await assert.rejects(oversized.client.dailyShippedOrders(101,cutoff),{reason:'order_history_not_verified'});
});

test('timezone-less ShipX timestamps use Thai time, preserving midnight, fractional seconds and cutoff boundaries', async () => {
  const f=fixture({ids:[1,2,3,4,5],events:{
    1:[event(1,{timestamp:'2026-12-03T00:00:00.0000000'})],
    2:[event(1,{timestamp:'2026-12-03T18:00:00.0000000'})],
    3:[event(1,{timestamp:'2026-12-03T18:00:00.001'})],
    4:[event(1,{timestamp:'2026-12-02T23:59:59.9999999'})],
    5:[event(1,{timestamp:'2026-12-03T12:00:00Z'})],
  }});
  const report=await f.client.dailyShippedOrders(101,cutoff);
  assert.deepEqual(report.orders.map(row=>row.orderNo),['ORDER-1','ORDER-2']);
  assert.equal(report.orders[0].shippedAt,'2026-12-03T00:00:00.0000000+07:00');
  assert.equal(report.orders[1].shippedAt,'2026-12-03T18:00:00.0000000+07:00');
});

test('unrelated events without times cannot block a valid transit report, while a missing real transit time remains an explicit error', async () => {
  const f=fixture({events:{1:[
    event(4,{statusCode:4002,previousStatusCode:2005,timestamp:null}),
    event(3,{eventType:'PACKED_STATUS_PRESERVED',timestamp:'not-a-time'}),
    event(2,{previousStatusCode:2005,timestamp:null}),
    event(1,{timestamp:'2026-12-03T10:00:00'}),
  ]}});
  assert.equal((await f.client.dailyShippedOrders(101,cutoff)).total,1);
  for(const [timestamp,diagnostic]of [[null,'missing_timestamp'],[123,'timestamp_not_string'],['2026-02-30T10:00:00','invalid_timestamp_format']]){
    const bad=fixture({events:{1:[event(1,{timestamp})]}});
    await assert.rejects(bad.client.dailyShippedOrders(101,cutoff),{reason:'shipping_transition_time_not_verified',diagnostic});
  }
});

test('wrong-company detail is rejected before its history, and invalid batches never become zero totals', async () => {
  const f=fixture({orders:{1:{companyId:202}}});
  await assert.rejects(f.client.dailyShippedOrders(101,cutoff),{reason:'shipping_order_access_not_verified'});
  assert(!f.calls.some(path=>path.includes('status-history')));
  for(const value of [batch([1],{companyId:202}),batch([1],{dateCreated:'invalid'}),batch([1],{items:[{orderId:1,previousStatus:2003,newStatus:2004,isCancelled:'false'}]}),batch([-1])]){
    const bad=fixture({batches:[value]});await assert.rejects(bad.client.dailyShippedOrders(101,cutoff));
  }
});

test('missing batch items are loaded once, and an empty valid report needs no per-order API calls', async () => {
  let details=0;
  const client=new ShipXClient(config,async url=>{
    if(url.pathname===SHIPPING_HISTORY_ENDPOINT)return history([1],{items:null});
    if(url.pathname===SHIPPING_HISTORY_ENDPOINT+'/1'){details++;return Response.json({data:batch([1])});}
    if(url.pathname.endsWith('/detail'))return Response.json({data:detail(1)});
    return timeline(1,[event()]);
  });
  assert.equal((await client.dailyShippedOrders(101,cutoff)).total,1);assert.equal(details,1);
  const empty=fixture({ids:[],batches:[]});assert.equal((await empty.client.dailyShippedOrders(101,cutoff)).total,0);assert.equal(empty.calls.length,1);
});

test('detail and latest-timeline requests are bounded to eight concurrent orders and honor cancellation', async () => {
  let active=0,peak=0,calls=0;
  const client=new ShipXClient(config,async url=>{
    calls++;if(url.pathname===SHIPPING_HISTORY_ENDPOINT)return history(Array.from({length:19},(_,i)=>i+1));
    active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,3));active--;
    const id=Number(url.pathname.split('/').at(-2));return url.pathname.endsWith('/detail')?Response.json({data:detail(id)}):timeline(id,[event()]);
  });
  assert.equal((await client.dailyShippedOrders(101,cutoff)).total,19);assert(peak>1&&peak<=8);assert.equal(calls,39);
  const stop=new AbortController();stop.abort();await assert.rejects(client.dailyShippedOrders(101,cutoff,stop.signal),{name:'AbortError'});assert.equal(calls,39);
});

test('detail links retain the exact latest transit timestamp used in the filtered total', async t => {
  const store=new Store(':memory:');store.seedDemo();t.after(()=>store.close());
  const f=fixture({events:{1:[event(2,{timestamp:'2026-12-03T11:00:00+07:00'}),event(1)]}});
  const report=await f.client.dailyShippedOrders(101,cutoff);
  const url=shippedReportLink(store,store.group(groupId),report,'18:00',config.origin,cutoff.getTime(),'reply');
  const saved=store.shippingReport(new URL(url).hash.slice(1),cutoff.getTime());
  assert.equal(saved.orders.items[0].shippedAt,'2026-12-03T11:00:00+07:00');
  assert.match(renderShippingReport(saved),/กำลังขนส่งล่าสุด/);assert.equal(saved.orders.items.length,report.total);
});
