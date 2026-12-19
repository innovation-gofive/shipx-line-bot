const express = require('express');
const path = require('node:path');
const { randomBytes, createHash, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { verifySignature, addressedCommand } = require('./line');
const { createWorker, answerCommand, GROUP_ID } = require('./bot');
const { createClassifier } = require('./intent');
const { createPresenter } = require('./ai-response');
const { createChatter, redactCredentials } = require('./ai-chat');
const { DEFAULT_MODEL } = require('./ai-config');
const { stockReply } = require('./replies');
const { createNotifications } = require('./notifications');
const { failureReason } = require('./service-error');
const { auditWorkbook } = require('./audit-export');
const { tokenSettings } = require('./shipx-token');
const { choiceByKey } = require('./menus');
const { shippingReportPage, renderShippingReport, renderShippingScan } = require('./shipping-report');
const { ShippingScanQueue } = require('./shipping-scan');
const { stockReportPage } = require('./stock-page');
const { stockCoverage, stockStatus } = require('./stock-report');
const { stockExportFilename, stockWorkbook } = require('./stock-export');
const { DEFAULT_NOTIFICATION_TIME, DEFAULT_SHIPPING_SUMMARY_TIME, NOTIFICATION_TIME_ZONE } = require('./notification-time');
const { isCompanyId, COMPANY_ENDPOINT, SEARCH_ENDPOINT, STOCK_ENDPOINT, SALES_ENDPOINT, SHIPPING_ENDPOINT, SHIPPING_HISTORY_ENDPOINT } = require('./shipx');
const deriveKey = promisify(scrypt);
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
function limiter(max, windowMs) {
  const buckets = new Map();
  return (req, res, next) => {
    const now = Date.now();
    for (const [key, value] of buckets) if (value.until < now) buckets.delete(key);
    const key = req.ip;
    if (!buckets.has(key) && buckets.size >= 10000) return res.status(429).json({ error: 'คำขอมากเกินไป กรุณารอสักครู่' });
    const value = buckets.get(key) || { until: now + windowMs, count: 0 };
    buckets.set(key, value);
    if (++value.count > max) {
      res.set('Retry-After', String(Math.ceil((value.until - now) / 1000)));
      return res.status(429).json({ error: 'คำขอมากเกินไป กรุณารอสักครู่' });
    }
    next();
  };
}
async function createApp({ config, store, shipx, line, tokens = null }) {
  const app = express(), salt = randomBytes(32), passwordKey = await deriveKey(config.adminPassword, salt, 64);
  const classify = createClassifier(config), present = createPresenter(config), chat = createChatter(config);
  const shippingReports = !config.demo && typeof shipx.shippingCandidates === 'function' && typeof shipx.shippingCandidateResult === 'function'
    ? new ShippingScanQueue({ config, store, shipx, line }) : null;
  const worker = createWorker({ config, store, shipx, line, classify, present, shippingReports, chat });
  const notifications = createNotifications({ config, store, shipx, line, present, tokens, shippingReports });
  store.support.importHistory(config.adminUsername);
  store.db.exec('DELETE FROM sessions');
  app.disable('x-powered-by');
  app.set('trust proxy', config.production ? 1 : false);
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    if (config.production) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.get('/healthz', (req, res) => { store.db.prepare('SELECT 1').get(); res.json({ status: 'ok' }); });
  app.use('/shipping-orders', (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow, noarchive' });
    next();
  });
  app.get('/shipping-orders', (req, res) => res.type('html').send(shippingReportPage()));
  app.post('/shipping-orders', limiter(120, 60000), (req, res) => {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization') || '')?.[1];
    const report = token && store.shippingReport(token);
    if (!report || (!config.shippingDateIsDueDate && report.orders.basis !== 'order_cutoff' && !['shipped','shipped_scan'].includes(report.orders.kind))) return res.sendStatus(404);
    if (report.orders.kind === 'shipped_scan') {
      const job = shippingReports?.get(report.orders.scanId);
      if (!job || job.group_id !== report.groupId || job.company_id !== report.companyId || job.revision !== report.orders.revision) return res.sendStatus(404);
      const view = shippingReports.view(job); if (!view) return res.sendStatus(404);
      if (!view.ready && !view.failed) res.status(202).set('Retry-After', '5');
      return res.type('html').send(renderShippingScan(report.companyName, view));
    }
    res.type('html').send(renderShippingReport(report));
  });
  app.use('/stock-details', (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow, noarchive' }); next();
  });
  app.get('/stock-details', (req, res) => res.type('html').send(stockReportPage()));
  const requireStockReport = (req, res, next) => {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization') || '')?.[1];
    const report = token && store.stockReport(token);
    if (!report) return res.sendStatus(404);
    res.locals.stock = { token, report };
    next();
  };
  app.post('/stock-details', limiter(120, 60000), requireStockReport, (req, res) => {
    const { report } = res.locals.stock;
    res.json({ ...report, items: report.items.map(item => ({ ...item, status: stockStatus(item), coverage: stockCoverage(item) })) });
  });
  app.post('/stock-details/export.xlsx', limiter(12, 60000), requireStockReport, async (req, res) => {
    const { token, report } = res.locals.stock;
    const data = await stockWorkbook(report);
    if (!store.stockReport(token)) return res.sendStatus(404);
    res.attachment(stockExportFilename(report.at)).send(Buffer.from(data));
  });
  app.post('/webhook', express.raw({ type: 'application/json', limit: '1mb' }), (req, res) => {
    if (config.demo) return res.status(503).json({ error: 'Webhook is disabled in demo mode' });
    if (!Buffer.isBuffer(req.body) || !verifySignature(req.body, req.get('x-line-signature'), config.lineSecret)) return res.sendStatus(401);
    let body;
    try { body = JSON.parse(req.body.toString('utf8')); } catch { return res.sendStatus(400); }
    if (!body || !Array.isArray(body.events) || body.events.length > 100) return res.sendStatus(400);
    const events = [];
    for (const event of body.events) {
      if (!event || typeof event !== 'object') return res.sendStatus(400);
      if (event.source?.type !== 'group') continue;
      if (!GROUP_ID.test(event.source.groupId || '') || typeof event.webhookEventId !== 'string' || event.webhookEventId.length > 128 || !event.webhookEventId || !Number.isSafeInteger(event.timestamp)) return res.sendStatus(400);
      if (!['join', 'leave', 'message', 'postback'].includes(event.type)) continue;
      if (event.timestamp < Date.now() - 20 * 60000 || event.timestamp > Date.now() + 60000) continue;
      // Persist only fields needed by the worker, then redact the payload on completion.
      const selection = event.type === 'postback' && event.mode !== 'standby' ? choiceByKey(store.botAction(event.postback?.data, event.source.groupId)) : null;
      const command = selection ? selection.command : event.type === 'message' && event.mode !== 'standby' ? addressedCommand(event.message, body.destination) : null;
      if (event.type === 'postback' && !selection) continue;
      events.push({
        webhookEventId: event.webhookEventId, timestamp: event.timestamp, type: selection ? 'message' : event.type,
        source: { type: 'group', groupId: event.source.groupId, userId: typeof event.source.userId === 'string' ? event.source.userId.slice(0, 80) : null },
        replyToken: command !== null && typeof event.replyToken === 'string' ? event.replyToken.slice(0, 256) : null,
        command, actionPage: selection?.page || 0, actionToken: selection ? event.postback.data : null,
        question: selection ? `[กดการ์ด] ${selection.label}` : command !== null ? event.message.text.slice(0, 450).toWellFormed() : null,
      });
    }
    // Apply lifecycle changes immediately, so a leave event revokes an in-flight lookup.
    store.transaction(() => {
      for (const event of events) {
        if (store.db.prepare('SELECT id FROM jobs WHERE id=?').get(event.webhookEventId)) continue;
        store.discover(event.source.groupId, event.timestamp, event.type === 'leave');
        if (event.type !== 'message' || event.replyToken) {
          store.db.prepare('INSERT INTO jobs(id,payload,created_at) VALUES(?,?,?)').run(event.webhookEventId, JSON.stringify(event), Date.now());
          if (event.replyToken) store.audit({ actor: event.source.userId, groupId: event.source.groupId,
            companyId: store.group(event.source.groupId)?.company_id ?? null,
            action: 'bot.received', outcome: 'received', question: redactCredentials(event.question) });
        }
      }
    });
    res.sendStatus(200);
  });
  app.use('/api', express.json({ limit: '16kb' }));
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.get('/api/public', (req, res) => res.json({ demo: config.demo }));
  function requireOrigin(req, res, next) {
    if (req.get('origin') !== config.origin) return res.status(403).json({ error: 'Origin ไม่ถูกต้อง กรุณาเปิดผ่าน APP_URL ที่ตั้งไว้' });
    next();
  }
  function cookieToken(req) {
    const match = /(?:^|;\s*)shipx_session=([a-f0-9]{64})(?:;|$)/.exec(req.get('cookie') || '');
    return match?.[1];
  }
  function requireSession(req, res, next) {
    const token = cookieToken(req);
    const session = token && store.db.prepare('SELECT * FROM sessions WHERE token_hash=? AND expires_at>?').get(hash(token), Date.now());
    if (!session) return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบ' });
    req.session = session;
    if (!['GET', 'HEAD'].includes(req.method)) {
      if (req.get('origin') !== config.origin || req.get('x-csrf-token') !== session.csrf) return res.status(403).json({ error: 'กรุณาโหลดหน้าใหม่แล้วลองอีกครั้ง' });
    }
    next();
  }
  const cookieOptions = { httpOnly: true, secure: config.production, sameSite: 'strict', path: '/', maxAge: 8 * 3600000 };
  app.post('/api/login', requireOrigin, limiter(10, 15 * 60000), async (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || password.length > 512 || username.length > 100) throw fail('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง', 401);
    const actual = await deriveKey(password, salt, 64);
    if (!timingSafeEqual(passwordKey, actual) || hash(username) !== hash(config.adminUsername)) {
      store.audit({ action: 'admin.login', outcome: 'denied' });
      throw fail('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง', 401);
    }
    const old = cookieToken(req);
    if (old) store.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(old));
    const token = randomBytes(32).toString('hex'), csrf = randomBytes(32).toString('hex');
    store.db.prepare('INSERT INTO sessions(token_hash,csrf,expires_at) VALUES(?,?,?)').run(hash(token), csrf, Date.now() + 8 * 3600000);
    store.audit({ actor: config.adminUsername, action: 'admin.login', outcome: 'success' });
    res.cookie('shipx_session', token, cookieOptions).json({ csrf, username: config.adminUsername });
  });
  app.use('/api/admin', requireSession, limiter(300, 60000));
  app.put('/api/admin/shipx/token', limiter(5, 60000), (req, res) => {
    if (config.demo) throw fail('Demo ไม่บันทึก Token จริง');
    if (!tokens) throw fail('ระบบจัดเก็บ Token ยังไม่พร้อมใช้งาน', 503);
    if (tokens.oauth?.enabled()) throw fail('พักการต่ออายุอัตโนมัติก่อนเปลี่ยนเป็น Token แบบกรอกเอง',409);
    if (!req.body || Object.keys(req.body).length !== 1 || !Object.hasOwn(req.body, 'token')) throw fail('กรุณาวาง Token ของ ShipX ให้ถูกต้อง');
    res.json({ tokenStatus: tokens.save(req.body.token, config.adminUsername) });
  });
  app.put('/api/admin/shipx/oauth', limiter(5,60000), (req,res) => {
    if(config.demo)throw fail('Demo ไม่บันทึกข้อมูลล็อกอินจริง');
    if(!tokens?.oauth)throw fail('ระบบต่ออายุ Token ยังไม่พร้อมใช้งาน',503);
    const allowed=['enabled','revision','clientId','grantType','username','password','clientSecret','clearClientSecret','scope','authMethod'];
    if(!req.body||Object.keys(req.body).some(key=>!allowed.includes(key)))throw fail('ข้อมูลการเชื่อมต่อไม่ถูกต้อง');
    res.json({status:tokens.oauth.save(req.body,config.adminUsername)});
  });
  app.post('/api/admin/shipx/oauth/pause',limiter(5,60000),(req,res)=>{
    if(config.demo)throw fail('Demo ไม่เปลี่ยนการเชื่อมต่อจริง');
    if(!tokens?.oauth)throw fail('ระบบต่ออายุ Token ยังไม่พร้อมใช้งาน',503);
    res.json({status:tokens.oauth.pause(config.adminUsername)});
  });
  app.post('/api/admin/shipx/oauth/test',limiter(3,60000),async(req,res)=>{
    if(config.demo)throw fail('Demo ไม่เรียกบริการล็อกอินจริง');
    if(!tokens?.oauth?.enabled())throw fail('กรุณาบันทึกและเปิดโหมดอัตโนมัติก่อน');
    let tokenOk=false;
    try{
      await tokens.oauth.ensure({force:true,manual:true});tokenOk=true;
      const access=await shipx.verifyMappedAccess?.(store.groups());
      res.json({ok:!access?.missingCompanies?.length,tokenOk:true,status:tokens.oauth.status(),access});
    }catch(error){res.json({ok:false,tokenOk,status:tokens.oauth.status(),access:tokenOk?{checked:false,error:failureReason(error)}:undefined});}
  });
  app.get('/api/admin/session', (req, res) => res.json({ csrf: req.session.csrf, username: config.adminUsername }));
  app.post('/api/admin/logout', (req, res) => {
    store.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(req.session.token_hash);
    res.clearCookie('shipx_session', { ...cookieOptions, maxAge: undefined }).json({ ok: true });
  });
  app.get('/api/admin/dashboard', (req, res) => res.json({ stats: { ...store.stats(), supportPending: store.support.counts().pending }, groups: store.groups(), companies: store.companies(), audit: store.audits(),
    pendingQuestions: store.support.list().rows.slice(0, 3).map(({ id, question, company_name, created_at }) =>
      ({ id, question, company_name, created_at })) }));
  app.get('/api/admin/attention', (req, res) => res.json({ counts: store.support.counts(), tokenStatus: tokenSettings(config, tokens), oauthStatus:tokens?.oauth?.status() || null, shipxAccess:shipx.accessStatus?.(store.groups()) || null, adminAlerts: store.support.settings() }));
  app.get('/api/admin/support', (req, res) => {
    if (Object.keys(req.query).some(key => !['status','query','page','caseId'].includes(key))) throw fail('ตัวกรองคำถามไม่ถูกต้อง');
    res.json(store.support.list({ status: req.query.status, query: req.query.query, page: req.query.page === undefined ? 1 : Number(req.query.page), caseId: req.query.caseId === undefined ? undefined : Number(req.query.caseId) }));
  });
  app.put('/api/admin/support/:id', (req, res) => {
    if (!req.body || Object.keys(req.body).some(key => !['status','note','version'].includes(key))) throw fail('ข้อมูลรับเรื่องไม่ถูกต้อง');
    res.json({ item: store.support.update(Number(req.params.id), req.body, config.adminUsername) });
  });
  app.put('/api/admin/admin-alerts', (req, res) => {
    if (!req.body || Object.keys(req.body).some(key => !['enabled','groupId'].includes(key))) throw fail('ข้อมูลแจ้งเตือนไม่ถูกต้อง');
    res.json({ settings: store.support.saveSettings(req.body, config.adminUsername) });
  });
  app.get('/api/admin/audit.xlsx', limiter(5, 60000), async (req, res) => {
    const data = await auditWorkbook(store.exportAudits());
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: NOTIFICATION_TIME_ZONE }).format(new Date());
    res.attachment(`shipx-audit-${day}.xlsx`).send(Buffer.from(data));
  });
  app.get('/api/admin/settings', (req, res) => {
    const shipxStatus = tokenSettings(config, tokens);
    res.json({
    demo: config.demo, appUrl: config.origin, webhookUrl: config.origin + '/webhook',
    lineConfigured: !!(config.lineSecret && config.lineToken), shipxConfigured: !!config.shipxBaseUrl && shipxStatus.configured,
    shipxBaseUrl: config.shipxBaseUrl, apiKeyConfigured: shipxStatus.apiKeyConfigured, bearerConfigured: shipxStatus.bearerConfigured,
    shipxAuthMode: shipxStatus.mode, shipxTokenStatus: shipxStatus, shipxOAuthStatus:tokens?.oauth?.status() || null, shipxAccess:shipx.accessStatus?.(store.groups()) || null, adminAlerts: store.support.settings(),
    aiConfigured: !!classify, aiResponseConfigured: !!present, aiChatConfigured: !!chat,
    aiModel: config.openaiModel || DEFAULT_MODEL, aiResponseModel: config.openaiResponseModel || config.openaiModel || DEFAULT_MODEL,
    searchEndpoint: SEARCH_ENDPOINT, companyEndpoint: COMPANY_ENDPOINT,
    stockEndpoint: STOCK_ENDPOINT, overviewEndpoint: SHIPPING_ENDPOINT, salesEndpoint: SALES_ENDPOINT,
    shippingEndpoint: SHIPPING_ENDPOINT, shippingDateConfirmed: config.demo || !!config.shippingDateIsDueDate,
    notificationTime: DEFAULT_NOTIFICATION_TIME, notificationTimeZone: NOTIFICATION_TIME_ZONE,
    shippingHistoryEndpoint: SHIPPING_HISTORY_ENDPOINT, shippingSummaryTime: DEFAULT_SHIPPING_SUMMARY_TIME,
    });
  });
  app.post('/api/admin/ai/test', limiter(3, 60000), async (req, res) => {
    if (config.demo) throw fail('Demo ไม่เรียก AI จริง ใช้คำสั่งทดสอบ AI ตามคู่มือหรือเปิดในระบบที่ตั้งค่าคีย์แล้ว');
    if (!classify) throw fail('กรุณาตั้ง OPENAI_API_KEY ใน Coolify แล้ว redeploy ก่อน');
    let planner = false, presenter = null, conversation = null, plannerReason, presenterReason, conversationReason;
    try { planner = await classify(['วันนี้', 'ต้อง', 'ส่ง', 'กี่', 'ออเดอร์', 'แพ็ค', 'แล้ว', 'เท่าไหร่'], ['shipping']) === 'shipping'; }
    catch (error) { plannerReason = failureReason(error); }
    if (!planner && !plannerReason) plannerReason = 'response_not_verified';
    if (present) {
      const result = await present(stockReply({ sku: 'EXAMPLE', name: 'สินค้าตัวอย่าง', ready: 12 }), { type: 'stock' });
      presenter = result.outcome === 'generated';
      if (!presenter) presenterReason = result.reason || 'response_not_verified';
    }
    if (chat) {
      const result = await chat({ text: 'วันนี้เหนื่อยนิดหน่อย ขอคำให้กำลังใจหน่อย', contextKey: null });
      conversation = result.outcome === 'generated';
      if (!conversation) conversationReason = result.reason || 'response_not_verified';
    }
    store.audit({ actor: config.adminUsername, action: 'ai.test', outcome: planner && presenter !== false && conversation !== false ? 'success' : 'failed', detail: [plannerReason, presenterReason, conversationReason].filter(Boolean).join(' / ') || null });
    res.json({ planner, presenter, conversation, plannerReason, presenterReason, conversationReason });
  });
  app.post('/api/admin/companies/sync', limiter(5, 60000), async (req, res) => {
    let companies;
    try { companies = await shipx.companies(); }
    catch (error) {
      store.audit({ actor: config.adminUsername, action: 'companies.sync', outcome: 'upstream_error', detail: failureReason(error) });
      throw fail(error.statusCode === 401 ? 'ShipX ไม่ยอมรับ Token หรือ Token หมดอายุ กรุณาวาง Token ใหม่ในหน้าการเชื่อมต่อ' :
        error.reason === 'authentication_required' ? 'กรุณาบันทึก Token ของ ShipX ในหน้าการเชื่อมต่อก่อน' :
        'ดึงรายชื่อบริษัทไม่สำเร็จ กรุณาตรวจ Token สิทธิ์บัญชี และ URL ของ ShipX', 502);
    }
    store.saveCompanies(companies);
    store.audit({ actor: config.adminUsername, action: 'companies.sync', outcome: 'success' });
    shipx.companyAccess=null;
    const access=await shipx.verifyMappedAccess?.(store.groups());
    res.json({ companies,access });
  });
  app.put('/api/admin/groups/:id', (req, res) => {
    const b = req.body || {};
    const optionalFlags = ['stockEnabled', 'reportEnabled', 'alertsEnabled', 'shippingSummaryEnabled', 'stockAlertsEnabled'];
    const keys = ['companyId', 'active', 'orderEnabled', ...optionalFlags, 'alertsTime', 'shippingSummaryTime', 'stockAlertsTime', 'name', 'revision'];
    if (!GROUP_ID.test(req.params.id) || Object.keys(b).some(k => !keys.includes(k)) ||
      !(b.companyId === null || isCompanyId(b.companyId)) || typeof b.active !== 'boolean' || typeof b.orderEnabled !== 'boolean' ||
      optionalFlags.some(key => Object.hasOwn(b, key) && typeof b[key] !== 'boolean') ||
      typeof b.name !== 'string' || b.name.length > 120 || !Number.isSafeInteger(b.revision) || b.revision < 0) throw fail('ข้อมูลการผูกกลุ่มไม่ถูกต้อง');
    res.json({ group: store.mapGroup(req.params.id, b, config.adminUsername) });
  });
  app.post(['/api/admin/test-command', '/api/admin/test-order'], limiter(20, 60000), async (req, res) => {
    const b = req.body || {};
    if (Object.keys(b).some(k => !['groupId', 'text'].includes(k)) || !GROUP_ID.test(b.groupId || '') || typeof b.text !== 'string' || b.text.length > 250) throw fail('เลือกกลุ่มและใส่คำสั่งให้ถูกต้อง');
    const result = await answerCommand({ store, shipx, shippingReports, chat, groupId: b.groupId, text: b.text, actor: config.adminUsername, classify, present });
    res.json({ reply: result.text, message: result.message || null });
  });
  app.post('/api/admin/test-action', limiter(20, 60000), async (req, res) => {
    const b = req.body || {};
    if (Object.keys(b).some(k => !['groupId', 'data'].includes(k)) || !GROUP_ID.test(b.groupId || '') || typeof b.data !== 'string') throw fail('เลือกกลุ่มให้ถูกต้อง');
    const choice = choiceByKey(store.botAction(b.data, b.groupId));
    if (!choice) throw fail('ปุ่มหมดอายุหรือสิทธิ์เปลี่ยนแล้ว กรุณาพิมพ์ help ใหม่');
    const result = await answerCommand({ store, shipx, shippingReports, chat, groupId: b.groupId, text: choice.command, actionPage: choice.page, comparison: choice.comparison, question: `[กดการ์ด] ${choice.label}`, actor: config.adminUsername, present });
    res.json({ reply: result.text, message: result.message || null });
  });
  app.use('/api', (req, res) => res.status(404).json({ error: 'ไม่พบ API นี้' }));
  app.use(express.static(path.join(__dirname, '..', 'public'), { etag: true, maxAge: 0 }));
  app.use((req, res) => res.sendStatus(404));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status || 500;
    if (status >= 500) console.error('Request failed:', req.method, req.path, 'status', status);
    res.status(status).json({ error: status < 500 ? error.message : 'ระบบไม่พร้อมใช้งาน กรุณาลองใหม่ภายหลัง' });
  });
  const cleanup = setInterval(() => store.cleanup(), 3600000);
  cleanup.unref();
  const originalStop = worker.stop, originalStart = worker.start;
  worker.start = () => { originalStart(); notifications.start(); shippingReports?.start(); };
  worker.stop = async () => { clearInterval(cleanup); await Promise.all([originalStop(), notifications.stop(), shippingReports?.stop()]); };
  return { app, worker, shippingReports };
}
module.exports = { createApp };
