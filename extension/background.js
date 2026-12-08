/* ESO Save - background service worker.
 * Keeps the toolbar badge showing how many changes are held, and clears locked runs on a schedule
 * even when no ESO tab is open.
 */
const api = (typeof browser !== 'undefined' && browser.storage) ? browser : chrome;

// The page side cannot talk to the ESO Save app itself; native messages (the iPad scanner) are
// relayed from here. Where there is no app (Chrome, a Mac), the answer says so.
api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'native') return;
  const done = (r) => { try { sendResponse(r); } catch (e) { /* gone */ } };
  try {
    const p = api.runtime.sendNativeMessage(msg.app || 'application.id', msg.msg || {}, (r) => {
      if (api.runtime.lastError) { done({ native: false, error: String(api.runtime.lastError.message || api.runtime.lastError) }); return; }
      done(r && typeof r === 'object' ? { native: true, ...r } : { native: false });
    });
    if (p && typeof p.then === 'function') p.then(r => done(r && typeof r === 'object' ? { native: true, ...r } : { native: false }), e => done({ native: false, error: String(e && e.message || e) }));
  } catch (e) { done({ native: false, error: String(e && e.message || e) }); }
  return true;
});
// Support capture (Capture in the toolbar popup): everything needed to see what happened on the
// open ESO tab, in one file saved on this computer. Signature images, the cached copies of each
// tab and the session's token stay out; what is on the screen, patient details included, is in.
async function captureTab(tab) {
  const out = { kind: 'esosave-capture', capturedAt: new Date().toISOString(), extensionVersion: api.runtime.getManifest().version, userAgent: navigator.userAgent, tab: { url: tab.url || null, title: tab.title || null } };
  try {
    out.screenshot = await new Promise((res, rej) => api.tabs.captureVisibleTab(tab.windowId, { format: 'png' }, (d) => { const e = api.runtime.lastError; if (e || !d) rej(e || new Error('no image')); else res(d); }));
  } catch (e) { out.screenshot = null; out.screenshotError = String(e && e.message || e); }
  out.page = await new Promise((res) => {
    const t = setTimeout(() => res(null), 15000);
    try { api.tabs.sendMessage(tab.id, { type: 'capture' }, { frameId: 0 }, (r) => { void api.runtime.lastError; clearTimeout(t); res(r || null); }); } catch (e) { clearTimeout(t); res(null); }
  });
  if (!out.page) out.pageError = 'ESO Save is not on this tab (open ESO and try again), or the page did not answer.';
  const all = await new Promise(res => api.storage.local.get(null, v => res(v || {})));
  out.storage = {};
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith('sigs:')) { out.storage[k] = `[${Array.isArray(v) ? v.length : 0} signature images left out]`; continue; }
    if (k === 'settings' && v && v.signature) { out.storage[k] = { ...v, signature: { ...v.signature, strokes: `[${(v.signature.strokes || []).length} strokes left out]` } }; continue; }
    if (k.startsWith('qpcrAttP:')) { out.storage[k] = `[${Array.isArray(v) ? v.length : 0} photographed pages left out]`; continue; }
    let val = v;
    // ESO's field list as this agency has it (names, types, what each list holds), without the lists themselves
    if (k === 'catalog' && v && typeof v === 'object') { out.storage[k] = { version: v.version, at: v.at, items: v.items, fields: v.fields, lists: Object.fromEntries(Object.entries(v.lists || {}).map(([ref, l]) => [ref, { n: l.length, first: l.slice(0, 15).map(e => e.n), ...(l.length > 15 && l.length <= 1500 ? { names: l.map(e => e.n) } : {}), parents: l.filter(e => e.p != null).length, ...(l.some(e => e.cat) ? { treatments: l.slice(0, 400).map(e => ({ n: e.n, cat: e.cat, ff: e.ff, ls: e.ls, off: e.off })) } : {}) }])) }; continue; }
    if (k.startsWith('run:') && v && typeof v === 'object') { const { views, ...rest } = v; val = { ...rest, views: Object.keys(views || {}) }; }
    const size = JSON.stringify(val === undefined ? null : val).length;
    out.storage[k] = size > 300000 ? `[${size} characters left out]` : val;
  }
  return out;
}
api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'captureTab' || !msg.tab) return;
  captureTab(msg.tab).then(sendResponse, (e) => sendResponse({ kind: 'esosave-capture', error: String(e && e.message || e) }));
  return true;
});
api.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.type !== 'badge') return;
  const held = Number(msg.held || 0), rejected = Number(msg.rejected || 0);
  const text = rejected ? '!' : (held ? String(held) : '');
  const color = rejected ? '#b91c1c' : (held ? '#b45309' : (msg.online === false ? '#b45309' : '#15803d'));
  try { api.action.setBadgeText({ text }); api.action.setBadgeBackgroundColor({ color }); } catch (e) { /* ignore */ }
});

async function purge() {
  const all = await new Promise(res => api.storage.local.get(null, v => res(v || {})));
  const hours = Number((all.settings && all.settings.purgeHoursAfterLock) ?? 0);
  const cutoff = Date.now() - Math.max(0, hours) * 3600 * 1000;
  const keys = [];
  const att = all.qpcrAtt && typeof all.qpcrAtt === 'object' ? all.qpcrAtt : {}; let attChanged = false;
  for (const [k, r] of Object.entries(all)) {
    if (!k.startsWith('run:') || !r || !r.locked || !r.lockedAt || r.lockedAt > cutoff) continue;
    if ((r.batches || []).some(b => b.status === 'held')) continue; // a refusal does not keep a locked run
    if ((att[r.recordId] || []).some(d => d.queued && !d.sent)) continue; // paperwork sent with no signal still has to go
    keys.push(k, 'sigs:' + r.recordId, 'qpcr:' + r.recordId, 'ainar:' + r.recordId);
    for (const d of att[r.recordId] || []) keys.push(`qpcrAttP:${r.recordId}:${d.id}`);
    if (att[r.recordId]) { delete att[r.recordId]; attChanged = true; }
  }
  if (attChanged) await new Promise(res => api.storage.local.set({ qpcrAtt: att }, () => res()));
  if (keys.length) await new Promise(res => api.storage.local.remove(keys, () => res()));
}
try {
  api.alarms.create('esosave-purge', { periodInMinutes: 60 });
  api.alarms.onAlarm.addListener((a) => { if (a.name === 'esosave-purge') purge(); });
} catch (e) { /* alarms unavailable */ }
api.runtime.onInstalled.addListener(() => { purge(); });
