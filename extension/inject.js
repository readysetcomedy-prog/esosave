/* ESO Save - page-world interceptor.
 *
 * Runs inside the ESO EHR web app (www.esosuite.net) in the page's own JavaScript world so it can
 * wrap XMLHttpRequest, which is what the ESO app uses for every API call.
 *
 * What it does:
 *  - Records every autosave batch ESO's app sends, per run (patient care record).
 *  - When a save cannot reach ESO (no signal, gateway error), it HOLDS the batch on the device and
 *    tells the app "saved" so the medic can keep working. The banner stays amber until every held
 *    batch has really been accepted by ESO.
 *  - Pushes held batches in the original order as soon as ESO is reachable again, and remaps the
 *    temporary item keys the app invented offline to the keys ESO assigns.
 *  - Serves the last copy of each tab (view) while offline, with held changes applied, so switching
 *    tabs does not spin forever.
 *  - Can restore an entire recorded run into the run that is open, or into a brand-new run.
 *  - Snapshots every signature canvas as a PNG the moment the pen lifts, as a last-resort backup.
 *
 * It never invents data. It only replays what the app itself tried to send.
 */
(() => {
  'use strict';

  // The manifest also declares this file as a MAIN-world content script. On browsers that ignore
  // that (Safari) it would run in the isolated world instead, where wrapping XHR does nothing.
  const ext = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) ||
              (typeof browser !== 'undefined' && browser.runtime && browser.runtime.id);
  if (ext) return;
  if (window.__esosave) return;

  const VERSION = '0.20.29';
  const API_PREFIX_RE = /^\/ehr\/api\/+/i;
  const FAKE_OK_TEXT = '{"result":"Success","data":[]}';
  const PROBE_PATH = '/ehr/api/thirdpartydata/partners';

  const RealXHR = window.XMLHttpRequest;
  const realFetch = window.fetch ? window.fetch.bind(window) : null;

  // ------------------------------------------------------------------ state
  const S = {
    runs: Object.create(null),   // recordId -> run
    templates: null,             // { recordId, views: { Incident: text, ... } } blank views of a fresh run
    // What the app requests when each tab opens (from a recording of the real app; grows as the
    // extension watches live tab loads). {id} is the record id.
    tabRequests: {
      Incident: [{ method: 'GET', url: '/ehr/api/PatientCareRecords/{id}/Views/Incident?getMultiPatientData=true&getPcrHeaderData=true' }],
      Patient: [{ method: 'GET', url: '/ehr/api/PatientCareRecords/{id}/Views/Patient' },
                { method: 'POST', url: '/ehr/api/WebApi?path=api/LongitudinalRecordDetails', body: '{"ehrEncounterId":"{id}"}' }],
      Vitals: [{ method: 'GET', url: '/ehr/api/PatientCareRecords/{id}/Views/Vitals' },
               { method: 'GET', url: '/ehr/api/PatientCareRecords/{id}/CardiacMonitor' }],
      FlowchartTreatments: [{ method: 'GET', url: '/ehr/api/PatientCareRecords/{id}/Views/FlowchartTreatments' },
                            { method: 'GET', url: '/ehr/api/thirdpartydata/partners' }],
      Assessments: [{ method: 'GET', url: '/ehr/api/PatientCareRecords/{id}/Views/Assessments?getAssessmentListsData=true' }],
      Narrative: [{ method: 'GET', url: '/ehr/api/PatientCareRecords/{id}/Views/Narrative' }],
      Forms: [{ method: 'GET', url: '/ehr/api/PatientCareRecords/{id}/Views/Forms' }],
      Billing: [{ method: 'GET', url: '/ehr/api/PatientCareRecords/{id}/Views/Billing' }],
      Signatures: [{ method: 'GET', url: '/ehr/api/PatientCareRecords/{id}/Views/Signatures' }],
    },
    apiCache: new Map(),         // "METHOD path?query body" -> last good response, served when ESO is unreachable
    learning: null,              // { view, recordId, until } while a live tab load is being watched
    // How the app names each vitals field when it saves it (path below the vital -> fieldRef, dataType).
    // Seeded from a recording of the real app; grows as live saves are observed.
    fieldDefs: {
      'bloodPressure.bloodPressureSystolic': ['BLOODPRESSURESYSTOLIC', 'string'], 'bloodPressure.bloodPressureDiastolic': ['BLOODPRESSUREDIASTOLIC', 'string'],
      'bloodPressure.bloodPressureMethodId': ['BLOODPRESSUREMETHODID', 'singleselect'], 'bloodPressure.shockIndex': ['SHOCKINDEX', 'string'],
      'revisedTraumaScore.revisedTraumaBp': ['REVISEDTRAUMABP', 'integer'], 'revisedTraumaScore.revisedTraumaRr': ['REVISEDTRAUMARR', 'integer'],
      'revisedTraumaScore.revisedTraumaGcs': ['REVISEDTRAUMAGCS', 'integer'], 'revisedTraumaScore.revisedTraumaTotalScore': ['REVISEDTRAUMATOTALSCORE', 'integer'],
      'pulse.pulseRate': ['PULSERATE', 'string'], 'pulse.pulseRhythmId': ['PULSERHYTHMID', 'singleselect'], 'pulse.pulseRateMethodID': ['PULSERATEMETHODID', 'singleselect'],
      'pulse.pulseStrengthId': ['PULSESTRENGTHID', 'singleselect'], 'glucoseAndTemp.temperatureF': ['TEMPERATUREF', 'string'],
      'glucoseAndTemp.temperatureMethodId': ['TEMPERATUREMETHODID', 'singleselect'], 'glucoseAndTemp.glucose': ['GLUCOSE', 'string'],
      'respiration.respirationRate': ['RESPIRATIONRATE', 'string'], 'respiration.respirationQualityId': ['RESPIRATIONQUALITYID', 'singleselect'],
      'respiration.respirationRhythmId': ['RESPIRATIONRHYTHMID', 'singleselect'], 'glasgowComaScale.glascowComaEyesId': ['GLASCOWCOMAEYESID', 'singleselect'],
      'glasgowComaScale.glascowComaMotorId': ['GLASCOWCOMAMOTORID', 'singleselect'], 'glasgowComaScale.glascowComaVerbalId': ['GLASCOWCOMAVERBALID', 'singleselect'],
      'glasgowComaScale.glascowComaTotalScore': ['GLASCOWCOMATOTALSCORE', 'integer'], 'glasgowComaScale.glasgowComaQualifierIds': ['GLASGOWCOMAQUALIFIERIDS', 'multiselect'],
      'painScaleTypeId': ['PAINSCALETYPEID', 'singleselect'], 'painScale': ['PAINSCALE', 'integer'], 'cardiacMonitoring.ecgTypeId': ['ECGTYPEID', 'singleselect'],
      'cardiacMonitoring.ecgRhythm': ['ECGRHYTHM', 'multiselect'], 'cardiacMonitoring.ecgMethodOfInterpretationIds': ['ECGMETHODOFINTERPRETATIONIDS', 'multiselect'],
      'cardiacMonitoring.ecgNotes': ['ECGNOTES', 'string'], 'cardiacMonitoring.isMISuspected': ['ISMISUSPECTED', 'boolean'],
      'avpuId': ['AVPUID', 'singleselect'], 'patientSide': ['PATIENTSIDE', 'integer'], 'patientPosture': ['PATIENTPOSTURE', 'integer'],
      'etCO2SPO2CO.spO2': ['SPO2', 'string'], 'etCO2SPO2CO.onOxygen': ['ONOXYGEN', 'boolean'], 'etCO2SPO2CO.etCO2mmHg': ['ETCO2MMHG', 'string'],
      'etCO2SPO2CO.etCO2Percentage': ['ETCO2PERCENTAGE', 'string'], 'etCO2SPO2CO.etCO2kPa': ['ETCO2KPA', 'string'], 'etCO2SPO2CO.coDecimal': ['CODECIMAL', 'string'],
      'flaccPainScale.flaccFaceId': ['FLACCFACEID', 'singleselect'], 'flaccPainScale.flaccLegsId': ['FLACCLEGSID', 'singleselect'], 'flaccPainScale.flaccActivityId': ['FLACCACTIVITYID', 'singleselect'],
      'flaccPainScale.flaccConsolabilityId': ['FLACCCONSOLABILITYID', 'singleselect'], 'flaccPainScale.flaccCryId': ['FLACCCRYID', 'singleselect'],
      'rassScore.rassScoreId': ['RASSSCOREID', 'singleselect'], 'rassScore.barsScoreId': ['BARSSCOREID', 'singleselect'],
      'pediatricTraumaScore.pediatricTraumaAirwayId': ['PEDIATRICTRAUMAAIRWAYID', 'singleselect'], 'pediatricTraumaScore.pediatricTraumaCnsId': ['PEDIATRICTRAUMACNSID', 'singleselect'],
      'pediatricTraumaScore.pediatricTraumaWoundsId': ['PEDIATRICTRAUMAWOUNDSID', 'singleselect'], 'pediatricTraumaScore.pediatricTraumaSizeId': ['PEDIATRICTRAUMASIZEID', 'singleselect'],
      'pediatricTraumaScore.pediatricTraumaBpId': ['PEDIATRICTRAUMABPID', 'singleselect'], 'pediatricTraumaScore.pediatricTraumaSkeletalId': ['PEDIATRICTRAUMASKELETALID', 'singleselect'],
      'pediatricTraumaScore.pediatricTraumaTotalScore': ['PEDIATRICTRAUMATOTALSCORE', 'integer'],
    },
    settings: { purgeHoursAfterLock: 0, probeSec: 20, heldProbeSec: 8, sendPrompt: true, unsentList: true },
    online: navigator.onLine !== false,
    loggedOut: false,
    pushing: false,
    ready: false,                // stored state has been merged in
    xsrf: null,                  // last x-custom-xsrf-token seen on a live request

    catalog: null,               // every templatable field, from the bundle (Templates)
    currentRecordId: null,
    lastEvent: null,
    lastView: null,              // { view, recordId, ts } of the most recent live tab load
    user: null,                  // the ESO login's full name, from the metadata ESO's views carry
    userId: null,                // and their agency person id, the same id the crew list uses
    lastProbeAt: 0,
    rejectedSeen: false,
    // for a support capture (Capture in the toolbar popup): the latest of each, oldest first
    trail: [],                   // every log line, of every run and none
    net: [],                     // every request that went to ESO
    errors: [],                  // the page's script errors
  };
  const keepLast = (list, item, n) => { list.push(item); if (list.length > n) list.splice(0, list.length - n); };

  // ------------------------------------------------------------------ utils
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() :
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16);
    }));
  const tryJSON = (t) => { try { return JSON.parse(t); } catch { return undefined; } };
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pad = (n) => String(n).padStart(2, '0');
  function fmtEsoDate(d) {
    // "09/15/2026 14:08:24 -05:00" - local time with offset, the format the app itself sends.
    const off = -d.getTimezoneOffset();
    const sign = off >= 0 ? '+' : '-';
    const a = Math.abs(off);
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()} ` +
      `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${sign}${pad(a / 60 | 0)}:${pad(a % 60)}`;
  }
  function apiUrl(path) { return location.origin + '/ehr/api' + path; }

  function post(type, payload) {
    try { window.postMessage({ __esosave: 'to-ext', type, payload }, location.origin); } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------ runs
  function newRun(recordId) {
    return {
      recordId, realId: null, tmp: false, pendingCreate: null,
      incidentNumber: null, state: 'draft', locked: false, lockedAt: null,
      createdAt: Date.now(), lastSeenAt: Date.now(), lastSavedAt: null,
      nextSeq: 0, batches: [], keyMap: {}, views: {}, crew: null,
      restoredFrom: null, fresh: false, log: [],
      sends: [], emailedAt: null,
    };
  }
  function getRun(recordId) {
    let r = S.runs[recordId];
    if (!r) { r = S.runs[recordId] = newRun(recordId); }
    r.lastSeenAt = Date.now();
    return r;
  }
  function touchCurrent(run) {
    if (S.currentRecordId !== run.recordId) { S.currentRecordId = run.recordId; emit(); }
  }
  const heldCount = (run) => run.batches.reduce((n, b) => n + (b.status === 'held' ? 1 : 0), 0);
  const heldSends = (run) => (run.sends || []).filter(x => x.status === 'held').length;
  const hasHeld = (run) => run.batches.some(b => b.status === 'held') || heldSends(run) > 0;
  const needsPush = (run) => !!run.pendingCreate || hasHeld(run);

  function log(run, msg, level = 'info') {
    const entry = { ts: Date.now(), msg, level };
    keepLast(S.trail, { ...entry, recordId: run ? run.recordId : null }, 300);
    if (run) { run.log.push(entry); if (run.log.length > 400) run.log.splice(0, run.log.length - 400); persist(run); }
    S.lastEvent = { ...entry, recordId: run ? run.recordId : null };
    emit();
  }

  const persistTimers = new Map();
  function persist(run, now) {
    // nothing worth keeping yet: nothing saved to it, and its tabs not read. A run that was only opened is kept once its tabs
    // have been read (the owner, 2026-12-30: "upon opening it saves it to your browser"), so that it can be pushed into
    // another run from this browser after a reload; the extension side lets those go after a day (`purgeLocked`).
    if (!run.batches.length && !run.pendingCreate && !(run.prefetchedAt && Object.keys(run.views || {}).length)) return;
    clearTimeout(persistTimers.get(run.recordId));
    const flush = () => {
      persistTimers.delete(run.recordId);
      const { pushing, ...rest } = run;
      post('persistRun', { run: rest });
    };
    if (now) flush(); else persistTimers.set(run.recordId, setTimeout(flush, 250));
  }
  function persistAllNow() { for (const id of [...persistTimers.keys()]) { const r = S.runs[id]; if (r) persist(r, true); } }
  window.addEventListener('pagehide', persistAllNow);
  window.addEventListener('beforeunload', persistAllNow);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') persistAllNow(); });

  // ------------------------------------------------------------------ key remapping
  // ESO's app invents a GUID for every new list item (vital, treatment, finding, signature form...).
  // The server answers with {originalKey, newKey}; later edits must use newKey. When we held the
  // batch offline the app never learned newKey, so we rewrite on the way out.
  function resolveKey(map, k) {
    let cur = k, n = 0;
    while (map[cur] !== undefined && map[cur] !== cur && n++ < 16) cur = map[cur];
    return cur;
  }
  function rewriteKeys(text, map) {
    const keys = Object.keys(map);
    if (!keys.length) return text;
    const re = new RegExp(keys.map(escapeRe).join('|'), 'g');
    return text.replace(re, k => resolveKey(map, k));
  }
  function applyMappings(run, data) {
    if (!Array.isArray(data)) return;
    for (const m of data) {
      if (m && m.originalKey && m.newKey && m.originalKey !== m.newKey) run.keyMap[m.originalKey] = m.newKey;
    }
  }

  // ------------------------------------------------------------------ address parsing / offline view patching
  function parseAddress(addr) {
    const out = [];
    const re = /\['([^']*)'\]|[^.[\]]+/g;
    let m;
    while ((m = re.exec(addr))) out.push(m[1] !== undefined ? { key: m[1], bracket: true } : { key: m[0], bracket: false });
    return out;
  }
  function findItem(arr, key) {
    return arr.find(x => x && typeof x === 'object' ? String(x.itemId) === key : String(x) === key);
  }
  function applyOp(model, op, keyMap) {
    const toks = parseAddress(rewriteKeys(op.address, keyMap));
    if (toks.length < 2) return;
    toks.shift(); // scope root, e.g. "vitals." - the view model starts below it
    let cur = model;
    for (let i = 0; i < toks.length - 1; i++) {
      const t = toks[i], nxt = toks[i + 1];
      if (t.bracket) {
        if (Array.isArray(cur)) {
          let it = findItem(cur, t.key);
          if (!it) { it = { itemId: t.key }; cur.push(it); }
          cur = it;
        } else { cur = cur[t.key] ?? (cur[t.key] = {}); }
      } else {
        if (cur[t.key] == null || typeof cur[t.key] !== 'object') cur[t.key] = nxt.bracket ? [] : {};
        cur = cur[t.key];
      }
    }
    const last = toks[toks.length - 1];
    const val = op.value === undefined ? null : JSON.parse(rewriteKeys(JSON.stringify(op.value), keyMap));
    if (op.verb === 'DELETE') {
      if (last.bracket && Array.isArray(cur)) {
        const idx = cur.findIndex(x => x && typeof x === 'object' ? String(x.itemId) === last.key : String(x) === last.key);
        if (idx >= 0) cur.splice(idx, 1);
      } else if (Array.isArray(cur)) { /* nothing sensible */ } else { cur[last.key] = null; }
      return;
    }
    if (last.bracket) {
      if (Array.isArray(cur)) {
        const existing = findItem(cur, last.key);
        if (val && typeof val === 'object' && !Array.isArray(val)) {
          if (existing && typeof existing === 'object') Object.assign(existing, val);
          else cur.push({ itemId: last.key, ...val });
        } else if (!existing) {
          cur.push(val === null ? last.key : val);
        }
      } else { cur[last.key] = val; }
    } else {
      cur[last.key] = val;
    }
  }
  function applyHeldToView(run, view, text) {
    const j = tryJSON(text);
    if (!j || !j.data || !j.data.model) return text;
    const scope = view.toLowerCase();
    for (const b of run.batches) {
      if (b.status !== 'held' && b.status !== 'pending') continue;
      if (String(b.scope).toLowerCase() !== scope) continue;
      for (const op of b.ops) { try { applyOp(j.data.model, op, run.keyMap); } catch (e) { /* best effort */ } }
    }
    if (j.meta && typeof j.meta === 'object') j.meta.esosaveOffline = true;
    return JSON.stringify(j);
  }

  // ------------------------------------------------------------------ raw requests (never intercepted)
  // A refusal's or an error page's text is kept (cut short) so a capture shows what ESO said.
  function noteRequest(method, url, body, started, res) {
    const bad = res.netError || res.status >= 400 || /"result"\s*:\s*"(?!Success")/.test(res.text.slice(0, 300));
    const cut = (t) => typeof t === 'string' ? (t.length > 4000 ? t.slice(0, 4000) + `…[${t.length} chars]` : t) : (t == null ? null : `[${Object.prototype.toString.call(t).slice(8, -1)}]`);
    keepLast(S.net, {
      at: started, ms: Date.now() - started, method: String(method).toUpperCase(), url: relUrl(url), status: res.status, netError: res.netError,
      contentType: res.contentType, sent: typeof body === 'string' ? body.length : (body == null ? 0 : null), got: res.text.length,
      ...(bad ? { request: cut(body), response: cut(res.text) } : {}),
    }, 200);
  }
  function rawRequest({ method, url, headers, body, timeout }) {
    const started = Date.now();
    return new Promise((resolve0) => {
      const resolve = (res) => { try { noteRequest(method, url, body, started, res); } catch (e) { /* never in the way */ } resolve0(res); };
      let r;
      try {
        r = new RealXHR();
        r.open(method, url, true);
        r.withCredentials = true;
        for (const [k, v] of Object.entries(headers || {})) { try { r.setRequestHeader(k, v); } catch (e) { /* forbidden header */ } }
        if (timeout) r.timeout = timeout;
      } catch (e) { resolve({ status: 0, statusText: '', text: '', headers: '', url, netError: true, contentType: '' }); return; }
      const done = (netError) => resolve({
        status: netError ? 0 : r.status, statusText: netError ? '' : r.statusText,
        text: netError ? '' : (r.responseText || ''), headers: netError ? '' : (r.getAllResponseHeaders() || ''),
        url: r.responseURL || url, netError, contentType: netError ? '' : (r.getResponseHeader('content-type') || ''),
      });
      r.onload = () => done(false);
      r.onerror = () => done(true);
      r.ontimeout = () => done(true);
      r.onabort = () => done(true);
      try { r.send(body === undefined ? null : body); } catch (e) { done(true); }
    });
  }
  function headersFor(json) {
    const h = { accept: 'application/json, text/plain, */*' };
    if (json) h['content-type'] = 'application/json;charset=UTF-8';
    if (S.xsrf) h['x-custom-xsrf-token'] = S.xsrf;
    return h;
  }
  function outcome(res) {
    if (res.netError || res.status === 0) return 'net';
    if (res.status >= 500) {
      // 502/503/504 (and HTML error pages) mean ESO is unreachable. A 500 whose body is ESO's own
      // JSON is the server refusing this request: treating it as "no signal" would retry it forever.
      const j = res.status === 500 && /json/i.test(res.contentType || '') ? tryJSON(res.text) : null;
      return j && typeof j === 'object' ? 'rejected' : 'net';
    }
    if (res.status === 401 || res.status === 403) return 'auth';
    if (/text\/html/i.test(res.contentType || '')) return 'auth'; // bounced to the login page
    if (res.status >= 200 && res.status < 300) {
      const j = tryJSON(res.text);
      if (j && typeof j === 'object' && j.result && j.result !== 'Success') return 'rejected';
      return 'ok';
    }
    return 'rejected';
  }
  function fakeOk(text, url) {
    return { status: 200, statusText: 'OK', text, url, netError: false,
      contentType: 'application/json; charset=utf-8',
      headers: 'content-type: application/json; charset=utf-8\r\nx-esosave: held\r\n' };
  }
  function summarize(res) {
    const j = tryJSON(res.text);
    const msg = j && (j.message || j.error || j.responseStatus?.message || (Array.isArray(j.errors) && j.errors.join('; ')));
    return `HTTP ${res.status}${msg ? ': ' + String(msg).slice(0, 300) : (res.text ? ': ' + String(res.text).replace(/\s+/g, ' ').slice(0, 300) : '')}`;
  }

  // ------------------------------------------------------------------ connectivity
  // ------------------------------------------------------------------ tab prefetch
  // The moment a run is open (which needs signal), quietly fetch every tab's data so any tab can be
  // served from the saved copy if signal drops before the medic has opened it.
  const relUrl = (url) => { try { const u = new URL(url, location.href); return u.pathname.replace(/\/{2,}/g, '/') + u.search; } catch { return String(url); } };
  const templatize = (str, id) => (str && id) ? String(str).split(id).join('{id}') : str;
  const fill = (tpl, id) => String(tpl).split('{id}').join(id);
  const cacheKey = (method, url, body) => method.toUpperCase() + ' ' + relUrl(url) + (body ? ' ' + body : '');
  function cacheable(method, url) {
    const path = relUrl(url);
    if (!API_PREFIX_RE.test(path.split('?')[0].replace(/^\/+/, '/'))) return false;
    if (/\/autosave\b/i.test(path)) return false;
    const m = method.toUpperCase();
    if (m === 'GET') return true;
    return m === 'POST' && /\/WebApi\b/i.test(path);
  }
  function cachePut(method, url, body, res) {
    if (!cacheable(method, url) || outcome(res) !== 'ok') return;
    S.apiCache.set(cacheKey(method, url, body), { status: res.status, text: res.text, contentType: res.contentType, ts: Date.now() });
    if (S.apiCache.size > 400) S.apiCache.delete(S.apiCache.keys().next().value);
  }
  function cacheGet(method, url, body) { return S.apiCache.get(cacheKey(method, url, body)) || null; }
  function cachedResponse(entry, url) {
    return { status: entry.status, statusText: 'OK', text: entry.text, url, netError: false, contentType: entry.contentType || 'application/json; charset=utf-8',
      headers: `content-type: ${entry.contentType || 'application/json; charset=utf-8'}\r\nx-esosave: cached\r\n` };
  }

  function noteTabRequest(view, method, urlTpl, bodyTpl) {
    if (!view || !urlTpl) return false;
    const list = S.tabRequests[view] || (S.tabRequests[view] = []);
    if (list.some(r => r.method === method && r.url === urlTpl && (r.body || '') === (bodyTpl || ''))) return false;
    if (list.length >= 12) return false;
    list.push(bodyTpl ? { method, url: urlTpl, body: bodyTpl } : { method, url: urlTpl });
    post('persistTabRequests', { tabRequests: S.tabRequests });
    return true;
  }
  // A live tab load: remember its own request, then watch the next few seconds for the companion
  // requests the app makes for that tab.
  function learnTab(view, recordId, req) {
    noteTabRequest(view, 'GET', templatize(relUrl(req.url), recordId));
    S.learning = { view, recordId, until: Date.now() + 3000 };
  }
  function maybeLearnCompanion(req) {
    const L = S.learning;
    if (!L || Date.now() > L.until) { S.learning = null; return; }
    if (!cacheable(req.method, req.url) || /configurationBundle|\/Views\//i.test(req.url)) return;
    noteTabRequest(L.view, req.method.toUpperCase(), templatize(relUrl(req.url), L.recordId), templatize(req.body, L.recordId));
  }

  const prefetchTimers = new Map();
  function schedulePrefetch(run, { force = false, delay = 1500 } = {}) {
    if (run.tmp && !run.realId) return;
    if (run.locked) return;
    clearTimeout(prefetchTimers.get(run.recordId));
    prefetchTimers.set(run.recordId, setTimeout(() => { prefetchTimers.delete(run.recordId); prefetchViews(run, force); }, delay));
  }
  async function prefetchViews(run, force) {
    if (!S.online || S.loggedOut || !S.xsrf) return;
    if (run.prefetching) return;
    run.prefetching = true;
    const id = run.realId || run.recordId;
    try {
      let tabs = 0;
      for (const [view, reqs] of Object.entries(S.tabRequests)) {
        if (!S.online || S.loggedOut) break;
        let gotTab = false;
        for (const r of reqs) {
          const url = location.origin + fill(r.url, id);
          const body = r.body ? fill(r.body, id) : undefined;
          if (!force && cacheGet(r.method, url, body)) { if (/\/Views\//i.test(url)) gotTab = true; continue; }
          const res = await rawRequest({ method: r.method, url, headers: headersFor(!!body), body, timeout: 20000 });
          const o = outcome(res);
          if (o === 'net') { setOnline(false, 'tab prefetch failed'); run.prefetching = false; return; }
          if (o !== 'ok') continue;
          cachePut(r.method, url, body, res);
          if (/\/Views\//i.test(url)) {
            const j = tryJSON(res.text);
            if (j && j.data && j.data.model) {
              run.views[view] = { text: res.text, ts: Date.now(), prefetched: true };
              observeMeta(run, j);
              if (run.fresh && !run.batches.some(b => String(b.scope).toLowerCase() === view.toLowerCase())) captureTemplate(run, view, res.text);
              gotTab = true;
            }
          }
          await new Promise(res2 => setTimeout(res2, 150));
        }
        if (gotTab) tabs++;
      }
      run.prefetchedAt = Date.now();
      persist(run);
      log(run, `Saved a copy of ${tabs} tab${tabs === 1 ? '' : 's'} for offline use.`, 'info');
    } finally { run.prefetching = false; }
  }

  function setOnline(v, why) {
    if (S.online === v) return;
    S.online = v;
    log(null, v ? 'Signal is back.' : ('NO SIGNAL' + (why ? ' - ' + why : '')), v ? 'good' : 'warn');
    if (v) { kick(0); const cur = S.currentRecordId && S.runs[S.currentRecordId]; if (cur) schedulePrefetch(cur, { force: true, delay: 4000 }); }
  }
  function setLoggedOut(v) {
    if (S.loggedOut === v) return;
    S.loggedOut = v;
    log(null, v ? 'ESO logged you out. Held changes will push after you log back in.' : 'Logged in again.', v ? 'warn' : 'good');
    if (!v) kick(0);
  }
  async function probe() {
    S.lastProbeAt = Date.now();
    const res = await rawRequest({ method: 'GET', url: location.origin + PROBE_PATH, headers: headersFor(false), timeout: 8000 });
    const o = outcome(res);
    if (o === 'net') setOnline(false, 'ESO not reachable');
    else if (o === 'auth') { setOnline(true); setLoggedOut(true); }
    else { setOnline(true); setLoggedOut(false); }
    return o;
  }
  function anyHeld() { return Object.values(S.runs).some(needsPush); }
  setInterval(() => {
    const every = (anyHeld() || !S.online || S.loggedOut) ? S.settings.heldProbeSec : S.settings.probeSec;
    if (Date.now() - S.lastProbeAt >= every * 1000 - 50) probe().then(() => { if (S.online && !S.loggedOut && anyHeld()) kick(0); });
  }, 1000);
  window.addEventListener('online', () => { probe(); });
  window.addEventListener('offline', () => { setOnline(false, 'browser reports offline'); });

  // ------------------------------------------------------------------ push engine
  let kickTimer = null;
  function kick(delay) { clearTimeout(kickTimer); kickTimer = setTimeout(pushAll, delay == null ? 300 : delay); }
  async function pushAll() {
    if (S.pushing || S.loggedOut) return;
    if (!S.xsrf) return; // need the app's token; it arrives with the app's first request
    S.pushing = true; emit();
    try {
      for (const run of Object.values(S.runs)) {
        if (!needsPush(run)) continue;
        const ok = await pushRun(run);
        if (!ok) break;
      }
    } finally { S.pushing = false; emit(); }
  }
  async function sendBatch(run, targetId, batch) {
    const text = rewriteKeys(JSON.stringify(batch.ops), run.keyMap);
    return rawRequest({ method: 'POST', url: apiUrl(`/PatientCareRecords/${targetId}/autosave?scope=${encodeURIComponent(batch.scope)}`),
      headers: headersFor(true), body: text, timeout: 30000 });
  }
  function ack(run, batch, res) {
    batch.status = 'acked'; batch.ackedAt = Date.now();
    const j = tryJSON(res.text);
    batch.mappings = (j && Array.isArray(j.data)) ? j.data : [];
    applyMappings(run, batch.mappings);
    run.lastSavedAt = Date.now();
    settleRejected(run);
    scheduleValidate(run, 1000);
  }
  // A refused save stops counting once ESO has taken a later save of the same fields: ESO's own
  // screen saves again after an error, so the refusal no longer stands for anything missing. Only
  // the fields no later save carried stay refused (and a retry sends only those, never older values
  // over newer ones); a refusal with none left is dropped.
  function settleRejected(run) {
    if (!run.batches.some(b => b.status === 'rejected')) return 0;
    const addr = (op) => op && typeof op.address === 'string' ? rewriteKeys(op.address, run.keyMap) : null;
    const later = new Set();
    let settled = 0, trimmed = 0;
    for (let i = run.batches.length - 1; i >= 0; i--) {
      const b = run.batches[i];
      if (b.status === 'acked') { for (const op of b.ops || []) { const a = addr(op); if (a) later.add(a); } continue; }
      if (b.status !== 'rejected' || !Array.isArray(b.ops)) continue;
      const left = b.ops.filter(op => { const a = addr(op); return !a || !later.has(a); });
      if (left.length === b.ops.length) continue;
      if (left.length) { b.ops = left; trimmed++; continue; }
      b.status = 'dropped'; b.settled = true; settled++;
    }
    if (settled) log(run, `${settled} earlier refused change${settled === 1 ? ' was' : 's were'} saved again since; nothing is missing from ${settled === 1 ? 'it' : 'them'}.`, 'good');
    return settled + trimmed;
  }
  function reject(run, batch, res) {
    batch.status = 'rejected'; batch.error = summarize(res); batch.rejectedAt = Date.now();
    S.rejectedSeen = true;
    log(run, `ESO REJECTED a ${batch.scope} change (${batch.ops.length} field${batch.ops.length === 1 ? '' : 's'}): ${batch.error}`, 'error');
  }
  async function pushRun(run) {
    run.pushing = true;
    try {
      if (run.pendingCreate) {
        const res = await rawRequest({ method: 'POST', url: apiUrl('/PatientCareRecords'), headers: headersFor(true), body: run.pendingCreate.body, timeout: 30000 });
        const o = outcome(res);
        if (o === 'net') { setOnline(false); return false; }
        if (o === 'auth') { setLoggedOut(true); return false; }
        if (o !== 'ok') { log(run, 'ESO refused to create the run: ' + summarize(res), 'error'); run.pendingCreate = null; persist(run); return true; }
        const j = tryJSON(res.text);
        run.realId = j && j.data;
        run.keyMap[run.recordId] = run.realId;
        run.pendingCreate = null;
        log(run, 'Run created on ESO after signal returned.', 'good');
        await mapCrew(run, run.realId, run.crew);
        schedulePrefetch(run, { force: true, delay: 3000 });
        persist(run);
      }
      const target = run.realId || run.recordId;
      for (let i = 0; i < run.batches.length; i++) {
        const b = run.batches[i];
        if (b.status !== 'held') continue;
        const res = await sendBatch(run, target, b);
        const o = outcome(res);
        if (o === 'ok') { ack(run, b, res); persist(run); emit(); continue; }
        if (o === 'net' && !(b.synthetic && (b.attempts || 0) >= 2)) { b.attempts = (b.attempts || 0) + 1; setOnline(false, 'push failed'); return false; }
        if (o === 'auth') { setLoggedOut(true); return false; }
        if (b.synthetic) { b.status = 'dropped'; b.error = summarize(res); log(run, `ESO refused the copied vital, so it was dropped (${b.error}). Enter it by hand.`, 'error'); persist(run); emit(); continue; }
        reject(run, b, res); persist(run); emit();
      }
      for (const x of (run.sends || [])) {
        if (x.status !== 'held') continue;
        const res = await sendCall(target, x.kind);
        const o = outcome(res);
        if (o === 'net') { setOnline(false, 'send failed'); return false; }
        if (o === 'auth') { setLoggedOut(true); return false; }
        if (o === 'ok') { x.status = 'sent'; x.sentAt = Date.now(); if (x.kind === 'email') { run.emailedAt = Date.now(); post('persistEmailed', { pcrId: target, ts: run.emailedAt }); } log(run, `${x.kind === 'fax' ? 'Fax' : 'Email'} sent to ${x.destinationName || 'the destination'} now that signal is back.`, 'good'); }
        else { x.status = 'failed'; x.error = summarize(res); log(run, `ESO refused the ${x.kind} that was held: ${x.error}`, 'error'); }
        persist(run); emit(); scheduleUnsentScan(5000);
      }
      if (!hasHeld(run)) {
        const bad = run.batches.filter(b => b.status === 'rejected').length;
        log(run, bad ? `Pushed everything ESO would take for ${run.incidentNumber || 'this run'}; ${bad} change${bad === 1 ? '' : 's'} rejected (see above).` : `All changes for ${run.incidentNumber || 'this run'} are on ESO.`, bad ? 'warn' : 'good');
      }
      return true;
    } finally { run.pushing = false; }
  }

  // Crew rows get a fresh itemId per run; signatures and treatments reference them.
  async function mapCrew(run, targetId, oldCrew) {
    const res = await rawRequest({ method: 'GET', url: apiUrl(`/PatientCareRecords/${targetId}/Views/Incident?getMultiPatientData=true&getPcrHeaderData=true`), headers: headersFor(false), timeout: 30000 });
    if (outcome(res) !== 'ok') return;
    const j = tryJSON(res.text);
    const crew = j && j.data && j.data.model && Array.isArray(j.data.model.crew) ? j.data.model.crew : null;
    observeMeta(run, j);
    if (!crew) return;
    run.crew = crew;
    for (const old of (oldCrew || [])) {
      const match = crew.find(c => c && old && c.personnelId === old.personnelId);
      if (match && old.itemId && match.itemId && match.itemId !== old.itemId) run.keyMap[old.itemId] = match.itemId;
    }
  }

  // Restore everything recorded for sourceId into targetId (or a brand-new run when targetId is null).
  // Which tab a saved change belongs to. Scopes the app uses match the tab names; anything else
  // (e.g. the record header) travels with the Incident tab.
  const PAGE_SCOPES = ['incident', 'patient', 'vitals', 'flowchartTreatments', 'assessments', 'narrative', 'forms', 'billing', 'signatures'];
  function pageOf(scope) {
    const s = String(scope || '').toLowerCase();
    return PAGE_SCOPES.find(p => p.toLowerCase() === s) || 'incident';
  }
  // ---- What a run already held (the owner, 2026-12-30). "Push into the open run" replayed only the changes this browser
  // had recorded, so a run charted on another tablet pushed nothing: its signatures and its patient were on ESO, not here
  // ("simply saving anything to the browser that is in the run you're opening is enough ... we are simply adding what anyone
  // did"). The browser has each tab of a run it has opened (`run.views`), and reads them again from ESO when there is
  // signal. So before the recorded changes are replayed, what the source run holds on each page that is being pushed is
  // written into the target, the way ESO's own screens write it:
  //   - every plain field ESO's field list knows (a No is not written: only a Yes, a pick, a number, a text, a date), where
  //     the target does not already hold the same; the patient's name and the times included
  //   - the entries of the kinds ESO Save knows how to add (vitals, treatments, assessments with their findings, history,
  //     allergies, medications, belongings, signs, protocols, immunizations), each at its own time; one the recorded changes
  //     add themselves is left to them, and one put in from this run before is not put in twice (`tgt.pictured`)
  //   - a signature's pen strokes, only where the target has none (a signature is never written over)
  // Never: the run number, the crew list and any other list of a kind not known here (named in the log), attachments, and
  // ESO's own bookkeeping. What ESO refuses is left out and named, the rest goes (`saveOpsIsolating`).
  const PIC_NEVER = [
    /^(search|faxHistory|positiveIdProviderConfirm|m2m|pcrHeader|imports|demFilesGenerate|attachments|quickTreats)\./,
    /^incident\.response\.(incidentNumber|runNumber|unitCapabilityID|unitsLevelOfCareID)$/,
    /^narrative\.clinicalImpression\.protocolAgeCategoryId$/, /^narrative\.supportingSignsAndSymptoms\b/, /^assessments\.assessments\b/,
    /^(patient\.demographics\.(weightKg|heightFtComponent|heightInComponent)|forms\.specialtyForms\.lams\.strokeScore)$/, // ESO's own to work out: refused when sent (2026-12-04)
    /\.(itemId|mobileToMobile|softDeleted|fileId|imageType|version)$/,
  ];
  const PIC_META = new Set(['itemId', 'mobileToMobile', 'softDeleted', 'fileId', 'imageType', 'version', 'summary', 'treatmentName']);
  const PIC_VITAL_COMPUTED = /shockIndex|temperatureC$|etCO2mmHg|etCO2Percentage|etCO2kPa|coDecimal|patientSide|patientPosture|glascowComaTotalScore|revisedTrauma/; // ESO works these out itself (the same list the templates leave out)
  const PIC_FIRST = /^incident\.disposition\.(unitDispositionItemID|patientEvaluationCareDispositionItemID|crewDispositionItemID|transportDispositionItemID)$/;
  // each kind of entry is added under the reference and the type ESO's own screens add it with (recorded; the same table the templates use)
  const PIC_ROOT_REF = { 'vitals.vitalSigns': 'VITALSIGN', 'flowchartTreatments.treatments': 'FLOWCHARTTREATMENT', 'assessments.assessmentsV2': 'ASSESSMENT2', 'patient.patientMedicalHistories': 'PATIENTMEDICALHISTORY', 'patient.patientAllergies': 'PATIENTALLERGIES', 'patient.patientMedications': 'PATIENTMEDICATIONS', 'patient.patientPersonalItems': 'PATIENTPERSONALITEMS', 'narrative.supportingSignsAndSymptomsEnhanced.signsAndSymptomsEnhanced': 'SIGNSANDSYMPTOMSENHANCED', 'narrative.clinicalImpression.protocolsUsed.items': 'PROTOCOLSUSED', 'patient.patientImmunizations.items': 'PATIENTIMMUNIZATIONS' };
  const picRootType = (kind) => ['history', 'allergy', 'medication', 'belonging'].includes(kind) ? 'fieldGroup' : ['protocol', 'immunization'].includes(kind) ? 'collection' : 'collectionWithData';
  const picRows = (raw) => Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.entries(raw).map(([k, x]) => (x && typeof x === 'object' ? { itemId: k, ...x } : null)) : []);
  const picCoerce = (v, t) => t === 'string' || t === 'phone' || t === 'ssn' ? String(v) : t === 'integer' && typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)) ? Number(v) : v;
  const picStamp = (v) => { const t = String(v == null ? '' : v); if (/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/.test(t)) return t; const d = t ? new Date(t) : null; return d && !isNaN(d.getTime()) && d.getFullYear() > 1990 ? fmtEsoLocal(d) : esoNow(); };
  async function pictureInto(src, tgt, wanted) {
    const fc = S.fcAll;
    if (!fc || !fc.size) { log(tgt, `What ${src.incidentNumber || 'the other run'} already held was not put in: ESO's field list has not been seen since this page was opened. Reload the page, then push again.`, 'warn'); return; }
    // entries the recorded changes add themselves: by the id they were sent under, the id ESO gave, and what was picked
    const own = new Set();
    for (const b of src.batches) { if (b.status === 'dropped') continue; for (const op of (b.ops || [])) { const m = op && op.verb === 'ADD' && op.isComplexType && /\.\['([^']+)'\]$/.exec(op.address || ''); if (!m) continue; own.add(m[1]); if (op.value && typeof op.value === 'object' && op.value.itemId != null) own.add(String(op.value.itemId)); } }
    for (const b of src.batches) for (const m of (b.mappings || [])) { if (!m) continue; if (own.has(String(m.originalKey))) own.add(String(m.newKey)); else if (own.has(String(m.newKey))) own.add(String(m.originalKey)); }
    for (const [k, v] of Object.entries(src.keyMap || {})) { if (own.has(String(k))) own.add(String(v)); else if (own.has(String(v))) own.add(String(k)); }
    tgt.pictured = tgt.pictured || {};
    const seen = tgt.pictured[src.realId || src.recordId] = tgt.pictured[src.realId || src.recordId] || {};
    const order = new Map([...fc.keys()].map((a, i) => [a, i]));
    const rank = (op) => (PIC_FIRST.test(op.address) ? -1e6 : 0) + (op.dataType === 'multiselect' ? 1e6 : 0) + (order.has(op.address.replace(/\.\['[^']*'\]$/, '')) ? order.get(op.address.replace(/\.\['[^']*'\]$/, '')) : 5e5);
    const from = src.incidentNumber || 'the other run';
    let nf = 0, ni = 0, ns = 0, held = false; const left = new Set(), refusedAll = [], pages = [];
    for (const sc of SCOPE_ORDER) {
      if (wanted && !wanted.has(sc)) continue;
      const view = RUN_VIEWS[sc]; if (!view) continue;
      const q = sc === 'assessments' ? '?getAssessmentListsData=true' : '';
      let m = null, tm = null;
      try { m = await currentModel(src, view, q); } catch (e) { m = null; }
      if (!m) continue;
      try { tm = await currentModel(tgt, view, q); } catch (e) { tm = null; }
      const plain = [], sigs = [], entries = [], added = [];
      const itemRoots = Object.keys(CATALOG_ITEMS).filter(r => r.startsWith(sc + '.'));
      const items = (root, raw, traw) => {
        const kind = CATALOG_ITEMS[root], rref = PIC_ROOT_REF[root] || (fc.get(root) || {}).r; if (!rref) { left.add(root); return; }
        const trows = picRows(traw);
        for (const row of picRows(raw)) {
          if (!row || row.softDeleted === true || row.itemId == null) continue;
          const id = String(row.itemId), mark = `${root}:${id}`;
          if (own.has(id) || seen[mark]) continue;
          const picked = ['history', 'allergy', 'medication', 'belonging'].includes(kind);
          let init;
          switch (kind) {
            case 'vital': init = { vitalSignDateTime: row.vitalSignDateTime }; break;
            case 'treatment': init = { flowchartTreatmentRegistryId: row.flowchartTreatmentRegistryId, treatmentDate: row.treatmentDate }; break;
            case 'assessment': init = { assessmentDate: row.assessmentDate, assessmentTime: row.assessmentTime || row.assessmentDate }; break;
            case 'history': case 'allergy': case 'medication': case 'belonging': init = { itemId: row.itemId }; break;
            case 'sign': init = { primaryId: row.primaryId, signId: row.signId, isPrimary: row.isPrimary !== false }; break;
            default: init = {};
          }
          if (Object.values(init).some(x => x === null || x === undefined || x === '')) { left.add(`${root} (an entry with no ${Object.keys(init).find(k => init[k] == null || init[k] === '')})`); continue; }
          if (picked && trows.some(t => t && t.softDeleted !== true && String(t.itemId) === id)) { seen[mark] = 1; continue; } // the run has that one already
          const key = uuid(), base = `${root}.['${key}']`;
          const one = [{ verb: 'ADD', address: base, fieldRef: rref, value: init, dataType: picRootType(kind), isComplexType: true }];
          const iw = (obj, rel) => {
            for (const [k, v] of Object.entries(obj)) {
              if (v === null || v === undefined || v === '') continue;
              if (!rel && (PIC_META.has(k) || k in init)) continue;
              const p = rel ? rel + '.' + k : k, def = fc.get(`${root}.${p}`);
              if (kind === 'vital' && PIC_VITAL_COMPUTED.test(p)) continue;
              if (kind === 'assessment' && p === 'findings') { for (const fd of picRows(v)) if (fd && fd.findingId && fd.findingLocationId) one.push({ verb: 'ADD', address: `${base}.findings.['${uuid()}']`, fieldRef: 'ASSESSMENT2FINDINGS', value: { findingId: fd.findingId, findingLocationId: fd.findingLocationId, present: fd.present !== false }, dataType: 'binary', isComplexType: true }); continue; }
              if (Array.isArray(v)) {
                if (v.some(el => el && typeof el === 'object')) { if (def && v.length) left.add(`${root}.${p}`); continue; }
                if (!def) continue;
                for (const el of v) if (el !== null && el !== '') one.push({ verb: 'ADD', address: `${base}.${p}.['${el}']`, fieldRef: def.r, value: el, dataType: 'multiselect' });
                continue;
              }
              if (typeof v === 'object') { if (def && (def.t === 'collection' || def.t === 'collectionWithData')) { if (Object.keys(v).length) left.add(`${root}.${p}`); continue; } if (def && (def.t === 'strokes' || def.t === 'binary')) continue; iw(v, p); continue; }
              if (!def || ['fieldGroup', 'collection', 'collectionWithData', 'binary', 'strokes'].includes(def.t)) continue;
              if (def.t === 'boolean' && v !== true) continue;
              if (def.t === 'multiselect') one.push({ verb: 'ADD', address: `${base}.${p}.['${v}']`, fieldRef: def.r, value: v, dataType: 'multiselect' });
              else one.push({ verb: 'EDIT', address: `${base}.${p}`, fieldRef: def.r, value: picCoerce(v, def.t), dataType: def.t });
            }
          };
          iw(row, '');
          entries.push(...one); added.push({ mark, id, key });
        }
      };
      const walk = (obj, path, tobj) => {
        for (const [k, v] of Object.entries(obj)) {
          if (v === null || v === undefined || v === '') continue;
          const a = `${path}.${k}`;
          if (PIC_NEVER.some(re => re.test(a))) continue;
          const tv = tobj && typeof tobj === 'object' && !Array.isArray(tobj) ? tobj[k] : undefined;
          if (itemRoots.includes(a)) { items(a, v, tv); continue; }
          const def = fc.get(a);
          if (def && def.t === 'strokes') { // a signature: the pen strokes as ESO holds them, with the time they were put there (ESO's own save of one, recorded)
            const st = Array.isArray(v) ? v : (v && typeof v === 'object' ? v.strokes : null); if (!Array.isArray(st) || !st.length) continue;
            const tk = Array.isArray(tv) ? tv : (tv && typeof tv === 'object' ? tv.strokes : null); if (Array.isArray(tk) && tk.length) continue; // signed on the target already: never written over
            sigs.push({ verb: 'EDIT', address: a, fieldRef: def.r, value: { strokes: st, signTimestamp: picStamp((!Array.isArray(v) && v.signTimestamp) || obj.timestamp || obj.signTimestamp) }, dataType: 'strokes', isComplexType: true });
            continue;
          }
          if (Array.isArray(v)) {
            if (!v.length) continue;
            if (v.some(el => el && typeof el === 'object')) { if (def) left.add(a); continue; } // a list of a kind not known here
            if (!def) continue;
            const have = new Set((Array.isArray(tv) ? tv : []).map(String));
            for (const el of v) if (el !== null && el !== '' && !have.has(String(el))) plain.push({ verb: 'ADD', address: `${a}.['${el}']`, fieldRef: def.r, value: el, dataType: 'multiselect' });
            continue;
          }
          if (typeof v === 'object') {
            if (def && (def.t === 'collection' || def.t === 'collectionWithData')) { if (Object.keys(v).length) left.add(a); continue; }
            if (def && def.t === 'binary') continue;
            walk(v, a, tv); continue;
          }
          if (!def || ['fieldGroup', 'collection', 'collectionWithData', 'binary', 'strokes'].includes(def.t)) continue;
          if (def.t === 'boolean' && v !== true) continue;
          if (tv !== undefined && tv !== null && String(tv) === String(v)) continue; // the run holds that already
          if (def.t === 'multiselect') plain.push({ verb: 'ADD', address: `${a}.['${v}']`, fieldRef: def.r, value: v, dataType: 'multiselect' });
          else plain.push({ verb: 'EDIT', address: a, fieldRef: def.r, value: picCoerce(v, def.t), dataType: def.t });
        }
      };
      walk(m, sc, tm);
      plain.sort((x, y) => rank(x) - rank(y));
      const ops = plain.concat(sigs, entries);
      if (!ops.length) continue;
      const r = await saveOpsIsolating(tgt, sc, ops, `what ${from} held on the ${sc} tab`, 'picture');
      if (!r.ok) { log(tgt, `What ${from} already held on the ${sc} tab could not be put in. ${r.error || ''}`, 'error'); continue; }
      if (r.held) held = true;
      const bad = new Set(r.refused.map(x => x.op));
      for (const x of r.refused) { refusedAll.push(x.op.address); log(tgt, `From ${from}: ESO would not take ${x.op.address.replace(/\.\['[^']*'\]/g, '')} on the ${sc} tab: ${x.error}. Left out.`, 'warn'); }
      { const took = ops.filter(op => !bad.has(op)); noteTimes(tgt, took); }
      // an entry that went in is not put in again by a second push, and a recorded change to it finds it under its new id
      for (const e of added) { const base = entries.find(op => op.verb === 'ADD' && op.isComplexType && op.address.endsWith(`['${e.key}']`)); if (base && bad.has(base)) continue; seen[e.mark] = 1; if (e.id !== e.key && !tgt.keyMap[e.id]) tgt.keyMap[e.id] = e.key; ni++; }
      nf += plain.filter(op => !bad.has(op)).length; ns += sigs.filter(op => !bad.has(op)).length; pages.push(sc);
      persist(tgt);
    }
    const bits = [nf ? `${nf} field${nf === 1 ? '' : 's'}` : '', ni ? `${ni} entr${ni === 1 ? 'y' : 'ies'}` : '', ns ? `${ns} signature${ns === 1 ? '' : 's'}` : ''].filter(Boolean);
    log(tgt, bits.length ? `From what ${from} already held (${pages.join(', ')}): ${bits.join(', ')} put in${held ? ', held until ESO answers' : ''}${refusedAll.length ? `; ${refusedAll.length} refused by ESO and left out` : ''}.${left.size ? ` Not copied, because ESO Save does not know how to add them: ${[...left].slice(0, 12).join(', ')}${left.size > 12 ? ' and more' : ''}.` : ''}` : `What ${from} already held: nothing that this run does not hold already${left.size ? ` (not copied, because ESO Save does not know how to add them: ${[...left].slice(0, 12).join(', ')})` : ''}.`, refusedAll.length ? 'warn' : 'good');
    emit();
  }
  // `hand`: only what was put in on ESO's own pages (not what a template, the Quick PCR or a facesheet wrote), and never the
  // run's number: a run kept as the baseline for test calls, pulled into another
  async function restoreInto(sourceId, targetId, pages, hand) {
    const src = S.runs[sourceId];
    if (!src) return;
    const wanted = Array.isArray(pages) && pages.length ? new Set(pages) : null; // null = every page
    if (!S.xsrf) { log(src, 'Open any ESO page first so the extension can see your session, then try again.', 'warn'); return; }
    let created = false;
    if (!targetId) {
      const res = await rawRequest({ method: 'POST', url: apiUrl('/PatientCareRecords'), headers: headersFor(true),
        body: JSON.stringify({ createdDateTime: fmtEsoDate(new Date()) }), timeout: 30000 });
      const o = outcome(res);
      if (o !== 'ok') { log(src, 'Could not create a new run: ' + (o === 'net' ? 'no signal' : summarize(res)), 'error'); if (o === 'net') setOnline(false); if (o === 'auth') setLoggedOut(true); return; }
      targetId = tryJSON(res.text).data;
      created = true;
    }
    if (targetId === sourceId) { log(src, 'Pushing this run back into itself.', 'info'); }
    const tgt = getRun(targetId);
    tgt.restoredFrom = sourceId;
    if (targetId !== sourceId) {
      for (const b of src.batches) for (const m of (b.mappings || [])) if (m.newKey && m.originalKey) tgt.keyMap[m.newKey] = m.originalKey;
      await mapCrew(tgt, targetId, src.crew);
      // what the run already held, before the changes recorded here are laid over it (not for the test baseline, which is
      // only what was put in by hand)
      if (!hand && !tgt.locked) { try { await pictureInto(src, tgt, wanted); } catch (e) { log(tgt, `What ${src.incidentNumber || 'the other run'} already held could not be put in: ${String(e && e.message || e).slice(0, 200)}. The changes recorded on this device are still pushed.`, 'warn'); } }
    }
    let n = 0;
    // the run number goes with the push when the Incident page does: a number the source got from
    // ESO (a CAD import) is written as the one save the recorded changes do not carry
    const carriesNumber = src.batches.some(b => b.status !== 'dropped' && Array.isArray(b.ops) && b.ops.some(op => op && op.address === 'incident.response.incidentNumber'));
    const num = src.incidentNumber && !/^PENDING/i.test(src.incidentNumber) ? src.incidentNumber : null;
    // (a run that was only opened here, with nothing recorded, never gives its number: that push is of what another crew
    // charted into a run that has a number of its own, and a wrong number pulls the wrong call's times)
    if (num && !hand && !carriesNumber && targetId !== sourceId && (!wanted || wanted.has('incident')) && src.batches.some(b => b.status !== 'dropped')) {
      tgt.batches.push({ seq: tgt.nextSeq++, ts: Date.now(), origTs: Date.now(), scope: 'incident', ops: [{ verb: 'EDIT', address: 'incident.response.incidentNumber', fieldRef: 'INCIDENTNUMBER', value: num, dataType: 'string' }], status: 'held', attempts: 0, restored: true });
      n++;
    }
    for (const b of src.batches) {
      if (b.status === 'dropped') continue;
      if (wanted && !wanted.has(pageOf(b.scope))) continue;
      if (hand && b.synthetic) continue;
      const ops = hand && Array.isArray(b.ops) ? b.ops.filter(op => !(op && op.address === 'incident.response.incidentNumber')) : b.ops;
      if (hand && Array.isArray(ops) && !ops.length) continue;
      tgt.batches.push({ seq: tgt.nextSeq++, ts: Date.now(), origTs: b.ts, scope: b.scope, ops, status: 'held', attempts: 0, restored: true });
      n++;
    }
    if (targetId !== sourceId) for (const b of tgt.batches) if (b.restored && Array.isArray(b.ops)) noteIncidentNumber(tgt, b.ops);
    persist(tgt);
    const pagesTxt = wanted ? ` (pages: ${[...wanted].join(', ')})` : ' (every page)';
    log(tgt, `${created ? 'Created a NEW run and queued' : 'Queued'} ${n} saved change${n === 1 ? '' : 's'} from ${src.incidentNumber || sourceId}${pagesTxt} ` +
      `into ${tgt.incidentNumber || (created ? 'the new run' : 'this run')}. Pushing now. ` +
      (created ? 'Open the new run from the records list when it finishes.' : 'Switch tabs to see the restored fields.'), 'good');
    kick(0);
  }

  // ------------------------------------------------------------------ observing responses
  function observeMeta(run, j) {
    if (!j || typeof j !== 'object') return;
    const meta = j.meta;
    if (meta && typeof meta.state === 'string') {
      run.state = meta.state;
      const locked = meta.state.toLowerCase() !== 'draft';
      setLocked(run, locked);
    }
    // who is signed in to ESO: every view carries the login's name. A run belongs to the login
    // that first worked it on this device.
    const who = meta && meta.user && typeof meta.user.fullName === 'string' ? meta.user.fullName.trim() : '';
    if (who && !meta.esosaveOffline && !meta.esosaveSynthesized) {
      const pid = typeof meta.user.agencyPersonId === 'string' ? meta.user.agencyPersonId : null;
      if (S.user !== who || S.userId !== pid) { S.user = who; S.userId = pid; emit(); }
      if (!run.owner) { run.owner = who; persist(run); emit(); }
    }
    const model = j.data && j.data.model;
    const num = (model && (model.incidentNumber || (model.response && model.response.incidentNumber))) || null;
    if (num && run.incidentNumber !== num) { run.incidentNumber = num; persist(run); emit(); }
    if (model && model.incidentTimes && typeof model.incidentTimes === 'object') {
      const t = {}, d = {};
      for (const [k, v] of Object.entries(model.incidentTimes)) {
        if (/Time$/.test(k)) { t[k] = v == null ? null : hhmm(v); if (mdy(v)) d[k.replace(/Time$/, 'Date')] = mdy(v); }
        else if (/Date$/.test(k) && mdy(v)) d[k] = mdy(v);
      }
      if (JSON.stringify(t) !== JSON.stringify(run.times || {}) || JSON.stringify(d) !== JSON.stringify(run.dates || {})) { run.times = t; run.dates = d; emit(); }
    }
    const patients = j.data && j.data.optionalData && j.data.optionalData.patients;
    if (Array.isArray(patients)) {
      const me = patients.find(p => p && p.patientCareRecordId === (run.realId || run.recordId));
      if (me && typeof me.isLocked === 'boolean') setLocked(run, me.isLocked);
    }
    if (model && Array.isArray(model.crew) && model.crew.length && model.crew[0] && 'personnelId' in model.crew[0]) run.crew = model.crew;
  }
  // ESO stores a call time as "01/01/1890 13:05:00": only the clock part means anything.
  // the day of one of ESO's dates ("09/15/2026 14:02:00"), when it is a real one (a bare time carries 1890)
  function mdy(v) { const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(v == null ? '' : v)); return m && Number(m[3]) > 1950 ? `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3]}` : null; }
  function hhmm(v) { const m = /(\d{1,2}):(\d{2})(?::\d{2})?\s*$/.exec(String(v)); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null; }
  const TIME_ADDR_RE = /^incident\.incidentTimes\.(\w+Time)$/;
  const DATE_ADDR_RE = /^incident\.incidentTimes\.(\w+Date)$/;
  function noteTimes(run, ops) {
    let changed = false;
    for (const op of ops) {
      const dm = DATE_ADDR_RE.exec(op.address || '');
      if (dm && op.verb !== 'ADD') { run.dates = run.dates || {}; const dv = op.verb === 'DELETE' ? null : mdy(op.value); if (run.dates[dm[1]] !== dv) { run.dates[dm[1]] = dv; changed = true; } continue; }
      const m = TIME_ADDR_RE.exec(op.address || '');
      if (!m || op.verb === 'ADD') continue;
      const v = op.verb === 'DELETE' || op.value == null ? null : hhmm(op.value);
      run.times = run.times || {};
      if (run.times[m[1]] !== v) { run.times[m[1]] = v; changed = true; }
    }
    if (changed) emit();
  }
  // What the Patient and Narrative tabs hold, for the quick buttons: which history items are on
  // the run and which acuity is set. Read from the served tab, then kept current from the app's
  // own saves (and the extension's held ones).
  function noteLists(run, view, j) {
    const model = j && j.data && j.data.model;
    if (!model) return;
    if (view === 'Patient') {
      run.lists = run.lists || {};
      const ids = (a) => Array.isArray(a) ? a.map(x => x && x.itemId).filter(x => x != null) : [];
      if (Array.isArray(model.patientMedicalHistories)) run.lists.histories = ids(model.patientMedicalHistories);
      if (Array.isArray(model.patientMedications)) run.lists.meds = ids(model.patientMedications);
      if (Array.isArray(model.patientAllergies)) run.lists.allergies = ids(model.patientAllergies);
      run.lists.historyNone = model.patientHistoriesPertinentNegativeId || null;
    }
    if (view === 'Narrative' && model.patientComplaint) {
      run.lists = run.lists || {};
      run.lists.initialAcuity = model.patientComplaint.initialPatientAcuityId || null;
      run.lists.finalAcuity = model.patientComplaint.finalPatientAcuityId || null;
    }
    if (view === 'Narrative' && model.patientTransport) {
      run.lists = run.lists || {};
      for (const k of TRANSPORT_KEYS) run.lists[k] = Array.isArray(model.patientTransport[k]) ? model.patientTransport[k].map(Number) : [];
    }
    if (view === 'Narrative' && model.injuries) {
      run.lists = run.lists || {};
      run.lists.mechanismOfInjuryIds = Array.isArray(model.injuries.mechanismOfInjuryIds) ? model.injuries.mechanismOfInjuryIds.map(Number) : [];
    }
  }
  const TRANSPORT_KEYS = ['howPatientWasMovedToStretcherIds', 'patientMovedFromSceneToAmbulanceMethodIds', 'patientMovedFromAmbulanceToDestinationMethodIds', 'patientPositionDuringTransportIds'];
  const TRANSPORT_ADDR_RE = /^narrative\.(?:patientTransport|injuries)\.(\w+Ids)\.\['(\d+)'\]$/;
  const LIST_ADDR_RE = /^patient\.(patientMedicalHistories|patientMedications|patientAllergies)\.\['(\d+)'\]$/;
  const LIST_KEY = { patientMedicalHistories: 'histories', patientMedications: 'meds', patientAllergies: 'allergies' };
  const CREW_ADDR_RE = /^incident\.crew\.\['([^']+)'\]$/;
  function noteListOps(run, ops) {
    let changed = false;
    for (const op of ops) {
      // a role put on or taken off a crew member (ESO's own save, or the Quick PCR's): the run's crew follows
      const ro = /^incident\.crew\.\['([^']+)'\]\.roleIds\.\['([^']+)'\]$/.exec(op.address || '');
      if (ro) {
        const row = (run.crew || []).find(x => x && x.itemId === ro[1]);
        if (row) { const have = (Array.isArray(row.roleIds) ? row.roleIds : []).map(String); if (op.verb === 'ADD' && !have.includes(ro[2])) { row.roleIds = have.concat([ro[2]]).map(x => (/^\d+$/.test(x) ? Number(x) : x)); changed = true; } if (op.verb === 'DELETE' && have.includes(ro[2])) { row.roleIds = have.filter(x => x !== ro[2]).map(x => (/^\d+$/.test(x) ? Number(x) : x)); changed = true; } }
        continue;
      }
      const c = CREW_ADDR_RE.exec(op.address || '');
      if (c) {
        run.crew = run.crew || [];
        if (op.verb === 'ADD' && op.value && typeof op.value === 'object' && op.value.personnelId && !run.crew.some(x => x && x.itemId === c[1])) { run.crew.push({ itemId: c[1], ...op.value }); changed = true; }
        if (op.verb === 'DELETE' && run.crew.some(x => x && x.itemId === c[1])) { run.crew = run.crew.filter(x => !(x && x.itemId === c[1])); changed = true; }
        continue;
      }
      const m = LIST_ADDR_RE.exec(op.address || '');
      if (m) {
        const k = LIST_KEY[m[1]];
        run.lists = run.lists || {}; run.lists[k] = run.lists[k] || [];
        const id = Number(m[2]);
        if (op.verb === 'ADD' && !run.lists[k].includes(id)) { run.lists[k].push(id); changed = true; }
        if (op.verb === 'DELETE' && run.lists[k].includes(id)) { run.lists[k] = run.lists[k].filter(x => x !== id); changed = true; }
        continue;
      }
      const t = TRANSPORT_ADDR_RE.exec(op.address || '');
      if (t && (TRANSPORT_KEYS.includes(t[1]) || t[1] === 'mechanismOfInjuryIds')) {
        run.lists = run.lists || {}; run.lists[t[1]] = run.lists[t[1]] || [];
        const id = Number(t[2]);
        if (op.verb === 'ADD' && !run.lists[t[1]].includes(id)) { run.lists[t[1]].push(id); changed = true; }
        if (op.verb === 'DELETE' && run.lists[t[1]].includes(id)) { run.lists[t[1]] = run.lists[t[1]].filter(x => x !== id); changed = true; }
        continue;
      }
      if (op.address === 'narrative.patientComplaint.initialPatientAcuityId') { run.lists = run.lists || {}; run.lists.initialAcuity = op.value == null ? null : op.value; changed = true; }
      if (op.address === 'narrative.patientComplaint.finalPatientAcuityId') { run.lists = run.lists || {}; run.lists.finalAcuity = op.value == null ? null : op.value; changed = true; }
      if (op.address === 'patient.patientHistoriesPertinentNegativeId') { run.lists = run.lists || {}; run.lists.historyNone = op.value == null ? null : op.value; changed = true; }
    }
    if (changed) emit();
  }
  function setLocked(run, locked) {
    if (locked && !run.locked) { run.locked = true; run.lockedAt = Date.now(); log(run, `Run ${run.incidentNumber || ''} is locked. It will be cleared from this device${Number(S.settings.purgeHoursAfterLock) ? ' after ' + S.settings.purgeHoursAfterLock + ' hour(s)' : ' now'}.`, 'good'); }
    else if (!locked && run.locked) { run.locked = false; run.lockedAt = null; log(run, 'Run unlocked again.', 'info'); }
  }

  // ------------------------------------------------------------------ request classification
  // "Don't use ESO Save" (the login's own setting): the app's requests pass straight through,
  // nothing is recorded or held, no prompt, no scan, no outline. Changes held before stay in the
  // queue and still push, since they are real saves.
  const off = () => !!(S.settings && S.settings.optOut === true) || S.orgBlocked === true; // (or this ESO is another organization's: see `org`)
  function classify(method, url) {
    let u;
    try { u = new URL(url, location.href); } catch { return null; }
    if (u.origin !== location.origin) return null;
    const path = u.pathname.replace(/\/{2,}/g, '/');
    if (!API_PREFIX_RE.test(path)) return null;
    const rest = path.replace(API_PREFIX_RE, '');
    // The organization this ESO is signed in to: the id in the address ESO loads the agency's own setup from. It is the same
    // for everyone of the agency (seen for two people, across ESO versions, 2026-12), and it is in the address with no
    // signal too. The card side decides what to do with it (`org` in the agency's settings).
    { const o = /^configurationBundle\/([0-9a-f]{8}-[0-9a-f-]{27})\//i.exec(rest); if (o && S.org !== o[1].toLowerCase()) { S.org = o[1].toLowerCase(); try { emit(); } catch (e) { /* not started yet */ } } }
    const m = method.toUpperCase();
    const rec = /^PatientCareRecords(?:\/([^/]+))?(?:\/(.*))?$/i.exec(rest);
    if (rec) {
      const id = rec[1], tail = rec[2] || '';
      if (!id) return m === 'POST' ? { type: 'create', path, query: u.search } : { type: 'other', path };
      if (/^autosave$/i.test(tail) && m === 'POST') return { type: 'autosave', recordId: id, scope: u.searchParams.get('scope') || 'unknown', path, query: u.search };
      const v = /^Views\/([^/?]+)$/i.exec(tail);
      if (v && m === 'GET') return { type: 'view', recordId: id, view: v[1], path, query: u.search };
      if (/^Validate$/i.test(tail) && m === 'GET') return { type: 'validate', recordId: id, path, query: u.search };
      return { type: 'record', recordId: id, tail, method: m, path, query: u.search };
    }
    return { type: 'other', path };
  }
  // ------------------------------------------------------------------ the records list, asked from ESO Save's own bar (0.20.0)
  // The bar on ESO's list page (content.js, `listBar`) keeps what it asks for where this side can read it the moment ESO asks
  // for its list: `esosave.listPref` (the dates, the statuses, Deleted: the person's own, also kept in the agency's table) and
  // `esosave.listText` (what is searched for: this tab only, never the table: it can be a patient's name). ESO's own request
  // then goes with the bar's dates and filters in place of ESO's, so the runs show in ESO's own list, with everything that can
  // be done to them there. With nothing set on the bar, ESO's request goes as ESO made it.
  const LIST_FROM = '12/15/2025'; // the agency's first day on ESO: with no dates, a search goes from here to five days ahead
  const LIST_NAMES = { status: /^Status$/i, deleted: /^Deleted$/i, incident: /^Incident Number$/i, provider: /^Provider$/i, last: /^Patient Last Name$/i, dob: /^Patient Date of Birth$/i };
  // How ESO names each filter in its own request (captures of 2026-12-15). ESO's bundle carries the name with each filter
  // (`listLearnBundle`), and that is what is used: this table is only for a bundle not seen yet. Seen in ESO's own requests:
  // Status (a list of ids) and Incident Number (text, under id 5). Deleted (one id) works as sent. Provider (a list of person
  // ids) and a date of birth's wording are from the kind of control ESO shows, not from a request.
  const LIST_REF = { status: 'PCRSEARCHSTATUS', deleted: 'PCRSEARCHDELETED', provider: 'PCRSEARCHPROVIDER', last: 'PCRSEARCHPATIENTLASTNAME', incident: 'PCRSEARCHINCIDENTNUMBER', dob: 'PCRSEARCHPATIENTDOB' };
  const LIST_ARR = { status: true, provider: true, deleted: false, last: false, incident: false, dob: false };
  const listRead = (k, session) => { try { const t = (session ? sessionStorage : localStorage).getItem(k); return t ? JSON.parse(t) : null; } catch (e) { return null; } };
  // What is typed in the bar's box does not outlive a refresh of the page (the owner, 2026-12-15: the filters are kept, not the
  // box); it is kept only through the reload the bar itself makes to show a search (`listGo` leaves a note for that).
  try { const keep = Number(listRead('esosave.listKeep', true) || 0); sessionStorage.removeItem('esosave.listKeep'); if (!(keep && Date.now() - keep < 60000)) sessionStorage.removeItem('esosave.listText'); } catch (e) { /* this page only */ }
  const listDefs = () => S.listDefs || (S.listDefs = listRead('esosave.listDefs') || {});
  const listKeep = () => { try { localStorage.setItem('esosave.listDefs', JSON.stringify(S.listDefs || {})); } catch (e) { /* kept for this page only */ } };
  const esoDay = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
  const isoToEso = (t) => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(t || '')); return m ? `${m[2]}/${m[3]}/${m[1]}` : ''; };
  // ESO's own filters by the names ESO shows for them, with the id each goes under; the statuses and the Deleted choices
  function listLearnBundle(vals) {
    const F = vals('UDL.PCRSEARCHFILTER'); if (!F.length) return;
    const D = { ...listDefs(), at: Date.now() }, name = (x) => String((x && x.itemName) || '').trim();
    for (const [k, re] of Object.entries(LIST_NAMES)) { const it = F.find(x => x && re.test(name(x))); if (!it) { delete D[k]; continue; }
      const refs = Object.entries(it).filter(([p, v]) => typeof v === 'string' && /^PCRSEARCH[A-Z0-9_]+$/.test(v)).sort((a, b) => (/fieldref/i.test(b[0]) ? 1 : 0) - (/fieldref/i.test(a[0]) ? 1 : 0));
      D[k] = { itemId: it.itemId, ...(refs.length ? { fieldRef: refs[0][1] } : {}) }; }
    D.statuses = vals('UDL.PCRSEARCHSTATUS').filter(x => x && x.itemId != null).map(x => ({ id: x.itemId, n: name(x) }));
    D.deletedList = vals('UDL.PCRSEARCHDELETED').filter(x => x && x.itemId != null).map(x => ({ id: x.itemId, n: name(x) }));
    S.listDefs = D; listKeep();
  }
  // how ESO itself sends one of those filters (seen whenever ESO's own Filters panel is used with it): its reference and whether the value is a list
  function listLearn(b) {
    const D = listDefs(); let changed = false;
    for (const f of (Array.isArray(b.filters) ? b.filters : [])) { if (!f || f.itemId == null || typeof f.fieldRef !== 'string') continue;
      const k = Object.keys(LIST_NAMES).find(x => D[x] && D[x].itemId === f.itemId) || (f.fieldRef === 'PCRSEARCHSTATUS' ? 'status' : null); if (!k) continue;
      const v = Array.isArray(f.value) ? f.value[0] : f.value, sh = { fieldRef: f.fieldRef, arr: Array.isArray(f.value), t: typeof v }, was = (D.shapes || {})[k];
      if (!was || was.fieldRef !== sh.fieldRef || was.arr !== sh.arr || (v !== undefined && was.t !== sh.t)) { D.shapes = { ...(D.shapes || {}), [k]: sh }; if (!D[k]) D[k] = { itemId: f.itemId }; changed = true; } }
    if (changed) { S.listDefs = D; listKeep(); }
  }
  // what the bar asks for; null when it asks for nothing (or the bar is turned off)
  function listWant() {
    if (off() || (S.settings && S.settings.listSearch === false)) return null;
    const p = listRead('esosave.listPref') || {}, t = listRead('esosave.listText', true) || {};
    const by = ['incident', 'provider', 'last', 'dob'].includes(t.by) ? t.by : 'incident', val = by === 'provider' ? String(t.id || '') : by === 'dob' ? isoToEso(t.text) : String(t.text || '').trim();
    const w = { from: isoToEso(p.from), to: isoToEso(p.to), draft: p.draft === true, locked: p.locked === true, deleted: p.deleted === true, by, val };
    return w.from || w.to || w.draft || w.locked || w.deleted || w.val ? w : null;
  }
  // ESO's own question with the bar's in its place; null when the bar asks for nothing, or for something this ESO's filters are not known for
  function listRewrite(b) {
    const w = listWant(); if (!w) { if (S.listBad) { S.listBad = null; emit(); } return null; }
    const sig = JSON.stringify(w); if (S.listBad && S.listBad.sig === sig) return null; // ESO would not take this one: not asked again until the bar is changed
    const D = listDefs(), shapes = D.shapes || {}, mine = [], miss = []; let fs = (Array.isArray(b.filters) ? b.filters : []).slice();
    const put = (key, one) => { const d = D[key], sh = shapes[key] || {}, ref = sh.fieldRef || (d && d.fieldRef) || LIST_REF[key] || null, id = d && d.itemId != null ? d.itemId : key === 'status' ? 6 : null;
      if (!ref || id == null) { miss.push(key); return; }
      const arr = 'arr' in sh ? sh.arr : LIST_ARR[key] === true, vals = Array.isArray(one) ? one : [one];
      fs = fs.filter(x => !(x && (x.itemId === id || x.fieldRef === ref))); mine.push({ fieldRef: ref, itemId: id, value: arr ? vals : vals[0] }); }; /* the bar's own, in the bar's order (what is searched for first, as ESO's own request has it), then whatever else ESO's panel holds */
    // Draft is every status that is not Locked (the agency does not use Mobile); none ticked is every status, so a status never hides a run that is searched for
    const sts = D.statuses || [], lk = sts.filter(s => /lock/i.test(s.n)).map(s => s.id), op = sts.filter(s => !/lock/i.test(s.n)).map(s => s.id), L = lk.length ? lk : [2], O = op.length ? op : [0, 1];
    if (w.val) put(w.by, w.val);
    put('status', (w.draft || w.locked ? [].concat(w.draft ? O : [], w.locked ? L : []) : O.concat(L)).slice().sort((x, y) => x - y));
    if (w.deleted) { const dl = D.deletedList || [], yes = dl.find(x => /^(yes|deleted|true|only)/i.test(x.n)) || dl.find(x => !/^(no|not|false|active)/i.test(x.n)); if (yes) put('deleted', [yes.id]); else miss.push('deleted'); }
    if (miss.length) { S.listBad = { sig, at: Date.now(), why: 'unknown', miss }; emit(); return null; }
    const to = new Date(); to.setDate(to.getDate() + 5);
    // ESO's own question names its saved template ("Mobile Records") when none of ESO's own filters was changed, and a question
    // that names a template is answered by the template: a number or a name asked for with it is ignored (seen 2026-12-15: the
    // same filter found one run without it and a hundred with it). ESO itself leaves the template out once a filter is its own.
    const rest = Object.fromEntries(Object.entries(b).filter(([k]) => !/template/i.test(k)));
    return { ...rest, startDate: w.from || LIST_FROM, endDate: w.to || esoDay(to), filters: mine.concat(fs) };
  }
  // The bar was changed: ESO is made to ask for its list again (the question is changed on its way out, above). ESO's own OK of
  // its Filters panel does that; where it does not, the panel is opened and OK pressed; failing that the page is loaded again.
  // what happened on the list, for a support capture: each time ESO asked, what went in its place and how ESO answered; each
  // try at making ESO ask again. Kept through a reload of the page (this tab only). No run and no patient: sizes, names, codes.
  function listNote(m) { try { const L = listRead('esosave.listLog', true) || []; L.push({ t: Date.now(), m: String(m).slice(0, 300) }); sessionStorage.setItem('esosave.listLog', JSON.stringify(L.slice(-60))); } catch (e) { /* only for a capture */ } }
  // The bar was searched or cleared: ESO has to ask for its list again (its question is changed on its way out, `listRewrite`).
  // ESO's list follows its address: "#/search?template=4" is a saved template, "#/search" a list of one's own filters, which is
  // where ESO itself goes once a filter is changed. So with something on the bar the address becomes "#/search", and with
  // nothing on it the template's again; when the address is already the right one it is left and come back to (the first of
  // the two questions ESO then asks goes as ESO's own, which is quick). If ESO does not ask after that, the page is loaded
  // again: ESO's first question then goes with the bar's. Whether real ESO follows its address like this is NOT confirmed
  // (the log below says, in a capture); ESO's Filters panel is never opened or pressed (it did nothing, and it showed).
  // ESO's records list is an AngularJS page with ui-router (seen in the captures of 2026-12-15: `<emr-app ng-strict-di>`,
  // `ng-click`, `ui-sref`). Its injector is on the app's element, and `$state.reload()` makes the page's own code start
  // over (so the list asks again) without the browser loading anything: what the owner asked for, ESO being slow to load.
  // NOT seen working on real ESO yet; where it is not there or does nothing, `listGo` goes on as before.
  function listApp() {
    try { const A = window.angular; if (!A || typeof A.element !== 'function') return null;
      for (const sel of ['emr-app', '[ng-strict-di]', '[ng-app]', 'body', 'html']) { const el = document.querySelector(sel), w = el && A.element(el), inj = w && typeof w.injector === 'function' ? w.injector() : null; if (inj && typeof inj.has === 'function' && inj.has('$state')) return inj; }
    } catch (e) { /* not that kind of page */ }
    return null;
  }
  function listSoft(inj) {
    try { const st = inj.get('$state'); if (!st || typeof st.reload !== 'function') return false;
      const run = () => { try { const p = st.reload(st.current && st.current.name ? st.current.name : undefined); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (e) { listNote('drawing the list again failed: ' + (e && e.message)); } };
      const tm = inj.has('$timeout') ? inj.get('$timeout') : null; /* inside the app's own turn, so what it starts is carried through */
      if (typeof tm === 'function') tm(run, 0); else run();
      return true;
    } catch (e) { listNote('ESO\'s app could not be told: ' + (e && e.message)); return false; }
  }
  async function listGo(a) {
    if (!/#\/search/i.test(location.hash || '')) return;
    if (S.listGoing) { S.listGoAgain = a || {}; return; } // one at a time: a change meanwhile is asked once this one is done
    S.listGoing = true;
    try {
      if (S.listBad) { S.listBad = null; emit(); }
      const asked = (ms) => { const n0 = S.listN || 0; return new Promise(res => { const t0 = Date.now(), iv = setInterval(() => { const yes = (S.listN || 0) !== n0; if (yes || Date.now() - t0 > ms) { clearInterval(iv); res(yes); } }, 50); }); };
      const want = listWant(), h = location.hash || '', m = /[?&]template=([^&]*)/i.exec(h);
      if (m) { try { sessionStorage.setItem('esosave.listTpl', JSON.stringify(m[1])); } catch (e) { /* this page only */ } }
      const tpl = (m && m[1]) || listRead('esosave.listTpl', true) || '4', bare = '#/search', named = `#/search?template=${tpl}`, target = want ? bare : named, other = want ? named : bare;
      listNote(`go${a && a.auto ? ' (by itself)' : ''}: ${want ? 'a search' : 'cleared'}, address ${m ? 'with a template' : 'bare'}`);
      const inj = listApp();
      if (h !== target) { location.hash = target; if (await asked(inj ? 700 : 2500)) { listNote('address changed: ESO asked again'); return; } listNote('address changed: ESO did not ask'); }
      // ESO's own app is told to draw this page again (0.20.7): the list asks again and the page is not loaded
      if (inj && listSoft(inj)) { if (await asked(3000)) { listNote('ESO\'s app drew the list again: it asked, the page was not loaded'); return; } listNote('ESO\'s app was told to draw the list again: it did not ask'); }
      else if (!inj) listNote('ESO\'s app could not be reached from the page');
      if (h === target) { S.listPass = Date.now(); location.hash = other; const y1 = await asked(1500); S.listPass = 0; location.hash = target; const y2 = y1 ? await asked(2500) : false;
        listNote(`address left and come back to: ESO ${y1 ? (y2 ? 'asked both times' : 'asked on the way only') : 'did not ask'}`); if (y2) return; }
      // the page is loaded again. Only for something the person pressed, and no more than three times in half a minute: a page
      // that reloads itself over and over is worse than a list one search behind.
      if (a && a.auto) { listNote('by itself: the page is not reloaded'); return; }
      const was = listRead('esosave.listReloadAt', true), recent = (Array.isArray(was) ? was : []).filter(t => Date.now() - t < 30000);
      if (recent.length >= 3) { listNote('not reloaded again: three times in half a minute already'); S.listBad = { sig: null, at: Date.now(), why: 'stuck' }; emit(); return; }
      try { sessionStorage.setItem('esosave.listReloadAt', JSON.stringify(recent.concat([Date.now()]))); } catch (e) { /* this page only */ }
      try { sessionStorage.setItem('esosave.listKeep', JSON.stringify(Date.now())); } catch (e) { /* this page only */ }
      listNote('reloading the page'); location.reload();
    } finally { S.listGoing = false; if (S.listGoAgain) { const again = S.listGoAgain; S.listGoAgain = null; setTimeout(() => listGo(again).catch(() => {}), 50); } }
  }
  function rewriteUrl(url) {
    // A run created offline has a temporary id; once ESO assigns the real one, swap it in the URL.
    for (const run of Object.values(S.runs)) {
      if (run.tmp && run.realId && url.includes(run.recordId)) return url.split(run.recordId).join(run.realId);
    }
    return url;
  }

  // ------------------------------------------------------------------ pipeline (shared by XHR and fetch)
  async function pipeline(kind, req) {
    // req: { method, url, headers, body }
    if (req.headers) {
      for (const [k, v] of Object.entries(req.headers)) if (k.toLowerCase() === 'x-custom-xsrf-token' && v) {
        const first = !S.xsrf;
        S.xsrf = v;
        if (first && anyHeld()) kick(300); // held changes were waiting on the app's token: push now
      }
    }
    if (off()) {
      // "Don't use ESO Save": the request goes through untouched and nothing is recorded or held;
      // only who is signed in is read from a view, so the login's own choice can be found again
      const res = await rawRequest(req);
      if (kind.type === 'view' && outcome(res) === 'ok') {
        try {
          const j = JSON.parse(res.text); const u = j && j.meta && j.meta.user;
          const who = u && typeof u.fullName === 'string' ? u.fullName.trim() : '';
          if (who) { const pid = typeof u.agencyPersonId === 'string' ? u.agencyPersonId : null; if (S.user !== who || S.userId !== pid) { S.user = who; S.userId = pid; emit(); } }
        } catch (e) { /* not JSON */ }
      }
      return res;
    }
    if (kind.type !== 'view' && kind.type !== 'autosave' && kind.type !== 'create') maybeLearnCompanion(req);
    if (kind.type === 'record' && /^Search$/i.test(kind.recordId || '') && typeof req.body === 'string') { // ESO's records list, as it was just filtered
      let b = tryJSON(req.body), own = null;
      if (b && typeof b.startDate === 'string' && typeof b.endDate === 'string') { // the whole question, without its page: the Billing tab asks ESO the same thing again, every page of it
        // ESO Save's own bar on the list page: its dates and filters go in place of ESO's, so the runs show in ESO's own list
        if (S.listPass && Date.now() - S.listPass < 4000) { S.listPass = 0; S.listN = (S.listN || 0) + 1; listNote('ESO asked on the way (its own question, sent as it is)'); return handleRecord(kind, req); } /* the first half of leaving the list's address and coming back: see `listGo` */
        try { listLearn(b); const nb = listRewrite(b); if (nb) { own = req; req = { ...req, body: JSON.stringify(nb) }; b = nb; listNote(`ESO asked for its list; sent in its place: ${nb.startDate} to ${nb.endDate}, ${JSON.stringify((nb.filters || []).map(f => [f.fieldRef, f.itemId, Array.isArray(f.value) ? `list(${f.value.length})` : typeof f.value]))}, other keys ${Object.keys(nb).filter(k => !['startDate', 'endDate', 'filters'].includes(k)).join(',')}`); } else listNote(`ESO asked for its list; sent as ESO made it${S.listBad ? ` (${S.listBad.why})` : ''}`); } catch (e) { own = null; listNote('could not word the search: ' + (e && e.message)); }
        S.listN = (S.listN || 0) + 1;
        const { index, count, ...q } = b; const fs = Array.isArray(q.filters) ? q.filters : [], st = fs.find(f => f && f.fieldRef === 'PCRSEARCHSTATUS');
        const next = { from: b.startDate, to: b.endDate, more: fs.filter(f => f && f.fieldRef !== 'PCRSEARCHSTATUS').length, statuses: st && Array.isArray(st.value) ? st.value : null };
        const same = S.listQuery && JSON.stringify(S.listQuery) === JSON.stringify(q);
        S.listQuery = q; if (!same) { S.listFilter = { ...next, at: Date.now() }; emit(); }
      }
      // what it was filtered by and which statuses came back (counts only: no run, no patient), for a support capture
      let res = await handleRecord(kind, req);
      // ESO would not take the list as the bar asked for it: ESO's own question goes instead, so the list is never left broken, the bar says so, and the same thing is not asked again
      if (own) { const o = outcome(res); listNote(`ESO answered ${res.status} (${o}), ${String(res.text || '').length} bytes${o !== 'ok' ? ': ' + String(res.text || '').replace(/\s+/g, ' ').slice(0, 160) : ''}`); if (o !== 'ok' && o !== 'net') { S.listBad = { sig: JSON.stringify(listWant()), at: Date.now(), why: 'refused', status: res.status }; emit(); req = own; b = tryJSON(own.body); res = await handleRecord(kind, req); } else if (o === 'ok' && S.listBad) { S.listBad = null; emit(); } }
      try { const j = res && typeof res.text === 'string' ? tryJSON(res.text) : null;
        if (b && j && Array.isArray(j.data)) { const st = {}; for (const r of j.data) { const k = String(r && r.status); st[k] = (st[k] || 0) + 1; } S.listSeen = { filters: b.filters || null, index: b.index, count: b.count, rows: j.data.length, statuses: st, keys: j.data[0] ? Object.keys(j.data[0]) : [], at: Date.now() }; } } catch (e) { /* not a list */ }
      return res;
    }
    switch (kind.type) {
      case 'autosave': return handleAutosave(kind, req);
      case 'view': return handleView(kind, req);
      case 'create': return handleCreate(kind, req);
      case 'record': return handleRecord(kind, req);
      case 'validate': { const res = await rawRequest(req); if (outcome(res) === 'ok') { const run = S.runs[kind.recordId]; if (run) takeValidation(run, res.text); } return res; }
      default: {
        const res = await rawRequest(req);
        const o = outcome(res);
        if (o === 'net') {
          setOnline(false, 'request failed');
          const hit = cacheGet(req.method, req.url, req.body);
          if (hit) return cachedResponse(hit, req.url);
        } else {
          // A GET here may have been answered by the browser's own cache while offline, so only a
          // POST (never cached) counts as proof that ESO is reachable.
          if (req.method.toUpperCase() === 'POST') setOnline(true);
          if (o === 'auth') setLoggedOut(true); else { setLoggedOut(false); cachePut(req.method, req.url, req.body, res); if (o === 'ok' && /configurationBundle/i.test(kind.path)) learnBundle(res.text); }
        }
        return res;
      }
    }
  }
  // ------------------------------------------------------------------ ESO's configuration bundle
  // Fetched by the app on every tab switch; it carries every pick list, including the agency's
  // saved facilities (UDL.LOCATIONS, each with its location type). Parsed once per version.
  let bundleSeen = null;
  function learnBundle(text) {
    const head = text.slice(0, 200);
    const ver = /"bundleVersion"\s*:\s*"([^"]+)"/.exec(head);
    if (ver && ver[1] === bundleSeen) return;
    let j; try { j = JSON.parse(text); } catch (e) { return; }
    const lists = j && j.lists;
    if (!lists || !lists['UDL.LOCATIONS']) return;
    bundleSeen = ver ? ver[1] : String(Date.now());
    const vals = (k) => (lists[k] && Array.isArray(lists[k].values)) ? lists[k].values : [];
    try {
      const size = (v) => Array.isArray(v) ? `array(${v.length})` : v && typeof v === 'object' ? `object(${Object.keys(v).length})` : typeof v;
      const cut = (v) => { const t = JSON.stringify(v); return t.length > 2500 ? t.slice(0, 2500) + '…' : t; };
      const reg = vals('UDL.FLOWCHARTTREATMENTREGISTRY');
      S.bundleShape = {
        keys: Object.fromEntries(Object.keys(j).map(k => [k, size(j[k])])),
        treatmentKeys: Object.fromEntries(Object.keys(j).filter(k => /flowchart|treatment|shelf|form/i.test(k)).map(k => [k, cut(j[k])])),
        treatmentLists: Object.keys(lists).filter(k => /FLOWCHART|TREATMENT/i.test(k)).map(k => `${k} (${vals(k).length})`),
        registry: reg.filter(x => x && x.isMedication).slice(0, 2).concat(reg.filter(x => x && !x.isMedication).slice(0, 10)).map(cut),
        // whole entries, without what is false or empty, of a few everyday treatments
        registryFull: ['IV Therapy', 'Intraosseous', 'Oxygen', 'CPR', '12-Lead ECG', 'Manual Defibrillation', 'Orotracheal Intubation', 'Splint Fx/Disloc.'].map(n => reg.find(x => x && String(x.itemName).trim() === n)).filter(Boolean).map(x => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== false && v !== null && v !== ''))),
        signParents: vals('SL.SUPPORTINGSIGNSYMPTOM').filter(x => x && x.parentItemId != null).length + ' of ' + vals('SL.SUPPORTINGSIGNSYMPTOM').length + ' signs name a category',
        registryNames: reg.filter(x => x && !x.isMedication).map(x => x.itemName),
        locationKeys: Object.keys(vals('UDL.LOCATIONS')[0] || {}), // which properties a saved facility has (names only), to see where its code is kept
        listKeys: Object.keys(lists).map(k => `${k} (${vals(k).length})`),
        searchLists: Object.fromEntries(['UDL.PCRSEARCHFILTER', 'UDL.PCRSEARCHSTATUS', 'UDL.PCRSEARCHDELETED', 'UDL.PCRSEARCHDATERANGEINTERVAL', 'UDL.PCRSEARCHTEMPLATE'].map(k => [k, vals(k).map(cut)])), // the records list's own filters, as ESO defines them (no run, no patient)
      };
    } catch (e) { /* only for a capture */ }
    try { listLearnBundle(vals); } catch (e) { /* the list's search bar says it does not know ESO's filters yet */ }
    S.facilities = {
      at: Date.now(),
      items: vals('UDL.LOCATIONS').filter(x => x && x.itemId && x.itemName).map(x => { const codes = Object.entries(x).filter(([k, v]) => (/code/i.test(k) || k === 'facilityId') && (typeof v === 'string' || typeof v === 'number') && String(v).trim()) /* ESO's saved facility has no "code": its Facility ID is the one the agency's CAD feed sends (capture of 2026-12-15) */.map(([, v]) => String(v).trim()); return { id: x.itemId, name: x.itemName, typeId: x.locationTypeId || null, city: x.city || null, ...(codes.length ? { codes } : {}) }; }),
      locationTypes: vals('SL.LOCATIONTYPE').map(x => ({ id: x.itemId, name: x.itemName })),
      destinationTypes: vals('SL.DESTINATIONTYPE').map(x => ({ id: x.itemId, name: x.itemName, locationTypeId: x.parentItemId || null })),
      // A hospital's designation and department (the Incident tab's own, under the scene and the destination; the owner, 2026-12-11):
      // ESO's list of designations, its list of departments, and which departments each saved facility has. A facility's
      // department is filed as "<FACILITY ID>-<department number>" (seen in ESO's own save, 2026-12-07): kept as the number
      // where that holds, as the whole id where it does not.
      designations: vals('SL.HOSPITALDESIGNATION').filter(x => x && x.itemId != null && x.itemName).map(x => ({ id: x.itemId, name: x.itemName })),
      departments: vals('SL.DEPARTMENTS').filter(x => x && x.itemId != null && x.itemName).map(x => ({ id: x.itemId, name: x.itemName })),
      locDepartments: (() => { const out = {}; for (const x of vals('UDL.PREDEFINEDLOCATION_DEPARTMENT')) { const raw = String((x && x.itemId) || ''), m = /^(.+)-(\d+)$/.exec(raw); if (!m) continue; const k = m[1].toLowerCase(); (out[k] = out[k] || []).push(raw === `${m[1].toUpperCase()}-${m[2]}` ? Number(m[2]) : raw); } return out; })(),
      // the agency's people and their credentials (a run's crew entry names one by personCredentialID)
      crew: vals('UDL.CREW').filter(x => x && x.itemId).map(x => ({ id: x.itemId, name: `${x.lastName || ''}, ${x.firstName || ''}`.replace(/^, |, $/g, '').trim(), creds: (Array.isArray(x.credentials) ? x.credentials : []).map(c => ({ id: c.personCredentialID || c.credentialId || null, name: c.credentialName || '' })) })),
      // the lists a facesheet fill needs on the Patient and Billing pages
      lists: {
        states: vals('UDL.PLACESSTATES').map(x => ({ id: x.itemId, abbr: x.stateAbbr || '', name: x.stateName || x.itemName || '' })),
        phoneTypes: vals('SL.PHONETYPES').map(x => ({ id: x.itemId, name: x.itemName })),
        sex: vals('SL.SEX').map(x => ({ id: x.itemId, name: x.itemName })),
        gender: vals('SL.GENDER').map(x => ({ id: x.itemId, name: x.itemName })),
        race: vals('SL.RACE').map(x => ({ id: x.itemId, name: x.itemName })),
        payment: vals('UDL.BILLINGINSURANCEPRIMARYPAYER').map(x => ({ id: x.itemId, name: x.itemName })),
        relationship: vals('SL.BILLING_INSURANCE_RELATIONSHIP').map(x => ({ id: x.itemId, name: x.itemName })),
        insuranceOther: (vals('UDL.INSURANCECOMPANY').find(x => x && x.isOtherInsurance) || {}).itemId || null,
      },
    };
    post('facilities', S.facilities);
    try { learnCatalog(j); } catch (e) { /* the catalog is a nicety */ }
  }
  // ------------------------------------------------------------------ the field catalog (Templates)
  // Every field ESO's app can save, from the bundle's own field configs: its address, field ref,
  // type, name and pick list. What is the call's own (incident number, unit, crew, times, the
  // addresses, the patient's identity) is left out; templates carry only what a crew would set
  // the same way every time. Sent to the extension side once per bundle version and kept there.
  const CATALOG_SKIP = [
    /^(search|faxHistory|positiveIdProviderConfirm|m2m|pcrHeader|imports|demFilesGenerate|attachments|quickTreats)\./,
    /^incident\.(crew|incidentTimes|mileage|otherPersonnel|nfirsIncident|scene|destination)\b/,
    /^incident\.response\.(incidentNumber|runNumber|unitId|vehicleId|shiftId|stationId|callNature|callNatureDescription|emdCardNumber|respondingFromZoneID)$/,
    /^patient\.demographics\.(lastName|firstName|middleName|dob|ssn|patientNameSuffixId|estimatedAge|estimatedAgeUnitId|ageEstimated)$/,
    /^patient\.demographics\.patient(LastName|FirstName|MiddleName|Ssn)PertinentNegativeId$/,
    /^patient\.contact(?!\.advanceDirectivesMultiIds$)\b/, // the patient's contact details are the call's own; the advance directives kept beside them are a choice like any other
    /^patient\.incident\b/,
    /^billing\.(patient|contactForPayment|nextOfKin)\b/,
    /^signatures\.(?!standardSignatures\.standardRefusal\b)/,
    /^incident\.response\.(unitCapabilityID|unitsLevelOfCareID)$/, // ESO sets these itself once the unit and shift are chosen; refused on their own (recorded)
    /^narrative\.clinicalImpression\.protocolAgeCategoryId$/, // follows the patient's age; refused on its own
    /^narrative\.supportingSignsAndSymptoms\b/, // ESO's retired signs form (the Enhanced one is the item offered); refused
    /^assessments\.assessments\b/, // ESO's retired assessment form: a field per finding whose value is a section name; the current screen never writes it
    /\.(itemId|mobileToMobile|softDeleted|fileId|imageType|version)$/,
  ];
  const CATALOG_ITEMS = {
    'vitals.vitalSigns': 'vital', 'flowchartTreatments.treatments': 'treatment', 'assessments.assessmentsV2': 'assessment',
    'patient.patientMedicalHistories': 'history', 'patient.patientAllergies': 'allergy', 'patient.patientMedications': 'medication', 'patient.patientPersonalItems': 'belonging',
    'narrative.supportingSignsAndSymptomsEnhanced.signsAndSymptomsEnhanced': 'sign', 'narrative.clinicalImpression.protocolsUsed.items': 'protocol', 'patient.patientImmunizations.items': 'immunization',
  };
  // A treatment's choice fields carry no list in ESO's field list: its own screen picks one by the kind of treatment (seen in its
  // lists, 2026-12-02: SL.GENERALPATIENTRESPONSE and SL.MEDICATIONSPATIENTRESPONSE, the same for complications, with one more for
  // the airway, and for medical control). l is the general one, lm a medication's, la an airway procedure's.
  const TREAT_LISTS = { patientResponse: /PATIENT_?RESPONSE$/i, medicalControl: /MEDICAL_?CONTROL$/i, genInfoComplicationsMulti: /COMPLICATIONS?$/i, modifiedBorgScale: /BORG/i, treatmentBy: /^SL\.TREATMENTBY$/i, pertinentNegativeReasons: /REASONNOTPERFORMED$/i };
  function treatList(lists, rel) {
    const re = TREAT_LISTS[rel]; if (!re || !lists) return null;
    const keys = Object.keys(lists).filter(k => re.test(k) && lists[k] && Array.isArray(lists[k].values) && lists[k].values.length);
    const pick = (r) => keys.find(k => r.test(k)) || null;
    const gen = pick(/GENERAL|FLOWCHART|GENINFO|PROCEDURE/i) || (keys.length === 1 ? keys[0] : null); // why a treatment was not performed: a procedure's reasons, and a medication's own
    return gen ? { l: gen, lm: pick(/MEDICATION/i), la: pick(/AIRWAY/i) } : null;
  }
  // The site, size and device of a procedure are lists of its own, named for it (SL.IVTHERAPYSITE, SL.OXYGENDEVICE,
  // SL.INTAOSSEOUSSITE as ESO spells it): found by the procedure's name, loosely
  // (and its fluids the other way round: SL.FLUIDIVTHERAPY, SL.FLUIDIVBOLUS)
  const TREAT_OWN = [['site', /_?SITE$/], ['size', /_?SIZE$/], ['device', /_?DEVICES?$/], ['fluid', /^FLUID_?/]];
  const near = (a, b) => { if (a === b) return true; if (Math.abs(a.length - b.length) > 1) return false; let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; const [x, y] = a.length >= b.length ? [a, b] : [b, a]; return x.slice(i + 1) === y.slice(x.length === y.length ? i + 1 : i); };
  function treatOwnLists(lists, name) {
    const N = String(name || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); if (N.length < 3) return null;
    const out = {};
    for (const [rel, suffix] of TREAT_OWN) {
      const cands = Object.keys(lists).filter(k => /^SL\./.test(k) && suffix.test(k.slice(3)) && lists[k] && Array.isArray(lists[k].values) && lists[k].values.length).map(k => [k, k.slice(3).replace(suffix, '').replace(/[^A-Z0-9]/gi, '').toUpperCase()]).filter(([, K]) => K.length >= 3);
      const hit = cands.find(([, K]) => K === N) || cands.find(([, K]) => near(K, N)) || cands.filter(([, K]) => N.includes(K) || K.includes(N)).sort((x, y) => y[1].length - x[1].length)[0];
      if (hit) out[rel] = hit[0];
    }
    return Object.keys(out).length ? out : null;
  }
  function learnCatalog(j) {
    const fc = j && j.fieldConfigs, lists = j && j.lists;
    if (!fc || typeof fc !== 'object') return;
    const version = String(j.bundleVersion || j.configVersion || '');
    // every field of ESO's list, the call's own included (the catalog below leaves those out for templates): what a push of
    // one run into another writes from what the run already held (`pictureInto`). Page side only, learned at each load.
    { const all = new Map(); for (const [a, c] of Object.entries(fc)) if (c && c.fieldRef && c.dataType) all.set(a, { r: c.fieldRef, t: c.dataType }); S.fcAll = all; }
    if (S.catalog && S.catalog.version === version && S.catalog.own && S.catalog.own.places) return;
    const roots = Object.keys(CATALOG_ITEMS);
    const fields = [], need = new Set();
    for (const [a, c] of Object.entries(fc)) {
      if (!c || !c.fieldRef || !c.dataType || c.showField === false) continue;
      const root = roots.find(r => a === r || a.startsWith(r + '.'));
      // itemId is bookkeeping everywhere except on a history, allergy, medication or belonging
      // entry, where it is the entry's own pick
      const keyed = root && ['history', 'allergy', 'medication', 'belonging'].includes(CATALOG_ITEMS[root]) && a === root + '.itemId';
      if (!keyed && CATALOG_SKIP.some(re => re.test(a))) continue;
      if (['fieldGroup', 'strokes', 'binary', 'collection', 'collectionWithData'].includes(c.dataType) && !roots.includes(a)) continue;
      if (root && a === root) continue; // the item itself is added, not edited
      const f = { a, r: c.fieldRef, t: c.dataType, n: c.displayName || a.split('.').pop() };
      if (c.listRef) { f.l = c.listRef; need.add(c.listRef); }
      else if (root === 'flowchartTreatments.treatments') { const k = treatList(lists, a.slice(root.length + 1)); if (k) { f.l = k.l; need.add(k.l); if (k.lm && k.lm !== k.l) { f.lm = k.lm; need.add(k.lm); } if (k.la && k.la !== k.l) { f.la = k.la; need.add(k.la); } } }
      if (c.constraints && typeof c.constraints === 'object' && Object.keys(c.constraints).length) f.c = c.constraints;
      if (root) f.i = root;
      fields.push(f);
    }
    const out = {};
    // ESO's treatment list says of each treatment what its own screen needs to know (seen 2026-12-02): its category on the Flowchart
    // (treatmentCategory), and a true/false for each field its form shows (dose, pressure, peep, successful, placedAt...)
    const NOT_FIELDS = /^(isMedication|isAgencyActive|isTracked|bvm|chem7|hh|lab|generalInformation|performedByAnotherUnit|priorToArrival|administeredByAnotherUnit)$/;
    const own = {};
    for (const x of ((lists['UDL.FLOWCHARTTREATMENTREGISTRY'] || {}).values || [])) {
      if (!x || x.itemId == null || typeof x.treatmentCategory !== 'string') continue;
      const o = { cat: x.treatmentCategory, ff: Object.keys(x).filter(k => x[k] === true && !NOT_FIELDS.test(k)) };
      if (x.isAgencyActive === false) o.off = true;
      if (!x.isMedication) { const ls = treatOwnLists(lists, x.itemName); if (ls) { o.ls = ls; for (const k of Object.values(ls)) need.add(k); } }
      own[x.itemId] = o;
    }
    for (const ref of need) {
      const l = lists[ref]; if (!l || !Array.isArray(l.values)) continue;
      out[ref] = l.values.filter(x => x && x.itemId != null).map(x => {
        const e = { id: x.itemId, n: x.itemName || (x.lastName || x.firstName ? `${x.lastName || ''}, ${x.firstName || ''}`.replace(/^, |, $/g, '') : String(x.itemId)) };
        if (x.parentItemId != null) e.p = x.parentItemId;
        if (x.isMedication) e.med = true;
        if (ref === 'UDL.FLOWCHARTTREATMENTREGISTRY' && own[x.itemId]) Object.assign(e, own[x.itemId]);
        return e;
      });
    }
    // the assessment sections' names, for the assessment item
    // the call's own fields a template never carries but the Quick PCR writes for the open run: each call time (ESO keeps the clock
    // time and its day apart) and a crew member's roles, by ESO's own names for them
    const callOwn = { times: {}, roles: null, uto: {}, places: {} };
    const UTO_OWN = /^patient\.(demographics\.patient(FirstName|LastName)PertinentNegativeId|contact\.patientAddressPertinentNegativeId)$/;
    for (const [a, c] of Object.entries(fc)) {
      if (!c || !c.fieldRef || !c.dataType) continue;
      const m = /^incident\.incidentTimes\.(\w+(?:Time|Date))$/.exec(a); if (m) callOwn.times[m[1]] = { a, r: c.fieldRef, t: c.dataType };
      if (a === 'incident.crew.roleIds') callOwn.roles = { r: c.fieldRef, t: c.dataType };
      if (/^incident\.(scene|destination)\.predefinedAddress\.(hospitalDesignationID|departmentID)$/.test(a)) callOwn.places[a] = { r: c.fieldRef, t: c.dataType };
      if (UTO_OWN.test(a)) {
        callOwn.uto[c.fieldRef] = { a, r: c.fieldRef, t: c.dataType, l: c.listRef || null };
        const l = c.listRef && lists[c.listRef]; if (l && Array.isArray(l.values) && !out[c.listRef]) out[c.listRef] = l.values.filter(x => x && x.itemId != null).map(x => ({ id: x.itemId, n: x.itemName || String(x.itemId) }));
      }
    }
    S.catalog = { version, at: Date.now(), fields, lists: out, items: CATALOG_ITEMS, own: callOwn };
    post('catalog', S.catalog);
  }
  // ------------------------------------------------------------------ fax / email after lock
  // ESO's own calls, recorded from the app: GET .../Fax/CanSend and .../Email/canSend answer
  // {ok, destinationName, error}; POST .../Fax/Send and .../Email/Send take {sendDateTime};
  // POST /FaxHistory/Search {incidentStartDate, incidentEndDate} lists faxes agency-wide;
  // POST /PatientCareRecords/Search lists the feed (status filter value 2 = locked).
  const esoDate = (d) => `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;
  const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };
  const canSendCache = new Map(); // pcrId -> { at, fax, email }
  async function canSend(pcrId, fresh) {
    const hit = canSendCache.get(pcrId);
    if (hit && !fresh && Date.now() - hit.at < 3600 * 1000) return hit;
    const get = async (path) => { const res = await rawRequest({ method: 'GET', url: apiUrl(`/PatientCareRecords/${pcrId}/${path}`), headers: headersFor(false), timeout: 20000 }); const j = outcome(res) === 'ok' ? tryJSON(res.text) : null; return j && typeof j === 'object' ? { ok: !!j.ok, destinationName: j.destinationName || null, error: j.error || null } : { ok: false, destinationName: null, error: outcome(res) === 'net' ? 'no signal' : summarize(res), unknown: true }; };
    const out = { at: Date.now(), fax: await get('Fax/CanSend'), email: await get('Email/canSend') };
    if (!out.fax.unknown && !out.email.unknown) canSendCache.set(pcrId, out);
    return out;
  }
  async function faxHistory(days) {
    const res = await rawRequest({ method: 'POST', url: apiUrl('/FaxHistory/Search'), headers: headersFor(true), timeout: 30000,
      body: JSON.stringify({ incidentStartDate: esoDate(daysAgo(days)) + ' 00:00:00', incidentEndDate: esoDate(new Date()) + ' 23:59:59' }) });
    if (outcome(res) !== 'ok') return null;
    const j = tryJSON(res.text);
    return j && Array.isArray(j.data) ? j.data : null;
  }
  const FAX_FAILED_RE = /fail|error|reject|cancel/i;
  function sentEntry(history, pcrId) {
    let best = null;
    for (const f of history || []) { if (f && f.pcrId === pcrId && !FAX_FAILED_RE.test(String(f.status || ''))) { best = f; } }
    return best;
  }
  function sendCall(pcrId, kind) {
    return rawRequest({ method: 'POST', url: apiUrl(`/PatientCareRecords/${pcrId}/${kind === 'email' ? 'Email' : 'Fax'}/Send`), headers: headersFor(true), timeout: 30000,
      body: JSON.stringify({ sendDateTime: fmtEsoLocal(new Date()) }) });
  }
  // Right after the app locks a run: is there somewhere to send it, and has it gone already?
  async function afterLock(run) {
    if (off() || S.settings.sendPrompt === false) return;
    const pcrId = run.realId || run.recordId;
    const c = await canSend(pcrId, true);
    if (!c.fax.ok && !c.email.ok) {
      log(run, `Locked. Nothing to send: ${c.fax.error || c.email.error || 'no fax or email on file for the destination'}.`, 'info');
      return;
    }
    const history = await faxHistory(45);
    const already = history ? sentEntry(history, pcrId) : null;
    if (already) { log(run, `Locked. Already faxed to ${already.destination} at ${already.sentAt}.`, 'info'); return; }
    if (run.emailedAt || (S.emailed && S.emailed[pcrId])) { log(run, 'Locked. Already emailed from this device.', 'info'); return; }
    if ((run.sends || []).some(x => x.status === 'held' || x.status === 'sent')) return;
    log(run, `Locked. Asking whether to ${c.fax.ok ? 'fax' : 'email'} it to ${(c.fax.ok ? c.fax : c.email).destinationName}.`, 'info');
    post('event', { name: 'sendPrompt', recordId: run.recordId, pcrId, incidentNumber: run.incidentNumber, fax: c.fax, email: c.email, historyKnown: !!history });
  }
  // Send now, or hold it with the run's other changes when there is no signal.
  async function sendRecord(recordId, kind) {
    const run = S.runs[recordId] || null;
    const pcrId = run ? (run.realId || run.recordId) : recordId;
    const c = canSendCache.get(pcrId);
    const destinationName = c && c[kind] && c[kind].destinationName || null;
    const fail = (error) => { if (run) log(run, `Could not ${kind} the run: ${error}`, 'error'); post('event', { name: 'sent', recordId, pcrId, kind, ok: false, error }); };
    if (run && (!S.online || S.loggedOut || run.pendingCreate || run.pushing || hasHeld(run))) {
      run.sends = run.sends || [];
      run.sends.push({ kind, destinationName, ts: Date.now(), status: 'held' });
      persist(run, true); emit(); kick(300);
      log(run, `No signal: the ${kind} to ${destinationName || 'the destination'} is held on this device and will go when signal returns.`, 'warn');
      return post('event', { name: 'sent', recordId, pcrId, kind, ok: true, held: true, destinationName });
    }
    const res = await sendCall(pcrId, kind);
    const o = outcome(res);
    if (o === 'ok') {
      if (run) { run.sends = run.sends || []; run.sends.push({ kind, destinationName, ts: Date.now(), status: 'sent', sentAt: Date.now() }); if (kind === 'email') run.emailedAt = Date.now(); persist(run); log(run, `${kind === 'fax' ? 'Fax' : 'Email'} sent to ${destinationName || 'the destination'}.`, 'good'); }
      if (kind === 'email') { S.emailed = S.emailed || {}; S.emailed[pcrId] = Date.now(); post('persistEmailed', { pcrId, ts: Date.now() }); }
      setOnline(true); emit(); scheduleUnsentScan(4000);
      return post('event', { name: 'sent', recordId, pcrId, kind, ok: true, destinationName });
    }
    if (o === 'auth') { setLoggedOut(true); return fail('ESO logged you out. Log in and try again.'); }
    if (o === 'net') return fail(run ? 'ESO did not answer. Try again in a moment.' : 'No signal. Try again when ESO answers.');
    fail(`ESO refused: ${summarize(res)}`);
  }
  // Agency-wide: locked runs from the last 15 days that have a fax or email destination and no
  // fax in ESO's history (and no email sent from a device running this extension).
  let unsentTimer = null;
  function scheduleUnsentScan(delay) { if (off() || S.settings.unsentList === false) return; clearTimeout(unsentTimer); unsentTimer = setTimeout(() => scanUnsent().catch(() => {}), delay == null ? 2000 : delay); }
  async function scanUnsent() {
    if (off() || S.settings.unsentList === false || !S.online || S.loggedOut || !S.xsrf || S.scanning) return;
    S.scanning = true;
    try {
      const rows = [];
      for (let index = 0; index < 1000; index += 100) {
        const res = await rawRequest({ method: 'POST', url: apiUrl('/PatientCareRecords/Search'), headers: headersFor(true), timeout: 30000,
          body: JSON.stringify({ startDate: esoDate(daysAgo(15)), endDate: esoDate(new Date()), index, count: 100, filters: [{ fieldRef: 'PCRSEARCHSTATUS', itemId: 6, value: [2] }] }) });
        if (outcome(res) !== 'ok') { if (outcome(res) === 'net') setOnline(false, 'feed did not load'); return; }
        const j = tryJSON(res.text);
        const page = j && Array.isArray(j.data) ? j.data : [];
        rows.push(...page);
        if (page.length < 100) break;
      }
      const history = await faxHistory(45);
      if (!history) return;
      const emailed = S.emailed || {};
      for (const run of Object.values(S.runs)) if (run.emailedAt) emailed[run.realId || run.recordId] = run.emailedAt;
      const candidates = rows.filter(r => r && r.pcrId && !r.deleted && r.destinationName && !sentEntry(history, r.pcrId) && !emailed[r.pcrId]).slice(0, 40);
      const items = [];
      for (const r of candidates) {
        const c = await canSend(r.pcrId);
        if (c.fax.unknown && c.email.unknown) continue;
        if (!c.fax.ok && !c.email.ok) continue;
        items.push({ pcrId: r.pcrId, incidentNumber: r.incidentNumber, incidentDateTime: r.incidentDateTime, patientName: r.patientName, destinationName: c.fax.destinationName || c.email.destinationName || r.destinationName, fax: c.fax.ok, email: c.email.ok });
      }
      S.unsent = { at: Date.now(), items, locked: rows.length };
      emit();
    } finally { S.scanning = false; }
  }
  setInterval(() => { if (S.unsent && Date.now() - S.unsent.at > 3600 * 1000) scheduleUnsentScan(0); }, 60 * 1000);
  // CAD import: is this run number already on a run? ESO's records of the number's own day
  // (YYMMDD-NNN), a day either side, in every state; the open run itself does not count, since
  // importing the same CAD entry again is how it gets its updates.
  async function cadInUse(a) {
    const reply = (r) => post('event', { name: 'cadInUse', id: a.id, incident: a.incident, ...r });
    const m = /^(\d{2})(\d{2})(\d{2})-\d+$/.exec(String(a.incident || '').trim());
    if (!m) return reply({ checked: false, why: 'not a dated run number' });
    const day = new Date(2000 + Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (isNaN(day.getTime())) return reply({ checked: false, why: 'not a date' });
    const from = new Date(day); from.setDate(from.getDate() - 1); const to = new Date(day); to.setDate(to.getDate() + 1);
    const search = async (filters) => {
      const rows = [];
      for (let index = 0; index < 500; index += 100) {
        const res = await rawRequest({ method: 'POST', url: apiUrl('/PatientCareRecords/Search'), headers: headersFor(true), timeout: 20000, body: JSON.stringify({ startDate: esoDate(from), endDate: esoDate(to), index, count: 100, filters }) });
        if (outcome(res) !== 'ok') return { error: outcome(res) === 'net' ? 'net' : summarize(res) };
        const j = tryJSON(res.text); const page = j && Array.isArray(j.data) ? j.data : [];
        rows.push(...page); if (page.length < 100) break;
      }
      return { rows };
    };
    const run = S.runs[a.recordId] || S.runs[S.currentRecordId];
    let r = await search([]);
    if (r.error && r.error !== 'net') { if (run) log(run, `The records search with no status filter was refused (${r.error}); the locked runs were checked instead.`, 'warn'); r = await search([{ fieldRef: 'PCRSEARCHSTATUS', itemId: 6, value: [2] }]); }
    if (r.error) return reply({ checked: false, why: r.error === 'net' ? 'no signal' : r.error });
    // the open run, by every id it is known by here
    const owns = new Set([run && run.recordId, run && run.realId, S.currentRecordId, a.recordId].filter(Boolean));
    const hit = r.rows.find(x => x && !x.deleted && String(x.incidentNumber || '').trim() === String(a.incident).trim() && !owns.has(x.pcrId));
    if (run) log(run, `CAD import ${a.incident}: ${hit ? 'already on run ' + hit.pcrId : 'not on any other run'} (${r.rows.length} run${r.rows.length === 1 ? '' : 's'} around that day).`);
    reply({ checked: true, used: !!hit, pcrId: hit ? hit.pcrId : null });
  }

  // ------------------------------------------------------------------ copy a vital
  const VITAL_ITEM_RE = /^vitals\.vitalSigns\.\['[^']+'\]\.(.+)$/;
  function learnFieldDefs(ops) {
    let changed = false;
    for (const op of ops) {
      const m = VITAL_ITEM_RE.exec(op.address || '');
      if (!m || !op.fieldRef) continue;
      let path = m[1];
      if (op.dataType === 'multiselect') path = path.replace(/\.\['[^']*'\]$/, '');
      if (S.fieldDefs[path]) continue;
      S.fieldDefs[path] = [op.fieldRef, op.dataType || 'string'];
      changed = true;
    }
    if (changed) post('persistFieldDefs', { fieldDefs: S.fieldDefs });
  }
  function fmtEsoLocal(d) {
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  // The saves the app itself would make to enter this vital again, with a new time. Only fields the
  // app has been seen saving (seeded from a recording, grown from live saves) are sent: a made-up
  // field name would make ESO refuse the whole batch. Anything else in the vital is reported back.
  // ESO's own bookkeeping on a vital (seen in the Vitals view); the app never saves these.
  const VITAL_META = new Set(['itemId', 'vitalSignDateTime', 'mobileToMobile', 'softDeleted', 'fileId', 'imageType', 'version']);
  function vitalCopyOps(vital, newKey) {
    const base = `vitals.vitalSigns.['${newKey}']`;
    const ops = [{ verb: 'ADD', address: base, fieldRef: 'VITALSIGN', value: { vitalSignDateTime: fmtEsoLocal(new Date()) }, dataType: 'collectionWithData', isComplexType: true }];
    const skipped = [];
    // the app sends text fields as text even when they hold a number; the view returns numbers
    const coerce = (v, type) => type === 'string' ? String(v) : type === 'integer' && typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)) ? Number(v) : v;
    // groups the crew chose to leave out of a copy (a setting)
    const skip = new Set(Array.isArray(S.settings.vitalCopySkip) ? S.settings.vitalCopySkip : []);
    const groupOf = (k) => /^pain/i.test(k) ? 'pain' : /^avpu/i.test(k) ? 'avpu' : /^patient(Side|Posture)/i.test(k) ? 'position' : k;
    const walk = (obj, path) => {
      for (const [k, v] of Object.entries(obj)) {
        if (v === null || v === undefined || v === '') continue;
        if (!path && VITAL_META.has(k)) continue;
        if (!path && skip.has(groupOf(k))) continue;
        const p = path ? path + '.' + k : k;
        const def = S.fieldDefs[p];
        if (Array.isArray(v)) {
          const vals = v.filter(el => el !== null && typeof el !== 'object');
          if (!vals.length) { if (v.length) skipped.push(p); continue; }
          if (!def) { skipped.push(p); continue; }
          for (const el of vals) ops.push({ verb: 'ADD', address: `${base}.${p}.['${el}']`, fieldRef: def[0], value: el, dataType: 'multiselect' });
        } else if (typeof v === 'object') walk(v, p);
        else if (!def) skipped.push(p);
        else if (def[1] === 'multiselect') ops.push({ verb: 'ADD', address: `${base}.${p}.['${v}']`, fieldRef: def[0], value: v, dataType: 'multiselect' });
        else ops.push({ verb: 'EDIT', address: `${base}.${p}`, fieldRef: def[0], value: coerce(v, def[1]), dataType: def[1] });
      }
    };
    walk(vital, '');
    return { ops, skipped };
  }
  // a tab's model as ESO holds it now: re-read when there is signal, the saved copy otherwise
  async function currentModel(run, view, query) {
    const id = run.realId || run.recordId;
    if (S.online && !S.loggedOut && !(run.tmp && !run.realId)) {
      const url = apiUrl(`/PatientCareRecords/${id}/Views/${view}${query || ''}`);
      const res = await rawRequest({ method: 'GET', url, headers: headersFor(false), timeout: 15000 });
      if (outcome(res) === 'ok') { run.views[view] = { text: res.text, ts: Date.now() }; cachePut('GET', url, undefined, res); }
      else log(run, `Could not re-read the ${view} tab (${summarize(res)}); using the saved copy.`, 'warn');
    }
    const cached = run.views[view];
    if (!cached) return null;
    const j = tryJSON(applyHeldToView(run, view, cached.text));
    return j && j.data && j.data.model ? j.data.model : null;
  }
  async function currentVitals(run) {
    const m = await currentModel(run, 'Vitals');
    return m && Array.isArray(m.vitalSigns) ? m.vitalSigns : null;
  }
  // A batch the extension made up (a copy, a time carried over) is sent more carefully than the
  // app's own saves: directly when there is signal, held like any save otherwise, and never
  // allowed to flip the card to NO SIGNAL or to block real saves if ESO refuses it.
  async function sendSynthetic(run, scope, ops, kind, what, eventName, noun) {
    noun = noun || 'copy';
    const batch = { seq: run.nextSeq++, ts: Date.now(), scope, ops, status: 'pending', attempts: 0, synthetic: kind };
    if (!S.online || S.loggedOut || run.pendingCreate || run.pushing || hasHeld(run)) {
      batch.status = 'held'; run.batches.push(batch); persist(run, true); emit(); kick(300);
      log(run, `${what}; held until it can be pushed.`, 'warn');
      post('event', { name: eventName, ok: true, held: true });
      return true;
    }
    const id = run.realId || run.recordId;
    const res = await rawRequest({ method: 'POST', url: apiUrl(`/PatientCareRecords/${id}/autosave?scope=${scope}`), headers: headersFor(true), body: rewriteKeys(JSON.stringify(ops), run.keyMap), timeout: 30000 });
    const o = outcome(res);
    if (o === 'ok') {
      run.batches.push(batch); ack(run, batch, res); setOnline(true); setLoggedOut(false); persist(run); emit();
      log(run, `${what}.`, 'good');
      post('event', { name: eventName, ok: true });
      return true;
    }
    if (o === 'auth') setLoggedOut(true);
    const why = o === 'net' ? 'ESO did not answer. Check the signal and try again.' : `ESO refused the ${noun.replace(/ the .*$/, '').replace(/^set .*$/, 'change')}: ${summarize(res)}`;
    log(run, `Could not ${noun}: ${why}`, 'error');
    post('event', { name: eventName, ok: false, error: why });
    return false;
  }
  // The same assessment entered again as a new one with the current time: every finding on every
  // location, present or not, and each category's comments, written as ESO's own screen writes them.
  const AX_COMMENT_REFS = { mentalStatusSection: 'ASSESSMENT2MENTALSTATUSSECTIONCOMMENTS', skinSection: 'ASSESSMENT2SKINSECTIONCOMMENTS', heentSection: 'ASSESSMENT2HEENTSECTIONCOMMENTS', chestSection: 'ASSESSMENT2CHESTSECTIONCOMMENTS', abdomenSection: 'ASSESSMENT2ABDOMENSECTIONCOMMENTS', backSection: 'ASSESSMENT2BACKSECTIONCOMMENTS', pelvisGuGiSection: 'ASSESSMENT2PELVISGUGISECTIONCOMMENTS', extremitiesSection: 'ASSESSMENT2EXTREMITIESSECTIONCOMMENTS', neurologicalSection: 'ASSESSMENT2NEUROLOGICALSECTIONCOMMENTS', neonatalSection: 'ASSESSMENT2NEONATALSECTIONCOMMENTS' };
  async function copyAssessment(recordId, key, timeText) {
    const fail = (error) => post('event', { name: 'assessmentCopied', ok: false, error });
    const run = S.runs[recordId];
    if (!run) return fail('Run not found.');
    const m = await currentModel(run, 'Assessments', '?getAssessmentListsData=true');
    const list = m && Array.isArray(m.assessmentsV2) ? m.assessmentsV2 : null;
    if (!list) return fail('Could not read the assessments.');
    // the record on the page may still carry the app's own key for the assessment while ESO's view carries the server's: the key map joins them
    const keys = new Set([String(key), String(run.keyMap[key] || ''), ...Object.entries(run.keyMap).filter(([, v]) => String(v) === String(key)).map(([k]) => String(k))].filter(Boolean));
    const src = list.find(a => a && keys.has(String(a.itemId))) || list.find(a => a && typeof a.assessmentTime === 'string' && timeText && a.assessmentTime.slice(-8) === timeText);
    if (!src) return fail('That assessment has not been saved by ESO yet. Wait a moment and try again.');
    const k = uuid(), base = `assessments.assessmentsV2.['${k}']`, now = fmtEsoLocal(new Date());
    const ops = [{ verb: 'ADD', address: base, fieldRef: 'ASSESSMENT2', value: { assessmentDate: now, assessmentTime: now }, dataType: 'collectionWithData', isComplexType: true }];
    const findings = Array.isArray(src.findings) ? src.findings : Object.values(src.findings || {});
    for (const f of findings) if (f && f.findingId && f.findingLocationId) ops.push({ verb: 'ADD', address: `${base}.findings.['${uuid()}']`, fieldRef: 'ASSESSMENT2FINDINGS', value: { findingId: f.findingId, findingLocationId: f.findingLocationId, present: f.present !== false }, dataType: 'binary', isComplexType: true });
    for (const [sec, ref] of Object.entries(AX_COMMENT_REFS)) { const c = src[sec] && src[sec].comments; if (typeof c === 'string' && c.trim()) ops.push({ verb: 'EDIT', address: `${base}.${sec}.comments`, fieldRef: ref, value: c, dataType: 'string' }); }
    if (ops.length < 2) return fail('Nothing in that assessment can be copied.');
    await sendSynthetic(run, 'assessments', ops, 'copyAssessment', `Copied the ${timeText || ''} assessment as a new one (${ops.length - 1} findings and comments)`, 'assessmentCopied', 'copy the assessment');
  }
  // A treatment entered again as a new one with the current time. Every field ESO's field list
  // knows for a treatment is carried (dose, measure, route, provider, response, lot, expiry...);
  // ESO's own bookkeeping on the row is not. Written as ESO's own shelf writes them.
  const TREAT_META = new Set(['itemId', 'treatmentDate', 'mobileToMobile', 'softDeleted', 'fileId', 'imageType', 'version', 'summary', 'treatmentName']);
  async function copyTreatment(recordId, key, timeText) {
    const fail = (error) => post('event', { name: 'treatmentCopied', ok: false, error });
    const run = S.runs[recordId];
    if (!run) return fail('Run not found.');
    const m = await currentModel(run, 'FlowchartTreatments');
    const list = m && Array.isArray(m.treatments) ? m.treatments : (m && m.treatments ? Object.values(m.treatments) : null);
    if (!list) return fail('Could not read the treatments.');
    const keys = new Set([String(key), String(run.keyMap[key] || ''), ...Object.entries(run.keyMap).filter(([, v]) => String(v) === String(key)).map(([k]) => String(k))].filter(Boolean));
    const src = list.find(t => t && keys.has(String(t.itemId))) || list.find(t => t && typeof t.treatmentDate === 'string' && timeText && t.treatmentDate.slice(-8) === timeText);
    if (!src) return fail('That treatment has not been saved by ESO yet. Wait a moment and try again.');
    if (src.flowchartTreatmentRegistryId == null) return fail('That treatment has no treatment picked.');
    const k = uuid(), base = `flowchartTreatments.treatments.['${k}']`;
    const ops = [{ verb: 'ADD', address: base, fieldRef: 'FLOWCHARTTREATMENT', value: { flowchartTreatmentRegistryId: src.flowchartTreatmentRegistryId, treatmentDate: fmtEsoLocal(new Date()) }, dataType: 'collectionWithData', isComplexType: true }];
    const defs = new Map(((S.catalog && S.catalog.fields) || []).filter(f => f.a.startsWith('flowchartTreatments.treatments.')).map(f => [f.a.slice('flowchartTreatments.treatments.'.length), f]));
    const skipped = [];
    // text as text, an integer as a number; a dose ("15") goes exactly as ESO holds it, as the app itself sends it
    const coerce = (v, t) => t === 'string' || t === 'phone' || t === 'ssn' ? String(v) : t === 'integer' && typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)) ? Number(v) : v;
    const walk = (obj, path) => {
      for (const [kk, v] of Object.entries(obj)) {
        if (v === null || v === undefined || v === '') continue;
        if (!path && (TREAT_META.has(kk) || kk === 'flowchartTreatmentRegistryId')) continue;
        const pth = path ? path + '.' + kk : kk;
        const def = defs.get(pth);
        if (Array.isArray(v)) {
          const vals = v.filter(el => el !== null && typeof el !== 'object');
          if (!vals.length) { if (v.length) skipped.push(pth); continue; }
          if (!def) { skipped.push(pth); continue; }
          for (const el of vals) ops.push({ verb: 'ADD', address: `${base}.${pth}.['${el}']`, fieldRef: def.r, value: el, dataType: 'multiselect' });
        } else if (typeof v === 'object') { if (def && (def.t === 'strokes' || def.t === 'binary')) { skipped.push(pth); continue; } walk(v, pth); }
        else if (!def) skipped.push(pth);
        else if (['collection', 'collectionWithData', 'fieldGroup', 'strokes', 'binary'].includes(def.t)) skipped.push(pth);
        else if (def.t === 'multiselect') ops.push({ verb: 'ADD', address: `${base}.${pth}.['${v}']`, fieldRef: def.r, value: v, dataType: 'multiselect' });
        else ops.push({ verb: 'EDIT', address: `${base}.${pth}`, fieldRef: def.r, value: coerce(v, def.t), dataType: def.t });
      }
    };
    walk(src, '');
    const note = skipped.length ? `; not copied (not a field ESO's list knows): ${skipped.join(', ')}` : '';
    await sendSynthetic(run, 'flowchartTreatments', ops, 'copyTreatment', `Copied the ${timeText || ''} treatment as a new one (${ops.length - 1} fields)${note}`, 'treatmentCopied', `copy the ${timeText || ''} treatment`);
  }
  // Onset Time set to the Last Known Well time, exactly as ESO holds it
  // A copy is a batch the extension made up, so it is treated more carefully than the app's own
  // saves: sent directly when there is signal, and never allowed to flip the card to NO SIGNAL or
  // to sit in the queue blocking real saves if ESO refuses it.
  async function copyVital(recordId, timeText, nth) {
    const fail = (error) => post('event', { name: 'vitalCopied', ok: false, error });
    const run = S.runs[recordId];
    if (!run) return fail('Run not found.');
    const list = await currentVitals(run);
    if (!list) return fail('Could not read the vitals list.');
    const matches = list.filter(v => v && typeof v.vitalSignDateTime === 'string' && v.vitalSignDateTime.slice(-8) === timeText);
    const vital = matches[nth || 0] || matches[0];
    if (!vital) return fail('That vital has not been saved by ESO yet. Wait a moment and try again.');
    const newKey = uuid();
    const { ops, skipped } = vitalCopyOps(vital, newKey);
    if (ops.length < 2) return fail('Nothing in that vital can be copied.' + (skipped.length ? ' Unknown fields: ' + skipped.join(', ') : ''));
    const note = skipped.length ? ` Not copied (never seen the app save them): ${skipped.join(', ')}` : '';
    await sendSynthetic(run, 'vitals', ops, 'copyVital', `Copied the ${timeText} vital as a new entry (${ops.length - 1} fields)${note}`, 'vitalCopied', `copy the ${timeText} vital`);
  }

  async function handleAutosave(kind, req) {
    const run = getRun(kind.recordId);
    touchCurrent(run);
    const ops = tryJSON(req.body);
    if (!Array.isArray(ops)) return rawRequest(req);
    // The app re-sending exactly what is already held (a retry after an error it saw) must not
    // create duplicate list items when both copies are pushed.
    const opsText = JSON.stringify(ops);
    if (run.batches.some(b => b.status === 'held' && b.scope === kind.scope && JSON.stringify(b.ops) === opsText)) {
      return fakeOk(FAKE_OK_TEXT, req.url);
    }
    learnFieldDefs(ops);
    noteTimes(run, ops);
    noteListOps(run, ops);
    noteIncidentNumber(run, ops);
    const batch = { seq: run.nextSeq++, ts: Date.now(), scope: kind.scope, ops, status: 'pending', attempts: 0 };
    run.batches.push(batch);
    const hold = (why) => {
      batch.status = 'held'; persist(run, true); emit(); kick(why === 'no signal' ? 2000 : 300);
      if (heldCount(run) === 1) log(run, `Holding changes for ${run.incidentNumber || 'this run'} on this device (${why}). They will push automatically.`, 'warn');
      return fakeOk(FAKE_OK_TEXT, req.url);
    };
    if (run.pendingCreate || run.pushing || hasHeld(run)) return hold('waiting for earlier changes');
    if (S.loggedOut) return hold('logged out');
    if (!S.online) return hold('no signal');
    const res = await rawRequest({ ...req, body: rewriteKeys(req.body, run.keyMap), url: rewriteUrl(req.url) });
    const o = outcome(res);
    if (o === 'ok') { ack(run, batch, res); setOnline(true); setLoggedOut(false); persist(run); emit(); return res; }
    if (o === 'net') {
      if (req.aborted && req.aborted()) { batch.status = 'aborted'; persist(run); return res; }
      setOnline(false, 'save did not reach ESO');
      return hold('no signal');
    }
    if (o === 'auth') { batch.status = 'held'; persist(run, true); setLoggedOut(true); return res; }
    reject(run, batch, res); persist(run, true);
    return res;
  }
  // The run number typed onto the Incident page: the card, the times strip and a push follow it
  // the moment it is saved, not only once the Incident page is read again.
  function noteIncidentNumber(run, ops) {
    for (const op of ops) {
      if (!op || op.verb !== 'EDIT' || op.address !== 'incident.response.incidentNumber' || typeof op.value !== 'string') continue;
      const num = op.value.trim();
      if (num && run.incidentNumber !== num) { run.incidentNumber = num; persist(run); emit(); }
    }
  }
  // A CAD import sets the run number on ESO's side: the Incident header is read again right after,
  // so the number is known without the page being opened.
  async function refreshHeader(run) {
    try {
      const m = await currentModel(run, 'Incident');
      const num = (m && (m.incidentNumber || (m.response && m.response.incidentNumber))) || null;
      if (num && run.incidentNumber !== num) { run.incidentNumber = num; persist(run); emit(); }
    } catch (e) { /* no signal: the number comes with the next read of the page */ }
  }
  async function handleView(kind, req) {
    const run = getRun(kind.recordId);
    touchCurrent(run);
    if (run.tmp && !run.realId) return serveTemplate(run, kind.view, req.url);
    const res = await rawRequest({ ...req, url: rewriteUrl(req.url) });
    const o = outcome(res);
    if (o === 'ok') {
      setOnline(true); setLoggedOut(false);
      const j = tryJSON(res.text);
      run.views[kind.view] = { text: res.text, ts: Date.now() };
      S.lastView = { view: kind.view, recordId: kind.recordId, ts: Date.now() };
      noteLists(run, kind.view, j);
      emit();
      scheduleValidate(run, 400);
      cachePut('GET', req.url, undefined, res);
      learnTab(kind.view, kind.recordId, req);
      if (!run.prefetchedAt) schedulePrefetch(run);
      observeMeta(run, j);
      if (run.fresh && j && j.data && !run.batches.some(b => String(b.scope).toLowerCase() === kind.view.toLowerCase())) captureTemplate(run, kind.view, res.text);
      persist(run);
      return res;
    }
    if (o === 'net') {
      setOnline(false, 'tab could not load');
      const exact = cacheGet('GET', req.url, undefined);
      const cached = exact ? { text: exact.text } : run.views[kind.view];
      if (cached) {
        log(run, `No signal: showing the saved copy of the ${kind.view} tab.`, 'warn');
        const text = applyHeldToView(run, kind.view, cached.text);
        S.lastView = { view: kind.view, recordId: kind.recordId, ts: Date.now() };
        noteLists(run, kind.view, tryJSON(text));
        emit();
        return fakeOk(text, req.url);
      }
      return res;
    }
    if (o === 'auth') setLoggedOut(true);
    return res;
  }
  async function handleCreate(kind, req) {
    const res = await rawRequest(req);
    const o = outcome(res);
    if (o === 'ok') {
      setOnline(true); setLoggedOut(false);
      const j = tryJSON(res.text);
      if (j && typeof j.data === 'string') {
        const run = getRun(j.data);
        run.fresh = true; run.createBody = req.body; run.createdAt = Date.now();
        touchCurrent(run); persist(run);
        log(run, 'New run started.', 'info');
      }
      return res;
    }
    if (o === 'net') {
      setOnline(false, 'could not start a run');
      if (S.templates && S.templates.views && S.templates.views.Incident) {
        const tmpId = 'esosave-' + uuid();
        const run = getRun(tmpId);
        run.tmp = true; run.pendingCreate = { body: req.body }; run.crew = S.templates.crew || null;
        run.incidentNumber = 'PENDING (no signal)';
        touchCurrent(run); persist(run);
        log(run, 'No signal: started the run on this device. ESO will assign the incident number when signal returns.', 'warn');
        return fakeOk(JSON.stringify({ result: 'Success', data: tmpId }), req.url);
      }
      log(null, 'No signal and no blank-run template saved yet, so ESO could not start a new run.', 'error');
      return res;
    }
    if (o === 'auth') setLoggedOut(true);
    return res;
  }
  async function handleRecord(kind, req) {
    const run = getRun(kind.recordId);
    if (run.tmp && !run.realId) {
      if (/^Attachments$/i.test(kind.tail)) return fakeOk(JSON.stringify({ data: { model: { attachments: [], incidentNumber: run.incidentNumber } }, meta: { state: 'draft' }, responseStatus: null }), req.url);
      if (/^Validate/i.test(kind.tail)) return fakeOk(JSON.stringify({ issues: [] }), req.url);
      const tplId = S.templates && S.templates.recordId;
      const hit = tplId ? cacheGet(req.method, req.url.split(run.recordId).join(tplId), req.body ? req.body.split(run.recordId).join(tplId) : undefined) : null;
      if (hit) return cachedResponse({ ...hit, text: hit.text.split(tplId).join(run.recordId) }, req.url);
      return { status: 0, statusText: '', text: '', headers: '', url: req.url, netError: true, contentType: '' };
    }
    const res = await rawRequest({ ...req, url: rewriteUrl(req.url) });
    const o = outcome(res);
    if (o === 'ok') {
      setOnline(true); setLoggedOut(false);
      observeMeta(run, tryJSON(res.text));
      cachePut(req.method, req.url, req.body, res);
      observeAttachments(run, kind, res.text);
      if (kind.method !== 'GET' && /^unlock$/i.test(kind.tail)) { setLocked(run, false); persist(run); }
      else if (kind.method !== 'GET' && /lock|final|submit/i.test(kind.tail)) { setLocked(run, true); persist(run); afterLock(run); }
      if (kind.method === 'POST' && /^Email\/Send$/i.test(kind.tail)) { run.emailedAt = Date.now(); persist(run); post('persistEmailed', { pcrId: run.realId || run.recordId, ts: run.emailedAt }); scheduleUnsentScan(5000); }
      if (kind.method === 'POST' && /^Fax\/Send$/i.test(kind.tail)) scheduleUnsentScan(5000);
      if (kind.method !== 'GET' && /import|cad/i.test(kind.tail)) setTimeout(() => refreshHeader(run), 600);
    } else if (o === 'net') {
      setOnline(false, 'request failed');
      const hit = cacheGet(req.method, req.url, req.body);
      if (hit) return cachedResponse(hit, req.url);
    }
    else if (o === 'auth') setLoggedOut(true);
    return res;
  }

  // ------------------------------------------------------------------ attachments
  // The list ESO shows in its Attachments dialog is remembered per run (item id and the
  // description under the file name), so the type question knows what is already there.
  function observeAttachments(run, kind, text) {
    if (kind.method === 'GET' && /^Attachments$/i.test(kind.tail)) {
      const j = tryJSON(text); const list = j && j.data && j.data.model && j.data.model.attachments;
      if (Array.isArray(list)) { run.attachments = list.map(a => ({ itemId: a.itemId, name: a.name, description: a.description || '' })); run.attListAt = Date.now(); emit(); }
    } else if (kind.method === 'DELETE') {
      const m = /^Attachments\/([^/?]+)/i.exec(kind.tail);
      if (m && run.attachments) { run.attachments = run.attachments.filter(a => a.itemId !== m[1]); emit(); }
    }
  }
  function noteAttached(run, text) {
    const j = tryJSON(text); const a = j && j.data && j.data.itemId ? j.data : null;
    if (!a) return null;
    run.attachments = (run.attachments || []).filter(x => x.itemId !== a.itemId).concat([{ itemId: a.itemId, name: a.name, description: a.description || '' }]);
    emit();
    return a;
  }
  function deleteAttachment(run, itemId) {
    const id = run.realId || run.recordId;
    return rawRequest({ method: 'DELETE', url: apiUrl(`/PatientCareRecords/${id}/Attachments/${itemId}`), headers: headersFor(false), timeout: 30000 })
      .then(res => { if (outcome(res) === 'ok' && run.attachments) { run.attachments = run.attachments.filter(a => a.itemId !== itemId); emit(); } return outcome(res) === 'ok'; });
  }
  // "Replace it": the one already carrying this label goes before the new one arrives.
  async function replaceOld(run, label, keepId) {
    for (const a of (run.attachments || []).filter(a => a.description === label && a.itemId !== keepId)) await deleteAttachment(run, a.itemId);
  }
  // ESO's own upload (its camera, or the Add Attachment dialog) is ESO's alone: nothing is asked and nothing is changed; the
  // run's list of attachments is only kept current from its answer.
  function sendAttachment(xhr, body, kind) {
    const run = getRun(kind.recordId);
    xhr.addEventListener('loadend', () => {
      if (xhr.status === 0) { setOnline(false, 'request failed'); return; }
      if (xhr.status >= 200 && xhr.status < 300) noteAttached(run, xhr.responseText);
    });
    return RealXHR.prototype.send.call(xhr, body);
  }
  // Pages photographed in the Quick PCR are uploaded the way ESO's own dialog does it: the same
  // request, the same file naming (incident number, "Photo", the next number), one per page.
  // `pages` in the answer is how many went, so a try after a lost signal sends only the rest.
  async function uploadScan(a) {
    const run = getRun(a.recordId);
    const id = run.realId || run.recordId;
    const pages = Array.isArray(a.pages) ? a.pages.filter(p => p instanceof Blob) : [];
    if (!pages.length) { post('event', { name: 'attached', recordId: a.recordId, ok: false, label: a.label, type: a.type, error: 'no pages', pages: 0, source: 'scan', scanId: a.scanId }); return; }
    if (!S.xsrf || !S.online || S.loggedOut || (run.tmp && !run.realId)) { post('event', { name: 'attached', recordId: a.recordId, ok: false, net: true, label: a.label, type: a.type, error: !S.xsrf ? 'Open any ESO page first so the extension can see your session.' : 'No signal.', pages: 0, source: 'scan', scanId: a.scanId }); return; }
    if (a.replace) await replaceOld(run, a.label, null);
    let n = (run.attachments || []).length, done = 0, error = null, net = false; const ids = [];
    for (const page of pages) {
      post('event', { name: 'attachProgress', recordId: a.recordId, label: a.label, page: done + 1, pages: pages.length });
      const fd = new FormData();
      fd.append('description', a.label);
      const own = Array.isArray(a.names) && typeof a.names[done] === 'string' ? a.names[done].replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(-120) : ''; // a file picked from the device keeps its own name, as in ESO's dialog
      ++n; fd.append('file', page, own || `${run.incidentNumber || 'run'}Photo${n}.${a.ext || 'jpg'}`);
      const res = await rawRequest({ method: 'POST', url: apiUrl(`/PatientCareRecords/${id}/Attachments`), headers: headersFor(false), body: fd, timeout: 120000 });
      const o = outcome(res);
      const got = o === 'ok' ? noteAttached(run, res.text) : null;
      if (got) { ids.push(String(got.itemId)); done++; continue; }
      net = o === 'net'; error = net ? 'ESO did not answer.' : `ESO refused the upload: ${summarize(res)}`;
      break;
    }
    if (done) log(run, `Attached ${a.label}${pages.length > 1 ? ` (${done} page${done === 1 ? '' : 's'})` : ''} from the Quick PCR.`, error ? 'warn' : 'info');
    if (error && !net) log(run, `Attachment ${a.label}: ${error}`, 'warn');
    post('event', { name: 'attached', recordId: a.recordId, ok: !error, net, label: a.label, type: a.type, pages: done, error, source: 'scan', scanId: a.scanId, ids });
  }
  // Paperwork taken off on the Quick PCR after it went to ESO: ESO's own delete of each page (the request its Attachments
  // dialog sends, seen from it), so the run and the form say the same.
  async function removeAttachments(a) {
    const run = S.runs[a.recordId], want = (Array.isArray(a.ids) ? a.ids : []).map(String).filter(Boolean), gone = [];
    const say = (x) => post('event', { name: 'attachRemoved', id: a.id, recordId: a.recordId, gone, ...x });
    if (!run) return say({ ok: false, error: 'Run not found.' });
    if (!S.xsrf || !S.online || S.loggedOut || (run.tmp && !run.realId)) return say({ ok: false, net: true });
    const id = run.realId || run.recordId; let net = false, error = null;
    for (const itemId of want) {
      const res = await rawRequest({ method: 'DELETE', url: apiUrl(`/PatientCareRecords/${id}/Attachments/${itemId}`), headers: headersFor(false), timeout: 30000 });
      const o = outcome(res);
      if (o === 'ok' || res.status === 404) { gone.push(itemId); if (run.attachments) run.attachments = run.attachments.filter(x => String(x.itemId) !== itemId); continue; } // 404: it is off the run already
      net = o === 'net'; error = net ? 'ESO did not answer.' : `ESO would not take it off: ${summarize(res)}`; break;
    }
    if (gone.length) { log(run, `Took ${a.label || 'an attachment'} off the run from the Quick PCR${gone.length > 1 ? ` (${gone.length} pages)` : ''}.`, 'info'); emit(); }
    if (error && !net) log(run, `Attachment ${a.label || ''}: ${error}`, 'warn');
    say({ ok: !error, net, error });
  }

  // ------------------------------------------------------------------ facesheet fill
  // The Patient and Billing pages are written the way the app writes them: one autosave per
  // scope with the same ops the app would send (recorded from it), held like any other save when
  // there is no signal. The address is looked up in ESO's places table first, as the app does
  // after a zip is typed, so the place (and its county) rides along.
  async function placeList(zip) {
    const res = await rawRequest({ method: 'GET', url: apiUrl('/placesSearch?zip=' + encodeURIComponent(zip || '')), headers: headersFor(false), timeout: 15000 });
    if (outcome(res) !== 'ok') return null;
    const j = tryJSON(res.text); return j && Array.isArray(j.data) ? j.data.filter(p => p && String(p.zip) === String(zip)) : [];
  }
  async function saveOps(run, scope, ops, what, kind) {
    if (!ops.length) return { ok: true, skipped: true };
    const batch = { seq: run.nextSeq++, ts: Date.now(), scope, ops, status: 'pending', attempts: 0, synthetic: kind || 'facesheet' };
    if (!S.online || S.loggedOut || run.pendingCreate || run.pushing || hasHeld(run)) {
      batch.status = 'held'; run.batches.push(batch); persist(run, true); emit(); kick(300);
      return { ok: true, held: true };
    }
    const id = run.realId || run.recordId;
    const res = await rawRequest({ method: 'POST', url: apiUrl(`/PatientCareRecords/${id}/autosave${scope === 'none' ? '' : '?scope=' + scope}`), headers: headersFor(true), body: rewriteKeys(JSON.stringify(ops), run.keyMap), timeout: 30000 });
    const o = outcome(res);
    if (o === 'ok') { run.batches.push(batch); ack(run, batch, res); setOnline(true); setLoggedOut(false); persist(run); emit(); return { ok: true }; }
    if (o === 'net') { // the signal went while we were not looking: held, like any save
      setOnline(false, 'request failed');
      batch.status = 'held'; run.batches.push(batch); persist(run, true); emit(); kick(2000);
      return { ok: true, held: true };
    }
    if (o === 'auth') setLoggedOut(true);
    return { ok: false, error: `ESO refused the ${what}: ${summarize(res)}`, status: res.status, body: res.text };
  }
  // The same, but a 400 on a batch of several ops is split in halves until the ops ESO refuses
  // stand alone: they are left out and named, everything else is written. (ESO takes or refuses
  // a batch whole, so nothing is written twice.)
  // A 500 is narrowed down the same way (0.16.7; the owner's run of 2026-12-10: one thing in the vitals of a monitor printout
  // made ESO answer 500 with no reason, and the whole tab was given up on, four times, with nothing to say which thing it was).
  // But a 500 can also be ESO itself failing, so it is believed to be a refusal only when something else of the batch did go in:
  // when nothing went in, the tab failed, as before.
  async function saveOpsIsolating(run, scope, ops, what, kind) {
    const r = await saveOps(run, scope, ops, what, kind);
    if (r.ok || (r.status !== 400 && r.status !== 500)) return { ...r, refused: [] };
    const split = async (list, first) => {
      const x = first || await saveOps(run, scope, list, what, kind);
      if (x.ok || (x.status !== 400 && x.status !== 500)) return { ...x, refused: [] };
      if (list.length === 1) return { ok: true, held: false, refused: [{ op: list[0], error: summarize({ status: x.status, text: x.body }) }] };
      const mid = Math.ceil(list.length / 2);
      const a = await split(list.slice(0, mid)); if (!a.ok) return a;
      const b = await split(list.slice(mid)); if (!b.ok) return b;
      return { ok: true, held: !!(a.held || b.held), refused: a.refused.concat(b.refused) };
    };
    if (r.status === 500 && ops.length === 1) return { ...r, refused: [] };
    const n = await split(ops, r);
    if (r.status === 500 && n.ok && n.refused.length === ops.length) return { ...r, refused: [] }; // nothing went in: ESO is failing, not refusing
    return n;
  }
  // Billing: the runs of ESO's records list as it was last filtered (the same question asked again, every page), or of two
  // days, each told locked or not. ESO's statuses are Draft, Mobile and Locked; the Locked ones are found by the status filter
  // the Not sent list has always used (item 6, value 2), asked with every other filter left as it was. A run is `locked` only
  // if it is among those and its own status does not say otherwise, `open` only if it is not among them and its status does
  // not say locked; anything else is `unsure` and nothing is done with it. A wrong answer here becomes a wrong notification.
  async function listRuns(a) {
    const done = (r) => post('event', { name: 'listRuns', id: a.id, ...r });
    if (!S.xsrf) return done({ ok: false, error: 'Open any ESO page first so the extension can see your session.' });
    // `pad` (own days only): a day more is asked on each side, so a run of the call log's last day that ESO dates just past
    // midnight is still found by its number; the tab leaves those outside its days out of everything but that match
    const widen = (mdy, n) => { const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(String(mdy || '')); if (!m) return mdy; const d = new Date(+m[3], +m[1] - 1, +m[2] + n), two = (x) => String(x).padStart(2, '0'); return `${two(d.getMonth() + 1)}/${two(d.getDate())}/${d.getFullYear()}`; };
    const q = a.own ? { startDate: a.pad ? widen(a.from, -1) : a.from, endDate: a.pad ? widen(a.to, 1) : a.to, filters: [] } : S.listQuery;
    if (!q) return done({ ok: false, error: "ESO's records list has not been seen yet: open it and set its filters, or use your own days." });
    // every page of it, however many (a catch-up over many months is thousands of runs): the tab is told how far this is
    // after each page, which is also what keeps it waiting; `cut` only if ESO's list is longer than could be real
    // Days of the user's own are asked a month at a time (seen 2026-12-17: nearly two years asked as one list had ESO
    // taking seconds a page, and the check gave up after four minutes; a short span answers in a fifth of a second). Each
    // month starts on the day the one before ended, in case ESO's last day is not counted whole: a run met twice is kept once.
    let cut = false;
    const spans = (() => {
      const day = (t) => { const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(String(t || '')); return m ? new Date(+m[3], +m[1] - 1, +m[2]) : null; }, mdy = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
      const s = a.own ? day(q.startDate) : null, e = a.own ? day(q.endDate) : null; if (!s || !e || e < s) return [q];
      const out = []; for (let d = s; ;) { const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 30), last = end > e ? e : end; out.push({ ...q, startDate: mdy(d), endDate: mdy(last) }); if (last >= e) break; d = last; }
      return out;
    })();
    const search = async (filters, part) => {
      const rows = [];
      for (const span of spans) for (let index = 0; ; index += 100) {
        if (rows.length >= 200000) { cut = true; break; }
        const res = await rawRequest({ method: 'POST', url: apiUrl('/PatientCareRecords/Search'), headers: headersFor(true), timeout: 30000, body: JSON.stringify({ ...span, index, count: 100, filters }) });
        if (outcome(res) !== 'ok') return { error: outcome(res) === 'net' ? 'ESO did not answer. Check the signal and try again.' : `ESO refused the search: ${summarize(res)}` };
        const j = tryJSON(res.text), page = j && Array.isArray(j.data) ? j.data : [];
        rows.push(...page);
        post('event', { name: 'listRunsAt', id: a.id, part, n: rows.length });
        if (page.length < 100) break;
      }
      return { rows };
    };
    const fs = Array.isArray(q.filters) ? q.filters : [];
    const all = await search(fs, 'all'); if (all.error) return done({ ok: false, error: all.error });
    const locked = await search(fs.filter(f => f && f.fieldRef !== 'PCRSEARCHSTATUS').concat([{ fieldRef: 'PCRSEARCHSTATUS', itemId: 6, value: [2] }]), 'locked'); if (locked.error) return done({ ok: false, error: locked.error });
    if (cut) return done({ ok: false, error: "ESO's list for these days is longer than can be gone through at once. Check fewer days at a time." });
    const lockedIds = new Set(locked.rows.map(r => r && r.pcrId));
    const seen = new Set(), rows = [];
    for (const r of all.rows) {
      if (!r || !r.pcrId || r.deleted || seen.has(r.pcrId)) continue; seen.add(r.pcrId);
      const st = String(r.status || ''), saysOpen = /UNLOCK|DRAFT|MOBILE|PROGRESS/i.test(st), saysLocked = !saysOpen && /LOCK/i.test(st), among = lockedIds.has(r.pcrId);
      // a run somebody marked for deleting (Delete or Deleted typed into its number or its patient's name): told so, and
      // only then is the name passed on, so it can be found in ESO's list
      const number = String(r.incidentNumber || '').trim(), name = String(r.patientName || '').trim(), del = /delet/i.test(number + ' ' + name);
      rows.push({ pcrId: r.pcrId, incidentNumber: number, incidentDateTime: r.incidentDateTime || null, unitId: r.unitId || null, state: among && !saysOpen ? 'locked' : !among && !saysLocked ? 'open' : 'unsure', ...(del ? { del: true, patientName: name } : {}) });
    }
    done({ ok: true, rows, from: a.own ? a.from : q.startDate, to: a.own ? a.to : q.endDate, more: fs.filter(f => f && f.fieldRef !== 'PCRSEARCHSTATUS').length });
  }
  // The run's treatments, the patient's birthday and weight and the primary impression, as the tabs hold them now: what the
  // website's Drug Administration/Waste form asks for beside what ESO's Controlled Substances form has.
  // A correction from the AI's check: one of ESO's own fields set to one of its own choices, saved the way a template's
  // field is (held with no signal, and what ESO refuses is said).
  async function aiEdit(a) {
    const run = S.runs[a.recordId], done = (r) => post('event', { name: 'aiEdit', id: a.id, ...r });
    if (!run) return done({ ok: false, error: 'Run not found.' });
    if (run.locked) return done({ ok: false, error: 'The run is locked.' });
    const ops = (Array.isArray(a.ops) ? a.ops : []).filter(o => o && o.verb === 'EDIT' && typeof o.address === 'string' && o.fieldRef);
    if (!ops.length) return done({ ok: false, error: 'Nothing to change.' });
    const by = {}; for (const o of ops) (by[o.address.split('.')[0]] = by[o.address.split('.')[0]] || []).push(o);
    let held = false; const refused = [];
    for (const [scope, list] of Object.entries(by)) { const r = await saveOpsIsolating(run, scope, list, 'AI correction', 'template'); if (!r.ok) return done({ ok: false, error: summarize({ status: r.status, text: r.body }) }); held = held || !!r.held; for (const x of (r.refused || [])) refused.push({ address: x.op.address, error: x.error }); }
    scheduleValidate(run, 300);
    done({ ok: true, held, refused });
  }
  async function wasteInfo(a) {
    const run = S.runs[a.recordId]; const out = { ok: !!run, treatments: [], dob: null, weightKg: null, impressionId: null };
    if (run) {
      try { const m = await currentModel(run, 'FlowchartTreatments'), raw = m && m.treatments; const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.values(raw) : []);
        out.treatments = list.filter(x => x && !x.softDeleted).map(x => ({ registryId: x.flowchartTreatmentRegistryId, date: x.treatmentDate || null, dose: x.dose != null ? x.dose : null, measure: x.measure != null ? x.measure : null, route: x.route != null ? x.route : null })); } catch (e) { /* not read */ }
      try { const m = await currentModel(run, 'Patient'), d = m && m.demographics; if (d) { out.dob = d.dob || null; out.weightKg = d.weightKg != null ? d.weightKg : (d.weight != null && d.weight !== '' ? Math.round(Number(d.weight) / 2.20462 * 10) / 10 : null); } } catch (e) { /* not read */ }
      try { const m = await currentModel(run, 'Narrative'); out.impressionId = m && m.clinicalImpression ? m.clinicalImpression.primaryImpressionId : null; } catch (e) { /* not read */ }
    }
    post('event', { name: 'wasteInfo', id: a.id, ...out });
  }
  // A crew member's own saved signature onto a provider line of the Signatures tab, as the app writes one (recorded: the
  // line's provider is the crew row's itemId, the signature its strokes with the time it was put there). ESO's four
  // provider lines are all just "Provider" on its page (seen 2026-12-07; "lead" is only the first one's name in the data),
  // so each person takes the next free line, in the order asked; a line that names someone else, or is signed, is never
  // touched, and a person is signed for once a run.
  const SIGN_SLOTS = ['lead', 'first', 'second', 'third'];
  async function autoSign(a) {
    const run = S.runs[a.recordId];
    const done = (r) => post('event', { name: 'autoSign', id: a.id, ...r });
    if (!run || run.locked || !a.pid || !a.itemId || !Array.isArray(a.strokes) || !a.strokes.length) return done({ ok: false });
    run.autoSigned = run.autoSigned || {};
    if (run.autoSigned[a.pid]) return done({ ok: true, slot: null });
    let ps = null;
    try { const m = await currentModel(run, 'Signatures'); ps = m && m.standardSignatures && m.standardSignatures.providerSignatures; } catch (e) { ps = null; }
    if (!ps || !('leadProviderId' in ps)) return done({ ok: false, later: true }); // the tab has not been read yet
    const signed = (s) => { const g = ps[s + 'ProviderSignature'], k = g && g.strokes; return !!(Array.isArray(k) ? k.length : k); };
    const who = (s) => ps[s + 'ProviderId'] || null;
    const have = SIGN_SLOTS.filter(s => (s + 'ProviderId') in ps);
    let slot = have.find(s => who(s) === a.itemId) || null, named = !!slot;
    if (slot && signed(slot)) slot = null;
    else if (!slot) slot = have.find(s => !who(s) && !signed(s)) || null;
    const mark = () => { run.autoSigned[a.pid] = Date.now(); persist(run); emit(); };
    if (!slot) { mark(); return done({ ok: true, slot: null }); }
    const d = new Date(), two = (n) => String(n).padStart(2, '0');
    const base = `signatures.standardSignatures.providerSignatures.${slot}Provider`, ref = slot.toUpperCase() + 'PROVIDER';
    const ops = [];
    if (!named) ops.push({ verb: 'EDIT', address: base + 'Id', fieldRef: ref, value: a.itemId, dataType: 'singleselect' });
    ops.push({ verb: 'EDIT', address: base + 'Signature.strokes', fieldRef: ref + 'SIGNATURE', value: { strokes: a.strokes, signTimestamp: `${two(d.getMonth() + 1)}/${two(d.getDate())}/${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}` }, dataType: 'strokes', isComplexType: true });
    const r = await saveOps(run, 'signatures', ops, 'signature', 'autosign');
    if (!r.ok) { log(run, `Signature: ESO would not take ${a.who || 'the crew member'}'s saved signature on provider line ${SIGN_SLOTS.indexOf(slot) + 1}. ${r.error || ''}`, 'warn'); mark(); return done({ ok: false, error: r.error }); }
    mark();
    log(run, `Signature: ${a.who || 'a crew member'}'s saved signature put on provider line ${SIGN_SLOTS.indexOf(slot) + 1}${r.held ? '; held until ESO answers' : ''}.`, r.held ? 'warn' : 'info');
    done({ ok: true, slot, held: !!r.held });
  }
  // the scene's address as the run has it now (a named location's, or one typed in), for "Copy from scene" on the patient's
  // address. Both are handed over where both are filled: which one the run uses is not guessed here.
  async function sceneAddress(a) {
    const run = S.runs[a.recordId]; const list = [];
    try {
      const m = run ? await currentModel(run, 'Incident') : null, s = m && m.scene;
      const take = (x, manual) => { if (!x || !String(x.address1 || '').trim()) return;
        list.push({ address1: String(x.address1).trim(), address2: String(x.address2 || '').trim(), city: String(x.city || '').trim(), zip: String(x.zip || x.postalCode || '').replace(/\D/g, '').slice(0, 5), county: String(x.county || '').trim(),
          placeId: manual ? x.placeId || null : null, stateId: manual && x.stateId != null ? x.stateId : null, state: manual ? null : x.stateAbbr || x.state || null, name: String(x.locationName || '').trim() }); };
      if (s) { take(s.predefinedAddress, false); take(s.manualAddress, true); }
    } catch (e) { /* no copy of the tab */ }
    post('event', { name: 'sceneAddress', id: a.id, list });
  }

  // ------------------------------------------------------------------ validation highlight
  // ESO's own validation summary (GET .../Validate) names every issue on the run: its field,
  // its tab, the reason (Required, Out of Sequence...), an error or a warning, and the row when
  // it is one vital's or one treatment's. With the setting on, the fields it names on the open
  // tab are outlined, red for an error and amber for a warning, the reason in the tooltip. It
  // is asked again after each tab load and each save, so a field that gets filled clears and
  // one that is emptied comes back. ESO's own summary, when the medic opens it, is used too.
  const VAL = { issues: null, recordId: null, at: 0, timer: null, busy: false, again: false, mo: null, moTimer: null };
  const VAL_CSS = 'eso-field.esosave-val-err, eso-display-field.esosave-val-err, eso-field-v2.esosave-val-err { outline: 2px solid #dc2626 !important; outline-offset: 2px; border-radius: 6px; }'
    + ' eso-field.esosave-val-warn, eso-display-field.esosave-val-warn, eso-field-v2.esosave-val-warn { outline: 2px solid #d97706 !important; outline-offset: 2px; border-radius: 6px; }';
  function valStyle() {
    if (document.getElementById('esosave-val-style')) return;
    const st = document.createElement('style'); st.id = 'esosave-val-style'; st.textContent = VAL_CSS; (document.head || document.documentElement).appendChild(st);
  }
  function scheduleValidate(run, delay) {
    if (!run || off() || S.settings.valHighlight === false) return;
    clearTimeout(VAL.timer); VAL.timer = setTimeout(() => validateRun(run), delay == null ? 1000 : delay);
  }
  async function validateRun(run, asked) { // `asked`: for the AI's check, wanted whether or not ESO's wants are outlined on the page
    if (off() || (S.settings.valHighlight === false && !asked) || !S.online || S.loggedOut || !run || run.locked || (run.tmp && !run.realId) || run.pendingCreate) return;
    if (VAL.busy) { VAL.again = true; return; }
    VAL.busy = true;
    try {
      const id = run.realId || run.recordId;
      const res = await rawRequest({ method: 'GET', url: apiUrl(`/PatientCareRecords/${id}/Validate?lrIsLinked=false`), headers: headersFor(false), timeout: 20000 });
      if (outcome(res) === 'ok') takeValidation(run, res.text);
    } catch (e) { /* nothing to show */ } finally {
      VAL.busy = false;
      if (VAL.again) { VAL.again = false; scheduleValidate(run, 500); }
    }
  }
  // The time of the entry (a set of vitals, a treatment, an assessment) an issue of ESO's is about, as HH:MM, from the
  // tab as it was last read: so "Out of Sequence" can say which one. Null where it cannot be told.
  function issueWhen(run, i) {
    try {
      if (!run || !Array.isArray(i.ids) || !i.ids.length) return null;
      const segs = String(i.address || '').split('.'), view = RUN_VIEWS[segs[0]], c = view && run.views[view]; if (!c) return null;
      const j = tryJSON(applyHeldToView(run, view, c.text)); let cur = j && j.data && j.data.model, item = null; const ids = i.ids.map(String);
      for (const seg of segs.slice(1, -1)) {
        cur = cur && cur[seg]; if (!cur || typeof cur !== 'object') return null;
        const list = Array.isArray(cur) ? cur : Object.values(cur).filter(x => x && typeof x === 'object' && x.itemId != null), hit = list.find(x => x && ids.includes(String(x.itemId)));
        if (hit) { cur = hit; item = hit; } else if (Array.isArray(cur)) return null;
      }
      if (!item) return null;
      const hm = (v) => { const m = /\b\d{1,2}\/\d{1,2}\/\d{4}[ T](\d{1,2}):(\d{2})/.exec(String(v == null ? '' : v)); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null; };
      return hm(cur && cur[segs[segs.length - 1]]) || Object.entries(item).filter(([k]) => /date|time/i.test(k)).map(([, v]) => hm(v)).find(Boolean) || null;
    } catch (e) { return null; }
  }
  // ESO's issues for the Quick PCR. An entry's issue is told with the entry's time; where the tab that holds the entry
  // has not been read since it was put there, it is read first (a moment, and never waited on for long).
  // the rows an issue of ESO's names, by ESO's own ids and by the ids the entries were sent under (ESO gives a new entry an id
  // of its own, kept in the run's keyMap; the Quick PCR knows an entry it just sent only by the id it sent)
  function rowIds(run, ids) {
    const out = Array.isArray(ids) ? ids.map(String) : [], map = (run && run.keyMap) || {};
    for (const [mine, theirs] of Object.entries(map)) if (out.includes(String(theirs)) && !out.includes(String(mine))) out.push(String(mine));
    return out;
  }
  async function valIssuesFor(a) {
    try {
      const run = S.runs[a.recordId];
      if (a.fresh && run) { try { await Promise.race([validateRun(run, true), new Promise(r => setTimeout(r, 12000))]); } catch (e) { /* the one last seen */ } } // asked for as it is now, not as last seen
      const list = VAL.issues && VAL.recordId === a.recordId ? VAL.issues.filter(i => i && i.fieldRef) : null;
      if (run && list) { const views = [...new Set(list.filter(i => Array.isArray(i.ids) && i.ids.length && issueWhen(run, i) == null).map(i => RUN_VIEWS[String(i.address || '').split('.')[0]]).filter(Boolean))];
        if (views.length) await Promise.race([Promise.all(views.map(v => currentModel(run, v).catch(() => null))), new Promise(r => setTimeout(r, 2500))]); }
    } catch (e) { /* told without the times */ }
    post('event', { name: 'valIssues', id: a.id, incidentNumber: (S.runs[a.recordId] || {}).incidentNumber || null, issues: VAL.issues && VAL.recordId === a.recordId ? VAL.issues.filter(i => i && i.fieldRef).map(i => ({ ref: String(i.fieldRef).toUpperCase(), err: i.severityId === 1, when: issueWhen(S.runs[a.recordId], i), msg: `${i.label || ((S.catalog && S.catalog.fields.find(f => f.r === String(i.fieldRef).toUpperCase())) || {}).n || String(i.address || i.fieldRef).split('.').pop()}: ${String(i.summary || i.description || '')}`, row: Array.isArray(i.ids) && i.ids.length > 0, ids: rowIds(S.runs[a.recordId], i.ids), why: String(i.summary || '') })) : null });
  }
  function takeValidation(run, text) {
    const j = tryJSON(text);
    const issues = j && Array.isArray(j.issues) ? j.issues : (j && j.data && Array.isArray(j.data.issues) ? j.data.issues : null);
    if (!issues) return;
    VAL.issues = issues; VAL.recordId = run.recordId; VAL.at = Date.now();
    post('event', { name: 'valNew', recordId: run.recordId });
    post('event', { name: 'validation', recordId: run.recordId, errors: issues.filter(i => i && i.severityId === 1).length, warnings: issues.filter(i => i && i.severityId !== 1).length });
    applyValidation();
  }
  // ESO's field elements know their own field config through the model controller ESO's app
  // hangs on them; failing that, the model path the template binds them to ends with the address
  function fieldRefOf(el) {
    try {
      const ng = window.angular && typeof window.angular.element === 'function' ? window.angular.element(el).controller('ngModel') : null;
      const cfg = ng && ng.$viewModel && typeof ng.$viewModel.fieldConfig === 'function' ? ng.$viewModel.fieldConfig() : null;
      if (cfg && cfg.fieldRef) return { ref: String(cfg.fieldRef).toUpperCase(), address: String(cfg.address || '') };
    } catch (e) { /* not one of ESO's fields */ }
    const m = el.getAttribute('ng-model') || '';
    return m ? { ref: null, address: m } : null;
  }
  function applyValidation() {
    const on = !off() && S.settings.valHighlight !== false && VAL.issues && S.currentRecordId === VAL.recordId;
    const byRef = new Map();
    for (const i of (on ? VAL.issues : [])) {
      if (!i || !i.fieldRef) continue;
      const key = String(i.fieldRef).toUpperCase(), sev = i.severityId === 1 ? 'err' : 'warn';
      const cur = byRef.get(key);
      if (!cur || (cur.sev === 'warn' && sev === 'err')) byRef.set(key, { sev, msg: String(i.summary || i.description || ''), rows: Array.isArray(i.ids) && i.ids.length > 0, address: String(i.address || '') });
    }
    if (byRef.size) valStyle();
    const els = document.querySelectorAll('eso-field, eso-display-field, eso-field-v2');
    for (const el of els) {
      let hit = null;
      const f = byRef.size ? fieldRefOf(el) : null;
      if (f && f.ref) hit = byRef.get(f.ref) || null;
      else if (f && f.address) { for (const v of byRef.values()) { const tail = v.address.split('.').slice(1).join('.'); if (tail && f.address.endsWith('.' + tail)) { hit = v; break; } } }
      // an issue on one row of a list (one treatment's provider) names the row, not a field on the tab
      if (hit && hit.rows) hit = null;
      const want = hit ? 'esosave-val-' + hit.sev : null;
      for (const c of ['esosave-val-err', 'esosave-val-warn']) if (c !== want && el.classList.contains(c)) el.classList.remove(c);
      if (want && !el.classList.contains(want)) el.classList.add(want);
      if (hit) { if (el.getAttribute('data-esosave-val') !== hit.msg) { el.setAttribute('data-esosave-val', hit.msg); el.title = hit.msg; } }
      else if (el.hasAttribute('data-esosave-val')) { el.removeAttribute('data-esosave-val'); el.removeAttribute('title'); }
    }
    // ESO redraws its fields as the medic moves about the tab: keep the outlines on the new elements
    if (!VAL.mo && typeof MutationObserver === 'function' && document.body) {
      VAL.mo = new MutationObserver(() => { if (!VAL.issues) return; clearTimeout(VAL.moTimer); VAL.moTimer = setTimeout(applyValidation, 250); });
      VAL.mo.observe(document.body, { childList: true, subtree: true });
    }
  }

  // ------------------------------------------------------------------ Templates: the fill
  // A template is fields (address -> ref, type, value) and items (a vital, a treatment, an
  // assessment, a history entry...) to add. It is written the way the app writes: one autosave
  // per tab with the app's own ops, held when there is no signal, with a progress event per tab.
  const pad2 = (n) => String(n).padStart(2, '0');
  const esoNow = () => { const d = new Date(); return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; };
  function templateValue(t, v) {
    if (v === null || v === undefined || v === '') return null;
    if (t === 'integer') return typeof v === 'number' ? v : (String(v).trim() !== '' && !isNaN(Number(v)) ? Number(v) : v);
    if (t === 'boolean') return v === true || v === 'true' || v === 1;
    if (t === 'string' || t === 'number' || t === 'phone' || t === 'ssn') return String(v); // the app sends these as text
    if (t === 'pertinentNegative') return typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v; // recorded: the id as a number
    return v;
  }
  function templateOps(body, withItems) {
    const byScope = {};
    const push = (op) => { const sc = op.address.split('.')[0]; (byScope[sc] = byScope[sc] || []).push(op); };
    // ESO's own boxes stop at the length its field list gives (the notes of a vital's ECG: 255 characters). A longer text
    // sent from here was answered HTTP 500 with no reason (the monitor's reading as the ECG notes, 2026-12-10), so a text is
    // cut to fit before it goes, at a whole word.
    const maxLen = new Map(((S.catalog && S.catalog.fields) || []).filter(f => f && f.c && f.c.length && f.c.length.max > 0).map(f => [f.a, f.c.length.max]));
    const fit = (a, v) => { const n = typeof v === 'string' ? maxLen.get(a) : 0; if (!n || v.length <= n) return v; const cut = v.slice(0, n), sp = cut.lastIndexOf(' '); return (sp > n * 0.6 ? cut.slice(0, sp) : cut).trim(); };
    for (const [a, f] of Object.entries(body.fields || {})) {
      if (!f || !f.r) continue;
      if (f.clear === true) { push({ verb: 'EDIT', address: a, fieldRef: f.r, value: /^(string|phone|ssn)$/.test(f.t) ? '' : null, dataType: f.t }); continue; } // an answer taken off that is on the run: cleared as ESO's own screen clears it (a text box emptied is an empty text, anything else is null: seen in recorded runs)
      if (f.t === 'multiselect') {
        // choices to take off the run first (a crew member's role un-picked in the Quick PCR), then the ones to add
        for (const v of (Array.isArray(f.del) ? f.del : [])) if (v !== null && v !== '') push({ verb: 'DELETE', address: `${a}.['${v}']`, fieldRef: f.r, value: null, dataType: 'multiselect' });
        for (const v of (Array.isArray(f.v) ? f.v : [f.v])) if (v !== null && v !== '' && v !== undefined) push({ verb: 'ADD', address: `${a}.['${v}']`, fieldRef: f.r, value: v, dataType: 'multiselect' });
        continue;
      }
      const v = templateValue(f.t, f.v); if (v === null) continue;
      push({ verb: 'EDIT', address: a, fieldRef: f.r, value: fit(a, v), dataType: f.t });
    }
    // a field that only shows once another is answered (a refusal reason after the disposition) must follow it, as it would from the screen: plain edits first, in ESO's own field order, then the multi-pick adds
    const order = new Map(((S.catalog && S.catalog.fields) || []).map((f, i) => [f.a, i]));
    // how the call ended goes first of all: ESO refuses the transport's fields and the level of service on a run with no
    // disposition yet, and its own field order has them ahead of it (seen 2026-12-04)
    const FIRST = /^incident\.disposition\.(unitDispositionItemID|patientEvaluationCareDispositionItemID|crewDispositionItemID|transportDispositionItemID)$/;
    const rank = (op) => (FIRST.test(op.address) ? -1e6 : 0) + (op.verb === 'ADD' ? 1e6 : 0) + (order.has(op.address.replace(/\.\['[^']*'\]$/, '')) ? order.get(op.address.replace(/\.\['[^']*'\]$/, '')) : 5e5);
    for (const sc of Object.keys(byScope)) byScope[sc].sort((x, y) => rank(x) - rank(y));
    for (const it of (withItems === false ? [] : (body.items || []))) {
      if (!it || !it.root || !it.r) continue;
      const k = typeof it.key === 'string' && /^[0-9a-f-]{20,}$/i.test(it.key) ? it.key : uuid(), base = `${it.root}.['${k}']`, F = it.fields || {}, used = new Set();
      const val = (rel) => { const f = F[rel]; used.add(rel); return f ? templateValue(f.t, f.v) : null; };
      let init = {};
      // the time the entry was made, when it carries one (the Quick PCR's entries do); otherwise now
      const when = typeof it.at === 'number' && it.at > 0 ? fmtEsoLocal(new Date(it.at)) : esoNow();
      switch (it.kind) {
        case 'vital': init = { vitalSignDateTime: when }; break;
        case 'treatment': init = { flowchartTreatmentRegistryId: val('flowchartTreatmentRegistryId'), treatmentDate: when }; break;
        case 'assessment': init = { assessmentDate: when, assessmentTime: when }; break;
        case 'history': case 'allergy': case 'medication': case 'belonging': init = { itemId: val('itemId') }; break;
        case 'sign': init = { primaryId: val('primaryId'), signId: val('signId'), isPrimary: F.isPrimary ? !!templateValue('boolean', F.isPrimary.v) : true }; used.add('isPrimary'); break;
        default: init = {};
      }
      if (Object.values(init).some(v => v === null)) continue; // an item without its key (a treatment with no treatment)
      push({ verb: 'ADD', address: base, fieldRef: it.r, value: init, dataType: it.t || 'collectionWithData', isComplexType: true });
      for (const [rel, f] of Object.entries(F)) {
        if (used.has(rel) || !f || !f.r) continue;
        if (f.t === 'multiselect') { for (const v of (Array.isArray(f.v) ? f.v : [f.v])) if (v !== null && v !== '') push({ verb: 'ADD', address: `${base}.${rel}.['${v}']`, fieldRef: f.r, value: v, dataType: 'multiselect' }); continue; }
        const v = templateValue(f.t, f.v); if (v === null) continue;
        push({ verb: 'EDIT', address: `${base}.${rel}`, fieldRef: f.r, value: fit(`${it.root}.${rel}`, v), dataType: f.t });
      }
      if (it.kind === 'assessment') {
        // the findings as the template carries them (the page side has already added Not Assessed on the areas ESO seeds), one ADD each, as ESO's own screen writes them
        for (const fd of (it.findings || [])) if (fd && fd.loc && fd.id) push({ verb: 'ADD', address: `${base}.findings.['${uuid()}']`, fieldRef: 'ASSESSMENT2FINDINGS', value: { findingId: fd.id, findingLocationId: fd.loc, present: fd.present !== false }, dataType: 'binary', isComplexType: true });
      }
    }
    // Changes to entries already on the run (the Quick PCR's, 2026-12-11), each as ESO's own screen sends it (recorded from it):
    // a value EDITed at the entry's own address, null to clear it; a choice of an all-that-apply ADDed or DELETEd under it;
    // the entry's time EDITed. The entry keeps its place and its id on the run.
    for (const e of (withItems === false ? [] : (body.edits || []))) {
      if (!e || !e.root || !e.id) continue;
      const base = `${e.root}.['${e.id}']`;
      for (const [rel, f] of Object.entries(e.set || {})) {
        if (!f || !f.r) continue;
        if (f.t === 'multiselect') {
          for (const v of (Array.isArray(f.del) ? f.del : [])) if (v !== null && v !== '') push({ verb: 'DELETE', address: `${base}.${rel}.['${v}']`, fieldRef: f.r, value: null, dataType: 'multiselect' });
          for (const v of (Array.isArray(f.add) ? f.add : [])) if (v !== null && v !== '') push({ verb: 'ADD', address: `${base}.${rel}.['${v}']`, fieldRef: f.r, value: v, dataType: 'multiselect' });
          continue;
        }
        const v = f.v === null || f.v === undefined ? null : templateValue(f.t, f.v);
        push({ verb: 'EDIT', address: `${base}.${rel}`, fieldRef: f.r, value: v === null ? null : fit(`${e.root}.${rel}`, v), dataType: f.t });
      }
      for (const t of (Array.isArray(e.times) ? e.times : [])) if (t && t.rel && t.r && typeof t.at === 'number' && t.at > 0) push({ verb: 'EDIT', address: `${base}.${t.rel}`, fieldRef: t.r, value: fmtEsoLocal(new Date(t.at)), dataType: t.t || 'datetime' });
    }
    return byScope;
  }
  const SCOPE_ORDER = ['incident', 'patient', 'vitals', 'flowchartTreatments', 'assessments', 'narrative', 'forms', 'billing', 'signatures'];
  async function fillTemplate(a) {
    const run = S.runs[a.recordId];
    const fail = (error) => post('event', { name: 'templateFilled', recordId: a.recordId, ok: false, error, auto: a.auto || null });
    if (!run) return fail('Run not found.');
    if (run.locked) return fail('The run is locked.');
    const byScope = templateOps(a.body || {}, a.items !== false);
    const scopes = Object.keys(byScope).sort((x, y) => SCOPE_ORDER.indexOf(x) - SCOPE_ORDER.indexOf(y));
    const extra = Array.isArray(a.extra) ? a.extra.filter(op => op && typeof op.address === 'string' && /^patient\./.test(op.address)) : [];
    const total = scopes.reduce((n, sc) => n + byScope[sc].length, 0);
    const rem = Array.isArray(a.remove) ? a.remove.filter(x => x && typeof x.root === 'string' && x.r && (x.eso || (x.id != null && x.key))) : [];
    // (0.20.13) what goes beside the fields counts as something to send: the protocols' Adult or Child and the patient's place.
    // A send of only one of those (Adult picked after a protocol was already on the run as Child) was answered "empty" here,
    // never reached the protocols, and was tried again every 45 seconds for nothing while the button said Sent.
    if (!total && !extra.length && !rem.length && a.protocolAge == null && !a.place) return fail('The template is empty.');
    let done = 0, held = false; const refused = [], written = [];
    const fieldName = (op) => { const addr = op.address.replace(/\.\['[^']*'\]/g, ''); const f = ((S.catalog && S.catalog.fields) || []).find(x => x.a === addr || x.a === addr.replace(/\.[^.]+$/, '')); return f ? f.n : addr; };
    if (!a.auto) post('event', { name: 'templateProgress', recordId: a.recordId, done, total, scope: scopes[0] });
    for (const sc of scopes) {
      const r = await saveOpsIsolating(run, sc, byScope[sc], sc + ' tab', 'template');
      if (!r.ok) { log(run, `Template "${a.tplName || ''}": could not fill the ${sc} tab. ${r.error}${r.body ? ' Body: ' + String(r.body).slice(0, 1000) : ''}`, 'error'); return post('event', { name: 'templateFilled', recordId: a.recordId, ok: false, error: r.error, written, refused, auto: a.auto || null }); }
      if (r.held) held = true;
      // what the fill wrote of the call's own (a time, a crew member's role) is the run's now, as it would be from ESO's own save
      { const took = byScope[sc].filter(op => !r.refused.some(x => x.op === op)); noteTimes(run, took); noteListOps(run, took.filter(op => /^incident\.crew\./.test(op.address || ''))); }
      // which entry it belongs to (a vital by its time), and what kind of thing was sent (never the words themselves), so that
      // what ESO would not take can be found again
      const entryAt = {}; for (const op of byScope[sc]) { const m = op.verb === 'ADD' && op.value && typeof op.value === 'object' && /\.\['([^']+)'\]$/.exec(op.address), t = m && (op.value.vitalSignDateTime || op.value.treatmentDate || op.value.assessmentDate); if (t) entryAt[m[1]] = String(t).slice(11, 16); }
      for (const e of ((a.body && a.body.edits) || [])) if (e && e.id && e.hm) entryAt[e.id] = String(e.hm);
      const entryOf = (op) => { const m = /\.\['([^']+)'\]/.exec(op.address); return m && entryAt[m[1]] ? ` of the ${entryAt[m[1]]} entry` : ''; };
      const sentAs = (op) => { const v = op.value; return `${op.verb} ${op.dataType || ''}: ${v === null || v === undefined ? 'nothing' : typeof v === 'string' ? `a text of ${v.length} character${v.length === 1 ? '' : 's'}` : typeof v === 'object' ? `an entry (${Object.keys(v).join(', ')})` : `${typeof v} ${v}`}`; };
      for (const x of r.refused) { const name = fieldName(x.op) + entryOf(x.op); refused.push({ scope: sc, name, address: x.op.address, error: x.error }); log(run, `Template "${a.tplName || ''}": ESO would not take ${name} (${x.op.address}; sent as ${sentAs(x.op)}) on the ${sc} tab: ${x.error}. Left out.`, 'warn'); }
      written.push(sc);
      done += byScope[sc].length;
      if (!a.auto) post('event', { name: 'templateProgress', recordId: a.recordId, done, total, scope: sc, held });
    }
    if (a.tplId) { run.tplFilled = run.tplFilled || {}; run.tplFilled[a.tplId] = Date.now(); persist(run); }
    if (extra.length) { // as the facesheet fill always wrote them: one save, a phone with its number and its kind together
      const r = await saveOps(run, 'patient', extra, 'facesheet', 'template');
      if (!r.ok) { refused.push({ scope: 'patient', name: 'From the facesheet (middle name, SSN, phones)', address: 'patient', error: r.error }); log(run, `Template "${a.tplName || ''}": ESO would not take what the facesheet gave: ${r.error}.`, 'warn'); }
      else if (r.held) held = true;
    }
    if (rem.length) { // entries un-picked on the Quick PCR that are on the run: ESO's own delete of each (as its own screens send it,
      // captured 2026-12: DELETE at the entry's address, the collection's own reference and type, no value)
      const groups = {}; for (const x of rem) (groups[x.root.split('.')[0]] = groups[x.root.split('.')[0]] || []).push(x);
      for (const [sc, list] of Object.entries(groups)) {
        const ops = [];
        let m = null; if (list.some(x => !x.eso)) { try { m = await currentModel(run, RUN_VIEWS[sc] || sc); } catch (e) { m = null; } }
        for (const x of list) {
          // an entry known by its own id on the run (a vital, a treatment, an assessment the form shows): ESO's delete at its address
          if (x.eso) { ops.push({ verb: 'DELETE', address: `${x.root}.['${x.eso}']`, fieldRef: x.r, value: null, dataType: x.t || 'collectionWithData' }); continue; }
          const raw = m ? x.root.split('.').slice(1).reduce((o, k) => (o && typeof o === 'object' ? o[k] : null), m) : null;
          const rows = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.entries(raw).map(([k, r]) => (r && typeof r === 'object' ? { itemId: k, ...r } : null)) : []);
          const hits = rows.filter(r => r && r.softDeleted !== true && r.itemId != null && String(r[x.key]) === String(x.id)).map(r => r.itemId);
          // a history, a medication or an allergy is kept under the id of what it is: its address is known without the tab
          for (const k of (hits.length ? hits : x.key === 'itemId' ? [x.id] : [])) ops.push({ verb: 'DELETE', address: `${x.root}.['${k}']`, fieldRef: x.r, value: null, dataType: x.t || 'collectionWithData' });
        }
        if (!ops.length) continue;
        const r = await saveOpsIsolating(run, sc, ops, 'taken off on the Quick PCR', 'template');
        if (!r.ok) { refused.push({ scope: sc, name: 'Taking an entry off the run', address: ops[0].address, error: r.error }); log(run, `Template "${a.tplName || ''}": an entry un-picked on the form could not be taken off the run. ${r.error || ''}`, 'warn'); continue; }
        if (r.held) held = true;
        noteListOps(run, ops.filter(op => !r.refused.some(z => z.op === op)));
        for (const z of r.refused) { refused.push({ scope: sc, name: 'Taking an entry off the run', address: z.op.address, error: z.error }); log(run, `Template "${a.tplName || ''}": ESO would not take an entry off the run (${z.op.address}): ${z.error}. It is still on the run.`, 'warn'); }
      }
    }
    if (a.protocolAge != null) { // each protocol the run holds, whoever put it there and whenever, gets the age category the form's Adult or Child says
      try {
        const m = await currentModel(run, 'Narrative'), raw = m && m.clinicalImpression && m.clinicalImpression.protocolsUsed && m.clinicalImpression.protocolsUsed.items;
        const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.entries(raw).map(([k, x]) => (x && typeof x === 'object' ? { itemId: k, ...x } : null)) : []);
        const ops = list.filter(x => x && x.itemId != null && String(x.ageCategoryId) !== String(a.protocolAge)).map(x => ({ verb: 'EDIT', address: `narrative.clinicalImpression.protocolsUsed.items.['${x.itemId}'].ageCategoryId`, fieldRef: 'PROTOCOLSUSEDAGECATEGORYID', value: a.protocolAge, dataType: 'singleselect' }));
        if (ops.length) {
          const r = await saveOpsIsolating(run, 'narrative', ops, 'protocol age category', 'template');
          if (!r.ok) log(run, `Template "${a.tplName || ''}": the protocols' age category could not be written. ${r.error || ''}`, 'warn');
          else { if (r.held) held = true; for (const x of r.refused) { refused.push({ scope: 'narrative', name: 'Age Category of a protocol', address: x.op.address, error: x.error }); log(run, `Template "${a.tplName || ''}": ESO would not take the age category of a protocol (${x.op.address}): ${x.error}. Left out.`, 'warn'); } }
        }
      } catch (e) { /* the tab could not be read: the protocols this send added carry it themselves */ }
    }
    if (a.place) {
      const r = await saveOps(run, 'none', [{ verb: 'EDIT', address: 'patient.contact.address.placeId', fieldRef: 'PATIENTPLACEID', value: a.place, dataType: 'string', isComplexType: true }], 'place', 'template');
      if (!r.ok) { refused.push({ scope: 'patient', name: 'County (the place of the address)', address: 'patient.contact.address.placeId', error: r.error }); log(run, `Template "${a.tplName || ''}": ESO would not take the place of the patient's address: ${r.error}.`, 'warn'); }
      else if (r.held) held = true;
    }
    log(run, `Template "${a.tplName || ''}": filled ${total - refused.length} fields across ${scopes.length} tab${scopes.length === 1 ? '' : 's'}${refused.length ? `; ${refused.length} refused by ESO and left out` : ''}${held ? '; held until ESO answers' : ''}.`, refused.length || held ? 'warn' : 'good');
    post('event', { name: 'templateFilled', recordId: a.recordId, ok: true, held, total: total - refused.length, scopes, refused, auto: a.auto || null });
  }

  // The chart as ESO holds it now, every tab (re-read with signal, the saved copy otherwise, held
  // changes laid over it), for a template made from the run. `edited` names the fields this
  // device saw saved, so a deliberate No is told from a field never touched.
  const RUN_VIEWS = { incident: 'Incident', patient: 'Patient', vitals: 'Vitals', flowchartTreatments: 'FlowchartTreatments', assessments: 'Assessments', narrative: 'Narrative', forms: 'Forms', billing: 'Billing', signatures: 'Signatures' };
  async function runModels(a) {
    const run = S.runs[a.recordId];
    if (!run) return post('event', { name: 'runModels', id: a.id, ok: false, error: 'Run not found.' });
    const models = {}, missing = [];
    for (const [scope, view] of Object.entries(RUN_VIEWS)) {
      let m = null;
      try { m = await currentModel(run, view, view === 'Assessments' ? '?getAssessmentListsData=true' : ''); } catch (e) { m = null; }
      if (m) models[scope] = m; else missing.push(view);
    }
    const edited = new Set();
    for (const b of run.batches) for (const op of (b.ops || [])) if (op && op.verb === 'EDIT' && typeof op.address === 'string') edited.add(op.address);
    post('event', { name: 'runModels', id: a.id, ok: true, recordId: run.recordId, incidentNumber: run.incidentNumber, models, missing, edited: [...edited] });
  }

  // The chart as THIS BROWSER knows it, with no call to ESO (the owner, 2026-12-11: "the browser already knows"): each tab's
  // saved copy with every change this browser has seen since laid over it (ESO's own saves, the form's sends, what is still
  // held). The Quick PCR shows this. `keys` are the ids ESO gave in place of the ones a save was sent under.
  function knownModels(a) {
    const run = S.runs[a.recordId];
    if (!run) return post('event', { name: 'knownModels', id: a.id, ok: false, error: 'Run not found.' });
    const models = {}, missing = [];
    for (const [scope, view] of Object.entries(RUN_VIEWS)) {
      const c = run.views && run.views[view], j = c ? tryJSON(c.text) : null;
      if (!j || !j.data || !j.data.model) { missing.push(scope); continue; }
      for (const b of (run.batches || [])) {
        if (String(b.scope).toLowerCase() !== scope.toLowerCase() || b.status === 'rejected' || b.status === 'dropped') continue;
        if (b.status === 'acked' && (b.ackedAt || b.ts || 0) < (c.ts || 0) - 3000) continue; // the copy was read after it: it is in there
        for (const op of (b.ops || [])) { try { applyOp(j.data.model, op, run.keyMap); } catch (e) { /* best effort */ } }
      }
      models[scope] = j.data.model;
    }
    const edited = new Set();
    for (const b of (run.batches || [])) for (const op of (b.ops || [])) if (op && op.verb === 'EDIT' && typeof op.address === 'string') edited.add(op.address);
    post('event', { name: 'knownModels', id: a.id, ok: true, recordId: run.recordId, incidentNumber: run.incidentNumber, models, missing, edited: [...edited], keys: { ...(run.keyMap || {}) },
      attachments: Array.isArray(run.attachments) ? run.attachments.map(x => ({ itemId: x.itemId, name: x.name, description: x.description || '' })) : null });
  }

  // Blank views of a freshly created run, kept so a run can be started with no signal at all.
  function captureTemplate(run, view, text) {
    if (!S.templates || S.templates.recordId !== run.recordId) S.templates = { recordId: run.recordId, views: {}, crew: run.crew || null, ts: Date.now() };
    S.templates.views[view] = text;
    if (run.crew) S.templates.crew = run.crew;
    post('persistTemplates', { templates: S.templates });
  }
  function serveTemplate(run, view, url) {
    const t = S.templates && S.templates.views && S.templates.views[view];
    let text;
    if (t) {
      text = t.split(S.templates.recordId).join(run.recordId);
      const j = tryJSON(text);
      if (j && j.data && j.data.model) {
        if ('incidentNumber' in j.data.model) j.data.model.incidentNumber = run.incidentNumber;
        if (j.data.model.response && 'incidentNumber' in j.data.model.response) j.data.model.response.incidentNumber = run.incidentNumber;
        text = JSON.stringify(j);
      }
    } else {
      // No blank copy of this tab has been seen yet: hand the app the smallest thing that looks like one.
      const model = { crew: (S.templates && S.templates.crew) || run.crew || [], version: null };
      if (view === 'Incident') model.response = { incidentNumber: run.incidentNumber };
      text = JSON.stringify({
        data: { model, optionalData: { patients: [{ patientCareRecordId: run.recordId, isLocked: false, firstName: null, lastName: null }], pcrHeader: {} } },
        meta: { state: 'draft', esosaveSynthesized: true }, responseStatus: null,
      });
      log(run, `No signal: no saved blank copy of the ${view} tab yet, showing an empty one.`, 'warn');
    }
    return fakeOk(applyHeldToView(run, view, text), url);
  }

  // ------------------------------------------------------------------ XMLHttpRequest wrapper
  function deliver(xhr, res) {
    const rt = xhr.responseType || '';
    let response = res.text;
    if (rt === 'json') { response = tryJSON(res.text); if (response === undefined) response = null; }
    const props = {
      readyState: 4,
      status: res.netError ? 0 : res.status,
      statusText: res.netError ? '' : (res.statusText || ''),
      responseText: (rt === '' || rt === 'text') ? res.text : '',
      response,
      responseURL: res.url || xhr._es.url,
      responseXML: null,
    };
    for (const [k, v] of Object.entries(props)) {
      try { Object.defineProperty(xhr, k, { value: v, configurable: true, writable: false }); } catch (e) { /* ignore */ }
    }
    const hdrs = res.headers || '';
    try {
      Object.defineProperty(xhr, 'getAllResponseHeaders', { value: () => hdrs, configurable: true });
      Object.defineProperty(xhr, 'getResponseHeader', { value: (n) => { const m = new RegExp('^' + escapeRe(String(n)) + ':\\s*(.*)$', 'im').exec(hdrs); return m ? m[1].trim() : null; }, configurable: true });
    } catch (e) { /* ignore */ }
    const fire = (t) => { try { xhr.dispatchEvent(new ProgressEvent(t, { lengthComputable: false, loaded: 0, total: 0 })); } catch (e) { try { xhr.dispatchEvent(new Event(t)); } catch (_) { /* ignore */ } } };
    fire('readystatechange');
    fire(res.netError ? 'error' : 'load');
    fire('loadend');
  }

  class ESOSaveXHR extends RealXHR {
    constructor() { super(); this._es = { method: 'GET', url: '', headers: {}, async: true, virtual: false, sent: false }; }
    open(method, url, async, user, password) {
      this._es.method = String(method || 'GET');
      this._es.url = typeof url === 'string' ? url : String(url);
      this._es.async = async !== false;
      const kind = classify(this._es.method, this._es.url);
      this._es.kind = kind;
      const u = kind ? rewriteUrl(this._es.url) : this._es.url;
      return arguments.length > 2 ? super.open(method, u, async, user, password) : super.open(method, u);
    }
    setRequestHeader(name, value) {
      this._es.headers[name] = value;
      if (String(name).toLowerCase() === 'x-custom-xsrf-token' && value) S.xsrf = value;
      return super.setRequestHeader(name, value);
    }
    send(body) {
      const es = this._es;
      const rt = this.responseType || '';
      const kind = es.kind;
      const virtualizable = kind && es.async && (rt === '' || rt === 'text' || rt === 'json') && (body == null || typeof body === 'string');
      if (!virtualizable) {
        if (!off() && kind && kind.type === 'record' && kind.method === 'POST' && /^Attachments$/i.test(kind.tail) && typeof FormData !== 'undefined' && body instanceof FormData) {
          sendAttachment(this, body, kind); return;
        }
        if (kind) {
          this.addEventListener('loadend', () => {
            if (this.status === 0) setOnline(false, 'request failed');
          });
        }
        return super.send(body);
      }
      es.virtual = true;
      const req = { method: es.method, url: es.url, headers: es.headers, body: body == null ? undefined : body, timeout: this.timeout || 0, aborted: () => !!es.aborted };
      pipeline(kind, req).then(res => { if (!es.aborted) deliver(this, res); },
        () => { if (!es.aborted) deliver(this, { status: 0, statusText: '', text: '', headers: '', url: es.url, netError: true }); });
    }
    abort() { if (this._es.virtual) { this._es.aborted = true; return; } return super.abort(); }
  }
  window.XMLHttpRequest = ESOSaveXHR;

  // ------------------------------------------------------------------ fetch wrapper (ESO uses XHR, but be safe)
  if (realFetch) {
    window.fetch = async function (input, init) {
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || String(input);
        const method = (init && init.method) || (input && input.method) || 'GET';
        const kind = classify(method, url);
        const bodyOk = !init || init.body == null || typeof init.body === 'string';
        if (!kind || !bodyOk) return realFetch(input, init);
        const headers = {};
        const h = new Headers((init && init.headers) || (input && input.headers) || undefined);
        h.forEach((v, k) => { headers[k] = v; });
        const res = await pipeline(kind, { method, url, headers, body: init && init.body != null ? init.body : undefined });
        if (res.netError) throw new TypeError('Failed to fetch');
        const rh = new Headers();
        for (const line of (res.headers || '').split(/\r?\n/)) { const i = line.indexOf(':'); if (i > 0) { try { rh.append(line.slice(0, i).trim(), line.slice(i + 1).trim()); } catch (e) { /* ignore */ } } }
        return new Response(res.text, { status: res.status, statusText: res.statusText, headers: rh });
      } catch (e) {
        if (e instanceof TypeError) throw e;
        return realFetch(input, init);
      }
    };
  }

  // ------------------------------------------------------------------ signature canvas snapshots
  const blankCache = new Map();
  function isBlank(c, url) {
    const k = c.width + 'x' + c.height;
    if (!blankCache.has(k)) { const b = document.createElement('canvas'); b.width = c.width; b.height = c.height; blankCache.set(k, b.toDataURL('image/png')); }
    return blankCache.get(k) === url;
  }
  function labelFor(c) {
    let el = c;
    for (let i = 0; i < 8 && el; i++) {
      let sib = el.previousElementSibling;
      while (sib) {
        const t = (sib.innerText || sib.textContent || '').trim();
        if (t && t.length < 120) return t;
        sib = sib.previousElementSibling;
      }
      el = el.parentElement;
      if (el) {
        const lab = el.querySelector('label, h1, h2, h3, h4, h5, legend, .title, [class*="title" i], [class*="label" i]');
        const t = lab && (lab.innerText || lab.textContent || '').trim();
        if (t && t.length < 120) return t;
      }
    }
    return 'Signature';
  }
  function snapshot(c) {
    try {
      const url = c.toDataURL('image/png');
      if (!url || url.length < 200 || isBlank(c, url) || c.__esosaveLast === url) return;
      c.__esosaveLast = url;
      post('sig', { recordId: S.currentRecordId, ts: Date.now(), label: labelFor(c), dataUrl: url, w: c.width, h: c.height });
    } catch (e) { /* tainted canvas or similar */ }
  }
  function onPointerUp(ev) {
    const path = ev.composedPath ? ev.composedPath() : [];
    let c = path.find(n => n && n.tagName === 'CANVAS');
    if (!c && ev.target && ev.target.closest) c = ev.target.closest('canvas');
    if (!c) return;
    setTimeout(() => snapshot(c), 120);
  }
  for (const t of ['pointerup', 'touchend', 'mouseup']) document.addEventListener(t, onPointerUp, true);

  // ------------------------------------------------------------------ status / messaging with the extension
  function summary(run) {
    const counts = { total: run.batches.length, held: 0, rejected: 0, acked: 0, pending: 0 };
    const pages = {};
    for (const b of run.batches) { counts[b.status] = (counts[b.status] || 0) + 1; if (b.status !== 'dropped') pages[pageOf(b.scope)] = (pages[pageOf(b.scope)] || 0) + 1; }
    return {
      recordId: run.recordId, realId: run.realId, tmp: run.tmp, pendingCreate: !!run.pendingCreate,
      incidentNumber: run.incidentNumber, state: run.state, locked: run.locked, lockedAt: run.lockedAt,
      createdAt: run.createdAt, lastSeenAt: run.lastSeenAt, lastSavedAt: run.lastSavedAt,
      restoredFrom: run.restoredFrom, counts, pages, log: run.log.slice(-60), times: run.times || null, dates: run.dates || null,
      sends: (run.sends || []).map(x => ({ kind: x.kind, status: x.status, destinationName: x.destinationName, ts: x.ts })), emailedAt: run.emailedAt || null,
      lists: run.lists || null, owner: run.owner || null, autoSigned: run.autoSigned || null, crewIds: (run.crew || []).map(c => c && c.personnelId).filter(Boolean),
      crew: (run.crew || []).filter(c => c && c.itemId).map(c => ({ itemId: c.itemId, pid: c.personnelId || null, roles: Array.isArray(c.roleIds) ? c.roleIds : [], name: `${c.lastName || ''}, ${c.firstName || ''}`.replace(/^, |, $/g, '').trim() })), // ESO sends a crew row without the name: the card names the person by pid
      crewCerts: (run.crew || []).filter(c => c && c.personnelId).map(c => ({ id: c.personnelId, cert: c.certification || null })),
      hasViews: Object.keys(run.views).length, hasCrew: !!(run.crew && run.crew.length),
      attachments: (run.attachments || []).map(a => ({ itemId: a.itemId, name: a.name, description: a.description })), attFull: !!(run.attListAt && Array.isArray(run.attachments)),
      tplFilled: run.tplFilled || null,
    };
  }
  // What a support capture takes from the page side; never the session's token.
  function captureState() {
    return {
      version: VERSION, online: S.online, loggedOut: S.loggedOut, pushing: S.pushing, ready: S.ready, hasToken: !!S.xsrf,
      currentRecordId: S.currentRecordId, lastView: S.lastView, lastEvent: S.lastEvent, user: S.user, userId: S.userId,
      settings: S.settings, listFilter: S.listFilter || null, listSeen: S.listSeen || null, listDefs: S.listDefs || null, listBad: S.listBad || null, listLog: listRead('esosave.listLog', true) || [], listWant: (() => { const w = listWant(); return w ? { ...w, val: w.val ? `(${String(w.val).length} characters)` : '' } : null; })(), learnedTabs: Object.keys(S.tabRequests || {}),
      trail: S.trail, net: S.net, errors: S.errors, bundleShape: S.bundleShape || null,
    };
  }
  addEventListener('error', (e) => keepLast(S.errors, { at: Date.now(), msg: String(e.message || e.type), src: e.filename ? relUrl(e.filename) + ':' + e.lineno + ':' + e.colno : null, stack: e.error && e.error.stack ? String(e.error.stack).slice(0, 2000) : null }, 50));
  addEventListener('unhandledrejection', (e) => keepLast(S.errors, { at: Date.now(), msg: 'Unhandled rejection: ' + String(e.reason && e.reason.message || e.reason), stack: e.reason && e.reason.stack ? String(e.reason.stack).slice(0, 2000) : null }, 50));
  function buildStatus() {
    const runs = Object.values(S.runs).map(summary).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    return {
      version: VERSION, online: S.online, loggedOut: S.loggedOut, pushing: S.pushing, ready: S.ready, hasToken: !!S.xsrf,
      currentRecordId: S.currentRecordId, runs, lastEvent: S.lastEvent, lastView: S.lastView, user: S.user, userId: S.userId, org: S.org || null, listFilter: S.listFilter || null, listBad: S.listBad ? { why: S.listBad.why, status: S.listBad.status || null, miss: S.listBad.miss || null } : null, listKnown: Object.keys(LIST_NAMES).filter(k => !!listDefs()[k]),
      held: runs.reduce((n, r) => n + r.counts.held + (r.pendingCreate ? 1 : 0) + r.sends.filter(x => x.status === 'held').length, 0),
      unsent: S.unsent || null,
      rejected: runs.reduce((n, r) => n + (r.locked ? 0 : r.counts.rejected), 0), // a locked run can take no change
      hasTemplates: !!(S.templates && S.templates.views && S.templates.views.Incident),
    };
  }
  let emitTimer = null;
  function emit() {
    clearTimeout(emitTimer);
    emitTimer = setTimeout(() => post('status', buildStatus()), 50);
  }

  function mergeStored(stored) {
    for (const [id, r] of Object.entries(stored || {})) {
      if (!r || !Array.isArray(r.batches)) continue;
      const mem = S.runs[id];
      if (!mem) { S.runs[id] = { ...newRun(id), ...r, pushing: false }; continue; }
      const merged = { ...newRun(id), ...r, pushing: false };
      merged.views = { ...(r.views || {}), ...(mem.views || {}) };
      merged.keyMap = { ...(r.keyMap || {}), ...(mem.keyMap || {}) };
      merged.crew = mem.crew || r.crew || null;
      merged.incidentNumber = mem.incidentNumber || r.incidentNumber || null;
      merged.times = mem.times || r.times || null;
      merged.sends = [...(r.sends || []), ...(mem.sends || [])];
      merged.emailedAt = mem.emailedAt || r.emailedAt || null;
      merged.state = mem.state || r.state;
      merged.log = [...(r.log || []), ...(mem.log || [])];
      for (const b of mem.batches) merged.batches.push({ ...b, seq: merged.nextSeq++ });
      S.runs[id] = merged;
    }
  }
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.__esosave !== 'to-page') return;
    const { type, payload } = ev.data;
    try {
      if (type === 'init') {
        if (S.ready) return; // the stored state is merged once; a second copy would double every held batch
        mergeStored(payload.runs);
        for (const run of Object.values(S.runs)) if (settleRejected(run)) persist(run);
        if (payload.templates && payload.templates.views) S.templates = payload.templates;
        if (payload.fieldDefs && typeof payload.fieldDefs === 'object') for (const [k, v] of Object.entries(payload.fieldDefs)) if (Array.isArray(v) && !S.fieldDefs[k]) S.fieldDefs[k] = v;
        if (payload.tabRequests && typeof payload.tabRequests === 'object') {
          for (const [view, reqs] of Object.entries(payload.tabRequests)) if (Array.isArray(reqs)) for (const r of reqs) if (r && r.url) noteTabRequest(view, r.method || 'GET', r.url, r.body);
        }
        if (payload.settings) Object.assign(S.settings, payload.settings);
        if (payload.emailed && typeof payload.emailed === 'object') S.emailed = payload.emailed;
        S.ready = true;
        emit();
        scheduleUnsentScan(20000);
        if (anyHeld()) { log(null, 'Found changes held from before. Pushing as soon as ESO answers.', 'warn'); kick(500); }
      } else if (type === 'orgBlock') {
        S.orgBlocked = !!(payload && payload.blocked); emit();
      } else if (type === 'settings') {
        Object.assign(S.settings, payload || {}); emit(); applyValidation(); if (S.settings.valHighlight !== false && S.currentRecordId && S.runs[S.currentRecordId]) scheduleValidate(S.runs[S.currentRecordId], 200);
      } else if (type === 'action') {
        const a = payload || {};
        if (a.name === 'pushNow') { probe().then(() => kick(0)); }
        else if (a.name === 'pushIntoCurrent') { if (S.currentRecordId) restoreInto(a.recordId, S.currentRecordId, a.pages); else log(S.runs[a.recordId], 'Open a run in ESO first, then push into it.', 'warn'); }
        else if (a.name === 'pushIntoNew') { restoreInto(a.recordId, null, a.pages); }
        else if (a.name === 'pushBaseline') { if (S.currentRecordId && S.runs[a.recordId] && a.recordId !== S.currentRecordId) restoreInto(a.recordId, S.currentRecordId, null, true); }
        else if (a.name === 'retryRejected') { const run = S.runs[a.recordId]; if (run) { for (const b of run.batches) if (b.status === 'rejected') { b.status = 'held'; b.error = null; } persist(run); kick(0); } }
        else if (a.name === 'dropRejected') { const run = S.runs[a.recordId]; if (run) { for (const b of run.batches) if (b.status === 'rejected') b.status = 'dropped'; persist(run); emit(); } }
        else if (a.name === 'forget') { delete S.runs[a.recordId]; if (S.currentRecordId === a.recordId) S.currentRecordId = null; emit(); }
        else if (a.name === 'status') { emit(); }
        else if (a.name === 'note') { const run = S.runs[a.recordId]; if (run) log(run, String(a.msg || ''), a.level || 'info'); }
        else if (a.name === 'copyVital') { copyVital(a.recordId || S.currentRecordId, String(a.time || ''), Number(a.nth) || 0); }
        else if (a.name === 'copyTreatment') { copyTreatment(a.recordId || S.currentRecordId, String(a.key || ''), String(a.time || '')); }
        else if (a.name === 'copyAssessment') { copyAssessment(a.recordId || S.currentRecordId, String(a.key || ''), String(a.time || '')); }
        else if (a.name === 'send') { sendRecord(a.recordId, a.kind === 'email' ? 'email' : 'fax'); }
        else if (a.name === 'scanUnsent') { scheduleUnsentScan(0); }
        else if (a.name === 'facilities') { if (S.facilities) post('facilities', S.facilities); }
        else if (a.name === 'catalog') { if (S.catalog) post('catalog', S.catalog); }

        else if (a.name === 'attachUpload') { uploadScan(a); }
        else if (a.name === 'cadInUse') { cadInUse(a); }
        else if (a.name === 'listGo') { listGo(a).catch(() => {}); }
        // (0.20.10) the bar is up, it has filters, and ESO's list is on screen: if this page side has not seen ESO ask for its
        // list at all, ESO asked before it was in (Safari: the page side is put in a moment after the page starts; in Chrome it
        // is there first), and the list on screen is ESO's own while the bar says otherwise. Asked again, without a reload.
        else if (a.name === 'listLate') { if (!(S.listN || 0) && listWant()) { listNote('ESO had asked before ESO Save was in: asked again'); listGo({ auto: true }).catch(() => {}); } }
        else if (a.name === 'runModels') { runModels(a); }
        else if (a.name === 'knownModels') { knownModels(a); }
        else if (a.name === 'attachRemove') { removeAttachments(a).catch(e => post('event', { name: 'attachRemoved', id: a.id, ok: false, error: String(e && e.message || e), gone: [] })); }
        else if (a.name === 'places') { placeList(a.zip).then(list => post('event', { name: 'places', id: a.id, list }), () => post('event', { name: 'places', id: a.id, list: null })); }
        else if (a.name === 'valIssues') { valIssuesFor(a); }
        else if (a.name === 'capture') { post('event', { name: 'capture', id: a.id, state: captureState() }); }
        else if (a.name === 'sceneAddress') { sceneAddress(a); }
        else if (a.name === 'aiEdit') { aiEdit(a).catch(e => post('event', { name: 'aiEdit', id: a.id, ok: false, error: String(e && e.message || e) })); }
        else if (a.name === 'wasteInfo') { wasteInfo(a).catch(() => post('event', { name: 'wasteInfo', id: a.id, ok: false, treatments: [] })); }
        else if (a.name === 'listRuns') { listRuns(a).catch(e => post('event', { name: 'listRuns', id: a.id, ok: false, error: String(e && e.message || e) })); }
        else if (a.name === 'autoSign') { autoSign(a).catch(e => { try { console.error('esosave autoSign', e); } catch (x) { /* no console */ } post('event', { name: 'autoSign', id: a.id, ok: false, error: String(e && e.message || e) }); }); }
        else if (a.name === 'fillTemplate') { fillTemplate(a); }
      }
    } catch (e) { log(null, 'ESO Save internal error: ' + (e && e.message), 'error'); }
  });

  window.__esosave = Object.freeze({
    version: VERSION,
    status: buildStatus,
    run: (id) => { const r = S.runs[id]; return r ? JSON.parse(JSON.stringify({ ...r, pushing: undefined })) : null; },
    probe,
    kick: () => kick(0),
  });
  document.documentElement.setAttribute('data-esosave', VERSION);
  // Tell the extension side this script is listening. On browsers that load this file as a page
  // script (Safari) it can start a moment after the extension side, which would otherwise post
  // the stored state into thin air and lose every held change on a reload.
  post('hello', { version: VERSION });
  emit();
})();
