const { randomUUID } = require('node:crypto');
const { serviceError, failureReason } = require('./service-error');
const { reportDates, SHIPPING_ENDPOINT, SHIPPING_REPORT_MODE } = require('./shipx');
const { dailyShippedReply, pendingShippingReply, handoffReply, addCompanyHeader } = require('./replies');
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
    let job = this.store.db.prepare(`SELECT * FROM shipping_scans WHERE mode=? AND group_id=? AND company_id=? AND revision=? AND day=? AND source=?
      AND expires_at>? AND (state IN ('listing','details') OR (state IN ('ready','failed') AND (state='ready' OR source='notification') AND substr(cutoff,1,16)=?)) ORDER BY id DESC LIMIT 1`)
      .get(SHIPPING_REPORT_MODE, group.id, group.company_id, group.revision, day, source, now, iso.slice(0, 16));
    if (!job) {
      const result = this.store.db.prepare(`INSERT INTO shipping_scans(group_id,company_id,revision,day,cutoff,source,notify,retry_key,actor,question,created_at,expires_at,mode)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(group.id, group.company_id, group.revision, day, iso, source, Number(notify), randomUUID(), actor,
          question ? String(question).slice(0, 450).toWellFormed() : null, now, now + 86400000, SHIPPING_REPORT_MODE);
      job = this.get(Number(result.lastInsertRowid));
      this.audit(job, 'processing');
    } else if (notify && !job.notify && job.state !== 'ready') {
      this.store.db.prepare('UPDATE shipping_scans SET notify=1,actor=?,question=? WHERE id=?').run(actor, question ? String(question).slice(0, 450).toWellFormed() : job.question, job.id); job.notify = 1;
    }
    if (!this.allowed(job)) throw serviceError('ShipX', SHIPPING_ENDPOINT, 'shipping_scan_access_changed');
    return job;
  }
  get(id) { return this.store.db.prepare('SELECT * FROM shipping_scans WHERE id=?').get(id); }
  audit(job, outcome, detail, endpoint = SHIPPING_ENDPOINT) {
    this.store.audit({ groupId: job.group_id, companyId: job.company_id, actor: job.actor || 'System', action: 'report.daily_shipped',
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
    if (job.state === 'failed') throw Object.assign(serviceError('ShipX', job.error_endpoint || SHIPPING_ENDPOINT, job.error || 'shipping_scan_failed'), { retryable: false });
    if (job.state !== 'ready') throw Object.assign(new Error('Shipping report is processing'), { code: 'shipping_scan_pending' });
    return this.view(job).report;
  }
  peers(job, state) {
    return this.store.db.prepare(`SELECT * FROM shipping_scans
      WHERE mode=? AND group_id=? AND company_id=? AND revision=? AND id<>?
        AND state=? AND next_attempt<=? ORDER BY id LIMIT 6`)
      .all(job.mode, job.group_id, job.company_id, job.revision, job.id, state, this.clock().getTime())
      .filter(peer => this.allowed(peer));
  }

  async listPage(job, signal) {
    const peers = this.peers(job, 'listing').filter(peer =>
      peer.page === job.page && peer.last_order_id === job.last_order_id &&
      peer.listed === job.listed && peer.total === job.total);
    const page = await this.shipx.shippingOrderPage(job.company_id, {
      page: job.page, listed: job.listed, total: job.total, lastOrderId: job.last_order_id,
    }, signal);
    if (this.stopping) return;
    this.store.transaction(() => {
      const insert = this.store.db.prepare('INSERT INTO shipping_scan_orders(scan_id,order_id,metadata) VALUES(?,?,?)');
      const advance = this.store.db.prepare(`UPDATE shipping_scans
        SET page=?,total=?,listed=?,last_order_id=?,state=?,attempts=0,error=NULL,error_endpoint=NULL,next_attempt=? WHERE id=?`);
      for (const target of [job, ...peers]) {
        if (!this.allowed(target)) continue;
        for (const order of page.orders) insert.run(target.id, order.orderId, JSON.stringify(order));
        advance.run(page.page, page.total, page.listed, page.lastOrderId, page.hasMore ? 'listing' : 'details', this.clock().getTime(), target.id);
        if (page.excluded) this.audit(target, 'excluded_company', `company_mismatch; excluded=${page.excluded}; page=${job.page}`);
      }
    });
  }

  async checkHistories(job, signal) {
    const pending = this.store.db.prepare("SELECT * FROM shipping_scan_orders WHERE scan_id=? AND state='pending' ORDER BY order_id DESC LIMIT 8").all(job.id);
    const work = new Map(pending.map(row => [row.order_id, [{ job, order: JSON.parse(row.metadata) }]]));
    if (pending.length && typeof this.shipx.shippingOrderTransitions === 'function') {
      const ids = [...work.keys()];
      const matching = this.store.db.prepare(`SELECT order_id,metadata FROM shipping_scan_orders
        WHERE scan_id=? AND state='pending' AND order_id IN (${ids.map(() => '?').join(',')})`);
      const metadata = new Map(pending.map(row => [row.order_id, row.metadata]));
      for (const peer of this.peers(job, 'details')) {
        for (const row of matching.all(peer.id, ...ids)) {
          if (row.metadata !== metadata.get(row.order_id)) continue;
          work.get(row.order_id).push({ job: peer, order: JSON.parse(row.metadata) });
        }
      }
    }
    const progressed = new Map();
    const write = this.store.db.prepare("UPDATE shipping_scan_orders SET state='done',result=? WHERE scan_id=? AND order_id=?");
    const results = await Promise.allSettled([...work].map(async ([orderId, targets]) => {
      const orderSignal = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
      if (targets.some(({ order }) => order.orderId !== orderId)) throw serviceError('ShipX', SHIPPING_ENDPOINT, 'order_identity_not_verified');
      const windows = targets.map(({ job, order }) => ({ order, day: job.day, cutoff: new Date(job.cutoff) }));
      const outcomes = targets.length === 1 ?
        [await this.shipx.shippingOrderTransition(job.company_id, windows[0].order, job.day, windows[0].cutoff, orderSignal)] :
        await this.shipx.shippingOrderTransitions(job.company_id, orderId, windows, orderSignal);
      for (const [index, target] of targets.entries()) {
        if (!this.allowed(target.job) || this.stopping) continue;
        write.run(outcomes[index] ? JSON.stringify(outcomes[index]) : null, target.job.id, orderId);
        progressed.set(target.job.id, target.job);
      }
    }));
    const failure = results.find(item => item.status === 'rejected');
    if (!failure) progressed.set(job.id, job);
    const hasPending = this.store.db.prepare("SELECT 1 FROM shipping_scan_orders WHERE scan_id=? AND state='pending' LIMIT 1");
    const advance = this.store.db.prepare('UPDATE shipping_scans SET state=?,attempts=0,error=NULL,error_endpoint=NULL,next_attempt=? WHERE id=?');
    for (const target of progressed.values()) {
      if (this.stopping || !this.allowed(target) || (target.id === job.id && failure)) continue;
      const state = hasPending.get(target.id) ? 'details' : 'ready';
      advance.run(state, this.clock().getTime(), target.id);
      if (state === 'ready') this.audit(target, 'success');
    }
    if (failure) throw failure.reason;
  }

  async step(job, budgetSignal) {
    const signal = AbortSignal.any([this.stopSignal.signal, AbortSignal.timeout(30000), ...(budgetSignal ? [budgetSignal] : [])]);
    if (job.state === 'listing') return this.listPage(job, signal);
    return this.checkHistories(job, signal);
  }
  recordError(job, error) {
    if (this.stopping) return;
    if (!this.allowed(job)) { this.store.db.prepare("UPDATE shipping_scans SET state='cancelled' WHERE id=?").run(job.id); return; }
    const retry = transient(error) && job.attempts < 2;
    this.store.db.prepare('UPDATE shipping_scans SET state=?,attempts=attempts+1,error=?,error_endpoint=?,next_attempt=? WHERE id=?')
      .run(retry ? job.state : 'failed', failureReason(error), error.endpoint || null, this.clock().getTime() + 5000 * 2 ** job.attempts, job.id);
    this.audit(job, retry ? 'retry_pending' : 'upstream_error', failureReason(error), error.endpoint);
  }
  async runFast(job, budgetMs = 2000) {
    if (this.running || this.stopping || budgetMs <= 0 || (job.error && job.next_attempt > this.clock().getTime())) return this.get(job.id);
    this.running = true;
    const budget = AbortSignal.timeout(budgetMs), started = Date.now();
    this.current = (async () => {
      try {
        let current = this.get(job.id);
        while (!this.stopping && this.allowed(current) && ['listing','details'].includes(current.state) && Date.now() - started < budgetMs) {
          await this.step(current, budget);
          current = this.get(job.id);
          if (current.state === 'listing') break;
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
    const job = this.store.db.prepare(`SELECT * FROM shipping_scans WHERE mode=? AND state IN ('ready','failed') AND notify=1 AND notify_state='pending'
      AND notify_next<=? ORDER BY id LIMIT 1`).get(SHIPPING_REPORT_MODE, this.clock().getTime());
    if (!job) return;
    if (!this.allowed(job)) { this.store.db.prepare("UPDATE shipping_scans SET notify_state='cancelled' WHERE id=?").run(job.id); return; }
    const group = this.store.group(job.group_id);
    let payload = job.payload && JSON.parse(job.payload);
    if (!payload) {
      let reply;
      if (job.state === 'ready') reply = dailyShippedReply(this.view(job).report, group.company_name, time.format(new Date(job.cutoff)), this.config.origin, this.link(job));
      else {
        const item = this.store.support.create({ requestId: `shipping-scan:${job.id}`, group, actor: job.actor, question: job.question || `รายงานจัดส่ง ${job.day}`, reason: 'upstream_error', endpoint: job.error_endpoint || SHIPPING_ENDPOINT, detail: job.error });
        reply = handoffReply(item.id, group.company_name, 'upstream_error');
      }
      payload = addCompanyHeader(reply, group.company_name).message;
      this.store.db.prepare('UPDATE shipping_scans SET payload=? WHERE id=?').run(JSON.stringify(payload), job.id);
    }
    try {
      await this.line.push(job.group_id, payload, job.retry_key);
      if (this.stopping) return;
      this.store.db.prepare("UPDATE shipping_scans SET notify_state='sent' WHERE id=?").run(job.id);
      this.audit(job, 'sent', undefined, '/v2/bot/message/push');
    } catch (error) {
      if (this.stopping) return;
      this.store.db.prepare('UPDATE shipping_scans SET notify_attempts=notify_attempts+1,notify_state=?,notify_next=? WHERE id=?')
        .run(job.notify_attempts >= 2 || error.retryable === false ? 'failed' : 'pending', this.clock().getTime() + 60000 * 2 ** job.notify_attempts, job.id);
      this.audit(job, 'retry_pending', failureReason(error), '/v2/bot/message/push');
    }
  }
  async tick() {
    if (this.running || this.stopping) return;
    this.running = true;
    try {
      const job = this.store.db.prepare("SELECT * FROM shipping_scans WHERE mode=? AND state IN ('listing','details') AND next_attempt<=? ORDER BY next_attempt,id LIMIT 1").get(SHIPPING_REPORT_MODE, this.clock().getTime());
      if (job) {
        if (!this.allowed(job)) this.store.db.prepare("UPDATE shipping_scans SET state='cancelled' WHERE id=?").run(job.id);
        else try { await this.step(job); } catch (error) { this.recordError(this.get(job.id), error); }
      }
      if (!this.stopping) await this.flush();
      return !!job;
    } finally { this.running = false; }
  }
  start() {
    const schedule = delay => {
      if (this.stopping) return;
      this.timer = setTimeout(() => {
        if (this.running) { schedule(250); return; }
        this.current = this.tick()
          .then(worked => schedule(worked ? 50 : 250))
          .catch(() => { console.error('Shipping scan worker failed.'); schedule(250); });
      }, delay);
      this.timer.unref();
    };
    schedule(250);
  }
  async stop() { this.stopping = true; clearTimeout(this.timer); this.stopSignal.abort(); await this.current; }
}
module.exports = { ShippingScanQueue };
