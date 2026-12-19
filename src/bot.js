const { SEARCH_ENDPOINT, VARIANT_ENDPOINT, STOCK_ENDPOINT, SALES_ENDPOINT, SHIPPING_ENDPOINT, SHIPPING_HISTORY_ENDPOINT, ORDER_TIMELINE_ENDPOINT, reportDates } = require('./shipx');
const { serviceError } = require('./service-error');
const { parseCommand, interpret, createClassifier, HELP } = require('./intent');
const { createPresenter } = require('./ai-response');
const { orderReply, orderTimelineReply, addShippingIssuesLink, addCompanyHeader, stockReply, salesReply, shippingReply, dailyShippedReply, stockOverviewReply, handoffReply, adminRequestReply } = require('./replies');
const { shippedReportLink, shippingIssuesLink } = require('./shipping-report');
const { helpReply, questionExamplesReply, choiceByKey, addRelatedActions, addQuickReplies } = require('./menus');
const { stockReportLink } = require('./stock-page');
const { failureReason } = require('./service-error');
const { NOTIFICATION_TIME_ZONE } = require('./notification-time');
const { conversationReply, fallbackConversation } = require('./conversation');
const { adminRequest } = require('./admin-request');
const { createHash } = require('node:crypto');
const { createChatter, chatDecision, chatBridge, redactChatText, redactCredentials, privateReply, outputAllowed } = require('./ai-chat');
const bangkokTime = new Intl.DateTimeFormat('en-GB', { timeZone: NOTIFICATION_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const NOT_FOUND = 'ไม่พบ Order นี้ในบริษัทที่ผูกกับกลุ่ม กรุณาตรวจสอบเลข Order อีกครั้ง';
const GROUP_ID = /^C[0-9a-f]{32}$/i;
const features = {
  order: { permission: 'order_enabled', action: 'order.lookup', endpoint: SEARCH_ENDPOINT, label: 'สอบถามสถานะออเดอร์' },
  order_timeline: { permission: 'order_enabled', action: 'order.timeline', endpoint: ORDER_TIMELINE_ENDPOINT, label: 'ดูประวัติสถานะออเดอร์' },
  stock: { permission: 'stock_enabled', action: 'stock.lookup', endpoint: VARIANT_ENDPOINT + ' + ' + STOCK_ENDPOINT, label: 'สอบถามสต๊อก' },
  stock_overview: { permission: 'stock_enabled', action: 'stock.overview', endpoint: STOCK_ENDPOINT, label: 'ดูภาพรวมสต๊อก' },
  stock_reorder: { permission: 'stock_enabled', action: 'stock.reorder', endpoint: STOCK_ENDPOINT, label: 'ดูสินค้าถึงจุด Reorder' },
  overview: { permission: 'report_enabled', action: 'report.overview', endpoint: SHIPPING_ENDPOINT, label: 'ดูรายงานออเดอร์' },
  sales: { permission: 'report_enabled', action: 'report.sales', endpoint: SALES_ENDPOINT, label: 'ดูรายงานยอดขาย' },
  shipping: { permission: 'report_enabled', action: 'report.shipping', endpoint: SHIPPING_ENDPOINT, label: 'ดูความคืบหน้าการจัดส่ง' },
  shipping_issues: { permission: 'report_enabled', action: 'report.shipping_issues', endpoint: SHIPPING_ENDPOINT, label: 'ดูออเดอร์ที่ต้องติดตาม' },
  daily_shipped: { permission: 'report_enabled', action: 'report.daily_shipped', endpoint: SHIPPING_HISTORY_ENDPOINT, label: 'ดูรายงานจัดส่งรายวัน' },
};
function active(group) { return !!(group?.active && group.bot_present && group.company_id); }
async function answerCommand({ store, shipx, groupId, text, actor = null, question, classify = null, present = null, chat = null, actionPage = 0, comparison, escalate = false, requestId = null, quickReplyEnabled = false, shippingReports = null }) {
  const group = store.group(groupId);
  const audit = { actor, groupId, companyId: group?.company_id || null, action: 'bot.request',
    question: redactCredentials(String(question ?? text ?? '')).slice(0, 450).toWellFormed() };
  let assetOrigin;
  const complete = reply => {
    addCompanyHeader(reply, group?.company_name, assetOrigin);
    return { ...(quickReplyEnabled ? addQuickReplies(reply, store, group) : reply), revision: group?.revision };
  };
  const plain = text => complete({ text });
  const handoff = (reason, detail = null) => {
    const current = store.group(groupId);
    if (!active(current) || current.company_id !== group.company_id || current.revision !== group.revision) return plain('การตั้งค่ากลุ่มเปลี่ยนระหว่างสอบถาม กรุณาลองใหม่อีกครั้งค่ะ');
    const item = escalate && requestId ? store.support.create({ requestId, group, actor, question:audit.question, reason, detail }) : null;
    if (item) store.audit({ ...audit, action:'support.open',outcome:'open',reference:String(item.id) });
    return complete(handoffReply(item?.id, group.company_name,reason));
  };
  if (!active(group)) {
    store.audit({ ...audit, outcome: 'denied' });
    return plain('กลุ่มนี้ยังไม่ได้เปิดใช้งาน กรุณาติดต่อผู้ดูแลเพื่อผูกบริษัทและเปิดสิทธิ์ค่ะ');
  }
  const requestedAdmin = adminRequest(text);
  if (requestedAdmin) {
    if (!requestedAdmin.message) {
      store.audit({ ...audit, action: 'bot.request', outcome: 'help' });
      return plain('ต้องการฝากข้อความอะไรให้แอดมินช่วยดู พิมพ์ “Shiny แจ้ง admin ตามด้วยข้อความ” ได้เลยจ้าาา');
    }
    const item = escalate && requestId ? store.support.create({ requestId, group, actor, question: audit.question, reason: 'customer_request' }) : null;
    store.audit({ ...audit, action: item ? 'support.open' : 'bot.request', outcome: item ? 'open' : 'preview', reference: item ? String(item.id) : null });
    return complete(adminRequestReply(item?.id, redactCredentials(requestedAdmin.message), group.company_name));
  }
  const contextKey = /^U[a-f0-9]{32}$/i.test(actor || '') ? createHash('sha256').update(JSON.stringify([group.id, group.company_id, group.revision, actor])).digest('hex') : null;
  const conversation = conversationReply({ text, group, userId: actor, store });
  if (conversation !== null) {
    if (/ลืมชื่อ|ลบชื่อ|forget my name/i.test(text)) chat?.clear?.(contextKey);
    store.audit({ ...audit, action: 'bot.conversation', outcome: 'success' });
    return plain(conversation);
  }
  const decision = chatDecision(text);
  if (decision === 'restricted') {
    store.audit({ ...audit, question: redactChatText(audit.question), action: 'bot.conversation', outcome: 'restricted' });
    return plain(privateReply(group));
  }
  if (decision === 'general') {
    const sameScope = () => {
      const current = store.group(groupId);
      return active(current) && current.company_id === group.company_id && current.revision === group.revision;
    };
    let result = { outcome: 'fallback', reason: 'not_configured' };
    if (chat) {
      try { result = await chat({ text, contextKey, canContinue: sameScope }); }
      catch { result = { outcome: 'fallback', reason: 'response_not_verified' }; }
    }
    if (!sameScope()) return plain('การตั้งค่ากลุ่มเปลี่ยนระหว่างสอบถาม กรุณาลองใหม่อีกครั้งค่ะ');
    const generated = result?.outcome === 'generated' && outputAllowed(result.text);
    store.audit({ ...audit, question: redactChatText(audit.question), action: chat ? 'ai.chat' : 'bot.conversation',
      endpoint: chat ? '/v1/responses' : null, outcome: generated ? 'generated' : 'conversation_fallback', detail: generated ? null : result?.reason || 'response_not_verified' });
    return plain(generated ? `${result.text.trim()}\n\n${chatBridge(group)}` : fallbackConversation(group));
  }
  const enabledTypes = Object.entries(features).filter(([, f]) => group[f.permission]).map(([type]) => type);
  const planner = classify && enabledTypes.length ? async (...args) => {
    let selected;
    try { selected = await classify(...args); }
    catch (error) {
      store.audit({ ...audit, action: 'ai.command', endpoint: '/v1/responses', outcome: 'fallback', detail: failureReason(error) });
      return null;
    }
    store.audit({ ...audit, action: 'ai.command', endpoint: '/v1/responses', outcome: selected ? 'selected' : 'fallback', reference: Object.hasOwn(features, selected) ? selected : null, detail: selected ? null : 'response_not_verified' });
    return selected;
  } : null;
  const command = comparison ? { type: 'sales', days: comparison.days } : await interpret(text, planner, enabledTypes);
  if (command.type === 'help') {
    const explicitHelp = !text.trim() || /^(?:help|วิธีใช้|ช่วยเหลือ)$/i.test(text.trim());
    store.audit({ ...audit, outcome: explicitHelp ? 'help' : 'conversation_fallback' });
    if (!explicitHelp) return plain(fallbackConversation(group));
    return complete(text.trim() ? questionExamplesReply(store, group) : helpReply(store, group, true));
  }
  const feature = features[command.type];
  audit.action = feature.action;
  audit.reference = command.reference || null;
  const stillAllowed = () => {
    const current = store.group(groupId);
    return active(current) && current[feature.permission] && current.revision === group.revision && current.company_id === group.company_id;
  };
  const changed = () => {
    store.audit({ ...audit, outcome: 'mapping_changed' });
    return { text: 'การตั้งค่ากลุ่มเปลี่ยนระหว่างสอบถาม กรุณาลองใหม่อีกครั้งค่ะ', revision: store.group(groupId)?.revision };
  };
  if (!group[feature.permission]) {
    store.audit({ ...audit, outcome: 'denied' });
    return plain(fallbackConversation(group, feature.label));
  }
  if (!stillAllowed()) return changed();
  let reply, outcome, issuesReport, history, salesPeriod, deferred = false, configurationRequired = false, accessUnavailable = false;
  audit.endpoint = feature.endpoint;
  const selectedDay = command.date ? new Date(`${command.date}T00:00:00+07:00`) : undefined;
  try {
    if (command.type === 'order') {
      const result = await shipx.findOrder(group.company_id, command.reference);
      outcome = result.outcome;
      if (outcome === 'found') reply = orderReply(result.order, group.company_name);
    } else if (command.type === 'order_timeline') {
      const result = await shipx.orderTimeline(group.company_id, command.reference);
      outcome = result.outcome;
      if (outcome === 'found') reply = orderTimelineReply(result, group.company_name, Number.isInteger(actionPage) && actionPage > 0 ? actionPage : 0);
    } else if (command.type === 'stock') {
      const result = await shipx.findStock(group.company_id, command.reference);
      outcome = result.outcome;
      if (outcome === 'found') reply = stockReply(result.stock);
    } else if (['stock_overview', 'stock_reorder'].includes(command.type)) {
      const report = await shipx.stockOverview(group.company_id);
      if (!stillAllowed()) return changed();
      reply = stockOverviewReply(report, command.type === 'stock_reorder', group.company_name, 0, stockReportLink(store, group, report, shipx.config?.origin));
      outcome = 'success';
    } else if (['overview', 'shipping', 'shipping_issues'].includes(command.type)) {
      const issuesOnly = command.type === 'shipping_issues';
      const now = selectedDay || new Date(), offset = command.offset || 0;
      const load = index => shipx.shippingProgress(group.company_id, now, offset + index, { allDue: issuesOnly });
      if (command.type === 'overview' && command.days === 3) {
        const days = await Promise.all([0, 1, 2].map(load));
        history = days.filter((day, i) => i < 2 || day.toPack || day.unknown);
      } else {
        issuesReport = await load(0);
        reply = shippingReply(issuesReport, issuesOnly, null, shipx.config?.origin);
      }
      outcome = 'success';
    } else if (command.type === 'daily_shipped') {
      const now = new Date(),offset=command.offset || 0;
      if (shippingReports) {
        const cutoff = offset ? new Date(reportDates(1, now, offset)[0] + 'T23:59:59.999+07:00') : now;
        let job = shippingReports.request(group, cutoff, 'reply', false, actor, audit.question);
        job = await shippingReports.runFast(job);
        if (!stillAllowed()) return changed();
        const view = shippingReports.view(job);
        audit.reference = `SCAN-${job.id}`;
        if (view.failed) { shippingReports.useInline(job); throw serviceError('ShipX', job.error_endpoint || SHIPPING_HISTORY_ENDPOINT, job.error || 'shipping_scan_failed'); }
        if (view.ready) {
          shippingReports.useInline(job);
          reply = dailyShippedReply(view.report, group.company_name, bangkokTime.format(new Date(job.cutoff)), shipx.config?.origin, shippingReports.link(job));
        } else {
          job = shippingReports.request(group, cutoff, 'reply', escalate, actor, audit.question);
          reply = shippingReports.pending(job); deferred = true;
        }
        outcome = view.ready ? 'success' : 'processing';
      } else {
        const report = await shipx.dailyShippedOrders(group.company_id, now, AbortSignal.timeout(20000),offset), time = offset ? '23:59' : bangkokTime.format(now);
        reply = dailyShippedReply(report, group.company_name, time, shipx.config?.origin,
          shippedReportLink(store, group, report, time, shipx.config?.origin, now.getTime(), 'reply'));
        outcome = 'success';
      }
    } else if (command.type === 'sales') {
      const now = new Date(), offset = command.offset || 0;
      if (comparison) {
        const end = new Date(comparison.to + 'T12:00:00+07:00');
        const prior = new Date(end.getTime() - command.days * 86400000);
        const [current, previous] = await Promise.all([end, prior].map(date => shipx.salesReport(group.company_id, command.days, date)));
        reply = salesReply(current, previous);
      } else {
        const report = await shipx.salesReport(group.company_id, command.days, now, offset);
        salesPeriod = { days: command.days, to: report.to };
        reply = salesReply(report);
      }
      outcome = 'success';
    }
  } catch (error) {
    accessUnavailable = ['company_access_not_verified','company_access_context_changed'].includes(error.reason);
    configurationRequired = error.code === 'shipping_date_unconfirmed';
    outcome = configurationRequired ? 'configuration_required' : 'upstream_error';
    audit.endpoint = error.endpoint || audit.endpoint;
    audit.detail = failureReason(error);
  }
  if (!stillAllowed()) return changed();
  if (reply || history) assetOrigin = shipx?.config?.origin;
  if (reply?.view && group.company_name) {
    reply.view.footerLabel = group.company_name;
    const footer = reply.message.contents.footer.contents.at(-1);
    if (footer?.type === 'text') footer.text = group.company_name;
  }
  if (reply && present && !deferred && !comparison) {
    try {
      const composed = await present(reply, { type: command.type === 'overview' ? 'shipping' : command.type, canContinue: stillAllowed });
      if (!stillAllowed()) return changed();
      if (composed?.reply && ['generated', 'fallback'].includes(composed.outcome)) {
        reply = composed.reply;
        store.audit({ ...audit, action: 'ai.response', endpoint: '/v1/responses', reference: null, detail: composed.reason || null, outcome: composed.outcome });
      }
    } catch { /* Keep the verified reply when response generation is unavailable. */ }
  }
  if (!stillAllowed()) return changed();
  store.audit({ ...audit, outcome });
  const attachDetails = (card, report) => {
    const isMonitor = command.type !== 'shipping_issues';
    const now = Date.now();
    const url = shippingIssuesLink(store, group, isMonitor ? { ...report, basis: 'shipping_date' } : report,
      bangkokTime.format(new Date(now)), shipx.config?.origin, now, 'reply', 'all');
    return addShippingIssuesLink(card, url);
  };
  if (history) {
    const cards = history.map(day => attachDetails(shippingReply(day, false, null, shipx.config?.origin), day));
    const text = cards.map((entry, i) => ['วันนี้', 'เมื่อวาน', 'สองวันก่อน'][i] + ' · ' + entry.text).join('\n');
    return complete({ text, message: { type: 'flex', altText: 'มอนิเตอร์ออเดอร์ย้อนหลัง',
      contents: { type: 'carousel', contents: cards.map(entry => entry.message.contents) } } });
  }
  if (reply) {
    if (deferred) return { ...reply, revision: group.revision };
    if (issuesReport) attachDetails(reply, issuesReport);
    return complete(addRelatedActions(reply, store, group, command, salesPeriod));
  }
  if (configurationRequired) return handoff('configuration_required', audit.detail);
  if (accessUnavailable) return handoff('company_access_not_verified',audit.detail);
  if (outcome === 'not_found') return plain(command.type === 'stock' ? 'ไม่พบ SKU หรือบาร์โค้ดนี้ในบริษัทที่ผูกกับกลุ่ม กรุณาตรวจสอบรหัสสินค้าอีกครั้งค่ะ' : NOT_FOUND);
  return handoff(['stock_unavailable','ambiguous','search_limit'].includes(outcome) ? outcome : 'upstream_error', audit.detail);
}
function createWorker({ config, store, shipx, line, shippingReports = null, classify = createClassifier(config), present = createPresenter(config), chat = createChatter(config) }) {
  let running = false, stopping = false, timer, current;
  const limits = new Map();
  async function processEvent(event, receivedAt) {
    const groupId = event.source?.groupId;
    if (event.source?.type !== 'group' || !GROUP_ID.test(groupId || '')) return;
    if (Date.now() - event.timestamp > 20 * 60000) return;
    store.discover(groupId, event.timestamp, event.type === 'leave');
    if (event.type === 'leave') {
      store.audit({ groupId, action: 'group.leave', outcome: 'disabled' });
      return;
    }
    if (event.type === 'join') {
      try { const name = await line.groupName(groupId); if (name) store.rename(groupId, name); } catch { /* Name lookup is optional. */ }
      store.audit({ groupId, action: 'group.join', outcome: 'pending_review' });
      return;
    }
    if (event.type !== 'message' || typeof event.command !== 'string' || !event.replyToken) return;
    // Mapping or permissions may change while this postback is waiting in the queue.
    let selection;
    if (event.actionToken) {
      selection = choiceByKey(store.botAction(event.actionToken, groupId));
      if (!selection || selection.command !== event.command || (selection.page || 0) !== (event.actionPage || 0)) return;
    }
    const now = Date.now();
    if (now - receivedAt > 45000 || now - event.timestamp > 55000) {
      store.audit({ groupId, action: 'line.reply', outcome: 'expired' });
      return;
    }
    const bucket = limits.get(groupId) || { start: now, count: 0 };
    if (now - bucket.start > 60000) { bucket.start = now; bucket.count = 0; }
    limits.set(groupId, bucket);
    for (const [key, item] of limits) if (now - item.start > 120000) limits.delete(key);
    if (++bucket.count > 20) { store.audit({ groupId, action: 'bot.request', outcome: 'rate_limited' }); return; }
    const result = await answerCommand({ store, shipx, shippingReports, chat, groupId, text: event.command, actionPage: event.actionPage, comparison: selection?.comparison, question: event.question, actor: event.source.userId || null, classify: selection ? null : classify, present, escalate:true, requestId:event.webhookEventId, quickReplyEnabled: !event.actionToken });
    const latest = store.group(groupId);
    if (latest?.revision !== result.revision) return;
    if (Date.now() - receivedAt >= 50000 || Date.now() - event.timestamp >= 55000) {
      store.audit({ groupId, action: 'line.reply', outcome: 'expired' });
      return;
    }
    try { await line.reply(event.replyToken, result.text, result.message); }
    catch (error) {
      store.audit({ groupId, action: 'line.reply', endpoint: '/v2/bot/message/reply', outcome: 'failed', detail: failureReason(error) });
      throw error;
    }
  }
  async function tick() {
    if (running || stopping) return;
    running = true;
    try {
      let job;
      while (!stopping && (job = store.nextJob())) {
        try { await processEvent(JSON.parse(job.payload), job.created_at); store.finishJob(job.id); }
        catch { store.audit({ action: 'webhook.process', outcome: 'failed', reference: job.id }); store.finishJob(job.id, true); }
      }
    } finally { running = false; }
  }
  return {
    tick,
    start() {
      timer = setInterval(() => {
        if (!running && !stopping) current = tick().catch(() => console.error('Worker failed; inspect database availability.'));
      }, 250);
      timer.unref();
    },
    async stop() { stopping = true; clearInterval(timer); await current; },
  };
}
module.exports = { createWorker, answerCommand, parseCommand, GROUP_ID, HELP, NOT_FOUND };
