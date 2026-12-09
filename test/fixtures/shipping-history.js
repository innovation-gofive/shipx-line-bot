const { SHIPPING_HISTORY_ENDPOINT } = require('../../src/shipx');
const batch = (ids, extra = {}) => ({ summaryPlatformBatchId: 1, companyId: 101, platform: 'Shopee',
  dateCreated: '2026-12-03T10:00:00+07:00', successCount: ids.length,
  items: ids.map(orderId => ({ orderId, previousStatus: 2003, newStatus: 2004, isCancelled: false })), ...extra });
const history = (ids, extra = {}) => Response.json({ data: { batches: [batch(ids, extra)] } });
const detail = (orderId, extra = {}) => ({ orderId, companyId: 101, platformOrderId: 'ORDER-' + orderId,
  orderType: 0, expressDelivery: false, shippingPlatform: 'Shopee', status: 2005, ...extra });
const event = (eventId = 1, extra = {}) => ({ eventId, statusCode: 2005, previousStatusCode: 2004,
  timestamp: '2026-12-03T10:00:00+07:00', eventType: 'STATUS_CHANGED', ...extra });
const timeline = (orderId, events) => Response.json({ data: { orderId, timeline: events } });
module.exports = { SHIPPING_HISTORY_ENDPOINT, batch, history, detail, event, timeline };
