const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient, SHIPPING_ENDPOINT } = require('../src/shipx');
const { parseCommand, interpret } = require('../src/intent');
const { answerCommand } = require('../src/bot');
const { helpReply, choiceByKey, addQuickReplies } = require('../src/menus');

const groupId = 'C' + '1'.repeat(32);
const dates = ['2026-12-08', '2026-12-07', '2026-12-06'];

function setup(t) {
  // It is already December 8 in Bangkok while UTC is still December 7.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-08T00:15:00+07:00') });
  const store = new Store(':memory:');
  store.seedDemo();
  t.after(() => store.close());
  const requested = [];
  const shipx = new ShipXClient({ shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'synthetic-key' }, async (url, options) => {
    assert.equal(url.pathname, SHIPPING_ENDPOINT);
    const filter = JSON.parse(options.body);
    const date = filter.startDate.slice(0, 10);
    assert.deepEqual(filter.companyIds, [101]);
    assert.equal(filter.startDate, date + 'T00:00:00+07:00');
    assert.equal(filter.endDate, date + 'T13:59:59.999+07:00');
    assert.equal(filter.shippingStartDate, undefined);
    requested.push(date);
    return Response.json({ data: { items: [{ companyId: 101, orderId: Number(date.replaceAll('-', '')),
      orderDate: date + 'T00:05:00+07:00', status: 2002 }], totalCount: 1, pageNumber: 1, pageSize: 100 } });
  });
  const ask = text => answerCommand({ store, shipx, groupId, text });
  return { store, requested, ask };
}

test('monitor questions bind the local default period and honor explicit dates even when AI selects a different tool', async () => {
  for (const [question, period] of [
    ['มอนิเตอร์', { days: 3 }],
    ['มอนิเตอร์ออเดอร์', { days: 3 }],
    ['ขอดูมอนิเตอร์ออเดอร์หน่อยครับ', { days: 3 }],
    ['monitor orders', { days: 3 }],
    ['มอนิเตอร์ออเดอร์วันนี้', { days: 1 }],
    ['มอนิเตอร์วันนี้', { days: 1 }],
    ['ขอดูมอนิเตอร์ออเดอร์ของวันนี้', { days: 1 }],
    ['monitor orders today', { days: 1 }],
    ['มอนิเตอร์ออเดอร์เมื่อวาน', { days: 1, offset: 1 }],
  ]) {
    const expected = { type: 'overview', ...period };
    assert.deepEqual(parseCommand(question), expected, question);
    assert.deepEqual(await interpret(question, async () => 'shipping'), expected, question);
  }
});

test('unspecified monitor reads three Bangkok order dates and today reads only the current date', async t => {
  const { requested, ask } = setup(t);
  const overview = await ask('มอนิเตอร์ออเดอร์');
  assert.deepEqual(requested.sort(), [...dates].sort());
  for (const day of ['08/12/2026', '07/12/2026', '06/12/2026']) assert(overview.text.includes(day), day);
  assert.doesNotMatch(overview.text, /05\/12\/2026/);
  requested.length = 0;
  const today = await ask('มอนิเตอร์ออเดอร์วันนี้');
  assert.deepEqual(requested, [dates[0]]);
  assert.match(today.text, /08\/12\/2026/);
  assert.doesNotMatch(today.text, /07\/12\/2026|06\/12\/2026/);
});

test('the undated monitor card uses three days while the explicitly today Quick Reply retains one day', async t => {
  const { store, requested, ask } = setup(t), group = store.group(groupId);
  const reply = addQuickReplies(helpReply(store, group), store, group);
  const card = reply.message.contents.footer.contents.find(node => node.action?.label === 'มอนิเตอร์ออเดอร์');
  const cardChoice = choiceByKey(store.botAction(card.action.data, groupId));
  await ask(cardChoice.command);
  assert.deepEqual(requested.sort(), [...dates].sort());
  requested.length = 0;
  const quick = reply.message.quickReply.items.find(item => item.action.label === '📦 Order').action;
  assert.match(quick.displayText, /วันนี้/);
  const quickChoice = choiceByKey(store.botAction(quick.data, groupId));
  await ask(quickChoice.command);
  assert.deepEqual(requested, [dates[0]]);
});
