const { randomUUID } = require('node:crypto');
const { serviceError, failureReason } = require('./service-error');
const { reportDates, SHIPPING_HISTORY_ENDPOINT } = require('./shipx');
const { dailyShippedReply, pendingShippingReply, handoffReply, addCompanyHeader } = require('./replies');
const { isWarehouseWorkday } = require('./notification-time');
const { LINE_PUSH_ENDPOINT } = require('./line');
const { caseNumber } = require('./support');
const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const transient = error => ['timeout', 'connection_error'].includes(error.reason) || ['TimeoutError', 'AbortError'].includes(error.name) || error.statusCode === 429 || error.statusCode >= 500;

class ShippingScanQueue {
  constructor({ store, shipx, line, config, clock = () => new Date() }) {
    Object.assign(this, { store, shipx, line, config, clock });
    this.stopSignal = new AbortController(); this.running = false; this.stopping = false;
  }
  allowed(job) {
    const group = this.store.group(job.group_id);
    return group?.active && group.bot_present && group.report_enabled && group.company_id === job.company_id &&
      group.revision === job.revision && job.expires_at > this.clock().getTime() && (job.source === 'reply' || group.shipping_summary_enabled);
  }
  request(group, cutoff, source = 'reply', notify = false, actor = null, question = null) {
    const [day] = reportDates(1, cutoff), now = this.clock().getTime(), iso = cutoff.toISOString();
    let job = this.store.db.prepare(`SELECT * FROM shipping_scans WHERE mode='platform_history_in_transit' AND group_id=? AND company_id=? AND revision=? AND day=? AND source=?
      AND expires_at>? AND (state IN ('listing','details') OR (state IN ('ready','failed') AND (state='ready' OR source='notification') AND substr(cutoff,1,16)=?)) ORDER BY id DESC LIMIT 1`)
      .get(group.id, group.company_id, group.revision, day, source, now, iso.slice(0, 16));
    if (!job) {
      const result = this.store.db.prepare(`INSERT INTO shipping_scans(group_id,company_id,revision,day,cutoff,source,notify,retry_key,actor,question,created_at,expires_at,mode)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'platform_history_in_transit')`).run(group.id, group.company_id, group.revision, day, iso, source, Number(notify), randomUUID(), actor,
          question ? String(question).slice(0, 450).toWellFormed() : null, now, now + 86400000);
      job = this.get(Number(result.lastInsertRowid));
      this.audit(job, 'processing');
    } else if (notify && !job.notify && job.state !== 'ready') {
      this.store.db.prepare('UPDATE shipping_scans SET notify=1,actor=?,question=? WHERE id=?').run(actor, question ? String(question).slice(0, 450).toWellFormed() : job.question, job.id); job.notify = 1;
    }
    if (!this.allowed(job)) throw serviceError('ShipX', SHIPPING_HISTORY_ENDPOINT, 'shipping_scan_access_changed');
    return job;
  }
  get(id) { return this.store.db.prepare('SELECT * FROM shipping_scans WHERE id=?').get(id); }
  audit(job, outcome, detail, endpoint = SHIPPING_HISTORY_ENDPOINT, action = 'report.daily_shipped') {
    this.store.audit({ groupId: job.group_id, companyId: job.company_id, actor: job.actor || 'System', action,
      outcome, reference: `SCAN-${job.id}`, endpoint, detail, question: job.question });
  }
  link(job) {
    const url = new URL('/shipping-orders', this.config.origin);
    url.hash = this.store.saveShippingReport(this.store.group(job.group_id), job.day, time.format(new Date(job.cutoff)),
      { kind: 'shipped_scan', source: job.source, scanId: job.id, revision: job.revision }, this.clock().getTime());
    return url.href;
  }
  view(job) {
    if (!job || !this.allowed(job) || job.state === 'cancelled') return null;
    const items = this.store.db.prepare('SELECT result FROM shipping_scan_orders WHERE scan_id=? AND result IS NOT NULL ORDER BY order_id').all(job.id).map(row => JSON.parse(row.result));
    const checked = this.store.db.prepare("SELECT COUNT(*) AS n FROM shipping_scan_orders WHERE scan_id=? AND state='done'").get(job.id).n;
    const report = { date: job.day, basis: job.mode === 'platform_history_in_transit' ? 'platform_history_in_transit' : ['platform_history','platform_history_search'].includes(job.mode) ? 'platform_history' : job.mode === 'history_latest' ? 'history_latest_transition' : 'status_transition', shopee: 0, lazada: 0, tiktok: 0, lineShopping: 0, express: 0, b2b: 0,
      b2bExpress: 0, other: 0, unknownType: 0, total: items.length, orders: items };
    for (const item of items) report[item.channel]++;
    report.b2b += report.b2bExpress;
    return { job, report, checked, ready: job.state === 'ready', failed: job.state === 'failed' };
  }
  pending() {
    return pendingShippingReply();
  }
  scheduled(group, cutoff) {
    const job = this.request(group, cutoff, 'notification');
    if (job.state === 'failed') throw Object.assign(serviceError('ShipX', job.error_endpoint || SHIPPING_HISTORY_ENDPOINT, job.error || 'shipping_scan_failed'), { retryable: false });
    if (job.state !== 'ready') throw Object.assign(new Error('Shipping report is processing'), { code: 'shipping_scan_pending' });
    return this.view(job).report;
  }
  async step(job, budgetSignal) {
    const signal = AbortSignal.any([this.stopSignal.signal, AbortSignal.timeout(30000), ...(budgetSignal ? [budgetSignal] : [])]);
    if (job.state === 'listing') {
      const candidates = await this.shipx.shippingCandidates(job.company_id, new Date(job.cutoff), signal);
      if (!this.allowed(job) || this.stopping) return;
      this.store.transaction(() => {
        const insert = this.store.db.prepare('INSERT INTO shipping_scan_orders(scan_id,order_id,metadata) VALUES(?,?,?)');
        for (const order of candidates) {
          insert.run(job.id, order.orderId, JSON.stringify(order));
        }
        this.store.db.prepare("UPDATE shipping_scans SET total=?,listed=?,state='details',attempts=0,error=NULL,error_endpoint=NULL,next_attempt=? WHERE id=?")
          .run(candidates.length, candidates.length, this.clock().getTime() + 200, job.id);
      });
    } else {
      const candidates = this.store.db.prepare("SELECT * FROM shipping_scan_orders WHERE scan_id=? AND state='pending' ORDER BY order_id DESC LIMIT 8").all(job.id);
      const results = await Promise.allSettled(candidates.map(async row => {
        const orderSignal = AbortSignal.any([this.stopSignal.signal, AbortSignal.timeout(15000), ...(budgetSignal ? [budgetSignal] : [])]);
        let result, exclusion;
        try { result = await this.shipx.shippingCandidateResult(job.company_id, JSON.parse(row.metadata), orderSignal); }
        catch (error) {
          if (error.reason !== 'shipping_order_outside_company') throw error;
          exclusion = error;
        }
        if (!this.allowed(job) || this.stopping) return;
        this.store.transaction(() => {
          this.store.db.prepare("UPDATE shipping_scan_orders SET state='done',result=? WHERE scan_id=? AND order_id=?")
            .run(result ? JSON.stringify(result) : null, job.id, row.order_id);
          if (exclusion) this.audit(job, 'excluded_company', `orderId=${row.order_id}; company_mismatch; excluded from report`, exclusion.endpoint);
        });
      }));
      const failure = results.find(item => item.status === 'rejected'); if (failure) throw failure.reason;
      if (!this.allowed(job) || this.stopping) return;
      const pending = this.store.db.prepare("SELECT COUNT(*) AS n FROM shipping_scan_orders WHERE scan_id=? AND state='pending'").get(job.id).n;
      const state = pending ? 'details' : 'ready';
      this.store.db.prepare('UPDATE shipping_scans SET state=?,attempts=0,error=NULL,error_endpoint=NULL,next_attempt=? WHERE id=?')
        .run(state, this.clock().getTime() + 200, job.id);
      if (state === 'ready') this.audit(job, 'success');
    }
  }
  recordError(job, error) {
    if (this.stopping) return;
    if (!this.allowed(job)) { this.store.db.prepare("UPDATE shipping_scans SET state='cancelled' WHERE id=?").run(job.id); return; }
    const retry = transient(error) && job.attempts < 2;
    this.store.db.prepare('UPDATE shipping_scans SET state=?,attempts=attempts+1,error=?,error_endpoint=?,next_attempt=? WHERE id=?')
      .run(retry ? job.state : 'failed', failureReason(error), error.endpoint || null, this.clock().getTime() + 5000 * 2 ** job.attempts, job.id);
    this.audit(job, retry ? 'retry_pending' : 'upstream_error', failureReason(error), error.endpoint);
  }
  async runFast(job, budgetMs = 8000) {
    if (this.running || this.stopping || budgetMs <= 0 || (job.error && job.next_attempt > this.clock().getTime())) return this.get(job.id);
    this.running = true;
    const budget = AbortSignal.timeout(budgetMs), started = Date.now();
    this.current = (async () => {
      try {
        let current = this.get(job.id);
        while (!this.stopping && this.allowed(current) && ['listing','details'].includes(current.state) && Date.now() - started < budgetMs) {
          await this.step(current, budget);
          current = this.get(job.id);
        }
      } catch (error) { if (!budget.aborted) this.recordError(this.get(job.id), error); }
      finally { this.running = false; }
      return this.get(job.id);
    })();
    return this.current;
  }
  useInline(job) {
    this.store.db.prepare("UPDATE shipping_scans SET notify=0,notify_state='cancelled' WHERE id=? AND source='reply'").run(job.id);
  }
  async flush() {
    const job = this.store.db.prepare(`SELECT * FROM shipping_scans WHERE mode='platform_history_in_transit' AND state IN ('ready','failed') AND notify=1 AND notify_state='pending'
      AND notify_next<=? ORDER BY id LIMIT 1`).get(this.clock().getTime());
    if (!job) return;
    if (!this.allowed(job)) { this.store.db.prepare("UPDATE shipping_scans SET notify_state='cancelled' WHERE id=?").run(job.id); return; }
    const group = this.store.group(job.group_id);
    let payload = job.payload && JSON.parse(job.payload);
    if (!payload) {
      let reply;
      if (job.state === 'ready') reply = dailyShippedReply(this.view(job).report, group.company_name, time.format(new Date(job.cutoff)), this.config.origin, this.link(job));
      else {
        const item = this.store.support.create({ requestId: `shipping-scan:${job.id}`, group, actor: job.actor, question: job.question || `รายงานจัดส่ง ${job.day}`, reason: 'upstream_error', endpoint: job.error_endpoint || SHIPPING_HISTORY_ENDPOINT, detail: job.error });
        reply = handoffReply(item.id, group.company_name, 'upstream_error');
      }
      payload = addCompanyHeader(reply, group.company_name, this.config.origin).message;
      this.store.db.prepare('UPDATE shipping_scans SET payload=? WHERE id=?').run(JSON.stringify(payload), job.id);
    }
    try {
      await this.line.push(job.group_id, payload, job.retry_key);
      if (this.stopping) return;
      this.store.db.prepare("UPDATE shipping_scans SET notify_state='sent' WHERE id=?").run(job.id);
      this.audit(job, 'sent', undefined, LINE_PUSH_ENDPOINT);
    } catch (error) {
      if (this.stopping) return;
      const exhausted = job.notify_attempts >= 2;
      const terminal = exhausted || error.retryable === false;
      const now = this.clock().getTime(), detail = failureReason(error);
      this.store.transaction(() => {
        this.store.db.prepare('UPDATE shipping_scans SET notify_attempts=notify_attempts+1,notify_state=?,notify_next=? WHERE id=?')
          .run(terminal ? 'failed' : 'pending', terminal ? 0 : now + 60000 * 2 ** job.notify_attempts, job.id);
        this.audit(job, terminal ? 'send_failed' : 'retry_pending', detail, LINE_PUSH_ENDPOINT);
        if (exhausted && job.source === 'reply' && job.state === 'ready' && this.allowed(job)) {
          this.openDeliveryCase(job, group, detail, error.statusCode === 429, now);
        }
      });
    }
  }
  openDeliveryCase(job, group, detail, limited, now) {
    const question = job.question || `รายงานจัดส่ง ${job.day}`;
    const reference = `SCAN-${job.id}`;
    const item = this.store.support.create({ requestId: `shipping-scan:${job.id}`, group, actor: job.actor,
      question, reason: 'line_report_delivery_failed', detail: `${reference} · ${detail}` }, now);
    this.store.audit({ action: 'support.open', outcome: 'open', groupId: job.group_id, companyId: job.company_id,
      actor: job.actor || 'System', question, reference: caseNumber(item.id), detail: reference, endpoint: LINE_PUSH_ENDPOINT });
    const text = limited ?
      'ขออภัยที่ทำให้รอนานค่ะ หนูติดลิมิตจาก Line เดี๋ยวแจ้งแอดมินช่วยดูต่อให้ค่ะ' :
      'ขออภัยที่ทำให้รอนานค่ะ หนูส่งรายงานไม่สำเร็จ เดี๋ยวแจ้งแอดมินช่วยดูต่อให้ค่ะ';
    this.store.db.prepare('INSERT OR IGNORE INTO shipping_delivery_notices(scan_id,case_id,text,retry_key,next_attempt) VALUES(?,?,?,?,?)')
      .run(job.id, item.id, text, randomUUID(), now + 60000);
  }
  async flushDeliveryNotice() {
    const { db } = this.store;
    const notice = db.prepare(`SELECT n.*, c.status AS case_status FROM shipping_delivery_notices n
      JOIN support_cases c ON c.id=n.case_id WHERE n.next_attempt<=? ORDER BY n.next_attempt,n.scan_id LIMIT 1`).get(this.clock().getTime());
    if (!notice) return;
    const job = this.get(notice.scan_id);
    const remove = () => db.prepare('DELETE FROM shipping_delivery_notices WHERE scan_id=?').run(notice.scan_id);
    if (!job || !this.allowed(job) || notice.case_status === 'resolved') { remove(); return; }
    const audit = (outcome, detail) => this.audit(job, outcome, detail, LINE_PUSH_ENDPOINT, 'report.delivery_notice');
    const finish = (outcome, detail) => this.store.transaction(() => {
      remove();
      audit(outcome, detail);
    });
    try {
      await this.line.push(job.group_id, { type: 'text', text: notice.text }, notice.retry_key);
    } catch (error) {
      if (this.stopping) return;
      if (error.retryable === false) {
        finish('send_failed', failureReason(error));
        return;
      }
      const delay = Math.min(3600000, 60000 * 2 ** Math.min(6, notice.attempts));
      db.prepare('UPDATE shipping_delivery_notices SET attempts=attempts+1,next_attempt=? WHERE scan_id=?')
        .run(this.clock().getTime() + delay, notice.scan_id);
      audit('retry_pending', failureReason(error));
      return;
    }
    finish('sent');
  }
  async tick() {
    if (this.running || this.stopping) return;
    this.running = true;
    try {
      const job = this.store.db.prepare("SELECT * FROM shipping_scans WHERE mode='platform_history_in_transit' AND state IN ('listing','details') AND next_attempt<=? ORDER BY next_attempt,id LIMIT 1").get(this.clock().getTime());
      if (job) {
        if (!this.allowed(job) || (job.source === 'notification' && !isWarehouseWorkday(job.day))) {
          this.store.db.prepare("UPDATE shipping_scans SET state='cancelled' WHERE id=?").run(job.id);
        }
        else try { await this.step(job); } catch (error) { this.recordError(this.get(job.id), error); }
      }
      if (!this.stopping) await this.flush();
      if (!this.stopping) await this.flushDeliveryNotice();
    } finally { this.running = false; }
  }
  start() {
    this.timer = setInterval(() => { if (!this.running && !this.stopping) this.current = this.tick().catch(() => console.error('Shipping scan worker failed.')); }, 250);
    this.timer.unref();
  }
  async stop() { this.stopping = true; clearInterval(this.timer); this.stopSignal.abort(); await this.current; }
}
module.exports = { ShippingScanQueue };
