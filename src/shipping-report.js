const types = [['b2c', 'B2C'], ['b2b', 'B2B'], ['unknown', 'ยังไม่ระบุประเภท']];
const stages = [['pickup', 'รอรถมารับ'], ['notReady', 'ยังไม่พร้อมจัดส่ง'], ['unknown', 'ต้องตรวจสถานะ']];
const number = new Intl.NumberFormat('th-TH');
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

function shippingOrderSections(orders) {
  return types.filter(([type]) => type !== 'unknown' || orders[type].length).map(([type, label]) => ({
    label,
    count: orders[type].length,
    stages: stages.map(([key, name]) => ({ key, name, orders: orders[type].filter(order => order.stage === key) })),
  }));
}

function renderShippingReport({ companyName, day, time, orders }) {
  if (orders.kind === 'shipped') return renderShippedReport({ companyName, day, time, orders: orders.items, basis: orders.basis });
  const issuesOnly = orders.kind === 'issues';
  const unpackedOnly = issuesOnly && orders.filter === 'unpacked';
  const orderRound = issuesOnly && orders.basis === 'order_cutoff';
  const orderMonitor = issuesOnly && orders.basis === 'shipping_date';
  const roundWindow = orders.cutoffMinuteInclusive ? 'ตั้งแต่ 14:01 น. ของวันก่อนหน้า ถึงจบนาที 14:00 น. ของรอบนี้' :
    'ตั้งแต่ 14:00 น. ของวันก่อนหน้า ถึงก่อน 14:00 น. ของรอบนี้';
  const orderDateFrom = orders.orderDateFrom;
  if (issuesOnly) orders = orders.items;
  const sections = shippingOrderSections(orders);
  const total = sections.reduce((sum, section) => sum + section.count, 0);
  const groups = sections.filter(section => section.count).map(section => `
    <section class="order-group">
      <h2>${section.label}<span>${number.format(section.count)} ออเดอร์</span></h2>
      ${section.stages.filter(stage => stage.orders.length).map(stage => `
        <div class="order-stage">
          <h3>${stage.key === 'notReady' && (unpackedOnly || orderMonitor) ? 'ยังแพ็คไม่เสร็จ' : stage.name} <span>${number.format(stage.orders.length)}</span></h3>
          <table aria-label="${section.label} ${stage.name}">
            <thead><tr><th scope="col">เลขออเดอร์</th><th scope="col">สถานะใน ShipX</th></tr></thead>
            <tbody>${stage.orders.map(order => `<tr><td>${escape(order.orderNo)}</td><td>${escape(order.status)}</td></tr>`).join('')}</tbody>
          </table>
        </div>`).join('')}
    </section>`).join('');
  return `<header class="report-header">
    <h1>${unpackedOnly ? 'ออเดอร์ที่ยังแพ็คไม่เสร็จ' : issuesOnly ? 'ออเดอร์ที่ต้องติดตาม' : 'ออเดอร์ที่ยังไม่ได้จัดส่ง'}</h1>
    <p class="company">${escape(companyName)}</p>
    <p class="report-time">${orderRound ? 'รอบจัดส่ง' : 'กำหนดส่ง'} ${escape(day.split('-').reverse().join('/'))} · ${orderRound || orderMonitor ? 'ข้อมูล ณ' : 'รอบ'} ${escape(time)} น. (เวลาไทย)</p>
    ${orderRound ? `<p class="report-time">นับเวลาสั่งซื้อ${roundWindow} · สถานะ ณ เวลาที่สร้างรายงาน</p>` : ''}
    ${orderDateFrom ? `<p class="report-time">ช่วงวันที่สั่ง ${escape(orderDateFrom.split('-').reverse().join('/'))}–${escape(day.split('-').reverse().join('/'))}</p>` : ''}
    <p class="report-total"><strong>${number.format(total)}</strong> ออเดอร์</p>
  </header>${groups || '<p class="empty">ไม่มีออเดอร์ที่ต้องติดตามในรอบนี้</p>'}`;
}

const channelNames = { shopee: 'Shopee', lazada: 'Lazada', tiktok: 'TikTok', lineShopping: 'LINE Shopping', express: 'Express', b2b: 'B2B', b2bExpress: 'B2B Express', other: 'อื่น ๆ', unknownType: 'ยังไม่ระบุประเภท' };
const shippingPlatforms = [
  ['shopee', 'Shopee', 'shopee'], ['lazada', 'Lazada', 'lazada'], ['tiktok', 'TikTok', 'tiktok'],
  ['lineShopping', 'LINE Shopping', 'line-shopping'], ['other', 'อื่น ๆ', null],
];
const expressPlatform = order => shippingPlatforms.some(([key]) => key === order.platform) ? order.platform : 'other';
const transitionClock = new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', calendar: 'gregory' });
function renderShippedReport({ companyName, day, time, orders, basis }) {
  const transitions = ['status_transition','history_latest_transition'].includes(basis);
  const inTransitOnly = basis === 'platform_history_in_transit';
  const channels = Object.entries(channelNames).flatMap(([key, name]) => key === 'express' ?
    shippingPlatforms.map(([platform, label]) => ({ name: `${label} (Express)`, rows: orders.filter(order => order.channel === 'express' && expressPlatform(order) === platform) })) :
    [{ name, rows: orders.filter(order => order.channel === key) }]).filter(group => group.rows.length);
  return `<header class="report-header"><h1>${inTransitOnly ? 'ออเดอร์กำลังขนส่ง' : 'ออเดอร์ที่จัดส่งแล้ว'}</h1>
    <p class="company">${escape(companyName)}</p>
    <p class="report-time">${transitions ? 'วันที่เปลี่ยนเป็นกำลังขนส่ง' : 'วันที่รายงานจัดส่ง'} ${escape(day.split('-').reverse().join('/'))} · ถึง ${escape(time)} น. (เวลาไทย)</p>
    ${basis === 'platform_history' ? '<p class="report-time">อ้างอิงรายการสแกนส่งออกครบทุกกล่องจากรายงานจัดส่งของ ShipX</p>' : ''}
    ${basis === 'platform_history' ? '<p class="report-notice">รายงานเก่านี้ยังไม่กรองสถานะกำลังขนส่ง กรุณาขอรายงานใหม่จาก Shiny เพื่อใช้เงื่อนไขล่าสุด</p>' : ''}
    ${inTransitOnly ? '<p class="report-time">เฉพาะสถานะกำลังขนส่งเมื่อตรวจข้อมูล · อ้างอิงรายการในรายงานสแกนของวันที่เลือก</p>' : ''}
    ${transitions ? `<p class="report-time">${basis === 'history_latest_transition' ? 'คัดจากรายงานจัดส่ง โดยใช้วันที่เข้าสถานะกำลังขนส่งล่าสุด · ' : ''}วัน–เวลาขนส่งเข้ารับอ้างอิงเวลาใน Timeline ที่ ShipX บันทึกเปลี่ยนเป็น “กำลังขนส่ง”</p>` : ''}
    <p class="report-total"><strong>${number.format(orders.length)}</strong> ออเดอร์</p></header>
    ${channels.map(group => `<section class="order-group"><h2>${group.name}<span>${number.format(group.rows.length)} ออเดอร์</span></h2>
      <div class="order-table"><table class="shipped-orders" aria-label="${inTransitOnly ? 'ออเดอร์กำลังขนส่ง' : 'ออเดอร์ที่จัดส่งแล้ว'} ${group.name}"><thead><tr><th scope="col">เลขออเดอร์</th><th scope="col">ประเภท</th>${inTransitOnly ? '<th scope="col">สถานะเมื่อตรวจข้อมูล</th>' : ''}${transitions ? '<th scope="col">วัน–เวลาขนส่งเข้ารับ (เวลาไทย)</th>' : ''}</tr></thead>
      <tbody>${group.rows.map(order => `<tr><td>${escape(order.orderNo)}</td><td>${escape(order.type)}</td>${inTransitOnly ? `<td><span class="report-status">${order.statusCode === 2005 ? 'กำลังขนส่ง' : 'ยังไม่ยืนยันสถานะ'}</span></td>` : ''}${transitions ? `<td>${order.shippedAt && Number.isFinite(Date.parse(order.shippedAt)) ? `<time datetime="${escape(order.shippedAt)}">${escape(transitionClock.format(new Date(order.shippedAt)))}</time>` : '—'}</td>` : ''}</tr>`).join('')}</tbody></table></div></section>`).join('')}`;
}

function shippedReportLink(store, group, report, time, origin, now = Date.now(), source = 'notification') {
  if (!report.total || !origin || !Array.isArray(report.orders) || report.orders.length !== report.total) return undefined;
  const link = new URL('/shipping-orders', origin);
  link.hash = store.saveShippingReport(group, report.date, time, { kind: 'shipped', source, basis: report.basis, items: report.orders }, now);
  return link.href;
}

function renderShippingScan(companyName, view) {
  const { job, report, checked, ready, failed } = view;
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(job.cutoff));
  if (ready) return renderShippingReport({ companyName, day: job.day, time, orders: { kind: 'shipped', basis: report.basis, items: report.orders } });
  const phase = job.state === 'listing' ? `อ่านรายการออเดอร์แล้ว ${number.format(job.listed)} รายการ · ตรวจรายละเอียดแล้ว ${number.format(checked)} รายการ` : `ตรวจรายละเอียดแล้ว ${number.format(checked)} / ${number.format(job.listed)} ออเดอร์`;
  return `<header class="report-header"><h1>${failed ? 'ยังรวบรวมรายงานไม่ครบ' : 'กำลังรวบรวมรายงานจัดส่ง'}</h1>
    <p class="company">${escape(companyName)}</p><p class="report-time">${escape(job.day.split('-').reverse().join('/'))} · ข้อมูลถึง ${escape(time)} น. (เวลาไทย)</p>
    <p class="report-time">${escape(phase)}</p></header>
    <section class="order-group"><h2>${failed ? 'ตรวจข้อมูลจาก ShipX ไม่สำเร็จ' : 'รายการที่พบระหว่างตรวจสอบ'}</h2>
    <p>${failed ? 'ยังไม่แสดงยอดรวม กรุณาลองถาม Shiny ใหม่หรือติดต่อแอดมิน' : 'หน้านี้อัปเดตอัตโนมัติ ยังตรวจไม่ครบจึงยังไม่ใช่ยอดรวมสุดท้าย'}</p>
    ${report.orders.length ? `<p>พบแล้ว ${number.format(report.orders.length)} ออเดอร์</p><ul>${report.orders.slice(0, 20).map(order => `<li>${escape(order.orderNo)}</li>`).join('')}</ul>` : '<p>กำลังอ่านข้อมูล กรุณารอสักครู่</p>'}
    ${report.orders.length > 20 ? '<p>แสดงตัวอย่าง 20 รายการ รายการทั้งหมดจะแสดงเมื่อรวบรวมครบ</p>' : ''}</section>`;
}

function shippingIssuesLink(store, group, report, time, origin, now = Date.now(), source = 'reply', filter = 'all') {
  const followUp = report.followUp, unpackedOnly = filter === 'unpacked';
  if (!['all', 'unpacked'].includes(filter) || !origin || !followUp || !types.every(([key]) => Array.isArray(followUp[key]))) return undefined;
  const items = unpackedOnly ? Object.fromEntries(types.map(([key]) => [key, followUp[key].filter(order => order.stage === 'notReady')])) : followUp;
  const expected = report.toPack + (unpackedOnly ? 0 : report.unknown);
  if (!Number.isSafeInteger(expected) || expected <= 0 ||
      Object.values(items).reduce((sum, rows) => sum + rows.length, 0) !== expected) return undefined;
  const link = new URL('/shipping-orders', origin);
  link.hash = store.saveShippingReport(group, report.date, time, { kind: 'issues', source, ...(unpackedOnly ? { filter } : {}),
    ...(report.basis === 'shipping_date' ? { basis: report.basis } : {}),
    ...(report.orderDateFrom ? { orderDateFrom: report.orderDateFrom } : {}), items }, now);
  return link.href;
}

function orderMonitorLink(store, group, day, time, origin, now = Date.now()) {
  const toReview = day.unknown + (day.pendingCancellation ?? 0);
  const url = shippingIssuesLink(store, group, { date: day.date, toPack: day.unpacked, unknown: toReview,
    followUp: day.followUp, basis: 'shipping_date' }, time, origin, now);
  return { date: day.date, count: day.unpacked + toReview, toReview, url };
}

function shippingReportPage(preview) {
  const assets = preview ? '../public/' : '/';
  return `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow,noarchive">
  <title>รายการออเดอร์ | ShipX</title>
  <link rel="stylesheet" href="${assets}shipping-orders.css">
  ${preview ? '' : '<script src="/shipping-orders.js" defer></script>'}
</head>
<body>
  <main id="shipping-report" ${preview ? '' : 'aria-busy="true"'}>
    ${preview ? renderShippingReport(preview) : '<p role="status" class="empty">กำลังเปิดรายการออเดอร์…</p>'}
  </main>
  <noscript><p class="empty">กรุณาเปิด JavaScript เพื่อดูรายการออเดอร์</p></noscript>
</body>
</html>`;
}

module.exports = { shippingOrderSections, renderShippingReport, renderShippingScan, shippingReportPage, shippedReportLink, shippingIssuesLink, orderMonitorLink, shippingPlatforms, expressPlatform };
