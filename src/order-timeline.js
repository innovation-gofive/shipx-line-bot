const { orderStatus } = require('./status');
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
    if (json.data?.orderId !== orderId || !Array.isArray(json.data.timeline) || json.data.timeline.length > 100) throw error('order_history_not_verified');
    for (const item of json.data.timeline) {
      if (!Number.isSafeInteger(item?.eventId) || item.eventId < 1 || seen.has(item.eventId) || !Number.isSafeInteger(item.statusCode)) throw error('order_history_event_not_verified');
      seen.add(item.eventId);
      const timestamp = timelineTimestamp(item.timestamp);
      if (timestamp && /(?:Z|[+-]\d{2}:\d{2})$/i.test(timestamp)) {
        const instant = Date.parse(timestamp);
        if (instant < lastTimestamp) throw error('order_history_sort_not_verified');
        lastTimestamp = instant;
      }
      // Preserve real status changes, without exposing employee names, emails, reasons or raw payloads.
      if (item.eventType === 'PACKED_STATUS_PRESERVED' || (item.previousStatusCode === item.statusCode && item.eventType !== 'ORDER_CREATED')) continue;
      events.push({ statusCode: item.statusCode, previousStatusCode: item.previousStatusCode, eventType: item.eventType, timestamp });
    }
    if (json.data.timeline.length < 100) return events;
  }
  throw error('order_history_scan_limit');
}

async function fetchOrderTimeline(client, orderId, signal) {
  return (await fetchOrderEvents(client, orderId, signal)).map(({ statusCode, timestamp }) => ({ status: orderStatus(statusCode).label, timestamp }));
}

async function fetchLatestShippingTransition(client, orderId, signal) {
  const endpoint = ORDER_TIMELINE_ENDPOINT.replace('{orderId}', String(orderId));
  const error = reason => serviceError('ShipX', endpoint, reason);
  const seen = new Set(); let last = Infinity;
  // Do not date-filter: a more recent re-entry into transit can exclude an older day.
  for (let pageNumber = 1; pageNumber <= 200; pageNumber++) {
    signal?.throwIfAborted();
    const json = await client.get(endpoint, { pageNumber, pageSize: 25, sortDirection: 'desc' }, signal);
    if (json.data?.orderId !== orderId || !Array.isArray(json.data.timeline) || json.data.timeline.length > 25) throw error('order_history_not_verified');
    let latest = null;
    for (const item of json.data.timeline) {
      if (!Number.isSafeInteger(item?.eventId) || item.eventId < 1 || seen.has(item.eventId) || !Number.isSafeInteger(item.statusCode)) throw error('order_history_event_not_verified');
      seen.add(item.eventId);
      if (item.eventType === 'PACKED_STATUS_PRESERVED' || item.eventType === 'ORDER_CREATED' || item.previousStatusCode === item.statusCode) continue;
      const timestamp = timelineTimestamp(item.timestamp);
      if (!timestamp) {
        if (item.statusCode !== 2005) continue;
        throw Object.assign(error('shipping_transition_time_not_verified'), {
          diagnostic: item.timestamp == null ? 'missing_timestamp' : typeof item.timestamp !== 'string' ? 'timestamp_not_string' : 'invalid_timestamp_format',
        });
      }
      const instant = Date.parse(timestamp);
      if (instant > last) throw error('order_history_sort_not_verified');
      last = instant;
      if (item.statusCode !== 2005) continue;
      if (!Number.isSafeInteger(item.previousStatusCode)) throw error('shipping_transition_not_verified');
      latest ||= timestamp;
    }
    if (latest) return latest;
    if (json.data.timeline.length < 25) return null;
  }
  throw error('order_history_scan_limit');
}

module.exports = { fetchOrderTimeline, fetchOrderEvents, fetchLatestShippingTransition, timelineTimestamp, ORDER_TIMELINE_ENDPOINT, TIMELINE_PAGE_SIZE, TIMELINE_MAX_PAGES };
