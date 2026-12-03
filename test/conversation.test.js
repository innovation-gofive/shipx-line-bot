const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { answerCommand } = require('../src/bot');
const { ShipXClient } = require('../src/shipx');
const { shipxAuth } = require('../src/shipx-auth');
const { loadConfig } = require('../src/config');

const groupId = 'C' + '1'.repeat(32), secondGroupId = 'C' + '2'.repeat(32);
const userId = 'U' + 'a'.repeat(32), otherUser = 'U' + 'b'.repeat(32);

function setup(t) {
  const store = new Store(':memory:');
  store.seedDemo();
  t.after(() => store.close());
  const ask = (text, extra) => answerCommand({ store, shipx: {}, groupId, actor: userId, text, ...extra });
  return { store, ask };
}

test('named user memory is isolated by LINE user and company, and cleared on request', async t => {
  const { store, ask } = setup(t);
  assert.match((await ask('ผมชื่อรอนนะครับ')).text, /คุณรอน/);
  assert.match((await ask('ผมชื่ออะไร')).text, /คุณชื่อรอน/);
  assert.match((await ask('จำชื่อผมได้ไหม')).text, /คุณชื่อรอน/);
  assert.match((await ask('สวัสดีครับ')).text, /คุณรอน/);
  assert.match((await ask('จำชื่อผมได้ไหม', { actor: otherUser })).text, /ยังไม่มีชื่อ/);
  store.mapGroup(secondGroupId, { companyId: 202, active: true, orderEnabled: true, name: 'Second', revision: store.group(secondGroupId).revision }, 'admin');
  assert.match((await ask('ผมชื่ออะไร', { groupId: secondGroupId })).text, /ยังไม่มีชื่อ/);
  await ask('ลืมชื่อผมด้วย');
  assert.match((await ask('ผมชื่ออะไร')).text, /ยังไม่มีชื่อ/);
  await ask('เรียกผมว่ารอน');
  store.mapGroup(groupId, { companyId: 101, active: false, orderEnabled: true, name: 'First', revision: store.group(groupId).revision }, 'admin');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM user_profiles').get().n, 0);
});

test('persona handles identity, age and permitted capabilities without ShipX or AI calls', async t => {
  const { store, ask } = setup(t);
  const classify = async () => assert.fail('conversation called AI');
  assert.match((await ask('คุณชื่ออะไร', { classify })).text, /Shiny ค่ะ/);
  assert.doesNotMatch((await ask('สวัสดีครับ', { classify })).text, /ครับ|ผม/);
  assert.match((await ask('อายุเท่าไหร่ครับ', { classify })).text, /ไม่มีอายุแบบคน/);
  const group = store.group(groupId);
  store.mapGroup(groupId, { companyId: 101, active: true, orderEnabled: true, name: 'Order only', revision: group.revision }, 'admin');
  const reply = await ask('ตอบอะไรได้บ้าง', { classify });
  assert.match(reply.text, /สถานะออเดอร์/);
  assert.doesNotMatch(reply.text, /สต๊อก|ยอดขาย/);
});

test('introductions and company-scope questions use only the current mapped company without AI or ShipX', async t => {
  const { store, ask } = setup(t), company = store.group(groupId).company_name;
  const classify = () => assert.fail('Company identity must not call AI');
  const shipx = new Proxy({}, { get: () => assert.fail('Company identity must not call ShipX') });
  const questions = ['แนะนำตัว', 'ตอบอะไรได้บ้าง', 'ข้อมูลนี้เป็นข้อมูลของบริษัทอะไร', 'ข้อมูลนี้เป็นของบริษัทอะไรครับ',
    'ข้อมูลที่คุณตอบเป็นของบริษัทไหน', 'ข้อมูลของบริษัทอะไร', 'ข้อมูลนี้ของใคร', 'กลุ่มนี้ผูกกับบริษัทอะไร',
    'กลุ่มนี้เป็นของบริษัทไหน', 'ตอนนี้ตอบข้อมูลให้บริษัทไหน', 'ชื่อบริษัทอะไร', 'which company is this data for', 'whose data is this'];
  for (const text of questions) {
    const reply = await ask(text, { classify, shipx });
    assert(reply.text.includes(company), text); assert.match(reply.text, /จ้าาา$/);
    assert.equal(store.audits()[0].action, 'bot.conversation');
  }
  assert.equal(store.support.counts().pending, 0);
});

test('company names stay isolated between groups and reflect remapping instead of previous replies', async t => {
  const { store, ask } = setup(t), original = store.group(groupId).company_name;
  store.mapGroup(secondGroupId, { companyId: 202, active: true, orderEnabled: true, name: 'Group name is not the company', revision: store.group(secondGroupId).revision }, 'admin');
  const expected = store.group(secondGroupId).company_name;
  const other = await ask('ข้อมูลนี้เป็นของบริษัทอะไร', { groupId: secondGroupId });
  assert(other.text.includes(expected)); assert(!other.text.includes(original)); assert(!other.text.includes('Group name is not the company'));
  store.mapGroup(secondGroupId, { companyId: 202, active: false, orderEnabled: true, name: 'Disabled', revision: store.group(secondGroupId).revision }, 'admin');
  store.mapGroup(groupId, { companyId: 202, active: true, orderEnabled: true, name: 'Remapped', revision: store.group(groupId).revision }, 'admin');
  const remapped = await ask('ข้อมูลนี้เป็นของบริษัทอะไร');
  assert(remapped.text.includes(expected)); assert(!remapped.text.includes(original));
  const disabled = await ask('ข้อมูลนี้เป็นของบริษัทอะไร', { groupId: secondGroupId });
  assert.match(disabled.text, /ยังไม่ได้เปิดใช้งาน/); assert(!disabled.text.includes(expected));
});

test('missing company names are explicit and user-supplied company overrides are never used as the answer', async t => {
  const { store, ask } = setup(t), { conversationReply } = require('../src/conversation');
  const group = { ...store.group(groupId), company_name: null, name: 'Wrong customer company' };
  const missing = conversationReply({ text: 'ข้อมูลนี้เป็นของบริษัทอะไร', group, store });
  assert.match(missing, /ยังยืนยันชื่อบริษัท.*แอดมินตรวจ/); assert(!missing.includes(group.name));
  const reply = await ask('ข้อมูลนี้เป็นของบริษัทอะไร companyId=202', { classify: () => assert.fail('Override must not call AI') });
  assert(!reply.text.includes('บริษัท สยามรีเทล จำกัด')); assert(!reply.text.includes('202'));
});

test('attached and casual name introductions repeat the exact name and remember it without creating Admin cases', async t => {
  const { store, ask } = setup(t);
  const cases = [
    ['หวัดดีผมชื่ออาร์ม', 'อาร์ม'], ['สวัสดีครับผมชื่ออาร์มครับ', 'อาร์ม'],
    ['หวัดดีครับชื่ออาร์ม', 'อาร์ม'], ['ดีงับชื่อเล่นอาร์ม', 'อาร์ม'],
    ['ชื่อ: นิด', 'นิด'], ['สวัสดีครับ ผมชื่ออาร์ม 😊', 'อาร์ม'],
    ['hello my name is Arm', 'Arm'], ['เรียกเราว่าแพรว', 'แพรว'],
  ];
  for (const [text, name] of cases) {
    const result = await ask(text, { escalate: true, requestId: text, classify: () => assert.fail('names must stay local') });
    assert(result.text.includes('คุณ' + name)); assert.equal(store.rememberedName(store.group(groupId), userId), name);
  }
  const reply = await ask('ชื่ออะไร'); assert.match(reply.text, /ชื่อ Shiny/);
  assert.equal(store.rememberedName(store.group(groupId), userId), 'แพรว');
  assert.equal(store.support.counts().pending, 0); assert.equal(store.db.prepare('SELECT COUNT(*) n FROM admin_alert_jobs').get().n, 0);
});

test('a name is echoed without claiming persistent memory when the LINE user identity is unavailable', async t => {
  const { store, ask } = setup(t);
  const reply = await ask('ผมชื่ออาร์ม', { actor: null });
  assert.match(reply.text, /คุณอาร์ม/); assert.doesNotMatch(reply.text, /จำชื่อนี้ไว้/);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM user_profiles').get().n, 0);
});

test('log records the customer question while the API receives only the bound reference', async t => {
  const { store, ask } = setup(t);
  const question = '@ShipX Bot เช็กสต๊อก 0000123 ให้หน่อย';
  await ask('เช็กสต๊อก 0000123 ให้หน่อย', { question, shipx: {
    findStock: async (companyId, reference) => {
      assert.equal(companyId, 101);
      assert.equal(reference, '0000123');
      return { outcome: 'not_found' };
    },
  } });
  const audit = store.audits()[0];
  assert.equal(audit.question, question);
  assert.equal(audit.reference, '0000123');
  assert.equal(audit.actor, userId);
});

test('API key mode and auto mode exclude a stale JWT while explicit both mode retains it', async () => {
  const auth = { shipxApiKey: 'machine-key', shipxBearer: 'expired-jwt' };
  assert.deepEqual(shipxAuth(auth), { mode: 'api-key', headers: { 'X-API-Key': 'machine-key' } });
  assert.deepEqual(shipxAuth({ ...auth, shipxAuthMode: 'api-key' }).headers, { 'X-API-Key': 'machine-key' });
  assert.deepEqual(shipxAuth({ ...auth, shipxAuthMode: 'both' }).headers, { 'X-API-Key': 'machine-key', Authorization: 'Bearer expired-jwt' });
  const client = new ShipXClient({ ...auth, shipxBaseUrl: 'https://example.test' }, async (_url, options) => {
    assert.equal(options.headers['X-API-Key'], 'machine-key');
    assert.equal(options.headers.Authorization, undefined);
    return Response.json({ data: { companies: [] } });
  });
  await client.companies();
  const env = { APP_URL: 'https://bot.example.test', ADMIN_PASSWORD: 'a-long-test-password', LINE_CHANNEL_SECRET: 'mock', LINE_CHANNEL_ACCESS_TOKEN: 'mock',
    SHIPX_BASE_URL: 'https://shipx.example.test', SHIPX_AUTH_MODE: 'api-key' };
  assert.equal(loadConfig(env).shipxAuthMode, 'api-key'); // Admin can configure a token after startup.
  assert.throws(() => shipxAuth({ shipxAuthMode: 'api-key' }), /SHIPX_API_KEY is required/);
  assert.equal(loadConfig({ ...env, SHIPX_API_KEY: 'machine-key' }).shipxAuthMode, 'api-key');
});
