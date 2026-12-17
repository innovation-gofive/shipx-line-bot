const { shippingOrderSections, shippingPlatforms, expressPlatform } = require('./shipping-report');
const { statusTheme, CANCEL_PENDING_LABEL } = require('./status');
const { stockCoverage } = require('./stock-report');
const { TIMELINE_PAGE_SIZE } = require('./order-timeline');
const ink = '#172338', muted = '#667489', accent = '#0B62BE', warning = '#9C420E';
const number = new Intl.NumberFormat('th-TH');
const money = new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt = value => number.format(value);
const dateLabel = date => date.split('-').reverse().join('/');
const text = (value, options = {}) => ({ type: 'text', text: value, wrap: true, color: ink, size: 'sm', ...options });
const box = (contents, options = {}) => ({ type: 'box', layout: 'vertical', contents, spacing: 'sm', ...options });
const pair = ([label, value, highlight, style = {}], emphasis) => style.orderLine ? box([
  text(label, { weight: 'bold', color: accent, wrap: false, maxLines: 1, adjustMode: 'shrink-to-fit' }),
  text(value, { size: 'xs', color: style.color || muted }),
], { spacing: 'xs', margin: 'sm' }) : ({
  type: 'box', layout: 'horizontal', spacing: 'sm',
  contents: emphasis ? [
    text(label, { flex: 4, gravity: 'center', weight: 'bold', color: '#FFD36C', size: 'md' }),
    text(value, { flex: 6, align: 'end', weight: 'bold', color: '#FFFFFF', size: 'xxl' }),
  ] : [
    ...(style.logo ? [{ type: 'image', url: style.logo, size: 'xxs', aspectRatio: '1:1', flex: 0, margin: 'none' }] : []),
    text(label, { color: muted, flex: /^[\d,.%-]+$/.test(value) ? 7 : 4 }),
    text(value, { flex: /^[\d,.%-]+$/.test(value) ? 3 : 6, align: 'end', weight: 'bold', color: style.color || (highlight ? warning : ink) }),
  ],
});

function card(title, subtitle, sections, note, altDetail = subtitle, metric, footerLabel = 'Shiny × ShipX', theme = {}) {
  const lines = [title, subtitle].filter(Boolean);
  if (metric) lines.push(`${metric.label}: ${metric.value}`);
  const cards = sections.map(({ heading, rows, detail, emphasis }) => {
    if (heading) lines.push(heading);
    lines.push(...rows.map(([k, v]) => `${k}: ${v}`));
    if (detail) lines.push(detail);
    return box([
      ...(heading ? [text(heading, { size: 'sm', weight: 'bold', color: accent })] : []),
      ...rows.map(row => pair(row, emphasis)),
      ...(detail ? [text(detail, { size: 'xs', color: muted, margin: 'sm' })] : []),
    ], { backgroundColor: emphasis ? '#172C49' : '#F5F7FB', paddingAll: '16px', cornerRadius: '14px', borderWidth:'1px', borderColor:emphasis ? '#172C49' : '#E6ECF3' });
  });
  if (note) lines.push(note);
  const reply = {
    text: lines.join('\n'),
    message: {
      type: 'flex', altText: `${title} · ${altDetail}`.slice(0, 350).toWellFormed(),
      contents: theme.monitor ? packingMonitor(theme.monitor, footerLabel) : {
        type: 'bubble', size: 'mega',
        header: box([text('SHINY  ×  SHIPX', {size:'xxs',weight:'bold',color:theme.color || '#FFD36C'}),
          ...(theme.logo ? [box([
            { type: 'image', url: theme.logo, size: 'xxs', aspectRatio: '1:1', flex: 0 },
            text(title, { size: 'lg', weight: 'bold', color: theme.color || '#FFFFFF', flex: 1, gravity: 'center' }),
          ], { layout: 'horizontal', spacing: 'sm' })] : [text(title, { size: 'lg', weight: 'bold', color: theme.color || '#FFFFFF' })]),
          text('ผู้ช่วยดูแลงานคลังของคุณ', { color: theme.color || '#D6E2F2', size: 'xxs' })],
          { backgroundColor: theme.background || '#172C49', paddingTop: '20px', paddingBottom: '18px', paddingStart: '20px', paddingEnd: '20px' }),
        body: box([text(subtitle, { size: theme.color ? 'lg' : 'md', weight:'bold', color:ink }),
          ...(metric ? [box([text(metric.value, { size: 'xxl', weight: 'bold', color: metric.warning ? warning : accent }), text(metric.label, { size: 'xs', color: muted })],
            {backgroundColor:metric.warning?'#FFF5E6':'#EAF4FF',paddingAll:'16px',cornerRadius:'14px'})] : []),
          ...cards, ...(note ? [text(note, { size: 'xs', color: muted })] : [])],
          { spacing: 'md', paddingAll: '20px' }),
        footer: box([text(footerLabel, { color: muted, size: 'xxs', align: 'center',weight:'bold' })], { backgroundColor: '#FFFFFF', paddingAll: '16px' }),
      },
    },
  };
  Object.defineProperty(reply, 'view', { value: { title, subtitle, sections, note, altDetail, metric, footerLabel, theme, variables: {} } });
  return reply;
}
function withVariables(reply, variables) { reply.view.variables = variables; return reply; }

function addCompanyHeader(reply, companyName) {
  if (reply.message?.type !== 'flex') return reply;
  const company = (typeof companyName === 'string' ? companyName.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 150).toWellFormed() : '') || 'ยังไม่ระบุชื่อบริษัท';
  const footerLabel = `${company} x APF`;
  const stamp = bubble => {
    if (bubble?.type !== 'bubble' || !bubble.header?.contents) return;
    if (reply.view?.theme.monitor) {
      bubble.header.contents[0].contents[1].text = company;
    } else {
      // Replace the generic tagline while preserving the title and status colours.
      bubble.header.contents[2] = text(company, { weight: 'bold', size: 'sm', color: bubble.header.contents[0]?.color || '#FFFFFF' });
    }
    const branding = bubble.footer?.contents?.at(-1);
    if (branding?.type === 'text') branding.text = footerLabel;
  };
  if (reply.message.contents.type === 'carousel') reply.message.contents.contents.forEach(stamp);
  else stamp(reply.message.contents);
  if (reply.view) reply.view.footerLabel = footerLabel;
  if (!reply.message.altText.startsWith(`${company} · `)) reply.message.altText = `${company} · ${reply.message.altText}`.slice(0, 350).toWellFormed();
  return reply;
}

function handoffReply(id, companyName, reason) {
  const reference = id ? `SH-${String(id).padStart(6,'0')}` : 'รอตรวจสอบเพิ่มเติม';
  return card('💬 ให้แอดมินช่วยดูต่อค่ะ', reason==='company_access_not_verified'?'ขณะนี้ Shiny ยังตรวจสอบข้อมูลบริษัทนี้ไม่ได้ค่ะ':'Shiny ยังยืนยันคำตอบนี้ไม่ได้ค่ะ',
    [{ rows:[['สถานะ','รอแอดมินตรวจสอบ'],...(id ? [['เลขรับเรื่อง',reference]] : [])], detail:'รอทางแอดมินตรวจสอบเพิ่มเติมให้นะคะ 💛' }],
    id ? 'บันทึกคำถามให้ทีมดูแลแล้วค่ะ' : 'แอดมินจะช่วยตรวจข้อมูลเพิ่มเติมให้ค่ะ', reference,undefined,companyName || 'Shiny × ShipX',
    {color:'#9C650C',background:'#FFF1CF'});
}

function adminRequestReply(id, message, companyName) {
  const reference = id ? `SH-${String(id).padStart(6, '0')}` : 'ตัวอย่าง';
  return card('📨 ฝากเรื่องถึงแอดมิน', id ? 'เปิดเรื่องให้แอดมินตรวจสอบแล้วจ้าาา' : 'ตัวอย่างการฝากเรื่องถึงแอดมิน',
    [{ rows: [['สถานะ', id ? 'รอแอดมินตรวจสอบ' : 'ยังไม่ได้ส่งข้อความ'], ...(id ? [['เลขรับเรื่อง', reference]] : [])], detail: message }],
    id ? 'บันทึกข้อความไว้แล้ว รอทางแอดมินตรวจสอบเพิ่มเติมให้จ้าาา' : 'นี่เป็นตัวอย่าง ยังไม่ได้ส่งเข้ากลุ่มแอดมิน', reference, undefined, companyName);
}

function orderReply(order, companyName) {
  const theme = statusTheme(order.status);
  const rows = [['สถานะล่าสุด', order.status, false, {color: theme.color}]];
  if (order.carrier) rows.push(['ขนส่ง', order.carrier]);
  if (order.tracking) rows.push(['เลขพัสดุ', order.tracking]);
  return withVariables(card('📦 สถานะออเดอร์', `เลขออเดอร์ ${order.orderNo}`, [{ rows }], null,
    `${order.orderNo} · ${order.status}`, undefined, companyName || undefined, theme), { status: order.status });
}

const timelineClock = new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', calendar: 'gregory' });
function timelineTime(timestamp) {
  if (!timestamp) return 'ShipX ไม่ระบุเวลา';
  if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(timestamp)) return `${dateLabel(timestamp.slice(0, 10))} ${timestamp.slice(11, 16)}\nAPI ไม่ระบุเขตเวลา`;
  return `${timelineClock.format(new Date(timestamp))} น. (เวลาไทย)`;
}
function orderTimelineReply(result, companyName, page = 0) {
  const { order, events } = result;
  if (!events.length) return card('📦 ไทม์ไลน์ออเดอร์', `เลขออเดอร์ ${order.orderNo}`,
    [{ rows: [['สถานะปัจจุบัน', order.status]] }], 'ShipX ยังไม่มีประวัติการเปลี่ยนสถานะสำหรับออเดอร์นี้', undefined, undefined, companyName);
  const pages = Math.ceil(events.length / TIMELINE_PAGE_SIZE), selected = Math.max(0, Math.min(page, pages - 1)), start = selected * TIMELINE_PAGE_SIZE;
  const visible = events.slice().reverse().slice(start, start + TIMELINE_PAGE_SIZE);
  const note = pages > 1 ? `แสดง ${start + 1}–${start + visible.length} จาก ${events.length} เหตุการณ์ · ดูประวัติเพิ่มเติมได้ด้านล่าง` : `ประวัติที่ ShipX บันทึกไว้ ${events.length} เหตุการณ์`;
  // Keep the timeline canonical; the AI presenter must not reorder historical events.
  const reply = { ...card('📋 ไทม์ไลน์ออเดอร์', `เลขออเดอร์ ${order.orderNo}`, [], note,
    `${order.orderNo} · ${order.status}`, undefined, companyName) };
  const current = statusTheme(order.status);
  const rows = visible.map((event, index) => {
    const latest = start === 0 && index === 0, theme = statusTheme(event.status);
    const dot = box([], { width: '12px', height: '12px', cornerRadius: '6px', borderWidth: '2px',
      borderColor: latest ? '#F5B800' : '#C3CBD7', backgroundColor: latest ? '#FFD02E' : '#FFFFFF' });
    const rail = box([dot, ...(index < visible.length - 1 ? [box([], { width: '2px', height: '48px', backgroundColor: '#E0E5EC', margin: 'xs', offsetStart: '5px' })] : [])],
      { width: '14px', flex: 0, paddingTop: '5px', spacing: 'none' });
    return box([rail, box([
      box([text(event.status, { weight: 'bold', size: 'sm', color: theme.color })],
        { backgroundColor: theme.background, paddingTop: '5px', paddingBottom: '5px', paddingStart: '10px', paddingEnd: '10px', cornerRadius: '8px' }),
      text(`${latest ? 'ล่าสุดที่บันทึก · ' : ''}${timelineTime(event.timestamp).replace(' น. (เวลาไทย)', '')}`, { size: 'xs', color: muted }),
    ], { flex: 1, spacing: 'xs', paddingBottom: index < visible.length - 1 ? '16px' : '0px' })],
    { layout: 'horizontal', spacing: 'md' });
  });
  reply.message.contents.body.contents.splice(1, 0,
    box([text(`ปัจจุบัน · ${order.status}`, { weight: 'bold', color: current.color })],
      { backgroundColor: current.background, paddingAll: '12px', cornerRadius: '10px' }),
    text('ประวัติสถานะ · ล่าสุดอยู่ด้านบน · เวลาไทย', { size: 'xs', color: muted }),
    box(rows, { spacing: 'none' }));
  reply.text = [`ไทม์ไลน์ออเดอร์ ${order.orderNo} · สถานะปัจจุบัน: ${order.status}`,
    ...visible.map(event => `• ${event.status} · ${timelineTime(event.timestamp)}`), note].join('\n');
  return { ...reply, timelinePage: selected, timelinePages: pages };
}

// Add after AI presentation, which reconstructs a card from verified sections.
function addShippingIssuesLink(reply, url) {
  const monitor = reply.view?.theme.monitor;
  if (monitor) {
    if (monitor.toPack && url) reply.message.contents.body.contents.push(box([
      text(`ดู ${fmt(monitor.toPack)} ออเดอร์ที่ยังแพ็กไม่เสร็จ ›`, { color: '#FFFFFF', align: 'center', weight: 'bold' }),
    ], { backgroundColor: '#064ECB', paddingAll: '12px', cornerRadius: '10px', margin: 'lg',
      action: { type: 'uri', label: 'ดูออเดอร์ที่ยังแพ็กไม่เสร็จ', uri: url } }));
    return reply;
  }
  if (url) reply.message.contents.body.contents.push(text('ดูออเดอร์ที่ต้องติดตามทั้งหมด ›', {
    size: 'xs', color: accent, align: 'center', margin: 'sm',
    action: { type: 'uri', label: 'ดูออเดอร์ทั้งหมด', uri: url },
  }));
  return reply;
}

function addOrderMonitorLinks(reply, links) {
  const start = 1 + (reply.view.metric ? 1 : 0);
  reply.view.sections.forEach((section, index) => {
    const entry = links.find(link => link.date === section.date);
    if (!entry || !entry.count) return;
    const sectionBox = reply.message.contents.body.contents[start + index];
    if (sectionBox?.type !== 'box') return;
    const label = entry.toReview ? 'ดูออเดอร์ที่ต้องติดตาม' : 'ดูออเดอร์ที่ยังไม่แพ็ค';
    sectionBox.contents.push(entry.url ? text(`${label} (${fmt(entry.count)}) ›`, {
      size: 'xs', color: accent, align: 'center', margin: 'md',
      action: { type: 'uri', label: 'ดูรายการออเดอร์', uri: entry.url },
    }) : text('รายการออเดอร์ยังไม่พร้อม กรุณาลองสอบถามใหม่', { size: 'xs', color: muted, margin: 'sm' }));
  });
  return reply;
}

function stockOverviewReply(report, reorderOnly = false, companyName = '', _page = 0, url) {
  const rows = [
    ['SKU ทั้งหมด', fmt(report.totalSkus)], ['มีพร้อมขาย', fmt(report.readySkus)],
    ['สินค้าหมด', fmt(report.outOfStockSkus), report.outOfStockSkus > 0],
    ['ถึงจุด Reorder', fmt(report.reorderSkus), report.reorderSkus > 0],
  ];
  const sections = reorderOnly ? report.reorder.slice(0, 3).map(item => ({
    heading: [item.sku, item.name?.slice(0, 40)].filter(Boolean).join(' · '),
    rows: [
      ['พอขายได้', stockCoverage(item).label, true], ['พร้อมขาย', `${fmt(item.ready)} หน่วย`],
    ],
  })) : [{ heading: 'เช็กจำนวนพร้อมขาย', rows }];
  if (!sections.length) sections.push({ rows: [['ผลการตรวจ', 'ยังไม่มี SKU ถึงจุด Reorder']] });
  const previewNote = reorderOnly && report.reorderSkus > 3 ? `แสดงตัวอย่าง 3 จาก ${fmt(report.reorderSkus)} SKU · อีก ${fmt(report.reorderSkus - 3)} รายการดูในลิงก์ · ` : '';
  const reply = card(reorderOnly ? '🔔 สินค้าที่ควรเติม' : '📦 ภาพรวมสต็อก', companyName || 'ข้อมูลของบริษัทในกลุ่มนี้', sections,
    `${previewNote}${reorderOnly ? 'จำนวนวันเป็นค่าประมาณ' : 'นับเฉพาะจำนวนพร้อมขาย'}${report.missingThresholdSkus ? ` · ยังไม่มีจุด Reorder ${fmt(report.missingThresholdSkus)} SKU` : ''}`,
    `${fmt(report.reorderSkus)} SKU ควรเติม`, { label: reorderOnly ? 'ควรเติมสินค้า' : 'จำนวน SKU', value: fmt(reorderOnly ? report.reorderSkus : report.totalSkus), warning: reorderOnly && report.reorderSkus > 0 }, companyName || undefined);
  if (url) {
    const details = new URL(url);
    if (reorderOnly) details.searchParams.set('filter', 'reorder');
    reply.message.contents.body.contents.push(text(reorderOnly ? 'ดูสินค้าที่ควรเติมทั้งหมด ›' : 'ดูรายละเอียดสต็อกทั้งหมด ›', { size: 'xs', color: accent, align: 'center', margin: 'sm',
      action: { type: 'uri', label: 'ดูรายละเอียดสต็อก', uri: details.href } }));
  }
  return reply;
}

function stockReply(stock) {
  const rows = [['SKU', stock.sku]];
  if (stock.name) rows.push(['สินค้า', stock.name]);
  rows.push(['พอขายได้', stockCoverage(stock).label]);
  if (Number.isFinite(stock.avgDay)) rows.push(['ใช้เฉลี่ยต่อวัน', `${fmt(stock.avgDay)} หน่วย`]);
  if (stock.qtyToOrder > 0) rows.push(['แนะนำเติม', `${fmt(stock.qtyToOrder)} หน่วย`, true]);
  return withVariables(card('📦 เช็กสต็อกให้แล้ว', 'พร้อมขายเท่าไหร่ พอขายได้อีกกี่วัน', [{ rows }],
    stock.ready > 0 ? 'จำนวนวันเป็นค่าประมาณจากข้อมูลยอดใช้ของ ShipX' : 'สินค้าหมดแล้ว ให้ทีมช่วยเช็กการเติมสินค้าได้เลย',
    `${stock.sku} · พร้อมขาย ${fmt(stock.ready)}`, { label: 'จำนวนพร้อมขาย', value: fmt(stock.ready), warning: stock.ready <= 0 }), { ready: fmt(stock.ready) });
}

function overviewReply(days, offset = 0) {
  const entries = days.map((day, index) => ({ day, offset: offset === null ? null : offset + index })).filter(({ day, offset: dayOffset }) =>
    days.length === 1 || dayOffset <= 1 || day.unpacked || (day.problems ?? day.attention) || day.pendingCancellation || day.unknown);
  days = entries.map(entry => entry.day);
  const hasPending = days.some(d => d.unpacked || d.awaitingShipment || d.attention);
  const hasUnknown = days.some(d => d.unknown);
  const status = hasPending ? 'ยังมีออเดอร์ที่ต้องดำเนินการค่ะ' :
    hasUnknown ? 'มีบางออเดอร์ที่ยังแยกสถานะไม่ได้ค่ะ' : 'ไม่พบออเดอร์ค้างในสถานะที่ตรวจได้ค่ะ';
  const dayLabels = ['วันนี้', 'เมื่อวาน', 'สองวันก่อน'];
  const selectedDay = days.length === 1 ? dayLabels[entries[0].offset] : undefined;
  const subtitle = days.length === 1 ? `กำหนดส่ง${selectedDay ? `${selectedDay} ·` : ''} ${dateLabel(days[0].date)}` : 'สรุปออเดอร์ตามวันกำหนดส่ง';
  const sections = days.map((day, i) => ({
    date: day.date,
    heading: days.length > 1 ? `${dayLabels[entries[i].offset]} · ${dateLabel(day.date)}` : undefined,
    rows: [
      ...(days.length > 1 ? [['ออเดอร์ทั้งหมด', fmt(day.total)]] : []),
      ['ยกเลิก', Number.isInteger(day.cancelled) ? fmt(day.cancelled) : 'ยังตรวจสอบไม่ได้', false, { color: '#E11D48' }],
      ...(day.pendingCancellation ? [[CANCEL_PENDING_LABEL, fmt(day.pendingCancellation), true, { color: statusTheme(CANCEL_PENDING_LABEL).color }]] : []),
      ['แพ็คแล้ว', fmt(day.packed ?? day.awaitingShipment + day.complete - (day.cancelled || 0)), false, { color: '#059669' }],
      ['ยังไม่แพ็ค', fmt(day.unpacked), day.unpacked > 0],
      ['มีปัญหา / ของหมด', fmt(day.problems ?? day.attention), (day.problems ?? day.attention) > 0, { color: '#E11D48' }],
      ...(day.returns ? [['อยู่ระหว่างคืน / คืนแล้ว', fmt(day.returns)]] : []),
      ...(day.unknown ? [['ต้องตรวจเพิ่ม', fmt(day.unknown), true]] : []),
    ],
  }));
  const reply = withVariables(card('📋 มอนิเตอร์ออเดอร์', subtitle, sections,
    'อ้างอิงวันกำหนดส่งใน ShipX ตามเวลาไทย', status,
    days.length === 1 ? { label: 'ออเดอร์ตามกำหนดส่ง', value: `${fmt(days[0].total)} ออเดอร์` } : undefined), {
    total: fmt(days.reduce((sum, day) => sum + day.total, 0)),
    unpacked: fmt(days.reduce((sum, day) => sum + day.unpacked, 0)),
    unknown: fmt(days.reduce((sum, day) => sum + day.unknown, 0)),
  });
  reply.view.fixedOrder = true;
  return reply;
}

function salesReply(report) {
  const period = report.from === report.to ? dateLabel(report.to) : `${dateLabel(report.from)} ถึง ${dateLabel(report.to)}`;
  return withVariables(card('📊 รายงานยอดขาย', `ช่วงวันที่ ${period}`, [{ rows: [
    ['ยอดขายตาม ShipX', money.format(report.totalRevenue)],
    ['จำนวนออเดอร์', fmt(report.totalOrders)],
    ['จำนวนสินค้า', fmt(report.totalItems)],
  ] }], 'ตัวเลขรวมตามรายงาน ShipX ของบริษัทที่ผูกกับกลุ่ม'), { revenue: money.format(report.totalRevenue), orders: fmt(report.totalOrders) });
}

function packingMonitor(report, footerLabel) {
  const { assetBase, due, packed, packedPercent, toPack, readyToShip, shipped, cancelled, returns, unknown, scheduled } = report;
  const complete = due > 0 && packed === due;
  const gold = '#FFDA54', green = '#066436', blue = '#0754D6';
  const image = (name, size, fallback) => assetBase
    ? { type: 'image', url: new URL(`/assets/monitor/${name}.png`, assetBase).href, size, aspectRatio: '1:1', flex: 0, gravity: 'center' }
    : text(fallback, { flex: 0, gravity: 'center', color: name === 'calendar' ? gold : ink });
  const header = box([
    box([
      text('SHINY × SHIPX', { weight: 'bold', size: 'xs', color: gold, flex: 0, wrap: false }),
      text('ยังไม่ระบุชื่อบริษัท', { weight: 'bold', size: 'xs', color: '#FFFFFF', align: 'end', flex: 1 }),
    ], { layout: 'horizontal', spacing: 'md' }),
    text('มอนิเตอร์ออเดอร์', { size: 'xl', color: '#FFFFFF', weight: 'bold' }),
    box([image('calendar', '18px', '📅'),
      text(`วันที่ ${dateLabel(report.date)}`, { size: 'md', color: gold, weight: 'bold', flex: 1 }),
    ], { layout: 'horizontal' }),
    ...(assetBase ? [{ ...image('waves', '105px'), aspectRatio: '2:1', position: 'absolute', offsetEnd: '0px', offsetBottom: '0px' }] : []),
  ], { paddingAll: '18px', spacing: 'xs', backgroundColor: '#061E41',
    background: { type: 'linearGradient', angle: '105deg', startColor: '#041A39', endColor: '#06479E' } });

  const body = [];
  if (due) {
    body.push(box([
      image(complete ? 'complete' : 'packing', '38px', complete ? '✅' : '📦'),
      box([
        box([
          text(`${fmt(packedPercent)}%`, { size: 'xxl', weight: 'bold', color: complete ? green : blue, flex: 0, wrap: false }),
          text(complete ? 'แพ็กครบแล้ว' : 'กำลังแพ็ก', { size: 'lg', weight: 'bold', color: complete ? green : ink, gravity: 'center', flex: 1, adjustMode: 'shrink-to-fit' }),
        ], { layout: 'horizontal' }),
        text(`${fmt(packed)} จาก ${fmt(due)} ออเดอร์`, { color: muted, weight: 'bold' }),
      ], { flex: 1, spacing: 'none' }),
    ], { layout: 'horizontal' }));
    // Integer flex weights preserve tenths of a percent without rounding an unfinished run to 100%.
    const filled = Math.round(packedPercent * 10);
    body.push(box([
      ...(filled ? [box([], { flex: filled, height: '10px', cornerRadius: '5px', backgroundColor: complete ? '#08B453' : '#086AF6' })] : []),
      ...(filled < 1000 ? [box([], { flex: 1000 - filled, height: '10px' })] : []),
    ], { layout: 'horizontal', spacing: 'none', margin: 'lg', height: '10px', cornerRadius: '5px', backgroundColor: '#E5E9F0' }));
  } else {
    body.push(text('ไม่มีออเดอร์ต้องแพ็ก', { weight: 'bold', size: 'lg', align: 'center' }));
  }

  const rows = [
    ['pending', '📦', 'ยังแพ็กไม่เสร็จ', toPack, toPack ? '#CB4900' : ink],
    ...(unknown ? [['review', '⚠️', 'ต้องตรวจสถานะเพิ่ม', unknown, warning]] : []),
    ['ready', '📦', 'แพ็กแล้ว รอส่ง', readyToShip],
    ['shipped', '🚚', 'ส่งออกจากคลังแล้ว', shipped],
    ['cancelled', '❌', 'ยกเลิก', cancelled],
    ...(returns ? [['returns', '↩️', 'อยู่ระหว่างคืน / คืนแล้ว', returns]] : []),
    ['total', '📋', 'ออเดอร์ทั้งหมด', scheduled],
  ];
  body.push(box(rows.flatMap(([name, fallback, label, count, color = ink], i) => [
    ...(i ? [{ type: 'separator', color: '#DFE5ED' }] : []),
    box([image(name, '21px', fallback),
      text(label, { weight: 'bold', flex: 1, gravity: 'center' }),
      text(fmt(count), { weight: 'bold', size: 'md', flex: 0, align: 'end', color, gravity: 'center' }),
    ], { layout: 'horizontal', paddingTop: '8px', paddingBottom: '8px' }),
  ]), { spacing: 'none', margin: 'md' }));
  if (complete) {
    body.push(box([text(shipped === due ? '✓  ส่งออกจากคลังครบแล้ว' : `✓  แพ็กครบแล้ว รอส่ง ${fmt(readyToShip)} ออเดอร์`,
      { color: green, weight: 'bold', align: 'center' })],
    { backgroundColor: '#E7F6EF', paddingAll: '12px', cornerRadius: '10px', margin: 'lg' }));
  }
  return {
    type: 'bubble', size: 'mega', header,
    body: box(body, { backgroundColor: '#FFFFFF', paddingAll: '16px', paddingBottom: '4px' }),
    footer: box([text(footerLabel, { align: 'center', color: muted, size: 'xs', weight: 'bold' })],
      { backgroundColor: '#FFFFFF', paddingAll: '14px', spacing: 'md' }),
  };
}

function shippingReply(report, issuesOnly = false, notificationTime = null, assetBase) {
  const sections = issuesOnly ? [{ rows: [
    ['ยังแพ็คไม่เสร็จ', fmt(report.toPack), true],
    ...(report.unknown ? [['ต้องตรวจสถานะเพิ่ม', fmt(report.unknown), true]] : []),
  ] }] : [{ rows: [
    ['ยังแพ็คไม่เสร็จ', fmt(report.toPack), report.toPack > 0],
    ...(report.unknown ? [['ยังตรวจสถานะไม่ได้', fmt(report.unknown), true]] : []),
    ['แพ็คแล้ว / รอส่ง', fmt(report.readyToShip)],
    ['ส่งออกจากคลังแล้ว', fmt(report.shipped)],
    ['ออเดอร์ตามกำหนดส่งทั้งหมด', fmt(report.scheduled)],
    ...(report.cancelled ? [['ยกเลิก', fmt(report.cancelled)]] : []),
    ...(report.returns ? [['อยู่ระหว่างคืน / คืนแล้ว', fmt(report.returns)]] : []),
  ] }];
  if (issuesOnly && report.problems.length) {
    sections.push({
      heading: `⚠️ ต้องติดตามก่อนส่ง ${fmt(report.toPack)} ออเดอร์`,
      rows: report.problems.map((order, i) => [`${i + 1}. ${order.orderNo}`, [order.platform, order.status].filter(Boolean).join(' · '), false,
        { orderLine: true, color: statusTheme(order.status).color }]),
      detail: report.toPack > report.problems.length ? `แสดง ${report.problems.length} รายการแรกจากทั้งหมด ${fmt(report.toPack)} รายการ` : undefined,
    });
  }
  const selectedDate = dateLabel(report.date);
  const title = issuesOnly ? '⚠️ ออเดอร์ที่ต้องติดตาม' : `🚚 มอนิเตอร์ออเดอร์วันที่ ${selectedDate}`;
  const subtitle = issuesOnly ? `กำหนดส่ง ${selectedDate} · ${notificationTime ? `แจ้งเตือนรอบ ${notificationTime} น.` : 'เวลาไทย'}` : null;
  const note = issuesOnly ? 'กรุณาตรวจสอบออเดอร์ที่ยังแพ็คไม่เสร็จก่อนส่งค่ะ' : [
    ...(report.orderDateFrom ? [`ช่วงวันที่สั่ง ${dateLabel(report.orderDateFrom)}–${selectedDate}`] : []),
    'ยอดที่ต้องแพ็คหักออเดอร์ยกเลิกและคืนสินค้าแล้ว',
  ].join(' · ');
  const packingMetric = report.due ? {
    label: `แพ็ค${report.packed === report.due ? 'ครบ' : 'แล้ว'} ${fmt(report.packed)} จาก ${fmt(report.due)} ออเดอร์`,
    value: `${fmt(report.packedPercent)}%`,
    warning: report.packed < report.due,
  } : { label: 'ตามกำหนดส่งที่เลือก', value: 'ไม่มีออเดอร์ต้องแพ็ค' };
  // Only aggregate fields belong in the layout, never the order lists or detail link.
  const { date, due, packed, packedPercent, toPack, readyToShip, shipped, cancelled, returns, unknown, scheduled } = report;
  const theme = issuesOnly ? {} : { monitor: { date, due, packed, packedPercent, toPack, readyToShip, shipped, cancelled, returns, unknown, scheduled,
    assetBase: assetBase?.startsWith('https://') ? assetBase : undefined } };
  const reply = withVariables(card(title, subtitle, sections, note,
    `ต้องส่ง ${fmt(report.due)} · แพ็คแล้ว ${fmt(report.packed)} · ยังไม่เสร็จ ${fmt(report.toPack)}`,
    issuesOnly ? { label: 'ออเดอร์ที่ควรติดตามก่อนส่ง', value: `${fmt(report.toPack + report.unknown)} ออเดอร์`, warning: report.toPack + report.unknown > 0 } : packingMetric,
    undefined, theme), {
    scheduled: fmt(report.scheduled), due: fmt(report.due),
    packed: fmt(report.packed), toPack: fmt(report.toPack), unknown: fmt(report.unknown),
  });
  if (!issuesOnly) reply.view.fixedOrder = true;
  return reply;
}

function pendingShippingReply() {
  const text = 'รอสักครู่ กำลังรวบรวมรายการจัดส่งจ้าาา';
  return { text, message: { type: 'text', text } };
}

function dailyShippedReply(report, companyName, notificationTime, assetBase, url) {
  const date = dateLabel(report.date);
  const inTransitOnly = report.basis === 'platform_history_in_transit';
  const asset = name => assetBase ? new URL(`/assets/platforms/${name}.png?v=2`, assetBase).href : undefined;
  const expressOrders = (report.orders || []).filter(order => order.channel === 'express');
  const expressTotal = report.express || 0;
  const completeExpress = expressOrders.length === expressTotal;
  const rows = [
    ...shippingPlatforms.flatMap(([platform, label, logo]) => [
      [label, fmt(report[platform] || 0), logo],
      [`${label} (Express)`, fmt(completeExpress ? expressOrders.filter(order => expressPlatform(order) === platform).length : platform === 'other' ? expressTotal : 0), logo || 'delivery'],
    ]),
    ['B2B', fmt(report.b2b), 'delivery'],
    ...(report.unknownType ? [['ยังไม่ระบุประเภท', fmt(report.unknownType)]] : []),
  ].filter(([, value]) => value !== '0').map(([label, value, logo]) => [label, value, false,
    { logo: logo ? asset(logo) : undefined }]);
  if (!rows.length) rows.push([inTransitOnly ? 'ไม่มีออเดอร์กำลังขนส่ง' : 'ยังไม่มีงานจัดส่ง', '—']);
  const detail = report.b2bExpress ? `ยอด B2B รวม Express ${fmt(report.b2bExpress)} ออเดอร์` : undefined;
  const sections = [{ rows, detail }, { rows: [['Total', fmt(report.total)]], emphasis: true }];
  const reply = card(`${assetBase ? '' : '🚚 '}${inTransitOnly ? 'สรุปออเดอร์กำลังขนส่ง' : 'สรุปงานที่จัดส่ง'} ${date}`, companyName, sections,
    inTransitOnly ? `รายงานสแกนวันที่ ${date} ถึง ${notificationTime} น. · เฉพาะสถานะกำลังขนส่งเมื่อตรวจข้อมูล · ออเดอร์ละ 1 ครั้ง` :
      `${['status_transition','history_latest_transition'].includes(report.basis) ? 'นับออเดอร์ที่เปลี่ยนเป็นกำลังขนส่ง' : 'นับออเดอร์ที่สแกนส่งออกครบทุกกล่องจากรายงานจัดส่ง'}ในวันที่ ${date} ถึง ${notificationTime} น. (เวลาไทย) · ออเดอร์ละ 1 ครั้ง`,
    `${companyName} · ${fmt(report.total)} ออเดอร์`, undefined, undefined, { logo: asset('delivery') });
  if (url && report.total) reply.message.contents.body.contents.push(text(inTransitOnly ? 'ดูออเดอร์กำลังขนส่ง ›' : 'ดูออเดอร์ที่จัดส่งแล้ว ›', {
    size: 'xs', color: accent, align: 'center', margin: 'sm',
    action: { type: 'uri', label: inTransitOnly ? 'ดูออเดอร์กำลังขนส่ง' : 'ดูออเดอร์ที่จัดส่งแล้ว', uri: url },
  }));
  return reply;
}

function shippingFollowUpReply(groups, date, notificationTime, url) {
  const title = '📋 ออเดอร์ที่ยังไม่ได้จัดส่ง';
  const subtitle = `กำหนดส่ง ${dateLabel(date)} · รอบ ${notificationTime} น. (เวลาไทย)`;
  const groupsByType = shippingOrderSections(groups);
  const total = groupsByType.reduce((sum, group) => sum + group.count, 0);
  if (!total) return card('✅ จัดส่งครบแล้ว', 'ออเดอร์วันนี้จัดส่งทั้งหมดแล้ว', [],
    `กำหนดส่ง ${dateLabel(date)} · รอบ ${notificationTime} น.`, 'ออเดอร์วันนี้จัดส่งทั้งหมดแล้ว',
    undefined, 'Shiny × ShipX', { color: '#047857', background: '#D1FAE5' });
  const sections = groupsByType.filter(group => group.count).map(({ label, stages }) => ({
    heading: label,
    rows: stages.filter(stage => stage.orders.length)
      .map(({ name, orders }) => [name, fmt(orders.length), orders.length > 0]),
  }));
  const summary = card(title, subtitle, sections, 'สถานะล่าสุดที่ ShipX รายงานในรอบนี้',
    `${dateLabel(date)} · ${fmt(total)} ออเดอร์`, { label: 'ยังไม่ได้จัดส่ง', value: `${fmt(total)} ออเดอร์`, warning: total > 0 });
  if (url && total) {
    summary.message.contents.body.contents.push(text('ดูรายการออเดอร์ ›', {
      size: 'xs', color: accent, align: 'center', margin: 'sm',
      action: { type: 'uri', label: 'ดูรายการออเดอร์', uri: url },
    }));
  }
  return summary;
}

module.exports = { orderReply, orderTimelineReply, addShippingIssuesLink, addOrderMonitorLinks, addCompanyHeader, stockReply, overviewReply, salesReply, shippingReply, dailyShippedReply, pendingShippingReply, shippingFollowUpReply, stockOverviewReply, handoffReply, adminRequestReply, card };
