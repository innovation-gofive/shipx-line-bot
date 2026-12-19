const { randomUUID } = require('node:crypto');
const { shippingReply, addShippingIssuesLink, addCompanyHeader, dailyShippedReply, shippingFollowUpReply, stockOverviewReply } = require('./replies');
const { shippedReportLink, shippingIssuesLink } = require('./shipping-report');
const { stockReportLink } = require('./stock-page');
const { addChoices } = require('./menus');
const { reportDates, SHIPPING_ENDPOINT, SHIPPING_HISTORY_ENDPOINT } = require('./shipx');
const { createPresenter } = require('./ai-response');
const { failureReason } = require('./service-error');
const { LINE_PUSH_ENDPOINT } = require('./line');
const { NOTIFICATION_TIME_ZONE, isWarehouseWorkday } = require('./notification-time');
const { tokenSettings } = require('./shipx-token');
const time = new Intl.DateTimeFormat('en-GB', { timeZone: NOTIFICATION_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const pendingAlert = { table: 'notifications', action: 'notification.shipping', flag: 'alerts_enabled', time: 'alerts_time' };
const dailySummary = { table: 'shipping_summary_notifications', action: 'notification.shipping_summary', flag: 'shipping_summary_enabled', time: 'shipping_summary_time' };
const stockAlert = { table: 'stock_notifications', action: 'notification.stock_reorder', flag: 'stock_alerts_enabled', time: 'stock_alerts_time' };
const permitted = (group, kind) => !!(group?.active && group.bot_present && group.company_id && group[kind === stockAlert ? 'stock_enabled' : 'report_enabled'] && group[kind.flag]);

function minutesSinceMidnight(value) {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function notificationRun(now, scheduledTime, canCrossMidnight) {
  const elapsed = minutesSinceMidnight(time.format(now)) - minutesSinceMidnight(scheduledTime);
  const wrapped = elapsed < 0 && canCrossMidnight ? elapsed + 1440 : elapsed;
  if (wrapped < 0 || wrapped >= 15) return null;
  const [day] = reportDates(1, now, elapsed < 0 ? 1 : 0);
  if (!isWarehouseWorkday(day)) return null;
  return { day, cutoff: new Date(`${day}T${scheduledTime}:00+07:00`) };
}

function createNotifications({ config, store, shipx, line, shippingReports = null, tokens = null, clock = () => new Date(), present = createPresenter(config) }) {
  let running = false, stopping = false, timer, current;
  const stopSignal = new AbortController();
  const kinds = config.shippingDateIsDueDate ? [pendingAlert, dailySummary, stockAlert] : [dailySummary, stockAlert];

  async function run(group, kind, now, { day, cutoff }) {
    const { table, action } = kind;
    const isSummary = kind === dailySummary;
    const scheduledTime = group[kind.time];
    const record = () => store.db.prepare(`SELECT * FROM ${table} WHERE group_id=? AND day=?`).get(group.id, day);
    const finish = state => store.db.prepare(`UPDATE ${table} SET state=?,payload=NULL WHERE group_id=? AND day=?`).run(state, group.id, day);
    store.db.prepare(`INSERT OR IGNORE INTO ${table}(group_id,day,company_id,revision,retry_key) VALUES(?,?,?,?,?)`)
      .run(group.id, day, group.company_id, group.revision, randomUUID());
    let job = record();
    if (isSummary && job.company_id === group.company_id && job.revision !== group.revision && job.state === 'pending' && !job.payload) {
      store.db.prepare(`UPDATE ${table} SET revision=?,attempts=0,next_attempt=0 WHERE group_id=? AND day=?`)
        .run(group.revision, group.id, day);
      job = record();
    }
    if (job.state !== 'pending' || job.next_attempt > now.getTime()) return;
    const matches = () => {
      const latest = store.group(group.id);
      return permitted(latest, kind) && latest.company_id === job.company_id && latest.revision === job.revision;
    };
    const audit = (outcome, endpoint, detail) => store.audit({ groupId:group.id, companyId:job.company_id, action, outcome, endpoint, detail });
    const savePayload = payload => store.db.prepare(`UPDATE ${table} SET payload=? WHERE group_id=? AND day=?`)
      .run(JSON.stringify(payload), group.id, day);
    if (!matches()) { finish('cancelled'); return; }
    if (isSummary && shippingReports && now.getTime() - cutoff.getTime() >= 86400000) { finish('expired'); return; }
    let sending = false;
    try {
      store.db.prepare(`UPDATE ${table} SET attempts=attempts+1,next_attempt=? WHERE group_id=? AND day=?`)
        .run(now.getTime() + 60000 * (2 ** job.attempts), group.id, day);
      if (!job.payload) {
        if (kind === stockAlert) {
          const report = await shipx.stockOverview(job.company_id, stopSignal.signal);
          if (!matches()) { finish('cancelled'); return; }
          if (!report.reorderSkus) {
            const outcome = report.missingThresholdSkus ? 'configuration_required' : 'no_issues';
            finish(outcome); audit(outcome, '/api/v1/stock-analytics', report.missingThresholdSkus ? 'missing_reorder_point' : undefined); return;
          }
          const reply = stockOverviewReply(report, true, group.company_name || group.name, 0, stockReportLink(store, group, report, config.origin, clock().getTime()));
          savePayload(addCompanyHeader(addChoices(reply, store, group, ['stock'], true), group.company_name, config.origin).message);
        } else if (isSummary) {
          const prepared = shippingReports ? shippingReports.scheduled(group, cutoff) : null;
          const [shipped, due] = await Promise.allSettled([
            prepared || shipx.dailyShippedOrders(job.company_id, cutoff, stopSignal.signal),
            config.shippingDateIsDueDate ? shipx.shippingFollowUp(job.company_id, cutoff, stopSignal.signal) : null,
          ]);
          if (!matches()) { finish('cancelled'); return; }
          for (const [part, result, endpoint] of [['shipped', shipped, SHIPPING_HISTORY_ENDPOINT], ['due', due, SHIPPING_ENDPOINT]]) {
            if (result.status === 'rejected') audit('upstream_error', result.reason?.endpoint || endpoint, `${part}: ${failureReason(result.reason)}`);
          }
          const report = shipped.status === 'fulfilled' ? shipped.value : null;
          const followUp = due.status === 'fulfilled' ? due.value : null;
          const error = shipped.status === 'rejected' ? shipped.reason : due.status === 'rejected' ? due.reason : null;
          if (stopping && error) throw error;
          if (error && job.attempts === 0) throw error;
          store.transaction(() => {
            const messages = [];
            if (report) messages.push(addCompanyHeader(dailyShippedReply(report, group.company_name || group.name, scheduledTime, config.origin,
              shippedReportLink(store, group, report, scheduledTime, config.origin, clock().getTime())), group.company_name, config.origin).message);
            if (followUp) {
              let url;
              if (Object.values(followUp).some(orders => orders.length)) {
                const link = new URL('/shipping-orders', config.origin);
                link.hash = store.saveShippingReport(group, day, scheduledTime, followUp, clock().getTime());
                url = link.href;
              }
              messages.push(addCompanyHeader(shippingFollowUpReply(followUp, day, scheduledTime, url), group.company_name, config.origin).message);
            }
            if (error) {
              const missing = [shipped.status === 'rejected' && 'ยอดออเดอร์ที่เข้าสถานะกำลังขนส่ง', due.status === 'rejected' && 'ข้อมูลออเดอร์ค้างส่ง'].filter(Boolean).join('และ');
              messages.push({ type: 'text', text: `รอบ ${scheduledTime} น. ยังตรวจสอบ${missing}จาก ShipX ไม่ได้ค่ะ` });
            }
            savePayload(messages);
          });
        } else {
          const report = await shipx.shippingProgress(job.company_id, now, 0, { allDue: true });
          if (!matches()) { finish('cancelled'); return; }
          if (!report.toPack && !report.unknown) {
            finish('no_issues');
            audit('no_issues');
            return;
          }
          let reply = shippingReply(report, true, scheduledTime);
          if (present) {
            const generated = await present(reply, { type: 'shipping_issues', canContinue: matches });
            reply = generated.reply;
          }
          if (!matches()) { finish('cancelled'); return; }
          addShippingIssuesLink(reply, shippingIssuesLink(store, group, report, scheduledTime, config.origin, clock().getTime(), 'notification'));
          savePayload(addCompanyHeader(reply, group.company_name, config.origin).message);
        }
        job = record();
      }
      const payload = JSON.parse(job.payload);
      const batches = payload.batches || [{ messages: payload, key: job.retry_key }];
      for (let index = payload.next || 0; index < batches.length; index++) {
        if (stopping) return;
        if (!matches()) { finish('cancelled'); return; }
        const sendAt = clock();
        if (!isWarehouseWorkday(reportDates(1, sendAt)[0])) { finish('cancelled'); return; }
        const backgroundWindow = isSummary && shippingReports && sendAt.getTime() >= cutoff.getTime() && sendAt.getTime() - cutoff.getTime() < 86400000;
        if (!backgroundWindow && notificationRun(sendAt, scheduledTime, isSummary)?.day !== day) { finish('expired'); audit('expired'); return; }
        const batch = batches[index];
        sending = true;
        await line.push(group.id, batch.messages, batch.key);
        sending = false;
        if (index + 1 < batches.length) savePayload({ batches, next: index + 1 });
      }
      finish('sent');
      audit('sent', LINE_PUSH_ENDPOINT);
    } catch (error) {
      if (error.code === 'shipping_scan_pending') {
        store.db.prepare(`UPDATE ${table} SET attempts=MAX(0,attempts-1),next_attempt=? WHERE group_id=? AND day=?`)
          .run(now.getTime() + 5000, group.id, day);
        if (!job.next_attempt) audit('processing', SHIPPING_HISTORY_ENDPOINT);
        return;
      }
      if (stopping && (isSummary || kind === stockAlert) && stopSignal.signal.aborted && error.name === 'AbortError') {
        store.db.prepare(`UPDATE ${table} SET attempts=attempts-1,next_attempt=0 WHERE group_id=? AND day=?`).run(group.id, day);
        return;
      }
      const terminal = error.retryable === false || record().attempts >= 3;
      if (terminal) finish('failed');
      const outcome = terminal ? (sending ? 'send_failed' : 'failed') : 'retry_pending';
      audit(outcome, sending ? LINE_PUSH_ENDPOINT : error?.endpoint, failureReason(error));
    }
  }

  async function tick() {
    if (running || stopping || config.demo) return;
    running = true;
    try {
      const groups = store.groups();
      await tokens?.oauth?.background();
      const health = tokenSettings(config, tokens, clock().getTime());
      store.support.queueToken(health, clock().getTime());
      const adminWork = store.support.flush(line, config.origin, clock().getTime(), health, () => !stopping);
      const results = await Promise.allSettled([adminWork, ...kinds.map(async kind => {
        for (const { id } of groups.filter(group => permitted(group, kind))) {
          if (stopping) return;
          const group = store.group(id);
          if (!permitted(group, kind)) continue;
          const now = clock();
          const [today] = reportDates(1, now);
          if (!isWarehouseWorkday(today)) return;
          let queued;
          if (kind === dailySummary && shippingReports) {
            const [yesterday] = reportDates(1, now, 1);
            queued = store.db.prepare(`SELECT day FROM shipping_summary_notifications
              WHERE group_id=? AND company_id=? AND state='pending' AND day IN (?,?) ORDER BY day LIMIT 1`)
              .get(id, group.company_id, today, isWarehouseWorkday(yesterday) ? yesterday : null);
          }
          const scheduled = notificationRun(now, group[kind.time], kind === dailySummary) ||
            (queued ? { day: queued.day, cutoff: new Date(`${queued.day}T${group[kind.time]}:00+07:00`) } : null);
          if (scheduled) await run(group, kind, now, scheduled);
        }
      })]);
      const rejected = results.find(result => result.status === 'rejected');
      if (rejected) throw rejected.reason;
    } finally { running = false; }
  }
  return {
    tick,
    start() {
      const run = () => { if (!running && !stopping) current = tick().catch(() => console.error('Notification scheduler failed; inspect database availability.')); };
      timer = setInterval(run, 30000); timer.unref(); run();
    },
    async stop() { stopping = true; clearInterval(timer); stopSignal.abort(); tokens?.oauth?.cancel(); await current; },
  };
}
module.exports = { createNotifications };
