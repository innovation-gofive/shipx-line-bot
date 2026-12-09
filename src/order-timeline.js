const { orderStatus, IN_TRANSIT_STATUS } = require('./status');
const { serviceError } = require('./service-error');
const ORDER_TIMELINE_ENDPOINT = '/api/v1/Order/{orderId}/status-history';
const TIMELINE_PAGE_SIZE = 10;
const TIMELINE_MAX_PAGES = 500;
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})?$/i;

function timelineTimestamp(value) {
  if (typeof value !== 'string' || !ISO_DATE_TIME.test(value)) return null;
  const local = value.replace(/(?:Z|[+-]\d{2}:\d{2})$/i, '');
  const parsed = Date.parse(local + 'Z');
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 19) !== local.slice(0, 19)) return null;
  // ShipX's timezone-less Timeline values are Thai local time, confirmed by the owner.
  // Always attach the offset before parsing so the container's timezone cannot shift the report day.
  const normalized = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : value + '+07:00';
  return Number.isFinite(Date.parse(normalized)) ? normalized : null;
}

// The documented V1 contract has pageNumber/pageSize but no pagination metadata.
// Fetch until a short page; repeated IDs and a bounded scan fail closed instead of returning a partial history.
async function fetchOrderEvents(client, orderId, signal, range) {
  const endpoint = ORDER_TIMELINE_ENDPOINT.replace('{orderId}', String(orderId));
  const error = reason => serviceError('ShipX', endpoint, reason);
  const seen = new Set(), events = [];
  let lastTimestamp = -Infinity;
  for (let pageNumber = 1; pageNumber <= 50; pageNumber++) {
    signal?.throwIfAborted();
    const json = await client.get(endpoint, { pageNumber, pageSize: 100, sortDirection: 'asc',
      ...(range ? { startDate: range.from, endDate: range.to } : {}) }, signal);
    const timeline = range && json.data?.timeline === null ? [] : json.data?.timeline;
    if (json.data?.orderId !== orderId || !Array.isArray(timeline) || timeline.length > 100) throw error('order_history_not_verified');
    for (const item of timeline) {
      if (!Number.isSafeInteger(item?.eventId) || item.eventId < 1 || seen.has(item.eventId) || !Number.isSafeInteger(item.statusCode)) throw error('order_history_event_not_verified');
      seen.add(item.eventId);
      const timestamp = timelineTimestamp(item.timestamp);
      if (timestamp && !range) {
        const instant = Date.parse(timestamp);
        if (instant < lastTimestamp) throw error('order_history_sort_not_verified');
        lastTimestamp = instant;
      }
      // Preserve real status changes, without exposing employee names, emails, reasons or raw payloads.
      if (item.eventType === 'PACKED_STATUS_PRESERVED' || (item.previousStatusCode === item.statusCode && item.eventType !== 'ORDER_CREATED')) continue;
      events.push({ statusCode: item.statusCode, previousStatusCode: item.previousStatusCode, eventType: item.eventType, timestamp });
    }
    if (timeline.length < 100) return events;
  }
  throw error('order_history_scan_limit');
}

async function fetchOrderTimeline(client, orderId, signal) {
  return (await fetchOrderEvents(client, orderId, signal)).map(({ statusCode, timestamp }) => ({ status: orderStatus(statusCode).label, timestamp }));
}

async function fetchShippingTransitions(client, orderId, windows, signal) {
  const ranges = windows.map(({ day, cutoff }) => {
    const from = day + 'T00:00:00+07:00';
    return { from, start: Date.parse(from), end: cutoff.getTime(), latest: null };
  });
  const first = ranges.reduce((a, b) => a.start <= b.start ? a : b);
  const last = Math.max(...ranges.map(range => range.end));
  const events = await fetchOrderEvents(client, orderId, signal, { from: first.from, to: new Date(last).toISOString() });
  const endpoint = ORDER_TIMELINE_ENDPOINT.replace('{orderId}', String(orderId));
  for (const event of events) {
    if (event.statusCode !== IN_TRANSIT_STATUS || event.eventType === 'ORDER_CREATED') continue;
    const timestamp = Date.parse(event.timestamp);
    if (!Number.isFinite(timestamp)) throw serviceError('ShipX', endpoint, 'shipping_transition_time_not_verified');
    const matching = ranges.filter(range => range.start <= timestamp && timestamp <= range.end);
    if (!matching.length) continue;
    // ShipX allows a null previous status on the first recorded event.
    if (!Number.isSafeInteger(event.previousStatusCode) && event.eventType !== 'STATUS_CHANGED') {
      throw serviceError('ShipX', endpoint, 'shipping_transition_not_verified');
    }
    for (const range of matching) {
      if (range.latest === null || timestamp > Date.parse(range.latest)) range.latest = event.timestamp;
    }
  }
  return ranges.map(range => range.latest);
}

module.exports = { fetchOrderTimeline, fetchOrderEvents, fetchShippingTransitions, timelineTimestamp, ORDER_TIMELINE_ENDPOINT, TIMELINE_PAGE_SIZE, TIMELINE_MAX_PAGES };
