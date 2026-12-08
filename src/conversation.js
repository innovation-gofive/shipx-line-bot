const persona = require('./bot-persona.json');
const { permittedCapabilities } = require('./capabilities');

const USER_ID = /^U[a-f0-9]{32}$/i;
const template = (value, fields) => value.replace(/\{(\w+)\}/g, (_, key) => fields[key] ?? '');

function conversationReply({ text, group, userId, store }) {
  if (typeof text !== 'string') return null;
  const clean = text.trim().replace(/[?!！？。]+$/u, '').trim();
  if (!clean) return template(persona.summonTemplate, { botName: persona.name });
  const companyName = typeof group.company_name === 'string' ? group.company_name.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 150).toWellFormed() : '';
  const companyScope = companyName ? `ดูแลข้อมูลของ ${companyName}` : 'ยังยืนยันชื่อบริษัทของกลุ่มนี้ไม่ได้ ให้แอดมินตรวจการผูกบริษัทก่อน';
  const capabilities = permittedCapabilities(group);
  const topics = { order_enabled: 'สถานะออเดอร์', stock_enabled: 'สต็อกพร้อมขาย', report_enabled: 'รายงานออเดอร์ การจัดส่ง และยอดขาย' };
  const capabilityText = capabilities.length ? `ช่วยเช็ก${capabilities.map(feature => topics[feature.permission]).join(' / ')}ของกลุ่มนี้ได้` :
    'กลุ่มนี้ยังไม่ได้เปิดสิทธิ์ดูข้อมูล ให้แอดมินช่วยตั้งค่าก่อนได้เลย';
  const introduction = `ชื่อ ${persona.name} ค่ะ 💛 เป็นผู้ช่วยที่ทำงานร่วมกับ ShipX\n${companyScope}\n${capabilityText}จ้าาา`;
  const companyQuestion = /^(?:ข้อมูล(?:นี้|ที่(?:คุณ|บอท)?ตอบ|ในกลุ่มนี้)?(?:เป็น)?(?:ข้อมูล)?(?:ของ)?(?:บริษัท(?:อะไร|ไหน)|ใคร)|กลุ่มนี้(?:ผูกกับ|เชื่อมกับ|เป็นของ|ของ|ดูข้อมูลของ)บริษัท(?:อะไร|ไหน)|(?:ตอนนี้)?(?:ตอบ|ดูแล|แสดง|ใช้)ข้อมูล(?:ของ|ให้)?บริษัท(?:อะไร|ไหน)|(?:ชื่อ)?บริษัท(?:อะไร|ไหน))(?:ครับ|ค่ะ|คะ|คับ|หน่อย|ให้หน่อย|เหรอ|หรอ|นะ|จ้า)*$/u;
  if (companyQuestion.test(clean.replace(/\s+/gu, '')) || /^(?:(?:which|what) company(?:'s data)?(?: is (?:this|this data|this group)(?: for)?)?|whose data is this)(?: please)?$/i.test(clean)) {
    return companyName ? `ข้อมูลที่ Shiny ตอบในกลุ่มนี้เป็นของ ${companyName} ตามที่แอดมินผูกไว้จ้าาา` : `${companyScope}จ้าาา`;
  }
  if (clean === 'วิธีเช็กออเดอร์' && group.order_enabled) {
    return `เลือก @${persona.name} แล้วพิมพ์ “สถานะออเดอร์ ตามด้วยเลขออเดอร์” หรือ “ไทม์ไลน์ออเดอร์ ตามด้วยเลขออเดอร์” ได้เลยจ้าาา`;
  }
  const greetingName = /^(?:สวัสดี|หวัดดี|ดีครับ|ดีค่ะ|ดีค้าบ|ดีงับ|ฮัลโหล|hello|hi|hey)[\s,]*(?:ครับ|ค่ะ|คับ|ค้าบ|จ้า|ค่า|คะ|ฮะ)?[\s,]*((?:(?:(?:ผม|ฉัน|เรา|หนู)\s*)?ชื่อ(?:เล่น)?|เรียก(?:ผม|ฉัน|เรา|หนู)ว่า|my name is|call me)\s*.+)$/iu.exec(clean);
  if (greetingName) {
    const remembered = conversationReply({ text: greetingName[1], group, userId, store });
    return `ฮัลโหลล ✨ ${remembered}\nShiny ทำงานร่วมกับ ShipX พร้อมช่วยตามสิทธิ์ของกลุ่มนี้เลย`;
  }
  if (/^(?:ขอบคุณ|ขอบใจ|เก่งมาก|น่ารัก|เยี่ยม|สุดยอด|ขอบคุณมาก|thank(?:s| you)|good (?:job|bot))(?:\s*(?:นะ|มาก|ค่ะ|ครับ|คับ|จ้า|ค่า|คะ|เลย))*[!！.]*$/iu.test(clean)) {
    return 'ยินดีเลยย 💛 Shiny ดีใจที่ได้ช่วย มีอะไรให้เช็กต่อใน ShipX เรียกได้เลยน้า';
  }
  const canRemember = USER_ID.test(userId || '');
  if (/^(?:ลืมชื่อ(?:ผม|ฉัน|เรา|หนู)?|ลบชื่อ(?:ผม|ฉัน|เรา|หนู)?|forget my name)(?:\s*(?:ให้หน่อย|หน่อย|ด้วย|ครับ|ค่ะ))*$/i.test(clean)) {
    if (canRemember) store.forgetName(group, userId);
    return 'ลบชื่อที่จำไว้สำหรับคุณในกลุ่มนี้แล้วค่ะ';
  }
  if (/^(?:(?:จำชื่อ(?:ผม|ฉัน|เรา|หนู)?(?:ได้ไหม|ได้มั้ย|ได้หรือเปล่า|ได้ป่ะ)?|(?:ผม|ฉัน|เรา|หนู)\s*ชื่ออะไร)(?:\s*(?:เหรอ|หรอ|นะ|ครับ|ค่ะ))*|what(?:'s| is) my name|remember my name)$/i.test(clean)) {
    const name = canRemember && store.rememberedName(group, userId);
    return name ? template(persona.recallTemplate, { name }) : persona.missingNameReply;
  }
  const naming = /^(?:(?:(?:ผม|ฉัน|เรา|หนู)\s*)?ชื่อ(?:เล่น)?(?:ว่า)?|เรียก(?:ผม|ฉัน|เรา|หนู)ว่า|my name is|call me)\s*[:：]?\s*(.+)$/iu.exec(clean);
  if (naming && !/^(?:อะไร|ไร|ใคร)/u.test(naming[1].trim())) {
    const name = naming[1].replace(/[\p{Extended_Pictographic}\uFE0F\u200D\s]+$/u, '').replace(/(?:\s*(?:นะครับ|นะคะ|ครับ|ค่ะ|ค้าบ|คับ|จ้า|งับ|นะ))$/u, '').trim();
    if (!/^[\p{L}\p{M}][\p{L}\p{M} .'-]{0,59}$/u.test(name)) return 'บอกชื่อที่ต้องการให้เรียกสั้น ๆ ได้เลยค่ะ';
    if (!canRemember) return `ยินดีที่ได้รู้จักคุณ${name}น้า 💛`;
    store.rememberName(group, userId, name);
    return template(persona.rememberedTemplate, { name });
  }
  if (/^(?:สวัสดี|หวัดดี|ดีจ้า|ดีครับ|ดีค่ะ|hello|hi|hey)(?:\s*(?:ครับ|ค่ะ|คะ|คับ|จ้า|ค่า|บอท|Shiny|Shini))*$/i.test(clean)) {
    const name = canRemember && store.rememberedName(group, userId);
    return template(persona.greetingTemplate, { customer: name ? `คุณ${name}` : '', botName: persona.name,
      suggestion: capabilities.length ? `วันนี้ให้ช่วยดู${capabilities.map(feature => feature.label).join(' / ')}ดีน้า` : 'วันนี้มีอะไรอยากคุยกับ Shiny บ้าง' });
  }
  if (/^(?:(?:คุณ|บอท|เธอ|นาย|น้อง)\s*)?(?:ชื่อ(?:ว่า)?อะไร|ชื่อไร|เป็นใคร|แนะนำตัว)(?:\s*(?:ครับ|ค่ะ|คะ|หน่อย|ให้หน่อย|ได้ไหม))*$|^who are you$|^what(?:'s| is) your name$/i.test(clean)) {
    return introduction;
  }
  if (/^(?:(?:คุณ|บอท|เธอ|นาย|น้อง)\s*)?อายุ\s*(?:เท่าไหร่|เท่าไร|กี่ปี)(?:\s*(?:แล้ว|ครับ|ค่ะ|คะ|คับ))*$|^how old are you$/i.test(clean)) return persona.ageDescription;
  if (/ทำอะไรได้|ช่วยอะไรได้|ถามอะไรได้|ตอบอะไรได้|รู้(?:เรื่อง)?อะไร|ความสามารถ|what can you do|\bcapabilities\b/i.test(clean)) {
    return introduction;
  }
  return null;
}

function fallbackConversation(group, restrictedFeature) {
  const topics = permittedCapabilities(group).map(feature => feature.label);
  const opening = restrictedFeature ? `กลุ่มนี้ยังไม่มีสิทธิ์${restrictedFeature}น้า` : 'เรื่องนี้ Shiny ยังช่วยตอบไม่ได้';
  return `${opening} 💛 ${topics.length ? `ลองถามเรื่อง${topics.join(' / ')}ของบริษัทในกลุ่มนี้แทนได้เลย` : 'ลองถามอย่างอื่นหรือคุยทักทายกับ Shiny ได้เลย'} มีอะไรให้ช่วยอีกไหม`;
}

module.exports = { conversationReply, fallbackConversation, persona };
