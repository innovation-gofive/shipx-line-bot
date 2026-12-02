const features = [
  { permission: 'order_enabled', label: 'ออเดอร์', detail: 'เช็กสถานะออเดอร์ เลขพัสดุ และไทม์ไลน์การเปลี่ยนสถานะ' },
  { permission: 'stock_enabled', label: 'สต็อก', detail: 'ดูจำนวนพร้อมขาย ภาพรวมสต็อก สินค้าควรเติม และประเมินวันที่พอขายจากข้อมูล ShipX' },
  { permission: 'report_enabled', label: 'รายงาน', detail: 'สรุปออเดอร์ก่อน 14:00 น. ความคืบหน้าแพ็ค งานจัดส่งรายวัน และยอดขาย' },
];
const permittedCapabilities = group => features.filter(feature => group[feature.permission]);
module.exports = { permittedCapabilities };
