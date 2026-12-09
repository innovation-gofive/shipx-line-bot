const { orderStatus, IN_TRANSIT_STATUS } = require('./status');
const { REFERENCE } = require('./intent');
const { serviceError, failureReason } = require('./service-error');
const { shipxAuth } = require('./shipx-auth');
const { orderPage } = require('./order-page');
const { stockOverview, stockMetrics } = require('./stock-report');
const { ensureCompanyAccess, accessStatus, verifyMappedAccess } = require('./shipx-access');
const { fetchOrderTimeline, fetchShippingTransitions, ORDER_TIMELINE_ENDPOINT } = require('./order-timeline');
const SEARCH_ENDPOINT = '/api/v2/Order/search';
const COMPANY_ENDPOINT = '/api/v1/Company/GetListCompany';
const VARIANT_ENDPOINT = '/api/v2/Product/variant';
const STOCK_ENDPOINT = '/api/v1/stock-analytics';
const BARCODE_ENDPOINT = '/api/v2/Inventory/search-barcode';
const DAILY_ENDPOINT = '/api/v2/Report/daily';
const SALES_ENDPOINT = '/api/v2/Report/order/summary';
const SHIPPING_ENDPOINT = '/api/v3/Order/list/order-platform';
const SHIPPING_REPORT_MODE = 'order_status_history';
const SHIPPED_STATUSES = [IN_TRANSIT_STATUS, 4001, 4002];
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
function orderCutoffRange(date) {
  const previous = new Date(Date.parse(date + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
  return { from: previous + 'T14:00:00+07:00', to: date + 'T13:59:59.999+07:00' };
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
        const orders = await this.listOrdersForDate(companyId, date, 'orderDate', undefined, '14:00');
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
  async ordersDueForShipping(companyId, date, cancel) {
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
    return this.listOrdersForDate(companyId, date, 'shippingDate', cancel);
  }
  async listOrdersForDate(companyId, date, dateField, cancel, beforeTime) {
    await ensureCompanyAccess(this,companyId,cancel);
    if (beforeTime && (beforeTime !== '14:00' || dateField !== 'orderDate')) throw new Error('Unsupported order cutoff');
    const { from, to } = beforeTime ? orderCutoffRange(date) : { from: date + 'T00:00:00+07:00', to: date + 'T23:59:59.999+07:00' };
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
        if (orderDay !== date && (!beforeTime || orderDay !== from.slice(0, 10))) throw error('order_date_not_verified');
        if (beforeTime && !Number.isFinite(scanTimestamp(order[dateField]))) throw error('order_time_not_verified');
        if (!Number.isSafeInteger(order.status)) throw error('order_status_not_verified');
        ids.add(order.orderId);
        orders.push({ orderId: order.orderId, orderDocumentNo: orderDisplayNo(order), ...(beforeTime ? { orderedAt: scanTimestamp(order[dateField]) } : {}),
          shippingPlatform: safeText(order.shippingPlatform), status: order.status, orderType: order.orderType });
      }
      if (!hasMore) {
        if (totalCount !== undefined && totalCount !== orders.length) throw error('incomplete_order_list');
        return beforeTime ? orders.filter(order => order.orderedAt >= Date.parse(from) && order.orderedAt <= Date.parse(to)) : orders;
      }
      if (!rows.length) break;
    }
    throw error('order_complete_scan_limit');
  }
  async shippingProgress(companyId, now = new Date(), offset = 0) {
    const [date] = reportDates(1, now, offset);
    return shippingSummary(date, await this.ordersDueForShipping(companyId, date));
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
    const summary = { date, basis: 'status_transition', shopee: 0, lazada: 0, tiktok: 0, lineShopping: 0, express: 0, b2b: 0, b2bExpress: 0, other: 0, unknownType: 0, total: 0, orders: [] };
    if (this.config.demo) {
      if (companyId !== 101) return summary;
      const channels = [...Array(120).fill('shopee'), ...Array(13).fill('lazada'), ...Array(215).fill('tiktok'), ...Array(3).fill('b2b'), 'b2bExpress'];
      return { ...summary, shopee: 120, lazada: 13, tiktok: 215, b2b: 4, b2bExpress: 1, total: channels.length,
        orders: channels.map((channel, index) => ({ orderNo: `DEMO-${index + 1}`, channel, type: channel.startsWith('b2b') ? 'B2B' : 'B2C', shippedAt: now.toISOString() })) };
    }

    const deadline = AbortSignal.timeout(90000), stop = new AbortController();
    const signal = AbortSignal.any([deadline, stop.signal, ...(cancel ? [cancel] : [])]);
    try {
      let progress = {};
      for (;;) {
        progress = await this.shippingOrderPage(companyId, progress, signal);
        const results = await mapShippingHistory(progress.orders, order => this.shippingOrderTransition(companyId, order, date, now, signal));
        summary.orders.push(...results.filter(Boolean));
        if (!progress.hasMore) break;
      }
    } catch (error) {
      stop.abort();
      throw error;
    }
    for (const { channel } of summary.orders) summary[channel]++;
    summary.b2b += summary.b2bExpress;
    summary.total = summary.orders.length;
    return summary;
  }

  async shippingOrderPage(companyId, { page = 1, listed = 0, total = null, lastOrderId = 0 }, signal) {
    await ensureCompanyAccess(this, companyId, signal);
    signal?.throwIfAborted();
    const invalid = reason => serviceError('ShipX', SHIPPING_ENDPOINT, reason);
    if (page > 2000) throw invalid('order_complete_scan_limit');
    const pageSize = 50;
    // An order can enter transit days after it is created, or move to another
    // status before this report runs. Neither field constrains the catalog.
    const json = await this.request(SHIPPING_ENDPOINT, {}, signal, {
      companyIds: [companyId], pageNumber: page, pageSize, sortBy: 'orderId', sortOrder: 'asc',
    });
    const { rows, hasMore, totalCount } = orderPage(json, page, pageSize);
    if (total !== null && totalCount != null && totalCount < total) throw invalid('order_count_changed_during_pagination');
    total = totalCount ?? total;
    listed += rows.length;
    if ((hasMore && !rows.length) || (total !== null && (hasMore ? listed >= total : listed !== total))) {
      throw invalid('incomplete_order_list');
    }
    const orders = [];
    for (const order of rows) {
      if (!isCompanyId(order?.orderId) || order.orderId <= lastOrderId) throw invalid('order_identity_not_verified');
      if (!isCompanyId(order.companyId)) throw invalid('order_company_not_verified');
      lastOrderId = order.orderId;
      if (order.companyId !== companyId) continue;
      orders.push({
        companyId, orderId: order.orderId, orderNo: orderDisplayNo(order), platform: shippingChannel(order.shippingPlatform),
        orderType: Number.isSafeInteger(order.orderType) ? order.orderType : null,
        expressDelivery: order.expressDelivery == null || typeof order.expressDelivery === 'boolean' ? order.expressDelivery : 'invalid',
      });
    }
    return { orders, excluded: rows.length - orders.length, hasMore, page: page + 1, listed, total, lastOrderId };
  }

  async shippingOrderTransition(companyId, order, day, cutoff, signal) {
    const [result] = await this.shippingOrderTransitions(companyId, order.orderId, [{ order, day, cutoff }], signal);
    return result;
  }

  async shippingOrderTransitions(companyId, orderId, windows, signal) {
    if (!isCompanyId(companyId) || !isCompanyId(orderId) ||
      windows.some(({ order }) => order.companyId !== companyId || order.orderId !== orderId)) {
      throw serviceError('ShipX', SHIPPING_ENDPOINT, 'order_identity_not_verified');
    }
    const transitions = await fetchShippingTransitions(this, orderId, windows, signal);
    return windows.map(({ order }, index) => {
      const shippedAt = transitions[index];
      if (!shippedAt) return null;
      if (order.expressDelivery != null && typeof order.expressDelivery !== 'boolean') {
        throw serviceError('ShipX', SHIPPING_ENDPOINT, 'shipping_order_express_not_verified');
      }
      const platform = order.platform;
      const channel = order.orderType === 1 ? (order.expressDelivery ? 'b2bExpress' : 'b2b') :
        order.orderType !== 0 ? 'unknownType' : order.expressDelivery ? 'express' : platform;
      return { orderNo: order.orderNo, channel, ...(channel === 'express' ? { platform } : {}),
        type: order.orderType === 1 ? 'B2B' : order.orderType === 0 ? 'B2C' : 'ยังไม่ระบุประเภท', shippedAt };
    });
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
  summary.packedPercent = summary.due ? Math.round(summary.packed * 1000 / summary.due) / 10 : null;
  return summary;
}
module.exports = { ShipXClient, SEARCH_ENDPOINT, COMPANY_ENDPOINT, VARIANT_ENDPOINT, STOCK_ENDPOINT, DAILY_ENDPOINT, SALES_ENDPOINT, SHIPPING_ENDPOINT, SHIPPING_REPORT_MODE, ORDER_TIMELINE_ENDPOINT, isCompanyId, exactMatch, reportDates };
