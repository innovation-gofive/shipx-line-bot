'use strict';
const root = document.getElementById('root');
const state = { demo: false, user: null, csrf: '', page: ['unanswered','settings'].includes(supportLink.get('view')) ? supportLink.get('view') : 'overview', data: null, settings: null, modal: false, testGroup: '', testCommand: null, testReply: '', testMessage: null, testBusy: false };
const paths = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/><circle cx="9" cy="7" r="4"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z"/><path d="m8 12 3 3 5-6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  message: '<path d="M21 11a8.5 8.5 0 0 1-9 9H4l-1 2V12a9 9 0 0 1 18-1Z"/><path d="M8 10h8m-8 4h5"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 6a8 8 0 0 1 13 3M5 15a8 8 0 0 0 13 3"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  link: '<path d="m10 13 4-4m-5 6-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m2 2 2-2a4 4 0 1 1 6 6l-4 4a4 4 0 0 1-6 0" transform="translate(1 1) scale(.9)"/>',
  logout: '<path d="M9 5H4v14h5m5-7h7m-4-4 4 4-4 4"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  box: '<path d="m12 3 9 5v9l-9 5-9-5V8zM3 8l9 5 9-5M12 13v9M7 5l9 5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/>',
};
function icon(name, size = 18) { return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.info}</svg>`; }
function esc(value) { return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function time(value, full = false) { return new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', ...(full ? { day: '2-digit', month: 'short' } : {}), hour: '2-digit', minute: '2-digit' }).format(value); }
function toast(text) { const el = document.getElementById('toast'); el.textContent = text; el.classList.add('visible'); clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('visible'), 4000); }
async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', ...(state.csrf ? { 'X-CSRF-Token': state.csrf } : {}), ...options.headers } });
  const data = await response.json();
  if (response.status === 401 && !path.endsWith('/login')) { state.user = null; login(); }
  if (!response.ok) throw new Error(data.error || 'ไม่สามารถทำรายการได้');
  return data;
}
function shinyPortrait(className = '', alt = '') {
  return `<img class="shiny-portrait ${esc(className)}" src="/assets/shiny/shiny-profile-shipx.png" alt="${esc(alt)}" width="160" height="160" decoding="async">`;
}
function brand() {
  return `<div class="brand">${icon('box',36)}<div class="brand-name"><em>Shiny</em> × ShipX</div></div>`;
}
function login(error = '') {
  root.innerHTML = `<div class="login-layout"><section class="login-story">${brand()}<div><div class="eyebrow">CUSTOMER CONNECTIONS, UNDER CONTROL</div><h1>ทุกคำถามของลูกค้า<br>เชื่อมกับ <span>ShipX</span></h1><p>จัดการกลุ่ม LINE ของแต่ละบริษัท<br>ให้ลูกค้าติดตามสถานะ Order ได้อย่างมั่นใจ</p><div class="login-mascot">${shinyPortrait('shiny-login', 'น้อง Shiny ผู้ช่วยงานคลังจาก ShipX')}<div><span class="shiny-greeting">ให้ Shiny ช่วยดูแล 💛</span><p>ผู้ช่วยคนเก่งของทีม<br>เช็กออเดอร์ สต็อก และงานจัดส่ง</p></div></div><div class="flow-demo"><div class="flow-node">${icon('message',24)}LINE Group</div>${icon('arrow')}<div class="flow-node">${icon('shield',24)}Company scope</div>${icon('arrow')}<div class="flow-node">${icon('box',24)}ShipX Order</div></div></div><div class="login-story-foot">ONE COMPANY. ONE GROUP. THE RIGHT ACCESS.</div></section><section class="login-side"><div class="login-card"><div class="login-badge"><span class="dot"></span> SHIPX OPERATIONS WORKSPACE</div><h2>ยินดีต้อนรับกลับ</h2><p>เข้าสู่ระบบเพื่อจัดการ LINE Bot ของคุณ</p>${state.demo ? '<div class="demo-banner">โหมดตัวอย่าง • ไม่เชื่อมต่อ ShipX หรือส่งข้อความ LINE<br>ผู้ใช้ admin / รหัส shipx-demo-local-2026</div>' : ''}<form id="login-form"><div class="field"><label for="username">ชื่อผู้ใช้</label><input id="username" name="username" autocomplete="username" required maxlength="100" value="${state.demo ? 'admin' : ''}"></div><div class="field"><label for="password">รหัสผ่าน</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="512" ${state.demo ? 'value="shipx-demo-local-2026"' : ''}></div><div id="login-error" role="alert">${error ? `<p class="error">${esc(error)}</p>` : ''}</div><button class="btn primary full" type="submit">เข้าสู่ระบบ ${icon('arrow',16)}</button></form><div class="login-foot">${icon('shield',13)} สำหรับผู้ดูแลระบบที่ได้รับอนุญาต</div></div></section></div>`;
  document.getElementById('login-form').addEventListener('submit', async event => {
    event.preventDefault(); const button = event.target.querySelector('button'); button.disabled = true;
    try { const session = await api('/api/login', { method: 'POST', body: JSON.stringify({ username: event.target.username.value, password: event.target.password.value }) }); state.user = session.username; state.csrf = session.csrf; await refresh(); }
    catch (e) { login(e.message); }
  });
}
const titles = { unanswered: ['คำถามรอ Admin', 'รับเรื่อง ตรวจสอบ และติดตามคำถามที่ Shiny ยังตอบไม่ได้'], overview: ['ภาพรวมระบบ', 'ดูแลการเชื่อมต่อ LINE Group และสิทธิ์เข้าถึงข้อมูลของลูกค้า'], groups: ['จัดการกลุ่มลูกค้า', 'ผูกแต่ละ LINE Group กับ Company ID จาก ShipX'], audit: ['ประวัติการใช้งาน', 'ตรวจสอบคำสั่ง การเปลี่ยนสิทธิ์ และผลการทำงานย้อนหลัง'], settings: ['การเชื่อมต่อระบบ', 'จัดการ Token ของ ShipX และตรวจการเชื่อมต่อ LINE กับ AI'] };
function badge(group) { if(state.settings?.adminAlerts?.enabled && state.settings.adminAlerts.groupId===group.id) return '<span class="tag ok">กลุ่มทีม Admin</span>'; return !group.bot_present ? '<span class="tag bad">Bot ออกจากกลุ่ม</span>' : group.active && (group.order_enabled || group.stock_enabled || group.report_enabled) ? '<span class="tag ok"><span class="dot"></span> เปิดใช้งาน</span>' : group.company_id ? '<span class="tag">ยังไม่เปิดสิทธิ์</span>' : '<span class="tag wait">รอผูกบริษัท</span>'; }
function render() {
  if (!state.user || !state.data) return;
  const { stats } = state.data, title = titles[state.page];
  root.innerHTML = `<div class="layout"><aside class="sidebar">${brand()}<div class="nav-label">WORKSPACE</div><nav>${[['overview','grid','ภาพรวมระบบ'],['groups','users','กลุ่มลูกค้า'],['unanswered','message','คำถามรอ Admin'],['audit','clock','ประวัติการใช้งาน'],['settings','settings','การเชื่อมต่อ']].map(([p,i,t]) => `<button class="nav-button ${p === state.page ? 'active' : ''}" data-nav="${p}" ${p === state.page ? 'aria-current="page"' : ''}>${icon(i)} ${t}${p === 'unanswered' ? `<span class="nav-count" id="support-nav-count" ${!stats.supportPending?'hidden':''}>${stats.supportPending || 0}</span>` : ''}${p === 'groups' && stats.pending ? `<span class="nav-count">${stats.pending}</span>` : ''}</button>`).join('')}</nav><div class="sidebar-foot"><div class="side-status"><span class="dot"></span> Orders · Stock · Reports</div><small>${state.demo ? 'Sample workspace' : 'ShipX LINE Bot'}<br>1 บริษัท = 1 กลุ่มที่เปิดใช้งาน</small></div></aside><main class="main"><header class="topbar"><h1>${title[0]}</h1><div class="top-actions"><span class="desk-date">${new Intl.DateTimeFormat('th-TH',{timeZone:'Asia/Bangkok',dateStyle:'medium'}).format(new Date())}</span><button class="btn small" id="refresh" aria-label="รีเฟรช">${icon('refresh',16)}</button><div class="profile"><div class="avatar">A</div><small>${esc(state.user)}<br>Administrator</small></div><button class="btn small" id="logout" aria-label="ออกจากระบบ" title="ออกจากระบบ">${icon('logout',16)}</button></div></header><div class="content">${state.demo ? `<div class="demo-banner">${icon('info',15)} ข้อมูลทั้งหมดเป็นตัวอย่าง • ทดลองผูกกลุ่มและตรวจสิทธิ์ได้โดยไม่มีการส่งข้อความไปยัง LINE จริง</div>` : ''}<div id="admin-attention"></div><div id="page-content">${state.page === 'overview' ? overview() : state.page === 'groups' ? groupsPage() : state.page === 'audit' ? auditPage() : state.page === 'unanswered' ? supportPage() : settingsPage()}</div><footer class="page-footer"><span>ShipX LINE Control <span class="muted">/</span> Bot v0.2</span><span>อัปเดตล่าสุด ${time(Date.now())} น. • เขตเวลาไทย</span></footer></div></main></div>`;
  bind();
}
function pendingGroup(g) {
  return !g.company_id && !(state.settings.adminAlerts?.enabled && state.settings.adminAlerts.groupId === g.id);
}
function overview() {
  const { stats, audit, groups, pendingQuestions } = state.data;
  const { lineConfigured, shipxConfigured, aiConfigured, shipxTokenStatus } = state.settings;
  const pending = groups.filter(pendingGroup), total = stats.supportPending;
  const alerts = [['LINE', lineConfigured], ['ShipX', shipxConfigured, tokenWarningText(shipxTokenStatus)], ['AI', aiConfigured]];
  const more = page => `<button class="btn link" data-nav="${page}">ดูทั้งหมด ${icon('arrow',16)}</button>`;
  return `<section class="desk-welcome">
    <div><strong>SHINY × SHIPX</strong>
      <h2>${total ? 'มี ' + total + ' คำถามรอคุณอยู่' : 'ไม่มีคำถามค้างแล้ว'}</h2>
      <p>${pending.length ? 'อีก ' + pending.length + ' กลุ่มรอผูกบริษัท' : 'ไม่มีกลุ่มรอผูกบริษัท'}</p>
      <button class="btn sun" data-nav="${total ? 'unanswered' : 'groups'}">${total ? 'ดูคำถามรอตอบ' : 'จัดการกลุ่มลูกค้า'} ${icon('arrow')}</button>
    </div>
    <img src="/assets/shiny/shiny-welcome.png" alt="Shiny" width="300" height="300">
  </section>
  <section class="panel desk-stats">${[
    ['กลุ่มทั้งหมด', stats.groups, 'users'], ['พร้อมใช้งาน', stats.active, 'shield'],
    ['รอผูกบริษัท', stats.pending, 'link'], ['คำขอใน 24 ชม.', stats.queries, 'message'],
  ].map(([label, count, glyph])=>`<div>${icon(glyph,35)}<div><strong>${count.toLocaleString('th-TH')}</strong>${label}</div></div>`).join('')}</section>
  <div class="desk-grid"><div>
    <section class="panel"><div class="panel-title"><h2>${icon('message',21)} คำถามรอ Admin</h2>${more('unanswered')}</div>
      ${pendingQuestions?.length ? `<div class="desk-line captions"><span>บริษัท</span><span>คำถาม</span><span>เวลา</span></div>${pendingQuestions.map(item=>`<button class="desk-line" data-open-case="${item.id}"><strong>${esc(item.company_name)}</strong><span>${esc(item.question)}</span><time>${time(item.created_at)}</time>${icon('arrow')}</button>`).join('')}` : '<div class="empty">ยังไม่มีคำถามรอตรวจสอบ</div>'}
    </section>
    <section class="panel"><div class="panel-title"><h2>${icon('link',21)} กลุ่มรอผูกบริษัท</h2>${more('groups')}</div>
      ${pending.slice(0,4).map(g=>`<div class="desk-pending">${icon('box',22)}<strong>${esc(g.name || g.id)}</strong><button class="btn sun small" data-edit="${esc(g.id)}">ผูกบริษัท</button></div>`).join('') || '<div class="empty">ไม่มีกลุ่มรอผูกบริษัท</div>'}
    </section>
  </div><div>
    <section class="panel connections"><div class="panel-title"><h2>${icon('link',21)} การเชื่อมต่อ</h2></div>
      ${alerts.map(([name, configured, warning])=>`<div class="connection ${configured && !warning ? 'good' : 'warn'}">${icon(configured && !warning ? 'check' : 'info',21)}<strong>${name}</strong><span>${!configured ? 'ยังไม่ตั้งค่า' : warning ? 'ต้องตรวจสอบ' : 'ตั้งค่าแล้ว'}</span></div>`).join('')}
      <button class="btn link" data-nav="settings">ตั้งค่าการเชื่อมต่อ ${icon('arrow',16)}</button>
    </section>
    ${tester()}
  </div></div>
  <section class="panel section-space"><div class="panel-title"><h2>กิจกรรมล่าสุด</h2>${more('audit')}</div>${audit.slice(0,3).map(activity).join('')}</section>`;
}
function groupSchedules(group) {
  const times = [group.alerts_enabled && `งานค้าง ${group.alerts_time}`, group.shipping_summary_enabled && `จัดส่ง ${group.shipping_summary_time}`, group.stock_alerts_enabled && `Reorder ${group.stock_alerts_time}`].filter(Boolean);
  return times.length ? `<div class="schedule-tags">${times.map(value=>`<span>${esc(value)}</span>`).join('')}</div>` : '';
}
function tester() {
  if (!state.testGroup || !state.data.groups.some(g=>g.id===state.testGroup)) state.testGroup = state.data.groups.find(g=>g.active)?.id || '';
  if (state.testCommand === null) state.testCommand = state.demo ? 'order SO001' : '';
  return `<aside class="panel tester-panel"><div class="tester"><div class="tester-head">${shinyPortrait('shiny-tester')}<h2>ทดสอบคำสั่ง</h2></div><p>จำลองการแท็ก Bot ในกลุ่มที่เลือก พิมพ์เฉพาะคำถามได้เลย</p><form id="test-form"><div class="field"><label for="test-group">LINE Group</label><select id="test-group" name="groupId" required><option value="">เลือกกลุ่มลูกค้า</option>${state.data.groups.map(g=>`<option value="${esc(g.id)}" ${g.id === state.testGroup ? 'selected' : ''}>${esc(g.name || g.id.slice(0,10))}</option>`).join('')}</select></div><div class="field"><label for="test-command">ข้อความสอบถาม</label><input id="test-command" name="text" placeholder="ออเดอร์ SO001 ให้หน่อย" maxlength="250" required value="${esc(state.testCommand)}"></div>${state.demo ? '<div class="examples"><button type="button" class="chip" data-example="order SO001">order SO001</button><button type="button" class="chip" data-example="เช็กสต๊อก SKU001">สต๊อก</button><button type="button" class="chip" data-example="สรุปออเดอร์ค้างวันนี้และย้อนหลัง 2 วัน">ออเดอร์ค้าง</button><button type="button" class="chip" data-example="วันนี้ต้องส่งกี่ออเดอร์ แพ็คไปเท่าไหร่">กำหนดส่งวันนี้</button><button type="button" class="chip" data-example="ออเดอร์ที่กำหนดส่งวันนี้แต่ยังแพ็คไม่เสร็จ">ออเดอร์ที่ต้องติดตาม</button></div>' : '<div class="hint">ตัวอย่าง: เช็กสต๊อก SKU001 หรือ สรุปออเดอร์ค้างวันนี้</div>'}<button class="btn primary full" type="submit" ${state.testBusy ? 'disabled' : ''}>ส่งคำถามทดสอบ ${icon('arrow',15)}</button></form><div class="reply-label"><span>BOT RESPONSE</span><span class="tag ok">${state.demo ? 'ข้อมูลจำลอง' : 'ทดสอบผ่าน Admin'}</span></div><div class="card-preview" id="card-preview"></div><div class="reply-box" id="test-reply" role="status" aria-live="polite">${state.testReply ? esc(state.testReply) : 'ผลการสอบถามจะแสดงที่นี่<br>ไม่มีการส่งข้อความไปยังกลุ่ม LINE'}</div></div><div class="privacy-note">${icon('shield',15)}<span>ทดสอบด้วยสิทธิ์ของกลุ่มที่เลือก<br>คำสั่งกำหนด Company ID เองไม่ได้</span></div></aside>`;
}
const groupDesk = { query:'', filter:'all', selected:null };
function groupsPage() {
  const { groups } = state.data;
  return `<div class="group-desk">
    <section class="panel">
      <div class="desk-tabs">${[['all','ทั้งหมด',groups.length],['ready','พร้อมใช้',state.data.stats.active],['pending','รอผูก',groups.filter(pendingGroup).length]]
        .map(([id,label,count])=>`<button data-group-tab="${id}" aria-pressed="${id===groupDesk.filter}">${label} ${count}</button>`).join('')}</div>
      <div class="search-row"><input id="group-search" type="search" placeholder="ค้นหากลุ่มหรือบริษัท" value="${esc(groupDesk.query)}" aria-label="ค้นหากลุ่ม"></div>
      <div id="groups-table" class="desk-list"></div>
      <div class="panel-footer"><button id="sync-companies" class="btn link">${icon('refresh',14)} ดึงบริษัทจาก ShipX</button></div>
    </section>
    <div id="group-editor"></div>
  </div><div class="notice">เชิญ Shiny เข้ากลุ่มแล้วส่งข้อความในกลุ่มหนึ่งครั้ง เพื่อให้ระบบบันทึก Group ID</div>`;
}
function bindGroupDesk() {
  const list = document.getElementById('groups-table'), editor = document.getElementById('group-editor');
  function draw() {
    const groups = state.data.groups.filter(g=>
      (groupDesk.filter==='all' || (groupDesk.filter==='pending' ? pendingGroup(g) : g.active && g.bot_present && (g.order_enabled || g.stock_enabled || g.report_enabled))) &&
      [g.id,g.name,g.company_name,g.company_id].join(' ').toLowerCase().includes(groupDesk.query.toLowerCase()));
    if (!groups.some(g=>g.id===groupDesk.selected)) groupDesk.selected=groups[0]?.id;
    list.innerHTML=groups.map(g=>`<button type="button" data-select-group="${esc(g.id)}" aria-pressed="${g.id===groupDesk.selected}">
      <span class="initial">${esc((g.company_name || g.name || 'LINE').slice(0,2))}</span>
      <span><strong>${esc(g.name || g.id)}</strong><small>${esc(g.company_name || 'ยังไม่ผูกบริษัท')} ${g.company_id ? '· '+g.company_id : ''}</small>${groupSchedules(g)}</span>${badge(g)}</button>`).join('') || '<div class="empty">ไม่พบกลุ่มลูกค้า</div>';
    if (!groups.length) editor.innerHTML='';
    else if (editor.dataset.current !== groupDesk.selected || !editor.firstChild) {
      editGroup(groupDesk.selected,editor);
      editor.dataset.current=groupDesk.selected;
    }
  }
  list.onclick=e=>{
    const button=e.target.closest('[data-select-group]');
    if (!button) return;
    groupDesk.selected=button.dataset.selectGroup;
    draw();
    if (window.innerWidth<900) editor.scrollIntoView({block:'start'});
  };
  document.getElementById('group-search').oninput=e=>{groupDesk.query=e.target.value;draw();};
  document.querySelectorAll('[data-group-tab]').forEach(tab=>tab.onclick=()=>{
    groupDesk.filter=tab.dataset.groupTab;
    document.querySelectorAll('[data-group-tab]').forEach(item=>item.setAttribute('aria-pressed',String(item===tab)));
    draw();
  });
  draw();
}
const outcomes = { processing:'กำลังรวบรวมข้อมูล', open:'รอรับเรื่อง',in_progress:'กำลังตรวจสอบ',resolved:'ตอบแล้ว / ปิดเรื่อง', received: 'รับคำถามแล้ว', help: 'แนะนำการใช้งาน', found: 'พบข้อมูล', configuration_required: 'รอยืนยันการตั้งค่า', sent: 'ส่งแจ้งเตือนแล้ว', retry_pending: 'รอส่งแจ้งเตือนซ้ำ', send_failed: 'ส่งไม่สำเร็จ', no_issues: 'ไม่พบรายการที่ต้องแจ้งเตือน', generated: 'ใช้แผนการ์ดจาก AI', selected: 'เลือกเครื่องมือ API แล้ว', fallback: 'ใช้การ์ดมาตรฐาน', stock_unavailable: 'ยังไม่พบยอดสต๊อก', not_found: 'ไม่พบในบริษัทของกลุ่ม', denied: 'ปฏิเสธการเข้าถึง', enabled: 'เปิดใช้งาน', disabled: 'ปิดใช้งาน', success: 'สำเร็จ', mapping_changed: 'สิทธิ์เปลี่ยนระหว่างสอบถาม', pending_review: 'รอผู้ดูแลตรวจสอบ', failed: 'ประมวลผลไม่สำเร็จ', upstream_error: 'เชื่อมต่อ ShipX ไม่สำเร็จ', expired: 'หมดเวลาตอบ LINE', ambiguous: 'พบหลาย Order', search_limit: 'เกินขอบเขตค้นหา', rate_limited: 'เกินอัตราคำขอ' };
const actions = { 'shipx.oauth.settings':'ตั้งค่าต่ออายุ Token', 'shipx.oauth.login':'ขอ Token อัตโนมัติ', 'shipx.oauth.refresh':'ต่ออายุ Token อัตโนมัติ', 'support.open':'ส่งต่อให้ Admin', 'support.update':'อัปเดตการรับเรื่อง', 'support.notify':'แจ้งทีม Admin ทาง LINE', 'support.settings':'ตั้งค่ากลุ่มทีม Admin', 'bot.received': 'รับคำถามจาก LINE', 'bot.conversation': 'สนทนากับบอท', 'shipx.token.update': 'อัปเดต Token ของ ShipX', 'mapping.update': 'อัปเดตสิทธิ์กลุ่ม', 'order.lookup': 'สอบถามสถานะ Order', 'order.timeline': 'ดูประวัติสถานะออเดอร์', 'stock.lookup': 'สอบถามสต๊อก', 'stock.overview': 'ดูภาพรวมสต๊อก', 'stock.reorder': 'ดูสินค้าถึงจุด Reorder', 'notification.stock_reorder': 'แจ้งเตือนเติมสินค้า', 'report.overview': 'ดูภาพรวมออเดอร์', 'report.sales': 'ดูรายงานยอดขาย', 'report.shipping': 'ความคืบหน้าออเดอร์กำหนดส่ง', 'report.shipping_issues': 'ออเดอร์กำหนดส่งที่ต้องติดตาม', 'report.daily_shipped': 'ดูรายงานจัดส่งรายวัน', 'notification.shipping': 'แจ้งเตือนออเดอร์ค้างแพ็ค', 'notification.shipping_summary': 'ส่งสรุปงานที่จัดส่งรายวัน', 'ai.chat': 'AI สนทนาทั่วไป', 'ai.command': 'AI แปลงคำถามเป็นคำสั่ง', 'ai.response': 'AI จัดการ์ดตอบกลับ', 'ai.test': 'ทดสอบการเชื่อมต่อ AI', 'bot.request': 'คำขอจาก LINE', 'admin.login': 'เข้าสู่ระบบผู้ดูแล', 'companies.sync': 'ดึงรายชื่อบริษัท', 'group.join': 'Bot เข้ากลุ่ม', 'group.leave': 'Bot ออกจากกลุ่ม', 'line.reply': 'ตอบกลับ LINE', 'webhook.process': 'ประมวลผล Webhook',
  'report.delivery_notice': 'แจ้งลูกค้าเมื่อส่งรายงานไม่สำเร็จ' };
outcomes.conversation_fallback = 'ชวนถามเรื่องอื่น';
outcomes.restricted = 'ปกป้องข้อมูลสำคัญ';
outcomes.excluded_company = 'ตัดออเดอร์บริษัทอื่นออก';
function activity(a) {
  const group = state.data.groups.find(g=>g.id===a.group_id);
  return `<div class="activity-line"><span class="activity-icon">${icon(a.action === 'order.lookup' ? 'message' : 'shield',14)}</span><div class="activity-copy"><strong>${esc(actions[a.action] || a.action)} · ${esc(outcomes[a.outcome] || a.outcome)}</strong><p>${esc(group?.name || a.actor || 'System')}${a.reference ? ' / '+esc(a.reference) : ''}</p></div><small>${time(a.at,true)}</small></div>`;
}
function auditPage() {
  const rows = state.data.audit;
  const table = rows.map(a => `<tr>
    <td>${time(a.at,true)}</td>
    <td>${esc(actions[a.action] || a.action)}<div class="mono">${esc(a.actor || 'System')}</div></td>
    <td><div class="mono">${esc(a.group_id || '—')}</div>${a.company_id ? 'Company '+a.company_id : ''}</td>
    <td class="audit-question">${esc(a.question || '—')}</td>
    <td>${esc(a.reference || '—')}<div class="mono">${esc(a.endpoint || '')}</div>${a.detail ? `<div class="mono">${esc(a.detail)}</div>` : ''}</td>
    <td><span class="tag ${['found','success','enabled','received'].includes(a.outcome) ? 'ok' : ['denied','failed','send_failed','upstream_error'].includes(a.outcome) ? 'bad' : 'wait'}">${esc(outcomes[a.outcome] || a.outcome)}</span></td>
  </tr>`).join('');
  return `<section class="panel">
    <div class="panel-title"><div><h2>Audit log</h2><p>แสดง 100 รายการล่าสุด • Export ย้อนหลัง 90 วัน • เวลา Asia/Bangkok</p></div>
      <button id="export-audit" class="btn" type="button">Export Excel</button></div>
    ${rows.length ? `<div class="table-wrap"><table>
      <thead><tr><th>เวลา</th><th>กิจกรรม / ผู้ดำเนินการ</th><th>กลุ่ม / บริษัท</th><th>คำถามจากผู้ใช้</th><th>เลขอ้างอิง / API</th><th>ผลลัพธ์</th></tr></thead>
      <tbody>${table}</tbody></table></div>` : '<div class="empty">ยังไม่มีประวัติการใช้งาน</div>'}
  </section>`;
}
function shipxTokenForm(s) {
  const status = s.shipxTokenStatus || {};
  const source = { automatic:'ต่ออายุอัตโนมัติผ่าน GoFive', settings: 'บันทึกผ่านหน้าตั้งค่า', environment: 'ใช้ค่าจาก Coolify', none: 'ยังไม่ได้ตั้งค่า' }[status.source] || 'ยังไม่ได้ตั้งค่า';
  if(s.shipxOAuthStatus?.enabled) return `<div class="notice">กำลังใช้การต่ออายุอัตโนมัติผ่าน GoFive หากต้องการกรอก Token เอง ให้กดพักโหมดอัตโนมัติก่อน</div>`;
  return `<form id="shipx-token-form" autocomplete="off" class="section-space">
    <div class="setting-row"><span>แหล่งข้อมูลยืนยันตัวตน</span><span>${source}</span></div>
    ${status.updatedAt ? `<div class="setting-row"><span>บันทึกล่าสุด</span><span>${time(status.updatedAt, true)} น.</span></div>` : ''}
    ${status.expiresAt !== null && status.expiresAt !== undefined ? `<div class="setting-row"><span>วันหมดอายุที่ระบุใน Token</span><span>${time(status.expiresAt, true)} น.</span></div>` : ''}
    ${tokenWarningText(status) ? `<div class="${status.expired?'error':'notice'}">${esc(tokenWarningText(status))}</div>` : ''}
    ${status.bearerConfigured && !status.expiresAt ? '<p class="notice">Token นี้ไม่มีข้อมูลวันหมดอายุที่อ่านได้ จึงยังแจ้งเตือนล่วงหน้าไม่ได้</p>' : ''}
    ${status.error ? '<div class="error">อ่าน Token ที่บันทึกไว้ไม่ได้ กรุณาบันทึกใหม่ และตรวจไฟล์ใน volume เดิม</div>' : ''}
    <div class="field"><label for="shipx-token">Token ใหม่ของ ShipX</label>
      <input id="shipx-token" name="shipxToken" type="password" autocomplete="off" spellcheck="false" autocapitalize="none" maxlength="12100" placeholder="วาง Token หรือ Bearer Token" required ${s.demo ? 'disabled' : ''}></div>
    <small class="muted">บันทึกแล้วใช้กับคำขอถัดไปทันที เก็บ Token แบบเข้ารหัส และไม่แสดงค่าที่บันทึกกลับมา</small>
    <button class="btn green section-space" type="submit" ${s.demo ? 'disabled' : ''}>บันทึก Token</button>
  </form>`;
}
function settingsPage() {
  const s=state.settings;
  if (!s) return '<div class="empty">กำลังโหลดการตั้งค่า…</div>';
  const flag = b=>`<span class="tag ${b ? 'ok' : 'wait'}">${b ? 'ตั้งค่าแล้ว' : 'ยังไม่ได้ตั้งค่า'}</span>`;
  return `<div class="settings-grid">${shipxOAuthForm()}${adminAlertsForm()}<section class="panel"><div class="panel-title"><h2>LINE Messaging API</h2>${flag(s.lineConfigured)}</div><div class="settings-body"><div class="setting-row"><span>Webhook URL</span><code>${esc(s.webhookUrl)}</code></div><div class="setting-row"><span>Channel Secret / Access Token</span>${flag(s.lineConfigured)}</div><ol class="instructions"><li>เปิด Allow bot to join group chats</li><li>ตั้ง Webhook URL ด้านบน และกด Verify</li><li>เปิด Use webhook และ Webhook redelivery</li><li>ปิดข้อความตอบกลับอัตโนมัติที่ซ้ำกับ Bot</li><li>เชิญ Bot เข้ากลุ่มลูกค้า แล้วผูกบริษัทในหน้านี้</li></ol></div></section><section class="panel"><div class="panel-title"><h2>ShipX API</h2>${flag(s.shipxConfigured)}</div><div class="settings-body"><div class="setting-row"><span>Base URL</span><code>${esc(s.shipxBaseUrl || 'ยังไม่ระบุ')}</code></div><div class="setting-row"><span>X-API-Key</span>${flag(s.apiKeyConfigured)}</div><div class="setting-row"><span>Bearer Token</span>${flag(s.bearerConfigured)}</div><div class="setting-row"><span>วิธียืนยันตัวตนที่ใช้</span><code>${esc(s.shipxAuthMode || 'auto')}</code></div>${shipxTokenForm(s)}<div class="notice">${s.shipxOAuthStatus?.enabled?'ระบบขอ Token ใหม่ก่อนหมดอายุให้อัตโนมัติ ตรวจวันหมดอายุและผลเชื่อมต่อในส่วนต่ออายุอัตโนมัติได้':'เมื่อ Token หมดอายุ ให้วาง Token ใหม่แล้วบันทึกในหน้านี้ จากนั้นกดทดสอบและดึงรายชื่อบริษัท'}</div><button id="sync-companies" class="btn green section-space">${icon('refresh',14)} ทดสอบและดึงรายชื่อบริษัท</button></div></section><section class="panel"><div class="panel-title"><h2>การเลือก API ตามไฟล์แนบ</h2></div><div class="settings-body"><div class="setting-row"><span>V1 • Company directory</span><code>${esc(s.companyEndpoint)}</code></div><div class="setting-row"><span>V2 • Order lookup</span><code>${esc(s.searchEndpoint)}</code></div><div class="setting-row"><span>สต๊อก</span><code>${esc(s.stockEndpoint)}</code></div><div class="setting-row"><span>ภาพรวมออเดอร์</span><code>${esc(s.overviewEndpoint)}</code></div><div class="setting-row"><span>รายงานยอดขาย</span><code>${esc(s.salesEndpoint)}</code></div><div class="setting-row"><span>V3 • กำหนดส่ง / แพ็ค</span><code>${esc(s.shippingEndpoint)}</code></div><div class="setting-row"><span>ยืนยัน ShippingDate เป็นกำหนดส่ง</span>${flag(s.shippingDateConfirmed)}</div><div class="setting-row"><span>แจ้งเตือนอัตโนมัติ</span><span>ตั้งเวลาไทยแยกตามกลุ่ม · ค่าเริ่มต้น ${esc(s.notificationTime)} น.</span></div><div class="notice">ทุกคำขอใช้บริษัทที่ผูกกับกลุ่ม และตรวจขอบเขตผลลัพธ์ก่อนตอบ</div></div></section><section class="panel"><div class="panel-title"><h2>การใช้งานบอท</h2></div><div class="settings-body"><div class="setting-row"><span>AI แปลคำถามเป็นคำสั่ง</span>${flag(s.aiConfigured)}</div><div class="setting-row"><span>AI สร้างแผนการ์ดตอบกลับ</span>${flag(s.aiResponseConfigured)}</div><div class="setting-row"><span>Shiny สนทนาทั่วไป</span>${flag(s.aiChatConfigured)}</div><div class="setting-row"><span>โมเดลคำสั่ง / คำตอบ</span><code>${esc(s.aiModel)} / ${esc(s.aiResponseModel)}</code></div><button id="test-ai" class="btn section-space" ${s.demo||!s.aiConfigured?'disabled':''}>ทดสอบ AI (เรียก API)</button><div id="ai-test-result" class="notice" role="status">${s.demo?'Demo ใช้ข้อมูลจำลองและไม่เรียก AI จริง':'ปุ่มทดสอบใช้ข้อมูลตัวอย่าง มีค่าใช้งาน OpenAI API'}</div><ol class="instructions"><li>เลือก @Shiny จากรายชื่อใน LINE ก่อนพิมพ์คำถาม</li><li>เปิดสิทธิ์ Order, สต๊อก และรายงานแยกกันในแต่ละกลุ่ม</li><li>ตั้ง OPENAI_API_KEY และ AI_RESPONSE_ENABLED=true ใน Coolify แล้ว redeploy</li><li>Bot ออกจากกลุ่มจะปิดสิทธิ์อัตโนมัติ</li></ol><div class="notice">Coolify: ใช้ docker-compose.yml / port 3000<br>สำรอง volume /app/data • รัน App 1 replica</div></div></section></div>`;
}
async function refresh() {
  const [data,settings] = await Promise.all([api('/api/admin/dashboard'), api('/api/admin/settings')]);
  state.data=data; state.settings=settings; if(state.page==='unanswered')supportState.data=null; render();
}
function bindEdits() { document.querySelectorAll('[data-edit]').forEach(b=>b.addEventListener('click',()=>editGroup(b.dataset.edit))); }
function bind() {
  renderCardPreview();
  bindSupport();
  bindOAuth();
  document.getElementById('shipx-token-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget, input = form.elements.shipxToken, button = form.querySelector('[type=submit]');
    button.disabled = true;
    let saved = false;
    try {
      const result = await api('/api/admin/shipx/token', { method: 'PUT', body: JSON.stringify({ token: input.value }) });
      saved = true;
      input.value = '';
      await refresh();
      toast(result.tokenStatus.expired ? 'บันทึกแล้ว แต่ Token ระบุว่าหมดอายุ กรุณาวาง Token ใหม่' : 'บันทึก Token แล้ว ใช้งานได้ทันที');
    } catch (error) { toast(saved ? 'บันทึก Token แล้ว กรุณาโหลดสถานะใหม่' : error.message); }
    finally { button.disabled = false; }
  });
  document.querySelectorAll('[data-nav]').forEach(b=>b.addEventListener('click',()=>openAdminPage(b.dataset.nav)));
  document.getElementById('refresh').addEventListener('click', async event=>{event.currentTarget.disabled=true;try{await refresh();toast('อัปเดตข้อมูลแล้ว');}catch(e){toast(e.message);event.target.disabled=false;}});
  document.getElementById('logout').addEventListener('click',async()=>{try{await api('/api/admin/logout',{method:'POST',body:'{}'});state.user=null;state.csrf='';login();}catch(e){toast(e.message);}});
  bindEdits();
  document.querySelectorAll('[data-open-case]').forEach(button=>button.onclick=()=>{
    Object.assign(supportState,{ status:'all', caseId:Number(button.dataset.openCase), page:1, query:'' });
    openAdminPage('unanswered');
  });
  if (state.page==='groups') bindGroupDesk();
  document.getElementById('export-audit')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const response = await fetch('/api/admin/audit.xlsx');
      if (!response.ok) throw new Error(response.status === 401 ? 'กรุณาเข้าสู่ระบบใหม่' : 'ดาวน์โหลด Audit Log ไม่สำเร็จ');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = /filename="?([a-z0-9.-]+\.xlsx)"?/i.exec(response.headers.get('Content-Disposition') || '')?.[1] || 'shipx-audit.xlsx';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { toast(error.message); }
    finally { button.disabled = false; }
  });
  document.getElementById('test-ai')?.addEventListener('click',async e=>{
    const button=e.currentTarget,output=document.getElementById('ai-test-result');button.disabled=true;output.textContent='กำลังทดสอบ AI ทั้งสองช่วงด้วยข้อมูลตัวอย่าง…';
    try {
      const result = await api('/api/admin/ai/test', {method:'POST', body:'{}'});
      const labels = { timeout:'หมดเวลารอ', connection_error:'เชื่อมต่อไม่ได้', response_not_verified:'โมเดลตอบกลับผิดรูปแบบหรือเลือกคำสั่งผิด', 'HTTP 401':'Key ไม่ผ่าน', 'HTTP 403':'Key ไม่มีสิทธิ์', 'HTTP 429':'เกินโควตาหรืออัตราคำขอ' };
      const status = (passed, reason) => passed === null ? 'ปิดไว้' : passed ? 'ผ่าน' : `ไม่ผ่าน${reason ? ` (${labels[reason] || reason})` : ''}`;
      output.textContent = `แปลคำถาม: ${status(result.planner, result.plannerReason)} · สร้างแผนการ์ด: ${status(result.presenter, result.presenterReason)} · สนทนาทั่วไป: ${status(result.conversation, result.conversationReason)}`;
    }
    catch(error){output.textContent=error.message;}
    finally{button.disabled=false;}
  });
  document.getElementById('sync-companies')?.addEventListener('click', async e=>{e.currentTarget.disabled=true;try{const result=await api('/api/admin/companies/sync',{method:'POST',body:'{}'});await refresh();toast(`อัปเดต ${result.companies.length} บริษัทแล้ว`);}catch(error){toast(error.message);e.target.disabled=false;}});
  document.getElementById('test-group')?.addEventListener('change', e=>{state.testGroup=e.target.value;state.testReply='';state.testMessage=null;renderCardPreview();document.getElementById('test-reply').textContent='ผลการสอบถามจะแสดงที่นี่ ไม่มีการส่งข้อความไปยังกลุ่ม LINE';});
  document.getElementById('test-command')?.addEventListener('input', e=>{state.testCommand=e.target.value;});
  document.querySelectorAll('[data-example]').forEach(b=>b.addEventListener('click',()=>{state.testCommand=b.dataset.example;document.getElementById('test-command').value=state.testCommand;}));
  document.getElementById('test-form')?.addEventListener('submit',async e=>{
    e.preventDefault();const button=e.target.querySelector('[type=submit]');button.disabled=true;state.testBusy=true;state.testMessage=null;renderCardPreview();state.testReply='กำลังสอบถาม ShipX…';document.getElementById('test-reply').textContent=state.testReply;
    const requestedGroup=e.target.groupId.value;
    try{const result=await api('/api/admin/test-command',{method:'POST',body:JSON.stringify({groupId:requestedGroup,text:e.target.text.value})});if(state.testGroup===requestedGroup){state.testReply=result.reply;state.testMessage=result.message;}}
    catch(error){if(state.testGroup===requestedGroup)state.testReply=error.message;}
    finally{state.testBusy=false;const currentButton=document.querySelector('#test-form [type=submit]');if(currentButton)currentButton.disabled=false;const reply=document.getElementById('test-reply');if(reply)reply.textContent=state.testReply;renderCardPreview();}
  });
}
function flexTone(color) {
  const monitorTone = { '#FFDA54':'gold', '#066436':'green', '#0754D6':'blue', '#CB4900':'orange', '#C2410C':'orange', '#B91C1C':'red', '#B45309':'amber', '#047857':'green', '#E7F6EF':'green' }[color];
  if (monitorTone) return monitorTone;
  return ({ '#F3E8FF':'purple', '#9333EA':'purple', '#FEF08A':'yellow', '#854D0E':'yellow', '#D1FAE5':'green', '#059669':'green', '#FFE4E6':'red', '#E11D48':'red', '#FFEDD5':'orange', '#EA580C':'orange', '#0B62BE':'blue', '#172C49':'navy', '#FFD36C':'gold', '#D6E2F2':'mist', '#FFF1CF':'cream', '#9C650C':'amber', '#FFF5E6':'cream', '#EAF4FF':'sky', '#F5F7FB':'surface', '#FFFFFF':'white' })[color] || 'neutral';
}
function flexNode(node) {
  if (!node) return '';
  if (node.type === 'separator') return '<hr class="flex-separator">';
  if (node.type === 'box' && node.backgroundColor === '#F97316' && node.layout === 'horizontal') {
    const ready = node.contents.find(part=>part.backgroundColor==='#08B453');
    return `<progress class="packing-bar stock-bar" max="1000" value="${Number(ready?.flex)||0}"></progress>`;
  }
  if (node.type === 'box' && node.width === '14px' && node.contents[0]?.width === '12px') {
    return `<span class="event-rail ${node.contents[0].backgroundColor==='#FFD02E'?'current':''}" aria-hidden="true"></span>`;
  }
  if (node.type === 'box' && node.backgroundColor === '#E5E9F0') {
    const fill = node.contents.find(part => part.backgroundColor);
    const value = Number.isInteger(fill?.flex) ? fill.flex : 0;
    return `<progress class="packing-bar" max="1000" value="${value}"></progress>`;
  }
  if (node.type === 'box' && node.action?.type === 'uri' && /^https?:\/\//.test(node.action.uri)) {
    return `<a class="flex-action monitor-link" href="${esc(node.action.uri)}" target="_blank" rel="noopener noreferrer">${esc(node.contents[0].text)}</a>`;
  }
  if (node.type === 'text' && node.action?.type === 'postback')
    return `<button type="button" class="flex-action" data-flex-action="${esc(node.action.data)}">${esc(node.text)}</button>`;
  if (node.type === 'text') return `<span class="flex-text flex-${/^(xs|xxs|sm|md|lg|xl|xxl)$/.test(node.size) ? node.size : 'sm'} ${node.weight === 'bold' ? 'flex-bold' : ''} ${Number.isInteger(node.flex)&&node.flex>=0&&node.flex<=9?'grow-'+node.flex:''} color-${flexTone(node.color)}">${esc(node.text)}</span>`;
  if (node.type === 'box') return `<div class="flex-box flex-${node.layout === 'horizontal' ? 'horizontal' : 'vertical'} tone-${flexTone(node.backgroundColor)}">${(node.contents || []).map(flexNode).join('')}</div>`;
  if (node.type === 'image') {
    try { const url = new URL(node.url); if (!['https:', 'http:'].includes(url.protocol)) return ''; }
    catch { return ''; }
    if (node.position === 'absolute') return '';
    return `<img class="flex-image" src="${esc(node.url)}" alt="">`;
  }
  if (node.type === 'button') {
    if (node.action?.type === 'postback') return `<button class="flex-action ${node.style==='primary'?'primary':''}" type="button" data-flex-action="${esc(node.action.data)}">${esc(node.action.label)}</button>`;
    if (node.action?.type === 'uri' && /^https?:\/\//.test(node.action.uri)) return `<a class="flex-action" href="${esc(node.action.uri)}" target="_blank" rel="noopener noreferrer">${esc(node.action.label)}</a>`;
  }
  return '';
}
function renderCardPreview() {
  const target = document.getElementById('card-preview');
  if (!target) return;
  const bubble = state.testMessage?.contents;
  const bubbles = bubble?.type === 'carousel' ? bubble.contents : bubble?.type === 'bubble' ? [bubble] : [];
  target.innerHTML = bubbles.map(item => `<div class="flex-preview packing-preview"><div class="flex-header">${flexNode(item.header)}</div><div class="flex-body">${flexNode(item.body)}</div><div class="flex-footer">${flexNode(item.footer)}</div></div>`).join('');
  target.querySelectorAll('[data-flex-action]').forEach(button => button.addEventListener('click', async () => {
    const groupId = state.testGroup;
    button.disabled = true;
    try {
      const result = await api('/api/admin/test-action', {method:'POST',body:JSON.stringify({groupId,data:button.dataset.flexAction})});
      if (state.testGroup !== groupId) return;
      state.testReply = result.reply; state.testMessage = result.message;
      document.getElementById('test-reply').textContent = state.testReply;
      renderCardPreview();
    } catch(error) { toast(error.message); button.disabled = false; }
  }));
}
function editGroup(id, host) {
  const group=state.data.groups.find(g=>g.id===id);if(!group)return;
  const savedAlertsTime = group.alerts_time || state.settings?.notificationTime || '16:00';
  const supportsSummary = Object.hasOwn(group, 'shipping_summary_enabled');
  const savedSummaryTime = group.shipping_summary_time || state.settings?.shippingSummaryTime;
  const savedStockTime = group.stock_alerts_time || '09:00';
  const stockFields = `<div class="schedule-card"><label class="check-field"><input type="checkbox" name="stockAlertsEnabled" ${group.stock_alerts_enabled ? 'checked' : ''}>
    <span>แจ้งเตือนสินค้าถึงจุด Reorder<small>จำนวนพร้อมขาย ≤ จุด Reorder ของ ShipX</small></span></label>
    <div class="field"><label for="stock-alerts-time">เวลาแจ้งเตือนสต็อก (เวลาไทย)</label><input id="stock-alerts-time" name="stockAlertsTime" type="time" value="${esc(savedStockTime)}" required></div></div>`;
  const summaryFields = supportsSummary ? `<label class="check-field">
      <input type="checkbox" name="shippingSummaryEnabled" ${group.shipping_summary_enabled ? 'checked' : ''}>
      <span>ส่งสรุปงานที่จัดส่งรายวัน<small>ยอดออเดอร์ที่เข้าสถานะกำลังขนส่งในวันนั้น และออเดอร์ที่ต้องติดตาม แยก B2C และ B2B</small></span>
    </label><div class="field">
      <label for="shipping-summary-time">เวลาตัดยอดและส่งสรุป (เวลาไทย)</label>
      <input id="shipping-summary-time" name="shippingSummaryTime" type="time" step="60" value="${esc(savedSummaryTime)}" required>
    </div>` : '';
  state.modal=!host;const focused=document.activeElement, overlay=document.createElement('div');overlay.className='modal-backdrop';
  overlay.innerHTML=`<section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-header"><h2 id="modal-title">ตั้งค่ากลุ่มลูกค้า</h2><button class="btn small" id="close-modal" aria-label="ปิด">${icon('close',16)}</button></div><form id="mapping-form"><div class="modal-body"><div class="field"><label for="group-name">ชื่อกลุ่มสำหรับผู้ดูแล</label><input id="group-name" name="name" maxlength="120" value="${esc(group.name)}" placeholder="ชื่อกลุ่มลูกค้า"></div><small class="muted">LINE Group ID · ตรวจพบจาก Webhook</small><code class="modal-id">${esc(group.id)}</code><div class="field"><label for="company-id">บริษัทใน ShipX</label><select id="company-id" name="companyId"><option value="">ยังไม่ผูกบริษัท</option>${state.data.companies.map(c=>`<option value="${c.id}" ${c.id===group.company_id ? 'selected' : ''}>${esc(c.name)} · ID ${c.id}</option>`).join('')}</select></div>${!state.data.companies.length ? '<div class="error">ยังไม่มีรายชื่อบริษัท กรุณาดึงรายชื่อจาก ShipX ในหน้ากลุ่มลูกค้าก่อน</div>' : ''}<label class="check-field"><input type="checkbox" name="active" ${group.active?'checked':''}><span>เปิดใช้งานกลุ่ม<small>ต้องมี Bot อยู่ในกลุ่ม และยังไม่มีอีกกลุ่มเปิดใช้บริษัทเดียวกัน</small></span></label><label class="check-field"><input type="checkbox" name="orderEnabled" ${group.order_enabled?'checked':''}><span>อนุญาตสอบถามสถานะ Order<small>เห็นเฉพาะข้อมูลของบริษัทที่เลือกไว้ข้างบน</small></span></label><label class="check-field"><input type="checkbox" name="stockEnabled" ${group.stock_enabled?'checked':''}><span>อนุญาตสอบถามสต๊อก<small>จำนวนสินค้าพร้อมขายตาม SKU</small></span></label><label class="check-field"><input type="checkbox" name="reportEnabled" ${group.report_enabled?'checked':''}><span>อนุญาตดูรายงาน<small>ภาพรวมออเดอร์ กำหนดส่ง ความคืบหน้าแพ็ค และยอดขาย</small></span></label><label class="check-field"><input type="checkbox" name="alertsEnabled" ${group.alerts_enabled?'checked':''} ${!group.active||!group.report_enabled?'disabled':''}><span>แจ้งเตือนอัตโนมัติ<small>แจ้งออเดอร์กำหนดส่งวันนี้ที่แพ็คยังไม่เสร็จ แม้ไม่มีคนแท็กบอท</small></span></label>
    <div class="field">
      <label for="alerts-time">เวลาแจ้งเตือน (เวลาไทย)</label>
      <input id="alerts-time" name="alertsTime" type="time" step="60" value="${esc(savedAlertsTime)}" required>
    </div>${summaryFields}${stockFields}<div class="notice">${icon('shield',13)} ตรวจสอบว่าเป็นกลุ่มของบริษัทนี้จริงก่อนเปิดสิทธิ์ การเปลี่ยนบริษัทจะมีผลกับคำขอใหม่ทันที</div><div id="mapping-error" role="alert"></div></div><div class="modal-footer"><button type="button" class="btn" id="cancel-modal">ยกเลิก</button><button class="btn primary" type="submit">บันทึกการตั้งค่า</button></div></form></section>`;
  if (host) {
    const panel = overlay.firstElementChild;
    const body = panel.querySelector('.modal-body');
    const fields = body.querySelectorAll('.check-field');
    const heading = (label, target)=>{
      const title=document.createElement('h3');
      title.textContent=label;
      target.before(title);
    };
    heading('สิทธิ์การใช้งาน', fields[0]);
    heading('เวลาแจ้งเตือน', body.querySelector('[name="alertsEnabled"]').closest('label'));
    panel.className='panel editor-panel';
    panel.removeAttribute('aria-modal');
    panel.setAttribute('role','region');
    panel.querySelector('#close-modal').remove();
    panel.querySelector('#modal-title').innerHTML=`${esc(group.company_name || group.name || 'กลุ่มใหม่')}<small>${group.company_id ? 'Company ID '+group.company_id : 'รอผูกบริษัท'}</small>`;
    host.replaceChildren(panel);
  } else {
    document.body.append(overlay);
    document.getElementById('group-name').focus();
  }
  function close(){
    if (host) { editGroup(id,host); return; }
    state.modal=false;overlay.remove();document.removeEventListener('keydown',keys);focused?.focus();
  }
  function keys(e){if(e.key==='Escape')close();if(e.key==='Tab'){const els=[...overlay.querySelectorAll('button,input,select')].filter(x=>!x.disabled);if(e.shiftKey&&document.activeElement===els[0]){e.preventDefault();els.at(-1).focus();}else if(!e.shiftKey&&document.activeElement===els.at(-1)){e.preventDefault();els[0].focus();}}}
  if (!host) {
    document.addEventListener('keydown',keys);
    document.getElementById('close-modal').onclick=close;
  }
  document.getElementById('cancel-modal').onclick=close;
  const mappingForm=document.getElementById('mapping-form');
  const { active, stockEnabled, stockAlertsEnabled, stockAlertsTime, reportEnabled, alertsEnabled, alertsTime, shippingSummaryEnabled, shippingSummaryTime } = mappingForm.elements;
  const schedules = [[alertsEnabled, alertsTime]];
  if (supportsSummary) schedules.push([shippingSummaryEnabled, shippingSummaryTime]);
  const updateSchedules = () => {
    const eligible = active.checked && reportEnabled.checked;
    for (const [enabled, time] of schedules) {
      enabled.disabled = !eligible;
      if (!eligible) enabled.checked = false;
      time.disabled = !enabled.checked;
    }
    stockAlertsEnabled.disabled = !(active.checked && stockEnabled.checked);
    if (stockAlertsEnabled.disabled) stockAlertsEnabled.checked = false;
    stockAlertsTime.disabled = !stockAlertsEnabled.checked;
  };
  for (const field of [active, reportEnabled, ...schedules.map(([enabled]) => enabled)]) field.addEventListener('change', updateSchedules);
  for (const field of [stockEnabled, stockAlertsEnabled]) field.addEventListener('change', updateSchedules);
  updateSchedules();
  document.getElementById('mapping-form').addEventListener('submit',async e=>{
    e.preventDefault();const form=e.target, button=form.querySelector('[type=submit]');button.disabled=true;
    const body = {
      name: form.elements.name.value,
      companyId: form.companyId.value ? Number(form.companyId.value) : null,
      active: active.checked,
      orderEnabled: form.orderEnabled.checked,
      stockEnabled: form.stockEnabled.checked,
      reportEnabled: reportEnabled.checked,
      alertsEnabled: alertsEnabled.checked,
      alertsTime: alertsTime.value && alertsTime.value !== savedAlertsTime ? alertsTime.value : undefined,
      revision: group.revision,
      stockAlertsEnabled: stockAlertsEnabled.checked,
      stockAlertsTime: stockAlertsTime.value,
    };
    if (supportsSummary) {
      body.shippingSummaryEnabled = shippingSummaryEnabled.checked;
      if (shippingSummaryTime.value && shippingSummaryTime.value !== savedSummaryTime) body.shippingSummaryTime = shippingSummaryTime.value;
    }
    try {
      await api('/api/admin/groups/' + encodeURIComponent(id), { method: 'PUT', body: JSON.stringify(body) });
    } catch (error) {
      form.querySelector('#mapping-error').innerHTML = `<p class="error">${esc(error.message)}</p>`;
      button.disabled = false;
      return;
    }
    state.testReply = '';
    state.testMessage = null;
    if (!host) close();
    try { await refresh(); toast('บันทึกการตั้งค่ากลุ่มแล้ว'); }
    catch (error) { toast(error.message); }
  });
}
(async()=>{try{state.demo=(await api('/api/public')).demo;try{const session=await api('/api/admin/session');state.user=session.username;state.csrf=session.csrf;await refresh();}catch{login();}}catch(error){root.innerHTML=`<div class="empty">เชื่อมต่อระบบไม่สำเร็จ<br>${esc(error.message)}<br>กรุณาโหลดหน้านี้ใหม่</div>`;}})();
