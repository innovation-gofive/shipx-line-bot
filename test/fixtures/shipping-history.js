const detail = (orderId, extra = {}) => ({
  orderId, companyId: 101, platformOrderId: 'ORDER-' + orderId, orderType: 0,
  expressDelivery: false, shippingPlatform: 'Shopee', status: 2005, ...extra,
});
const catalog = (orders, extra = {}) => Response.json({ data: { data: orders, totalCount: orders.length, ...extra } });
const event = (eventId = 1, extra = {}) => ({
  eventId, statusCode: 2005, previousStatusCode: 2004,
  timestamp: '2026-12-03T10:00:00+07:00', eventType: 'STATUS_CHANGED', ...extra,
});
const timeline = (orderId, events) => Response.json({ data: { orderId, timeline: events } });
module.exports = { catalog, detail, event, timeline };
