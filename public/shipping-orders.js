'use strict';

const report = document.getElementById('shipping-report');
const token = location.hash.slice(1);
let pending = false, loading = false, refreshTimer;

function showStatus(message) {
  report.firstElementChild.textContent = message;
}

async function openReport() {
  if (loading) return;
  loading = true;
  const unavailable = 'ลิงก์นี้หมดอายุหรือเปิดไม่ได้ กรุณาเปิดการ์ดรายงานล่าสุดจากกลุ่ม LINE';
  try {
    if (!/^[a-f0-9]{64}$/.test(token)) {
      showStatus(unavailable);
      return;
    }
    const response = await fetch(location.pathname, {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(8000),
    });
    if (response.status === 202) pending = true;
    else if ([200, 404].includes(response.status)) pending = false;
    if (response.status === 404) showStatus(unavailable);
    else if (response.ok) report.innerHTML = await response.text();
    else throw new Error('Report request failed');
  } catch {
    if (!pending) showStatus('เปิดรายการไม่สำเร็จ กรุณาโหลดหน้านี้ใหม่');
  } finally {
    loading = false;
    report.removeAttribute('aria-busy');
    clearTimeout(refreshTimer);
    if (pending && !document.hidden) refreshTimer = setTimeout(openReport, 5000);
  }
}

openReport();
document.addEventListener('visibilitychange', () => {
  clearTimeout(refreshTimer);
  if (!document.hidden && pending) openReport();
});
