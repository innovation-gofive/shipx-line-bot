function stockReportLink(store, group, report, origin, now = Date.now()) {
  if (!origin || !Array.isArray(report.items) || report.items.length !== report.totalSkus) return undefined;
  const link = new URL('/stock-details', origin);
  link.hash = store.saveStockReport(group, report, now);
  return link.href;
}
function stockReportPage() {
  return `<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex,nofollow,noarchive"><title>ภาพรวมสต็อก | Shiny × ShipX</title>
    <link rel="stylesheet" href="/stock-details.css"><script src="/stock-details.js" defer></script></head>
    <body><main><header><p class="brand">SHINY × SHIPX</p><h1>ภาพรวมสต็อก</h1><p id="company"></p><p id="at" class="muted"></p></header>
    <p id="status" role="status">กำลังเปิดภาพรวมสต็อก…</p>
    <div id="content" hidden><div id="summary" class="summary"></div>
    <div class="filters"><label>ค้นหาสินค้า<input id="search" type="search" placeholder="SKU หรือชื่อสินค้า"></label>
    <label>สถานะ<select id="filter"><option value="all">ทั้งหมด</option><option value="reorder">ควรเติมสินค้า</option><option value="empty">สินค้าหมด</option><option value="ready">มีพร้อมขาย</option></select></label>
    <label>เรียงตาม<select id="sort"><option value="risk">พอขายได้น้อยวันก่อน</option><option value="sku">รหัส SKU</option><option value="ready">จำนวนคงเหลือน้อยก่อน</option></select></label></div>
    <div class="table-actions"><p id="count" class="muted" aria-live="polite"></p>
    <button id="export-stock" type="button" title="ดาวน์โหลดสต็อกทั้งหมดเป็น Excel">Export Excel · ทุก SKU</button></div>
    <p id="export-status" class="muted" role="status"></p>
    <p class="note">เลื่อนตารางแนวนอนเพื่อดูคอลัมน์เพิ่มเติม</p><div class="table-wrap"><table><caption>จำนวนพร้อมขายและประมาณวันที่สินค้าเพียงพอ ตามข้อมูล ShipX</caption>
    <thead><tr><th scope="col">สินค้า / SKU</th><th scope="col">สถานะ</th><th scope="col">เฉลี่ย/เดือน</th><th scope="col">เฉลี่ย/วัน</th><th scope="col">คงเหลือพร้อมขาย</th><th scope="col">พอขายได้</th><th scope="col">จุด Reorder</th><th scope="col">แนะนำเติม</th></tr></thead><tbody id="items"></tbody></table></div>
    <p class="note">จำนวนวันเป็นค่าประมาณจาก Stock Days ของ ShipX หากไม่มีค่านี้จะใช้จำนวนพร้อมขาย ÷ ยอดใช้เฉลี่ยต่อวัน แล้วปัดลง · ถ้าไม่มีอัตราใช้ จะยังประเมินจำนวนวันไม่ได้ · จำนวนแนะนำเติมใช้ค่าจาก ShipX</p>
    <p class="note">ข้อมูลเป็นภาพ ณ เวลาที่สร้างการ์ด ลิงก์มีอายุ 24 ชั่วโมง ขอภาพรวมใหม่ใน LINE เพื่ออัปเดต</p></div>
    <noscript>เปิด JavaScript เพื่อดูภาพรวมสต็อก</noscript></main></body></html>`;
}
module.exports = { stockReportLink, stockReportPage };
