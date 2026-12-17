const { DatabaseSync } = require('node:sqlite');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { SupportDesk } = require('./support');
const { DEFAULT_NOTIFICATION_TIME, DEFAULT_SHIPPING_SUMMARY_TIME, isNotificationTime } = require('./notification-time');
const notificationTables = ['notifications', 'shipping_summary_notifications', 'stock_notifications'];
const reportTokenHash = token => createHash('sha256').update(token).digest('hex');
class Store {
  constructor(filename) {
    if (filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS companies (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS groups (
        id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', company_id INTEGER REFERENCES companies(id),
        active INTEGER NOT NULL DEFAULT 0, order_enabled INTEGER NOT NULL DEFAULT 0,
        stock_enabled INTEGER NOT NULL DEFAULT 0, report_enabled INTEGER NOT NULL DEFAULT 0, alerts_enabled INTEGER NOT NULL DEFAULT 0,
        alerts_time TEXT NOT NULL DEFAULT '${DEFAULT_NOTIFICATION_TIME}',
        shipping_summary_enabled INTEGER NOT NULL DEFAULT 0, shipping_summary_time TEXT NOT NULL DEFAULT '${DEFAULT_SHIPPING_SUMMARY_TIME}',
        bot_present INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 0,
        last_seen INTEGER NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_group_per_company ON groups(company_id) WHERE active=1 AND company_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, payload TEXT, state TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT,
        group_id TEXT, company_id INTEGER, action TEXT NOT NULL, outcome TEXT NOT NULL,
        reference TEXT, endpoint TEXT, detail TEXT, question TEXT
      );
      CREATE TABLE IF NOT EXISTS user_profiles (
        group_id TEXT NOT NULL REFERENCES groups(id), company_id INTEGER NOT NULL,
        user_id TEXT NOT NULL, name TEXT NOT NULL, updated_at INTEGER NOT NULL,
        PRIMARY KEY (group_id, company_id, user_id)
      );
      CREATE TABLE IF NOT EXISTS shipping_reports (
        token_hash TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id), company_id INTEGER NOT NULL,
        day TEXT NOT NULL, time TEXT NOT NULL, orders TEXT NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS shipping_scans (
        id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL REFERENCES groups(id), company_id INTEGER NOT NULL,
        revision INTEGER NOT NULL, day TEXT NOT NULL, cutoff TEXT NOT NULL, source TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'listing', page INTEGER NOT NULL DEFAULT 1, total INTEGER, listed INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL DEFAULT 0, error TEXT, error_endpoint TEXT,
        notify INTEGER NOT NULL DEFAULT 0, notify_state TEXT NOT NULL DEFAULT 'pending', notify_attempts INTEGER NOT NULL DEFAULT 0,
        notify_next INTEGER NOT NULL DEFAULT 0, retry_key TEXT NOT NULL, payload TEXT, actor TEXT, question TEXT,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, mode TEXT NOT NULL DEFAULT 'catalog'
      );
      CREATE INDEX IF NOT EXISTS shipping_scans_pending ON shipping_scans(state,next_attempt);
      CREATE INDEX IF NOT EXISTS shipping_scans_group ON shipping_scans(group_id,day,revision);
      CREATE TABLE IF NOT EXISTS shipping_scan_orders (
        scan_id INTEGER NOT NULL REFERENCES shipping_scans(id) ON DELETE CASCADE, order_id INTEGER NOT NULL,
        metadata TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', result TEXT,
        PRIMARY KEY(scan_id,order_id)
      );
      CREATE TABLE IF NOT EXISTS shipping_delivery_notices (
        scan_id INTEGER PRIMARY KEY REFERENCES shipping_scans(id) ON DELETE CASCADE,
        case_id INTEGER NOT NULL REFERENCES support_cases(id) ON DELETE CASCADE,
        text TEXT NOT NULL, retry_key TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS shipping_delivery_notices_due ON shipping_delivery_notices(next_attempt);
      CREATE TABLE IF NOT EXISTS stock_reports (
        token_hash TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id), company_id INTEGER NOT NULL,
        report TEXT NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS stock_reports_expiry ON stock_reports(expires_at);
      CREATE INDEX IF NOT EXISTS stock_reports_group ON stock_reports(group_id);
      CREATE TABLE IF NOT EXISTS bot_actions (
        token_hash TEXT PRIMARY KEY, group_id TEXT NOT NULL, company_id INTEGER NOT NULL,
        revision INTEGER NOT NULL, action TEXT NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS shipping_reports_expiry ON shipping_reports(expires_at);
      CREATE INDEX IF NOT EXISTS shipping_reports_group ON shipping_reports(group_id);
      CREATE INDEX IF NOT EXISTS audit_at ON audit(at);
      CREATE INDEX IF NOT EXISTS jobs_state ON jobs(state, created_at);`);
    for (const table of notificationTables) this.db.exec(`CREATE TABLE IF NOT EXISTS ${table} (
      group_id TEXT NOT NULL, day TEXT NOT NULL, company_id INTEGER NOT NULL, revision INTEGER NOT NULL,
      retry_key TEXT NOT NULL UNIQUE, state TEXT NOT NULL DEFAULT 'pending', payload TEXT,
      attempts INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (group_id, day)
    )`);
    this.transaction(() => {
      const auditColumns = this.db.prepare('PRAGMA table_info(audit)').all();
      if (!auditColumns.some(column => column.name === 'detail')) this.db.exec('ALTER TABLE audit ADD COLUMN detail TEXT');
      if (!auditColumns.some(column => column.name === 'question')) this.db.exec('ALTER TABLE audit ADD COLUMN question TEXT');
      const columns = new Set(this.db.prepare('PRAGMA table_info(groups)').all().map(c => c.name));
      if (!columns.has('stock_enabled')) this.db.exec('ALTER TABLE groups ADD COLUMN stock_enabled INTEGER NOT NULL DEFAULT 0');
      if (!columns.has('report_enabled')) this.db.exec('ALTER TABLE groups ADD COLUMN report_enabled INTEGER NOT NULL DEFAULT 0');
      if (!columns.has('alerts_enabled')) this.db.exec('ALTER TABLE groups ADD COLUMN alerts_enabled INTEGER NOT NULL DEFAULT 0');
      if (!columns.has('alerts_time')) this.db.exec(`ALTER TABLE groups ADD COLUMN alerts_time TEXT NOT NULL DEFAULT '${DEFAULT_NOTIFICATION_TIME}'`);
      if (!columns.has('shipping_summary_enabled')) this.db.exec('ALTER TABLE groups ADD COLUMN shipping_summary_enabled INTEGER NOT NULL DEFAULT 0');
      if (!columns.has('shipping_summary_time')) this.db.exec(`ALTER TABLE groups ADD COLUMN shipping_summary_time TEXT NOT NULL DEFAULT '${DEFAULT_SHIPPING_SUMMARY_TIME}'`);
      if (!columns.has('stock_alerts_enabled')) this.db.exec('ALTER TABLE groups ADD COLUMN stock_alerts_enabled INTEGER NOT NULL DEFAULT 0');
      if (!columns.has('stock_alerts_time')) this.db.exec("ALTER TABLE groups ADD COLUMN stock_alerts_time TEXT NOT NULL DEFAULT '09:00'");
      const scanColumns = new Set(this.db.prepare('PRAGMA table_info(shipping_scans)').all().map(column => column.name));
      if (!scanColumns.has('error_endpoint')) this.db.exec('ALTER TABLE shipping_scans ADD COLUMN error_endpoint TEXT');
      if (!scanColumns.has('mode')) {
        this.db.exec("ALTER TABLE shipping_scans ADD COLUMN mode TEXT NOT NULL DEFAULT 'catalog'");
        this.db.exec(`UPDATE shipping_summary_notifications SET payload=NULL,attempts=0,next_attempt=0 WHERE state='pending'
          AND EXISTS(SELECT 1 FROM shipping_scans s WHERE s.mode='catalog' AND s.group_id=shipping_summary_notifications.group_id
            AND s.company_id=shipping_summary_notifications.company_id AND s.day=shipping_summary_notifications.day)`);
      }
      // Drop unsent payloads from the superseded report lookup only once.
      // Sent notifications and completed report links remain historical snapshots.
      const superseded = this.db.prepare(`SELECT group_id,day FROM shipping_summary_notifications
        WHERE state IN ('pending','failed') AND EXISTS(SELECT 1 FROM shipping_scans s
          WHERE s.mode<>'platform_history_in_transit' AND s.notify_state<>'cancelled' AND s.source='notification'
            AND s.group_id=shipping_summary_notifications.group_id AND s.company_id=shipping_summary_notifications.company_id
            AND s.day=shipping_summary_notifications.day)`).all();
      const restartSummary = this.db.prepare("UPDATE shipping_summary_notifications SET payload=NULL,attempts=0,next_attempt=0,state='pending',retry_key=? WHERE group_id=? AND day=?");
      for (const job of superseded) restartSummary.run(randomUUID(), job.group_id, job.day);
      this.db.exec("UPDATE shipping_scans SET notify_state='cancelled',state=CASE WHEN state IN ('listing','timelines','details') THEN 'cancelled' ELSE state END WHERE mode<>'platform_history_in_transit'");
    });
    // Use a single app replica with SQLite. Recover jobs after an interrupted restart.
    this.db.prepare("UPDATE jobs SET state='pending' WHERE state='processing'").run();
    this.support = new SupportDesk(this);
    this.cleanup();
  }
  close() { this.db.close(); }
  saveBotAction(group, action, now = Date.now(), ttlMs = 86400000) {
    if (!Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > 86400000) throw new Error('Invalid action lifetime');
    const token = randomBytes(24).toString('hex');
    this.db.prepare('INSERT INTO bot_actions VALUES(?,?,?,?,?,?)').run(reportTokenHash(token), group.id, group.company_id, group.revision, action, now + ttlMs);
    return 'shiny:' + token;
  }
  botAction(data, groupId, now = Date.now()) {
    const token = /^shiny:([a-f0-9]{48})$/.exec(data || '')?.[1];
    if (!token) return null;
    const action = this.db.prepare(`SELECT a.action FROM bot_actions a JOIN groups g ON g.id=a.group_id
      WHERE a.token_hash=? AND a.group_id=? AND a.expires_at>? AND a.company_id=g.company_id
      AND a.revision=g.revision AND g.active=1 AND g.bot_present=1`).get(reportTokenHash(token), groupId, now);
    return action?.action || null;
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  companies() { return this.db.prepare('SELECT id, name FROM companies ORDER BY name').all(); }
  saveCompanies(companies) {
    const put = this.db.prepare('INSERT INTO companies(id,name) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name');
    this.transaction(() => { for (const c of companies) put.run(c.id, c.name); });
  }
  groups() { return this.db.prepare(`SELECT g.*, c.name AS company_name FROM groups g LEFT JOIN companies c ON c.id=g.company_id ORDER BY g.active, g.last_seen DESC`).all(); }
  group(id) { return this.db.prepare('SELECT g.*, c.name AS company_name FROM groups g LEFT JOIN companies c ON c.id=g.company_id WHERE g.id=?').get(id); }
  discover(id, timestamp, leaving = false) {
    this.db.prepare(`INSERT INTO groups(id,last_seen,created_at,bot_present) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen,bot_present=excluded.bot_present
      WHERE excluded.last_seen >= groups.last_seen`).run(id, timestamp, Date.now(), leaving ? 0 : 1);
    if (leaving && this.db.prepare('UPDATE groups SET active=0, revision=revision+1 WHERE id=? AND last_seen<=?').run(id, timestamp).changes) {
      this.db.prepare('DELETE FROM shipping_reports WHERE group_id=?').run(id);
      this.db.prepare('DELETE FROM stock_reports WHERE group_id=?').run(id);
      this.db.prepare('DELETE FROM user_profiles WHERE group_id=?').run(id);
    }
  }
  rename(id, name) { this.db.prepare("UPDATE groups SET name=? WHERE id=? AND name=''").run(name.slice(0, 120), id); }
  mapGroup(id, {
    companyId, active, orderEnabled, stockEnabled = false, reportEnabled = false, alertsEnabled = false, alertsTime,
    shippingSummaryEnabled, shippingSummaryTime, stockAlertsEnabled, stockAlertsTime, name, revision,
  }, actor) {
    return this.transaction(() => {
      const current = this.group(id);
      if (!current) throw Object.assign(new Error('ไม่พบกลุ่มนี้'), { status: 404 });
      if (current.revision !== revision) throw Object.assign(new Error('ข้อมูลเปลี่ยนแล้ว กรุณาโหลดใหม่ก่อนบันทึก'), { status: 409 });
      if (active && (!companyId || !current.bot_present)) throw Object.assign(new Error('ต้องเลือกบริษัทและเชิญ Bot เข้ากลุ่มก่อนเปิดใช้งาน'), { status: 400 });
      const canSendReports = active && reportEnabled;
      if ((alertsEnabled || shippingSummaryEnabled) && !canSendReports) throw Object.assign(new Error('ต้องเปิดใช้งานกลุ่มและสิทธิ์รายงานก่อนเปิดแจ้งเตือน'), { status: 400 });
      if (stockAlertsEnabled && (!active || !stockEnabled)) throw Object.assign(new Error('ต้องเปิดใช้งานกลุ่มและสิทธิ์สต๊อกก่อนเปิดแจ้ง Reorder'), { status: 400 });
      if ([alertsTime, shippingSummaryTime, stockAlertsTime].some(time => time !== undefined && !isNotificationTime(time))) {
        throw Object.assign(new Error('กรุณาเลือกเวลาแจ้งเตือนระหว่าง 00:00 ถึง 23:59'), { status: 400 });
      }
      if (companyId && !this.db.prepare('SELECT id FROM companies WHERE id=?').get(companyId)) throw Object.assign(new Error('กรุณาเลือกบริษัทจากรายการ ShipX'), { status: 400 });
      try {
        this.db.prepare(`UPDATE groups SET company_id=?, active=?, order_enabled=?, stock_enabled=?, report_enabled=?,
          alerts_enabled=?, alerts_time=?, shipping_summary_enabled=?, shipping_summary_time=?, name=?, revision=revision+1 WHERE id=?`)
          .run(companyId, +active, +orderEnabled, +stockEnabled, +reportEnabled, +alertsEnabled, alertsTime ?? current.alerts_time,
            canSendReports ? +(shippingSummaryEnabled ?? current.shipping_summary_enabled) : 0,
            shippingSummaryTime ?? current.shipping_summary_time, name, id);
        this.db.prepare('UPDATE groups SET stock_alerts_enabled=?, stock_alerts_time=? WHERE id=?')
          .run(active && stockEnabled ? +(stockAlertsEnabled ?? current.stock_alerts_enabled) : 0, stockAlertsTime ?? current.stock_alerts_time, id);
      } catch (e) {
        if (e.message.includes('UNIQUE')) throw Object.assign(new Error('บริษัทนี้มีกลุ่มที่เปิดใช้งานอยู่แล้ว กรุณาปิดกลุ่มเดิมก่อน'), { status: 409 });
        throw e;
      }
      if (companyId !== current.company_id || !canSendReports) {
        this.db.prepare('DELETE FROM shipping_reports WHERE group_id=?').run(id);
      } else {
        if (shippingSummaryEnabled === false) this.db.prepare(`DELETE FROM shipping_reports WHERE group_id=? AND
          (json_extract(orders,'$.kind') IS NULL OR (json_extract(orders,'$.kind')='shipped' AND json_extract(orders,'$.source')!='reply'))`).run(id);
        if (!alertsEnabled) this.db.prepare(`DELETE FROM shipping_reports WHERE group_id=? AND json_extract(orders,'$.kind')='issues' AND json_extract(orders,'$.source')='notification'`).run(id);
      }
      if (companyId !== current.company_id || !active) this.db.prepare('DELETE FROM user_profiles WHERE group_id=?').run(id);
      if (companyId !== current.company_id || !active || !stockEnabled) this.db.prepare('DELETE FROM stock_reports WHERE group_id=?').run(id);
      this.audit({ actor, groupId: id, companyId, action: 'mapping.update', outcome: active && (orderEnabled || stockEnabled || reportEnabled) ? 'enabled' : 'disabled' });
      return this.group(id);
    });
  }
  audit({ actor = null, groupId = null, companyId = null, action, outcome, reference = null, endpoint = null, detail = null, question = null }) {
    this.db.prepare('INSERT INTO audit(at,actor,group_id,company_id,action,outcome,reference,endpoint,detail,question) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(Date.now(), actor, groupId, companyId, action, outcome, reference, endpoint, detail, question);
  }
  rememberName(group, userId, name) {
    this.db.prepare(`INSERT INTO user_profiles(group_id,company_id,user_id,name,updated_at) VALUES(?,?,?,?,?)
      ON CONFLICT(group_id,company_id,user_id) DO UPDATE SET name=excluded.name,updated_at=excluded.updated_at`)
      .run(group.id, group.company_id, userId, name, Date.now());
  }
  rememberedName(group, userId) {
    return this.db.prepare('SELECT name FROM user_profiles WHERE group_id=? AND company_id=? AND user_id=? AND updated_at>?')
      .get(group.id, group.company_id, userId, Date.now() - 90 * 86400000)?.name;
  }
  forgetName(group, userId) {
    this.db.prepare('DELETE FROM user_profiles WHERE group_id=? AND company_id=? AND user_id=?').run(group.id, group.company_id, userId);
  }
  audits() { return this.db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 100').all(); }
  exportAudits(now = Date.now()) {
    return this.db.prepare(`SELECT a.*, c.name AS company_name FROM audit a
      LEFT JOIN companies c ON c.id = a.company_id WHERE a.at >= ? ORDER BY a.id DESC`).iterate(now - 90 * 86400000);
  }
  stats() {
    return {
      groups: this.db.prepare('SELECT COUNT(*) AS n FROM groups').get().n,
      active: this.db.prepare('SELECT COUNT(*) AS n FROM groups WHERE active=1 AND (order_enabled=1 OR stock_enabled=1 OR report_enabled=1) AND bot_present=1').get().n,
      pending: this.db.prepare('SELECT COUNT(*) AS n FROM groups WHERE company_id IS NULL AND id NOT IN (SELECT group_id FROM admin_alert_settings WHERE enabled=1 AND group_id IS NOT NULL)').get().n,
      queries: this.db.prepare("SELECT COUNT(*) AS n FROM audit WHERE action IN ('order.lookup','order.timeline','stock.lookup','report.overview','report.sales','report.shipping','report.shipping_issues','report.daily_shipped') AND at>?").get(Date.now() - 86400000).n,
      queue: this.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state IN ('pending','processing')").get().n,
    };
  }
  enqueue(events) {
    const insert = this.db.prepare('INSERT OR IGNORE INTO jobs(id,payload,created_at) VALUES(?,?,?)');
    this.transaction(() => { for (const event of events) insert.run(event.webhookEventId, JSON.stringify(event), Date.now()); });
  }
  nextJob() {
    return this.transaction(() => {
      const job = this.db.prepare("SELECT * FROM jobs WHERE state='pending' ORDER BY created_at,rowid LIMIT 1").get();
      if (job) this.db.prepare("UPDATE jobs SET state='processing', attempts=attempts+1 WHERE id=?").run(job.id);
      return job;
    });
  }
  finishJob(id, failed = false) { this.db.prepare('UPDATE jobs SET state=?,payload=NULL WHERE id=?').run(failed ? 'failed' : 'done', id); }
  saveShippingReport(group, day, time, orders, now) {
    const token = randomBytes(32).toString('hex');
    this.db.prepare('INSERT INTO shipping_reports(token_hash,group_id,company_id,day,time,orders,expires_at) VALUES(?,?,?,?,?,?,?)')
      .run(reportTokenHash(token), group.id, group.company_id, day, time, JSON.stringify(orders), now + 86400000);
    return token;
  }
  shippingReport(token, now = Date.now()) {
    const row = this.db.prepare(`SELECT r.day, r.time, r.orders, r.group_id AS groupId, r.company_id AS companyId, g.shipping_summary_enabled AS summaryEnabled, g.alerts_enabled AS alertsEnabled, COALESCE(c.name, g.name) AS companyName
      FROM shipping_reports r JOIN groups g ON g.id = r.group_id AND g.company_id = r.company_id
      LEFT JOIN companies c ON c.id = r.company_id
      WHERE r.token_hash = ? AND r.expires_at > ? AND g.active = 1 AND g.bot_present = 1
        AND g.report_enabled = 1`).get(reportTokenHash(token), now);
    if (!row) return null;
    const orders = JSON.parse(row.orders);
    if (orders.kind === 'issues') {
      if (orders.source !== 'reply' && !(orders.source === 'notification' && row.alertsEnabled)) return null;
    } else if (!row.summaryEnabled && !(['shipped', 'shipped_scan'].includes(orders.kind) && orders.source === 'reply')) return null;
    return { day: row.day, time: row.time, companyName: row.companyName, groupId: row.groupId, companyId: row.companyId, orders };
  }
  saveStockReport(group, report, now = Date.now()) {
    const token = randomBytes(32).toString('hex');
    this.db.prepare('INSERT INTO stock_reports(token_hash,group_id,company_id,report,expires_at) VALUES(?,?,?,?,?)')
      .run(reportTokenHash(token), group.id, group.company_id, JSON.stringify({ at: now, items: report.items }), now + 86400000);
    return token;
  }
  stockReport(token, now = Date.now()) {
    const row = this.db.prepare(`SELECT r.report, COALESCE(c.name,g.name) AS companyName
      FROM stock_reports r JOIN groups g ON g.id=r.group_id AND g.company_id=r.company_id
      LEFT JOIN companies c ON c.id=r.company_id
      WHERE r.token_hash=? AND r.expires_at>? AND g.active=1 AND g.bot_present=1 AND g.stock_enabled=1`)
      .get(reportTokenHash(token), now);
    return row && { companyName: row.companyName, ...JSON.parse(row.report) };
  }
  cleanup() {
    const now = Date.now();
    this.db.prepare('DELETE FROM sessions WHERE expires_at<?').run(now);
    this.db.prepare("DELETE FROM jobs WHERE created_at<? AND state IN ('done','failed')").run(now - 7 * 86400000);
    this.db.prepare('DELETE FROM audit WHERE at<?').run(now - 90 * 86400000);
    this.db.prepare('DELETE FROM user_profiles WHERE updated_at<?').run(now - 90 * 86400000);
    this.db.prepare('DELETE FROM shipping_reports WHERE expires_at<=?').run(now);
    this.db.prepare('DELETE FROM shipping_scans WHERE expires_at<=?').run(now);
    this.db.prepare('DELETE FROM stock_reports WHERE expires_at<=?').run(now);
    this.db.prepare('DELETE FROM bot_actions WHERE expires_at<=?').run(now);
    this.db.prepare("DELETE FROM admin_alert_jobs WHERE state!='pending' AND created_at<?").run(now - 90 * 86400000);
    this.db.prepare("DELETE FROM support_cases WHERE status='resolved' AND updated_at<?").run(now - 90 * 86400000);
    const localDay = new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Bangkok' });
    const retentionDay = new Date(now - 8 * 86400000).toISOString().slice(0,10);
    for (const table of notificationTables) {
      const expiryDay = localDay.format(table === 'shipping_summary_notifications' ? now - 15 * 60000 : now);
      if (table === 'shipping_summary_notifications') this.db.prepare(`UPDATE ${table} SET payload=NULL,state='expired' WHERE state='pending' AND day < ?
        AND NOT EXISTS(SELECT 1 FROM shipping_scans s WHERE s.group_id=${table}.group_id AND s.company_id=${table}.company_id
          AND s.day=${table}.day AND s.source='notification' AND s.state IN ('listing','details','ready') AND s.expires_at>?)`).run(expiryDay, now);
      else this.db.prepare(`UPDATE ${table} SET payload=NULL,state='expired' WHERE state='pending' AND day < ?`).run(expiryDay);
      this.db.prepare(`DELETE FROM ${table} WHERE day < ?`).run(retentionDay);
    }
  }
  seedDemo() {
    this.saveCompanies([{ id: 101, name: 'ABC Logistics' }, { id: 202, name: 'บริษัท สยามรีเทล จำกัด' }]);
    const first = 'C' + '1'.repeat(32), second = 'C' + '2'.repeat(32);
    if (!this.group(first)) {
      this.discover(first, Date.now());
      this.mapGroup(first, { companyId: 101, active: true, orderEnabled: true, stockEnabled: true, reportEnabled: true, name: 'ABC • Order Support', revision: 0 }, 'demo');
      this.discover(second, Date.now() - 3600000);
      this.rename(second, 'Siam Retail • Operations');
    }
  }
}
module.exports = { Store };
