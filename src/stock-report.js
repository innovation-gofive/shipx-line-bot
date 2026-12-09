const { serviceError } = require('./service-error');
const endpoint = '/api/v1/stock-analytics';
const catalogEndpoint = '/api/v2/Product/variant';
const fail = reason => serviceError('ShipX', endpoint, reason);
const integer = Number.isSafeInteger;
const dayNumber = new Intl.NumberFormat('th-TH');
const clean = value => String(value ?? '').replace(/[\r\n\x00-\x1f\x7f]/g, ' ').slice(0, 150).toWellFormed();

function stockMetrics(row) {
  const result = {};
  for (const key of ['avgDay', 'avgMonth', 'stockDays', 'qtyToOrder']) {
    if (row[key] == null) continue;
    if (!integer(row[key]) || row[key] < 0) throw fail('stock_metrics_not_verified');
    result[key] = row[key];
  }
  return result;
}
function stockCoverage(item) {
  if (item.ready <= 0) return { days: 0, label: 'หมดแล้ว', source: 'stock' };
  if (!(item.stockDays > 0) && (item.avgDay === 0 || (item.avgDay == null && item.stockDays === 0))) return { days: null, label: 'ยังไม่มีอัตราใช้', source: null };
  const days = item.stockDays ?? (item.avgDay > 0 ? Math.floor(item.ready / item.avgDay) : null);
  if (days === null) return { days: null, label: 'ยังประเมินไม่ได้', source: null };
  return { days, label: days === 0 ? 'น้อยกว่า 1 วัน' : `ประมาณ ${dayNumber.format(days)} วัน`, source: item.stockDays == null ? 'calculated' : 'shipx' };
}

function stockStatus(item) {
  if (item.ready <= 0) return 'สินค้าหมด';
  if (Number.isFinite(item.reorderPoint) && item.ready <= item.reorderPoint) return 'ควรเติมสินค้า';
  return 'พร้อมขาย';
}

async function stockOverview(client, companyId, cancel) {
  if (!integer(companyId) || companyId <= 0) throw new Error('Company scope required');
  if (client.config.demo) {
    const items = companyId === 101 ? [
      { sku: 'SKU001', name: 'กล่องตัวอย่าง', ready: 128, reorderPoint: 40, avgDay: 8, avgMonth: 240, stockDays: 16, qtyToOrder: 0 },
      { sku: 'SKU002', name: 'ซองพัสดุ', ready: 12, reorderPoint: 20, avgDay: 6, avgMonth: 180, stockDays: 2, qtyToOrder: 48 },
      { sku: 'SKU003', name: 'เทปแพ็คสินค้า', ready: 0, reorderPoint: 10, avgDay: 2, avgMonth: 60, stockDays: 0, qtyToOrder: 20 },
    ] : [];
    return summarize(items);
  }
  const timeout = AbortSignal.timeout(20000), signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout;
  const owned = new Map(), items = [], seen = new Set();
  let complete = false;
  for (let page = 1; page <= 50; page++) {
    const { data } = await client.get(catalogEndpoint, { companyIds: companyId, includeProductMaster: true, pageNumber: page, pageSize: 100 }, signal);
    if (!Array.isArray(data?.variants) || !integer(data.totalPages) || data.totalPages < 0 || data.pageNumber !== page) throw fail('catalog_response_not_verified');
    for (const item of data.variants) {
      const v = item?.variant, m = item?.productMaster;
      if (m?.companyId !== companyId || !integer(v?.productVariantId) || v.productVariantId <= 0 ||
          !integer(m.productMasterId) || m.productMasterId !== v.productMasterId || typeof v.sku !== 'string' || owned.has(v.productVariantId)) throw fail('catalog_company_not_verified');
      owned.set(v.productVariantId, { masterId: m.productMasterId, sku: v.sku });
    }
    if (page >= data.totalPages) { complete = true; break; }
  }
  if (!complete) throw fail('catalog_scan_limit');
  complete = false;
  let expectedTotal;
  for (let page = 1; page <= 50; page++) {
    const json = await client.get(endpoint, { companyIds: companyId, pageNumber: page, pageSize: 100 }, signal);
    const data = Array.isArray(json.items) ? json : json.data, p = data?.pagination;
    if (!Array.isArray(data?.items) || !integer(p?.totalPages) || p.totalPages < 0 || p.currentPage !== page || data.items.length > 100) throw fail('stock_response_not_verified');
    if (p.totalCount != null) {
      if (!integer(p.totalCount) || p.totalCount < 0 || (expectedTotal != null && expectedTotal !== p.totalCount)) throw fail('stock_count_changed');
      expectedTotal = p.totalCount;
    }
    for (const row of data.items) {
      const owner = owned.get(row?.productVariantId);
      if (!owner || owner.masterId !== row.productMasterId || owner.sku.toUpperCase() !== String(row.sku).toUpperCase() ||
          (row.companyId != null && row.companyId !== companyId) || seen.has(row.productVariantId) || !integer(row.currentStock)) throw fail('stock_identity_not_verified');
      if (row.reorderPoint != null && (!integer(row.reorderPoint) || row.reorderPoint < 0)) throw fail('reorder_point_not_verified');
      seen.add(row.productVariantId);
      items.push({ sku: clean(row.sku), name: clean(row.variantName || row.productMasterName), ready: row.currentStock,
        reorderPoint: row.reorderPoint ?? null, ...stockMetrics(row) });
    }
    if (page >= p.totalPages) { complete = true; break; }
  }
  if (!complete || (expectedTotal != null && expectedTotal !== items.length)) throw fail('stock_complete_scan_not_verified');
  return summarize(items);
}
function summarize(items) {
  const reorder = items.filter(i => i.reorderPoint !== null && i.ready <= i.reorderPoint)
    .sort((a, b) => (stockCoverage(a).days ?? Infinity) - (stockCoverage(b).days ?? Infinity) || a.ready - b.ready || a.sku.localeCompare(b.sku));
  return { totalSkus: items.length, readySkus: items.filter(i => i.ready > 0).length,
    outOfStockSkus: items.filter(i => i.ready <= 0).length, reorderSkus: reorder.length,
    missingThresholdSkus: items.filter(i => i.reorderPoint === null).length, items, reorder };
}
module.exports = { stockOverview, stockMetrics, stockCoverage, stockStatus };
