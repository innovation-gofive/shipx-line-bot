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
const gold = '#FFDA54';
function cardHeader(title, context, { assetBase, admin, logo } = {}) {
  const clean = title.replace(/^[^A-Za-z0-9ก-๙]+/u, '') || title;
  const icon = logo || (assetBase && context && new URL('/assets/monitor/calendar.png', assetBase).href);
  return box([
    box([text('SHINY × SHIPX', { weight: 'bold', size: 'xs', color: gold, flex: 0, wrap: false }),
      text(admin ? 'ADMIN' : 'ยังไม่ระบุชื่อบริษัท', { weight: 'bold', size: 'xs', color: '#FFFFFF', align: 'end', flex: 1 })],
    { layout: 'horizontal', spacing: 'md' }),
    text(clean, { size: 'xl', color: '#FFFFFF', weight: 'bold' }),
    ...(context ? [box([
      ...(icon ? [{ type:'image', url:icon, size:'18px', aspectRatio:'1:1', flex:0, gravity:'center' }] : context.startsWith('วันที่ ') ? [text('📅', {flex:0})] : []),
      text(context, { size:'md', color:gold, weight:'bold', flex:1 }),
    ], { layout:'horizontal' })] : []),
  ], { paddingAll: '18px', spacing: 'xs', backgroundColor: '#061E41',
    background: { type: 'linearGradient', angle: '105deg', startColor: '#041A39', endColor: '#06479E' } });
}

function detailButton(label, uri, caption = label) {
  return box([text(caption + ' ›', { color:'#FFFFFF', align:'center', weight:'bold', size:'md' })],
    { backgroundColor:'#064ECB', paddingAll:'12px', cornerRadius:'10px', margin:'lg',
      action:{ type:'uri', label, uri } });
}

const pair = ([label, value, highlight, style = {}], emphasis) => style.orderLine ? box([
  text(label, { weight: 'bold', color: accent, wrap: false, maxLines: 1, adjustMode: 'shrink-to-fit' }),
  text(value, { size: 'xs', color: style.color || muted }),
], { spacing: 'xs', margin: 'sm' }) : ({
  type: 'box', layout: 'horizontal', spacing: 'sm',
  contents: emphasis ? [
    text(label, { flex: 4, gravity: 'center', weight: 'bold', color: '#FFD36C', size: 'md' }),
    text(value, { flex: 6, align: 'end', weight: 'bold', color: '#FFFFFF', size: 'xxl' }),
  ] : [
    ...(style.logo ? [{ type: 'image', url: style.logo, size: '24px', aspectRatio: '1:1', flex: 0, margin: 'none' }] : []),
    text(label, { color: ink, gravity:'center', flex: /^[\d,.%-]+$/.test(value) ? 7 : 4 }),
    text(value, { flex: /^[\d,.%-]+$/.test(value) ? 3 : 6, align: 'end', weight: 'bold', color: style.color || (highlight ? warning : ink) }),
  ],
});

function card(title, subtitle, sections, note, altDetail = subtitle, metric, footerLabel = 'Shiny × ShipX', theme = {}) {
  const lines = [title, subtitle].filter(Boolean);
  if (theme.hero && !sections.some(section => section.rows.some(row => row[1] === theme.hero))) lines.push(theme.hero);
  if (metric) lines.push(`${metric.label}: ${metric.value}`);
  const admin = theme.admin === true;
  const context = theme.context || (theme.showSubtitleInHeader ? subtitle : '');
  const cards = sections.map(({ heading, rows, detail, emphasis }) => {
    if (heading) lines.push(heading);
    lines.push(...rows.map(([k, v]) => `${k}: ${v}`));
    if (detail) lines.push(detail);
    return box([
      ...(heading ? [text(heading, { size: 'sm', weight: 'bold', color: accent })] : []),
      ...rows.filter(([label]) => !theme.hideRows?.includes(label)).flatMap((row, i) => [
        ...(i ? [{ type:'separator', color:'#E1E8F2' }] : []),
        pair(row, emphasis),
      ]),
      ...(detail ? [text(detail, { size: 'xs', color: muted, margin: 'sm' })] : []),
    ], { backgroundColor: emphasis ? '#172C49' : heading || admin ? '#F5F8FD' : '#FFFFFF',
      paddingAll: heading || emphasis || admin ? '12px' : '0px', spacing:'md', cornerRadius:'12px' });
  });
  if (note) lines.push(note);
  const reply = {
    text: lines.join('\n'),
    message: {
      type: 'flex', altText: `${title} · ${altDetail}`.slice(0, 350).toWellFormed(),
      contents: theme.monitor ? packingMonitor(theme.monitor, footerLabel) : {
        type: 'bubble', size: 'mega',
        header: cardHeader(theme.heading || title, context, { ...theme, admin }),
        body: box([
          ...(theme.hero ? [box([text(theme.hero, { size:'xl', weight:'bold', color:theme.color || accent })],
            { backgroundColor:theme.background || '#EFF5FF', cornerRadius:'12px', paddingAll:'14px' })] : []),
          ...(subtitle && !theme.showSubtitleInHeader && !theme.hideSubtitle
            ? [text(subtitle, { size:'md', weight:'bold', color:ink })] : []),
          ...(metric ? [box([text(metric.value, { size:'xxl', weight:'bold', color:metric.warning ? '#C2410C' : accent }),
            text(metric.label, { size:'sm', color:muted })], { spacing:'xs' })] : []),
          ...cards.filter(node => node.contents.length), ...(note ? [text(note, { size:'xs', color:muted })] : [])],
          { backgroundColor:'#FFFFFF', spacing:'md', paddingAll:'16px', paddingBottom:'4px' }),
        footer: box([text(footerLabel, { color:muted, size:'xs', align:'center', weight:'bold' })],
          { backgroundColor:'#FFFFFF', paddingAll:'14px' }),
      },
    },
  };
  Object.defineProperty(reply, 'view', { value: { title, subtitle, sections, note, altDetail, metric, footerLabel, theme, variables: {} } });
  return reply;
}
function withVariables(reply, variables) { reply.view.variables = variables; return reply; }

const rowIcons = new Map([
  ['ขนส่ง','shipped'], ['เลขพัสดุ','total'], ['จำนวนออเดอร์','ready'], ['จำนวนสินค้า','total'],
  ['มีพร้อมขาย','ready'], ['สินค้าหมด','cancelled'], ['ถึงจุด Reorder','review'],
  ['ยังแพ็คไม่เสร็จ','pending'], ['มีปัญหา / ของหมด','review'], ['ต้องตรวจสถานะเพิ่ม','review'],
  ['รอรถมารับ','shipped'], ['ยังไม่พร้อมจัดส่ง','pending'],
]);
function addRowIcons(node, origin) {
  if (node.layout === 'horizontal' && node.contents?.length === 2 && node.contents[1].type === 'text') {
    const name = rowIcons.get(node.contents[0].text);
    if (name) node.contents.unshift({ type:'image', url:new URL('/assets/monitor/' + name + '.png', origin).href,
      size:'20px', aspectRatio:'1:1', flex:0, gravity:'center' });
  }
  node.contents?.forEach(child=>addRowIcons(child, origin));
}

function addCompanyHeader(reply, companyName, origin) {
  if (reply.message?.type !== 'flex') return reply;
  const company = (typeof companyName === 'string' ? companyName.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 150).toWellFormed() : '') || 'ยังไม่ระบุชื่อบริษัท';
  const footerLabel = `${company} x APF`;
  const stamp = bubble => {
    if (bubble?.type !== 'bubble' || !bubble.header?.contents) return;
    if (bubble.header.contents[0]?.layout === 'horizontal' && bubble.header.contents[0].contents[1]?.type === 'text') {
      bubble.header.contents[0].contents[1].text = company;
    } else {
      // Replace the generic tagline while preserving the title and status colours.
      bubble.header.contents[2] = text(company, { weight: 'bold', size: 'sm', color: bubble.header.contents[0]?.color || '#FFFFFF' });
    }
    if (origin?.startsWith('https://') && !bubble.header.contents.some(node => node.position === 'absolute')) {
      addRowIcons(bubble.body, origin);
      bubble.header.contents.push({ type:'image', url:new URL('/assets/monitor/waves.png', origin).href,
        size:'105px', aspectRatio:'2:1', position:'absolute', offsetEnd:'0px', offsetBottom:'0px' });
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
    { context:reference, hideRows:['เลขรับเรื่อง','สถานะ'], hero:'รอแอดมินตรวจสอบ', color:'#9C650C', background:'#FFF1CF', heading:'ให้แอดมินช่วยตรวจสอบ' });
}

function adminRequestReply(id, message, companyName) {
  const reference = id ? `SH-${String(id).padStart(6, '0')}` : 'ตัวอย่าง';
  return card('📨 ฝากเรื่องถึงแอดมิน', id ? 'เปิดเรื่องให้แอดมินตรวจสอบแล้วจ้าาา' : 'ตัวอย่างการฝากเรื่องถึงแอดมิน',
    [{ rows: [['สถานะ', id ? 'รอแอดมินตรวจสอบ' : 'ยังไม่ได้ส่งข้อความ'], ...(id ? [['เลขรับเรื่อง', reference]] : [])], detail: message }],
    id ? 'บันทึกข้อความไว้แล้ว ทีมงานจะตอบกลับในกลุ่มนี้จ้าาา' : 'นี่เป็นตัวอย่าง ยังไม่ได้ส่งเข้ากลุ่มแอดมิน', reference, undefined, companyName,
    { hero:id ? 'รับเรื่องแล้ว' : 'ตัวอย่าง', hideRows: id ? ['สถานะ'] : [], color:'#047857', background:'#E7F6EF', hideSubtitle:true });
}

function orderReply(order, companyName) {
  const theme = statusTheme(order.status);
  const rows = [['สถานะล่าสุด', order.status, false, {color: theme.color}]];
  if (order.carrier) rows.push(['ขนส่ง', order.carrier]);
  if (order.tracking) rows.push(['เลขพัสดุ', order.tracking]);
  return withVariables(card('📦 สถานะออเดอร์', `เลขออเดอร์ ${order.orderNo}`, [{ rows }], null,
    `${order.orderNo} · ${order.status}`, undefined, companyName || undefined, { ...theme, hero:order.status, showSubtitleInHeader:true, hideRows:['สถานะล่าสุด'] }), { status: order.status });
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
    [{ rows: [['สถานะปัจจุบัน', order.status]] }], 'ShipX ยังไม่มีประวัติการเปลี่ยนสถานะสำหรับออเดอร์นี้', undefined, undefined, companyName, { showSubtitleInHeader:true });
  const pages = Math.ceil(events.length / TIMELINE_PAGE_SIZE), selected = Math.max(0, Math.min(page, pages - 1)), start = selected * TIMELINE_PAGE_SIZE;
  const visible = events.slice().reverse().slice(start, start + TIMELINE_PAGE_SIZE);
  const note = pages > 1 ? `แสดง ${start + 1}–${start + visible.length} จาก ${events.length} เหตุการณ์ · ดูประวัติเพิ่มเติมได้ด้านล่าง` : `ประวัติที่ ShipX บันทึกไว้ ${events.length} เหตุการณ์`;
  // Keep the timeline canonical; the AI presenter must not reorder historical events.
  const reply = { ...card('📋 ไทม์ไลน์ออเดอร์', `เลขออเดอร์ ${order.orderNo}`, [], note,
    `${order.orderNo} · ${order.status}`, undefined, companyName, { showSubtitleInHeader:true }) };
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
  reply.message.contents.body.contents.splice(0, 0,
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
  const count = monitor ? monitor.toPack + monitor.unknown : null;
  if (count === 0) return reply;
  if (!url) {
    if (count || reply.view?.metric?.warning) reply.message.contents.body.contents.push(
      text('รายการออเดอร์ยังไม่พร้อม กรุณาลองสอบถามใหม่', { size:'xs', color:muted, margin:'sm' }));
    return reply;
  }
  const label = monitor && !monitor.problemCount && !monitor.unknown ? 'ออเดอร์ที่ยังแพ็กไม่เสร็จ' : 'ออเดอร์ที่ต้องติดตาม';
  reply.message.contents.body.contents.push(detailButton('ดู' + label, url,
    count ? `ดู ${fmt(count)} ${label}` : 'ดูออเดอร์ที่ต้องติดตามทั้งหมด'));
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
  const previewNote = reorderOnly && report.reorderSkus > 3 ? `แสดงตัวอย่าง 3 จาก ${fmt(report.reorderSkus)} SKU · อีก ${fmt(report.reorderSkus - 3)} รายการ${url ? 'ดูในลิงก์' : ''} · ` : '';
  const reply = card(reorderOnly ? '🔔 สินค้าที่ควรเติม' : '📦 ภาพรวมสต็อก', companyName || 'ข้อมูลของบริษัทในกลุ่มนี้', sections,
    `${previewNote}${reorderOnly ? 'จำนวนวันเป็นค่าประมาณ' : 'นับเฉพาะจำนวนพร้อมขาย'}${report.missingThresholdSkus ? ` · ยังไม่มีจุด Reorder ${fmt(report.missingThresholdSkus)} SKU` : ''}`,
    `${fmt(report.reorderSkus)} SKU ควรเติม`, { label: reorderOnly ? 'ควรเติมสินค้า' : 'จำนวน SKU', value: fmt(reorderOnly ? report.reorderSkus : report.totalSkus) + ' SKU', warning: reorderOnly && report.reorderSkus > 0 }, companyName || undefined, { hideSubtitle:true, hideRows:['SKU ทั้งหมด'], context:timelineClock.format(new Date()).split(' ')[0] });
  reply.hasReorder = report.reorderSkus > 0;
  if (!reorderOnly && report.totalSkus > 0) {
    const ready = Math.round(report.readySkus / report.totalSkus * 1000);
    reply.message.contents.body.contents.splice(1, 0, box([
      ...(ready ? [box([], { flex:ready, height:'10px', backgroundColor:'#08B453' })] : []),
      ...(ready < 1000 ? [box([], { flex:1000-ready, height:'10px', backgroundColor:'#F97316' })] : []),
    ], { layout:'horizontal', spacing:'none', cornerRadius:'5px', height:'10px', backgroundColor:'#F97316' }));
  }
  if (url && (reorderOnly ? report.reorderSkus : report.totalSkus)) {
    const details = new URL(url);
    if (reorderOnly) details.searchParams.set('filter', 'reorder');
    reply.message.contents.body.contents.push(detailButton('ดูรายละเอียดสต็อก', details.href,
      reorderOnly ? `ดูสินค้าที่ควรเติมทั้งหมด (${fmt(report.reorderSkus)})` : 'ดูสต็อกทั้งหมด'));
  }
  return reply;
}

function stockReply(stock) {
  const coverage = stockCoverage(stock);
  const rows = [['SKU', stock.sku]];
  if (stock.name) rows.push(['สินค้า', stock.name]);
  rows.push(['พอขายได้', coverage.label]);
  if (Number.isFinite(stock.avgDay)) rows.push(['ใช้เฉลี่ยต่อวัน', `${fmt(stock.avgDay)} หน่วย`]);
  if (stock.qtyToOrder > 0) rows.push(['แนะนำเติม', `${fmt(stock.qtyToOrder)} หน่วย`, true]);
  return withVariables(card('📦 เช็กสต็อกให้แล้ว', 'พร้อมขายเท่าไหร่ พอขายได้อีกกี่วัน', [{ rows }],
    stock.ready > 0 ? 'จำนวนวันเป็นค่าประมาณจากข้อมูลยอดใช้ของ ShipX' : 'สินค้าหมดแล้ว ให้ทีมช่วยเช็กการเติมสินค้าได้เลย',
    `${stock.sku} · พร้อมขาย ${fmt(stock.ready)}`, { label: 'จำนวนพร้อมขาย', value: fmt(stock.ready), warning: stock.ready <= 0 }, undefined,
    { heading:'สต็อกรายสินค้า', context:stock.sku, hideSubtitle:true, hero:stock.ready <= 0 ? 'สินค้าหมด' : coverage.days === null ? coverage.label : 'พอขายได้' + coverage.label, hideRows:['พอขายได้','SKU'],
      ...(stock.ready <= 0 ? { color:'#B91C1C', background:'#FFF1F2' } : {}) }), { ready: fmt(stock.ready) });
}

function salesReply(report, previous) {
  const period = report.from === report.to ? dateLabel(report.to) : `${dateLabel(report.from)} ถึง ${dateLabel(report.to)}`;
  return withVariables(card('📊 รายงานยอดขาย', `ช่วงวันที่ ${period}`, [{ rows: [
    ...(previous ? [
      [previous.from === previous.to ? dateLabel(previous.to) : `${dateLabel(previous.from)} – ${dateLabel(previous.to)}`, money.format(previous.totalRevenue)],
      ['ผลต่าง (บาท)', money.format(report.totalRevenue - previous.totalRevenue), false,
        {color: report.totalRevenue < previous.totalRevenue ? '#B91C1C' : '#066436'}],
    ] : []),
    ['จำนวนออเดอร์', fmt(report.totalOrders)],
    ['จำนวนสินค้า', fmt(report.totalItems)],
  ] }], 'ตัวเลขรวมตามรายงาน ShipX ของบริษัทที่ผูกกับกลุ่ม', undefined, undefined, undefined,
    { showSubtitleInHeader:true, hero:`฿${money.format(report.totalRevenue)}`, background:'#E7F6EF', color:'#066436' }), { revenue: money.format(report.totalRevenue), orders: fmt(report.totalOrders) });
}

function packingMonitor(report, footerLabel) {
  const { assetBase, due, packed, packedPercent, unpacked, problemCount, readyToShip, shipped, cancelled, returns, pendingCancellation, unverified, scheduled } = report;
  const complete = due > 0 && packed === due;
  const gold = '#FFDA54', green = '#066436', blue = '#0754D6';
  const image = (name, size, fallback) => assetBase
    ? { type: 'image', url: new URL(`/assets/monitor/${name}.png`, assetBase).href, size, aspectRatio: '1:1', flex: 0, gravity: 'center' }
    : text(fallback, { flex: 0, gravity: 'center', color: name === 'calendar' ? gold : ink });
  const header = cardHeader('มอนิเตอร์ออเดอร์', `วันที่ ${dateLabel(report.date)}`, { assetBase });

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
    ['pending', '📦', 'ยังแพ็กไม่เสร็จ', unpacked, unpacked ? '#CB4900' : ink],
    ['review', '⚠️', 'มีปัญหา / ของหมด', problemCount, problemCount ? '#E11D48' : ink],
    ...(pendingCancellation ? [['review', '⚠️', CANCEL_PENDING_LABEL, pendingCancellation, warning]] : []),
    ...(unverified ? [['review', '⚠️', 'ต้องตรวจสถานะเพิ่ม', unverified, warning]] : []),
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
  // ShipX includes problem and out-of-stock orders in toPack. Keep them in
  // the progress denominator and detail link, but display each order only once.
  const { problemCount = 0, pendingCancellation = 0 } = report;
  const unpacked = report.toPack - problemCount, unverified = report.unknown - pendingCancellation;
  const sections = issuesOnly ? [{ rows: [
    ['ยังแพ็คไม่เสร็จ', fmt(unpacked), true],
    ...(problemCount ? [['มีปัญหา / ของหมด', fmt(problemCount), true]] : []),
    ...(report.unknown ? [['ต้องตรวจสถานะเพิ่ม', fmt(report.unknown), true]] : []),
  ] }] : [{ rows: [
    ['ยังแพ็คไม่เสร็จ', fmt(unpacked), unpacked > 0],
    ['มีปัญหา / ของหมด', fmt(problemCount), problemCount > 0],
    ...(pendingCancellation ? [[CANCEL_PENDING_LABEL, fmt(pendingCancellation), true]] : []),
    ...(unverified ? [['ยังตรวจสถานะไม่ได้', fmt(unverified), true]] : []),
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
  const note = issuesOnly ? 'รวมทุกวันที่สั่ง โดยดูจากวันกำหนดส่งใน ShipX' : [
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
  const theme = issuesOnly ? { showSubtitleInHeader:true } : { monitor: { date, due, packed, packedPercent, toPack, readyToShip, shipped, cancelled, returns, unknown, scheduled,
    unpacked, problemCount, pendingCancellation, unverified,
    assetBase: assetBase?.startsWith('https://') ? assetBase : undefined } };
  const reply = withVariables(card(title, subtitle, sections, note,
    `ต้องส่ง ${fmt(due)} · แพ็คแล้ว ${fmt(packed)} · ยังไม่เสร็จ ${fmt(unpacked)}` +
      (issuesOnly ? '' : ` · มีปัญหา / ของหมด ${fmt(problemCount)}`),
    issuesOnly ? { label: 'ออเดอร์ที่ควรติดตามก่อนส่ง', value: `${fmt(report.toPack + report.unknown)} ออเดอร์`, warning: report.toPack + report.unknown > 0 } : packingMetric,
    undefined, theme), {
    scheduled: fmt(report.scheduled), due: fmt(report.due),
    packed: fmt(packed), toPack: fmt(unpacked), problemCount: fmt(problemCount), unknown: fmt(issuesOnly ? unknown : unverified),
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
  const sections = [{ rows, detail }];
  const reply = card(`${assetBase ? '' : '🚚 '}${inTransitOnly ? 'สรุปออเดอร์กำลังขนส่ง' : 'สรุปงานที่จัดส่ง'} ${date}`, companyName, sections,
    inTransitOnly ? `รายงานสแกนวันที่ ${date} ถึง ${notificationTime} น. · เฉพาะสถานะกำลังขนส่งเมื่อตรวจข้อมูล · ออเดอร์ละ 1 ครั้ง` :
      `${['status_transition','history_latest_transition'].includes(report.basis) ? 'นับออเดอร์ที่เปลี่ยนเป็นกำลังขนส่ง' : 'นับออเดอร์ที่สแกนส่งออกครบทุกกล่องจากรายงานจัดส่ง'}ในวันที่ ${date} ถึง ${notificationTime} น. (เวลาไทย) · ออเดอร์ละ 1 ครั้ง`,
    `${companyName} · ${fmt(report.total)} ออเดอร์`, { value:fmt(report.total) + ' ออเดอร์', label:inTransitOnly ? 'กำลังขนส่ง' : 'จัดส่งแล้ว' }, undefined,
    { heading:'รายงานการจัดส่ง', context:date, hideSubtitle:true, logo:asset('delivery') });
  reply.text += `\nTotal: ${fmt(report.total)}`;
  if (url && report.total) reply.message.contents.body.contents.push(detailButton(
    inTransitOnly ? 'ดูออเดอร์กำลังขนส่ง' : 'ดูออเดอร์ที่จัดส่งแล้ว', url));
  return reply;
}

function shippingFollowUpReply(groups, date, notificationTime, url) {
  const title = '📋 ออเดอร์ที่ยังไม่ได้จัดส่ง';
  const subtitle = `กำหนดส่ง ${dateLabel(date)} · รอบ ${notificationTime} น. (เวลาไทย)`;
  const groupsByType = shippingOrderSections(groups);
  const total = groupsByType.reduce((sum, group) => sum + group.count, 0);
  if (!total) return card('✅ จัดส่งครบแล้ว', 'ออเดอร์วันนี้จัดส่งทั้งหมดแล้ว', [],
    `กำหนดส่ง ${dateLabel(date)} · รอบ ${notificationTime} น.`, 'ออเดอร์วันนี้จัดส่งทั้งหมดแล้ว',
    undefined, 'Shiny × ShipX', { hero:'จัดส่งครบแล้ว', color: '#047857', background: '#D1FAE5' });
  const sections = groupsByType.filter(group => group.count).map(({ label, stages }) => ({
    heading: label,
    rows: stages.filter(stage => stage.orders.length)
      .map(({ name, orders }) => [name, fmt(orders.length), orders.length > 0]),
  }));
  const summary = card(title, subtitle, sections, 'สถานะล่าสุดที่ ShipX รายงานในรอบนี้',
    `${dateLabel(date)} · ${fmt(total)} ออเดอร์`, { label: 'ยังไม่ได้จัดส่ง', value: `${fmt(total)} ออเดอร์`, warning: total > 0 }, undefined, { showSubtitleInHeader:true });
  if (url && total) summary.message.contents.body.contents.push(detailButton('ดูรายการออเดอร์', url));
  return summary;
}

module.exports = { orderReply, orderTimelineReply, addShippingIssuesLink, addCompanyHeader, stockReply, salesReply, shippingReply, dailyShippedReply, pendingShippingReply, shippingFollowUpReply, stockOverviewReply, handoffReply, adminRequestReply, card };
