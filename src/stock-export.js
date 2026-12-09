const writeExcelFile = require('write-excel-file/node').default;
const { stockCoverage, stockStatus } = require('./stock-report');
const { NOTIFICATION_TIME_ZONE } = require('./notification-time');

const timestamp = new Intl.DateTimeFormat('sv-SE', {
  timeZone: NOTIFICATION_TIME_ZONE, dateStyle: 'short', timeStyle: 'medium',
});
const columns = [
  ['SKU', 24], ['สินค้า', 52], ['สถานะ', 19], ['เฉลี่ย/เดือน', 15], ['เฉลี่ย/วัน', 15],
  ['คงเหลือพร้อมขาย', 21], ['พอขายได้', 24], ['จุด Reorder', 16], ['แนะนำเติม', 16],
];
const style = { fontFamily: 'Tahoma', fontSize: 10, alignVertical: 'center' };

function stockExportFilename(at) {
  return 'shipx-stock-' + timestamp.format(at).replace(' ', '_').replaceAll(':', '-') + '.xlsx';
}

function stockWorkbook(report) {
  const banner = (value, format) => [
    { ...style, value, columnSpan: columns.length, ...format },
    ...Array(columns.length - 1).fill(null),
  ];
  const data = [
    banner('ภาพรวมสต็อก · Shiny × ShipX', {
      backgroundColor: '#172C49', textColor: '#FFFFFF', fontSize: 14, fontWeight: 'bold', height: 27,
    }),
    banner(report.companyName, { fontWeight: 'bold', height: 21 }),
    banner(`ข้อมูล ณ ${timestamp.format(report.at)} น. (เวลาไทย) · ${report.items.length} SKU`, { textColor: '#4B5F77', height: 21 }),
    columns.map(([value]) => ({ ...style, value, backgroundColor: '#EAF2FC', textColor: '#172C49', fontWeight: 'bold', height: 23 })),
  ];
  for (const item of report.items) {
    const status = stockStatus(item);
    const name = item.name || item.sku;
    const numeric = value => Number.isFinite(value) ? { ...style, type: Number, value, format: '#,##0' } : null;
    data.push([
      { ...style, type: String, value: item.sku, format: '@', wrap: true },
      { ...style, type: String, value: name, wrap: true, height: 16 * Math.max(1, Math.ceil(name.length / 38)) },
      { ...style, value: status, ...(item.ready <= 0 ? { backgroundColor: '#FFF1F2', textColor: '#BE123C' } :
        status === 'ควรเติมสินค้า' ? { backgroundColor: '#FFF4E0', textColor: '#92400E' } : {}) },
      numeric(item.avgMonth), numeric(item.avgDay), numeric(item.ready), { ...style, value: stockCoverage(item).label },
      numeric(item.reorderPoint), numeric(item.qtyToOrder),
    ]);
  }
  return writeExcelFile(data, {
    sheet: 'ภาพรวมสต็อก', columns: columns.map(([, width]) => ({ width })),
    stickyRowsCount: 4, orientation: 'landscape', showGridLines: true,
  }).toBuffer();
}

module.exports = { stockExportFilename, stockWorkbook };
