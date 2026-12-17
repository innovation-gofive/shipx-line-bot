function serviceError(service, endpoint, reason, status) {
  const message = reason.replaceAll('_', ' ');
  return Object.assign(new Error(`${service} ${message}${status ? ` HTTP ${status}` : ''}`), { service, endpoint, reason, statusCode: status });
}

const lineLimitLabels = new Map([
  ['line_quota_exceeded', 'โควตาข้อความ LINE ไม่พอ'],
  ['line_rate_limited', 'ส่งข้อความ LINE ถี่เกินไป'],
]);

function failureReason(error) {
  if (['company_access_not_verified','company_access_context_changed'].includes(error?.reason)) return `HTTP 403 (${error.reason})`;
  if (error?.service === 'LINE' && error.statusCode === 429) {
    return `HTTP 429 (${lineLimitLabels.get(error.reason) || 'ยังระบุสาเหตุจาก LINE ไม่ได้'})`;
  }
  if (Number.isInteger(error?.statusCode)) return `HTTP ${error.statusCode}`;
  if (error?.name === 'TimeoutError') return 'timeout';
  if (error?.name === 'AbortError') return 'aborted';
  if (error?.reason) return error.diagnostic ? `${error.reason} (${error.diagnostic})` : error.reason;
  if (error instanceof TypeError) return 'connection_error';
  return 'response_not_verified';
}

module.exports = { serviceError, failureReason };
