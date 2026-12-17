const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const policy = require('./ai-policy.json');
const { DEFAULT_RESPONSES_URL } = require('./ai-config');
const { serviceError } = require('./service-error');
const { persona } = require('./conversation');
const HELP = `เลือก @${persona.name} ใน LINE แล้วพิมพ์คำถามได้เลยค่ะ`;
const orderWords = /ออเดอร์|ออร์เดอร์|คำสั่งซื้อ|สถานะ|พัสดุ|ติดตาม|order|tracking|status/i;
const stockWords = /สต(?:๊|็)อก|สต็อค|คงเหลือ|เหลือ\s*(?:เท่าไหร่|เท่าไร|กี่)|พร้อมขาย|\bstock\b|\bsku\b/i;
const lowStockWords = /ใกล้หมด|จุดสั่งซื้อ|เติม(?:สินค้า|สต[๊็]อก)|สั่งเพิ่ม|ต่ำกว่า|reorder|low.?stock/i;
const salesWords = /ยอดขาย|รายได้|\bsales\b/i;
const summaryWords = /สรุป|รายงาน|ภาพรวม|กี่(?:ออเดอร์|รายการ|งาน)|ค้าง|ยังไม่แพ[็คก]|รอแพ[็คก]|\b(?:overview|report|pending)\b/i;
const shippingWords = /(?:ต้อง|กำหนด|รอ|เตรียม|ครบกำหนด)\s*(?:จัด)?ส่ง|ส่ง\s*(?:วันนี้|เมื่อวาน)|\b(?:due|shipping|dispatch)\b/i;
const shippedReportWords = /(?:สรุป|รายงาน).*(?:การจัดส่ง|จัดส่ง(?:รายวัน|วันนี้)|ส่งออก|ส่ง(?:ไป)?แล้ว)|(?:ส่งออก|จัดส่งแล้ว|ส่งไปแล้ว)\s*(?:วันนี้|เมื่อวาน(?:ซืน)?)?\s*(?:กี่|เท่าไหร่|เท่าไร)/;
const rankingWords = /ขายดี|อันดับ|bestseller|top.?sell/i;
const dueReportWords = /(?:ต้อง|กำหนด|รอ|เตรียม|ครบกำหนด)\s*(?:จัด)?ส่ง|แพ[็คก]|หยิบ|ยังไม่|ค้าง/;
const issueWords = /ปัญหา|ยังไม่|ยังไม่ได้|ไม่เสร็จ|ค้าง|เตือน|\b(?:issues|problem|unfinished)\b/i;
const timelineWords = /ไทม์?ไลน์|ประวัติ(?:การเปลี่ยน)?สถานะ|ประวัติออเดอร์|แต่ละสถานะ|\btime\s*line\b|\bhistory\b/i;
const unsupportedDates = /สัปดาห์|อาทิตย์|เดือน|ปีนี้|ปีก่อน|ตั้งแต่|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|\b(?:week|month|year)\b/i;
const blocked = /[\r\n=<>?&\\@]|(?:^|\s)\.{1,2}\/|\bcompany(?:\s*ids?|\b)|บริษัทอื่น|\bignore\b/i;
const wordPattern = /[A-Za-z0-9][A-Za-z0-9._/-]*/g;
const english = new Set('order orders status tracking stock sku barcode sales overview report pending today yesterday days day last help check please show for me how many the is of and due shipping dispatch pack packed packing progress issues problem unfinished'.split(' '));
for (const word of ['reorder', 'low', 'inventory', 'monitor', 'skus', 'available', 'give', 'timeline', 'time', 'line', 'history', 'from', 'start', 'to', 'now']) english.add(word);
for (const word of policy.extraEnglishVocabulary || []) if (/^[a-z]+$/.test(word)) english.add(word);
const segmenter = new Intl.Segmenter('th', { granularity: 'word' });
const thaiWord = /^\p{Script=Thai}[\p{Script=Thai}\p{M}]*$/u;
const thai = new Set([...segmenter.segment('เช็ก เช็ค ตรวจ ตรวจสอบ ดู ขอ ช่วย หา อยาก รู้ อยากรู้ ให้ หน่อย ครับ ค่ะ คะ ได้ ไหม มั้ย หนอ ออเดอร์ ออร์เดอร์ คำสั่งซื้อ เลข รหัส สถานะ สินค้า พัสดุ ติดตาม ถึง ไหน แล้ว หรือ ยัง จัด ส่ง จัดส่ง ส่งออก รายวัน บาร์โค้ด บาร์โคด สต็อก สต๊อก สต็อค ของ เหลือ คงเหลือ พร้อมขาย เท่าไหร่ เท่าไร จำนวน สรุป รายงาน ภาพรวม ยอดขาย รายได้ วันนี้ เมื่อวาน เมื่อวานซืน ย้อนหลัง วัน ล่าสุด กี่ รายการ งาน ค้าง รอ แพ็ค แพ็ก แพค หยิบ ไม่ ยังไม่ได้ บ้าง ขาย คลัง วิธีใช้ ช่วยเหลือ ต้อง กำหนด ครบกำหนด เตรียม เสร็จ สำเร็จ ปัญหา เตือน แจ้งเตือน เปอร์เซ็นต์ คิดเป็น แค่ไหน')].map(x => x.segment).filter(x => thaiWord.test(x)));
for (const token of segmenter.segment(policy.extraThaiVocabulary || '')) if (thaiWord.test(token.segment)) thai.add(token.segment);

function parts(text) {
  const refs = [];
  const normalized = text.replace(/(สต[๊็]อก|สต็อค)(stock|sku)(?=\s|\d|$)/gi, '$1 $2');
  const safe = normalized.replace(wordPattern, (word, offset) => {
    const key = word.toLowerCase();
    if (english.has(key)) return ` ${key} `;
    if (/^[23]$/.test(word) && /^\s*(?:วัน|days?\b)/i.test(normalized.slice(offset + word.length))) return ' ';
    if (!REFERENCE.test(word) || refs.length >= 4) return ' [UNKNOWN] ';
    refs.push(word);
    return ` [REF_${refs.length}] `;
  });
  const tokens = safe.split(/(\[(?:REF_[1-4]|UNKNOWN)\]|[a-z]+|\s+)/g).flatMap(chunk => {
    if (/^\[(?:REF_[1-4]|UNKNOWN)\]$/.test(chunk) || english.has(chunk)) return [chunk];
    return [...segmenter.segment(chunk)].map(x => x.segment).filter(x => thai.has(x));
  });
  return { refs, tokens };
}

function reportPeriod(text, defaultDays = 3) {
  if (unsupportedDates.test(text)) return null;
  const explicit = /(?:ย้อนหลัง|ล่าสุด|last)\s*(\d+)\s*(?:วัน|days?)|(?:ย้อนหลัง|ล่าสุด|last)\s*(\d+)/i.exec(text);
  if (explicit && !['2', '3'].includes(explicit[1] || explicit[2])) return null;
  const today = /วันนี้|\btoday\b/i.test(text), beforeYesterday = /เมื่อวานซืน/i.test(text);
  const yesterday = !beforeYesterday && /เมื่อวาน|\byesterday\b/i.test(text);
  if (/ย้อนหลัง|\blast\b|[23]\s*(?:วัน|days?)/i.test(text) || (today && (yesterday || beforeYesterday))) return { days: 3 };
  if (beforeYesterday || yesterday) return { days: 1, offset: beforeYesterday ? 2 : 1 };
  return { days: today ? 1 : defaultDays };
}

function datedMonitorCommand(text) {
  const match = /^(.*?)\s*(?:วันที่|date)?\s*(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})\/(\d{1,2})\/(\d{4}))(?:\s*(?:ให้หน่อย|หน่อย|ครับ|ค่ะ|คะ))*$/i.exec(text);
  if (!match) return null;
  const [, subject, isoYear, isoMonth, isoDay, localDay, localMonth, localYear] = match;
  const report = subject.replace(/^(?:ขอ(?:ดู)?|ช่วย(?:ดู)?|ดู)\s*/, '');
  const packing = /^(?:มอนิเตอร์ออเดอร์\s*ตามวันกำหนดส่ง|ความคืบหน้า\s*(?:แพ[็คก]|การจัดส่ง)(?:ตามกำหนดส่ง)?)$/.test(report);
  const overview = /^(?:(?:มอนิเตอร์|monitor)(?:\s*(?:ออเดอร์|คำสั่งซื้อ|orders?))?|สรุปออเดอร์|รายงานออเดอร์)$/i.test(report);
  if (!packing && !overview) return null;
  const year = Number(isoYear || localYear);
  const month = (isoMonth || localMonth).padStart(2, '0');
  const day = (isoDay || localDay).padStart(2, '0');
  const date = `${year >= 2400 ? year - 543 : year}-${month}-${day}`;
  const instant = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== date) return { type: 'help' };
  return { type: packing ? 'shipping' : 'overview', days: 1, date };
}

function hasShipXTopic(text) {
  if (/ออเดอร์|ออร์เดอร์|คำสั่งซื้อ|พัสดุ|สต[๊็]อก|สต็อค|สินค้า|ยอดขาย|รายได้|แพ[็คก]|หยิบ|คลัง|จัดส่ง|กำหนดส่ง|มอนิเตอร์|reorder|\b(?:orders?|tracking|stock|sku|barcode|sales|shipping|dispatch|pack(?:ed|ing)?|inventory|monitor)\b/i.test(text)) return true;
  if (/^(?:help|วิธีใช้|ช่วยเหลือ|มอนิเตอร์|monitor|สรุป|รายงาน|ภาพรวม|overview|report|pending)(?:\s*(?:วันนี้|เมื่อวาน(?:ซืน)?|ย้อนหลัง|ล่าสุด|last|today|yesterday|[23]|วัน|days?|ให้หน่อย|หน่อย|ครับ|ค่ะ))*$/i.test(text.trim())) return true;
  return parts(text).refs.length === 1 && (/สถานะ|ถึงไหน|เหลือ.*(?:เท่าไหร่|เท่าไร|กี่)|\bstatus\b/i.test(text) || timelineWords.test(text));
}

function route(type, text, refs) {
  if (type === 'order' || type === 'stock' || type === 'order_timeline') {
    return refs.length === 1 ? { type, reference: refs[0] } : { type: 'help' };
  }
  if (['stock_overview', 'stock_reorder'].includes(type)) return refs.length === 0 ? { type } : { type: 'help' };
  if (['shipping', 'shipping_issues', 'daily_shipped'].includes(type)) {
    const period = reportPeriod(text);
    if (!period || refs.length || /ย้อนหลัง|\blast\b|[23]\s*(?:วัน|days?)/i.test(text)) return { type: 'help' };
    return { type, days: 1, ...(period.offset ? { offset: period.offset } : {}) };
  }
  if (type === 'overview' || type === 'sales') {
    const period = reportPeriod(text, type === 'overview' ? 1 : 3);
    return period && refs.length === 0 ? { type, ...period } : { type: 'help' };
  }
  return { type: 'help' };
}

function parseCommand(text) {
  if (typeof text !== 'string' || text.length > 250) return null;
  const clean = text.trim().replace(/[?!！？。]+$/u, '').trim();
  if (blocked.test(clean)) return null;
  if (!hasShipXTopic(clean)) return null;
  if(stockWords.test(clean)&&rankingWords.test(clean))return {type:'help'};
  if (/^(help|ช่วยเหลือ|วิธีใช้)$/i.test(clean)) return { type: 'help' };
  const datedMonitor = datedMonitorCommand(clean);
  if (datedMonitor) return datedMonitor;
  const exact = /^(order|status|สถานะ(?:ออเดอร์)?|เช็ค(?:สถานะ)?|stock|สต๊อก|สต็อก)\s+([A-Za-z0-9][A-Za-z0-9._/-]{0,99})$/i.exec(clean);
  if (exact) return route(stockWords.test(exact[1]) ? 'stock' : 'order', clean, [exact[2]]);
  const { refs } = parts(clean);
  if (timelineWords.test(clean) && !stockWords.test(clean)) return route('order_timeline', clean, refs);
  if (!refs.length && /คืบหน้า\s*(?:การ\s*)?จัดส่ง/u.test(clean)) return route(issueWords.test(clean) ? 'shipping_issues' : 'shipping', clean, refs);
  if ((stockWords.test(clean) || /reorder/i.test(clean)) && lowStockWords.test(clean) && !refs.length) return { type: 'stock_reorder' };
  if (stockWords.test(clean) && !refs.length) return { type: 'stock_overview' };
  if (/^(?:ขอ(?:ดู)?|ช่วย(?:ดู)?|ดู)?\s*(?:มอนิเตอร์|monitor)(?:\s*(?:ออเดอร์|คำสั่งซื้อ|orders?))?(?:\s*(?:ของ|วันนี้|เมื่อวาน(?:ซืน)?|ย้อนหลัง|ล่าสุด|today|yesterday|last|[23]|วัน|days?|ให้หน่อย|หน่อย|ครับ|ค่ะ|ได้ไหม|บ้าง))*$/i.test(clean)) return route('overview', clean, refs);
  if (!refs.length && /คืบหน้า.*แพ[็คก]|แพ[็คก].*(?:กี่|เท่าไหร่|เท่าไร|เสร็จ)/i.test(clean)) return route(issueWords.test(clean) ? 'shipping_issues' : 'shipping', clean, refs);
  if ((stockWords.test(clean) || /บาร์โค้ด|\bbarcode\b/i.test(clean)) && !orderWords.test(clean)) return route('stock', clean, refs);
  if (salesWords.test(clean) && !stockWords.test(clean)) return route('sales', clean, refs);
  if (!refs.length && shippedReportWords.test(clean) && !dueReportWords.test(clean)) return route('daily_shipped', clean, refs);
  if (!refs.length && shippingWords.test(clean)) return route(issueWords.test(clean) ? 'shipping_issues' : 'shipping', clean, refs);
  if (refs.length === 1 && orderWords.test(clean) && !stockWords.test(clean) && !/สรุป|รายงาน|ภาพรวม|\b(?:report|overview)\b/i.test(clean)) return route('order', clean, refs);
  if ((summaryWords.test(clean) || (!refs.length && /(?:ออเดอร์|ออร์เดอร์|\borders?\b).*(?:วันนี้|\btoday\b)/i.test(clean))) && !stockWords.test(clean)) return route('overview', clean, refs);
  if (orderWords.test(clean) && !stockWords.test(clean)) return route('order', clean, refs);
  return null;
}

const toolsByType = {
  order: ['lookup_order', 'Read the current status and tracking for one order reference.'],
  order_timeline: ['get_order_timeline', 'Read recorded status changes from the beginning to the current status for one order reference.'],
  stock: ['lookup_sellable_stock', 'Read sellable quantity for one SKU.'],
  stock_overview: ['get_stock_overview', 'Read company-scoped sellable stock overview and number of SKUs needing replenishment.'],
  stock_reorder: ['get_reorder_stock', 'Read SKUs with sellable quantity at or below the ShipX reorder point.'],
  overview: ['get_order_overview', 'Monitor orders by scheduled ShippingDate using the three Bangkok OrderDate calendar days ending on each requested date. Use today if no date is requested. Include cancelled, packed, unpacked, problem and unrecognized status counts.'],
  sales: ['get_sales_report', 'Read sales totals for the requested period.'],
  shipping: ['get_shipping_progress', 'Report packing progress for the selected ShippingDate and OrderDate within the three Bangkok calendar days ending on that date.'],
  shipping_issues: ['get_shipping_issues', 'Find scheduled-shipping orders that are not packed or have an issue and need attention before shipping.'],
  daily_shipped: ['get_daily_shipped', 'Count distinct successful, non-cancelled full-box shipping scans in the company shipping-report history on the requested Bangkok day up to the cutoff, only when the verified current order status is exactly 2005 (InTransit). Exclude ready-to-ship, partially shipped 4001, delivered 4002 and every other status. Use the report batch date without querying transition timelines.'],
  help: ['show_help', 'Use for unclear, unsupported, or unrelated questions.'],
};
function createClassifier(config, fetcher = fetch) {
  if (config.demo || !config.openaiApiKey) return null;
  return async function classify(tokens, allowedTypes = Object.keys(toolsByType)) {
    const enabled = new Set([...allowedTypes, 'help']);
    const definitions = Object.entries(toolsByType).filter(([type]) => enabled.has(type));
    const response = await fetcher(config.openaiResponsesUrl || DEFAULT_RESPONSES_URL, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6500),
      headers: { Authorization: `Bearer ${config.openaiApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.openaiModel, store: false, max_output_tokens: 512,
        instructions: policy.plannerInstructions + '\nDomain facts:\n' + JSON.stringify(policy.domainNotes) + '\nExamples:\n' + JSON.stringify(policy.plannerExamples),
        input: tokens.join(' '),
        tools: definitions.map(([, [name, description]]) => ({
          type: 'function', name, description, strict: true,
          parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
        })),
        tool_choice: 'required', parallel_tool_calls: false,
      }),
    });
    if (!response.ok) throw serviceError('AI', '/v1/responses', 'planner_request', response.status);
    const result = await response.json();
    const calls = result.output?.filter(item => item.type === 'function_call');
    if (calls?.length !== 1 || typeof calls[0].arguments !== 'string') return null;
    const args = JSON.parse(calls[0].arguments);
    if (!args || Array.isArray(args) || typeof args !== 'object' || Object.keys(args).length) return null;
    return definitions.find(([, [name]]) => name === calls[0].name)?.[0] || null;
  };
}

async function interpret(text, classify, allowedTypes) {
  const fallback = parseCommand(text);
  if(typeof text==='string'&&stockWords.test(text)&&rankingWords.test(text))return {type:'help'};
  if (!classify || fallback?.date || typeof text !== 'string' || text.length > 250) return fallback || { type: 'help' };
  text = text.trim().replace(/[?!！？。]+$/u, '').trim();
  if (!hasShipXTopic(text)) return { type: 'help' };
  if (blocked.test(text)) return fallback || { type: 'help' };
  const { refs, tokens } = parts(text);
  if (tokens.length < 2 || tokens.every(t => t.startsWith('[')) || refs.length > 1) return fallback || { type: 'help' };
  try {
    const type = await classify(tokens, allowedTypes);
    if (fallback && fallback.type !== 'help') return fallback;
    if (Object.hasOwn(toolsByType, type) && (!allowedTypes || allowedTypes.includes(type)) && type !== 'help' && (type !== 'sales' || salesWords.test(text))) {
      const classified = route(type, text, refs);
      if (classified.type !== 'help') return classified;
    }
  } catch { /* Local commands still work when the classifier is unavailable. */ }
  return fallback || { type: 'help' };
}

module.exports = { REFERENCE, HELP, parseCommand, interpret, createClassifier, hasShipXTopic };
