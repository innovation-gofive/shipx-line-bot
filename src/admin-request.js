// Explicit customer requests are routed locally before the AI/ShipX command parser.
// Anchoring avoids treating a passing reference to Admin as a forwarding request.
const requestPattern = /^(?:(?:ช่วย|รบกวน|ขอให้|ขอ)\s*)?(?:ฝาก\s*(?:ข้อความถึง|ข้อความให้|เรื่องให้|แจ้ง|ถึง|ให้)?|แจ้ง|บอก|ส่งข้อความถึง|notify|tell|message|contact)\s*(?:ทาง|ทีม)?\s*(?:admin|แอดมิน|ผู้ดูแล)(?![A-Za-z0-9_])\s*[:：,\-]?\s*(.*)$/ius;

function adminRequest(text) {
  if (typeof text !== 'string' || text.length > 250) return null;
  const match = requestPattern.exec(text.trim());
  if (!match) return null;
  const message = match[1].trim();
  return { message: /^(?:(?:ครับ|ค่ะ|คะ|จ้า|จ้าาา|ด้วย|หน่อย|ให้หน่อย|ที|นะ)\s*)*[.!！?？]*$/u.test(message) ? '' : message };
}

module.exports = { adminRequest };
