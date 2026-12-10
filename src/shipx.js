const { orderStatus, IN_TRANSIT_STATUS, IN_TRANSIT_LABEL } = require('./status');
const { REFERENCE } = require('./intent');
const { serviceError, failureReason } = require('./service-error');
const { shipxAuth } = require('./shipx-auth');
const { orderPage } = require('./order-page');
const { stockOverview, stockMetrics } = require('./stock-report');
const { ensureCompanyAccess, accessStatus, verifyMappedAccess } = require('./shipx-access');
const { fetchOrderTimeline, ORDER_TIMELINE_ENDPOINT } = require('./order-timeline');
const SEARCH_ENDPOINT = '/api/v2/Order/search';
const COMPANY_ENDPOINT = '/api/v1/Company/GetListCompany';
const VARIANT_ENDPOINT = '/api/v2/Product/variant';
const STOCK_ENDPOINT = '/api/v1/stock-analytics';
const BARCODE_ENDPOINT = '/api/v2/Inventory/search-barcode';
const DAILY_ENDPOINT = '/api/v2/Report/daily';
const SALES_ENDPOINT = '/api/v2/Report/order/summary';
const SHIPPING_ENDPOINT = '/api/v3/Order/list/order-platform';
const SHIPPING_HISTORY_ENDPOINT = '/api/v2/Order/summaryPlatform/history';
const SHIPPED_STATUSES = [2005, 4001, 4002];
const UNPACKED_STATUSES = [1001, 1003, 2001, 2002, 3003, 3004];
const CLOSED_SHIPPING_STATUSES = [3001, 5001, 5002, ...SHIPPED_STATUSES];
const DEMO_ORDERS = [
  { companyId: 101, orderId: 1001, orderDocumentNo: 'SO001', movementCode: 'MV001', platformOrderId: '250001', status: 2002, trackingNumber: 'TH0123456789', shippingCarrier: 'ตัวอย่างขนส่ง' },
  { companyId: 101, orderId: 1002, orderDocumentNo: 'SO002', movementCode: 'MV002', status: 5002, trackingNumber: 'TH0987654321', shippingCarrier: 'ตัวอย่างขนส่ง' },
  { companyId: 202, orderId: 2001, orderDocumentNo: 'SO999', status: 1003 },
];
function isCompanyId(value) { return Number.isSafeInteger(value) && value > 0 && value <= 2147483647; }
function sameReference(a, b) { return typeof a === 'string' && a.toUpperCase() === b.toUpperCase(); }
function exactMatch(order, reference) {
  return ['orderDocumentNo', 'movementCode', 'platformOrderId', 'trackingNumber', 'orderId']
    .some(key => order[key] != null && String(order[key]).toUpperCase() === reference.toUpperCase());
}
function safeText(value, max = 150) { return String(value ?? '').replace(/[\r\n\x00-\x1f\x7f]/g, ' ').slice(0, max).toWellFormed(); }
function orderDisplayNo(order) {
  return safeText((typeof order.platformOrderId === 'string' && order.platformOrderId.trim()) || order.orderDocumentNo || order.movementCode || order.orderId);
}
function shippingOrderIssue(order, companyId, orderId) {
  if (!order || typeof order !== 'object' || Array.isArray(order)) return 'missing_order_data';
  if (!isCompanyId(order.companyId)) return 'missing_company_id';
  if (order.companyId !== companyId) return 'company_mismatch';
  if (!isCompanyId(order.orderId)) return 'missing_order_id';
  if (order.orderId !== orderId) return 'order_mismatch';
  return null;
}
const shippingOrderError = (endpoint, diagnostic) => Object.assign(
  serviceError('ShipX', endpoint, 'shipping_order_access_not_verified'), { diagnostic });
function verifyShippingOrder(order, companyId, orderId, endpoint) {
  const issue = shippingOrderIssue(order, companyId, orderId);
  if (!issue) return;
  // A scan batch can contain an order owned by another company. Only exclude it
  // when the API confirms the exact internal ID and a valid, different owner.
  // Missing ownership or an unrelated detail response must still fail closed.
  if (issue === 'company_mismatch' && order.orderId === orderId && isCompanyId(orderId)) {
    throw Object.assign(serviceError('ShipX', endpoint, 'shipping_order_outside_company'), { diagnostic: issue });
  }
  throw shippingOrderError(endpoint, issue);
}
function publicOrder(order) {
  const documented = orderStatus(order.status);
  const description = typeof order.statusDescription === 'string' ? order.statusDescription.trim() : '';
  return {
    orderNo: orderDisplayNo(order),
    status: documented.bucket !== 'unknown' ? documented.label :
      (/\p{Script=Thai}/u.test(description) && !/^รหัสสถานะ\s*\d*$/u.test(description) ? safeText(description) : documented.label),
    tracking: safeText(order.trackingNumber), carrier: safeText(order.shippingCarrier || order.shopeeOrderShippingCarrier),
  };
}
const count = value => Number.isSafeInteger(value) && value >= 0;
function verifiedCompany(report, companyId) {
  if (!Array.isArray(report?.appliedCompanyIds) || report.appliedCompanyIds.length !== 1 || report.appliedCompanyIds[0] !== companyId) {
    throw new Error('ShipX report company scope not verified');
  }
}
const bangkokDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' });
function reportDates(days, now = new Date(), offset = 0) {
  if ((days !== 1 && days !== 3) || !count(offset) || days + offset > 3) throw new Error('Unsupported report period');
  const today = Date.parse(bangkokDay.format(now) + 'T00:00:00Z');
  return Array.from({ length: days }, (_, i) => new Date(today - (offset + i) * 86400000).toISOString().slice(0, 10));
}
function dayBefore(date, days = 1) {
  return new Date(Date.parse(date + 'T00:00:00Z') - days * 86400000).toISOString().slice(0, 10);
}
function orderCutoffRange(date) {
  return { from: dayBefore(date) + 'T14:01:00+07:00', to: date + 'T14:00:59.999+07:00' };
}
function echoedDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) return null;
  const zoned = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value);
  const ts = Date.parse(zoned || value.length === 10 ? value : value + 'Z');
  if (!Number.isFinite(ts)) return null;
  return zoned ? bangkokDay.format(ts) : value.slice(0, 10);
}
function scanTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return NaN;
  return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : value + '+07:00');
}
function shippingChannel(value) {
  const key = typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s_-]+/g, '') : '';
  if (key === 'shopee' || key === 'lazada' || key === 'tiktok') return key;
  if (['line', 'lineshopping', 'linemyshop', 'myshop'].includes(key)) return 'lineShopping';
  return key === 'tiktokshop' ? 'tiktok' : 'other';
}
async function mapShippingHistory(items, get) {
  const results = [];
  // Bound concurrent per-order timeline lookups against ShipX.
  for (let index = 0; index < items.length; index += 8) {
    results.push(...await Promise.all(items.slice(index, index + 8).map(get)));
  }
  return results;
}
function verifyDates(report, from, to) {
  if (echoedDay(report.fromDate) !== from || echoedDay(report.toDate) !== to) throw new Error('ShipX report dates not verified');
}
function dailySummary(date, total, statuses, cancelledOrders) {
  if (!count(total) || !Array.isArray(statuses)) throw new Error('Invalid daily report');
  const row = { date, total, cancelled: null, unpacked: 0, awaitingShipment: 0, attention: 0, unknown: 0, complete: 0, packed: 0, problems: 0, returns: 0, pendingStatuses: [] };
  const seen = new Set();
  let sum = 0;
  for (const status of statuses) {
    const code = status?.statusCode, n = status?.count;
    if (!Number.isSafeInteger(code) || !count(n) || seen.has(code) || !count(sum + n) || sum + n > total) throw new Error('Invalid status breakdown');
    seen.add(code); sum += n;
    if (code === 3001) row.cancelled = n;
    if ([2003, 2004, 2005, 4002].includes(code)) row.packed += n;
    if ([3003, 3004].includes(code)) row.problems += n;
    if ([5001, 5002].includes(code)) row.returns += n;
    const { label, bucket } = orderStatus(code);
    row[bucket] += n;
    if (n && ['unpacked', 'awaitingShipment', 'attention'].includes(bucket)) row.pendingStatuses.push({ label, count: n });
  }
  if (cancelledOrders != null && (!count(cancelledOrders) ||
      (row.cancelled === null ? cancelledOrders > total - sum : row.cancelled !== cancelledOrders))) {
    throw serviceError('ShipX', DAILY_ENDPOINT, 'cancelled_count_not_verified');
  }
  row.cancelled = cancelledOrders ?? row.cancelled ?? (sum === total ? 0 : null);
  const unlistedCancelled = !seen.has(3001) ? row.cancelled || 0 : 0;
  row.complete += unlistedCancelled;
  row.unknown += total - sum - unlistedCancelled;
  return row;
}
function orderRoundSummary(date, orders) {
  const counts = new Map(), unpackedOrders = { b2c: [], b2b: [], unknown: [] };
  for (const order of orders) {
    counts.set(order.status, (counts.get(order.status) || 0) + 1);
    const status = orderStatus(order.status);
    if (status.bucket !== 'unpacked') continue;
    const type = order.orderType === 1 ? 'b2b' : order.orderType === 0 ? 'b2c' : 'unknown';
    unpackedOrders[type].push({ orderNo: safeText(order.orderDocumentNo || order.orderId), stage: 'notReady', status: status.label });
  }
  return { ...dailySummary(date, orders.length, [...counts].map(([statusCode, count]) => ({ statusCode, count }))), cutoff: '14:00', unpackedOrders };
}
class ShipXClient {
  constructor(config, fetcher = fetch, tokens = null) { this.config = config; this.fetcher = fetcher; this.tokens = tokens; }
  async request(endpoint, params, signal, body) {
    const url = new URL(endpoint, this.config.shipxBaseUrl);
    for (const [key, value] of Object.entries(params || {})) url.searchParams.set(key, String(value));
    const headers = { Accept: 'application/json' };
    if (body) headers['Content-Type'] = 'application/json';
    const automatic = this.tokens?.oauth?.enabled();
    let token = automatic ? await this.tokens.oauth.ensure() : this.tokens?.token();
    const auth = token ? { mode: 'bearer', headers: { Authorization: `Bearer ${token}` } } : shipxAuth(this.config, { allowMissing: true });
    if (auth.mode === 'unconfigured') throw serviceError('ShipX', endpoint, 'authentication_required');
    Object.assign(headers, auth.headers);
    let response;
    try {
      response = await this.fetcher(url, { headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: signal || AbortSignal.timeout(10000) });
      if (response.status === 401 && automatic) {
        const replacement = await this.tokens.oauth.ensure({force:true,rejectedToken:token});
        if (signal?.aborted) throw Object.assign(new Error('Aborted'),{name:'AbortError'});
        headers.Authorization = `Bearer ${replacement}`;
        response = await this.fetcher(url, { headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined, redirect:'error',signal:signal || AbortSignal.timeout(10000) });
      }
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      if (error.service === 'ShipX OAuth') throw error;
      throw serviceError('ShipX', endpoint, error.name === 'TimeoutError' ? 'timeout' : 'connection_error');
    }
    if (!response.ok) throw serviceError('ShipX', endpoint, 'request_failed', response.status);
    const text = await response.text();
    if (text.length > 5000000) throw new Error('ShipX response too large');
    let json;
    try { json = JSON.parse(text); }
    catch { throw serviceError('ShipX', endpoint, 'response_not_json'); }
    if (!json || typeof json !== 'object') throw new Error('Invalid ShipX response');
    return json;
  }
  get(endpoint, params, signal) { return this.request(endpoint, params, signal); }
  async stockOverview(companyId, signal) { await ensureCompanyAccess(this,companyId,signal); return stockOverview(this, companyId, signal); }
  accessStatus(groups) { return accessStatus(this,groups); }
  verifyMappedAccess(groups) { return verifyMappedAccess(this,groups); }
  async companies(signal) {
    if (this.config.demo) return [{ id: 101, name: 'ABC Logistics' }, { id: 202, name: 'บริษัท สยามรีเทล จำกัด' }];
    const json = await this.get(COMPANY_ENDPOINT,undefined,signal);
    if (!Array.isArray(json.data?.companies)) throw new Error('Unexpected Company response contract');
    return json.data.companies.filter(c => isCompanyId(c.companyId)).map(c => ({ id: c.companyId, name: safeText(c.companyName || c.companyId) }));
  }
  async findOrder(companyId, reference) {
    const result = await this.findOwnedOrder(companyId, reference);
    return { order: result.order ? publicOrder(result.order) : null, outcome: result.outcome };
  }
  // Internal identity resolution is shared by status and history. Never trust a history ID from the message.
  async findOwnedOrder(companyId, reference, signal = AbortSignal.timeout(15000)) {
    if (!isCompanyId(companyId)) throw new Error('Company scope required');
    if (typeof reference !== 'string' || !REFERENCE.test(reference)) throw new Error('Invalid order reference');
    await ensureCompanyAccess(this,companyId);
    if (this.config.demo) {
      const matches = DEMO_ORDERS.filter(o => o.companyId === companyId && exactMatch(o, reference));
      return { order: matches.length === 1 ? matches[0] : null, outcome: matches.length > 1 ? 'ambiguous' : matches.length ? 'found' : 'not_found' };
    }
    const matches = new Map();
    for (let page = 1; page <= 5; page++) {
      const json = await this.get(SEARCH_ENDPOINT, { searchText: reference, companyIds: companyId, pageNumber: page, pageSize: 100 }, signal);
      if (!Array.isArray(json.data?.data) || typeof json.data.hasMore !== 'boolean') throw new Error('Unexpected Order search response contract');
      for (const order of json.data.data) {
        // Verify ownership even if the upstream filter is broken. Missing IDs fail closed.
        if (order && order.companyId === companyId && isCompanyId(order.companyId) && exactMatch(order, reference)) {
          if (!isCompanyId(order.orderId)) throw new Error('Order identity missing');
          matches.set(order.orderId, order);
        }
      }
      if (matches.size > 1) return { order: null, outcome: 'ambiguous' };
      if (!json.data.hasMore) return { order: matches.values().next().value || null, outcome: matches.size ? 'found' : 'not_found' };
    }
    return { order: null, outcome: 'search_limit' };
  }
  async orderTimeline(companyId, reference) {
    const signal = AbortSignal.timeout(18000);
    const result = await this.findOwnedOrder(companyId, reference, signal);
    if (result.outcome !== 'found') return { outcome: result.outcome };
    const events = this.config.demo ? [1001, 1003, 2001, 2002].map((code, index) => ({
      status: orderStatus(code).label, timestamp: `2026-12-02T0${index + 1}:00:00Z`,
    })) : await fetchOrderTimeline(this, result.order.orderId, signal);
    return { outcome: 'found', order: publicOrder(result.order), events };
  }
  async findStock(companyId, reference) {
    await ensureCompanyAccess(this,companyId);
    if (!isCompanyId(companyId)) throw new Error('Company scope required');
    if (typeof reference !== 'string' || !REFERENCE.test(reference)) throw new Error('Invalid SKU');
    if (this.config.demo) {
      if (companyId !== 101 || !sameReference('SKU001', reference)) return { outcome: 'not_found' };
      return { outcome: 'found', stock: { sku: 'SKU001', name: 'กล่องตัวอย่าง ShipX', ready: 128, avgDay: 8, stockDays: 16, qtyToOrder: 0 } };
    }
    const signal = AbortSignal.timeout(15000);
    let matches = await this.stockVariants(companyId, reference, signal);
    if (!matches) return { outcome: 'search_limit' };
    if (!matches.size && /^\d{6,30}$/.test(reference)) {
      const skus = await this.stockBarcodeSkus(companyId, reference, signal);
      if (skus.length > 1) return { outcome: 'ambiguous' };
      if (skus.length) matches = await this.stockVariants(companyId, skus[0], signal);
    }
    if (!matches) return { outcome: 'search_limit' };
    if (matches.size > 1) return { outcome: 'ambiguous' };
    if (!matches.size) return { outcome: 'not_found' };
    const [[id, product]] = matches;
    let stock;
    for (let page = 1; page <= 5; page++) {
      const json = await this.get(STOCK_ENDPOINT, { companyIds: companyId, search: product.sku, pageNumber: page, pageSize: 100 }, signal);
      const data = Array.isArray(json.items) ? json : json.data;
      if (!Array.isArray(data?.items) || !count(data.pagination?.totalPages) || data.pagination.currentPage !== page) throw serviceError('ShipX', STOCK_ENDPOINT, 'stock_response_not_verified');
      for (const row of data.items) {
        if (row?.productVariantId !== id) continue;
        if (row.productMasterId !== product.masterId || !sameReference(row.sku, product.sku) ||
            (Object.hasOwn(row, 'companyId') && row.companyId !== companyId) ||
            !Number.isSafeInteger(row.currentStock) || stock) throw serviceError('ShipX', STOCK_ENDPOINT, 'stock_identity_not_verified');
        stock = { sku: product.sku, name: product.name, ready: row.currentStock, ...stockMetrics(row) };
      }
      if (page >= data.pagination.totalPages) return stock ? { outcome: 'found', stock } : { outcome: 'stock_unavailable' };
    }
    return { outcome: 'search_limit' };
  }
  async stockVariants(companyId, reference, signal) {
    const matches = new Map();
    const pageSize = 100;
    for (let page = 1; page <= 5; page++) {
      const { data } = await this.get(VARIANT_ENDPOINT, { companyIds: companyId, searchTerm: reference, includeProductMaster: true, pageNumber: page, pageSize }, signal);
      if (!Array.isArray(data?.variants) || !count(data.totalPages) || data.pageNumber !== page) throw serviceError('ShipX', VARIANT_ENDPOINT, 'catalog_response_not_verified');
      for (const item of data.variants) {
        const v = item?.variant, m = item?.productMaster;
        if (!sameReference(v?.sku, reference)) continue;
        if (m?.companyId !== companyId) continue;
        if (!isCompanyId(v.productVariantId) || !isCompanyId(m.productMasterId) || m.productMasterId !== v.productMasterId) throw new Error('Product identity not verified');
        if (matches.has(v.productVariantId) && matches.get(v.productVariantId).masterId !== m.productMasterId) throw new Error('Conflicting product identity');
        matches.set(v.productVariantId, { masterId: m.productMasterId, sku: safeText(v.sku), name: safeText(v.variantName || m.name) });
      }
      if (matches.size > 1 || page >= data.totalPages) return matches;
    }
    return null;
  }
  async stockBarcodeSkus(companyId, barcode, signal) {
    const skus = new Map();
    try {
      for (let pageNumber = 1; pageNumber <= 5; pageNumber++) {
        const { data } = await this.get(BARCODE_ENDPOINT, { companyId, barcode, pageNumber, pageSize: 100 }, signal);
        if (data === null) return [...skus.values()];
        if (!Array.isArray(data) || data.length > 100) throw serviceError('ShipX', BARCODE_ENDPOINT, 'barcode_response_not_verified');
        for (const row of data) {
          if (row?.companyId === companyId && sameReference(row.barcodeValue, barcode) && typeof row.sku === 'string' && REFERENCE.test(row.sku)) {
            skus.set(row.sku.toUpperCase(), row.sku);
          }
        }
        if (skus.size > 1 || data.length < 100) return [...skus.values()];
      }
    } catch (error) {
      if (error.statusCode === 404 && !skus.size) return [];
      throw error;
    }
    throw serviceError('ShipX', BARCODE_ENDPOINT, 'barcode_search_limit');
  }
  async orderOverview(companyId, days, now, offset = 0) {
    if (!isCompanyId(companyId)) throw new Error('Company scope required');
    await ensureCompanyAccess(this,companyId);
    const dates = reportDates(days, now, offset);
    if (this.config.demo) {
      return dates.map((date, i) => {
        const demo = [[1003, 4], [2002, 2], [2004, 3], [3003, 1], [4002, 5], [5002, 1]].filter((_, j) => i !== 2 || j >= 4);
        const orders = companyId === 101 ? demo.flatMap(([status, count]) => Array.from({ length: count }, (_, index) => ({
          status, orderDocumentNo: `DEMO-${date}-${status}-${index + 1}`, orderType: index % 2,
        }))) : [];
        return orderRoundSummary(date, orders);
      });
    }
    return Promise.all(dates.map(async date => {
      try {
        // Use the order list without status filters, so cancellation stays in the gross total.
        const orders = await this.listOrdersForDate(companyId, date, 'orderDate', undefined, { dispatchRound: true });
        return orderRoundSummary(date, orders);
      } catch (listError) {
        try {
          const { from: fromDate, to: toDate } = orderCutoffRange(date);
          const json = await this.get(DAILY_ENDPOINT, { companyIds: companyId, fromDate, toDate }, AbortSignal.timeout(12000));
          const report = Array.isArray(json.appliedCompanyIds) ? json : json.data;
          verifiedCompany(report, companyId);
          // A whole-day aggregate cannot prove the customer's 14:00 order cutoff.
          if (scanTimestamp(report.fromDate) !== Date.parse(fromDate) || scanTimestamp(report.toDate) !== Date.parse(toDate)) {
            throw serviceError('ShipX', DAILY_ENDPOINT, 'order_cutoff_not_verified');
          }
          verifyDates(report, fromDate.slice(0, 10), date);
          return { ...dailySummary(date, report.totalOrders, report.statusBreakdown, report.cancelledOrders), cutoff: '14:00' };
        } catch (reportError) {
          throw serviceError('ShipX', `${SHIPPING_ENDPOINT} + ${DAILY_ENDPOINT}`, `list ${failureReason(listError)} / daily ${failureReason(reportError)}`);
        }
      }
    }));
  }
  async salesReport(companyId, days, now, offset = 0) {
    if (!isCompanyId(companyId)) throw new Error('Company scope required');
    await ensureCompanyAccess(this,companyId);
    const dates = reportDates(days, now, offset), from = dates.at(-1), to = dates[0];
    if (this.config.demo) return { from, to, totalOrders: companyId === 101 ? 12 * days : 0, totalItems: companyId === 101 ? 20 * days : 0, totalRevenue: companyId === 101 ? 1540 * days : 0 };
    const { data } = await this.get(SALES_ENDPOINT, { companyIds: companyId, fromDate: from, toDate: to }, AbortSignal.timeout(12000));
    verifiedCompany(data, companyId);
    verifyDates(data, from, to);
    if (!count(data.totalOrders) || !count(data.totalItems) || !Number.isFinite(data.totalRevenue)) throw new Error('Invalid sales report');
    return { from, to, totalOrders: data.totalOrders, totalItems: data.totalItems, totalRevenue: data.totalRevenue };
  }
  async ordersDueForShipping(companyId, date, cancel, orderDateFrom) {
    if (!isCompanyId(companyId)) throw new Error('Company scope required');
    if (!this.config.demo && !this.config.shippingDateIsDueDate) {
      throw Object.assign(new Error('Confirm the meaning of ShippingDate before enabling due-date reports'), { code: 'shipping_date_unconfirmed' });
    }
    if (this.config.demo) {
      return companyId === 101 ? [
        { orderId: 1, orderDocumentNo: 'SO001', status: 2002, shippingPlatform: 'Shopee' },
        { orderId: 2, orderDocumentNo: 'SO003', status: 1003, shippingPlatform: 'Lazada' },
        { orderId: 3, orderDocumentNo: 'SO004', status: 3004, shippingPlatform: 'TikTok Shop' },
        { orderId: 4, orderDocumentNo: 'SO005', status: 2003, orderType: 1 },
        { orderId: 5, orderDocumentNo: 'SO006', status: 2004, orderType: 1 },
        { orderId: 6, orderDocumentNo: 'SO007', status: 2005 },
        { orderId: 7, orderDocumentNo: 'SO008', status: 4002 },
        { orderId: 8, orderDocumentNo: 'SO009', status: 3001 },
        { orderId: 9, orderDocumentNo: 'SO010', status: 5002 },
        { orderId: 10, orderDocumentNo: 'SO011', status: 9999 },
      ].map(order => ({ orderType: 0, ...order })) : [];
    }
    return this.listOrdersForDate(companyId, date, 'shippingDate', cancel, { orderDateFrom });
  }
  async listOrdersForDate(companyId, date, dateField, cancel, { dispatchRound = false, orderDateFrom } = {}) {
    await ensureCompanyAccess(this,companyId,cancel);
    const { from, to } = dispatchRound ? orderCutoffRange(date) : { from: date + 'T00:00:00+07:00', to: date + 'T23:59:59.999+07:00' };
    const fromTime = Date.parse(from), toTime = Date.parse(to);
    const range = dateField === 'shippingDate' ? { shippingStartDate: from, shippingEndDate: to } : { startDate: from, endDate: to };
    const deadline = AbortSignal.timeout(14000), ids = new Set(), orders = [];
    const signal = cancel ? AbortSignal.any([deadline, cancel]) : deadline;
    let totalCount;
    const error = reason => serviceError('ShipX', SHIPPING_ENDPOINT, reason);
    // The V3 spec omits the response schema. Require pagination metadata and verify each order.
    for (let page = 1; page <= 50; page++) {
      const json = await this.request(SHIPPING_ENDPOINT, {}, signal, {
        companyIds: [companyId], ...range, pageNumber: page, pageSize: 100, sortBy: 'orderId', sortOrder: 'asc',
      });
      const { rows, hasMore, totalCount: pageTotal } = orderPage(json, page, 100);
      if (pageTotal != null) {
        if (totalCount !== undefined && pageTotal !== totalCount) throw error('order_count_changed_during_pagination');
        totalCount = pageTotal;
      }
      for (const order of rows) {
        if (order?.companyId !== companyId) throw error('order_company_not_verified');
        if (!isCompanyId(order.orderId) || ids.has(order.orderId)) throw error('order_identity_not_verified');
        const orderDay = echoedDay(order[dateField]);
        if (orderDay !== date && (!dispatchRound || orderDay !== from.slice(0, 10))) throw error('order_date_not_verified');
        if (!Number.isSafeInteger(order.status)) throw error('order_status_not_verified');
        ids.add(order.orderId);
        if (dispatchRound) {
          const orderedAt = scanTimestamp(order.orderDate);
          if (!Number.isFinite(orderedAt)) throw error('order_time_not_verified');
          if (orderedAt < fromTime || orderedAt > toTime) continue;
        }
        if (orderDateFrom) {
          const createdDay = echoedDay(order.orderDate);
          if (!createdDay) throw error('order_date_not_verified');
          if (createdDay < orderDateFrom || createdDay > date) continue;
        }
        orders.push({ orderId: order.orderId, orderDocumentNo: orderDisplayNo(order),
          shippingPlatform: safeText(order.shippingPlatform), status: order.status, orderType: order.orderType });
      }
      if (!hasMore) {
        if (totalCount !== undefined && totalCount !== ids.size) throw error('incomplete_order_list');
        return orders;
      }
      if (!rows.length) break;
    }
    throw error('order_complete_scan_limit');
  }
  async shippingProgress(companyId, now = new Date(), offset = 0, { allDue = false } = {}) {
    const [date] = reportDates(1, now, offset);
    const orderDateFrom = allDue ? undefined : dayBefore(date, 2);
    const orders = await this.ordersDueForShipping(companyId, date, undefined, orderDateFrom);
    return { ...shippingSummary(date, orders), orderDateFrom };
  }
  async shippingFollowUp(companyId, cutoff, cancel) {
    const [date] = reportDates(1, cutoff);
    const orders = await this.ordersDueForShipping(companyId, date, cancel);
    const groups = { b2c: [], b2b: [], unknown: [] };
    for (const order of orders) {
      const { status, orderType } = order;
      if (CLOSED_SHIPPING_STATUSES.includes(status)) continue;
      let stage = 'unknown';
      if (status === 2004) stage = 'pickup';
      else if (status === 2003 || UNPACKED_STATUSES.includes(status)) stage = 'notReady';
      const type = orderType === 1 ? 'b2b' : orderType === 0 ? 'b2c' : 'unknown';
      groups[type].push({ orderNo: order.orderDocumentNo, stage, status: orderStatus(status).label });
    }
    return groups;
  }
  async dailyShippedOrders(companyId, now = new Date(), cancel, offset = 0) {
    if (!isCompanyId(companyId)) throw new Error('Company scope required');
    await ensureCompanyAccess(this,companyId,cancel);
    const [date] = reportDates(1, now, offset);
    if(offset)now=new Date(date+'T23:59:59.999+07:00');
    const summary = { date, basis: 'platform_history_in_transit', shopee: 0, lazada: 0, tiktok: 0, lineShopping: 0, express: 0, b2b: 0, b2bExpress: 0, other: 0, unknownType: 0, total: 0, orders: [] };
    if (this.config.demo) {
      if (companyId !== 101) return summary;
      const channels = [...Array(120).fill('shopee'), ...Array(13).fill('lazada'), ...Array(215).fill('tiktok'), ...Array(3).fill('b2b'), 'b2bExpress'];
      return { ...summary, shopee: 120, lazada: 13, tiktok: 215, b2b: 4, b2bExpress: 1, total: channels.length,
        orders: channels.map((channel, index) => ({ orderNo: `DEMO-${index + 1}`, channel, type: channel.startsWith('b2b') ? 'B2B' : 'B2C', statusCode: IN_TRANSIT_STATUS, status: IN_TRANSIT_LABEL })) };
    }

    const deadline = AbortSignal.timeout(90000), stop = new AbortController();
    const signal = AbortSignal.any([deadline, stop.signal, ...(cancel ? [cancel] : [])]);
    try {
      const orders = await this.shippingCandidates(companyId, now, signal);
      const results = await mapShippingHistory(orders, async order => {
        try { return await this.shippingCandidateResult(companyId, order, signal); }
        catch (error) { if (error.reason !== 'shipping_order_outside_company') throw error; return null; }
      });
      summary.orders = results.filter(Boolean);
    } catch (error) {
      stop.abort();
      throw error;
    }
    for (const { channel } of summary.orders) summary[channel]++;
    summary.b2b += summary.b2bExpress;
    summary.total = summary.orders.length;
    return summary;
  }
  async shippingCandidates(companyId, cutoff, signal) {
    await ensureCompanyAccess(this, companyId, signal);
    const [date] = reportDates(1, cutoff), fromDate = date + 'T00:00:00+07:00';
    const get = (endpoint, params) => { signal?.throwIfAborted(); return this.get(endpoint, params, signal); };
    const invalid = reason => serviceError('ShipX', SHIPPING_HISTORY_ENDPOINT, reason);
    const { data } = await get(SHIPPING_HISTORY_ENDPOINT, { companyId, fromDate, toDate: cutoff.toISOString() });
    if (!data || (data.batches !== null && !Array.isArray(data.batches))) throw invalid('shipping_history_not_verified');
    const seen = new Set(), batches = [];
    for (const batch of data.batches || []) {
      const instant = scanTimestamp(batch?.dateCreated);
      if (batch?.companyId !== companyId || !isCompanyId(batch.summaryPlatformBatchId) || seen.has(batch.summaryPlatformBatchId) || !Number.isFinite(instant)) throw invalid('shipping_batch_not_verified');
      seen.add(batch.summaryPlatformBatchId);
      if (instant >= Date.parse(fromDate) && instant <= cutoff.getTime() && bangkokDay.format(instant) === date) batches.push(batch);
    }
    const details = await mapShippingHistory(batches, async batch => {
      if (Array.isArray(batch.items) && batch.items.length >= (batch.successCount ?? 1)) return batch;
      const { data: detail } = await get(`${SHIPPING_HISTORY_ENDPOINT}/${batch.summaryPlatformBatchId}`);
      if (detail?.companyId !== companyId || detail.summaryPlatformBatchId !== batch.summaryPlatformBatchId ||
          scanTimestamp(detail.dateCreated) !== scanTimestamp(batch.dateCreated) || !Array.isArray(detail.items)) throw invalid('shipping_batch_detail_not_verified');
      return detail;
    });
    const orders = new Map();
    for (const batch of details) {
      if (batch.successCount > batch.items.length) throw invalid('shipping_batch_incomplete');
      for (const item of batch.items) {
        if (!item || typeof item.isCancelled !== 'boolean' || !Number.isSafeInteger(item.previousStatus) || !Number.isSafeInteger(item.newStatus)) throw invalid('shipping_scan_not_verified');
        if (item.isCancelled || item.previousStatus !== 2003 || item.newStatus !== 2004) continue;
        if (!isCompanyId(item.orderId)) throw invalid('shipping_scan_order_not_verified');
        const scanPlatform = shippingChannel(item.platform || batch.platform), prior = orders.get(item.orderId);
        if (prior && prior.scanPlatform !== 'other' && scanPlatform !== 'other' && prior.scanPlatform !== scanPlatform) throw invalid('shipping_channel_conflict');
        const platformOrderId = typeof item.platformOrderId === 'string' ? item.platformOrderId.trim().slice(0, 150) : '';
        if (!prior || prior.scanPlatform === 'other') orders.set(item.orderId, { companyId, orderId: item.orderId, scanPlatform,
          ...(prior?.platformOrderId || platformOrderId ? { platformOrderId: prior?.platformOrderId || platformOrderId } : {}) });
        else if (!prior.platformOrderId && platformOrderId) prior.platformOrderId = platformOrderId;
      }
    }
    return [...orders.values()];
  }
  async shippingCandidateResult(companyId, candidate, signal) {
    if (candidate.companyId !== companyId) throw serviceError('ShipX', SHIPPING_HISTORY_ENDPOINT, 'order_company_not_verified');
    signal?.throwIfAborted();
    const endpoint = `/api/v2/Order/${candidate.orderId}/detail`;
    let order, searched = false, resolvedEndpoint = endpoint;
    // Marketplace report entries already have the reference used by the working
    // order-status search. Bind its result to both internal orderId and companyId.
    if (candidate.platformOrderId) {
      searched = true;
      try { order = await this.shippingSearchOrder(companyId, candidate, signal); resolvedEndpoint = SEARCH_ENDPOINT; }
      catch (error) { if (error.diagnostic !== 'search_order_not_found') throw error; }
    }
    if (!order) {
      try { ({ data: order } = await this.get(endpoint, undefined, signal)); }
      catch (error) { if (error.statusCode !== 404) throw error; }
      const issue = shippingOrderIssue(order, companyId, candidate.orderId);
      // Missing fields (including V2's nullable orderId) can be resolved by scoped
      // search; mismatched identities and rejected permissions remain errors.
      if (!searched && ['missing_order_data','missing_company_id','missing_order_id'].includes(issue)) {
        order = await this.shippingSearchOrder(companyId, candidate, signal);
        resolvedEndpoint = SEARCH_ENDPOINT;
      } else verifyShippingOrder(order, companyId, candidate.orderId, endpoint);
    }
    const status = typeof order.status === 'string' && /^\d{1,9}$/.test(order.status) ? Number(order.status) : order.status;
    if (!Number.isSafeInteger(status) || status < 1) throw Object.assign(
      serviceError('ShipX', resolvedEndpoint, 'shipping_order_status_not_verified'), { diagnostic: order.status == null ? 'missing_status' : 'invalid_status' });
    if (status !== IN_TRANSIT_STATUS) return null;
    if (order.expressDelivery != null && typeof order.expressDelivery !== 'boolean') throw shippingOrderError(resolvedEndpoint, 'invalid_express_flag');
    const platform = candidate.scanPlatform === 'other' ? shippingChannel(order.shippingPlatform) : candidate.scanPlatform;
    const channel = order.orderType === 1 ? (order.expressDelivery ? 'b2bExpress' : 'b2b') :
      order.orderType !== 0 ? 'unknownType' : order.expressDelivery ? 'express' : platform;
    return { orderNo: orderDisplayNo(order), channel, ...(channel === 'express' ? { platform } : {}),
      type: order.orderType === 1 ? 'B2B' : order.orderType === 0 ? 'B2C' : 'ยังไม่ระบุประเภท', statusCode: status, status: IN_TRANSIT_LABEL };
  }

  async shippingSearchOrder(companyId, candidate, signal) {
    const references = [...new Set([candidate.platformOrderId, String(candidate.orderId)].filter(Boolean))];
    for (const reference of references) {
      for (let pageNumber = 1; pageNumber <= 5; pageNumber++) {
        signal?.throwIfAborted();
        const { data } = await this.get(SEARCH_ENDPOINT, { searchText: reference, companyIds: companyId, pageNumber, pageSize: 100 }, signal);
        const rows = data?.data === null && data.hasMore === false ? [] : data?.data;
        if (!Array.isArray(rows) || rows.length > 100 || typeof data.hasMore !== 'boolean' ||
            (data.pageNumber != null && data.pageNumber !== pageNumber)) throw shippingOrderError(SEARCH_ENDPOINT, 'search_response_not_verified');
        const matches = rows.filter(order => order?.orderId === candidate.orderId);
        if (matches.length > 1) throw shippingOrderError(SEARCH_ENDPOINT, 'search_identity_ambiguous');
        if (matches.length) {
          verifyShippingOrder(matches[0], companyId, candidate.orderId, SEARCH_ENDPOINT);
          return matches[0];
        }
        if (!data.hasMore) break;
        if (pageNumber === 5) throw shippingOrderError(SEARCH_ENDPOINT, 'search_limit');
      }
    }
    throw shippingOrderError(SEARCH_ENDPOINT, 'search_order_not_found');
  }

}
function shippingSummary(date, orders) {
  const summary = { date, scheduled: orders.length, due: 0, packed: 0, toPack: 0, readyToShip: 0, shipped: 0, cancelled: 0, returns: 0, unknown: 0, problemCount: 0, problems: [], followUp: { b2c: [], b2b: [], unknown: [] } };
  for (const order of orders) {
    if (order.status === 3001) { summary.cancelled++; continue; }
    if ([5001, 5002].includes(order.status)) { summary.returns++; continue; }
    summary.due++;
    // Warehouse shipping summary in V2 documents these statuses as past packing.
    if ([2003, 2004, ...SHIPPED_STATUSES].includes(order.status)) {
      summary.packed++;
      if ([2003, 2004].includes(order.status)) summary.readyToShip++; else summary.shipped++;
    } else if (UNPACKED_STATUSES.includes(order.status)) {
      summary.toPack++;
      if ([3003, 3004].includes(order.status)) summary.problemCount++;
      if (summary.problems.length < 5) summary.problems.push({
        orderNo: safeText(order.orderDocumentNo || order.orderId), platform: safeText(order.shippingPlatform),
        status: orderStatus(order.status).label,
      });
    } else summary.unknown++;
    if (UNPACKED_STATUSES.includes(order.status) || ![2003, 2004, ...SHIPPED_STATUSES].includes(order.status)) {
      const type = order.orderType === 1 ? 'b2b' : order.orderType === 0 ? 'b2c' : 'unknown';
      summary.followUp[type].push({ orderNo: safeText(order.orderDocumentNo || order.orderId),
        stage: UNPACKED_STATUSES.includes(order.status) ? 'notReady' : 'unknown', status: orderStatus(order.status).label });
    }
  }
  if (!summary.due) summary.packedPercent = null;
  else if (summary.packed === summary.due) summary.packedPercent = 100;
  else summary.packedPercent = Math.min(99.9, Math.round(summary.packed * 1000 / summary.due) / 10);
  return summary;
}
module.exports = { ShipXClient, SEARCH_ENDPOINT, COMPANY_ENDPOINT, VARIANT_ENDPOINT, STOCK_ENDPOINT, DAILY_ENDPOINT, SALES_ENDPOINT, SHIPPING_ENDPOINT, SHIPPING_HISTORY_ENDPOINT, ORDER_TIMELINE_ENDPOINT, isCompanyId, exactMatch, reportDates };
