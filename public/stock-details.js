'use strict';
const byId = id => document.getElementById(id);
const format = new Intl.NumberFormat('th-TH');
const qty = value => Number.isFinite(value) ? format.format(value) : '—';
const reorder = item => Number.isFinite(item.reorderPoint) && item.ready <= item.reorderPoint;
const unavailable = 'ลิงก์นี้หมดอายุหรือเปิดไม่ได้ ขอภาพรวมสต็อกใหม่จากกลุ่ม LINE ได้เลย';
let items = [];
function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value != null) node.textContent = value;
  if (className) node.className = className;
  return node;
}
function render() {
  const search = byId('search').value.trim().toLocaleLowerCase(), filter = byId('filter').value;
  const rows = items.filter(item => `${item.sku} ${item.name}`.toLocaleLowerCase().includes(search) &&
    (filter === 'all' || filter === 'reorder' && reorder(item) || filter === 'empty' && item.ready <= 0 || filter === 'ready' && item.ready > 0));
  rows.sort((a, b) => byId('sort').value === 'sku' ? a.sku.localeCompare(b.sku) :
    byId('sort').value === 'ready' ? a.ready - b.ready || a.sku.localeCompare(b.sku) :
      (a.coverage.days ?? Infinity) - (b.coverage.days ?? Infinity) || a.sku.localeCompare(b.sku));
  byId('count').textContent = `แสดง ${qty(rows.length)} จาก ${qty(items.length)} SKU`;
  const fragment = document.createDocumentFragment();
  for (const item of rows) {
    const row = element('tr'), product = element('td');
    product.append(element('strong', item.name || item.sku), element('small', item.sku)); row.append(product);
    const status = element('td'); status.append(element('span', item.status,
      item.ready <= 0 || reorder(item) ? 'badge risk' : 'badge good')); row.append(status);
    for (const value of [item.avgMonth, item.avgDay, item.ready]) row.append(element('td', qty(value), 'number'));
    row.append(element('td', item.coverage.label, reorder(item) || item.ready <= 0 ? 'coverage risk-text' : 'coverage'));
    row.append(element('td', qty(item.reorderPoint), 'number'), element('td', qty(item.qtyToOrder), 'number'));
    fragment.append(row);
  }
  if (!rows.length) { const row = element('tr'), cell = element('td', 'ไม่พบสินค้าตามตัวกรองนี้'); cell.colSpan = 8; row.append(cell); fragment.append(row); }
  byId('items').replaceChildren(fragment);
}
async function exportReport(token) {
  const button = byId('export-stock'), status = byId('export-status');
  button.disabled = true;
  status.textContent = 'กำลังเตรียมไฟล์ Excel…';
  try {
    const response = await fetch('/stock-details/export.xlsx', {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, credentials: 'omit', cache: 'no-store',
    });
    if (response.status === 404) { status.textContent = unavailable; return; }
    if (!response.ok || !response.headers.get('Content-Type')?.includes('spreadsheetml')) throw new Error('Download unavailable');
    const url = URL.createObjectURL(await response.blob());
    const link = element('a');
    link.href = url;
    link.download = /filename="?(shipx-stock-[\d_-]+\.xlsx)"?(?:;|$)/.exec(response.headers.get('Content-Disposition') || '')?.[1] || 'shipx-stock.xlsx';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    status.textContent = '';
  } catch {
    status.textContent = 'ดาวน์โหลดไม่สำเร็จ กรุณาลองอีกครั้ง';
  } finally { button.disabled = false; }
}

async function openReport() {
  try {
    const token = location.hash.slice(1);
    if (!/^[a-f0-9]{64}$/.test(token)) { byId('status').textContent = unavailable; return; }
    const response = await fetch(location.pathname, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, credentials: 'omit', cache: 'no-store' });
    if (response.status === 404) { byId('status').textContent = unavailable; return; }
    if (!response.ok) throw new Error('Report unavailable');
    const report = await response.json(); items = report.items;
    const initialFilter = new URLSearchParams(location.search).get('filter');
    if (['all', 'reorder', 'empty', 'ready'].includes(initialFilter)) byId('filter').value = initialFilter;
    byId('company').textContent = report.companyName;
    byId('at').textContent = 'ข้อมูล ณ ' + new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short' }).format(report.at);
    byId('summary').replaceChildren(...[
      ['SKU ทั้งหมด', items.length], ['มีพร้อมขาย', items.filter(item => item.ready > 0).length],
      ['สินค้าหมด', items.filter(item => item.ready <= 0).length], ['ควรเติมสินค้า', items.filter(reorder).length],
    ].map(([label, value]) => { const box = element('div', null, 'summary-card'); box.append(element('span', label), element('strong', qty(value))); return box; }));
    for (const id of ['search', 'filter', 'sort']) byId(id).addEventListener(id === 'search' ? 'input' : 'change', render);
    byId('export-stock').addEventListener('click', () => exportReport(token));
    byId('status').hidden = true; byId('content').hidden = false; render();
  } catch { byId('status').textContent = 'เปิดข้อมูลไม่สำเร็จ ลองโหลดหน้านี้ใหม่อีกครั้ง'; }
}
openReport();
