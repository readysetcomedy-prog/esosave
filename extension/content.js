/* ESO Save - extension-side content script (isolated world).
 *
 * - Makes sure the page-world interceptor (inject.js) is installed.
 * - Owns storage: every run's recorded batches, signature snapshots, blank-run templates, settings.
 * - Draws the always-visible status bar and the panel with the run list, restore buttons and log.
 */
(() => {
  'use strict';
  const api = (typeof browser !== 'undefined' && browser.storage) ? browser : chrome;
  const INJECT_SRC = /*__INJECT_SRC__*/null;

  // ---------------------------------------------------------------- install the page-world script
  function ensureInjected() {
    if (document.documentElement.hasAttribute('data-esosave')) return;
    // Chrome honours "world": "MAIN" in the manifest. Safari does not, so load the same file from
    // the extension bundle as a page script (allowed by every CSP that trusts the extension origin),
    // and as a last resort inline it (ESO's own CSP allows inline scripts).
    try {
      const s = document.createElement('script');
      s.src = api.runtime.getURL('inject.js');
      s.async = false;
      s.onload = () => s.remove();
      s.onerror = () => { s.remove(); injectInline(); };
      (document.head || document.documentElement).appendChild(s);
    } catch (e) { injectInline(); }
    setTimeout(() => { if (!document.documentElement.hasAttribute('data-esosave')) injectInline(); }, 1500);
  }
  function injectInline() {
    if (document.documentElement.hasAttribute('data-esosave') || !INJECT_SRC) return;
    try {
      const s = document.createElement('script');
      s.textContent = INJECT_SRC;
      (document.head || document.documentElement).appendChild(s);
      s.remove();
    } catch (e) { /* nothing else to try */ }
  }
  ensureInjected();

  const toPage = (type, payload) => window.postMessage({ __esosave: 'to-page', type, payload }, location.origin);

  // ---------------------------------------------------------------- storage
  const storage = api.storage.local;
  const sget = (keys) => new Promise(res => storage.get(keys, (v) => res(v || {})));
  const sset = (obj) => new Promise(res => storage.set(obj, () => res()));
  const sremove = (keys) => new Promise(res => storage.remove(keys, () => res()));
  const DEFAULT_SETTINGS = { signature: null, optOut: false, newRecordOff: true, valHighlight: true, quickTreatments: true, quickVitals: true, wasteForm: true, purgeHoursAfterLock: 0, probeSec: 20, heldProbeSec: 8, warmTabs: true, cardCollapsed: false, showTimes: true, sendPrompt: true, unsentList: true, quickHistory: true, quickMeds: true, quickAllergies: true, quickAcuity: true, quickDelays: true, quickTransport: true, quickAssess: true, quickDisposition: true, autoResponse: true, quickIncident: true, quickMechanism: true, quickFacilities: true, quickNarrative: true, quickPatient: true, quickRefusal: true, autoMileage: true, askBeforeLock: true, cadGate: true, vitalCopySkip: [], tplLocks: [], facilitySending: [], facilityDestination: [] };
  // The agency's standard facility chips (ids and names from ESO's saved facilities). Every install
  // starts with these; Settings can add or remove per device.
  const FAC = {
    sbl: { id: '540af5e7-fbc6-f011-ad8f-6045bdb72f5d', name: 'Sarah Bush Lincoln', typeId: 6540, label: 'SB Mattoon' },
    stA: { id: 'dbe3de86-fac6-f011-ad8f-6045bdb72f5d', name: 'Saint Anthony Memorial Hospital', typeId: 6540, label: 'St A Effingham' },
    fch: { id: '477b90bc-f9c6-f011-ad8f-6045bdb72f5d', name: 'Fayette County Hospital', typeId: 6540, label: 'FCH' },
    holy: { id: 'b7e49057-fcc6-f011-ad8f-6045bdb72f5d', name: 'HSHS Holy Family Hospital', typeId: 6540, label: 'Holy Family' },
    highland: { id: 'a703d04c-fcc6-f011-ad8f-6045bdb72f5d', name: "HSHS St Joseph's Highland", typeId: 6540, label: "Joe's Highland" },
    breese: { id: '3cf3a995-fbc6-f011-ad8f-6045bdb72f5d', name: "HSHS St Joseph's Breese", typeId: 6540, label: "Joe's Breese" },
    anderson: { id: '4b5e73d9-f9c6-f011-ad8f-6045bdb72f5d', name: 'Anderson Hospital', typeId: 6540, label: 'Anderson' },
    carle: { id: '5e4c73a3-fcc6-f011-ad8f-6045bdb72f5d', name: 'Carle Foundation Hospital', typeId: 6540, label: 'Carle' },
    stJ: { id: '7a149502-f8c6-f011-ad8f-6045bdb72f5d', name: "HSHS St. John's", typeId: 6540, label: "St John's" },
    barnes: { id: '5362d2f7-fdc6-f011-ad8f-6045bdb72f5d', name: 'Barnes Jewish Hospital', typeId: 6540, label: 'Barnes' },
    slu: { id: '946f8531-fec6-f011-ad8f-6045bdb72f5d', name: 'SSM Health Saint Louis University', typeId: 6540, label: 'SLU' },
    seo: { id: '6dac3b3f-f8c6-f011-ad8f-6045bdb72f5d', name: "HSHS St. Elizabeth's Hospital", typeId: 6540, label: 'SEO' },
  };
  // every standard chip is a hospital: its type on the Scene side (ESO's location types) and on
  // the Destination side (ESO's destination types) is Hospital
  for (const f of Object.values(FAC)) { f.type = 'Hospital'; f.destType = 'Hospital'; }
  DEFAULT_SETTINGS.facilitySending = ['sbl', 'stA', 'fch', 'holy', 'highland', 'breese', 'anderson'].map(k => ({ ...FAC[k] }));
  DEFAULT_SETTINGS.facilityDestination = ['sbl', 'stA', 'fch', 'holy', 'highland', 'anderson', 'carle', 'stJ', 'barnes', 'slu', 'seo'].map(k => ({ ...FAC[k] }));

  // Settings the crew may change; everything else in Settings is locked (set in the code).
  // Ask the owner whether a new setting is locked or open before adding it (see CLAUDE.md).
  // the groups a saved vital is made of, as ESO's own view lays them out; the copy can leave any out
  const VITAL_GROUPS = [['bloodPressure', 'Blood pressure'], ['pulse', 'Pulse'], ['respiration', 'Respirations'], ['etCO2SPO2CO', 'SpO2, EtCO2 and CO'], ['glucoseAndTemp', 'Glucose and temperature'],
    ['pain', 'Pain scale'], ['avpu', 'AVPU'], ['position', 'Patient side and posture'], ['glasgowComaScale', 'Glasgow Coma Scale'], ['revisedTraumaScore', 'Revised trauma score'], ['cardiacMonitoring', 'Cardiac monitoring (ECG)']];
  // Every setting a person or the agency may set. Which of them are locked (the agency's value on
  // every tablet) is itself the agency's choice, made on the Management tab; today's agency block
  // starts locked, the rest open. A person's row carries the open ones; the agency row the locked
  // ones, the lock list, the template locks and the managers.
  const ALL_SETTINGS = ['optOut', 'purgeHoursAfterLock', 'warmTabs', 'showTimes', 'sendPrompt', 'unsentList', 'askBeforeLock', 'cadGate', 'newRecordOff', 'valHighlight', 'quickTreatments', 'quickHistory', 'quickMeds', 'quickAllergies', 'quickAcuity', 'quickDelays', 'quickTransport', 'quickAssess', 'quickDisposition', 'autoResponse', 'quickIncident', 'quickMechanism', 'quickFacilities', 'quickNarrative', 'quickPatient', 'quickRefusal', 'autoMileage', 'wasteForm', 'quickVitals', 'vitalCopySkip', 'facilitySending', 'facilityDestination', 'signature', 'myBubbles', 'myBubblesOff', 'listPref'];
  const DEFAULT_LOCKS = ['purgeHoursAfterLock', 'warmTabs', 'showTimes', 'sendPrompt', 'unsentList', 'askBeforeLock', 'cadGate', 'newRecordOff'];
  const AGENCY_ONLY = ['tplLocks', 'locks', 'managers', 'features', 'pcsChecks', 'org', 'quickAuto', 'listSearch']; // always the agency's: never a person's, never a Settings switch
  const locksIn = (src) => Array.isArray(src && src.locks) ? src.locks.filter(k => ALL_SETTINGS.includes(k) && k !== 'signature' && k !== 'myBubbles' && k !== 'myBubblesOff' && k !== 'listPref') : DEFAULT_LOCKS.slice();
  const isLocked = (k) => locksIn(settings).includes(k);
  // The open settings follow the ESO login: one row per login in the agency's table, written when
  // the login is first seen and whenever they change something. Only these settings go there
  // (and the Quick PCR's counts of the choices picked most, `__use__:` rows); never a run, nor which runs were worked. The key is the project's public one.
  const ON_ESO = /(^|\.)esosuite\.net$/i.test(location.hostname);
  const SYNC = ON_ESO
    ? { url: 'https://qkprkwydxbtybaxylhln.supabase.co/rest/v1/esosave_users', key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFrcHJrd3lkeGJ0eWJheHlsaGxuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3MzY2MTc2MjYsImV4cCI6MjA1MjE5MzYyNn0.DNjMTLqWtB7KJfZc3I03ufAPoIx69eA6wCkvhgdp7u4' }
    : { url: location.origin + '/__db/esosave_users', key: 'test-anon' };
  const openSettings = (src) => { const locks = locksIn(settings); const o = {}; for (const k of ALL_SETTINGS) if (!locks.includes(k) && k in src) o[k] = src[k]; return o; };
  // The locked settings are the agency's: one row for all tablets, changed only by the agency's
  // owner (matched by ESO login name or agency person id) or a manager the owner gave that
  // permission, shown greyed out to everyone else.
  const lockedSettings = (src) => { const o = {}; for (const k of AGENCY_ONLY.concat(locksIn(src))) if (k in src) o[k] = src[k]; return o; };
  const AGENCY_ROW = '__agency__';
  const ADMIN = { name: 'GASTON, MICHAEL', id: 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0' };
  const isAdmin = () => (user && user.toUpperCase() === ADMIN.name) || (userId && userId === ADMIN.id);
  // Managers: people the owner named, each with their own permissions, kept in the agency row as
  // { personId: { name, perms: { lockSettings, lockTemplates, approveTemplates, deleteTemplates } } }.
  // Every manager sees the Management tab; what they lack there shows locked.
  const PERMS = [
    ['lockSettings', 'Lock and unlock settings', 'and set the locked ones for every tablet'],
    ['lockTemplates', 'Lock and unlock template fields', 'Lock fields in a template\'s editor, and the unlock list here'],
    ['approveTemplates', 'Approve templates', 'a template they share is approved as it is saved'],
    ['deleteTemplates', 'Delete templates', 'anyone\'s, from the Templates window or here'],
    ['preview', 'Try new features', 'Quick PCR and Make a Template work for them while they are off for the crews'],
    ['billing', 'Billing tab', 'the Billing tab on the card: ESO\'s records list checked against the website, both ways'],
    ['newRecord', 'New Record button', 'ESO\'s New Record button works for them while the agency has it greyed out for everyone else'],
  ];
  // "Don't use ESO Save": the login's own choice (saved to their row). With it on, the card stays
  // folded and nothing the extension does runs for them until they turn it back on.
  // Only for this organization (the owner, 2026-12-11). ESO loads each agency's setup from an address with that agency's id
  // in it (`org` in the status, from inject.js). With the requirement on (`settings.org = { on, id }`, the agency's, set by
  // the owner under Management from the id their own device sees), a sign-in to another organization gets nothing of ESO
  // Save: everything is off, as with "Don't use ESO Save", and the card says why. The owner is never shut out, so the switch
  // can always be turned off again (his own safeguard: "if everyone is getting locked out ... I'll simply turn off the
  // requirement"). An id not seen yet shuts no one out.
  let orgSeen = null, orgSent = null;
  const orgWant = () => (settings.org && typeof settings.org === 'object' && settings.org.on === true && settings.org.id) ? String(settings.org.id).toLowerCase() : null;
  const orgBlocked = () => { const want = orgWant(); return !!(want && orgSeen && orgSeen !== want && !isAdmin()); };
  const off = () => settings.optOut === true || orgBlocked();
  const managers = () => (settings.managers && typeof settings.managers === 'object' && !Array.isArray(settings.managers)) ? settings.managers : {};
  const myManager = () => (userId && managers()[userId]) || null;
  const can = (perm) => isAdmin() || !!(myManager() && myManager().perms && myManager().perms[perm]);
  // New features are off for the crews until the owner turns each on under Management (`features` in the agency row);
  // off, a feature is there only for the owner and for a manager given "Try new features", so it can be tried before it is released
  const FEATURES = [['quickPcr', 'Quick PCR', 'the interview form on the open run'], ['runTemplates', 'Make a Template', 'a template made from a run, on each run under Current Runs'], ['ai', 'AI check and narrative', 'Check PCR before Narrative and Generate narrative (D-CHART-MS), in the Quick PCR and in ESO\'s own narrative box; the check list goes to the billers'], ['cadTimes', 'Call times from the call log', 'the times of the call (dispatched, which is also ESO\'s PSAP call and call received; en route, on scene, left scene, at destination, call closed), its scene and its destination go onto the open run from the call log by themselves, with no CAD pull, when the call log\'s run number is the run\'s incident number; a time changed in ESO by hand is left alone'], ['aiPaper', 'AI paperwork', 'in the Quick PCR: a facesheet, PCS or monitor printout is read as soon as it is attached and put on the form, with the tip that explains it (each paper read costs money; with this off, papers are only read when a narrative is being made)']];
  // Who has a feature (the owner, 2026-12-11, after the website's own access list): it is off for everyone or on for everyone,
  // and a person named in its list is the exception (`features.people[<feature>][<person id>] = { on, name }`): on for them
  // while it is off for everyone, off for them while it is on. THE OWNER HAS NOTHING BY BEING THE OWNER: off for everyone is
  // off for him too until he ticks his own name ("the entire point here is that I need to make sure off for everyone is
  // actually working. I can't do that if I can still see it"). Nothing is ticked for him automatically either: what Management
  // shows is exactly who has it. A manager given "Try new features" has what is off for everyone, unless taken off by name.
  const previewer = (id) => { const m = managers()[id]; return !!(m && m.perms && m.perms.preview); };
  const featureBase = (F, k, id) => F[k] === true || previewer(id);
  const featureOn = (k) => {
    const F = settings.features && typeof settings.features === 'object' ? settings.features : {};
    const mine = userId && F.people && F.people[k] ? F.people[k][userId] : null;
    if (mine && typeof mine.on === 'boolean') return mine.on;
    return featureBase(F, k, userId);
  };
  // New Record is the one grant the owner does not hold by being the owner: it is off for them too
  const canNewRecord = () => !!(myManager() && myManager().perms && myManager().perms.newRecord);
  // the agency's tables (the RuralMed site): the call log and its users
  const AGENCY_DB = ON_ESO ? { url: 'https://qkprkwydxbtybaxylhln.supabase.co/rest/v1', key: SYNC.key } : { url: location.origin + '/__db', key: 'test-anon' };
  async function loadAll() {
    const all = await sget(null);
    const runs = {};
    for (const [k, v] of Object.entries(all)) if (k.startsWith('run:')) runs[k.slice(4)] = v;
    const settings = { ...DEFAULT_SETTINGS, ...(all.settings || {}) };
    if (!settings.facilityDefaults) { // first time with the standard facility chips: apply them once
      if (!(settings.facilitySending || []).length) settings.facilitySending = DEFAULT_SETTINGS.facilitySending.map(f => ({ ...f }));
      if (!(settings.facilityDestination || []).length) settings.facilityDestination = DEFAULT_SETTINGS.facilityDestination.map(f => ({ ...f }));
      settings.facilityDefaults = 1;
      await sset({ settings });
    }
    return { runs, templates: all.templates || null, settings, all };
  }
  async function purgeLocked(settings) {
    const { runs, all } = await loadAll();
    const hours = Number(settings.purgeHoursAfterLock);
    const cutoff = Date.now() - Math.max(0, hours) * 3600 * 1000;
    const stale = Date.now() - 30 * 24 * 3600 * 1000;
    // A refused change does not keep a run: once locked, the run can take no change, and a refusal
    // would otherwise keep it (and its signature images) on the device for good.
    const att = all.qpcrAtt && typeof all.qpcrAtt === 'object' ? all.qpcrAtt : {};
    const dead = Object.values(runs).filter(r => {
      if (r.batches.some(b => b.status === 'held')) return false;
      if ((att[r.recordId] || []).some(d => d.queued && !d.sent)) return false; // paperwork sent with no signal: it still has to go
      if ((r.sends || []).some(x => x.status === 'held')) return false;
      if (r.locked && r.lockedAt && r.lockedAt <= Math.min(cutoff, Date.now() - 10 * 60 * 1000)) return true;
      // a run nothing was saved to goes, unless the Quick PCR is holding something for it (a draft, a page not on ESO yet): the
      // form is filled before anything is sent, and what it holds must not go from under it
      if (!r.batches.length && !r.pendingCreate && !all['qpcr:' + r.recordId] && !(att[r.recordId] || []).some(d => !d.sent)) return true;
      return (r.lastSeenAt || 0) < stale;
    });
    // a Quick PCR draft goes with its run, and one left untouched for 30 days goes by itself
    const oldDrafts = Object.entries(all).filter(([k, v]) => k.startsWith('qpcr:') && (!v || (v.at || 0) < stale)).map(([k]) => k);
    if (oldDrafts.length) await sremove(oldDrafts);
    { // paperwork: pages of a run that is gone, and a page never sent in 30 days. The index is read again before it is changed, so a
      // page photographed while this ran is never lost to an old copy
      const gone = new Set(dead.map(r => r.recordId)), day = Date.now() - 24 * 3600 * 1000, drop = [];
      for (const rid of Object.keys(att)) for (const d of att[rid] || []) {
        if (gone.has(rid) || (!(('run:' + rid) in all) && (d.at || 0) < day) || (!d.sent && !d.queued && (d.at || 0) < stale)) drop.push([rid, d.id]);
      }
      if (drop.length) {
        await attLoad();
        for (const [rid, id] of drop) if (attIndex[rid]) attIndex[rid] = attIndex[rid].filter(d => d.id !== id);
        await attStore();
        await sremove(drop.map(([rid, id]) => attKey(rid, id)));
      }
    }
    if (!dead.length) return;
    const keys = [];
    for (const r of dead) { keys.push('run:' + r.recordId, 'sigs:' + r.recordId, 'qpcr:' + r.recordId); toPage('action', { name: 'forget', recordId: r.recordId }); }
    await sremove(keys.filter(k => k in all || k.startsWith('run:')));
  }

  let settings = { ...DEFAULT_SETTINGS };
  // The stored state goes to the page script once it is listening: when it is already there (the
  // manifest's MAIN-world script), right away; otherwise when it says hello. The page script
  // ignores a second copy.
  const booted = (async () => {
    const data = await loadAll();
    settings = data.settings;
    facilityTypes = data.all.facilityTypes || null;
    facHosp = data.all.facHosp && typeof data.all.facHosp === 'object' ? data.all.facHosp : null;
    orgSeen = typeof data.all.orgSeen === 'string' ? data.all.orgSeen : null; // the organization last seen on this device, until ESO shows it again
    openFold = new Set(Array.isArray(data.all.folds) ? data.all.folds : []);
    wasteSent = Object.fromEntries(Object.entries(data.all.wasteSent || {}).filter(([, at]) => Date.now() - at < 7 * 86400000));
    catalog = data.all.catalog || null;
    tpls = data.all.tpls || tpls;
    renderBar();
    await purgeLocked(settings);
    await sremove(['fieldDefs', 'knownViews']).catch(() => {}); // superseded keys from earlier versions
  })();
  async function sendInit() {
    await booted;
    const fresh = await loadAll();
    toPage('init', { runs: fresh.runs, templates: fresh.templates, settings, tabRequests: fresh.all.tabRequests || null, fieldDefs: fresh.all.fieldDefs2 || null, emailed: fresh.all.emailed || null });
  }
  (async () => {
    await booted;
    syncAgency();
    if (document.documentElement.hasAttribute('data-esosave')) await sendInit();
    setTimeout(() => { toPage('action', { name: 'facilities' }); toPage('action', { name: 'catalog' }); }, 1500);
    setInterval(() => purgeLocked(settings), 10 * 60 * 1000);
    setInterval(() => { if (orgBlocked()) syncAgency(); }, 5 * 60 * 1000); // shut out: the requirement is looked at again, so turning it off lets this device back in without a reload
    // a row that could not be written (no signal, table away) goes when signal is back
    setInterval(() => { if (syncDirty && user && lastStatus && lastStatus.online && Date.now() - syncLastTry > 10000) { if (syncedUser !== user) syncUser(); else pushUser(); } }, 5000);
  })();
  // The page script may have been injected before our listener existed; ask for a status once ready.
  window.addEventListener('message', async (ev) => {
    if (ev.source !== window || !ev.data || ev.data.__esosave !== 'to-ext') return;
    const { type, payload } = ev.data;
    if (type === 'hello') { sendInit(); }
    else if (type === 'persistRun' && payload && payload.run) {
      await sset({ ['run:' + payload.run.recordId]: payload.run });
    } else if (type === 'persistFieldDefs' && payload && payload.fieldDefs) {
      await sset({ fieldDefs2: payload.fieldDefs });
    } else if (type === 'event' && payload && payload.name === 'vitalCopied') {
      onVitalCopied(payload);
    } else if (type === 'event' && payload && payload.name === 'treatmentCopied') {
      onTreatmentCopied(payload);
    } else if (type === 'event' && payload && payload.name === 'assessmentCopied') {
      onAssessmentCopied(payload);
    } else if (type === 'facilities' && payload && Array.isArray(payload.items)) {
      facilities = payload;
      facilityTypes = { locationTypes: payload.locationTypes || [], destinationTypes: payload.destinationTypes || [], crew: payload.crew || [], lists: payload.lists || null };
      if (Array.isArray(payload.designations)) { facHosp = { designations: payload.designations, departments: payload.departments || [], loc: payload.locDepartments || {}, names: Object.fromEntries(payload.items.map(x => [String(x.id).toLowerCase(), x.name])) }; await sset({ facHosp }); }
      await sset({ facilityTypes });
      if (panelOpen && (panelView === 'settings' || panelView === 'management')) renderPanel(); layoutQuick();
    } else if (type === 'event' && payload && payload.name === 'valNew') {
      if (ed && ed.quick && ed.quick.recordId === payload.recordId) quickValidation(true); // ESO's validation of the run the form is open on has changed
      if (aiEsoBtn && lastStatus && lastStatus.currentRecordId === payload.recordId) aiEsoValidate(payload.recordId, false);
    } else if (type === 'event' && payload && payload.name === 'attached') {
      onAttached(payload);
    } else if (type === 'event' && payload && (payload.name === 'cadInUse' || payload.name === 'capture' || payload.name === 'runModels' || payload.name === 'knownModels' || payload.name === 'attachRemoved' || payload.name === 'valIssues' || payload.name === 'places' || payload.name === 'sceneAddress' || payload.name === 'autoSign' || payload.name === 'listRuns' || payload.name === 'wasteInfo' || payload.name === 'aiEdit')) {
      const w = pageWaits.get(payload.id); if (w) { pageWaits.delete(payload.id); w(payload); }
    } else if (type === 'event' && payload && payload.name === 'attachProgress') {
      onAttachProgress(payload);
    } else if (type === 'catalog' && payload && Array.isArray(payload.fields)) {
      catalog = payload; await sset({ catalog });
      if (tplWin) renderTemplates();
    } else if (type === 'event' && payload && payload.name === 'templateProgress') {
      onTemplateProgress(payload);
    } else if (type === 'event' && payload && payload.name === 'templateFilled') {
      if (payload.auto && cadWait.has(payload.auto)) { const w = cadWait.get(payload.auto); cadWait.delete(payload.auto); w(payload); } else if (payload.auto) onAutoFilled(payload); else onTemplateFilled(payload);
    } else if (type === 'event' && payload && payload.name === 'sendPrompt') {
      showSendPrompt(payload);
    } else if (type === 'event' && payload && payload.name === 'sent') {
      onSent(payload);
    } else if (type === 'persistEmailed' && payload && payload.pcrId) {
      const cur = (await sget('emailed')).emailed || {};
      cur[payload.pcrId] = payload.ts || Date.now();
      const cutoff = Date.now() - 60 * 24 * 3600 * 1000;
      for (const k of Object.keys(cur)) if (cur[k] < cutoff) delete cur[k];
      await sset({ emailed: cur });
    } else if (type === 'persistTabRequests' && payload && payload.tabRequests) {
      await sset({ tabRequests: payload.tabRequests });
    } else if (type === 'persistTemplates') {
      await sset({ templates: payload.templates });
    } else if (type === 'sig' && payload) {
      const key = 'sigs:' + (payload.recordId || 'unknown');
      const cur = (await sget(key))[key] || [];
      cur.push(payload);
      while (cur.length > 60) cur.shift();
      await sset({ [key]: cur });
      if (panelOpen) renderPanel();
    } else if (type === 'status' && payload) {
      lastStatus = payload;
      if (payload.org && payload.org !== orgSeen) { orgSeen = String(payload.org).toLowerCase(); sset({ orgSeen }); }
      orgSync();
      if (payload.currentRecordId && payload.currentRecordId !== cadSeenRun) { cadSeenRun = payload.currentRecordId; setTimeout(cadTimesCheck, 2500); } // a run was opened: its times are looked for
      if (!aiFinalResumed) setTimeout(aiFinalResume, 6500);
      attRetry(); autoSignSoon();
      // the Quick PCR's times follow ESO as they come in (a CAD import, a time entered on the page)
      if (tplWin && ed && ed.quick) { const el = tplWin.querySelector('[data-qtimes]'); if (el) { const t = document.createElement('template'); t.innerHTML = quickTimes(); if (t.content.firstElementChild && t.content.firstElementChild.outerHTML !== el.outerHTML) {
        // the call's times changed (CAD pulled): the whole form follows where nothing is being typed (a time asked as minutes is
        // worked out again, and one now past the end of its stretch is taken out); otherwise only the times do
        quickSettle(); quickWhenSync();
        const busy = ed.quick.modal || ed.quick.more || (shadow && shadow.activeElement && /^(INPUT|TEXTAREA)$/.test(shadow.activeElement.tagName));
        if (busy) el.replaceWith(t.content.firstElementChild); else renderEditor();
      } } }
      if (payload.userId !== undefined) userId = payload.userId;
      if (payload.user && payload.user !== user) { user = payload.user; sset({ user }); syncUser(); }
      maybeWarmTabs(payload);
      if (payload.runs.some(r => r.locked)) purgeLocked(settings);
      renderBar();
      renderTimes();
      layoutQuick();
      if (panelOpen) renderPanel();
      try { api.runtime.sendMessage({ type: 'badge', held: payload.held, rejected: payload.rejected, online: payload.online }); } catch (e) { /* worker asleep */ }
    }
  });

  // ---------------------------------------------------------------- UI
  let lastStatus = null;
  let user = null;       // the ESO login shown by the app
  let userId = null;     // their agency person id: the crew list of a run carries the same ids
  let syncedUser = null; // the login whose row has been fetched and applied
  let syncDirty = false; // a change of ours has not reached the table yet
  let syncLastTry = 0;
  let facilities = null; // ESO's saved facilities, from its configuration bundle
  let facilityTypes = null; // ESO's location and destination type tables, kept from the last bundle seen
  // ---- A hospital's designation and its department (the owner, 2026-12-11). They are ESO's own fields under the scene and the
  // destination on the Incident tab, entered by hand there (CAD does not bring them). The Quick PCR asks them where the run's
  // scene is a hospital (in Dispatched → On Scene) and where its destination is one (in Transport → Destination): the ten
  // likeliest as bubbles, the ones picked most moving up as they are used, More for the rest; a bubble tapped again is
  // un-picked, and one that is on the run is cleared there with the send. The answer is the choice's id (`qk.ans`); what ESO
  // is sent is `v` (a department is "<FACILITY ID>-<department number>").
  let facHosp = null; // { designations, departments, loc: { <facility id>: [department number | whole id] }, names }
  const FAC_FALLBACK = { 'incident.destination.predefinedAddress.hospitalDesignationID': { r: 'DESTINATIONPREDEFINEDHOSPITALDESIGNATIONID', t: 'singleselect' }, 'incident.destination.predefinedAddress.departmentID': { r: 'DESTINATIONPREDEFINEDDEPARTMENTSID', t: 'singleselect' } }; // as ESO's own save sent them (recorded 2026-12-07); the scene's come from ESO's field list only
  const FAC_TOP = { desig: ['Hospital (General)', 'Critical Access Hospital', 'Stroke-Primary Stroke Center (PSC)', 'Stroke-Acute Stroke Ready Hospital (ASRH)', 'Cardiac-STEMI/PCI Capable (24/7)', 'Cardiac-STEMI/PCI Capable', 'Stroke-Comprehensive Stroke Center (CSC)', 'Behavioral Health', 'Labor and Delivery', 'Pediatric Center'], dept: ['Emergency Department', 'Emergency Room', 'ER', 'ED', 'ICU', 'Intensive Care Unit', 'Med/Surg', 'Medical/Surgical', 'Cath Lab', 'Labor and Delivery', 'Radiology', 'Operating Room'] };
  const facAddr = (side, what) => `incident.${side}.predefinedAddress.${what === 'desig' ? 'hospitalDesignationID' : 'departmentID'}`;
  const facDef = (side, what) => { const a = facAddr(side, what), o = (catalog && catalog.own && catalog.own.places && catalog.own.places[a]) || FAC_FALLBACK[a]; return o ? { a, r: o.r, t: o.t, l: what === 'desig' ? 'SL.HOSPITALDESIGNATION' : 'SL.DEPARTMENTS', n: what === 'desig' ? 'Hospital Designation' : 'Department' } : null; };
  const facOf = (side) => (ed && ed.quick && ed.quick.fac && ed.quick.fac[side]) || null;
  function facEntries(side, what) {
    const h = facHosp, p = facOf(side); if (!h || !p || !p.hosp || !p.loc) return [];
    if (what === 'desig') return (h.designations || []).map(x => ({ id: x.id, n: x.name, v: x.id }));
    return ((h.loc || {})[String(p.loc).toLowerCase()] || []).map(x => { const n = typeof x === 'number' ? x : Number((/-(\d+)$/.exec(String(x)) || [])[1]), d = (h.departments || []).find(y => Number(y.id) === n); return d ? { id: d.id, n: d.name, v: typeof x === 'number' ? `${String(p.loc).toUpperCase()}-${x}` : x } : null; }).filter(Boolean);
  }
  const facShown = (side, what) => !!facDef(side, what) && facEntries(side, what).length > 0;
  const facTitle = (side, what) => { const p = facOf(side); return `${what === 'desig' ? 'Hospital designation' : 'Department'}${p && p.name ? `: ${p.name}` : side === 'scene' ? ' of the scene' : ' of the destination'}`; };
  let panelOpen = false;
  // a run is its crew's: listed for any login on its personnel list. A run whose crew is not
  // known yet falls back to the login that first worked it on this tablet.
  const mine = (r) => !user || (r.crewIds && r.crewIds.length ? !!userId && r.crewIds.includes(userId) : !r.owner || r.owner === user);
  let host, shadow, bar, panel;
  const fmtTime = (t) => t ? new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '';
  const fmtWhen = (t) => t ? new Date(t).toLocaleString([], { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
    .bar { position: fixed; left: 8px; bottom: 8px; width: 196px; z-index: 2147483646; border-radius: 10px; padding: 8px 10px;
           font-size: 12px; color: #fff; cursor: pointer; user-select: none; box-shadow: 0 4px 14px rgba(0,0,0,.3); transition: background .2s; line-height: 1.3; }
    .bar.good { background: #15803d; } .bar.warn { background: #b45309; } .bar.bad { background: #b91c1c; } .bar.info { background: #1d4ed8; }
    .bar.warn, .bar.bad { animation: pulse 1.6s ease-in-out infinite; }
    .copylayer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483640; }
    .quick { position: fixed; inset: 0; pointer-events: none; z-index: 2147483640; font: 13px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
    .copylayer .sheet, .quick .sheet { position: absolute; inset: 0; pointer-events: none; will-change: transform; }
    .quick .chip { position: fixed; pointer-events: auto; height: 28px; padding: 0 11px; border-radius: 14px; border: 1px solid #94a3b8; background: #fff; color: #1e293b; font: inherit; font-weight: 600; cursor: pointer; white-space: nowrap; box-shadow: 0 1px 2px rgba(0,0,0,.12); }
    .quick .chip:hover { border-color: #15803d; }
    .quick .chip.on { background: #15803d; border-color: #15803d; color: #fff; }
    .quick .chip.added { background: #dcfce7; border-color: #86efac; color: #166534; cursor: default; }
    .quick .chip.added::before { content: '✓ '; }
    .quick .chip.added.off { background: #fee2e2; border-color: #fca5a5; color: #991b1b; text-decoration: line-through; }
    .quick .chip.busy { opacity: .6; cursor: wait; }
    .quick .chip.other, .quick .allnone.other { border-style: dashed; color: #475569; font-weight: 600; }
    .quick .sw { position: fixed; pointer-events: auto; width: 34px; height: 26px; border-radius: 7px; border: 2px solid transparent; cursor: pointer; box-shadow: 0 1px 2px rgba(0,0,0,.25); }
    .quick .sw.red { background: #dc2626; } .quick .sw.yellow { background: #facc15; } .quick .sw.green { background: #16a34a; }
    .quick .sw.cur { border-color: #0f172a; box-shadow: 0 0 0 2px #fff, 0 0 0 4px #0f172a; }
    .quick .sw.busy { opacity: .5; cursor: wait; }
    .quick .allnone { position: fixed; pointer-events: auto; height: 30px; padding: 0 14px; border-radius: 8px; border: 1px solid #15803d; background: #fff; color: #15803d; font: inherit; font-weight: 700; cursor: pointer; white-space: nowrap; box-shadow: 0 1px 2px rgba(0,0,0,.12); }
    .quick .allnone:hover { background: #f0fdf4; }
    .quick .allnone.qpcr { background: #15803d; color: #fff; height: 32px; } .quick .allnone.qpcr:hover { background: #166534; }
    .quick .allnone.done { background: #dcfce7; border-color: #86efac; color: #166534; cursor: default; }
    .quick .need { position: fixed; pointer-events: none; border: 2px solid #dc2626; border-radius: 6px; box-shadow: 0 0 0 3px rgba(220,38,38,.15); }
    .quick .need::after { content: attr(data-msg); position: absolute; right: 6px; top: -11px; background: #dc2626; color: #fff; font: 700 11px/16px system-ui, sans-serif; padding: 1px 7px; border-radius: 8px; }
    .lbar { position: fixed; z-index: 2147483638; display: none; align-items: center; gap: 8px; box-sizing: border-box; font: 13px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; white-space: nowrap; }
    .lbar button, .lbar input, .lbar select { font: inherit; box-sizing: border-box; height: 32px; border-radius: 8px; border: 1px solid #94a3b8; background: #fff; color: #111; padding: 0 10px; margin: 0; }
    .lbar button { cursor: pointer; font-weight: 700; } .lbar .seg { display: flex; } .lbar .seg button { border-radius: 0; margin-left: -1px; } .lbar .seg button:first-child { border-radius: 8px 0 0 8px; margin-left: 0; } .lbar .seg button:last-child { border-radius: 0 8px 8px 0; }
    .lbar .seg button.on { background: #1d4ed8; border-color: #1d4ed8; color: #fff; position: relative; } .lbar .box { display: flex; flex: 1; min-width: 90px; max-width: 320px; } .lbar .box input, .lbar .box select { flex: 1; min-width: 0; border-radius: 8px 0 0 8px; } .lbar .box button { border-radius: 0 8px 8px 0; margin-left: -1px; padding: 0 9px; }
    .lbar .go { background: #16a34a; border-color: #16a34a; color: #fff; } .lbar .msg { color: #fff; background: #dc2626; border-radius: 8px; padding: 4px 8px; font-weight: 700; white-space: normal; max-width: 260px; font-size: 12px; }
    .lbar.b { color: #1e293b; } .lbar.b.drop { background: #fff; border: 1px solid #94a3b8; border-radius: 10px; padding: 8px 10px; box-shadow: 0 8px 24px rgba(0,0,0,.25); flex-wrap: wrap; height: auto !important; white-space: normal; }
    .lbar .dates { display: flex; flex-direction: column; gap: 1px; } .lbar .dates .hint { font-size: 10px; color: #475569; line-height: 1.1; } .lbar .dates span.r { display: flex; align-items: center; gap: 4px; } .lbar .dates input { height: 28px; padding: 0 6px; width: 132px; }
    .lbar label { display: flex; align-items: center; gap: 4px; font-weight: 700; cursor: pointer; } .lbar label input { height: 18px; width: 18px; padding: 0; }
    .lbar .reset.on { background: #fef3c7; border-color: #f59e0b; color: #78350f; }
    .lbar .go.dirty { background: #f59e0b; border-color: #d97706; color: #111; box-shadow: 0 0 0 3px rgba(245,158,11,.35); }
    .lsugg { position: fixed; z-index: 2147483639; background: #fff; border: 1px solid #94a3b8; border-radius: 8px; box-shadow: 0 8px 24px rgba(0,0,0,.25); max-height: 320px; overflow: auto; font: 14px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
    .lsugg button { display: block; width: 100%; text-align: left; border: 0; border-bottom: 1px solid #e2e8f0; background: #fff; color: #111; padding: 9px 12px; font: inherit; cursor: pointer; } .lsugg button:hover { background: #eff6ff; } .lsugg .none { padding: 9px 12px; color: #64748b; }
    .helpwin { position: fixed; inset: 0; z-index: 2147483647; background: #f8fafc; color: #111; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; display: flex; flex-direction: column; }
    .helpwin .hh { background: #15803d; color: #fff; display: flex; align-items: center; gap: 12px; padding: 12px 16px; } .helpwin .hh h1 { font-size: 20px; margin: 0; flex: 1; font-weight: 800; }
    .helpwin button { font: inherit; cursor: pointer; } .helpwin .hh button { border: 0; border-radius: 10px; padding: 10px 18px; font-weight: 700; background: #fff; color: #111; }
    .helpwin .ht { display: flex; gap: 8px; flex-wrap: wrap; padding: 10px 16px; background: #fff; border-bottom: 1px solid #e2e8f0; } .helpwin .ht button { border: 1px solid #cbd5e1; background: #fff; border-radius: 999px; padding: 7px 14px; font-weight: 700; color: #1e293b; } .helpwin .ht button.on { background: #1d4ed8; border-color: #1d4ed8; color: #fff; }
    .helpwin .hb { flex: 1; overflow: auto; padding: 18px 16px 60px; } .helpwin .hcol { max-width: 900px; margin: 0 auto; } .helpwin .hsub { color: #475569; margin: 0 0 16px; }
    .helpwin .hstep { background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 16px 18px; margin-bottom: 14px; } .helpwin .hstep h2 { font-size: 18px; margin: 0 0 6px; display: flex; align-items: center; gap: 10px; }
    .helpwin .hstep .n { flex: none; width: 30px; height: 30px; border-radius: 50%; background: #15803d; color: #fff; display: inline-flex; align-items: center; justify-content: center; font-size: 15px; font-weight: 800; }
    .helpwin .hstep p { margin: 0; } .helpwin .hstep canvas { display: block; max-width: 100%; height: auto; margin-top: 12px; border: 1px solid #cbd5e1; border-radius: 10px; }
    .helpnav { display: flex; justify-content: space-between; gap: 10px; margin-top: 6px; } .helpnav button { border: 1px solid #cbd5e1; background: #fff; border-radius: 10px; padding: 10px 16px; font-weight: 700; }
    .helplist button { display: block; width: 100%; text-align: left; border: 1px solid #cbd5e1; background: #fff; border-radius: 10px; padding: 10px 12px; margin: 0 0 8px; cursor: pointer; font: inherit; color: #111; } .helplist button b { display: block; font-size: 15px; } .helplist button span { color: #475569; font-size: 13px; }
    .upd { position: fixed; z-index: 2147483640; left: 50%; bottom: 14px; transform: translateX(-50%); display: flex; align-items: center; gap: 10px; background: #1e3a8a; color: #fff; border-radius: 12px; padding: 10px 14px; box-shadow: 0 8px 24px rgba(0,0,0,.3); font: 14px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; max-width: min(92vw, 640px); }
    .upd button { font: inherit; font-weight: 700; border: 0; border-radius: 8px; padding: 7px 12px; cursor: pointer; background: #facc15; color: #111; white-space: nowrap; } .upd button.x { background: transparent; color: #fff; padding: 4px 8px; }
    .times { position: fixed; z-index: 2147483639; display: flex; gap: 4px; align-items: stretch; pointer-events: none; font: 12px/1.15 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; white-space: nowrap; overflow: hidden; }
    .times .t { display: flex; flex-direction: column; align-items: center; justify-content: center; min-width: 46px; padding: 3px 6px; border-radius: 7px; background: rgba(255,255,255,.10); color: #fff; }
    .times .t .l { font-size: 10px; letter-spacing: .04em; text-transform: uppercase; opacity: .75; }
    .times .t .v { font-size: 15px; font-weight: 700; font-variant-numeric: tabular-nums; margin-top: 1px; }
    .times .t.empty .v { opacity: .35; font-weight: 400; }
    .times.tight { gap: 3px; } .times.tight .t { min-width: 40px; padding: 2px 3px; } .times.tight .t .v { font-size: 13px; } .times.tight .t .l { font-size: 9px; }
    .times.micro { gap: 2px; } .times.micro .t { min-width: 33px; padding: 1px 2px; border-radius: 5px; } .times.micro .t .v { font-size: 11px; } .times.micro .t .l { font-size: 7px; letter-spacing: 0; }
    .quick .allnone.tcopy { width: 26px; height: 22px; min-height: 22px; padding: 0; border-radius: 6px; background: #15803d; color: #fff; font: 15px/22px system-ui, sans-serif; text-align: center; box-shadow: 0 1px 3px rgba(0,0,0,.35); }
    .copylayer .esosave-copy { position: fixed; pointer-events: auto; width: 26px; height: 22px; margin: 0; padding: 0; border: 0; border-radius: 6px; background: #15803d; color: #fff; font: 15px/22px system-ui, sans-serif; text-align: center; cursor: pointer; box-shadow: 0 1px 3px rgba(0,0,0,.35); }
    .copylayer .esosave-copy:hover { background: #166534; }
    @keyframes pulse { 0%,100% { filter: brightness(1); } 50% { filter: brightness(1.25); } }
    .bar .title { display: flex; align-items: center; gap: 6px; font-weight: 700; font-size: 13px; }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: #fff; flex: none; }
    .bar .msg { margin-top: 3px; opacity: .95; word-break: break-word; }
    .bar .who { margin-top: 2px; font-size: 11px; opacity: .85; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .panel label.s.locked { opacity: .6; }
    .panel .lock { font-size: 11px; color: #64748b; margin: 4px 0 6px; }
    .panel .fac.locked { opacity: .7; }
    .mgmt .msec { border-top: 1px solid #eee; padding: 8px 0; } .mgmt .msec.off { opacity: .75; } .mgmt .mh { font-weight: 700; margin-bottom: 4px; }
    .mgmt .slk { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 3px 0; font-size: 13px; border-top: 1px solid #f8fafc; }
    .panel details.fold { border: 1px solid #e2e8f0; border-radius: 10px; margin: 8px 0; background: #fff; }
    .panel details.fold > summary { cursor: pointer; font-weight: 700; padding: 10px 12px; font-size: 14px; list-style: none; display: flex; align-items: center; gap: 8px; }
    .panel details.fold > summary::-webkit-details-marker { display: none; }
    .panel details.fold > summary::before { content: '▸'; color: #64748b; width: 12px; } .panel details.fold[open] > summary::before { content: '▾'; }
    .panel details.fold > summary .cnt { margin-left: auto; font-weight: 400; color: #64748b; font-size: 12px; white-space: nowrap; }
    .panel details.fold > .foldb { padding: 0 12px 10px; }
    .panel details.fold.sub { background: #f8fafc; margin: 6px 0; } .panel details.fold.sub > summary { font-size: 13px; padding: 8px 10px; }
    .mgmt details.msec.fold { padding: 0; } .mgmt details.msec.fold > summary.mh { margin: 0; } .mgmt details.mgr.fold { padding: 0; }
    .mgmt .mgr { border: 1px solid #e5e7eb; border-radius: 8px; padding: 6px 10px; margin: 6px 0; } .mgmt .mgr .mn { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .mgmt .mgradd { display: flex; gap: 6px; margin-top: 6px; align-items: center; } .mgmt select { font: inherit; font-size: 13px; padding: 5px; flex: 1; min-width: 0; }
    .mgmt .tlsec { font-weight: 700; color: #334155; margin: 8px 0 2px; font-size: 13px; }
    .mgmt details.tlp { border: 1px solid #e5e7eb; border-radius: 8px; padding: 0 8px; margin: 6px 0; } .mgmt details.tlp > summary { cursor: pointer; font-weight: 700; padding: 8px 0; }
    .mgmt .slk.on > span { color: #92400e; } .mgmt .facq { margin: 6px 0; }
    .tabs .a { min-height: 32px; }
    .mgmt .tpl { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 0; border-top: 1px solid #f1f5f9; font-size: 13px; } .mgmt .tpl .actions { margin: 0; }
    .bar .num { font-weight: 700; }
    .bar .btns { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 7px; }
    .bar .title { justify-content: space-between; }
    .bar .fold { margin-left: auto; width: 22px; height: 22px; border-radius: 6px; border: 1px solid rgba(255,255,255,.5); background: rgba(255,255,255,.15); color: #fff; font-size: 14px; line-height: 20px; text-align: center; cursor: pointer; flex: none; }
    .bar.collapsed { width: 56px; height: 56px; padding: 0; border-radius: 14px; background: #fff; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 14px rgba(0,0,0,.35); }
    .bar.collapsed img { width: 48px; height: 48px; display: block; }
    .bar.collapsed .ring { position: absolute; inset: -3px; border-radius: 17px; border: 3px solid #15803d; pointer-events: none; }
    .bar.collapsed.warn .ring { border-color: #b45309; } .bar.collapsed.bad .ring { border-color: #b91c1c; } .bar.collapsed.info .ring { border-color: #1d4ed8; }
    .bar.collapsed .pip { position: absolute; top: -6px; right: -6px; min-width: 20px; height: 20px; border-radius: 10px; background: #b45309; color: #fff; font-size: 12px; font-weight: 700; line-height: 20px; text-align: center; padding: 0 5px; }
    .bar.collapsed.bad .pip { background: #b91c1c; }
    .bar.collapsed.off { opacity: .55; } .bar.collapsed.off .ring { border-color: #94a3b8; }
    label.s.top { border: 1px solid #fcd34d; background: #fffbeb; border-radius: 8px; padding: 8px 10px; margin-bottom: 10px; }
    @media (max-width: 640px) { .bar.collapsed { left: 8px; right: auto; bottom: 8px; width: 56px; border-radius: 14px; } }
    .bar .btn { background: rgba(255,255,255,.2); border: 1px solid rgba(255,255,255,.55); color: #fff; border-radius: 6px; padding: 3px 9px; font-size: 12px; font-weight: 600; cursor: pointer; }
    @media (max-width: 640px) { .bar { left: 0; right: 0; bottom: 0; width: auto; border-radius: 0; } }
    .veil { position: fixed; inset: 0; z-index: 2147483645; background: rgba(15, 23, 42, .55); display: flex; align-items: center; justify-content: center; cursor: wait; }
    .veil .box { background: #fff; color: #111; border-radius: 14px; padding: 22px 26px; width: min(420px, calc(100vw - 32px)); box-shadow: 0 16px 48px rgba(0,0,0,.4); text-align: center; }
    .veil .spin { width: 44px; height: 44px; border: 5px solid #d1fae5; border-top-color: #15803d; border-radius: 50%; margin: 0 auto 12px; animation: spin 1s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .veil h2 { font-size: 18px; margin: 0 0 6px; }
    .veil .prog { font-size: 15px; font-weight: 600; color: #15803d; margin: 6px 0; min-height: 20px; }
    .veil .why { font-size: 13px; color: #555; line-height: 1.4; }
    .veil .track { height: 6px; background: #e5e7eb; border-radius: 3px; margin: 10px 0 12px; overflow: hidden; }
    .veil .fill { height: 100%; background: #15803d; width: 0; transition: width .3s; }
    .veil button.a { margin-top: 4px; }
    .veil .row { display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; margin-top: 14px; }
    .veil .row button.a { font-size: 15px; padding: 10px 16px; }
    .veil .askbox, .veil .lockask { max-width: min(720px, 92vw); }
    .veil .askbox h2, .veil .lockask h2 { font-size: 22px; }
    .veil .askbox .why, .veil .lockask .why { font-size: 17px !important; }
    .veil .askbox .actions, .veil .lockask .actions { display: flex; flex-wrap: wrap; gap: 12px; justify-content: center; margin-top: 8px; }
    .veil .askbox .actions button.a, .veil .lockask .actions button.a { font-size: 19px; padding: 16px 26px; min-height: 58px; min-width: 150px; border-radius: 10px; margin: 0; }
    .veil .fillask .actions button.a { font-size: 17px; min-height: 52px; }
    .urow { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 0; border-top: 1px solid #eee; font-size: 13px; }
    .urow .actions { margin: 0; }
    .fac { margin-top: 8px; } .fac .chosen { margin: 4px 0; display: flex; flex-wrap: wrap; gap: 4px; } .fac .chosen a { cursor: pointer; font-weight: 700; margin-left: 2px; }
    .fac .facq { width: 100%; box-sizing: border-box; padding: 6px 8px; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 13px; }
    .fac .facm { display: flex; flex-direction: column; } .fac .facm a { cursor: pointer; padding: 4px 6px; border-bottom: 1px solid #eee; } .fac .facm a:hover { background: #f1f5f9; }
    .pick { text-align: left; }
    .pick h2 { text-align: center; }
    .pick .row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 7px 0; border-bottom: 1px solid #eee; }
    .pick .row .name { font-weight: 600; } .pick .row .n { color: #666; font-size: 12px; margin-left: 6px; font-weight: 400; }
    .pick .row.off .name { color: #999; }
    .sw { position: relative; width: 46px; height: 26px; border-radius: 13px; background: #cbd5e1; border: 0; cursor: pointer; flex: none; transition: background .15s; }
    .sw::after { content: ''; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff; transition: left .15s; }
    .sw.on { background: #15803d; } .sw.on::after { left: 23px; }
    .sw:disabled { opacity: .4; cursor: default; }
    .pick .warn { background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; border-radius: 8px; padding: 8px 10px; font-size: 13px; margin: 10px 0 0; line-height: 1.35; }
    .pick .btns { display: flex; gap: 8px; justify-content: flex-end; margin-top: 14px; flex-wrap: wrap; }
    .pick .sub { text-align: center; color: #555; font-size: 13px; margin-bottom: 8px; }
    .tplwin { position: fixed; inset: 0; z-index: 2147483647; background: #f8fafc; color: #111; font: 15px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; display: flex; flex-direction: column; }
    .tplwin .tophead { display: flex; align-items: center; gap: 12px; padding: 12px 16px; background: #15803d; color: #fff; flex-wrap: wrap; }
    .tplwin .tophead h1 { font-size: 20px; margin: 0; flex: 1; }
    .tplwin .tophead input.name { font-size: 18px; padding: 8px 10px; border-radius: 8px; border: 0; min-width: 260px; }
    /* overflow-anchor: a redraw puts the page back where it was itself; the browser's own anchoring on top of that moved it a few pixels at every redraw (each tap, each send) */
    .tplwin .body { flex: 1; overflow: auto; overflow-anchor: none; padding: 14px 16px 60px; }
    .tplwin .tb { background: #fff; color: #111; border: 0; border-radius: 10px; padding: 12px 18px; font: inherit; font-weight: 700; cursor: pointer; min-height: 44px; }
    .tplwin .tb.pri { background: #1d4ed8; color: #fff; } .tplwin .tb.danger { background: #fee2e2; color: #991b1b; } .tplwin .tb.sec { background: #e2e8f0; }
    .tplwin h2 { font-size: 17px; margin: 18px 0 8px; color: #334155; }
    .tplwin .tpl { display: flex; align-items: center; gap: 10px; background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 10px 12px; margin: 6px 0; flex-wrap: wrap; }
    .tplwin .tpl .tn { font-weight: 700; font-size: 17px; } .tplwin .tpl .by { color: #64748b; font-size: 13px; } .tplwin .tpl .desc { color: #334155; font-size: 14px; margin: 2px 0; white-space: pre-wrap; }
    .tplwin .descbox { width: 100%; box-sizing: border-box; font: inherit; padding: 9px 10px; border: 1px solid #cbd5e1; border-radius: 8px; min-height: 64px; background: #fff; }
    .tplwin .warnbox { background: #fef3c7; border: 1px solid #f59e0b; color: #78350f; border-radius: 10px; padding: 10px 12px; margin: 8px 0; font-weight: 600; }
    .tplwin .notebox { background: #dbeafe; border: 1px solid #60a5fa; color: #1e3a8a; border-radius: 10px; padding: 10px 12px; margin: 8px 0; }
    .tplwin .qq { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 14px 16px; margin: 10px 0; }
    .tplwin .qgrid { display: flex; flex-wrap: wrap; gap: 10px; margin: 10px 0; } .tplwin .qgrid .qq { flex: 1 1 100%; margin: 0; box-sizing: border-box; min-width: 0; } .tplwin .qgrid .qq.half { flex: 1 1 calc(50% - 5px); min-width: 280px; }
    .tplwin .qq.next { box-shadow: 0 0 0 3px rgba(29,78,216,.22); }
    .tplwin .qq.done { border: 2px solid #16a34a; background: #f0fdf4; } .tplwin .qq.todo { border: 2px solid #eab308; background: #fefce8; } .tplwin .qq.need { border: 2px solid #dc2626; background: #fef2f2; outline: 0; }
    .tplwin .qcard .tf.done { box-shadow: inset 5px 0 0 #16a34a; padding-left: 12px; background: #f0fdf4; } .tplwin .qcard .tf.todo { box-shadow: inset 5px 0 0 #eab308; padding-left: 12px; background: #fefce8; } .tplwin .qcard .tf.need { background: #fef2f2; }
    .tplwin .qq .minsnote { color: #b91c1c; font-weight: 700; margin-top: 8px; }
    .tplwin .crewrow { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 6px 0; } .tplwin .crewrow > b { min-width: 170px; }
    .tplwin .qq .qt { font-size: 18px; font-weight: 700; margin: 0 0 10px; color: #0f172a; }
    .tplwin .qq .qa { display: flex; flex-wrap: wrap; gap: 8px; }
    .tplwin .bub { border: 1px solid #cbd5e1; background: #fff; color: #1e293b; border-radius: 24px; padding: 12px 20px; font: inherit; font-size: 16px; font-weight: 700; cursor: pointer; min-height: 48px; }
    .tplwin .bub.on { background: #1d4ed8; border-color: #1d4ed8; color: #fff; }
    .tplwin .qq textarea { width: 100%; box-sizing: border-box; font: inherit; padding: 9px 10px; border: 1px solid #cbd5e1; border-radius: 8px; min-height: 70px; }
    .tplwin .fact { display: flex; gap: 10px; padding: 6px 0; border-top: 1px solid #f1f5f9; } .tplwin .fact b { flex: 1; font-weight: 600; color: #334155; } .tplwin .fact span { flex: 1; }
    .tplwin .qcol { max-width: 860px; margin: 0 auto; } /* the form in one centred column, not stretched across a wide screen */
    .tplwin .qhead { padding: 10px 16px; background: #fff; border-bottom: 1px solid #e2e8f0; }
    .tplwin .qhead .qcol { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; max-width: 1180px; }
    .tplwin .qhead .pages { margin: 0; flex: 1; } .tplwin .qhead .pages button { padding: 7px 11px; font-size: 14px; min-height: 36px; }
    .tplwin .qtimes { display: flex; align-items: center; gap: 10px; font-variant-numeric: tabular-nums; } .tplwin .qtimes div { text-align: center; } .tplwin .qtimes small { display: block; font-size: 11px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; color: #64748b; }
    .tplwin .qtimes b { font-size: 26px; font-weight: 800; color: #0f172a; line-height: 1.1; } .tplwin .qtimes b.none { color: #cbd5e1; font-weight: 600; } .tplwin .qtimes .arrow { font-size: 20px; color: #94a3b8; }
    .tplwin .qadd { display: flex; gap: 8px; flex-wrap: wrap; flex-basis: 100%; } .tplwin .qadd .tb { background: #15803d; color: #fff; border-radius: 24px; padding: 9px 14px; min-height: 40px; } .tplwin .qtimewrap { display: flex; flex-direction: column; align-items: center; gap: 2px; } .tplwin .cadhint { font: inherit; font-size: 13px; font-weight: 700; color: #7c2d12; background: #ffedd5; border: 1px solid #fb923c; border-radius: 16px; padding: 4px 12px; cursor: pointer; }
    .tplwin .qq.entry .chips { margin: 0 0 10px; } .tplwin .qq .addent { background: #15803d; color: #fff; border: 0; border-radius: 24px; padding: 11px 18px; min-height: 46px; font: inherit; font-size: 16px; font-weight: 700; cursor: pointer; }
    .tplwin .chips { display: flex; gap: 8px; flex-wrap: wrap; flex-basis: 100%; }
    .tplwin .nrow { display: flex; gap: 8px; align-items: center; justify-content: flex-end; flex-wrap: wrap; } .tplwin .nrow > input[data-in] { flex: 0 0 104px; width: 104px; min-width: 0; box-sizing: border-box; font-size: 17px; font-weight: 700; } .tplwin .qq .nrow > input[data-in] { font-family: inherit; padding: 9px 10px; border: 1px solid #cbd5e1; border-radius: 8px; height: 40px; } /* the digits in one row beside their box; under it where the screen is narrow */
    .tplwin .qinline .tf { display: flex !important; gap: 12px; align-items: center; border: 1.5px solid #94a3b8; border-radius: 10px; padding: 8px 10px; margin: 6px 0; } .tplwin .qinline .tf > [data-sel] { display: none; }
    .tplwin .qinline .tf > .fl { flex: 1; min-width: 130px; } .tplwin .qinline .tf > div:last-child { flex: 2; min-width: 0; }
    .tplwin .qinline .tf.done { box-shadow: inset 5px 0 0 #16a34a; padding-left: 12px; background: #f0fdf4; } .tplwin .qinline .tf.todo { box-shadow: inset 5px 0 0 #eab308; padding-left: 12px; background: #fefce8; }
    .tplwin .qcard .tf.num > .fl { flex: 0 1 170px; min-width: 90px; } .tplwin .qcard .tf.num > div:last-child { flex: 1 1 auto; }
    .tplwin .npad { display: flex; gap: 4px; flex-wrap: nowrap; margin: 0; } .tplwin .npad button { border: 1px solid #cbd5e1; background: #fff; border-radius: 8px; flex: 0 0 36px; width: 36px; padding: 0; height: 40px; font: inherit; font-size: 17px; font-weight: 700; cursor: pointer; } .tplwin .npad button.fn { background: #e2e8f0; } .tplwin .npad button.npick { background: #1d4ed8; border-color: #1d4ed8; color: #fff; } .tplwin .npad .mon { display: flex; flex-direction: column; align-items: center; gap: 2px; } .tplwin .npad .mon small { font-size: 12px; font-weight: 700; color: #475569; }
    .tplwin .when { display: flex; flex-direction: column; gap: 8px; flex: 1 1 100%; } .tplwin .wrow { display: flex; align-items: center; gap: 6px 10px; flex-wrap: wrap; } .tplwin .wl { font-weight: 700; flex: 1 1 100%; } .tplwin .wl .wnote { font-weight: 400; margin-left: 6px; } .tplwin .wopts { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; } .tplwin .wopts .bub { padding: 8px 12px; min-width: 44px; min-height: 40px; } .tplwin .wnote { font-size: 13px; }
    .tplwin .bub.phr { text-align: left; border-radius: 14px; font-weight: 500; line-height: 1.3; } .tplwin .bub .kw { color: #1d4ed8; font-weight: 800; font-size: 1.12em; } .tplwin .bub.on .kw { color: #fff; }
    .tplwin .aihead { flex: 1 1 100%; box-sizing: border-box; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 12px; padding: 12px 16px; font-weight: 600; } .tplwin .aihead label { display: flex; align-items: center; gap: 10px; margin-top: 8px; font-weight: 700; cursor: pointer; } .tplwin .aihead input { width: 24px; height: 24px; }
    .tplwin .qcard .tf { border: 1.5px solid #94a3b8; border-radius: 10px; padding: 8px 10px; margin: 6px 0; } /* each thing in its own box: a bubble is never taken for its neighbour's */
    .tplwin .qq .nrow { justify-content: flex-start; }
    .tplwin .qflag { flex: 1 1 100%; display: flex; align-items: center; gap: 12px; flex-wrap: wrap; } .tplwin .qflag .bub { border-style: dashed; } .tplwin .qflag .bub.on { border-style: solid; }
    .tplwin .fl .unit { display: inline-block; margin-left: 6px; padding: 1px 8px; border-radius: 10px; background: #dbeafe; color: #1e40af; font-weight: 800; font-size: 14px; }
    .tplwin .gcs { display: flex; gap: 6px; flex-wrap: wrap; } .tplwin .gcs button { display: flex; flex-direction: column; align-items: center; gap: 2px; border: 1px solid #cbd5e1; background: #fff; color: #1e293b; border-radius: 12px; padding: 6px 10px; min-width: 74px; font: inherit; cursor: pointer; } .tplwin .gcs button small { font-size: 11px; font-weight: 600; color: #64748b; } .tplwin .gcs button b { font-size: 20px; }
    .tplwin .gcs button.on { background: #1d4ed8; border-color: #1d4ed8; color: #fff; } .tplwin .gcs button.on small { color: #dbeafe; }
    .tplwin .vg { border: 1px solid #e2e8f0; border-radius: 10px; background: #fff; margin: 10px 0; } .tplwin .vg > h4 { margin: 0; padding: 8px 12px; background: #f1f5f9; border-radius: 10px 10px 0 0; font-size: 15px; color: #334155; } .tplwin .vg > div { padding: 4px 12px 8px; }
    .tplwin .need { outline: 2px solid #dc2626; outline-offset: 2px; border-radius: 8px; } .tplwin .qq.need { outline-offset: 0; border-color: #dc2626; }
    .tplwin .qtime { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 10px 0; border-bottom: 1px solid #e2e8f0; } .tplwin .qtime input { font: inherit; font-size: 17px; padding: 7px 9px; border: 1px solid #cbd5e1; border-radius: 8px; }
    .tplwin .more { border: 1px dashed #64748b; background: #f8fafc; color: #0f172a; }
    .tplwin .morelist { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px 0; }
    .tplwin .chip.need { border: 2px solid #dc2626; background: #fef2f2; color: #7f1d1d; }
    .tplwin .chip { border: 1px solid #86efac; background: #f0fdf4; color: #14532d; border-radius: 10px; padding: 8px 12px; font: inherit; font-weight: 600; cursor: pointer; text-align: left; } .tplwin .chip.sent { border-color: #cbd5e1; background: #f1f5f9; color: #475569; }
    .tplwin .qmodal { position: absolute; inset: 0; z-index: 10; background: rgba(15,23,42,.55); display: flex; align-items: flex-start; justify-content: center; padding: 20px 12px; }
    .tplwin .qcard { background: #fff; border: 0; border-radius: 14px; width: 100%; max-width: 860px; max-height: 100%; overflow: auto; overflow-anchor: none; margin: 0; padding: 4px 16px 16px; box-sizing: border-box; }
    .tplwin .qcard .tf { display: flex !important; gap: 12px; align-items: center; } .tplwin .qcard .tf > [data-sel] { display: none; } /* no tick boxes here: a value entered is a value kept */
    .tplwin .qcard .tf > .fl { flex: 1; min-width: 130px; } .tplwin .qcard .tf > div:last-child { flex: 2; min-width: 0; }
    .tplwin .qcard .ih { display: flex; align-items: center; gap: 10px; font-weight: 700; position: sticky; top: 0; background: #fff; z-index: 2; padding: 10px 0; border-bottom: 1px solid #e2e8f0; flex-wrap: wrap; font-size: 18px; }
    .tplwin .stepnav { display: flex; gap: 10px; justify-content: space-between; margin: 16px 0 0; }
    .tplwin .pages { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0 12px; }
    .tplwin .pages button { border: 1px solid #cbd5e1; background: #fff; border-radius: 20px; padding: 8px 14px; font: inherit; font-weight: 600; cursor: pointer; min-height: 40px; }
    .tplwin .pages button small { font-weight: 600; opacity: .8; margin-left: 6px; font-variant-numeric: tabular-nums; }
    .tplwin .pages button.view { border-color: #7c3aed; color: #5b21b6; } .tplwin .pages button.view.need { border-color: #dc2626; color: #b91c1c; } .tplwin .pages button.view.on { background: #7c3aed; color: #fff; }
    .tplwin .feedadd button { flex: 1; min-width: 150px; border: 2px dashed #1d4ed8; background: #eff6ff; color: #1e3a8a; border-radius: 12px; padding: 14px 16px; font: inherit; font-size: 18px; font-weight: 800; cursor: pointer; }
    .tplwin .rednav { display: inline-flex; align-items: center; border: 1px solid #dc2626; border-radius: 20px; overflow: hidden; background: #fff; } .tplwin .rednav.none { border-color: #cbd5e1; opacity: .6; }
    .tplwin .rednav button { border: 0; border-radius: 0; background: #fff; color: #b91c1c; font: inherit; font-weight: 800; padding: 5px 14px; min-height: 34px; cursor: pointer; } .tplwin .rednav span { padding: 0 6px; font-weight: 800; color: #b91c1c; font-size: 14px; } .tplwin .rednav.none span, .tplwin .rednav.none button { color: #64748b; }
    .tplwin .qhead .qsub { display: flex; align-items: center; gap: 12px; flex: 1 1 100%; flex-wrap: wrap; } .tplwin .qhead .pages { flex: 1 1 100%; }
    .tplwin .qnow .qtimes b { font-size: 20px; } .tplwin .qnow .qtimes { gap: 8px; }
    .tplwin .qnow { display: flex; align-items: center; gap: 12px; } .tplwin .qnowname { font-weight: 800; color: #1e3a8a; font-size: 15px; }
    .tplwin .qsec { margin: 0 0 30px; } .tplwin .qsech { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; justify-content: space-between; border-bottom: 3px solid #1d4ed8; padding: 4px 0 6px; margin: 0 0 12px; }
    .tplwin .qsech h2 { margin: 0; font-size: 22px; color: #1e3a8a; } .tplwin .qsech .qtimes b { font-size: 20px; }
    .tplwin .qq.flash { animation: qflash 1.2s ease-out; } @keyframes qflash { 0% { box-shadow: 0 0 0 6px rgba(220,38,38,.55); } 100% { box-shadow: 0 0 0 0 rgba(220,38,38,0); } }
    .tplwin .feed { border: 1px solid #cbd5e1; border-left: 7px solid #64748b; border-radius: 10px; background: #fff; padding: 10px 12px; margin: 0 0 10px; } .tplwin .feed.vital { border-left-color: #0ea5e9; } .tplwin .feed.assessment { border-left-color: #16a34a; } .tplwin .feed.treatment { border-left-color: #f59e0b; } .tplwin .feed.lacks { border-color: #dc2626; }
    .tplwin .feed .fhead { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; } .tplwin .feed .fhead b { font-size: 20px; font-variant-numeric: tabular-nums; }
    .tplwin .fkind { font-size: 12px; font-weight: 800; letter-spacing: .05em; text-transform: uppercase; border-radius: 6px; padding: 3px 8px; color: #fff; background: #64748b; } .tplwin .fkind.vital { background: #0ea5e9; } .tplwin .fkind.assessment { background: #16a34a; } .tplwin .fkind.treatment { background: #d97706; }
    .tplwin .feed .fbody { display: flex; gap: 6px 14px; flex-wrap: wrap; margin-top: 8px; font-size: 15px; } .tplwin .feed .fbody span b { font-weight: 700; }
    .tplwin .pages button.on { background: #1d4ed8; color: #fff; border-color: #1d4ed8; } .tplwin .pages button .cnt { background: #fbbf24; color: #111; border-radius: 10px; padding: 0 7px; margin-left: 6px; font-size: 12px; }
    .tplwin details.sec { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; margin: 8px 0; padding: 0 12px; }
    .tplwin details.sec > summary { cursor: pointer; font-weight: 700; padding: 12px 0; font-size: 16px; list-style: none; display: flex; align-items: center; gap: 8px; }
    .tplwin details.sec > summary::before { content: '▸'; color: #64748b; } .tplwin details.sec[open] > summary::before { content: '▾'; }
    .tplwin .tf { display: grid; grid-template-columns: 34px minmax(160px, 1fr) minmax(220px, 2fr); gap: 8px; align-items: center; padding: 6px 0; border-top: 1px solid #f1f5f9; }
    .tplwin .tf input[type=checkbox] { width: 24px; height: 24px; }
    .tplwin .tf.shut { opacity: .75; background: #f8fafc; }
    .tplwin .tf .fl { font-weight: 600; } .tplwin .tf.on .fl { color: #1d4ed8; }
    .tplwin .tf input[type=text], .tplwin .tf input[type=date], .tplwin .tf input[type=time], .tplwin .tf input[type=datetime-local], .tplwin .tf select, .tplwin .tf textarea { width: 100%; box-sizing: border-box; font: inherit; padding: 9px 10px; border: 1px solid #cbd5e1; border-radius: 8px; min-height: 42px; background: #fff; }
    .tplwin .pick { position: relative; } .tplwin .pick .chosen { font-size: 14px; color: #1d4ed8; font-weight: 700; margin-top: 3px; min-height: 18px; }
    .tplwin .pick .chosen span { display: inline-block; background: #dbeafe; border-radius: 12px; padding: 2px 10px; margin: 2px 4px 2px 0; }
    .tplwin .picklist { position: absolute; left: 0; right: 0; top: 44px; max-height: 300px; overflow: auto; background: #fff; border: 1px solid #94a3b8; border-radius: 8px; z-index: 5; box-shadow: 0 6px 20px rgba(0,0,0,.18); }
    .tplwin .picklist button { display: block; width: 100%; text-align: left; border: 0; border-bottom: 1px solid #f1f5f9; background: #fff; padding: 11px 12px; font: inherit; cursor: pointer; min-height: 42px; } .tplwin .picklist button.sel { background: #dbeafe; }
    .tplwin .item { border: 1px solid #cbd5e1; border-radius: 10px; margin: 8px 0; padding: 6px 12px 10px; background: #fafafa; }
    .tplwin .item .ih { display: flex; align-items: center; gap: 10px; font-weight: 700; padding: 6px 0; }
    .tplwin .share { display: flex; gap: 14px; flex-wrap: wrap; align-items: center; margin: 8px 0; } .tplwin .share label { display: flex; gap: 6px; align-items: center; font-weight: 600; }
    .tplwin .muted { color: #64748b; font-size: 13px; }
    .tplwin .ax { margin: 6px 0; } .tplwin .ax h4 { margin: 10px 0 4px; font-size: 15px; color: #334155; }
    .tplwin .ax .loc { display: grid; grid-template-columns: minmax(150px, 1fr) minmax(200px, 1fr); gap: 8px; align-items: center; padding: 3px 0; }
    .tplwin .search { width: 100%; box-sizing: border-box; font: inherit; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 8px; margin: 6px 0 4px; min-height: 42px; }
    .panel { position: fixed; left: 212px; bottom: 8px; width: min(560px, calc(100vw - 228px)); max-height: min(85vh, 720px); overflow: auto; z-index: 2147483647;
             background: #fff; color: #111; border-radius: 12px; box-shadow: 0 12px 40px rgba(0,0,0,.35); padding: 14px 16px; font-size: 14px; line-height: 1.4; }
    .panel h1 { font-size: 16px; margin: 0 0 6px; display: flex; align-items: center; justify-content: space-between; }
    .panel h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .04em; color: #555; margin: 14px 0 6px; }
    .panel .x { cursor: pointer; font-size: 20px; padding: 0 6px; color: #666; }
    .run { border: 1px solid #ddd; border-radius: 10px; padding: 10px 12px; margin: 8px 0; }
    .run.current { border-color: #1d4ed8; box-shadow: 0 0 0 2px rgba(29,78,216,.15); }
    .run .head { display: flex; justify-content: space-between; gap: 8px; align-items: baseline; flex-wrap: wrap; }
    .run .num { font-weight: 700; font-size: 15px; }
    .pill { display: inline-block; border-radius: 999px; padding: 1px 8px; font-size: 12px; font-weight: 600; margin-left: 4px; }
    .pill.good { background: #dcfce7; color: #166534; } .pill.warn { background: #fef3c7; color: #92400e; } .pill.bad { background: #fee2e2; color: #991b1b; } .pill.info { background: #dbeafe; color: #1e40af; } .pill.gray { background: #eee; color: #444; }
    .actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    button.a { background: #1d4ed8; color: #fff; border: 0; border-radius: 6px; padding: 6px 10px; font-size: 13px; font-weight: 600; cursor: pointer; }
    button.a.sec { background: #e5e7eb; color: #111; } button.a.danger { background: #b91c1c; }
    button.a:disabled { opacity: .5; cursor: default; }
    .log { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; background: #f6f6f6; border-radius: 8px; padding: 8px; max-height: 180px; overflow: auto; margin-top: 8px; white-space: pre-wrap; }
    .log .error { color: #b91c1c; font-weight: 700; } .log .warn { color: #b45309; } .log .good { color: #15803d; }
    .sigs { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
    .sig { border: 1px solid #ddd; border-radius: 8px; padding: 6px; width: 160px; font-size: 11px; }
    .sig img { width: 100%; height: 60px; object-fit: contain; background: #fff; border-bottom: 1px solid #eee; margin-bottom: 4px; }
    .sig a { color: #1d4ed8; }
    .muted { color: #666; font-size: 12px; }
    @media (max-width: 640px) { .panel { left: 8px; right: 8px; width: auto; bottom: 8px; max-height: 80vh; } }
    label.s { display: flex; align-items: center; gap: 8px; margin: 6px 0; font-size: 13px; }
    input[type=number] { width: 70px; padding: 4px; }
  `;

  function mountUI() {
    if (host || !document.body) return;
    host = document.createElement('div');
    host.id = 'esosave-host';
    shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style'); style.textContent = CSS; shadow.appendChild(style);
    bar = document.createElement('div'); bar.className = 'bar info';
    bar.addEventListener('click', (e) => { if (e.target.closest('.btn, .fold')) return; if (off()) { panelView = 'settings'; togglePanel(true); return; } if (settings.cardCollapsed) { setCollapsed(false, true); return; } togglePanel(); });
    shadow.appendChild(bar);
    document.body.appendChild(host);
    renderBar();
  }
  if (document.body) mountUI(); else document.addEventListener('DOMContentLoaded', mountUI);
  // ESO might replace the body; keep the bar alive.
  setInterval(() => { if (host && !document.body.contains(host)) document.body.appendChild(host); }, 3000);

  function barState(s) {
    if (!s) return { cls: 'info', title: 'ESO Save', msg: 'starting…' };
    const cur = s.runs.find(r => r.recordId === s.currentRecordId);
    const num = cur && cur.incidentNumber ? cur.incidentNumber : null;
    const held = s.held ? `${s.held} change${s.held === 1 ? '' : 's'} held on this device` : '';
    // only refusals the login can see in Details and act on: their own runs, not yet locked
    const rejected = s.runs.filter(r => mine(r) && !r.locked).reduce((n, r) => n + r.counts.rejected, 0);
    if (rejected) return { cls: 'bad', title: 'ESO REJECTED a save', msg: `${rejected} change${rejected === 1 ? '' : 's'} not accepted. Tap for details.`, num, btn: 'Details' };
    if (s.loggedOut) return { cls: 'bad', title: 'LOGGED OUT of ESO', msg: s.held ? held + '. Will push after you log in.' : 'Log in again to keep saving.', num, btn: 'Details' };
    if (!s.online) return { cls: 'warn', title: 'NO SIGNAL', msg: s.held ? held + '. Keep working.' : 'Keep working. Changes are being kept here.', num, btn: s.held ? 'Push now' : null };
    if (s.pushing) return { cls: 'info', title: 'Pushing to ESO…', msg: held, num };
    if (s.held) return { cls: 'warn', title: 'Changes held', msg: held + '. Pushing shortly.', num, btn: 'Push now' };
    const unsent = settings.unsentList !== false && s.unsent && s.unsent.items.length;
    return { cls: 'good', title: 'ESO Save · signal OK', msg: (cur && cur.lastSavedAt ? `last save ${fmtTime(cur.lastSavedAt)}` : 'all saved') + (unsent ? ` · ${unsent} run${unsent === 1 ? '' : 's'} not faxed` : ''), num, btn: null }; // the Not sent list lives in the opened card, not as a button on its front
  }
  let lastCls = null;
  function renderBar() {
    if (!bar) return;
    const st = barState(lastStatus);
    // Only a turn to red (rejected save, logged out) un-collapses the card. Amber (no signal, changes
    // held) shows as the ring colour and the count, so the card stays the way the medic left it.
    if (settings.cardCollapsed && lastCls && lastCls !== st.cls && st.cls === 'bad') setCollapsed(false, false);
    lastCls = st.cls;
    if (off()) {
      bar.className = 'bar collapsed off';
      bar.title = orgBlocked() ? 'ESO Save cannot be used with your organization.' : `ESO Save is off for ${user || 'this login'} ("Don't use ESO Save", under Settings). Tap to open Settings and turn it back on.`;
      bar.innerHTML = `<img src="${api.runtime.getURL('icons/logo.png')}" alt="ESO Save"><span class="ring"></span>`;
      return;
    }
    if (settings.cardCollapsed) {
      const held = lastStatus && (lastStatus.held || 0);
      const rejected = lastStatus && (lastStatus.rejected || 0);
      bar.className = 'bar collapsed ' + st.cls;
      bar.title = st.title + (st.msg ? ' · ' + st.msg : '') + ' (tap to expand)';
      bar.innerHTML = `<img src="${api.runtime.getURL('icons/logo.png')}" alt="ESO Save"><span class="ring"></span>${rejected ? '<span class="pip">!</span>' : held ? `<span class="pip">${held}</span>` : ''}`;
      return;
    }
    bar.className = 'bar ' + st.cls;
    bar.title = '';
    bar.innerHTML = `<div class="title"><span class="dot"></span><span>${esc(st.title)}</span><span class="fold" data-act="collapse" title="Collapse to just the logo">–</span></div>` +
      (user ? `<div class="who" title="Signed in to ESO as ${esc(user)}: the runs and settings shown are theirs">${esc(user)}</div>` : '') +
      `<div class="msg">${st.num ? `<span class="num">${esc(st.num)}</span> · ` : ''}${esc(st.msg)}</div>` +
      `<div class="btns">${st.btn ? `<span class="btn" data-act="${st.btn === 'Push now' ? 'push' : 'open'}">${esc(st.btn)}</span>` : ''}<span class="btn" data-act="templates">Templates</span><span class="btn" data-act="open">Runs</span></div>`;
    bar.querySelectorAll('.btn, .fold').forEach(b => b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (b.dataset.act === 'push') toPage('action', { name: 'pushNow' });
      else if (b.dataset.act === 'templates') openTemplates();
      else if (b.dataset.act === 'collapse') setCollapsed(true, true);
      else togglePanel(true);
    }));
  }
  async function setCollapsed(v, save) {
    settings.cardCollapsed = !!v;
    if (save) await sset({ settings });
    if (!v && panel) panel.style.display = panelOpen ? 'block' : 'none';
    renderBar();
  }
  function togglePanel(force) {
    panelOpen = force === undefined ? !panelOpen : !!force;
    if (panelOpen) {
      if (!panel) { panel = document.createElement('div'); panel.className = 'panel'; shadow.appendChild(panel); }
      renderPanel(); panel.style.display = 'block';
      if ((can('approveTemplates') || can('deleteTemplates')) && Date.now() - mgmt.at > 60 * 1000) mgmtLoad();
      if (settings.unsentList !== false && (!lastStatus || !lastStatus.unsent || Date.now() - lastStatus.unsent.at > 2 * 60 * 1000)) toPage('action', { name: 'scanUnsent' });
    }
    else if (panel) panel.style.display = 'none';
  }
  async function renderPanel() {
    if (!panel || !panelOpen) return;
    if (sigPad.drawing) { sigPad.redraw = true; return; } // a pen on the signature pad is never drawn over
    const s = lastStatus || { runs: [], online: true };
    const all = await sget(null);
    const parts = [];
    parts.push(`<h1><span>ESO Save <span class="muted" style="font-weight:400;font-size:11px">v${esc(api.runtime.getManifest().version)}</span></span><span class="x" data-act="close">×</span></h1>`);
    // the run open in ESO is always listed: it is on the screen already, saved to yet or not
    const nRuns = s.runs.filter(r => r.recordId === s.currentRecordId || ((r.counts.total || r.pendingCreate) && mine(r))).length;
    parts.push(`<div class="muted">${s.online ? 'Signal OK' : 'NO SIGNAL'}${s.loggedOut ? ' · logged out' : ''}${s.pushing ? ' · pushing' : ''} · ${nRuns} run${nRuns === 1 ? '' : 's'} on this device` +
      `${user ? ` · signed in as <b>${esc(user)}</b>` : ''}` +
      `${s.hasTemplates ? '' : ' · <span title="Start one run with signal so a blank-run template is saved">no offline new-run template yet</span>'}</div>`);
    if (orgBlocked()) parts.push(`<div class="run" data-orgblock style="border-color:#dc2626;background:#fef2f2"><b>ESO Save cannot be used with your organization.</b> It is set up for another organization: nothing is recorded, held, filled or added here.</div>`);
    else if (off()) parts.push(`<div class="run" style="border-color:#f59e0b;background:#fffbeb"><b>ESO Save is off for you.</b> Nothing is recorded, held, filled or added until you untick "Don't use ESO Save" at the top of Settings.</div>`);
    const u = s.unsent, nUnsent = u ? u.items.length : 0;
    const tab = (v, label) => `<button class="a ${panelView === v ? '' : 'sec'}" data-act="${v}">${label}</button>`;
    parts.push(`<div class="actions tabs">${tab('runs', `Current Runs${nRuns ? ` (${nRuns})` : ''}`)}${settings.unsentList !== false ? tab('unsent', `Faxes Not Sent${nUnsent ? ` (${nUnsent})` : ''}`) : ''}${tab('settings', 'Settings')}${tab('management', `Management${can('approveTemplates') && mgmt.pending && mgmt.pending.length ? ` (${mgmt.pending.length})` : ''}`)}${can('billing') ? tab('billing', 'Billing') : ''}${tab('help', 'How to use')}</div>`);
    if (panelView === 'billing' && !can('billing')) panelView = 'runs';
    if (panelView === 'help') parts.push(helpUi());
    if (panelView === 'management') parts.push(managementUi());
    if (panelView === 'billing') parts.push(billingUi());
    if (panelView === 'settings') {
      const canA = can('lockSettings');
      const rowOf = (d) => {
        const lk = isLocked(d.k), dis = lk && !canA;
        const tag = lk ? '<span title="Locked by the agency: the same on every tablet">🔒</span> ' : '';
        const head = '';
        if (d.type === 'number') return head + `<label class="s${dis ? ' locked' : ''}">${tag}${esc(d.before)} <input type="number" min="0" max="720" id="${d.id}" value="${esc(settings[d.k])}" ${dis ? 'disabled' : ''}> ${esc(d.after)}</label>`;
        if (d.type === 'bool') return head + `<label class="s${dis ? ' locked' : ''}${d.offByDefault ? ' top' : ''}"><input type="checkbox" id="${d.id}" ${d.offByDefault ? (settings[d.k] === true ? 'checked' : '') : (settings[d.k] === false ? '' : 'checked')} ${dis ? 'disabled' : ''}> ${tag}${d.label}</label>`;
        if (d.type === 'vitals') return head + `<div class="fac${dis ? ' locked' : ''}"><b>${tag}Vitals copy: what the copy button carries over</b><div class="muted" style="font-size:12px;margin:2px 0 4px">Untick anything that changes every time (blood pressure, say) so the copied vital comes in without it and nobody has to erase it.</div>` +
          VITAL_GROUPS.map(([k, label]) => `<label class="s"><input type="checkbox" data-vc="${k}" ${(settings.vitalCopySkip || []).includes(k) ? '' : 'checked'} ${dis ? 'disabled' : ''}> ${esc(label)}</label>`).join('') + `</div>`;
        if (d.type === 'facility') return head + facilityPicker(d.k, d.title);
        return '';
      };
      const nLocked = SETTING_DEFS.filter(d => isLocked(d.k)).length;
      const defOf = (k) => SETTING_DEFS.find(d => d.k === k), rows = (ks) => ks.map(defOf).filter(Boolean).map(rowOf).join('');
      const cnt = (ks) => { const nl = ks.filter(isLocked).length; return `<span class="cnt">${ks.length} setting${ks.length === 1 ? '' : 's'}${nl ? ` · ${nl} 🔒` : ''}</span>`; };
      const placed = new Set(['optOut']);
      const folders = SETTING_FOLDERS.map(([key, title, items]) => { const ks = foldKeys(items); ks.forEach(k => placed.add(k));
        return fold('s:' + key, esc(title) + cnt(ks), items.map(x => typeof x === 'string' ? rows([x]) : fold(`s:${key}/${x[0]}`, esc(x[1]) + cnt(x[2]), rows(x[2]), true)).join('')); }).join('');
      const rest = SETTING_DEFS.filter(d => !placed.has(d.k)).map(d => d.k);
      parts.push(`<div class="run sview">` +
        `<div class="lock">Each setting saves the moment it is changed. Tap a folder to open it; it stays the way you leave it. ${canA ? `Settings marked 🔒 are the agency's and apply to every tablet: yours to change here, and to lock or unlock under Management.` : `🔒 marks a setting set by the agency (${nLocked} of them). Those cannot be changed here; the rest are yours.`}${user ? ` Yours follow your ESO login (${esc(user)}) to any tablet.` : ''}</div>` +
        rows(['optOut']) + folders + (rest.length ? fold('s:other', 'Other' + cnt(rest), rows(rest)) : '') + fold('s:signature', `Signature<span class="cnt">${mySig() ? (mySig().auto ? 'saved · filled in automatically' : 'saved') : 'none yet'}</span>`, signatureUi()) + `</div>`);
    }
    if (panelView === 'unsent' && settings.unsentList !== false) {
      const items = u ? u.items : [];
      parts.push(`<div class="run unsent"><div class="head"><span class="num">Faxes Not Sent${items.length ? ` (${items.length})` : ''}</span><span class="muted">${u ? `locked in the last 15 days · checked ${fmtTime(u.at)}` : 'checking…'}</span></div>` +
        (items.length ? items.map(i => `<div class="urow" data-pcr="${esc(i.pcrId)}"><div><b>${esc(i.incidentNumber || '')}</b> · ${esc(fmtWhen(i.incidentDateTime))}<br><span class="muted">${esc(i.patientName || '')} → ${esc(i.destinationName || '')}</span></div><div class="actions">${i.fax ? '<button class="a" data-act="send-fax">Fax</button>' : ''}${i.email ? '<button class="a sec" data-act="send-email">Email</button>' : ''}</div></div>`).join('')
          : `<p class="muted">${u ? 'Every locked run with a fax or email destination has been sent.' : 'Looking at ESO\'s fax history and the locked runs…'}</p>`) +
        `<div class="actions"><button class="a sec" data-act="rescan">Check again</button></div></div>`);
    }
    if (panelView === 'runs') {
    const listed = s.runs.filter(r => r.recordId === s.currentRecordId || (mine(r) && (r.counts.total || r.pendingCreate) && !(r.locked && !r.counts.held && !r.counts.rejected && !r.sends.some(x => x.status === 'held'))));
    if (!listed.length) parts.push(`<p class="muted">No runs recorded yet. Open a run in ESO and every save will be recorded here.</p>`);
    for (const r of listed) {
      const sigs = all['sigs:' + r.recordId] || [];
      const c = r.counts;
      const pills = [];
      if (r.pendingCreate) pills.push('<span class="pill warn">not yet created on ESO</span>');
      if (c.held) pills.push(`<span class="pill warn">${c.held} held</span>`);
      for (const x of r.sends) if (x.status === 'held') pills.push(`<span class="pill warn">${x.kind} held</span>`);
      if (c.rejected) pills.push(`<span class="pill bad">${c.rejected} rejected</span>`);
      if (r.locked) pills.push('<span class="pill good">locked</span>');
      else if (!c.held && !c.rejected && c.total) pills.push('<span class="pill good">all on ESO</span>');
      if (r.recordId === s.currentRecordId) pills.push('<span class="pill info">open now</span>');
      if (r.restoredFrom) pills.push('<span class="pill gray">restored</span>');
      parts.push(`<div class="run ${r.recordId === s.currentRecordId ? 'current' : ''}" data-id="${esc(r.recordId)}">
        <div class="head"><span class="num">${esc(r.incidentNumber || '(no incident number yet)')}</span><span>${pills.join('')}</span></div>
        <div class="muted">${c.total} save${c.total === 1 ? '' : 's'} recorded · started ${fmtWhen(r.createdAt)} · last activity ${fmtWhen(r.lastSeenAt)}${r.lastSavedAt ? ' · last confirmed by ESO ' + fmtTime(r.lastSavedAt) : ''}${sigs.length ? ` · ${sigs.length} signature image${sigs.length === 1 ? '' : 's'}` : ''}</div>
        <div class="actions">
          <button class="a" data-act="into-current" ${!s.currentRecordId || s.currentRecordId === r.recordId || !c.total ? 'disabled' : ''} title="Push every recorded change of this run into the run that is open in ESO right now (open a new run first to restore into a fresh one)">Push into the open run</button>
          ${c.rejected ? '<button class="a sec" data-act="retry">Retry rejected</button><button class="a sec" data-act="drop">Drop rejected</button>' : ''}
          ${featureOn('runTemplates') ? `<button class="a sec" data-act="mktpl" title="A template of your own from what this run holds now; nothing is saved until you name it and press Save">${tplOfRun(r.recordId) ? 'Update template' : 'Make a Template'}</button>` : ''}
          ${featureOn('quickPcr') && r.recordId === s.currentRecordId && !r.locked ? '<button class="a sec" data-act="quick" title="The interview form for this run">Quick PCR</button>' : ''}
          <button class="a sec" data-act="toggle-log">Log</button>
          <button class="a danger" data-act="clear" title="Remove this run's recorded changes and signature images from this device">Clear</button>
        </div>
        ${openLogs.has(r.recordId) ? `<div class="log">${r.log.map(l => `<div class="${esc(l.level)}">${esc(fmtTime(l.ts))}  ${esc(l.msg)}</div>`).join('') || '<div class="muted">nothing yet</div>'}</div>` : ''}
        ${openLogs.has(r.recordId) && sigs.length ? `<div class="sigs">${sigs.map((g, i) => `<div class="sig"><img src="${g.dataUrl}" alt=""><div>${esc(g.label)}</div><div class="muted">${esc(fmtWhen(g.ts))} · <a href="${g.dataUrl}" download="signature-${esc(r.incidentNumber || r.recordId)}-${i + 1}.png">save image</a></div></div>`).join('')}</div>` : ''}
      </div>`);
    }
    parts.push(`<p class="muted">Everything here stays on this device until ESO confirms it. Locked runs clear ${Number(settings.purgeHoursAfterLock) ? esc(settings.purgeHoursAfterLock) + ' hour(s) after locking' : 'as soon as the lock is seen'}. Runs untouched for 30 days clear too. Signature images are a backup in case a signature never reaches ESO.</p>`);
    }
    const keepTop = panel.scrollTop; // a redraw keeps the place on the panel
    panel.innerHTML = parts.join('');
    panel.scrollTop = keepTop;
    panel.querySelectorAll('.sview input[id], .sview [data-vc]').forEach(el => el.addEventListener('change', onSettingChange));
    signatureWire();
    panel.querySelectorAll('[data-billdate]').forEach(i => i.addEventListener('change', () => { bill[i.dataset.billdate] = i.value; }));
    panel.querySelectorAll('[data-billpick]').forEach(c => c.addEventListener('change', () => { bill.pick[c.dataset.billpick] = !!c.checked; renderPanel(); }));
    panel.querySelectorAll('details[data-fold]').forEach(d => d.addEventListener('toggle', () => { const k = d.dataset.fold, had = openFold.has(k); if (d.open) openFold.add(k); else openFold.delete(k); if (had !== d.open) sset({ folds: [...openFold] }); }));
    panel.querySelectorAll('.fac .facq').forEach(inp => inp.addEventListener('input', () => {
      const key = inp.closest('.fac').dataset.key; facSearch[key] = inp.value;
      const box = inp.closest('.fac'); const fresh = document.createElement('div'); fresh.innerHTML = facilityPicker(key, box.querySelector('b').textContent);
      box.querySelector('.facm').innerHTML = fresh.querySelector('.facm').innerHTML;
      box.querySelectorAll('[data-act]').forEach(a => a.addEventListener('click', onPanelAction));
    }));
    const wireTl = () => {
      panel.querySelectorAll('.mgmt [data-tlock]').forEach(el => el.addEventListener('click', onManagement));
      panel.querySelectorAll('.mgmt details.tlp').forEach(d => d.addEventListener('toggle', () => { if (d.open) openTl.add(d.dataset.tlp); else openTl.delete(d.dataset.tlp); }));
    };
    wireTl();
    const tlIn = panel.querySelector('.mgmt [data-tlq]');
    if (tlIn) tlIn.addEventListener('input', () => { tlq = tlIn.value; const box = panel.querySelector('.mgmt .tlbody'); if (box) { box.innerHTML = templateLocksBody(); wireTl(); } });
    panel.querySelectorAll('.mgmt [data-act], .mgmt [data-slock], .mgmt [data-featall], .mgmt [data-orgset], .mgmt [data-autoset], .mgmt [data-listset]').forEach(el => el.addEventListener('click', onManagement));
    panel.querySelectorAll('.mgmt [data-perm], .mgmt [data-pcscheck], .mgmt [data-featp]').forEach(el => el.addEventListener('change', onManagement));
    panel.querySelectorAll('[data-act]').forEach(el => { if (!el.closest('.mgmt')) el.addEventListener('click', onPanelAction); });
  }
  // ---- the waste form (the owner's design, 2026-12-07): ESO's Controlled Substances form (Signatures tab) gets a "Send to
  // Ruralmed" button beside its OK. It makes the website's Drug Administration/Waste form (`form_submissions`, form_type
  // 'drug_form', as the website's FormsPage.handleSubmit inserts one) from what the form shows, one for each medication,
  // so the crew does not fill a second form. What ESO's form does not hold is taken from the run (the dose, route and time
  // of that drug on the Flowchart, the patient's age and weight, the impression) and asked where ESO has no such thing (the
  // drug box number, replaced or not), shown to be checked before it is sent. Nothing is written to ESO.
  const SITE_FN = ON_ESO ? 'https://qkprkwydxbtybaxylhln.supabase.co/functions/v1' : location.origin + '/__fn';
  const WASTE_NOTE = 'While using ESO Save, you do not need to also do a separate waste form for Ruralmed. After you have added the waste data, click Send to Ruralmed and the form will be created for you.';
  const WASTE_ROUTES = [['IV', /intravenous|\biv\b/i], ['IM', /intramuscular|\bim\b/i], ['IO', /intraosseous|\bio\b/i], ['PO', /oral|\bpo\b|by mouth/i], ['SL', /sublingual|\bsl\b/i], ['IN', /intranasal|\bin\b/i], ['ET', /endotracheal|\bet\b/i]];
  let wasteEls = null, waste = null; // the button and the note on ESO's form; the open "check and send" window
  const wastePanel = () => Array.from(document.querySelectorAll('controlled-substances-signatures')).find(p => visible(p) || Array.from(p.querySelectorAll('h1')).some(visible)) || null; // the element itself can have no size of its own
  function layoutWaste() {
    const run = currentRun(), panel = !off() && settings.wasteForm !== false && run && !run.locked ? wastePanel() : null;
    const ok = panel && Array.from(panel.querySelectorAll('.shelf-header-controls button, header button')).find(b => visible(b) && /^OK$/i.test(norm(b.textContent)));
    // a list ESO opens over its form (the medications, the crew), or its signing pad, covers the OK: the button goes with it
    const top = ok ? (() => { const q = ok.getBoundingClientRect(), t = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2); return !!waste || (!!t && (t === ok || ok.contains(t))); })() : false; // (the check-and-send window of ours is over it meanwhile: the note stays)
    if (!ok || !top || modalOpen() || !shadow) { if (wasteEls) { wasteEls.btn.remove(); wasteEls.note.remove(); wasteEls = null; } document.querySelectorAll('[data-esosave-waste-note]').forEach(n => n.remove()); return; }
    if (!wasteEls) {
      const btn = document.createElement('button'); btn.type = 'button'; btn.dataset.waste = 'send'; btn.textContent = 'Send to Ruralmed'; btn.title = WASTE_NOTE;
      btn.style.cssText = 'position:fixed;z-index:2147483640;pointer-events:auto;border:0;border-radius:6px;background:#1d4ed8;color:#fff;font:700 15px -apple-system,system-ui,sans-serif;padding:0 16px;cursor:pointer;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,.25)';
      btn.addEventListener('pointerdown', (e) => e.stopPropagation());
      btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); wasteOpen(); });
      const note = document.createElement('div'); note.dataset.waste = 'note'; note.textContent = WASTE_NOTE;
      note.dataset.esosaveWasteNote = '1';
      shadow.appendChild(btn); wasteEls = { btn, note };
    }
    const { btn, note } = wasteEls, r = ok.getBoundingClientRect(), sent = !!wasteSent[run.recordId];
    btn.textContent = sent ? '✓ Sent to Ruralmed' : 'Send to Ruralmed'; btn.style.display = waste ? 'none' : '';
    btn.style.height = Math.round(r.height) + 'px'; btn.style.top = Math.round(r.top) + 'px';
    const w = btn.getBoundingClientRect().width || 150;
    btn.style.left = Math.round(r.left - w - 10) + 'px';
    // the note is the first thing in ESO's form, under its header, and scrolls with the form: nothing of ESO's is covered.
    // (Where the form has no place for it, it sits fixed under the header instead.)
    const home = panel.querySelector('main .content') || panel.querySelector('main');
    if (home) { if (note.parentNode !== home || home.firstElementChild !== note) { note.style.cssText = 'display:block;margin:10px 12px 4px;background:#eff6ff;border:1px solid #bfdbfe;color:#1e3a8a;border-radius:8px;padding:8px 12px;font:600 14px/1.35 -apple-system,system-ui,sans-serif;box-sizing:border-box'; home.insertBefore(note, home.firstChild); } }
    else { const pr = (panel.querySelector('header') || panel).getBoundingClientRect(); if (note.parentNode !== shadow) shadow.appendChild(note);
      note.style.cssText = `position:fixed;z-index:2147483640;pointer-events:none;left:${Math.round(pr.left + 12)}px;width:${Math.round(pr.width - 24)}px;top:${Math.round(r.bottom + 10)}px;background:#eff6ff;border:1px solid #bfdbfe;color:#1e3a8a;border-radius:8px;padding:8px 12px;font-size:14px;line-height:1.35;font-weight:600;box-sizing:border-box`; }
  }
  let wasteSent = {}; // run -> when its form went (kept a week on the device), so the button says so and a second one is asked about first
  // what ESO's form shows: each of its three entries that names a medication, with the witness's signature as a picture
  function wasteRead(panel) {
    const shown = (f) => f ? norm((f.querySelector('.display-value') || {}).textContent || '') : '', typed = (f) => f ? norm((f.querySelector('input') || {}).value || '') : '';
    // each entry is ESO's own block (its medication with the fields and the signature that belong to it), never matched by position across the form
    return Array.from(panel.querySelectorAll('eso-field[data-field-ref="CONTROLLSUBSTANCEMEDICATION"]')).map((f) => {
      let box = f.closest('[ng-controller="controlledSubstancesSignature"], [ng-repeat]');
      if (!box) { box = f.parentElement; while (box && box !== panel && !box.querySelector('eso-signature')) box = box.parentElement; }
      if (!box || box.querySelectorAll('eso-field[data-field-ref="CONTROLLSUBSTANCEMEDICATION"]').length !== 1) return { drug: shown(f), amount: '', witness: '', title: '', sig: '' }; // not laid out as known: the drug alone, the rest is asked
      const one = (ref) => box.querySelector(`eso-field[data-field-ref="${ref}"]`), g = box.querySelector('eso-signature'), area = g && g.querySelector('.signing-area'), canvas = g && g.querySelector('canvas'); let sig = '';
      if (canvas && area && /signed-bg/.test(area.className)) { try { sig = canvas.toDataURL('image/png'); } catch (e) { sig = ''; } }
      return { drug: shown(f), amount: typed(one('CONTROLLSUBSTANCEAMOUNT')), witness: typed(one('CONTROLLSUBSTANCEWITNESSNAME')) || shown(one('CONTROLLSUBSTANCEWITNESSAGENCYPERSONID')), title: typed(one('CONTROLLEDSUBSTANCEWITNESSTITLE')), sig }; }).filter(e => e.drug);
  }
  const titleName = (eso) => { const [l, f] = String(eso || '').split(',').map(x => norm(x)); const cap = (t) => t.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (m, a, b) => a + b.toUpperCase()); return f ? `${cap(f)} ${cap(l)}` : cap(l || ''); };
  async function wasteOpen() {
    const run = currentRun(), panel = wastePanel(); if (!run || !panel || waste) return;
    const entries = wasteRead(panel);
    if (entries.length && wasteSent[run.recordId]) { const again = await new Promise(res => askBox('Already sent to Ruralmed', 'A waste form was already made on the Ruralmed website for this run from here. Sending again makes another one. Send again only if more was wasted, or the first was wrong.', [['Send again', true], ['Cancel', false]], res)); if (!again) return; }
    if (!entries.length) { alert('ESO Save: there is no waste on the form yet. Pick the medication and enter the amount in ESO\'s form first, then press Send to Ruralmed.'); return; }
    showVeilMessage('Reading the run…', 'The dose, the route and the time of each drug, from the Flowchart.');
    const info = (await pageAsk('wasteInfo', { recordId: run.recordId }, 30000)) || { treatments: [] };
    let users = [];
    try { users = await agencyGet('users?select=id,first_name,last_name'); } catch (e) { users = []; }
    hideVeil();
    const reg = catalog && (catalog.fields || []).find(f => f.r === 'FLOWCHARTTREATMENTREGISTRYID'), mea = catalog && (catalog.fields || []).find(f => f.r === 'FLOWCHARTTREATMENTMEASURE'), rou = catalog && (catalog.fields || []).find(f => f.r === 'FLOWCHARTTREATMENTROUTE'), imp = catalog && (catalog.fields || []).find(f => f.r === 'PRIMARYIMPRESSIONID');
    const key = (t) => String(t || '').toLowerCase().replace(/[^a-z]/g, ' ').trim().split(/\s+/)[0] || '';
    const hm = (d) => { const m = /(\d{1,2}):(\d{2})/.exec(String(d || '')); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : ''; };
    const day = (d) => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(d || '')); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : ''; };
    const given = (info.treatments || []).map(t => ({ ...t, name: reg && reg.l ? nameOf(reg.l, t.registryId) : '' }));
    const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
    let date = '';
    for (const e of entries) {
      const hits = given.filter(t => key(t.name) && key(t.name) === key(e.drug)).sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))), last = hits[hits.length - 1];
      const say = (t) => `${t.dose != null && t.dose !== '' ? t.dose : ''}${t.measure != null && mea && mea.l ? ' ' + String(nameOf(mea.l, t.measure)).replace(/\s*\(.*\)\s*$/, m => (/\(([^)]+)\)/.exec(m) || [0, m])[1]) : ''}`.trim();
      const rn = last && last.route != null && rou && rou.l ? nameOf(rou.l, last.route) : '';
      e.dosage = last ? say(last) : ''; e.route = (WASTE_ROUTES.find(([, re]) => re.test(rn)) || [''])[0]; e.time = last ? hm(last.date) : '';
      e.doses = hits.length > 1 ? hits.map(t => `${hm(t.date)} ${say(t)}`.trim()).join('; ') : '';
      if (last && !date) date = day(last.date);
    }
    const me = (users || []).filter(sameCrew), mine = me.length === 1 ? me[0] : null;
    const siteName = (eso) => { const [l, f] = String(eso || '').split(',').map(nameKey); const u = (users || []).filter(x => nameKey(x.last_name) === l && (!f || nameKey(x.first_name) === f || nameKey(x.first_name).startsWith(f) || f.startsWith(nameKey(x.first_name)))); return u.length === 1 ? `${u[0].first_name} ${u[0].last_name}` : titleName(eso); };
    const crew = runCrew().map(c => siteName(c.name)).filter(Boolean);
    const age = (() => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(info.dob || '')); if (!m) return ''; const b = new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2])), n = new Date(); let a = n.getFullYear() - b.getFullYear(); if (n < new Date(n.getFullYear(), b.getMonth(), b.getDate())) a--; return a >= 0 && a < 130 ? String(a) : ''; })();
    for (const e of entries) e.replaced = null;
    waste = { recordId: run.recordId, run: run.incidentNumber || '', date: date || today, box: '', oldTag: '', newTag: '', noTag: false, entries, crew, mine, age, weight: info.weightKg != null ? String(info.weightKg) : '', indication: info.impressionId != null && imp && imp.l ? nameOf(imp.l, info.impressionId) : '', busy: false, error: '' };
    wasteDraw();
  }
  function wasteDraw() {
    hideVeil(); if (!shadow || !waste) return;
    const w = waste, inp = 'style="font:inherit;font-size:15px;padding:7px 9px;border:1px solid #cbd5e1;border-radius:8px;width:100%;box-sizing:border-box"';
    const lab = (t, req) => `<div style="font-size:12px;font-weight:700;color:#475569;margin:8px 0 3px">${t}${req ? ' *' : ''}</div>`;
    veil = document.createElement('div'); veil.className = 'veil'; veil.style.cursor = 'default';
    veil.innerHTML = `<div class="box" data-wastebox style="width:min(620px,calc(100vw - 24px));max-height:calc(100vh - 32px);overflow:auto;text-align:left"><h2 style="margin:0 0 4px">Send to Ruralmed</h2>
      <div class="why" style="font-size:13px;margin:0 0 6px">This makes the Drug Administration/Waste form on the Ruralmed website for run <b>${esc(w.run || '(no run number yet)')}</b>${w.entries.length > 1 ? `, with all ${w.entries.length} medications on it` : ''}. Check it over; what ESO's form does not have is asked here.</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:0 12px"><div>${lab('Drug box number', 1)}<input type="text" data-w="box" value="${esc(w.box)}" placeholder="The number of the drug box" ${inp}></div><div>${lab('Date', 1)}<input type="date" data-w="date" value="${esc(w.date)}" ${inp}></div>
        <div>${lab('Old tag number', !w.noTag)}<input type="text" data-w="oldTag" value="${esc(w.noTag ? '' : w.oldTag)}" placeholder="Tag removed from the box" ${w.noTag ? 'disabled' : ''} ${inp}><label style="display:flex;align-items:center;gap:6px;font-size:13px;margin-top:5px"><input type="checkbox" data-wnotag ${w.noTag ? 'checked' : ''}> No tag present</label></div>
        <div>${lab('New tag number', 1)}<input type="text" data-w="newTag" value="${esc(w.newTag)}" placeholder="Tag applied to reseal the box" ${inp}></div></div>
      ${w.entries.map((e, i) => `<div data-wentry="${i}" style="border:1px solid #e2e8f0;border-radius:10px;padding:8px 12px 12px;margin-top:12px"><div style="font-weight:700;font-size:16px">${esc(e.drug)}</div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:0 12px"><div>${lab('Dosage given', 1)}<input type="text" data-we="dosage" value="${esc(e.dosage)}" ${inp}></div>
          <div>${lab('Route', 1)}<select data-we="route" ${inp}><option value="">Select</option>${WASTE_ROUTES.map(([r]) => `<option ${e.route === r ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
          <div>${lab('Time given', 1)}<input type="time" data-we="time" value="${esc(e.time)}" ${inp}></div></div>
        ${lab('Was it replaced?', 1)}<div style="display:flex;gap:8px"><button type="button" class="a ${e.replaced === true ? '' : 'sec'}" data-wrep="yes">Replaced</button><button type="button" class="a ${e.replaced === false ? '' : 'sec'}" data-wrep="no">Not replaced</button></div>
        ${e.doses ? `<div class="why" style="font-size:12px;margin:6px 0 0">Given more than once on this run (${esc(e.doses)}): the last is shown; all of them go in the notes.</div>` : ''}
        <div style="display:grid;grid-template-columns:1fr 2fr;gap:0 12px"><div>${lab('Waste amount')}<input type="text" data-we="amount" value="${esc(e.amount)}" ${inp}></div><div>${lab('Witness', 1)}<input type="text" data-we="witness" value="${esc(e.witness)}" ${inp}></div></div>
        <div class="why" style="font-size:12px;margin:6px 0 0">${e.sig ? 'The witness\'s signature goes with it, as signed in ESO.' : '<b style="color:#b45309">The witness has not signed in ESO yet:</b> the form goes without their signature.'}${e.title ? ` Witness title: ${esc(e.title)}.` : ''}</div></div>`).join('')}
      <div class="why" style="font-size:12px;margin:10px 0 0">Paramedic: <b>${esc(w.mine ? `${w.mine.first_name} ${w.mine.last_name}` : titleName(user))}</b>${w.mine ? '' : ' (no one website user matches this ESO login: the form is sent with the name only)'}${mySig() ? ', with your saved signature' : ', with no signature (save one under Settings, Signature, to have it added)'}. Crew: ${esc(w.crew.join(', ') || 'not on the run yet')}.${w.age || w.weight ? ` Patient: ${w.age ? esc(w.age) + ' years' : ''}${w.age && w.weight ? ', ' : ''}${w.weight ? esc(w.weight) + ' kg' : ''}.` : ''}${w.indication ? ` Indication: ${esc(w.indication)}.` : ''}</div>
      ${w.error ? `<div data-werr style="color:#b91c1c;font-weight:700;margin:10px 0 0">${esc(w.error)}</div>` : ''}
      <div class="actions" style="margin-top:14px"><button class="a" data-wact="send" ${w.busy ? 'disabled' : ''}>${w.busy ? 'Sending…' : 'Send to Ruralmed'}</button><button class="a sec" data-wact="cancel" ${w.busy ? 'disabled' : ''}>Cancel</button></div></div>`;
    const box = veil.querySelector('[data-wastebox]');
    box.querySelectorAll('[data-w]').forEach(i => i.addEventListener('input', () => { w[i.dataset.w] = i.value; }));
    box.querySelectorAll('[data-we]').forEach(i => { const on = () => { w.entries[Number(i.closest('[data-wentry]').dataset.wentry)][i.dataset.we] = i.value; }; i.addEventListener('input', on); i.addEventListener('change', on); });
    box.querySelectorAll('[data-wrep]').forEach(b => b.addEventListener('click', () => { w.entries[Number(b.closest('[data-wentry]').dataset.wentry)].replaced = b.dataset.wrep === 'yes'; wasteDraw(); }));
    box.querySelector('[data-wnotag]').addEventListener('change', (e) => { w.noTag = e.target.checked; wasteDraw(); });
    box.querySelector('[data-wact=cancel]').addEventListener('click', () => { waste = null; hideVeil(); });
    box.querySelector('[data-wact=send]').addEventListener('click', wasteSend);
    shadow.appendChild(veil);
  }
  async function wasteSend() {
    const w = waste; if (!w || w.busy) return;
    const lacks = [];
    if (!norm(w.box)) lacks.push('the drug box number'); if (!w.date) lacks.push('the date');
    if (!w.noTag && !norm(w.oldTag)) lacks.push('the old tag number (or tick No tag present)'); if (!norm(w.newTag)) lacks.push('the new tag number');
    w.entries.forEach(e => { if (!norm(e.dosage)) lacks.push(`the dosage of ${e.drug}`); if (!e.route) lacks.push(`the route of ${e.drug}`); if (!e.time) lacks.push(`the time ${e.drug} was given`); if (e.replaced === null) lacks.push(`whether ${e.drug} was replaced`); });
    if (!w.entries.some(e => norm(e.witness))) lacks.push('the witness');
    if (lacks.length) { w.error = `The website's form needs ${lacks.join(', ')}.`; wasteDraw(); return; }
    w.busy = true; w.error = ''; wasteDraw();
    const g = mySig(); let sigUrl = '';
    if (g) { try { const c = document.createElement('canvas'); c.width = SIG.w; c.height = SIG.h; sigDraw(c, g.strokes); sigUrl = c.toDataURL('image/png'); } catch (e) { sigUrl = ''; } }
    const who = w.mine ? `${w.mine.first_name} ${w.mine.last_name}` : titleName(user);
    // One form for the run, as the website's own form is now (seen in its table, 2026-12-07): the box, the tag taken off and the
    // tag put on, and every medication in `medications`; the first is repeated at the top, as the website does. Its form has one
    // witness: the first one named on ESO's form, with their signature; any other is named in the notes.
    const meds = w.entries.map(e => ({ drug_name: e.drug, drug_dosage: norm(e.dosage), drug_route: e.route, drug_time: e.time, indication: w.indication, replaced: e.replaced, waste_amount: norm(e.amount) || null }));
    const wit = w.entries.find(e => norm(e.witness)), others = [...new Set(w.entries.filter(e => norm(e.witness) && norm(e.witness) !== norm(wit.witness)).map(e => `${e.drug}: ${norm(e.witness)}`))];
    const notes = ['Made by ESO Save from ESO\'s Controlled Substances form.', wit.title ? `Witness title: ${wit.title}.` : '', others.length ? `Other witnesses: ${others.join('; ')}.` : '', ...w.entries.filter(e => e.doses).map(e => `${e.drug} doses on the run: ${e.doses}.`), w.mine ? '' : `No website user matched the ESO login ${user || ''}.`].filter(Boolean).join(' ');
    const data = { form_type: 'drug_form', date: w.date, ambulance_number: norm(w.box), crew_members: w.crew.length ? w.crew : [who], old_tag_number: w.noTag ? '' : norm(w.oldTag), new_tag_number: norm(w.newTag), old_tag_missing: !!w.noTag,
      medications: meds, ...meds[0], run_number: w.run, patient_age: w.age, patient_weight: w.weight || null,
      signatureParamedic: { userId: w.mine ? w.mine.id : '', dataUrl: sigUrl, name: who }, witnessName: norm(wit.witness), signatureWitness: { dataUrl: wit.sig || '' }, notes };
    try { await agencyWrite('POST', 'form_submissions', { form_id: null, form_type: 'drug_form', data, submitted_by: w.mine ? w.mine.id : null, status_flag: 'red_alert', is_expiration_check: false, expiration_data: null, source: 'web' }); }
    catch (err) { w.busy = false; w.error = `The website did not take the form (${err.message}): check the signal and send again.`; wasteDraw(); return; }
    const n = w.entries.length;
    // the website tells its managers of a new form itself, by these two messages; the same are sent here
    const mail = (category, subject, message, red) => fetch(`${SITE_FN}/send-notification-email`, { method: 'POST', headers: { Authorization: 'Bearer ' + AGENCY_DB.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ category, subject, message, actionUrl: 'https://rmedems.com/forms', metadata: { formType: 'drug_form', hasRedAlert: red, submitterName: who } }) }).catch(() => {});
    mail('form_drug_administration_red_alert', '[URGENT] Drug Administration Needs Attention', `A new Drug Administration has been submitted with a red alert status by ${who}.`, true);
    mail('form_drug_administration', 'New Drug Administration Submitted', `A new Drug Administration has been submitted by ${who}.`, false);
    wasteSent[w.recordId] = Date.now(); sset({ wasteSent }); waste = null;
    notice('Sent to Ruralmed', `The waste form for run ${w.run} is on the Ruralmed website${n > 1 ? `, with all ${n} medications` : ''}. You do not need to fill one there.`, 5000);
    layoutWaste();
  }
  // ---- Billing (the owner's design, 2026-12-07): a tab of the card for the owner and whoever they give "Billing tab" to.
  // Its first tool checks ESO's records list, as it is filtered (a provider, a unit, days, anything), against the website,
  // both ways, each run looked up by run number in the agency's call log:
  //  - not locked in ESO → marked incomplete, the way the red R of the website's Billers page does it (read from the
  //    website's code, rmedwebsite: BillersPage.handleColorClick / IncompletePage.handleRedHighlight): a row in
  //    `biller_highlight_history` (previous_color → 'R', changed_by), then `biller_row_highlights` for that entry set to
  //    highlight_color 'R' with highlighted_by, last_incomplete_at now and cleared_from_incomplete_at null (inserted where
  //    there is none), then the history's undone marks cleared. The website's own trigger then tells the crew.
  //  - locked in ESO but still on the website's Incomplete page (red, not cleared) → marked done and cleared, which is what
  //    the crew should have done: `incomplete_run_status` upserted (call_log_entry_id, user_id) with marked_done true
  //    (IncompletePage.handleToggleDone) and the highlight's cleared_from_incomplete_at set (handleClearFromIncomplete). The
  //    red stays on the Billers page, where a run marked done blinks for the biller.
  const BILL_SKIP_LEVELS = ['Giveaway', 'Cancelled by Sender', 'Cancelled by 911', 'Decline No Ambulance', 'Declined Payor']; // the website leaves these out of its own check
  const BILL_COLORS = { R: 'red', Y: 'yellow', G: 'green', P: 'purple', X: 'grey', B: 'blue' };
  const bill = { from: '', to: '', own: false, busy: false, rows: null, error: '', at: 0, range: null, pick: {}, said: '' };
  const isoOf = (mdy) => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(mdy || ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : ''; };
  const mdyOfIso = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? `${m[2]}/${m[3]}/${m[1]}` : ''; };
  const agencyWrite = async (method, path, body, prefer) => {
    const r = await fetch(`${AGENCY_DB.url}/${path}`, { method, headers: { apikey: AGENCY_DB.key, Authorization: 'Bearer ' + AGENCY_DB.key, 'Content-Type': 'application/json', Prefer: prefer || 'return=minimal' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error('table ' + r.status);
  };
  // what is to be done with a call log entry of a run: `red` (mark incomplete), `done` (mark done and clear), or nothing;
  // ticked to start with only where it is plain
  const billPlan = (row, e) => {
    const h = e.hl, c = h && h.highlight_color, active = (c === 'R' || c === 'Y') && !h.cleared_from_incomplete_at;
    if (row.state === 'open') {
      if (active) return { act: null, say: c === 'R' ? 'already incomplete' : 'already needs corrections' };
      if (BILL_SKIP_LEVELS.includes(e.cmslevel || '') || e.calltype === 'Stand-By') return { act: 'red', tick: false, say: `${BILL_SKIP_LEVELS.includes(e.cmslevel || '') ? e.cmslevel : 'Stand-By'} in the call log` };
      if (c) return { act: 'red', tick: false, say: `a biller has it ${BILL_COLORS[c] || c}` };
      return { act: 'red', tick: true, say: 'not on the Incomplete page' };
    }
    if (row.state === 'locked' && active) return c === 'R' ? { act: 'done', tick: true, say: e.done ? 'marked done, not cleared' : 'still red, never marked done' } : { act: 'done', tick: false, say: 'yellow: needs corrections' };
    return { act: null, say: '' };
  };
  const billTicked = (act) => (bill.rows || []).flatMap(r => r.entries.map(e => ({ r, e, p: billPlan(r, e) })).filter(x => x.p.act === act && bill.pick[x.e.id]));
  function billingUi() {
    const lf = lastStatus && lastStatus.listFilter, own = bill.own || !lf;
    if (!bill.from) { const d = new Date(), iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; bill.to = iso(d); d.setDate(d.getDate() - 7); bill.from = iso(d); }
    const rows = bill.rows || [];
    const when = (t) => { const d = t ? new Date(t) : null; return d && !isNaN(d) ? `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : ''; };
    const crew = (e) => [e.crewmemberone, e.crewmembertwo, e.crewmemberthree].filter(Boolean).join(', ');
    const line = (act) => ({ r, e, p }) => `<label class="slk" data-billrun="${esc(r.incidentNumber)}" data-billentry="${esc(e.id)}" data-billact="${act}" style="cursor:pointer"><span><input type="checkbox" data-billpick="${esc(e.id)}" ${bill.pick[e.id] ? 'checked' : ''} ${bill.busy ? 'disabled' : ''} style="margin-right:8px"><b>${esc(r.incidentNumber)}</b> <span class="muted">· ${esc(when(r.incidentDateTime))}${r.unitId ? ' · ' + esc(r.unitId) : ''}${crew(e) ? ' · ' + esc(crew(e)) : ''}</span></span><span class="pill ${p.tick ? (act === 'red' ? 'bad' : 'good') : 'warn'}">${esc(p.say)}</span></label>`;
    const plans = rows.flatMap(r => r.entries.map(e => ({ r, e, p: billPlan(r, e) })));
    const red = plans.filter(x => x.p.act === 'red'), done = plans.filter(x => x.p.act === 'done');
    const nRed = billTicked('red').length, nDone = billTicked('done').length;
    const open = rows.filter(r => r.state === 'open'), locked = rows.filter(r => r.state === 'locked'), unsure = rows.filter(r => r.state === 'unsure');
    const already = plans.filter(x => x.r.state === 'open' && !x.p.act).length, noLog = rows.filter(r => !r.entries.length);
    const what = own ? '' : `ESO's records list as it was last filtered: <b>${esc(lf.from)} to ${esc(lf.to)}</b>${lf.more ? `, with ${lf.more} more filter${lf.more === 1 ? '' : 's'} (a provider, a unit…)` : ''}.`;
    return `<div class="run mgmt bill"><div class="lock">Billing is ${isAdmin() ? 'yours; give it to someone under Management, Managers ("Billing tab")' : `what ${esc(ADMIN.name)} granted you`}.</div>
      <div class="msec"><div class="mh">Check ESO's list against the website</div>
        <div class="muted">Every run ESO's records list shows is looked up by run number in the call log, and the website is brought in line both ways: a run <b>not locked</b> in ESO is marked incomplete (the red R: it goes onto the Incomplete page and its crew is told), and a run <b>locked</b> in ESO that is still red there is marked done and cleared from it (it then blinks for the billers).</div>
        ${own ? `<div class="mgradd" style="flex-wrap:wrap"><label class="s" style="margin:0">From <input type="date" data-billdate="from" value="${esc(bill.from)}"></label><label class="s" style="margin:0">to <input type="date" data-billdate="to" value="${esc(bill.to)}"></label>${lf ? '<button class="a sec" data-act="bill-eso">Use ESO\'s list as filtered</button>' : ''}</div><div class="muted" data-billsrc>Every run of these days.${lf ? '' : ' To check a provider\'s or a unit\'s runs, filter ESO\'s own records list first; it is used as it is filtered.'}</div>`
          : `<div data-billsrc style="margin:8px 0 4px">${what} <button class="a sec" data-act="bill-own" style="margin-left:6px">Use my own days</button></div>`}
        <div class="actions" style="margin:6px 0"><button class="a" data-act="bill-find" ${bill.busy ? 'disabled' : ''}>${bill.busy === 'find' ? 'Checking…' : 'Check against the website'}</button></div>
        ${bill.error ? `<div class="muted" data-billerr style="color:#b91c1c">${esc(bill.error)}</div>` : ''}
        ${bill.said ? `<div data-billsaid style="margin:8px 0;font-weight:700;color:#166534">${esc(bill.said)}</div>` : ''}
        ${bill.rows ? `<div data-billsum style="margin:8px 0 4px"><b>${rows.length} run${rows.length === 1 ? '' : 's'}</b> in ESO, ${esc(bill.range || '')}: ${locked.length} locked, ${open.length} not locked${unsure.length ? `, ${unsure.length} ESO was not clear about (left alone)` : ''}.</div>
          <div class="tlsec" data-billhead="red">Not locked in ESO: mark incomplete (${red.length})</div>${red.length ? red.map(line('red')).join('') : '<div class="muted">None to mark.</div>'}
          ${already ? `<div class="muted">${already} more not locked ${already === 1 ? 'is' : 'are'} on the Incomplete page already.</div>` : ''}
          <div class="tlsec" data-billhead="done" style="margin-top:10px">Locked in ESO, still on the Incomplete page: mark done and clear (${done.length})</div>${done.length ? done.map(line('done')).join('') : '<div class="muted">None: nothing locked is still waiting there.</div>'}
          ${noLog.length ? `<div class="muted" data-billnolog style="margin-top:8px">Not in the call log, so nothing to mark (${noLog.length}): ${esc(noLog.map(r => r.incidentNumber || '(no number)').join(', '))}.</div>` : ''}
          <div class="actions" style="margin-top:10px"><button class="a" data-act="bill-mark" ${(nRed || nDone) && !bill.busy ? '' : 'disabled'}>${bill.busy === 'mark' ? 'Updating…' : `Update the website: ${nRed} incomplete, ${nDone} done`}</button></div>` : ''}
      </div></div>`;
  }
  async function billFind(keep) {
    if (!can('billing') || bill.busy) return;
    const lf = lastStatus && lastStatus.listFilter, own = bill.own || !lf;
    const from = mdyOfIso(bill.from), to = mdyOfIso(bill.to);
    if (own && (!from || !to || bill.from > bill.to)) { bill.error = 'Pick the first day and the last day (the first not after the last).'; renderPanel(); return; }
    bill.busy = 'find'; bill.error = ''; if (!keep) bill.said = ''; renderPanel();
    try {
      const r = await pageAsk('listRuns', own ? { own: true, from, to } : {}, 240000);
      if (!r || !r.ok) { bill.error = (r && r.error) || 'ESO did not answer.'; return; }
      const nums = [...new Set(r.rows.map(x => x.incidentNumber).filter(Boolean))], byNum = new Map(), byId = new Map();
      const each = async (list, fn) => { for (let i = 0; i < list.length; i += 40) await fn(list.slice(i, i + 40).map(encodeURIComponent).join(',')); };
      try {
        await each(nums, async (q) => { for (const c of await agencyGet(`call_log_entries?runnumber=in.(${q})&select=id,runnumber,cmslevel,calltype,crewmemberone,crewmembertwo,crewmemberthree`) || []) { const k = String(c.runnumber).trim(), e = { ...c, hl: null, done: false, mine: null }; if (!byNum.has(k)) byNum.set(k, []); byNum.get(k).push(e); byId.set(String(c.id), e); } });
        const ids = [...byId.keys()];
        await each(ids, async (q) => { for (const h of await agencyGet(`biller_row_highlights?call_log_entry_id=in.(${q})&select=call_log_entry_id,highlight_color,focused,cleared_from_incomplete_at`) || []) { const e = byId.get(String(h.call_log_entry_id)); if (e) e.hl = h; } });
        await each(ids, async (q) => { for (const st of await agencyGet(`incomplete_run_status?call_log_entry_id=in.(${q})&select=call_log_entry_id,user_id,marked_done,not_mine`) || []) { const e = byId.get(String(st.call_log_entry_id)); if (e) { if (st.marked_done) e.done = true; (e.statuses = e.statuses || []).push(st); } } });
      } catch (e) { bill.error = 'The website\'s tables could not be read (no signal, or they are away). Nothing can be marked until they can.'; bill.rows = null; return; }
      bill.rows = r.rows.map(x => ({ ...x, entries: byNum.get(x.incidentNumber) || [] })).sort((a, b) => String(a.incidentDateTime || '').localeCompare(String(b.incidentDateTime || '')));
      bill.pick = {}; for (const row of bill.rows) for (const e of row.entries) if (billPlan(row, e).tick) bill.pick[e.id] = true;
      bill.at = Date.now(); bill.range = `${r.from} to ${r.to}${r.more ? ` (${r.more} more filter${r.more === 1 ? '' : 's'})` : ''}`;
    } finally { bill.busy = false; if (panelOpen) renderPanel(); }
  }
  // the website's user for the ESO login (its id is what the website records as who marked the run): one match, or nothing is written
  async function billWho() {
    const last = (user || '').split(',')[0].trim(); if (!last) return null;
    const us = await agencyGet(`users?last_name=ilike.${encodeURIComponent(last)}&select=id,username,first_name,last_name`);
    const hit = (us || []).filter(sameCrew);
    return hit.length === 1 ? hit[0] : null;
  }
  async function billMark() {
    if (!can('billing') || bill.busy || !bill.rows) return;
    const red = billTicked('red'), done = billTicked('done'), total = red.length + done.length;
    if (!total) return;
    const say = [red.length ? `${red.length} run${red.length === 1 ? ' goes' : 's go'} onto the website's Incomplete page as red, in your name, and the website tells each one's crew (an alert and a push notification), exactly as the red R on the Billers page does: ${red.map(x => x.r.incidentNumber).join(', ')}.` : '',
      done.length ? `${done.length} run${done.length === 1 ? ' is' : 's are'} marked done in your name and cleared from the Incomplete page; the red stays on the Billers page, blinking for the billers: ${done.map(x => x.r.incidentNumber).join(', ')}.` : ''].filter(Boolean).join(' ');
    const yes = await askChoice('Update the website?', say, [['Yes, update it', true], ['No', false]]);
    if (!yes) return;
    bill.busy = 'mark'; bill.error = ''; bill.said = ''; renderPanel();
    let n = 0, nr = 0, nd = 0;
    try {
      let who = null;
      try { who = await billWho(); } catch (e) { who = null; }
      if (!who) { bill.error = `Nothing was changed: the website has no one user that matches the ESO login ${user || ''} (its users table, by first and last name), and a mark has to be in someone's name.`; return; }
      for (const { e } of red) {
        const now = new Date().toISOString(), h = e.hl;
        await agencyWrite('POST', 'biller_highlight_history', { call_log_entry_id: e.id, previous_color: (h && h.highlight_color) || null, new_color: 'R', previous_focused: !!(h && h.focused), new_focused: !!(h && h.focused), changed_by: who.id });
        if (h) await agencyWrite('PATCH', `biller_row_highlights?call_log_entry_id=eq.${encodeURIComponent(e.id)}`, { highlight_color: 'R', highlighted_by: who.id, highlighted_at: now, last_incomplete_at: now, cleared_from_incomplete_at: null });
        else await agencyWrite('POST', 'biller_row_highlights', { call_log_entry_id: e.id, highlight_color: 'R', focused: false, highlighted_by: who.id, last_incomplete_at: now });
        n++; nr++;
      }
      if (red.length) await agencyWrite('PATCH', 'biller_highlight_history?undone=eq.true', { undone: false }).catch(() => {});
      for (const { e } of done) {
        const now = new Date().toISOString(), mine = (e.statuses || []).find(x => String(x.user_id) === String(who.id));
        if (!e.done) await agencyWrite('POST', 'incomplete_run_status?on_conflict=call_log_entry_id,user_id', { call_log_entry_id: e.id, user_id: who.id, not_mine: !!(mine && mine.not_mine), marked_done: true, marked_done_at: now }, 'resolution=merge-duplicates,return=minimal');
        await agencyWrite('PATCH', `biller_row_highlights?call_log_entry_id=eq.${encodeURIComponent(e.id)}`, { cleared_from_incomplete_at: now });
        n++; nd++;
      }
    } catch (err) { bill.error = `Stopped after ${n} of ${total}: the website's table did not take the next one (${err.message}). Check again to see where things stand.`; }
    finally {
      bill.busy = false;
      if (n) { bill.said = [nr ? `${nr} marked incomplete` : '', nd ? `${nd} marked done and cleared` : ''].filter(Boolean).join(', ') + ' on the website.'; await billFind(true); }
      else if (panelOpen) renderPanel();
    }
  }
  // ---- a person's own signature (the owner's design, 2026-12-06): drawn once under Settings, kept with their settings in
  // their row of the table (the owner's ruling, told what that means: anyone holding the extension's key can read the table),
  // and, where they tick it, put on a provider line of each run that has them as personnel. `signature` =
  // { pid, strokes, auto, at }: `pid` is whose it is, so it is never used for anyone else.
  // The strokes are ESO's own: each a flat list x, y, x, y… measured from the start of the signature line in pad widths (ESO's
  // pad is 600 wide with the line starting at 35, 172; signatures recorded from it run x 0…0.84, y -0.2…0.014, and the model
  // calls them `isNormalized`). The pad here is the same width with the same room above and below the line.
  const SIG = { w: 600, h: 198, ox: 35, oy: 120, max: 3000 };
  const sigPad = { strokes: [], drawing: false, redraw: false, open: false };
  const mySig = () => { const g = settings.signature; return g && userId && g.pid === userId && Array.isArray(g.strokes) && g.strokes.length ? g : null; };
  function sigDraw(c, strokes) {
    const g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height);
    g.strokeStyle = '#94a3b8'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(SIG.ox, SIG.oy + 0.5); g.lineTo(SIG.w - SIG.ox, SIG.oy + 0.5); g.stroke();
    g.fillStyle = '#94a3b8'; g.font = '700 20px sans-serif'; g.fillText('✕', 10, SIG.oy + 4);
    g.strokeStyle = '#0f172a'; g.lineWidth = 2.5; g.lineCap = 'round'; g.lineJoin = 'round';
    for (const st of strokes || []) { if (!Array.isArray(st) || st.length < 2) continue; g.beginPath(); for (let i = 0; i + 1 < st.length; i += 2) { const x = st[i] * SIG.w + SIG.ox, y = st[i + 1] * SIG.w + SIG.oy; if (i) g.lineTo(x, y); else g.moveTo(x, y); } if (st.length === 2) g.lineTo(st[0] * SIG.w + SIG.ox + 0.1, st[1] * SIG.w + SIG.oy); g.stroke(); }
  }
  function signatureUi() {
    if (!user || !userId) return '<div class="muted">Sign in to ESO first: the signature is kept under your ESO login.</div>';
    const g = mySig(), pad = sigPad.open || !g;
    const canvas = (attr) => `<canvas ${attr} width="${SIG.w}" height="${SIG.h}" style="display:block;width:100%;max-width:520px;aspect-ratio:${SIG.w}/${SIG.h};background:#fff;border:1px solid #cbd5e1;border-radius:8px;touch-action:none"></canvas>`;
    return `<div class="muted" style="font-size:12px;margin:0 0 6px">Your own, ${esc(user)}: it follows your ESO login to any tablet. Sign on the line the way you sign a run.</div>` +
      (pad ? `${canvas('data-sigpad')}<div class="actions" style="margin:6px 0"><button class="a" data-sig="save">Save my signature</button><button class="a sec" data-sig="clear">Clear</button>${g ? '<button class="a sec" data-sig="cancel">Keep the one I have</button>' : ''}</div>`
        : `${canvas('data-sigshow')}<div class="actions" style="margin:6px 0"><span class="muted" style="font-size:12px">Saved ${esc(new Date(g.at).toLocaleDateString())}</span><button class="a sec" data-sig="again">Sign again</button><button class="a sec" data-sig="remove">Remove it</button></div>`) +
      `<label class="s${g ? '' : ' locked'}"><input type="checkbox" data-sigauto ${g && g.auto ? 'checked' : ''} ${g ? '' : 'disabled'}> Fill in your crew signature on new runs automatically?</label>` +
      `<div class="muted" style="font-size:12px">Ticked: as soon as the run open in ESO has you as personnel, your name is picked on the next free provider signature line and this signature is put on it, once a run. A line already signed, or naming someone else, is never changed.${g ? '' : ' Save a signature first.'}</div>`;
  }
  function signatureWire() {
    if (!panel) return;
    const show = panel.querySelector('[data-sigshow]'); if (show && mySig()) sigDraw(show, mySig().strokes);
    const pad = panel.querySelector('[data-sigpad]');
    if (pad) {
      sigDraw(pad, sigPad.strokes);
      const at = (e) => { const r = pad.getBoundingClientRect(); const lx = (e.clientX - r.left) / r.width * SIG.w, ly = (e.clientY - r.top) / r.height * SIG.h; return [Math.round((Math.min(SIG.w, Math.max(0, lx)) - SIG.ox) / SIG.w * 1e4) / 1e4, Math.round((Math.min(SIG.h, Math.max(0, ly)) - SIG.oy) / SIG.w * 1e4) / 1e4]; };
      const count = () => sigPad.strokes.reduce((n, st) => n + st.length / 2, 0);
      const move = (e) => { if (!sigPad.drawing) return; const st = sigPad.strokes[sigPad.strokes.length - 1], [x, y] = at(e), n = st.length;
        if (count() >= SIG.max || (n >= 2 && Math.hypot((x - st[n - 2]) * SIG.w, (y - st[n - 1]) * SIG.w) < 1.5)) return;
        st.push(x, y); sigDraw(pad, sigPad.strokes); };
      const end = () => { if (!sigPad.drawing) return; sigPad.drawing = false; if (sigPad.redraw) { sigPad.redraw = false; renderPanel(); } };
      pad.addEventListener('pointerdown', (e) => { e.preventDefault(); try { pad.setPointerCapture(e.pointerId); } catch (x) { /* no capture */ } sigPad.drawing = true; sigPad.strokes.push(at(e)); sigDraw(pad, sigPad.strokes); });
      pad.addEventListener('pointermove', move); pad.addEventListener('pointerup', end); pad.addEventListener('pointercancel', end);
    }
    const put = async (g) => { settings.signature = g; await sset({ settings }); toPage('settings', settings); pushUser(); sigCache.delete(userId); for (const k of [...sigTried.keys()]) if (k.endsWith('|' + userId)) sigTried.delete(k); renderPanel(); };
    panel.querySelectorAll('[data-sig]').forEach(b => b.addEventListener('click', async () => {
      const act = b.dataset.sig, g = mySig();
      if (act === 'clear') { sigPad.strokes = []; renderPanel(); }
      else if (act === 'cancel') { sigPad.strokes = []; sigPad.open = false; renderPanel(); }
      else if (act === 'again') { sigPad.strokes = []; sigPad.open = true; renderPanel(); }
      else if (act === 'remove') { if (confirm('Remove your saved signature? It will no longer be filled in on runs.')) { sigPad.strokes = []; sigPad.open = false; await put(null); } }
      else if (act === 'save') {
        const strokes = sigPad.strokes.filter(st => st.length >= 2);
        if (strokes.reduce((n, st) => n + st.length / 2, 0) < 8) { alert('ESO Save: sign on the line first.'); return; }
        sigPad.strokes = []; sigPad.open = false;
        await put({ pid: userId, strokes, auto: !!(g && g.auto), at: Date.now() });
      }
    }));
    const auto = panel.querySelector('[data-sigauto]');
    if (auto) auto.addEventListener('change', async () => { const g = mySig(); if (!g) return; await put({ ...g, auto: !!auto.checked }); if (auto.checked) autoSignSoon(); });
  }
  // The run open in ESO: each crew member who saved a signature and ticked the box is signed for, once, as soon as the run
  // has them. Their own is on this tablet; a partner's is read from their row (with signal). ESO's provider lines are all
  // alike ("Provider"), so each takes the next free one, in the order the run lists its crew.
  const sigCache = new Map(); // person id → { at, g } as last read from the table
  const sigTried = new Map(); // run|person → when it was last tried and could not be done yet
  let autoSignTimer = null, autoSignBusy = false;
  function autoSignSoon() { clearTimeout(autoSignTimer); autoSignTimer = setTimeout(autoSign, 1500); }
  async function sigOf(pid) {
    if (pid === userId) return mySig();
    const c = sigCache.get(pid); if (c && Date.now() - c.at < 5 * 60 * 1000) return c.g;
    if (!lastStatus || !lastStatus.online) return null;
    let g = null;
    try { const row = await dbFind('person_id', pid); const x = row && row.settings && row.settings.signature; g = x && x.pid === pid && Array.isArray(x.strokes) && x.strokes.length ? x : null; } catch (e) { return null; }
    sigCache.set(pid, { at: Date.now(), g });
    return g;
  }
  async function autoSign() {
    if (autoSignBusy || off() || !shadow) return;
    const run = currentRun(); if (!run || run.locked || !inRunPage()) return;
    const crew = (run.crew || []).filter(c => c.pid && c.itemId && !(run.autoSigned && run.autoSigned[c.pid]));
    if (!crew.length) return;
    autoSignBusy = true;
    try {
      for (const c of crew) {
        const key = run.recordId + '|' + c.pid; if (Date.now() - (sigTried.get(key) || 0) < 30000) continue;
        const g = await sigOf(c.pid);
        if (!g || !g.auto) { sigTried.set(key, Date.now() + 4 * 60 * 1000); continue; }
        const r = await pageAsk('autoSign', { recordId: run.recordId, pid: c.pid, itemId: c.itemId, strokes: g.strokes, who: c.name || '' }, 30000);
        if (!r || !r.ok) { sigTried.set(key, Date.now()); continue; }
        if (r.slot) {
          if (onTab('Signatures')) await reloadTab('Signatures').catch(() => {});
          if (!veil) notice('Signature filled in', `${c.name || 'A crew member'}: provider line ${['lead', 'first', 'second', 'third'].indexOf(r.slot) + 1} of the Signatures tab${r.held ? ' (held until ESO answers)' : ''}.`, 3500);
        }
      }
    } finally { autoSignBusy = false; }
  }
  // ---- the login's row: fetched when the login is seen, written when they change something
  const dbHeaders = () => ({ apikey: SYNC.key, Authorization: 'Bearer ' + SYNC.key, 'Content-Type': 'application/json' });
  async function dbGet(name) { return dbFind('name', name); }
  // a row by the person's permanent ESO id (survives a name change) or by the login name
  async function dbFind(key, value) {
    const r = await fetch(`${SYNC.url}?${key}=eq.${encodeURIComponent(value)}&select=name,person_id,settings,updated_at`, { headers: dbHeaders() });
    if (!r.ok) throw new Error('table ' + r.status);
    const rows = await r.json();
    return rows[0] || null;
  }
  async function dbPatch(key, value, body) {
    const r = await fetch(`${SYNC.url}?${key}=eq.${encodeURIComponent(value)}`, { method: 'PATCH', headers: { ...dbHeaders(), Prefer: 'return=minimal' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error('table ' + r.status);
  }
  async function dbPut(row) {
    const r = await fetch(SYNC.url, { method: 'POST', headers: { ...dbHeaders(), Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(row) });
    if (!r.ok) throw new Error('table ' + r.status);
  }
  // The person's row: found by their ESO id first, so a name change in ESO (a marriage, say)
  // keeps their settings and templates; the row is renamed to the new login. A row from before
  // ids were kept is found by name and given the id.
  async function findPerson(who, pid) {
    let row = pid ? await dbFind('person_id', pid) : null;
    if (row && row.name !== who) { await dbPatch('person_id', pid, { name: who }); row.name = who; }
    if (!row) { row = await dbFind('name', who); if (row && pid && row.person_id !== pid) { await dbPatch('name', who, { person_id: pid }); row.person_id = pid; } }
    return row;
  }
  const personRow = (who, pid, extra) => ({ name: who, ...(pid ? { person_id: pid } : {}), ...extra });
  // A login just seen on this tablet: take their settings from the table (a new tablet gets what
  // they chose elsewhere); a login not yet in the table gets a row with what this tablet has.
  async function syncUser() {
    const who = user; if (!who) return;
    syncLastTry = Date.now();
    await syncAgency();
    if (orgBlocked()) return; // another organization's sign-in: nothing of theirs is kept in this agency's table
    try {
      const pid = userId;
      if (settings.signature && settings.signature.pid !== pid) settings.signature = null; // never the last person's
      const row = await findPerson(who, pid);
      // their row, or, for a login the table has never seen, the agency defaults: not whatever the
      // last person on this tablet chose
      Object.assign(settings, openSettings(row && row.settings && typeof row.settings === 'object' ? row.settings : DEFAULT_SETTINGS));
      if (settings.signature && settings.signature.pid !== pid) settings.signature = null;
      if (!(row && row.settings && typeof row.settings === 'object' && row.settings.listPref && typeof row.settings.listPref === 'object')) settings.listPref = {}; /* the list's filters are this person's: never the last person's on this tablet */
      if (listPending) { settings.listPref = listPending; listPending = null; } /* changed on the list page before ESO had said who is signed in: that is the later word */
      await sset({ settings }); toPage('settings', settings); layoutQuick();
      await dbPut(personRow(who, pid, { settings: openSettings(settings) }));
      syncedUser = who; syncDirty = false;
    } catch (e) { syncDirty = true; } // no signal or the table is away: this tablet's settings stand, and the row is written later
    usePull(); // the agency's counts of what is picked most, ready for when the Quick PCR is opened
    renderBar(); if (panelOpen) renderPanel();
  }
  // Something of theirs changed here: write the row.
  async function pushUser() {
    const who = user; if (!who || orgBlocked()) return;
    syncLastTry = Date.now();
    try {
      await dbPut(personRow(who, userId, { settings: openSettings(settings) }));
      syncedUser = who; syncDirty = false;
    } catch (e) { syncDirty = true; }
  }
  // the page side is told whether this ESO is another organization's, whenever that changes; the card follows
  function orgSync() { const b = orgBlocked(); if (b === orgSent) return; orgSent = b; toPage('orgBlock', { blocked: b }); try { renderBar(); if (panelOpen) renderPanel(); layoutQuick(); } catch (e) { /* not drawn yet */ } }
  // the agency row: locked settings for every tablet, read at start and with each login
  async function syncAgency() {
    try {
      const row = await dbGet(AGENCY_ROW);
      const src = row && row.settings && typeof row.settings === 'object' ? row.settings : {};
      // the lock list and the managers are whatever the row says, even when it says nothing
      settings.locks = locksIn(src); settings.managers = src.managers && typeof src.managers === 'object' ? src.managers : {};
      Object.assign(settings, lockedSettings(src));
      if (!('org' in src)) delete settings.org; // the requirement is whatever the row says
      if (!('quickAuto' in src)) delete settings.quickAuto; // by itself, unless the row says otherwise
      if (!('listSearch' in src)) delete settings.listSearch; // the list's search bar is on, unless the row says otherwise
      await sset({ settings }); toPage('settings', settings); orgSync(); renderTimes(); layoutQuick();
      if (panelOpen) { if (can('approveTemplates') || can('deleteTemplates')) mgmtLoad(); renderPanel(); }
    } catch (e) { /* no signal: the tablet's copy stands */ }
  }
  // The agency row is written by merging the named keys over what the row holds now, so two
  // managers' changes do not overwrite each other's. A key no longer locked leaves the row, so a
  // later lock takes the locker's value, never a stale one.
  let agencyQueue = Promise.resolve();
  function pushAgency(keys) { const run = () => pushAgencyNow(keys); agencyQueue = agencyQueue.then(run, run); return agencyQueue; }
  async function pushAgencyNow(keys) {
    const allowed = (k) => isAdmin() || (k === 'managers' || k === 'features' || k === 'pcsChecks' || k === 'org' || k === 'quickAuto' || k === 'listSearch' ? false : k === 'tplLocks' ? can('lockTemplates') : can('lockSettings'));
    const want = (keys || AGENCY_ONLY.concat(locksIn(settings))).filter(allowed);
    if (!want.length) return;
    try {
      const row = await dbGet(AGENCY_ROW);
      const next = { ...(row && row.settings && typeof row.settings === 'object' ? row.settings : {}) };
      for (const k of want) { if (k in settings) next[k] = settings[k]; else delete next[k]; }
      const locks = locksIn(next); for (const k of Object.keys(next)) if (!AGENCY_ONLY.includes(k) && !locks.includes(k)) delete next[k];
      await dbPut({ name: AGENCY_ROW, settings: next });
    } catch (e) { syncDirty = true; }
  }
  // a setting the agency let go of again: this tablet goes back to what its login had chosen
  async function reopenSetting(k) {
    try { const row = user ? await findPerson(user, userId) : null; if (row && row.settings && typeof row.settings === 'object' && k in row.settings) settings[k] = row.settings[k]; else if (k in DEFAULT_SETTINGS) settings[k] = DEFAULT_SETTINGS[k]; } catch (e) { /* offline: the agency's value stays until the next sync */ }
  }
  // ---- Management: the owner names managers and their permissions; locks; template approval
  let mgmt = { pending: null, all: null, at: 0, note: '' };
  async function mgmtLoad() {
    if (!(can('approveTemplates') || can('deleteTemplates'))) { mgmt = { pending: null, all: null, at: 0, note: '' }; return; }
    try {
      const [pending, all] = await Promise.all([
        can('approveTemplates') ? tplReq(`${TPL_URL}?approved=is.false&share=neq.private&select=id,owner_id,owner_name,name,body,share,updated_at&order=updated_at.asc`) : null,
        can('deleteTemplates') ? tplReq(`${TPL_URL}?select=id,owner_id,owner_name,name,share,approved,updated_at&order=name.asc`) : null,
      ]);
      mgmt = { pending: pending || (can('approveTemplates') ? [] : null), all: all || (can('deleteTemplates') ? [] : null), at: Date.now(), note: '' };
    } catch (e) { mgmt.note = 'No signal: the templates could not be read.'; }
    if (panelOpen) renderPanel();
  }
  // the field list for the template locks: each tab's sections and fields, each item as a whole
  // and its parts (the vital groups, the assessment categories, the item's own fields)
  function templateLocksBody() {
    if (!catalog) return '<div class="muted">Open a run once so ESO\'s field list is loaded; then every field is listed here.</div>';
    const q = tlq.trim().toLowerCase(); const hit = (name) => !q || String(name).toLowerCase().includes(q);
    const btn = (key) => { const own = tplLocks().includes(key), inh = !own && tplLocked(key); return `<button class="a ${own ? '' : 'sec'}" data-tlock="${esc(key)}" ${inh ? 'disabled title="In a locked group: unlock the group to reach it"' : ''}>${own ? '🔒 Locked' : inh ? '🔒 In a locked group' : '🔓 Open'}</button>`; };
    const row = (name, key, sub) => `<div class="slk${tplLocked(key) ? ' on' : ''}"><span>${sub ? '<span class="muted">· </span>' : ''}${esc(name)}</span>${btn(key)}</div>`;
    let html = '';
    for (const [page, label] of TPL_PAGES) {
      const rows = [];
      for (const [sec, fields] of sectionsOf(page)) {
        const fs = fields.filter(f => hit(pnTitle(f)) || hit(humanize(sec)));
        if (fs.length) rows.push(`<div class="tlsec">${esc(humanize(sec))}</div>` + fs.map(f => row(pnTitle(f), f.a)).join(''));
      }
      for (const [root, kind] of itemRootsOf(page)) {
        const name = ITEM_NAMES[kind] || humanize(root.split('.').pop());
        const parts = [];
        if (kind === 'vital') for (const [g, gl] of VITAL_GROUPS) parts.push([gl, `${root}.${g}`]);
        if (kind === 'assessment') { parts.push(['Findings, every category', `${root}.findings`]); const A = AX(); if (A) for (const c of A.layout) parts.push([`Findings: ${c.n}`, `${root}.findings.${c.id}`]); }
        for (const m of memberFields(root)) parts.push([pnTitle(m), m.a]);
        const ps = hit(name) ? parts : parts.filter(([n]) => hit(n));
        if (!hit(name) && !ps.length) continue;
        rows.push(`<div class="tlsec">${esc(name)}</div>` + row(`${name}, as a whole`, root) + ps.map(([n, k]) => row(n, k, true)).join(''));
      }
      if (!rows.length) continue;
      const nl = tplLocks().filter(k => k.split('.')[0] === page).length;
      html += `<details class="tlp" data-tlp="${page}" ${q || openTl.has(page) ? 'open' : ''}><summary>${esc(label)}${nl ? ` <span class="pill warn">${nl} locked</span>` : ''}</summary>${rows.join('')}</details>`;
    }
    return html || '<div class="muted">No field matches.</div>';
  }
  function managementUi() {
    const locked = (title) => `<div class="msec off"><div class="mh">🔒 ${esc(title)}</div><div class="muted">Ask Admin for Approval for this Feature</div></div>`;
    const parts = [];
    parts.push(`<div class="lock">${isAdmin() ? 'Management is yours. Name managers below and tick what each may do; untick or remove to take it back.' : myManager() ? `Management: what ${esc(ADMIN.name)} granted you. Anything locked here is theirs to grant.` : `Management is for the agency's owner, ${esc(ADMIN.name)}, and the managers they name.`}</div>`);
    if (isAdmin()) {
      const m = managers();
      const crew = ((facilityTypes && facilityTypes.crew) || []).filter(c => c.name && c.id !== userId && !m[c.id]).sort((a, b) => a.name.localeCompare(b.name));
      parts.push(`<div class="msec"><div class="mh">Managers</div>` +
        (Object.keys(m).length ? Object.entries(m).map(([id, x]) => `<details class="mgr fold sub" data-mgr="${esc(id)}" data-fold="m:mgr:${esc(id)}" ${openFold.has('m:mgr:' + id) ? 'open' : ''}><summary>${esc(x.name || id)}<span class="cnt">${PERMS.filter(([pm]) => x.perms && x.perms[pm]).length} of ${PERMS.length} allowed</span></summary><div class="foldb"><div class="mn"><b>${esc(x.name || id)}</b><button class="a sec" data-act="mgr-remove" title="Take every permission away and remove them from Management">Remove</button></div>${PERMS.map(([pm, l, why]) => `<label class="s"><input type="checkbox" data-perm="${pm}" ${x.perms && x.perms[pm] ? 'checked' : ''}> ${esc(l)} <span class="muted">· ${esc(why)}</span></label>`).join('')}</div></details>`).join('') : '<div class="muted">No managers yet. Everything here is yours alone until you name one.</div>') +
        (crew.length ? `<div class="mgradd"><select id="mgr-add"><option value="">Choose a person…</option>${crew.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select><button class="a" data-act="mgr-add">Add as manager</button></div>` : facilityTypes ? '' : '<div class="muted">Open a run once so ESO\'s crew list is loaded; then people can be added here.</div>') + `</div>`);
    } else parts.push(locked('Managers'));
    if (isAdmin()) {
      const F = (settings.features && typeof settings.features === 'object') ? settings.features : {};
      // The tick is what is so now, never what a press would do (as on the website's access list): of the two buttons the one
      // with the tick is how it stands for everyone, and a ticked person has it. A tag says when a person is an exception.
      const seg = (attr, on, offLabel, onLabel, extra) => `<div style="display:flex;gap:8px;flex-wrap:wrap;margin:6px 0"><button class="a ${on ? 'sec' : ''}" ${attr}="off" data-now="${on ? '' : '1'}">${on ? '' : '✓ '}${offLabel}</button><button class="a ${on ? '' : 'sec'}" ${attr}="on" data-now="${on ? '1' : ''}" ${extra || ''}>${on ? '✓ ' : ''}${onLabel}</button></div>`;
      const tagCss = (bg, fg) => `style="font-size:11px;font-weight:700;border-radius:999px;padding:2px 8px;margin-left:6px;background:${bg};color:${fg}"`;
      parts.push(`<div class="msec"><div class="mh">New features</div><div class="muted">Each feature is off for everyone or on for everyone: the button with the tick is how it stands. Under it is everyone by name, and a ticked name has it. Off for everyone: tick the people who should have it anyway. On for everyone: untick the people who should not. You are in the list like anyone else: off for everyone is off for you too, until you tick your own name.</div>` +
        FEATURES.map(([k, name, what]) => { const on = F[k] === true, P = (F.people || {})[k] || {};
          const crew = ((facilityTypes && facilityTypes.crew) || []).filter(c => c.name && c.id).map(c => ({ id: c.id, name: c.name }));
          if (userId && !crew.some(c => c.id === userId)) crew.push({ id: userId, name: user || 'You' });
          for (const [pid, x] of Object.entries(P)) if (!crew.some(c => c.id === pid)) crew.push({ id: pid, name: x.name || pid }); // named once, no longer on ESO's list
          const named = (id) => P[id] && typeof P[id].on === 'boolean', base = (id) => featureBase(F, k, id), has = (id) => named(id) ? P[id].on : base(id), odd = (id) => named(id) && P[id].on !== base(id);
          crew.sort((x, y) => ((y.id === userId) - (x.id === userId)) || x.name.localeCompare(y.name)); // you first, then by name: a name stays where it is when it is ticked
          const exOn = crew.filter(c => odd(c.id) && has(c.id)), exOff = crew.filter(c => odd(c.id) && !has(c.id)), nHas = crew.filter(c => has(c.id)).length, names = (l) => l.slice(0, 8).map(c => c.name).join('; ') + (l.length > 8 ? `; and ${l.length - 8} more` : '');
          const tag = (id) => odd(id) ? (has(id) ? `<span data-feattag="on" ${tagCss('#dcfce7', '#166534')}>on by name</span>` : `<span data-feattag="off" ${tagCss('#fee2e2', '#991b1b')}>off by name</span>`) : !on && previewer(id) && has(id) ? `<span data-feattag="mgr" ${tagCss('#dbeafe', '#1e40af')}>manager: Try new features</span>` : '';
          return `<div data-fk="${k}" style="border-top:1px solid #e2e8f0;padding:10px 0 4px"><div><b>${esc(name)}</b> <span class="muted">· ${esc(what)}</span></div>
            ${seg('data-featall', on, 'Off for everyone', 'On for everyone')}
            <div class="muted" data-featsum>${on ? `Everyone has it${exOff.length ? `, except ${exOff.length} taken off by name: ${esc(names(exOff))}` : ''}.` : `No one has it${exOn.length ? `, except ${exOn.length} added by name: ${esc(names(exOn))}` : ''}.`}</div>
            <details class="fold sub" data-fold="m:feat:${k}" ${openFold.has('m:feat:' + k) ? 'open' : ''}><summary>People<span class="cnt">${nHas} of ${crew.length} have it</span></summary><div class="foldb">${crew.map(c => `<label class="s" data-featperson="${esc(c.id)}"><input type="checkbox" data-featp="${esc(c.id)}" ${has(c.id) ? 'checked' : ''}> ${esc(c.name)}${c.id === userId ? ' <b>(you)</b>' : ''}${tag(c.id)}</label>`).join('') || '<div class="muted">Open a run once so ESO\'s list of people is loaded.</div>'}</div></details></div>`; }).join('') + '</div>');
      { const on = autoOn();
        parts.push(`<div class="msec" data-autosec><div class="mh">Quick PCR: sending to ESO</div><div class="muted">By itself: what is entered on the Quick PCR goes onto the run in ESO a few seconds later, in the background, and the paperwork goes when its page is left. Only with Send to ESO: nothing goes until Send to ESO is pressed. The button with the tick is how it stands now, for everyone.</div>
          ${seg('data-autoset', on, 'Only with Send to ESO', 'By itself')}</div>`); }
      { const on = settings.listSearch !== false;
        parts.push(`<div class="msec" data-listsec><div class="mh">Search bar on ESO's records list</div><div class="muted">On: ESO Save's own bar is at the top of ESO's records list (a search by incident number, provider, patient last name or date of birth; a date range; Draft, Locked, Deleted), and the list is asked for that way. Off: the bar is gone and ESO's list is as ESO asks for it. The button with the tick is how it stands now, for everyone.</div>
          ${seg('data-listset', on, 'Off', 'On')}</div>`); }
      { const o = settings.org && typeof settings.org === 'object' ? settings.org : {}, on = o.on === true && !!o.id, tail = (x) => (x ? '…' + String(x).slice(-6) : 'not seen yet'), differs = !!(o.id && orgSeen && String(o.id).toLowerCase() !== orgSeen);
        parts.push(`<div class="msec" data-orgsec><div class="mh">Only for this organization</div><div class="muted">Required, ESO Save works only where ESO is signed in to your organization: anyone else gets "ESO Save cannot be used with your organization" and nothing more. The button with the tick is how it stands now. Your organization is told apart by an id ESO itself uses for it; choosing Required saves the id this device sees. You are never shut out, so if people of your own are being shut out, choose Not required.</div>
          ${seg('data-orgset', on, 'Not required', 'Required', !on && !orgSeen ? 'disabled title="Open a run once so ESO\'s id for the organization is seen"' : '')}
          <div class="muted" data-orgstate>${on ? 'Now: required. Only your organization can use ESO Save.' : 'Now: not required. Any organization can use ESO Save.'} This device sees ${esc(tail(orgSeen))}${o.id ? ` · saved as yours: ${esc(tail(o.id))}` : ''}.</div>
          ${on && differs ? '<div data-orgdiffers style="color:#b91c1c;font-weight:700;margin-top:4px">This device sees a different id than the one saved. If this is your own organization, the id is not the same on every device: choose Not required.</div>' : ''}</div>`); }
      // which checks a Physician Certification is put through: the agency's own list, changed here for every tablet at once
      parts.push(`<div class="msec" data-pcschecks><div class="mh">PCS checks (HFS 2270)</div><div class="muted">What a Physician Certification is checked for when it is attached. Ticked, the crew is told to have it changed ("Per HFS 2270 rules, …") and the billers see it; unticked, it is not looked at. A change here reaches every tablet. The three marked as the AI's judgment are its opinion of the wording, not a reading of the form.</div>` +
        PCS_GROUPS.map(([g, title]) => { const cs = PCS_CHECKS.filter(c => c[1] === g); return fold('m:pcs:' + g, `${esc(title)}<span class="cnt">${cs.filter(c => pcsOn(c[0])).length} of ${cs.length} checked</span>`, cs.map(c => `<label class="s"><input type="checkbox" data-pcscheck="${c[0]}" ${pcsOn(c[0]) ? 'checked' : ''}> ${esc(c[3])}</label>`).join(''), true); }).join('') + '</div>');
    } else parts.push(locked('New features'));
    if (can('lockSettings')) {
      parts.push(`<div class="msec"><div class="mh">Settings locks</div><div class="muted">A locked setting is the agency's: its value goes to every tablet and nobody else can change it. An open one is each person's own. Locking takes the value this tablet has now; set it in Settings first.</div>` +
        (() => { const row = (d) => `<div class="slk"><span>${esc(d.short)}</span><button class="a ${isLocked(d.k) ? '' : 'sec'}" data-slock="${d.k}">${isLocked(d.k) ? '🔒 Locked' : '🔓 Open'}</button></div>`;
          const placed = new Set(['optOut']), defs = (ks) => ks.map(k => SETTING_DEFS.find(d => d.k === k)).filter(Boolean);
          const subs = SETTING_FOLDERS.map(([key, title, items]) => { const ds = defs(foldKeys(items)); ds.forEach(d => placed.add(d.k)); return fold('m:sl:' + key, `${esc(title)}<span class="cnt">${ds.filter(d => isLocked(d.k)).length} of ${ds.length} locked</span>`, ds.map(row).join(''), true); }).join('');
          const rest = SETTING_DEFS.filter(d => !placed.has(d.k));
          return defs(['optOut']).map(row).join('') + subs + (rest.length ? fold('m:sl:other', `Other<span class="cnt">${rest.filter(d => isLocked(d.k)).length} of ${rest.length} locked</span>`, rest.map(row).join(''), true) : ''); })() + '</div>');
    } else parts.push(locked('Settings locks'));
    if (can('lockTemplates')) {
      const L = tplLocks();
      parts.push(`<div class="msec"><div class="mh">Template locks${L.length ? ` (${L.length})` : ''}</div><div class="muted">Every field a template can carry, by tab. A locked field, item or part cannot be set by any template: the crew enters it on the run. Locking an item as a whole (vitals, say) or a group (blood pressure) locks everything under it.</div>` +
        `<input type="text" class="facq" data-tlq placeholder="Find a field…" value="${esc(tlq)}"><div class="tlbody">${templateLocksBody()}</div></div>`);
    } else parts.push(locked('Template locks'));
    if (can('approveTemplates')) {
      const P = mgmt.pending;
      parts.push(`<div class="msec"><div class="mh">Templates waiting for approval${P && P.length ? ` (${P.length})` : ''}</div><div class="muted">A template someone shares is seen by the people it is shared with only once it is approved here; its owner can use it meanwhile, and a private template needs no approval. Yours are approved as you save them. A change to a shared template puts it back here.</div>` +
        (P === null ? '<div class="muted">Looking…</div>' : P.length ? P.map(t => `<div class="tpl" data-tid="${esc(t.id)}"><div><b>${esc(t.name)}</b>${tplDesc(t) ? `<div>${esc(tplDesc(t))}</div>` : ''}<div class="muted">by ${esc(t.owner_name || '')} · ${t.share === 'everyone' ? 'shared to everyone' : t.share === 'some' ? 'shared with certain people' : 'private'} · ${esc(tplHeld(t))} · ${esc(fmtWhen(t.updated_at))}</div></div><div class="actions"><button class="a" data-act="tpl-approve">Approve</button>${can('deleteTemplates') ? '<button class="a danger" data-act="tpl-del">Delete</button>' : ''}</div></div>`).join('') : '<div class="muted">Nothing is waiting.</div>') + '</div>');
    } else parts.push(locked('Approve templates'));
    if (can('deleteTemplates')) {
      const A = mgmt.all;
      parts.push(`<div class="msec"><div class="mh">Every template in the agency</div>` +
        (A === null ? '<div class="muted">Looking…</div>' : A.length ? (() => { const row = (t) => `<div class="tpl" data-tid="${esc(t.id)}"><div><b>${esc(t.name)}</b><div class="muted">by ${esc(t.owner_name || '')} · ${t.share === 'everyone' ? 'shared to everyone' : t.share === 'some' ? 'shared with certain people' : 'private'}${t.share !== 'private' && !t.approved ? ' · waiting for approval' : ''}</div></div><div class="actions"><button class="a danger" data-act="tpl-del">Delete</button></div></div>`;
          if (A.length <= 6) return A.map(row).join(''); // a long list is kept by who made each
          const by = new Map(); for (const t of A) { const k = t.owner_name || 'No name'; if (!by.has(k)) by.set(k, []); by.get(k).push(t); }
          return [...by.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([who, ts]) => fold('m:tpl:' + who, `${esc(who)}<span class="cnt">${ts.length} template${ts.length === 1 ? '' : 's'}</span>`, ts.map(row).join(''), true)).join(''); })() : '<div class="muted">No templates yet.</div>') + '</div>');
    } else parts.push(locked('Delete templates'));
    if (mgmt.note) parts.push(`<div class="muted">${esc(mgmt.note)}</div>`);
    // each part of Management is a folder, named for its title
    const mfold = (p) => { const m = /^<div class="msec"><div class="mh">([\s\S]*?)<\/div>/.exec(p); if (!m) return p;
      const key = 'm:' + m[1].replace(/<[^>]*>|\(.*?\)|[^A-Za-z]/g, '').toLowerCase();
      return `<details class="msec fold" data-fold="${key}" ${openFold.has(key) ? 'open' : ''}><summary class="mh">${m[1]}</summary><div class="foldb">${p.slice(m[0].length).replace(/<\/div>$/, '')}</div></details>`; };
    return `<div class="run mgmt">${parts.map(mfold).join('')}</div>`;
  }
  async function saveAgency(keys) {
    await sset({ settings }); toPage('settings', settings);
    await pushAgency(keys);
    layoutQuick(); renderTimes(); if (panelOpen) renderPanel();
  }
  async function onManagement(e) {
    const el = e.currentTarget;
    const act = el.dataset.act;
    const tid = el.closest('[data-tid]') && el.closest('[data-tid]').dataset.tid;
    if (act === 'bill-find') { billFind(); return; }
    if (act === 'bill-mark') { billMark(); return; }
    if (act === 'bill-own' || act === 'bill-eso') { bill.own = act === 'bill-own'; bill.rows = null; bill.said = ''; bill.error = ''; renderPanel(); return; }
    try {
      if (act === 'mgr-add') {
        if (!isAdmin()) return;
        const sel = panel.querySelector('#mgr-add'); const id = sel && sel.value; if (!id) return;
        const c = ((facilityTypes && facilityTypes.crew) || []).find(x => x.id === id); if (!c) return;
        settings.managers = { ...managers(), [id]: { name: c.name, perms: {} } };
        await saveAgency(['managers']);
      } else if (act === 'mgr-remove') {
        if (!isAdmin()) return;
        const id = el.closest('[data-mgr]').dataset.mgr; const m = { ...managers() }; delete m[id]; settings.managers = m;
        await saveAgency(['managers']);
      } else if (el.dataset.perm) {
        if (!isAdmin()) return;
        const id = el.closest('[data-mgr]').dataset.mgr; const m = { ...managers() }; const x = { ...(m[id] || { name: id }) }; x.perms = { ...(x.perms || {}), [el.dataset.perm]: !!el.checked }; m[id] = x; settings.managers = m;
        await saveAgency(['managers']);
      } else if (el.dataset.pcscheck) {
        if (!isAdmin()) return;
        settings.pcsChecks = { ...(settings.pcsChecks && typeof settings.pcsChecks === 'object' ? settings.pcsChecks : {}), [el.dataset.pcscheck]: !!el.checked };
        await saveAgency(['pcsChecks']);
      } else if (el.dataset.listset) {
        if (!isAdmin()) return;
        const want = el.dataset.listset === 'on'; if (want === (settings.listSearch !== false)) return;
        settings.listSearch = want;
        await saveAgency(['listSearch']);
      } else if (el.dataset.autoset) {
        if (!isAdmin()) return;
        const want = el.dataset.autoset === 'on'; if (want === autoOn()) return;
        settings.quickAuto = want;
        await saveAgency(['quickAuto']);
      } else if (el.dataset.orgset) {
        if (!isAdmin()) return;
        const o = settings.org && typeof settings.org === 'object' ? settings.org : {}, on = o.on === true && !!o.id, want = el.dataset.orgset === 'on';
        if (want === on || (want && !orgSeen)) return;
        settings.org = want ? { on: true, id: orgSeen, at: Date.now() } : { ...o, on: false }; // required: the id this device sees is the organization's
        await saveAgency(['org']); orgSync();
      } else if (el.dataset.featall) {
        if (!isAdmin()) return;
        const k = el.closest('[data-fk]').dataset.fk, cur = (settings.features && typeof settings.features === 'object') ? settings.features : {}, want = el.dataset.featall === 'on';
        if ((cur[k] === true) === want) return;
        settings.features = { ...cur, [k]: want };
        await saveAgency(['features']);
      } else if (el.dataset.featp) {
        if (!isAdmin()) return;
        // a name ticked or unticked: where that is how it stands for everyone anyway the name comes off the list, otherwise it is the exception
        const k = el.closest('[data-fk]').dataset.fk, id = el.dataset.featp, cur = (settings.features && typeof settings.features === 'object') ? settings.features : {}, want = !!el.checked;
        const ppl = { ...((cur.people || {})[k] || {}) }, c = ((facilityTypes && facilityTypes.crew) || []).find(x => x.id === id);
        if (want === featureBase(cur, k, id)) delete ppl[id]; else ppl[id] = { on: want, name: c ? c.name : (ppl[id] && ppl[id].name) || (id === userId && user ? user : id) };
        settings.features = { ...cur, people: { ...(cur.people || {}), [k]: ppl } };
        await saveAgency(['features']);
      } else if (el.dataset.slock) {
        if (!can('lockSettings')) return;
        const k = el.dataset.slock; const L = locksIn(settings); const on = !L.includes(k);
        settings.locks = on ? L.concat([k]) : L.filter(x => x !== k);
        await saveAgency(['locks', k]);
        if (!on) { await reopenSetting(k); await sset({ settings }); toPage('settings', settings); layoutQuick(); if (panelOpen) renderPanel(); }
      } else if (el.dataset.tlock) {
        await toggleLock(el.dataset.tlock);
      } else if (act === 'tpl-approve' && tid) {
        if (!can('approveTemplates')) return;
        await tplReq(`${TPL_URL}?id=eq.${encodeURIComponent(tid)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ approved: true, approved_by: user, approved_at: new Date().toISOString() }) });
        await mgmtLoad(); if (tplWin) tplLoad().then(() => renderTemplates()).catch(() => {});
      } else if (act === 'tpl-del' && tid) {
        if (!can('deleteTemplates')) return;
        const t = (mgmt.all || []).concat(mgmt.pending || []).find(x => x.id === tid);
        if (!confirm(`Delete the template "${t ? t.name : ''}"${t && t.owner_id !== userId ? ` made by ${t.owner_name}` : ''}? People it was shared with lose it too.`)) return;
        await tplDelete(tid); await mgmtLoad(); if (tplWin) tplLoad().then(() => renderTemplates()).catch(() => {});
      }
    } catch (err) { alert('ESO Save: that did not reach the table (no signal, or the table is away). ' + err.message); if (panelOpen) renderPanel(); }
  }
  // Settings, in the order the panel shows them: key, the input's id, kind, the long label (HTML)
  // and the short name Management lists. The first seven are the agency's by default.
  // The folders Settings is kept in, and their sub folders: [key, title, [setting keys, or [key, title, [setting keys]]]]. A
  // setting named in none of them is shown under "Other", so one added later is never lost from the page.
  const SETTING_FOLDERS = [
    ['general', 'ESO Save on this tablet', ['purgeHoursAfterLock', 'warmTabs', 'showTimes', 'valHighlight']],
    ['lock', 'Locking, faxing and sending', ['askBeforeLock', 'sendPrompt', 'unsentList']],
    ['cad', 'CAD import and new runs', ['cadGate', 'newRecordOff']],
    ['quick', 'Quick buttons', [
      ['incident', 'Incident tab', ['quickDelays', 'quickFacilities', 'quickIncident', 'quickDisposition', 'autoResponse', 'autoMileage']],
      ['patient', 'Patient tab', ['quickHistory', 'quickMeds', 'quickAllergies', 'quickPatient']],
      ['narrative', 'Narrative tab', ['quickAcuity', 'quickTransport', 'quickMechanism', 'quickNarrative']],
      ['flow', 'Flowchart and Assessments', ['quickTreatments', 'quickAssess']],
      ['refusal', 'Refusal form', ['quickRefusal']],
      ['signatures', 'Signatures tab', ['wasteForm']]]],
    ['vitals', 'Vitals copy', ['quickVitals', 'vitalCopySkip']],
    ['fac', 'Facility chips', [['sending', 'Sending facilities (Scene)', ['facilitySending']], ['dest', 'Destination facilities', ['facilityDestination']]]],
  ];
  const foldKeys = (items) => items.flatMap(x => Array.isArray(x) ? x[2] : [x]);
  // what is unfolded on Settings and Management, kept on this device so the page opens the way it was left
  let openFold = new Set();
  const fold = (key, titleHtml, body, sub) => `<details class="fold${sub ? ' sub' : ''}" data-fold="${esc(key)}" ${openFold.has(key) ? 'open' : ''}><summary>${titleHtml}</summary><div class="foldb">${body}</div></details>`;
  const SETTING_DEFS = [
    { k: 'optOut', id: 'optout', type: 'bool', offByDefault: true, label: '<b>Don\'t use ESO Save.</b> Everything it does is off for me while this is ticked: the card stays folded, no quick buttons, templates, copies, call times, validation outlines, fax prompt or offline holding, and my saves go straight to ESO. Untick it to have it all back.', short: 'Don\'t use ESO Save' },
    { k: 'purgeHoursAfterLock', id: 'purge', type: 'number', before: 'Clear a run from this device', after: 'hours after it is locked (0 = as soon as the lock is seen)', short: 'Hours a locked run stays on the device' },
    { k: 'warmTabs', id: 'warm', type: 'bool', label: 'Open every tab once, quietly, when a run opens (so tabs you have not touched still work with no signal)', short: 'Open every tab once when a run opens' },
    { k: 'showTimes', id: 'times', type: 'bool', label: "Show the call times (dispatched, en route, on scene, at patient, depart, at destination, transfer) in the empty part of ESO's top bar", short: "Call times in ESO's top bar" },
    { k: 'sendPrompt', id: 'sendprompt', type: 'bool', label: 'When a run is locked, offer to fax or email it to the destination if it has not been sent yet', short: 'Offer to fax or email at lock' },
    { k: 'unsentList', id: 'unsentlist', type: 'bool', label: 'Keep a list of locked runs from the last 15 days that have a fax or email destination but were never sent', short: 'The Not sent list' },
    { k: 'askBeforeLock', id: 'asklock', type: 'bool', label: 'Before a lock, ask whether the proper paperwork is attached (or not required); No leaves the run open', short: 'Paperwork question before a lock' },
    { k: 'cadGate', id: 'cadgate', type: 'bool', label: "CAD import: only a run the call log shows you on may be imported. Unit Capability and Unit's Level of Care follow the crew's ESO certifications (a paramedic on the crew makes it ALS; a unit named NT… is non-transport)", short: 'CAD import only for your own runs' },
    { k: 'newRecordOff', id: 'newrec', type: 'bool', label: "ESO's New Record button is greyed out and does nothing, for everyone: a run starts from a CAD import, so no run is ever made without its dispatch number. A manager given New Record under Management keeps the button", short: 'New Record button greyed out' },
    { k: 'quickDelays', id: 'qdelays', type: 'bool', label: 'Delays: one "All: None/No Delay" button above the delay fields (Incident tab) that presses ESO\'s own None button on every delay still empty', short: 'Delays: All None' },
    { k: 'quickHistory', id: 'qhistory', type: 'bool', label: 'History: one-tap chips for common conditions under Add History (Patient tab)', short: 'History chips' },
    { k: 'quickMeds', id: 'qmeds', type: 'bool', label: 'Medications: chips for common home meds under Add Medications (Patient tab)', short: 'Medication chips' },
    { k: 'quickAllergies', id: 'qallergies', type: 'bool', label: 'Allergies: chips for common allergies under Add Allergies (Patient tab)', short: 'Allergy chips' },
    { k: 'quickAcuity', id: 'qacuity', type: 'bool', label: 'Acuity: red, yellow and green buttons next to Initial and Final Patient Acuity (Narrative tab)', short: 'Acuity buttons' },
    { k: 'quickTransport', id: 'qtransport', type: 'bool', label: 'Transport: chips for how the patient was moved and positioned (Narrative tab)', short: 'Transport chips' },
    { k: 'quickFacilities', id: 'qfacilities', type: 'bool', label: 'Scene and Destination: chips for saved facilities above the two locations, and Nursing Home / Other under their types (Incident tab). Off, the scene and the destination are what the CAD import brought, or typed by hand', short: 'Scene and Destination chips' },
    { k: 'quickIncident', id: 'qincident', type: 'bool', label: 'Incident: Run Type, Mutual Aid, EMD Complaint and Requested By rows under their labels (only what ESO\'s own quick-picks lack), and the crew role chips', short: 'Incident rows and crew roles' },
    { k: 'quickMechanism', id: 'qmechanism', type: 'bool', label: 'Mechanism of injury: Blunt, Burn, Penetrating, Other chips (Narrative tab)', short: 'Mechanism chips' },
    { k: 'quickDisposition', id: 'qdisposition', type: 'bool', label: 'Disposition: Transported ALS/BLS, Intercept, Refusal, Canceled (Prior/Scene) buttons under Unit Disposition; Transport Mode and Reason for Refusal outlined in red until answered (Incident tab)', short: 'Disposition buttons' },
    { k: 'autoResponse', id: 'qautoresp', type: 'bool', label: 'Auto-fill: choosing Emergent or Non-Emergent (response or transport mode) fills the lights/sirens, intersection, scheduled, speed and method fields that are still empty, and sets EMD Performed to No', short: 'Auto-fill on Emergent / Non-Emergent' },
    { k: 'quickTreatments', id: 'qtreat', type: 'bool', label: 'Flowchart: a copy button beside each saved treatment enters it again as a new one with the current time, every other value the same (Flowchart tab)', short: 'Treatment copy' },
    { k: 'quickAssess', id: 'qassess', type: 'bool', label: 'Assessment: Copy (enters an assessment again as a new one with the current time, every finding and comment the same); "Normal" (presses No Abnormalities on every category in ESO\'s Quick Ax) and "A&amp;Ox4" on each assessment (Assessments tab)', short: 'Assessment Copy, Normal, A&Ox4' },
    { k: 'quickNarrative', id: 'qnarrative', type: 'bool', label: 'Narrative: rows for Primary and Secondary Impression, Provided Care Level, Chief Complaint System, Anatomic Location, the complaint duration units, Barriers to Care and Alcohol/Drugs, and a Same as LKWT button under Onset Time (Narrative tab)', short: 'Narrative rows and Same as LKWT' },
    { k: 'quickPatient', id: 'qpatient', type: 'bool', label: 'Patient: Race row (every race, shortened) (Patient tab)', short: 'Race row' },
    { k: 'quickRefusal', id: 'qrefusal', type: 'bool', label: 'Refusal form: chips for Legal, Decision-Making, Medical, Check All notifications and the four Patient Refusals inside ESO\'s Patient Refusal Form (Signatures tab)', short: 'Refusal form chips' },
    { k: 'autoMileage', id: 'qmileage', type: 'bool', label: 'Loaded mileage: press ESO\'s Calculate Mileage once the scene and destination both have an address (Incident tab)', short: 'Loaded mileage' },
    { k: 'valHighlight', id: 'valhl', type: 'bool', label: 'Show what the validation summary wants: every field on the open tab that ESO\'s validation summary names is outlined, red for an error and amber for a warning, with the reason when you hover or hold on it. It is checked again after each tab load and each save, so a field clears the moment it is filled and comes back if it is emptied. Turn it off if the outlines get in your way.', short: 'Validation outlines' },

    { k: 'wasteForm', id: 'qwaste', type: 'bool', label: 'Controlled Substances: a Send to Ruralmed button beside OK in ESO\'s Controlled Substances form (Signatures tab) makes the Ruralmed website\'s waste form from it, so no second form is filled', short: 'Send to Ruralmed (waste form)' },
    { k: 'quickVitals', id: 'qvitals', type: 'bool', label: 'Vitals: a copy button beside each saved vital enters it again as a new one with the current time (Vitals tab)', short: 'Vitals copy button' },
    { k: 'vitalCopySkip', id: 'vcopy', type: 'vitals', short: 'What the vitals copy carries over' },
    { k: 'facilitySending', id: 'facs', type: 'facility', title: 'Sending facility chips (Scene)', short: 'Sending facility chips' },
    { k: 'facilityDestination', id: 'facd', type: 'facility', title: 'Destination facility chips', short: 'Destination facility chips' },
  ];
  const openLogs = new Set();
  let panelView = 'runs'; // the card shows one thing at a time: runs, the faxes not sent, settings, or management
  let tlq = ''; // the search in Management's template locks
  const openTl = new Set(); // the pages unfolded there
  const facSearch = {};
  function facilityPicker(key, title) {
    const ro = isLocked(key) && !can('lockSettings');
    const chosen = settings[key] || [];
    const q = (facSearch[key] || '').trim().toLowerCase();
    const cat = facilities ? facilities.items : [];
    const matches = q ? cat.filter(f => f.name.toLowerCase().includes(q) && !chosen.some(c => c.id === f.id)).slice(0, 8) : [];
    return `<div class="s fac${ro ? ' locked' : ''}" data-key="${key}"><b>${isLocked(key) ? '🔒 ' : ''}${esc(title)}</b>` +
      `<div class="chosen">${chosen.map(c => { const t = facilityTypeName(FACILITY_GROUPS[key === 'facilitySending' ? 'sending' : 'destination'], c); return `<span class="pill gray">${esc(c.label && c.label !== c.name ? `${c.label} (${c.name})` : c.name)}${t ? ` <span class="muted">· ${esc(t)}</span>` : ' <span class="muted">· type unknown</span>'}${ro ? '' : ` <a data-act="fac-remove" data-id="${esc(c.id)}" title="Remove">×</a>`}</span>`; }).join('') || '<span class="muted">none yet</span>'}</div>` +
      (ro ? '<span class="muted">Set by the agency.</span>' : facilities ? `<input type="text" class="facq" placeholder="Type part of a facility name…" value="${esc(facSearch[key] || '')}">` +
        `<div class="facm">${matches.map(f => { const t = typeNameFor(key === 'facilitySending' ? 'locationTypes' : 'destinationTypes', f.typeId); return `<a data-act="fac-add" data-id="${esc(f.id)}">${esc(f.name)}${f.city || t ? ` <span class="muted">${esc([f.city, t].filter(Boolean).join(' · '))}</span>` : ''}</a>`; }).join('')}${q && !matches.length ? '<span class="muted">no saved facility matches</span>' : ''}</div>`
        : '<span class="muted">Open a run first so ESO\'s facility list is loaded.</span>') + '</div>';
  }
  // a setting changed on the panel: saved at once, to the login's row or, if the agency locked it,
  // the agency row; the panel is not redrawn, so the place on it is kept
  async function onSettingChange(e) {
    const el = e.currentTarget;
    const d = el.dataset.vc ? SETTING_DEFS.find(x => x.type === 'vitals') : SETTING_DEFS.find(x => x.id === el.id);
    if (!d || (isLocked(d.k) && !can('lockSettings'))) return;
    if (d.type === 'number') { const v = Number(el.value); settings[d.k] = Number.isFinite(v) && v >= 0 ? v : 0; }
    else if (d.type === 'bool') settings[d.k] = !!el.checked;
    else if (d.type === 'vitals') settings[d.k] = Array.from(panel.querySelectorAll('[data-vc]')).filter(c => !c.checked).map(c => c.dataset.vc);
    else return;
    await sset({ settings }); toPage('settings', settings);
    if (isLocked(d.k)) pushAgency([d.k]); else pushUser();
    layoutQuick(); renderTimes(); renderBar();
    if (d.k === 'optOut') renderPanel(); // the notice at the top follows
  }
  async function onPanelAction(e) {
    const el = e.currentTarget;
    const act = el.dataset.act;
    const runEl = el.closest('.run');
    const id = runEl && runEl.dataset.id;
    if (act === 'close') togglePanel(false);
    else if (act === 'runs') { panelView = 'runs'; renderPanel(); }
    else if (act === 'unsent') { panelView = 'unsent'; renderPanel(); if (!lastStatus || !lastStatus.unsent || Date.now() - lastStatus.unsent.at > 2 * 60 * 1000) toPage('action', { name: 'scanUnsent' }); }
    else if (act === 'settings') { panelView = 'settings'; renderPanel(); }
    else if (act === 'help') { panelView = 'help'; renderPanel(); }
    else if (act === 'helpopen') { helpOpen(el.dataset.help); }
    else if (act === 'billing') { if (can('billing')) { panelView = 'billing'; renderPanel(); } }
    else if (act === 'management') { panelView = 'management'; if (can('approveTemplates') || can('deleteTemplates')) mgmtLoad(); renderPanel(); }
    else if (act === 'toggle-log') { if (openLogs.has(id)) openLogs.delete(id); else openLogs.add(id); renderPanel(); }
    else if (act === 'rescan') { toPage('action', { name: 'scanUnsent' }); }
    else if (act === 'fac-add' || act === 'fac-remove') {
      const key = el.closest('.fac').dataset.key; const fid = el.dataset.id;
      if (isLocked(key) && !can('lockSettings')) return;
      const list = (settings[key] || []).filter(c => c.id !== fid);
      if (act === 'fac-add') {
        const f = facilities && facilities.items.find(x => x.id === fid);
        if (f) {
          const std = Object.values(FAC).find(x => x.id === f.id);
          list.push({ id: f.id, name: f.name, typeId: f.typeId, type: typeNameFor('locationTypes', f.typeId), destType: typeNameFor('destinationTypes', f.typeId), ...(std ? { label: std.label } : {}) });
        }
        facSearch[key] = '';
      }
      settings[key] = list;
      await sset({ settings }); toPage('settings', settings); renderPanel(); layoutQuick();
      if (isLocked(key)) pushAgency([key]); else pushUser();
    }
    else if (act === 'send-fax' || act === 'send-email') {
      const row = el.closest('.urow'); const pcr = row && row.dataset.pcr; if (!pcr) return;
      const kind = act === 'send-fax' ? 'fax' : 'email';
      const dest = row.querySelector('.muted').textContent.split('→').pop().trim();
      if (!confirm(`${kind === 'fax' ? 'Fax' : 'Email'} ${row.querySelector('b').textContent} to ${dest}?`)) return;
      showVeilMessage(kind === 'fax' ? 'Sending fax…' : 'Sending email…', 'Asking ESO to send the chart to ' + dest + '.');
      toPage('action', { name: 'send', recordId: pcr, kind });
    }
    else if (act === 'into-current') showPagePicker(id, false);
    else if (act === 'retry') toPage('action', { name: 'retryRejected', recordId: id });
    else if (act === 'mktpl') makeTemplateFromRun(id);
    else if (act === 'quick') openQuick();
    else if (act === 'drop') { if (confirm('Drop the rejected changes? They will stay in the export but will not be pushed again.')) toPage('action', { name: 'dropRejected', recordId: id }); }
    else if (act === 'clear') {
      if (!confirm('Remove this run\'s recorded changes and signature images from this device? This cannot be undone.')) return;
      await sremove(['run:' + id, 'sigs:' + id, 'qpcr:' + id].concat(attOf(id).map(d => attKey(id, d.id))));
      if (attIndex[id]) { await attLoad(); delete attIndex[id]; await attStore(); }
      toPage('action', { name: 'forget', recordId: id });
      openLogs.delete(id);
      renderPanel();
    }
  }

  // ---------------------------------------------------------------- tab warm-up
  // ESO loads each tab's code the first time it is clicked, and serves those files with headers
  // that make the browser re-check them every time, so a tab that was never clicked cannot open
  // without signal even when its data is cached. Once a run is open, click through every tab once
  // (waiting for the medic to be idle), then return to where they were.
  const TAB_LABELS = { Incident: 'INCIDENT', Patient: 'PATIENT', Vitals: 'VITALS', FlowchartTreatments: 'FLOWCHART', Assessments: 'ASSESSMENTS',
    Narrative: 'NARRATIVE', Forms: 'FORMS', Billing: 'BILLING', Signatures: 'SIGNATURES' };
  const warmed = new Set();
  let warming = false;
  let lastInputAt = 0;
  for (const t of ['keydown', 'pointerdown', 'touchstart']) document.addEventListener(t, (e) => { if (!host || !e.composedPath().includes(host)) lastInputAt = Date.now(); }, true);

  // The tab strip: the clickable control whose whole label is exactly this word, in the row that
  // also holds the other tabs. A control like "QUICK VITALS" has an inner piece reading "VITALS",
  // so the match is made on the whole control, not on a fragment.
  const ALL_LABELS = Object.values(TAB_LABELS);
  function tabElement(label) {
    const want = label.toUpperCase();
    const text = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().toUpperCase();
    const candidates = [];
    for (const el of document.querySelectorAll('a, button, [role="tab"], li, div, span')) {
      if (host && host.contains(el)) continue;
      if (text(el) !== want) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.top > 260) continue;
      const ctl = el.closest('a, button, [role="tab"], li') || el;
      if (text(ctl) !== want) continue; // part of a longer label, e.g. QUICK VITALS
      candidates.push(ctl);
    }
    if (!candidates.length) return null;
    // prefer the one that is really the tab: a link to that tab of the run, sitting among the
    // other tabs (its siblings, or its parent's siblings, read as the other labels)
    const view = Object.keys(TAB_LABELS).find(k => TAB_LABELS[k] === want) || '';
    const score = (ctl) => {
      let n = 0;
      const href = (ctl.getAttribute && (ctl.getAttribute('href') || '')) || '';
      if (href && new RegExp('/' + view.toLowerCase() + '(/|$|\\?|#)', 'i').test(href)) n += 100;
      let node = ctl;
      for (let i = 0; node && node.parentElement && node.parentElement !== document.body && i < 4; node = node.parentElement, i++) {
        const sibs = Array.from(node.parentElement.children).filter(c => c !== node);
        const hits = sibs.filter(c => { const t = text(c); return t !== want && ALL_LABELS.includes(t); }).length;
        if (hits) { n += hits * 10 - i; break; }
      }
      return n;
    };
    const uniq = [...new Set(candidates)];
    uniq.sort((x, y) => score(y) - score(x));
    return uniq[0];
  }
  function currentTabLabel(s) {
    const v = s.lastView && s.lastView.recordId === s.currentRecordId ? s.lastView.view : 'Incident';
    return TAB_LABELS[v] || v.toUpperCase();
  }
  function maybeWarmTabs(s) {
    if (off() || settings.warmTabs === false || warming) return;
    const id = s.currentRecordId;
    if (!id || warmed.has(id) || !s.online || s.loggedOut) return;
    const run = s.runs.find(r => r.recordId === id);
    if (!run || run.locked || run.tmp) return;
    if (!s.lastView || s.lastView.recordId !== id) return; // wait until the app has shown the first tab
    warmed.add(id);
    setTimeout(() => warmTabs(id), 600);
  }
  const idle = () => Date.now() - lastInputAt > 1500;
  function waitIdle(maxWait) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      const tick = () => { if (idle() || Date.now() - t0 > maxWait) resolve(idle()); else setTimeout(tick, 500); };
      tick();
    });
  }
  function waitViewLoaded(view, id, timeout) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      const tick = () => {
        const lv = lastStatus && lastStatus.lastView;
        if (lv && lv.view === view && lv.recordId === id && lv.ts >= t0 - 50) return resolve(true);
        if (Date.now() - t0 > timeout) return resolve(false);
        setTimeout(tick, 100);
      };
      tick();
    });
  }
  let veil = null, skipRequested = false;
  function showVeil(total) {
    if (!shadow) return;
    veil = document.createElement('div');
    veil.className = 'veil';
    veil.innerHTML = `<div class="box"><div class="spin"></div><h2>Getting this run ready for no signal</h2>
      <div class="prog">Opening tabs…</div><div class="track"><div class="fill"></div></div>
      <div class="why">ESO Save opens every tab once so each one still works if signal drops mid-call. Takes a few seconds. Please don't tap yet.</div>
      <button class="a sec" data-act="skip">Skip, I need the screen now</button></div>`;
    veil.addEventListener('click', (e) => { e.stopPropagation(); if (e.target.dataset && e.target.dataset.act === 'skip') skipRequested = true; });
    veil.addEventListener('pointerdown', (e) => e.stopPropagation());
    shadow.appendChild(veil);
    veil._total = total;
  }
  function veilProgress(n, label) {
    if (!veil) return;
    veil.querySelector('.prog').textContent = `Opening ${label} (${n} of ${veil._total})`;
    veil.querySelector('.fill').style.width = Math.round((n / veil._total) * 100) + '%';
  }
  function hideVeil() { if (veil) { veil.remove(); veil = null; } }

  async function warmTabs(id) {
    if (warming) return;
    warming = true;
    skipRequested = false;
    try {
      if (!lastStatus || lastStatus.currentRecordId !== id || !lastStatus.online) { warmed.delete(id); return; }
      const startLabel = currentTabLabel(lastStatus);
      const views = Object.keys(TAB_LABELS).filter(v => TAB_LABELS[v] !== startLabel);
      showVeil(views.length);
      let opened = 0, missing = [];
      for (const view of views) {
        const label = TAB_LABELS[view];
        if (skipRequested || !lastStatus.online || lastStatus.currentRecordId !== id) break;
        const el = tabElement(label);
        if (!el) { missing.push(label); continue; }
        veilProgress(opened + 1, label);
        el.click();
        // The tab's code is requested on the click and keeps loading even after we move on; the
        // wait is only to let the app settle. Move on when its data arrives, or after a moment.
        await waitViewLoaded(view, id, 400);
        opened++;
      }
      const back = tabElement(startLabel);
      if (back) { back.click(); await waitViewLoaded(Object.keys(TAB_LABELS).find(v => TAB_LABELS[v] === startLabel) || 'Incident', id, 1500); }
      if (opened) toPage('action', { name: 'note', recordId: id, msg: `Opened ${opened} tab${opened === 1 ? '' : 's'} once so they work with no signal.${missing.length ? ' Could not find: ' + missing.join(', ') + '.' : ''}${skipRequested ? ' (skipped early)' : ''}`, level: 'info' });
      // stopped early because signal dropped: try again when it is back and the run is reopened
      if (!skipRequested && opened < views.length) warmed.delete(id);
    } catch (e) { warmed.delete(id); }
    finally { hideVeil(); warming = false; }
  }

  // ---------------------------------------------------------------- page picker for pushing a run
  const PAGES = [
    ['incident', 'INCIDENT'], ['patient', 'PATIENT'], ['vitals', 'VITALS'], ['flowchartTreatments', 'FLOWCHART'], ['assessments', 'ASSESSMENTS'],
    ['narrative', 'NARRATIVE'], ['forms', 'FORMS'], ['billing', 'BILLING'], ['signatures', 'SIGNATURES'],
  ];
  const SENSITIVE = { patient: 'PATIENT', signatures: 'SIGNATURES' };
  const SENSITIVE_WARNING = 'Using this page will overwrite any saved signatures and patient details in the run you are pushing into. Only use it for the SAME patient.';
  function showPagePicker(sourceId, toNew) {
    if (!shadow || !lastStatus) return;
    const run = lastStatus.runs.find(r => r.recordId === sourceId);
    if (!run) return;
    const counts = run.pages || {};
    const on = new Set(['incident', 'narrative'].filter(p => counts[p]));
    const wrap = document.createElement('div');
    wrap.className = 'veil';
    wrap.style.cursor = 'default';
    wrap.style.zIndex = '2147483647';
    if (panel) panel.style.display = 'none';
    const close = () => { wrap.remove(); if (panel && panelOpen) panel.style.display = 'block'; };
    const render = () => {
      const anySensitive = [...on].some(p => SENSITIVE[p]);
      wrap.innerHTML = `<div class="box pick"><h2>${toNew ? 'Push into a NEW run' : 'Push into the open run'}</h2>
        <div class="sub">${esc(run.incidentNumber || 'this run')} · choose which pages to copy</div>
        ${PAGES.map(([key, label]) => `<div class="row ${on.has(key) ? '' : 'off'}"><span class="name">${label}<span class="n">${counts[key] ? counts[key] + ' save' + (counts[key] === 1 ? '' : 's') : 'nothing saved'}</span></span>
          <button class="sw ${on.has(key) ? 'on' : ''}" data-page="${key}" ${counts[key] ? '' : 'disabled'} aria-label="${label}"></button></div>`).join('')}
        ${anySensitive ? `<div class="warn">${esc(SENSITIVE_WARNING)}</div>` : ''}
        <div class="btns"><button class="a sec" data-act="all">Toggle all</button><button class="a sec" data-act="cancel">Cancel</button><button class="a" data-act="go" ${on.size ? '' : 'disabled'}>Push ${on.size} page${on.size === 1 ? '' : 's'}</button></div></div>`;
    };
    wrap.addEventListener('click', (e) => {
      e.stopPropagation();
      const sw = e.target.closest('.sw');
      if (sw && !sw.disabled) { const k = sw.dataset.page; if (on.has(k)) on.delete(k); else on.add(k); render(); return; }
      const act = e.target.dataset && e.target.dataset.act;
      if (act === 'all') {
        const all = PAGES.map(([k]) => k).filter(k => counts[k]);
        if (all.every(k => on.has(k))) on.clear(); else all.forEach(k => on.add(k));
        render();
      } else if (act === 'cancel') close();
      else if (act === 'go') {
        const pages = PAGES.map(([k]) => k).filter(k => on.has(k));
        const names = PAGES.filter(([k]) => on.has(k)).map(([, l]) => l).join(', ');
        const blank = PAGES.filter(([k]) => !on.has(k) && counts[k]).map(([, l]) => l).join(', ');
        const sensitive = pages.some(p => SENSITIVE[p]);
        const msg = `${toNew ? 'Create a NEW run and copy' : 'Copy'}: ${names}.` + (blank ? `\\nNot copied: ${blank}.` : '') +
          (sensitive ? `\\n\\n⚠ ${SENSITIVE_WARNING}\\nIf this is a different patient, press Cancel and turn those pages off.` : '') + '\\n\\nContinue?';
        if (!confirm(msg)) return;
        close();
        toPage('action', { name: toNew ? 'pushIntoNew' : 'pushIntoCurrent', recordId: sourceId, pages });
      }
    });
    wrap.addEventListener('pointerdown', (e) => e.stopPropagation());
    render();
    shadow.appendChild(wrap);
  }

  // ---------------------------------------------------------------- call times in ESO's top bar
  // The times the narrative is written around, shown in the empty part of ESO's dark top bar so
  // nobody has to leave the page to look them up. Taken from what ESO sends the page and from the
  // app's own saves, so a time shows the moment it is entered.
  const TIME_FIELDS = [['dispatchedTime', 'Disp'], ['enRouteTime', 'Enr'], ['onSceneTime', 'Scene'], ['atPatientTime', 'At pt'],
    ['departSceneTime', 'Depart'], ['atDestinationTime', 'Dest'], ['transferPatientTime', 'Xfer']];
  let timesEl = null, timesKey = '';
  function topBarRect() {
    // ESO's header: a wide, dark band touching the top of the viewport
    const seen = new Set();
    for (const x of [innerWidth * 0.5, innerWidth * 0.3, innerWidth * 0.7]) {
      for (const el of document.elementsFromPoint(x, 30)) {
        if (seen.has(el) || (host && host.contains(el))) continue;
        seen.add(el);
        const r = el.getBoundingClientRect();
        if (r.top > 4 || r.height < 40 || r.height > 130 || r.width < innerWidth * 0.8) continue;
        const bg = getComputedStyle(el).backgroundColor;
        const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(bg || '');
        if (!m || (m[4] !== undefined && Number(m[4]) < 0.5)) continue;
        if ((Number(m[1]) * 0.299 + Number(m[2]) * 0.587 + Number(m[3]) * 0.114) > 110) continue; // not dark
        return { el, rect: r };
      }
    }
    return null;
  }
  // The widest empty stretch of the bar: between whatever ESO shows on the left (logo, patient
  // name) and on the right (positive ID, icons).
  function topBarGap(bar) {
    const spans = [];
    for (const el of bar.el.querySelectorAll('*')) {
      if (host && host.contains(el)) continue;
      const leaf = !el.firstElementChild || /^(IMG|SVG|CANVAS|INPUT|BUTTON|SELECT)$/.test(el.tagName) || (el.childNodes.length && Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim()));
      if (!leaf) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom <= bar.rect.top || r.top >= bar.rect.bottom) continue;
      if (getComputedStyle(el).visibility === 'hidden') continue;
      spans.push([r.left, r.right]);
    }
    spans.sort((a, b) => a[0] - b[0]);
    let best = null, cursor = bar.rect.left;
    for (const [l, r] of spans) {
      if (l - cursor > (best ? best[1] - best[0] : 0)) best = [cursor, l];
      cursor = Math.max(cursor, r);
    }
    if (bar.rect.right - cursor > (best ? best[1] - best[0] : 0)) best = [cursor, bar.rect.right];
    return best;
  }
  // Make a little room in ESO's bar: cap the widest text on the left (the patient name) and shrink
  // the label on the right ("POSITIVE IDENTIFICATION"). Undone the moment there is room again.
  const squeezed = new Map(); // element -> original inline style
  let squeezedAt = 0; // the bar's width when the neighbours were squeezed
  function squeezeNeighbours(bar, on) {
    // letting go and squeezing again on every look made the bar flicker (Safari); once squeezed,
    // the neighbours are let go only when the bar has grown since
    if (!on) { if (!squeezed.size || (bar && bar.rect.width < squeezedAt + 40)) return false; for (const [el, st] of squeezed) el.setAttribute('style', st); squeezed.clear(); squeezedAt = 0; return false; }
    if (squeezed.size) return false;
    squeezedAt = bar.rect.width;
    if (squeezed.size) return false;
    const mid = bar.rect.left + bar.rect.width / 2;
    const leaves = [];
    for (const el of bar.el.querySelectorAll('*')) {
      if (host && host.contains(el)) continue;
      if (!Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || r.bottom <= bar.rect.top || r.top >= bar.rect.bottom) continue;
      leaves.push({ el, r, text: el.textContent.trim() });
    }
    const label = leaves.find(l => /^POSITIVE\s+ID/i.test(l.text));
    if (label) { squeezed.set(label.el, label.el.getAttribute('style') || ''); label.el.style.fontSize = '8px'; label.el.style.lineHeight = '1.1'; label.el.style.maxWidth = '54px'; label.el.style.letterSpacing = '0'; }
    const left = leaves.filter(l => l.r.right < mid && l.r.width > 60 && !/^PATIENT$/i.test(l.text)).sort((a, b) => b.r.width - a.r.width)[0];
    if (left) { squeezed.set(left.el, left.el.getAttribute('style') || ''); left.el.style.maxWidth = '110px'; left.el.style.overflow = 'hidden'; left.el.style.textOverflow = 'ellipsis'; left.el.style.whiteSpace = 'nowrap'; left.el.style.display = 'inline-block'; left.el.style.verticalAlign = 'bottom'; }
    return squeezed.size > 0;
  }
  function renderTimes() {
    if (!shadow) return;
    const s = lastStatus;
    const run = s && s.currentRecordId ? s.runs.find(r => r.recordId === s.currentRecordId) : null;
    // only while the page is actually inside that run (ESO keeps the run id in the address)
    const inRun = run && (location.href.includes(run.recordId) || (run.realId && location.href.includes(run.realId)));
    const bar = !off() && settings.showTimes !== false && inRun && !run.locked ? topBarRect() : null;
    if (!bar) { if (timesEl) { timesEl.remove(); timesEl = null; timesKey = ''; } if (squeezed.size) { for (const [el, st] of squeezed) el.setAttribute('style', st); squeezed.clear(); squeezedAt = 0; } return; }
    if (!timesEl) { timesEl = document.createElement('div'); timesEl.className = 'times'; shadow.appendChild(timesEl); }
    const times = run.times || {};
    const key = TIME_FIELDS.map(([k]) => times[k] || '').join('|');
    if (key !== timesKey) {
      timesKey = key;
      timesEl.innerHTML = TIME_FIELDS.map(([k, l]) => `<div class="t${times[k] ? '' : ' empty'}"><span class="l">${l}</span><span class="v">${esc(times[k] || '--:--')}</span></div>`).join('');
    }
    // centred in the empty stretch of the bar; on a narrow screen the tiles shrink, and if they
    // still do not fit, ESO's neighbours (patient name, positive ID label) give up a little width
    let gap = topBarGap(bar);
    let room = gap ? gap[1] - gap[0] - 24 : 0;
    const NEED = { full: 7 * 54 + 6 * 4, tight: 7 * 40 + 6 * 3, micro: 7 * 33 + 6 * 2 };
    if (room < NEED.tight) { if (squeezeNeighbours(bar, true)) { gap = topBarGap(bar); room = gap ? gap[1] - gap[0] - 24 : 0; } }
    else squeezeNeighbours(bar, false);
    if (room < NEED.micro - 20) { timesEl.style.display = 'none'; return; }
    timesEl.classList.toggle('tight', room < NEED.full && room >= NEED.tight);
    timesEl.classList.toggle('micro', room < NEED.tight);
    timesEl.style.display = 'flex';
    timesEl.style.top = Math.round(bar.rect.top + 6) + 'px';
    timesEl.style.height = Math.round(bar.rect.height - 12) + 'px';
    timesEl.style.maxWidth = Math.round(room) + 'px';
    const w = Math.min(room, timesEl.scrollWidth || room);
    timesEl.style.left = Math.round(gap[0] + 12 + (room - w) / 2) + 'px';
  }
  addEventListener('resize', () => setTimeout(renderTimes, 50));
  addEventListener('hashchange', () => setTimeout(renderTimes, 50));
  addEventListener('popstate', () => setTimeout(renderTimes, 50));
  setInterval(renderTimes, 700);
  // ---- How to use (0.20.6; the owner, 2026-12-15): the last tab of the card lists guides; one opens over the page with its
  // steps and pictures (the card is too narrow for a picture). The words and pictures are help.js and help/. A guide, and a
  // step in one, shows only to a person who has the thing it is about; the owner sees them all.
  const helpHas = (need) => !need || isAdmin() || ({ quickPcr: () => featureOn('quickPcr'), ai: () => featureOn('ai'), aiPaper: () => featureOn('aiPaper'), cadTimes: () => featureOn('cadTimes'), runTemplates: () => featureOn('runTemplates'),
    waste: () => settings.wasteForm !== false, list: () => settings.listSearch !== false, mgmt: () => !!myManager(), billing: () => can('billing'), chrome: () => /Chrome\//.test(navigator.userAgent) }[need] || (() => true))();
  const helpTopics = () => (typeof ESOSAVE_HELP !== 'undefined' ? ESOSAVE_HELP : []).filter(t => helpHas(t.need)).map(t => ({ ...t, steps: t.steps.filter(s => helpHas(s.need)) })).filter(t => t.steps.length);
  let helpWin = null;
  function helpUi() {
    const ts = helpTopics();
    return `<div class="helplist" data-helplist style="padding:4px 2px"><div class="muted" style="margin:0 0 8px">Pick one. It opens with the steps and pictures.</div>${ts.map(t => `<button type="button" data-act="helpopen" data-help="${esc(t.k)}"><b>${esc(t.title)}</b><span>${esc(t.sub || '')}</span></button>`).join('') || '<div class="muted">Nothing here yet.</div>'}</div>`;
  }
  // a guide's picture: its bytes come from the background and are drawn on a canvas, never an <img> (ESO's page decides what an
  // image may load, and in Safari the extension's own files are not let through: the pictures were blank on the iPad, 0.20.11)
  const helpPics = new Map();
  async function helpDraw(cv) {
    const file = cv.dataset.helpimg;
    try {
      let bmp = helpPics.get(file);
      if (!bmp) {
        const data = await new Promise(res => { try { api.runtime.sendMessage({ type: 'helpImg', file }, (r) => { void api.runtime.lastError; res(r && r.data); }); } catch (e) { res(null); } });
        if (!data) return;
        const bin = atob(data), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        bmp = await createImageBitmap(new Blob([u], { type: 'image/jpeg' })); helpPics.set(file, bmp);
      }
      if (!cv.isConnected) return;
      cv.width = bmp.width; cv.height = bmp.height; cv.getContext('2d').drawImage(bmp, 0, 0); cv.style.display = 'block';
    } catch (e) { /* its words stay */ }
  }
  function helpClose() { if (helpWin) { helpWin.remove(); helpWin = null; } }
  function helpOpen(k) {
    const ts = helpTopics(), i = Math.max(0, ts.findIndex(t => t.k === k)), t = ts[i]; if (!t || !shadow) return;
    if (!helpWin) { helpWin = document.createElement('div'); helpWin.className = 'helpwin'; helpWin.dataset.helpwin = '1'; shadow.appendChild(helpWin); }
    helpWin.dataset.topic = t.k;
    helpWin.innerHTML = `<div class="hh"><h1>How to use ESO Save</h1><button type="button" data-helpclose>Close</button></div>
      <div class="ht">${ts.map(x => `<button type="button" data-helpgo="${esc(x.k)}" class="${x.k === t.k ? 'on' : ''}">${esc(x.title)}</button>`).join('')}</div>
      <div class="hb"><div class="hcol"><h1 style="font-size:24px;margin:0 0 4px" data-helptitle>${esc(t.title)}</h1><p class="hsub">${esc(t.sub || '')}</p>
        ${t.steps.map((s, n) => `<div class="hstep" data-helpstep><h2><span class="n">${n + 1}</span>${esc(s.t)}</h2><p>${esc(s.d)}</p>${s.img ? `<canvas data-helpimg="${esc(s.img)}" role="img" aria-label="${esc(s.t)}" width="2" height="2" style="display:none"></canvas>` : ''}</div>`).join('')}
        <div class="helpnav">${i > 0 ? `<button type="button" data-helpgo="${esc(ts[i - 1].k)}">‹ ${esc(ts[i - 1].title)}</button>` : '<span></span>'}${i < ts.length - 1 ? `<button type="button" data-helpgo="${esc(ts[i + 1].k)}">${esc(ts[i + 1].title)} ›</button>` : '<span></span>'}</div></div></div>`;
    helpWin.querySelector('[data-helpclose]').addEventListener('click', helpClose);
    helpWin.querySelectorAll('[data-helpgo]').forEach(b => b.addEventListener('click', () => helpOpen(b.dataset.helpgo)));
    helpWin.querySelectorAll('canvas[data-helpimg]').forEach(cv => helpDraw(cv)); /* a picture that is missing leaves its words */
    helpWin.querySelector('.hb').scrollTop = 0;
  }
  // ---- Updates for a copy installed from the agency's website (0.20.5; the owner, 2026-12-15: the billers get ESO Save from
  // the website's Extensions page, which writes the files into a folder on their computer; Chrome only). Two things:
  //  - the website's `extensions` row says which version is out: a copy behind it says so, with the way to the page;
  //  - once the page has written newer files into the folder, ESO Save starts itself again on them (the background asks the
  //    folder), but not in the middle of a run: on the records list, or with no run open and nothing held.
  const EXT_PAGE = 'https://rmedems.com/extensions';
  const verNewer = (a, b) => { const x = String(a || '').split('.').map(Number), y = String(b || '').split('.').map(Number); for (let i = 0; i < 4; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0; } return false; };
  let updEl = null, updSelf = null, updOut = null, updHide = null, updAsked = 0;
  const updSafe = () => !inRunPage() && !tplWin && !(lastStatus && (lastStatus.held || lastStatus.pushing));
  function updAsk() {
    if (off() || !/Chrome\//.test(navigator.userAgent)) return;
    try { api.runtime.sendMessage({ type: 'selfVersion' }, (r) => { void api.runtime.lastError; if (!r) return; updSelf = r;
      if (r.unpacked && r.disk && verNewer(r.disk, r.running) && updSafe()) { try { api.runtime.sendMessage({ type: 'selfReload' }, () => { void api.runtime.lastError; }); } catch (e) { /* next time */ } }
      updRender(); }); } catch (e) { /* this copy was replaced: the page is loaded again by it */ }
    // which version is out: asked now and then, not at every look at the folder
    if (Date.now() - updAsked > 20 * 60 * 1000) { updAsked = Date.now(); agencyGet('extensions?key=eq.eso-save&select=version,notes').then(rows => { updOut = rows && rows[0] && rows[0].version ? rows[0] : null; updRender(); }).catch(() => { updAsked = Date.now() - 15 * 60 * 1000; /* asked again in five minutes */ }); }
  }
  function updRender() {
    if (!shadow) return;
    const s = updSelf, ready = !!(s && s.unpacked && s.disk && verNewer(s.disk, s.running)), behind = !!(s && s.unpacked && updOut && verNewer(updOut.version, (ready && s.disk) || s.running));
    const say = off() ? '' : ready ? `ESO Save ${s.disk} is downloaded. It installs by itself once you are back on the records list with nothing unsaved.` : behind ? `ESO Save ${updOut.version} is out (you have ${s.running}).${updOut.notes ? ' ' + String(updOut.notes).slice(0, 140) : ''}` : '';
    const key = say + '|' + (ready ? 'r' : behind ? 'b' : '');
    if (!say || updHide === key) { if (updEl) { updEl.remove(); updEl = null; } return; }
    if (!updEl) { updEl = document.createElement('div'); updEl.className = 'upd'; updEl.dataset.upd = '1'; shadow.appendChild(updEl); }
    if (updEl.dataset.key === key) return;
    updEl.dataset.key = key; updEl.dataset.kind = ready ? 'ready' : 'behind';
    updEl.innerHTML = `<span data-updsay>${esc(say)}</span>${behind && !ready ? '<button type="button" data-updget>Get the update</button>' : ''}<button type="button" class="x" data-updx title="Hide this for now" aria-label="Hide">✕</button>`;
    const g = updEl.querySelector('[data-updget]'); if (g) g.addEventListener('click', () => { window.open(EXT_PAGE, '_blank', 'noopener'); });
    updEl.querySelector('[data-updx]').addEventListener('click', () => { updHide = key; updRender(); });
  }
  setTimeout(updAsk, 8000); setInterval(updAsk, 30000);
  // ---- The records list's own search bar (0.20.0; the owner, 2026-12-15: "I can't find that run, it's nowhere" was always
  // ESO's filter: 90 days by default, reset at every refresh). On ESO's list page, in the empty stretch of its two top rows:
  // what is searched by (Incident #, the default; Provider; Last Name; DOB) and its box with ✕, then a date range (blank: every
  // record, from the agency's first day on ESO to five days ahead), Draft / Locked / Deleted, and Refresh Filters. It IS the
  // list's filter: the page side sends ESO's own request with the bar's dates and filters (inject.js, `listRewrite`), so the
  // runs show in ESO's own list. The dates, the boxes and the button chosen are the person's own (`settings.listPref`, kept in
  // the agency's table with their other settings, so they are the same after a refresh and on another device); what is typed
  // is kept for this tab only (it can be a patient's name). Refresh Filters clears all of it. Off under Management.
  const LIST_BY = [['incident', 'Incident #', 'Incident number'], ['provider', 'Provider', 'Type a name'], ['last', 'Last Name', 'Patient last name'], ['dob', 'DOB', '']];
  // `listText`: what is searched for, as it was last sent ({ by, text, id }); `listStage`: the dates and boxes as they stand on the
  // bar, not sent yet (null: the same as what is in force); `listBy`: the button chosen, not sent yet; `listProv`: the person picked
  let listLate = false, listLateTick = 0;
  let listA = null, listB = null, listS = null, listKey = '', listText = null, listStage = null, listBy = null, listProv = null, listMore = false, listLay = null, listLayAt = 0, listSent = null, listPending = null, listWho = null, listGone = 0;
  const onListPage = () => /^#\/search/i.test(location.hash || '');
  const listPref = () => (settings.listPref && typeof settings.listPref === 'object' ? settings.listPref : {});
  const listOn = () => !off() && settings.listSearch !== false;
  function listTextGet() {
    if (!listText) { try { listText = JSON.parse(sessionStorage.getItem('esosave.listText') || 'null') || {}; } catch (e) { listText = {}; } }
    if (!LIST_BY.some(x => x[0] === listText.by)) listText.by = LIST_BY.some(x => x[0] === listPref().by) ? listPref().by : 'incident';
    return listText;
  }
  const listByNow = () => listBy || listTextGet().by;
  const listFlags = (p) => ({ ...(p.from ? { from: p.from } : {}), ...(p.to ? { to: p.to } : {}), ...(p.draft ? { draft: true } : {}), ...(p.locked ? { locked: true } : {}), ...(p.deleted ? { deleted: true } : {}) });
  const listStageNow = () => listStage || listFlags(listPref());
  // where the page side reads them the moment ESO asks for its list
  function listStore() {
    try { const p = listPref(); if (Object.keys(p).length) localStorage.setItem('esosave.listPref', JSON.stringify(p)); else localStorage.removeItem('esosave.listPref');
      const t = listTextGet(); if (t.text || t.id) sessionStorage.setItem('esosave.listText', JSON.stringify(t)); else sessionStorage.removeItem('esosave.listText'); } catch (e) { /* this page only */ }
    listSent = listSig();
  }
  // what the saved filters ask for, in one fixed order: the same filters read back from the table (which keeps its keys in its own order) are the same thing, not a change
  const listSigOf = (p) => JSON.stringify([p.from || '', p.to || '', p.draft === true, p.locked === true, p.deleted === true]);
  const listSig = () => listSigOf(listPref());
  const listActive = () => { const p = listPref(), t = listTextGet(); return !!(p.from || p.to || p.draft || p.locked || p.deleted || t.text || t.id); };
  // (0.20.8: `listStore()` at once, before anything is waited for. Without it the bar's next redraw, landing while the save was
  // still being written, took the person's own change for one that came from the table and asked ESO again by itself; the
  // press's own ask then followed, and ESO's list was loaded two or three times for one Search or Refresh Filters.)
  async function listSave(pref) { settings.listPref = pref || {}; listStore(); if (!user) listPending = settings.listPref; await sset({ settings }); toPage('settings', settings); pushUser(); }
  // Who is signed in, on the list page: ESO's views say it, but a list that was just refreshed has shown no view yet; ESO's own
  // header has the name ("LAST, FIRST", as the views give it). Without it the person's filters could be neither fetched nor kept.
  const listWhoEl = () => { const el = document.querySelector('nav.user .name, nav.user h2'), t = el ? norm(el.textContent) : ''; return /^[^,]{1,60},\s*\S/.test(t) && t.length < 90 ? t : ''; };
  function listGo() { listStore(); listKey = ''; renderListBar(); if (onListPage()) toPage('action', { name: 'listGo' }); }
  // the people a typed name could be: every word typed is somewhere in the name
  const listCrew = () => ((facilityTypes && facilityTypes.crew) || []).slice().sort((x, y) => String(x.name).localeCompare(String(y.name)));
  const listMatches = (typed) => { const ws = norm(typed).toLowerCase().split(' ').filter(Boolean); return ws.length ? listCrew().filter(c => { const n = `${String(c.name).toLowerCase()} ${titleName(c.name).toLowerCase()}`; return ws.every(w => n.includes(w)); }) : []; };
  // Search: everything on the bar goes at once (the owner, 2026-12-15: a box ticked must wait, there may be another to tick)
  async function listSearchNow() {
    if (!listA) return;
    const el = listA.querySelector('[data-ltext]'), by = listByNow(), typed = el ? norm(el.value) : '';
    let text = typed, id = '';
    if (by === 'provider' && typed) { const m = listMatches(typed), pick = listProv && titleName(listProv.name).toLowerCase() === typed.toLowerCase() ? listProv : m.length === 1 ? m[0] : m.find(c => titleName(c.name).toLowerCase() === typed.toLowerCase());
      if (!pick) { listSuggest(true); return; } // more than one person it could be (or no one): the names are shown to pick from, nothing is searched yet
      id = String(pick.id); text = titleName(pick.name); }
    listSuggest(false);
    const st = listStageNow();
    listText = { by, text, id }; listBy = null; listProv = null; listStage = null;
    await listSave({ by, ...listFlags(st) });
    listGo();
  }
  // the names under the box while a provider is typed
  function listSuggest(show) {
    if (listS) { listS.remove(); listS = null; }
    if (!show || !listA || listByNow() !== 'provider') return;
    const el = listA.querySelector('[data-ltext]'); if (!el) return;
    const typed = norm(el.value), m = (typed ? listMatches(typed) : listCrew()).slice(0, 12), r = el.getBoundingClientRect();
    listS = document.createElement('div'); listS.className = 'lsugg'; listS.dataset.listsugg = '1';
    listS.style.left = Math.round(r.left) + 'px'; listS.style.top = Math.round(r.bottom + 2) + 'px'; listS.style.minWidth = Math.round(Math.max(r.width, 200)) + 'px';
    listS.innerHTML = m.length ? m.map(c => `<button type="button" data-lpick="${esc(c.id)}">${esc(titleName(c.name))}</button>`).join('') : '<div class="none">No one by that name</div>';
    shadow.appendChild(listS);
    listS.querySelectorAll('[data-lpick]').forEach(b => { b.addEventListener('mousedown', (e) => e.preventDefault()); b.addEventListener('click', () => { const c = listCrew().find(x => String(x.id) === b.dataset.lpick); if (!c) return; listProv = c; el.value = titleName(c.name); listSuggest(false); listDirty(); el.focus(); }); });
  }
  // the Search button says when the bar holds something that has not been searched yet
  function listDirty() {
    if (!listA) return false;
    const t = listTextGet(), el = listA.querySelector('[data-ltext]'), d = listSigOf(listStageNow()) !== listSig() || listByNow() !== t.by || (!!el && norm(el.value) !== (t.text || ''));
    const b = listA.querySelector('[data-lgo]'); if (b) b.classList.toggle('dirty', d);
    return d;
  }
  // the widest stretch along a line across the page where ESO shows nothing (no text, button or box): [left, right]
  function listFree(y, from, to) {
    let best = null, start = null;
    const busy = (x) => document.elementsFromPoint(x, y).some(el => { if (host && (el === host || host.contains(el))) return false;
      if (/^(INPUT|BUTTON|SELECT|IMG|SVG|A)$/i.test(el.tagName) || el.closest('button, a')) return true;
      return Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim()); });
    for (let x = from; x <= to; x += 12) { const b = x >= to - 11 ? true : busy(x); if (!b && start === null) start = x; if (b && start !== null) { if (!best || x - start > best[1] - best[0]) best = [start, x - 12]; start = null; } }
    return best;
  }
  function listLayout() {
    if (listLay && Date.now() - listLayAt < 2500 && listLay.w === innerWidth) return listLay;
    const bar = topBarRect(), out = { w: innerWidth, a: null, b: null };
    if (bar) { const g = listFree(Math.round(bar.rect.top + bar.rect.height / 2), 8, innerWidth - 8); if (g && g[1] - g[0] > 240) out.a = { left: g[0] + 14, right: g[1] - 14, top: bar.rect.top, height: bar.rect.height }; }
    // ESO's row under it: the one with its green Filters button
    const fb = Array.from(document.querySelectorAll('button')).find(b => /^Filters$/i.test((b.textContent || '').trim()) && !b.closest('shelf-panel') && !(host && host.contains(b)) && b.getBoundingClientRect().width > 0);
    if (fb && bar) { const r = fb.getBoundingClientRect(), g = r.top >= bar.rect.bottom - 4 && r.top < bar.rect.bottom + 160 ? listFree(Math.round(r.top + r.height / 2), 8, Math.round(r.left) - 4) : null;
      if (g && g[1] - g[0] > 200) out.b = { left: g[0] + 14, right: Math.min(g[1], r.left) - 10, top: r.top - 6, height: r.height + 12 }; }
    listLay = out; listLayAt = Date.now(); return out;
  }
  // ESO's own panel (its Filters, a picker) is over the bar's place: the bar steps aside
  const listCovered = (x, y) => { const el = document.elementsFromPoint(x, y).find(e => !(host && (e === host || host.contains(e)))); return !!(el && el.closest('shelf-panel, eso-shelf, incident-search-filters')); };
  // ESO's own line "N records found from A - B" says ESO's dates; the list was asked with the bar's: the line says those
  let listLineNode = null, listLineTick = 0;
  function listLine() {
    const lf = lastStatus && lastStatus.listFilter, re = /(records? found from )(\d\d\/\d\d\/\d{4})( - )(\d\d\/\d\d\/\d{4})/; if (!lf || !lf.from || !lf.to) return;
    if (!listLineNode || !listLineNode.isConnected || !re.test(listLineNode.nodeValue || '')) { listLineNode = null; if (listLineTick++ % 3) return; const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { if (re.test(n.nodeValue || '') && !(host && host.contains(n.parentNode))) { listLineNode = n; break; } } }
    if (!listLineNode) return;
    const m = re.exec(listLineNode.nodeValue); if (m[2] !== lf.from || m[4] !== lf.to) listLineNode.nodeValue = listLineNode.nodeValue.replace(re, `$1${lf.from}$3${lf.to}`);
  }
  function renderListBar() {
    if (!shadow) return;
    if (listOn() && onListPage() && listActive()) { try { listLine(); } catch (e) { /* ESO's line stays as ESO wrote it */ } }
    if (listOn() && onListPage() && !user) { const w = listWhoEl(); if (w) { user = w; sset({ user }); syncUser(); } }
    if (user && listWho !== user) { if (listWho) { listText = { by: 'incident' }; listStage = null; listBy = null; listProv = null; try { sessionStorage.removeItem('esosave.listText'); } catch (e) { /* this page only */ } listKey = ''; } listWho = user; } /* another login: what the last one typed is not theirs */
    const lay = listOn() && onListPage() ? listLayout() : null;
    if (!lay || !lay.a || listCovered(Math.round((lay.a.left + lay.a.right) / 2), Math.round(lay.a.top + lay.a.height / 2)) || (lay.b && listCovered(Math.round((lay.b.left + lay.b.right) / 2), Math.round(lay.b.top + lay.b.height / 2)))) {
      // off the list page, or turned off: gone. Its place not found for a moment, or ESO's panel over it: out of sight, but what is in it is kept (a half-typed number, the cursor) unless that lasts
      if (listS) { listS.remove(); listS = null; }
      if (lay && listA && ++listGone < 4) { listA.style.display = 'none'; listB.style.display = 'none'; listLay = null; return; }
      if (listA) { listA.remove(); listA = null; } if (listB) { listB.remove(); listB = null; } listKey = ''; listGone = 0; if (!lay) { listLay = null; } return; }
    listGone = 0;
    // a preference that came from the table after ESO had already asked for its list (another device's, another login's): asked again with it
    if (listSent !== null && listSent !== listSig()) { listStage = null; listStore(); listKey = ''; toPage('action', { name: 'listGo', auto: true }); } /* `auto`: ESO is asked again if that can be done without loading the page again; never a reload */
    // (0.20.10) once a page: with filters kept and ESO's list on screen, the page side is asked whether it saw ESO ask for it (see `listLate` there)
    if (!listLate && lastStatus && listSigOf(listPref()) !== listSigOf({}) && (document.querySelector('grid-row') || (listLateTick++ % 3 === 0 && listLateTick < 40 && /records? found from/i.test(document.body.textContent || '')))) { listLate = true; listStore(); toPage('action', { name: 'listLate' }); }
    if (listSent === null) listStore();
    const p = listStageNow(), t = listTextGet(), by = listByNow(), bad = (lastStatus && lastStatus.listBad) || null;
    // where the search itself goes: ESO's dark top row; where that is too tight (a narrow screen, a long name in it) and ESO's second row has more room, there
    const wB = lay.b ? lay.b.right - lay.b.left : 0, low = !!lay.b && lay.a.right - lay.a.left < 470 && wB > lay.a.right - lay.a.left, ra = low ? lay.b : lay.a;
    const wA = ra.right - ra.left, narrowA = wA < 560, drop = low || !lay.b || wB < 600;
    const key = JSON.stringify([listSig(), p, by, t.by, t.text || '', t.id || '', bad, narrowA, drop, listMore, listActive()]);
    if (!listA) { listA = document.createElement('div'); listA.className = 'lbar a'; listA.dataset.listbar = '1'; shadow.appendChild(listA); listB = document.createElement('div'); listB.className = 'lbar b'; listB.dataset.listbar2 = '1'; shadow.appendChild(listB); listKey = ''; }
    if (key !== listKey) {
      listKey = key;
      const was = listA.querySelector('[data-ltext]'), typed = was && was.dataset.by === by && was.dataset.applied === (t.text || '') && was.value !== (by === t.by ? t.text || '' : '') ? was.value : null, focused = !!(was && shadow.activeElement === was); /* half-typed text outlives a redraw */
      const B = LIST_BY.find(x => x[0] === by) || LIST_BY[0], shown = typed !== null ? typed : by === t.by ? t.text || '' : '';
      const bySel = narrowA ? `<select data-lbysel title="What to search by" style="max-width:120px">${LIST_BY.map(([k, n]) => `<option value="${k}" ${k === by ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`
        : `<div class="seg" data-lby>${LIST_BY.map(([k, n]) => `<button type="button" data-lbyk="${k}" class="${k === by ? 'on' : ''}">${esc(n)}</button>`).join('')}</div>`;
      const box = `<input data-ltext type="${by === 'dob' ? 'date' : 'text'}" ${by === 'incident' ? 'autocapitalize="characters"' : ''} autocomplete="off" autocorrect="off" spellcheck="false" placeholder="${esc(B[2])}" value="${esc(shown)}" data-by="${by}" data-applied="${esc(t.text || '')}" aria-label="${esc(B[1])}">`;
      const msg = !bad ? '' : bad.why === 'stuck' ? 'ESO did not show the search. Refresh the page to see it.' : bad.why === 'refused' ? `ESO would not take that search${bad.status ? ` (HTTP ${bad.status})` : ''}. The list below is ESO's own.` : `ESO Save does not know how ESO asks for ${(bad.miss || []).map(k => ({ incident: 'an incident number', provider: 'a provider', last: 'a last name', dob: 'a date of birth', deleted: 'deleted runs', status: 'a status' }[k] || k)).join(', ')} yet. The list below is ESO's own.`;
      listA.innerHTML = `${bySel}<span class="box">${box}<button type="button" data-lx title="Clear the search" aria-label="Clear the search">✕</button></span><button type="button" class="go" data-lgo title="Search with everything on the bar">${narrowA ? 'Go' : 'Search'}</button>${drop ? `<button type="button" data-lmore title="The dates, Draft, Locked, Deleted and Refresh Filters" class="${listActive() && !listMore ? 'reset on' : ''}">${narrowA ? 'More' : 'Dates &amp; status'} ${listMore ? '▴' : '▾'}</button>` : ''}${msg ? `<span class="msg" data-lmsg>${esc(msg)}</span>` : ''}`;
      listB.innerHTML = `<span class="dates"><span class="hint">Leave blank to search all records</span><span class="r"><input type="date" data-lfrom value="${esc(p.from || '')}" aria-label="From"> – <input type="date" data-lto value="${esc(p.to || '')}" aria-label="To"></span></span>
        <label title="Runs that are not locked"><input type="checkbox" data-lbox="draft" ${p.draft ? 'checked' : ''}> Draft</label><label title="Locked runs"><input type="checkbox" data-lbox="locked" ${p.locked ? 'checked' : ''}> Locked</label><label title="Deleted runs"><input type="checkbox" data-lbox="deleted" ${p.deleted ? 'checked' : ''}> Deleted</label>
        <button type="button" class="reset ${listActive() ? 'on' : ''}" data-lreset title="Clear the search, the dates and the boxes, and what was saved of them: ESO's list as ESO shows it">Refresh Filters</button>`;
      listWire();
      if (focused) { const el = listA.querySelector('[data-ltext]'); if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) { /* a date box */ } } }
      listDirty();
    }
    // the search row is centred over the row of dates and boxes under it (the owner, 2026-12-15); where that leaves it too little
    // room (or the dates and boxes are in their drop-down), centred in its own stretch
    let aLeft = ra.left, aW = wA;
    if (!drop) { const cB = (lay.b.left + lay.b.right) / 2, half = Math.min(cB - ra.left, ra.right - cB); if (half * 2 >= 560) { aLeft = cB - half; aW = half * 2; } }
    listA.style.display = 'flex'; listA.style.justifyContent = 'center'; listA.style.left = Math.round(aLeft) + 'px'; listA.style.width = Math.round(aW) + 'px'; listA.style.top = Math.round(ra.top) + 'px'; listA.style.height = Math.round(ra.height) + 'px';
    listB.classList.toggle('drop', drop);
    if (!drop) { listB.style.display = 'flex'; listB.style.left = Math.round(lay.b.left) + 'px'; listB.style.width = Math.round(wB) + 'px'; listB.style.top = Math.round(lay.b.top) + 'px'; listB.style.height = Math.round(lay.b.height) + 'px'; listB.style.justifyContent = 'center'; }
    else if (listMore) { listB.style.display = 'flex'; listB.style.left = Math.round(Math.max(8, Math.min(ra.left, innerWidth - 348))) + 'px'; listB.style.width = Math.round(Math.min(340, innerWidth - 16)) + 'px'; listB.style.top = Math.round(ra.top + ra.height + 4) + 'px'; listB.style.justifyContent = 'flex-start'; }
    else listB.style.display = 'none';
  }
  function listWire() {
    // what to search by: the box is emptied for it; nothing is searched until Search
    const setBy = (k) => { if (!LIST_BY.some(x => x[0] === k) || k === listByNow()) return; listBy = k; listProv = null; listSuggest(false); const old = listA.querySelector('[data-ltext]'); if (old) old.value = ''; listKey = ''; renderListBar(); const el = listA && listA.querySelector('[data-ltext]'); if (el) el.focus(); };
    listA.querySelectorAll('[data-lbyk]').forEach(b => b.addEventListener('click', () => setBy(b.dataset.lbyk)));
    const bs = listA.querySelector('[data-lbysel]'); if (bs) bs.addEventListener('change', () => setBy(bs.value));
    const tx = listA.querySelector('[data-ltext]');
    tx.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); listSearchNow(); } else if (e.key === 'Escape') listSuggest(false); });
    for (const ev of ['keyup', 'keypress']) tx.addEventListener(ev, (e) => e.stopPropagation());
    tx.addEventListener('input', (e) => { e.stopPropagation(); if (listByNow() === 'provider') { listProv = null; listSuggest(true); } listDirty(); });
    tx.addEventListener('focus', () => { if (listByNow() === 'provider' && !listProv) listSuggest(true); });
    tx.addEventListener('blur', () => setTimeout(() => { if (!shadow.activeElement || !listS || !listS.contains(shadow.activeElement)) listSuggest(false); }, 150));
    // ✕ empties the box and no more (the owner, 2026-12-15): like anything else on the bar it waits for Search, which is lit, so
    // another search can be typed without waiting for the list in between. Search with the box empty is a search for nothing.
    listA.querySelector('[data-lx]').addEventListener('click', () => { tx.value = ''; listProv = null; listSuggest(false); listDirty(); tx.focus(); });
    listA.querySelector('[data-lgo]').addEventListener('click', () => listSearchNow());
    const mb = listA.querySelector('[data-lmore]'); if (mb) mb.addEventListener('click', () => { listMore = !listMore; listKey = ''; renderListBar(); });
    // the dates and the boxes wait for Search
    for (const [sel, k] of [['[data-lfrom]', 'from'], ['[data-lto]', 'to']]) { const el = listB.querySelector(sel); el.addEventListener('change', () => { const p = { ...listStageNow() }; if (el.value) p[k] = el.value; else delete p[k]; listStage = p; listDirty(); }); for (const ev of ['keydown', 'keyup', 'keypress']) el.addEventListener(ev, (e) => { e.stopPropagation(); if (ev === 'keydown' && e.key === 'Enter') { e.preventDefault(); listSearchNow(); } }); }
    listB.querySelectorAll('[data-lbox]').forEach(el => el.addEventListener('change', () => { const p = { ...listStageNow() }; if (el.checked) p[el.dataset.lbox] = true; else delete p[el.dataset.lbox]; listStage = p; listDirty(); }));
    listB.querySelector('[data-lreset]').addEventListener('click', async () => { listText = { by: 'incident', text: '', id: '' }; listBy = null; listProv = null; listStage = null; listMore = false; listSuggest(false); await listSave({}); listGo(); });
  }
  addEventListener('resize', () => { listLay = null; listSuggest(false); setTimeout(renderListBar, 60); });
  addEventListener('hashchange', () => { listLay = null; setTimeout(renderListBar, 60); });
  addEventListener('scroll', () => { if (listA) { listLay = null; renderListBar(); } }, true);
  setInterval(renderListBar, 700);

  // ---------------------------------------------------------------- quick buttons
  // One-tap chips that do what a finger would do in ESO's own pickers: open the list, tick the
  // item, press OK. Nothing is written behind the app's back, so the screen and the save are ESO's.
  // Names and ids come from ESO's configuration bundle (list SL.MEDICALHISTORY etc.).
  const CHIP_GROUPS = {
    history: {
      setting: 'quickHistory', button: /^Add History$/i, title: /^Add History$/i, listKey: 'histories',
      chips: [
        ['HTN', 'Hypertension (HTN)', 547], ['Diabetes', 'Diabetes', 545], ['COPD', 'Chronic Obstructive Pulmonary Disease (COPD)', 541],
        ['CHF', 'Congestive Heart Failure (CHF)', 540], ['Asthma', 'Asthma', 535], ['CAD', 'Coronary Artery Disease (CAD)', 12846],
        ['A-fib', 'Atrial Fibrillation', 10103], ['MI', 'Myocardial Infarction (MI)', 12871], ['Pacemaker/AICD', 'Pacemaker/AICD', 550],
        ['Stroke/CVA', 'Stroke/CVA', 555], ['Seizures', 'Seizures', 553], ['Dementia', 'Dementia', 543],
        ['Anxiety', 'Anxiety', 10076], ['Depression', 'Depression', 10071], ['Hyperlipidemia', 'Hyperlipidemia', 8212],
        ['Hypothyroid', 'Hypothyroidism', 10273], ['Renal failure', 'Kidney/Renal Failure', 552], ['Dialysis', 'Dialysis', 11887],
        ['GERD', 'Gastro-Esophageal Reflux Disease (GERD)', 8214], ['Cancer', 'Cancer, Unspecified', 537], ['Smoking', 'Smoking', 554],
        ['None reported', 'None Reported', 12224],
      ],
    },
    meds: {
      setting: 'quickMeds', button: /^Add Medications?$/i, title: /^Add Medications?$/i, listKey: 'meds',
      chips: [
        ['Lisinopril', 'Lisinopril', 485], ['Metoprolol', 'Metoprolol', 7913], ['Amlodipine', 'Amlodipine', 7594], ['Losartan', 'Losartan', 10118],
        ['HCTZ', 'Hydrochlorothiazide (Hctz)', 476], ['Carvedilol', 'Carvedilol', 7655], ['Atorvastatin', 'Atorvastatin', 7613], ['Simvastatin', 'Simvastatin', 8015],
        ['Metformin', 'Metformin', 7905], ['Insulin', 'Insulin', 478], ['Glipizide', 'Glipizide', 7813], ['Aspirin', 'Aspirin', 7608],
        ['Eliquis', 'Eliquis', 11948], ['Xarelto', 'Xarelto', 10014], ['Warfarin', 'Warfarin', 513], ['Plavix', 'Plavix', 493],
        ['Furosemide', 'Furosemide', 474], ['Potassium', 'Potassium', 494], ['Levothyroxine', 'Levothyroxine', 7878], ['Omeprazole', 'Omeprazole', 8258],
        ['Gabapentin', 'Gabapentin', 7801], ['Albuterol', 'Albuterol', 450], ['Prednisone', 'Prednisone', 496], ['Nitroglycerin', 'Nitroglycerin', 488],
        ['Hydrocodone', 'Hydrocodone', 477], ['Oxycodone', 'Oxycodone', 490], ['Tramadol', 'Tramadol', 506], ['Sertraline', 'Sertraline', 8013],
        ['Trazodone', 'Trazodone', 507], ['Alprazolam', 'Alprazolam', 7590], ['None reported', 'None Reported', 12223],
      ],
    },
    toStretcher: {
      setting: 'quickTransport', tab: 'Narrative', field: 'HOWPATIENTWASMOVEDTOSTRETCHERIDS', title: /moved to stretcher/i, listKey: 'howPatientWasMovedToStretcherIds',
      chips: [['Ambulated w/ assist', 'Ambulated with assistance', 15110], ['No assist', 'Ambulated to stretcher no assistance', 15111], ['Lifted', 'Lifted to stretcher', 15112],
        ['Draw-sheet', 'Lifted to stretcher via draw-sheet', 15113], ['Hoyer', 'Lifted to stretcher via Hoyer lift', 15114], ['Backboard', 'Lifted to stretcher with backboard', 15115], ['Stand & pivot', 'Via stand and pivot', 15119]],
    },
    toAmbulance: {
      setting: 'quickTransport', tab: 'Narrative', field: 'PATIENTMOVEDFROMSCENETOAMBULANCEMETHODIDS', title: /to ambulance/i, listKey: 'patientMovedFromSceneToAmbulanceMethodIds',
      chips: [['Stretcher', 'Stretcher', 7183]],
    },
    fromAmbulance: {
      setting: 'quickTransport', tab: 'Narrative', field: 'PATIENTMOVEDFROMAMBULANCETODESTINATIONMETHODIDS', title: /from ambulance/i, listKey: 'patientMovedFromAmbulanceToDestinationMethodIds',
      chips: [['Stretcher', 'Stretcher', 7196]],
    },
    position: {
      setting: 'quickTransport', tab: 'Narrative', field: 'PATIENTPOSITIONDURINGTRANSPORTIDS', title: /position during transport/i, listKey: 'patientPositionDuringTransportIds',
      chips: [['Fowlers', 'Fowlers (Semi-Upright Sitting)', 7186], ['Semi-Fowlers', 'Semi-Fowlers', 7189], ['Supine', 'Supine', 7191], ['Sitting', 'Sitting', 7190]],
    },
    mechanism: {
      setting: 'quickMechanism', tab: 'Narrative', field: 'MECHANISMOFINJURYIDS', title: /mechanism/i, listKey: 'mechanismOfInjuryIds', noOther: true,
      chips: [['Blunt', 'Blunt', 7117], ['Burn', 'Burn', 7118], ['Penetrating', 'Penetrating', 7120], ['Other', 'Other', 7119]],
    },
    allergies: {
      setting: 'quickAllergies', button: /^Add Allergies$/i, title: /^Add Allergies$/i, listKey: 'allergies',
      chips: [['NKDA', 'No known allergies', 518]],
    },
    transportDueTo: {
      setting: 'quickDisposition', tab: 'Incident', field: 'TRANSPORTDUETOITEMIDS', title: /^Transport Due To$/i, what: 'Transport Due To',
      chips: [['Closest Facility', 'Closest Facility', 429], ['Diversion', 'Diversion', 431], ['Family Choice', 'Family Choice', 426], ["Patient's Choice", "Patient's Choice", 425], ['Protocol', 'Protocol', 427]],
    },
    // Inside ESO's Patient Refusal Form (Signatures tab). The form is not a picker itself, so its
    // chips show while it is open and hide while one of its own pickers is on top. Ids here are
    // the agency's (GUIDs) or ESO's; what is set is read from the field's own display text.
    rfLegal: {
      setting: 'quickRefusal', form: /^Patient Refusal Form$/i, field: 'STANDARDREFUSALLEGALIDS', title: /^Legal$/i, what: 'Legal',
      chips: [['18+', '18 years of age or older', 'e8baca53-0bd8-4041-9761-392b38716aed'], ['Guardian', 'Parent/Legal guardian present', 'b7121c7f-3203-4a0e-9311-6b5945d2f7c3']],
    },
    rfDecision: {
      setting: 'quickRefusal', form: /^Patient Refusal Form$/i, field: 'STANDARDREFUSALDECISIONMAKINGIDS', title: /^Decision-Making$/i, what: 'Decision-Making',
      chips: [['Clear', 'Cleared capacity assessment', '0ebe23fe-29a7-43a3-881e-33995648ffd6'], ['Drug/Alcohol', 'Possible ETOH/drug use', 'fedb6b92-b47f-4d1b-bb6d-ec51264038c5'], ['Threat', 'Presents a significant life threat to self or others', 'afd73a13-f1d9-4115-9df1-24af3eb74578']],
    },
    rfMedical: {
      setting: 'quickRefusal', form: /^Patient Refusal Form$/i, field: 'STANDARDREFUSALMEDICALIDS', title: /^Medical$/i, what: 'Medical',
      chips: [['Cleared', 'Cleared capacity assessment', '7f59c7f9-779a-45ce-9eb5-0d95d8b70fb0']],
    },
    rfNotify: {
      setting: 'quickRefusal', form: /^Patient Refusal Form$/i, field: 'STANDARDREFUSALPATIENTNOTIFICATIONIDS', title: /Notifications$/i, what: 'notifications',
      all: ['Medical treatment/evaluation recommendation(s)', 'Further harm could result without medical treatment or evaluation', 'Transport by means other than ambulance could be hazardous in light of present illness/injury', 'EMS preference to provide transport to the closest appropriate medical facility'],
      chips: [['Check All', null, 'all']],
    },
    rfRefusals: {
      setting: 'quickRefusal', form: /^Patient Refusal Form$/i, field: 'STANDARDREFUSALPATIENTREFUSALIDS', title: /^Patient Refusals$/i, what: 'Patient Refusals', noOther: true,
      chips: [['Assessment', 'Assessment', 12817], ['Treatment', 'Treatment', 12818], ['Transport by EMS', 'Transport by EMS', 12819], ['Recommended Destination', 'Recommended Destination', 12820]],
    },
  };
  const ACUITY = {
    initial: { label: 'Initial Patient Acuity', key: 'initialAcuity', items: { red: ['Critical (Red)', 10586], yellow: ['Emergent (Yellow)', 10587], green: ['Lower Acuity (Green)', 10588] } },
    final: { label: 'Final Patient Acuity', key: 'finalAcuity', items: { red: ['Critical (Red)', 11838], yellow: ['Emergent (Yellow)', 11839], green: ['Lower Acuity (Green)', 11840] } },
  };
  let quickLayer = null;
  const quickEls = new Map();   // key -> element in our layer
  const pending = {}; // group -> names tapped, not yet committed
  const pend = (gk) => (pending[gk] = pending[gk] || new Set());
  const pendingOff = {}; // group -> names tapped to take back out
  const pendOff = (gk) => (pendingOff[gk] = pendingOff[gk] || new Set());
  const chipBusy = {}; // group -> its list is open and being ticked
  let quickBusy = false;
  const norm = (t) => (t || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    // ESO folds a field away (Mutual Aid until the run type is mutual aid) in a wrapper that is
    // visibility:hidden, height 0 and overflow hidden; the field's own box still measures
    if (el.checkVisibility) return el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    return getComputedStyle(el).visibility !== 'hidden';
  };
  const inShelf = (el) => !!el.closest('shelf-panel, [class*="shelf" i]');
  function findByText(selector, text, opts) {
    // the innermost visible element whose whole text is exactly this (a string or a RegExp)
    const test = text instanceof RegExp ? (t) => text.test(t) : (t) => t.toUpperCase() === norm(text).toUpperCase();
    let best = null;
    for (const el of document.querySelectorAll(selector)) {
      if (host && host.contains(el)) continue;
      if (!test(norm(el.textContent))) continue;
      if (opts && opts.visible !== false && !visible(el)) continue;
      if (opts && opts.notInShelf && inShelf(el)) continue;
      if (!best || best.contains(el)) best = el;
    }
    return best;
  }
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  async function until(fn, timeout, step) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > timeout) return null; await wait(step || 30); }
  }
  function ensureQuickLayer() {
    if (quickLayer || !shadow) return quickLayer;
    quickLayer = document.createElement('div'); quickLayer.className = 'quick'; quickLayer.innerHTML = '<div class="sheet"></div>'; shadow.appendChild(quickLayer);
    return quickLayer;
  }
  const quickSheet = () => ensureQuickLayer().firstElementChild;
  // ---- where the buttons live. A button drawn in a fixed overlay has to be dragged along by
  // script on every scroll frame, and on an iPad the page moves a frame ahead of that (the
  // jiggle). So the buttons for a tab's content sit in a host of our own inside ESO's scrolling
  // container itself, positioned in the container's content, and ride with the page natively;
  // the container's own edge clips them under the banner. Only buttons over ESO's fixed panels
  // (the refusal form) stay in the fixed overlay.
  const rides = new Map();      // scroller element -> { host, scroller, quick, copy }
  const rideHosts = new Set();
  const ours = (el) => !!el && ((host && host.contains(el)) || [...rideHosts].some(h => h.contains(el)));
  function scrollParent(el) {
    for (let e = el && el.parentElement; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (/(auto|scroll)/.test(cs.overflowY) && e.scrollHeight > e.clientHeight + 1) return e;
    }
    return null;
  }
  function rideFor(scroller) {
    let r = rides.get(scroller);
    if (r && r.host.parentElement === scroller) return r;
    if (r) { r.host.remove(); rideHosts.delete(r.host); rides.delete(scroller); }
    if (getComputedStyle(scroller).position === 'static') scroller.style.position = 'relative';
    const h = document.createElement('div');
    h.className = 'esosave-ride';
    h.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;overflow:visible;z-index:20;pointer-events:none;';
    const sh = h.attachShadow({ mode: 'open' });
    const st = document.createElement('style');
    st.textContent = CSS + ' .quick, .copylayer { position: absolute; inset: auto; left: 0; top: 0; width: 0; height: 0; overflow: visible; clip-path: none; } .sheet { position: absolute; inset: auto; left: 0; top: 0; width: 0; height: 0; overflow: visible; transform: translateZ(0); }';
    sh.appendChild(st);
    const q = document.createElement('div'); q.className = 'quick'; q.innerHTML = '<div class="sheet"></div>';
    const c = document.createElement('div'); c.className = 'copylayer'; c.innerHTML = '<div class="sheet"></div>';
    sh.appendChild(q); sh.appendChild(c);
    scroller.appendChild(h);
    r = { host: h, scroller, quickLayer: q, copyLayer: c, quick: q.firstElementChild, copy: c.firstElementChild };
    rides.set(scroller, r); rideHosts.add(h);
    return r;
  }
  // The sheets are offset so a child placed at viewport coordinates (as every layout here does)
  // lands on that same spot in the container's content, and then scrolls with it.
  function placeRides() {
    for (const [scroller, r] of rides) {
      if (!scroller.isConnected || r.host.parentElement !== scroller) { r.host.remove(); rideHosts.delete(r.host); rides.delete(scroller); continue; }
      const b = scroller.getBoundingClientRect();
      const lx = `${Math.round(scroller.scrollLeft - b.left - scroller.clientLeft)}px`, ly = `${Math.round(scroller.scrollTop - b.top - scroller.clientTop)}px`;
      for (const sheet of [r.quick, r.copy]) { if (sheet.style.left !== lx) sheet.style.left = lx; if (sheet.style.top !== ly) sheet.style.top = ly; }
    }
  }
  let mainScrollerCache = { at: 0, el: null };
  function mainScroller() {
    if (Date.now() - mainScrollerCache.at < 300) return mainScrollerCache.el;
    const probe = Array.from(document.querySelectorAll('eso-field, assessment-record, crew-list, eso-location, tr, grid-row')).find(e => !e.closest('shelf-panel, eso-modal, eso-modal-dialog, standard-refusal, jump-link-shelf-panel') && !ours(e) && visible(e));
    const el = probe ? scrollParent(probe) : null;
    mainScrollerCache = { at: Date.now(), el };
    return el;
  }
  function sheetFor(key, anchor) {
    const gk = key.split(':')[0];
    if (CHIP_GROUPS[gk] && CHIP_GROUPS[gk].form) { const sp = anchor ? scrollParent(anchor) : null; return sp ? rideFor(sp).quick : quickSheet(); }
    const ms = mainScroller();
    return ms ? rideFor(ms).quick : quickSheet();
  }
  function quickEl(key, make, anchor) {
    let el = quickEls.get(key);
    if (!el) { el = make(); quickEls.set(key, el); }
    const sheet = sheetFor(key, anchor);
    if (el.parentNode !== sheet) sheet.appendChild(el);
    return el;
  }
  function dropQuick(prefix) {
    for (const [k, el] of quickEls) if (k.startsWith(prefix)) { el.remove(); quickEls.delete(k); }
  }
  function currentRun() { const s = lastStatus; return s && s.currentRecordId ? s.runs.find(r => r.recordId === s.currentRecordId) : null; }
  // is ESO showing a run's own pages (its address names the run), and is it the run we hold as open? ESO's list of records has a
  // CAD Import button too, and the last run opened stays "current" there
  function inRunPage() { const h = location.hash || ''; if (!/^#\//.test(h) && !/(^|\.)esosuite\.net$/i.test(location.hostname)) return true; const m = /\/pcr\/([0-9a-f-]{36})/i.exec(h), s = lastStatus; return !!(m && s && s.currentRecordId && m[1].toLowerCase() === String(s.currentRecordId).toLowerCase()); }
  function onTab(view) { const s = lastStatus; return s && s.lastView && s.lastView.view === view && s.lastView.recordId === s.currentRecordId; }
  // ESO's pickers slide over the page; while one is open no quick button is shown
  // ESO's dialogs (CAD import, confirmations, the mileage calculation) sit in eso-modal; while
  // one is up no quick button is shown either. The Patient Refusal Form is a shelf of its own kind
  // and keeps its chips.
  const modalOpen = () => Array.from(document.querySelectorAll('eso-modal, eso-modal-dialog')).some(m => visible(m) && !m.querySelector('standard-refusal'));
  const shelfOpen = () => Array.from(document.querySelectorAll('shelf-panel')).some(visible) || modalOpen();
  // a form ESO shows as a modal that is not a picker (the Patient Refusal Form): open when its
  // title is on screen and no picker sits on top of it
  const formOpen = (re) => {
    const h = Array.from(document.querySelectorAll('standard-refusal h1, jump-link-shelf-panel h1, shelf-panel h1')).find(x => visible(x) && re.test(norm(x.textContent)));
    return !!h && !modalOpen() && !Array.from(document.querySelectorAll('shelf-panel')).some(p => visible(p) && !p.contains(h));
  };
  // the names a multi-select field shows, upper-cased
  const shownParts = (ref) => { const v = fieldValue(ref); return v ? v.split(',').map(x => norm(x).toUpperCase()).filter(Boolean) : []; };

  // Rows of buttons under a field's label, above its value: measured, wrapped within the field's
  // width, and the room taken from the control so nothing of ESO's sits beneath them.
  function placeRows(f, els, gap = 6) {
    const r = f.getBoundingClientRect();
    const lab = f.querySelector('.label-container label, label');
    const ctl = f.querySelector('eso-control, .field-area, .field-container');
    const lines = [[]]; let x = 0, rowH = 34;
    for (const b of els) {
      const br = b.getBoundingClientRect(); const w = br.width || 80; rowH = Math.max(rowH, Math.round(br.height) + 6);
      if (x + w > r.width && lines[lines.length - 1].length) { lines.push([]); x = 0; }
      lines[lines.length - 1].push([b, w]); x += w + gap;
    }
    const need = lines.length * rowH + 4;
    let top0;
    if (lab && visible(lab) && ctl) { top0 = lab.getBoundingClientRect().bottom + 6; if (ctl.style.marginTop !== need + 'px') ctl.style.marginTop = need + 'px'; }
    else { top0 = r.top - need + 4; if (f.style.marginTop !== need + 'px') f.style.marginTop = need + 'px'; }
    lines.forEach((line, li) => { let lx = r.left; for (const [b, w] of line) { b.style.left = Math.round(lx) + 'px'; b.style.top = Math.round(top0 + li * rowH) + 'px'; b.style.visibility = ''; lx += w + gap; } });
  }
  // ---- chips: to the right of the group's Add button and in rows under it; or, for a field,
  // under the field's label
  function anchorButton(group) {
    const el = findByText('button, a', group.button, { notInShelf: true });
    const b = el ? (el.closest('button, a') || el) : null;
    return b && onTop(b) ? b : null;
  }
  // Whether the element is what is actually on screen at its own top-left corner: false while
  // ESO draws something over it (attachments, the camera, a print sheet, the patient popover,
  // any dialog). Our own layers do not count.
  function onTop(el) {
    const r = el.getBoundingClientRect();
    // Probe below the top banner: a field sliding under it is not covered, it is clipped (the
    // rows go under the banner with it); only something drawn over the field's visible part counts.
    const x = r.left + Math.min(24, r.width / 2), y = Math.max(r.top + Math.min(12, r.height / 2), bannerBottom() + 4);
    if (y >= r.bottom) return true; // wholly under the banner: the clip hides its rows anyway
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return true; // off screen for now: nothing to say
    const top = document.elementsFromPoint(x, y).find(e => !ours(e));
    return !top || el.contains(top) || top.contains(el);
  }
  const fieldEl = (ref) => { const f = document.querySelector(`eso-field[data-field-ref="${ref}"]`); return f && visible(f) && onTop(f) ? f : null; };
  // Open a field's list the way a finger would. While ESO shows a field's quick-picks it hides
  // the list icon and puts the list behind the quick-picks' own "Other" button.
  function openPicker(f) {
    if (!f) return false;
    const other = Array.from(f.querySelectorAll('.quick-picks button')).find(b => visible(b) && (b.classList.contains('other') || /^Other$/i.test(norm(b.textContent))));
    const icon = Array.from(f.querySelectorAll('.shelf-click-indicator')).find(visible);
    const area = Array.from(f.querySelectorAll('.field-area')).find(visible);
    (other || icon || area || f.querySelector('.shelf-click-indicator') || f).click();
    return true;
  }
  function layoutChips(gk) {
    const g = CHIP_GROUPS[gk];
    const run = currentRun();
    const ok = settings[g.setting] !== false && run && !run.locked && (g.form ? formOpen(g.form) : onTab(g.tab || 'Patient') && !shelfOpen());
    // anchored to an Add button (chips to its right, rows under it) or to a field (chips after its
    // label, rows under the field)
    const btn = ok ? (g.field ? fieldReady(g.field) : anchorButton(g)) : null; // a field ESO keeps disabled gets no chips
    if (!btn) { dropQuick(gk + ':'); return; }
    const fr = btn.getBoundingClientRect();
    if (!fr.width) { dropQuick(gk + ':'); return; }
    const r = fr;
    const box = btn.parentElement ? btn.parentElement.getBoundingClientRect() : r;
    const right = Math.max(r.right + 200, box.right - 8);
    const have = new Set(((run.lists && run.lists[g.listKey]) || []).map(Number));
    const shown = g.field ? shownParts(g.field) : [];
    const isOn = (name, id) => have.has(id) || (!!name && shown.includes(name.toUpperCase()));
    const gap = 6, rowH = 34;
    let x = r.left + r.width + 12, y = r.top + (r.height - 28) / 2, row = 0;
    const under = r.bottom;
    void quickSheet();
    const els = [];
    for (const [short, name, id] of [...g.chips, ...(g.noOther ? [] : [['Other…', null, 'other']])]) {
      const chip = quickEl(`${gk}:${id}`, () => {
        const c = document.createElement('button'); c.type = 'button'; c.className = 'chip' + (id === 'other' ? ' other' : ''); c.textContent = short; c.title = name || 'Open ESO\'s full list'; c.dataset.group = gk;
        c.addEventListener('pointerdown', (e) => e.stopPropagation());
        c.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (id === 'other') openNative(gk); else tapChip(gk, name, id); });
        return c;
      }, btn);
      chip.classList.toggle('added', id === 'all' ? g.all.every(n => isOn(n)) : id !== 'other' && isOn(name, id));
      chip.classList.toggle('on', id === 'all' ? g.all.some(n => pend(gk).has(n)) : id !== 'other' && pend(gk).has(name));
      chip.classList.toggle('off', id !== 'other' && id !== 'all' && pendOff(gk).has(name));
      chip.classList.toggle('busy', quickBusy);
      chip.style.display = 'block';
      chip.style.visibility = 'hidden';
      { const sh = sheetFor(`${gk}:${id}`, btn); if (chip.parentNode !== sh) sh.appendChild(chip); }
      if (g.field) { els.push(chip); continue; }
      const w = chip.getBoundingClientRect().width || 60;
      if (x + w > right) { row++; x = r.left; y = under + 8 + (row - 1) * rowH; }
      chip.style.left = Math.round(x) + 'px'; chip.style.top = Math.round(y) + 'px';
      chip.style.visibility = '';
      x += w + gap;
    }
    if (g.field) { placeRows(btn, els); return; }
    // reserve the rows under the button so nothing of ESO's sits beneath the chips
    const need = row ? row * rowH + 8 : 0;
    if (btn.style.marginBottom !== need + 'px') btn.style.marginBottom = need + 'px';
  }
  // "Other…": open what ESO itself would open for this group, nothing more
  function openNative(gk) {
    if (quickBusy) return;
    const g = CHIP_GROUPS[gk];
    const el = g.field ? fieldEl(g.field) : anchorButton(g);
    if (!el) return;
    if (g.field) openPicker(el); else el.click();
  }
  function tapChip(gk, name, id) {
    const g = CHIP_GROUPS[gk];
    if (quickBusy && !Object.values(chipBusy).some(Boolean)) return; // something else is driving ESO; a tap during a chip commit queues

    const run = currentRun();
    const shown = g.field ? shownParts(g.field) : [];
    if (id === 'all') { // every name of the group not yet set
      for (const n of g.all) if (!shown.includes(n.toUpperCase())) pend(gk).add(n);
    } else {
      const on = (run && run.lists && (run.lists[g.listKey] || []).map(Number).includes(id)) || shown.includes(name.toUpperCase());
      if (on) { pend(gk).delete(name); pendOff(gk).add(name); } // in already: the tap takes it out
      else { pendOff(gk).delete(name); pend(gk).add(name); }
    }
    layoutChips(gk);
    commitChips(gk);
  }
  // Each tap opens ESO's list, ticks the row and presses OK, like a finger would. Taps that land
  // while the list is being worked ride the next open, so a quick run of taps merges.
  async function commitChips(gk) {
    const g = CHIP_GROUPS[gk];
    if (quickBusy || !(pend(gk).size || pendOff(gk).size)) return;
    quickBusy = true; chipBusy[gk] = true; layoutChips(gk);
    const what = g.what || (gk === 'history' ? 'history' : gk === 'meds' ? 'medications' : gk === 'allergies' ? 'allergies' : 'transport');
    const missed = [];
    try {
      while (pend(gk).size || pendOff(gk).size) {
        const names = [...pend(gk)], offs = [...pendOff(gk)];
        const btn = g.field ? fieldEl(g.field) : anchorButton(g);
        if (!btn) throw new Error(g.field ? 'the field was not found' : 'the Add button was not found');
        lateVeil(g.field ? 'Setting it in ESO…' : `${names.length ? 'Adding' : 'Removing'} ${what}…`, [...names, ...offs].join(', '));
        if (g.field) openPicker(btn); else btn.click();
        const shelf = await until(() => Array.from(document.querySelectorAll('shelf-panel')).find(p => visible(p) && Array.from(p.querySelectorAll('h1, header')).some(h => g.title.test(norm(h.textContent)))), 5000);
        if (!shelf) throw new Error(`the ${what} list did not open`);
        for (const name of names) {
          const li = await pickRow(shelf, name);
          pend(gk).delete(name);
          if (!li) { missed.push(name); continue; }
          const mark = li.querySelector('check-mark');
          if (mark && mark.classList.contains('selected')) continue; // already ticked
          (li.querySelector('.label-content') || li).click();
          if (!await until(() => { const m = li.querySelector('check-mark'); return m && m.classList.contains('selected'); }, 1500)) missed.push(name);
        }
        for (const name of offs) { // untick what was tapped a second time
          const li = await pickRow(shelf, name);
          pendOff(gk).delete(name);
          if (!li) { missed.push(name); continue; }
          const mark = li.querySelector('check-mark');
          if (!mark || !mark.classList.contains('selected')) continue; // not ticked after all
          (li.querySelector('.label-content') || li).click();
          if (!await until(() => { const m = li.querySelector('check-mark'); return !m || !m.classList.contains('selected'); }, 1500)) missed.push(name);
        }
        await clearSearch(shelf);
        const okBtn = Array.from(shelf.querySelectorAll('header button, button')).find(b => /^OK$/i.test(norm(b.textContent)));
        if (!okBtn) throw new Error('no OK button');
        okBtn.click();
        await until(() => closed(shelf), 4000);
      }
    } catch (e) {
      endVeil(); quickBusy = false; chipBusy[gk] = false; pend(gk).clear(); pendOff(gk).clear(); layoutChips(gk);
      alert(`ESO Save: could not add the ${what}. ` + (e && e.message ? e.message : '') + ' The list is left as ESO shows it; finish it by hand.');
      drainChips();
      return;
    }
    endVeil(); quickBusy = false; chipBusy[gk] = false;
    layoutChips(gk);
    if (missed.length) alert('ESO Save: not found in ESO\'s list, add by hand: ' + missed.join(', '));
    drainChips();
  }
  // taps on another group that landed during a commit go in next
  function drainChips() { for (const k of new Set([...Object.keys(pending), ...Object.keys(pendingOff)])) if (pend(k).size || pendOff(k).size) { commitChips(k); return; } }

  // ---- acuity: red / yellow / green next to the label, opens ESO's picker and picks the colour
  const ACUITY_REF = { 'Initial Patient Acuity': 'INITIALPATIENTACUITYID', 'Final Patient Acuity': 'FINALPATIENTACUITYID' };
  function acuityField(label) {
    // ESO marks every field with its ref; the click indicator inside opens the picker
    const f = document.querySelector(`eso-field[data-field-ref="${ACUITY_REF[label]}"]`);
    if (f && visible(f) && !onTop(f)) return null;
    if (f && visible(f)) {
      const lab = f.querySelector('label') || f;
      const ctl = f.querySelector('.shelf-click-indicator') || f.querySelector('.field-area') || f;
      return { lab, box: f, ctl };
    }
    const lab = findByText('label, span, div, p, legend', label, { notInShelf: true });
    if (!lab) return null;
    // the field block: nearest ancestor that is wide and holds a picker control
    let box = lab.parentElement;
    for (let i = 0; box && i < 5; box = box.parentElement, i++) {
      const r = box.getBoundingClientRect();
      if (r.width < 200) continue;
      const ctl = Array.from(box.querySelectorAll('[ng-click], button, a, [class*="icon" i], [class*="list" i]')).find(c => c !== lab && !c.contains(lab) && visible(c));
      if (ctl) return { lab, box, ctl };
    }
    return null;
  }
  function layoutAcuity() {
    const run = currentRun();
    if (settings.quickAcuity === false || !run || run.locked || !onTab('Narrative') || shelfOpen()) { dropQuick('a:'); return; }
    for (const [which, def] of Object.entries(ACUITY)) {
      const f = acuityField(def.label);
      if (!f) { dropQuick('a:' + which); continue; }
      const r = f.lab.getBoundingClientRect();
      const cur = run.lists ? Number(run.lists[def.key]) : null;
      let x = r.right + 14;
      const other = quickEl(`a:${which}:other`, () => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'chip other'; b.textContent = 'Other…'; b.title = 'Open ESO\'s acuity list';
        b.addEventListener('pointerdown', (e) => e.stopPropagation());
        b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (quickBusy) return; const f2 = acuityField(def.label); if (f2) f2.ctl.click(); });
        return b;
      });
      for (const [colour, [name, id]] of Object.entries(def.items)) {
        const sw = quickEl(`a:${which}:${colour}`, () => {
          const b = document.createElement('button'); b.type = 'button'; b.className = 'sw ' + colour; b.title = name;
          b.addEventListener('pointerdown', (e) => e.stopPropagation());
          b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); pickAcuity(which, name); });
          return b;
        });
        sw.classList.toggle('cur', cur === id);
        sw.classList.toggle('busy', quickBusy);
        sw.style.left = Math.round(x) + 'px';
        sw.style.top = Math.round(r.top + (r.height - 26) / 2) + 'px';
        x += 34 + 8;
      }
      other.style.left = Math.round(x + 4) + 'px';
      other.style.top = Math.round(r.top + (r.height - 28) / 2) + 'px';
    }
  }
  async function pickAcuity(which, name) {
    if (quickBusy) return;
    const def = ACUITY[which];
    quickBusy = true; layoutAcuity();
    try {
      const f = acuityField(def.label);
      if (!f) throw new Error(def.label + ' not found on the page');
      f.ctl.click();
      let shelf = await until(() => Array.from(document.querySelectorAll('shelf-panel, eso-single-select-panel')).find(p => visible(p) && Array.from(p.querySelectorAll('li')).some(l => norm(l.textContent).toUpperCase().includes(name.toUpperCase()))), 4000);
      if (!shelf) { f.box.click(); shelf = await until(() => Array.from(document.querySelectorAll('shelf-panel, eso-single-select-panel')).find(p => visible(p) && Array.from(p.querySelectorAll('li')).some(l => norm(l.textContent).toUpperCase().includes(name.toUpperCase()))), 3000); }
      if (!shelf) throw new Error('the acuity list did not open');
      const li = Array.from(shelf.querySelectorAll('li')).find(l => visible(l) && norm((l.querySelector('.label-container > div') || l).textContent).toUpperCase() === name.toUpperCase());
      if (!li) throw new Error(name + ' is not in the list');
      (li.querySelector('.label-content') || li).click();
      await wait(150);
      // a single-select list usually closes itself; press OK if it is still open
      if (document.body.contains(shelf) && visible(shelf)) {
        const okBtn = Array.from((shelf.closest('shelf-panel') || shelf).querySelectorAll('header button')).find(b => /^OK$/i.test(norm(b.textContent)));
        if (okBtn) okBtn.click();
        await until(() => !document.body.contains(shelf) || !visible(shelf), 3000);
      }
    } catch (e) {
      quickBusy = false; layoutAcuity();
      alert('ESO Save: could not set the acuity. ' + (e && e.message ? e.message : ''));
      return;
    }
    quickBusy = false; layoutAcuity();
  }
  // ---- delays: one button above the delay fields presses ESO's own "None/No Delay" on each empty one
  const DELAY_REFS = ['DISPATCHDELAYS', 'RESPONSEDELAYS', 'SCENEDELAYS', 'TRANSPORTDELAYS', 'TURNAROUNDDELAYS'];
  const delayField = (ref) => { const f = document.querySelector(`eso-field[data-field-ref="${ref}"]`); return f && visible(f) && onTop(f) ? f : null; };
  const delayEmpty = (f) => { const v = f.querySelector('.display-value'); return !v || !norm(v.textContent); };
  let delaysDoneAt = 0;
  function layoutDelays() {
    const run = currentRun();
    const first = settings.quickDelays === false || !run || run.locked || !onTab('Incident') || shelfOpen() ? null : delayField(DELAY_REFS[0]);
    if (!first) { dropQuick('d:'); return; }
    const fields = DELAY_REFS.map(delayField).filter(Boolean);
    const empty = fields.filter(delayEmpty).length;
    if (!empty && Date.now() - delaysDoneAt > 2500) { dropQuick('d:'); return; }
    const r = first.getBoundingClientRect();
    const btn = quickEl('d:all', () => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'allnone'; b.dataset.group = 'delays'; b.title = 'Press None/No Delay on every delay field that is still empty';
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); allNoDelay(); });
      return b;
    });
    const done = !empty;
    btn.classList.toggle('done', done);
    btn.textContent = done ? '✓ All: None/No Delay' : `All: None/No Delay${empty < fields.length ? ` (${empty} left)` : ''}`;
    btn.style.visibility = 'hidden'; btn.style.display = 'block';
    const w = btn.getBoundingClientRect().width || 160;
    btn.style.left = Math.round(r.right - w) + 'px';
    btn.style.top = Math.round(r.top - 36) + 'px';
    btn.style.visibility = '';
  }
  async function allNoDelay() {
    if (quickBusy) return;
    quickBusy = true;
    let pressed = 0;
    try {
      for (const ref of DELAY_REFS) {
        const f = delayField(ref);
        if (!f || !delayEmpty(f)) continue;
        const none = f.querySelector('button.none-or-pn-btn');
        if (!none) continue;
        none.click(); pressed++;
        await wait(120);
      }
    } finally { quickBusy = false; delaysDoneAt = Date.now(); layoutDelays(); }
    if (!pressed) return;
  }
  // ---- facilities: chips under the Predefined/Address pills of the Scene and Destination locations.
  // A tap selects Predefined, sets the type to match the facility, then picks the name.
  const FACILITY_GROUPS = {
    sending: { setting: 'facilitySending', model: 'vm.scene', typeRef: 'DISPATCHPREDEFINEDLOCATIONTYPEID', nameRef: 'DISPATCHPREDEFINEDLOCATIONID', typeList: 'locationTypes' },
    destination: { setting: 'facilityDestination', model: 'vm.destination', typeRef: 'DESTINATIONPREDEFINEDLOCATIONTYPEID', nameRef: 'DESTINATIONPREDEFINEDLOCATIONID', typeList: 'destinationTypes' },
  };
  function locationBlock(g) {
    const loc = Array.from(document.querySelectorAll('eso-location')).find(l => (l.getAttribute('view-model') || '') === g.model && visible(l));
    if (!loc || !onTop(loc)) return null;
    const pills = loc.querySelector('.button-group');
    const pill = pills ? Array.from(pills.querySelectorAll('button')).find(b => /^Predefined$/i.test(norm(b.textContent))) : null;
    return { loc, pills, pill };
  }
  // What ESO calls this kind of place: on the Scene side its location type, on the Destination
  // side the destination type that maps to it. From the type tables of the last bundle seen.
  function typeNameFor(list, typeId) {
    const t = facilityTypes || facilities;
    if (!t || !typeId) return null;
    if (list === 'locationTypes') { const x = (t.locationTypes || []).find(x => x.id === typeId); return x ? x.name : null; }
    const x = (t.destinationTypes || []).find(x => x.locationTypeId === typeId); return x ? x.name : null;
  }
  function facilityTypeName(g, fac) {
    // the name kept with the chip when it was chosen, else ESO's tables, else the one id every
    // standard chip shares (Hospital)
    return (g.typeList === 'locationTypes' ? fac.type : fac.destType) || typeNameFor(g.typeList, fac.typeId) || (fac.typeId === 6540 ? 'Hospital' : null);
  }
  function layoutFacilities(gk) {
    const g = FACILITY_GROUPS[gk];
    const run = currentRun();
    const chosen = settings[g.setting] || [];
    const blk = settings.quickFacilities !== false && chosen.length && run && !run.locked && onTab('Incident') && !shelfOpen() ? locationBlock(g) : null;
    if (!blk || !blk.pills) { dropQuick('f:' + gk + ':'); return; }
    const pr = blk.pills.getBoundingClientRect();
    if (!pr.width) { dropQuick('f:' + gk + ':'); return; }
    const nameField = fieldEl(g.nameRef);
    const current = nameField ? norm((nameField.querySelector('.display-value') || nameField).textContent) : '';
    const gap = 6, rowH = 34;
    const lr = blk.loc.getBoundingClientRect();
    const firstField = Array.from(blk.loc.querySelectorAll('eso-field')).find(visible);
    const fr0 = firstField ? firstField.getBoundingClientRect() : lr;
    const left = Math.min(pr.left, fr0.left), right = Math.max(pr.right, fr0.right, lr.right - 8);
    let x = left, y = pr.bottom + 8, row = 0;
    void quickSheet();
    for (const fac of chosen) {
      const chip = quickEl(`f:${gk}:${fac.id}`, () => {
        const c = document.createElement('button'); c.type = 'button'; c.className = 'chip' + (fac.id === 'other' ? ' other' : ''); c.textContent = fac.label || fac.name; c.title = fac.name; c.dataset.group = 'fac-' + gk;
        c.addEventListener('pointerdown', (e) => e.stopPropagation());
        c.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (fac.id === 'other') openFacilityList(gk); else pickFacility(gk, fac); });
        return c;
      });
      chip.classList.toggle('added', fac.id !== 'other' && current.toUpperCase() === fac.name.toUpperCase());
      chip.classList.toggle('busy', quickBusy);
      chip.style.display = 'block'; chip.style.visibility = 'hidden';
      { const sh = sheetFor(`f:${gk}:${fac.id}`); if (chip.parentNode !== sh) sh.appendChild(chip); }
      const w = chip.getBoundingClientRect().width || 120;
      if (x + w > right && x > left) { row++; x = left; y = pr.bottom + 8 + row * rowH; }
      chip.style.left = Math.round(x) + 'px'; chip.style.top = Math.round(y) + 'px';
      chip.style.visibility = '';
      x += w + gap;
    }
    const need = (row + 1) * rowH + 6;
    if (blk.pills.style.marginBottom !== need + 'px') blk.pills.style.marginBottom = need + 'px';
  }
  const rowLabel = (l) => norm((l.querySelector('.label-container > div, .label-container div') || l).textContent).toUpperCase();
  const findRow = (shelf, name) => Array.from(shelf.querySelectorAll('li')).find(l => visible(l) && rowLabel(l) === name.toUpperCase());
  // The row named exactly this, in an open list. The row is taken straight from the list when
  // it is there (the usual case: a tap, a click, done); only a list too long to show it all gets
  // the name typed into its search box first.
  async function pickRow(shelf, name) {
    let li = findRow(shelf, name) || await until(() => findRow(shelf, name), 250);
    if (li) return li;
    const input = shelf.querySelector('eso-search-input input, input[type=text]');
    if (!input) return null;
    input.focus(); input.value = name; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
    li = await until(() => findRow(shelf, name), 3000);
    return li;
  }
  async function clearSearch(shelf) {
    const input = shelf.querySelector('eso-search-input input, input[type=text]');
    if (input && input.value) { input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); await wait(30); }
  }
  const closed = (shelf) => !document.body.contains(shelf) || !visible(shelf);
  async function pickSingle(field, name) {
    // open a single-select field's picker and choose the item named exactly this
    openPicker(field);
    const shelf = await until(() => Array.from(document.querySelectorAll('shelf-panel')).find(visible), 4000);
    if (!shelf) throw new Error('the list did not open');
    const li = await pickRow(shelf, name);
    if (!li) throw new Error(`"${name}" is not in the list`);
    (li.querySelector('.label-content') || li).click();
    // a single-select list closes itself; a multi-select one waits for OK
    if (!await until(() => closed(shelf), 300)) {
      await clearSearch(shelf);
      const okBtn = Array.from(shelf.querySelectorAll('header button, button')).find(b => /^OK$/i.test(norm(b.textContent)));
      if (okBtn) okBtn.click();
      await until(() => closed(shelf), 3000);
    }
  }
  async function openFacilityList(gk) {
    if (quickBusy) return;
    const g = FACILITY_GROUPS[gk];
    const blk = locationBlock(g); if (!blk) return;
    if (blk.pill && !blk.pill.classList.contains('selected')) blk.pill.click();
    const name = await until(() => fieldEl(g.nameRef), 2000);
    const f = name && !name.hasAttribute('disabled') ? name : fieldEl(g.typeRef);
    openPicker(f);
  }
  async function pickFacility(gk, fac) {
    if (quickBusy) return;
    const g = FACILITY_GROUPS[gk];
    quickBusy = true; layoutFacilities(gk);
    try {
      const blk = locationBlock(g);
      if (!blk) throw new Error('the location section was not found');
      lateVeil('Setting the facility…', fac.name);
      if (blk.pill && !blk.pill.classList.contains('selected')) { blk.pill.click(); }
      const typeField = await until(() => fieldEl(g.typeRef), 3000);
      if (!typeField) throw new Error('the Predefined fields did not appear');
      const typeName = facilityTypeName(g, fac);
      if (!typeName) throw new Error(`ESO's list does not say what kind of place ${fac.name} is. Remove it in Settings and add it again with a run open.`);
      const curType = norm((typeField.querySelector('.display-value') || typeField).textContent);
      if (curType.toUpperCase() !== typeName.toUpperCase()) {
        const qp = Array.from(typeField.querySelectorAll('.quick-picks button')).find(b => visible(b) && norm(b.textContent).toUpperCase() === typeName.toUpperCase());
        if (qp) qp.click();
        const ok = qp && await until(() => norm((typeField.querySelector('.display-value') || typeField).textContent).toUpperCase() === typeName.toUpperCase(), 1500, 60);
        if (!ok) await pickSingle(typeField, typeName);
      }
      const nameField = await until(() => { const f = fieldEl(g.nameRef); return f && !f.hasAttribute('disabled') ? f : null; }, 4000);
      if (!nameField) throw new Error('the name field is not ready');
      await pickSingle(nameField, fac.name);
    } catch (e) {
      endVeil(); quickBusy = false; layoutFacilities(gk);
      alert('ESO Save: could not set the facility. ' + (e && e.message ? e.message : ''));
      return;
    }
    endVeil(); quickBusy = false; layoutFacilities(gk);
  }
  // ---- assessments: "All normal" opens ESO's own Quick Ax for that assessment and presses
  // No Abnormalities on every category still unset, then OK; "A&Ox4" opens Mental Status and
  // presses ESO's Alert and Oriented x4.
  const NORMAL_RE = /^(No Abnormalities|Normal Baseline( For Patient)?)$/i;
  function layoutAssess() {
    const run = currentRun();
    const ok = settings.quickAssess !== false && run && !run.locked && onTab('Assessments') && !shelfOpen();
    const records = ok ? Array.from(document.querySelectorAll('assessment-record')).filter(r => visible(r) && onTop(r)) : [];
    const keep = new Set();
    records.forEach((rec, i) => {
      const id = rec.getAttribute('data-item-id') || String(i);
      const anchor = rec.querySelector('.ax-edit-buttons') || rec.querySelector('header');
      if (!anchor) return;
      const ar = anchor.getBoundingClientRect();
      if (!ar.width) return;
      // done when every category row of the record shows the No Abnormalities check
      const rows = Array.from(rec.querySelectorAll('.assessment-summary')).filter(r => !/Neonatal/i.test(r.textContent));
      const normal = rows.length && rows.every(r => r.querySelector('.no-abnormalities-or-not-assessed .assess-circle-check-bg, .no-abnormalities-or-not-assessed.assess-circle-check-bg'));
      const defs = [['all', normal ? '✓ Normal' : 'Normal', 'Press No Abnormalities on every category of this assessment (ESO\'s Quick Ax), then OK'], ['ao', 'A&Ox4', 'Open Mental Status and press Alert and Oriented x4'], ['copy', 'Copy', 'Enter this assessment again as a new one with the current time: every finding and comment the same']];
      let right = ar.left - 10;
      for (const [k, text, title] of defs.reverse()) {
        const key = `x:${id}:${k}`; keep.add(key);
        const b = quickEl(key, () => {
          const el = document.createElement('button'); el.type = 'button'; el.className = 'allnone'; el.dataset.group = 'assess-' + k;
          el.addEventListener('pointerdown', (e) => e.stopPropagation());
          el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (k === 'all') assessAllNormal(rec); else if (k === 'copy') copyAssessment(rec); else assessAOx4(rec); });
          return el;
        });
        b.textContent = text; b.title = title;
        b.classList.toggle('done', k === 'all' && !!normal);
        b.classList.toggle('busy', quickBusy);
        b.style.visibility = 'hidden'; b.style.display = 'block';
        const w = b.getBoundingClientRect().width || 100;
        b.style.left = Math.round(right - w) + 'px';
        b.style.top = Math.round(ar.top + (ar.height - 30) / 2) + 'px';
        b.style.visibility = '';
        right -= w + 8;
      }
    });
    for (const [k, el] of quickEls) if (k.startsWith('x:') && !keep.has(k)) { el.remove(); quickEls.delete(k); }
  }
  async function confirmIfAsked() {
    // ESO asks "Change assessment?" when a category already has findings; answer it
    const dlg = await until(() => Array.from(document.querySelectorAll('eso-modal-dialog, .eso-modal-dialog')).find(visible), 250, 50);
    if (!dlg) return;
    const ok = Array.from(dlg.querySelectorAll('button')).find(b => /change assessment|^ok$|^yes$/i.test(norm(b.textContent)));
    if (ok) { ok.click(); await until(() => !document.body.contains(dlg) || !visible(dlg), 2000); }
  }
  async function assessAllNormal(rec) {
    if (quickBusy) return;
    quickBusy = true; layoutAssess();
    try {
      const qa = rec.querySelector('button.quick-assess');
      if (!qa) throw new Error('this assessment has no Quick Ax button');
      showVeilMessage('Setting every category to No Abnormalities…', 'through ESO\'s Quick Ax');
      qa.click();
      const shelf = await until(() => Array.from(document.querySelectorAll('shelf-panel')).find(p => visible(p) && p.querySelector('.categories .category')), 5000);
      if (!shelf) throw new Error('Quick Ax did not open');
      for (const cat of Array.from(shelf.querySelectorAll('.categories .category'))) {
        const name = norm((cat.querySelector('header') || cat).textContent).replace(/Assess$/i, '').trim();
        if (/neonatal/i.test(name)) continue;
        const btn = Array.from(cat.querySelectorAll('button.radio-btn')).find(b => NORMAL_RE.test(norm(b.textContent)));
        if (!btn || btn.classList.contains('selected')) continue;
        btn.click();
        await confirmIfAsked();
        await wait(60);
      }
      const okBtn = Array.from(shelf.querySelectorAll('header button, button')).find(b => /^OK$/i.test(norm(b.textContent)));
      if (!okBtn) throw new Error('no OK button');
      okBtn.click();
      await until(() => !document.body.contains(shelf) || !visible(shelf), 4000);
    } catch (e) {
      hideVeil(); quickBusy = false; layoutAssess();
      alert('ESO Save: could not set the assessment. ' + (e && e.message ? e.message : ''));
      return;
    }
    hideVeil(); quickBusy = false; setTimeout(layoutAssess, 300);
  }
  async function assessAOx4(rec) {
    if (quickBusy) return;
    quickBusy = true; layoutAssess();
    try {
      const row = Array.from(rec.querySelectorAll('.assessment-summary')).find(r => /Mental Status/i.test(r.textContent));
      if (!row) throw new Error('Mental Status row not found');
      showVeilMessage('Setting Alert and Oriented x4…', 'in ESO\'s Mental Status section');
      row.click();
      const btn = await until(() => Array.from(document.querySelectorAll('shelf-panel button.radio-btn')).find(b => visible(b) && /Alert and Oriented x4/i.test(norm(b.textContent))), 5000);
      if (!btn) throw new Error('the Mental Status section did not open');
      if (!btn.classList.contains('selected')) { btn.click(); await confirmIfAsked(); await wait(80); }
      const shelf = btn.closest('shelf-panel');
      const okBtn = Array.from(shelf.querySelectorAll('header button, button')).find(b => /^OK$/i.test(norm(b.textContent)));
      if (!okBtn) throw new Error('no OK button');
      okBtn.click();
      await until(() => !document.body.contains(shelf) || !visible(shelf), 4000);
    } catch (e) {
      hideVeil(); quickBusy = false; layoutAssess();
      alert('ESO Save: could not set orientation. ' + (e && e.message ? e.message : ''));
      return;
    }
    hideVeil(); quickBusy = false; setTimeout(layoutAssess, 300);
  }
  // ---- dispositions: one button sets the whole set the way the crew would, then outlines in red
  // whatever ESO still needs (Transport Mode, Reason for Refusal) until it is answered.
  const fieldValue = (ref) => { const f = fieldEl(ref); if (!f) return null; const v = f.querySelector('.display-value'); return norm(v ? v.textContent : ''); };
  const fieldReady = (ref) => { const f = fieldEl(ref); return f && !f.hasAttribute('disabled') ? f : null; };
  // Tick or untick one item of a multi-select field through its picker, by the row's own check
  // mark, so the only item in the field can be taken out as well as the first of several.
  async function toggleMulti(ref, fullName, on) {
    const f = await until(() => fieldReady(ref), 3000);
    if (!f) return false;
    openPicker(f);
    const shelf = await until(() => Array.from(document.querySelectorAll('shelf-panel')).find(visible), 4000);
    if (!shelf) throw new Error('the list did not open');
    const li = await pickRow(shelf, fullName);
    if (!li) throw new Error(`"${fullName}" is not in the list`);
    const ticked = () => { const m = li.querySelector('check-mark'); return !!(m && m.classList.contains('selected')); };
    if (ticked() !== on) {
      (li.querySelector('.label-content') || li).click();
      await until(() => ticked() === on, 1500);
    }
    await clearSearch(shelf);
    const okBtn = Array.from(shelf.querySelectorAll('header button, button')).find(b => /^OK$/i.test(norm(b.textContent)));
    if (okBtn) okBtn.click(); else throw new Error('no OK button');
    await until(() => closed(shelf), 3000);
    return true;
  }
  // Set a single-select field: ESO's own quick-pick button when it has one, else its picker.
  async function setSingle(ref, fullName, quickLabel) {
    const f = await until(() => fieldReady(ref), 3000);
    if (!f) return false; // not on the page or not applicable for this disposition
    if (norm(fieldValue(ref)).toUpperCase() === fullName.toUpperCase()) return true;
    const qp = quickLabel ? Array.from(f.querySelectorAll('.quick-picks button')).find(b => norm(b.textContent).toUpperCase() === quickLabel.toUpperCase()) : null;
    if (qp) {
      qp.click();
      if (await until(() => norm(fieldValue(ref)).toUpperCase() === fullName.toUpperCase() || (fieldValue(ref) || '').toUpperCase().includes(quickLabel.toUpperCase()), 1200, 60)) return true;
    }
    await pickSingle(f, fullName);
    return true;
  }
  const DISPO = {
    als: { text: 'Transported ALS YOUR TRUCK', steps: [['UNITDISPOSITIONITEMID', 'Patient Contact Made'], ['PATIENTEVALUATIONCAREDISPOSITIONITEMID', 'Patient Evaluated and Care Provided'], ['CREWDISPOSITIONITEMID', 'Initiated and Continued Primary Care'], ['TRANSPORTDISPOSITIONITEMID', 'Transport by This EMS Unit (This Crew Only)'], ['LEVELOFSERVICEID', 'Advanced Life Support', 'ALS']], needs: ['TRANSPORTMODEID'] },
    bls: { text: 'Transported BLS YOUR TRUCK', steps: [['UNITDISPOSITIONITEMID', 'Patient Contact Made'], ['PATIENTEVALUATIONCAREDISPOSITIONITEMID', 'Patient Evaluated and Care Provided'], ['CREWDISPOSITIONITEMID', 'Initiated and Continued Primary Care'], ['TRANSPORTDISPOSITIONITEMID', 'Transport by This EMS Unit (This Crew Only)'], ['LEVELOFSERVICEID', 'Basic Life Support', 'BLS']], needs: ['TRANSPORTMODEID'] },
    /* an intercept where this crew's member rode in on the other truck (the owner, 2026-12-14): the other unit transported */
    intercept: { text: 'Intercept, rode OTHER TRUCK', steps: [['UNITDISPOSITIONITEMID', 'Patient Contact Made'], ['PATIENTEVALUATIONCAREDISPOSITIONITEMID', 'Patient Evaluated and Care Provided'], ['CREWDISPOSITIONITEMID', 'Assumed Primary Care from Another EMS Crew'], ['TRANSPORTDISPOSITIONITEMID', 'Transport by Another EMS Unit/Agency, with a Member of this Crew'], ['LEVELOFSERVICEID', 'Advanced Life Support', 'ALS']], needs: [] },
    refusal: { text: 'Refusal', steps: [['UNITDISPOSITIONITEMID', 'Patient Contact Made'], ['PATIENTEVALUATIONCAREDISPOSITIONITEMID', 'Patient Evaluated and Refused Care'], ['CREWDISPOSITIONITEMID', 'Back in Service, Care or Support Services Refused'], ['TRANSPORTDISPOSITIONITEMID', 'No Transport']], needs: ['REFUSALRELEASEITEMIDS'] },
    prior: { text: 'Canceled (Prior)', steps: [['UNITDISPOSITIONITEMID', 'Canceled Prior to Arrival at Scene'], ['CREWDISPOSITIONITEMID', 'Back in Service, No Care or Support Services Required']], needs: [] },
    scene: { text: 'Canceled (Scene)', steps: [['UNITDISPOSITIONITEMID', 'Canceled on Scene'], ['CREWDISPOSITIONITEMID', 'Back in Service, No Care or Support Services Required']], needs: [] },
  };
  const needs = new Map(); // ref -> message, outlined until the field has a value
  let needsRun = null;
  function layoutDisposition() {
    const run = currentRun();
    const first = settings.quickDisposition === false || !run || run.locked || !onTab('Incident') || shelfOpen() ? null : fieldEl('UNITDISPOSITIONITEMID');
    if (!first) { dropQuick('dp:'); return; }
    const r = first.getBoundingClientRect();
    if (!r.width) { dropQuick('dp:'); return; }
    const els = [];
    for (const [k, d] of [...Object.entries(DISPO), ['other', { text: 'Other…', steps: [], other: true }]]) {
      const b = quickEl('dp:' + k, () => {
        const el = document.createElement('button'); el.type = 'button'; el.className = 'allnone' + (d.other ? ' other' : ''); el.dataset.group = 'dispo-' + k; el.textContent = d.text; el.title = d.other ? 'Open ESO\'s Unit Disposition list' : d.steps.map(s => s[1]).join(' · ');
        el.addEventListener('pointerdown', (e) => e.stopPropagation());
        el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (d.other) { if (!quickBusy) openPicker(fieldEl('UNITDISPOSITIONITEMID')); } else runDisposition(k); });
        return el;
      });
      b.classList.toggle('busy', quickBusy);
      b.style.visibility = 'hidden'; b.style.display = 'block';
      els.push(b);
    }
    placeRows(first, els, 8);
  }
  async function runDisposition(k) {
    if (quickBusy) return;
    const d = DISPO[k];
    quickBusy = true; layoutDisposition();
    try {
      lateVeil(d.text, d.steps.map(s => s[1]).join(', '));
      for (const [ref, name, quick] of d.steps) { await setSingle(ref, name, quick); await wait(60); }
      for (const ref of d.needs) needs.set(ref, ref === 'TRANSPORTMODEID' ? 'Transport Mode needed' : 'Reason needed');
    } catch (e) {
      endVeil(); quickBusy = false; layoutDisposition();
      alert('ESO Save: could not finish the disposition. ' + (e && e.message ? e.message : '') + ' Check the fields and finish by hand.');
      return;
    }
    endVeil(); quickBusy = false; layoutDisposition(); layoutNeeds();
  }
  // ---- response mode to scene: Emergent / Non-Emergent / Other… above the field, one tap even
  // once the field is set (ESO's own quick-picks only show while it is empty)
  // Rows of one-tap choices above a single-select field, one tap even once the field is set (ESO's
  // own quick-picks only show while it is empty). [label, ESO's full name, ESO quick-pick label]
  const IMPRESSIONS = [['Chest Pain', 'Chest Pain / Discomfort'], ['SOB', 'Shortness of breath'], ['Abd Pain', 'Abdominal Pain'], ['AMS', 'Altered Mental Status'], ['Weakness', 'Generalized Weakness'],
    ['Syncope', 'Syncope / Fainting'], ['Seizure', 'Seizures without status epilepticus'], ['Injury', 'Injury'], ['Stroke', 'Stroke'], ['No Complaint', 'No Complaints or Injury/Illness Noted']];
  const SINGLE_ROWS = {
    // Where ESO shows its own quick-picks (and its own Other), the row carries only what ESO does
    // not: no repeat of ESO's buttons and no Other… of its own.
    runtype: { setting: 'quickIncident', ref: 'RUNTYPEID', what: 'Run Type', noOther: true, items: [['Hosp-Hosp', 'Hospital-to-Hospital Transfer'], ['Mutual Aid', 'Emergency Response (Mutual Aid)'], ['Hosp-NonHosp', 'Hospital to Non-Hospital Facility Transfer'], ['NonHosp-Hosp', 'Non-Hospital Facility to Hospital Transfer']] },
    mutual: { setting: 'quickIncident', ref: 'MUTUALAIDID', what: 'Mutual Aid', noOther: true, items: [['Given', 'Mutual Aid Given'], ['Received', 'Mutual Aid Received'], ['No Unit Available', 'No Unit Available']] },
    emd: { setting: 'quickIncident', ref: 'EMDCOMPLAINTID', what: 'EMD Complaint', noOther: true, items: [['Abd Pain', 'Abdominal Pain/Problems'], ['AMS', 'Altered Mental Status'], ['Allergic', 'Allergic Reaction/Stings'], ['Assault', 'Assault'], ['Chest Pain', 'Chest Pain (Non-Traumatic)'], ['Cardiac Arrest', 'Cardiac Arrest/Death'], ['Diabetic', 'Diabetic Problem'], ['Falls', 'Falls'], ['Hemorrhage/Lac', 'Hemorrhage/Laceration'], ['Medical Alarm', 'Medical Alarm'], ['Overdose', 'Overdose/Poisoning/Ingestion'], ['Pregnancy', 'Pregnancy/Childbirth'], ['Psych', 'Psychiatric Problem/Abnormal Behavior/Suicide Attempt'], ['Seizure', 'Convulsions/Seizure'], ['Stroke', 'Stroke/CVA']] },
    reqby: { setting: 'quickIncident', ref: 'REQUESTEDBYITEMID', what: 'Requested By', noOther: true, items: [['Physician', 'Physician'], ['Law Enforcement', 'Law Enforcement'], ['Fire Dept', 'Fire Department'], ['Other Healthcare', 'Other Healthcare Provider']] },
    // Location Type under Scene and Destination Type under Destination, whichever address mode
    // is showing. ESO's own quick-picks are agency-configured, so `hideShown` leaves out any chip
    // ESO is already showing for the field (a chip only appears where ESO's row lacks it).
    scenetype: { setting: 'quickFacilities', ref: 'DISPATCHPREDEFINEDLOCATIONTYPEID', what: 'Location Type', noOther: true, hideShown: true, items: [['Nursing Home', 'Nursing home', 'Nursing home'], ['Other Place', 'Other Specified Place', 'Other Specified Place']] },
    scenetypeman: { setting: 'quickFacilities', ref: 'DISPATCHMANUALLOCATIONTYPEID', what: 'Location Type', noOther: true, hideShown: true, items: [['Nursing Home', 'Nursing home', 'Nursing home'], ['Other Place', 'Other Specified Place', 'Other Specified Place']] },
    desttype: { setting: 'quickFacilities', ref: 'DESTINATIONPREDEFINEDLOCATIONTYPEID', what: 'Destination Type', noOther: true, hideShown: true, items: [['Nursing Home', 'Nursing Home', 'Nursing Home'], ['Other (Not Listed)', 'Other (Not Listed)', 'Other (Not Listed)']] },
    desttypeman: { setting: 'quickFacilities', ref: 'DESTINATIONMANUALLOCATIONTYPEID', what: 'Destination Type', noOther: true, hideShown: true, items: [['Nursing Home', 'Nursing Home', 'Nursing Home'], ['Other (Not Listed)', 'Other (Not Listed)', 'Other (Not Listed)']] },
    // Narrative tab. The ten impressions a rural service sees most; the secondary list carries the
    // same names.
    primary: { setting: 'quickNarrative', tab: 'Narrative', ref: 'PRIMARYIMPRESSIONID', what: 'Primary Impression', items: IMPRESSIONS },
    secondary: { setting: 'quickNarrative', tab: 'Narrative', ref: 'SECONDARYIMPRESSIONID', what: 'Secondary Impression', items: IMPRESSIONS },
    care: { setting: 'quickNarrative', tab: 'Narrative', ref: 'PROVIDEDCARELEVELID', what: 'Provided Care Level', items: [['ALS Paramedic', 'ALS - Paramedic'], ['BLS', 'BLS - All Levels']] },
    units: { setting: 'quickNarrative', tab: 'Narrative', ref: 'CHIEFTIMEUNITSOFCOMPLAINTDURATION', what: 'Duration Unit', items: [['Minutes', 'Minutes'], ['Hours', 'Hours'], ['Days', 'Days']] },
    // Chief Complaint System: ESO shows Global/General, Musculoskeletal/Skin, Cardiovascular and Other itself
    system: { setting: 'quickNarrative', tab: 'Narrative', ref: 'CHIEFCOMPLAINTORGANSYSTEMID', what: 'Chief Complaint System', noOther: true, items: [['Psych', 'Behavioral/Psychiatric'], ['Neuro', 'CNS/Neuro'], ['GI', 'GI'], ['Immune', 'Lymphatic/Immune'], ['Reproductive', 'Reproductive'], ['Pulmonary', 'Pulmonary'], ['Renal', 'Renal']] },
    barriers: { setting: 'quickNarrative', tab: 'Narrative', ref: 'BARRIERSTOCAREIDS', multi: true, what: 'Barriers to Care', noOther: true, hideShown: true, items: [['Alcohol Suspected', 'Alcohol Use, Suspected'], ['Drug Suspected', 'Drug Use, Suspected'], ['Obesity', 'Obesity'], ['Language', 'Language'], ['Psych Impaired', 'Psychologically Impaired']] },
    alcohol: { setting: 'quickNarrative', tab: 'Narrative', ref: 'ALCOHOLDRUGUSAGEIDS', multi: true, what: 'Alcohol/Drugs', noOther: true, hideShown: true, items: [['Smell of Alcohol', 'Smell of Alcohol on Breath'], ['Admits Alcohol', 'Patient Admits to Alcohol Use', 'Patient Admits to Alcohol Use'], ['Admits Drug', 'Patient Admits to Drug Use', 'Patient Admits to Drug Use']] },
    anatomic: { setting: 'quickNarrative', tab: 'Narrative', ref: 'CHIEFCOMPLAINTANATOMICLOCATIONID', what: 'Anatomic Location', noOther: true, items: [['Head', 'Head'], ['Neck', 'Neck'], ['Chest', 'Chest'], ['Abd', 'Abdomen'], ['Back', 'Back'], ['Upper Ext', 'Extremity-Upper'], ['Lower Ext', 'Extremity-Lower'], ['Genitalia', 'Genitalia'], ['General', 'General/Global']] },
    // Patient tab
    race: { setting: 'quickPatient', tab: 'Patient', ref: 'PATIENTRACEIDS', multi: true, what: 'Race', noOther: true, items: [['White', 'White', 'White'], ['Black', 'Black or African American', 'Black'], ['Asian', 'Asian'], ['Latino', 'Hispanic or Latino'], ['Am Indian', 'American Indian or Alaska Native'], ['Mid East', 'Middle Eastern or North African'], ['Pac Islander', 'Native Hawaiian or Other Pacific Islander']] },
  };
  function layoutSingleRows() {
    const run = currentRun();
    for (const [rk, row] of Object.entries(SINGLE_ROWS)) {
      const f = settings[row.setting] === false || !run || run.locked || !onTab(row.tab || 'Incident') || shelfOpen() ? null : fieldReady(row.ref);
      if (!f) { dropQuick(`sr:${rk}:`); continue; }
      const r = f.getBoundingClientRect();
      if (!r.width) { dropQuick(`sr:${rk}:`); continue; }
      const curText = norm(fieldValue(row.ref) || '').toUpperCase(); const cur = { includes: (name) => curText.includes(name) };
      const esoShows = row.hideShown ? new Set(Array.from(f.querySelectorAll('.quick-picks button')).filter(visible).map(b => norm(b.textContent).toUpperCase())) : null;
      const items = row.items.map((it, i) => [String(i), ...it]).filter(([, , full, quick]) => !esoShows || !(esoShows.has(String(full).toUpperCase()) || (quick && esoShows.has(String(quick).toUpperCase()))));
      for (const [k] of row.items.map((it, i) => [String(i)])) if (!items.some(x => x[0] === k)) dropQuick(`sr:${rk}:${k}`);
      if (!items.length) { dropQuick(`sr:${rk}:`); continue; }
      const entries = [...items, ...(row.noOther ? [] : [['other', 'Other…', null, null]])];
      // measure, wrap within the field width, then place the rows above the field
      const els = entries.map(([k, text, full, quick]) => {
        const b = quickEl(`sr:${rk}:${k}`, () => {
          const el = document.createElement('button'); el.type = 'button'; el.className = 'chip' + (k === 'other' ? ' other' : ''); el.dataset.group = 'sr-' + rk; el.textContent = text; el.title = k === 'other' ? `Open ESO's ${row.what} list` : `${row.what}: ${full}`;
          el.addEventListener('pointerdown', (e) => e.stopPropagation());
          el.addEventListener('click', async (e) => {
            e.preventDefault(); e.stopPropagation();
            if (quickBusy) return;
            const f2 = fieldEl(row.ref); if (!f2) return;
            if (k === 'other') { openPicker(f2); return; }
            quickBusy = true; layoutSingleRows();
            const wasOn = row.multi && b.classList.contains('added');
            lateVeil(wasOn ? 'Taking it out in ESO…' : 'Setting it in ESO…', `${row.what}: ${full}`);
            try { if (row.multi) await toggleMulti(row.ref, full, !wasOn); else await setSingle(row.ref, full, quick); } catch (err) { alert(`ESO Save: could not ${wasOn ? 'take out' : 'set'} ${row.what}. ` + (err && err.message ? err.message : '')); }
            endVeil(); quickBusy = false; layoutSingleRows();
          });
          return el;
        });
        b.classList.toggle('added', k !== 'other' && !!full && cur.includes(full.toUpperCase()));
        b.classList.toggle('busy', quickBusy);
        b.style.display = 'block'; b.style.visibility = 'hidden';
        return b;
      });
      placeRows(f, els);
    }
  }
  function layoutNeeds() {
    const run = currentRun();
    if (!run || !onTab('Incident') || shelfOpen()) { dropQuick('nd:'); return; }
    if (needsRun !== run.recordId) { needs.clear(); needsRun = run.recordId; } // another run: its own answers
    for (const [ref, msg] of needs) {
      const f = fieldEl(ref);
      const v = f ? f.querySelector('.display-value') : null;
      const filled = v && norm(v.textContent);
      if (!f) { dropQuick('nd:' + ref); continue; } // off screen for the moment (a tab hop): still owed
      if (filled) { needs.delete(ref); dropQuick('nd:' + ref); continue; }
      const r = f.getBoundingClientRect();
      const box = quickEl('nd:' + ref, () => { const el = document.createElement('div'); el.className = 'need'; return el; });
      box.dataset.msg = msg;
      box.style.left = Math.round(r.left - 6) + 'px'; box.style.top = Math.round(r.top - 4) + 'px';
      box.style.width = Math.round(r.width + 8) + 'px'; box.style.height = Math.round(r.height + 4) + 'px';
    }
  }

  // ---- auto-fill after a mode is chosen: response mode to scene, and transport mode
  const AUTO = {
    PRIORITYID: {
      match: (v) => /^Emergent$/i.test(v) ? 'e' : /^Non-Emergent$/i.test(v) ? 'n' : /Emergent/i.test(v) ? 'other' : null,
      fill: (kind) => [
        ...(kind === 'e' ? [['RESPONSEMODELIGHTSANDSIRENSUSE', 'Lights and Sirens', 'Lights & Sirens']] : kind === 'n' ? [['RESPONSEMODELIGHTSANDSIRENSUSE', 'No Lights or Sirens', 'No Lights or Sirens']] : []),
        ...(kind === 'e' || kind === 'n' ? [['RESPONSEMODEINTERSECTIONNAVIGATION', 'With Normal Light Patterns', 'With Normal Light Pattern'], ['RESPONSEMODESCHEDULED', 'No (Unscheduled)', 'No'], ['RESPONSEMODESPEED', 'Speed-Normal Traffic', 'Normal Traffic']] : []),
        ['EMDPERFORMEDID', 'No', 'No'],
      ],
    },
    TRANSPORTMODEID: {
      match: (v) => /^Emergent \(Immediate Response\)$/i.test(v) ? 'e' : /^Non-Emergent$/i.test(v) ? 'n' : null,
      fill: (kind) => [['TRANSPORTMODELIGHTSANDSIRENSUSE', kind === 'e' ? 'Lights and Sirens' : 'No Lights or Sirens', kind === 'e' ? 'Lights & Sirens' : 'No Lights or Sirens'], ['TRANSPORTMETHODID', 'Ground-Ambulance', 'Ambulance']],
    },
  };
  const seenMode = {};
  let autoBusy = false;
  function watchModes() {
    if (quickBusy || autoBusy || warming) return; // look again once the buttons and the warm-up are done
    for (const [ref, rule] of Object.entries(AUTO)) {
      if (settings.autoResponse === false || !onTab('Incident')) { delete seenMode[ref]; continue; }
      const v = fieldValue(ref);
      if (v === null) { delete seenMode[ref]; continue; }
      const prev = seenMode[ref];
      seenMode[ref] = v;
      if (prev === undefined || prev === v || !v) continue; // first look, or unchanged, or cleared
      const kind = rule.match(v);
      if (!kind) continue;
      autoFill(rule.fill(kind));
    }
  }
  async function autoFill(steps) {
    if (autoBusy) return;
    autoBusy = true;
    try {
      for (const [ref, name, quick] of steps) {
        const f = await until(() => fieldReady(ref), 2500);
        if (!f || norm(fieldValue(ref))) continue; // only fields still empty
        await setSingle(ref, name, quick);
        await wait(60);
      }
    } catch (e) { /* leave the rest to the crew */ }
    autoBusy = false;
  }
  // Everything in the quick and copy layers scrolls under ESO's banner (the dark top bar and the
  // tab strip) like the page does: the layers are clipped at the banner's bottom edge.
  const tabStrip = {}; // label -> element, found once per view
  function bannerBottom() {
    let b = 0;
    const bar = topBarRect(); if (bar) b = Math.max(b, bar.rect.bottom);
    const s = lastStatus; const label = s ? currentTabLabel(s) : null;
    if (label) {
      if (!tabStrip[label] || !document.contains(tabStrip[label])) tabStrip[label] = tabElement(label);
      let el = tabStrip[label];
      for (let i = 0; el && i < 4; el = el.parentElement, i++) {
        const r = el.getBoundingClientRect();
        if (r.height > 110 || r.height <= 0) break;
        if (r.top < b + 40 && r.bottom > 0) b = Math.max(b, r.bottom);
      }
    }
    return Math.round(b);
  }
  function clipLayers() {
    const b = bannerBottom();
    const clip = b > 0 ? `inset(${b}px 0 0 0)` : '';
    for (const l of [quickLayer, copyLayer]) if (l && l.style.clipPath !== clip) l.style.clipPath = clip;
  }
  // ---- loaded mileage: once the scene and the destination both have an address, ESO's own
  // "Calculate Mileage" button is pressed for the crew, once per pair of addresses
  const mileageTried = {}; // recordId -> the pair of addresses last tried
  let mileageBusy = false;
  function addressReady(loc) {
    // what ESO itself needs before it will geocode: a predefined place, or a typed address with
    // street, city, state and zip
    const val = (f) => { const v = f.querySelector('.display-value'); return f && visible(f) ? norm(v ? v.textContent : '') : ''; };
    const fields = Array.from(loc.querySelectorAll('eso-field[data-field-ref]')).filter(visible);
    const by = (re) => fields.filter(f => re.test(f.dataset.fieldRef)).map(val).find(Boolean) || '';
    const predefined = by(/PREDEFINEDLOCATIONID$/);
    if (predefined) return 'P:' + predefined;
    const street = by(/(ADDRESS1|MANUALADDRESS1|STREET)$/), city = by(/CITY$/), state = by(/STATEID$/), zip = by(/(ZIP|POSTALCODE)$/);
    return street && city && state && zip ? `M:${street}|${city}|${state}|${zip}` : '';
  }
  function watchMileage() {
    const run = currentRun(); const s = lastStatus;
    if (settings.autoMileage === false || !run || run.locked || !s || !s.online || !onTab('Incident') || shelfOpen() || quickBusy || autoBusy || mileageBusy || warming) return;
    const btn = document.getElementById('calcMileage');
    if (!btn || !visible(btn) || (host && host.contains(btn))) return; // no button: the mileage is already there
    if (document.querySelector('eso-modal-dialog')) return;
    const locs = ['vm.scene', 'vm.destination'].map(m => Array.from(document.querySelectorAll('eso-location')).find(l => (l.getAttribute('view-model') || '') === m && visible(l)));
    if (!locs[0] || !locs[1]) return;
    const sig = locs.map(addressReady);
    if (!sig[0] || !sig[1]) return;
    const key = sig.join(' -> ');
    if (mileageTried[run.recordId] === key) return; // this pair was tried already; a change of address tries again
    mileageTried[run.recordId] = key;
    calculateMileage(btn);
  }
  async function calculateMileage(btn) {
    mileageBusy = true;
    try {
      btn.click();
      // ESO shows a "Calculating…" dialog, then either fills the miles in or says why not; a
      // complaint we caused is closed for the crew (nothing else is touched)
      const t0 = Date.now();
      while (Date.now() - t0 < 30000) {
        await wait(150);
        const dlg = Array.from(document.querySelectorAll('eso-modal-dialog')).find(visible);
        if (!dlg) { if (Date.now() - t0 > 1500) break; continue; }
        const title = norm((dlg.querySelector('h1, h2, .title, [data-title]') || dlg).textContent);
        if (/missing address|could not determine|problem calculating/i.test(title)) {
          const ok = Array.from(dlg.querySelectorAll('button')).find(b => /^(OK|Close|Dismiss)$/i.test(norm(b.textContent)));
          if (ok) ok.click();
          break;
        }
      }
    } catch (e) { /* the crew can press the button themselves */ }
    mileageBusy = false;
  }
  // ---- crew roles: every role, shortened, above each crew member (Incident tab). A tap does
  // what a finger would: open the member (Edit), open Roles, tick, OK, OK.
  const CREW_ROLES = [['Lead Scene', 'Lead - At Scene', 14107], ['Lead Trans', 'Lead - Transport', 14108], ['Drv Resp', 'Driver - Response', 14102], ['Drv Trans', 'Driver - Transport', 14103],
    ['Other Scene', 'Other Caregiver - At Scene', 14105], ['Other Trans', 'Other Caregiver - Transport', 14106], ['Other', 'Other', 14104]];
  const crewPend = {}; // member name -> { on: Set, off: Set }
  const crewPending = (name) => (crewPend[name] = crewPend[name] || { on: new Set(), off: new Set() });
  let crewBusy = null;
  function crewRows() {
    return Array.from(document.querySelectorAll('crew-list grid-row, crew-grid grid-row')).filter(r => visible(r) && onTop(r) && r.querySelector('.crew-info .name') && !r.classList.contains('add'));
  }
  const crewName = (row) => norm(row.querySelector('.crew-info .name').textContent);
  // ESO lists a member's roles in an aside as "Roles: Lead - Transport, Driver - Transport"
  const crewRoles = (row) => Array.from(row.querySelectorAll('.crew-info aside')).map(a => norm(a.textContent).replace(/^Roles?\s*:\s*/i, '')).join(', ').split(',').map(x => norm(x).toUpperCase()).filter(Boolean);
  function layoutCrew() {
    const run = currentRun();
    const rows = settings.quickIncident === false || !run || run.locked || !onTab('Incident') || shelfOpen() ? [] : crewRows();
    const seen = new Set();
    for (const row of rows) {
      const name = crewName(row); if (!name) continue;
      seen.add(name);
      const have = crewRoles(row); const p = crewPending(name);
      const els = CREW_ROLES.map(([short, full, id]) => {
        const b = quickEl(`crew:${name}:${id}`, () => {
          const el = document.createElement('button'); el.type = 'button'; el.className = 'chip'; el.dataset.group = 'crew'; el.dataset.member = name; el.textContent = short; el.title = `${name}: ${full}`;
          el.addEventListener('pointerdown', (e) => e.stopPropagation());
          el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); tapCrew(name, full); });
          return el;
        });
        const on = have.includes(full.toUpperCase());
        b.classList.toggle('added', on); b.classList.toggle('on', p.on.has(full)); b.classList.toggle('off', p.off.has(full));
        b.classList.toggle('busy', quickBusy);
        b.style.display = 'block'; b.style.visibility = 'hidden';
        return b;
      });
      placeRows(row, els);
    }
    for (const [k] of quickEls) if (k.startsWith('crew:') && !seen.has(k.split(':')[1])) dropQuick(k);
  }
  function tapCrew(name, full) {
    if (quickBusy && crewBusy !== name) return;
    const row = crewRows().find(r => crewName(r) === name); if (!row) return;
    const p = crewPending(name);
    if (crewRoles(row).includes(full.toUpperCase())) { p.on.delete(full); p.off.add(full); } else { p.off.delete(full); p.on.add(full); }
    layoutCrew();
    commitCrew(name);
  }
  async function commitCrew(name) {
    const p = crewPending(name);
    if (quickBusy || !(p.on.size || p.off.size)) return;
    quickBusy = true; crewBusy = name; layoutCrew();
    try {
      while (p.on.size || p.off.size) {
        const ons = [...p.on], offs = [...p.off];
        const row = crewRows().find(r => crewName(r) === name);
        if (!row) throw new Error('the crew member was not found on the page');
        lateVeil('Setting the role…', `${name}: ${[...ons, ...offs].join(', ')}`);
        (row.querySelector('grid-cell.clickable') || row).click(); // Edit
        const edit = await until(() => Array.from(document.querySelectorAll('shelf-panel')).find(s => visible(s) && s.querySelector('eso-field[data-field-ref="PERSONNELROLEIDS"]')), 5000);
        if (!edit) throw new Error('the crew member did not open');
        const field = edit.querySelector('eso-field[data-field-ref="PERSONNELROLEIDS"]');
        openPicker(field); // Roles
        const list = await until(() => Array.from(document.querySelectorAll('shelf-panel')).find(s => visible(s) && s !== edit && !s.contains(edit) && Array.from(s.querySelectorAll('h1')).some(h => /^Roles?$/i.test(norm(h.textContent)))), 5000);
        if (!list) throw new Error('the Roles list did not open');
        const tick = async (full, want) => {
          const li = await pickRow(list, full); if (!li) return false;
          const sel = () => { const m = li.querySelector('check-mark'); return !!(m && m.classList.contains('selected')); };
          if (sel() !== want) { (li.querySelector('.label-content') || li).click(); await until(() => sel() === want, 1500); }
          return sel() === want;
        };
        for (const f of ons) { p.on.delete(f); await tick(f, true); }
        for (const f of offs) { p.off.delete(f); await tick(f, false); }
        await clearSearch(list);
        const ok1 = Array.from(list.querySelectorAll('header button')).find(b => /^OK$/i.test(norm(b.textContent)));
        if (!ok1) throw new Error('no OK on the Roles list'); ok1.click();
        await until(() => closed(list), 4000);
        const ok2 = Array.from(edit.querySelectorAll('header button')).find(b => /^OK$/i.test(norm(b.textContent)));
        if (!ok2) throw new Error('no OK on the crew member'); ok2.click();
        await until(() => closed(edit), 4000);
      }
    } catch (e) {
      endVeil(); quickBusy = false; crewBusy = null; p.on.clear(); p.off.clear(); layoutCrew();
      alert('ESO Save: could not set the role. ' + (e && e.message ? e.message : '') + ' Finish it by hand.');
      return;
    }
    endVeil(); quickBusy = false; crewBusy = null; layoutCrew();
  }
  // A full layout places everything at its true spot, so the slid sheet must be put back first
  // and the slide measured from here on; otherwise a layout in the middle of a scroll jumps.
  function rebaseLayers() {
    if (!scrollRaf) return;
    for (const s of [quickLayer, copyLayer].map(l => l && l.firstElementChild).filter(Boolean)) s.style.transform = '';
    if (scroller) scrollBase = scrollPos(scroller);
  }
  function layoutQpcr() {
    const run = currentRun();
    const b = !run || run.locked || !featureOn('quickPcr') || !inRunPage() || !onTab('Incident') || shelfOpen() || tplWin ? null : cadButton();
    if (!b || !visible(b) || !onTop(b)) { dropQuick('qp:'); return; }
    const r = b.getBoundingClientRect();
    const btn = quickEl('qp:open', () => {
      const x = document.createElement('button'); x.type = 'button'; x.className = 'allnone qpcr'; x.dataset.group = 'qpcr'; x.textContent = 'Quick PCR'; x.title = 'Open the Quick PCR for this run';
      x.addEventListener('pointerdown', (e) => e.stopPropagation());
      x.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); openQuick(); });
      return x;
    });
    btn.style.visibility = 'hidden'; btn.style.display = 'block';
    const w = btn.getBoundingClientRect().width || 110;
    btn.style.left = Math.round(r.right - w) + 'px'; btn.style.top = Math.round(r.top - 38) + 'px'; btn.style.visibility = '';
  }
  function layoutQuick() {
    if (off()) { dropQuick(''); try { layoutWaste(); } catch (e) { /* gone */ } return; }
    try { layoutQpcr(); } catch (e) { /* keep going */ }
    try { rebaseLayers(); } catch (e) { /* keep going */ }
    try { placeRides(); } catch (e) { /* keep going */ }
    try { clipLayers(); } catch (e) { /* keep going */ }
    try { layoutCrew(); } catch (e) { /* keep going */ }
    try { layoutWaste(); } catch (e) { /* keep going */ }
    try { layoutAiEso(); } catch (e) { /* keep going */ }
    try { watchMileage(); } catch (e) { /* keep going */ }
    try { layoutAssess(); } catch (e) { /* keep going */ }
    try { layoutDisposition(); } catch (e) { /* keep going */ }
    try { layoutSingleRows(); } catch (e) { /* keep going */ }
    try { layoutNeeds(); } catch (e) { /* keep going */ }
    try { watchModes(); } catch (e) { /* keep going */ }
    for (const gk of Object.keys(CHIP_GROUPS)) { try { layoutChips(gk); } catch (e) { /* keep going */ } }
    for (const gk of Object.keys(FACILITY_GROUPS)) { try { layoutFacilities(gk); } catch (e) { /* keep going */ } }
    try { layoutDelays(); } catch (e) { /* keep going */ }
    try { layoutLkw(); } catch (e) { /* keep going */ }
    try { layoutTreatmentCopies(); } catch (e) { /* keep going */ }
    try { layoutAcuity(); } catch (e) { /* keep going */ }
  }

  // ---------------------------------------------------------------- copy button on saved vitals
  // Each saved vital row in the Vitals tab shows its time (HH:MM:SS). A small copy button floats
  // just left of that cell; tapping it re-enters the vital's values as a new row with the current
  // time. The buttons live in this extension's own layer, never inside ESO's page, so the cell is
  // not pushed about and the app's own rendering is untouched.
  let scroller = null, scrollBase = null, scrollUntil = 0, scrollRaf = 0;
  const scrollPos = (el) => el === document || el === document.documentElement || el === document.body ? { x: scrollX, y: scrollY } : { x: el.scrollLeft, y: el.scrollTop };
  const TIME_RE = /^\d{1,2}:\d{2}:\d{2}$/;
  const NOT_A_ROW = '[role="dialog"], [aria-modal="true"], [class*="modal" i], [class*="dialog" i], [class*="popover" i], [class*="dropdown" i], [class*="picker" i], [class*="menu" i], [class*="overlay" i], label';
  let copyBusy = false;
  let copyLayer = null;
  let copyHiddenAt = 0; // set when a tab is tapped; the buttons stay hidden until the next tab has loaded
  const copyButtons = new Map(); // time element -> button in our layer
  function vitalTimeCells() {
    const out = [];
    if (settings.quickVitals === false || !lastStatus || !lastStatus.lastView || lastStatus.lastView.view !== 'Vitals' || !lastStatus.currentRecordId) return out;
    for (const el of document.querySelectorAll('td, div, span, p, strong, b')) {
      if (host && host.contains(el)) continue;
      if (el.children.length > 1) continue;
      const text = (el.textContent || '').trim();
      if (!TIME_RE.test(text)) continue;
      // innermost element only: a wrapper around the real cell would give a second button
      if (el.firstElementChild && (el.firstElementChild.textContent || '').trim() === text) continue;
      if (el.closest('input, textarea, select, button, [contenteditable]')) continue;
      if (el.closest(NOT_A_ROW)) continue; // the entry form's own time field
      // a time shown next to a field control is part of a form, not a saved row
      let formy = false;
      for (let a = el.parentElement, i = 0; a && i < 2; a = a.parentElement, i++) {
        if (a.querySelector('input:not([type=checkbox]):not([type=radio]):not([type=hidden]), select, textarea')) { formy = true; break; }
      }
      if (formy) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      // the cell the time sits in (a td, or the nearest wrapper that is still just this cell)
      let cell = el.closest('td');
      if (!cell) {
        cell = el;
        for (let a = el.parentElement, i = 0; a && i < 3; a = a.parentElement, i++) {
          const ar = a.getBoundingClientRect();
          if (ar.height > r.height + 28 || ar.width > Math.max(3 * r.width, 160)) break;
          cell = a;
        }
      }
      out.push({ el, text, rect: r, cell: cell.getBoundingClientRect() });
    }
    return out;
  }
  function ensureCopyLayer() {
    if (copyLayer || !shadow) return copyLayer;
    copyLayer = document.createElement('div');
    copyLayer.className = 'copylayer';
    copyLayer.innerHTML = '<div class="sheet"></div>';
    shadow.appendChild(copyLayer);
    return copyLayer;
  }
  function makeCopyButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'esosave-copy';
    btn.title = 'Copy this vital as a new entry with the current time';
    btn.textContent = '⧉';
    btn.addEventListener('pointerdown', (e) => e.stopPropagation());
    btn.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (copyBusy) return;
      copyBusy = true;
      toPage('action', { name: 'copyVital', recordId: lastStatus.currentRecordId, time: btn.dataset.time, nth: Number(btn.dataset.nth) });
      setTimeout(() => { if (copyBusy) { copyBusy = false; } }, 20000);
    });
    return btn;
  }
  function decorateVitalRows() {
    rebaseLayers();
    try { placeRides(); } catch (e) { /* keep going */ }
    const cells = vitalTimeCells();
    if (!cells.length && !copyButtons.size) return;
    const layer = ensureCopyLayer();
    if (!layer) return;
    const keep = new Set();
    const seen = {};
    const hidden = copyHiddenAt && !(lastStatus.lastView && lastStatus.lastView.ts > copyHiddenAt) ? 'none' : '';
    layer.style.display = hidden;
    for (const r of rides.values()) r.copyLayer.style.display = hidden;
    for (const { el, text, rect, cell } of cells) {
      const time = text.padStart(8, '0');
      const nth = seen[time] = (seen[time] || 0);
      seen[time]++;
      let btn = copyButtons.get(el);
      if (!btn) { btn = makeCopyButton(); copyButtons.set(el, btn); }
      const sp = scrollParent(el); const sheet = sp ? rideFor(sp).copy : layer.firstElementChild;
      if (btn.parentNode !== sheet) sheet.appendChild(btn);
      keep.add(el);
      btn.dataset.time = time; btn.dataset.nth = String(nth);
      // hidden when something (the entry form, a menu) is drawn over the row
      const hit = document.elementFromPoint(rect.left + Math.min(rect.width / 2, 12), rect.top + rect.height / 2);
      const row = el.closest('tr') || (el.parentElement && el.parentElement.parentElement) || el.parentElement || el;
      const covered = hit && hit !== el && !el.contains(hit) && !row.contains(hit) && !ours(hit);
      const off = rect.bottom < 0 || rect.top > innerHeight;
      if (covered || off) { btn.style.display = 'none'; continue; }
      const w = 26, h = 22;
      // just left of the cell; if the cell hugs the screen edge, in the cell's own padding before
      // the text when that fits, otherwise just right of the cell. Never on top of the time itself.
      let left;
      if (cell.left - w - 8 >= 2) left = cell.left - w - 8;
      else {
        let textLeft = rect.left;
        try { const rg = document.createRange(); rg.selectNodeContents(el); const tr = rg.getBoundingClientRect(); if (tr.width) textLeft = tr.left; } catch (e) { /* ignore */ }
        left = textLeft - cell.left >= w + 4 ? textLeft - w - 2 : cell.right + 6;
      }
      btn.style.display = 'block';
      btn.style.left = Math.round(left) + 'px';
      btn.style.top = Math.round(rect.top + (rect.height - h) / 2) + 'px';
    }
    for (const [el, btn] of copyButtons) { if (!keep.has(el)) { btn.remove(); copyButtons.delete(el); } }
  }
  // Most picks are over in a blink; the overlay only appears if one takes longer than that.
  let lateVeilTimer = null;
  function lateVeil(title, text, after = 500) {
    clearTimeout(lateVeilTimer);
    lateVeilTimer = setTimeout(() => showVeilMessage(title, text), after);
  }
  function endVeil() { clearTimeout(lateVeilTimer); lateVeilTimer = null; hideVeil(); }
  // ---- before a lock: the paperwork question. ESO's "Lock Record" button (in its validation
  // dialog) is caught on the way down; Yes lets the same press through, No leaves the run open.
  // A press on one of ESO's buttons is caught before ESO sees it: the click on a desktop, and
  // the touch itself on an iPad, where ESO acts on touchend and never sees a click. Once approved,
  // the same button is clicked for the crew and let through.
  let tapEndAt = 0; // one gesture ends with touchend/pointerup and then a click: act on the first, not both
  function guardTap(match, onTap) {
    for (const type of ['touchstart', 'touchend', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click']) {
      document.addEventListener(type, (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('button, a') : null;
        if (!btn || ours(btn)) return;
        const m = match(btn, e); if (!m) return;
        if (m === 'through') return;
        e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation();
        if (type === 'touchend' || type === 'pointerup') { tapEndAt = Date.now(); onTap(btn, m); }
        else if (type === 'click' && Date.now() - tapEndAt > 600) onTap(btn, m);
      }, { capture: true, passive: false });
    }
  }
  let lockApproved = false;
  guardTap((btn) => {
    if (off() || !/^Lock Record$/i.test(norm(btn.textContent)) || settings.askBeforeLock === false) return null;
    if (lockApproved) { lockApproved = false; return 'through'; }
    return 'ask';
  }, (btn) => askBeforeLock(btn));
  function askBeforeLock(btn) {
    hideVeil();
    if (!shadow) return;
    veil = document.createElement('div');
    veil.className = 'veil';
    veil.innerHTML = `<div class="box lockask"><h2>Before you lock</h2><div class="why" style="font-size:15px;margin:10px 0 16px">Have you attached the proper paperwork for this run, or acknowledge it's not required?</div>
      <div class="actions"><button class="a" data-act="lock-yes">Yes, lock it</button><button class="a sec" data-act="lock-no">No, not yet</button></div></div>`;
    veil.querySelector('[data-act=lock-no]').addEventListener('click', () => hideVeil());
    veil.querySelector('[data-act=lock-yes]').addEventListener('click', () => { hideVeil(); lockApproved = true; btn.click(); lockApproved = false; });
    shadow.appendChild(veil);
  }
  // ---- CAD import: the Import press in ESO's "CAD Import - Select an incident" dialog is caught
  // on the way down. The chosen incident is looked up in the agency's call log; only a run whose
  // crew (by the agency's users) includes this ESO login goes through.
  let cadApproved = false;
  guardTap((btn) => {
    if (off() || !/^Import$/i.test(norm(btn.textContent)) || settings.cadGate === false) return null;
    const dlg = btn.closest('eso-modal-dialog');
    if (!dlg || !/CAD Import/i.test(norm(dlg.textContent))) return null;
    if (cadApproved) { cadApproved = false; return 'through'; }
    const row = dlg.querySelector('grid-row.selected');
    const cells = row ? Array.from(row.querySelectorAll('grid-cell')).map(c => norm(c.textContent)) : [];
    if (!row || cells.length < 4) return null; // nothing chosen: ESO's own behaviour
    return cells[1];
  }, (btn, incident) => gateCad(btn, incident));
  const agencyGet = async (path) => {
    const r = await fetch(`${AGENCY_DB.url}/${path}`, { headers: { apikey: AGENCY_DB.key, Authorization: 'Bearer ' + AGENCY_DB.key } });
    if (!r.ok) throw new Error('table ' + r.status);
    return r.json();
  };
  const nameKey = (s) => String(s || '').toUpperCase().replace(/[^A-Z]/g, '');
  function sameCrew(u) { // the agency's user against the ESO login "LAST, FIRST"
    const [last, first] = (user || '').split(',').map(nameKey);
    const ul = nameKey(u.last_name), uf = nameKey(u.first_name);
    return !!last && ul === last && (!first || !uf || uf === first || uf.startsWith(first) || first.startsWith(uf));
  }
  // a question to the page script answered by an event with the same id
  const pageWaits = new Map(); let pageAskN = 0;
  function pageAsk(name, payload, timeout) {
    return new Promise(res => { const id = 'q' + (++pageAskN); pageWaits.set(id, res); toPage('action', { name, ...payload, id }); setTimeout(() => { if (pageWaits.has(id)) { pageWaits.delete(id); res(null); } }, timeout || 20000); });
  }
  // ---- support capture: the toolbar popup's Capture asks the top frame for the page as it is
  // (with what is typed in it, the card's own shadow DOM and same-origin frames), the card's state
  // and the page side's log, requests and errors. It is saved as a file on this computer only.
  function snapshotHtml(doc) {
    const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
    const text = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const attr = (t) => { t = String(t); if (t.length > 2000) t = t.slice(0, 200) + `…[${t.length} chars]`; return t.replace(/&/g, '&amp;').replace(/"/g, '&quot;'); };
    const out = [];
    const kids = (n) => { for (let c = n.firstChild; c; c = c.nextSibling) walk(c); };
    const walk = (n) => {
      if (n.nodeType === 3) { out.push(text(n.data)); return; }
      if (n.nodeType !== 1) return;
      const tag = n.localName;
      const at = [];
      for (const a of n.attributes) if (!(tag === 'input' && /^(value|checked)$/.test(a.name)) && !(tag === 'option' && a.name === 'selected')) at.push(` ${a.name}="${attr(a.value)}"`);
      // the state on screen, not only what the markup started with
      if (tag === 'input') { if (n.type !== 'password' && n.type !== 'file') at.push(` value="${attr(n.value)}"`); if (n.checked) at.push(' checked'); }
      if (tag === 'option' && n.selected) at.push(' selected');
      if (n.hidden || (n.getClientRects && !n.getClientRects().length && tag !== 'template' && tag !== 'head' && !/^(script|style|meta|link|title)$/.test(tag))) at.push(' data-capture-unseen');
      out.push(`<${tag}${at.join('')}>`);
      if (VOID.test(tag)) return;
      if (n.shadowRoot) { out.push('<template shadowrootmode="open">'); kids(n.shadowRoot); out.push('</template>'); }
      if (tag === 'script') out.push(n.src ? '' : `/* ${n.textContent.length} chars left out */`);
      else if (tag === 'textarea') out.push(text(n.value));
      else if (tag === 'template') kids(n.content);
      else if (tag === 'iframe') { let d = null; try { d = n.contentDocument; } catch (e) { /* another origin */ } if (d && d.documentElement) { out.push('<template data-capture-frame>'); walk(d.documentElement); out.push('</template>'); } }
      else kids(n);
      out.push(`</${tag}>`);
    };
    walk(doc.documentElement);
    return '<!doctype html>\n' + out.join('');
  }
  if (window.top === window) api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'capture') return;
    (async () => {
      const page = await pageAsk('capture', {}, 5000);
      let html = null, htmlError = null;
      try { html = snapshotHtml(document); } catch (e) { htmlError = String(e && e.message || e); }
      sendResponse({
        url: location.href, title: document.title, viewport: { width: innerWidth, height: innerHeight, scrollX, scrollY, dpr: devicePixelRatio },
        html, htmlError, pageSide: page ? page.state : null,
        card: { status: lastStatus, user, userId, settings, panelOpen, panelView, nativeOcr, attachments: Object.fromEntries(Object.entries(attIndex).map(([k, l]) => [k, l.map(({ id, type, n, at, queued, sent, failed, error, done }) => ({ id, type, n, at, queued, sent, failed, error, done }))])) },
      });
    })();
    return true;
  });
  async function gateCad(btn, incident) {
    const run = currentRun();
    // first: a run number already on another run is never imported again (a second patient on
    // the same call needs its own number from dispatch); the open run may take its own number
    // again, since that is how it gets the CAD's updates
    lateVeil('Checking the run number…', incident);
    const dup = await pageAsk('cadInUse', { recordId: (run && run.recordId) || (lastStatus && lastStatus.currentRecordId) || null, incident }, 25000);
    if (!dup || (!dup.checked && dup.why !== 'not a dated run number' && dup.why !== 'not a date')) {
      endVeil();
      askBox('Could not check the run number', `ESO's records could not be read (${dup && dup.why ? dup.why : 'no answer'}), so it is not known whether ${incident} is already in use. Try again in a moment.`, [['OK', null]]);
      return;
    }
    if (dup.used) {
      endVeil();
      askBox('Run number already in use', "This run number is already in use. If you need a second run number for the same call, check imports. If it's not there, ask dispatch to make you another run.", [['OK', null]]);
      return;
    }
    lateVeil('Checking the call log…', incident);
    let calls = null, users = [];
    try {
      calls = await agencyGet(`call_log_entries?runnumber=eq.${encodeURIComponent(incident)}&select=runnumber,callsign,crewmemberone,crewmembertwo,crewmemberthree&order=createdat.desc&limit=5`);
    } catch (e) { calls = null; } // the call log is out of reach: nothing to check against
    const call = Array.isArray(calls) ? calls.find(c => c.crewmemberone || c.crewmembertwo || c.crewmemberthree) || calls[0] : null;
    if (call) {
      const names = [call.crewmemberone, call.crewmembertwo, call.crewmemberthree].map(x => norm(x)).filter(Boolean);
      try { users = names.length ? await agencyGet(`users?username=in.(${names.map(encodeURIComponent).join(',')})&select=username,first_name,last_name`) : []; } catch (e) { users = []; }
      if (!users.some(sameCrew)) {
        endVeil();
        askBox('Not your run', 'You are not associated with this run, please choose another or inform dispatch.', [['OK', null]]);
        return;
      }
    } else if (Array.isArray(calls)) {
      endVeil();
      const go = await new Promise(res => askBox('Not in the call log', `Run ${incident} is not in the call log yet, so the crew cannot be checked. Import it anyway?`, [['Import anyway', true], ['Cancel', false]], res));
      if (!go) return;
    }
    endVeil();
    cadApproved = true; btn.click(); cadApproved = false;
  }
  // ---- paperwork: the camera lives in the Quick PCR (the owner's ruling, 2026-12-06: none of it on ESO's own pages, whose
  // Attachments dialog is ESO's alone again). A page is photographed without leaving the form, straightened, kept on this
  // device, and goes onto the run with Send to ESO by the very request ESO's own dialog sends.
  const DOC_TYPES = [['Facesheet', true], ['Physician Certification', true], ['Med List', false], ['Monitor Printout', false], ['Other', false]]; // [type, only one per run]
  const DOC_PAGES = 12; // the most pages one of the others holds
  const docLabel = (run, type) => `${(run && run.incidentNumber) || 'run'}:${type}`;
  const NATIVE_APP = 'com.ruralmedems.esosave';
  let nativeOcr = false; // the ESO Save app's text reader answers (an iPad carrying the app): a facesheet can be read
  let nativeScanner = false, pendingScan = null, scanPoll = null, pollingScans = false; // the app's document scanner, and a scan that left for it (see `scanStart`)
  async function nativeCall(msg) {
    try {
      if (!ON_ESO) { const r = await fetch(location.origin + '/__native', { method: 'POST', body: JSON.stringify(msg) }); return r.ok ? r.json() : null; }
      return await new Promise(res => { try { api.runtime.sendMessage({ type: 'native', app: NATIVE_APP, msg }, (r) => { void api.runtime.lastError; res(r || null); }); } catch (e) { res(null); } });
    } catch (e) { return null; }
  }
  async function probeNative() {
    const r = await nativeCall({ type: 'ping' });
    nativeOcr = !!(r && r.native);
    nativeScanner = !!(r && r.native && r.scanner);
  }
  probeNative();
  const askChoice = (title, text, buttons) => new Promise(res => askBox(title, text, buttons, res));
  // a photo as a canvas, turned the way it was held, no bigger than `max` on its long side
  async function photoCanvas(file, max = 2200) {
    let bmp = null;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { try { bmp = await createImageBitmap(file); } catch (e2) { bmp = null; } }
    if (!bmp) throw new Error('not a picture');
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    return c;
  }
  const fitCanvas = (src, max) => { const k = Math.min(1, max / Math.max(src.width, src.height)); if (k >= 1) return src; const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(src.width * k)); c.height = Math.max(1, Math.round(src.height * k)); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); return c; };
  // The page in a photo: the largest bright patch (paper on something darker) and its four corners, top-left first and
  // clockwise. Null where that patch is not clearly a four-sided page (the paper fills the picture, a pale table, glare):
  // the whole photo is kept and nothing is guessed; the corners can be set by hand.
  function findPage(src) {
    const k = 240 / Math.max(src.width, src.height), w = Math.max(8, Math.round(src.width * k)), h = Math.max(8, Math.round(src.height * k));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.drawImage(src, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data, n = w * h, gray = new Uint8Array(n), hist = new Uint32Array(256);
    for (let i = 0; i < n; i++) { const v = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8; gray[i] = v; hist[v]++; }
    // the level that best parts the light from the dark (Otsu)
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, T = 127, gap = 0;
    for (let i = 0; i < 256; i++) { wB += hist[i]; if (!wB) continue; const wF = n - wB; if (!wF) break; sumB += i * hist[i]; const mB = sumB / wB, mF = (sum - sumB) / wF, v = wB * wF * (mB - mF) * (mB - mF); if (v > best) { best = v; T = i; gap = mF - mB; } }
    if (gap < 40) return null; // no real difference between the page and what is behind it
    // the largest patch of light, grown from each light point not yet in one
    const lab = new Int32Array(n), stack = new Int32Array(n); let bestId = 0, bestN = 0, id = 0;
    for (let s = 0; s < n; s++) {
      if (lab[s] || gray[s] <= T) continue;
      id++; let top = 0, cnt = 0; stack[top++] = s; lab[s] = id;
      while (top) { const p = stack[--top]; cnt++; const x = p % w;
        if (x > 0 && !lab[p - 1] && gray[p - 1] > T) { lab[p - 1] = id; stack[top++] = p - 1; }
        if (x < w - 1 && !lab[p + 1] && gray[p + 1] > T) { lab[p + 1] = id; stack[top++] = p + 1; }
        if (p >= w && !lab[p - w] && gray[p - w] > T) { lab[p - w] = id; stack[top++] = p - w; }
        if (p < n - w && !lab[p + w] && gray[p + w] > T) { lab[p + w] = id; stack[top++] = p + w; } }
      if (cnt > bestN) { bestN = cnt; bestId = id; }
    }
    if (bestN < n * 0.12 || bestN > n * 0.9) return null;
    // its corners: the points furthest toward each corner of the picture
    let tl = null, tr = null, br = null, bl = null, vtl = Infinity, vtr = -Infinity, vbr = -Infinity, vbl = Infinity;
    for (let p = 0; p < n; p++) { if (lab[p] !== bestId) continue; const x = p % w, y = (p - x) / w, a = x + y, b = x - y;
      if (a < vtl) { vtl = a; tl = [x, y]; } if (a > vbr) { vbr = a; br = [x, y]; } if (b > vtr) { vtr = b; tr = [x, y]; } if (b < vbl) { vbl = b; bl = [x, y]; } }
    const q = [tl, tr, br, bl];
    const area = Math.abs(q.reduce((s, p, i) => { const o = q[(i + 1) % 4]; return s + p[0] * o[1] - o[0] * p[1]; }, 0)) / 2;
    if (!area || bestN / area < 0.75 || bestN / area > 1.15) return null; // the patch is not the shape its corners make
    const side = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), least = Math.min(w, h) * 0.2;
    if ([0, 1, 2, 3].some(i => side(q[i], q[(i + 1) % 4]) < least)) return null;
    return q.map(([x, y]) => [Math.min(src.width, Math.max(0, (x + 0.5) / k)), Math.min(src.height, Math.max(0, (y + 0.5) / k))]);
  }
  // eight numbers that carry a point of one four-cornered shape onto another
  function homography(from, to) {
    const A = [];
    for (let i = 0; i < 4; i++) { const [x, y] = from[i], [u, v] = to[i]; A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]); A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]); }
    for (let c = 0; c < 8; c++) {
      let piv = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
      if (Math.abs(A[piv][c]) < 1e-9) return null;
      [A[c], A[piv]] = [A[piv], A[c]];
      for (let r = 0; r < 8; r++) { if (r === c) continue; const f = A[r][c] / A[c][c]; if (f) for (let j = c; j < 9; j++) A[r][j] -= f * A[c][j]; }
    }
    return A.map((row, i) => row[8] / row[i]);
  }
  // the page pulled square: what lies inside the four corners, as if photographed straight on
  function warpPage(src, q) {
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    let W = Math.round(Math.max(dist(q[0], q[1]), dist(q[3], q[2]))), H = Math.round(Math.max(dist(q[0], q[3]), dist(q[1], q[2])));
    const cap = 2200 / Math.max(W, H); if (cap < 1) { W = Math.round(W * cap); H = Math.round(H * cap); }
    if (W < 8 || H < 8) return src;
    const m = homography([[0, 0], [W, 0], [W, H], [0, H]], q); if (!m) return src;
    const sw = src.width, sh = src.height, S = src.getContext('2d').getImageData(0, 0, sw, sh).data;
    const out = document.createElement('canvas'); out.width = W; out.height = H;
    const og = out.getContext('2d'), od = og.createImageData(W, H), O = od.data;
    for (let y = 0, o = 0; y < H; y++) for (let x = 0; x < W; x++, o += 4) {
      const z = m[6] * x + m[7] * y + 1; let u = (m[0] * x + m[1] * y + m[2]) / z, v = (m[3] * x + m[4] * y + m[5]) / z;
      u = u < 0 ? 0 : u > sw - 1.001 ? sw - 1.001 : u; v = v < 0 ? 0 : v > sh - 1.001 ? sh - 1.001 : v;
      const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0, i = (y0 * sw + x0) * 4, j = i + sw * 4;
      for (let ch = 0; ch < 3; ch++) O[o + ch] = (S[i + ch] * (1 - fx) + S[i + 4 + ch] * fx) * (1 - fy) + (S[j + ch] * (1 - fx) + S[j + 4 + ch] * fx) * fy;
      O[o + 3] = 255;
    }
    og.putImageData(od, 0, 0);
    return out;
  }
  const dataBlob = (url) => { const m = /^data:([^;,]+)[^,]*,(.*)$/.exec(url || ''); if (!m) return new Blob([]); const bin = atob(m[2]), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type: m[1] }); };
  // What is photographed: a small index for every run (qpcrAtt: { run: [{ id, type, n, at, replace, queued, sent, failed, error, done }] })
  // and the pages by themselves (qpcrAttP:<run>:<id>: JPEG data URLs), so the draft is not rewritten with them at every tap.
  // PHI: on this device only, gone once ESO has them or with the run.
  const TAB_ID = Math.random().toString(36).slice(2);
  let attIndex = {}, attQueued = false, attBusy = false, attFore = false, attTryAt = 0;
  const attThumbs = new Map(); // a small picture of each document's first page, for the list
  const attWait = new Map();   // an upload on its way: its id → what to do with ESO's answer
  const attKey = (rid, id) => `qpcrAttP:${rid}:${id}`;
  const attSeen = () => { attQueued = Object.values(attIndex).some(l => (l || []).some(d => d.queued && !d.sent)); };
  async function attLoad() { const x = (await sget('qpcrAtt')).qpcrAtt; attIndex = x && typeof x === 'object' ? x : {}; attSeen(); return attIndex; }
  const attStore = () => { for (const k of Object.keys(attIndex)) if (!attIndex[k] || !attIndex[k].length) delete attIndex[k]; attSeen(); return sset({ qpcrAtt: attIndex }); };
  const attOf = (rid) => attIndex[rid] || [];
  const attWaiting = (rid) => attOf(rid).filter(d => !d.sent);
  const attButton = (rid) => { const n = attOf(rid).length; return `📷 Attach${n ? ` (${n})` : ''}`; };
  attLoad();
  // paperwork that got no answer is tried again, when ESO answers again and every little while, from whichever ESO page is open
  function attRetry() { if (attQueued && !attBusy && lastStatus && lastStatus.online && !lastStatus.loggedOut && Date.now() - attTryAt > 15000 && !off()) attPump(); }
  setInterval(attRetry, 5000);
  const thumbOf = (src) => fitCanvas(src, 150);
  async function attThumb(rid, d) {
    if (attThumbs.has(d.id)) return attThumbs.get(d.id);
    const key = attKey(rid, d.id), pages = (await sget(key))[key];
    if (!Array.isArray(pages) || !pages.length) return null;
    try { const c = thumbOf(await photoCanvas(dataBlob(pages[0]), 300)); attThumbs.set(d.id, c); return c; } catch (e) { return null; }
  }
  // where the paperwork comes from: the camera (a photo is straightened and shown before it is kept) or a file (pictures and
  // PDFs, kept as they are). A computer has no camera sheet, so it starts on the file.
  const attFrom = () => ed.quick.attFrom || (nativeScanner || navigator.maxTouchPoints > 0 ? 'camera' : 'file');
  const PDF_MAX = 20 * 1024 * 1024;
  // ---- speaking instead of typing (the owner's design, 2026-12-06): a microphone on every box the AI narrative is written
  // from. The browser's own speech recognition does the listening (on an iPad the same dictation its keyboard's microphone key
  // uses; in Chrome, Google's), each finished phrase is added to the box as a sentence, and nothing of it is kept but the words.
  // With no speech recognition in the browser there is no button. Outside ESO (the tests) a stand-in takes its words from the page.
  class StandInSpeech {
    start() { StandInSpeech.cur = this; setTimeout(() => { if (this.onstart) this.onstart(); }, 0); }
    stop() { if (StandInSpeech.cur === this) StandInSpeech.cur = null; setTimeout(() => { if (this.onend) this.onend(); }, 0); }
    abort() { this.stop(); }
  }
  if (!ON_ESO) addEventListener('message', (e) => {
    const d = e.data, r = StandInSpeech.cur; if (e.source !== window || !d || typeof d.__esosaveSpeech !== 'string' || !r) return;
    if (d.__esosaveSpeech === 'error') { if (r.onerror) r.onerror({ error: d.text }); r.stop(); return; }
    if (d.__esosaveSpeech === 'end') { r.stop(); return; }
    if (r.onresult) r.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: d.text }], { isFinal: d.__esosaveSpeech === 'final' })] });
  });
  const SpeechCtor = (() => { try { return ON_ESO ? (window.SpeechRecognition || window.webkitSpeechRecognition || null) : StandInSpeech; } catch (e) { return null; } })();
  let mic = null; // { rec, qid, interim } while a box is being spoken into
  const micText = (q) => q.pl ? ((ed.quick.ans[q.id] || {}).t || '') : String(ed.quick.ans[q.id] || '');
  // a finished phrase joins what the box holds, as a sentence of its own
  function micCommit(q, said) {
    const add = String(said || '').replace(/\s+/g, ' ').trim(); if (!add || !ed || !ed.quick) return;
    const cur = micText(q).replace(/\s+$/, ''), next = (cur ? cur + ' ' : '') + add.charAt(0).toUpperCase() + add.slice(1) + (/[.!?]$/.test(add) ? '' : '.');
    if (q.pl) { const a = { p: [], ...(ed.quick.ans[q.id] || {}) }; a.t = next; quickAnswer(q, a); } else quickAnswer(q, next);
    clearTimeout(quickSaveTimer); quickSaveTimer = setTimeout(quickSave, 400);
  }
  function micStop() { const m = mic; if (!m) return; try { m.rec.stop(); } catch (e) { mic = null; } }
  function micStart(q) {
    if (mic) { const same = mic.qid === q.id; micStop(); if (same) return; mic = null; }
    let rec = null;
    try { rec = new SpeechCtor(); } catch (e) { rec = null; }
    if (!rec) { alert('ESO Save: this browser cannot take dictation here. Use the microphone key on the keyboard instead.'); return; }
    rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = true;
    const m = mic = { rec, qid: q.id, interim: '' };
    rec.onresult = (e) => {
      if (mic !== m || !ed || !ed.quick) return;
      let interim = '', said = false;
      for (let i = e.resultIndex || 0; i < e.results.length; i++) { const r = e.results[i], t = r && r[0] ? r[0].transcript : ''; if (r.isFinal) { micCommit(q, t); said = true; } else interim += t; }
      m.interim = interim;
      if (said && tplWin) renderEditor();
      else { const el = tplWin && tplWin.querySelector('[data-micsay]'); if (el) el.textContent = interim || 'Listening…'; }
    };
    rec.onerror = (e) => {
      const why = e && e.error;
      if (why === 'not-allowed' || why === 'service-not-allowed') alert('ESO Save: the microphone is not allowed for this page. Allow the microphone (and speech recognition) for ESO in the browser\'s settings, then tap Speak again.');
      else if (why === 'audio-capture') alert('ESO Save: no microphone was found.');
      else if (why === 'network') alert('ESO Save: dictation could not reach its service (no signal). Type it, or try again with signal.');
    };
    rec.onend = () => { if (mic !== m) return; if (m.interim.trim()) micCommit(q, m.interim); mic = null; if (tplWin && ed && ed.quick) renderEditor(); };
    try { rec.start(); } catch (e) { mic = null; alert('ESO Save: dictation could not start. Use the microphone key on the keyboard instead.'); return; }
    renderEditor();
  }
  const micHtml = (q) => { if (!SpeechCtor) return ''; const on = !!mic && mic.qid === q.id;
    return `<span data-micbox style="display:inline-flex;align-items:center;gap:10px;flex-wrap:wrap"><button type="button" class="bub ${on ? 'on' : ''}" data-mic style="padding:8px 14px;min-height:40px;font-size:15px;${on ? 'background:#b91c1c;border-color:#b91c1c;color:#fff' : ''}" title="${on ? 'Stop listening' : 'Say it instead of typing it: each thing you say is added to this box'}">${on ? '■ Stop' : '🎤 Speak'}</button>${on ? `<span class="muted" data-micsay>${esc(mic.interim || 'Listening…')}</span>` : ''}</span>`; };
  // The tip beside Attach. For now only a facesheet fills anything (the Patient tab, on an iPad). UPDATE THIS TEXT when the AI
  // reads the paperwork: say what each kind really fills by then (the owner's instruction, 2026-12-06).
  const ATTACH_TIP = 'Adding your paperwork can fill many fields automatically. Be sure to attach things like the facesheet, PCS and monitor strips when you get them to take advantage.';
  // with the AI on, what each kind of paperwork really fills (the owner's instruction, 2026-12-06: keep this in step with what is read)
  const attachTip = () => ATTACH_TIP + (featureOn('aiPaper') ? ' As soon as it is attached it is read and put on the form for you: a facesheet fills the patient; a PCS fills the reasons for the ambulance (the Justification for Transfer) and tells you what is wrong with it; a monitor printout fills its vitals, and what the monitor printed of the ECG, at their printed times. Each one says what it put in and what it could not.' : '');
  // the camera or the file chooser, opened in the tap itself: what is picked comes back onto the form
  // ---- a photo from a webcam (0.16.1; the owner testing in Chrome on a desk, 2026-12-09). A phone or a tablet opens its own
  // camera for a file input marked `capture`; a desktop browser ignores that and opens the file picker, so "Take a photo" only
  // ever attached a file there. Where the device is not a phone or a tablet and has a camera, the picture is taken here, from
  // the camera's own video; from there on it is a photo like any other (the page found and straightened, Keep it, Take it again).
  // Where there is no camera, or the browser will not give it, it says so and a file can be chosen instead.
  const camNative = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (/Mac/i.test(navigator.platform || '') && navigator.maxTouchPoints > 1);
  let camFake = null, camStream = null, camWatch = null; // camFake: the tests' stand-in ('on' a camera, 'denied' one the browser will not give)
  if (!ON_ESO) addEventListener('message', (e) => { const d = e.data; if (e.source === window && d && typeof d === 'object' && '__esosaveCam' in d) camFake = d.__esosaveCam || null; });
  const camNativeNow = () => camFake === 'native' ? true : camFake ? false : camNative();
  // a long strip photographed whole is too small to read: said when Monitor Printout is picked (the owner, 2026-12-10)
  const STRIP_TIP = 'For long strips, fold the strip into sections and take a separate picture of each section for best results.';
  let stripExShut = false; /* the folded-strip example on the attach page was shut by the person on this device */
  sget('stripExShut').then(x => { stripExShut = x.stripExShut === true; }).catch(() => {});
  const STRIP_TIP_SCAN = 'For long strips, fold the strip into sections and scan each section as its own page for best results. The scanner keeps taking pages until you press Save.';
  async function camHas() { if (camFake && camFake !== 'native') return true; try { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && (await navigator.mediaDevices.enumerateDevices()).some(d => d.kind === 'videoinput'); } catch (e) { return false; } }
  function camStop() { clearInterval(camWatch); camWatch = null; if (camStream) { try { camStream.getTracks().forEach(t => t.stop()); } catch (e) { /* gone already */ } camStream = null; } }
  async function camOpen() {
    if (camFake === 'denied') throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    if (camFake) { const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'); g.fillStyle = '#334155'; g.fillRect(0, 0, 1280, 720); g.fillStyle = '#fff'; g.fillRect(380, 40, 520, 640); return c.captureStream(5); }
    return navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } } });
  }
  async function attWebcam(type, docId, replace) {
    const qk = ed.quick; camStop();
    qk.shot = null; qk.attAsk = null; qk.attView = true; qk.cam = { type, docId: docId || null, replace: replace || null, error: '' }; renderEditor();
    try { const s = await camOpen(); if (!ed || ed.quick !== qk || !qk.cam) { s.getTracks().forEach(t => t.stop()); return; } camStream = s; }
    catch (e) { if (!ed || ed.quick !== qk || !qk.cam) return;
      const blocked = (() => { try { return document.featurePolicy && !document.featurePolicy.allowsFeature('camera'); } catch (x) { return false; } })();
      qk.cam.error = blocked ? 'This page does not let a camera be used in it.' : e && e.name === 'NotAllowedError' ? 'The browser did not let ESO Save use the camera. Allow the camera for this site (the camera or lock icon in the address bar), then try again.' : e && e.name === 'NotReadableError' ? 'The camera is in use by another program. Close it there, then try again.' : `The camera could not be opened${e && e.name ? ` (${e.name})` : ''}.`; }
    renderEditor();
    // whatever way this page is left, the camera goes off with it
    clearInterval(camWatch); camWatch = setInterval(() => { if (!shadow.querySelector('[data-camview]') || !ed || ed.quick !== qk || !qk.cam) { camStop(); if (qk.cam && (!ed || ed.quick !== qk)) qk.cam = null; } }, 700);
  }
  function camSnap() {
    const qk = ed.quick, cam = qk.cam, v = shadow.querySelector('video[data-camview]'); if (!cam || !v || !v.videoWidth) return;
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0);
    camStop(); qk.cam = null;
    const quad = findPage(c); qk.shot = { type: cam.type, docId: cam.docId, replace: cam.replace, src: c, quad, found: !!quad, out: quad ? warpPage(c, quad) : c };
    renderEditor();
  }
  function attCapture(type, docId, replace, noCam) {
    const qk = ed.quick, file = attFrom() === 'file', single = (DOC_TYPES.find(t => t[0] === type) || [])[1];
    if (!file && !noCam && nativeScanner) { scanStart(type, docId, replace); return; } /* an iPad carrying the ESO Save app: its scanner, not the tablet's plain camera */
    // not a phone or a tablet: the picture is taken from the webcam where there is one (asked without waiting on a tablet, whose
    // own camera opens only straight from the tap)
    if (!file && !noCam && !camNativeNow()) { camHas().then(has => { if (!ed || ed.quick !== qk) return; if (has) attWebcam(type, docId, replace); else attCapture(type, docId, replace, true); }); return; }
    shadow.querySelectorAll('input[data-attinput]').forEach(x => x.remove());
    const inp = document.createElement('input'); inp.type = 'file'; inp.dataset.attinput = '1'; inp.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    if (file) { inp.accept = docId ? 'image/*' : 'image/*,application/pdf,.pdf'; if (!single) inp.multiple = true; }
    else { inp.accept = 'image/*'; inp.setAttribute('capture', 'environment'); }
    shadow.appendChild(inp);
    inp.addEventListener('change', async () => {
      const fs = Array.from(inp.files || []); inp.remove();
      if (!fs.length || !ed || ed.quick !== qk) return;
      if (file) { qk.attAsk = null; qk.attView = true; await attFiles(type, docId, replace, single ? fs.slice(0, 1) : fs); return; }
      try { const c = await photoCanvas(fs[0]); const quad = findPage(c); qk.shot = { type, docId: docId || null, replace: replace || null, src: c, quad, found: !!quad, out: quad ? warpPage(c, quad) : c }; }
      catch (e) { alert('ESO Save: that picture could not be read. Take it again.'); return; }
      qk.attAsk = null; qk.attView = true;
      renderEditor();
    });
    inp.click();
  }
  // pages onto a document of this run: the one they add to, or a new one (the one it replaces, where it was still waiting, goes)
  async function attPut(type, docId, replace, urls, more, rid) {
    const qk = { recordId: rid || ed.quick.recordId };
    await attLoad();
    const list = attIndex[qk.recordId] = attIndex[qk.recordId] || [];
    let doc = docId ? list.find(d => d.id === docId && !d.sent && !d.queued && !d.pdf) : null, pages = [];
    if (doc) { const key = attKey(qk.recordId, doc.id); pages = (await sget(key))[key] || []; }
    else {
      if (replace) { const gone = list.filter(d => d.type === type && !d.sent && !d.queued); for (const d of gone) { list.splice(list.indexOf(d), 1); attThumbs.delete(d.id); } aiDocsDrop(gone.map(d => d.id)); if (gone.length) await sremove(gone.map(d => attKey(qk.recordId, d.id))); }
      doc = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, type, n: 0, at: Date.now(), replace: !!replace, ...(more || {}) };
      list.push(doc);
    }
    pages = pages.concat(urls).slice(0, DOC_PAGES); doc.n = pages.length; doc.at = Date.now();
    await sset({ [attKey(qk.recordId, doc.id)]: pages }); await attStore();
    return doc;
  }
  // the photographed page is kept
  async function attKeep() {
    const qk = ed.quick, s = qk.shot; if (!s) return;
    const jpeg = fitCanvas(s.out, 2000).toDataURL('image/jpeg', 0.85);
    const doc = await attPut(s.type, s.docId, s.replace, [jpeg]);
    if (doc.n === 1) attThumbs.set(doc.id, thumbOf(s.out));
    qk.shot = null;
    // a monitor's printouts are photographed one after another (the owner, 2026-12-10): after each, "Another monitor picture?".
    // They are the pages of one attachment, and it is read once, when the answer is No (the reader takes eight pages).
    if (s.type === 'Monitor Printout' && doc.n < MONITOR_PICS) { qk.attMore = { docId: doc.id }; renderEditor(); return; }
    qk.attMore = null;
    renderEditor();
    if (featureOn('aiPaper')) aiReadDoc(doc); else if (s.type === 'Facesheet') attReadFacesheet(jpeg);
  }
  const MONITOR_PICS = 8;
  // the pictures of a monitor's printouts are all taken (No, or the page was left): now it is read, once
  function attMoreDone() { const qk = ed && ed.quick, m = qk && qk.attMore; if (!m) return; qk.attMore = null; const doc = attOf(qk.recordId).find(d => d.id === m.docId); if (doc && featureOn('aiPaper')) aiReadDoc(doc); }
  // files: the pictures become the pages of one document, as they are (nothing is straightened and nothing is asked); a PDF is
  // a document by itself and goes to ESO as the file it is, under its own name
  async function attFiles(type, docId, replace, files) {
    const qk = ed.quick, urls = [], pdfs = [], said = []; let first = null;
    for (const f of files) {
      if (/pdf$/i.test(f.type || '') || /\.pdf$/i.test(f.name || '')) {
        if (f.size > PDF_MAX) { said.push(`${f.name}: larger than 20 MB`); continue; }
        try { const u = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error('read')); r.readAsDataURL(f); }); pdfs.push([u.replace(/^data:[^;,]*/, 'data:application/pdf'), f.name || 'document.pdf']); }
        catch (e) { said.push(`${f.name}: could not be read`); }
      } else {
        try { const c = await photoCanvas(f); if (!first) first = c; urls.push(fitCanvas(c, 2000).toDataURL('image/jpeg', 0.85)); } catch (e) { said.push(`${f.name}: not a picture or a PDF`); }
      }
    }
    if (!ed || ed.quick !== qk) return;
    let rep = replace; const kept = [];
    if (urls.length) { const doc = await attPut(type, docId, rep, urls); rep = null; kept.push(doc); if (!attThumbs.has(doc.id) && first) attThumbs.set(doc.id, thumbOf(first)); }
    for (const [u, name] of pdfs) { kept.push(await attPut(type, null, rep, [u], { pdf: true, names: [name] })); rep = null; }
    renderEditor();
    if (said.length) alert(`ESO Save: left out:\n${said.map(x => '• ' + x).join('\n')}`);
    if (featureOn('aiPaper')) { for (const d of kept) aiReadDoc(d); } else if (type === 'Facesheet' && urls.length) attReadFacesheet(urls[0]);
  }
  // ---- the ESO Save app's scanner, opened from the Quick PCR (0.20.11; the owner, 2026-12-16: the scanning camera was to MOVE
  // here from ESO's Attachments dialog, so the crew does not leave the Quick PCR for ESO's dialog. 0.15.68 replaced it with the
  // tablet's plain camera instead, which was never asked for). On an iPad carrying the app the type bubble's tap opens the app's
  // document scanner (VisionKit: it finds the page, takes it by itself, straightens it, right side up, page after page);
  // "◀ Safari" comes back to this very tab, and the pages are taken from the app (listed, claimed, consumed: a claim is a lease,
  // so a scan is never lost and never attached twice) and become a document of the Quick PCR exactly as a kept photograph does.
  // Where there is no app (a computer, a phone) the camera is as it was.
  async function scanStart(type, docId, replace) {
    const qk = ed.quick, run = currentRun(), single = (DOC_TYPES.find(t => t[0] === type) || [])[1];
    const had = docId ? ((attOf(qk.recordId).find(d => d.id === docId) || {}).n || 0) : 0;
    const pages = single ? 1 : Math.max(1, Math.min(type === 'Monitor Printout' ? MONITOR_PICS : DOC_PAGES, DOC_PAGES - had));
    pendingScan = { recordId: qk.recordId, type, docId: docId || null, replace: !!replace, at: Date.now(), quick: true };
    await sset({ pendingScan });
    qk.attAsk = null; qk.attTip = false; qk.attMore = null; qk.attView = true; renderEditor();
    const url = `esosave://scan?type=${encodeURIComponent(type)}&record=${encodeURIComponent(qk.recordId)}&incident=${encodeURIComponent((run && run.incidentNumber) || qk.incident || '')}&pages=${pages}&back=${encodeURIComponent(location.href)}`;
    if (ON_ESO) location.href = url; else nativeCall({ type: 'open', url });
    scanWatch();
  }
  function scanWatch() { if (scanPoll) return; scanPoll = setInterval(scanPollNow, 1500); scanPollNow(); }
  function scanDrop() { pendingScan = null; sset({ pendingScan: null }); if (scanPoll) { clearInterval(scanPoll); scanPoll = null; } if (ed && ed.quick && tplWin) renderEditor(); }
  async function scanPollNow() {
    if (pollingScans) return;
    if (!pendingScan) { if (scanPoll) { clearInterval(scanPoll); scanPoll = null; } return; }
    if (Date.now() - pendingScan.at > 30 * 60 * 1000) { scanDrop(); return; }
    if (document.visibilityState === 'hidden') return; /* the app is in front: nothing to take until Safari is back */
    pollingScans = true;
    try {
      const r = await nativeCall({ type: 'scans' }), listed = r && Array.isArray(r.scans) ? r.scans : [];
      for (const item of listed) {
        const p = pendingScan; if (!item || !item.id || !p) continue;
        if (item.record && item.record !== p.recordId) continue; /* another run's scan: left for the tab that has that run */
        // the pages go to that run's Quick PCR: open already (the tab the scan left from), or opened now (a tab that was loaded again)
        if (!(ed && ed.quick && ed.quick.recordId === p.recordId)) { const run = currentRun(); if (ed || !run || run.recordId !== p.recordId || run.locked || !catalog) continue; await openQuick(); if (!(ed && ed.quick && ed.quick.recordId === p.recordId)) continue; }
        const qk = ed.quick, c = await nativeCall({ type: 'claim', id: item.id }), sc = c && c.scan; if (!sc) continue;
        const got = (Array.isArray(sc.pages) ? sc.pages : []).filter(x => typeof x === 'string' && x.length > 100);
        if (!got.length) { nativeCall({ type: 'consume', id: sc.id }); continue; }
        const urls = []; let first = null;
        for (const g of got) { const raw = g.startsWith('data:') ? g : 'data:image/jpeg;base64,' + g;
          try { const bin = atob(raw.slice(raw.indexOf(',') + 1)), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
            const cv = await photoCanvas(new Blob([u], { type: 'image/jpeg' })); if (!first) first = cv; urls.push(fitCanvas(cv, 2000).toDataURL('image/jpeg', 0.85)); }
          catch (e) { urls.push(raw); } } /* a page that will not draw here is kept as the app gave it */
        const doc = await attPut(p.type, p.docId, p.replace, urls, null, p.recordId);
        if (first && !attThumbs.has(doc.id)) attThumbs.set(doc.id, thumbOf(first));
        await nativeCall({ type: 'consume', id: sc.id });
        pendingScan = null; await sset({ pendingScan: null });
        if (ed && ed.quick === qk) { qk.attView = true; qk.shot = null; qk.cam = null; qk.attMore = null; renderEditor(); if (featureOn('aiPaper')) aiReadDoc(doc); else if (p.type === 'Facesheet') attReadFacesheet(urls[0]); }
        break;
      }
    } catch (e) { /* tried again on the next turn: a claim runs out and the scan is listed again */ } finally { pollingScans = false; }
    if (!pendingScan && scanPoll) { clearInterval(scanPoll); scanPoll = null; }
  }
  for (const ev of ['visibilitychange', 'focus', 'pageshow']) addEventListener(ev, () => { if (pendingScan && document.visibilityState !== 'hidden') scanPollNow(); });
  (async () => { const st = await sget('pendingScan'); if (!st.pendingScan || !st.pendingScan.quick || Date.now() - st.pendingScan.at > 30 * 60 * 1000) return; pendingScan = st.pendingScan; scanWatch(); })();
  // a paper, large: every page as wide as the screen, a tap on a page for its full size, to check it against the form
  async function attShow(d) {
    const qk = ed.quick, key = attKey(qk.recordId, d.id), pages = (await sget(key))[key] || [];
    if (!pages.length) { askBox(d.sent ? 'On the run in ESO' : 'Not kept here', d.sent ? 'This one has gone to ESO and is no longer kept on this device. Open ESO\'s own Attachments to see it.' : 'Its pages are not on this device any more.', [['OK', null]]); return; }
    if (d.pdf) { try { const u = URL.createObjectURL(dataBlob(pages[0])); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000); } catch (e) { /* the browser would not open it */ } return; }
    if (!shadow) return; const old = shadow.querySelector('[data-attview]'); if (old) old.remove();
    const ov = document.createElement('div'); ov.dataset.attview = d.id;
    ov.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.94);overflow:auto;-webkit-overflow-scrolling:touch;padding:56px 10px 14px;box-sizing:border-box;text-align:center';
    ov.innerHTML = `<div style="position:fixed;top:8px;left:12px;right:12px;display:flex;justify-content:space-between;align-items:center;color:#fff;font:700 16px system-ui,sans-serif;pointer-events:none"><span>${esc(d.type)} · ${pages.length} page${pages.length === 1 ? '' : 's'} · tap a page for full size</span><button type="button" data-attviewclose style="pointer-events:auto;border:0;border-radius:10px;background:#fff;color:#0f172a;font:700 16px system-ui,sans-serif;padding:10px 18px;cursor:pointer">Close</button></div>`;
    ov.querySelector('[data-attviewclose]').addEventListener('click', () => ov.remove());
    shadow.appendChild(ov);
    for (const p of pages) { try { const c = await photoCanvas(dataBlob(p), 2600); if (!ov.isConnected) return; c.dataset.attpage = '1'; c.style.cssText = 'display:block;margin:0 auto 12px;max-width:100%;height:auto;background:#fff;border-radius:6px;cursor:zoom-in';
      c.addEventListener('click', () => { const big = c.style.maxWidth === 'none'; c.style.maxWidth = big ? '100%' : 'none'; c.style.cursor = big ? 'zoom-in' : 'zoom-out'; }); ov.appendChild(c); } catch (e) { /* a page that will not draw is left out */ } }
  }
  // a paper that is removed or replaced takes what was read off it with it (the owner, 2026-12-09: no reason to stack those up):
  // its report goes from the Attachments page and from what the narrative is written from. What it put on the form stays, as
  // the report itself said ("it is yours to change").
  function aiDocsDrop(ids) { const ai = ed && ed.quick && ed.quick.ai; if (!ai || !Array.isArray(ai.docs) || !ids.length) return; ai.docs = ai.docs.filter(d => !ids.includes(d.id)); clearTimeout(quickSaveTimer); quickSaveTimer = setTimeout(quickSave, 400); }
  async function attRemove(id) {
    const qk = ed.quick; await attLoad();
    const list = attIndex[qk.recordId] || [], d = list.find(x => x.id === id); if (!d || d.sent || d.queued) return;
    list.splice(list.indexOf(d), 1); attThumbs.delete(id); aiDocsDrop([id]);
    await sremove([attKey(qk.recordId, id)]); await attStore();
    renderEditor();
  }
  // ---- the facesheet: read by the iPad's own text recognition (the ESO Save app's reader), the labels on it matched to the
  // form's questions, and the crew asked before anything is put on the form
  async function attReadFacesheet(jpeg) {
    const qk = ed.quick; if (!nativeOcr || !parseFacesheet) return;
    qk.fsBusy = true; qk.fs = null; renderEditor();
    let text = null;
    try { const r = await nativeCall({ type: 'ocr', image: jpeg.split(',')[1] }); text = r && r.text ? r.text : null; } catch (e) { text = null; }
    if (!ed || ed.quick !== qk) return;
    qk.fsBusy = false;
    const plan = text ? facesheetPlan(parseFacesheet(text), (facilityTypes && facilityTypes.lists) || null) : null;
    qk.fs = plan ? { plan, lines: plan.lines, skipped: plan.skipped, text } : { lines: [], skipped: [], text: '' };
    renderEditor();
  }
  // what was read goes onto the form as answers (the medic sees it, and can change it); what the form has no question for
  // (a middle name, the SSN, the phones) rides along with the next Send as the Patient page's own saves
  function attFacesheetApply() {
    const qk = ed.quick, fs = qk.fs; if (!fs || !fs.plan) return;
    const Q = (id) => (quickAll().find(x => x.q.id === id) || {}).q;
    const line = (id, v) => { const q = Q(id); if (!q || !v) return; if (utoOf(q)) utoPick(q, null); quickAnswer(q, String(v).trim()); };
    const extra = []; let zip = null, city = null, stateId = null;
    for (const op of fs.plan.patient) {
      const r = op.fieldRef;
      if (r === 'PATIENTLASTNAME') line('pLast', op.value);
      else if (r === 'PATIENTFIRSTNAME') line('pFirst', op.value);
      else if (r === 'PATIENTDOB') { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(op.value)), q = Q('dob'); if (m && q) quickAnswer(q, { m: String(Number(m[1])), d: String(Number(m[2])), y: m[3] }); }
      else if (r === 'PATIENTSEXID' || r === 'PATIENTGENDERID' || r === 'PATIENTETHNICITYID' || r === 'PATIENTRACEIDS') {
        const f = quickField(r), q = quickAll().map(x => x.q).find(x => x.field === r); if (!f) { extra.push(op); continue; }
        if (q && utoOf(q)) utoPick(q, null);
        ed.fields[f.a] = { r: f.r, t: f.t, v: f.t === 'multiselect' ? [op.value] : op.value, l: f.l };
        quickFieldPicked(f);
      }
      else if (r === 'PATIENTADDRESS1') line('addr', op.value);
      else if (r === 'PATIENTZIP') zip = String(op.value || '').replace(/\D/g, '').slice(0, 5);
      else if (r === 'PATIENTCITY') city = String(op.value || '');
      else if (r === 'PATIENTSTATE') stateId = op.value;
      else extra.push(op);
    }
    if (zip && zip.length === 5) quickSetZip(zip, { city, stateId });
    qk.fsExtra = extra; qk.fs = null;
    quickSettle(); renderEditor();
  }
  // the place of a zip: the only one ESO has, or, where the zip lies in several, the one a copied or a read address names
  function placePick(zip, list) {
    if (!Array.isArray(list) || !list.length) return null;
    if (list.length === 1) return list[0];
    const h = ed.quick.ans.placeHint; if (!h || h.zip !== zip) return null;
    const low = (t) => String(t || '').trim().toLowerCase().replace(/\s+county$/, '');
    if (h.placeId) { const p = list.find(x => String(x.placeId) === String(h.placeId)); if (p) return p; }
    let c = h.county ? list.filter(x => low(x.county) === low(h.county)) : list;
    if (c.length !== 1 && h.city) { const c2 = (c.length ? c : list).filter(x => low(x.city) === low(h.city)); if (c2.length) c = c2; }
    return c.length === 1 ? c[0] : null;
  }
  // a zip put on the form from somewhere else (the scene, a facesheet): its place is looked up like a typed one, and what came
  // with it (a city, a county) picks among several
  function quickSetZip(zip, hint) {
    const qk = ed.quick, q = (quickAll().find(x => x.q.zip) || {}).q; if (!q) return;
    delete qk.ans.place; qk.placeFail = null;
    quickAnswer(q, zip);
    qk.ans.placeHint = { ...(hint || {}), zip };
    const p = placePick(zip, (qk.places || {})[zip]); if (p) qk.ans.place = p;
  }
  // "Copy from scene": the run's scene address onto the patient's, one tap, where they are the same
  async function quickSceneCopy(pick) {
    const qk = ed.quick;
    let list = qk.sceneList;
    if (pick === undefined) {
      const r = await pageAsk('sceneAddress', { recordId: qk.recordId }, 20000);
      if (!ed || ed.quick !== qk) return;
      list = r && Array.isArray(r.list) ? r.list : [];
      // the same address under both of the scene's two forms is one address
      list = list.filter((x, i) => list.findIndex(y => y.address1.toLowerCase() === x.address1.toLowerCase() && y.zip === x.zip) === i);
      qk.sceneList = list.length > 1 ? list : null;
      qk.sceneNote = list.length ? null : 'This run has no scene address yet (pull CAD, or enter it on ESO\'s Incident tab).';
      if (list.length !== 1) { renderEditor(); return; }
      pick = 0;
    }
    const s = (list || [])[pick]; if (!s) return;
    qk.sceneList = null; qk.sceneNote = null;
    const Q = (id) => (quickAll().find(x => x.q.id === id) || {}).q, aq = Q('addr'), pq = Q('apt');
    if (aq) { if (utoOf(aq)) utoPick(aq, null); quickAnswer(aq, s.address1); }
    if (pq) quickAnswer(pq, s.address2 || null);
    const st = s.stateId != null ? s.stateId : (() => { const L = (facilityTypes && facilityTypes.lists && facilityTypes.lists.states) || (ESO_LISTS && ESO_LISTS.states) || []; const x = L.find(y => y.abbr === s.state || y.name === s.state); return x ? x.id : null; })();
    if (s.zip && s.zip.length === 5) quickSetZip(s.zip, { placeId: s.placeId, county: s.county, city: s.city, stateId: st });
    quickSettle(); renderEditor();
  }
  // ---- sending: every document not on the run yet is marked to go, then they go one at a time. One that gets no answer
  // (no signal) stays marked and goes by itself when ESO answers again, from whichever ESO page is open; one ESO refuses is
  // shown as refused and is not tried again by itself.
  async function quickAttSend(recordId) {
    await attLoad();
    const list = attWaiting(recordId); if (!list.length) return null;
    for (const d of list) { d.queued = true; d.failed = false; delete d.error; }
    await attStore();
    attFore = true;
    try { return await attPump(); } finally { attFore = false; }
  }
  // Paperwork taken off on the form after it went to ESO (the owner, 2026-12-11): ESO's own delete of each of its pages, with
  // the send. One ESO does not answer for stays marked and goes with the next send. What was read from it goes with it.
  async function quickAttOff(recordId) {
    await attLoad();
    const key = 'qpcr:' + recordId, d = (await sget(key))[key] || null, others = d && Array.isArray(d.attGone) ? d.attGone : [];
    const docs = attOf(recordId).filter(x => x.sent && x.off); if (!docs.length && !others.length) return null;
    const run = lastStatus && (lastStatus.runs || []).find(r => r.recordId === recordId), onRun = (run && run.attachments) || [];
    const res = { off: 0, left: 0, refused: [] }, dropped = [];
    for (const doc of docs) {
      // its pages by the ids ESO gave them; one sent before those were kept, by its label when no other document shares it
      const shared = attOf(recordId).some(x => x !== doc && x.sent && x.label === doc.label);
      const ids = (doc.ids || []).length ? doc.ids : shared ? [] : onRun.filter(a => (a.description || '') === doc.label).map(a => String(a.itemId));
      if (!ids.length) { res.refused.push(`${doc.type}: its pages on the run could not be told apart from here. Delete it in ESO's own Attachments.`); const x = attOf(recordId).find(y => y.id === doc.id); if (x) delete x.off; continue; }
      const p = await pageAsk('attachRemove', { recordId, ids, label: doc.label || doc.type }, 40000 * ids.length);
      await attLoad();
      const cur = attOf(recordId).find(y => y.id === doc.id); if (!cur) continue;
      if (p && Array.isArray(p.gone) && p.gone.length) cur.ids = (cur.ids || ids).map(String).filter(id => !p.gone.includes(id));
      if (p && p.ok) { attIndex[recordId] = attOf(recordId).filter(y => y.id !== doc.id); attThumbs.delete(doc.id); dropped.push(doc.id); await sremove([attKey(recordId, doc.id)]); res.off++; }
      else if (p && !p.net && p.error) { delete cur.off; res.refused.push(`${doc.type}: ${p.error}`); }
      else res.left++;
      await attStore();
    }
    const still = [];
    for (const g of others) {
      const p = await pageAsk('attachRemove', { recordId, ids: [String(g.itemId)], label: g.name || 'an attachment' }, 40000);
      if (p && p.ok) res.off++; else if (p && !p.net && p.error) res.refused.push(`${g.name || 'A file'}: ${p.error}`); else { res.left++; still.push(g); }
    }
    // the form's saved copy: what was read from a document that is gone goes with it, and the list of what is still to come off
    { const cur = (await sget(key))[key]; if (cur) { cur.attGone = still; if (cur.ai && Array.isArray(cur.ai.docs) && dropped.length) cur.ai.docs = cur.ai.docs.filter(x => !dropped.includes(x.id)); await sset({ [key]: cur }); } }
    if (res.refused.length) alert(`ESO Save: ${res.refused.length === 1 ? 'an attachment' : res.refused.length + ' attachments'} could not be taken off the run:\n${res.refused.map(x => '• ' + x).join('\n')}`);
    return res;
  }
  const attOffSays = (o) => !o ? '' : [o.off ? `${o.off} attachment${o.off === 1 ? '' : 's'} taken off the run` : '', o.left ? `${o.left} still to come off (no answer from ESO): ${o.left === 1 ? 'it goes' : 'they go'} with the next Send to ESO` : ''].filter(Boolean).join('; ');
  async function attPump() {
    if (attBusy) return null;
    attBusy = true; attTryAt = Date.now();
    const res = { sent: 0, pages: 0, left: 0, refused: [] };
    try {
      await attLoad();
      pump: for (const rid of Object.keys(attIndex)) {
        const run = lastStatus && (lastStatus.runs || []).find(r => r.recordId === rid); if (!run) continue;
        for (const doc of attOf(rid).slice()) {
          if (!doc.queued || doc.sent) continue;
          if (doc.lease && doc.leaseBy !== TAB_ID && Date.now() - doc.lease < 180000) continue; // another tab has it in hand
          const key = attKey(rid, doc.id), pages = (await sget(key))[key];
          if (!Array.isArray(pages) || !pages.length) { attIndex[rid] = attOf(rid).filter(x => x.id !== doc.id); await attStore(); continue; }
          doc.lease = Date.now(); doc.leaseBy = TAB_ID; await attStore();
          const label = docLabel(run, doc.type), scanId = 'q:' + doc.id, rest = pages.slice(doc.done || 0);
          const p = await new Promise(resolve => {
            attWait.set(scanId, resolve);
            setTimeout(() => { if (attWait.get(scanId) === resolve) { attWait.delete(scanId); resolve({ ok: false, net: true, pages: 0, error: 'No answer.' }); } }, 130000 * rest.length);
            toPage('action', { name: 'attachUpload', recordId: rid, label, type: doc.type, replace: !!doc.replace && !doc.done, pages: rest.map(dataBlob), ext: doc.pdf ? 'pdf' : 'jpg', names: doc.names ? doc.names.slice(doc.done || 0) : null, scanId });
          });
          await attLoad();
          const d = attOf(rid).find(x => x.id === doc.id); if (!d) continue;
          delete d.lease; delete d.leaseBy;
          d.done = (d.done || 0) + (Number(p.pages) || 0);
          if (Array.isArray(p.ids) && p.ids.length) d.ids = (d.ids || []).concat(p.ids.map(String));
          if (p.ok) { d.sent = Date.now(); d.queued = false; d.label = label; delete d.error; if (featureOn('ai') && !doc.pdf) d.kept = true; else await sremove([key]); res.sent++; res.pages += pages.length; }
          else { d.error = p.error || 'ESO did not take it.'; if (!p.net) { d.queued = false; d.failed = true; res.refused.push(`${doc.type}: ${d.error}`); } }
          await attStore();
          if (!p.ok && p.net) break pump; // no signal: the rest wait with it
        }
      }
      res.left = Object.values(attIndex).reduce((n, l) => n + l.filter(d => d.queued && !d.sent).length, 0);
    } finally { attBusy = false; }
    if (tplWin && ed && ed.quick) quickAutoSay();
    if (tplWin && ed && ed.quick) { if (ed.quick.attView && !ed.quick.shot) renderEditor(); else { const b = tplWin.querySelector('[data-qact=att]'); if (b) b.textContent = attButton(ed.quick.recordId); } }
    return res;
  }
  // what a send did with the paperwork, in a few words
  const attSays = (r) => !r ? '' : [r.sent ? `${r.sent} attachment${r.sent === 1 ? '' : 's'} on the run` : '', r.left ? `${r.left} attachment${r.left === 1 ? '' : 's'} kept on this tablet (no answer from ESO): ${r.left === 1 ? 'it goes' : 'they go'} by ${r.left === 1 ? 'itself' : 'themselves'} when the signal is back` : ''].filter(Boolean).join('; ');
  function onAttachProgress(p) { if (off() || !attFore) return; showVeilMessage(`Attaching ${p.label}…`, `Page ${p.page} of ${p.pages}. Stay on this page until it says attached.`); }
  function onAttached(p) { const w = attWait.get(p.scanId); if (w) { attWait.delete(p.scanId); w(p); } }
  // the Attachments page of the Quick PCR: what is this paperwork, the camera, and what is here already
  function quickAttView() {
    const qk = ed.quick, run = currentRun(), docs = attOf(qk.recordId), s = qk.shot;
    if (qk.attMore && !s && !qk.cam) { const doc = docs.find(d => d.id === qk.attMore.docId), n = doc ? doc.n : 0;
      return `<h2>Monitor Printout · ${n} picture${n === 1 ? '' : 's'} so far</h2><div style="font-size:20px;font-weight:800;margin:14px 0 10px" data-attmore>Another monitor picture?</div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;margin:0 0 12px"><button type="button" class="tb pri" data-att="moreyes" style="font-size:18px;padding:16px 28px">Yes, take another</button><button type="button" class="tb sec" data-att="moreno" style="font-size:18px;padding:16px 28px">No, that is all</button></div>
        <div class="muted">They go on the run as one attachment${featureOn('aiPaper') ? ', and are read together once you say that is all' : ''}.</div>
        <div data-atttip style="margin-top:12px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:10px 14px;font-size:15px;color:#1e3a8a">${esc(STRIP_TIP)}<canvas data-helpimg="strip-fold.jpg" data-stripex role="img" aria-label="Example: a long strip folded into sections, each scanned as its own page" width="2" height="2" style="display:none;max-width:100%;height:auto;margin-top:10px;border:1px solid #bfdbfe;border-radius:10px;background:#fff"></canvas></div>`; }
    if (qk.cam && !s) { const cam = qk.cam, doc = cam.docId ? docs.find(d => d.id === cam.docId) : null, title = `${esc(cam.type)}${doc ? ` · page ${doc.n + 1}` : ''}`;
      return cam.error ? `<h2>${title}</h2><div data-camerr style="color:#b91c1c;font-weight:600;margin:6px 0">${esc(cam.error)}</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin:10px 0"><button type="button" class="tb pri" data-cam="again">Try the camera again</button><button type="button" class="tb sec" data-cam="file">Choose a file instead</button><button type="button" class="tb sec" data-cam="cancel">Cancel</button></div>`
        : `<h2>${title}: take the picture</h2>${cam.type === 'Monitor Printout' ? `<div data-atttip style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:10px 14px;font-size:15px;color:#1e3a8a;margin:0 0 8px"><b>${esc(STRIP_TIP)}</b></div>` : ''}<div class="muted">Hold the whole page up to the camera, flat and in focus (a darker surface behind the paper helps). The first time, the browser asks to use the camera: allow it.</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin:10px 0"><button type="button" class="tb pri" data-cam="snap">📷 Take the picture</button><button type="button" class="tb sec" data-cam="file">Choose a file instead</button><button type="button" class="tb sec" data-cam="cancel">Cancel</button></div>
        <video data-camview autoplay playsinline muted style="display:block;max-width:100%;max-height:62vh;border:1px solid #cbd5e1;border-radius:8px;background:#0f172a"></video>`; }
    if (s) {
      const doc = s.docId ? docs.find(d => d.id === s.docId) : null, title = `${esc(s.type)}${doc ? ` · page ${doc.n + 1}` : ''}`;
      if (s.adjust) return `<h2>${title}: put the four corners on the page</h2><div class="muted">Drag each blue dot onto a corner of the paper.</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin:10px 0"><button type="button" class="tb pri" data-att="corners">Use these corners</button><button type="button" class="tb sec" data-att="whole">Use the whole photo</button></div>
        <div data-shotadjust style="position:relative;display:inline-block;margin:0 0 10px;touch-action:none;user-select:none;-webkit-user-select:none"></div>`;
      return `<h2>${title}</h2><div class="muted">${s.found ? 'The page was found and straightened.' : s.byHand ? 'Straightened to the corners you set.' : 'This is the whole photo: the edges of the page could not be told from what is behind it (a darker surface under the paper helps).'}</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin:10px 0"><button type="button" class="tb pri" data-att="keep">Keep it</button><button type="button" class="tb sec" data-att="retake">Take it again</button><button type="button" class="tb sec" data-att="adjust">Set the corners by hand</button><button type="button" class="tb sec" data-att="drop">Cancel</button></div>
        <div data-shotview style="margin:0 0 10px"></div>`;
    }
    const ask = qk.attAsk, small = 'style="padding:8px 14px;min-height:40px;font-size:15px"';
    const state = (d) => d.sent && d.off ? 'comes off the run with Send to ESO' : d.sent ? `on the run · sent ${hhmm(d.sent)}` : d.failed ? `ESO would not take it: ${d.error || ''}` : d.queued ? 'going to ESO when the signal is back' : 'goes with Send to ESO';
    const row = (d) => { const single = (DOC_TYPES.find(t => t[0] === d.type) || [])[1], open = !d.sent && !d.queued;
      return `<div class="attdoc" data-attdoc="${esc(d.id)}" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;border:1px solid ${d.failed ? '#dc2626' : '#cbd5e1'};border-radius:12px;padding:10px;margin:8px 0;background:#fff">
        <div data-attthumb="${esc(d.id)}" style="width:90px;min-height:60px;display:flex;align-items:center;justify-content:center;background:#f1f5f9;border-radius:8px;overflow:hidden"></div>
        <div style="flex:1;min-width:160px"><b>${esc(d.type)}</b><div class="muted" data-attstate>${d.pdf ? `PDF · ${esc((d.names || [])[0] || '')}` : `${d.n} page${d.n === 1 ? '' : 's'}`} · ${esc(state(d))}</div></div>
        ${open && !single && !d.pdf && d.n < DOC_PAGES && !d.failed ? `<button type="button" class="bub" data-attpage="${esc(d.id)}" ${small}>＋ Add a page</button>` : ''}${open ? `<button type="button" class="bub more" data-attdel="${esc(d.id)}" ${small}>Remove</button>` : ''}${d.sent ? (d.off ? `<button type="button" class="bub" data-atton="${esc(d.id)}" ${small}>Keep it on the run</button>` : `<button type="button" class="bub more" data-attoff="${esc(d.id)}" ${small} title="Off the run in ESO with the next Send to ESO">Remove</button>`) : ''}</div>`; };
    // what is on the run and did not come from this form (added in ESO's own Attachments): listed, and taken off the same way
    const mineIds = new Set(docs.flatMap(d => (d.ids || []).map(String))), mineLabels = new Set(docs.filter(d => d.sent && !(d.ids || []).length && d.label).map(d => d.label)), goneIds = new Set((qk.attGone || []).map(g => String(g.itemId)));
    const others = run && Array.isArray(run.attachments) ? run.attachments.filter(a => a && a.itemId != null && !mineIds.has(String(a.itemId)) && !mineLabels.has(a.description || '')) : [];
    const otherRow = (a) => { const off = goneIds.has(String(a.itemId));
      return `<div class="attdoc" data-attother="${esc(String(a.itemId))}" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;border:1px solid #cbd5e1;border-radius:12px;padding:10px;margin:8px 0;background:#fff">
        <div style="width:90px;min-height:60px;display:flex;align-items:center;justify-content:center;background:#f1f5f9;border-radius:8px;font-weight:700">ESO</div>
        <div style="flex:1;min-width:160px"><b>${esc(a.description || a.name || 'A file')}</b><div class="muted" data-attstate>${esc(a.description && a.name ? a.name + ' · ' : '')}${off ? 'comes off the run with Send to ESO' : 'on the run · added in ESO'}</div></div>
        ${off ? `<button type="button" class="bub" data-attotheron="${esc(String(a.itemId))}" ${small}>Keep it on the run</button>` : `<button type="button" class="bub more" data-attotheroff="${esc(String(a.itemId))}" ${small} title="Off the run in ESO with the next Send to ESO">Remove</button>`}</div>`; };
    const fs = qk.fsBusy ? '<div class="qq" data-fsbox><div class="qt">Reading the facesheet…</div></div>'
      : qk.fs ? `<div class="qq" data-fsbox><div class="qt">${qk.fs.lines.length ? 'Read from the facesheet' : 'The facesheet could not be read'}</div>
          ${qk.fs.lines.length ? `<div class="muted">These go onto the form (the Patient tab), over what is there for them. Check them there.</div><ul style="margin:6px 0 8px 18px;padding:0;line-height:1.5">${qk.fs.lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul>` : '<div class="muted">Nothing on it could be read into the form. It is still attached; the Patient tab is yours to fill, or take it again (the whole page in the frame, no glare).</div>'}
          ${qk.fs.skipped.length ? `<div class="muted" style="margin:0 0 8px">Left blank: ${esc(qk.fs.skipped.join('; '))}.</div>` : ''}
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin:8px 0 0">${qk.fs.lines.length ? '<button type="button" class="tb pri" data-att="fsyes">Put these on the form</button>' : ''}<button type="button" class="tb sec" data-att="fsno">${qk.fs.lines.length ? 'Not now' : 'OK'}</button></div></div>` : '';
    const eso = run && Array.isArray(run.attachments) ? run.attachments.length : null;
    const from = attFrom();
    return `<h2>Attachments</h2><div class="muted">${from === 'file' ? 'Tap what the paperwork is and pick the file: pictures or a PDF, kept as they are.' : nativeScanner ? 'Tap what the paperwork is and the ESO Save scanner opens: it finds the page, takes it by itself and straightens it. Tap ◀ Safari in the top-left corner to come back, and the pages attach themselves here.' : 'Tap what the paperwork is and the camera opens. Each page is straightened.'} They are kept on this device and go onto the run with <b>Send to ESO</b>, named for what they are.</div>
      ${pendingScan && pendingScan.recordId === qk.recordId ? `<div data-scanwait style="margin:10px 0;background:#eff6ff;border:2px solid #1d4ed8;border-radius:10px;padding:12px 14px;font-size:16px;color:#1e3a8a;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><span style="flex:1;min-width:240px"><b>${esc(pendingScan.type)}: scanning in the ESO Save app.</b> When you are back here the pages attach themselves.</span><button type="button" class="tb sec" data-att="scancancel">Cancel the scan</button></div>` : ''}
      <div class="qq" data-atttypes style="margin:12px 0"><div class="qa" style="margin-bottom:12px"><button type="button" class="bub ${from === 'camera' ? 'on' : ''}" data-attfrom="camera" ${small}>📷 ${nativeScanner ? 'Scan it' : 'Take a photo'}</button><button type="button" class="bub ${from === 'file' ? 'on' : ''}" data-attfrom="file" ${small}>📁 From a file</button></div><div class="qt">What is this paperwork?</div><div class="qa">${DOC_TYPES.map(([t]) => `<button type="button" class="bub ${ask === t ? 'on' : ''}" data-atttype="${esc(t)}">${esc(t)}</button>`).join('')}</div>${qk.attTip ? `<div data-atttip style="margin-top:10px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:12px 14px;font-size:16px;color:#1e3a8a"><b>Monitor Printout.</b> ${esc(nativeScanner ? STRIP_TIP_SCAN : STRIP_TIP)}${attFrom() !== 'file' && (camNativeNow() || nativeScanner) ? '<div style="margin-top:10px"><button type="button" class="tb pri" data-att="tipok" style="font-size:17px;padding:12px 22px">OK, open the ' + (nativeScanner ? 'scanner' : 'camera') + '</button></div>' : ''}</div>` : ''}
        ${ask ? `<div style="margin-top:10px"><b>This run already has a ${esc(ask)}.</b><div class="qa" style="margin-top:8px"><button type="button" class="bub" data-attask="replace">Replace it</button><button type="button" class="bub" data-attask="keep">Keep both</button><button type="button" class="bub more" data-attask="cancel">Cancel</button></div></div>` : ''}</div>
      ${(() => { const open = !stripExShut || (!!qk.attTip && !qk.stripHid); /* (0.20.15; the owner, 2026-12-17) there before Monitor Printout is tapped; it can be shut, and choosing Monitor Printout shows it again */
        return `<div data-stripbox style="margin:0 0 12px;border:1px solid #bfdbfe;background:#eff6ff;border-radius:10px;padding:10px 14px;color:#1e3a8a"><div style="display:flex;align-items:center;gap:10px"><b style="flex:1;font-size:16px">Monitor strips: fold the strip into sections and ${nativeScanner ? 'scan' : 'photograph'} each one</b><button type="button" class="tb sec" data-att="stripex" style="padding:6px 14px;font-size:14px">${open ? 'Hide ▴' : 'Show ▾'}</button></div>${open ? '<canvas data-helpimg="strip-fold.jpg" data-stripex role="img" aria-label="Example: a long strip folded into sections, each scanned as its own page" width="2" height="2" style="display:none;max-width:100%;height:auto;margin-top:10px;border:1px solid #bfdbfe;border-radius:10px;background:#fff"></canvas>' : ''}</div>`; })()}
      ${fs}${aiDocsUi()}
      ${docs.length ? docs.map(row).join('') : '<div class="muted" style="margin:10px 0">Nothing attached from this form yet.</div>'}${others.map(otherRow).join('')}
      ${eso !== null ? `<div class="muted" data-attEso style="margin:8px 0">ESO shows ${eso} file${eso === 1 ? '' : 's'} on this run in all (each page is one file there).</div>` : ''}
      <div class="stepnav"><button type="button" class="tb sec" data-qact="unatt">Back to the form</button><span></span></div>`;
  }
  // the pictures of the Attachments page are canvases, put in after the page is drawn (never an <img>: ESO's page decides
  // what an image may load from)
  function quickAttWire(W) {
    const qk = ed.quick, s = qk.shot;
    W.querySelectorAll('canvas[data-helpimg]').forEach(cv => helpDraw(cv)); /* the example of a folded strip, on a canvas (the way that shows in Safari) */
    { const v = W.querySelector('video[data-camview]'); if (v && camStream) { try { v.srcObject = camStream; const p = v.play(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* the page was redrawn under it */ } } }
    W.querySelectorAll('[data-cam]').forEach(b => b.addEventListener('click', () => {
      const act = b.dataset.cam, cam = qk.cam; if (!cam) return;
      if (act === 'snap') { camSnap(); return; }
      camStop(); qk.cam = null;
      if (act === 'again') attWebcam(cam.type, cam.docId, cam.replace);
      else if (act === 'file') { qk.attFrom = 'file'; renderEditor(); attCapture(cam.type, cam.docId, cam.replace); }
      else renderEditor();
    }));
    const view = W.querySelector('[data-shotview]');
    if (view && s) { const c = fitCanvas(s.out, 900); c.style.cssText = 'max-width:100%;max-height:58vh;border:1px solid #cbd5e1;border-radius:8px;display:block'; view.appendChild(c); }
    const adj = W.querySelector('[data-shotadjust]');
    if (adj && s) {
      const c = fitCanvas(s.src, 760); c.style.cssText = 'display:block;max-width:100%;max-height:58vh;border-radius:8px'; adj.appendChild(c);
      const quad = (s.adjQuad = s.adjQuad || (s.quad ? s.quad.map(p => p.slice()) : [[0.08, 0.08], [0.92, 0.08], [0.92, 0.92], [0.08, 0.92]].map(([x, y]) => [x * s.src.width, y * s.src.height])));
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', `0 0 ${s.src.width} ${s.src.height}`); svg.setAttribute('preserveAspectRatio', 'none'); svg.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none';
      const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon'); poly.setAttribute('fill', 'rgba(37,99,235,.15)'); poly.setAttribute('stroke', '#2563eb'); poly.setAttribute('stroke-width', String(Math.max(2, s.src.width / 300)));
      svg.appendChild(poly); adj.appendChild(svg);
      const draw = () => { poly.setAttribute('points', quad.map(p => p.join(',')).join(' ')); dots.forEach((d, i) => { d.style.left = (quad[i][0] / s.src.width * 100) + '%'; d.style.top = (quad[i][1] / s.src.height * 100) + '%'; }); };
      const dots = quad.map((_, i) => { const d = document.createElement('div'); d.dataset.corner = String(i); d.style.cssText = 'position:absolute;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;background:rgba(37,99,235,.35);border:3px solid #2563eb;box-sizing:border-box;touch-action:none;cursor:grab'; adj.appendChild(d);
        const move = (e) => { const r = adj.getBoundingClientRect(); quad[i] = [Math.min(s.src.width, Math.max(0, (e.clientX - r.left) / r.width * s.src.width)), Math.min(s.src.height, Math.max(0, (e.clientY - r.top) / r.height * s.src.height))]; draw(); };
        d.addEventListener('pointerdown', (e) => { e.preventDefault(); try { d.setPointerCapture(e.pointerId); } catch (x) { /* no capture */ } d.addEventListener('pointermove', move); });
        const end = () => d.removeEventListener('pointermove', move);
        d.addEventListener('pointerup', end); d.addEventListener('pointercancel', end);
        return d; });
      draw();
    }
    W.querySelectorAll('[data-attthumb]').forEach(el => { const id = el.dataset.attthumb, d = attOf(qk.recordId).find(x => x.id === id); if (!d) return;
      el.style.cursor = 'zoom-in'; el.title = 'Tap to see it large'; el.addEventListener('click', () => attShow(d));
      const put = (c) => { if (c && el.isConnected && !el.firstChild) { c.style.cssText = 'max-width:90px;max-height:110px;display:block'; el.appendChild(c); } };
      if (d.pdf) { el.textContent = 'PDF'; el.style.fontWeight = '700'; } else if (attThumbs.has(id)) put(attThumbs.get(id)); else if (!d.sent) attThumb(qk.recordId, d).then(put); else el.textContent = '✓'; });
    W.querySelectorAll('[data-attfrom]').forEach(b => b.addEventListener('click', () => { qk.attFrom = b.dataset.attfrom; renderEditor(); }));
    W.querySelectorAll('[data-atttype]').forEach(b => b.addEventListener('click', () => {
      const type = b.dataset.atttype, single = (DOC_TYPES.find(t => t[0] === type) || [])[1], run = currentRun();
      const has = single && (attOf(qk.recordId).some(d => d.type === type) || (run && (run.attachments || []).some(a => a.description === docLabel(run, type))));
      if (has) { qk.attAsk = qk.attAsk === type ? null : type; renderEditor(); return; }
      qk.attAsk = null;
      // a monitor's printout: how to photograph a long strip is said first. On a tablet its own camera covers the screen, so it is
      // acknowledged before the camera opens; on a computer it drops down under the buttons (and is on the webcam's page).
      if (type === 'Monitor Printout') { qk.attTip = true; qk.stripHid = false; renderEditor(); if (attFrom() !== 'file' && (camNativeNow() || nativeScanner)) return; } else if (qk.attTip) { qk.attTip = false; renderEditor(); }
      attCapture(type, null, null);
    }));
    W.querySelectorAll('[data-attask]').forEach(b => b.addEventListener('click', () => {
      const how = b.dataset.attask, type = qk.attAsk; if (!type) return;
      if (how === 'cancel') { qk.attAsk = null; renderEditor(); return; }
      attCapture(type, null, how === 'replace' ? 'replace' : null);
    }));
    W.querySelectorAll('[data-attpage]').forEach(b => b.addEventListener('click', () => { const d = attOf(qk.recordId).find(x => x.id === b.dataset.attpage); if (d) attCapture(d.type, d.id, null); }));
    W.querySelectorAll('[data-attdel]').forEach(b => b.addEventListener('click', () => attRemove(b.dataset.attdel)));
    // one that is on the run: marked to come off with the next Send to ESO, or kept after all
    W.querySelectorAll('[data-attoff],[data-atton]').forEach(b => b.addEventListener('click', async () => { await attLoad(); const d = attOf(ed.quick.recordId).find(x => x.id === (b.dataset.attoff || b.dataset.atton)); if (!d || !d.sent) return; if (b.dataset.attoff) d.off = Date.now(); else delete d.off; await attStore(); renderEditor(); }));
    W.querySelectorAll('[data-attotheroff],[data-attotheron]').forEach(b => b.addEventListener('click', () => { const qk = ed.quick, id = b.dataset.attotheroff || b.dataset.attotheron, run = currentRun(), a = run && (run.attachments || []).find(x => String(x.itemId) === id);
      qk.attGone = (qk.attGone || []).filter(g => String(g.itemId) !== id); if (b.dataset.attotheroff) qk.attGone.push({ itemId: id, name: (a && (a.description || a.name)) || 'a file' }); quickSave(); renderEditor(); }));
    W.querySelectorAll('[data-att]').forEach(b => b.addEventListener('click', () => {
      const act = b.dataset.att, s = qk.shot;
      if (act === 'fsyes') { attFacesheetApply(); return; }
      if (act === 'fsno') { qk.fs = null; renderEditor(); return; }
      if (act === 'scancancel') { scanDrop(); return; }
      if (act === 'stripex') { const open = !stripExShut || (!!qk.attTip && !qk.stripHid); stripExShut = open; qk.stripHid = open; sset({ stripExShut }); renderEditor(); return; }
      if (act === 'tipok') { attCapture('Monitor Printout', null, null); return; }
      if (act === 'moreyes') { const m = qk.attMore; if (m) attCapture('Monitor Printout', m.docId, null); return; }
      if (act === 'moreno') { attMoreDone(); renderEditor(); return; }
      if (!s) return;
      if (act === 'keep') attKeep();
      else if (act === 'retake') attCapture(s.type, s.docId, s.replace);
      else if (act === 'drop') { qk.shot = null; renderEditor(); }
      else if (act === 'adjust') { s.adjust = true; renderEditor(); }
      else if (act === 'whole') { s.adjust = false; s.adjQuad = null; s.found = false; s.byHand = false; s.out = s.src; renderEditor(); }
      else if (act === 'corners') { s.adjust = false; s.quad = s.adjQuad; s.found = false; s.byHand = true; s.out = warpPage(s.src, s.quad); renderEditor(); }
    }));
  }
  // the facesheet reader lives in facesheet.js
  const { RACES, parseFacesheet, splitName, dateOf, ESO_LISTS, facesheetPlan } = typeof ESOSAVE_FACESHEET !== 'undefined' ? ESOSAVE_FACESHEET : {};
  // a short notice in our overlay that goes by itself
  function notice(title, text, ms = 3000) {
    showVeilMessage(title, text);
    if (veil) { const sp = veil.querySelector('.spin'); if (sp) sp.remove(); veil.style.cursor = 'default'; veil.addEventListener('click', hideVeil); }
    const mine = veil;
    setTimeout(() => { if (veil === mine) hideVeil(); }, ms);
  }
  // ================================================================ Templates
  // A crew member's own fill-ins: any of ESO's fields (from the bundle's catalog) with a value,
  // plus items to add (a vital, a treatment, an assessment, a history entry...). Kept in the
  // agency's table under the person's ESO id, private, shared with everyone, or with named
  // people. Filling writes the run the way ESO's app writes, one tab at a time, with a progress
  // bar, and works with no signal (held like any save).
  let catalog = null;
  let tpls = { mine: [], shared: [], everyone: [], at: 0 };
  let tplWin = null, tplView = 'list', ed = null;
  const TPL_URL = AGENCY_DB.url + '/esosave_templates', SHARE_URL = AGENCY_DB.url + '/esosave_template_shares';
  const TPL_PAGES = [['incident', 'Incident'], ['patient', 'Patient'], ['vitals', 'Vitals'], ['flowchartTreatments', 'Flowchart'], ['assessments', 'Assessments'], ['narrative', 'Narrative'], ['forms', 'Forms'], ['billing', 'Billing'], ['signatures', 'Signatures']];
  const ITEM_NAMES = { vital: 'Vital signs', treatment: 'Treatments', assessment: 'Assessments', history: 'Patient history', allergy: 'Allergies', medication: 'Home medications', belonging: 'Belongings', sign: 'Signs and symptoms', protocol: 'Protocols used', immunization: 'Immunizations' };
  const ITEM_ONE = { vital: 'a vital', treatment: 'a treatment', assessment: 'an assessment', history: 'a history entry', allergy: 'an allergy', medication: 'a medication', belonging: 'a belonging', sign: 'a sign or symptom', protocol: 'a protocol', immunization: 'an immunization' };
  const ITEM_KEY = { treatment: 'flowchartTreatmentRegistryId', history: 'itemId', allergy: 'itemId', medication: 'itemId', belonging: 'itemId', sign: 'signId', protocol: 'protocolsUsedId', immunization: 'immunizationTypeId' };
  const SHORT_NAMES = { cpr: 'CPR', acs: 'ACS', mvc: 'MVC', css: 'CSS', lapss: 'LAPSS', mend: 'MEND', ob: 'OB', ebola: 'Ebola', ppe: 'PPE', emd: 'EMD', cad: 'CAD' };
  const humanize = (seg) => SHORT_NAMES[String(seg || '').toLowerCase()] || String(seg || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_.]/g, ' ').replace(/^./, c => c.toUpperCase()).replace(/\bId\b/g, '').trim();
  // what a template holds, in a few words: "3 fields · 1 vital · 2 treatments"
  const tplHeld = (t) => { const nf = Object.keys((t.body && t.body.fields) || {}).length, its = (t.body && t.body.items) || []; const kinds = {}; for (const it of its) kinds[it.kind] = (kinds[it.kind] || 0) + 1; return [`${nf} field${nf === 1 ? '' : 's'}`].concat(Object.entries(kinds).map(([k, n]) => `${n} ${n === 1 ? (ITEM_ONE[k] || k).replace(/^(a|an) /, '') : (ITEM_NAMES[k] || k).toLowerCase()}`)).join(' · '); };
  // a template's description rides in its body (the table has no column for it)
  const tplDesc = (t) => (t && t.body && typeof t.body.desc === 'string' ? t.body.desc : '').trim();
  // the template of one's own that was made from this run, if any (its body remembers the run)
  const tplOfRun = (recordId) => (tpls.mine || []).find(t => t.body && t.body.from && t.body.from.record === recordId) || null;
  const TPL_WARNING = 'Title and describe this template in as much detail as you can, so it is never used on a call it does not fit. Take out anything that identifies the patient before you save.';
  const tplHeaders = (extra) => ({ apikey: AGENCY_DB.key, Authorization: 'Bearer ' + AGENCY_DB.key, 'Content-Type': 'application/json', ...(extra || {}) });
  async function tplReq(url, opts) {
    const r = await fetch(url, { ...opts, headers: tplHeaders(opts && opts.headers) });
    if (!r.ok) throw new Error('table ' + r.status);
    const t = await r.text(); return t ? JSON.parse(t) : null;
  }
  // ---- the table
  async function tplLoad() {
    if (!userId) return;
    const shares = await tplReq(`${SHARE_URL}?person_id=eq.${encodeURIComponent(userId)}&select=template_id`);
    const ids = (shares || []).map(x => x.template_id);
    const or = [`owner_id.eq.${userId}`, 'share.eq.everyone'].concat(ids.length ? [`id.in.(${ids.join(',')})`] : []);
    const rows = await tplReq(`${TPL_URL}?or=(${or.join(',')})&select=id,owner_id,owner_name,name,body,share,approved,approved_by,updated_at&order=name.asc`);
    const mine = [], shared = [], everyone = [];
    // another's shared template is seen only once a manager approved it; one's own always
    for (const r of rows || []) { if (r.owner_id === userId) mine.push(r); else if (!r.approved) continue; else if (r.share === 'everyone') everyone.push(r); else shared.push(r); }
    tpls = { mine, shared, everyone, at: Date.now(), who: userId };
    await sset({ tpls });
  }
  async function tplSave(t) {
    const row = { owner_id: userId, owner_name: user, name: t.name, body: t.body, share: t.share, updated_at: new Date().toISOString() };
    // a private template is the person's own and needs nobody's approval; a shared one is seen by
    // others once a manager approves it (the owner's and an approving manager's stand approved as
    // saved), and a change to a shared one puts it back in the queue
    if (t.share === 'private' || can('approveTemplates')) Object.assign(row, { approved: true, approved_by: t.share === 'private' ? null : user, approved_at: t.share === 'private' ? null : new Date().toISOString() }); else Object.assign(row, { approved: false, approved_by: null, approved_at: null });
    if (t.id) row.id = t.id;
    const out = await tplReq(TPL_URL, { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify(row) });
    const saved = Array.isArray(out) ? out[0] : out;
    const id = (saved && saved.id) || t.id;
    if (id) {
      await tplReq(`${SHARE_URL}?template_id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
      if (t.share === 'some' && t.people.length) await tplReq(SHARE_URL, { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(t.people.map(p => ({ template_id: id, person_id: p.id, person_name: p.name }))) });
    }
    return id;
  }
  async function tplNameTaken(name, share, ownId) {
    const filt = share === 'private' ? `owner_id=eq.${encodeURIComponent(userId)}&share=eq.private` : `share=eq.${encodeURIComponent(share)}`;
    const rows = await tplReq(`${TPL_URL}?${filt}&name=ilike.${encodeURIComponent(name.replace(/[%_\\]/g, '\\$&'))}&select=id,name,owner_id,owner_name`);
    return (rows || []).find(r => r.id !== ownId) || null;
  }
  async function tplPeople(id) { return (await tplReq(`${SHARE_URL}?template_id=eq.${encodeURIComponent(id)}&select=person_id,person_name`)) || []; }
  async function tplDelete(id) { await tplReq(`${TPL_URL}?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }); }
  // ---- the window
  function openTemplates() {
    if (!shadow) return;
    ensureTplWin();
    tplView = 'list'; ed = null;
    renderTemplates();
    if (!catalog) toPage('action', { name: 'catalog' });
    tplLoad().then(() => { if (tplWin && tplView === 'list') renderTemplates(); }).catch(() => { if (tplWin && tplView === 'list') renderTemplates('No signal: showing the templates last seen.'); });
  }
  function closeTemplates() { micStop(); if (tplWin) { tplWin.remove(); tplWin = null; } ed = null; }
  function renderTemplates(note) {
    if (!tplWin) return;
    if (tplView === 'edit') return renderEditor();
    tplWin._page = null;
    if (tpls.who && userId && tpls.who !== userId) { tpls = { mine: [], shared: [], everyone: [], at: 0, who: userId }; note = note || 'No signal: the templates seen on this tablet were another login\'s.'; }
    const run = currentRun();
    const canFill = !!run && !run.locked;
    const held = tplHeld;
    const wait = (t) => t.share !== 'private' && !t.approved ? ' · <span style="color:#b45309;font-weight:600">pending: others see it once a manager approves it under Management; you can use it</span>' : '';
    const row = (t, kind) => `<div class="tpl" data-id="${esc(t.id)}"><div style="flex:1;min-width:160px"><div class="tn">${esc(t.name)}</div>${tplDesc(t) ? `<div class="desc">${esc(tplDesc(t))}</div>` : ''}<div class="by">${kind !== 'mine' ? `shared by ${esc(t.owner_name || '')}` : (t.share === 'everyone' ? 'yours, shared with everyone' : t.share === 'some' ? 'yours, shared with some people' : 'yours, private')} · ${esc(held(t))}${kind === 'mine' ? wait(t) : ''}</div></div>
      <button class="tb pri" data-act="fill" ${canFill ? '' : 'disabled title="Open an unlocked run first"'}>Fill this run</button>
      ${kind === 'mine' ? '<button class="tb sec" data-act="edit">Edit</button><button class="tb sec" data-act="copy" title="A new template of your own, starting from this one">Copy</button><button class="tb danger" data-act="delete">Delete</button>' : '<button class="tb sec" data-act="copy" title="A new template of your own, starting from this one">Copy to mine</button>' + (can('deleteTemplates') ? '<button class="tb danger" data-act="delete" title="A manager\'s delete: the owner and everyone it was shared with lose it">Delete</button>' : '')}</div>`;
    // a copy's name: "(copy)", then "(copy 2)", "(copy 3)"... among the person's own
    const copyName = (name) => { const base = name.replace(/ \(copy( \d+)?\)$/, ''); const taken = new Set(tpls.mine.map(x => x.name.toLowerCase())); let n = 1, cand = `${base} (copy)`; while (taken.has(cand.toLowerCase())) { n++; cand = `${base} (copy ${n})`; } return cand; };
    tplWin.innerHTML = `<div class="tophead"><h1>Templates</h1><button class="tb" data-act="new">New template</button><button class="tb sec" data-act="close">Close</button></div>
      <div class="body">
        ${note ? `<div class="muted">${esc(note)}</div>` : ''}
        ${canFill ? '' : `<div class="muted">Open a run in ESO to fill one; templates can be made at any time.</div>`}
        <h2>My templates</h2>${tpls.mine.length ? tpls.mine.map(t => row(t, 'mine')).join('') : '<div class="muted">None yet. New template makes one.</div>'}
        <h2>Templates others shared with you</h2>${tpls.shared.length ? tpls.shared.map(t => row(t, 'shared')).join('') : '<div class="muted">None.</div>'}
        <h2>Templates others shared to everyone</h2>${tpls.everyone.length ? tpls.everyone.map(t => row(t, 'everyone')).join('') : '<div class="muted">None.</div>'}
      </div>`;
    tplWin.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', async (e) => {
      const act = b.dataset.act; const id = b.closest('.tpl') && b.closest('.tpl').dataset.id;
      const all = [...tpls.mine, ...tpls.shared, ...tpls.everyone]; const t = all.find(x => x.id === id);
      if (act === 'close') closeTemplates();
      else if (act === 'new') startEditor(null);
      else if (act === 'edit' && t) startEditor(t);
      // any template, one's own or another's, copied becomes a new private one of one's own, to change and share
      else if (act === 'copy' && t) startEditor({ ...t, id: null, name: copyName(t.name), share: 'private', owner_id: userId, owner_name: user });
      else if (act === 'delete' && t) { if (t.owner_id !== userId && !can('deleteTemplates')) return; if (!confirm(`Delete the template "${t.name}"${t.owner_id !== userId ? ` made by ${t.owner_name}` : ''}? People it was shared with lose it too.`)) return; try { await tplDelete(t.id); await tplLoad(); } catch (err) { alert('ESO Save: could not delete it. ' + err.message); } renderTemplates(); }
      else if (act === 'fill' && t) fillWithTemplate(t);
    }));
  }
  // ---- the editor
  async function startEditor(t) {
    if (!catalog) { toPage('action', { name: 'catalog' }); alert("ESO Save: ESO's field list has not been seen yet on this device. Open any run once, then try again."); return; }
    if (t && t.body) t = { ...t, body: onlyOffered(t.body) };
    ed = { id: t ? t.id : null, name: t ? t.name : '', desc: t ? tplDesc(t) : '', share: t ? t.share || 'private' : 'private', people: [], page: 'incident', q: '', fields: {}, items: [],
      // made from a run: the run, and what was offered from it (what is left out at Save is remembered, so an update does not bring it back)
      from: t && t.id && t.body && t.body.from ? t.body.from : null, offered: (t && t._offered) || null, note: (t && t._note) || '' };
    if (t && t._from) ed.from = t._from;
    if (t && t.body) { ed.fields = JSON.parse(JSON.stringify(t.body.fields || {})); ed.items = JSON.parse(JSON.stringify(t.body.items || [])); }
    if (t && t.id && t.share === 'some') { try { ed.people = (await tplPeople(t.id)).map(p => ({ id: p.person_id, name: p.person_name })); } catch (e) { /* offline */ } }
    tplView = 'edit'; renderEditor();
  }
  const NONE_RE = /^(none|none noted|none reported|none\/no delay|no delay|not applicable|n\/a|nothing)$/i;
  const noneOf = (ref) => listOf(ref).find(e => NONE_RE.test(String(e.n).trim())) || null;
  // ---- locks: the agency owner can lock any field, any item (vitals as a whole), any part of one
  // (blood pressure); the crew sees the lock and cannot set it, and a fill leaves it out. A key is
  // a field's address, an item root, or root.part; a lock covers everything under it.
  const tplLocks = () => Array.isArray(settings.tplLocks) ? settings.tplLocks : [];
  const tplLocked = (key) => tplLocks().some(k => key === k || key.startsWith(k + '.'));
  async function toggleLock(key) {
    if (!can('lockTemplates')) return;
    const cur = tplLocks();
    settings.tplLocks = cur.includes(key) ? cur.filter(k => k !== key) : cur.concat([key]);
    await sset({ settings }); await pushAgency(['tplLocks']);
    if (tplWin) renderTemplates();
    if (panelOpen) renderPanel();
  }
  const lockedHere = (key) => !(ed && ed.quick) && tplLocked(key); // a lock is on templates, not on what the medic enters in the Quick PCR
  const lockNote = () => `<span class="muted" style="font-weight:600">🔒 Locked by the agency</span>`;
  // Fields ESO shows only once something else is picked (the mutual aid agency once the run type is
  // mutual aid, the injury fields once there is an injury, the transport fields once the patient
  // is transported...). Kept out of sight, and out of a fill, until their trigger is set the
  // same way in the template.
  const SHOW_WHEN = [
    { when: 'incident.response.runTypeId', test: /mutual aid/i, show: /^incident\.response\.mutualAidID$/, why: 'the run type is Mutual Aid' },
    { when: 'incident.response.priorityId', test: null, show: /^incident\.response\.responseMode/, why: 'a Response Mode to Scene is chosen' },
    { when: 'incident.disposition.transportDispositionItemID', test: /transport by/i, show: /^incident\.disposition\.(transportMode|transportMethodID|transportDueToItemIDs|divertedFrom|transferredTo)/, why: 'the Transport Disposition is a transport' }, // not the Level Of Service: ESO shows it with No Transport too (seen 2026-12-03)
    { when: 'incident.disposition.patientEvaluationCareDispositionItemID', test: /refus/i, show: /^incident\.disposition\.refusalReleaseItemIDs$/, why: 'the Patient Evaluation/Care Disposition is a refusal' },
    { when: 'narrative.injuries.injuredId', test: /^(yes|unknown)/i, show: /^narrative\.injuries\.(?!injuredId$)/, why: 'Possible Patient Injury is Yes or Unknown' },
  ];
  const ruleFor = (a) => SHOW_WHEN.find(r => r.show.test(a));
  const ruleMet = (r, fields) => { const f = fields[r.when]; if (!f) return false; if (!r.test) return true; const names = (Array.isArray(f.v) ? f.v : [f.v]).map(v => nameOf(f.l, v)); return names.some(n => r.test.test(n)); };
  const fieldShown = (a, fields) => { const r = ruleFor(a); return !r || ruleMet(r, fields); };
  // the crew's blanks: {incident}, {unit}, {date}, {time} filled in on the run
  function fillBlanks(text, run) {
    const d = new Date(); const pad = (n) => String(n).padStart(2, '0');
    const unit = (() => { try { return norm(fieldValue('UNITID') || ''); } catch (e) { return ''; } })();
    return String(text).replace(/\{incident\}/gi, run.incidentNumber || '').replace(/\{unit\}/gi, unit).replace(/\{date\}/gi, `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`).replace(/\{time\}/gi, `${pad(d.getHours())}:${pad(d.getMinutes())}`);
  }
  // what a fill leaves out: locked fields, items and parts, and fields whose trigger is not set
  // the Unable to obtain that stands in for a list: with it set, ESO refuses entries on that list, so a fill leaves them out
  const ITEM_PN = { 'patient.patientMedicalHistories': 'patient.patientHistoriesPertinentNegativeId', 'patient.patientAllergies': 'patient.patientAllergiesPertinentNegativeId', 'patient.patientMedications': 'patient.patientMedicationsPertinentNegativeId', 'patient.patientImmunizations.items': 'patient.patientImmunizations.pertinentNegativeId' };
  const utoSet = (fields, root) => { const a = ITEM_PN[root]; const f = a && fields && fields[a]; return !!(f && f.v !== null && f.v !== undefined && f.v !== ''); };
  // a saved template may carry a field the catalog no longer offers (one ESO turned out to set itself); it is dropped quietly
  function onlyOffered(body) {
    const fields = {}; const known = new Set((catalog && catalog.fields || []).map(f => f.a));
    for (const [a, f] of Object.entries(body.fields || {})) if (known.has(a)) fields[a] = f;
    return { ...body, fields };
  }
  function applyLocks(body) {
    const out = { v: body.v || 1, fields: {}, items: [] }; let dropped = 0;
    for (const [a, f] of Object.entries(body.fields || {})) { if (tplLocked(a)) dropped++; else if (!fieldShown(a, body.fields || {})) continue; else out.fields[a] = f; }
    for (const it of (body.items || [])) {
      if (tplLocked(it.root)) { dropped++; continue; }
      if (utoSet(body.fields, it.root)) continue; // the Unable to obtain stands in for the list
      const copy = { ...it, fields: {} };
      for (const [rel, f] of Object.entries(it.fields || {})) { if (tplLocked(it.root + '.' + rel)) dropped++; else copy.fields[rel] = f; }
      if (it.kind === 'assessment') {
        if (tplLocked(it.root + '.findings')) { copy.findings = []; dropped++; }
        else { const before = (it.findings || []).length; copy.findings = (it.findings || []).filter(f => { const c = axCatOf(f.loc); return !(c && tplLocked(`${it.root}.findings.${c.id}`)); }); if (copy.findings.length < before) dropped++; }
      }
      out.items.push(copy);
    }
    return { body: out, dropped };
  }
  // the list, with its None entry (if it has one) first
  const listOf = (ref) => { const l = (catalog && catalog.lists && catalog.lists[ref]) || []; const i = l.findIndex(e => NONE_RE.test(String(e.n).trim())); return i > 0 ? [l[i]].concat(l.slice(0, i), l.slice(i + 1)) : l; };
  const nameOf = (ref, id) => { const x = listOf(ref).find(e => String(e.id) === String(id)); return x ? x.n : String(id); };
  function fieldsOfPage(page) { return (catalog.fields || []).filter(f => f.a.split('.')[0] === page); }
  function sectionsOf(page) {
    const out = new Map();
    for (const f of fieldsOfPage(page)) {
      if (f.i) continue;
      const segs = f.a.split('.');
      const key = page === 'forms' && segs.length > 3 ? segs.slice(1, 3).join('.') : segs[1];
      if (!out.has(key)) out.set(key, []);
      out.get(key).push(f);
    }
    return out;
  }
  function itemRootsOf(page) { return Object.entries(catalog.items || {}).filter(([root]) => root.split('.')[0] === page); }
  // ESO names its unable-to-obtain fields "UTO" or "Reason Unable To Obtain"; name the field each stands in for (Last Known Well · UTO)
  const pnTitle = (f) => {
    if (f.t !== 'pertinentNegative') return f.n;
    const generic = /^(UTO|Reason Unable To Obtain|Pertinent Negative)$/i.test(f.n.trim());
    const partnerA = f.a.replace(/PertinentNegative(I[dD])?$/, '').replace(/\.pertinentNegativeId$/, '');
    const partner = partnerA !== f.a && (catalog.fields || []).find(x => x.a === partnerA);
    const base = generic ? (partner ? partner.n : humanize(partnerA.split('.').pop())) : f.n;
    return `${base} · UTO`;
  };
  const memberFields = (root) => (catalog.fields || []).filter(f => f.i === root).map(f => ({ ...f, rel: f.a.slice(root.length + 1) }));
  function renderEditor() {
    if (!tplWin || !ed) return;
    // a redraw keeps the place on the page (and the open folds) the crew was at
    const oldBody = tplWin.querySelector('.body'); const keepTop = oldBody ? oldBody.scrollTop : 0;
    const openFolds = new Set(Array.from(tplWin.querySelectorAll('details.sec[open]')).map(d => d.querySelector('summary') && d.querySelector('summary').textContent.trim()));
    const openLocs = new Set(Array.from(tplWin.querySelectorAll('details.axg[open]')).map(d => d.dataset.axg));
    const quick = ed.quick || null;
    const q = quick ? '' : ed.q.trim().toLowerCase();
    const counts = {}; for (const a of Object.keys(ed.fields)) { const p = a.split('.')[0]; counts[p] = (counts[p] || 0) + 1; } for (const it of ed.items) { const p = it.root.split('.')[0]; counts[p] = (counts[p] || 0) + 1; }
    const pageBtns = quick ? quickTabs()
      : TPL_PAGES.map(([k, l]) => `<button data-page="${k}" class="${ed.page === k ? 'on' : ''}">${l}${counts[k] ? `<span class="cnt">${counts[k]}</span>` : ''}</button>`).join('');
    const crew = ((facilityTypes && facilityTypes.crew) || []).filter(c => c.name && c.id !== userId);
    const shareUi = `<div class="share"><span class="muted">Share:</span>
      <label><input type="radio" name="share" value="private" ${ed.share === 'private' ? 'checked' : ''}> Private</label>
      <label><input type="radio" name="share" value="everyone" ${ed.share === 'everyone' ? 'checked' : ''}> Everyone</label>
      <label><input type="radio" name="share" value="some" ${ed.share === 'some' ? 'checked' : ''}> Certain people</label>
      ${ed.share === 'some' ? `<div class="pick" style="min-width:260px"><input type="text" class="search" data-people placeholder="Search a name…"><div class="picklist" hidden data-peoplelist></div><div class="chosen">${ed.people.map(p => `<span>${esc(p.name)} <a data-unshare="${esc(p.id)}" style="cursor:pointer">✕</a></span>`).join('')}</div></div>` : ''}
      ${ed.share !== 'private' && !can('approveTemplates') ? `<div class="muted" data-approvalnote style="flex-basis:100%">Others see a shared template once a manager approves it under Management; you can use it right away. A private one needs no approval.</div>` : ''}</div>`;
    let content = '';
    const page = quick ? 'q:' + (quick.attView ? 'att' : quick.pick ? 'pick' : quick.testPick ? 'test' : quick.view || 'form') : ed.page;
    const secs = quick ? new Map() : sectionsOf(page), roots = quick ? [] : itemRootsOf(page);
    // ESO names its unable-to-obtain fields "UTO" or "Reason Unable To Obtain"; the editor names the field each stands in for (Last Known Well · UTO)
    const fieldRow = (f, cur, prefix) => {
      if (prefix) f = treatField(ed.items[Number(prefix)], f);
      const on = !!cur; const key = prefix ? `${prefix}|${f.rel}` : f.a;
      const locked = !quick && tplLocked(f.a); // a lock is on templates; what the medic enters for this run is theirs
      const shut = locked && !can('lockTemplates');
      const rule = prefix ? null : ruleFor(f.a); const unmet = rule && !ruleMet(rule, ed.fields);
      const blanks = f.t === 'string' && /narrative/i.test(f.a) && /chiefNarrative|narrative$/i.test(f.a) ? '<div class="muted" style="font-weight:400">Leave blanks like ____ to fill on the run; {incident}, {unit}, {date} and {time} are filled in for you.</div>' : '';
      return `<div class="tf ${on ? 'on' : ''} ${shut ? 'shut' : ''}${quick && isNumeric(f) ? ' num' : ''}" data-key="${esc(key)}"><input type="checkbox" data-sel ${on ? 'checked' : ''} ${shut ? 'disabled' : ''}><div class="fl">${esc(pnTitle(f))}${quick && prefix && TREAT_UNITS[f.rel] && ed.items[Number(prefix)] && ed.items[Number(prefix)].kind === 'treatment' ? ` <span class="unit">${TREAT_UNITS[f.rel]}</span>` : ''}<div class="muted" style="font-weight:400">${esc(f.t === 'pertinentNegative' ? 'unable to obtain: the reason' : '')}${locked ? lockNote() : ''}${unmet ? `<div style="color:#b45309">Only on the run when ${esc(rule.why)}; left out until then.</div>` : ''}</div>${blanks}</div><div>${shut ? '' : inputFor(f, cur ? cur.v : null, key)}</div></div>`;
    };
    for (const [sec, fields] of secs) {
      const shown = (q ? fields.filter(f => f.n.toLowerCase().includes(q) || sec.toLowerCase().includes(q)) : fields).filter(f => fieldShown(f.a, ed.fields) || ed.fields[f.a]);
      if (!shown.length) continue;
      const n = shown.filter(f => ed.fields[f.a]).length;
      // the delay fields: one press sets every one of them to ESO's own None/No Delay
      const delays = fields.filter(f => f.t === 'multiselect' && /Delays$/.test(f.a) && listOf(f.l).some(e => /none\/no delay/i.test(e.n)));
      const delayBtn = delays.length ? `<button class="tb sec" data-nodelays style="margin:6px 0">No delays (None/No Delay on all ${delays.length})</button>` : '';
      content += `<details class="sec" ${q || n || quick ? 'open' : ''}><summary>${esc(humanize(sec.includes('.') ? sec.split('.')[1] : sec))}${n ? ` <span class="cnt" style="background:#fbbf24;border-radius:10px;padding:0 7px;font-size:12px">${n}</span>` : ''}</summary>${delayBtn}${shown.map(f => fieldRow(f, ed.fields[f.a], null)).join('')}</details>`;
    }
    // one kind of entry (vitals, treatments, a history...): what is there, and a button to add one
    const rootBlock = ([root, kind], title) => {
      const items = ed.items.map((it, i) => ({ it, i })).filter(x => x.it.root === root);
      const members = memberFields(root);
      const rootLocked = !quick && tplLocked(root), rootShut = rootLocked && !can('lockTemplates');
      return `<details class="sec" ${items.length || q || quick ? 'open' : ''}><summary><span style="flex:1">${esc(title || ITEM_NAMES[kind] || humanize(root.split('.').pop()))}${items.length ? ` <span class="cnt" style="background:#fbbf24;border-radius:10px;padding:0 7px;font-size:12px">${items.length}</span>` : ''}${rootLocked ? ' ' + lockNote() : ''}</span></summary>
        ${rootShut ? `<div class="muted" style="padding:0 0 10px">${esc(ITEM_NAMES[kind] || 'These')} are locked by the agency: a template cannot add them. Enter them on the run yourself.</div>` : ''}
        ${!rootShut && utoSet(ed.fields, root) ? `<div data-utonote style="color:#b45309;padding:0 0 10px">Unable to obtain is set for ${esc((ITEM_NAMES[kind] || 'these').toLowerCase())}: ESO takes one or the other, so a fill writes the Unable to obtain and leaves ${items.length ? 'these entries' : 'any entries'} out. Clear it to fill entries instead.</div>` : ''}
        ${items.map(({ it, i }) => `<div class="item" data-item="${i}"><div class="ih">${esc(itemTitle(it))}<span style="flex:1"></span><button class="tb danger" data-remove>Remove</button></div>
          ${rootShut ? `<div class="muted">${lockNote()} Not filled.</div>` : kind === 'assessment' ? assessmentUi(it) : groupedRows(members.filter(m => !(kind === 'vital' && /vitalSignDateTime|softDeleted/.test(m.rel))), it, i, fieldRow, kind)}</div>`).join('')}
        ${rootShut ? '' : `<button class="tb pri" data-additem="${esc(root)}" data-kind="${esc(kind)}" style="margin:8px 0">Add ${esc(ITEM_ONE[kind] || 'one')}</button>`}</details>`;
    };
    for (const r of roots) content += rootBlock(r);
    // one entry's own fields, for the Quick PCR's entry window
    const itemBody = (it, i) => it.kind === 'assessment' ? assessmentUi(it) : it.kind === 'vital' ? quickVitalBody(it, i, fieldRow) : it.kind === 'treatment' && quick ? quickTreatBody(it, i, fieldRow) : groupedRows(memberFields(it.root).filter(m => !(it.kind === 'vital' && /vitalSignDateTime|softDeleted/.test(m.rel))), it, i, fieldRow, it.kind);
    itemBody.row = fieldRow; // the row of one of an entry's boxes, for the form to draw an alert's own under its time
    if (quick) content = quickContent(itemBody);
    else if (!content) content = '<div class="muted">Nothing on this tab can be templated.</div>';
    const nf = Object.keys(ed.fields).length, ni = ed.items.length;
    const oldCard = tplWin.querySelector('.qcard'); const keepCard = oldCard ? oldCard.scrollTop : 0;
    if (quick) tplWin.innerHTML = quickFrame(content, pageBtns, quickModal(itemBody));
    else tplWin.innerHTML = `<div class="tophead"><input class="name" type="text" placeholder="Template name" value="${esc(ed.name)}" data-name><span class="muted" style="color:#d1fae5">${nf} field${nf === 1 ? '' : 's'}${ni ? `, ${ni} item${ni === 1 ? '' : 's'}` : ''}</span><span style="flex:1"></span><button class="tb pri" data-act="save">Save</button><button class="tb sec" data-act="cancel">Cancel</button></div>
      <div class="body">${ed.note ? `<div class="notebox" data-tplnote>${esc(ed.note)}</div>` : ''}<textarea class="descbox" data-desc placeholder="Description: what kind of call this is for, and when not to use it">${esc(ed.desc || '')}</textarea><div class="warnbox" data-tplwarn>${esc(TPL_WARNING)}</div>${shareUi}<input type="text" class="search" placeholder="Find a field on this tab…" value="${esc(ed.q)}" data-q><div class="pages">${pageBtns}</div>${content}</div>`;
    if (tplWin._page === page) {
      for (const d of tplWin.querySelectorAll('details.sec')) { const t = d.querySelector('summary') && d.querySelector('summary').textContent.trim(); if (t && openFolds.has(t)) d.open = true; }
      for (const d of tplWin.querySelectorAll('details.axg')) if (openLocs.has(d.dataset.axg)) d.open = true;
      tplWin.querySelector('.body').scrollTop = keepTop;
    }
    tplWin._page = page;
    // the entry window keeps its place through a redraw too
    const card = tplWin.querySelector('.qcard'); const cardKey = card ? card.dataset.key : null;
    if (card && tplWin._card === cardKey) card.scrollTop = keepCard;
    tplWin._card = cardKey;
    wireEditor();
  }
  // a vital's members in their groups (Blood pressure: Systolic, Diastolic, Method; Pulse: Rate,
  // Rhythm...), the key of a treatment first, the rest of a treatment's 250 fields folded away
  const VITAL_COMPUTED = /shockIndex|temperatureC$|etCO2mmHg|etCO2Percentage|etCO2kPa|coDecimal|patientSide|patientPosture|glascowComaTotalScore|revisedTrauma/;
  const VITAL_ORDER = ['bloodPressure', 'pulse', 'respiration', 'etCO2SPO2CO', 'glucoseAndTemp', 'pain', 'avpu', 'position', 'glasgowComaScale', 'revisedTraumaScore', 'cardiacMonitoring'];
  const VITAL_GROUP_NAMES = { bloodPressure: 'Blood pressure', pulse: 'Pulse', respiration: 'Respirations', etCO2SPO2CO: 'SpO₂, EtCO₂ and CO', glucoseAndTemp: 'Glucose and temperature', pain: 'Pain', avpu: 'AVPU', position: 'Patient side and posture', glasgowComaScale: 'Glasgow Coma Scale', revisedTraumaScore: 'Revised trauma score', cardiacMonitoring: 'Cardiac monitoring' };
  const vitalGroup = (rel) => rel.includes('.') ? rel.split('.')[0] : /^pain/i.test(rel) ? 'pain' : /^avpu/i.test(rel) ? 'avpu' : /^patient(Side|Posture)/i.test(rel) ? 'position' : 'other';
  // a group that is not a dotted part of the vital (pain, AVPU, position) locks by its fields
  const groupFields = (it, g) => memberFields(it.root).filter(m => vitalGroup(m.rel) === g).map(m => it.root + '.' + m.rel);
  function groupedRows(members, it, i, fieldRow, kind) {
    if (kind === 'vital') {
      // what ESO works out itself, or takes from a figure, is not typed into a template
      const skip = VITAL_COMPUTED;
      const groups = new Map();
      for (const m of members) { if (skip.test(m.rel)) continue; const g = /PertinentNegativeId$/.test(m.rel) ? vitalGroup(m.rel.replace(/PertinentNegativeId$/, '').replace(/^(bloodPressure|pulse|respiration|glasgowComaScale(Eyes|Verbal|Motor)?|painScale).*/, (x, g1) => g1.startsWith('glasgow') ? 'glasgowComaScale' : g1 === 'painScale' ? 'pain' : g1)) : vitalGroup(m.rel); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(m); }
      const keys = [...groups.keys()].sort((a, b) => (VITAL_ORDER.indexOf(a) + 1 || 99) - (VITAL_ORDER.indexOf(b) + 1 || 99));
      const gcs = ['glascowComaEyesId', 'glascowComaVerbalId', 'glascowComaMotorId'].map(k => it.fields['glasgowComaScale.' + k]).map(f => f ? Number((nameOf(f.l, f.v).match(/^(\d)/) || [])[1]) : NaN);
      const total = gcs.every(n => !isNaN(n)) ? gcs.reduce((a, b) => a + b, 0) : null;
      return `<div style="display:flex;flex-direction:column;gap:10px">` + keys.map(g => {
        const gk = g === 'other' ? null : `${it.root}.${g}`; const gl = gk && lockedHere(gk);
        const rows = gl && !can('lockTemplates') ? '' : groups.get(g).filter(m => !/PertinentNegativeId$/.test(m.rel)).map(m => fieldRow(m, it.fields[m.rel], String(i))).join('') + groups.get(g).filter(m => /PertinentNegativeId$/.test(m.rel)).map(m => fieldRow({ ...m, n: 'Unable to obtain' }, it.fields[m.rel], String(i))).join('');
        return `<div style="border:1px solid #e2e8f0;border-radius:10px;background:#fff"><div style="padding:8px 12px;background:#f1f5f9;border-radius:10px 10px 0 0;font-weight:700;color:#334155;display:flex;gap:10px;align-items:center">${esc(VITAL_GROUP_NAMES[g] || humanize(g))}${g === 'glasgowComaScale' && total ? ` <span class="muted">total ${total}</span>` : ''}${gl ? lockNote() : ''}</div><div style="padding:4px 12px 8px">${rows}</div></div>`;
      }).join('') + '</div>';
    }
    if (kind === 'treatment') {
      const first = ['flowchartTreatmentRegistryId', 'dose', 'doseUnitId', 'routeId', 'provider', 'successful', 'comments', 'indicationForGivingIds', 'responseId'];
      const head = members.filter(m => first.includes(m.rel)).sort((a, b) => first.indexOf(a.rel) - first.indexOf(b.rel));
      const rest = members.filter(m => !first.includes(m.rel));
      const set = rest.filter(m => it.fields[m.rel]).length;
      return head.map(m => fieldRow(m, it.fields[m.rel], String(i))).join('') + `<details ${set ? 'open' : ''} style="margin-top:6px"><summary style="cursor:pointer;font-weight:600;color:#334155">More fields (${rest.length}${set ? ', ' + set + ' set' : ''})</summary>${rest.map(m => fieldRow(m, it.fields[m.rel], String(i))).join('')}</details>`;
    }
    const key = ITEM_KEY[kind];
    const sorted = key ? members.slice().sort((a, b) => (a.rel === key ? -1 : b.rel === key ? 1 : 0)) : members;
    return sorted.map(m => fieldRow(m, it.fields[m.rel], String(i))).join('');
  }
  const itemTitle = (it) => { const k = ITEM_KEY[it.kind]; const f = k && it.fields[k]; if (it.kind === 'assessment') { const fs = (it.findings || []).filter(f => f && f.loc && f.id); const ab = fs.filter(x => !isNA(x.id)).length; const na = fs.filter(x => x.id === 'Not_Assessed').length; const blank = axComplete(fs).length - fs.length; return `Assessment: ${ab ? ab + ' finding' + (ab === 1 ? '' : 's') : fs.length ? 'no abnormalities' : 'nothing set'}${na ? `, ${na} not assessed` : ''}${blank && fs.length ? `, ${blank} blank (written Not Assessed)` : ''}`; } if (it.kind === 'vital') return 'Vital'; return f && f.v != null ? nameOf(f.l, f.v) : humanize(it.kind); };
  // a list with parents (a medication's measures, a treatment's routes) narrows to the item's other choices, as ESO's own dropdown does
  function entriesFor(f, key) {
    const entries = listOf(f.l);
    if (!key || !key.includes('|') || !entries.some(e => e.p != null)) return entries;
    const it = ed && ed.items[Number(key.split('|')[0])]; if (!it) return entries;
    const parents = new Set(Object.values(it.fields).map(x => String(x.v)));
    const narrowed = entries.filter(e => parents.has(String(e.p)));
    return narrowed.length ? narrowed : entries;
  }
  const siblingsNarrow = (key) => { const it = ed && ed.items[Number(key.split('|')[0])]; if (!it) return false; return memberFields(it.root).some(f => f.l && f.rel !== key.split('|')[1] && listOf(f.l).some(e => e.p != null)); };
  function inputFor(f, v, key) { return ed && ed.quick ? quickInputFor(f, v, key) : inputBase(f, v, key); }
  function inputBase(f, v, key) {
    const val = v == null ? '' : v;
    if (f.t === 'boolean') return `<select data-in><option value="">—</option><option value="true" ${val === true || val === 'true' ? 'selected' : ''}>Yes</option><option value="false" ${val === false || val === 'false' ? 'selected' : ''}>No</option></select>`;
    if (f.t === 'date') return `<input type="date" data-in value="${esc(esoToInput(val, 'date'))}">`;
    if (f.t === 'datetime') return `<input type="datetime-local" data-in value="${esc(esoToInput(val, 'datetime'))}">`;
    if (f.t === 'time') return `<input type="time" data-in step="1" value="${esc(esoToInput(val, 'time'))}">`;
    const none = f.l ? noneOf(f.l) : null;
    const noneBtn = none ? `<button type="button" class="tb sec" data-none="${esc(none.id)}" style="padding:8px 12px;min-height:38px;margin-top:4px">${esc(none.n)}</button>` : '';
    // a short list is laid out as ESO's own quick picks: one button per choice
    if (f.l && (f.t === 'singleselect' || f.t === 'pertinentNegative' || f.t === 'multiselect') && listOf(f.l).length && listOf(f.l).length <= 8) {
      const arr = f.t === 'multiselect' ? (Array.isArray(val) ? val : (val === '' ? [] : [val])) : (val === '' ? [] : [val]);
      const on = (id) => arr.map(String).includes(String(id));
      return `<div class="pills" data-pills="${f.t === 'multiselect' ? 'multi' : 'one'}" style="display:flex;flex-wrap:wrap;gap:6px">${entriesFor(f, key).map(e => `<button type="button" data-pill="${esc(e.id)}" style="border:1px solid ${on(e.id) ? '#1d4ed8' : '#cbd5e1'};background:${on(e.id) ? '#1d4ed8' : '#fff'};color:${on(e.id) ? '#fff' : '#1e293b'};border-radius:20px;padding:8px 14px;font:inherit;font-weight:600;cursor:pointer;min-height:40px">${esc(e.n)}</button>`).join('')}</div>`;
    }
    if (f.l && (f.t === 'singleselect' || f.t === 'pertinentNegative')) return `<div class="pick"><input type="text" data-pick placeholder="Search or scroll…"><div class="picklist" hidden></div><div class="chosen">${val !== '' ? esc(nameOf(f.l, val)) : ''}</div>${noneBtn}</div>`;
    if (f.l && f.t === 'multiselect') { const arr = Array.isArray(val) ? val : (val === '' ? [] : [val]); return `<div class="pick"><input type="text" data-pick data-multi placeholder="Search or scroll…"><div class="picklist" hidden></div><div class="chosen">${arr.map(x => `<span>${esc(nameOf(f.l, x))} <a data-unpick="${esc(x)}" style="cursor:pointer">✕</a></span>`).join('')}</div>${noneBtn}</div>`; }
    if (f.t === 'string' && /narrative|comment|note|description|statement/i.test(f.n + f.a)) return `<textarea data-in rows="3">${esc(val)}</textarea>`; // no hint here: the "more detail" hint is for the AI narrative's own boxes only
    return `<input type="text" data-in ${/number|integer|phone|ssn/.test(f.t) ? 'inputmode="decimal"' : ''} value="${esc(val)}">`;
  }
  function esoToInput(v, t) {
    const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})/.exec(String(v || ''));
    if (!m) return '';
    if (t === 'date') return `${m[3]}-${m[1]}-${m[2]}`;
    if (t === 'time') return `${m[4]}:${m[5]}:${m[6]}`;
    return `${m[3]}-${m[1]}-${m[2]}T${m[4]}:${m[5]}`;
  }
  function inputToEso(v, t) {
    if (!v) return null;
    if (t === 'date') { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v); return m ? `${m[2]}/${m[3]}/${m[1]} 00:00:00` : null; }
    if (t === 'time') { const m = /^(\d{2}):(\d{2})(?::(\d{2}))?/.exec(v); return m ? `01/01/1890 ${m[1]}:${m[2]}:${m[3] || '00'}` : null; }
    if (t === 'datetime') { const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(v); return m ? `${m[2]}/${m[3]}/${m[1]} ${m[4]}:${m[5]}:${m[6] || '00'}` : null; }
    return v;
  }
  // The assessment, laid out as ESO's own Assessments screen (assess-catalog.js carries the
  // layout from ESO's code): the categories down the side; each category's sections, each with
  // No Abnormalities and Not Assessed written where ESO writes them; each section's locations
  // with the findings ESO offers there, each a check (present) or an X (not present), a pick-one
  // row for a pupil size, a pulse or a capillary refill; the category's comments. A new
  // assessment starts No Abnormalities on the areas ESO seeds; a finding on a location takes the
  // place of that location's No Abnormalities / Not Assessed, as it does in ESO.
  const AX = () => (typeof ESOSAVE_ASSESS !== 'undefined' && ESOSAVE_ASSESS.layout ? ESOSAVE_ASSESS : null);
  const isNA = (id) => id === 'No_Abnormalities' || id === 'Not_Assessed';
  const axSections = () => { const A = AX(); return A ? A.layout.flatMap(c => c.s.map(s => ({ ...s, cat: c.id }))) : []; };
  const axSectionOf = (loc) => axSections().find(s => s.g.some(g => g.loc === loc) || s.na.includes(loc));
  // where a finding on a location knocks out No Abnormalities / Not Assessed: the location
  // itself, and its section's holder when that is a location of its own (Eyes for either eye)
  const axNaHolders = (loc) => { const s = axSectionOf(loc); return [loc].concat(s ? s.na.filter(l => l !== loc && !s.g.some(g => g.loc === l)) : []); };
  const axCatLocs = (c) => [...new Set(c.s.flatMap(s => s.g.map(g => g.loc).concat(s.na)))];
  const axCatOf = (loc) => { const A = AX(); return A && A.layout.find(c => axCatLocs(c).includes(loc)); };
  // what a fill writes: the template's findings, plus Not Assessed on each area ESO seeds that
  // the template says nothing about, as ESO itself starts an assessment
  function axComplete(findings) {
    const A = AX(); const fs = (findings || []).filter(f => f && f.loc && f.id);
    if (!A) return fs;
    const touched = new Set(fs.flatMap(f => axNaHolders(f.loc)));
    return fs.concat(A.top.filter(loc => !touched.has(loc)).map(loc => ({ loc, id: 'Not_Assessed' })));
  }
  function assessmentUi(it) {
    const A = AX();
    if (!A) return '<div class="muted">The assessment layout is not available.</div>';
    const fname = (id) => (A.findings.find(f => f.id === id) || {}).n || id.replace(/_/g, ' ');
    const at = (loc) => (it.findings || []).filter(f => f.loc === loc);
    const has = (loc, id) => at(loc).find(f => f.id === id);
    const cats = A.layout.filter(c => !quickHides('cat', c.id));
    if (!it._cat || !cats.some(c => c.id === it._cat)) it._cat = cats[0].id;
    const catState = (c) => { const fs = axCatLocs(c).flatMap(at); if (fs.some(f => !isNA(f.id))) return '#b91c1c'; if (fs.length && fs.every(f => f.id === 'No_Abnormalities')) return '#15803d'; if (fs.some(f => f.id === 'Not_Assessed')) return '#64748b'; return '#b45309'; };
    const idx = ed.items.indexOf(it);
    const lockAll = lockedHere(it.root + '.findings');
    const catKeyOf = (c) => `${it.root}.findings.${c.id}`;
    let html = `<div class="ax"><div style="display:flex;gap:8px;flex-wrap:wrap;margin:4px 0 10px"><button type="button" class="tb sec" data-allnormal>All No Abnormalities</button><button type="button" class="tb sec" data-allna>All Not Assessed</button><button type="button" class="tb sec" data-aox4>Alert and Oriented x4</button><button type="button" class="tb sec" data-axclear>Clear all</button></div>
      <div style="display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap"><div style="min-width:150px;display:flex;flex-direction:column;gap:4px">${cats.map(c => `<button type="button" data-cat="${esc(c.id)}" style="text-align:left;border:0;border-radius:8px;padding:10px 12px;font:inherit;font-weight:700;cursor:pointer;background:${it._cat === c.id ? '#22c55e' : '#f1f5f9'};color:${it._cat === c.id ? '#fff' : '#334155'};display:flex;align-items:center;gap:8px"><span style="width:10px;height:10px;border-radius:5px;background:${catState(c)};flex:none"></span>${esc(c.n.toUpperCase())}${lockAll || lockedHere(catKeyOf(c)) ? ' 🔒' : ''}</button>`).join('')}</div>
      <div style="flex:1;min-width:280px">`;
    const cat = cats.find(c => c.id === it._cat);
    const catLocked = lockAll || lockedHere(catKeyOf(cat));
    html += `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 8px"><b style="font-size:17px">${esc(cat.n)}</b>${catLocked ? lockNote() : ''}</div>`;
    const toggle = (loc, id) => { const f = has(loc, id); const on = f && f.present !== false, off = f && f.present === false; return `<span style="display:inline-flex;border:1px solid #cbd5e1;border-radius:20px;overflow:hidden;flex:none"><button type="button" data-tog="${esc(loc)}|${esc(id)}|1" title="Present" style="border:0;padding:6px 12px;font:inherit;font-weight:700;cursor:pointer;background:${on ? '#22c55e' : '#fff'};color:${on ? '#fff' : '#64748b'}">✓</button><button type="button" data-tog="${esc(loc)}|${esc(id)}|0" title="Not present" style="border:0;border-left:1px solid #cbd5e1;padding:6px 12px;font:inherit;font-weight:700;cursor:pointer;background:${off ? '#ef4444' : '#fff'};color:${off ? '#fff' : '#64748b'}">✕</button></span>`; };
    const group = (g, fold) => {
      const fs = at(g.loc).filter(f => !isNA(f.id));
      const one = g.one ? `<div class="pills" style="display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px">${g.one.map(id => { const on = !!(has(g.loc, id) && has(g.loc, id).present !== false); return `<button type="button" data-one="${esc(g.loc)}|${esc(id)}" style="border:1px solid ${on ? '#1d4ed8' : '#cbd5e1'};background:${on ? '#1d4ed8' : '#fff'};color:${on ? '#fff' : '#1e293b'};border-radius:20px;padding:8px 14px;font:inherit;font-weight:600;cursor:pointer;min-height:40px">${esc(fname(id))}</button>`; }).join('')}</div>` : '';
      const list = g.f.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:6px 16px">${g.f.filter(id => has(g.loc, id) || !quickHides('finding', id)).map(id => `<span style="display:flex;align-items:center;gap:8px">${toggle(g.loc, id)} <span>${esc(fname(id))}</span></span>`).join('')}</div>` : '';
      if (!fold) return `${g.n !== 'Findings' ? `<div style="font-weight:700;color:#334155;margin:4px 0 6px">${esc(g.n)}</div>` : ''}${one}${list}`;
      const state = fs.length ? fs.map(f => (f.present === false ? '✕ ' : '✓ ') + fname(f.id)).join(', ') : has(g.loc, 'No_Abnormalities') ? 'No Abnormalities' : has(g.loc, 'Not_Assessed') ? 'Not Assessed' : '';
      return `<details class="axg" data-axg="${esc(g.loc)}" ${fs.length ? 'open' : ''} style="border-top:1px solid #f1f5f9;padding:2px 0"><summary style="cursor:pointer;font-weight:600;color:#334155;padding:6px 0">${esc(g.n)}${state ? ` <span class="muted" style="font-weight:400">${esc(state)}</span>` : ''}</summary><div style="padding:4px 0 8px">${one}${list}</div></details>`;
    };
    if (catLocked && !can('lockTemplates')) html += `<div class="muted" style="margin:6px 0 12px">${esc(cat.n)} is locked by the agency: a template cannot set it. Assess it on the run.</div>`;
    else for (const s of cat.s) {
      const naOn = (id) => s.na.length > 0 && s.na.every(l => has(l, id));
      const fold = new Set(s.g.map(g => g.loc)).size > 1;
      const n = [...new Set(s.g.map(g => g.loc))].flatMap(at).filter(f => !isNA(f.id)).length;
      const ok = naOn('No_Abnormalities'), na = naOn('Not_Assessed');
      html += `<div class="axsec" style="border:1px solid #e2e8f0;border-radius:10px;margin:0 0 10px;background:#fff">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;background:#f1f5f9;border-radius:10px 10px 0 0"><b style="flex:1;font-size:16px">${esc(s.n)}${n ? ` <span class="cnt" style="background:#fbbf24;border-radius:10px;padding:0 7px;font-size:12px">${n}</span>` : ''}</b>
          ${s.na.length ? `<button type="button" class="tb ${ok ? 'pri' : 'sec'}" data-set="${esc(s.na.join(','))}|No_Abnormalities" style="border-radius:22px">${ok ? '● ' : '○ '}No Abnormalities</button><button type="button" class="tb ${na ? 'pri' : 'sec'}" data-set="${esc(s.na.join(','))}|Not_Assessed" style="border-radius:22px">${na ? '● ' : '○ '}Not Assessed</button>` : ''}</div>
        <div style="padding:8px 12px 12px">${s.g.map(g => group(g, fold)).join('')}</div></div>`;
    }
    const cm = cat.c; const cmf = cm && memberFields('assessments.assessmentsV2').find(m => m.rel === cm);
    if (cmf && !(catLocked && !can('lockTemplates'))) html += `<div style="font-weight:700;color:#334155;margin:4px 0 6px">Comments</div><div class="tf ${it.fields[cm] ? 'on' : ''}" data-key="${esc(String(idx))}|${esc(cm)}" style="grid-template-columns:34px 1fr"><input type="checkbox" data-sel ${it.fields[cm] ? 'checked' : ''}><div>${inputFor(cmf, it.fields[cm] ? it.fields[cm].v : null)}</div></div>`;
    return html + '</div></div></div>';
  }
  function fieldDef(key) {
    // key: an address, or "<item index>|<member rel>"
    const bar = key.indexOf('|');
    if (bar < 0) { const f = (catalog.fields || []).find(x => x.a === key); return f ? { f, get: () => ed.fields[key], set: (v) => { if (v == null) delete ed.fields[key]; else ed.fields[key] = v; } } : null; }
    const i = Number(key.slice(0, bar)), rel = key.slice(bar + 1); const it = ed.items[i]; if (!it) return null;
    const f0 = memberFields(it.root).find(x => x.rel === rel); if (!f0) return null;
    const f = treatField(it, f0);
    return { f, get: () => it.fields[rel], set: (v) => { if (v == null) delete it.fields[rel]; else it.fields[rel] = v; } };
  }
  function wireEditor() {
    const W = tplWin;
    if (ed.quick) wireQuick(W);
    else {
    W.querySelector('[data-name]').addEventListener('input', (e) => { ed.name = e.target.value; });
    W.querySelector('[data-desc]').addEventListener('input', (e) => { ed.desc = e.target.value; });
    W.querySelector('[data-act=cancel]').addEventListener('click', () => { tplView = 'list'; ed = null; renderTemplates(); });
    W.querySelector('[data-act=save]').addEventListener('click', saveEditor);
    W.querySelector('[data-q]').addEventListener('input', (e) => { ed.q = e.target.value; clearTimeout(W._qt); W._qt = setTimeout(() => { const el = W.querySelector('[data-q]'); const pos = el.selectionStart; renderEditor(); const n = tplWin.querySelector('[data-q]'); n.focus(); try { n.setSelectionRange(pos, pos); } catch (x) { /* ignore */ } }, 250); });
    }
    W.querySelectorAll('[data-page]').forEach(b => b.addEventListener('click', () => { ed.page = b.dataset.page; renderEditor(); }));
    W.querySelectorAll('input[name=share]').forEach(r => r.addEventListener('change', () => { ed.share = r.value; renderEditor(); }));
    W.querySelectorAll('[data-unshare]').forEach(a => a.addEventListener('click', () => { ed.people = ed.people.filter(p => p.id !== a.dataset.unshare); renderEditor(); }));
    const pp = W.querySelector('[data-people]');
    if (pp) {
      const list = W.querySelector('[data-peoplelist]');
      const crew = ((facilityTypes && facilityTypes.crew) || []).filter(c => c.name && c.id !== userId);
      const show = () => { const q = pp.value.trim().toLowerCase(); const hits = crew.filter(c => !ed.people.some(p => p.id === c.id) && (!q || c.name.toLowerCase().includes(q))).slice(0, 60); list.innerHTML = hits.map(c => `<button type="button" data-pid="${esc(c.id)}">${esc(c.name)}</button>`).join('') || '<div class="muted" style="padding:8px">No one matches.</div>'; list.hidden = false; list.querySelectorAll('[data-pid]').forEach(b => b.addEventListener('click', () => { ed.people.push({ id: b.dataset.pid, name: crew.find(c => c.id === b.dataset.pid).name }); renderEditor(); })); };
      pp.addEventListener('focus', show); pp.addEventListener('input', show);
      // clicking away closes the list (a moment later, so a tap on a name still lands)
      pp.addEventListener('blur', () => setTimeout(() => { if (!list.contains(shadow.activeElement)) list.hidden = true; }, 250));
    }
    W.querySelectorAll('[data-additem]').forEach(b => b.addEventListener('click', () => {
      const root = b.dataset.additem, kind = b.dataset.kind, rootField = null;
      const rootDef = { r: rootRef(root), t: rootType(kind) };
      const A = typeof ESOSAVE_ASSESS !== 'undefined' ? ESOSAVE_ASSESS : null;
      ed.items.push({ root, kind, r: rootDef.r, t: rootDef.t, fields: {}, findings: kind === 'assessment' && A ? A.top.map(id => ({ loc: id, id: 'No_Abnormalities' })) : [], ...(ed.quick ? { ph: ed.quick.step, at: Date.now() } : {}) });
      renderEditor();
      const last = tplWin.querySelectorAll('.item'); if (last.length) last[last.length - 1].scrollIntoView({ block: 'nearest' });
    }));
    W.querySelectorAll('[data-nodelays]').forEach(b => b.addEventListener('click', () => {
      for (const f of fieldsOfPage(ed.page)) {
        if (!(f.t === 'multiselect' && /Delays$/.test(f.a))) continue;
        const none = listOf(f.l).find(e => /none\/no delay/i.test(e.n)); if (!none) continue;
        ed.fields[f.a] = { r: f.r, t: f.t, v: [none.id], l: f.l };
      }
      renderEditor();
    }));
    W.querySelectorAll('[data-remove]').forEach(b => b.addEventListener('click', () => { const i = Number(b.closest('.item').dataset.item), it = ed.items[i]; if (ed.quick) { ed.quick.ask = { del: i }; renderEditor(); return; } /* Quick PCR asks first (`quickAskHtml`) */ if (ed.quick && it && it.sent && it.eso) (ed.quick.gone = ed.quick.gone || []).push({ root: it.root, kind: it.kind, r: it.r || rootRef(it.root), t: it.t || rootType(it.kind), eso: it.eso, n: `${quickName(it)}${it.at ? ' ' + hhmm(it.at) : ''}` }); ed.items.splice(i, 1); if (ed.quick) ed.quick.modal = null; renderEditor(); }));
    const axItem = (b) => ed.items[Number(b.closest('.item').dataset.item)];
    W.querySelectorAll('[data-allnormal]').forEach(b => b.addEventListener('click', () => { const it = axItem(b); it.findings = AX().top.map(id => ({ loc: id, id: 'No_Abnormalities' })); renderEditor(); }));
    W.querySelectorAll('[data-allna]').forEach(b => b.addEventListener('click', () => { const it = axItem(b); it.findings = AX().top.map(id => ({ loc: id, id: 'Not_Assessed' })); renderEditor(); }));
    W.querySelectorAll('[data-cat]').forEach(b => b.addEventListener('click', () => { const it = axItem(b); it._cat = b.dataset.cat; renderEditor(); }));
    // a section's No Abnormalities / Not Assessed: written on each of the section's holders, everything in the section cleared first; the same button again clears it
    W.querySelectorAll('[data-set]').forEach(b => b.addEventListener('click', () => {
      const it = axItem(b); const [csv, id] = b.dataset.set.split('|'); const locs = csv.split(',');
      const was = locs.every(l => (it.findings || []).some(f => f.loc === l && f.id === id));
      const inside = new Set(locs.concat(axSections().filter(s => s.na.join(',') === csv).flatMap(s => s.g.map(g => g.loc))));
      it.findings = (it.findings || []).filter(f => !inside.has(f.loc));
      if (!was) for (const loc of locs) it.findings.push({ loc, id });
      renderEditor();
    }));
    // a finding, present or not, takes the place of No Abnormalities / Not Assessed on its location; the same button again clears it
    const axClearNA = (it, loc) => { const holders = axNaHolders(loc); it.findings = (it.findings || []).filter(f => !(isNA(f.id) && holders.includes(f.loc))); };
    W.querySelectorAll('[data-tog]').forEach(b => b.addEventListener('click', () => {
      const it = axItem(b); const [loc, id, on] = b.dataset.tog.split('|'); const present = on === '1';
      const cur = (it.findings || []).find(f => f.loc === loc && f.id === id);
      axClearNA(it, loc);
      it.findings = it.findings.filter(f => !(f.loc === loc && f.id === id));
      if (!(cur && (cur.present !== false) === present)) it.findings.push({ loc, id, present });
      renderEditor();
    }));
    // a pick-one row (pupil size, a pulse, capillary refill): one of them at a time on that location
    W.querySelectorAll('[data-one]').forEach(b => b.addEventListener('click', () => {
      const it = axItem(b); const [loc, id] = b.dataset.one.split('|');
      const s = axSectionOf(loc); const g = s && s.g.find(x => x.loc === loc && x.one); const ids = g ? g.one : [id];
      const cur = (it.findings || []).find(f => f.loc === loc && f.id === id && f.present !== false);
      axClearNA(it, loc);
      it.findings = it.findings.filter(f => !(f.loc === loc && ids.includes(f.id)));
      if (!cur) it.findings.push({ loc, id, present: true });
      renderEditor();
    }));
    W.querySelectorAll('[data-aox4]').forEach(b => b.addEventListener('click', () => {
      const it = axItem(b); const A = AX();
      it.findings = (it.findings || []).filter(f => !(f.loc === 'MentalStatus' && ((A.orientation || []).includes(f.id) || isNA(f.id))));
      for (const id of (A.orientation || [])) it.findings.push({ loc: 'MentalStatus', id, present: true });
      it._cat = 'MentalStatus'; renderEditor();
    }));
    W.querySelectorAll('[data-axclear]').forEach(b => b.addEventListener('click', () => { const it = axItem(b); it.findings = []; renderEditor(); }));
    // field rows
    W.querySelectorAll('.tf').forEach(row => {
      const key = row.dataset.key; const d = fieldDef(key); if (!d) return;
      const box = row.querySelector('[data-sel]');
      const setVal = (v) => { const has = v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length); if (has) d.set({ r: d.f.r, t: d.f.t, v, ...(d.f.l ? { l: d.f.l } : {}) }); else d.set(null); box.checked = has; row.classList.toggle('on', has); };
      const inp = row.querySelector('[data-in]');
      if (inp) {
        inp.addEventListener('change', () => { let v = inp.value; if (d.f.t === 'boolean') v = v === '' ? null : v === 'true'; else if (['date', 'time', 'datetime'].includes(d.f.t)) v = inputToEso(v, d.f.t); setVal(v); if (ed.quick && !key.includes('|')) quickSettle(); });
        box.addEventListener('change', () => { if (!box.checked) { inp.value = ''; setVal(null); } else if (!inp.value) { box.checked = false; inp.focus(); } });
      }
      const pills = row.querySelector('[data-pills]');
      if (pills) {
        const multi = pills.dataset.pills === 'multi';
        const cur = () => { const c = d.get(); return c ? (Array.isArray(c.v) ? c.v : [c.v]) : []; };
        pills.querySelectorAll('[data-pill]').forEach(b => b.addEventListener('click', () => {
          const e = listOf(d.f.l).find(x => String(x.id) === b.dataset.pill); const id = e ? e.id : b.dataset.pill;
          const now = cur(); const has = now.map(String).includes(String(id));
          if (multi) setVal(has ? now.filter(x => String(x) !== String(id)) : (NONE_RE.test(e ? e.n : '') ? [id] : now.filter(x => { const y = listOf(d.f.l).find(z => String(z.id) === String(x)); return !(y && NONE_RE.test(y.n)); }).concat([id])));
          else setVal(has ? null : id);
          if (ed.quick) { if (!has) quickPicked(d.f, id, key); if (!key.includes('|')) { quickFieldPicked(d.f); quickSettle(); } }
          renderEditor();
        }));
        box.addEventListener('change', () => { if (!box.checked) { setVal(null); renderEditor(); } else box.checked = !!cur().length; });
      }
      const pk = row.querySelector('[data-pick]');
      if (pk) {
        const list = row.querySelector('.picklist'); const multi = pk.hasAttribute('data-multi');
        const cur = () => { const c = d.get(); return c ? (Array.isArray(c.v) ? c.v : [c.v]) : []; };
        const show = () => {
          const q = pk.value.trim().toLowerCase();
          const entries = entriesFor(d.f, key);
          const chosen = cur().map(String);
          const hits = entries.filter(e => !q || e.n.toLowerCase().includes(q)).slice(0, 200);
          list.innerHTML = hits.map(e => `<button type="button" data-id="${esc(e.id)}" class="${chosen.includes(String(e.id)) ? 'sel' : ''}">${esc(e.n)}</button>`).join('') || '<div class="muted" style="padding:8px">Nothing matches.</div>';
          list.hidden = false;
          list.querySelectorAll('[data-id]').forEach(b => b.addEventListener('click', () => {
            const raw = b.dataset.id; const e = entries.find(x => String(x.id) === raw); const id = e ? e.id : raw;
            if (multi) { const now = cur(); const has = now.map(String).includes(String(id)); setVal(has ? now.filter(x => String(x) !== String(id)) : now.concat([id])); }
            else { setVal(id); list.hidden = true; pk.value = ''; if (key.includes('|') && siblingsNarrow(key)) { renderEditor(); return; } }
            row.querySelector('.chosen').innerHTML = multi ? cur().map(x => `<span>${esc(nameOf(d.f.l, x))} <a data-unpick="${esc(x)}" style="cursor:pointer">✕</a></span>`).join('') : esc(nameOf(d.f.l, id));
            wireUnpick(row, d, setVal, cur);
            if (multi) show();
            if (key.includes('|')) updateItemTitle(row.closest('.item'), ed.items[Number(key.split('|')[0])]);
          }));
        };
        pk.addEventListener('focus', show); pk.addEventListener('input', show);
        pk.addEventListener('blur', () => setTimeout(() => { if (!list.contains(shadow.activeElement)) list.hidden = true; }, 250));
        const nb = row.querySelector('[data-none]');
        if (nb) nb.addEventListener('click', () => {
          const e = listOf(d.f.l).find(x => String(x.id) === nb.dataset.none); const id = e ? e.id : nb.dataset.none;
          setVal(multi ? [id] : id); // None stands alone
          row.querySelector('.chosen').innerHTML = multi ? `<span>${esc(nameOf(d.f.l, id))} <a data-unpick="${esc(id)}" style="cursor:pointer">✕</a></span>` : esc(nameOf(d.f.l, id));
          wireUnpick(row, d, setVal, cur);
          if (key.includes('|')) updateItemTitle(row.closest('.item'), ed.items[Number(key.split('|')[0])]);
        });
        box.addEventListener('change', () => { if (!box.checked) { setVal(null); row.querySelector('.chosen').innerHTML = ''; } else { box.checked = !!cur().length; pk.focus(); } });
        wireUnpick(row, d, setVal, cur);
      }
    });
  }
  function wireUnpick(row, d, setVal, cur) { row.querySelectorAll('[data-unpick]').forEach(a => a.addEventListener('click', () => { setVal(cur().filter(x => String(x) !== a.dataset.unpick)); a.parentElement.remove(); })); }
  function updateItemTitle(card, it) { const h = card && card.querySelector('.ih'); if (h) h.firstChild.textContent = itemTitle(it); }
  const rootRef = (root) => { const f = (catalog.fields || []).find(x => x.i === root); return ({ 'vitals.vitalSigns': 'VITALSIGN', 'flowchartTreatments.treatments': 'FLOWCHARTTREATMENT', 'assessments.assessmentsV2': 'ASSESSMENT2', 'patient.patientMedicalHistories': 'PATIENTMEDICALHISTORY', 'patient.patientAllergies': 'PATIENTALLERGIES', 'patient.patientMedications': 'PATIENTMEDICATIONS', 'patient.patientPersonalItems': 'PATIENTPERSONALITEMS', 'narrative.supportingSignsAndSymptomsEnhanced.signsAndSymptomsEnhanced': 'SIGNSANDSYMPTOMSENHANCED', 'narrative.clinicalImpression.protocolsUsed.items': 'PROTOCOLSUSED', 'patient.patientImmunizations.items': 'PATIENTIMMUNIZATIONS' })[root] || (f ? f.r : root.toUpperCase()); };
  const rootType = (kind) => ['history', 'allergy', 'medication', 'belonging'].includes(kind) ? 'fieldGroup' : ['protocol', 'immunization'].includes(kind) ? 'collection' : 'collectionWithData';
  async function saveEditor() {
    if (!ed) return;
    const name = ed.name.trim();
    if (!name) { alert('ESO Save: give the template a name first.'); tplWin.querySelector('[data-name]').focus(); return; }
    // an item without its key (a treatment with no treatment picked, an empty vital) cannot be written
    const empty = ed.items.filter(it => !(it.kind === 'vital' || it.kind === 'assessment' ? (it.kind === 'assessment' ? (it.findings || []).length || Object.keys(it.fields).length : Object.keys(it.fields).length) : it.fields[ITEM_KEY[it.kind]]));
    if (empty.length) { alert(`ESO Save: ${empty.length === 1 ? 'one item is' : empty.length + ' items are'} empty (${empty.map(it => ITEM_ONE[it.kind] || it.kind).join(', ')}): pick ${empty.some(it => ITEM_KEY[it.kind]) ? 'what it is' : 'at least one value'}, or remove it.`); return; }
    const items = ed.items.map(it => { const { _open, _cat, sent, ph, at, ui, ...rest } = it; return rest; });
    let body = { v: 1, fields: ed.fields, items };
    if (!can('lockTemplates')) { const r = applyLocks(body); body = r.body; }
    if ((ed.desc || '').trim()) body.desc = ed.desc.trim();
    if (ed.from) {
      // what the run offered and this save leaves out stays left out on the next update
      const off = ed.offered || { f: [], i: [] }; const srcs = new Set(body.items.map(it => it.src).filter(Boolean));
      const xf = new Set((ed.from.xf || []).concat(off.f)), xi = new Set((ed.from.xi || []).concat(off.i));
      body.from = { record: ed.from.record, xf: [...xf].filter(a => !body.fields[a]), xi: [...xi].filter(k => !srcs.has(k)) };
    }
    if (!Object.keys(body.fields).length && !body.items.length) { alert('ESO Save: the template is empty. Tick at least one field.'); return; }
    if (!userId) { alert('ESO Save: ESO has not said who is signed in yet. Open a run, then save.'); return; }
    const btn = tplWin.querySelector('[data-act=save]'); btn.disabled = true; btn.textContent = 'Saving…';
    try {
      // one name per shared category across the agency (a "Refusal" shared to everyone and one
      // shared with named people may both exist; two shared to everyone may not); one name per
      // person among their private ones
      const clash = await tplNameTaken(name, ed.share, ed.id);
      if (clash) {
        btn.disabled = false; btn.textContent = 'Save';
        alert(`ESO Save: there is already a template called "${clash.name}" ${ed.share === 'everyone' ? 'shared to everyone' : ed.share === 'some' ? 'shared with named people' : 'of yours'}${clash.owner_id !== userId ? ` (made by ${clash.owner_name})` : ''}. Change the name a little, "${name}2" for instance.`);
        tplWin.querySelector('[data-name]').focus(); return;
      }
      const id = await tplSave({ id: ed.id, name, body, share: ed.share, people: ed.people });
      ed.id = id; await tplLoad();
      tplView = 'list'; ed = null; renderTemplates();
    } catch (e) { btn.disabled = false; btn.textContent = 'Save'; alert(/409/.test(e.message) ? `ESO Save: that name is already taken in this sharing. Change it a little, "${name}2" for instance.` : 'ESO Save: could not save the template (no signal, or the table is away). ' + e.message); }
  }
  // ---- a template made from a run: what the chart holds now, every tab, as ESO has it. The call's
  // own things are never offered (the catalog leaves out the patient's name, the times, the crew,
  // the signatures); dates and times are left out too, and so is what was typed in on the Patient
  // and Billing pages (a policy number, an employer: that patient's). Agency-locked fields are
  // left out. Nothing is saved until the medic names it, describes it and presses Save.
  const getAt = (obj, path) => { let cur = obj; for (const seg of path.split('.')) { if (cur == null || typeof cur !== 'object') return undefined; cur = cur[seg]; } return cur; };
  const TYPED_TYPES = ['string', 'number', 'integer', 'phone', 'ssn'];
  function fieldFromChart(f, raw, deliberate) {
    if (['date', 'datetime', 'time', 'strokes', 'binary'].includes(f.t)) return null;
    let v = raw;
    if (v === null || v === undefined || v === '') return null;
    if (f.t === 'multiselect') { v = (Array.isArray(v) ? v : [v]).filter(x => x !== null && x !== '' && typeof x !== 'object'); if (!v.length) return null; }
    else if (typeof v === 'object') return null;
    else if (f.t === 'boolean') { if (v !== true && !(v === false && deliberate)) return null; } // a No counts only where it was answered here
    return { r: f.r, t: f.t, v, ...(f.l ? { l: f.l } : {}) };
  }
  const patientsOwn = (a, t) => t === 'phone' || t === 'ssn' || (TYPED_TYPES.includes(t) && /^(patient|billing)\./.test(a));
  const esoMs = (s) => { const t = String(s || ''), m = /^(\d{2})\/(\d{2})\/(\d{4})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(t), i = m ? null : /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(t);
    const d = m ? new Date(+m[3], +m[1] - 1, +m[2], +m[4], +m[5], +(m[6] || 0)) : i ? new Date(+i[1], +i[2] - 1, +i[3], +i[4], +i[5], +(i[6] || 0)) : null; return d && d.getFullYear() > 1990 ? d.getTime() : null; };
  // `quick`: for the Quick PCR, which shows the run itself: the patient's own typed-in things stay, and each entry carries its id on
  // the run (`eso`) and its time (`at`)
  function bodyFromModels(models, edited, quick) {
    const fields = {}, items = []; let left = 0;
    const seen = new Set(edited || []);
    for (const f of (catalog.fields || [])) {
      if (f.i) continue;
      const dot = f.a.indexOf('.'); const m = models[f.a.slice(0, dot)]; if (!m) continue;
      const x = fieldFromChart(f, getAt(m, f.a.slice(dot + 1)), seen.has(f.a)); if (!x) continue;
      if (!quick && patientsOwn(f.a, f.t)) { left++; continue; }
      fields[f.a] = x;
    }
    for (const [root, kind] of Object.entries(catalog.items || {})) {
      const dot = root.indexOf('.'); const m = models[root.slice(0, dot)]; if (!m) continue;
      const raw = getAt(m, root.slice(dot + 1));
      const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.entries(raw).map(([k, x]) => (x && typeof x === 'object' ? { itemId: k, ...x } : null)) : []);
      const members = memberFields(root), key = ITEM_KEY[kind];
      list.forEach((row, n) => {
        if (!row || typeof row !== 'object' || row.softDeleted === true) return;
        const it = { root, kind, r: rootRef(root), t: rootType(kind), fields: {}, findings: [] };
        for (const mf of members) {
          if (kind === 'vital' && VITAL_COMPUTED.test(mf.rel)) continue;
          const x = fieldFromChart(mf, getAt(row, mf.rel), quick ? seen.has(`${root}.['${row.itemId}'].${mf.rel}`) : false); if (!x) continue;
          if (!quick && mf.rel !== key && patientsOwn(mf.a, mf.t)) { left++; continue; }
          it.fields[mf.rel] = x;
        }
        if (kind === 'assessment') { const fs = Array.isArray(row.findings) ? row.findings : Object.values(row.findings || {}); it.findings = fs.filter(x => x && x.findingId && x.findingLocationId).map(x => ({ loc: x.findingLocationId, id: x.findingId, ...(x.present === false ? { present: false } : {}) })); }
        // an entry is its pick (a history's condition, a treatment's treatment): without one ESO's list knows, it is not offered
        if (key) { const kf = it.fields[key]; if (!kf || (kf.l && listOf(kf.l).length && !listOf(kf.l).some(e => String(e.id) === String(kf.v)))) return; }
        else if (!Object.keys(it.fields).length && !it.findings.length) return;
        it.src = `${root}:${row.itemId != null ? row.itemId : '#' + n}`; // which entry of the run it came from, so an update does not add it twice
        if (quick) { if (row.itemId == null) return; delete it.src; it.eso = String(row.itemId); const ms = esoMs(row.vitalSignDateTime || row.treatmentDate || row.assessmentTime || row.assessmentDate); if (ms) it.at = ms; }
        items.push(it);
      });
    }
    return { body: { v: 1, fields, items }, left };
  }
  function ensureTplWin() { if (!tplWin) { tplWin = document.createElement('div'); tplWin.className = 'tplwin'; shadow.appendChild(tplWin); } }
  async function makeTemplateFromRun(recordId) {
    if (!shadow || off() || !featureOn('runTemplates')) return;
    if (!userId) { alert('ESO Save: ESO has not said who is signed in yet. Open a run, then try again.'); return; }
    if (!catalog) { toPage('action', { name: 'catalog' }); alert("ESO Save: ESO's field list has not been seen yet on this device. Open any run once, then try again."); return; }
    showVeilMessage('Reading the run…', 'Every tab, as ESO has it now.');
    const r = await pageAsk('runModels', { recordId }, 120000);
    try { await tplLoad(); } catch (e) { /* no signal: the templates last seen */ }
    hideVeil();
    if (!r || !r.ok) { alert(`ESO Save: the run could not be read (${(r && r.error) || 'no answer'}). Open it in ESO, then try again.`); return; }
    const built = bodyFromModels(r.models || {}, r.edited);
    // the run's narrative is that patient's: it never goes into a template made from a run (the owner, 2026-12-09), so it cannot
    // be put on another patient's report. A narrative written into a template by hand is another matter and stays allowed.
    const NARR = 'narrative.narrative.chiefNarrative', hadNarr = !!built.body.fields[NARR]; delete built.body.fields[NARR];
    const locked = applyLocks(built.body);
    const body = locked.body;
    const inc = r.incidentNumber || 'this run';
    const nNew = Object.keys(body.fields).length + body.items.length;
    const leftOut = [hadNarr ? 'the narrative (that patient\'s)' : '', built.left ? `${built.left} typed-in entr${built.left === 1 ? 'y' : 'ies'} from the Patient and Billing pages (that patient's)` : '', locked.dropped ? `${locked.dropped} locked by the agency` : '', (r.missing || []).length ? `the ${r.missing.join(', ')} tab${r.missing.length === 1 ? '' : 's'} (not read yet: open ${r.missing.length === 1 ? 'it' : 'them'} once with signal)` : ''].filter(Boolean);
    const offered = { f: Object.keys(body.fields), i: body.items.map(it => it.src) };
    const old = tplOfRun(recordId);
    let t;
    if (old) {
      // an update only adds: what the template holds stays as it was saved, what was taken out stays out
      const ob = onlyOffered(old.body);
      const xf = new Set(old.body.from.xf || []), xi = new Set(old.body.from.xi || []);
      const fields = JSON.parse(JSON.stringify(ob.fields || {})), items = JSON.parse(JSON.stringify(ob.items || []));
      // a template made from this run before 0.16.4 may still hold the run's own narrative, word for word: it goes now
      { const mine = fieldFromChart((catalog.fields || []).find(f => f.a === NARR) || { a: NARR, t: 'string' }, getAt((r.models || {}).narrative, 'narrative.chiefNarrative'), true);
        if (mine && fields[NARR] && norm(String(fields[NARR].v)) === norm(String(mine.v))) delete fields[NARR]; }
      const have = new Set(items.map(it => it.src).filter(Boolean));
      let added = 0;
      for (const [a, f] of Object.entries(body.fields)) if (!fields[a] && !xf.has(a)) { fields[a] = f; added++; }
      for (const it of body.items) if (!have.has(it.src) && !xi.has(it.src)) { items.push(it); added++; }
      t = { ...old, body: { ...ob, fields, items }, _offered: offered,
        _note: added ? `Updated from ${inc}: ${added} new thing${added === 1 ? '' : 's'} added since "${old.name}" was last saved. What you took out before stays out. Save keeps the update; Cancel leaves the template as it was.` : `Nothing new on ${inc} since "${old.name}" was last saved.` };
    } else {
      if (!nNew) { alert(`ESO Save: nothing on ${inc} can go into a template yet.${leftOut.length ? ' Left out: ' + leftOut.join('; ') + '.' : ''}`); return; }
      t = { id: null, name: '', share: 'private', body, _from: { record: recordId, xf: [], xi: [] }, _offered: offered,
        _note: `Made from ${inc}: everything ticked here goes into the template. Go through the tabs and untick or remove what should not be in it.${leftOut.length ? ' Left out: ' + leftOut.join('; ') + '.' : ''}` };
    }
    ensureTplWin();
    await startEditor(t);
    if (panelOpen) renderPanel();
  }

  // ================================================================ Quick PCR
  // The call as an interview, for the run that is open, built to be fast: as few questions as the
  // path allows, as little on the page as possible. The tabs are the stretches of the call
  // (Dispatched → On Scene, On Scene → Transport, Transport → Destination, Destination → Ten
  // Eight) and stay in view with that stretch's two times beside them. The first questions are
  // the kind of call and how it ended; every answer after is a Yes/No or a bubble. An answer does
  // three things: it fills the ESO fields that follow from it (`set`, by ESO's field name and the
  // choice's own name, so a choice this agency's ESO lacks is simply not set, and said so on the
  // review), it decides which questions and tabs come next (`show`), and it is kept as a fact for
  // the narrative. What is already known is not asked (`auto`: the level of care from the crew).
  // A `field` question is one of ESO's own fields, its choices as bubbles (a long list: the most
  // used, then the whole list to search). Entries (a vital, an assessment, a treatment, the
  // history...) are questions too, asked in the flow of their stretch (`E`); a vital, assessment or treatment opens in its own
  // window, closed with ✕, and a new one offers to copy one already entered. Everything is a draft on this device
  // (qpcr:<run>) until Send to ESO writes it the way a template fill does. QPCR is the one list
  // of it all, meant to be honed.
  const YN = [['yes', 'Yes'], ['no', 'No']];
  const NODELAY = 'None/No Delay';
  const QPCR_NUDGE = 'The more detail you put here, the more we have for your narrative.';
  const qTransfer = (a) => ['eift', 'h2h', 'h2n', 'n2h'].includes(a.type);
  const NO_PATIENT = ['cancelWay', 'cancelScene', 'noFound', 'noContact']; // endings with no patient
  const qPatient = (a) => !a.noContact && !NO_PATIENT.includes(a.end);
  const qTransport = (a) => qPatient(a) && a.end !== 'refused';
  // The ending "Other" asks ESO's own disposition fields one by one (`DISPO_QS`): what follows is told from what they hold.
  const DISPO_QS = ['dUnit', 'dEval', 'dCrew', 'dTransport', 'dLevel', 'dCare'], DISPO_REFS = ['UNITDISPOSITIONITEMID', 'PATIENTEVALUATIONCAREDISPOSITIONITEMID', 'CREWDISPOSITIONITEMID', 'TRANSPORTDISPOSITIONITEMID', 'LEVELOFSERVICEID', 'PROVIDEDCARELEVELID'];
  const dispoName = (ref) => { const f = quickField(ref), cur = f && f.l && ed && ed.fields ? ed.fields[f.a] : null; return cur ? String(nameOf(f.l, cur.v) || '').trim() : ''; };
  const qOther = (a) => a.end === 'other';
  const otherPatient = () => /^Patient Contact Made$/i.test(dispoName('UNITDISPOSITIONITEMID'));
  const otherWent = () => otherPatient() && /^Transport by/i.test(dispoName('TRANSPORTDISPOSITIONITEMID'));
  // the patient went to a destination with this crew, or with one of it (an intercept ridden in on the other truck)
  const qWent = (a) => a.end === 'als' || a.end === 'bls' || a.end === 'intercept' || (a.end === 'other' && otherWent());
  const DELAYS = [['Dispatch', /^incident\.additionalFactors\.dispatchDelays$/i], ['Response', /^incident\.additionalFactors\.responseDelays$/i], ['Scene', /^incident\.additionalFactors\.sceneDelays$/i], ['Transport', /^incident\.additionalFactors\.transportDelays$/i], ['Turn-around', /^incident\.additionalFactors\.turn\w*Delays$/i]];
  const DISP = {
    transported: [['UNITDISPOSITIONITEMID', 'Patient Contact Made'], ['PATIENTEVALUATIONCAREDISPOSITIONITEMID', 'Patient Evaluated and Care Provided'], ['CREWDISPOSITIONITEMID', 'Initiated and Continued Primary Care'], ['TRANSPORTDISPOSITIONITEMID', 'Transport by This EMS Unit (This Crew Only)']],
    intercept: [['UNITDISPOSITIONITEMID', 'Patient Contact Made'], ['PATIENTEVALUATIONCAREDISPOSITIONITEMID', 'Patient Evaluated and Care Provided'], ['CREWDISPOSITIONITEMID', 'Assumed Primary Care from Another EMS Crew'], ['TRANSPORTDISPOSITIONITEMID', /^Transport by Another EMS Unit.*with a Member of this Crew$/i]],
    refused: [['UNITDISPOSITIONITEMID', 'Patient Contact Made'], ['PATIENTEVALUATIONCAREDISPOSITIONITEMID', 'Patient Evaluated and Refused Care'], ['CREWDISPOSITIONITEMID', 'Back in Service, Care or Support Services Refused'], ['TRANSPORTDISPOSITIONITEMID', 'No Transport']],
    cancelWay: [['UNITDISPOSITIONITEMID', 'Canceled Prior to Arrival at Scene'], ['CREWDISPOSITIONITEMID', 'Back in Service, No Care or Support Services Required']],
    cancelScene: [['UNITDISPOSITIONITEMID', 'Canceled on Scene'], ['CREWDISPOSITIONITEMID', 'Back in Service, No Care or Support Services Required']],
    noFound: [['UNITDISPOSITIONITEMID', 'No Patient Found'], ['CREWDISPOSITIONITEMID', 'Back in Service, No Care or Support Services Required']],
    noContact: [['UNITDISPOSITIONITEMID', 'No Patient Contact'], ['CREWDISPOSITIONITEMID', 'Back in Service, No Care or Support Services Required']],
  };
  // an entry question: a kind of entry (vitals, an assessment, treatments, history...) asked in the flow of a stretch. `need`: ESO
  // wants one, so the card is outlined until there is one and counts toward the tab; otherwise it is there to add to
  const E = (id, entry, need) => ({ id, entry, need });
  // the patient's own fields, by ESO's names for them (as the facesheet writes them)
  const OWN_PATIENT = { firstName: { a: 'patient.demographics.firstName', r: 'PATIENTFIRSTNAME', t: 'string' }, lastName: { a: 'patient.demographics.lastName', r: 'PATIENTLASTNAME', t: 'string' }, dob: { a: 'patient.demographics.dob', r: 'PATIENTDOB', t: 'date' },
    address1: { a: 'patient.contact.address.address1', r: 'PATIENTADDRESS1', t: 'string' }, address2: { a: 'patient.contact.address.address2', r: 'PATIENTADDRESS2', t: 'string' }, zip: { a: 'patient.contact.address.zip', r: 'PATIENTZIP', t: 'string' },
    city: { a: 'patient.contact.address.city', r: 'PATIENTCITY', t: 'string' }, stateId: { a: 'patient.contact.address.stateId', r: 'PATIENTSTATE', t: 'singleselect' } };
  const two = (n) => String(n).padStart(2, '0');
  // a date of birth as it is tapped in: the month, the day, the year (a part may still be missing)
  const dobShow = (v) => { const d = v || {}; return `${d.m ? two(d.m) : '__'}/${d.d ? two(d.d) : '__'}/${String(d.y || '').padEnd(4, '_')}`; };
  const dobDone = (v) => { const d = v || {}; if (!d.m || !d.d || String(d.y || '').length !== 4) return ''; const y = Number(d.y), m = Number(d.m), day = Number(d.d); if (y < 1890 || y > new Date().getFullYear() || day < 1 || day > new Date(y, m, 0).getDate()) return ''; return `${two(m)}/${two(day)}/${y}`; };
  const ALERTS = [['stroke36', 'Stroke (Region 3 or 6)'], ['stroke4', 'Stroke (Region 4)'], ['stemi', 'STEMI Alert'], ['trauma', 'Trauma'], ['arrest', 'Cardiac arrest'], ['none', 'None of these']];
  const hasAlert = (k) => (a) => Array.isArray(a.alerts) && a.alerts.includes(k);
  // "None of these" stands alone, and a stroke is one region's or the other's
  const alertPick = (arr, val) => {
    if (arr.includes(val)) return arr.filter(x => x !== val);
    if (val === 'none') return ['none'];
    return arr.filter(x => x !== 'none' && !(/^stroke/.test(val) && /^stroke/.test(x))).concat([val]);
  };
  // the alert a stroke or a STEMI is on ESO's Flowchart: entered with the alert, at the time of the scene
  const ALERT_TREAT = { stroke36: 'Stroke Alert', stroke4: 'Stroke Alert', stemi: 'STEMI Alert' };
  const namesOf = (ref) => { const f = quickField(ref), cur = f && ed.fields[f.a]; return cur ? (Array.isArray(cur.v) ? cur.v : [cur.v]).map(x => String(nameOf(f.l, x)).trim()) : []; };
  // FAST is positive when the face or an arm is not normal, or the speech is abnormal
  const fastPositive = () => ['FASTFACIALDROOP', 'FASTARMWEAKNESS', 'FASTSPEECH'].some(r => namesOf(r).some(n => n && n !== 'Normal'));
  // the LAMS score, as ESO's own form scores it: the face 0 or 1, the weaker arm 0 to 2, the weaker grip 0 to 2
  function lamsScore() {
    const one = (r, map) => { const n = namesOf(r)[0]; return n === undefined ? null : (map[n] !== undefined ? map[n] : null); };
    const face = one('LAMSFACIALDROOPID', { Normal: 0, Left: 1, Right: 1 }); const arm = { Normal: 0, 'Drifts Down': 1, 'Falls Rapidly': 2 }, grip = { Normal: 0, Weak: 1, None: 2 };
    const aL = one('LAMSARMSTRENGTHLEFTID', arm), aR = one('LAMSARMSTRENGTHRIGHTID', arm), gL = one('LAMSGRIPSTRENGTHLEFTID', grip), gR = one('LAMSGRIPSTRENGTHRIGHTID', grip);
    if ([face, aL, aR, gL, gR].some(x => x === null)) return null;
    return face + Math.max(aL, aR) + Math.max(gL, gR);
  }
  const MINS = [['1', '1'], ['2', '2'], ['3', '3'], ['5', '5'], ['10', '10'], ['15', '15'], ['20', '20'], ['30', '30'], ['45', '45']]; // a time asked as minutes after the one before it
  // the scene tab's questions are a patient's: a call canceled before there was one keeps only what is marked `always`
  const withPatient = (qs) => qs.map(q => { if (q.always) return q; const sh = q.show; return { ...q, show: (a) => qPatient(a) && (!sh || sh(a)) }; });
  const SIGNS_ROOT = 'narrative.supportingSignsAndSymptomsEnhanced.signsAndSymptomsEnhanced', PROTOCOLS_ROOT = 'narrative.clinicalImpression.protocolsUsed.items';
  const esoStamp = (ms) => { const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return `${p(d.getMonth() + 1)}/${p(d.getDate())}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:00`; };
  function quickCallTime() { const w = phaseWindow(0); const t = w && w[0].hm ? stampFor(w[0].hm, 0) : null; return t || Math.floor(Date.now() / 60000) * 60000; }
  // what the main problem tells without asking: where on the body and which system. Filled once, when the problem is picked, and the medic's to change
  const IMPRESSION_PRE = { 'chest pain / discomfort': ['Chest', 'Cardiovascular'], 'shortness of breath': ['Chest', 'Pulmonary'], 'abdominal pain': ['Abdomen', 'GI'], 'altered mental status': ['General/Global', 'CNS/Neuro'],
    'generalized weakness': ['General/Global', 'Global/General'], 'stroke': ['Head', 'CNS/Neuro'], 'seizures without status epilepticus': ['General/Global', 'CNS/Neuro'], 'no complaints or injury/illness noted': ['General/Global', 'Global/General'] };
  // the moment something on scene was done, where the medic has not said: now while the scene is still open, else the time at the
  // patient, else the time on scene
  function sceneMoment() {
    const pi = QPCR.findIndex(ph => ph.qs.some(q => q.id === 'alerts')); const now = quickDefaultAt(pi); if (now) return now;
    const q = quickAll().map(x => x.q).find(x => x.id === 'atPatient'); const at = q && quickMinsAt(q); const w = phaseWindow(pi);
    return (at && stampFor(at.hm, pi)) || (w && w[0].hm && stampFor(w[0].hm, pi)) || Date.now();
  }
  function quickAlertsChanged(q) {
    const qk = ed.quick, now = Array.isArray(qk.ans.alerts) ? qk.ans.alerts : [], pi = quickPhaseOf(q);
    const root = 'flowchartTreatments.treatments', kf = memberFields(root).find(m => m.rel === ITEM_KEY.treatment);
    const want = [...new Set(now.map(k => ALERT_TREAT[k]).filter(Boolean))];
    // an alert's entry that was put in for it and not sent goes with it
    ed.items = ed.items.filter(it => !(it.alert && !it.sent && !want.includes(it.alert)));
    if (kf) for (const name of want) {
      if (ed.items.some(it => it.alert === name)) continue;
      const e = listOf(kf.l).find(x => String(x.n).trim() === name); if (!e) continue;
      const it = { root, kind: 'treatment', r: rootRef(root), t: rootType('treatment'), fields: {}, findings: [], ph: pi, at: sceneMoment(), alert: name };
      ed.items.push(it); quickTreatPick(it, e.id);
    }
    // the time of an exam is the medic's to give (`quickWhen`): none is assumed
  }
  // How the patient is by the end, where the two acuities tell it (the owner's rule, 2026-12-04): sicker at the end is Worse, less
  // sick is Improved. The same acuity twice tells nothing (a patient can improve and still be yellow), so the medic picks. What
  // the medic picked is never changed.
  const acuityRank = (n) => /dead|black/i.test(n) ? 4 : /non-acute/i.test(n) ? 0 : /green/i.test(n) ? 1 : /yellow/i.test(n) ? 2 : /red/i.test(n) ? 3 : null;
  function quickCondition() {
    const qk = ed.quick, t = quickField('PATIENTCONDITIONATDESTINATIONID'); if (!t) return;
    if (ed.fields[t.a] && !qk.ans.condAuto) return;
    const a = acuityRank(namesOf('INITIALPATIENTACUITYID')[0] || ''), b = acuityRank(namesOf('FINALPATIENTACUITYID')[0] || '');
    delete ed.fields[t.a]; delete qk.ans.condAuto;
    if (a === null || b === null || a === b) return;
    const v = quickValue(t, b < a ? 'Improved' : 'Worse'); if (v !== null) { ed.fields[t.a] = { r: t.r, t: t.t, v, ...(t.l ? { l: t.l } : {}) }; qk.ans.condAuto = 1; }
  }
  function quickFieldPicked(f) {
    if (ed && ed.quick && !f.i) { const uq = quickAll().map(x => x.q).find(x => x.uto && x.field === f.r); if (uq && ed.fields[f.a]) delete ed.quick.ans['uto:' + uq.id]; }
    if (ed && ed.quick && !f.i && f.r === 'MEDICALTRAUMAID') {
      const a = ed.quick.ans, cur = Array.isArray(a.alerts) ? a.alerts : [], q = quickAll().map(x => x.q).find(x => x.id === 'alerts');
      if (q && a.injured === 'yes' && /trauma/i.test(namesOf('MEDICALTRAUMAID')[0] || '') && !cur.includes('trauma')) { a.alerts = cur.filter(x => x !== 'none').concat(['trauma']); quickAlertsChanged(q); }
      return;
    }
    if (ed && ed.quick && !f.i && f.r === 'PATIENTCONDITIONATDESTINATIONID') { delete ed.quick.ans.condAuto; return; }
    if (ed && ed.quick && !f.i && (f.r === 'INITIALPATIENTACUITYID' || f.r === 'FINALPATIENTACUITYID')) { quickCondition(); return; }
    if (ed && ed.quick && !f.i && f.r === 'PATIENTSEXID') { const n = namesOf('PATIENTSEXID')[0], t = quickField('PATIENTGENDERID'); if (n && t && !ed.fields[t.a]) { const v = quickValue(t, n); if (v !== null) ed.fields[t.a] = { r: t.r, t: t.t, v, ...(t.l ? { l: t.l } : {}) }; } return; }
    // the face is asked once: what FAST found is the LAMS's too, when it is one side
    if (ed && ed.quick && !f.i && f.r === 'FASTFACIALDROOP') { const n = namesOf('FASTFACIALDROOP'), t = quickField('LAMSFACIALDROOPID'); if (t && !ed.fields[t.a] && n.length === 1) { const v = quickValue(t, n[0]); if (v !== null) ed.fields[t.a] = { r: t.r, t: t.t, v, ...(t.l ? { l: t.l } : {}) }; } return; }
    if (!ed || !ed.quick || f.i || f.r !== 'PRIMARYIMPRESSIONID') return;
    const cur = ed.fields[f.a]; const pre = cur && IMPRESSION_PRE[String(nameOf(f.l, cur.v)).trim().toLowerCase()]; if (!pre) return;
    for (const [ref, name] of [['CHIEFCOMPLAINTANATOMICLOCATIONID', pre[0]], ['CHIEFCOMPLAINTORGANSYSTEMID', pre[1]]]) { const t = quickField(ref); if (!t || ed.fields[t.a]) continue; const v = quickValue(t, name); if (v !== null) ed.fields[t.a] = { r: t.r, t: t.t, v, ...(t.l ? { l: t.l } : {}) }; }
  }
  // ---- lists of things to tap, each a short sentence with its key words marked (**so**): drawn larger and blue, so the one that
  // fits is found at a glance (the owner's design, from his own PCR software, 2026-12-04). Each is [key, sentence]; the answer keeps
  // the keys, so a sentence can be reworded. 'none' stands alone.
  // Why an ambulance was needed. For a 911 call: what Medicare counts as an emergency needing an ambulance. For a transfer: what
  // Medicare's rule for a non-emergency (42 CFR 410.40: bed-confined in all three ways, or a condition that needs an ambulance
  // whatever the bed) asks is what Illinois' certification lists (below). The 911 wording is ours.
  const NECESSITY = {
    e911: [['emerg', '**Emergency**: a sudden illness or injury that needed care right away.'], ['monitor', 'Needed **monitoring** by a trained crew on the way (heart monitor, repeat vitals).'], ['oxygen', 'Needed **oxygen** or help with the airway.'],
      ['iv', 'Needed an **IV** or a **medication** on the way.'], ['stretcher', '**Could not walk or sit up** safely: had to be moved by **stretcher**.'], ['ams', '**Altered mental status** or **unconscious**: could not safely go any other way.'],
      ['chest', '**Chest pain** or a possible **heart** problem.'], ['breath', '**Trouble breathing**.'], ['stroke', 'Signs of a **stroke** or a **seizure**.'], ['bleed', '**Bleeding** that had to be controlled.'],
      ['immob', 'Possible **fracture** or spinal injury: needed **immobilization**.'], ['pain', 'Severe **pain**: needed positioning or pain control.'], ['shock', 'Signs of **shock** or unstable vital signs.'],
      ['psych', '**Danger to self or others**: needed supervision or **restraint**.'], ['bed', '**Bed-confined** before and after the transport.']],
    // a transfer: the reasons of Illinois' Physician Certification Statement for ambulance transport (HFS 2270, R-08-24, "Medical
    // necessity for ambulance", items 1 to 13, read from the form itself), each with the short name that goes into ESO's
    // Justification for Transfer
    transfer: [['bed', '**Bed confined**: cannot get up from bed without help, cannot walk, and cannot sit in a chair or wheelchair.', 'Bed confined'],
      ['iso', '**Isolation** precautions: a communicable disease or exposure, or must be protected from the public.', 'Isolation precautions'],
      ['oxygen', '**Oxygen** given, regulated or adjusted by the crew.', 'Oxygen'], ['airway', '**Ventilation / advanced airway**: intubated, or a tracheostomy.', 'Ventilation/advanced airway management'],
      ['suction', '**Suctioning** to keep the airway, assisted ventilation or apnea monitoring.', 'Suctioning'], ['iv', '**IV fluids** running before and during the transport.', 'Intravenous fluids'],
      ['chem', '**Chemical restraint** given, or still in effect.', 'Chemical restraint'], ['phys', '**Physical restraints** for the whole transport.', 'Physical restraints'],
      ['elope', 'One-on-one supervision: **elopement risk**.', 'One-on-one supervision (elopement risk)'], ['danger', 'One-on-one supervision: **danger to self or others**.', 'One-on-one supervision (danger to self or others)'],
      ['dementia', 'One-on-one supervision: **dementia / Alzheimer\'s** with altered mental state.', 'One-on-one supervision (dementia)'], ['monitor', '**Specialized monitoring**: cardiac, respiratory or hemodynamic.', 'Specialized monitoring'],
      ['ulcer', 'Special positioning: **decubitus ulcers** (buttocks, coccyx or hip).', 'Special positioning (decubitus ulcers)'], ['contract', 'Special positioning: **contractures**.', 'Special positioning (contractures)'],
      ['observe', '**Clinical observation** needed (say why in the box).', 'Clinical observation'], ['sitting', 'Cannot keep a **safe sitting position** for the whole transport (say why in the box).', 'Unable to maintain a safe sitting position'],
      ['stairs', '**Stairs / lifting** (say why in the box).', 'Stairs/lifting']],
  };
  // What happened in each part of the call, for the AI narrative. `ride` and `drop` are the owner's own sentences, read from a picture
  // of his software (the top of `ride` was off the picture, so it is not all of his). `toScene` and `scene` are OURS, written in the
  // same way until his are in hand: replace them with his.
  const NOTHING = ['none', 'Nothing noteworthy happened in this timeframe.'];
  // What can be said of each part of the call with one tap: [key, the sentence (its keyword between **), its category]. Drafted for
  // the owner to mark up (2026-12-10): a lot of them, sorted, so the common thing is a tap. A person adds their own beside these
  // (`settings.myBubbles`, their own row in the database), each in a category of its part, with the keyword they marked.
  const NARR = {
    toScene: [NOTHING,
      ['nodelay', 'Responded **without delay**.', 'Response'], ['distance', '**Long distance** to the scene.', 'Response'], ['update', '**Updated information** from dispatch on the way.', 'Response'], ['prearrival', 'Dispatch was giving **pre-arrival instructions** to the caller.', 'Response'], ['second', 'Responded as the **second unit** to the call.', 'Response'],
      ['weather', 'Response **delayed** by **weather**.', 'Delays'], ['traffic', 'Response **delayed** by **traffic**.', 'Delays'], ['train', 'Response **delayed** by a **train**.', 'Delays'], ['construction', 'Response **delayed** by **road construction**.', 'Delays'], ['locate', 'Trouble **finding the address**.', 'Delays'], ['gate', '**Delayed** at a **locked gate or door**.', 'Delays'], ['clearing', 'Response **delayed**: the crew was **clearing another call**.', 'Delays'],
      ['staged', '**Staged** until the scene was safe.', 'On arrival'], ['police', '**Law enforcement** on scene on arrival.', 'On arrival'], ['fire', '**Fire department** or first responders on scene on arrival.', 'On arrival'], ['bystanders', '**Bystanders** were with the patient on arrival.', 'On arrival'], ['cpr', '**CPR in progress** on arrival.', 'On arrival'], ['met', 'Crew **met at the door** and led to the patient.', 'On arrival']],
    scene: [NOTHING,
      ['safe', '**Scene safe** on arrival.', 'The scene'], ['access', '**Extended scene time**: hard to reach or move the patient.', 'The scene'], ['tight', '**Tight quarters**: little room to work.', 'The scene'], ['stairs', 'Patient brought down **stairs**.', 'The scene'], ['lift', '**Lift assist** from additional personnel.', 'The scene'], ['pets', '**Pets** secured before care.', 'The scene'],
      ['sitting', 'Patient found **sitting**.', 'How the patient was found'], ['bed', 'Patient found **in bed**.', 'How the patient was found'], ['floor', 'Patient found **on the floor**.', 'How the patient was found'], ['walking', 'Patient found **up and walking**.', 'How the patient was found'], ['chair', 'Patient found **in a chair**.', 'How the patient was found'], ['wheelchair', 'Patient found **in a wheelchair**.', 'How the patient was found'], ['bathroom', 'Patient found **in the bathroom**.', 'How the patient was found'], ['vehicle', 'Patient found **in a vehicle**.', 'How the patient was found'], ['outside', 'Patient found **outside**.', 'How the patient was found'],
      ['alert', 'Patient **alert and oriented**.', 'The patient'], ['confused', 'Patient **confused**.', 'The patient'], ['nodistress', 'Patient in **no apparent distress**.', 'The patient'], ['distress', 'Patient in **obvious distress**.', 'The patient'], ['anxiousS', 'Patient **anxious**.', 'The patient'], ['coop', 'Patient **cooperative** with care.', 'The patient'], ['consent', 'Patient **consented** to treatment and transport.', 'The patient'], ['unresp', 'Patient **unresponsive**.', 'The patient'], ['combativeS', 'Patient **combative**.', 'The patient'],
      ['ownhx', 'Patient gave **their own history**.', 'Who gave the history'], ['family', '**Family** on scene gave the history.', 'Who gave the history'], ['staff', '**Staff** on scene gave report.', 'Who gave the history'], ['bystanderHx', 'A **bystander** gave the history.', 'Who gave the history'], ['papers', 'History taken from the facility **paperwork**.', 'Who gave the history'], ['medlist', '**Medication list** obtained.', 'Who gave the history'],
      ['secured', 'Patient secured with available **straps** and **2 rails**.', 'Leaving the scene'], ['belong', 'Patient **belongings** taken along.', 'Leaving the scene'], ['famride', 'A **family member rode along**.', 'Leaving the scene'], ['famfollow', '**Family** following to the destination.', 'Leaving the scene'], ['dnr', '**DNR / POLST** on hand and taken along.', 'Leaving the scene'], ['locked', 'Residence **secured** on leaving.', 'Leaving the scene']],
    // on scene with no patient (ours too)
    noPatient: [NOTHING,
      ['cancelDispatch', '**Canceled by dispatch** after arrival.', 'Canceled'], ['cancelPolice', '**Canceled by law enforcement** on scene.', 'Canceled'], ['cancelFire', '**Canceled by the fire department** on scene.', 'Canceled'], ['otherUnit', '**Another unit** was already caring for the patient.', 'Canceled'],
      ['notFound', '**No patient found** at the scene.', 'No patient'], ['searched', 'Area **searched**: no patient located.', 'No patient'], ['noAnswer', '**No answer** at the door.', 'No patient'], ['left', 'Caller or patient **left the scene** before arrival.', 'No patient'], ['denied', 'Person on scene **denied needing EMS**.', 'No patient'],
      ['false', '**False alarm**: accidental activation.', 'Other'], ['standby', '**Standby** only: no patient.', 'Other']],
    ride: [NOTHING,
      ['stable', 'Patient remained **stable** en route.', 'How the patient did'], ['improved', 'Patient **improved** en route.', 'How the patient did'], ['worse', 'Patient **worsened** en route.', 'How the patient did'], ['slept', 'Patient **slept intermittently** en route.', 'How the patient did'], ['talked', 'Patient **conversed normally** en route.', 'How the patient did'], ['noneeds', 'Patient denied additional needs en route.', 'How the patient did'], ['comfortR', 'Patient rode in a **position of comfort**.', 'How the patient did'],
      ['anxious', 'Patient remained **anxious** en route.', 'Behavior'], ['anxious2', 'Patient became more **anxious** en route.', 'Behavior'], ['agitated', 'Patient became more **agitated** en route.', 'Behavior'], ['combative', 'Patient became **combative** en route.', 'Behavior'], ['reassure', 'Patient required verbal **reassurance** en route.', 'Behavior'], ['observe', 'Patient required **close observation** en route.', 'Behavior'],
      ['pain', 'Patient continued to complain of **pain** en route.', 'Symptoms'], ['lesspain', 'Patient reported decreased **pain** en route.', 'Symptoms'], ['nausea', 'Patient complained of **nausea** en route.', 'Symptoms'], ['vomit', 'Patient **vomited** en route.', 'Symptoms'], ['sob', 'Patient remained **short of breath** en route.', 'Symptoms'], ['nochange', '**No change** in the complaint en route.', 'Symptoms'], ['urine', 'Patient had urinary **incontinence** en route.', 'Symptoms'], ['bowel', 'Patient had bowel **incontinence** en route.', 'Symptoms'],
      ['nocomp', '**No complications** occurred during transport.', 'The transport'], ['monitored', 'Patient **monitored** throughout transport.', 'The transport'], ['radio', '**Radio report** given to the receiving facility.', 'The transport'], ['trafficdelay', '**Traffic** caused minor transport delay.', 'The transport'], ['weatherR', 'Transport slowed by **weather**.', 'The transport'], ['route', 'Transport route adjusted due to traffic.', 'The transport'], ['destchange', '**Destination changed** while en route.', 'The transport'], ['divert', '**Diverted** to closer appropriate facility.', 'The transport']],
    drop: [NOTHING,
      ['rn', 'Report given to receiving **RN**.', 'Report and hand-over'], ['md', 'Report given to receiving **physician**.', 'Report and hand-over'], ['staffrep', 'Report given to receiving **staff**.', 'Report and hand-over'], ['assumed', 'Receiving **staff assumed care** on arrival.', 'Report and hand-over'], ['questions', 'Care transferred with all **questions answered**.', 'Report and hand-over'], ['signature', '**Signature obtained** from receiving **staff**.', 'Report and hand-over'], ['paper', '**Paperwork** left with receiving **staff**.', 'Report and hand-over'],
      ['bed', 'Patient transferred to **hospital bed**.', 'How the patient was left'], ['edstretcher', 'Patient transferred to **ED stretcher**.', 'How the patient was left'], ['triage', 'Patient transferred to **triage chair**.', 'How the patient was left'],
      ['noincident', 'Patient transferred **without incident**.', 'How the patient was left'], ['comfort', 'Patient left in **position of comfort**.', 'How the patient was left'], ['rails', 'Patient left with **side rails up**.', 'How the patient was left'], ['calllight', 'Patient left with **call light** within reach.', 'How the patient was left'], ['belong', 'Patient **belongings** left with patient.', 'How the patient was left'], ['famwith', '**Family** at the bedside on leaving.', 'How the patient was left'], ['unchanged', 'Patient **unchanged** at hand-over.', 'How the patient was left'],
      ['nodelay', '**No delay** at receiving facility.', 'Delays'], ['brief', '**Brief delay** at receiving facility.', 'Delays'], ['bedassign', '**Delayed bed assignment** at receiving facility.', 'Delays'], ['staffdelay', 'Delay in transfer due to **staff availability**.', 'Delays'], ['wall', 'Crew **held with the patient** waiting for a bed.', 'Delays'],
      ['returned', 'Crew **returned to service** without delay.', 'Afterwards'], ['cleaned', 'Stretcher and unit **cleaned** before returning to service.', 'Afterwards'], ['restock', 'Unit **restocked** before returning to service.', 'Afterwards']],
  };
  // ESO's Justification for Transfer (a typed box of 255 characters) on a transfer: every reason picked, by its short name, then what
  // was typed, with commas between; whole reasons only, as many as fit
  function quickJustification() {
    const a = ed.quick.ans; if (!qTransfer(a) || !qWent(a)) return '';
    const n = a.necessity || {}, parts = NECESSITY.transfer.filter(([k]) => (n.p || []).includes(k)).map(x => x[2]).concat(n.t ? [n.t] : []);
    let out = ''; for (const x of parts) { const nx = out ? out + ', ' + x : x; if (nx.length > 255) break; out = nx; }
    return out;
  }
  // shorter words for a list's choices on the bubbles (the full name stays in the bubble's title and is what ESO gets)
  const QUICK_SHORT = { BILLINGINTERFACILITYTRANSFERORMEDICALTRANSPORTREASON: { 'Return to Home/Residence': 'Return Home', 'Cardiac Specialty': 'Cardiac', 'Neurological Specialty Care': 'Neuro', 'Surgical Specialty Care (Other, Not Listed)': 'Surgical',
    'Medical Specialty Care (Other, Not Listed)': 'Medical Specialty', 'Psychiatric/Behavioral Care': 'Psych', 'Diagnostic Testing': 'Diagnostic', 'Physical Rehabilitation Care': 'Rehab', 'Palliative/Hospice Care (Home or Facility)': 'Hospice',
    'Pediatric Specialty Care': 'Pediatric', 'Drug and/or Alcohol Rehabilitation Care': 'Drug/Alcohol Rehab', 'Convenience Transfer (Patient Request)': 'Patient Request' } };
  const AI_NUDGE = QPCR_NUDGE + ' Grammar and spelling do not need to be perfect.';
  const kwHtml = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b class="kw">$1</b>');
  const kwPlain = (t) => String(t).replace(/\*\*/g, '');
  const aiOn = (a) => !a.aiOff;
  const QPCR = [
    { n: 'Dispatched → On Scene', times: [['Dispatched', /^dispatchedTime$/], ['On scene', /^onSceneTime$/]], qs: [
      { id: 'type', q: 'What kind of call is this?', opts: [['911', '911 call'], ['eift', 'Emergency transfer'], ['h2h', 'Hospital to hospital'], ['h2n', 'Hospital to nursing home or home'], ['n2h', 'Nursing home or home to hospital'], ['aid', 'Mutual aid'], ['intercept', 'Intercept']],
        set: (v) => ({ intercept: [['RUNTYPEID', /^Emergency Response \(Intercept\)/i], ['RESPONSEMODESCHEDULED', 'No (Unscheduled)']], 911: [['RUNTYPEID', /^(Emergency Response \(Primary Response Area\)|911 Response)/i], ['RESPONSEMODESCHEDULED', 'No (Unscheduled)']], eift: [['RUNTYPEID', /^Emergency Interfacility/i]], h2h: [['RUNTYPEID', 'Hospital-to-Hospital Transfer']], h2n: [['RUNTYPEID', 'Hospital to Non-Hospital Facility Transfer']], n2h: [['RUNTYPEID', 'Non-Hospital Facility to Hospital Transfer']], aid: [['RUNTYPEID', 'Emergency Response (Mutual Aid)'], ['RESPONSEMODESCHEDULED', 'No (Unscheduled)']] })[v]
          .concat([['BILLINGRESPONSEURGENCYID', ['911', 'eift', 'aid', 'intercept'].includes(v) ? 'Immediate' : 'Non-Immediate']]) },
      { id: 'aidWay', q: 'Did you give the mutual aid, or receive it?', opts: [['given', 'Gave it'], ['received', 'Received it']], show: (a) => a.type === 'aid', set: (v) => [['MUTUALAIDID', v === 'given' ? 'Mutual Aid Given' : 'Mutual Aid Received']] },
      { id: 'sched', q: 'Was this transfer scheduled ahead of time?', opts: YN, show: qTransfer, set: (v) => [['RESPONSEMODESCHEDULED', v === 'yes' ? 'Yes (Scheduled)' : 'No (Unscheduled)']] },
      { id: 'emd', q: 'What was it dispatched as?', field: 'EMDCOMPLAINTID', show: (a) => a.type === '911' || a.type === 'aid' || a.type === 'intercept',
        top: ['Abdominal Pain/Problems', 'Altered Mental Status', 'Chest Pain (Non-Traumatic)', 'Falls', 'Diabetic Problem', 'Convulsions/Seizure', 'Stroke/CVA', 'Overdose/Poisoning/Ingestion', 'Cardiac Arrest/Death', 'Medical Alarm'] },
      { id: 'reqBy', q: 'Requested by', field: 'REQUESTEDBYITEMID', top: ['Patient', 'Family', 'Bystander', 'Law Enforcement', 'Physician', 'NH Staff'] },
      { id: 'lights', q: 'Lights and sirens on the way to the scene?', opts: [['yes', 'Yes'], ['no', 'No'], ['up', 'Started without, upgraded'], ['down', 'Started with, downgraded']],
        set: (v) => [['PRIORITYID', { yes: 'Emergent', no: 'Non-Emergent', up: 'Non-Emergent Upgraded to Emergent', down: 'Emergent Downgraded to Non-Emergent' }[v]],
          ['RESPONSEMODELIGHTSANDSIRENSUSE', { yes: 'Lights and Sirens', no: 'No Lights or Sirens', up: 'Initial No Lights or Sirens, Upgraded to Lights and Sirens', down: 'Initial Lights and Sirens, Downgraded to No Lights or Sirens' }[v]],
          ['RESPONSEMODEINTERSECTIONNAVIGATION', 'With Normal Light Patterns'], ['RESPONSEMODESPEED', 'Speed-Normal Traffic'], ['EMDPERFORMEDID', 'No']] },
      { id: 'firstUnit', q: 'First EMS unit on scene?', field: 'ISFIRSTUNITONSCENE' },
      // the scene is a hospital: its designation and the department the patient is in (ESO's own, under the scene)
      { id: 'sceneDesig', q: () => facTitle('scene', 'desig'), fac: ['scene', 'desig'], optional: true, show: () => facShown('scene', 'desig') },
      { id: 'sceneDept', q: () => facTitle('scene', 'dept'), fac: ['scene', 'dept'], optional: true, show: () => facShown('scene', 'dept') },
      // who did what: the crew on the run, each with the roles ESO wants (the quick buttons' own roles)
      { id: 'crew', q: 'Who did what on this call?', crew: true, need: true },
    ] },
    { n: 'On Scene → Transport', times: [['On scene', /^onSceneTime$/], ['Left scene', /^departSceneTime$/]], qs: withPatient([
      // no patient was reached: one tap at the top takes the patient's questions and tabs away; how it ended is then asked from
      // the endings that have no patient
      { id: 'noContact', q: 'Patient contact not made', flag: true, always: true },
      // the time at the patient, asked the way it is remembered: so many minutes after arriving
      { id: 'atPatient', q: 'Minutes from on scene to patient contact', mins: ['onSceneTime', 'atPatientTime'], opts: MINS, says: 'At patient', fills: 'fills in the At Patient time' },
      { id: 'age', q: 'Adult or child?', opts: [['adult', 'Adult'], ['child', 'Child']] },
      // with adult or child: no injury takes the injury findings and scores off the assessment and the vitals
      // no injury is a medical call: not asked then
      { id: 'injured', q: 'Is the patient injured?', opts: YN, set: (v) => [[{ a: /^narrative\.injuries\.injuredId$/i }, v === 'yes' ? 'Yes' : 'No']].concat(v === 'no' ? [['MEDICALTRAUMAID', 'Medical']] : []) },
      { id: 'mechanism', q: 'How were they hurt?', field: 'MECHANISMOFINJURYIDS', show: (a) => a.injured === 'yes' },
      { id: 'medtrauma', q: 'Trauma only, or a medical problem too?', field: 'MEDICALTRAUMAID', show: (a) => a.injured === 'yes' },
      { id: 'withChild', q: 'Who is with the child?', opts: [['parent', 'Parent'], ['guardian', 'Guardian'], ['caregiver', 'Caregiver or school'], ['alone', 'No one']], show: (a) => a.age === 'child' },
      { id: 'impression', q: 'What is the main problem?', field: 'PRIMARYIMPRESSIONID',
        top: ['Chest Pain / Discomfort', 'Shortness of breath', 'Abdominal Pain', 'Altered Mental Status', 'Generalized Weakness', 'Syncope / Fainting', 'Injury', 'Stroke', 'No Complaints or Injury/Illness Noted'] },
      { id: 'complaint', q: 'Chief Complaint', field: 'CHIEFCOMPLAINT', more: ['secondary', 'Add Secondary Complaint'] },
      // ESO wants how long once there is a complaint: the number on the pad, its unit right under it
      { id: 'duration', q: 'How long has it been going on?', field: 'CHIEFCOMPLAINTDURATION', under: 'CHIEFTIMEUNITSOFCOMPLAINTDURATION', top: ['Minutes', 'Hours', 'Days'] },
      // the onset and the last known well, in one box (the owner, 2026-12-09): both start as the time worked out from "how long",
      // the last known well the same as the onset; either can be punched in on the pad when it is known, or when they differ
      { id: 'onsetLkw', q: 'Onset and last known well', times2: true },
      { id: 'complaint2', q: 'Secondary complaint', field: 'SECONDARYCOMPLAINT', show: (a) => a.secondary === 'yes' },
      // where it is and the body system: filled from the main problem when that tells it, and only asked otherwise
      { id: 'location', q: 'Where on the body?', field: 'CHIEFCOMPLAINTANATOMICLOCATIONID' },
      { id: 'system', q: 'Which body system?', field: 'CHIEFCOMPLAINTORGANSYSTEMID' },
      { id: 'acuity1', q: 'How sick is the patient when you get to them?', field: 'INITIALPATIENTACUITYID' },
      // The alerts (the owner's design, from the chart he built elsewhere): one question, and each alert opens only what it needs.
      // A stroke is picked by region, because the regions' protocols use different scales (3 and 6: FAST, then LAMS when FAST is
      // positive; 4: FAST-ED). "None of these" says no alert was called, nothing more (no scale is written as negative).
      { id: 'alerts', q: 'Any of these?', many: true, opts: ALERTS, pick: alertPick, optShow: (val, a) => val !== 'trauma' || a.injured === 'yes',
        set: (v) => (v.includes('arrest') ? [['ISCARDIACARRESTTIMEESTIMATED', true]] : [['CARDIACARRESTPERTINENTNEGATIVEID', 'Not Indicated']]) },
      { id: 'fastTime', q: 'When was the stroke exam done?', when: 'Stroke Alert', whenField: 'FASTTIMEPERFORMEDDATETIME', show: hasAlert('stroke36') },
      { id: 'fastFace', q: 'FAST: facial droop', field: 'FASTFACIALDROOP', show: hasAlert('stroke36') },
      { id: 'fastArm', q: 'FAST: arm weakness', field: 'FASTARMWEAKNESS', show: hasAlert('stroke36') },
      { id: 'fastSpeech', q: 'FAST: speech', field: 'FASTSPEECH', show: hasAlert('stroke36') },
      // FAST positive: the LAMS, as the protocol says
      { id: 'lamsFace', q: 'LAMS: facial droop', field: 'LAMSFACIALDROOPID', show: (a) => hasAlert('stroke36')(a) && fastPositive() },
      { id: 'lamsArmL', q: 'LAMS: arm strength, left', field: 'LAMSARMSTRENGTHLEFTID', show: (a) => hasAlert('stroke36')(a) && fastPositive() },
      { id: 'lamsArmR', q: 'LAMS: arm strength, right', field: 'LAMSARMSTRENGTHRIGHTID', show: (a) => hasAlert('stroke36')(a) && fastPositive() },
      { id: 'lamsGripL', q: 'LAMS: grip, left', field: 'LAMSGRIPSTRENGTHLEFTID', show: (a) => hasAlert('stroke36')(a) && fastPositive() },
      { id: 'lamsGripR', q: 'LAMS: grip, right', field: 'LAMSGRIPSTRENGTHRIGHTID', show: (a) => hasAlert('stroke36')(a) && fastPositive() },
      { id: 'fastResolved', q: 'Did the stroke symptoms resolve?', field: 'FASTSTROKESYMPTOMSRESOLVED', show: hasAlert('stroke36') },
      { id: 'fastedTime', q: 'When was the stroke exam done?', when: 'Stroke Alert', whenField: 'FASTEDTIMEPERFORMEDDATETIME', show: hasAlert('stroke4') },
      { id: 'fastedFace', q: 'FAST-ED: facial droop', field: 'FASTEDFACIALDROOPID', show: hasAlert('stroke4') },
      { id: 'fastedArm', q: 'FAST-ED: arm weakness', field: 'FASTEDARMWEAKNESSID', show: hasAlert('stroke4') },
      { id: 'fastedSpeech', q: 'FAST-ED: speech content', field: 'FASTEDSPEECHOUTPUTID', show: hasAlert('stroke4') },
      { id: 'fastedComp', q: 'FAST-ED: speech comprehension', field: 'FASTEDSPEECHCOMPREHENSIONID', show: hasAlert('stroke4') },
      { id: 'fastedEyes', q: 'FAST-ED: eye deviation', field: 'FASTEDEYEDEVIATIONID', show: hasAlert('stroke4') },
      { id: 'fastedDenyWeak', q: 'FAST-ED: denies the weakness', field: 'FASTEDDENIALWEAKID', show: hasAlert('stroke4') },
      { id: 'fastedDenyArm', q: 'FAST-ED: does not know the arm as theirs', field: 'FASTEDDENIALWHOSEARMID', show: hasAlert('stroke4') },
      { id: 'fastedResolved', q: 'Did the stroke symptoms resolve?', field: 'FASTEDSTROKESYMPTOMSRESOLVEDID', show: hasAlert('stroke4') },
      { id: 'stemiAt', q: 'When was the STEMI alert called?', when: 'STEMI Alert', show: hasAlert('stemi') },
      // an arrest is why the crew was called, so it is before they were there: its day (today unless yesterday is tapped) and its
      // time on the pad, not minutes into the call
      { id: 'arrestTime', q: 'When did the arrest happen?', clock: true, clockField: 'CARDIACARRESTTIME', show: hasAlert('arrest') },
      { id: 'injPrimary', q: 'Trauma: what kind of injury?', field: 'INJURYPRIMARYID', show: hasAlert('trauma'),
        top: ['Falls', 'Motorized Vehicle Accident', 'Assault', 'Struck by Object', 'Sharp Objects', 'Burns', 'Pedestrian - Vehicle Accident', 'Non-Motorized Vehicle Accident', 'Firearms', 'Animal/Plant Contact', 'Physical Exertion', 'General'] },
      { id: 'injDetails', q: 'Trauma: how it happened', field: 'INJURYDETAILSID', show: hasAlert('trauma'),
        top: ['Fall on same level', 'Slip, trip, stumble - Same level', 'Fall from bed', 'Fall from chair', 'Fall on stairs and steps', 'Fall, Unspecified', 'Auto traffic accident injures occupant', 'Vehicle accident', 'Assault with bodily force', 'Cut/Laceration', 'Struck by other objects', 'Sports Injury'] },
      { id: 'injPlace', q: 'Trauma: where it happened', field: 'INJURYPLACEID', show: hasAlert('trauma'),
        top: ['Home', 'Street or Highway', 'Nursing home', 'Assisted living center', 'Place of business', 'School', 'Farm', 'Place of recreation/sport', 'Public building', 'Industrial place', 'Hospital', 'Other specified place'] },
      { id: 'injDate', q: 'Trauma: the day it happened', dob: true, days: true, dateField: 'INJURYDATE', show: hasAlert('trauma') },
      // what was found and done on scene, in the flow so none of it is forgotten: ESO wants each of these but a treatment
      E('s:sign', SIGNS_ROOT, true), E('s:vital', 'vitals.vitalSigns', true), E('s:assess', 'assessments.assessmentsV2', true),
      E('s:history', 'patient.patientMedicalHistories', true),
      { id: 'histFrom', q: 'History obtained from', field: 'PATIENTMEDICALHISTORYFROM' },
      E('s:allergy', 'patient.patientAllergies', true), E('s:meds', 'patient.patientMedications', true),
      E('s:treat', 'flowchartTreatments.treatments', false), E('s:protocol', PROTOCOLS_ROOT, true),
      { id: 'factors', q: 'Any barriers to care, or signs of alcohol or drugs?', opts: YN, set: (v) => v === 'no' ? [['BARRIERSTOCAREIDS', 'None Noted'], ['ALCOHOLDRUGUSAGEIDS', 'None Reported']] : [] },
      { id: 'barriers', q: 'Barriers to care', field: 'BARRIERSTOCAREIDS', show: (a) => a.factors === 'yes' },
      { id: 'alcohol', q: 'Alcohol or drugs', field: 'ALCOHOLDRUGUSAGEIDS', show: (a) => a.factors === 'yes' },
      { id: 'pregnant', q: 'Pregnant?', field: 'ISPREGNANCYID', top: ['No', 'Yes, Weeks Unknown', 'Possible, Unconfirmed'], max: 3 },
      // how it ended is asked here, where the medic knows it (the form is filled as the call goes, a tab at a time), not at dispatch
      // The ending says the level too, as the quick buttons on ESO's own page do (the owner's design): transported ALS or BLS is
      // the level of service and the level of the care given, so neither is asked. A refusal or a cancel writes no level.
      // Both say YOUR TRUCK, in capitals (the owner, 2026-12-14): they were being pressed on intercepts, where the other truck
      // transports ("THIS CREW" would not do: the member who rode the other truck is this crew too). An intercept ridden in on
      // the other truck is its own ending. "Other" writes nothing itself: ESO's disposition fields are asked under it, each as
      // bubbles, so any ending can be finished here; it starts from what the ending before it had set.
      { id: 'end', q: 'How did the call end?', always: true, strict: DISPO_REFS.slice(0, 4), other: 'other', opts: [['als', 'Transported ALS YOUR TRUCK'], ['bls', 'Transported BLS YOUR TRUCK'], ['intercept', 'Intercept, rode OTHER TRUCK'], ['refused', 'Patient refused'], ['cancelWay', 'Canceled on the way'], ['cancelScene', 'Canceled on scene'], ['other', 'Other'], ['noFound', 'No patient found'], ['noContact', 'No patient contact']],
        optShow: (val, a) => a.noContact ? NO_PATIENT.includes(val) : !['noFound', 'noContact'].includes(val) || a.end === val,
        set: (v) => v === 'als' ? DISP.transported.concat([['LEVELOFSERVICEID', 'Advanced Life Support'], ['PROVIDEDCARELEVELID', 'ALS - Paramedic']]) : v === 'bls' ? DISP.transported.concat([['LEVELOFSERVICEID', 'Basic Life Support'], ['PROVIDEDCARELEVELID', 'BLS - All Levels']]) : v === 'intercept' ? DISP.intercept.concat([['LEVELOFSERVICEID', 'Advanced Life Support'], ['PROVIDEDCARELEVELID', 'ALS - Paramedic']]) : v === 'other' ? [] : DISP[v] },
      { id: 'dUnit', q: 'Unit Disposition', field: 'UNITDISPOSITIONITEMID', always: true, show: qOther },
      { id: 'dEval', q: 'Patient Evaluation and/or Care Disposition', field: 'PATIENTEVALUATIONCAREDISPOSITIONITEMID', always: true, show: (a) => qOther(a) && otherPatient() },
      { id: 'dCrew', q: 'Crew Disposition', field: 'CREWDISPOSITIONITEMID', always: true, show: qOther },
      { id: 'dTransport', q: 'Transport Disposition', field: 'TRANSPORTDISPOSITIONITEMID', always: true, show: (a) => qOther(a) && otherPatient() },
      { id: 'dLevel', q: 'Level Of Service', field: 'LEVELOFSERVICEID', always: true, show: (a) => qOther(a) && otherPatient() },
      { id: 'dCare', q: 'Local Protocol Provided Care Level', field: 'PROVIDEDCARELEVELID', always: true, show: (a) => qOther(a) && otherPatient() },
      // moving the patient to the stretcher and into the ambulance: asked once the call ended in a transport
      { id: 'toStretcher', q: 'How did they get to the stretcher?', field: 'HOWPATIENTWASMOVEDTOSTRETCHERIDS', show: qWent },
      { id: 'toAmbulance', q: 'How did they get to the ambulance?', field: 'PATIENTMOVEDFROMSCENETOAMBULANCEMETHODIDS', show: qWent },
      { id: 'refused', q: (a) => a.age === 'child' ? 'What did the parent or guardian refuse?' : 'What did they refuse?', field: 'REFUSALRELEASEITEMIDS', show: (a) => a.end === 'refused' },
      { id: 'pcs', q: 'Do you have a signed PCS?', opts: YN, show: (a) => qTransfer(a) && qWent(a), set: (v) => [[{ a: /physiciansCertificationStatement$/i }, v === 'yes']] },
    ]) },
    // The patient: who they are and their measures (the owner's design, 2026-12-03). The name and the date of birth are the call's
    // own (not template fields) and stay out of the facts kept for the narrative; a weight and a height are always written as estimates.
    { n: 'Patient', show: qPatient, qs: [
      { id: 'pFirst', q: 'First name', line: true, own: 'firstName', priv: true, uto: 'PATIENTFIRSTNAMEPERTINENTNEGATIVEID' },
      { id: 'pLast', q: 'Last name', line: true, own: 'lastName', priv: true, uto: 'PATIENTLASTNAMEPERTINENTNEGATIVEID' },
      { id: 'dob', q: 'Date of birth', dob: true, own: 'dob', priv: true },
      { id: 'sex', q: 'Sex', field: 'PATIENTSEXID', top: ['Male', 'Female'], uto: 'PATIENTSEXPERTINENTNEGATIVEID' },
      { id: 'gender', q: 'Gender', field: 'PATIENTGENDERID', top: ['Male', 'Female'], max: 2 },
      { id: 'weight', q: 'Weight', weight: true, uto: 'PATIENTWEIGHTPERTINENTNEGATIVEID' },
      { id: 'height', q: 'Height', height: true },
      { id: 'race', q: 'Race', field: 'PATIENTRACEIDS', uto: 'PATIENTRACEPERTINENTNEGATIVEID' },
      { id: 'ethnicity', q: 'Ethnicity', field: 'PATIENTETHNICITYID' },
      // ESO keeps these with the patient's contact details (patient.contact.advanceDirectivesMultiIds, seen 2026-12-04) and wants them
      // for every patient
      { id: 'advDir', q: 'Advance directives', field: 'PATIENTADVANCEDIRECTIVESMULTIIDS', top: ['None'], max: 1 },
      // where the patient lives: the street (or that it could not be had), the apartment where there is one, and the zip. The
      // city, the state and the county are ESO's own for that zip (`quickPlaces`); only a zip that lies in more than one county
      // asks which, one tap
      { id: 'addr', q: 'Address', line: true, own: 'address1', priv: true, uto: 'PATIENTADDRESSPERTINENTNEGATIVEID' },
      { id: 'apt', q: 'Apt / Suite / Room', line: true, own: 'address2', priv: true, optional: true },
      { id: 'zip', q: 'Zip code', zip: true, priv: true },
    ] },
    { n: 'Transport → Destination', show: qTransport, times: [['Left scene', /^departSceneTime$/], ['At destination', /^atDestinationTime$/]], qs: [
      { id: 'lights2', q: 'Lights and sirens to the destination?', opts: YN,
        set: (v) => [['TRANSPORTMODEID', v === 'yes' ? 'Emergent (Immediate Response)' : 'Non-Emergent'], ['TRANSPORTMODELIGHTSANDSIRENSUSE', v === 'yes' ? 'Lights and Sirens' : 'No Lights or Sirens'], ['TRANSPORTMETHODID', 'Ground-Ambulance']] },
      { id: 'dueTo', q: 'Why this destination?', field: { a: /^incident\.disposition\.transportDueToItemIDs$/i } },
      // the destination is a hospital: its designation and the department the patient goes to (ESO's own, under the destination)
      { id: 'destDesig', q: () => facTitle('destination', 'desig'), fac: ['destination', 'desig'], optional: true, show: () => facShown('destination', 'desig') },
      { id: 'destDept', q: () => facTitle('destination', 'dept'), fac: ['destination', 'dept'], optional: true, show: () => facShown('destination', 'dept') },
      { id: 'position', q: 'How did the patient ride?', field: 'PATIENTPOSITIONDURINGTRANSPORTIDS' },
      // on the way: another set of vitals is expected; an assessment or a treatment only if there was one
      E('t:vital', 'vitals.vitalSigns', true), E('t:assess', 'assessments.assessmentsV2', false), E('t:treat', 'flowchartTreatments.treatments', false),
    ] },
    { n: 'Destination → Ten Eight', show: qTransport, times: [['At destination', /^atDestinationTime$/], ['Ten eight', /^(inService|backInService|available|unitAvailable|callClosed|cleared)\w*Time$/i]], qs: [
      { id: 'xfer', q: 'Minutes from arriving to handing the patient over', mins: ['atDestinationTime', 'transferPatientTime'], opts: MINS, says: 'Transfer of patient', fills: 'fills in the Transfer of Patient time' },
      { id: 'fromAmbulance', q: 'How did they get out of the ambulance?', field: 'PATIENTMOVEDFROMAMBULANCETODESTINATIONMETHODIDS' },
      { id: 'handoff', q: 'Who took over care?', many: true, opts: [['rn', 'Nurse'], ['md', 'Doctor'], ['staff', 'Facility staff'], ['family', 'Family'], ['crew', 'Another crew']] },
      E('d:vital', 'vitals.vitalSigns', true), E('d:assess', 'assessments.assessmentsV2', false), E('d:treat', 'flowchartTreatments.treatments', false),
    ] },
    { n: 'Review & Send', review: true, qs: [
      // on the review, so it is asked whatever tabs the call had (a refusal has no destination)
      { id: 'acuity2', q: 'How sick is the patient at the end?', field: 'FINALPATIENTACUITYID', show: qPatient },
      // under the final acuity, because the two acuities may already tell it (`quickCondition`)
      { id: 'condition', q: 'How is the patient now, next to when you got to them?', field: 'PATIENTCONDITIONATDESTINATIONID', show: qTransport },
      { id: 'work', q: 'Was this work related?', field: 'BILLINGISINJURYWORKRELATEDID', show: qPatient },
      // why an ambulance: one list for a 911 call, another for a transfer; opened to pick from, closed again to keep the page short
      { id: 'necessity', q: 'Ambulance necessity', pl: (a) => qTransfer(a) ? NECESSITY.transfer : NECESSITY.e911, box: 'Another reason, in your words', show: qWent },
      { id: 'ifReason', q: 'Reason for the transfer', field: 'BILLINGINTERFACILITYTRANSFERORMEDICALTRANSPORTREASON', max: 10, show: (a) => qTransfer(a) && qWent(a),
        top: ['Return to Home/Residence', 'Extended Care', 'Cardiac Specialty', 'Neurological Specialty Care', 'Surgical Specialty Care (Other, Not Listed)', 'Medical Specialty Care (Other, Not Listed)', 'Psychiatric/Behavioral Care', 'Diagnostic Testing', 'Physical Rehabilitation Care', 'Dialysis'] },
      { id: 'delays', q: 'Any delays on this call?', opts: YN, set: (v) => v === 'no' ? DELAYS.map(([, re]) => [{ a: re }, NODELAY]) : [] },
      ...DELAYS.map(([name, re], i) => ({ id: 'delay' + i, q: `${name} delays`, field: { a: re }, show: (a) => a.delays === 'yes' })),
      // For the AI narrative (the writer itself comes later): what happened in each part of the call. Wanted for every part the call
      // had, unless the medic says the AI writer is not being used.
    ] },
  ];
  const ADD_LABEL = { vital: 'Vital', treatment: 'Treatment / Med', assessment: 'Assessment', history: 'History', allergy: 'Allergy', medication: 'Home med', sign: 'Signs / Symptoms', protocol: 'Protocol' };
  const ADD_ONE = { vital: ['a vital', 'another vital'], assessment: ['an assessment', 'another assessment'], treatment: ['a treatment', 'another treatment'] };
  // the button of an entry card, in the owner's words: the first of a kind ESO wants is just added; one that is optional is added
  // "to this time period"; once there is one, "another"
  const quickAddLabel = (kind, has, need) => { const w = ADD_ONE[kind] || ['one', 'another']; return has ? (kind === 'vital' ? `Add ${w[1]} during this period` : `Add ${w[1]} to this period`) : need ? `Add ${w[0]}` : `Add ${w[0]} to this time period`; };
  const COPYABLE = ['vital', 'treatment']; // adding one offers to copy one already entered
  // what the answers take off the page: a child's things for an adult, injury findings and scores with no injury
  const TRAUMA_FIND = /^(Abrasion|Avulsion|Burn_|Foreign_Body|Laceration|Puncture_Stab_Wound|Gunshot_Wound|Crush_Injury|Contusion|Pelvic_Fracture|Pelvic_Instability|Fracture_|Flail_Segment|Genital_Injury|Amputation_Acute|Dislocation|Deformity|Bleeding_(Controlled|Uncontrolled))/;
  function quickHides(what, id) {
    if (!ed || !ed.quick) return false;
    const a = ed.quick.ans;
    if (what === 'cat') return a.age === 'adult' && /neonat/i.test(id);
    if (what === 'finding') return a.injured === 'no' && TRAUMA_FIND.test(id);
    if (what === 'vital') return (/^pediatricTraumaScore\./.test(id) && (a.age === 'adult' || a.injured === 'no')) || (/^flaccPainScale\./.test(id) && a.age === 'adult');
    return false;
  }
  const LISTED = ['history', 'allergy', 'medication', 'sign', 'protocol']; // picked as bubbles, all that apply, each pick an entry
  const TIMED = ['vital', 'treatment', 'assessment'];
  // ---- the times of a stretch, and the time an entry in it gets
  const hmMin = (hm) => { const m = /^(\d{1,2}):(\d{2})/.exec(hm || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const minHm = (n) => { n = ((Math.round(n) % 1440) + 1440) % 1440; return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; };
  function phaseWindow(pi) {
    const ph = QPCR[pi]; if (!ph || !ph.times) return null;
    const run = currentRun(); const times = (run && run.times) || {}, dates = (run && run.dates) || {};
    return ph.times.map(([label, re]) => { const k = Object.keys(times).find(x => re.test(x) && times[x]); return { label, hm: k ? times[k] : '', date: k ? (dates[k.replace(/Time$/, 'Date')] || null) : null }; });
  }
  // a clock time in a stretch as a moment: on the stretch's own day (the day after its start, when it crossed midnight)
  function stampFor(hm, pi) {
    const m = hmMin(hm); if (m === null) return null;
    const w = phaseWindow(pi) || [];
    const day = (x) => { const d = x && /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(x.date || ''); return d ? new Date(Number(d[3]), Number(d[1]) - 1, Number(d[2])) : null; };
    const base = day(w[0]) || day(w[1]) || new Date();
    const out = new Date(base.getFullYear(), base.getMonth(), base.getDate(), Math.floor(m / 60), m % 60, 0, 0);
    const s = w[0] && hmMin(w[0].hm); if (day(w[0]) && s !== null && m < s) out.setDate(out.getDate() + 1);
    return out.getTime();
  }
  // while the stretch is still open (its end is not on the chart) an entry is now; once it has ended and that is past, the medic says when
  function quickDefaultAt(pi) {
    const w = phaseWindow(pi); if (!w || !w[1].hm) return Date.now();
    const end = stampFor(w[1].hm, pi);
    return end !== null && Date.now() <= end ? Date.now() : null;
  }
  // ---- when something was done (the owner's design, 2026-12-04): asked by the part of the call it was in. A part is offered once
  // its start is on the run: on scene from the time at the patient (the time on scene where that is not known), during transport
  // from leaving the scene, at the destination from arriving there. The choices are minutes after that start, fitted to the part
  // where its end is known too (`minScale`), so none is at or before the start, or after the part ended. A clock time typed is put
  // in the part it falls in. Once there is a time only its part stays on the page.
  // the alerts' entries follow their questions' times: when one is answered, and again when the call's times come in
  function quickWhenSync() { const rows = whenRows(true); for (const { ph, q } of quickAll()) if (q.when && quickShown(ph, q)) alertAt(q.when, whenMs(ed.quick.ans[q.id], rows));
    for (const it of ed.items) if (it.when && !it.at) { const ms = whenMs(it.when, rows); if (ms !== null && ms > 0) { it.at = ms; delete it.when; } } } // an entry said as "5 minutes into the transport" gets its time
  function minScale(top, n) {
    if (top === null || top === undefined) return [1, 2, 3, 5, 10, 15, 20, 30, 45].slice(0, n);
    if (top < 1) return [];
    if (top <= n) return Array.from({ length: top }, (_, i) => i + 1);
    const out = []; for (let i = 0; i < n; i++) { const v = Math.round(1 + (top - 1) * Math.pow(i / (n - 1), 1.4)); if (!out.includes(v)) out.push(v); }
    return out;
  }
  const TEN_EIGHT = /^(inService|backInService|available|unitAvailable|callClosed|cleared)\w*Time$/i;
  function whenRows(all) {
    if (!ed || !ed.quick) return [];
    const T = (currentRun() || {}).times || {}, a = ed.quick.ans;
    const pi = (id) => QPCR.findIndex(ph => ph.qs.some(q => q.id === id));
    const hmOf = (k) => (T[k] && hmMin(T[k]) !== null ? T[k] : null);
    const tenKey = Object.keys(T).find(x => TEN_EIGHT.test(x) && hmOf(x)), ten = tenKey ? T[tenKey] : null;
    const atQ = QPCR.flatMap(ph => ph.qs).find(q => q.id === 'atPatient'), at = atQ ? quickMinsAt(atQ) : null, atHm = (at && at.hm) || hmOf('atPatientTime');
    const go = qTransport(a);
    const parts = [{ k: 'scene', pi: pi('atPatient'), label: 'On scene?', hm: atHm || hmOf('onSceneTime'), from: atHm || a.atPatient !== undefined ? 'patient contact' : 'arriving on scene', end: go ? hmOf('departSceneTime') : ten, endLabel: go ? 'left scene' : 'ten eight' }]
      .concat(go ? [{ k: 'ride', pi: pi('lights2'), label: 'During transport?', hm: hmOf('departSceneTime'), from: 'leaving the scene', end: hmOf('atDestinationTime'), endLabel: 'at destination' },
        { k: 'dest', pi: pi('xfer'), label: 'At destination?', hm: hmOf('atDestinationTime'), from: 'arriving', end: ten, endLabel: 'ten eight' }] : []);
    // `all`: the parts whose start is not on the run yet too (their minutes are kept and become a time when it is)
    return parts.filter(p => all || p.hm).map(p => ({ ...p, ms: p.hm ? stampFor(p.hm, p.pi) : null, L: p.hm && p.end ? (hmMin(p.end) - hmMin(p.hm) + 1440) % 1440 : null }));
  }
  // the part a moment falls in (the later one, on the minute two parts share)
  const whenRowOf = (rows, ms) => { let hit = null; if (ms !== null && ms !== undefined) for (const r of rows) if (r.ms !== null && ms >= r.ms && (r.L === null || ms <= r.ms + r.L * 60000)) hit = r; return hit; };
  // a clock time as a moment of this call: on the day that puts it nearest the start of the call's first part
  function whenStamp(hm, rows) {
    const m = hmMin(hm); if (m === null) return null;
    rows = rows.filter(r => r.ms !== null);
    if (!rows.length) return stampFor(hm, QPCR.findIndex(ph => ph.qs.some(q => q.id === 'atPatient')));
    const d = new Date(rows[0].ms), base = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(m / 60), m % 60, 0, 0).getTime();
    return [base, base - 86400000, base + 86400000].sort((x, y) => Math.abs(x - rows[0].ms) - Math.abs(y - rows[0].ms))[0];
  }
  // the answer of a "when" question: so many minutes into a part of the call ({ k, m }), or a clock time ({ at }); the moment it
  // makes, once that part's start is on the run
  const whenMs = (v, rows) => { if (v === null || v === undefined) return null; if (typeof v === 'number') return v; if (v.at) return v.at; const r = rows.find(x => x.k === v.k); return r && r.ms !== null ? r.ms + Number(v.m) * 60000 : null; };
  const stampMs = (v) => { const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})/.exec(String(v || '')); return m ? new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]), Number(m[4]), Number(m[5]), 0, 0).getTime() : null; };
  // `how`: the attribute that says what the time is of (a field, an entry, an alert). `o.hidden`: the field's value box.
  // `o.time: false`: no clock box (an entry has its own). `o.bare`: drawn with no part known yet, as the clock box alone.
  // `o.keepRows`: every part of the call stays offered once there is a time (an entry: on scene, during transport and at the
  // destination are always all there to move it to, whatever is on the run so far; the owner, 2026-12-10).
  function quickWhen(ms, how, o) {
    o = o || {}; const rows = whenRows(!!o.all); if (!rows.length && !o.bare) return null;
    const rel = o.v && o.v.k ? o.v : null, has = (ms !== null && ms !== undefined) || !!rel; let hit = rel ? rows.find(r => r.k === rel.k) || null : has ? whenRowOf(rows, ms) : null;
    if (hit && !rel && hit.L === null && o.pi !== undefined && o.pi !== hit.pi) hit = null; // a part with no end yet does not claim an entry of another tab
    const box = 'font:inherit;font-size:16px;font-weight:700;padding:9px 8px;border:1px solid #cbd5e1;border-radius:24px;text-align:center';
    const line = (r) => {
      const cur = hit !== r ? null : rel ? Number(rel.m) : Math.round((ms - r.ms) / 60000), opts = minScale(r.L === null ? null : r.L - 1, 8), other = cur !== null && cur > 0 && !opts.includes(cur);
      return `<div class="wrow" data-wrow="${r.k}"><div class="wl">${esc(r.label)} <span class="muted wnote">minutes after ${esc(r.from)}${r.hm ? ' ' + esc(r.hm) : ''}${r.end ? ` (${esc(r.endLabel)} ${esc(r.end)})` : ''}</span></div><div class="wopts">${opts.map(n => `<button type="button" class="bub ${cur === n ? 'on' : ''}" data-wmin="${n}">${n}</button>`).join('')}<input type="text" data-wother inputmode="numeric" maxlength="3" placeholder="other" title="Another number of minutes" value="${other ? cur : ''}" style="width:72px;${box}"></div></div>`;
    };
    const known = ms !== null && ms !== undefined;
    // still going (the last part known has no end yet): now is one tap
    const open = !has && (!rows.length || rows.every(r => r.L === null));
    const timeLine = o.time === false ? '' : `<div class="wrow"><span style="font-weight:700">${rows.length && !(has && !hit) ? 'or the time' : 'Time'}</span><div class="wopts"><input type="text" data-wtime data-hm inputmode="numeric" maxlength="5" placeholder="HH:MM" title="24-hour time: 13:23" value="${known ? esc(hhmm(ms)) : ''}" style="width:92px;${box}">${open ? `<button type="button" class="bub" data-wnow>Now ${esc(hhmm(Date.now()))}</button>` : ''}${has ? '<button type="button" class="tb sec" data-wclear title="Take the time out and pick again">Change</button>' : ''}${has && !known ? '<span class="muted wnote">The time is filled in once the call\'s times are on the run.</span>' : ''}</div></div>`;
    return `<div class="when" ${how}>${o.hidden !== undefined ? `<input type="hidden" data-in value="${esc(o.hidden)}">` : ''}${(has && !o.keepRows ? (hit ? [hit] : []) : rows).map(line).join('')}${timeLine}</div>`;
  }
  // an alert's entry on the Flowchart goes at the time its question was given: the stroke exam's, or when the STEMI alert was called
  function alertAt(name, ms) { if (!name || ms === null || ms === undefined) return; const rows = whenRows(); for (const it of ed.items) if (it.alert === name) { it.at = ms; const r = whenRowOf(rows, ms); if (r && r.L !== null) it.ph = r.pi; } }
  // a clock time as typed, made 24-hour HH:MM: "1323", "13:23", "923"; null when it is not a time
  const hm24 = (v) => { const d = String(v || '').replace(/\D/g, ''); if (d.length < 3 || d.length > 4) return null; const h = Number(d.slice(0, -2)), m = Number(d.slice(-2)); return h < 24 && m < 60 ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` : null; };
  const hhmm = (t) => { if (!t) return ''; const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const quickField = (spec) => (catalog.fields || []).find(f => !f.i && (typeof spec === 'string' ? f.r === spec : (!spec.a || spec.a.test(f.a)) && (!spec.r || f.r === spec.r))) || null;
  const qText = (q) => q.entry ? (ITEM_NAMES[catalog.items[q.entry]] || catalog.items[q.entry]) : typeof q.q === 'function' ? q.q(ed.quick.ans) : q.q;
  const quickPhaseOf = (q) => QPCR.findIndex(ph => ph.qs.includes(q));
  // the entries an entry question holds: a vital, assessment or treatment belongs to the stretch it was entered in; a history, an allergy... to the call
  // is an entry still wanted here: ESO asks for one assessment on the run, wherever it was done, and for two sets of vitals; so an
  // assessment in either stretch frees the other, and a stretch with no vitals is only wanted while no stretch has two
  function quickEntryNeeded(q) {
    if (!q.need) return false;
    const kind = catalog.items[q.entry]; const has = (it) => it.root === q.entry && !quickEmpty(it);
    if (kind === 'assessment') return !ed.items.some(has);
    if (kind === 'vital') return ed.items.filter(has).length < 2; // two sets on the run, wherever they were taken
    return true;
  }
  const quickEntries = (q) => { const listed = LISTED.includes(catalog.items[q.entry]), pi = quickPhaseOf(q); return ed.items.map((it, i) => ({ it, i })).filter(x => x.it.root === q.entry && (listed || x.it.ph === pi)); };
  // the value ESO holds for a choice named the way ESO names it; null when this ESO has no such choice
  function quickValue(f, name) {
    if (f.t === 'boolean') return name === true || name === false ? name : null;
    if (!f.l) return name == null ? null : name;
    const one = (nm) => { const e = listOf(f.l).find(x => nm instanceof RegExp ? nm.test(x.n) : String(x.n).trim().toLowerCase() === String(nm).toLowerCase()); return e ? e.id : null; };
    if (f.t === 'multiselect') { const ids = (Array.isArray(name) ? name : [name]).map(one).filter(x => x !== null); return ids.length ? ids : null; }
    return one(name);
  }
  const quickShown = (ph, q) => (!ph.show || ph.show(ed.quick.ans)) && (!q || !q.show || q.show(ed.quick.ans));
  const quickAll = () => QPCR.flatMap((ph, pi) => ph.qs.map(q => ({ ph, pi, q })));
  // what is already known and so not asked: undefined when it has to be asked after all
  const quickAuto = (q) => { if (!q.auto) return undefined; try { return q.auto(ed.quick.ans, currentRun()); } catch (e) { return undefined; } };
  // an answer: what the last answer to this question set is taken back, the fields that follow from the new one are set
  function quickAnswer(q, v, fromRun) {
    const qk = ed.quick;
    // a call marked canceled loses the patient's questions; a slip of the finger must not lose the answers: they are kept aside
    // and come back if the ending is changed to one with a patient
    const before = q.id === 'end' || q.id === 'noContact' ? { ans: { ...qk.ans }, fields: { ...ed.fields }, own: Object.values(qk.set).flat() } : null;
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) delete qk.ans[q.id]; else { qk.ans[q.id] = v; if (q.uto) delete qk.ans['uto:' + q.id]; } // a value takes the Unable to obtain back out
    // no patient contact: an ending with a patient no longer stands; back again, an ending without one does not either
    if (q.id === 'noContact' && (qk.ans.noContact ? !NO_PATIENT.includes(qk.ans.end) : ['noFound', 'noContact'].includes(qk.ans.end))) delete qk.ans.end;
    quickSettle();
    // "Other" tapped: the dispositions the ending before it had set stay, to be changed one by one (read from the run, they are the run's)
    if (q.id === 'end' && v === 'other' && !fromRun && before && before.ans.end !== 'other') { for (const ref of DISPO_REFS) { const f = quickField(ref); if (f && before.fields[f.a] && !ed.fields[f.a]) ed.fields[f.a] = before.fields[f.a]; } quickSettle(); }
    if (before) {
      if (!qPatient(qk.ans) && qPatient(before.ans)) qk.aside = before;
      else if (qPatient(qk.ans) && qk.aside) {
        for (const [k, x] of Object.entries(qk.aside.ans)) if (k !== 'end' && k !== 'noContact' && !(k in qk.ans)) qk.ans[k] = x;
        for (const [a, f] of Object.entries(qk.aside.fields)) if (!(a in ed.fields) && !(qk.aside.own || []).includes(a)) ed.fields[a] = f; // what an answer filled comes back with its answer, not on its own
        qk.aside = null; quickSettle();
      }
    }
  }
  // what the answers fill, worked out afresh from all of them in the order they are asked: one answer can depend on another
  // (the last known well follows the onset), and where two fill the same field the later question's is kept
  // each protocol used carries the patient's age category: adult or pediatric, from the one answer (there is no "general" patient)
  // Adult → ESO's "Adult Only", Child → "Pediatric Only" (never "General": the owner's ruling)
  function quickProtocolAge() {
    const m = memberFields(PROTOCOLS_ROOT).find(x => x.rel === 'ageCategoryId'); if (!m || !m.l) return null;
    const age = ed.quick.ans.age, want = age === 'adult' ? /adult/i : age === 'child' ? /pedi/i : null, e = want ? listOf(m.l).find(x => want.test(x.n)) : null;
    return e ? { m, e } : { m, e: null };
  }
  function quickProtocolAges() {
    const x = quickProtocolAge(); if (!x) return;
    for (const it of ed.items) if (it.root === PROTOCOLS_ROOT && !it.sent) { if (x.e) it.fields.ageCategoryId = { r: x.m.r, t: x.m.t, v: x.e.id, l: x.m.l }; else delete it.fields.ageCategoryId; }
  }
  function quickSettle() {
    const qk = ed.quick;
    aiDocsSettle();
    for (const a of Object.values(qk.set).flat()) delete ed.fields[a];
    qk.set = {}; qk.miss = {};
    quickPrune();
    for (const { ph, q } of quickAll()) {
      if (!(q.id in qk.ans) || !q.set || !quickShown(ph, q)) continue;
      const set = [], miss = [];
      for (const [spec, name] of (q.set(qk.ans[q.id], qk.ans) || [])) {
        const f = quickField(spec); const val = f ? quickValue(f, name) : null;
        if (!f || val === null) { miss.push(`${f ? f.n : (typeof spec === 'string' ? spec : String(spec.a))}: ${name instanceof RegExp ? name.source : name}`); continue; }
        ed.fields[f.a] = { r: f.r, t: f.t, v: val, ...(f.l ? { l: f.l } : {}) }; set.push(f.a);
      }
      if (set.length) qk.set[q.id] = set;
      if (miss.length) qk.miss[q.id] = miss;
    }
    // a "when" answered in minutes is its ESO field once the part of the call it counts from has its time; a clock time
    // punched in (an arrest's) is its field on the day it names
    { const rows = whenRows(true);
      for (const { ph, q } of quickAll()) {
        if (!quickShown(ph, q)) continue;
        if (q.whenField) { const t = quickField(q.whenField), ms = whenMs(qk.ans[q.id], rows); if (t && ms) { ed.fields[t.a] = { r: t.r, t: t.t, v: esoStamp(ms) }; qk.set[q.id] = [t.a]; } }
        if (q.clockField) { const t = quickField(q.clockField), v = qk.ans[q.id] || {}, c = v.t || ''; if (t && c.length === 4) { const d = callDay(); d.setDate(d.getDate() - (v.d || 0)); d.setHours(Number(c.slice(0, 2)), Number(c.slice(2)), 0, 0); ed.fields[t.a] = { r: t.r, t: t.t, v: esoStamp(d.getTime()) }; qk.set[q.id] = [t.a]; } }
      } }
    // a stroke scored on two scales (FAST, then LAMS): whether the symptoms resolved is one answer, written to both
    { const fr = quickField('FASTSTROKESYMPTOMSRESOLVED'), lr = quickField('LAMSSTROKESYMPTOMSRESOLVEDID'), cur = fr && ed.fields[fr.a];
      if (lr && cur && hasAlert('stroke36')(qk.ans) && fastPositive()) { ed.fields[lr.a] = { r: lr.r, t: lr.t, v: cur.v, ...(lr.l ? { l: lr.l } : {}) }; qk.set.lamsResolved = [lr.a]; } }
    quickProtocolAges();
    // a day tapped in (the day of an injury) is its ESO field
    for (const { ph, q } of quickAll()) { if (!q.dateField || !quickShown(ph, q)) continue; const t = quickField(q.dateField), day = dobDone(qk.ans[q.id]); if (t && day) { ed.fields[t.a] = { r: t.r, t: t.t, v: `${day} 00:00:00` }; qk.set[q.id] = [t.a]; } }
    // The onset and the last known well: with nothing punched in they follow how long it has been going on (the owner's rule: the
    // same time), that long before the call was dispatched. Either can be punched in (`onsetLkw`); both are marked estimated.
    { const t2 = quickOnsetLkw(), set = [];
      for (const [ref, v] of [['COMPLAINTONSETTIME', t2.onset], ['ISCOMPLAINTONSETTIMEESTIMATED', t2.onset != null ? true : null], ['COMPLAINTLASTKNOWNWELL', t2.lkw], ['ISLASTKNOWNWELLESTIMATED', t2.lkw != null ? true : null]]) { if (v == null) continue; const t = quickField(ref); if (t) { ed.fields[t.a] = { r: t.r, t: t.t, v: v === true ? true : esoStamp(v) }; set.push(t.a); } }
      if (set.length) qk.set.duration = set; }
  }
  // the two times as they stand: `base` is the one worked out from "how long", `onset` what is punched in or else that, `lkw` the
  // onset unless it was punched in apart from it (`same: false`); null where there is none yet
  function quickOnsetLkw() {
    const qk = ed.quick, dq = quickAll().find(x => x.q.id === 'duration'), tq = quickAll().find(x => x.q.id === 'onsetLkw'), df = quickField('CHIEFCOMPLAINTDURATION'), du = quickField('CHIEFTIMEUNITSOFCOMPLAINTDURATION');
    const n = df && ed.fields[df.a] ? Number(ed.fields[df.a].v) : NaN, per = du && ed.fields[du.a] ? { seconds: 1 / 60, minutes: 1, hours: 60, days: 1440, weeks: 10080, months: 43200, years: 525600 }[String(nameOf(du.l, ed.fields[du.a].v)).trim().toLowerCase()] : null;
    const base = dq && quickShown(dq.ph, dq.q) && n > 0 && per ? quickCallTime() - Math.round(n * per) * 60000 : null;
    const A = (tq && quickShown(tq.ph, tq.q) && qk.ans.onsetLkw) || {};
    const at = (x) => { const c = (x && x.t) || ''; if (c.length !== 4) return null; const d = callDay(); d.setDate(d.getDate() - (x.d || 0)); d.setHours(Number(c.slice(0, 2)), Number(c.slice(2)), 0, 0); return d.getTime(); };
    const punched = at(A.o), onset = punched != null ? punched : base, same = A.same !== false;
    const lkw = same ? onset : at(A.l), call = quickCallTime();
    // what does not fit: a last known well after the onset; an onset punched in that is far from what "how long" says (the two are
    // the same fact, so one of them is wrong). The box is not done while either stands.
    const late = onset != null && lkw != null && lkw > onset;
    const clash = punched != null && base != null && onset <= call && spansOff((call - base) / 60000, (call - onset) / 60000) ? `How long says ${spanSay((call - base) / 60000)}, but this onset is ${spanSay((call - onset) / 60000)} before the call: correct one of them.` : '';
    return { base, onset, lkw, same, punched: punched != null, A, late, clash };
  }
  // a question the path no longer reaches loses its answer and what it filled; what is known without asking is answered
  function quickPrune() {
    const qk = ed.quick;
    for (let pass = 0; pass < 6; pass++) {
      let changed = false;
      const owned = new Set(Object.values(qk.set).flat());
      for (const { ph, q } of quickAll()) {
        if (quickShown(ph, q) || q.keep) continue; // `keep`: what was picked for the AI narrative is not lost when its questions are put away
        if (q.id in qk.ans || qk.set[q.id]) { for (const a of (qk.set[q.id] || [])) delete ed.fields[a]; delete qk.ans[q.id]; delete qk.set[q.id]; delete qk.miss[q.id]; changed = true; }
        for (const spec of [q.field, q.under].filter(Boolean)) { const f = quickField(spec); if (f && ed.fields[f.a] && !owned.has(f.a)) { delete ed.fields[f.a]; changed = true; } }
      }
      if (!changed) break;
    }
  }
  function quickAutos() {
    for (const { ph, q } of quickAll()) { if (!q.auto || !quickShown(ph, q)) continue; const v = quickAuto(q); if (v !== undefined && ed.quick.ans[q.id] !== v) quickAnswer(q, v); }
    // a likely answer, shown already picked and the medic's to change: only where nothing is answered yet
    for (const { ph, q } of quickAll()) { if (!q.pre || !quickShown(ph, q) || ed.quick.ans[q.id] !== undefined) continue; let v; try { v = q.pre(ed.quick.ans, currentRun()); } catch (e) { v = undefined; } if (v !== undefined) quickAnswer(q, v); }
  }
  const quickLabel = (q, v) => (Array.isArray(v) ? v : [v]).map(x => (q.opts.find(o => o[0] === x) || [x, x])[1]).join(', ');
  // has it been answered, and with what, in words
  function quickAnswered(q) {
    if (q.uto && utoOf(q)) return `Unable to obtain: ${String(utoOf(q).n).trim()}`;
    if (q.zip) { const a = ed.quick.ans, z = a.zip || ''; return z.length === 5 && a.place ? `${z} ${a.place.city}, ${a.place.county} County` : ''; }
    if (q.dob) return dobDone(ed.quick.ans[q.id]);
    if (q.check || q.flag) return ed.quick.ans[q.id] ? 'Yes' : '';
    if (q.fac) { const e = facEntries(q.fac[0], q.fac[1]).find(x => String(x.id) === String(ed.quick.ans[q.id])); return e ? String(e.n).trim() : ''; }
    if (q.pl) { const a = ed.quick.ans[q.id] || {}, list = q.pl(ed.quick.ans); return list.filter(([k]) => (a.p || []).includes(k)).map(([, t]) => kwPlain(t)).concat(a.t ? [a.t] : []).join(' '); }
    if (q.under) { const f = quickField(q.field), u = quickField(q.under), c = f && ed.fields[f.a], cu = u && ed.fields[u.a]; return c && c.v !== '' && c.v !== null && c.v !== undefined && (!u || cu) ? `${c.v}${u ? ' ' + String(nameOf(u.l, cu.v)).trim() : ''}` : ''; }
    if (q.when) { const v = ed.quick.ans[q.id]; if (v === undefined || v === null) return ''; const rows = whenRows(true), ms = whenMs(v, rows), r = v.k ? rows.find(x => x.k === v.k) : null; return ms ? hhmm(ms) : r ? `${v.m} min after ${r.from}` : ''; }
    if (q.clock) { const v = ed.quick.ans[q.id] || {}, t = v.t || ''; return t.length === 4 ? `${t.slice(0, 2)}:${t.slice(2)}${v.d ? ' the day before' : ''}` : ''; }
    if (q.times2) { const t2 = quickOnsetLkw(); return t2.onset != null && t2.lkw != null && !t2.late && !t2.clash ? `Onset ${hhmm(t2.onset)}, last known well ${t2.same ? 'the same' : hhmm(t2.lkw)}` : ''; }
    if (q.line) return String(ed.quick.ans[q.id] || '');
    if (q.weight) { const v = ed.quick.ans[q.id]; return v ? `${v} ${ed.quick.ans.weightUnit === 'kg' ? 'kg' : 'lb'}` : ''; }
    if (q.height) { const h = ed.quick.ans[q.id]; return h && h.ft && h.in !== undefined && h.in !== null ? `${h.ft} ft ${h.in} in` : ''; } // feet and inches both tapped: a height half tapped is not one
    if (q.crew) { const cs = quickCrew(); return cs.length && cs.every(c => c.roles.length) ? cs.map(c => `${c.name}: ${c.roles.map(id => (CREW_ROLES.find(r => String(r[2]) === String(id)) || [id])[0]).join(', ')}`).join('; ') : ''; }
    if (q.mins) { const v = ed.quick.ans[q.id]; return v === undefined ? '' : `${v} min${quickMinsTime(q) ? ` (${q.says} ${quickMinsTime(q)})` : ''}`; }
    if (q.entry) { const listed = LISTED.includes(catalog.items[q.entry]); return quickEntries(q).filter(x => !quickEmpty(x.it)).map(x => listed ? itemTitle(x.it) : quickSummary(x.it)).join(listed ? ', ' : '; '); }
    if (q.field) { const f = quickField(q.field); const cur = f && ed.fields[f.a]; if (!cur) return ''; return f.l ? (Array.isArray(cur.v) ? cur.v : [cur.v]).map(x => nameOf(f.l, x)).join(', ') : cur.t === 'boolean' ? (cur.v === true || cur.v === 'true' ? 'Yes' : 'No') : String(cur.v); }
    const v = ed.quick.ans[q.id]; if (v === undefined) return '';
    return q.text ? String(v) : quickLabel(q, v);
  }
  // ---- Unable to obtain, on the Patient tab's cards ESO has one for (the names, the sex, the weight, the race, the address): its
  // reasons are ESO's own; picking one takes the value out, and a value takes it back out. Kept as `ans['uto:<question>']`.
  const utoDef = (q) => (q && q.uto ? (catalog.fields || []).find(f => !f.i && f.r === q.uto) || ((catalog.own || {}).uto || {})[q.uto] || null : null);
  const utoOf = (q) => { const d = utoDef(q), v = d && ed.quick.ans['uto:' + q.id]; return v !== undefined && v !== null && d && d.l ? listOf(d.l).find(e => String(e.id) === String(v)) || null : null; };
  function utoPick(q, id) {
    const qk = ed.quick;
    if (id === null) { delete qk.ans['uto:' + q.id]; return; }
    qk.ans['uto:' + q.id] = id; delete qk.ans[q.id];
    const f = q.field && quickField(q.field); if (f) delete ed.fields[f.a];
    quickSettle();
  }
  // ---- the places ESO has for a zip (its own table: city, state, county). One place is the answer; several (a zip in more than
  // one county) are offered for one tap, the one this agency picks most for that zip first. Looked up when the fifth digit is
  // in, and again when the form is sent.
  const placeKey = (p) => String(p.placeId || `${p.city}|${p.county}`);
  const placeName = (p, all) => { const same = all.every(x => x.city === all[0].city); return same ? `${p.county} County` : `${p.city} · ${p.county} Co.`; };
  function quickPlaces(zip) {
    const qk = ed.quick; qk.places = qk.places || {};
    if (qk.places[zip] !== undefined) return;
    qk.places[zip] = 'wait';
    pageAsk('places', { zip }, 16000).then(r => {
      if (!ed || ed.quick !== qk) return;
      const list = r && Array.isArray(r.list) ? r.list : null;
      if (!list) delete qk.places[zip]; else { const cnt = quickUse.snap['*|ZIP:' + zip] || {}; qk.places[zip] = list.slice().sort((x, y) => (cnt[placeKey(y)] || 0) - (cnt[placeKey(x)] || 0)); }
      if (qk.ans.zip === zip && list && !qk.ans.place) { const p = placePick(zip, qk.places[zip]); if (p) qk.ans.place = p; }
      if (qk.ans.zip === zip && !list) qk.placeFail = zip;
      if (tplWin) renderEditor();
    });
  }
  // ---- Test call (the owner's own tool, 2026-12-05): one tap answers the whole form for a kind of call, with a made-up patient,
  // so each path can be sent to a run kept for testing without tapping it in by hand. A scenario is the answers that pick the
  // path (`a`) and the choices that must be particular ones (`f`: question -> ESO's name); everything else the path reaches is
  // answered with its first likely choice. A scenario with an alert names what it was dispatched as, its sign and its protocol
  // too (0.15.87): the STEMI call took the first bubble of each and went to ESO dispatched as a stroke, on the stroke protocol
  // (the owner, 2026-12-08). Nothing on the form itself picks either: on a real call they are the crew's taps. After the send, what ESO refused and what its validation still wants are kept as a
  // report (`quickTestReport`). Nothing here runs unless the owner taps it, and it only ever fills the open run's form.
  const TEST_CALLS = [
    ['refusal', 'Refusal · adult, medical', { type: '911', end: 'refused', age: 'adult', injured: 'no', alerts: ['none'] }],
    ['refusalChild', 'Refusal · injured child', { type: '911', end: 'refused', age: 'child', injured: 'yes', alerts: ['trauma'] }, { medtrauma: 'Trauma', emd: 'Falls', impression: /^injury/i, 's:sign': /pain/i, 's:protocol': /trauma|injur/i }],
    ['noFound', 'No patient found', { type: '911', noContact: true, end: 'noFound' }],
    ['cancelWay', 'Canceled on the way', { type: '911', end: 'cancelWay' }],
    ['medBls', 'Medical · transported BLS', { type: '911', end: 'bls', age: 'adult', injured: 'no', alerts: ['none'] }],
    ['childBls', 'Child, medical · transported BLS', { type: '911', end: 'bls', age: 'child', injured: 'no', alerts: ['none'] }],
    ['stroke36', 'Stroke (Region 3 or 6) · transported ALS', { type: '911', end: 'als', age: 'adult', injured: 'no', alerts: ['stroke36'] }, { fastFace: 'Left', impression: /^stroke/i, emd: 'Stroke', 's:sign': /weakness|facial droop/i, 's:protocol': /stroke/i }],
    ['stroke4', 'Stroke (Region 4) · transported ALS', { type: '911', end: 'als', age: 'adult', injured: 'no', alerts: ['stroke4'] }, { impression: /^stroke/i, emd: 'Stroke', 's:sign': /weakness|facial droop/i, 's:protocol': /stroke/i }],
    ['stemi', 'STEMI · transported ALS', { type: '911', end: 'als', age: 'adult', injured: 'no', alerts: ['stemi'] }, { impression: /chest pain/i, emd: 'Chest Pain', 's:sign': /chest pain/i, 's:protocol': /stemi|chest pain|coronary/i }],
    ['arrest', 'Cardiac arrest · transported ALS', { type: '911', end: 'als', age: 'adult', injured: 'no', alerts: ['arrest'] }, { impression: /cardiac arrest/i, emd: 'Cardiac Arrest', 's:sign': /cardiac arrest|unresponsive/i, 's:protocol': /cardiac arrest/i }],
    ['trauma', 'Trauma · transported BLS', { type: '911', end: 'bls', age: 'adult', injured: 'yes', alerts: ['trauma'] }, { medtrauma: 'Trauma', impression: /^injury/i, emd: 'Falls', 's:sign': /pain/i, 's:protocol': /trauma|injur/i }],
    ['eift', 'Emergency transfer · ALS', { type: 'eift', end: 'als', age: 'adult', injured: 'no', alerts: ['none'] }],
    ['h2h', 'Hospital to hospital · BLS', { type: 'h2h', end: 'bls', age: 'adult', injured: 'no', alerts: ['none'] }],
    ['h2n', 'Hospital to nursing home or home · BLS', { type: 'h2n', end: 'bls', age: 'adult', injured: 'no', alerts: ['none'] }],
    ['n2h', 'Nursing home or home to hospital · BLS', { type: 'n2h', end: 'bls', age: 'adult', injured: 'no', alerts: ['none'] }],
    ['aid', 'Mutual aid given · BLS', { type: 'aid', aidWay: 'given', end: 'bls', age: 'adult', injured: 'no', alerts: ['none'] }],
  ];
  let testBase = null; // { recordId, incident, at }: the run kept as the baseline for test calls (this device)
  const TEST_DEFAULT = { injured: 'no', factors: 'no', delays: 'no', lights: 'no', lights2: 'no', age: 'adult', alerts: ['none'], pcs: 'yes', handoff: ['rn'], withChild: 'parent', aidWay: 'given', sched: 'no' };
  async function quickTestFill(k) {
    const sc = TEST_CALLS.find(x => x[0] === k); if (!sc || !isAdmin()) return;
    const qk = ed.quick, A = sc[2], F = sc[3] || {}, tried = new Set();
    // from a clean form: what was already sent to the run stays as sent
    qk.ans = {}; qk.set = {}; qk.miss = {}; qk.roles = {}; qk.aside = null; qk.places = {}; ed.fields = {}; ed.items = ed.items.filter(it => it.sent);
    const item = (root, pi) => { const kind = catalog.items[root], X = AX(), w = phaseWindow(pi); const it = { root, kind, r: rootRef(root), t: rootType(kind), fields: {}, findings: kind === 'assessment' && X ? X.top.map(id => ({ loc: id, id: 'No_Abnormalities' })) : [], ph: pi, at: quickDefaultAt(pi) || (w && w[0].hm ? stampFor(w[0].hm, pi) + 60000 : Math.floor(Date.now() / 60000) * 60000) }; ed.items.push(it); return it; };
    const fieldSet = (f, q, name) => {
      if (f.l && ['singleselect', 'multiselect', 'pertinentNegative'].includes(f.t)) {
        const entries = entriesFor(f, f.a), e = (name ? quickTopFind(f, entries, name) : null) || quickBubbles(f, entries, q.top, f.a, q.max).list[0] || entries[0]; if (!e) return;
        ed.fields[f.a] = { r: f.r, t: f.t, v: f.t === 'multiselect' ? [e.id] : e.id, l: f.l };
      } else if (f.t === 'boolean') ed.fields[f.a] = { r: f.r, t: f.t, v: true };
      else if (f.t === 'integer' || f.t === 'number') ed.fields[f.a] = { r: f.r, t: f.t, v: '30' };
      else if (f.t === 'string') ed.fields[f.a] = { r: f.r, t: f.t, v: q.id === 'narrative' ? `Test call (${sc[1]}). Not a real patient.` : 'Test call' };
      else return;
      quickFieldPicked(f);
    };
    const fill = async (ph, pi, q) => {
      if (q.check || q.optional) return;
      if (q.flag) { if (A[q.id]) quickAnswer(q, true); return; }
      if (q.entry) {
        const kind = catalog.items[q.entry], ms = memberFields(q.entry);
        if (LISTED.includes(kind)) { const kf = ms.find(x => x.rel === ITEM_KEY[kind]), e = kf && ((F[q.id] && quickTopFind(kf, listOf(kf.l), F[q.id])) || quickBubbles(kf, listOf(kf.l), null).list[0]); if (e) quickListToggle(q.entry, e.id); return; }
        if (!quickEntryNeeded(q)) return;
        const it = item(q.entry, pi);
        if (kind === 'vital') { quickOrdinary(it); for (const [rel, v] of [['bloodPressure.bloodPressureSystolic', '120'], ['bloodPressure.bloodPressureDiastolic', '80'], ['pulse.pulseRate', '80'], ['respiration.respirationRate', '16'], ['etCO2SPO2CO.spO2', '98']]) { const m = ms.find(x => x.rel === rel); if (m) it.fields[rel] = { r: m.r, t: m.t, v }; } }
        return;
      }
      if (q.crew) { for (const c of quickCrew()) if (!c.roles.length) qk.roles[c.itemId] = [String(CREW_ROLES[0][2])]; return; }
      if (q.mins) return quickAnswer(q, '2');
      if (q.when) { quickAnswer(q, { k: 'scene', m: 3 }); return quickWhenSync(); }
      if (q.clock) return quickAnswer(q, { t: '0830' });
      if (q.dob) { const d = q.days ? callDay() : new Date(new Date().getFullYear() - (A.age === 'child' ? 6 : 70), 2, 14); return quickAnswer(q, { m: String(d.getMonth() + 1), d: String(d.getDate()), y: String(d.getFullYear()) }); }
      if (q.line) return quickAnswer(q, { pFirst: 'TEST', pLast: 'PATIENT', addr: '100 TEST ST' }[q.id] || 'TEST');
      if (q.zip) { quickAnswer(q, '62401'); const r = await pageAsk('places', { zip: '62401' }, 16000); if (r && Array.isArray(r.list) && r.list.length) { qk.places['62401'] = r.list; qk.ans.place = r.list[0]; } return; }
      if (q.weight) return quickAnswer(q, A.age === 'child' ? '45' : '180');
      if (q.height) return quickAnswer(q, A.age === 'child' ? { ft: '3', in: '10' } : { ft: '5', in: '10' });
      if (q.pl) { const list = q.pl(qk.ans).filter(([key]) => key !== 'none'); return quickAnswer(q, { p: list.slice(0, 2).map(x => x[0]) }); }
      if (q.text) return quickAnswer(q, 'Test call.');
      if (q.field) { const f = quickField(q.field), u = q.under && quickField(q.under); if (f) fieldSet(f, q, F[q.id]); if (u) fieldSet(u, q, null); return quickSettle(); }
      if (q.opts) {
        const shown = q.opts.filter(([val]) => !q.optShow || q.optShow(val, qk.ans)).map(o => o[0]); let v = q.id in A ? A[q.id] : TEST_DEFAULT[q.id];
        if (v === undefined || (Array.isArray(v) ? !v.every(x => shown.includes(x)) : !shown.includes(v))) v = q.many ? shown.slice(0, 1) : shown[0];
        quickAnswer(q, v); if (q.id === 'alerts') quickAlertsChanged(q);
      }
    };
    for (let pass = 0; pass < 8; pass++) {
      let did = false;
      for (const { ph, pi, q } of quickAll()) {
        if (tried.has(q.id) || !quickShown(ph, q) || !quickOn(pi).includes(q) || quickAnswered(q)) continue;
        tried.add(q.id); await fill(ph, pi, q); did = true;
        if (!ed || ed.quick !== qk) return;
      }
      if (!did) break;
    }
    quickSettle();
    qk.test = { k, name: sc[1], at: Date.now() }; qk.testReport = null; qk.testPick = false; qk.step = QPCR.findIndex(ph => ph.review);
  }
  // what the send of a test call came to: what ESO refused, and what its own validation still wants on the run
  async function quickTestReport(recordId, p) {
    const key = 'qpcr:' + recordId; let d = (await sget(key))[key]; if (!d || !d.test) return;
    await new Promise(r => setTimeout(r, 3000)); // ESO validates the run again after the saves
    const v = await pageAsk('valIssues', { recordId }, 5000);
    const wants = v && Array.isArray(v.issues) ? v.issues.filter(i => i.err).map(i => ({ ref: i.ref, msg: i.msg, row: !!i.row })) : null;
    const rep = { scenario: d.test.name, k: d.test.k, version: chrome.runtime.getManifest().version, at: Date.now(), total: p.total || 0, held: !!p.held, refused: (p.refused || []).map(r => ({ name: r.name, scope: r.scope, address: r.address, error: r.error })), wants };
    d = (await sget(key))[key] || d; d.testReport = rep; await sset({ [key]: d });
    if (ed && ed.quick && ed.quick.recordId === recordId) { ed.quick.testReport = rep; if (tplWin) renderEditor(); }
  }
  function quickTestBox() {
    const r = ed.quick.testReport, t = ed.quick.test;
    if (!r) return t ? `<div class="aihead" data-testbox><b>Test call: ${esc(t.name)}</b><div class="muted" style="font-weight:400">Filled for you with a made-up patient. Look it over and press Send to ESO; what ESO refuses and what it still wants will be listed here.</div></div>` : '';
    const li = (x) => `<div class="fact"><span>${esc(x)}</span></div>`;
    return `<div class="aihead" data-testbox data-testreport><b>Test call result: ${esc(r.scenario)}</b> <span class="muted" style="font-weight:400">· ${r.total} fields written${r.held ? ' (held until ESO answers)' : ''} · version ${esc(r.version)}</span>
      <div style="margin-top:8px"><b style="color:${r.refused.length ? '#b91c1c' : '#15803d'}">ESO refused ${r.refused.length}</b>${r.refused.map(x => li(`${x.name} (${x.scope} tab): ${x.error}`)).join('')}</div>
      <div style="margin-top:8px"><b style="color:${r.wants && r.wants.length ? '#b91c1c' : '#15803d'}">${r.wants ? `ESO still requires ${r.wants.length}` : 'ESO\'s validation did not answer'}</b>${(r.wants || []).map(x => li(x.msg)).join('')}</div>
      <button type="button" class="tb sec" data-testsave style="margin-top:10px">Save this report</button></div>`;
  }
  // ---- what must be answered, whatever ESO's own validation says of it yet (the owner's rules, 2026-12-04): shown red, like
  // what ESO requires, so nothing is passed over for being yellow. Requested by and first unit on scene always. On the scene tab,
  // once anything about the patient is answered there, everything else on it; and then everything on the Patient tab. Once the
  // call ended in a transport, everything on the two tabs after it and the review's acuity, condition, work related, necessity
  // and delays. A treatment is never a must; an assessment and the vitals keep their own rule (`quickEntryNeeded`).
  const phaseOf = (id) => QPCR.findIndex(ph => ph.qs.some(q => q.id === id));
  function sceneStarted() {
    const a = ed.quick.ans, pi = phaseOf('atPatient');
    return qPatient(a) && (['als', 'bls', 'intercept', 'refused'].includes(a.end) || (a.end === 'other' && otherPatient()) || quickOn(pi).some(q => q.id !== 'end' && !DISPO_QS.includes(q.id) && !q.flag && !!quickAnswered(q)));
  }
  function quickMust(pi, q, started) {
    if (q.fac) { const f = facDef(q.fac[0], q.fac[1]), v = f && (ed.quick.val || {})[f.r]; return !!(v && v.err); } // asked for by ESO's own validation: red until answered
    if (q.entry || q.text || q.check || q.flag || q.optional || q.id === 'narrative' || q.id === 'complaint2') return false;
    if (q.id === 'reqBy' || q.id === 'firstUnit') return true;
    const a = ed.quick.ans;
    if (DISPO_QS.includes(q.id)) return q.id === 'dLevel' || q.id === 'dCare' ? qWent(a) : true; /* "Other": its dispositions are the ending */
    if (q.zip && a['uto:addr'] != null) return false; // an address that could not be had: its zip is not a must
    if (pi === phaseOf('atPatient') || pi === phaseOf('pFirst')) return started;
    if (pi === phaseOf('lights2') || pi === phaseOf('xfer')) return qWent(a);
    if (QPCR[pi].review) return qWent(a) && (['acuity2', 'condition', 'work', 'necessity', 'delays', 'ifReason'].includes(q.id) || /^delay\d+$/.test(q.id));
    return false;
  }
  // the questions of a tab that the path reaches, this ESO can take, and nothing already answers
  const quickOn = (pi) => QPCR[pi].qs.filter(q => quickShown(QPCR[pi], q) && (!q.entry || !!(catalog.items && catalog.items[q.entry])) && (!q.field || (quickField(q.field) && (fieldShown(quickField(q.field).a, ed.fields) || ed.fields[quickField(q.field).a]))));
  const quickQs = (pi) => quickOn(pi).filter(q => quickAuto(q) === undefined);
  // an entry in a few words: "14:05 · BP 120/80 · Rate 88"
  function quickSummary(it) {
    const F = it.fields || {}, t = it.at ? hhmm(it.at) : '';
    const say = (m) => { const f = F[m.rel]; const v = Array.isArray(f.v) ? f.v[0] : f.v; return `${m.n} ${f.l ? nameOf(f.l, v) : f.t === 'boolean' ? (v ? 'yes' : 'no') : v}`; };
    if (it.kind === 'vital') {
      const g = (rel) => F[rel] ? F[rel].v : null; const sys = g('bloodPressure.bloodPressureSystolic'), dia = g('bloodPressure.bloodPressureDiastolic');
      const rest = memberFields(it.root).filter(m => F[m.rel] && !/bloodPressure(Systolic|Diastolic)$/.test(m.rel)).slice(0, 3).map(say);
      return [t, sys || dia ? `BP ${sys || '?'}/${dia || '?'}` : ''].concat(rest).filter(Boolean).join(' · ') || 'nothing entered';
    }
    if (it.kind === 'treatment') { const rest = memberFields(it.root).filter(m => F[m.rel] && m.rel !== ITEM_KEY.treatment && /^(dose|doseUnitId|routeId)$/.test(m.rel)).map(say); return [t, itemTitle(it)].concat(rest).filter(Boolean).join(' · '); }
    return [t, itemTitle(it)].filter(Boolean).join(' · ');
  }
  // an entry with nothing in it is not kept (and never sent)
  const quickEmpty = (it) => it.kind === 'assessment' ? false : ITEM_KEY[it.kind] ? !it.fields[ITEM_KEY[it.kind]] : !Object.keys(it.fields || {}).length;
  // what the call was, in the medic's own answers: the narrative is written from these
  function quickFacts() {
    const out = [];
    QPCR.forEach((ph, pi) => {
      if (!quickShown(ph)) return;
      for (const q of quickOn(pi)) { if (q.id === 'narrative' || q.priv) continue; const a = quickAnswered(q); if (a) out.push({ phase: ph.n, q: qText(q), a }); }
    });
    return out;
  }
  function quickTabs() {
    const qk = ed.quick;
    return QPCR.map((ph, pi) => {
      if (!quickShown(ph)) return '';
      // what is counted is what is done and what is red: wanted by us (`quickMust`, a needed entry) or by ESO's own validation.
      // A question that is neither (an apartment where there is none) is never counted as not done (the owner, 2026-12-07).
      const val = qk.val || {}, started = sceneStarted(), red = (q) => q.entry ? true : (quickMust(pi, q, started) || quickRefs(q).some(r => val[r] && val[r].err && !val[r].row));
      // (vitals, assessments and treatments are not asked in the form any more: they have their own feed and are counted there)
      const qs = quickQs(pi).filter(q => !quickFeedQ(q) && !q.text && !q.check && !q.flag && q.id !== 'narrative' && q.id !== 'complaint2' && (!q.entry || q.need) && (!!quickAnswered(q) || red(q))); const done = qs.filter(q => quickAnswered(q) || (q.entry && !quickEntryNeeded(q))).length;
      const w = phaseWindow(pi), t0 = w && w[0].hm ? w[0].hm : '', here = !qk.attView && !qk.pick && !qk.testPick && (qk.view || 'form') !== 'feed' && qk.step === pi;
      return `<button data-step="${pi}" class="${here ? 'on' : ''}" title="Go to this part of the call">${esc(ph.n)}${t0 ? `<small>${esc(t0)}</small>` : ''}${qs.length ? `<span class="cnt" style="background:${done === qs.length ? '#86efac' : '#fbbf24'}">${done}/${qs.length}</span>` : ''}</button>`;
    }).join('');
  }
  // the two times of the stretch the open tab covers, as ESO holds them
  function quickTimes(pi, bare) {
    const ph = QPCR[pi === undefined ? ed.quick.step : pi]; if (!ph.times) return '';
    const run = currentRun(); const times = (run && run.times) || {};
    const at = (re) => { const k = Object.keys(times).find(x => re.test(x) && times[x]); return k ? times[k] : ''; };
    // a time missing from the stretch: said, not fetched (the owner's choice: the form does not drive ESO's CAD Import)
    const missing = ph.times.some(([, re]) => !at(re));
    return `<div class="qtimewrap" data-qtimes>${missing && !bare ? '<button type="button" class="cadhint" data-cadhint title="Closes the form and takes you to ESO\'s CAD Import button. The form is kept; come back with the Quick PCR button above it.">Pull CAD to update times ›</button>' : ''}<div class="qtimes">${ph.times.map(([label, re], i) => `${i ? '<span class="arrow">→</span>' : ''}<div><small>${esc(label)}</small><b class="${at(re) ? '' : 'none'}">${esc(at(re) || '--:--')}</b></div>`).join('')}</div></div>`;
  }
  // ---- the call's own: a time so many minutes after another, and what each crew member did. These are not template fields (ESO's
  // field list for templates leaves the call's own out; `catalog.own` has their names), so they are worked out as the form is sent.
  const ownTimes = () => (catalog && catalog.own && catalog.own.times) || {};
  const mdyOf = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
  // An answer is so many minutes after the time before it ("2"), or the time itself where there is nothing to count from yet
  // ("@13:48"). The time it makes may not pass the end of its stretch (at the patient no later than leaving the scene).
  const minsBase = (q) => { const run = currentRun() || {}; const b = (run.times || {})[q.mins[0]]; return b && hmMin(b) !== null ? b : null; };
  const minsEnd = (q) => { const w = phaseWindow(quickPhaseOf(q)); return w && w[1].hm ? w[1] : null; };
  const quickMinsOpts = (q) => { const b = minsBase(q), e = minsEnd(q); if (!b || !e) return q.opts; const L = (hmMin(e.hm) - hmMin(b) + 1440) % 1440; return minScale(L <= 9 ? L : L - 1, 9).map(n => [String(n), String(n)]); };
  function quickMinsAt(q, v) {
    if (v === undefined) v = ed.quick.ans[q.id];
    if (v === undefined || v === null) return null;
    const run = currentRun() || {}, base = minsBase(q);
    const dayOf = (k) => { const dm = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((run.dates || {})[k.replace(/Time$/, 'Date')] || ''); return dm ? new Date(Number(dm[3]), Number(dm[1]) - 1, Number(dm[2])) : null; };
    let m, day;
    if (String(v)[0] === '@') { m = hmMin(String(v).slice(1)); if (m === null) return null; day = dayOf(q.mins[0]) || dayOf(q.mins[1]); if (base && m < hmMin(base)) m += 1440; }
    else { if (!base) return null; m = hmMin(base) + Number(v); day = dayOf(q.mins[0]); }
    if (m >= 1440) { m -= 1440; if (day) day.setDate(day.getDate() + 1); }
    return { hm: minHm(m), day };
  }
  const quickMinsTime = (q) => { const t = quickMinsAt(q); return t ? t.hm : ''; };
  // is the time this answer makes past the end of its stretch
  function quickMinsOver(q, v) {
    const end = minsEnd(q), at = quickMinsAt(q, v); if (!end || !at) return false;
    const base = minsBase(q); let e = hmMin(end.hm), t = hmMin(at.hm);
    if (base) { const b = hmMin(base); if (e < b) e += 1440; if (t < b) t += 1440; }
    return t > e;
  }
  // an answer from a bubble, the other box or the time box: kept unless it passes the end of the stretch
  function quickMinsSet(q, v) {
    const qk = ed.quick; qk.minsNote = qk.minsNote || {}; delete qk.minsNote[q.id];
    if (v !== null && quickMinsOver(q, v)) { const end = minsEnd(q); qk.minsNote[q.id] = `That is after ${end.label} (${end.hm}). It cannot be later.`; return; }
    quickAnswer(q, v);
  }
  // a time typed: counted from the time before it where that is known, kept as the time itself otherwise
  function quickMinsTyped(q, hm) {
    const base = minsBase(q); if (!base) return quickMinsSet(q, '@' + hm);
    let d = hmMin(hm) - hmMin(base); if (d < 0) { if (d < -720) d += 1440; else { ed.quick.minsNote = ed.quick.minsNote || {}; ed.quick.minsNote[q.id] = `That is before ${base}, the time it is counted from.`; return; } }
    quickMinsSet(q, String(d));
  }
  // the end of a stretch came in (CAD pulled) and an answer is now past it: the answer is taken back out, and said
  function quickMinsCheck() {
    const qk = ed.quick; qk.minsNote = qk.minsNote || {};
    for (const { ph, q } of quickAll()) if (q.mins && quickShown(ph, q) && qk.ans[q.id] !== undefined && quickMinsOver(q)) { const end = minsEnd(q); qk.minsNote[q.id] = `${quickMinsTime(q)} was after ${end.label} (${end.hm}), so it was taken out. Put it in again.`; quickAnswer(q, null); }
  }
  // the crew of the run with what each did: the roles already on the run, and those picked here
  function quickCrew() { const picked = (ed.quick.roles || {}); return runCrew().map(c => ({ ...c, onRun: c.roles, roles: Array.isArray(picked[c.itemId]) ? picked[c.itemId].map(String) : c.roles })); }
  function quickOwnFields() {
    const out = {}, own = (catalog && catalog.own) || {};
    for (const { ph, q } of quickAll()) {
      if (!q.mins || !quickShown(ph, q)) continue;
      const at = quickMinsAt(q), T = ownTimes()[q.mins[1]], D = ownTimes()[q.mins[1].replace(/Time$/, 'Date')];
      if (!at || !T) continue;
      // ESO keeps a call time as a clock time on 01/01/1890, its day in the date field beside it
      out[T.a] = { r: T.r, t: T.t, v: T.t === 'datetime' && at.day ? `${mdyOf(at.day)} ${at.hm}:00` : `01/01/1890 ${at.hm}:00` };
      if (D && at.day) out[D.a] = { r: D.r, t: D.t, v: `${mdyOf(at.day)} 00:00:00` };
    }
    const A = ed.quick.ans, shown = (id) => quickAll().some(({ ph, q }) => q.id === id && quickShown(ph, q));
    for (const id of ['pFirst', 'pLast']) { const q = quickAll().map(x => x.q).find(x => x.id === id); if (q && shown(id) && A[id]) { const o = OWN_PATIENT[q.own]; out[o.a] = { r: o.r, t: o.t, v: String(A[id]) }; } }
    for (const id of ['addr', 'apt']) { const q = quickAll().map(x => x.q).find(x => x.id === id); if (q && shown(id) && A[id]) { const o = OWN_PATIENT[q.own]; out[o.a] = { r: o.r, t: o.t, v: String(A[id]) }; } }
    if (shown('zip') && String(A.zip || '').length === 5) {
      out[OWN_PATIENT.zip.a] = { r: OWN_PATIENT.zip.r, t: 'string', v: String(A.zip) };
      if (A.place && A.place.city) out[OWN_PATIENT.city.a] = { r: OWN_PATIENT.city.r, t: 'string', v: String(A.place.city) };
      if (A.place && A.place.stateId != null) out[OWN_PATIENT.stateId.a] = { r: OWN_PATIENT.stateId.r, t: 'singleselect', v: A.place.stateId };
      const h = !A.place && A.placeHint && A.placeHint.zip === A.zip ? A.placeHint : null; // an address copied or read, where ESO has no one place for its zip: its own city and state
      if (h && h.city) out[OWN_PATIENT.city.a] = { r: OWN_PATIENT.city.r, t: 'string', v: String(h.city) };
      if (h && h.stateId != null) out[OWN_PATIENT.stateId.a] = { r: OWN_PATIENT.stateId.r, t: 'singleselect', v: h.stateId };
    }
    for (const { ph, q } of quickAll()) { if (!q.fac || !quickShown(ph, q)) continue; const f = facDef(q.fac[0], q.fac[1]); if (!f) continue;
      const e = facEntries(q.fac[0], q.fac[1]).find(x => String(x.id) === String(A[q.id]));
      if (e) out[f.a] = { r: f.r, t: f.t, v: e.v }; else if ((ed.quick.known || {})[f.a]) out[f.a] = { r: f.r, t: f.t, v: null, clear: true }; }
    for (const { ph, q } of quickAll()) { const d = quickShown(ph, q) && utoDef(q), e = d && utoOf(q); if (e) out[d.a] = { r: d.r, t: d.t, v: e.id }; }
    if (shown('dob') && dobDone(A.dob)) out[OWN_PATIENT.dob.a] = { r: OWN_PATIENT.dob.r, t: OWN_PATIENT.dob.t, v: `${dobDone(A.dob)} 00:00:00` };
    const num = (id) => (/^\d+$/.test(id) ? Number(id) : id);
    if (own.roles) for (const c of quickCrew()) { const add = c.roles.filter(id => !c.onRun.includes(id)), del = c.onRun.filter(id => !c.roles.includes(id)); if (add.length || del.length) out[`incident.crew.['${c.itemId}'].roleIds`] = { r: own.roles.r, t: 'multiselect', v: add.map(num), del: del.map(num) }; }
    return out;
  }
  // a minutes answer that cannot be a time yet, in words for the review
  const quickOwnMiss = () => quickAll().filter(({ ph, q }) => q.mins && quickShown(ph, q) && ed.quick.ans[q.id] !== undefined && (!quickMinsAt(q) || !ownTimes()[q.mins[1]])).map(({ q }) => `${q.says} time: ${ownTimes()[q.mins[1]] ? 'the time it is counted from is not on the run yet (CAD times)' : 'this ESO\'s field for it has not been seen yet'}`);
  // what Send writes: the answered fields ESO shows for these answers, and the entries not sent yet
  // ---- The form and the run say the same (the owner, 2026-12-11). The browser keeps the last thing that happened to each
  // thing on the run, whether it was done in ESO or here; the form shows that when it opens (`quickTakeRun`), an entry that
  // has gone to ESO stays open to change or remove here, and the next Send to ESO sends only what changed (`quickEditOf`,
  // `gone`). Nothing is asked of ESO for this: `knownModels` (inject.js) is what this browser has seen.
  //   it.eso   the entry's id on the run          it.was   the entry as the form and the run last agreed (a snapshot)
  //   it.base  the run's entry as last read (to see a change made in ESO)      it.key   the id a new entry is sent under
  //   qk.known address -> the value the run held when last read (the fields of the form's own questions)
  const QSEP = '\u0001';
  const canon = (v) => Array.isArray(v) ? v.map(String).sort().join(QSEP) : v === null || v === undefined ? '' : String(v);
  const itemSnap = (it) => ({ f: Object.fromEntries(Object.entries(it.fields || {}).filter(([, f]) => f && canon(f.v) !== '').map(([k, f]) => [k, canon(f.v)])), g: (it.findings || []).map(x => `${x.loc}|${x.id}|${x.present === false ? 0 : 1}`).sort(), at: it.at ? Math.floor(it.at / 60000) : 0 });
  const snapKey = (s) => JSON.stringify([Object.keys((s && s.f) || {}).sort().map(k => [k, s.f[k]]), (s && s.g) || [], (s && s.at) || 0]);
  const itemChanged = (it) => !!(it && it.sent && it.eso && it.was && snapKey(itemSnap(it)) !== snapKey(it.was));
  // an assessment that changed, or an entry that became another thing (a treatment changed to another treatment), goes as a new
  // entry in place of the old one: how ESO's own screen changes a finding has not been seen, and ADD and DELETE of an entry have
  const quickReplaces = (it) => { if (!itemChanged(it)) return false; if (it.kind === 'assessment') return true; const k = ITEM_KEY[it.kind]; return !!k && canon((it.fields[k] || {}).v) !== ((it.was.f || {})[k] || ''); };
  const newKey = () => { try { return crypto.randomUUID(); } catch (e) { return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3) | 8).toString(16); }); } };
  const TIME_REFS = { vital: [['vitalSignDateTime', 'VITALSIGNDATETIME']], treatment: [['treatmentDate', 'FLOWCHARTTREATMENTTREATMENTDATE']] };
  // what changed on an entry that is on the run, as the page side sends it: values set or cleared, choices added or taken off, its time
  function quickEditOf(it) {
    const was = it.was, now = itemSnap(it), set = {}, M = memberFields(it.root), numId = (v) => (/^\d+$/.test(v) ? Number(v) : v);
    for (const [rel, f] of Object.entries(it.fields || {})) {
      if (!f || !f.r || now.f[rel] === undefined || now.f[rel] === was.f[rel]) continue;
      if (f.t === 'multiselect') { const old = was.f[rel] ? was.f[rel].split(QSEP) : [], cur = Array.isArray(f.v) ? f.v : [f.v]; set[rel] = { r: f.r, t: f.t, add: cur.filter(v => !old.includes(String(v))), del: old.filter(v => !cur.map(String).includes(v)).map(numId) }; }
      else set[rel] = { r: f.r, t: f.t, v: f.v };
    }
    for (const rel of Object.keys(was.f || {})) { // what was there and no longer is: cleared on the run
      if (now.f[rel] !== undefined) continue; const m = M.find(x => x.rel === rel); if (!m) continue;
      set[rel] = m.t === 'multiselect' ? { r: m.r, t: m.t, add: [], del: was.f[rel].split(QSEP).filter(Boolean).map(numId) } : { r: m.r, t: m.t, v: null };
    }
    const times = it.at && now.at !== was.at ? (TIME_REFS[it.kind] || []).map(([rel, r]) => { const m = M.find(x => x.rel === rel); return { rel, r: (m && m.r) || r, t: (m && m.t) || 'datetime', at: it.at }; }) : [];
    if (!Object.keys(set).length && !times.length) return null;
    return { root: it.root, id: it.eso, hm: it.at ? hhmm(it.at) : '', set, times };
  }
  // the ESO fields the form's own questions hold one to one
  function quickDirect() { const out = new Map(); for (const { ph, q } of quickAll()) if (q.field) for (const spec of [q.field, q.under].filter(Boolean)) { const f = quickField(spec); if (f && !out.has(f.a)) out.set(f.a, { f, q, ph }); } return out; }
  // a tapped answer that sets ESO fields, read back from them: the choice whose first field holds what the run holds; of several, the
  // one more of whose fields agree. null when the run says none of them.
  function quickAnswerOf(q, F) {
    if (q.other && ed.quick.ans[q.id] === q.other) return null; /* answered "Other": its own questions show what the run holds */
    let best = null, lead = null;
    for (const [v] of q.opts) {
      let s; try { s = q.set(v, ed.quick.ans) || []; } catch (e) { continue; }
      const real = s.map(([spec, name]) => { const f = quickField(spec), val = f ? quickValue(f, name) : null; return f && val !== null ? { f, val } : null; }).filter(Boolean);
      const hit = (x) => !!F[x.f.a] && canon(F[x.f.a].v) === canon(x.val);
      if (real.length && !lead) lead = real[0].f;
      if (!real.length || !hit(real[0])) continue;
      // (the ending) a set the run does not hold as it stands is not that ending: each disposition has to agree, and a level the run holds too
      if (q.strict && real.some(x => !hit(x) && (q.strict.includes(x.f.r) || !!F[x.f.a]))) continue;
      const score = real.filter(hit).length + (ed.quick.ans[q.id] === v ? 0.5 : 0);
      if (!best || score > best.score) best = { v, score };
    }
    if (!best && q.other && lead && F[lead.a] && canon(F[lead.a].v)) return q.other; /* dispositions no one button gives: "Other", with each as the run has it */
    return best ? best.v : null;
  }
  const quickLead = (q) => { try { for (const [v] of q.opts) for (const [spec] of (q.set(v, ed.quick.ans) || [])) { const f = quickField(spec); if (f) return f; } } catch (e) { /* asked another way */ } return null; };
  // The run as this browser knows it is taken into the form. An entry made or changed in ESO is here as it is there; one taken
  // off there is off here; a field of one of the form's own questions shows what the run holds when the run changed or the
  // form says nothing. What was changed here and not sent yet is kept (it goes with the next send), unless ESO changed the same
  // thing since: the form cannot be worked on while ESO's page is, so ESO's change is the later one.
  function quickTakeRun(r) {
    const qk = ed.quick, models = r.models || {}, keys = r.keys || {}, tr = (id) => (id != null && keys[id]) || id, have = (addr) => !!models[String(addr).split('.')[0]];
    const edited = (r.edited || []).map(a => String(a).replace(/\['([^']*)'\]/g, (m, k) => `['${tr(k)}']`));
    const built = bodyFromModels(models, edited, true).body, F = built.fields, KINDS = TIMED.concat(LISTED);
    // (a save laid over a copy that already held it can show an entry twice: one of each id is kept)
    const once = new Set(), rows = built.items.filter(x => KINDS.includes(x.kind) && !once.has(x.root + '|' + x.eso) && once.add(x.root + '|' + x.eso)), used = new Set(), whenR = whenRows();
    const partOf = (x) => { if (!TIMED.includes(x.kind)) { const pi = QPCR.findIndex(ph => ph.qs.some(q => q.entry === x.root)); return pi >= 0 ? pi : 0; } const w = x.at ? whenRowOf(whenR, x.at) : null; return w && w.L !== null ? w.pi : phaseOf('atPatient'); };
    const take = (it, row) => { it.fields = row.fields; it.findings = row.findings || []; if (row.at) { if (!it.at || Math.floor(it.at / 60000) !== Math.floor(row.at / 60000)) it.ph = partOf(row); it.at = row.at; delete it.when; } it.base = snapKey(itemSnap(row)); it.was = itemSnap(it); };
    const keyOf = (x) => { const k = ITEM_KEY[x.kind]; return k && x.fields[k] ? String(x.fields[k].v) : ''; };
    const same = (it, x) => keyOf(it) === keyOf(x) && (!TIMED.includes(x.kind) || (!!it.at && !!x.at && Math.floor(it.at / 60000) === Math.floor(x.at / 60000)));
    const keep = [];
    for (const it of ed.items) {
      if (!it.sent && it.key && KINDS.includes(it.kind) && have(it.root)) { // sent under this id by a send that did not finish (a later tab failed): it is on the run, so it is not sent twice
        const row = rows.find(x => x.root === it.root && x.eso === String(tr(it.key)) && !used.has(x));
        if (row) { used.add(row); it.sent = true; it.eso = row.eso; delete it.key; it.base = snapKey(itemSnap(row)); it.was = itemSnap(it); keep.push(it); continue; } }
      if (!it.sent || !KINDS.includes(it.kind) || !have(it.root)) { keep.push(it); continue; }
      if (it.eso) it.eso = String(tr(it.eso));
      // by its id on the run; failing that (ESO filed it under an id of its own), the one of the same thing at the same time
      const row = (it.eso && rows.find(x => x.root === it.root && x.eso === it.eso && !used.has(x))) || rows.find(x => x.root === it.root && !used.has(x) && same(it, x) && !ed.items.some(o => o !== it && o.sent && o.eso === x.eso));
      if (!row) continue; // it is no longer on the run (taken off in ESO): off the form too
      used.add(row);
      if (!it.eso || !it.base || it.eso !== row.eso) { const tied = !!it.eso; it.eso = row.eso; if (tied) { it.base = snapKey(itemSnap(row)); if (!it.was) it.was = itemSnap(it); } else take(it, row); } // one sent before the form knew its id on the run could not be changed here: the run's is what it is
      else if (it.base !== snapKey(itemSnap(row))) take(it, row); // changed in ESO since
      keep.push(it);
    }
    const goneHas = (x) => (qk.gone || []).some(g => g.root === x.root && (g.eso ? String(tr(g.eso)) === x.eso : !!keyOf(x) && String(g.id) === keyOf(x)));
    for (const row of rows) { if (used.has(row) || goneHas(row)) continue; const it = { root: row.root, kind: row.kind, r: row.r, t: row.t, fields: row.fields, findings: row.findings || [], ph: partOf(row), at: row.at || (TIMED.includes(row.kind) ? null : Date.now()), sent: true, eso: row.eso }; it.base = snapKey(itemSnap(row)); it.was = itemSnap(it); keep.push(it); }
    ed.items = keep;
    // what was to come off the run and is off it already
    qk.gone = (qk.gone || []).filter(g => !have(g.root) || rows.some(x => x.root === g.root && (g.eso ? String(tr(g.eso)) === x.eso : String(g.id) === keyOf(x))));
    // ---- the fields
    const known = qk.known = qk.known || {}, valOf = (a) => (F[a] ? canon(F[a].v) : '');
    // a tapped answer, read back from the fields it sets: where the run changed, or where nothing is answered here
    for (const { ph, q } of quickAll()) {
      if (!q.opts || !q.set || q.field || q.entry || q.multi || Array.isArray(qk.ans[q.id]) || !quickShown(ph, q)) continue;
      const lead = quickLead(q); if (!lead || !have(lead.a)) continue;
      const now = valOf(lead.a), moved = lead.a in known ? now !== known[lead.a] : false;
      if (now && (moved || (qk.ans[q.id] === undefined && !quickOffHere(lead.a)))) { const v = quickAnswerOf(q, F); if (v !== null && v !== qk.ans[q.id]) quickAnswer(q, v, true); }
      known[lead.a] = now;
    }
    // a question that is one ESO field
    for (const [a, { f, q, ph }] of quickDirect()) {
      if (!have(a)) continue;
      const now = valOf(a), moved = a in known ? now !== known[a] : false;
      if (quickShown(ph, q) && !Object.values(qk.set || {}).flat().includes(a) && (moved || (!ed.fields[a] && now && !(f.t === 'multiselect' && qk.multi && qk.multi[a]) && !quickOffHere(a)))) { /* (an all-that-apply answer that is on the run and empty here was un-picked here: that waits for the send) */ if (F[a]) { ed.fields[a] = F[a]; (qk.pushed = qk.pushed || {})[a] = canonF(F[a]); } else delete ed.fields[a]; }
      if (f.t === 'multiselect') { qk.multi = qk.multi || {}; if (F[a]) qk.multi[a] = { r: f.r, v: (Array.isArray(F[a].v) ? F[a].v : [F[a].v]).filter(v => v !== null && v !== '') }; else delete qk.multi[a]; }
      known[a] = now;
    }
    // the patient's own: name, address, date of birth, zip
    if (models.patient) {
      const raw = (o) => { const v = getAt(models.patient, o.a.slice('patient.'.length)); return v === null || v === undefined ? '' : String(v).trim(); };
      const qOf = (id) => quickAll().find(x => x.q.id === id);
      for (const id of ['pFirst', 'pLast', 'addr', 'apt']) {
        const x = qOf(id); if (!x || !x.q.own) continue; const o = OWN_PATIENT[x.q.own], now = raw(o), moved = o.a in known ? now !== known[o.a] : false;
        if (quickShown(x.ph, x.q) && (moved || (!qk.ans[id] && now && !quickOffHere(o.a))) && String(qk.ans[id] || '') !== now) quickAnswer(x.q, now || undefined);
        known[o.a] = now;
      }
      { const x = qOf('dob'), o = OWN_PATIENT.dob, t = raw(o), m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(t), i = m ? null : /^(\d{4})-(\d{2})-(\d{2})/.exec(t), v = m ? { m: String(+m[1]), d: String(+m[2]), y: m[3] } : i ? { m: String(+i[2]), d: String(+i[3]), y: i[1] } : null;
        const now = v && Number(v.y) > 1890 ? dobDone(v) : '', moved = o.a in known ? now !== known[o.a] : false;
        if (x && quickShown(x.ph, x.q) && now && (moved || (!dobDone(qk.ans.dob) && !quickOffHere(o.a))) && dobDone(qk.ans.dob) !== now) quickAnswer(x.q, v);
        known[o.a] = now; }
      { const x = qOf('zip'), o = OWN_PATIENT.zip, now = /^\d{5}/.test(raw(o)) ? raw(o).slice(0, 5) : '', moved = o.a in known ? now !== known[o.a] : false;
        if (x && quickShown(x.ph, x.q) && now && (moved || (!qk.ans.zip && !quickOffHere(o.a))) && String(qk.ans.zip || '') !== now) quickSetZip(now);
        known[o.a] = now; }
    }
    // the scene and the destination as the run holds them (CAD or ESO put them there): a hospital is asked its designation and
    // department, and what the run already holds for them is the answer here
    if (models.incident) { const inc = models.incident, T = facilityTypes || facilities || {}; qk.fac = qk.fac || {};
      for (const side of ['scene', 'destination']) {
        const pa = (inc[side] && inc[side].predefinedAddress) || {}, ty = ((side === 'scene' ? T.locationTypes : T.destinationTypes) || []).find(x => String(x.id) === String(pa.locationTypeID)), loc = pa.predefinedLocationID != null && pa.predefinedLocationID !== '' ? String(pa.predefinedLocationID) : null;
        qk.fac[side] = { loc, name: (loc && facHosp && facHosp.names && facHosp.names[loc.toLowerCase()]) || '', type: ty ? ty.name : '', hosp: !!(loc && ty && /hospital|freestanding er/i.test(ty.name)) };
        for (const what of ['desig', 'dept']) { const x = quickAll().find(y => y.q.fac && y.q.fac[0] === side && y.q.fac[1] === what), d = facDef(side, what); if (!x || !d) continue;
          const raw = pa[what === 'desig' ? 'hospitalDesignationID' : 'departmentID'], now = raw === null || raw === undefined ? '' : String(raw), moved = d.a in known ? now !== known[d.a] : false;
          const e = now ? facEntries(side, what).find(y => String(y.v).toLowerCase() === now.toLowerCase()) : null;
          if (moved || (qk.ans[x.q.id] === undefined && e)) { if (e) qk.ans[x.q.id] = e.id; else delete qk.ans[x.q.id]; }
          known[d.a] = now; } } }
    quickSettle();
    { const P = qk.pushed = qk.pushed || {}, D = qk.defs = qk.defs || {};
      for (const [a, f] of Object.entries(ed.fields)) if (f && f.r && have(a) && F[a] && canon(F[a].v) === canon(f.v)) { P[a] = canonF({ v: f.v }); D[a] = { r: f.r, t: f.t }; }
      for (const a of Object.keys(P)) if (!(a in ed.fields) && have(a) && !valOf(a) && quickWas(P[a])) delete P[a]; }
    // ---- the paperwork: one that went from here and has been deleted in ESO is off the form too, with what was read from it
    const cur = currentRun();
    if (cur && cur.attFull && Array.isArray(cur.attachments)) {
      const on = new Set(cur.attachments.map(x => String(x.itemId))), list = attIndex[qk.recordId] || [];
      const off = list.filter(d => d.sent && Array.isArray(d.ids) && d.ids.length && !d.ids.some(id => on.has(String(id))));
      if (off.length) { attIndex[qk.recordId] = list.filter(d => !off.includes(d)); for (const d of off) attThumbs.delete(d.id); aiDocsDrop(off.map(d => d.id)); attStore(); sremove(off.map(d => attKey(qk.recordId, d.id))); }
      qk.attGone = (qk.attGone || []).filter(g => on.has(String(g.itemId)));
    }
  }
  // ---- The form sends by itself (the owner, 2026-12-11: "it did not automatically put it into eso without me having to send
  // it. I thought we decided to put everything in automatically because the browser knows the last thing that was done in both").
  // A few seconds after the last change, what changed goes onto the run in the background: the fields whose value is not the
  // one last sent (`qk.pushed`), new entries that have their time and whose window is shut, changes to entries on the run,
  // what was taken off. Nothing is asked and the form stays open. Send to ESO still sends everything at once. The agency can
  // turn it off under Management (`settings.quickAuto`), and then only Send to ESO sends.
  //   An entry with no time waits for its time. A value ESO would not take is not sent again until it is changed
  //   (`qk.refusedF`, `it.bad`), so ESO is not asked the same thing every few seconds. With no signal the page side holds
  //   the changes like any save.
  const autoOn = () => settings.quickAuto !== false;
  const canonF = (f) => JSON.stringify([canon(f.v), (Array.isArray(f.del) ? f.del : []).map(String).sort(), f.clear === true]);
  // what `qk.pushed` says the run holds for a field: its value as text; null when nothing of it is there (never there, or cleared)
  const quickWas = (p) => { if (!p) return null; try { const w = JSON.parse(p); return Array.isArray(w) && w[2] !== true && w[0] ? String(w[0]) : null; } catch (e) { return null; } };
  // taken back off the form here, and still on the run: the form does not fill it in again from the run; its clear is on its way
  const quickOffHere = (a) => !!quickWas(((ed.quick && ed.quick.pushed) || {})[a]);
  const goneKey = (g) => `${g.root}|${g.eso || ''}|${g.key || ''}|${g.id == null ? '' : g.id}`;
  const quickAutoInfo = new Map(); let quickAutoTimer = null, quickAutoN = 0;
  // What a send did, put onto the form: in memory while the form is open, onto its saved copy when it is not. In place: the
  // entry windows hold on to their entry. `info` is what was sent (the ids new entries went under, the entries changed, each
  // as it was at that moment, the fields as sent); `p` is the page side's answer (what ESO refused).
  function quickApplySent(items, q, info, p) {
    const refused = (p && p.refused) || [];
    const bad = refused.map(x => /^(.*?)\.\['([^']+)'\](?:\.(.+))?$/.exec(String(x.address || ''))).filter(Boolean).map(m => ({ root: m[1], id: m[2], rel: (m[3] || '').replace(/\.\['[^']*'\]$/, '') }));
    const badAddr = new Set(refused.map(x => String(x.address || ''))), keys = new Set(info.keys || []), edits = new Set(info.edits || []), snaps = info.snaps || {}, okItems = [];
    for (const it of (items || [])) {
      const id = it.key || it.eso; if (!((it.key && keys.has(it.key)) || (it.eso && edits.has(it.eso)))) continue;
      if (bad.some(b => b.root === it.root && b.id === id && !b.rel)) { delete it.key; it.bad = snapKey(itemSnap(it)); continue; } // ESO refused the entry itself: it stays, and goes again once it is changed
      const snap = snaps[id] ? { f: { ...snaps[id].f }, g: (snaps[id].g || []).slice(), at: snaps[id].at } : itemSnap(it);
      if (it.key && keys.has(it.key)) { it.eso = it.key; delete it.key; delete it.base; delete it.bad; it.sent = true; }
      delete it.badEdit; okItems.push(`it:${it.root}:${Math.floor((it.at || 0) / 60000)}`, `${it.root}.['${it.eso}']`);
      // a value of the entry ESO refused is not on the run: taken off the entry here too when it is still what was sent
      for (const b of bad) if (b.root === it.root && b.id === id && b.rel) { if (it.fields && it.fields[b.rel] && canon(it.fields[b.rel].v) === snap.f[b.rel]) delete it.fields[b.rel]; delete snap.f[b.rel]; }
      it.was = snap;
    }
    q.pushed = q.pushed && typeof q.pushed === 'object' ? q.pushed : {}; q.refusedF = q.refusedF && typeof q.refusedF === 'object' ? q.refusedF : {};
    let took = 0;
    for (const [a, c] of Object.entries(info.fields || {})) { if (badAddr.has(a)) q.refusedF[a] = c; else { q.pushed[a] = c; delete q.refusedF[a]; took++; } }
    if (took) for (const a of Object.keys(q.refusedF)) if (!(a in (info.fields || {}))) delete q.refusedF[a]; // something else went in: what ESO would not take before is tried once more (it may have been waiting on that)
    if (info.multi) { q.multi = { ...(q.multi || {}) }; for (const [a, m] of Object.entries(info.multi)) { if (m.v.length) q.multi[a] = m; else delete q.multi[a]; } }
    { const sent = new Set(info.gone || []), still = new Set(refused.filter(x => x.name === 'Taking an entry off the run').map(x => String(x.address || '')));
      q.gone = (q.gone || []).filter(g => !sent.has(goneKey(g)) || (g.eso && still.has(`${g.root}.['${g.eso}']`))).map(g => (g.eso && still.has(`${g.root}.['${g.eso}']`) ? { ...g, bad: true } : g)); }
    if (info.extra) q.fsExtra = [];
    if (info.protocolAge != null) q.pushedAge = info.protocolAge;
    if (info.place) q.pushedPlace = JSON.stringify(info.place);
    // the list of what ESO would not take: a line goes when its field or its entry has gone in since
    q.refusedSay = (q.refusedSay || []).map(x => (typeof x === 'string' ? { k: '', t: x } : x)).filter(x => !(x.k && (x.k in (info.fields || {}) && !badAddr.has(x.k))) && !okItems.some(k => x.k === k || (x.k && x.k.startsWith(k + '.'))) && !refused.some(r => String(r.address || '') === x.k))
      .concat(refused.map(r => ({ k: String(r.address || ''), t: `${r.name} (${r.scope} tab): ${String(r.error || '').slice(0, 160)}` }))).slice(-8);
    q.sentAt = Date.now();
  }
  // what a send carries, made ready the way ESO takes it: an assessment's areas completed, the blanks of a text filled
  function quickFinish(body, run) {
    for (const it of body.items) if (it.kind === 'assessment') it.findings = axComplete(it.findings);
    const blank = (f) => f && f.t === 'string' && typeof f.v === 'string' ? { ...f, v: fillBlanks(f.v, run) } : f;
    for (const a of Object.keys(body.fields)) body.fields[a] = blank(body.fields[a]);
    for (const it of body.items) { it.fields = { ...it.fields }; for (const k of Object.keys(it.fields)) it.fields[k] = blank(it.fields[k]); }
    for (const e of (body.edits || [])) for (const k of Object.keys(e.set)) e.set[k] = e.set[k].t === 'string' && typeof e.set[k].v === 'string' ? { ...e.set[k], v: fillBlanks(e.set[k].v, run) } : e.set[k];
    return body;
  }
  // what a send is remembered by, for `quickApplySent`
  function quickSendInfo(recordId, body, remove, extra, protocolAge, place, canonOf) {
    const snaps = {}; for (const it of ed.items) { if (it.key && body.items.some(x => x.key === it.key)) snaps[it.key] = itemSnap(it); else if (it.eso && (body.edits || []).some(e => e.id === it.eso)) snaps[it.eso] = itemSnap(it); }
    return { recordId, keys: body.items.map(it => it.key).filter(Boolean), edits: (body.edits || []).map(e => e.id), snaps, fields: canonOf, gone: remove.map(goneKey), extra: extra.length, protocolAge, place,
      multi: Object.fromEntries(Object.entries(body.fields).filter(([, f]) => f && f.t === 'multiselect' && f.r).map(([a, f]) => [a, { r: f.r, v: (Array.isArray(f.v) ? f.v : [f.v]).filter(v => v !== null && v !== '') }])) };
  }
  // what has changed since the last send and can go now; null when nothing has
  // What goes to the run beside the fields and is not there yet: the Adult or Child of every protocol on the run (an answer that
  // sets nothing by itself: it is a part of each protocol), and the place the zip code names. The automatic send and the button
  // both go by this, so a change to one of them alone is sent and the button waits on it (0.20.13).
  function quickBeside() {
    const qk = ed.quick, pa = quickProtocolAge(), age = pa && pa.e ? pa.e.id : null, protocolAge = age != null && qk.pushedAge !== age ? age : null;
    const zq = quickAll().find(x => x.q.zip), zip = zq && quickShown(zq.ph, zq.q) ? String(qk.ans.zip || '') : '', pl = zip.length === 5 ? qk.ans.place || null : null, place = pl && JSON.stringify(pl) !== qk.pushedPlace ? pl : null;
    return { protocolAge, place };
  }
  function quickAutoBody() {
    const qk = ed.quick, run = currentRun(), openIt = qk.modal && qk.modal.item != null ? ed.items[qk.modal.item] : null;
    const ready = (it) => it !== openIt && !quickEmpty(it) && !utoSet(ed.fields, it.root) && (!TIMED.includes(it.kind) || !!it.at) && !(it.bad && it.bad === snapKey(itemSnap(it)));
    const replaced = ed.items.filter(it => ready(it) && quickReplaces(it)), go = new Set();
    for (const it of ed.items) if ((!it.sent || replaced.includes(it)) && ready(it)) { if (!it.key) it.key = newKey(); go.add(it.key); }
    const b = quickBody();
    b.items = b.items.filter(x => x.key && go.has(x.key));
    b.edits = (b.edits || []).filter(e => { if (openIt && openIt.eso === e.id) return false; const it = ed.items.find(x => x.eso === e.id); return !(it && it.badEdit && it.badEdit === snapKey(itemSnap(it))); });
    const pushed = qk.pushed || {}, refusedF = qk.refusedF || {}, fields = {}, canonOf = {};
    for (const [a, f] of Object.entries(b.fields)) { const c = canonF(f); if (pushed[a] !== c && refusedF[a] !== c) { fields[a] = f; canonOf[a] = c; } }
    b.fields = fields;
    const remove = (qk.gone || []).filter(g => !g.bad).concat(replaced.filter(it => it.eso).map(it => ({ root: it.root, kind: it.kind, r: it.r || rootRef(it.root), t: it.t || rootType(it.kind), eso: it.eso, n: '' })));
    const extra = (qk.fsExtra || []).slice();
    const { protocolAge, place } = quickBeside();
    if (!Object.keys(fields).length && !b.items.length && !b.edits.length && !remove.length && !extra.length && protocolAge == null && !place) return null;
    const info = quickSendInfo(qk.recordId, b, remove, extra, protocolAge, place, canonOf);
    return { body: quickFinish(b, run), remove, extra, protocolAge, place, info };
  }
  // The Send to ESO button says how it stands (the owner, 2026-12-11): yellow "Send to ESO" while something on the form is not
  // on the run yet (an answer, an entry, a change, a removal, paperwork), blue "✓ Sent to ESO" once everything is, and yellow
  // again the moment something is entered. Red when ESO would not take something, so that is not hidden. Pressing it still
  // sends everything at once.
  function quickPending() {
    const qk = ed.quick; let b; try { b = quickBody(); } catch (e) { return true; }
    const pushed = qk.pushed || {}, refusedF = qk.refusedF || {};
    if (Object.entries(b.fields).some(([a, f]) => { const c = canonF(f); return pushed[a] !== c && refusedF[a] !== c; })) return true;
    if (b.items.some(x => !(x.bad && x.bad === snapKey(itemSnap(x))) && !(autoOn() && TIMED.includes(x.kind) && !x.at))) return true; /* one with no time cannot go by itself: said at the top (`quickHeld`), not by a button that stays yellow */
    if ((b.edits || []).some(e => { const it = ed.items.find(x => x.eso === e.id); return !(it && it.badEdit && it.badEdit === snapKey(itemSnap(it))); })) return true;
    if ((qk.gone || []).some(g => !g.bad) || (qk.fsExtra || []).length || (qk.attGone || []).length) return true;
    try { const x = quickBeside(); if (x.protocolAge != null || x.place) return true; } catch (e) { /* ESO's lists not seen yet: nothing beside the fields to wait on */ }
    return attOf(qk.recordId).some(d => !d.sent || d.off);
  }
  const SEND_LOOK = { send: 'background:#facc15;color:#111;border-color:#eab308', sending: 'background:#facc15;color:#111;border-color:#eab308', sent: 'background:#1d4ed8;color:#fff;border-color:#1d4ed8', refused: 'background:#dc2626;color:#fff;border-color:#dc2626' };
  const SEND_BASE = 'font-weight:700;min-width:9.4em;text-align:center;'; /* one width whatever it says: the things beside it do not shift when it changes */
  function quickSendState() {
    const qk = ed.quick;
    if (qk.autoBusy) return ['sending', 'Sending…'];
    if (quickPending()) return ['send', 'Send to ESO'];
    if ((qk.refusedSay || []).length) return ['refused', `ESO would not take ${qk.refusedSay.length}`];
    return qk.sentAt || Object.keys(qk.pushed || {}).length ? ['sent', '✓ Sent to ESO'] : ['send', 'Send to ESO'];
  }
  const quickSendBtn = (extra, attrs) => { const [st, label] = quickSendState(); return `<button class="tb" data-qact="send" data-state="${st}" data-look="${esc(extra || '')}" style="${SEND_LOOK[st]};${SEND_BASE}${extra || ''}" ${attrs || ''}${st === 'refused' ? ' title="See the end of the form for what ESO would not take"' : ''}>${esc(label)}</button>`; };
  // What is not on the run and will not go as it stands, each with why (the owner, 2026-12-14: "they may think it is sent when it
  // isn't"): an entry with no time yet (sending by itself leaves it until it has one), and what ESO would not take. Said in a
  // strip at the very top of the form, above every button; a line of an entry opens it.
  function quickHeld() {
    const qk = ed.quick, out = [];
    if (autoOn()) { const openIt = qk.modal && qk.modal.item != null ? ed.items[qk.modal.item] : null, rows = whenRows(true);
      ed.items.forEach((it, i) => { if (it === openIt || it.sent || it.at || !TIMED.includes(it.kind) || quickEmpty(it) || utoSet(ed.fields, it.root)) return;
        const r = it.when ? rows.find(x => x.k === it.when.k) : null;
        out.push({ i, t: quickName(it), why: r ? `it needs a time first. It is set ${it.when.m} min after ${r.k === 'dest' ? 'arriving at the destination' : r.from}, and that time is not on the run yet` : 'it needs a time first' }); }); }
    for (const x of (qk.refusedSay || [])) out.push({ t: typeof x === 'string' ? x : x.t });
    // paperwork that was tried and is not on the run: named, with what was said of it (0.20.11: it kept the button at "Send to
    // ESO" with nothing on the form saying why)
    for (const d of attOf(qk.recordId)) if (!d.sent && d.error) out.push({ t: `${d.type} (attachment)`, why: String(d.error).replace(/\.+$/, '') });
    return out;
  }
  function quickHeldHtml() {
    const h = quickHeld(); if (!h.length) return '';
    const line = (x) => x.i != null ? `<div data-heldline style="margin-top:2px"><b>${esc(x.t)}</b>: ${esc(x.why)}. <button type="button" data-heldopen="${x.i}" style="border:1px solid #b45309;background:#fff;color:#78350f;border-radius:8px;padding:2px 10px;font:inherit;font-weight:700;cursor:pointer">Open it</button></div>` : x.why ? `<div data-heldline style="margin-top:2px"><b>${esc(x.t)}</b>: ${esc(x.why)}.</div>` : `<div data-heldline style="margin-top:2px">ESO would not take <b>${esc(x.t)}</b></div>`;
    return `<b>⚠ Not sent to ESO:</b>${h.slice(0, 5).map(line).join('')}${h.length > 5 ? `<div>and ${h.length - 5} more</div>` : ''}`;
  }
  function quickHeldPaint() {
    if (!ed || !ed.quick || !tplWin) return; const el = tplWin.querySelector('[data-qheld]'); if (!el) return;
    const h = quickHeldHtml(); if (el._h === h) return;
    el._h = h; el.innerHTML = h; el.style.display = h ? 'block' : 'none';
    el.querySelectorAll('[data-heldopen]').forEach(b => b.addEventListener('click', () => { if (!ed || !ed.quick) return; ed.quick.modal = { item: Number(b.dataset.heldopen) }; renderEditor(); }));
  }
  // Delete, asked first (the owner, 2026-12-14): an entry is only taken off once "Delete" is pressed in the popup
  function quickAskHtml() {
    const a = ed.quick.ask, it = a && a.del != null ? ed.items[a.del] : null; if (!it) return '';
    return `<div data-qask style="position:absolute;inset:0;z-index:30;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:20px 12px"><div style="background:#fff;border-radius:14px;max-width:480px;width:100%;padding:18px 20px;box-sizing:border-box">
      <div style="font-size:19px;font-weight:800;margin-bottom:6px">Delete ${esc(quickName(it))}${it.at ? ' · ' + esc(hhmm(it.at)) : ''}?</div>
      <div style="font-size:16px;margin-bottom:16px">Are you sure you want to delete it? What is in it will be lost.${it.sent && it.eso ? ' It is on the run in ESO and comes off there too.' : ''}</div>
      <div style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap"><button type="button" class="tb sec" data-askno>Keep it</button><button type="button" class="tb" data-askyes style="background:#dc2626;color:#fff">Delete</button></div></div></div>`;
  }
  function quickDeleteItem(i) {
    const qk = ed.quick, it = ed.items[i]; qk.ask = null; if (!it) return;
    if (it.sent && it.eso) (qk.gone = qk.gone || []).push({ root: it.root, kind: it.kind, r: it.r || rootRef(it.root), t: it.t || rootType(it.kind), eso: it.eso, n: `${quickName(it)}${it.at ? ' ' + hhmm(it.at) : ''}` });
    ed.items.splice(i, 1); qk.modal = null; qk.feedPad = null;
  }
  function quickAutoSay() {
    if (!ed || !ed.quick || !tplWin) return;
    quickHeldPaint();
    const [st, label] = quickSendState();
    tplWin.querySelectorAll('[data-qact=send]').forEach(b => { if (b.dataset.state === st && b.textContent === label) return; b.dataset.state = st; b.textContent = label; b.style.cssText = `${SEND_LOOK[st]};${SEND_BASE}${b.dataset.look || ''}`; });
  }
  function quickAutoKick() { if (!autoOn() || !ed || !ed.quick) return; clearTimeout(quickAutoTimer); quickAutoTimer = setTimeout(() => { quickAutoPush().catch(() => {}); }, 3500); }
  async function quickAutoPush() {
    clearTimeout(quickAutoTimer); quickAutoTimer = null;
    if (!ed || !ed.quick || !autoOn() || off() || !featureOn('quickPcr')) return false;
    const qk = ed.quick, run = currentRun();
    if (!run || run.recordId !== qk.recordId || run.locked || qk.autoBusy || tplFilling) return false;
    { const wait = qk.autoFailWait || 45000; if (qk.autoFailAt && Date.now() - qk.autoFailAt < wait) { quickAutoTimer = setTimeout(() => { quickAutoPush().catch(() => {}); }, wait + 500 - (Date.now() - qk.autoFailAt)); return false; } }
    const x = quickAutoBody(); if (!x) { quickAutoSay(); return false; }
    const id = `a${++quickAutoN}${Date.now().toString(36)}`;
    quickAutoInfo.set(id, x.info); qk.autoBusy = id; quickAutoSay();
    await quickSave(); // the ids the new entries go under are kept before they go
    toPage('action', { name: 'fillTemplate', recordId: x.info.recordId, body: x.body, tplName: 'Quick PCR', tplId: null, items: true, place: x.place || null, extra: x.extra, protocolAge: x.protocolAge, remove: x.remove, auto: id });
    setTimeout(() => { if (!quickAutoInfo.has(id)) return; quickAutoInfo.delete(id); if (ed && ed.quick && ed.quick.autoBusy === id) { ed.quick.autoBusy = null; ed.quick.autoFailAt = Date.now(); quickAutoSay(); quickAutoKick(); } }, 180000); // no answer from the page side
    return true;
  }
  // before the form is shut (Close, Pull CAD, Send to ESO): a send under way is waited for, then what is left goes
  async function quickAutoFlush() {
    if (!ed || !ed.quick || !autoOn()) return;
    const mine = ed.quick, t0 = Date.now();
    while (ed && ed.quick === mine && mine.autoBusy && Date.now() - t0 < 10000) await new Promise(r => setTimeout(r, 150));
    return ed && ed.quick === mine ? quickAutoPush() : false;
  }
  async function onAutoFilled(p) {
    const info = quickAutoInfo.get(p.auto); if (!info) return; quickAutoInfo.delete(p.auto);
    if (ed && ed.quick && ed.quick.recordId === info.recordId) {
      const qk = ed.quick; if (qk.autoBusy === p.auto) qk.autoBusy = null;
      const said = (qk.refusedSay || []).length;
      if (p.ok) { quickApplySent(ed.items, qk, info, p); qk.autoFailAt = 0; qk.autoFailSig = null; qk.autoAny = true; }
      else {
        // ESO refused a whole tab (it gave no reason for one thing, or it is failing): tried once more a few seconds on. The same
        // change refused twice is ESO's answer: what was for that tab is left out, said on the review, and not asked again
        // until it is changed. Anything else (no answer, the run not found) is tried again later.
        const m = /^ESO refused the (\w+) tab: (HTTP \d+)/.exec(p.error || ''), sig = JSON.stringify([Object.keys(info.fields || {}).sort(), info.keys || [], info.edits || []]);
        if (m && qk.autoFailSig === sig) {
          const sc = m[1], say = [];
          qk.refusedF = qk.refusedF || {};
          for (const [a, c] of Object.entries(info.fields || {})) if (a.split('.')[0] === sc) { qk.refusedF[a] = c; const f = (catalog.fields || []).find(x => x.a === a); say.push({ k: a, t: `${f ? f.n : a.split('.').pop()} (${sc} tab): ${m[2]}` }); }
          for (const it of ed.items) { if (it.root.split('.')[0] !== sc) continue;
            if (it.key && (info.keys || []).includes(it.key)) { it.bad = snapKey(itemSnap(it)); delete it.key; say.push({ k: `it:${it.root}:${Math.floor((it.at || 0) / 60000)}`, t: `${quickName(it)}${it.at ? ' ' + hhmm(it.at) : ''} (${sc} tab): ${m[2]}` }); }
            else if (it.eso && (info.edits || []).includes(it.eso)) { it.badEdit = snapKey(itemSnap(it)); say.push({ k: `${it.root}.['${it.eso}']`, t: `The change to ${quickName(it)}${it.at ? ' ' + hhmm(it.at) : ''} (${sc} tab): ${m[2]}` }); } }
          qk.refusedSay = (qk.refusedSay || []).filter(x => !say.some(y => y.k === x.k)).concat(say).slice(-8); qk.autoFailSig = null; qk.autoFailAt = 0;
        } else { qk.autoFailSig = m ? sig : null; qk.autoFailAt = Date.now(); qk.autoFailWait = m ? 6000 : 45000; }
      }
      quickAutoSay(); await quickSave(); // (the save looks for what changed meanwhile)
      // something ESO would not take is shown at once, unless the medic is in the middle of typing or in an entry's window
      if ((qk.refusedSay || []).length !== said && tplWin && ed && ed.quick === qk && !qk.modal) { const a = shadow && shadow.activeElement; if (!a || !/^(INPUT|TEXTAREA)$/.test(a.tagName)) renderEditor(); }
    } else {
      if (p.ok) { const key = 'qpcr:' + info.recordId, d = (await sget(key))[key]; if (d) { quickApplySent(d.items, d, info, p); await sset({ [key]: d }); } }
      const run = currentRun(); if (run && run.recordId === info.recordId && !tplWin) reReadOpenTab().catch(() => {}); // ESO's own page shows what went
    }
  }
  // ---- Call times from the call log (the owner, 2026-12-11: "even if they don't pull the cad, it's a no matter because when a new
  // time goes in, eso save pulls in and puts it in from the database rather than the cad pull"). The agency's call log (the
  // dispatchers' own table, `call_log_entries`) holds each call's times. While a run is open in ESO, unlocked, its times are
  // read from the call log every half minute and what is new is written onto the run, as the Quick PCR writes a time.
  //   ONLY the call whose run number IS the run's incident number ("it doesn't push unless the run number matches the incident
  //   number in eso"); two calls under one number are nobody's.
  //   dispatched → PSAP call, call received and dispatched; en route, on scene, transport → left scene, destination → at
  //   destination, ten eight → call closed (his words: "transport is depart scene, ignore returning that's just for dispatchers, ten eight
  //   is call closed").
  //   A time the run does not have is written. A time ESO Save wrote is written again when the call log changes it. A time that
  //   is on the run from anywhere else (typed in ESO, a CAD pull) and differs is LEFT ALONE, and the log says so once.
  //   The call log keeps one date and clock times: a time more than six hours before the one ahead of it is the next day's.
  // The dispatched time is ESO's PSAP call, call received and dispatched alike (the owner, 2026-12-11: "dispatched should be pulled
  // for all three"; ESO's own advice to the agency, because a scheduled call's notified time is days before it is run and made
  // calls look days long). The call log's notified time goes nowhere.
  const CAD_MAP = [['dispatched', ['psapCall', 'callReceived', 'dispatched']], ['enroute', ['enRoute']], ['onscene', ['onScene']], ['transport', ['departScene']], ['destination', ['atDestination']], ['teneight', ['callClosed']]];
  const cadWait = new Map(); let cadBusy = false, cadSeenRun = null, cadStale = null; // (`lastInputAt`: the last time ESO's own page was touched)
  // does the agency's CAD feed to ESO send facilities at all (the website's ESO Sync setting)? Asked every ten minutes at most.
  let cadFacAt = 0, cadFacOn = false;
  async function cadSendsFacilities() {
    if (Date.now() - cadFacAt < 600000) return cadFacOn;
    const r = await agencyGet('eso_sync_settings?id=eq.1&select=send_facilities'); // (a failure is the caller's to say: it is not taken for "no")
    cadFacOn = !!(r && r[0] && r[0].send_facilities); cadFacAt = Date.now();
    return cadFacOn;
  }
  async function cadTimesCheck() {
    if (cadBusy || off() || !featureOn('cadTimes') || !catalog || !lastStatus || !lastStatus.online || lastStatus.loggedOut || tplFilling) return;
    const run = currentRun(); if (!run || run.locked || !String(run.incidentNumber || '').trim()) return;
    cadBusy = true;
    try {
      const inc = String(run.incidentNumber).trim();
      const rows = await agencyGet(`call_log_entries?runnumber=eq.${encodeURIComponent(inc)}&select=id,runnumber,date,dispatched,enroute,onscene,transport,destination,teneight,sendingfacilityid,receivingfacilityid&limit=3`);
      const hit = (rows || []).filter(r => String(r.runnumber || '').trim() === inc);
      if (hit.length !== 1) return; // no call under that number, or more than one: not this run's for certain
      const row = hit[0], T = ownTimes(), key = 'cadt:' + run.recordId, mem = (await sget(key))[key] || { wrote: {}, said: {} }, cur = run.times || {};
      const hmOf = (v) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(v || '')); return m ? `${two(Number(m[1]))}:${m[2]}` : ''; }, mins = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
      const dayOf = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; }, mdyOfDay = (d) => `${two(d.getMonth() + 1)}/${two(d.getDate())}/${d.getFullYear()}`;
      const base = dayOf(row.date); if (!base) return;
      const fields = {}, going = {}, names = []; let prev = null, add = 0, changed = false;
      for (const [col, into] of CAD_MAP) {
        const hm = hmOf(row[col]); if (!hm) continue;
        if (prev !== null && mins(hm) < prev - 360) add++; prev = mins(hm);
        const day = new Date(base.getFullYear(), base.getMonth(), base.getDate() + add);
        for (const name of into) {
        const tn = name + 'Time', tf = T[tn], df = T[name + 'Date']; if (!tf) continue;
        const have = cur[tn] || '', last = mem.wrote[tn];
        if (have === hm) { if (mem.wrote[tn] !== hm && last !== undefined) { mem.wrote[tn] = hm; changed = true; } continue; }
        if (have && !(last && have === last)) { // on the run from somewhere else, and different: left alone, said once
          const sig = `${have}|${hm}`; if (mem.said[tn] !== sig) { mem.said[tn] = sig; changed = true; toPage('action', { name: 'note', recordId: run.recordId, msg: `Call log times: the call log has ${name.replace(/([A-Z])/g, ' $1').toLowerCase()} at ${hm}; the run has ${have}, which ESO Save did not put there. Left as it is.`, level: 'warn' }); }
          continue; }
        fields[tf.a] = { r: tf.r, t: tf.t, v: tf.t === 'datetime' ? `${mdyOfDay(day)} ${hm}:00` : `01/01/1890 ${hm}:00` };
        if (df) fields[df.a] = { r: df.r, t: df.t, v: `${mdyOfDay(day)} 00:00:00` };
        going[tn] = { hm, a: tf.a }; names.push(`${name.replace(/([A-Z])/g, ' $1').toLowerCase()} ${hm}`);
        }
      }
      // ---- The scene and the destination, the same as the website's CAD feed gives ESO (the owner, 2026-12-11: "should be the same
      // pull that we are doing for eso ... the destination doesn't go in since eso doesn't reveal it without your disposition").
      // The call's sending and receiving facility, when the agency's CAD feed sends facilities at all (`eso_sync_settings`), are
      // ESO's own saved facilities: found by the code the website keeps for each (`facilities.eso_code`), else by the same name.
      // The destination waits until the run has a disposition, because ESO takes none before; then it goes by itself, which
      // ESO's own CAD pull does not do without being pulled again. A place that is on the run from anywhere else is left alone.
      const places = [];
      try {
        const wantFac = [['scene', row.sendingfacilityid], ['destination', row.receivingfacilityid]].filter(([side, fid]) => fid && mem[side + 'Fac'] !== String(fid));
        if (wantFac.length && facilities && (facilities.items || []).length && await cadSendsFacilities()) {
          const r = await pageAsk('knownModels', { recordId: run.recordId }, 8000), inc = r && r.ok && r.models && r.models.incident;
          const fr = inc ? await agencyGet(`facilities?id=in.(${wantFac.map(([, fid]) => encodeURIComponent(fid)).join(',')})&select=id,name,eso_code`) : [];
          const key2 = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
          for (const [side, fid] of (inc ? wantFac : [])) {
            const f = (fr || []).find(x => String(x.id) === String(fid)); if (!f) continue;
            const code = String(f.eso_code || '').trim(), byCode = code ? facilities.items.filter(x => (x.codes || []).includes(code)) : [], byName = facilities.items.filter(x => key2(x.name) === key2(f.name));
            const loc = byCode.length === 1 ? byCode[0] : byName.length === 1 ? byName[0] : null; // one of ESO's saved facilities for certain, or none
            if (!loc) { if (mem.said[side] !== String(fid)) { mem.said[side] = String(fid); changed = true; toPage('action', { name: 'note', recordId: run.recordId, msg: `Call log: the ${side} (${f.name || 'a facility'}) is not one of ESO's saved facilities by its code or its name. Not put on the run.`, level: 'warn' }); } continue; }
            const pa = (inc[side] && inc[side].predefinedAddress) || {}, ma = (inc[side] && inc[side].manualAddress) || {};
            const has = pa.predefinedLocationID != null && pa.predefinedLocationID !== '', typed = !!(ma.address1 || ma.locationName);
            if (has && String(pa.predefinedLocationID).toLowerCase() === String(loc.id).toLowerCase()) { mem[side + 'Fac'] = String(fid); mem[side + 'Loc'] = String(loc.id); changed = true; continue; } // it is there already
            if ((has && String(pa.predefinedLocationID).toLowerCase() !== String(mem[side + 'Loc'] || '').toLowerCase()) || (!has && typed)) { // on the run from somewhere else: left alone, said once
              mem[side + 'Fac'] = String(fid); changed = true; toPage('action', { name: 'note', recordId: run.recordId, msg: `Call log: the ${side} is ${loc.name}; the run has another one, which ESO Save did not put there. Left as it is.`, level: 'warn' }); continue; }
            if (side === 'destination') { const d = inc.disposition || {}; if (d.unitDispositionItemID == null && d.transportDispositionItemID == null && d.patientEvaluationCareDispositionItemID == null) continue; } // ESO takes no destination before the disposition: it waits
            const T2 = facilityTypes || facilities || {}, type = side === 'scene' ? loc.typeId : ((T2.destinationTypes || []).find(x => String(x.locationTypeId) === String(loc.typeId)) || {}).id;
            if (type == null) continue;
            const base2 = `incident.${side}.predefinedAddress`, R = side === 'scene' ? ['DISPATCHPREDEFINEDLOCATIONTYPEID', 'DISPATCHPREDEFINEDLOCATIONID'] : ['DESTINATIONPREDEFINEDLOCATIONTYPEID', 'DESTINATIONPREDEFINEDLOCATIONID']; // as ESO's own screen saves them (recorded)
            fields[`${base2}.locationTypeID`] = { r: R[0], t: 'singleselect', v: type };
            fields[`${base2}.predefinedLocationID`] = { r: R[1], t: 'singleselect', v: loc.id };
            places.push({ side, fid: String(fid), loc: String(loc.id), a: `${base2}.predefinedLocationID`, name: loc.name }); names.push(`${side} ${loc.name}`);
          }
        }
      } catch (e) { const why = String(e && e.message || e).slice(0, 160); if (mem.said.facErr !== why) { mem.said.facErr = why; changed = true; toPage('action', { name: 'note', recordId: run.recordId, msg: `Call log: the scene and destination could not be looked at (${why}). The times still go; it is tried again in half a minute.`, level: 'warn' }); } }
      if (!Object.keys(fields).length) { if (changed) await sset({ [key]: mem }); return; }
      const now = currentRun(); if (!now || now.recordId !== run.recordId || now.locked || String(now.incidentNumber || '').trim() !== inc) return; // still that run, under that number
      const id = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const done = new Promise(res => { cadWait.set(id, res); setTimeout(() => { if (cadWait.delete(id)) res(null); }, 60000); });
      toPage('action', { name: 'fillTemplate', recordId: run.recordId, body: { v: 1, fields, items: [] }, tplName: 'Call log times', tplId: null, items: false, auto: id });
      const p = await done;
      if (!p || !p.ok) return;
      const bad = new Set((p.refused || []).map(x => String(x.address || '')));
      for (const [tn, g] of Object.entries(going)) if (!bad.has(g.a)) mem.wrote[tn] = g.hm;
      for (const x of places) if (!bad.has(x.a)) { mem[x.side + 'Fac'] = x.fid; mem[x.side + 'Loc'] = x.loc; }
      await sset({ [key]: mem });
      toPage('action', { name: 'note', recordId: run.recordId, msg: `From the call log, put on the run${p.held ? ' (held until ESO answers)' : ''}: ${names.join(', ')}.`, level: 'info' });
      cadStale = { id: run.recordId, names, at: Date.now() };
      // the Quick PCR shows them at once, unless the medic is typing or in an entry's window
      if (tplWin && ed && ed.quick && ed.quick.recordId === run.recordId && !ed.quick.modal) { const a = shadow && shadow.activeElement; if (!a || !/^(INPUT|TEXTAREA)$/.test(a.tagName)) renderEditor(); }
    } catch (e) { /* no signal, or the table is away: looked at again in half a minute */ } finally { cadBusy = false; cadTimesShow(); }
  }
  // ESO's own page (the owner, 2026-12-11): on any tab but Incident nothing is seen and nothing moves. On the Incident tab, with the
  // Quick PCR shut, the tab is read again so it shows the times, and a notice says "ESO Save Auto Pulled CAD" (a tap puts it
  // away). It waits for a three-second pause, so it never lands in the middle of a keystroke.
  function cadTimesShow() {
    const st = cadStale; if (!st) return;
    const s = lastStatus;
    if (!s || s.currentRecordId !== st.id || Date.now() - st.at > 120000) { cadStale = null; return; }
    if (tplWin) return; // the Quick PCR is open: it shows them itself, and the tab is read again when it is shut
    if (!(s.lastView && s.lastView.recordId === st.id && s.lastView.view === 'Incident')) { cadStale = null; return; } // another tab: silent
    if (Date.now() - lastInputAt < 3000) { setTimeout(cadTimesShow, 1500); return; }
    cadStale = null;
    reReadOpenTab().catch(() => {}).then(() => notice('ESO Save Auto Pulled CAD', `From the call log: ${st.names.join(', ')}.`, 6000));
  }
  setInterval(() => { cadTimesCheck(); }, 30000);
  // the paperwork goes by itself too: when the Attachments page is left and when the form is shut
  function quickAttAuto(recordId) { if (!autoOn() || !recordId) return; quickAttSend(recordId).then(() => quickAttOff(recordId)).catch(() => { /* it stays queued */ }); }
  function quickBody() {
    const fields = {}; for (const [a, f] of Object.entries(ed.fields)) if (fieldShown(a, ed.fields)) fields[a] = f;
    // an all-that-apply answer that went to ESO and has been un-picked since: ESO's own delete of that choice goes with the send,
    // or the run keeps what the form no longer says
    for (const [a, was] of Object.entries((ed.quick && ed.quick.multi) || {})) { const cur = fields[a] && Array.isArray(fields[a].v) ? fields[a].v.map(String) : [], del = (was.v || []).filter(v => !cur.includes(String(v)));
      if (del.length && !lockedHere(a)) fields[a] = { ...(fields[a] || { r: was.r, t: 'multiselect', v: [] }), del }; }
    const items = ed.items.filter(it => (!it.sent || quickReplaces(it)) && !quickEmpty(it) && !utoSet(ed.fields, it.root)).map(it => { const { _open, _cat, sent, ph, alert, ui, eso, was, base, ...rest } = it; return rest; });
    const edits = ed.items.filter(it => itemChanged(it) && !quickReplaces(it)).map(quickEditOf).filter(Boolean);
    { // the weight in pounds and in kilograms, the height in feet and inches, in inches and in centimetres: each as ESO's own screen
      // would save it, and each marked an estimate (the owner: it always is)
      const A = ed.quick.ans, put = (ref, v) => { const f = quickField(ref); if (f) fields[f.a] = { r: f.r, t: f.t, v }; }, r1 = (x) => Math.round(x * 10) / 10;
      const on = (id) => quickAll().some(({ ph, q }) => q.id === id && quickShown(ph, q));
      if (on('necessity') && quickJustification()) put('BILLINGJUSTIFICATIONFORTRANSFER', quickJustification());
      if (on('weight') && A.weight && Number(A.weight) > 0) { const kg = A.weightUnit === 'kg'; const lb = kg ? r1(Number(A.weight) * 2.20462) : Number(A.weight), k = kg ? Number(A.weight) : r1(Number(A.weight) / 2.20462); put('PATIENTWEIGHT', String(lb)); put('PATIENTWEIGHTISESTIMATED', true); } // the kilograms are ESO's own to work out (refused, seen 2026-12-04)
      if (on('height') && A.height && A.height.ft && A.height.in !== undefined && A.height.in !== null) { const ft = Number(A.height.ft), inch = Number(A.height.in), tot = ft * 12 + inch; put('HEIGHTTOTALIN', String(tot)); /* the feet and the inches are ESO's own to work out (refused) */ put('HEIGHTCM', String(r1(tot * 2.54))); put('HEIGHTISESTIMATED', true); } }
    quickProtocolAges();
    // the LAMS is done with the FAST: its time is the FAST's. Its score is ESO's own to work out (refused, seen 2026-12-04)
    { const lt = quickField('LAMSTIMEPERFORMEDDATETIME'), ft = quickField('FASTTIMEPERFORMEDDATETIME');
      if (lamsScore() !== null && lt && ft && ed.fields[ft.a]) fields[lt.a] = { r: lt.r, t: lt.t, v: ed.fields[ft.a].v }; }
    const body = onlyOffered({ v: 1, fields, items });
    Object.assign(body.fields, quickOwnFields());
    body.edits = edits; // changes to entries already on the run
    // (0.20.12; the owner, 2026-12-16: "we are not sending the changes, at least not the ones that are from taking something out
    // ... that should have always been how it worked"). An answer that is on the run from this form (`qk.pushed`: sent from here,
    // or read from the run and the same here) and is on the form no longer goes as ESO's own clear of that kind of field; an
    // all-that-apply one as the delete of each choice. Not one the agency locked, not one only hidden here by another field
    // (`fieldShown`: ESO hides it the same way), and not one ESO has emptied itself.
    { const qk = ed.quick, P = qk.pushed || {}, D = qk.defs = qk.defs || {};
      for (const [a, f] of Object.entries(body.fields)) if (f && f.r) D[a] = { r: f.r, t: f.t };
      for (const a of Object.keys(P)) {
        if (a in body.fields || a in ed.fields || lockedHere(a)) continue;
        const was = quickWas(P[a]); if (!was) continue;
        const c = D[a] ? null : (catalog.fields || []).find(f => !f.i && f.a === a), d = D[a] || (c ? { r: c.r, t: c.t } : null); if (!d || !d.r) continue;
        body.fields[a] = d.t === 'multiselect' ? { r: d.r, t: d.t, v: [], del: was.split(QSEP).filter(Boolean) } : { r: d.r, t: d.t, v: null, clear: true };
      } }
    return body;
  }
  function quickFrame(content, tabs, modal) {
    const qk = ed.quick, ph = QPCR[qk.step];
    return `<div data-qheld style="display:none;background:#fef3c7;border-bottom:2px solid #f59e0b;color:#78350f;padding:8px 16px;font-size:15px"></div><div class="tophead"><h1>Quick PCR${qk.incident ? ' · ' + esc(qk.incident) : ''}</h1><button class="tb sec" data-qact="use">Use a template</button><button class="tb sec" data-qact="astpl">Save as template</button>${isAdmin() ? '<button class="tb sec" data-qact="test" title="Fill the form for a kind of call, to test it">Test call</button>' : ''}${quickSendBtn()}<button class="tb sec" data-qact="close">Close</button></div>
      <div class="qhead"><div class="qcol"><div class="pages">${tabs}${quickFeedButton()}${featureOn('ai') ? quickNarButton() : ''}<button type="button" data-qact="att" class="${qk.attView ? 'on' : ''}" title="The paperwork: photograph it or pick a file; it goes onto the run with Send to ESO" style="border-color:#15803d;${qk.attView ? '' : 'color:#166534;'}">${attButton(qk.recordId)}</button><button type="button" data-qact="tip" class="${qk.tip ? 'on' : ''}" title="A tip about the paperwork" style="border-style:dashed">ⓘ Tip</button></div><div class="qsub"><span class="rednav none" data-rednav title="Go to the previous or the next thing on the form that is still red"><button type="button" data-qred="prev" aria-label="The previous red one">‹</button><span data-redcount>Red</span><button type="button" data-qred="next" aria-label="The next red one">›</button></span><span style="flex:1"></span>${quickCadHint()}<div class="qnow" data-qnow>${quickNow(qk.step)}</div></div></div>${qk.tip ? `<div class="qcol" data-qtip style="margin-top:8px"><div style="flex:1;background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:10px 14px;font-size:15px;color:#1e3a8a"><b>Tip:</b> ${esc(attachTip())}</div></div>` : ''}</div>
      <div class="body"><div class="qcol">${content}</div></div>${modal}${quickMore()}${quickAskHtml()}`;
  }
  // the time of an entry: the stretch it belongs to, the time itself, and a few likely ones to tap
  // Prior to arrival: the day is a tap (the day of the call, or the day before; once tapped only it stays) and the time is
  // punched on the pad, four digits. Nothing is assumed: the entry has no time until both are in.
  function quickPtaBlock(it) {
    const ui = it.ui || {}, t = ui.ptaT || '', d0 = callDay(), today = isToday(d0);
    const lab = (n) => { const x = new Date(d0); x.setDate(x.getDate() - n); return `${n ? (today ? 'Yesterday' : 'Day before') : (today ? 'Today' : 'Day of call')} ${String(x.getMonth() + 1).padStart(2, '0')}/${String(x.getDate()).padStart(2, '0')}`; };
    const days = [0, 1].filter(n => ui.ptaD === undefined || ui.ptaD === n);
    return `<div class="qtime" data-qtimeblock data-pta="${ed.items.indexOf(it)}"><span style="font-weight:700">Prior to arrival: when?</span><span data-ptashow style="font-variant-numeric:tabular-nums;letter-spacing:1px;font-weight:700;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:4px 10px">${esc(t.slice(0, 2).padEnd(2, '_'))}:${esc(t.slice(2).padEnd(2, '_'))}</span>
      ${days.map(n => `<button type="button" class="bub ${ui.ptaD === n ? 'on' : ''}" data-ptaday="${n}" style="padding:8px 14px;min-height:40px">${lab(n)}</button>`).join('')}
      <div class="npad" data-ptapad>${'1234567890'.split('').map(x => `<button type="button" data-ptak="${x}">${x}</button>`).join('')}<button type="button" class="fn" data-ptak="back" title="Delete the last digit">←</button><button type="button" class="fn" data-ptak="clear" title="Clear">C</button></div>${it.at ? '' : '<span style="color:#b91c1c;font-weight:700" data-needtime>Pick the day and the time</span>'}</div>`;
  }
  function quickPtaSet(it) {
    const ui = it.ui || {}, t = ui.ptaT || '';
    if (ui.ptaD === undefined || t.length !== 4) { it.at = null; return; }
    const d = callDay(); d.setDate(d.getDate() - ui.ptaD); d.setHours(Number(t.slice(0, 2)), Number(t.slice(2)), 0, 0); it.at = d.getTime();
  }
  function quickTimeBlock(it) {
    if (it.kind === 'treatment' && it.fields.priorToArrival && (it.fields.priorToArrival.v === true || it.fields.priorToArrival.v === 'true')) return quickPtaBlock(it);
    const w = phaseWindow(it.ph), parts = quickWhen(it.at || null, `data-witem="${ed.items.indexOf(it)}"`, { time: false, pi: it.ph, all: true, keepRows: true, v: it.at ? null : it.when });
    // the part of the call it is in is said once it has a time (or is said to be so many minutes into one): until then no part is its
    return `<div class="qtime" data-qtimeblock>${w && (it.at || it.when) ? `<span class="muted" style="font-weight:700" data-qwindow>${esc(w[0].label)} ${esc(w[0].hm || '--:--')} → ${esc(w[1].label)} ${esc(w[1].hm || '--:--')}</span>` : ''}<label style="font-weight:700">Time <input type="text" data-itemtime data-hm inputmode="numeric" maxlength="5" placeholder="HH:MM" title="24-hour time, as ESO shows it: 13:23" style="width:92px;text-align:center" class="${it.at ? '' : 'need'}" value="${esc(hhmm(it.at))}"></label>${it.at ? '' : it.when ? '<span class="muted" style="font-weight:700" data-latertime>Its time goes in once that part of the call has its time</span>' : '<span style="color:#b91c1c;font-weight:700" data-needtime>Pick the time</span>'}</div>${parts ? `<div class="qtime">${parts}</div>` : ''}`;
  }
  // an entry's own window, the bubbles of a list (history, allergies, home medications), or the choice to copy one already entered
  function quickModal(itemBody) {
    const qk = ed.quick, m = qk.modal; if (!m) return '';
    if (m.choose) {
      const kind = catalog.items[m.choose];
      const prior = ed.items.map((it, i) => ({ it, i })).filter(x => x.it.root === m.choose && !quickEmpty(x.it)).reverse();
      return `<div class="qmodal" data-qmodal><div class="item qcard" data-key="choose:${esc(m.choose)}"><div class="ih">Copy one you already did?<span style="flex:1"></span><button class="tb sec" data-qact="closeitem" title="Close">✕</button></div>
        <div class="muted" style="margin:10px 0">A copy starts with the same values. Change what is different.</div>
        ${prior.map(({ it, i }) => `<div class="tpl"><div class="tn" style="flex:1">${esc(quickName(it))}${it.at ? ` <span class="muted" style="font-weight:400">${esc(hhmm(it.at))}</span>` : ''}</div><button class="tb pri" data-copyitem="${i}">Copy this one</button></div>`).join('')}
        <button class="tb sec" data-newitem style="margin-top:10px">New blank ${esc((ADD_LABEL[kind] || kind).toLowerCase())}</button></div></div>`;
    }
    const it = ed.items[m.item]; if (!it) return '';
    return `<div class="qmodal" data-qmodal><div class="item qcard" data-item="${m.item}" data-key="item:${m.item}"><div class="ih">${esc(TIMED.includes(it.kind) && it.kind !== 'assessment' ? quickName(it) : itemTitle(it))}<span style="flex:1"></span><button class="tb danger" data-remove${it.sent ? ' title="Off this form now, and off the run in ESO with the next Send to ESO"' : ''}>Remove</button><button class="tb pri" data-qact="closeitem" title="Done">✕ Done</button></div>
      ${TIMED.includes(it.kind) ? quickTimeBlock(it) : ''}
      ${it.sent ? `<div class="muted" data-onrun style="margin:6px 0 10px">${itemChanged(it) ? 'Changed here: the change goes onto the run with the next Send to ESO.' : 'This one is on the run in ESO. A change here goes onto the run with the next Send to ESO.'}${it.kind === 'assessment' ? ' An assessment changed here replaces the one on the run: comments typed into it in ESO do not carry over.' : ''}</div>` : ''}${itemBody(it, m.item)}</div></div>`;
  }
  // ---- lists as bubbles: all of a short list; of a long one the most used, then More for every choice
  // ---- which choices of a long list are bubbles, and what a bubble says
  // A bubble says as little as it can: the short name the crews already know from ESO Save's quick buttons in ESO, for a dose's
  // measure or a route the abbreviation ESO itself puts in brackets, a protocol without its "Medical-". The whole name is in More
  // and on the bubble's tooltip.
  const TREAT_ABBR = /^flowchartTreatments\.treatments\.(measure|doseUnitId|route|routeId)$/;
  // The owner's rules for a treatment's form (2026-12-04), meant for every treatment: a list never shows More alone (its likely
  // choices come first: those named here, else the first of ESO's own list); a number says what it is measured in; a site that
  // comes as a left and a right is picked as the side and then the place.
  const LIST_TOPS = [
    [/^SL\.IVTHERAPYSIZE$/i, ['24 ga', '22 ga', '20 ga', '18 ga', '16 ga', '14 ga']],
    [/^SL\.OXYGENDEVICE$/i, ['Nasal Cannula (NC)', 'Non Re-breather Mask (NRB)', 'Bag Valve Mask (BVM)', 'Simple Face Mask (SFM)', 'Nebulizer', 'CPAP', 'Blow-By', 'Pediatric Nasal Cannula']],
    [/^SL\.FLUID/i, [/saline lock/i, /^(?!.*cold).*normal saline/i, /\bD10\b/i, /\bD5W\b/i, /lactated|^LR\b/i]], // ESO's own names for the fluids have not been seen yet
  ];
  // the allergies offered before any have been picked here, after No known allergies: the common ones, each found in ESO's list
  // by its plainest name (ESO's list of 1145 has not been seen by name)
  const ALLERGY_TOPS = [/^penicillin/i, /^sulfa|^sulfonamide/i, /^codeine/i, /^morphine/i, /^aspirin/i, /^latex/i, /^iodine|contrast/i, /^ibuprofen|^nsaid/i, /^amoxicillin/i, /shellfish/i, /^peanut/i];
  const SITE_TOPS = ['Forearm', 'Hand', 'Femoral', 'Lower Extremity', 'Port-a-Cath'];
  const TREAT_UNITS = { totalFluid: 'mL', flowRate: 'L/min', lpm: 'L/min', fiO2: '%', measuredFiO2: '%', peep: 'cmH2O', pressure: 'cmH2O', vt: 'mL', ibwLbs: 'lb', ibwKgs: 'kg' };
  const SIDED = /^(.*?)\s*-\s*(Left|Right)(?:\s+IV)?$/i;
  const sideOf = (e) => { const m = SIDED.exec(String(e.n).trim()); return m ? { base: m[1].trim(), side: m[2][0].toUpperCase() + m[2].slice(1).toLowerCase() } : null; };
  const itemOfKey = (key) => (key && key.includes('|') && ed ? ed.items[Number(key.split('|')[0])] : null);
  // the day of the call (the day it was dispatched), midnight; today where the run has no day yet
  function callDay() { const D = (currentRun() || {}).dates || {}, m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(D.dispatchedDate || D.onSceneDate || ''); const n = new Date(); return m ? new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2])) : new Date(n.getFullYear(), n.getMonth(), n.getDate()); }
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const isToday = (d) => ymd(d) === ymd(new Date());
  const TREAT_TOPS = {
    measure: ['mg', 'mcg', 'gms', 'ml', 'l', 'units', 'meq', 'puffs', 'mdi', 'gtts', 'lpm [gas]', 'mg/kg', 'mcg/kg', 'mcg/min', 'mcg/kg/min', 'ml/hr'],
    route: ['iv', 'io', 'im', 'oral', 'po', 'sublingual', 'sl', 'intranasal', 'in', 'inhalation', 'nebulizer', 'subcutaneous', 'sq', 'nasal cannula', 'non-rebreather mask', 'et', 'auto injector', 'rectal', 'topical'],
  };
  // ESO's own names, from the agency's lists as captured 2026-12-03
  const SIGN_TOPS = ['Chest pain (cardiac)', 'Shortness of breath', 'Weakness', 'Nausea and vomiting', 'Dizziness and giddiness', 'Abdominal pain - generalized', 'Altered mental status', 'Syncope and collapse', 'Pain (unspecified)', 'Fever', 'Headache', 'Back pain'];
  const PROTOCOL_TOPS = ['General-Universal Patient Care/ Initial Patient Contact', 'General-Interfacility Transfers', 'Medical-Cardiac Chest Pain', 'Medical-Respiratory Distress/Asthma/COPD/Reactive Airway', 'Medical-Abdominal Pain', 'Medical-Altered Mental Status', 'Medical-Stroke/TIA', 'Medical-Seizure', 'Medical-Syncope', 'Medical-Nausea/Vomiting', 'General-Pain Control', 'Injury-General Trauma Management'];
  let shortMemo = null;
  function shortMap() {
    if (shortMemo) return shortMemo;
    const m = {}; const put = (k, full, short) => { if (k && full && short) (m[k] = m[k] || {})[String(full).trim().toLowerCase()] = short; };
    const roots = { history: 'patient.patientMedicalHistories', meds: 'patient.patientMedications', allergies: 'patient.patientAllergies' };
    for (const [name, g] of Object.entries(CHIP_GROUPS)) for (const c of (Array.isArray(g.chips) ? g.chips : [])) put(g.field || roots[name], c[1], c[0]);
    for (const r of Object.values(SINGLE_ROWS)) for (const x of (Array.isArray(r.items) ? r.items : [])) put(r.ref, x[1], x[0]);
    for (const [ref, o] of Object.entries(QUICK_SHORT)) for (const [full, short] of Object.entries(o)) put(ref, full, short);
    return (shortMemo = m);
  }
  function quickShort(f, e) {
    const n = String(e.n).trim(), m = shortMap();
    const known = (m[f.r] || {})[n.toLowerCase()] || (f.i && /\.itemId$/.test(f.a) ? (m[f.i] || {})[n.toLowerCase()] : null);
    if (known) return known;
    if (TREAT_ABBR.test(f.a)) { const b = /\(([^()]{1,16})\)\s*$/.exec(n); if (b) return b[1]; }
    if (f.r === 'PROTOCOLSUSEDPROTOCOLSUSEDID') return n.replace(/^(General|Medical)-/, '');
    return n;
  }
  // a likely choice, named loosely (ESO's lists are not the same everywhere): the name itself, its short name, or how it begins
  function quickTopFind(f, entries, name) {
    if (name instanceof RegExp) return entries.filter(e => name.test(String(e.n).trim())).sort((x, y) => String(x.n).trim().length - String(y.n).trim().length)[0] || null; // the plainest name that fits
    const n = String(name).trim().toLowerCase(), nm = (e) => String(e.n).trim().toLowerCase();
    return entries.find(e => nm(e) === n) || entries.find(e => quickShort(f, e).toLowerCase() === n) || (n.length >= 4 ? entries.find(e => nm(e).startsWith(n)) : null) || null;
  }
  // what this tablet's medics pick most from a list comes first among its bubbles (kept on the device: names of choices, no patient)
  // ---- most likely first: which choices of a list are its bubbles, and in what order.
  // Every pick in the Quick PCR is counted, in the situation it was made in (`quickCtx`): the kind of call for most lists (mutual aid
  // counts as 911), what it was dispatched as for the main problem, the main problem for the signs and the protocol, the medication
  // for its measure and route, and always once more for all situations together ('*'). A list's bubbles are then the most picked in
  // the situation at hand, the gaps filled from all situations together. No list starts empty: a starting list (`SEEDS`, or the
  // quick buttons' own choices for '*') ranks its choices with a head start that shrinks down the list, the last worth less than
  // one pick, so the first pick of anything else takes the last place and the top ones take a few picks to move.
  // The counts are the agency's: each person's are a row of their own in the settings table (`__use__:<their id>`, `{ v: 2, c: {
  // "<situation>|<ESO list>": { choice: times } } }`; no run and no patient); a tablet adds what it counted since it last wrote
  // (`delta`), so one person on two tablets counts once, and reads everyone's rows summed (`base`). With no signal the count is kept
  // and written later. The order only changes when the form is opened (`snap`), never under the medic's finger.
  const USE_ROW = '__use__:';
  const useBlank = () => ({});
  let quickUse = { base: {}, delta: {}, snap: {}, at: 0 };
  const useAdd = (into, from) => { for (const [k, ids] of Object.entries(from || {})) { if (!ids || typeof ids !== 'object') continue; const t = into[k] = into[k] || {}; for (const [id, n] of Object.entries(ids)) if (Number(n) > 0) t[id] = (t[id] || 0) + Number(n); } return into; };
  const useEmpty = (u) => !Object.keys(u).length;
  const useSnap = () => { quickUse.snap = useAdd(useAdd({}, quickUse.base), quickUse.delta); };
  const useReady = sget('qpcrRank').then(st => { const r = st.qpcrRank; if (r && typeof r === 'object') quickUse = { base: useAdd({}, r.base), delta: useAdd({}, r.delta), snap: {}, at: r.at || 0 }; useSnap(); });
  const useStore = () => sset({ qpcrRank: { base: quickUse.base, delta: quickUse.delta, at: quickUse.at } });
  // the starting lists, most likely first, by ESO's own names (a second name is tried where ESO may call it otherwise)
  const TREAT_LIST = 'UDL.FLOWCHARTTREATMENTREGISTRY';
  const SEEDS = {
    // 911 (and mutual aid): the owner's first-line medications of 2026-12-03 and the everyday procedures; a draft, to be corrected by use
    [`t:911|${TREAT_LIST}`]: [['Oxygen'], ['IV Therapy'], ['12-Lead ECG'], ['Aspirin'], ['Nitroglycerin'], ['Ondansetron', 'Zofran'], ['Albuterol'], ['Fentanyl'], ['Naloxone', 'Narcan'], ['Dextrose 10%', 'D10'], ['4-Lead ECG'], ['IV Bolus']],
    // transfers: a short guess, left to learn
    ...Object.fromEntries(['eift', 'h2h', 'h2n', 'n2h'].map(t => [`t:${t}|${TREAT_LIST}`, [['Patient Monitoring'], ['IV Monitoring'], ['Oxygen'], ['4-Lead ECG']]])),
  };
  const fieldVal = (ref) => { const f = quickField(ref), cur = f && ed.fields[f.a]; return cur ? (Array.isArray(cur.v) ? cur.v[0] : cur.v) : null; };
  // the situations a pick of this field is made in, the nearest first, all of them together last
  function quickCtx(f, key) {
    if (!ed || !ed.quick) return ['*'];
    if (TREAT_ABBR.test(f.a)) { const it = key && key.includes('|') ? ed.items[Number(key.split('|')[0])] : null; const v = it && it.fields[ITEM_KEY.treatment]; return (v ? ['m:' + v.v] : []).concat(['*']); }
    if (/^patient\.patient(MedicalHistories|Medications|Allergies)\./.test(f.a)) return ['*'];
    const out = []; const imp = fieldVal('PRIMARYIMPRESSIONID'), emd = fieldVal('EMDCOMPLAINTID');
    if (f.r === 'PRIMARYIMPRESSIONID') { if (emd != null) out.push('e:' + emd); }
    else if (f.r === 'EMDCOMPLAINTID') { if (imp != null) out.push('p:' + imp); }
    else if (f.r === 'SIGNSANDSYMPTOMSENHANCEDSIGNID' || f.r === 'PROTOCOLSUSEDPROTOCOLSUSEDID') { if (imp != null) out.push('p:' + imp); if (emd != null) out.push('e:' + emd); }
    const t = ed.quick.ans.type; if (t) out.push('t:' + (t === 'aid' ? '911' : t));
    return out.concat(['*']);
  }
  let useTimer = null;
  function quickPicked(f, id, key) {
    if (!f || !f.l || id == null) return;
    for (const ctx of quickCtx(f, key)) { const k = `${ctx}|${f.l}`; const t = quickUse.delta[k] = quickUse.delta[k] || {}; t[id] = (t[id] || 0) + 1; }
    useStore(); clearTimeout(useTimer); useTimer = setTimeout(usePush, 4000);
  }
  // a list's choices, most likely first for the situation at hand
  function quickRank(f, entries, key, top) {
    const out = [], seen = new Set();
    for (const ctx of quickCtx(f, key)) {
      const k = `${ctx}|${f.l}`;
      const seeds = ctx === '*' ? (top && top.length ? top : quickTopNames(f)).map(n => [n]) : (SEEDS[k] || []);
      const score = new Map();
      seeds.forEach((names, r) => { const e = names.map(n => quickTopFind(f, entries, n)).find(Boolean); if (e && !score.has(e)) score.set(e, 0.9 * (seeds.length - r)); });
      for (const [id, n] of Object.entries(quickUse.snap[k] || {})) { const e = entries.find(x => String(x.id) === String(id)); if (e) score.set(e, (score.get(e) || 0) + n); }
      for (const [e] of [...score.entries()].sort((x, y) => y[1] - x[1])) if (!seen.has(e)) { seen.add(e); out.push(e); }
    }
    return out;
  }
  let useBusy = Promise.resolve();
  function usePush() { const run = () => usePushNow(); useBusy = useBusy.then(run, run); return useBusy; }
  async function usePushNow() {
    clearTimeout(useTimer); useTimer = null;
    await useReady;
    const who = userId || user; if (!who || useEmpty(quickUse.delta)) return;
    // what is being written stays counted here until the table has it
    const sending = useAdd({}, quickUse.delta);
    try {
      const row = await dbGet(USE_ROW + who);
      const had = row && row.settings && row.settings.v === 2 ? row.settings.c : null; // counts from before the situations were kept are not carried over
      await dbPut({ name: USE_ROW + who, settings: { v: 2, c: useAdd(useAdd({}, had), sending) } });
      useAdd(quickUse.base, sending);
      for (const [k, ids] of Object.entries(sending)) { const t = quickUse.delta[k] || {}; for (const [id, n] of Object.entries(ids)) { t[id] = (t[id] || 0) - n; if (t[id] <= 0) delete t[id]; } if (!Object.keys(t).length) delete quickUse.delta[k]; }
    } catch (e) { return; } // no signal: counted here, written the next time
    await useStore();
  }
  // everyone's counts, summed: read at a login and when the form opens, in turn with the writes so a read never undoes one
  function usePull() { const run = () => usePullNow(); useBusy = useBusy.then(run, run); return useBusy; }
  async function usePullNow() {
    await usePushNow();
    try {
      const r = await fetch(`${SYNC.url}?name=like.${encodeURIComponent(USE_ROW)}*&select=name,settings`, { headers: dbHeaders() });
      if (!r.ok) return false;
      const base = {}; for (const row of await r.json()) if (row && String(row.name).startsWith(USE_ROW) && row.settings && row.settings.v === 2) useAdd(base, row.settings.c);
      quickUse.base = base; quickUse.at = Date.now(); await useStore();
      return true;
    } catch (e) { return false; } // no signal: the last counts read stand
  }
  const BUBBLES = 12; // a list this short is all bubbles; of a longer one this many are, about two rows, and More has the rest
  function quickBubbles(f, entries, top, key, max) {
    const ranked = quickRank(f, entries, key, top);
    if (max && entries.length > max) return { all: false, list: ranked.slice(0, max) };
    // a short list, and the measures and routes of a medication, are all bubbles: the likely ones first
    if (entries.length <= BUBBLES || TREAT_ABBR.test(f.a)) return { all: true, list: [...new Set(ranked.concat(entries))] };
    const none = noneOf(f.l);
    let list = [...new Set((none && entries.includes(none) ? [none] : []).concat(ranked))].slice(0, BUBBLES);
    // in an entry's window a list never shows More alone: with too little known to be likely, the first of ESO's own list
    if (key && String(key).includes('|') && list.length < 3) list = [...new Set(list.concat(entries))].slice(0, 8);
    return { all: false, list };
  }
  const quickBub = (f, e, on, attr) => { const sh = quickShort(f, e); return `<button type="button" ${attr}="${esc(e.id)}" class="bub ${on ? 'on' : ''}"${sh !== String(e.n).trim() ? ` title="${esc(String(e.n).trim())}"` : ''}>${esc(sh)}</button>`; };
  // the crew of the open run by name: ESO's crew row carries the person's id, the agency's own list of people has the name
  function runCrew() {
    const people = (facilityTypes && facilityTypes.crew) || [];
    return (((currentRun() || {}).crew) || []).map((c, n) => { const p = c.pid ? people.find(x => String(x.id) === String(c.pid)) : null; return { itemId: c.itemId, pid: c.pid || null, name: c.name || (p && p.name) || `Crew member ${n + 1}`, roles: (c.roles || []).map(String) }; });
  }
  const quickTopNames = (f) => {
    if (TREAT_ABBR.test(f.a)) return TREAT_TOPS[/measure|doseUnit/i.test(f.a) ? 'measure' : 'route'];
    { const lt = LIST_TOPS.find(([re]) => re.test(f.l || '')); if (lt) return lt[1]; }
    if (f.r === 'SIGNSANDSYMPTOMSENHANCEDSIGNID') return SIGN_TOPS;
    if (f.r === 'PROTOCOLSUSEDPROTOCOLSUSEDID') return PROTOCOL_TOPS;
    const byRoot = { 'patient.patientMedicalHistories': CHIP_GROUPS.history, 'patient.patientMedications': CHIP_GROUPS.meds, 'patient.patientAllergies': CHIP_GROUPS.allergies }[f.i];
    if (byRoot && f.a === f.i + '.itemId') return byRoot.chips.map(c => c[1]).filter(Boolean).concat(byRoot === CHIP_GROUPS.allergies ? ALLERGY_TOPS : []);
    for (const g of Object.values(CHIP_GROUPS)) if (g.field && g.field === f.r) return (g.chips || []).map(c => c[1]).filter(Boolean);
    for (const r of Object.values(SINGLE_ROWS)) if (r.ref === f.r) return r.items.map(x => x[1]);
    return [];
  };
  const isNumeric = (f) => f.t === 'number' || f.t === 'integer' || !!(f.c && f.c.numberRange) || (f.t === 'string' && f.i === 'vitals.vitalSigns' && !/notes|comment/i.test(f.a));
  // A site that ESO lists as "Forearm-Left", "Forearm-Right"...: Left or Right first, then the place (the likely ones, More for
  // the rest and for the few with no side). Either can be tapped first; the choice is made when both are.
  function quickSided(f, entries, val, key) {
    const it = itemOfKey(key), st = (((it.ui || {}).side) || {})[f.rel] || {};
    const curE = val === '' ? null : entries.find(e => String(e.id) === String(val)), cur = curE ? sideOf(curE) : null;
    const side = cur ? cur.side : (curE ? '' : st.s || ''), base = cur ? cur.base : (curE ? '' : st.b || '');
    const bases = [...new Set(entries.map(sideOf).filter(Boolean).map(x => x.base))];
    const tops = SITE_TOPS.map(t => bases.find(b => b.toLowerCase() === t.toLowerCase())).filter(Boolean);
    const shown = (tops.length >= 3 ? tops : bases.slice(0, 6)).concat(base && !(tops.length >= 3 ? tops : bases.slice(0, 6)).includes(base) ? [base] : []);
    return `<div class="sided" data-sided style="display:flex;flex-direction:column;gap:8px"><div style="display:flex;gap:8px;align-items:center">${['Left', 'Right'].map(x => `<button type="button" class="bub ${side === x ? 'on' : ''}" data-side="${x}">${x}</button>`).join('')}${side ? '' : '<span class="muted" style="font-weight:700">Left or right?</span>'}</div>
      <div style="display:flex;flex-wrap:wrap;gap:8px">${shown.map(b => `<button type="button" class="bub ${base === b ? 'on' : ''}" data-sbase="${esc(b)}">${esc(b)}</button>`).join('')}${curE && !cur ? `<button type="button" class="bub on" data-sclear>${esc(String(curE.n).trim())}</button>` : ''}<button type="button" class="bub more" data-more>More…</button></div></div>`;
  }
  function quickInputFor(f, v, key, top, max) {
    const val = v == null ? '' : v;
    if (f.t === 'boolean') { const cur = val === true || val === 'true' ? 'true' : val === false || val === 'false' ? 'false' : ''; return `<div class="pills" data-pills="one" style="display:flex;gap:8px">${[['true', 'Yes'], ['false', 'No']].map(([id, n]) => `<button type="button" data-pill="${id}" class="bub ${cur === id ? 'on' : ''}">${n}</button>`).join('')}</div>`; }
    // who did it: the crew on the run (a treatment names a crew member by their row on the run)
    if (!f.l && f.t === 'singleselect' && /(^|\.)provider$/.test(f.a)) {
      const crew = runCrew();
      return crew.length ? `<div class="pills" data-pills="one" style="display:flex;flex-wrap:wrap;gap:8px">${crew.map(c => `<button type="button" data-pill="${esc(c.itemId)}" class="bub ${String(val) === String(c.itemId) ? 'on' : ''}">${esc(c.name)}</button>`).join('')}</div>` : '<span class="muted">The crew is not on the run yet.</span>';
    }
    if (f.l && ['singleselect', 'multiselect', 'pertinentNegative'].includes(f.t)) {
      const entries = entriesFor(f, key), multi = f.t === 'multiselect';
      if (!multi && itemOfKey(key) && entries.filter(sideOf).length >= 4) return quickSided(f, entries, val, key);
      const arr = val === '' ? [] : (Array.isArray(val) ? val : [val]); const on = (id) => arr.map(String).includes(String(id));
      const bub = (e) => quickBub(f, e, on(e.id), 'data-pill');
      const wrap = (inner) => `<div class="pills" data-pills="${multi ? 'multi' : 'one'}" style="display:flex;flex-wrap:wrap;gap:8px">${inner}</div>`;
      const b = quickBubbles(f, entries, top, key, max);
      if (b.all) return wrap(b.list.map(bub).join(''));
      const shown = [...new Set(b.list.concat(arr.map(id => listOf(f.l).find(e => String(e.id) === String(id))).filter(Boolean)))];
      return wrap(shown.map(bub).join('') + '<button type="button" class="bub more" data-more>More…</button>');
    }
    // a time is 24-hour everywhere on this form, as ESO shows it (the browser's own time box follows the tablet's AM/PM setting)
    if (f.t === 'datetime' || f.t === 'time') {
      const cur = esoToInput(val, f.t); const d = f.t === 'datetime' ? cur.slice(0, 10) : '', hm = (f.t === 'datetime' ? cur.slice(11, 16) : cur.slice(0, 5));
      if (!f.i && ed && ed.quick) { const w = quickWhen(f.t === 'datetime' ? stampMs(val) : (hm ? whenStamp(hm, whenRows()) : null), `data-wfield="${f.t}"`, { hidden: cur }); if (w) return w; }
      const eit = itemOfKey(key), stop = !!eit && f.rel === 'stopTime', cont = stop && !!(eit.ui && eit.ui.cont);
      // still running when care was handed over: said, so no stop time is made up for it
      if (cont) return `<div data-contwrap style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button type="button" class="bub on" data-cont>Continuous</button><span class="muted">Still going when you handed the patient over: no stop time.</span></div>`;
      return `<div class="dt24" data-dt24="${f.t}" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:${f.i ? 'flex-end' : 'flex-start'}"><input type="hidden" data-in value="${esc(cur)}">${stop ? '<button type="button" class="bub" data-cont style="padding:8px 14px;min-height:40px" title="Still going when you handed the patient over">Continuous</button>' : ''}${eit && f.t === 'datetime' ? `<button type="button" class="bub ${d && d === ymd(callDay()) ? 'on' : ''}" data-dttoday="${ymd(callDay())}" style="padding:8px 14px;min-height:40px">${isToday(callDay()) ? 'Today' : 'Day of call'}</button>` : ''}${f.t === 'datetime' ? `<input type="date" data-dtdate value="${esc(d)}" style="width:auto">` : ''}<input type="text" data-dttime data-hm inputmode="numeric" maxlength="5" placeholder="HH:MM" title="24-hour time: 13:23" value="${esc(hm)}" style="width:92px;flex:0 0 92px;text-align:center"></div>`;
    }
    if (isNumeric(f)) {
      const lim = quickLimit(f);
      const dec = lim.re ? /\\\./.test(lim.re) : (f.t === 'number' || /temp|dose|weight|percent|kpa|decimal/i.test(f.a));
      const hint = lim.max != null ? (lim.min != null ? `${lim.min} to ${lim.max}` : `up to ${lim.max}`) : '';
      return `<div class="nrow"><input type="text" data-in inputmode="decimal" value="${esc(val)}" placeholder="${esc(hint.length <= 10 ? hint : '')}" title="${esc(hint)}" data-max="${lim.max != null ? lim.max : ''}" data-min="${lim.min != null ? lim.min : ''}" data-re="${esc(lim.re || '')}"><div class="npad" data-npad>${'1234567890'.split('').map(d => `<button type="button" data-np="${d}">${d}</button>`).join('')}${dec ? '<button type="button" data-np=".">.</button>' : ''}<button type="button" class="fn" data-np="back" title="Delete the last digit">←</button><button type="button" class="fn" data-np="clear" title="Clear">C</button></div></div>`;
    }
    return inputBase(f, v, key);
  }
  // every choice of a long list, in alphabetical order, to search and tap; Done stays in view
  function quickMoreTarget() {
    const m = ed.quick.more; if (!m) return null;
    if (m.root) { const kind = catalog.items[m.root], kf = memberFields(m.root).find(x => x.rel === ITEM_KEY[kind]); if (!kf) return null; return { title: ITEM_NAMES[kind] || kind, entries: listOf(kf.l), multi: true, has: (id) => quickListHas(m.root, id), toggle: (id) => quickListToggle(m.root, id) }; }
    const d = fieldDef(m.key); if (!d || !d.f.l) return null;
    const multi = d.f.t === 'multiselect';
    if (m.cat) return { title: m.cat, entries: listOf(d.f.l).filter(e => !e.off && treatCat(e) === m.cat), multi: false, has: (id) => { const c = d.get(); return !!c && String(c.v) === String(id); }, toggle: (id) => { const it = ed.items[Number(m.key.split('|')[0])]; if (it) quickTreatPick(it, id); } };
    const cur = () => { const c = d.get(); return c ? (Array.isArray(c.v) ? c.v : [c.v]) : []; };
    const put = (v) => { if (v == null || (Array.isArray(v) && !v.length)) d.set(null); else d.set({ r: d.f.r, t: d.f.t, v, l: d.f.l }); };
    return { title: d.f.n, entries: entriesFor(d.f, m.key), multi, has: (id) => cur().map(String).includes(String(id)),
      toggle: (id) => { const had = cur().map(String).includes(String(id)); if (!had) quickPicked(d.f, id, m.key); if (!multi) put(id); else { const now = cur(); put(had ? now.filter(x => String(x) !== String(id)) : now.concat([id])); } if (!m.key.includes('|')) { quickFieldPicked(d.f); quickSettle(); } } };
  }
  function quickMoreList(t, q) {
    const all = t.entries.slice().sort((a, b) => String(a.n).localeCompare(String(b.n)));
    const hits = q ? all.filter(e => String(e.n).toLowerCase().includes(q)) : all;
    if (!hits.length) return '<div class="muted">Nothing matches.</div>';
    return hits.slice(0, 500).map(e => `<button type="button" class="bub ${t.has(e.id) ? 'on' : ''}" data-moreid="${esc(e.id)}">${esc(e.n)}</button>`).join('') + (hits.length > 500 ? `<div class="muted" style="flex-basis:100%">${hits.length - 500} more: type a few letters to narrow it down.</div>` : '');
  }
  function quickMore() {
    const t = quickMoreTarget(); if (!t) return '';
    return `<div class="qmodal" data-qmore style="z-index:12"><div class="qcard" data-key="more"><div class="ih">${esc(t.title)}${t.multi ? ' <span class="muted" style="font-weight:400;font-size:14px">tap all that apply</span>' : ''}<input type="text" class="search" data-moreq placeholder="Search…" style="flex:1;min-width:160px;margin:0 10px"><button class="tb pri" data-moredone>Done</button></div><div class="morelist" data-morelist>${quickMoreList(t, '')}</div></div></div>`;
  }
  const quickListHas = (root, id) => { const key = ITEM_KEY[catalog.items[root]]; return ed.items.some(it => it.root === root && it.fields[key] && String(it.fields[key].v) === String(id)); };
  function quickListToggle(root, id) {
    const kind = catalog.items[root], key = ITEM_KEY[kind], kf = memberFields(root).find(x => x.rel === key);
    const same = (it) => it.root === root && it.fields[key] && String(it.fields[key].v) === String(id);
    const i = ed.items.findIndex(it => same(it) && !it.sent), qk = ed.quick, gone = qk ? (qk.gone = qk.gone || []) : [];
    const g = gone.findIndex(x => x.root === root && String(x.id) === String(id));
    if (i >= 0) ed.items.splice(i, 1);
    // One that has gone to ESO comes off like any other (the owner, 2026-12-08: "it will not let me take the first bubble picked
    // off ... this cannot happen"). It is taken off the form now and off the run in ESO with the next Send to ESO (`gone`);
    // picked again before that, it is simply back as it was.
    else if (ed.items.some(same)) { const j = ed.items.findIndex(same), it = ed.items[j]; ed.items.splice(j, 1); if (g < 0) gone.push({ root, kind, r: it.r || rootRef(root), t: it.t || rootType(kind), key, id, n: (listOf(kf.l).find(e => String(e.id) === String(id)) || {}).n || '' }); }
    else if (g >= 0) { gone.splice(g, 1); ed.items.push({ root, kind, r: rootRef(root), t: rootType(kind), fields: { [key]: { r: kf.r, t: kf.t, v: id, ...(kf.l ? { l: kf.l } : {}) } }, findings: [], ph: ed.quick.step, at: Date.now(), sent: true }); }
    else {
      const fields = { [key]: { r: kf.r, t: kf.t, v: id, ...(kf.l ? { l: kf.l } : {}) } };
      if (kind === 'sign') { const e = listOf(kf.l).find(x => String(x.id) === String(id)), pf = memberFields(root).find(x => x.rel === 'primaryId'); if (e && e.p != null && pf) fields.primaryId = { r: pf.r, t: pf.t, v: e.p, ...(pf.l ? { l: pf.l } : {}) }; }
      ed.items.push({ root, kind, r: rootRef(root), t: rootType(kind), fields, findings: [], ph: ed.quick.step, at: Date.now() });
      quickPicked(kf, id);
    }
    if (kind === 'sign') { const pf = memberFields(root).find(x => x.rel === 'isPrimary'); if (pf) ed.items.filter(it => it.root === root && !it.sent).forEach((it, n) => { it.fields.isPrimary = { r: pf.r, t: pf.t, v: n === 0 && !ed.items.some(x => x.root === root && x.sent) }; }); }
  }
  // ---- a vital, laid out to be tapped: each group with its own Unable to obtain, the Glasgow scores as numbers,
  // what only matters once something else is entered (a method, a rhythm) shown only then
  const VITAL_DEPS = [
    [/^bloodPressure\.bloodPressureMethodId$/, /^bloodPressure\.bloodPressure(Systolic|Diastolic)$/],
    [/^pulse\.(?!pulseRate$)\w+$/, /^pulse\.pulseRate$/],
    [/^respiration\.(?!respirationRate$)\w+$/, /^respiration\.respirationRate$/],
    [/^glucoseAndTemp\.temperatureMethodId$/, /^glucoseAndTemp\.temperature[FC]$/],
    [/^etCO2SPO2CO\.onOxygen$/, /^etCO2SPO2CO\.spO2$/],
    [/^cardiacMonitoring\.(?!ecgTypeId$)\w+$/, /^cardiacMonitoring\.ecgTypeId$/],
    [/^glasgowComaScale\.glasgowComaQualifierIds$/, /^glasgowComaScale\.glascowComa(Eyes|Verbal|Motor)Id$/],
  ];
  const GCS_ROWS = { glascowComaEyesId: ['Eyes', { 4: 'Spontaneous', 3: 'To voice', 2: 'To pain', 1: 'None' }], glascowComaVerbalId: ['Verbal', { 5: 'Oriented', 4: 'Confused', 3: 'Words', 2: 'Sounds', 1: 'None' }], glascowComaMotorId: ['Motor', { 6: 'Obeys', 5: 'Localizes', 4: 'Withdraws', 3: 'Flexion', 2: 'Extension', 1: 'None' }] };
  const VITAL_MORE_NAMES = { flaccPainScale: 'FLACC pain scale', rassScore: 'RASS and BARS', pediatricTraumaScore: 'Pediatric trauma score', other: 'Other' };
  const isPN = (m) => m.t === 'pertinentNegative' || /PertinentNegative/i.test(m.rel);
  // ESO's own Unable to Obtain rows on a vital (its shelf lists these fifteen, recorded 2026-12-01): the box each
  // belongs in, what it is called, and the field it follows
  const VITAL_PN = {
    bloodPressure: ['bloodPressure', 'blood pressure', /^bloodPressure\.bloodPressure(Systolic|Diastolic)$/], pulse: ['pulse', 'pulse', /^pulse\.pulseRate$/], respiration: ['respiration', 'respirations', /^respiration\.respirationRate$/],
    spO2: ['etCO2SPO2CO', 'SpO₂', /\.spO2$/], etcO2: ['etCO2SPO2CO', 'EtCO₂', /\.etCO2/], co: ['etCO2SPO2CO', 'CO', /\.co(Decimal)?$/],
    temperature: ['glucoseAndTemp', 'temperature', /\.temperature[FC]$/], glucose: ['glucoseAndTemp', 'glucose', /\.glucose$/], ecg: ['cardiacMonitoring', 'ECG', /\.ecgTypeId$/], painScale: ['pain', 'pain scale', /^painScale$/],
    glasgowComaScale: ['glasgowComaScale', 'whole score', /\.glascowComa(Eyes|Verbal|Motor)Id$/],
    glasgowComaScaleEyes: ['glasgowComaScale', 'eyes', /\.glascowComaEyesId$/], glasgowComaScaleVerbal: ['glasgowComaScale', 'verbal', /\.glascowComaVerbalId$/], glasgowComaScaleMotor: ['glasgowComaScale', 'motor', /\.glascowComaMotorId$/],
    rassScaleScore: ['rassScore', 'RASS', /\.rassScoreId$/], barsScore: ['rassScore', 'BARS', /\.barsScoreId$/],
  };
  const pnSpec = (p) => VITAL_PN[p.rel.replace(/PertinentNegativeId$/i, '')] || null;
  // Unable to obtain for everything at once, as ESO's Mark All does: every one not yet measured gets the reason (the same reason again takes it back)
  function quickUtoAll(it, name) {
    const F = it.fields; const pns = memberFields(it.root).filter(isPN);
    const idOf = (p) => { const e = listOf(p.l).find(x => String(x.n).trim().toLowerCase() === name.toLowerCase()); return e ? e.id : null; };
    const measured = (p) => { const sp = pnSpec(p); return !!sp && Object.keys(F).some(rel => sp[2].test(rel)); };
    const todo = pns.filter(p => idOf(p) !== null && !measured(p) && !quickHides('vital', (pnSpec(p) || [''])[0] + '.'));
    const all = todo.length && todo.every(p => F[p.rel] && String(F[p.rel].v) === String(idOf(p)));
    for (const p of todo) { if (all) delete F[p.rel]; else F[p.rel] = { r: p.r, t: p.t, v: idOf(p), ...(p.l ? { l: p.l } : {}) }; }
  }
  // the field an Unable to obtain stands in for, by ESO's own names (BLOODPRESSURE…PERTINENTNEGATIVEID beside BLOODPRESSURESYSTOLIC)
  function pnPartner(p, plain) {
    const strip = (x) => String(x || '').replace(/PERTINENTNEGATIVE(ID)?S?$/i, '').replace(/ID$/i, '').toUpperCase();
    const T = strip(p.r), L = strip(p.rel.split('.').pop());
    let best = null, score = 0;
    for (const m of plain) for (const [a, b] of [[T, String(m.r).toUpperCase()], [L, m.rel.split('.').pop().toUpperCase()]]) { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; if (n > score) { score = n; best = m; } }
    return score >= 4 ? best : null;
  }
  // what is on show in a vital depends on what has been entered: a method once there is a value, no Unable to obtain once it is measured
  const vitalVis = (it) => { const rels = Object.keys(it.fields || {}); return VITAL_DEPS.map(([, needs]) => rels.some(rel => needs.test(rel)) ? '1' : '0').join('') + Object.values(VITAL_PN).map(sp => rels.some(rel => sp[2].test(rel)) ? '1' : '0').join(''); };
  // ESO's own limits on a number (its field list: the most it takes, its pattern), so a slip of the finger is not entered and ESO does not refuse it
  const OWN_LIMITS = { painScale: { max: 10, min: 0, re: '^\\d{0,2}$' } };
  function quickLimit(f) {
    const c = f.c || {}, own = OWN_LIMITS[(f.rel || f.a).split('.').pop()] || {};
    const nr = c.numberRange || {};
    return { max: nr.max != null ? nr.max : own.max != null ? own.max : null, min: nr.min != null ? nr.min : own.min != null ? own.min : null, re: (c.regex && c.regex.pattern) || own.re || null, len: (c.length && c.length.max) || null };
  }
  const limitOk = (v, max, re) => v === '' || ((!re || new RegExp(re).test(v)) && isFinite(Number(v)) && (max === '' || max == null || Number(v) <= Number(max)));
  // what ESO's validation asks of every vital (its summary, captured 2026-12-01): AVPU, the three Glasgow scores and a respiration rate, each
  // unless it is marked Unable to obtain; and once there is one pressure, the other and the method
  function vitalNeeds(it) {
    const F = it.fields || {}; const has = (rel) => !!F[rel]; const uto = (...k) => k.some(x => F[x + 'PertinentNegativeId']);
    const out = [];
    if (!has('avpuId')) out.push('avpuId');
    for (const part of ['Eyes', 'Verbal', 'Motor']) if (!has(`glasgowComaScale.glascowComa${part}Id`) && !uto('glasgowComaScale' + part, 'glasgowComaScale')) out.push(`glasgowComaScale.glascowComa${part}Id`);
    if (!has('respiration.respirationRate') && !uto('respiration')) out.push('respiration.respirationRate');
    const sys = has('bloodPressure.bloodPressureSystolic'), dia = has('bloodPressure.bloodPressureDiastolic');
    if (sys && !dia) out.push('bloodPressure.bloodPressureDiastolic'); if (dia && !sys) out.push('bloodPressure.bloodPressureSystolic');
    if ((sys || dia) && !has('bloodPressure.bloodPressureMethodId')) out.push('bloodPressure.bloodPressureMethodId');
    const known = new Set(memberFields(it.root).map(m => m.rel));
    return out.filter(rel => known.has(rel));
  }
  const setByName = (it, m, name) => { if (!m) return; const multi = m.t === 'multiselect'; const e = m.l ? listOf(m.l).find(x => (name instanceof RegExp ? name.test(x.n) : String(x.n).trim().toLowerCase() === String(name).toLowerCase())) : null; if (m.l && !e) return; it.fields[m.rel] = { r: m.r, t: m.t, v: m.l ? (multi ? [e.id] : e.id) : name, ...(m.l ? { l: m.l } : {}) }; };
  function quickGcs15(it) { const ms = memberFields(it.root); for (const [k, n] of [['glascowComaEyesId', /^\s*4\b/], ['glascowComaVerbalId', /^\s*5\b/], ['glascowComaMotorId', /^\s*6\b/]]) { setByName(it, ms.find(m => m.rel === 'glasgowComaScale.' + k), n); } for (const k of ['glasgowComaScale', 'glasgowComaScaleEyes', 'glasgowComaScaleVerbal', 'glasgowComaScaleMotor']) delete it.fields[k + 'PertinentNegativeId']; }
  // an ordinary patient in one tap: regular strong pulse, no pain on the numeric scale, alert, Glasgow 15 and normal for the patient
  function quickOrdinary(it) {
    const ms = memberFields(it.root); const m = (rel) => ms.find(x => x.rel === rel);
    setByName(it, m('pulse.pulseRhythmId'), 'Regular'); setByName(it, m('pulse.pulseStrengthId'), 'Strong');
    setByName(it, m('respiration.respirationRhythmId'), 'Regular'); setByName(it, m('respiration.respirationQualityId'), 'Normal');
    setByName(it, m('painScaleTypeId'), 'Numeric'); if (m('painScale')) it.fields.painScale = { r: m('painScale').r, t: m('painScale').t, v: '0' };
    setByName(it, m('avpuId'), 'Alert'); quickGcs15(it); setByName(it, m('glasgowComaScale.glasgowComaQualifierIds'), 'Normal for Patient');
    delete it.fields.painScalePertinentNegativeId;
  }
  function quickVitalBody(it, i, fieldRow) {
    const F = it.fields || {}; const mod = ed.quick.modal || {};
    const members = memberFields(it.root).filter(m => !/vitalSignDateTime|softDeleted/.test(m.rel) && !VITAL_COMPUTED.test(m.rel));
    const plain = members.filter(m => !isPN(m)), pns = members.filter(isPN);
    const depOk = (m) => { const d = VITAL_DEPS.find(([re]) => re.test(m.rel)); return !d || Object.keys(F).some(rel => d[1].test(rel)); };
    const shown = plain.filter(m => F[m.rel] || (!quickHides('vital', m.rel) && depOk(m) && !/TotalScore$/.test(m.rel)));
    const groups = new Map(); const put = (g) => { if (!groups.has(g)) groups.set(g, { rows: [], uto: [] }); return groups.get(g); };
    for (const m of shown) put(vitalGroup(m.rel)).rows.push(m);
    for (const p of pns) {
      const sp = pnSpec(p), partner = sp ? null : pnPartner(p, plain);
      const g = sp ? sp[0] : p.rel.includes('.') ? vitalGroup(p.rel) : partner ? vitalGroup(partner.rel) : vitalGroup(p.rel.replace(/PertinentNegative(Id)?$/i, ''));
      if (quickHides('vital', g + '.') && !F[p.rel]) continue;
      // measured: there is nothing to be unable to obtain, and an earlier Unable to obtain gives way to the value
      if (sp && Object.keys(F).some(rel => sp[2].test(rel))) { delete F[p.rel]; continue; }
      put(g).uto.push({ p, label: sp ? sp[1] : partner ? partner.n.toLowerCase() : humanize(p.rel.split('.').pop().replace(/PertinentNegative(Id)?$/i, '')).toLowerCase(), after: sp ? sp[2] : null });
    }
    const keys = [...groups.keys()].sort((a, b) => (VITAL_ORDER.indexOf(a) + 1 || 99) - (VITAL_ORDER.indexOf(b) + 1 || 99));
    const gcsRow = (m) => {
      const [label, brief] = GCS_ROWS[m.rel.split('.').pop()];
      const es = listOf(m.l).map(e => ({ e, n: Number((/^\s*(\d)/.exec(String(e.n)) || [])[1]) })).filter(x => x.n).sort((a, b) => b.n - a.n);
      if (es.length < 3) return fieldRow(m, F[m.rel], String(i));
      const cur = F[m.rel] ? String(F[m.rel].v) : null;
      return `<div class="tf ${cur ? 'on' : ''}" data-key="${i}|${esc(m.rel)}"><input type="checkbox" data-sel ${cur ? 'checked' : ''}><div class="fl">${esc(label)}</div><div><div class="gcs" data-pills="one">${es.map(({ e, n }) => `<button type="button" data-pill="${esc(e.id)}" class="${cur === String(e.id) ? 'on' : ''}" title="${esc(e.n)}"><small>${esc(brief[n] || '')}</small><b>${n}</b></button>`).join('')}</div></div></div>`;
    };
    const gcsTotal = () => { const ns = Object.keys(GCS_ROWS).map(k => F['glasgowComaScale.' + k]).map(f => f ? Number((nameOf(f.l, f.v).match(/^\s*(\d)/) || [])[1]) : NaN); return ns.every(n => !isNaN(n)) ? ns.reduce((a, b) => a + b, 0) : null; };
    // an Unable to obtain is one small button; its reasons show when it is tapped (or one is chosen)
    const utoRow = ({ p, label }, alone) => { const on = !!F[p.rel], open = on || (mod.utoOpen || {})[p.rel]; return `<div class="tf ${on ? 'on' : ''}" data-key="${i}|${esc(p.rel)}" data-uto><input type="checkbox" data-sel ${on ? 'checked' : ''}><div class="fl"><button type="button" class="bub more" data-utobtn="${esc(p.rel)}" style="padding:6px 12px;min-height:36px;font-size:14px" title="Unable to obtain ${esc(label)}">UTO${alone ? '' : ' ' + esc(label)}</button></div><div>${open ? quickInputFor(p, on ? F[p.rel].v : null, `${i}|${p.rel}`) : ''}</div></div>`; };
    // at the top: an ordinary patient in one tap, and one reason for everything not measured
    const reasons = pns.length ? listOf(pns[0].l).map(e => e.n).filter(n => pns.every(p => listOf(p.l).some(e => e.n === n))) : [];
    const allSet = (n) => { const set = pns.filter(p => F[p.rel]); return set.length > 1 && set.every(p => nameOf(p.l, F[p.rel].v) === n); };
    const small = 'style="padding:8px 14px;min-height:40px"';
    const top = `<div class="qtime" data-vitaltop><button type="button" class="bub" data-ordinary ${small} title="Regular strong pulse, pain 0 on the numeric scale, alert, Glasgow 15, normal for the patient">Ordinary</button>${reasons.length ? `<button type="button" class="bub more" data-utoopen ${small}>Unable to obtain…</button>${mod.uto ? `<span class="muted" style="font-weight:700">everything not measured:</span>${reasons.map(n => `<button type="button" class="bub ${allSet(n) ? 'on' : ''}" data-utoall="${esc(n)}" ${small}>${esc(n)}</button>`).join('')}` : ''}` : ''}</div>`;
    return top + keys.map(g => {
      const { rows, uto } = groups.get(g);
      if (!rows.length && !uto.length) return '';
      // an Unable to obtain follows the last field it stands in for; one whose field is not shown comes at the end of its box
      const placed = new Set(); let html = '';
      rows.forEach((m, n) => {
        html += GCS_ROWS[m.rel.split('.').pop()] && m.l ? gcsRow(m) : fieldRow(m, F[m.rel], String(i));
        for (const u of uto) if (!placed.has(u) && u.after && u.after.test(m.rel) && !rows.slice(n + 1).some(x => u.after.test(x.rel))) { placed.add(u); html += utoRow(u, uto.length === 1); }
      });
      html += uto.filter(u => !placed.has(u)).map(u => utoRow(u, uto.length === 1)).join('');
      const total = g === 'glasgowComaScale' ? gcsTotal() : null;
      return `<div class="vg" data-vg="${esc(g)}"><h4 style="display:flex;align-items:center;gap:10px">${esc(VITAL_GROUP_NAMES[g] || VITAL_MORE_NAMES[g] || humanize(g))}${total ? ` <span class="muted">total ${total}</span>` : ''}${g === 'glasgowComaScale' ? '<span style="flex:1"></span><button type="button" class="bub" data-gcs15 style="padding:4px 14px;min-height:34px" title="Eyes 4, Verbal 5, Motor 6">15</button>' : ''}</h4><div>${html}</div></div>`;
    }).join('');
  }
  // ---- a treatment: what was done first (a medication or a procedure, from ESO's own list), then only what goes with it
  const TREAT_GROUPS = [
    ['Airway and oxygen', /^(device|flowRate|lpm|size|placedAt|placementVerifications|assistingDevice|adjunct|supplementalOxygen|cuffPressure|visualizationMethod|method|humidification|heated|highFlow\w*|heatedHighFlow|cannulaSize|specialtyGas|nitricOxide|no2|tank\w+|measuredFiO2)$/],
    ['Ventilator', /^(mode|ventilatorRate|peep|vt|iTime|fiO2|fiO2Units|pip|hz|map|cwf|ipap|epap|ps|pc|ieRatio|cycle|flowTerm|flowTrigger|pressureTrigger|riseTime|pRamp|hmeFilterUsed|standardHEPAFilterUsed|spontaneousRate|vte|minuteVolume|pplat|cStat|autoPEEP|rinsp|vleak|timeTerm|ibw\w+|\w+Alarm)$/],
    ['IV and fluids', /^(site|fluid|totalFluid|volume|amount|contents|pressure)$/],
    ['Pacing, shock and CPR', /^(pacingRate|milliamps|capture|joules|rosc)$/],
    ['Blood products', /^(donorBloodType|patientBloodType|bloodProduct\w+|lotNumber|expirationDate|unitNumber|verificationProtocolsCompleted|adverseReactions\w*|warmerUsed|pumpUsed|unknownStopTime|personBloodBagWasGivenTo|transfusionistWitness)$/],
    ['Ultrasound', /^(ultrasoundExamPerformed|contractilityActivity|pericardialEffusion|tamponade|rvDilation|ivc|\w+UTOReason|slidingSigns\w+|bLines\w+|pleuralEffusion\w+|generalFreeFluid|aaa|dissectionFlap\w+|fetal\w+|uterusFindings|\w+ExamComments|abdominalAAAComments|obComments|otherExamPerformed|otherUltraSoundExamComments)$/],
    ['Heart pump', /^(sealId\w+|deviceName|actionsTaken|resolution|motorCurrent|meanFlowRate|placementSignal|purgeFlowInfusionRate|depthOfCatheter|presenceOfHematoma|placementConfirmed\w+|performanceLevel|distalPulse|pulseIntensity|alarm)$/],
    ['Labs', /./], // what is left of ESO's list is its lab values
  ];
  const TREAT_MED = /^(dose|measure|doseUnitId|route|routeId|indicationsForGiving|indicationForGivingIds)$/;
  const TREAT_COMMON = /^(provider|successful|patientResponse|responseId|complications|genInfoComplicationsMulti|priorToArrival|comments)$/;
  const TREAT_REST = /^(medication|medicalControl|physician|treatmentBy|agency|movedTo|indication|reason|modifiedBorgScale|pertinentNegative|pertinentNegativeReasons|stopTime|thirdPartyDataImportId|treatmentDate)$/;
  // ESO's own categories on its Flowchart (Airway, Critical Care, Defib/Cardio, IV Therapy, Medication, Other). Medication is the
  // list's own flag; Airway is ESO's list as captured 2026-12-02; the other three are not told apart yet and go under Other.
  const AIRWAY_NAMES = ['Advanced Ventilator Management', 'Back Blows', 'BiPAP/VPAP', 'Chest Thrusts', 'CPAP', 'Cricoid Pressure', 'Endotracheal Tube Monitoring', 'ETCO2 Digital Capnography', 'ETI Verification', 'Heimlich Maneuver', 'High Flow Nasal Cannula', 'iGEL', 'Magill Forcep', 'Manual Airway', 'Manual Ventilation (BVM)', 'Nasogastric Tube', 'Nasotracheal Intubation', 'Needle Cricothyroidotomy', 'NPA', 'OPA', 'Orogastric Tube', 'Orotracheal Intubation', 'Oxygen', 'PEEP', 'Pleural Decompression', 'Sedation Assist Intubation(SAI)', 'Simple Thoracostomy', 'Suction', 'Surgical Cricothyroidotomy', 'Tracheostomy Care', 'Tracheostomy Tube Replacement', 'Ventilator', 'Ventilator Care/Adjustment'].map(n => n.toLowerCase());
  // ESO's own categories, left to right as on its Flowchart. Each treatment in ESO's list names its category (`cat`), the fields its
  // form shows (`ff`) and the lists of its own site, size and device (`ls`); a list learned before that falls back to the med flag
  // and the airway names
  const TREAT_ORDER = ['Airway', 'Critical Care', 'Defib/Cardio', 'IV Therapy', 'Medication', 'Other'];
  const CAT_NAME = { 'Defib/Cardio/Pace': 'Defib/Cardio' }; // ESO's list names one category otherwise than its Flowchart button (seen 2026-12-03)
  const treatCat = (e) => (e.cat && (CAT_NAME[e.cat] || e.cat)) || (e.med ? 'Medication' : AIRWAY_NAMES.includes(String(e.n).trim().toLowerCase()) ? 'Airway' : 'Other');
  const treatCats = (all) => { const have = [...new Set(all.map(treatCat))]; return TREAT_ORDER.filter(c => have.includes(c)).concat(have.filter(c => !TREAT_ORDER.includes(c)).sort()); };
  const treatEntry = (it) => { const v = it && it.fields && it.fields[ITEM_KEY.treatment]; if (!v) return null; const kf = (catalog.fields || []).find(f => f.a === it.root + '.' + ITEM_KEY.treatment); return kf ? listOf(kf.l).find(e => String(e.id) === String(v.v)) || null : null; };
  // the list a treatment's choice field takes for this treatment: a medication's or an airway procedure's own patient response,
  // complications and medical control; the procedure's own site, size and device
  function treatField(it, m) {
    if (!it || it.kind !== 'treatment' || !['singleselect', 'multiselect'].includes(m.t) || m.rel === ITEM_KEY.treatment) return m;
    const e = treatEntry(it); if (!e) return m;
    const l = (e.med && m.lm) || (treatCat(e) === 'Airway' && m.la) || (e.ls && e.ls[m.rel]) || m.l;
    return l && l !== m.l ? { ...m, l } : m;
  }
  // what ESO's own screen shows for a treatment besides its General box when its list does not say (seen for a medication and for CPAP)
  const TREAT_FORMS = { med: ['dose', 'measure', 'doseUnitId', 'route', 'routeId'], cpap: ['pressure', 'flowRate', 'peep', 'fiO2', 'successful'], proc: ['successful'] };
  const TREAT_GENERAL = ['provider', 'patientResponse', 'responseId', 'genInfoComplicationsMulti', 'medicalControl', 'comments'];
  const TREAT_MOST = 12; // the treatments offered before the categories: two rows
  const TREAT_FIRST = 10; // this many of a treatment's own fields are on its form; a ventilator's sixty are under More about it
  function quickTreatPick(it, id) {
    const key = ITEM_KEY.treatment, members = memberFields(it.root), kf = members.find(m => m.rel === key);
    const e = listOf(kf.l).find(x => String(x.id) === String(id)); if (!e) return;
    if (it.fields[key] && String(it.fields[key].v) === String(e.id)) return;
    // a new one starts blank: only what it is, and who did it (the medic signed in, when they are on the run's crew)
    it.fields = { [key]: { r: kf.r, t: kf.t, v: e.id, l: kf.l } };
    const prov = members.find(m => m.rel === 'provider'); const crew = runCrew();
    const me = crew.length === 1 ? crew[0] : (userId && crew.find(c => c.pid && String(c.pid) === String(userId))) || (user ? crew.find(c => String(c.name).trim().toLowerCase() === String(user).trim().toLowerCase()) : null);
    if (prov && !prov.l && me) it.fields.provider = { r: prov.r, t: prov.t, v: me.itemId };
    quickPicked(kf, e.id, null);
  }
  // a choice field ESO's field list gives no choices for cannot be tapped: it is left for ESO
  const tappable = (m) => !['singleselect', 'multiselect', 'pertinentNegative'].includes(m.t) || !!m.l || /^provider$/.test(m.rel);
  function quickTreatBody(it, i, fieldRow, bare) { // `bare`: the boxes alone, as they are shown on the form under an alert (no heading, no groups to open)
    const F = it.fields || {}, mod = ed.quick.modal || {}, key = ITEM_KEY.treatment;
    const members = memberFields(it.root), kf = members.find(m => m.rel === key);
    if (!kf) return '';
    const all = listOf(kf.l), offered = all.filter(e => !e.off);
    const cur = F[key] ? all.find(e => String(e.id) === String(F[key].v)) : null;
    const small = 'style="padding:8px 14px;min-height:40px"';
    if (!cur) {
      // what the agency gives most, two rows of it, one tap each; then every one of ESO's categories
      const most = quickRank(kf, offered, null, null).slice(0, TREAT_MOST);
      return `<div data-treatpick>${most.length ? `<div class="qt" style="font-size:16px;margin:12px 0 8px">Used most</div><div class="qa" data-treatmost>${most.map(e => `<button type="button" class="bub" data-treatid="${esc(e.id)}">${esc(e.n)}</button>`).join('')}</div>` : ''}
        <div class="qt" style="font-size:16px;margin:14px 0 8px">${most.length ? 'Or pick from' : 'What was done?'}</div><div class="qa">${treatCats(offered).map(c => `<button type="button" class="bub" data-treatcat="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>`;
    }
    const cat = treatCat(cur);
    const usable = members.map(m => treatField(it, m)).filter(m => m.rel !== key && tappable(m) && !/Date$|softDeleted/.test(m.rel));
    const pickOf = (rels) => rels.map(rel => usable.find(m => m.rel === rel)).filter(Boolean);
    const general = pickOf(TREAT_GENERAL);
    // Not performed and Prior to arrival are a tap each at the top, as on ESO's own form. Not performed (it was called for and
    // not done) leaves only why and the comments; prior to arrival (done before the crew got there) asks its own day and time.
    const FLAGS = ['pertinentNegative', 'pertinentNegativeReasons', 'priorToArrival'];
    const flag = (rel) => members.find(m => m.rel === rel && m.t === 'boolean'), isOn = (rel) => !!(F[rel] && (F[rel].v === true || F[rel].v === 'true'));
    const flagBtn = (rel, label, title) => flag(rel) ? `<button type="button" class="bub ${isOn(rel) ? 'on' : ''}" data-tflag="${rel}" data-ti="${i}" ${small} title="${esc(title)}">${label}</button>` : '';
    const flags = `${flagBtn('pertinentNegative', 'Not performed', 'It was called for and was not done: say why')}${isOn('pertinentNegative') ? '' : flagBtn('priorToArrival', 'Prior to arrival', 'Done before you got to the patient, by someone else')}`;
    const head = `<div class="qtime"><span class="muted" style="font-weight:700">${esc(cat)}</span><button type="button" class="bub on" data-treatcat="${esc(cat)}" ${small} title="Tap to change it">${esc(cur.n)}</button><span style="flex:1"></span>${flags}</div>`;
    if (isOn('pertinentNegative')) {
      const why = usable.find(m => m.rel === 'pertinentNegativeReasons'), com = usable.find(m => m.rel === 'comments');
      return `${head}<div class="muted" style="padding:8px 0">Not performed: why it was not done, and anything to add. Nothing else is written for it.</div>${[why, com].filter(Boolean).map(m => fieldRow(m, F[m.rel], String(i))).join('')}`;
    }
    let first, other;
    if (Array.isArray(cur.ff)) {
      // ESO's own word on what this treatment's form shows
      const want = new Set(cur.ff.flatMap(k => k === 'dose' ? TREAT_FORMS.med : k === 'rate' ? [cur.ff.includes('ventilator') ? 'ventilatorRate' : 'pacingRate'] : [k]).concat(Object.keys(cur.ls || {})));
      const mine = usable.filter(m => want.has(m.rel) && !general.includes(m) && !FLAGS.includes(m.rel));
      first = mine.slice(0, TREAT_FIRST); other = mine.slice(TREAT_FIRST);
    } else {
      first = pickOf(TREAT_FORMS[cat === 'Medication' ? 'med' : String(cur.n).trim().toLowerCase() === 'cpap' ? 'cpap' : 'proc']);
      other = usable.filter(m => !first.includes(m) && !general.includes(m) && !TREAT_MED.test(m.rel) && !TREAT_REST.test(m.rel));
    }
    const row = (m) => fieldRow(m, F[m.rel], String(i));
    if (bare) return first.concat(general).map(row).join('');
    const used = new Set();
    const sections = TREAT_GROUPS.map(([name, re]) => { const ms = other.filter(m => !used.has(m) && re.test(m.rel)); ms.forEach(m => used.add(m)); return [name, ms]; }).filter(([, ms]) => ms.length);
    const open = mod.tgroup || null;
    return `${head}
      ${first.map(row).join('')}${general.map(row).join('')}
      ${sections.length ? `<div class="qa" style="padding:12px 0 4px" data-treatmore><span class="muted" style="font-weight:700;align-self:center">More about it:</span>${sections.map(([name, ms]) => { const n = ms.filter(m => F[m.rel]).length; return `<button type="button" class="bub ${open === name ? 'on' : ''}" data-tgroup="${esc(name)}" ${small}>${esc(name)}${n ? ` (${n})` : ''}</button>`; }).join('')}</div>` : ''}
      ${sections.filter(([name]) => name === open).map(([name, ms]) => `<div class="vg"><h4>${esc(name)}</h4><div>${ms.map(row).join('')}</div></div>`).join('')}`;
  }
  // "Vital 2", "Treatment 1 · Oxygen": an entry by its place among its kind, as it was entered
  function quickName(it) {
    const n = ed.items.filter(x => x.root === it.root).indexOf(it) + 1;
    if (it.kind === 'vital') return `Vital ${quickVitalNo(it)}`;
    if (it.kind === 'treatment') return `Treatment ${n}${it.fields[ITEM_KEY.treatment] ? ' · ' + itemTitle(it) : ''}`;
    return itemTitle(it);
  }
  // An entry question's card. A list (history, allergies, home medications, signs, protocols) is picked right there: bubbles, all
  // that apply, More for the rest. Vitals, assessments and treatments are one line each as entered in this stretch (tap to open)
  // and a button to add one, which offers a copy of an earlier one and the stretch's likely times.
  function quickEntryCard(q, answered, next) {
    const root = q.entry, kind = catalog.items[root], listed = LISTED.includes(kind);
    const wanted = quickEntryNeeded(q) && !answered;
    const cls = `qq entry${listed ? '' : ' half'}${next ? ' next' : ''}${wanted ? ' need' : ''}`;
    const title = `<div class="qt">${esc(qText(q))}${listed ? ' <span class="muted" style="font-weight:400">(all that apply)</span>' : ''}</div>`;
    if (listed) {
      const kf = memberFields(root).find(x => x.rel === ITEM_KEY[kind]); if (!kf) return '';
      const kb = quickBubbles(kf, listOf(kf.l), null);
      const chosen = ed.items.filter(it => it.root === root && it.fields[kf.rel]).map(it => listOf(kf.l).find(e => String(e.id) === String(it.fields[kf.rel].v))).filter(Boolean);
      return `<div class="${cls}" data-q="${esc(q.id)}" data-entry="${esc(root)}"${wanted ? ' title="ESO wants this on the run"' : ''}>${title}<div class="qa" data-listpick="${esc(root)}">${[...new Set(kb.list.concat(chosen))].map(e => quickBub(kf, e, quickListHas(root, e.id), 'data-listid')).join('')}${kb.all ? '' : `<button type="button" class="bub more" data-morelist="${esc(root)}">More…</button>`}</div></div>`;
    }
    const its = quickEntries(q);
    const chips = its.map(({ it, i }) => { const lacks = it.kind === 'vital' && vitalNeeds(it).length; return `<button class="chip ${lacks ? 'need' : it.sent ? 'sent' : ''}" data-openitem="${i}"${lacks ? ' title="ESO expects more in this vital: open it, what is missing is outlined in red"' : ''}>${esc(quickName(it))}${it.at ? ' · ' + esc(hhmm(it.at)) : ''}${it.sent ? ' · sent' : ''}</button>`; }).join('');
    return `<div class="${cls}" data-q="${esc(q.id)}" data-entry="${esc(root)}"${wanted ? ' title="ESO wants this on the run"' : ''}>${title}${chips ? `<div class="chips">${chips}</div>` : ''}<button type="button" class="addent" data-qadd="${esc(root)}">＋ ${esc(quickAddLabel(kind, its.length > 0, q.need && quickEntryNeeded(q)))}</button></div>`;
  }
  // ---- One page, and a feed (the owner's design, 2026-12-10). The form is every part of the call down one page, each under its
  // own heading with its times; the buttons at the top go to a part and follow the page as it is scrolled. Vitals, assessments and
  // treatments are no longer asked inside the parts: they have one button and one feed, in the order of their times, each marked
  // for what it is, with its own Copy. `qk.view`: 'form' (the default), 'feed', 'notes'.
  // ---- Narrative Data (the owner's design, 2026-12-10): the notes the AI narrative is written from, filled in on the Quick PCR
  // by the part of the call, with the same buttons at the top. They are the very notes ESO's narrative window keeps
  // (`ainar:<run>`), so what is put here is there when Generate AI Narrative is pressed: with every part done that window goes
  // straight to the check; with any still open it comes up with what is here. Nobody has to fill it in: it is for the AI narrative.
  let quickNar = null, quickNarTimer = null; // { recordId, notes }
  async function quickNarLoad(recordId) { const k = 'ainar:' + recordId, d = (await sget(k))[k]; quickNar = { recordId, notes: d && d.notes && typeof d.notes === 'object' ? d.notes : {} }; }
  function quickNarSave(now) { clearTimeout(quickNarTimer); const q = quickNar; if (!q) return; const go = async () => { const k = 'ainar:' + q.recordId, d = (await sget(k))[k] || {}; await sset({ [k]: { ...d, notes: q.notes, at: Date.now() } }); }; if (now) return go(); quickNarTimer = setTimeout(go, 400); }
  // the parts of the call the notes have, by what the form says of the call, and the part of the form each sits under
  function quickNarParts() {
    const a = ed.quick.ans, review = QPCR.findIndex(ph => ph.review), at = (id, d) => { const i = phaseOf(id); return i >= 0 && quickShown(QPCR[i]) ? i : d; };
    return [['toScene', 0], [qPatient(a) ? 'scene' : 'nopt', at('atPatient', 0)]].concat(qTransport(a) ? [['ride', at('lights2', review)], ['left', at('xfer', review)], ['drop', at('xfer', review)]] : [], [['else', review]]);
  }
  const quickNarOpen = () => quickNar ? quickNarParts().filter(([p]) => !aiNoteDone(quickNar.notes[p], p)).length : null;
  function quickNarButton() {
    const qk = ed.quick, on = qk.view === 'notes' && !qk.attView && !qk.pick && !qk.testPick, open = quickNarOpen();
    // red until every part has its note (the owner, 2026-12-10); a tick once they all do
    return `<button type="button" data-qact="notes" class="view ${on ? 'on' : ''} ${!on && open !== 0 ? 'need' : ''}" title="${on ? 'Back to the form' : 'What happened in each part of the call, for the AI narrative. Only needed if you mean to use the AI narrative.'}">${on ? 'Form' : 'Narrative Data'}${!on && open === 0 ? '<span class="cnt" style="background:#86efac">✓</span>' : !on && open ? `<span class="cnt" style="background:#fecaca">${open}</span>` : ''}</button>`;
  }
  function quickNotes() {
    if (!quickNar || quickNar.recordId !== ed.quick.recordId) return '<div class="muted">Opening your notes…</div>';
    const parts = quickNarParts(), secs = [...new Set(parts.map(x => x[1]))], open = quickNarOpen();
    return `<div data-nardisc style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:10px 14px;margin:0 0 14px;font-size:15px;color:#1e3a8a"><b>You do not have to fill this out</b> unless you intend to use the AI-generated narrative. It is what the narrative is written from: tap what applies in each part of the call, add your own bubbles for what you always say, type or say the rest, or press Nothing of Note. ${open ? `<span data-narleft>${open === 1 ? 'One part is' : `${open} parts are`} still red.</span>` : '<span data-narleft>Every part is done: the AI narrative will not ask for these again.</span>'}</div>
      ${secs.map(pi => `<section class="qsec" data-sec="${pi}"><div class="qsech" data-sech><h2>${esc(QPCR[pi].n)}</h2>${quickTimes(pi, true)}</div>${parts.filter(x => x[1] === pi).map(([p]) => aiNoteBox(quickNar.notes, p)).join('')}</section>`).join('')}
      <div class="stepnav"><button class="tb sec" data-qact="notes">Back to the form</button><span></span></div>`;
  }
  const quickFeedQ = (q) => !!q.entry && TIMED.includes(catalog.items[q.entry]);
  const quickFeedRoots = () => ['vital', 'assessment', 'treatment'].map(k => Object.keys(catalog.items || {}).find(r => catalog.items[r] === k)).filter(Boolean);
  // what the form or ESO still wants among them
  const quickFeedNeed = () => [...new Set(quickAll().filter(({ ph, q }) => quickFeedQ(q) && quickShown(ph, q) && q.need && quickEntryNeeded(q) && !quickAnswered(q)).map(({ q }) => catalog.items[q.entry]))];
  const FEED_NAME = { vital: 'Vital', assessment: 'Assessment', treatment: 'Treatment' };
  function quickFeedButton() {
    const qk = ed.quick, n = ed.items.filter(it => TIMED.includes(it.kind) && !quickEmpty(it)).length, need = quickFeedNeed().length || ed.items.some(it => it.kind === 'vital' && !quickEmpty(it) && vitalNeeds(it).length);
    return `<button type="button" data-qact="feed" class="view ${qk.view === 'feed' && !qk.attView ? 'on' : ''} ${need ? 'need' : ''}" title="Every vital, assessment and treatment of the call, in the order of their times">Vitals / Assessments / Treatments${n ? `<span class="cnt" style="background:${need ? '#fecaca' : '#86efac'}">${n}</span>` : ''}</button>`;
  }
  // the part of the call the page is at, with its two times, beside Pull CAD at the top (the owner, 2026-12-10: there as well as
  // on each part's own heading); it follows the page as it is scrolled
  // (only the two times, each under its own label: the part's name beside them said the same thing twice, the owner, 2026-12-10)
  function quickNow(pi) { const ph = QPCR[pi]; return ph && quickShown(ph) ? quickTimes(pi, true) : ''; }
  function quickCadHint() {
    const T = (currentRun() || {}).times || {}, at = (re) => { const k = Object.keys(T).find(x => re.test(x) && T[x]); return k ? T[k] : ''; };
    const missing = QPCR.some((ph, pi) => ph.times && quickShown(ph) && ph.times.some(([, re]) => !at(re)));
    return missing ? '<button type="button" class="cadhint" data-cadhint title="Closes the form and takes you to ESO\'s CAD Import button. The form is kept; come back with the Quick PCR button above it.">Pull CAD to update times ›</button>' : '';
  }
  // the part of the call that is going on now: the last one whose start is on the run (at the patient, where none is yet)
  function quickNowPart() { const rows = whenRows().filter(r => r.ms !== null && r.ms <= Date.now() + 60000); return rows.length ? rows[rows.length - 1].pi : phaseOf('atPatient'); }
  // every thing entered in an entry, as "name value" pairs
  function quickBreakdown(it) {
    const F = it.fields || {}, out = [];
    // a crew member (the provider of a treatment) is held by an id: said by name
    const people = (facilityTypes && facilityTypes.crew) || [], who = (v) => { const c = runCrew().find(x => String(x.itemId) === String(v) || String(x.pid) === String(v)), p = c ? null : people.find(x => String(x.id) === String(v)); return c ? titleName(c.name) : p ? titleName(p.name) : null; };
    const val = (f) => (Array.isArray(f.v) ? f.v : [f.v]).map(v => f.l ? String(nameOf(f.l, v)).trim() : f.t === 'boolean' ? (v === true || v === 'true' ? 'yes' : 'no') : who(v) || String(v)).join(', ');
    if (it.kind === 'vital') { const sys = F['bloodPressure.bloodPressureSystolic'], dia = F['bloodPressure.bloodPressureDiastolic']; if (sys || dia) out.push(['BP', `${sys ? sys.v : '?'}/${dia ? dia.v : '?'}`]); }
    // (a name two boxes share, "Rate", is said with the group it is in: "Pulse rate", "Respiration rate")
    const shown = memberFields(it.root).filter(m => F[m.rel] && !/bloodPressure(Systolic|Diastolic)$/.test(m.rel) && m.rel !== ITEM_KEY[it.kind] && !(isPN(m) && !F[m.rel].v));
    const label = (m) => { if (shown.filter(x => x.n === m.n).length < 2 || !m.rel.includes('.')) return m.n; const g = m.rel.split('.')[0].replace(/([a-z])([A-Z])/g, '$1 $2'); return g.charAt(0).toUpperCase() + g.slice(1).toLowerCase() + ' ' + String(m.n).toLowerCase(); };
    for (const m of shown) { const v = val(F[m.rel]); if (v !== '' && v !== 'undefined') out.push([label(m), v.length > 90 ? v.slice(0, 88) + '…' : v]); }
    if (it.kind === 'assessment') { const ab = (it.findings || []).filter(x => x && x.id && x.id !== 'No_Abnormalities' && x.id !== 'Not_Assessed').length; out.push(['Findings', ab ? `${ab} noted` : 'no abnormalities noted']); }
    return out;
  }
  // "Use": a vital that still lacks things (one read off a monitor has its numbers and little else) takes the rest from another
  // vital of the call, without a new copy being made (the owner, 2026-12-10). What it takes is what a copy keeps and it has not
  // got: how each thing was taken and what was observed, and the pain; never a number read off the patient, never an ECG (that
  // is a reading too), and not an "unable to obtain" for something this vital has. Nothing it already holds is changed.
  function quickVitalGives(T, S) {
    if (!T || !S || T === S || T.kind !== 'vital' || S.kind !== 'vital') return [];
    const M = memberFields(T.root);
    return Object.keys(S.fields || {}).filter(k => { if (T.fields[k] || VITAL_READ.test(k) || /^cardiacMonitoring\./.test(k)) return false;
      const m = M.find(x => x.rel === k), sp = m && isPN(m) ? pnSpec(m) : null; return !(sp && Object.keys(T.fields).some(x => sp[2].test(x))); });
  }
  // the entries of the feed in the order of their times (one said as minutes into a part not yet on the run after those with a time)
  function quickFeedList() {
    const rows = whenRows(true), order = (it) => it.at ? it.at : it.when ? 9e15 + rows.findIndex(r => r.k === it.when.k) * 1e4 + Number(it.when.m || 0) : 9.9e15;
    return ed.items.map((it, i) => ({ it, i })).filter(x => TIMED.includes(x.it.kind) && !quickEmpty(x.it)).sort((a, b) => order(a.it) - order(b.it) || a.i - b.i);
  }
  // a vital's number: its place among the call's vitals in the order of their times, so "Vital 2" is the second one down the feed,
  // and when one is deleted the ones after it move up (the owner, 2026-12-10). One with nothing in it yet is the next number.
  function quickVitalNo(it) { const vs = quickFeedList().filter(x => x.it.kind === 'vital').map(x => x.it), n = vs.indexOf(it); return n >= 0 ? n + 1 : vs.length + 1; }
  function quickFeed() {
    const qk = ed.quick, rows = whenRows(true), need = quickFeedNeed(), small = 'style="padding:8px 14px;min-height:40px;font-size:15px"';
    const list = quickFeedList();
    const where = (it) => { if (it.at) { const r = whenRowOf(rows.filter(x => x.ms !== null), it.at); return r ? `${r.label.replace(/\?$/, '')} · ${Math.max(0, Math.round((it.at - r.ms) / 60000))} min after ${r.from}` : ''; }
      if (it.when) { const r = rows.find(x => x.k === it.when.k); return r ? `${r.label.replace(/\?$/, '')} · ${it.when.m} min after ${r.from} (its time goes in once that time is on the run)` : ''; } return 'no time yet'; };
    // What a vital still lacks is said by name, in red, where the rest of it is: "Respirations __" (the owner, 2026-12-10: no more
    // opening it and scrolling for the one thing). A tap on a red one puts the number pad (or, for a pick, its choices) at the top
    // of the card; the number is punched, it turns into an ordinary line, done.
    const MISS = { 'respiration.respirationRate': 'Respirations', 'bloodPressure.bloodPressureSystolic': 'Systolic', 'bloodPressure.bloodPressureDiastolic': 'Diastolic', 'bloodPressure.bloodPressureMethodId': 'Blood pressure method', avpuId: 'AVPU' };
    const card = ({ it, i }) => { const needs = it.kind === 'vital' ? vitalNeeds(it) : [], lacks = needs.length, title = it.kind === 'vital' ? '' : itemTitle(it);
      const M = it.kind === 'vital' ? memberFields(it.root) : [], missName = (rel) => MISS[rel] || (M.find(m => m.rel === rel) || {}).n || rel;
      const pad = qk.feedPad && qk.feedPad.i === i ? qk.feedPad : null, pm = pad ? M.find(m => m.rel === pad.rel) : null, cur = !pm ? '' : pm.l ? (it.fields[pm.rel] ? it.fields[pm.rel].v : '') : String(pad.v || ''); // a number is held on the pad until Done
      const padHtml = !pm ? '' : `<div data-feedpad="${esc(pm.rel)}" style="border:2px solid #1d4ed8;background:#eff6ff;border-radius:12px;padding:10px 12px;margin:8px 0 0">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:8px"><b style="font-size:17px">${esc(missName(pm.rel))}</b>${pm.l ? '' : `<b data-feedval style="font-size:24px;min-width:56px;text-align:center;border-bottom:3px solid #1d4ed8;color:#1d4ed8">${esc(String(cur)) || '&nbsp;'}</b>`}<span style="flex:1"></span><button type="button" class="tb ${pm.l || cur ? 'pri' : 'sec'}" data-feedkey="done" data-fi="${i}" style="${pm.l || cur ? '' : 'opacity:.5'}"${pm.l || cur ? ' data-feedlit="1"' : ''}>✓ Done</button></div>
          ${pm.l ? `<div class="qa" style="display:flex;flex-wrap:wrap;gap:8px">${listOf(pm.l).filter(e => !e.off).map(e => `<button type="button" class="bub ${String(cur) === String(e.id) ? 'on' : ''}" data-feedopt="${esc(e.id)}" data-fi="${i}">${esc(String(e.n).trim())}</button>`).join('')}</div>`
            : `<div class="npad">${'1234567890'.split('').map(x => `<button type="button" data-feedkey="${x}" data-fi="${i}">${x}</button>`).join('')}<button type="button" class="fn" data-feedkey="back" data-fi="${i}" title="Delete the last digit">←</button><button type="button" class="fn" data-feedkey="clear" data-fi="${i}" title="Clear">C</button></div>`}</div>`;
      const missHtml = needs.map(rel => `<button type="button" data-feedmiss="${esc(rel)}" data-fi="${i}" title="Still missing: tap to put it in here" style="border:2px solid #dc2626;background:${pad && pad.rel === rel ? '#fee2e2' : '#fef2f2'};color:#b91c1c;border-radius:10px;padding:5px 12px;font:inherit;font-weight:800;cursor:pointer">${esc(missName(rel))} ${pad && pad.rel === rel && !pm.l && pad.v ? esc(String(pad.v)) : '__'}</button>`).join('');
      return `<div class="feed ${it.kind}${lacks ? ' lacks' : ''}" data-feeditem="${i}"><div class="fhead"><span class="fkind ${it.kind}">${FEED_NAME[it.kind]}${it.kind === 'vital' ? ' ' + quickVitalNo(it) : ''}</span><b>${it.at ? esc(hhmm(it.at)) : '--:--'}</b>${title ? `<span style="font-weight:700">${esc(title)}</span>` : ''}<span class="muted" data-feedwhere>${esc(where(it))}</span>${it.sent ? `<span class="muted" style="font-weight:700" data-feedsent>${itemChanged(it) ? '· changed, goes with Send to ESO' : '· on the run'}</span>` : ''}<span style="flex:1"></span>
        <span style="display:flex;gap:10px;flex:none;margin-left:auto" data-feedbtns><button type="button" class="bub" data-copyitem="${i}" ${small} title="A new one like this, without its time or the numbers read off the patient">⧉ Copy</button><button type="button" class="bub" data-openitem="${i}" ${small}>Open</button><button type="button" class="bub" data-delitem="${i}" style="padding:8px 14px;min-height:40px;font-size:15px;color:#b91c1c;border-color:#fca5a5" title="Delete this one: you are asked first">Delete</button></span></div>${padHtml}
        <div class="fbody" style="align-items:center">${quickBreakdown(it).map(([n, v]) => `<span><span class="muted">${esc(n)}</span> <b>${esc(v)}</b></span>`).join('') || (missHtml ? '' : '<span class="muted">nothing entered</span>')}${missHtml}</div>${lacks ? '<div style="color:#b91c1c;font-weight:700;margin-top:6px" data-feedlacks>ESO expects more in this vital: tap a red one to put it in here.</div>' : ''}${lacks ? (() => { const from = ed.items.map((x, n) => ({ x, n })).filter(({ x }) => x.kind === 'vital' && !quickEmpty(x) && quickVitalGives(it, x).length);
          return from.length ? `<div data-usebox style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px"><b title="Take the rest from another vital: how each thing was taken and what was observed, never its numbers">Use:</b>${from.map(({ x, n }) => `<button type="button" class="bub" data-usevital="${n}" data-useto="${i}" ${small}>${esc(quickName(x))}${x.at ? ' · ' + esc(hhmm(x.at)) : ''}</button>`).join('')}</div>` : ''; })() : ''}</div>`; };
    // (0.20.13; the owner, 2026-12-17) at the very top, so a vital is not copied when it was only meant to be finished
    return `<div data-usevscopy style="border:2px solid #1d4ed8;background:#eff6ff;border-radius:12px;padding:12px 16px;margin:0 0 14px;font-size:16px;line-height:1.45;color:#0f172a"><div style="font-size:20px;font-weight:800;letter-spacing:.3px;margin-bottom:4px">USE vs COPY</div>
        <div><b>COPY</b> is for starting a <b>new</b> one.</div>
        <div><b>USE</b> applies another one to one that is <b>already there</b>. It is the same as a copy, except it does not make a new one and it will not replace what is already in.</div>
        <canvas data-helpimg="use-vs-copy.jpg" role="img" aria-label="Where Copy is and where Use is" width="2" height="2" style="display:none;max-width:100%;height:auto;margin-top:10px;border:1px solid #bfdbfe;border-radius:10px;background:#fff"></canvas></div>
      <h2>Vitals, assessments and treatments</h2><div class="muted">Add one, then pick when it was done. They stack here in the order of their times. Copy starts a new one like it, without the time or the numbers.</div>
      <div class="qa feedadd" style="margin:12px 0;display:flex;gap:10px;flex-wrap:wrap" data-feedadd>${quickFeedRoots().map(r => `<button type="button" data-qadd="${esc(r)}">＋ ${FEED_NAME[catalog.items[r]]}</button>`).join('')}</div>
      ${need.length ? `<div data-feedneed style="color:#b91c1c;font-weight:700;margin:0 0 12px">Still wanted on this call: ${need.map(k => k === 'vital' ? 'two sets of vitals' : k === 'assessment' ? 'an assessment' : 'a treatment').join(', ')}.</div>` : ''}
      <div data-feed>${list.map(card).join('') || '<div class="muted">Nothing entered yet.</div>'}</div>
      <div class="stepnav"><button class="tb sec" data-qact="feed">Back to the form</button><span></span></div>`;
  }
  function quickContent(itemBody) {
    const qk = ed.quick, ph = QPCR[qk.step];
    quickMinsCheck();
    if (qk.attView) return quickAttView();
    if (qk.testPick) {
      return `<h2>Test call</h2><div class="muted">One tap answers the whole form for that kind of call, with a made-up patient (TEST, PATIENT), so it can be sent to a run you keep for testing. What is on the form now is replaced; what was already sent stays. Nothing goes to ESO until you press Send to ESO.</div>
        <div class="qa" style="margin:12px 0">${TEST_CALLS.map(([k, name]) => `<button type="button" class="bub" data-testsc="${k}">${esc(name)}</button>`).join('')}</div>
        ${(() => { // the baseline: a run with what a real call already has before the form (the unit, the addresses, signatures...), put in once by hand on ESO's own pages and pulled into each test run
          const b = testBase, here = b && b.recordId === qk.recordId, has = b && lastStatus && (lastStatus.runs || []).some(r => r.recordId === b.recordId);
          return `<h2 style="margin-top:18px">What a call already has</h2><div class="muted">Put the unit, the scene and destination addresses, signatures and the like into one run by hand, on ESO's own pages, and keep it as the baseline. Pulling it into another run writes those same things there (not its run number, and nothing the Quick PCR or a template wrote), so a test call's report shows only what that kind of call is missing. Keep the baseline run unlocked: a locked run is cleared from this device.</div>
            <div class="qa" style="margin:12px 0;align-items:center">${here ? '<b>This run is the baseline.</b>' : `<button type="button" class="bub" data-testbase="set">Keep this run as the baseline</button>`}
            ${b && !here ? (has ? `<button type="button" class="bub" data-testbase="put">Pull the baseline (${esc(b.incident || 'run')}) into this run</button>` : `<span class="muted">The baseline (${esc(b.incident || 'run')}) is no longer on this device: keep another.</span>`) : ''}</div>`; })()}
        <div class="stepnav"><button class="tb sec" data-qact="untest">Back to the form</button><span></span></div>`;
    }
    if (qk.pick) {
      const all = [...tpls.mine, ...tpls.shared, ...tpls.everyone];
      return `<h2>Use a template</h2><div class="muted">Its fields are put into this form over what is here; its vitals, treatments and other entries are added under ${esc(ph.n)}. Nothing goes to ESO until you press Send to ESO.</div>
        ${all.length ? all.map(t => `<div class="tpl" data-id="${esc(t.id)}"><div style="flex:1;min-width:160px"><div class="tn">${esc(t.name)}</div>${tplDesc(t) ? `<div class="desc">${esc(tplDesc(t))}</div>` : ''}<div class="by">${t.owner_id === userId ? 'yours' : 'shared by ' + esc(t.owner_name || '')} · ${esc(tplHeld(t))}</div></div><button class="tb pri" data-usetpl>Use</button></div>`).join('') : '<div class="muted">No templates yet.</div>'}
        <div class="stepnav"><button class="tb sec" data-qact="unpick">Back to the form</button><span></span></div>`;
    }
    if (qk.view === 'feed') return quickFeed();
    if (qk.view === 'notes') return quickNotes();
    let all = '';
    let next = true;
    const started = sceneStarted();
    const tabs = QPCR.map((p, i) => i).filter(i => quickShown(QPCR[i]));
    for (const pi of tabs) { const ph = QPCR[pi]; let html = '';
    for (const q of quickQs(pi)) {
      if (quickFeedQ(q)) continue; // in the feed, not in the form
      const answered = !!quickAnswered(q);
      const ask = !q.text && !q.check && !q.flag && q.id !== 'narrative' && q.id !== 'complaint2' && (!q.entry || q.need);
      // a question with two or three short answers takes half the width: two of them side by side, less to scroll
      const few = q.line ? true : q.entry || q.crew || q.mins || q.dob || q.weight || q.height || q.when || q.pl || q.check || q.flag || q.under || q.clock || q.times2 || q.zip ? false : q.opts ? (!q.many && q.opts.length <= 3 && q.opts.reduce((n, o) => n + o[1].length, 0) <= 30) : (() => { const f = q.field && quickField(q.field); if (!f) return false; if (f.t === 'boolean') return true; const es = f.l ? listOf(f.l) : []; return es.length > 0 && es.length <= 3 && es.reduce((n, e) => n + String(e.n).trim().length, 0) <= 30; })();
      const cls = `qq${few ? ' half' : ''}${!answered && next && ask ? ' next' : ''}${!answered && quickMust(pi, q, started) ? ' need' : ''}`; if (!answered && ask) next = false;
      if (q.flag) { html += `<div class="qflag" data-q="${esc(q.id)}"><button type="button" class="bub ${qk.ans[q.id] ? 'on' : ''}" data-qflag>${esc(qText(q))}</button>${qk.ans[q.id] ? '<span class="muted">No patient was reached: only how the call ended is asked here. Tap it again to take it back.</span>' : ''}</div>`; continue; }
      if (q.entry) { html += quickEntryCard(q, answered, !answered && cls.includes(' next')); continue; }
      if (q.line) { const scene = q.id !== 'addr' ? '' : `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:0 0 8px"><button type="button" class="bub" data-scenecopy style="padding:8px 14px;min-height:40px;font-size:15px">Copy from scene</button><span class="muted">If the address is the same as the scene address ONLY</span></div>${(qk.sceneList || []).length ? `<div class="qa" style="margin:0 0 8px">${qk.sceneList.map((x, i) => `<button type="button" class="bub" data-scenepick="${i}" style="padding:8px 14px;min-height:40px;font-size:15px">${esc([x.name, x.address1, x.zip].filter(Boolean).join(' · '))}</button>`).join('')}</div>` : ''}${qk.sceneNote ? `<div class="muted" data-scenenote style="margin:0 0 8px;color:#b45309">${esc(qk.sceneNote)}</div>` : ''}`;
        html += `<div class="${cls}" data-q="${esc(q.id)}"><div class="qt">${esc(qText(q))}</div>${scene}<input type="text" data-qline autocomplete="off" autocapitalize="characters" value="${esc(qk.ans[q.id] || '')}" style="width:100%;box-sizing:border-box;font:inherit;font-size:18px;font-weight:700;padding:10px 12px;border:1px solid #cbd5e1;border-radius:10px"></div>`; continue; }
      if (q.dob) {
        const d = qk.ans[q.id] || {}; const pad = (part, extra) => `<div class="npad" data-dobpad="${part}">${extra || ''}${'1234567890'.split('').map(x => `<button type="button" data-dobk="${x}">${x}</button>`).join('')}<button type="button" class="fn" data-dobk="back" title="Delete the last digit">←</button><button type="button" class="fn" data-dobk="clear" title="Clear">C</button></div>`;
        const lab = (t) => `<span class="muted" style="font-weight:700;min-width:54px;display:inline-block">${t}</span>`;
        if (q.days) {
          const d0 = callDay(), dy = (n) => { const x = new Date(d0); x.setDate(x.getDate() - n); return x; }, same = (x) => Number(d.m) === x.getMonth() + 1 && Number(d.d) === x.getDate() && String(d.y) === String(x.getFullYear());
          const which = same(dy(0)) ? 0 : same(dy(1)) ? 1 : null, other = qk.dayOpen === q.id || ((d.m || d.d || d.y) && which === null);
          const md = (x) => `${two(x.getMonth() + 1)}/${two(x.getDate())}`;
          html += `<div class="${cls}" data-q="${esc(q.id)}"><div class="qt">${esc(qText(q))} <span data-dobshow style="margin-left:10px;font-variant-numeric:tabular-nums;letter-spacing:1px;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:4px 10px">${esc(dobShow(d))}</span></div>
            <div class="qa">${[0, 1].map(n => `<button type="button" class="bub ${which === n ? 'on' : ''}" data-dayrel="${n}">${n ? (isToday(d0) ? 'Yesterday' : 'Day before') : (isToday(d0) ? 'Today' : 'Day of call')} ${md(dy(n))}</button>`).join('')}<button type="button" class="bub ${other ? 'on' : ''}" data-dayother>Another day</button></div>`;
          if (!other) { html += '</div>'; continue; }
          html += `<div style="height:10px"></div>
          <div style="display:flex;align-items:flex-end;gap:6px;flex-wrap:wrap;margin-bottom:8px"><span style="padding-bottom:10px">${lab('Month')}</span><div class="npad" data-dobmonths>${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((mn, i) => `<div class="mon"><small>${mn}</small><button type="button" data-dobm="${i + 1}" class="${Number(d.m) === i + 1 ? 'npick' : ''}">${i + 1}</button></div>`).join('')}</div></div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px">${lab('Day')}${pad('d')}</div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">${lab('Year')}${pad('y', ['19', '20'].map(c => `<button type="button" class="fn ${String(d.y || '').slice(0, 2) === c ? 'npick' : ''}" data-doby2="${c}" style="flex:0 0 46px;width:46px">${c}</button>`).join(''))}</div></div>`;
          continue;
        }
        html += `<div class="${cls}" data-q="${esc(q.id)}"><div class="qt">${esc(qText(q))} <span data-dobshow style="margin-left:10px;font-variant-numeric:tabular-nums;letter-spacing:1px;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:4px 10px">${esc(dobShow(d))}</span></div>
          <div style="display:flex;align-items:flex-end;gap:6px;flex-wrap:wrap;margin-bottom:8px"><span style="padding-bottom:10px">${lab('Month')}</span><div class="npad" data-dobmonths>${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((mn, i) => `<div class="mon"><small>${mn}</small><button type="button" data-dobm="${i + 1}" class="${Number(d.m) === i + 1 ? 'npick' : ''}">${i + 1}</button></div>`).join('')}</div></div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px">${lab('Day')}${pad('d')}</div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">${lab('Year')}${pad('y', ['19', '20'].map(c => `<button type="button" class="fn ${String(d.y || '').slice(0, 2) === c ? 'npick' : ''}" data-doby2="${c}" style="flex:0 0 46px;width:46px">${c}</button>`).join(''))}</div></div>`;
        continue;
      }
      if (q.weight) {
        const kg = qk.ans.weightUnit === 'kg', v = qk.ans[q.id] || '';
        html += `<div class="${cls}" data-q="${esc(q.id)}"><div class="qt">${esc(qText(q))} <span class="muted" style="font-weight:400;font-size:14px">written as an estimate</span></div><div class="nrow" style="justify-content:flex-start"><input type="text" data-in data-qnum inputmode="decimal" value="${esc(v)}" placeholder="${kg ? 'kg' : 'lb'}" data-max="${kg ? 453 : 999}" data-min="" data-re="^\\d{0,3}(\\.\\d{0,1})?$"><div class="npad" data-npad>${'1234567890'.split('').map(x => `<button type="button" data-np="${x}">${x}</button>`).join('')}<button type="button" data-np=".">.</button><button type="button" class="fn" data-np="back" title="Delete the last digit">←</button><button type="button" class="fn" data-np="clear" title="Clear">C</button></div><button type="button" class="bub ${kg ? '' : 'on'}" data-wunit="lb" style="padding:8px 14px;min-height:40px">lb</button><button type="button" class="bub ${kg ? 'on' : ''}" data-wunit="kg" style="padding:8px 14px;min-height:40px">kg</button></div></div>`;
        continue;
      }
      if (q.height) {
        const h = qk.ans[q.id] || {}; const lab = (t) => `<span class="muted" style="font-weight:700;min-width:54px;display:inline-block">${t}</span>`;
        html += `<div class="${cls}" data-q="${esc(q.id)}"><div class="qt">${esc(qText(q))} <span class="muted" style="font-weight:400;font-size:14px">written as an estimate</span></div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px">${lab('Feet')}<div class="npad">${[1, 2, 3, 4, 5, 6, 7].map(n => `<button type="button" data-hft="${n}" class="${Number(h.ft) === n ? 'npick' : ''}">${n}</button>`).join('')}</div></div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">${lab('Inches')}<div class="npad">${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(n => `<button type="button" data-hin="${n}" class="${h.in !== undefined && h.in !== null && Number(h.in) === n ? 'npick' : ''}">${n}</button>`).join('')}</div></div></div>`;
        continue;
      }
      if (q.crew) {
        const cs = quickCrew();
        html += `<div class="${cls}${answered ? '' : ' need'}" data-q="${esc(q.id)}"${answered ? '' : ' title="ESO wants a role for everyone on the run"'}><div class="qt">${esc(qText(q))}</div>${cs.length ? cs.map(c => `<div class="crewrow" data-crew="${esc(c.itemId)}"><b>${esc(c.name)}</b><div class="qa">${CREW_ROLES.map(([short, full, id]) => `<button type="button" class="bub ${c.roles.includes(String(id)) ? 'on' : ''}" data-role="${id}" title="${esc(full)}" style="padding:8px 14px;min-height:40px">${esc(short)}</button>`).join('')}</div></div>`).join('') : '<div class="muted">The crew is not on the run yet. Add them in ESO (or pull CAD), then come back.</div>'}</div>`;
        continue;
      }
      if (q.zip) {
        const z = qk.ans.zip || '', full = z.length === 5, list = full ? (qk.places || {})[z] : null, pl = qk.ans.place;
        if (full && list === undefined && qk.placeFail !== z) quickPlaces(z);
        const under = !full ? '' : Array.isArray(list)
          ? (list.length === 0 ? '<div class="muted" style="margin-top:8px">ESO has no place for this zip: the city and the county are entered in ESO.</div>'
            : list.length === 1 ? `<div style="margin-top:8px;font-weight:700">${esc(list[0].city)}, ${esc(list[0].state || '')} · ${esc(list[0].county)} County</div>`
              : `<div class="muted" style="margin:8px 0 6px">This zip is in more than one county. Which one?</div><div class="qa">${list.map(p => `<button type="button" class="bub ${pl && placeKey(pl) === placeKey(p) ? 'on' : ''}" data-place="${esc(placeKey(p))}">${esc(placeName(p, list))}</button>`).join('')}</div>${pl ? `<div style="margin-top:8px;font-weight:700">${esc(pl.city)}, ${esc(pl.state || '')}</div>` : ''}`)
          : list === 'wait' ? '<div class="muted" style="margin-top:8px">Looking up the city and the county…</div>'
            : pl ? `<div style="margin-top:8px;font-weight:700">${esc(pl.city)}, ${esc(pl.state || '')} · ${esc(pl.county)} County</div>` : '<div class="muted" style="margin-top:8px">The city and the county are looked up when the form is sent (no answer from ESO just now).</div>';
        html += `<div class="${cls}" data-q="${esc(q.id)}"><div class="qt">${esc(qText(q))} <span data-zipshow style="margin-left:10px;font-variant-numeric:tabular-nums;letter-spacing:2px;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:4px 10px">${esc(z.padEnd(5, '_'))}</span></div><div class="npad" data-zippad>${'1234567890'.split('').map(x => `<button type="button" data-zipk="${x}">${x}</button>`).join('')}<button type="button" class="fn" data-zipk="back" title="Delete the last digit">←</button><button type="button" class="fn" data-zipk="clear" title="Clear">C</button></div>${under}</div>`;
        continue;
      }
      if (q.when) { const v = qk.ans[q.id] === undefined ? null : qk.ans[q.id]; html += `<div class="${cls}" data-q="${esc(q.id)}"><div class="qt">${esc(qText(q))}</div>${quickWhen(whenMs(v, whenRows(true)), 'data-walert', { bare: true, all: true, v })}</div>`;
        // what ESO keeps with the alert itself (who called it, the response, what was said) drops in under its time, to be answered
        // here and not hunted for in the feed (the owner, 2026-12-10). It is the alert's own entry: the same boxes its window has.
        { const ai = ed.items.findIndex(it => it.alert === q.when), body = ai >= 0 && itemBody ? quickTreatBody(ed.items[ai], ai, itemBody.row, true) : '';
          if (body.trim()) html += `<div class="qq qinline" data-alertcard="${esc(q.when)}" data-item="${ai}"><div class="qt">${esc(q.when)}: its details</div>${body}</div>`; }
        continue; }
      if (q.clock) {
        const v = qk.ans[q.id] || {}, t = v.t || '', d0 = callDay(), dd = (n) => { const x = new Date(d0); x.setDate(x.getDate() - n); return `${two(x.getMonth() + 1)}/${two(x.getDate())}`; };
        html += `<div class="${cls}" data-q="${esc(q.id)}"><div class="qt">${esc(qText(q))} <span data-clockshow style="margin-left:10px;font-variant-numeric:tabular-nums;letter-spacing:1px;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:4px 10px">${esc(t.slice(0, 2).padEnd(2, '_'))}:${esc(t.slice(2).padEnd(2, '_'))}</span></div>
          <div class="qa" style="align-items:center">${[0, 1].map(n => `<button type="button" class="bub ${(v.d || 0) === n ? 'on' : ''}" data-clockday="${n}" style="padding:8px 14px;min-height:40px">${n ? (isToday(d0) ? 'Yesterday' : 'Day before') : (isToday(d0) ? 'Today' : 'Day of call')} ${dd(n)}</button>`).join('')}<div class="npad" data-clockpad>${'1234567890'.split('').map(x => `<button type="button" data-clockk="${x}">${x}</button>`).join('')}<button type="button" class="fn" data-clockk="back" title="Delete the last digit">←</button><button type="button" class="fn" data-clockk="clear" title="Clear">C</button></div></div></div>`;
        continue;
      }
      if (q.times2) {
        const t2 = quickOnsetLkw(), A = t2.A, on = A.on === 'l' && !t2.same ? 'l' : 'o', d0 = callDay();
        const md = (ms) => { const x = new Date(ms); return `${two(x.getMonth() + 1)}/${two(x.getDate())}`; }, part = (x) => { const t = (x && x.t) || ''; return `${t.slice(0, 2).padEnd(2, '_')}:${t.slice(2).padEnd(2, '_')}`; };
        // what each shows: the digits being punched in, else the time it has (with its day when that is not the day of the call), else blanks
        const show = (k) => { const x = k === 'o' ? A.o : A.l, ms = k === 'o' ? t2.onset : t2.lkw; if (x && x.t && x.t.length < 4) return part(x); if (ms == null) return '__:__'; return `${hhmm(ms)}${ymd(new Date(ms)) === ymd(d0) ? '' : ' · ' + md(ms)}`; };
        const cur = on === 'o' ? A.o : A.l, box = 'margin-left:8px;font-variant-numeric:tabular-nums;letter-spacing:1px;background:#fff;color:#111;border:1px solid #cbd5e1;border-radius:8px;padding:3px 9px';
        const late = t2.late, clash = t2.clash;
        html += `<div class="${cls}${clash || late ? ' need' : ''}" data-q="${esc(q.id)}"${clash ? ' data-t2clash="1"' : ''}><div class="qt">${esc(qText(q))} <span class="muted" style="font-weight:400;font-size:14px">both marked estimated in ESO</span></div>
          <div class="qa" style="align-items:center">
            <button type="button" class="bub ${on === 'o' ? 'on' : ''}" data-t2pick="o" title="Punch the onset time in on the pad">Onset <span data-t2show="o" style="${box}">${esc(show('o'))}</span></button>
            <button type="button" class="bub ${on === 'l' ? 'on' : ''}" data-t2pick="l" title="A last known well time of its own: punch it in on the pad">Last known well <span data-t2show="l" style="${box}">${esc(show('l'))}</span></button>
            <button type="button" class="bub ${t2.same ? 'on' : ''}" data-t2same title="The last known well is the same time as the onset">Same as onset</button></div>
          <div class="qa" style="align-items:center;margin-top:10px"><span class="muted" style="font-weight:700">${on === 'o' ? 'Onset' : 'Last known well'}:</span>${[0, 1].map(n => { const x = new Date(d0); x.setDate(x.getDate() - n); return `<button type="button" class="bub ${((cur && cur.d) || 0) === n && cur && cur.t ? 'on' : ''}" data-t2day="${n}" style="padding:8px 14px;min-height:40px">${n ? (isToday(d0) ? 'Yesterday' : 'Day before') : (isToday(d0) ? 'Today' : 'Day of call')} ${two(x.getMonth() + 1)}/${two(x.getDate())}</button>`; }).join('')}<div class="npad" data-t2pad>${'1234567890'.split('').map(x => `<button type="button" data-t2k="${x}">${x}</button>`).join('')}<button type="button" class="fn" data-t2k="back" title="Delete the last digit">←</button><button type="button" class="fn" data-t2k="clear" title="Clear">C</button></div></div>
          <div class="muted" data-t2note style="margin-top:8px${late || clash ? ';color:#b91c1c;font-weight:700' : ''}">${clash ? esc(clash) : late ? 'The last known well is after the onset: check the two times.' : !t2.punched && t2.base != null ? 'The onset is worked out from how long it has been going on. Punch in the time (24-hour) when it is known.' : t2.onset == null ? 'Answer how long it has been going on, or punch in the onset time (24-hour).' : !t2.same && t2.lkw == null ? 'Punch in the last known well time (24-hour), or tap Same as onset.' : 'Times are 24-hour.'}</div></div>`;
        continue;
      }
      if (q.mins) {
        const opts = quickMinsOpts(q), v = qk.ans[q.id], isTime = v !== undefined && String(v)[0] === '@', other = v !== undefined && !isTime && !opts.some(o => o[0] === String(v));
        const end = minsEnd(q), note = (qk.minsNote || {})[q.id];
        const box = 'font:inherit;font-size:16px;font-weight:700;padding:11px 10px;border:1px solid #cbd5e1;border-radius:24px;text-align:center';
        html += `<div class="${cls}" data-q="${esc(q.id)}"><div class="qt">${esc(qText(q))} <span class="muted" style="font-weight:400;font-size:14px">${esc(q.fills)}${end ? `, no later than ${esc(end.label)} ${esc(end.hm)}` : ''}</span></div>
          <div class="qa" style="align-items:center">${opts.map(([val, label]) => `<button type="button" class="bub ${!isTime && String(v) === val ? 'on' : ''}" data-qminsv="${esc(val)}" style="padding:10px 16px;min-width:52px">${esc(label)}</button>`).join('')}<input type="text" data-qmins inputmode="numeric" maxlength="3" placeholder="other" title="Another number of minutes" value="${other ? esc(v) : ''}" style="width:80px;${box}"><span class="muted" style="font-weight:700">or the time</span><input type="text" data-qminstime data-hm inputmode="numeric" maxlength="5" placeholder="HH:MM" title="${esc(q.says)} time, 24-hour" value="${esc(quickMinsTime(q))}" style="width:92px;${box}"></div>
          ${note ? `<div class="minsnote" data-minsnote>${esc(note)}</div>` : !minsBase(q) && v !== undefined && !isTime ? `<div class="muted" style="margin-top:8px">The time it is counted from is not on the run yet: the time is filled in once it is.</div>` : ''}</div>`;
        continue;
      }
      if (q.text) { html += `<div class="${cls}" data-q="${esc(q.id)}"><div class="qt">${esc(qText(q))}</div><textarea data-qtext placeholder="${esc(AI_NUDGE)}">${esc(qk.ans[q.id] || '')}</textarea><div style="margin-top:8px">${micHtml(q)}</div></div>`; continue; }
      if (q.check) { html += `<div class="aihead" data-q="${esc(q.id)}"><div>${esc(qText(q))}</div><label><input type="checkbox" data-qcheck ${qk.ans[q.id] ? 'checked' : ''}> ${esc(q.check)}</label></div>`; continue; }
      if (q.pl) {
        // a list of sentences: closed it shows what was picked; opened, every sentence to tap (and a box for what none of them says)
        const list = q.pl(qk.ans), a = qk.ans[q.id] || {}, picked = a.p || [], open = qk.plOpen === q.id;
        const chip = ([k, label]) => `<button type="button" class="bub phr ${picked.includes(k) ? 'on' : ''}" data-plk="${esc(k)}">${kwHtml(label)}</button>`;
        html += `<div class="${cls}${q.need && !answered ? ' need' : ''}" data-q="${esc(q.id)}"${q.need && !answered ? ' title="Needed to use the AI narrative writer"' : ''}><div class="qt">${esc(qText(q))}${open ? ' <span class="muted" style="font-weight:400">(all that apply)</span>' : ''}</div>${open
          ? `<div class="qa">${list.map(chip).join('')}</div>${q.box ? `<textarea data-pltext placeholder="${esc(q.ai ? AI_NUDGE : q.box)}" style="margin-top:10px">${esc(a.t || '')}</textarea>` : ''}<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:10px"><button type="button" class="tb pri" data-pldone>Done</button>${q.ai && q.box ? micHtml(q) : ''}</div>`
          : `${picked.length ? `<div class="qa">${list.filter(([k]) => picked.includes(k)).map(chip).join('')}</div>` : ''}${a.t ? `<div style="margin:8px 0 0">${esc(a.t)}</div>` : ''}<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:${picked.length || a.t ? 10 : 0}px"><button type="button" class="tb sec" data-plopen>${answered ? 'Change…' : 'Choose…'}</button>${q.ai && q.box ? micHtml(q) : ''}</div>`}${q.id === 'necessity' && quickJustification() ? `<div class="muted" data-plnote style="margin-top:8px">Goes to ESO as Justification for Transfer: ${esc(quickJustification())}</div>` : ''}</div>`;
        continue;
      }
      if (q.fac) {
        const [side, what] = q.fac, f = facDef(side, what), es = facEntries(side, what), picked = es.find(x => String(x.id) === String(qk.ans[q.id])), open = !!(qk.facMore && qk.facMore[q.id]);
        const all = [...new Set(quickRank(f, es, f.a, FAC_TOP[what]).concat(es))]; let list = open ? all : all.slice(0, 10); if (picked && !list.includes(picked)) list = list.concat([picked]);
        html += `<div class="${cls}" data-q="${esc(q.id)}"><div class="qt">${esc(qText(q))}</div><div class="qa">${list.map(e => `<button type="button" class="bub ${picked === e ? 'on' : ''}" data-facpick="${esc(String(e.id))}">${esc(String(e.n).trim())}</button>`).join('')}${all.length > 10 ? `<button type="button" class="bub more" data-facmore>${open ? 'Fewer' : `More (${all.length - list.length})`}</button>` : ''}</div></div>`;
        continue;
      }
      if (q.field) {
        const f = quickField(q.field), cur = ed.fields[f.a];
        const hint = '';
        const more = q.more && qk.ans[q.more[0]] !== 'yes' ? `<button type="button" class="tb sec" data-qmore-q="${esc(q.more[0])}" style="margin-top:8px">＋ ${esc(q.more[1])}</button>` : '';
        html += `<div class="${cls}" data-q="${esc(q.id)}"><div class="qt">${esc(qText(q))}</div>${hint}<div class="tf ${cur ? 'on' : ''}" data-key="${esc(f.a)}" style="display:block;border:0;padding:0"><input type="checkbox" data-sel ${cur ? 'checked' : ''} style="display:none">${q.under ? quickInputFor(f, cur ? cur.v : null, f.a) : quickInputFor(f, cur ? cur.v : null, f.a, q.top, q.max)}</div>${(() => { const u = q.under && quickField(q.under); if (!u) return ''; const cu = ed.fields[u.a]; return `<div class="tf ${cu ? 'on' : ''}" data-key="${esc(u.a)}" style="display:block;border:0;padding:0;margin-top:10px"><input type="checkbox" data-sel ${cu ? 'checked' : ''} style="display:none">${quickInputFor(u, cu ? cu.v : null, u.a, q.top, q.max)}</div>`; })()}${more}</div>`;
        continue;
      }
      const v = qk.ans[q.id]; const on = (x) => (Array.isArray(v) ? v : [v]).includes(x);
      html += `<div class="${cls}" data-q="${esc(q.id)}"><div class="qt">${esc(qText(q))}${q.many ? ' <span class="muted" style="font-weight:400">(all that apply)</span>' : ''}</div><div class="qa">${q.opts.filter(([val]) => !q.optShow || q.optShow(val, qk.ans)).map(([val, label]) => `<button type="button" class="bub ${v !== undefined && on(val) ? 'on' : ''}" data-qv="${esc(val)}">${esc(label)}</button>`).join('')}</div></div>`;
    }
    // Unable to obtain: a small button in the title of each card ESO has one for; its reasons open beside it
    for (const q of quickQs(pi)) {
      const d = utoDef(q); if (!d || !d.l) continue;
      const at = html.indexOf(`data-q="${esc(q.id)}"><div class="qt">`); if (at < 0) continue;
      const e = utoOf(q), open = qk.utoOpen === q.id, small = 'style="padding:4px 12px;min-height:32px;font-size:14px"';
      const ctl = `<span class="utoq" style="float:right;display:inline-flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;margin-left:10px">${e ? `<button type="button" class="bub on" data-utoq-clear ${small} title="Tap to take it back">UTO: ${esc(String(e.n).trim())}</button>`
        : open ? listOf(d.l).map(x => `<button type="button" class="bub" data-utoq-pick="${esc(x.id)}" ${small}>${esc(String(x.n).trim())}</button>`).join('') + `<button type="button" class="bub more" data-utoq-open ${small}>✕</button>`
          : `<button type="button" class="bub more" data-utoq-open ${small} title="Unable to obtain: pick why">UTO</button>`}</span>`;
      const ins = at + `data-q="${esc(q.id)}"><div class="qt">`.length; html = html.slice(0, ins) + ctl + html.slice(ins);
    }
    if (ph.review && (qk.test || qk.testReport)) html = quickTestBox() + html;
    if (html) html = `<div class="qgrid">${html}</div>`;
    if (ph.review) {
      const b = quickBody(); const nf = Object.keys(b.fields).length, ni = b.items.length, ne = (b.edits || []).length, sent = ed.items.filter(it => it.sent && !itemChanged(it)).length, ng = (qk.gone || []).length;
      const miss = Object.values(qk.miss).flat();
      const waitT = ed.items.filter(it => !it.sent && !quickEmpty(it) && TIMED.includes(it.kind) && !it.at).length;
      html += `<h2>${autoOn() ? 'On the run in ESO' : 'Ready to send'}</h2>${autoOn() ? `<div data-qautonote style="margin:0 0 6px">What you enter goes onto ${esc(qk.incident || 'the open run')} by itself, a few seconds after you enter it. <b>Send to ESO</b> sends everything again at once.${waitT ? ` <b>${waitT} entr${waitT === 1 ? 'y is' : 'ies are'} waiting for a time</b> before ${waitT === 1 ? 'it' : 'they'} can go.` : ''}</div>${(qk.refusedSay || []).length ? `<div class="qq" data-qrefused style="border-color:#dc2626"><div class="qt" style="font-size:16px">ESO would not take (${qk.refusedSay.length})</div>${qk.refusedSay.map(m => `<div class="fact"><span>${esc(m.t || m)}</span></div>`).join('')}<div class="muted" style="margin-top:6px">These were left out. Change the value and it is tried again; the details are in the ESO Save log.</div></div>` : ''}` : ''}<div data-qsummary${autoOn() ? ' class="muted"' : ''}>${nf} field${nf === 1 ? '' : 's'}${ni ? ` and ${ni} entr${ni === 1 ? 'y' : 'ies'} (vitals, treatments, history…)` : ''} to write onto ${esc(qk.incident || 'the open run')}${ne ? `; <b data-qedits>${ne} entr${ne === 1 ? 'y' : 'ies'} on the run changed here</b>` : ''}${sent ? `; ${sent} entr${sent === 1 ? 'y' : 'ies'} already on the run` : ''}.${ng ? ` <b data-qgone>${ng} to take off the run in ESO: ${esc((qk.gone || []).map(x => String(x.n || '').trim() || 'an entry').join(', '))}.</b>` : ''}</div>
        ${quickWants().length ? `<div class="qq" data-qwants style="border-color:#dc2626"><div class="qt" style="font-size:16px">ESO still wants (${quickWants().length})</div>${quickWants().map(m => `<div class="fact"><span>${esc(m)}</span></div>`).join('')}<div class="muted" style="margin-top:6px">From ESO's own validation of the run as it is now, less what this form is about to send. A time in brackets is the entry ESO means: an entry "Out of Sequence" has a time that does not fit the order of the call's own times.</div></div>` : ''}
        ${quickOwnMiss().length ? `<div class="muted" data-ownmiss style="color:#b45309;margin-top:6px">Not sent yet: ${esc(quickOwnMiss().join('; '))}.</div>` : ''}
        ${miss.length ? `<div class="muted" style="color:#b45309;margin-top:6px">Not set, because this ESO has no such choice: ${esc(miss.join('; '))}. Set ${miss.length === 1 ? 'it' : 'them'} in ESO.</div>` : ''}
        <div class="muted" style="margin:6px 0 10px">What is already on the run for these fields is replaced. With no signal it is held and goes when signal is back. The form stays here afterwards, so you can add to it and send again.</div>
        ${quickSendBtn('margin-top:8px;font-size:18px;padding:16px 28px;min-width:11em')}${attWaiting(qk.recordId).length ? `<div class="muted" data-attgo style="margin-top:8px">${attWaiting(qk.recordId).length} attachment${attWaiting(qk.recordId).length === 1 ? ' goes' : 's go'} with it.</div>` : ''}`;
    }
    all += `<section class="qsec" data-sec="${pi}"><div class="qsech" data-sech><h2>${esc(ph.n)}</h2>${quickTimes(pi, true)}</div>${html}</section>`;
    }
    return all;
  }
  let quickSaveTimer = null;
  // ---- The AI (0.15.77; the owner's design, 2026-12-07). A feature the owner turns on (`ai`). The key is never here: the
  // agency's Supabase project has a function (`esosave-ai`, its source in supabase/functions) that holds it. What goes to it
  // is `aiSummary()`: the form's answers and entries in words, WITHOUT the patient's name, date of birth, address, zip, phone
  // or SSN (the questions marked `priv` are never in it; the age is worked out here). Three things:
  //   analyze  -> what is missing for a complete narrative, as questions with answers to tap (`qk.ai.qs`, `qk.ai.ans`)
  //   generate -> the narrative, under the literal headings D: A: C: H: A: Rx: T: M: S:, into ESO's narrative box for the medic to read and correct
  //   check    -> the whole run looked over; with what is known here (the call log, ESO's validation, the paperwork) it is
  //               `qk.ai.checks`, kept for the billers in the website's table `esosave_run_checks` (no name in it)
  const AI_FN = `${SITE_FN}/esosave-ai`;
  const AI_CHECKS = { callLog: 'Run number in the call log', eso: 'ESO\'s own validation', paperwork: 'Paperwork attached', narrative: 'Narrative written', complaint: 'Chief complaint', history: 'History', assessment: 'Assessment', treatment: 'Treatments', transport: 'Transport and hand-over', necessity: 'Medical necessity', signatures: 'Signatures', transfer: 'Transfer or discharge details', consistency: 'Narrative agrees with the run' };
  const aiCall = (phase, extra) => fnCall(AI_FN, { phase, ...extra });
  async function fnCall(url, body) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 150000);
    try {
      const r = await fetch(url, { method: 'POST', signal: ctl.signal, headers: { apikey: AGENCY_DB.key, Authorization: 'Bearer ' + AGENCY_DB.key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j || j.error) throw new Error((j && j.error) || `the AI answered ${r.status}`);
      return j;
    } catch (e) { throw new Error(e && e.name === 'AbortError' ? 'the AI took too long to answer' : e && /Failed to fetch|NetworkError|Load failed/i.test(e.message || '') ? 'no signal, or the AI is not reachable' : (e && e.message) || 'no answer'); } finally { clearTimeout(t); }
  }
  const aiNew = () => ({ qs: null, ans: {}, last: '', checks: null, pre: false, wants: null, audits: 0 });
  const AI_AUDITS = 3; // how many times a run may be read by the AI before its narrative: the first, and two more after changes
  // Acknowledge (the owner, 2026-12-08: "an acknowledge button for the crew, for every situation I don't think of"): the crew has
  // seen the card and closes it. With words, they go in the narrative; with none, the narrative says nothing of it. A card where
  // two things in the run do not agree is not closed without words. What was acknowledged is listed for the billers.
  const aiDone = (q, x) => !!(x && (x.applied || (x.p || []).length || norm(x.t || '') || (x.ack && q.kind !== 'conflict')));
  const aiQ = (ai, id) => (ai.qs || []).find(q => q.id === id) || {};
  const aiOpen = (ai) => (ai.qs || []).filter(q => !aiDone(q, ai.ans[q.id] || {})).length;
  let aiGiven = null, aiGivenOpen = false; // what the AI was last given of a run, for the owner to look at (never kept)
  const runStamp = (recordId) => { const r = lastStatus && (lastStatus.runs || []).find(x => x.recordId === recordId); return r ? Number(r.lastSavedAt || 0) : 0; };
  const aiState = () => { const qk = ed.quick; if (!qk.ai) qk.ai = aiNew(); if (!qk.ai.ans) qk.ai.ans = {}; return qk.ai; };
  const aiAnswers = (ai) => (ai.qs || []).map(q => { const x = ai.ans[q.id] || {}, said = (x.applied ? [`Corrected on the PCR: ${x.applied}`] : (x.p || [])).concat(norm(x.t || '') ? [norm(x.t)] : []).join('; ');
    return { question: q.question, answer: !aiDone(q, x) ? '' : x.ack ? (said ? `ACKNOWLEDGED BY THE CREW: ${said}` : 'ACKNOWLEDGED BY THE CREW, NOTHING TO ADD') : said }; }).filter(x => x.answer);
  // ---- (0.17.10: a person can take a default narrative button away for themselves and bring it back. See `offBubs`.)
  // ---- (0.17.12: what a vital lacks is named in red on its card and put in there. See `quickFeed`.)
  // ---- (0.17.8: Use, on a vital that lacks things in the feed: the rest from another vital. See `quickVitalGives`.)
  // ---- (0.17.5: an alert's own details drop in under its time on the form; a provider is said by name in the feed.)
  // ---- (0.17.3: a monitor's printouts are photographed one after another and read once. See `attKeep`, `attMoreDone`.)
  // ---- (0.17.0: the Quick PCR is one page, with a feed of the vitals, assessments and treatments. See `quickFeed`, `quickContent`.)
  // ---- (0.16.8: a 12-lead off a printout always goes in.)
  // ---- (0.16.7: a printout's line becomes vitals only with a blood pressure; a 500 from ESO is narrowed down. See `aiReadDoc`, inject's `saveOpsIsolating`.)
  // ---- (0.16.6: the PCS checks start as the owner's short list; older revisions of the form are read. See `PCS_CHECKS`.)
  // ---- (0.16.5: a paper removed or replaced takes its report with it. See `aiDocsDrop`.)
  // ---- (0.16.4: a template made from a run never takes the run's narrative. See `makeTemplateFromRun`.)
  // ---- (0.16.2: the AI reads the HFS 2270, not the website's reader. See `pcsRead`.)
  // ---- (0.16.1: "Take a photo" on a desktop browser takes it from the webcam. See `attWebcam`.)
  // ---- (0.16.0: a Physician Certification is checked against the agency's own list of HFS 2270 checks (Management), read once,
  // and its result goes to the billers. See `PCS_CHECKS`, `pcsCheck`.)
  // ---- (0.15.99: how long, the onset and the last known well are checked against each other by arithmetic, here; the narrative
  // never carries both sides of a conflict.)
  // ---- (0.15.98: the Quick PCR shows the onset and the last known well in one box, with Same as onset and the number pad.)
  // ---- (0.15.97: possible conflicts are a list of their own, not counted in the scores or in what is to fix.)
  // ---- (0.15.96: whether a report goes back is a rule on the two scores, not the AI's call. See `aiSendBack`.)
  // ---- (0.15.95: two things of ESO's own that the AI took for the crew's are no longer passed on as such: the name of the first
  // provider signature line ("lead") and the figure of the body diagram.)
  // ---- (0.15.94: one answer, worth sending back or not, by whether a correction would change the outcome; on a No, the line that
  // incorrect data still goes back. The audit opinion and the always-on rule of 0.15.93 are gone: the owner did not ask for them.)
  // ---- (0.15.93: sending back is about the data, never polish; an opinion on whether the transport is worth an audit; the rule beside both.)
  // ---- (0.15.92: with the scores, a yes or no on whether the report is worth sending back to the crew.)
  // ---- (0.15.91: two scores at the head of the final check and in the billers' row: documentation quality and audit readiness.)
  // ---- (0.15.90: the billers' row goes under the run's number as it is when the narrative is generated.)
  // ---- (0.15.89: on a call with a destination, a box of its own for where the patient was left and how.)
  // ---- (0.15.86: the AI is given the scene and the destination, every date and time, and each entry's times; a card can be
  // acknowledged; the owner can look at what the AI was given.)
  // ---- (0.15.85: the AI is told ESO's validation has passed, so it never asks for a signature or a field ESO requires.)
  // ---- (0.15.84: the owner's last word, 2026-12-08. None of this is on the Quick PCR any more: one way in, the button in
  // ESO's own narrative box, the same for a run charted with the Quick PCR or without it. First the crew's own notes of each
  // part of the call, then Check PCR, then the cards, then Generate narrative. See `aiEsoDraw`.)
  // ---- The flow (the owner, 2026-12-07): "Check PCR before Narrative" does the check and asks the AI's questions; the crew
  // fixes what is listed; once ESO's own validation has nothing left but the narrative, "Generate narrative" writes it, checks
  // the run once more with the narrative in it, and that list is what the billers get. The same panel is on the Quick PCR's
  // Narrative card and, in regular ESO, behind a button in ESO's own narrative box. A source says where the run comes from:
  //   quick: the form (aiSummary, the form's narrative field)      eso: the run as ESO has it (aiRunSummary, ESO's own textarea)
  let aiEso = null; // { recordId, run, ai }: the panel opened from ESO's own narrative box
  function aiSrcEso(st) {
    return { kind: 'eso', recordId: st.recordId, ai: st.ai, alive: () => aiEso === st, where: 'in ESO',
      // the run's number as it is NOW: it can be corrected between the check and the narrative (the check itself says to, when the
      // number is not in the call log), and the billers' row has to go under the corrected one (the owner, 2026-12-08)
      get run() { return st.run; }, // kept current by `validate` and `summary`, which ask the page for it each time (the list of runs here can lag behind ESO)
      summary: async () => { const r = await pageAsk('runModels', { recordId: st.recordId }, 120000); if (!r || !r.ok) throw new Error((r && r.error) || 'the run could not be read'); if (r.incidentNumber) st.run = r.incidentNumber; st.timeFixes = aiTimeFacts(r, st.recordId).fixes; st.pcsCtx = pcsCtxRun(r, st.recordId); const k = 'qpcr:' + st.recordId, d = (await sget(k))[k], nec = d && Array.isArray(d.facts) ? d.facts.find(f => f && f.q === 'Ambulance necessity' && f.a) : null; return aiRunSummary(r, st.recordId, aiNotesList(st), st.ai.docs, nec ? nec.a : ''); },
      validate: async () => { const r = await pageAsk('valIssues', { recordId: st.recordId, fresh: true }, 20000); if (r && r.incidentNumber) st.run = r.incidentNumber; if (!r || !Array.isArray(r.issues)) return ['ESO\'s validation could not be read: open the run\'s tabs once, then check again']; return wantLines(r.issues.filter(i => i.err && i.ref !== 'CHIEFNARRATIVE')); },
      narrative: () => { const t = aiEsoBox(); return t ? t.value : ''; }, setNarrative: (t) => { const el = aiEsoBox(); if (!el) return false; const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(el, t); for (const ev of ['input', 'change']) el.dispatchEvent(new Event(ev, { bubbles: true })); return true; },
      pcsCtx: () => st.pcsCtx || {}, // what the run says, for the PCS checks that are against the run
      localFixes: () => st.timeFixes || [], // what the arithmetic found (see `aiTimeFacts`): cards of their own, ahead of the AI's
      left: () => (aiEsoVal && aiEsoVal.recordId === st.recordId ? aiEsoVal.left : null), sawLeft: (n) => { aiEsoVal = { recordId: st.recordId, left: n, at: Date.now() }; }, stamp: () => runStamp(st.recordId),
      transfer: () => null, sent: true, draw: () => aiEsoDraw(),
      save: () => sset({ ['ainar:' + st.recordId]: { notes: st.notes, step: st.step, ai: { ...st.ai, busy: null, error: '' }, at: Date.now() } }) };
  }
  // ESO's issues as lines: one for each thing, an entry's with the time of each entry it means
  function wantLines(issues) {
    const flat = [...new Set(issues.filter(i => !i.row).map(i => i.msg).filter(Boolean))];
    const by = new Map(); for (const x of issues.filter(i => i.row)) { if (!x.msg) continue; const g = by.get(x.msg) || { n: 0, at: [] }; g.n++; if (x.when && !g.at.includes(x.when)) g.at.push(x.when); by.set(x.msg, g); }
    return flat.concat([...by.entries()].map(([msg, g]) => `${msg} (${g.at.length ? g.at.sort().join(', ') : g.n === 1 ? 'one entry' : `${g.n} entries`})`)).slice(0, 30);
  }
  // the run as ESO has it, in words, for the AI: every field by its tab and every entry, with nothing typed on the Patient or
  // Billing pages (the names, the address, the numbers), no date of birth (the age instead) and no signature
  // what the crew said of each part of the call, and why an ambulance: these live in the Quick PCR only (the form that is
  // open, or the run's draft when the AI is used from ESO's own narrative box), and are given to the AI with the run
  // The signatures as ESO has them, for the AI: which blocks are signed and what is written beside each (a printed name, a
  // relationship, a reason), never the strokes. ESO's field list does not describe these blocks, so the Signatures tab's own
  // data is walked as it is. The patient's own name is never passed on: it is said as "the patient".
  function aiSignatures(model, models) {
    const lines = [], demo = getAt(models || {}, 'patient.demographics') || {}, pn = [demo.lastName, demo.firstName].map(nameKey).filter(x => x.length > 1);
    // ESO's data calls the first provider signature line "lead" and the next ones "first", "second", "third": on its page each is
    // just "Provider". Passed on by those names, the AI took whoever signed line 1 for the lead and found it at odds with the
    // crew's roles (the owner's run, 2026-12-08). They are said as numbered lines.
    const human = (k) => String(k).replace(/Ids?$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().replace(/\b(lead|first|second|third) provider\b/g, (m, w) => `provider line ${['lead', 'first', 'second', 'third'].indexOf(w) + 1}`);
    const crew = new Map(runCrew().map(c => [String(c.itemId), titleName(c.name)]));
    const signed = (o) => !!o && typeof o === 'object' && 'strokes' in o && (Array.isArray(o.strokes) ? o.strokes.length > 0 : !!o.strokes);
    const say = (v) => { const t = norm(String(v)); return pn.length && pn.every(x => nameKey(t).includes(x)) ? 'the patient' : t.slice(0, 120); };
    const visit = (o, path) => {
      if (!o || typeof o !== 'object' || path.length > 7) return;
      if (Array.isArray(o)) { o.slice(0, 8).forEach((x, i) => visit(x, path.concat(String(i + 1)))); return; }
      if ('strokes' in o) return; // a signature itself: told by the block it is in
      const parts = [];
      for (const [k, v] of Object.entries(o)) {
        if (v && typeof v === 'object' && 'strokes' in v) parts.push(`${human(k)}: ${signed(v) ? 'SIGNED' : 'not signed'}`);
        else if (typeof v === 'string' && norm(v) && /name|title|relation|reason|comment|witness|facility|printed/i.test(k)) parts.push(`${human(k)}: ${say(v)}`);
        else if ((typeof v === 'string' || typeof v === 'number') && crew.has(String(v))) parts.push(`${human(k)}: ${crew.get(String(v))}`);
        else if (v === true && !/softDeleted|isDirty/i.test(k)) parts.push(`${human(k)}: yes`);
      }
      if (parts.some(x => /: SIGNED$/.test(x)) || parts.some(x => !/: not signed$/.test(x))) lines.push(`${path.map(human).join(' > ') || 'signatures'}: ${parts.join('; ')}`);
      for (const [k, v] of Object.entries(o)) if (v && typeof v === 'object' && !('strokes' in v) && !/controlledSubstances|standardRefusal/.test(k)) visit(v, path.concat(k));
    };
    visit(model, []);
    return lines.slice(0, 40);
  }
  // The complaint's times against each other, by arithmetic (the owner's run, 2026-12-09: "how long" charted as 30 hours beside an
  // onset 20 minutes before the call; the AI did not raise it and the narrative carried both). A language model does not do sums
  // reliably, so this is worked out here: the AI is given the result in words, and where two of them do not fit the crew gets a
  // card for it whatever the AI says.
  const spanSay = (mins) => { const m = Math.round(Math.abs(mins)); if (m < 90) return `${m} minute${m === 1 ? '' : 's'}`; if (m < 2880) { const h = Math.round(m / 6) / 10; return `${h} hour${h === 1 ? '' : 's'}`; } const d = Math.round(m / 144) / 10; return `${d} day${d === 1 ? '' : 's'}`; };
  const spansOff = (a, b) => Math.abs(a - b) > Math.max(30, 0.5 * Math.max(a, b)); // half an hour and half of the longer one: 30 against 20 minutes is the same, 30 hours against 20 minutes is not
  const DUR_MINS = { seconds: 1 / 60, minutes: 1, hours: 60, days: 1440, weeks: 10080, months: 43200, years: 525600 };
  function aiTimeFacts(r, recordId) {
    const run = (lastStatus && (lastStatus.runs || []).find(x => x.recordId === recordId)) || currentRun() || {}, pc = getAt(r.models || {}, 'narrative.patientComplaint') || {}, lines = [], fixes = [];
    const stamp = (v) => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T](\d{1,2}):(\d{2})/.exec(String(v || '')); return m ? new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]), Number(m[4]), Number(m[5])).getTime() : null; };
    const T = run.times || {}, D = run.dates || {}, disp = T.dispatchedTime && D.dispatchedDate ? stamp(`${D.dispatchedDate} ${T.dispatchedTime}`) : null;
    const onset = stamp(pc.complaintOnsetTime), lkw = stamp(pc.complaintLastKnownWell);
    const uf = (catalog && catalog.fields || []).find(f => f.a === 'narrative.patientComplaint.chiefTimeUnitsOfComplaintDuration'), unit = uf && pc.chiefTimeUnitsOfComplaintDuration != null ? String(nameOf(uf.l, pc.chiefTimeUnitsOfComplaintDuration)).trim() : '';
    const n = Number(pc.chiefComplaintDuration), dur = n > 0 && DUR_MINS[unit.toLowerCase()] ? n * DUR_MINS[unit.toLowerCase()] : null, gap = onset != null && disp != null ? (disp - onset) / 60000 : null;
    if (dur != null) lines.push(`How long it has been going on, as charted: ${n} ${unit}.`);
    if (gap != null) lines.push(`The onset time is ${spanSay(gap)} ${gap >= 0 ? 'before' : 'AFTER'} the call was dispatched.`);
    if (lkw != null && onset != null) lines.push(lkw === onset ? 'The last known well time is the same as the onset time.' : `The last known well time is ${spanSay((onset - lkw) / 60000)} ${lkw < onset ? 'before' : 'AFTER'} the onset time.`);
    const both = 'Which is right? Correct the wrong one in ESO as well.';
    if (dur != null && gap != null && gap >= 0 && spansOff(dur, gap)) fixes.push({ kind: 'conflict', area: 'history', issue: `How long it has been going on is charted as ${n} ${unit}, but the onset time is ${spanSay(gap)} before the call.`, question: both,
      quickAnswers: [`It started about ${spanSay(gap)} before the call: how long is wrong`, `It has been going on about ${n} ${unit.toLowerCase()}: the onset time is wrong`, `Both are right: it has gone on ${n} ${unit.toLowerCase()} and got worse ${spanSay(gap)} before the call`], field: '', tab: '' });
    if (lkw != null && onset != null && lkw > onset) fixes.push({ kind: 'conflict', area: 'history', issue: `The last known well time is ${spanSay((lkw - onset) / 60000)} after the onset time.`, question: both, quickAnswers: ['The onset time is right: the last known well is wrong', 'The last known well is right: the onset time is wrong'], field: '', tab: '' });
    return { lines, fixes };
  }
  function aiRunSummary(r, recordId, notes, docsSaid, necessity) {
    const built = bodyFromModels(r.models || {}, r.edited), run = (lastStatus && (lastStatus.runs || []).find(x => x.recordId === recordId)) || currentRun() || {}, L = [];
    const add = (k, v) => { if (v != null && String(v).trim() !== '') L.push(`${k}: ${String(v).trim()}`); };
    const human = (k) => String(k).replace(/Time$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
    const val = (x) => (Array.isArray(x.v) ? x.v : [x.v]).map(v => x.l ? nameOf(x.l, v) : x.t === 'boolean' ? (v ? 'yes' : 'no') : v).join(', ');
    // the AI is only ever asked once ESO's own validation wants nothing but the narrative (aiPre and aiGen see to it), and it is
    // told so: what ESO requires, the signatures among them, is there, and is not the AI's to ask for (the owner, 2026-12-08)
    L.push('--- ESO\'S OWN VALIDATION ---', 'Passed, with nothing outstanding but the narrative: every field and every signature ESO requires for this kind of call is in the run.', '');
    L.push('--- TIMES OF THE CALL ---'); for (const [k, v] of Object.entries(run.times || {})) if (v) add(human(k), v);
    { const tf = aiTimeFacts(r, recordId);
      if (tf.lines.length) { L.push('', '--- THE COMPLAINT\'S TIMES, WORKED OUT FOR YOU (arithmetic on what is charted) ---', ...tf.lines);
        for (const f of tf.fixes) L.push(`THESE DO NOT FIT: ${f.issue} The crew is asked which is right: go by their answer, and do not raise it again.`); } }
    L.push('', '--- CREW ---'); for (const c of runCrew()) add(titleName(c.name), (c.roles || []).map(x => (CREW_ROLES.find(y => String(y[2]) === String(x)) || [0, String(x)])[1]).join(', ') || 'on the run');
    L.push('', '--- WHO THE CALL WAS FOR (no name, date of birth or address is given to you) ---');
    { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(getAt(r.models || {}, 'patient.demographics.dob') || '')); if (m) { const n = new Date(); let y = n.getFullYear() - Number(m[3]); if (n.getMonth() + 1 < Number(m[1]) || (n.getMonth() + 1 === Number(m[1]) && n.getDate() < Number(m[2]))) y--; if (y >= 0 && y < 130) add('Age', y >= 2 ? `${y} years` : `${Math.max(0, (n.getFullYear() - Number(m[3])) * 12 + n.getMonth() + 1 - Number(m[1]))} months`); } }
    // Where the patient was and where the patient went. ESO's field list has neither, so the AI was never told the scene was a
    // hospital and asked where the patient was picked up (the owner, 2026-12-08). The kind of place and a facility's name: never
    // an address, and never the name typed for a home.
    { const inc = (r.models || {}).incident || {}, t = facilityTypes || facilities || {}, fac = (facilities && facilities.items) || [];
      const typeName = (id, dest) => { if (id == null || id === '') return ''; const s = String(id), by = (list, k) => (list || []).find(x => String(x[k]) === s);
        const hit = (dest && by(t.destinationTypes, 'id')) || by(t.locationTypes, 'id') || (dest && by(t.destinationTypes, 'locationTypeId')); return hit ? String(hit.name).trim() : ''; };
      const place = (o, dest) => { if (!o) return '';
        for (const [x, saved] of [[o.predefinedAddress, true], [o.manualAddress, false]]) { if (!x) continue;
          const type = typeName(x.locationTypeID, dest), f = saved && x.predefinedLocationID != null ? fac.find(y => String(y.id) === String(x.predefinedLocationID)) : null;
          const home = !type || (/private|residen|^home|apartment|house/i.test(type) && !/nursing/i.test(type)), name = norm((f && f.name) || x.locationName || '');
          const said = [type, name && (saved || !home) ? name : ''].filter(Boolean).join(', '); if (said) return said + (home && type ? ' (its address is not given to you)' : ''); }
        return ''; };
      const sc = place(inc.scene, false), de = place(inc.destination, true);
      if (sc || de) { L.push('', '--- WHERE THE PATIENT WAS AND WHERE THE PATIENT WENT, AS ESO HAS IT (facts: not to be asked again) ---'); add('Scene (where the patient was picked up)', sc); add('Destination', de); } }
    L.push('', '--- THE RUN AS IT IS IN ESO, BY TAB ---');
    // the dates and times ESO holds (last known well, onset, a form's "time performed"): the template reader leaves every one
    // out, so the AI asked for a last known well time that was on the run (the owner, 2026-12-08). Never the date of birth.
    const isWhen = (f) => ['date', 'datetime', 'time'].includes(f.t), whenOf = (v) => (typeof v === 'string' && norm(v)) || '';
    const AI_TYPED = /^billing\.transport\.(justificationForTransfer|reasonforTransportComments)$|^billing\.details\.dispatchNature$|^patient\.demographics\.weightKg$/;
    let page = null;
    for (const f of (catalog.fields || [])) {
      if (f.i) continue; const a = f.a;
      if (a === 'narrative.narrative.chiefNarrative' || /^(signatures|billing)\./.test(a) && isWhen(f) || /^signatures\./.test(a) || /^patient\.contact\./.test(a) || /dob$|dateOfBirth$|updatedDate$|createdDate$|SignatureDateTime$/i.test(a) && isWhen(f)) continue;
      const x = built.body.fields[a]; let said = x ? val(x) : '';
      // typed on the Patient and Billing pages, and yet nothing that names the patient: the reason written for a transfer, the weight
      if (!x && (isWhen(f) || AI_TYPED.test(a))) { const dot = a.indexOf('.'), m = (r.models || {})[a.slice(0, dot)], v = m ? getAt(m, a.slice(dot + 1)) : null; said = isWhen(f) ? whenOf(v) : (typeof v === 'string' || typeof v === 'number') ? norm(String(v)).slice(0, 600) + (said !== '' || !/weightKg$/.test(a) || v === '' ? '' : ' kg') : ''; }
      if (said === '' || said == null) continue;
      const pg = a.split('.')[0]; if (pg !== page) { page = pg; L.push(`[${human(pg)}]`); }
      add(f.n, said);
    }
    L.push('', '--- ENTRIES: VITALS, TREATMENTS, ASSESSMENTS AND THE REST ---');
    // each entry with its own times (when the vitals were taken, when the treatment was given): read from the run itself
    const rowOf = (it) => { const cut = String(it.src || '').lastIndexOf(':'); if (cut < 0) return null; const root = it.src.slice(0, cut), key = it.src.slice(cut + 1), dot = root.indexOf('.'), raw = getAt((r.models || {})[root.slice(0, dot)] || {}, root.slice(dot + 1));
      const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.entries(raw).map(([k, x]) => (x && typeof x === 'object' ? { itemId: k, ...x } : null)) : []);
      return (key[0] === '#' ? list[Number(key.slice(1))] : list.find(x => x && String(x.itemId) === key)) || null; };
    for (const it of built.body.items) {
      const row = rowOf(it), when = row ? memberFields(it.root).filter(m => isWhen(m) && !/expiration/i.test(m.rel)).map(m => [m.n, whenOf(getAt(row, m.rel))]).filter(x => x[1]).map(x => `${x[0]} ${x[1]}`) : [];
      const F = it.fields || {}, rest = when.concat(memberFields(it.root).filter(m => F[m.rel] && m.rel !== ITEM_KEY[it.kind] && !/softDeleted|^anatomicalFigure\.anatomicalHumanModelType$/.test(m.rel)).map(m => `${m.n} ${val(F[m.rel])}`)); // not the figure ESO draws the body diagram on: its own default (an adult male), not something the crew charted
      const finds = it.kind === 'assessment' ? (it.findings || []).filter(x => x && x.loc && x.id).map(x => `${String(x.loc).replace(/_/g, ' ')}: ${x.present === false ? 'no ' : ''}${String(x.id).replace(/_/g, ' ')}`) : [];
      L.push(`${it.kind}: ${[itemTitle(it)].concat(rest, finds).filter(Boolean).join('; ')}`);
    }
    if (!built.body.items.length) L.push('(none)');
    { const sig = aiSignatures((r.models || {}).signatures, r.models);
      L.push('', '--- SIGNATURES, AS THEY ARE IN ESO (a block marked SIGNED has its signature; "the patient" is the patient; the provider lines are numbered as on the page, and the line a crew member signed on says nothing of their role) ---'); if (sig.length) L.push(...sig); else L.push('(their detail could not be read here. ESO\'s validation has passed, so every signature ESO requires is on the run: this is not a missing signature)'); }
    if (notes && notes.length) { L.push('', '--- WHAT HAPPENED IN EACH PART OF THE CALL, IN THE CREW\'S OWN WORDS (rough notes: use their meaning) ---'); for (const [k, v] of notes) add(k, v); }
    // why an ambulance, as the crew picked it on the Quick PCR (kept there for this: a 911 call has to be justified too, and on
    // one ESO has no field for it). One input for the AI, which decides for itself what the run supports (the owner, 2026-12-08)
    if (necessity) L.push('', '--- WHY AN AMBULANCE, AS THE CREW PICKED IT (one input: weigh it against the run) ---', String(necessity));
    const docs = attIndex[recordId] || [];
    L.push('', '--- PAPERWORK ATTACHED AS PICTURES THROUGH ESO SAVE ---', docs.length ? docs.map(d => d.type).join(', ') : '(none through ESO Save; ESO\'s own attachments are not listed)');
    const says = (docsSaid || []).filter(d => d.says); if (says.length) { L.push('', '--- WHAT THE PAPERWORK SAYS ---'); for (const d of says) add(d.type, d.says); }
    return L.join('\n').slice(0, 58000);
  }
  // The two scores at the head of the final check (the owner, 2026-12-08): the service's own internal measure, not a promise of
  // payment. Documentation quality: how well the report is written for the call it was. Audit readiness: how the record would
  // stand up to a Medicare audit, which depends on the call itself too. 80 and over green, 65 to 79 yellow, 50 to 64 light red,
  // under 50 dark red.
  // Worth sending back to the crew? A rule, not the AI's judgment (the owner, 2026-12-08: left to decide, it found something to
  // send back on every run, which is what the line is there to stop). YES when the documentation is under 80%, or when the
  // audit score is under 80% and what holds it down is documentation the crew could add. NO otherwise, whether the audit
  // score is good or bad: well documented and it holds up, or well documented and the call itself holds it down. The AI does
  // not decide that data is wrong: what it doubts is in the list below, for a biller to look into.
  function aiSendBack(sc) {
    const q = sc.quality || {}, a = sc.audit || {}, qs = typeof q.score === 'number' ? q.score : null, as = typeof a.score === 'number' ? a.score : null;
    const what = (o) => { const t = (o.raise || []).slice(0, 2).map(x => String(x).trim().replace(/[.;]+$/, '')).filter(Boolean).join('; '); return t ? `: ${t}.` : '.'; };
    if (qs === null) return null;
    if (qs < 80) return { answer: true, why: `The documentation is under 80%${what(q)}` };
    if (as !== null && as < 80 && a.limit === 'documentation') return { answer: true, why: `Better documentation could change whether it holds up${what(a)}` };
    return { answer: false, why: as === null ? 'Well documented for the call it was.' : as >= 80 ? 'Well documented, and it holds up as it stands.' : 'Well documented: what holds it down is the call itself, not the documentation.' };
  }
  const aiScoreColor = (n) => n == null ? '#94a3b8' : n >= 80 ? '#16a34a' : n >= 65 ? '#eab308' : n >= 50 ? '#f87171' : '#991b1b';
  function aiScoresHtml(sc) {
    if (!sc || typeof sc !== 'object') return '';
    const ring = (k, title, o) => { const n = o && typeof o.score === 'number' ? o.score : null, c = 2 * Math.PI * 34, col = aiScoreColor(n);
      return `<div data-aiscore="${k}" data-band="${n == null ? 'none' : n >= 80 ? 'green' : n >= 65 ? 'yellow' : n >= 50 ? 'lightred' : 'darkred'}" style="flex:1;min-width:230px;text-align:center">
        <svg width="96" height="96" viewBox="0 0 96 96" style="display:block;margin:0 auto"><circle cx="48" cy="48" r="34" fill="none" stroke="#e5e7eb" stroke-width="9"></circle>${n == null ? '' : `<circle cx="48" cy="48" r="34" fill="none" stroke="${col}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${(c * n / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 48 48)"></circle>`}<text x="48" y="55" text-anchor="middle" font-size="21" font-weight="800" fill="#111">${n == null ? 'n/a' : n + '%'}</text></svg>
        <div style="font-weight:700;margin-top:4px">${esc(title)}</div>
        ${o && o.says ? `<div class="muted" data-aiscoresays style="margin-top:2px">${esc(o.says)}</div>` : ''}
        ${o && (o.raise || []).length ? `<div class="muted" data-aiscoreraise style="margin-top:4px;text-align:left"><b>Would raise it:</b> ${o.raise.map(esc).join(' · ')}</div>` : n != null ? `<div class="muted" data-aiscoreraise style="margin-top:4px">${k === 'audit' && o && o.limit === 'call' ? 'Held down by the call itself: documentation would not change it.' : 'As good as it is going to get for this call.'}</div>` : ''}</div>`; };
    // a question answered at a glance: yes or no, and why. Sending back: a yes is amber (work to do); the audit: a no is dark red
    const yn = (k, ask, o, yesIsWork) => { if (!o || typeof o.answer !== 'boolean') return ''; const col = yesIsWork ? (o.answer ? '#d97706' : '#16a34a') : (o.answer ? '#16a34a' : '#991b1b'), bg = yesIsWork ? (o.answer ? '#fffbeb' : '#f0fdf4') : (o.answer ? '#f0fdf4' : '#fef2f2');
      return `<div data-${k}="${o.answer ? 'yes' : 'no'}" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:10px;padding:10px 12px;border-radius:10px;border:2px solid ${col};background:${bg}"><b>${esc(ask)}</b><span style="font-weight:800;font-size:16px;color:#fff;background:${col};border-radius:999px;padding:3px 14px">${o.answer ? 'YES' : 'NO'}</span>${o.why ? `<span data-ynwhy style="flex:1;min-width:220px">${esc(o.why)}</span>` : ''}</div>`; };
    return `<div data-aiscores style="border:1px solid #cbd5e1;border-radius:12px;padding:12px;margin:0 0 10px;background:#fff">
      <div style="display:flex;gap:16px;flex-wrap:wrap;align-items:flex-start">${ring('quality', 'Documentation quality', sc.quality)}${ring('audit', 'Audit readiness', sc.audit)}</div>
      ${yn('aisendback', 'Worth sending back to the crew for corrections?', sc.sendBack, true)}
      ${sc.sendBack && sc.sendBack.answer === false ? '<div class="muted" data-aisendrule style="margin-top:6px">Not worth sending back for the score. If any data in the report is incorrect, it still needs to go back to the crew to be corrected.</div>' : ''}
      ${sc.overall ? `<div data-aiscoreall style="margin-top:10px;font-weight:700">${esc(sc.overall)}</div>` : ''}
      <div class="muted" style="margin-top:4px">Our own internal measure, to show whether a report needs more or is as good as it is going to get. It is not a prediction that any payer will or will not pay.</div></div>`;
  }
  // the panel: the same on the form's Narrative card and in the window over ESO's narrative box
  function aiPanelHtml(src) {
    const ai = src.ai, cs = ai.checks || [], fix = cs.filter(c => c.status === 'fix').length, qs = ai.qs || [], mark = { pass: ['✓', '#15803d'], fix: ['!', '#b91c1c'], na: ['–', '#64748b'] };
    const busy = { check: ['Checking the PCR…', 'ESO\'s validation, the call log, the paperwork, and the AI\'s reading of the run. This can take up to a minute.'], write: ['The AI is writing the narrative…', 'This can take up to a minute.'] }[ai.busy];
    const qHtml = qs.map(q => { const x = ai.ans[q.id] || {}, link = aiFixField(q), opts = link ? link.opts : q.quickAnswers.map(o => [o, o]);
      return `<div class="aiq" data-aiq="${esc(q.id)}" data-kind="${esc(q.kind)}" style="border:2px solid ${aiDone(q, x) ? '#16a34a' : '#dc2626'};border-radius:12px;padding:10px 12px;margin:0 0 10px;background:#fff">
        ${q.issue ? `<div data-aiissue style="font-weight:700;color:#b91c1c;margin-bottom:4px">${q.kind === 'conflict' ? 'Does not agree' : 'Missing'}${q.area ? ` · ${esc(AI_CHECKS[q.area] || q.area)}` : ''}: <span style="color:#111;font-weight:600">${esc(q.issue)}</span></div>` : ''}
        <div style="font-weight:700;margin-bottom:8px">${esc(q.question)}</div>
        ${x.applied ? `<div data-aiapplied style="color:#15803d;font-weight:700;margin-bottom:8px">✓ Changed on the PCR: ${esc(x.applied)}</div>` : ''}
        <div class="qa" style="display:flex;flex-wrap:wrap;gap:8px">${opts.map(([v, label]) => `<button type="button" class="bub ${(x.p || []).includes(label) ? 'on' : ''}" data-aipick="${esc(label)}"${link ? ` data-aiset="${esc(String(v))}"` : ''}>${esc(label)}</button>`).join('')}</div>
        ${link ? `<div class="muted" data-ailink style="margin-top:6px">Picking one changes <b>${esc(link.f.n)}</b> on the PCR in ESO, and is used in the narrative.</div>` : ''}
        <textarea data-aitext placeholder="Or in your own words…" style="width:100%;box-sizing:border-box;font:inherit;font-size:16px;padding:10px 12px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;margin-top:8px;min-height:52px;display:block">${esc(x.t || '')}</textarea>${aiMicHtml('q:' + q.id)}
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:8px"><button type="button" class="tb ${x.ack ? 'pri' : 'sec'}" data-aiack>${x.ack ? '✓ Acknowledged' : 'Acknowledge'}</button>${x.ack ? `<span class="muted" data-aiacknote style="${aiDone(q, x) ? '' : 'color:#b91c1c;font-weight:700'}">${!aiDone(q, x) ? 'Two things in the run do not agree: say in a few words why it is right as it is.' : norm(x.t || '') || (x.p || []).length ? 'What you answered goes in the narrative.' : 'With nothing written, the narrative says nothing of this.'}</span>` : ''}</div></div>`; }).join('');
    // the check made with the narrative is the billers': it goes to them silently, and only the owner sees it here
    const mine = !ai.final || isAdmin();
    const list = cs.length && mine ? `${ai.final ? aiScoresHtml(ai.scores) : ''}<div data-aicheck style="border:2px solid ${fix ? '#dc2626' : '#16a34a'};border-radius:12px;padding:10px 12px;margin:0 0 10px;background:#fff"><div style="font-weight:700;margin-bottom:6px">${ai.final ? 'The check, with the narrative' : 'The check'} <span class="muted" style="font-weight:400">${fix ? `${fix} to fix` : 'nothing to fix'} · ${hhmm(ai.checkedAt)}${ai.final ? ' · this is what the billers see (shown here to the owner only)' : ''}</span></div>${cs.filter(c => c.key !== 'scores' && c.key !== 'conflicts' && c.key !== 'pcs').map(c => `<div class="fact" data-aic="${esc(c.key)}" data-status="${esc(c.status)}"><span><b style="color:${mark[c.status][1]}">${mark[c.status][0]} ${esc(c.label)}</b>${c.reason ? `: ${esc(c.reason)}` : ''}</span></div>`).join('')}</div>` : '';
    // Possible conflicts, in a box of their own under the list (the owner, 2026-12-09: "separate the possible conflicts from the
    // score altogether", so a biller sees whether each is a true conflict before judging the report, and tells him of the ones
    // that are not, so the AI can be kept from naming them). They are not in the scores and not in what is to fix.
    const conflicts = ai.final && isAdmin() && Array.isArray(ai.conflicts) ? `<div data-aiconflicts data-n="${ai.conflicts.length}" style="border:2px solid ${ai.conflicts.length ? '#d97706' : '#cbd5e1'};border-radius:12px;padding:10px 12px;margin:0 0 10px;background:${ai.conflicts.length ? '#fffbeb' : '#fff'}"><div style="font-weight:700;margin-bottom:4px">Possible conflicts <span class="muted" style="font-weight:400">${ai.conflicts.length ? `${ai.conflicts.length} to look at` : 'none found'}</span></div>
      ${ai.conflicts.length ? `<div class="muted" style="margin-bottom:6px">Things the AI thinks do not agree. It can be wrong about these, so they are <b>not counted</b> in the scores or in what is to fix: look at each one before judging the report, and report the ones that are not real conflicts.</div>${ai.conflicts.map(x => `<div class="fact" data-aiconflict><span>${esc(x)}</span></div>`).join('')}` : ''}</div>` : '';
    const gate = ai.pre && ai.wants > 0, left = src.left(), open = aiOpen(ai);
    const again = ai.pre && !gate && !ai.final && (ai.failedAI || ((ai.audits || 1) < AI_AUDITS && src.stamp() > (ai.stamp || 0))); // only a run that has changed since, and not without end
    return `<div data-aibox style="margin-bottom:10px">
      ${busy ? `<div class="aihead" data-aibusy><b>${busy[0]}</b><div class="muted" style="font-weight:400">${busy[1]}</div></div>` : ''}
      ${ai.error ? `<div data-aierr style="color:#b91c1c;font-weight:700;margin:0 0 8px">${esc(ai.error)}</div>` : ''}
      ${busy ? '' : list}
      ${busy ? '' : conflicts}
      ${ai.pre && !busy && !ai.final ? `<div data-aifixes>${qs.length ? `<div style="font-weight:700;margin:2px 0 8px">To fix before the narrative (${qs.length})</div><div class="muted" style="margin-bottom:8px">Each is something the run does not say, or two things that do not agree. Tap what is right (all that apply) or say it in your own words. Your answers go into the narrative, and where one corrects a field it is changed on the PCR. If a card does not fit this call, press <b>Acknowledge</b>: write why when there is something to say (it goes in the narrative), or leave it empty and the narrative says nothing of it. A card where two things do not agree needs a few words. The billers see what was acknowledged.</div>${qHtml}` : `<div class="muted" style="margin-bottom:8px">The AI found nothing to fix.</div>`}${(ai.passed || []).length ? `<div class="muted" data-aipassed style="margin:0 0 10px">✓ Nothing to fix in: ${esc(ai.passed.map(a => (AI_CHECKS[a] || a).toLowerCase()).join(', '))}.</div>` : ''}</div>` : ''}
      ${busy || !ai.pre ? ''
        : `${gate ? `<div data-aigate style="border:2px solid #dc2626;border-radius:12px;padding:10px 12px;margin:0 0 10px;background:#fef2f2;font-weight:700">ESO wants ${ai.wants} thing${ai.wants === 1 ? '' : 's'} again (listed above under ESO's own validation). Fix ${ai.wants === 1 ? 'it' : 'them'} ${src.where}, then press Look at ESO again: the narrative is generated once ESO's validation has nothing left but the narrative.</div>` : ''}
          ${!gate && open ? `<div data-aiopen style="border:2px solid #dc2626;border-radius:12px;padding:10px 12px;margin:0 0 10px;background:#fef2f2;font-weight:700">${open === 1 ? 'One card is' : `${open} cards are`} still red. Answer every one (a tap, or your own words) and Generate narrative appears here.</div>` : ''}
          <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">${gate ? '<button type="button" class="tb pri" data-ai="look">Look at ESO again</button>' : open ? '' : `<button type="button" class="tb pri" data-ai="gen">${ai.last ? 'Generate the narrative again' : 'Generate narrative'}</button>`}${again ? `<button type="button" class="tb sec" data-ai="check">${ai.failedAI ? 'Try the check again' : `Check again (${AI_AUDITS - (ai.audits || 1)} left)`}</button>` : ''}
          <span class="muted">${gate ? '' : ai.last ? 'Written by the AI from the run and your answers: read it and correct it, it is yours to sign.' : open ? '' : 'It is written under D: A: C: H: A: Rx: T: M: S:, for you to read and correct. This window closes when it is in ESO\'s box.'}${!gate && !again && !ai.final ? ` ${(ai.audits || 1) >= AI_AUDITS ? 'This run has had its checks.' : 'The check can be run again only after something on the run has changed in ESO.'}` : ''}</span></div>`}
      ${!busy && isAdmin() && aiGiven && aiGiven.recordId === src.recordId ? `<div style="margin-top:10px"><button type="button" class="tb sec" data-ai="given">${aiGivenOpen ? 'Hide what the AI was given' : 'What the AI was given (owner)'}</button>${aiGivenOpen ? `<pre data-aigiven style="white-space:pre-wrap;word-break:break-word;font:12px/1.45 ui-monospace,Menlo,monospace;background:#fff;border:1px solid #cbd5e1;border-radius:10px;padding:10px;margin:8px 0 0;max-height:60vh;overflow:auto">${esc(aiGiven.text)}</pre>` : ''}</div>` : ''}</div>`;
  }
  // The AI names the field a conflict is in (as the summary names it: the tab, then the field). Where that is one of ESO's
  // own fields with a list of choices (or a yes/no), not inside an entry, the card offers ESO's own choices, the AI's
  // likely ones first, and a pick is written to the PCR. Anything else is answered in words, for the narrative.
  function aiFixField(q) {
    if (!q.field || !catalog) return null;
    const key = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, ''), pg = (a) => key(a.split('.')[0]);
    let hits = (catalog.fields || []).filter(f => !f.i && key(f.n) === key(q.field) && (f.t === 'boolean' || (f.t === 'singleselect' && f.l)) && !/^signatures\./.test(f.a) && !lockedHere(f.a));
    if (hits.length > 1 && q.tab) hits = hits.filter(f => pg(f.a) === key(q.tab));
    if (hits.length !== 1) return null;
    const f = hits[0];
    if (f.t === 'boolean') return { f, opts: [['true', 'Yes'], ['false', 'No']] };
    const all = listOf(f.l).map(e => [e.id, String(e.n).trim()]), want = q.quickAnswers.map(key);
    const first = all.filter(([, n]) => want.some(w => w && (key(n) === w || key(n).includes(w) || w.includes(key(n))))), rest = all.filter(e => !first.includes(e));
    return { f, opts: first.concat(rest).slice(0, Math.max(8, first.length)) };
  }
  async function aiApplyFix(src, q, value, label) {
    const ai = src.ai, link = aiFixField(q); if (!link || ai.busy) return;
    const f = link.f, v = f.t === 'boolean' ? value === 'true' : (isNaN(Number(value)) ? value : Number(value));
    const r = await pageAsk('aiEdit', { recordId: src.recordId, ops: [{ verb: 'EDIT', address: f.a, fieldRef: f.r, value: v, dataType: f.t }] }, 40000);
    if (!src.alive()) return;
    const x = ai.ans[q.id] || (ai.ans[q.id] = { p: [], t: '' });
    if (!r || !r.ok || (r.refused || []).length) { ai.error = `ESO would not take ${f.n}: ${label} (${(r && ((r.refused || [])[0] || {}).error) || (r && r.error) || 'no answer'}). Change it in ESO, then check again.`; src.draw(); return; }
    ai.error = ''; x.p = [label]; x.applied = `${f.n} is now ${label}${r.held ? ' (held: it goes to ESO when the signal is back)' : ''}`;
    src.draw();
  }
  function aiPanelWire(root, src) {
    root.querySelectorAll('[data-aipick]').forEach(b => b.addEventListener('click', () => { const ai = src.ai, id = b.closest('[data-aiq]').dataset.aiq, x = ai.ans[id] || (ai.ans[id] = { p: [], t: '' }), o = b.dataset.aipick;
      if (b.dataset.aiset != null) { aiApplyFix(src, (ai.qs || []).find(q => q.id === id), b.dataset.aiset, o); return; }
      const was = aiOpen(ai); x.p = x.p.includes(o) ? x.p.filter(v => v !== o) : x.p.concat(o); b.classList.toggle('on', x.p.includes(o)); const card = b.closest('[data-aiq]'); if (card) card.style.borderColor = aiDone(aiQ(ai, id), x) ? '#16a34a' : '#dc2626';
      if (x.ack) { src.draw(); return; }
      if ((was === 0) !== (aiOpen(ai) === 0)) src.draw(); }));
    root.querySelectorAll('[data-aitext]').forEach(t => t.addEventListener('input', () => { const ai = src.ai, id = t.closest('[data-aiq]').dataset.aiq, x = ai.ans[id] || (ai.ans[id] = { p: [], t: '' }); const was = aiOpen(ai); x.t = t.value; const card = t.closest('[data-aiq]'); if (card) card.style.borderColor = aiDone(aiQ(ai, id), x) ? '#16a34a' : '#dc2626'; t.dataset.flip = (was === 0) !== (aiOpen(ai) === 0) || x.ack ? '1' : (t.dataset.flip || ''); }));
    root.querySelectorAll('[data-aiack]').forEach(b => b.addEventListener('click', () => { const ai = src.ai, id = b.closest('[data-aiq]').dataset.aiq, x = ai.ans[id] || (ai.ans[id] = { p: [], t: '' }); x.ack = !x.ack; src.draw(); }));
    root.querySelectorAll('[data-aitext]').forEach(t => t.addEventListener('blur', () => { if (t.dataset.flip) { t.dataset.flip = ''; src.draw(); } })); // the foot follows once the typing is done, never under the finger
    root.querySelectorAll('[data-ai]').forEach(b => b.addEventListener('click', () => { if (b.dataset.ai === 'check') aiPre(src); else if (b.dataset.ai === 'gen') aiGen(src); else if (b.dataset.ai === 'look') aiLook(src); else if (b.dataset.ai === 'given') { aiGivenOpen = !aiGivenOpen; src.draw(); } }));
  }
  const aiMine = (qk) => !!ed && ed.quick === qk;
  // ---- the paperwork, read as soon as it is kept (the owner, 2026-12-07: "not ask, but put it in ... this is what I put, this
  // is what I couldn't"). A facesheet gives the patient's answers; a Physician Certification the reasons for the ambulance (they
  // become ESO's Justification for Transfer) and what is wrong with the form; a monitor printout its vitals and what the monitor
  // printed of the ECG, each at its printed time. The report of each stays on the Attachments page and in the draft.
  const AI_DOC_KIND = { 'Facesheet': 'facesheet', 'Physician Certification': 'pcs', 'Monitor Printout': 'strip' };
  // what the website's PCS reader calls each reason on the form, and the form's own choice it is here
  const PCS_REASONS = [[/^bed confined/i, 'bed'], [/^isolation/i, 'iso'], [/^oxygen/i, 'oxygen'], [/^ventilation/i, 'airway'], [/^suction/i, 'suction'], [/^intravenous/i, 'iv'], [/^chemical/i, 'chem'], [/^physical/i, 'phys'], [/^elopement/i, 'elope'], [/^danger/i, 'danger'], [/^specialized monitoring/i, 'monitor'], [/^clinical observation/i, 'observe'], [/^unable to sit/i, 'sitting'], [/^stairs/i, 'stairs']];
  // A PCS's reasons wait until the call is a transfer that was transported (the owner, 2026-12-07): they are not lost when the
  // kind of call is not picked yet, or is picked wrong; the report says what will go in, and it goes in as soon as it can.
  let aiSettling = false;
  function aiDocsSettle() {
    const qk = ed && ed.quick; if (!qk || !qk.ai || aiSettling) return;
    const a = qk.ans, q = (quickAll().find(x => x.q.id === 'necessity') || {}).q;
    for (const d of (qk.ai.docs || [])) {
      if (!d.hold || d.applied || d.busy || !q || !(qTransfer(a) && qWent(a)) || !(d.hold.keys.length || d.hold.other)) continue;
      const cur = a.necessity || {}, p = [...new Set((cur.p || []).concat(d.hold.keys))], t = d.hold.other && !String(cur.t || '').includes(d.hold.other) ? [cur.t, d.hold.other].filter(Boolean).join('; ') : (cur.t || '');
      aiSettling = true; try { quickAnswer(q, { p, t }); } finally { aiSettling = false; }
      d.applied = true;
    }
  }
  // what a paper's report says now: a PCS's lines follow the kind of call as it is changed
  // ---- The Physician Certification (HFS 2270, R-08-24) checked against the agency's own list (the owner, 2026-12-09). The website's
  // reader (validate-pcs) reads the page; what is wrong with it is decided HERE, by the checks ticked under Management, so a check
  // is turned on or off for every tablet without a new version. Each thing to change is said as "Per HFS 2270 rules, …", so the
  // crew knows it is the form's own requirement. The reading is kept with the attachment (`doc.pcs`): it is read once, when the
  // paper is attached, and again only when another is attached in its place; the checks themselves cost nothing and are worked
  // out afresh whenever they are shown (so one against the run follows the run). [id, group, on to start with, what it checks]
  const PCS_GROUPS = [['form', 'The right form'], ['patient', 'Patient information'], ['transport', 'Transport information'], ['necessity', 'Medical necessity'], ['cert', 'Certification and signature'], ['run', 'Against the run']];
  // What is ticked to start with is the owner's short list (2026-12-10): facilities fill these in by hand, half of them on an
  // older revision of the form, and sending a crew back over a detail costs more with the facility than the detail is worth
  // ("if we don't give some space, then it will never be right"). Everything stricter is still here, unticked, for him to turn on.
  const PCS_CHECKS = [
    ['ambulancePage', 'form', true, 'It is the Ambulance page, not the Medicar/Service Car page'],
    ['readable', 'form', true, 'The picture is the form, and the whole form is in it'],
    ['unsure', 'form', false, 'Say what the reader was not sure it read right (handwriting)'],
    ['revision', 'form', false, 'It is the current revision of the form (R-08-24)'],
    ['name', 'patient', true, 'Patient name, first and last'],
    ['dob', 'patient', true, 'Date of birth is on it (written in, or on the patient\'s sticker)'],
    ['insurance', 'patient', false, 'At least one insurance identifier: MBI, Medicaid RIN, or a commercial carrier with its policy number'],
    ['condition', 'patient', false, 'The patient\'s medical condition (or medical reasoning) for the transport is filled in'],
    ['conditionReal', 'patient', false, 'That condition is an actual medical condition, not "discharge" or "transport" (the AI\'s judgment)'],
    ['type', 'transport', false, 'Type is checked: BLS, ALS or SCT (the current form only)'],
    ['typeOne', 'transport', false, 'Only one type is checked'],
    ['reason', 'transport', true, 'At least one reason for the transport is checked'],
    ['closest', 'transport', true, '"Closest appropriate facility" is answered Yes or No'],
    ['closestWhy', 'transport', true, 'If No, the reason is written in'],
    ['unavailable', 'transport', false, '"Transport for services unavailable at the originating facility" is answered Yes or No'],
    ['unavailableWhat', 'transport', false, 'If Yes, the service is named (the current form only)'],
    ['partA', 'transport', false, 'Medicare Part A: DRG and PPS are each answered (the current form only)'],
    ['available', 'transport', false, 'If "services are available, but requested due to" is checked, Patient Request or Insurance Requirement is checked'],
    ['origin', 'transport', true, 'Originating facility: name, city, state and zip'],
    ['destination', 'transport', true, 'Destination: name, city, state and zip'],
    ['street', 'transport', false, 'Each facility\'s street address (the current form asks for it; older ones do not)'],
    ['abbrev', 'transport', false, 'Facility names are spelled out, no abbreviations (the AI\'s judgment)'],
    ['any', 'necessity', true, 'At least one medical necessity item is checked'],
    ['seven', 'necessity', false, 'Item 7: a sub-box and the main box are both checked'],
    ['eight', 'necessity', false, 'Item 8: a sub-box and the main box are both checked'],
    ['ten', 'necessity', false, 'Item 10, when checked, says where or what (the current form only)'],
    ['dueTo', 'necessity', false, 'Items 11, 12 and 13, when checked, have something written after them'],
    ['blsAls', 'necessity', false, 'BLS is not checked together with an item that needs ALS (advanced airway, suctioning, IV fluids, chemical restraint)'],
    ['blsMonitor', 'necessity', false, 'BLS with item 9, specialized monitoring: ask the crew to verify'],
    ['fits', 'necessity', false, 'What is checked fits the written medical condition (the AI\'s judgment)'],
    ['trip', 'cert', true, 'Single trip or ongoing transport is checked (round trip or repetitive on an older form)'],
    ['tripDate', 'cert', true, 'A single (or round) trip has its date'],
    ['ongoingDates', 'cert', true, 'An ongoing (or repetitive) transport has its dates'],
    ['ongoing60', 'cert', false, 'Ongoing runs no more than 60 days'],
    ['ongoingPhysician', 'cert', false, 'Ongoing (repetitive) is signed by a physician'],
    ['signature', 'cert', true, 'It is signed'],
    ['dateSigned', 'cert', true, 'Date signed'],
    ['orderingName', 'cert', true, 'Printed name of the ordering physician'],
    ['signerName', 'cert', true, 'Printed name of the person who signed'],
    ['title', 'cert', true, 'A title box is checked for the signer'],
    ['phone', 'cert', false, 'Phone number of the person completing the form'],
    ['legible', 'cert', false, 'The printed names could be read as names'],
    ['runName', 'run', true, 'The patient\'s name is close to the name on the report (the form, and so the facesheet)'],
    ['runDob', 'run', false, 'The date of birth matches the report'],
    ['runDate', 'run', false, 'The trip date, or the ongoing dates, cover the date of the call'],
    ['runType', 'run', false, 'The type (BLS, ALS, SCT) matches the level of service on the report'],
    ['runPlaces', 'run', false, 'The originating facility and destination match the report\'s scene and destination'],
    ['signedAfter', 'run', false, 'The date signed is not after the date of the call'],
  ];
  const PCS_JUDGED = ['conditionReal', 'abbrev', 'fits']; // the three that are the AI's opinion and not a reading of the form
  const pcsOn = (id) => { const s = settings.pcsChecks && typeof settings.pcsChecks === 'object' ? settings.pcsChecks : {}, c = PCS_CHECKS.find(x => x[0] === id); return id in s ? s[id] === true : !!(c && c[2]); };
  // a date as it is written on a form (9/15/26, 09-15-2026): midnight of that day, or null when it cannot be read as one
  const pcsDate = (t, birth) => { const m = /(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{4}|\d{2})\b/.exec(String(t || '')); if (!m) return null; let y = Number(m[3]); const now = new Date().getFullYear();
    if (y < 100) y += birth && 2000 + y > now ? 1900 : 2000; const d = new Date(y, Number(m[1]) - 1, Number(m[2])); return isNaN(d.getTime()) || d.getMonth() !== Number(m[1]) - 1 || d.getDate() !== Number(m[2]) ? null : d.getTime(); };
  const pcsDay = (ms) => { const d = new Date(ms); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`; };
  // the words of a place's name that tell it from another (not "hospital", "center" and the like)
  const pcsPlaceWords = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length >= 4 && !/^(hospital|hospitals|medical|center|centre|health|healthcare|care|nursing|home|rehab|rehabilitation|memorial|community|regional|clinic|facility|saint|living|senior|skilled|unit|department|emergency)$/.test(w));
  // what is left of a reading worth keeping with the attachment (the reader's own debugging is not)
  const pcsKeep = (r) => { const o = {}; for (const [k, v] of Object.entries(r || {})) if (!/^_(fulltext|orig_address_debug|dest_address_debug|docai)/.test(k) && typeof v === 'string' && v.length <= 300) o[k] = v; return o; };
  // every thing to change, for the checks that are on: [{ id, text }]. `ctx` is what is known of the run (any of: last, first, dob,
  // callDate, level, scene, dest); a check against the run is made only where both sides are known. `judge` is the AI's opinion
  // for the three checks that need one ({ id: { ok, why } }), had when the paper was read.
  // Two names that are close enough to be the same person's (the owner: "close to", not the same letter for letter): the last
  // name within a letter or two of a word of the name on the paper, and the first name the same way, or given as its initial.
  const pcsLev = (a, b) => { const m = a.length, n = b.length; if (!m || !n) return m + n; let p = Array.from({ length: n + 1 }, (_, i) => i); for (let i = 1; i <= m; i++) { const c = [i]; for (let k = 1; k <= n; k++) c[k] = Math.min(p[k] + 1, c[k - 1] + 1, p[k - 1] + (a[i - 1] === b[k - 1] ? 0 : 1)); p = c; } return p[n]; };
  const pcsWords = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[^a-z\s,'-]/g, '').split(/[\s,'-]+/).filter(Boolean);
  // (a three-letter name has to be the same: ROE is not DOE; a longer one may be a letter off, a long one two; Rob is Robert)
  const pcsNear = (a, b) => a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a))) || (Math.max(a.length, b.length) >= 4 && pcsLev(a, b) <= (Math.max(a.length, b.length) >= 8 ? 2 : 1));
  function pcsNameClose(paper, last, first) {
    const P = pcsWords(paper), L = pcsWords(last).filter(w => w.length > 1 && !/^(jr|sr|ii|iii|iv)$/.test(w)), F = pcsWords(first);
    if (!P.length || !L.length) return true; // nothing to hold it against
    const lastOk = L.some(w => P.some(p => pcsNear(p, w)));
    const firstOk = !F.length || F.some(w => P.some(p => pcsNear(p, w) || ((p.length === 1 || w.length === 1) && p[0] === w[0]))); // an initial stands for the name
    return lastOk && firstOk;
  }
  function pcsCheck(R, ctx, judge) {
    R = R || {}; ctx = ctx || {}; judge = Object.fromEntries(Object.entries(judge || {}).map(([k, j]) => [k, j && typeof j === 'object' ? { ...j, why: norm(j.why || '').replace(/[.\s]+$/, '') } : j])); // the reason, without its own full stop
    // 'NOT_ON_FORM': this revision of the form does not print that blank or box, so nothing is asked of it (`N`)
    const out = [], B = (k) => { const v = R[k]; return v && v !== 'BLANK' && v !== 'NOT_ON_FORM' ? norm(String(v)) : ''; }, C = (k) => R[k] === 'CHECKED', N = (k) => R[k] === 'NOT_ON_FORM', current = /^R-0?8-24$/i.test(B('_form_revision'));
    const add = (id, msg) => { if (pcsOn(id)) out.push({ id, text: `Per HFS 2270 rules, ${msg}` }); };
    if (R._form_page === 'medicar') { add('ambulancePage', 'the Ambulance side of the form (page 1) is the one to be completed for an ambulance: this is the Medicar/Service Car side.'); if (pcsOn('ambulancePage')) return out; }
    // readable: not an opinion of the picture. As the AI reads it: the form has to be the HFS 2270 and whole in the picture (else
    // nothing read off it can be trusted, and that is all that is said), and whatever the reader was not sure of is named, so the
    // crew can take it again or look at those themselves. (A paper read before 0.16.2 has the older reader's counts, below.)
    if (R._reader === 'ai') {
      if (R._is_pcs ? R._is_pcs === 'NO' : (R._form_page !== 'ambulance' && R._form_page !== 'medicar')) { add('readable', 'every field must be legible: this picture could not be read as a Physician Certification (HFS 2270). Take it again with the whole page in it, flat and in focus.'); if (pcsOn('readable')) return out; }
      if (R._whole_page === 'NO') { add('readable', 'every field must be legible: part of the form is cut off in this picture. Take it again with the whole page in it, from its title to the row of titles at the bottom.'); if (pcsOn('readable')) return out; }
      const un = B('_unsure').split(';').filter(k => PCS_NAMES[k]).map(k => PCS_NAMES[k]);
      if (un.length) add('unsure', `every field must be legible: ${un.length === 1 ? 'this' : 'these'} could not be read for certain: ${un.slice(0, 12).join(', ')}${un.length > 12 ? `, and ${un.length - 12} more` : ''}. If ${un.length === 1 ? 'it is' : 'they are'} clear on the paper, take the picture again, closer and in focus.`);
    }
    if (R._checkbox_count != null) { const miss = B('_anchors_missing').split(';').map(x => x.trim()).filter(Boolean), boxes = Number(R._checkbox_count);
      if (miss.length >= 2 || (isFinite(boxes) && boxes < 45)) { add('readable', `every field must be legible: this picture could not be read as the form (${miss.length >= 2 ? `not found on it: ${miss.join(', ')}` : `only ${boxes} of its 62 boxes were found`}). Take it again with the whole page in it, flat and in focus.`); if (pcsOn('readable')) return out; } }
    { const rev = B('_form_revision'); if (rev && !/^R-0?8-24$/i.test(rev)) add('revision', `the current form is to be used, HFS 2270 (R-08-24): this one is (${rev}).`); }
    // patient information
    { const n = B('patient_name'); if (!n) add('name', 'the patient\'s name is mandatory: it is blank.'); else if (!/[\s,]/.test(n)) add('name', `the patient's first and last name are both needed: it has "${n}".`); }
    { const d = B('date_of_birth'), ms = pcsDate(d, true); if (!d) add('dob', 'the date of birth is mandatory: it is blank.'); else if (ms != null && ms > Date.now()) add('dob', `the date of birth cannot be in the future: it has ${d}.`); }
    if (!B('mbi_number') && !B('medicaid_rin') && !(B('commercial_carrier') && B('policy_number'))) add('insurance', 'an insurance identifier is needed (the MBI, the Medicaid RIN, or the commercial carrier with its policy number): none is filled in.');
    if (!B('medical_condition')) add('condition', 'the patient\'s medical condition supporting transport must be completed for an ambulance: it is blank.');
    else if (judge.conditionReal && judge.conditionReal.ok === false) add('conditionReal', `the patient's medical condition must give the reason an ambulance is needed: "${B('medical_condition')}" does not${judge.conditionReal.why ? ` (${judge.conditionReal.why})` : ''}.`);
    // transport information
    const types = ['bls', 'als', 'sct'].filter(t => C('transport_type_' + t)).map(t => t.toUpperCase());
    if (!types.length && !['bls', 'als', 'sct'].every(t => N('transport_type_' + t))) add('type', 'the type of transport must be checked (BLS, ALS or SCT): none is.');
    if (types.length > 1) add('typeOne', `one type of transport is checked, not several: ${types.join(' and ')} are both checked.`);
    if (!['appointment', 'direct_admit', 'initial_snf', 'return_home', 'return_snf', 'return_er'].some(r => C('reason_' + r)) && !B('reason_other')) add('reason', 'a reason for the transport must be checked: none is.');
    if (!C('closest_facility_yes') && !C('closest_facility_no')) add('closest', '"Is this destination the closest appropriate provider/facility?" must be answered Yes or No: neither is checked.');
    if (C('closest_facility_no') && !B('closest_facility_why_not')) add('closestWhy', 'when the destination is not the closest appropriate facility, the reason must be written in: it is blank.');
    if ('_transfer_yes' in R || '_transfer_no' in R) {
      if (!C('_transfer_yes') && !C('_transfer_no')) add('unavailable', '"Is this a transport to another facility for services unavailable at the originating facility?" must be answered Yes or No: neither is checked.');
      if (C('_transfer_yes') && !B('service_unavailable_what') && !N('service_unavailable_what')) add('unavailableWhat', 'when the transport is for a service unavailable at the originating facility, the service must be named: it is blank.');
      if (!['_drg_yes', '_drg_no', '_pps_yes', '_pps_no'].some(N) && ((!C('_drg_yes') && !C('_drg_no')) || (!C('_pps_yes') && !C('_pps_no')))) add('partA', '"Is this patient\'s stay covered under Medicare Part A?" must be answered for both DRG and PPS.');
      if (C('_services') && !C('_inter_patient') && !C('_inter_insurance')) add('available', 'when services are available at the originating hospital, Patient Request or Insurance Requirement must be checked: neither is.');
    }
    // where from and where to: the name, city, state and zip (an older form has no line for the street, and it is not asked for
    // unless its own box is ticked)
    if (R._reader === 'ai') for (const [id, who, nk, p] of [['origin', 'originating facility', 'originating_facility_name', 'originating'], ['destination', 'destination', 'destination_name', 'destination']]) {
      const miss = [[nk, 'name'], [`${p}_city`, 'city'], [`${p}_state`, 'state'], [`${p}_zip`, 'zip']].filter(([k]) => !B(k) && !N(k)).map(x => x[1]);
      if (miss.length) add(id, `the ${who}'s name, city, state and zip are mandatory: ${miss.length === 4 ? 'all are' : `the ${miss.length === 1 ? miss[0] + ' is' : miss.slice(0, -1).join(', ') + ' and ' + miss[miss.length - 1] + ' are'}`} blank.`);
      if (!B(`${p}_address`) && !N(`${p}_address`)) add('street', `the ${who}'s street address is mandatory: it is blank.`);
    }
    else for (const [id, who, nk, has, st] of [['origin', 'originating facility', 'originating_facility_name', '_orig_has_address', '_orig_street'], ['destination', 'destination', 'destination_name', '_dest_has_address', '_dest_street']]) {
      const name = B(nk), addr = R[has] === 'YES', street = B(st);
      if (!name && !addr) add(id, `the ${who}'s name and address are mandatory: both are blank.`); else if (!name) add(id, `the ${who}'s name is mandatory: it is blank.`);
      else if (!addr) add(id, `the ${who}'s address is mandatory: it is blank.`); else if (!street) add(id, `the ${who}'s street address is mandatory: only the city, state or zip is there.`);
    }
    if (judge.abbrev && judge.abbrev.ok === false) add('abbrev', `the facilities are to be spelled out, with no abbreviations${judge.abbrev.why ? `: ${judge.abbrev.why}` : ''}.`);
    // medical necessity
    const sub7 = C('mn_7_chemical_restraints') || C('mn_7_physical_restraints'), sub8 = C('mn_8_elopement') || C('mn_8_danger') || C('mn_8_dementia');
    const due = [[11, 'Clinical Observation', '_mn_11_cb', 'mn_11_clinical_observation'], [12, 'Unable to maintain a safe sitting position', '_mn_12_cb', 'mn_12_unable_to_sit'], [13, 'Stairs / lifting', '_mn_13_cb', 'mn_13_stairs']];
    const anyMn = ['mn_1_bed_confined', 'mn_2_isolation', 'mn_3_oxygen', 'mn_4_ventilation', 'mn_5_suctioning', 'mn_6_iv_fluids', '_mn_7_header', 'mn_8_supervision', 'mn_9_monitoring', 'mn_10_handling'].some(C) || sub7 || sub8 || due.some(d => C(d[2]) || B(d[3])) || !!B('necessity_other');
    if (!anyMn) add('any', 'at least one medical necessity item must be checked: none is.');
    if (sub7 && !C('_mn_7_header')) add('seven', 'item 7: Chemical or Physical Restraints is checked, but the main box of item 7 is not.'); else if (C('_mn_7_header') && !sub7) add('seven', 'item 7 is checked, but neither Chemical Restraints nor Physical Restraint is.');
    if (sub8 && !C('mn_8_supervision')) add('eight', 'item 8: a reason for one-on-one supervision is checked, but the main box of item 8 is not.'); else if (C('mn_8_supervision') && !sub8) add('eight', 'item 8 is checked, but none of Elopement Risk, Danger to Self or Others, or Dementia/Alzheimer\'s is.');
    if (C('mn_10_handling') && '_mn10_decubitus' in R && !N('_mn10_contractures') && !['_mn10_decubitus', '_mn10_buttocks', '_mn10_coccyx', '_mn10_hip', '_mn10_s2', '_mn10_s3', '_mn10_s4', '_mn10_contractures', '_mn10_upper', '_mn10_lower', '_mn10_hands'].some(C)) add('ten', 'item 10 (Special Handling/Positioning) is checked, but it does not say for what: the decubitus ulcer\'s location and stage, or the contractures.');
    for (const [n, name, cb, text] of due) if (C(cb) && !B(text)) add('dueTo', `item ${n} (${name}) is checked, but its "due to" is blank.`);
    if (C('transport_type_bls')) { for (const [k, name] of [['mn_4_ventilation', 'item 4, Ventilation/Advanced Airway Management'], ['mn_5_suctioning', 'item 5, Suctioning'], ['mn_6_iv_fluids', 'item 6, Intravenous Fluids'], ['mn_7_chemical_restraints', 'item 7, Chemical Restraints']]) if (C(k)) add('blsAls', `the type of transport has to fit what the patient needs: BLS is checked together with ${name}, which needs ALS or SCT.`);
      if (C('mn_9_monitoring')) add('blsMonitor', 'BLS is checked together with item 9, Specialized Monitoring: verify that this monitoring is within BLS.'); }
    if (judge.fits && judge.fits.ok === false) add('fits', `what is checked under medical necessity has to be supported by the patient's medical condition${judge.fits.why ? `: ${judge.fits.why}` : ''}.`);
    // certification and signature
    const single = C('trip_type_single'), round = C('trip_type_round'), ongoing = C('trip_type_ongoing'), s0 = pcsDate(B('ongoing_start_date')), s1 = pcsDate(B('ongoing_expiration_date'));
    if (!single && !ongoing && !round) add('trip', `${N('trip_type_round') || !('trip_type_round' in R) ? 'Single trip or Ongoing transport' : 'Single trip, Round trip or Repetitive transport'} must be checked: none is.`);
    if (single && !B('single_trip_date')) add('tripDate', 'a single trip must have its date: it is blank.');
    if (round && !B('round_trip_date')) add('tripDate', 'a round trip must have its date: it is blank.');
    if (ongoing && N('ongoing_start_date')) { if (!B('ongoing_expiration_date')) add('ongoingDates', 'a repetitive transport must have its expiration date: it is blank.'); }
    else if (ongoing && (!B('ongoing_start_date') || !B('ongoing_expiration_date'))) add('ongoingDates', `an ongoing transport must have its start date and its expiration date: ${!B('ongoing_start_date') && !B('ongoing_expiration_date') ? 'both are' : !B('ongoing_start_date') ? 'the start date is' : 'the expiration date is'} blank.`);
    if (ongoing && s0 != null && s1 != null && (s1 - s0) / 86400000 > 60) add('ongoing60', `an ambulance PCS for ongoing transport is valid for no more than 60 days: this one runs ${Math.round((s1 - s0) / 86400000)} days.`);
    if (ongoing && Object.keys(R).some(k => /^_ct_/.test(k) && R[k] === 'CHECKED') && !C('_ct_md') && !C('_ct_ltc')) add('ongoingPhysician', 'an ongoing (repetitive) transport must be signed by the patient\'s physician: the title checked for the signer is not a physician\'s.');
    if (R.has_physician_signature !== 'YES') add('signature', 'the licensed medical professional must sign the form: the signature is missing.');
    if (!B('date_signed')) add('dateSigned', 'the date signed is mandatory: it is blank.');
    // an older form asks for the physician's printed name only "if not signed by the physician": a physician who signed and printed their own name has given it
    if (!B('ordering_physician_name') && !(R._reader === 'ai' && !current && C('_ct_md') && B('completing_individual_name'))) add('orderingName', 'the printed name of the ordering physician is mandatory: it is blank.');
    if (R.has_physician_signature === 'YES' && !B('completing_individual_name')) add('signerName', 'the person who signed must also print their name: it is blank.');
    if (R.completer_type_any_checked !== 'CHECKED') add('title', 'the box for the title of the person completing the form must be checked: none is.');
    if (!B('phone_number')) add('phone', 'the phone number of the person completing the form must be given: it is blank.');
    for (const [k, who] of [['ordering_physician_name', 'ordering physician'], ['completing_individual_name', 'person who signed']]) { const v = B(k); if (v && !/[A-Za-z]{2,}[^A-Za-z]+[A-Za-z]{2,}/.test(v)) add('legible', `names are to be printed legibly: the printed name of the ${who} was read as "${v}".`); }
    // against the run
    { const who = B('patient_name'); if (who && norm(ctx.last || '') && !pcsNameClose(who, ctx.last, ctx.first)) add('runName', `the PCS has to be for the patient transported: it is made out to ${who}, and the report has ${[norm(ctx.first || ''), norm(ctx.last || '')].filter(Boolean).join(' ')}.`); }
    { const a = pcsDate(B('date_of_birth'), true), b = pcsDate(ctx.dob, true); if (a != null && b != null && a !== b) add('runDob', `the date of birth has to be the patient's: it has ${B('date_of_birth')}, and the run has ${pcsDay(b)}.`); }
    if (ctx.callDate != null) { const day = pcsDate(pcsDay(ctx.callDate)), t = pcsDate(B('single_trip_date'));
      if (single && t != null && t !== day) add('runDate', `the date of the single trip has to be the date of the transport: it has ${B('single_trip_date')}, and the call is ${pcsDay(day)}.`);
      if (ongoing && s0 != null && s1 != null && (day < s0 || day > s1)) add('runDate', `the date of the transport has to fall within the ongoing dates: they run ${pcsDay(s0)} to ${pcsDay(s1)}, and the call is ${pcsDay(day)}.`);
      const sg = pcsDate(B('date_signed')); if (sg != null && sg > day) add('signedAfter', `the certification is made at or just before the time of transport: it is signed ${B('date_signed')}, after the call of ${pcsDay(day)}.`); }
    if (ctx.level && types.length === 1 && types[0] !== ctx.level) add('runType', `the type of transport checked has to be the one provided: ${types[0]} is checked, and the run's level of service is ${ctx.level}.`);
    for (const [k, mine, who] of [['originating_facility_name', ctx.scene, 'originating facility'], ['destination_name', ctx.dest, 'destination']]) { const a = pcsPlaceWords(B(k)), b = pcsPlaceWords(mine); if (a.length && b.length && !a.some(w => b.includes(w))) add('runPlaces', `the ${who} has to be where the patient was ${who === 'destination' ? 'taken' : 'picked up'}: it has ${B(k)}, and the run has ${norm(mine)}.`); }
    return out;
  }
  const pcsLevel = (name) => { const n = String(name || ''); return /advanced|\bals\b/i.test(n) ? 'ALS' : /specialty|critical|\bsct\b|\bcct\b/i.test(n) ? 'SCT' : /basic|\bbls\b/i.test(n) ? 'BLS' : ''; };
  // what the Quick PCR knows of the run so far
  function pcsCtxQuick() { const a = (ed && ed.quick && ed.quick.ans) || {}, lf = quickField('LEVELOFSERVICEID'), lv = lf && ed.fields[lf.a]; return { last: a.pLast, first: a.pFirst, dob: dobDone(a.dob), callDate: callDay().getTime(), level: lv ? pcsLevel(nameOf(lf.l, lv.v)) : '' }; }
  // what the run in ESO says (`r` as `runModels` gives it)
  function pcsCtxRun(r, recordId) {
    const M = (r && r.models) || {}, run = (lastStatus && (lastStatus.runs || []).find(x => x.recordId === recordId)) || {}, demo = getAt(M, 'patient.demographics') || {}, fac = (facilities && facilities.items) || [];
    const lf = (catalog && catalog.fields || []).find(f => f.a === 'incident.disposition.levelOfServiceId'), lv = getAt(M, 'incident.disposition.levelOfServiceId');
    const place = (o) => { for (const [x, saved] of [[o && o.predefinedAddress, true], [o && o.manualAddress, false]]) { if (!x) continue; const f = saved && x.predefinedLocationID != null ? fac.find(y => String(y.id) === String(x.predefinedLocationID)) : null, n = norm((f && f.name) || x.locationName || ''); if (n) return n; } return ''; };
    return { last: demo.lastName, first: demo.firstName, dob: demo.dob, callDate: pcsDate((run.dates || {}).dispatchedDate), level: lf && lv != null ? pcsLevel(nameOf(lf.l, lv)) : '', scene: place(getAt(M, 'incident.scene')), dest: place(getAt(M, 'incident.destination')) };
  }
  // the newest Physician Certification of a run that has been read, or null
  const pcsDocOf = (recordId) => (attIndex[recordId] || []).filter(d => d.type === 'Physician Certification' && d.pcs && d.pcs.reading).sort((a, b) => (b.pcs.at || 0) - (a.pcs.at || 0))[0] || null;
  // ---- who reads the form (0.16.2; the owner, 2026-12-09: "the whole point of using the smarter ai is that it should be able to
  // read it well enough"). Until then the page went to the website's reader (Google's form parser, its boxes told apart by their
  // place on the page). Tried on two made-up filled forms, each as a scan, a tablet photo and a webcam picture: that reader had 44
  // to 62 of the 62 boxes right, the AI 62 of 62 every time, and every blank. So the AI reads it (`esosave-ai`, read, kind pcs):
  // every blank and every box by its own label, and a list of what it was not sure of. It judges nothing; the checks are above.
  const PCS_MN = [['mn_1_bed_confined', 'Bed confined'], ['mn_2_isolation', 'Isolation precautions'], ['mn_3_oxygen', 'Oxygen'], ['mn_4_ventilation', 'Ventilation/Advanced Airway'], ['mn_5_suctioning', 'Suctioning'], ['mn_6_iv_fluids', 'Intravenous Fluids'], ['mn_7_chemical_restraints', 'Chemical Restraints'], ['mn_7_physical_restraints', 'Physical Restraints'],
    ['mn_8_supervision', 'One-on-One Supervision'], ['mn_8_elopement', 'Elopement Risk'], ['mn_8_danger', 'Danger to Self or Others'], ['mn_8_dementia', 'Dementia/Alzheimers'], ['mn_9_monitoring', 'Specialized Monitoring'], ['mn_10_handling', 'Special Handling/Positioning']];
  // what a key of the reading is called on the form, for telling the crew what could not be read for certain
  const PCS_NAMES = { round_trip_date: 'the round trip\'s date', trip_type_round: 'the Round trip box', patient_name: 'the patient\'s name', date_of_birth: 'the date of birth', mbi_number: 'the MBI number', medicaid_rin: 'the Medicaid RIN', commercial_carrier: 'the commercial carrier', policy_number: 'the policy number', insured_id: 'the insured ID', medical_condition: 'the medical condition', closest_facility_why_not: 'why not the closest facility', service_unavailable_what: 'the service that is unavailable',
    originating_facility_name: 'the originating facility\'s name', originating_address: 'the originating facility\'s address', originating_city: 'the originating facility\'s city', originating_state: 'the originating facility\'s state', originating_zip: 'the originating facility\'s zip', destination_name: 'the destination\'s name', destination_address: 'the destination\'s address', destination_city: 'the destination\'s city', destination_state: 'the destination\'s state', destination_zip: 'the destination\'s zip',
    mn_11_clinical_observation: 'item 11\'s "due to"', mn_12_unable_to_sit: 'item 12\'s "due to"', mn_13_stairs: 'item 13\'s "due to"', single_trip_date: 'the single trip\'s date', ongoing_start_date: 'the ongoing start date', ongoing_expiration_date: 'the ongoing expiration date', date_signed: 'the date signed', ordering_physician_name: 'the ordering physician\'s printed name', completing_individual_name: 'the signer\'s printed name', phone_number: 'the phone number', has_physician_signature: 'the signature',
    transport_type_bls: 'the BLS box', transport_type_als: 'the ALS box', transport_type_sct: 'the SCT box', reason_appointment: 'the Appointment box', reason_direct_admit: 'the Direct Admit box', reason_initial_snf: 'the Initial Admit to SNF box', reason_return_home: 'the Return to Home box', reason_return_snf: 'the Return to SNF box', reason_return_er: 'the Return after ER Visit box', closest_facility_yes: 'closest facility: Yes', closest_facility_no: 'closest facility: No',
    _drg_yes: 'DRG: Yes', _drg_no: 'DRG: No', _pps_yes: 'PPS: Yes', _pps_no: 'PPS: No', _transfer_yes: 'services unavailable: Yes', _transfer_no: 'services unavailable: No', _services: 'the "services are available" box', _inter_patient: 'the Patient Request box', _inter_insurance: 'the Insurance Requirement box',
    mn_1_bed_confined: 'item 1', mn_2_isolation: 'item 2', mn_3_oxygen: 'item 3', mn_4_ventilation: 'item 4', mn_5_suctioning: 'item 5', mn_6_iv_fluids: 'item 6', _mn_7_header: 'item 7', mn_7_chemical_restraints: 'item 7, Chemical Restraints', mn_7_physical_restraints: 'item 7, Physical Restraint', mn_8_supervision: 'item 8', mn_8_elopement: 'item 8, Elopement Risk', mn_8_danger: 'item 8, Danger to Self or Others', mn_8_dementia: 'item 8, Dementia/Alzheimer\'s', mn_9_monitoring: 'item 9', mn_10_handling: 'item 10',
    _mn10_decubitus: 'item 10, Decubitus Ulcers', _mn10_buttocks: 'item 10, Buttocks', _mn10_coccyx: 'item 10, Coccyx', _mn10_hip: 'item 10, Hip', _mn10_s2: 'item 10, Stage 2', _mn10_s3: 'item 10, Stage 3', _mn10_s4: 'item 10, Stage 4', _mn10_contractures: 'item 10, Contractures', _mn10_upper: 'item 10, Upper Body', _mn10_lower: 'item 10, Lower Body', _mn10_hands: 'item 10, Hands', _mn_11_cb: 'item 11', _mn_12_cb: 'item 12', _mn_13_cb: 'item 13',
    trip_type_single: 'the Single trip box', trip_type_ongoing: 'the Ongoing transport box', _ct_md: 'the title Physician', _ct_pa: 'the title Physician Assistant', _ct_cns: 'the title Clinical Nurse Specialist', _ct_rn: 'the title Registered Nurse', _ct_np: 'the title Nurse Practitioner', _ct_dp: 'the title Discharge Planner', _ct_ltc: 'the title LTC Medical Director', _ct_lpn: 'the title LPN', _ct_lvn: 'the title LVN', _ct_sw: 'the title Social Worker', _ct_cw: 'the title Caseworker' };
  // the reading as the checks take it, from what the AI read: the same keys the website's reader gave, so a paper read by either is checked alike
  function pcsReading(raw) {
    const R = pcsKeep(raw), has = (k) => R[k] && R[k] !== 'BLANK';
    for (const [p, n] of [['_orig', 'originating'], ['_dest', 'destination']]) { R[`${p}_street`] = has(`${n}_address`) ? R[`${n}_address`] : 'BLANK'; R[`${p}_city`] = has(`${n}_city`) ? R[`${n}_city`] : 'BLANK'; R[`${p}_has_address`] = [`${n}_address`, `${n}_city`, `${n}_zip`].some(has) ? 'YES' : 'NO'; }
    R.completer_type_any_checked = Object.keys(R).some(k => /^_ct_/.test(k) && R[k] === 'CHECKED') || has('title_other') ? 'CHECKED' : 'UNCHECKED';
    R._unsure = (Array.isArray(raw && raw.unsure) ? raw.unsure : []).map(x => String(x)).filter(k => k in PCS_NAMES).slice(0, 40).join(';');
    R._reader = 'ai';
    return R;
  }
  // what the paper says, in the words the form's reasons are picked from (the labels the website's reader used)
  function pcsAnswer(R) {
    const C = (k) => R[k] === 'CHECKED', B = (k) => R[k] && R[k] !== 'BLANK' && R[k] !== 'NOT_ON_FORM' ? norm(R[k]) : '', reasons = PCS_MN.filter(([k]) => C(k)).map(x => x[1]);
    // item 13 is "Stairs / lifting" on the current form and "Other (specify)" on an older one: there, what is written is the reason itself
    const stairs = !B('_mn_13_label') || /stair|lift/i.test(B('_mn_13_label'));
    for (const [cb, t, name] of [['_mn_11_cb', 'mn_11_clinical_observation', 'Clinical observation'], ['_mn_12_cb', 'mn_12_unable_to_sit', 'Unable to sit'], ['_mn_13_cb', 'mn_13_stairs', stairs ? 'Stairs/lifting' : '']]) if (C(cb) || B(t)) { if (name) reasons.push(`${name}${B(t) ? `: ${B(t)}` : ''}`); else if (B(t)) reasons.push(B(t)); }
    for (const x of B('necessity_other').split(';').map(y => y.trim()).filter(Boolean)) reasons.push(x); // a box this code has no name for
    return { patient_name: B('patient_name'), transport_type: ['bls', 'als', 'sct'].filter(t => C('transport_type_' + t)).map(t => t.toUpperCase()).join('/'), medical_necessity_reasons: reasons, medical_necessity_summary: reasons.length ? `Patient ${reasons.join(', ').toLowerCase()}.` : '',
      has_physician_signature: R.has_physician_signature === 'YES', ordering_physician_name: B('ordering_physician_name'), originating_facility: B('originating_facility_name'), destination_facility: B('destination_name') };
  }
  // read once: the AI reads the page, then is asked for the checks that are its judgment (only when one of them is on). Kept with the paper.
  async function pcsRead(doc, page) {
    const r = await aiCall('read', { kind: 'pcs', pages: [page], lists: {} }), reading = pcsReading(r.data || {}), x = pcsAnswer(reading);
    const says = [norm(x.medical_necessity_summary || ''), (x.medical_necessity_reasons || []).length ? `Reasons ticked: ${x.medical_necessity_reasons.join(', ')}.` : '', x.transport_type ? `Ordered as ${x.transport_type}.` : '', x.originating_facility || x.destination_facility ? `From ${x.originating_facility || '(not given)'} to ${x.destination_facility || '(not given)'}.` : '', x.has_physician_signature ? 'Signed by the certifier.' : 'Not signed by the certifier.'].filter(Boolean).join(' ');
    let judge = {}; const want = PCS_JUDGED.filter(pcsOn);
    if (want.length && featureOn('ai')) { try { const j = await aiCall('pcs', { want, facts: { condition: reading.medical_condition && reading.medical_condition !== 'BLANK' ? reading.medical_condition : '', reasons: x.medical_necessity_reasons, origin: x.originating_facility, destination: x.destination_facility } }); judge = (j && j.judge) || {}; } catch (e) { judge = {}; } }
    doc.pcs = { at: Date.now(), reading, judge, says }; await attStore();
    return x;
  }
  function aiDocLines(d) {
    // a Physician Certification: what is to change is worked out now, from the reading kept with the paper and the checks that are on
    if (d.type === 'Physician Certification') { const att = (attIndex[ed.quick.recordId] || []).find(x => x.id === d.id); if (att && att.pcs) d = { ...d, wrong: pcsCheck(att.pcs.reading, pcsCtxQuick(), att.pcs.judge).map(x => x.text), checked: true }; }
    if (!d.hold) return { put: d.put, wrong: d.wrong, not: d.not, checked: d.checked };
    const a = ed.quick.ans, list = NECESSITY.transfer.filter(([k]) => d.hold.keys.includes(k)).map(x => x[2]).concat(d.hold.other ? [d.hold.other] : []).join(', ');
    const put = [], wrong = d.wrong.slice(), not = d.not.slice(), goes = `this goes in as the ambulance necessity, and to ESO as the Justification for Transfer: ${list}`, checked = d.checked;
    if (d.applied) { put.push(`Ambulance necessity, from the PCS: ${list}`); if (quickJustification()) put.push(`Justification for Transfer (goes to ESO with Send): ${quickJustification()}`); }
    else if (!list) not.push('No reason for the ambulance could be read off it');
    else if (!a.type) not.push(`The kind of call is not picked yet (first tab). Once it is marked as a transfer, ${goes}`);
    else if (!qTransfer(a)) { const t = ((quickAll().find(x => x.q.id === 'type') || {}).q || { opts: [] }).opts.find(o => o[0] === a.type);
      wrong.unshift(`This call is marked as "${t ? t[1] : a.type}", which is not a transfer, and a PCS goes with a transfer. If the kind of call is marked wrong, change it on the first tab.`);
      not.push(`Once the call is marked as a transfer, ${goes}`); }
    else not.push(`Once how the call ended is answered as transported, ${goes}`);
    return { put, wrong, not, checked };
  }
  async function aiReadDoc(doc) {
    const qk = ed.quick, kind = doc && AI_DOC_KIND[doc.type]; if (!kind || !featureOn('aiPaper')) return;
    const ai = aiState(); ai.docs = (ai.docs || []).filter(d => d.id !== doc.id);
    const rep = { id: doc.id, type: doc.type, busy: true, put: [], not: [], wrong: [], says: '', error: '' }; ai.docs.push(rep); renderEditor();
    const names = (l) => l ? listOf(l).map(e => String(e.n).trim()) : [];
    const root = Object.keys(catalog.items || {}).find(r => catalog.items[r] === 'vital'), VM = root ? memberFields(root) : [], vm = (rel) => VM.find(m => m.rel === rel);
    try {
      const key = attKey(qk.recordId, doc.id), pages = ((await sget(key))[key] || []).slice(0, 8);
      const lists = kind === 'strip' ? { rhythms: names((vm('cardiacMonitoring.ecgRhythm') || {}).l), ecgTypes: names((vm('cardiacMonitoring.ecgTypeId') || {}).l), noteMax: (vm('cardiacMonitoring.ecgNotes') && quickLimit(vm('cardiacMonitoring.ecgNotes')).len) || 255 } : {};
      // A Physician Certification is read by the AI too (`pcsRead`, since 0.16.2), by a prompt of its own: every blank and every box.
      // It reads the form's one page: the first picture (what follows it in the packet is another form).
      const d = kind === 'pcs' ? await pcsRead(doc, pages[0]) : ((await aiCall('read', { kind, pages, lists })).data || {});
      if (!aiMine(qk)) return;
      const cant = (Array.isArray(d.unreadable) ? d.unreadable : []).map(x => String(x)).filter(Boolean);
      if (kind === 'facesheet') {
        const f = { patient: d.patient || {}, guarantor: d.guarantor || {}, primary: d.primary || {}, secondary: d.secondary || {} };
        const plan = facesheetPlan ? facesheetPlan(f, (facilityTypes && facilityTypes.lists) || null) : null;
        if (plan && plan.lines.length) { rep.put = plan.lines.slice(); rep.not = plan.skipped.concat(cant); qk.fs = { plan, lines: plan.lines, skipped: plan.skipped, text: '' }; attFacesheetApply(); }
        else rep.not = ['Nothing on it could be read as the patient\'s name, date of birth, sex or address'].concat(cant);
      } else if (kind === 'pcs') {
        const a = qk.ans, keys = [], other = [];
        for (const label of (Array.isArray(d.medical_necessity_reasons) ? d.medical_necessity_reasons : []).map(x => norm(String(x)))) {
          const hit = PCS_REASONS.find(([re]) => re.test(label));
          if (hit) { if (!keys.includes(hit[1])) keys.push(hit[1]); if (/:\s*\S/.test(label)) other.push(label); }
          else if (/^one-on-one/i.test(label)) other.push('One-on-one supervision');
          else if (/^dementia/i.test(label)) other.push('One-on-one supervision: dementia/Alzheimer\'s');
          else if (label) other.push(label.replace(/^Special Handling\/Positioning$/i, 'Special handling/positioning'));
        }
        if (keys.some(k => k === 'elope' || k === 'danger') || other.some(x => /dementia/i.test(x))) { const n = other.indexOf('One-on-one supervision'); if (n >= 0) other.splice(n, 1); }
        // what is to change on it is not kept here: it is worked out from the reading each time it is shown (`aiDocLines`, `pcsCheck`)
        rep.hold = { keys, other: other.join('; ') };
        rep.says = [norm(d.medical_necessity_summary || ''), d.transport_type ? `Ordered as ${d.transport_type}.` : '', d.originating_facility || d.destination_facility ? `From ${d.originating_facility || '(not given)'} to ${d.destination_facility || '(not given)'}.` : '', d.has_physician_signature ? 'Signed by the certifier.' : 'Not signed by the certifier.'].filter(Boolean).join(' ');
        rep.busy = false; aiDocsSettle();
      } else {
        const pi = (hm) => { const m = hmMin(hm); let best = phaseOf('atPatient'); QPCR.forEach((ph, i) => { const w = phaseWindow(i), s = w && hmMin(w[0].hm), e = w && hmMin(w[1].hm); if (m !== null && s !== null && m >= s && (e === null || m <= e) && quickShown(ph)) best = i; }); return best; };
        const MAP = { hr: 'pulse.pulseRate', sys: 'bloodPressure.bloodPressureSystolic', dia: 'bloodPressure.bloodPressureDiastolic', spo2: 'etCO2SPO2CO.spO2', rr: 'respiration.respirationRate', etco2: 'etCO2SPO2CO.etCO2' }, SAY = { hr: 'HR', sys: 'BP', dia: '', spo2: 'SpO₂', rr: 'RR', etco2: 'EtCO₂' };
        const at = new Map(), entry = (hm) => { if (!at.has(hm)) at.set(hm, { said: [], fields: {} }); return at.get(hm); }, lost = new Set();
        for (const v of (Array.isArray(d.vitals) ? d.vitals : [])) { const hm = hmMin(v && v.time) !== null ? minHm(hmMin(v.time)) : null; if (!hm) { lost.add('a set of vitals with no printed time'); continue; }
          for (const k of Object.keys(MAP)) { const val = norm(v[k] == null ? '' : String(v[k])).replace(/[^\d.]/g, ''); if (!val) continue; const m = vm(MAP[k]); if (!m) { lost.add(`${SAY[k] || 'BP'} (this ESO has no place for it in the form)`); continue; } entry(hm).fields[m.rel] = { r: m.r, t: m.t, v: val }; }
          { const e0 = at.get(hm), pick = (rel, re) => { const m = vm(rel), x = m && m.l ? listOf(m.l).find(y => re.test(String(y.n).trim())) : null; if (x && e0) e0.fields[m.rel] = { r: m.r, t: m.t, v: m.t === 'multiselect' ? [x.id] : x.id, l: m.l }; };
            if (e0 && (e0.fields['bloodPressure.bloodPressureSystolic'] || e0.fields['bloodPressure.bloodPressureDiastolic'])) pick('bloodPressure.bloodPressureMethodId', /^cuff\s*-\s*automated$/i);
            if (e0 && e0.fields['pulse.pulseRate']) pick('pulse.pulseRateMethodID', /^electronic monitor\s*-\s*cardiac$/i); }
          const e = at.get(hm); if (e) { const g = (k) => norm(v[k] == null ? '' : String(v[k])); e.said.push([g('hr') && `HR ${g('hr')}`, (g('sys') || g('dia')) && `BP ${g('sys') || '?'}/${g('dia') || '?'}`, g('spo2') && `SpO₂ ${g('spo2')}`, g('rr') && `RR ${g('rr')}`, g('etco2') && `EtCO₂ ${g('etco2')}`].filter(Boolean).join(', ')); } }
        for (const k of (Array.isArray(d.ekg) ? d.ekg : [])) { const hm = hmMin(k && k.time) !== null ? minHm(hmMin(k.time)) : null; if (!hm) { lost.add('an ECG with no printed time'); continue; }
          const ty = vm('cardiacMonitoring.ecgTypeId'), rh = vm('cardiacMonitoring.ecgRhythm'), nt = vm('cardiacMonitoring.ecgNotes'), said = [];
          const tid = ty && norm(k.type || '') ? listOf(ty.l).find(e => String(e.n).trim().toLowerCase() === norm(k.type).toLowerCase()) : null; if (tid) { entry(hm).fields[ty.rel] = { r: ty.r, t: ty.t, v: tid.id, l: ty.l }; said.push(String(tid.n).trim()); }
          const rids = rh ? (Array.isArray(k.rhythm) ? k.rhythm : []).map(n => listOf(rh.l).find(e => String(e.n).trim().toLowerCase() === norm(n).toLowerCase())).filter(Boolean) : []; if (rids.length) { entry(hm).fields[rh.rel] = { r: rh.r, t: rh.t, v: rids.map(e => e.id), l: rh.l }; said.push(rids.map(e => String(e.n).trim()).join(', ')); }
          if (nt && norm(k.notes || '')) { const n = quickLimit(nt).len || 255, all = norm(k.notes), cut = all.slice(0, n), sp = cut.lastIndexOf(' '); entry(hm).fields[nt.rel] = { r: nt.r, t: nt.t, v: all.length <= n ? all : (sp > n * 0.6 ? cut.slice(0, sp) : cut).trim() }; /* ESO's Notes box holds 255 characters; a longer one was answered 500 */ said.push(norm(k.notes).slice(0, 80)); }
          { const mi = vm('cardiacMonitoring.ecgMethodOfInterpretationIds'), x = mi && mi.l && (rids.length || norm(k.notes || '')) ? listOf(mi.l).find(y => /^computer interpretation$/i.test(String(y.n).trim())) : null; if (x) entry(hm).fields[mi.rel] = { r: mi.r, t: mi.t, v: [x.id], l: mi.l }; } // the monitor's own reading
          // a 12-lead always goes in, with or without a blood pressure at its time (the owner, 2026-12-10)
          if (said.length && /12[\s-]*lead/i.test(`${tid ? tid.n : ''} ${k.type || ''}`)) at.get(hm).twelve = true;
          if (said.length) at.get(hm).said.push(`ECG: ${said.join('; ')}`); else if (norm(k.notes || '') || (k.rhythm || []).length) lost.add('an ECG (this ESO has no place for it in the form)'); }
        // Only a printed line with a blood pressure becomes a set of vitals (the owner, 2026-12-10): a monitor prints a heart rate
        // or an SpO₂ every minute or so, and each of those on its own made a dozen entries out of one strip. What was printed
        // at a time with no blood pressure is left out and said so; an ECG among it is named, to be added by hand if wanted.
        // A 12-lead is the exception: it always goes in, with whatever else was printed at its minute.
        { const bp = (e) => !!(e.fields['bloodPressure.bloodPressureSystolic'] || e.fields['bloodPressure.bloodPressureDiastolic']), out = [...at.entries()].filter(([, e]) => Object.keys(e.fields).length && !bp(e) && !e.twelve).sort();
          if (out.length) { rep.not.push(`${out.length === 1 ? 'A line' : `${out.length} lines`} with no blood pressure ${out.length === 1 ? 'was' : 'were'} left out (${out.map(x => x[0]).join(', ')}): only a line with a blood pressure, or a 12-lead, is entered`);
            for (const [hm, e] of out) { const ecg = e.said.filter(x => /^ECG: /.test(x) && (e.fields['cardiacMonitoring.ecgTypeId'] || e.fields['cardiacMonitoring.ecgRhythm'])); if (ecg.length) { rep.not.push(`${hm} · ${ecg.join(' · ')} (no blood pressure at that time: add it by hand if it is wanted)`); rep.skipped = (rep.skipped || []).concat(`${hm} ${ecg.join(' ')}`); } }
            for (const [hm] of out) at.delete(hm); } }
        if (root) for (const [hm, e] of [...at.entries()].sort()) { if (!Object.keys(e.fields).length) continue; const p = pi(hm), ms = stampFor(hm, p);
          const same = ed.items.find(it => it.kind === 'vital' && it.at && hhmm(it.at) === hm);
          const it = same || { root, kind: 'vital', r: rootRef(root), t: rootType('vital'), fields: {}, findings: [], ph: p, at: ms || Date.now(), from: doc.id };
          Object.assign(it.fields, e.fields); if (!same) ed.items.push(it);
          rep.put.push(`${hm} · ${e.said.filter(Boolean).join(' · ')}${same ? ' (added to the vitals already entered for that time)' : ''}`); }
        if (!rep.put.length) rep.not.push('No value with a printed time could be read off it');
        rep.not = rep.not.concat([...lost], cant);
        rep.says = rep.put.concat(rep.skipped || []).join('; '); // an ECG that was not entered is still what the paperwork says, for the narrative
      }
    } catch (e) { rep.error = `It could not be read (${e.message}). It is still attached; fill in from it by hand, or attach it again to have it read.`; }
    rep.busy = false; if (!aiMine(qk)) return;
    quickSettle(); quickSave(); if (tplWin) renderEditor();
  }
  function aiDocsUi() {
    const qk = ed.quick, docs = ((qk.ai && qk.ai.docs) || []).filter(d => !d.quiet && (d.busy || (attIndex[qk.recordId] || []).some(x => x.id === d.id))); if (!docs.length) return ''; // a paper that is gone (a draft from before 0.16.5): its report is not shown
    const ul = (xs) => `<ul style="margin:4px 0 8px 18px;padding:0;line-height:1.5">${xs.map(l => `<li>${esc(l)}</li>`).join('')}</ul>`;
    return docs.map(doc => { const L = doc.busy ? { put: [], wrong: [], not: [], checked: false } : aiDocLines(doc), d = { ...doc, ...L }; return `<div class="qq" data-aidoc="${esc(d.id)}" style="border-color:${d.busy ? '#cbd5e1' : d.error || d.wrong.length ? '#dc2626' : d.not.length ? '#eab308' : '#16a34a'}"><div class="qt">${esc(d.type)}: ${d.busy ? 'reading it…' : d.error ? 'not read' : 'read'}</div>
      ${d.busy ? '<div class="muted">What it says is put on the form for you. This can take up to a minute; the form can be used meanwhile.</div>' : ''}${d.error ? `<div data-aierr style="color:#b91c1c;font-weight:700">${esc(d.error)}</div>` : ''}
      ${d.put.length ? `<div data-aiput><b style="color:#15803d">Put on the form</b> <span class="muted">(check it there; it is yours to change)</span>${ul(d.put)}</div>` : ''}
      ${d.checked && !d.wrong.length && !d.error ? '<div data-aigood style="color:#15803d;font-weight:700;margin:2px 0 8px">✓ Good enough</div>' : ''}
      ${d.wrong.length ? `<div data-aiwrong><b style="color:#b91c1c">${d.checked ? `To be changed on it (${d.wrong.length})` : 'Wrong with this paperwork'}</b>${ul(d.wrong)}${d.checked ? '<div class="muted" data-aiagain style="margin:-2px 0 8px">Have it corrected, then tap Physician Certification again and choose Replace it: the new one is checked. This one is not checked again.</div>' : ''}</div>` : ''}
      ${d.not.length ? `<div data-ainot><b style="color:#a16207">${d.hold && !d.applied ? 'Not put in yet' : 'Could not be put in'}</b>${ul(d.not)}</div>` : ''}</div>`; }).join('');
  }
  // what is known here without the AI: the call log, ESO's own validation, the paperwork
  async function aiKnown(src, wants) {
    const out = [], put = (key, status, reason) => out.push({ key, label: AI_CHECKS[key], status, reason }); let entry = null;
    if (src.run) { try { const rows = await agencyGet(`call_log_entries?select=id,runnumber&runnumber=eq.${encodeURIComponent(src.run)}&limit=1`); entry = rows && rows[0] ? rows[0].id : null; put('callLog', entry ? 'pass' : 'fix', entry ? `Run ${src.run} is in the call log.` : `Run ${src.run} is not in the call log: check the incident number on the run.`); } catch (e) { put('callLog', 'na', 'The call log could not be reached to look the run number up.'); } }
    else put('callLog', 'fix', 'The run has no incident number yet.');
    put('eso', wants.length ? 'fix' : 'pass', wants.length ? `ESO still wants ${wants.length}: ${wants.slice(0, 6).join('; ')}${wants.length > 6 ? '…' : ''}` : 'Nothing left that ESO requires but the narrative.');
    const types = (attIndex[src.recordId] || []).map(d => d.type), pcs = types.includes('Physician Certification'), tr = src.transfer();
    if (tr) put('paperwork', pcs ? 'pass' : 'fix', pcs ? `Attached: ${types.join(', ')}.` : `A transfer with no Physician Certification attached${types.length ? ` (attached: ${types.join(', ')})` : ''}.`);
    else put('paperwork', types.length ? 'pass' : 'na', types.length ? `Attached: ${types.join(', ')}.` : 'Nothing attached through ESO Save.');
    return { out, entry };
  }
  // "Check PCR before Narrative": the check, and what the AI would ask
  async function aiPre(src) {
    const ai = src.ai; if (ai.busy) return;
    ai.busy = 'check'; ai.error = ''; ai.final = false; src.draw();
    try {
      const wants = await src.validate(); if (!src.alive()) return;
      if (wants.length) { // not finished (or no longer): the AI is not asked, and nothing is spent
        if (ai.pre) { ai.wants = wants.length; const c = (ai.checks || []).find(x => x.key === 'eso'); if (c) { c.status = 'fix'; c.reason = `ESO still wants ${wants.length}: ${wants.slice(0, 6).join('; ')}${wants.length > 6 ? '…' : ''}`; } }
        if (!ai.pre) ai.error = `ESO wants ${wants.length} thing${wants.length === 1 ? '' : 's'} again (${wants.slice(0, 4).join('; ')}${wants.length > 4 ? '…' : ''}). Finish the report in ESO, then Check PCR.`;
        src.sawLeft(wants.length); ai.busy = null; src.draw(); return; }
      if ((ai.audits || 0) >= AI_AUDITS && !ai.failedAI) { ai.busy = null; src.draw(); return; }
      src.sawLeft(0);
      const { out, entry } = await aiKnown(src, wants); if (!src.alive()) return;
      await aiPapersQuiet(src); if (!src.alive()) return;
      const summary = await src.summary(); aiGiven = { recordId: src.recordId, text: summary };
      const rv = await aiCall('review', { summary, answers: aiAnswers(ai) }).catch(e => ({ failed: e.message }));
      if (!src.alive()) return;
      const old = new Map((ai.qs || []).map(q => [q.question, ai.ans[q.id]])), ans = {};
      const qs = (rv.failed ? [] : src.localFixes ? src.localFixes() : []).concat(Array.isArray(rv.fixes) ? rv.fixes : []).filter(f => f && f.question).map((f, n) => ({ id: `f${n + 1}`, kind: f.kind === 'conflict' ? 'conflict' : 'missing', area: String(f.area || ''), issue: String(f.issue || ''), question: String(f.question), quickAnswers: (Array.isArray(f.quickAnswers) ? f.quickAnswers : []).map(String).filter(Boolean).slice(0, 8), field: String(f.field || ''), tab: String(f.tab || '') }));
      for (const q of qs) if (old.get(q.question)) ans[q.id] = old.get(q.question); // an answer already given to the same question is kept
      if (!rv.failed || !ai.qs) { ai.qs = qs; ai.ans = ans; ai.passed = (Array.isArray(rv.passed) ? rv.passed : []).map(x => String((x && x.area) || '')).filter(Boolean); }
      const chk = { failed: rv.failed };
      if (!ai.storedRun && ai.wroteAt) ai.storedRun = ai.run; // a billers' row of this run is under that number
      ai.checks = out; ai.checkedAt = Date.now(); ai.wants = wants.length; ai.pre = true; ai.run = src.run; ai.entry = entry;
      ai.failedAI = !!rv.failed; if (!rv.failed) { ai.audits = (ai.audits || 0) + 1; ai.stamp = src.stamp(); }
      if (chk.failed) ai.error = `The AI's part of the check did not come back (${chk.failed}): what is listed is what could be checked here. Check again for the rest.`;
    } catch (e) { ai.error = `The check could not be done (${e.message}). Try again.`; }
    ai.busy = null; src.draw();
  }
  // ESO's validation looked at again, and nothing else: free, for after something ESO wanted again was put right
  async function aiLook(src) {
    const ai = src.ai; if (ai.busy || !ai.pre) return;
    ai.busy = 'check'; ai.error = ''; src.draw();
    let wants = []; try { wants = await src.validate(); } catch (e) { wants = ['ESO\'s validation could not be read']; }
    if (!src.alive()) return;
    ai.wants = wants.length; src.sawLeft(wants.length);
    const c = (ai.checks || []).find(x => x.key === 'eso'); if (c) { c.status = wants.length ? 'fix' : 'pass'; c.reason = wants.length ? `ESO still wants ${wants.length}: ${wants.slice(0, 6).join('; ')}${wants.length > 6 ? '…' : ''}` : 'Nothing left that ESO requires but the narrative.'; }
    ai.busy = null; src.draw();
  }
  // "Generate narrative": only with ESO's validation clear and every card answered; then the check once more with the narrative, for the billers
  async function aiGen(src) {
    const ai = src.ai; if (ai.busy || !ai.pre || aiOpen(ai)) return;
    const stored = ai.storedRun || (ai.wroteAt ? ai.run : null); // the number an earlier billers' row of this run went under
    ai.busy = 'check'; ai.error = ''; src.draw();
    let wants = [];
    try { wants = await src.validate(); } catch (e) { wants = ['ESO\'s validation could not be read']; }
    if (!src.alive()) return;
    if (wants.length) { ai.busy = null; ai.wants = wants.length; const c = (ai.checks || []).find(x => x.key === 'eso'); if (c) { c.status = 'fix'; c.reason = `ESO still wants ${wants.length}: ${wants.slice(0, 6).join('; ')}${wants.length > 6 ? '…' : ''}`; } src.draw(); return; }
    ai.wants = 0;
    const cur = norm(src.narrative());
    if (cur && cur !== norm(ai.last || '')) { ai.busy = null; src.draw(); const go = await new Promise(res => askBox('Replace the narrative?', 'There is a narrative in the box that the AI did not write (or that you changed). Generating it replaces it.', [['Replace it', true], ['Keep mine', false]], res)); if (!go || !src.alive()) return; }
    ai.busy = 'write'; src.draw();
    let summary = '';
    try {
      summary = await src.summary(); aiGiven = { recordId: src.recordId, text: summary };
      const r = await aiCall('generate', { summary, answers: aiAnswers(ai) });
      if (!src.alive()) return;
      const text = String(r.narrative || '').trim();
      if (!src.setNarrative(text)) throw new Error('the narrative box could not be found');
      ai.last = text; ai.wroteAt = Date.now();
    } catch (e) { ai.busy = null; ai.error = `The AI could not write it (${e.message}). Nothing was changed: try again, or write it by hand.`; src.draw(); return; }
    // The narrative is in the box: the medic is finished (the owner, 2026-12-11: "Generate narrative, wait till it pops in,
    // finished"). The window closes by itself. The run is checked once more with its narrative for the billers, silently: the
    // crew does not wait for it and is not shown it; it goes to the billers only. It finishes with the window closed, on another
    // tab of the run, and, when the page was shut before it finished, the next time ESO is open on this device with the run
    // still known (`aiFinalResume`).
    ai.finalDue = Date.now(); ai.finalStored = stored || null; ai.finalTries = 0; ai.busy = null; if (src.save) src.save();
    if (src.kind === 'eso') { if (aiEso && aiEso.recordId === src.recordId && aiEsoWin) aiEsoClose(); notice('Narrative generated', 'It is in ESO\'s narrative box: read it, correct it, then press ESO\'s OK to save it.', 6000); } else src.draw();
    aiFinal(src, stored, summary); // not waited for
  }
  // the billers' data: the run checked once more, with its narrative. Nothing here waits on the window being open.
  async function aiFinal(src, stored, summary) {
    const ai = src.ai, seq = ai.finalSeq = (ai.finalSeq || 0) + 1;
    try {
      await attLoad();
      if (!summary) { summary = await src.summary(); aiGiven = { recordId: src.recordId, text: summary }; }
      const { out, entry } = await aiKnown(src, []);
      out.push({ key: 'narrative', label: AI_CHECKS.narrative, status: 'pass', reason: 'Written by the AI, in D-CHART-MS.' });
      const chk = await aiCall('check', { summary, narrative: ai.last, answers: aiAnswers(ai) }).catch(e => ({ failed: e.message }));
      if (ai.finalSeq !== seq) return; // the narrative was generated again meanwhile: that one's check is the one that counts
      for (const c of (chk.checks || [])) if (AI_CHECKS[c.key] && ['pass', 'fix', 'na'].includes(c.status)) out.push({ key: c.key, label: AI_CHECKS[c.key], status: c.status, reason: String(c.reason || '') });
      (ai.qs || []).forEach((q, n) => { const x = ai.ans[q.id] || {}; if (!x.ack) return; const said = (x.p || []).concat(norm(x.t || '') ? [norm(x.t)] : []).join('; ');
        out.push({ key: 'ack' + (n + 1), label: 'Acknowledged by the crew', status: 'na', ack: true, reason: `The AI raised: ${q.issue || q.question} The crew ${said ? `answered: ${said}` : 'acknowledged it and wrote nothing.'}`.slice(0, 600) }); });
      // the Physician Certification as it was last checked (the owner, 2026-12-09): what was to change on it, or that nothing was
      { await attLoad(); const pd = pcsDocOf(src.recordId); if (pd) { const iss = pcsCheck(pd.pcs.reading, src.pcsCtx ? src.pcsCtx() : {}, pd.pcs.judge).map(x => x.text);
        out.push({ key: 'pcs', label: 'Physician Certification (PCS)', status: 'na', reason: iss.length ? `${iss.length} thing${iss.length === 1 ? '' : 's'} to change, as it was last checked` : 'Attached, and nothing to change by the checks that are on.', pcs: { ok: !iss.length, issues: iss, checkedAt: new Date(pd.pcs.at || Date.now()).toISOString() } }); } }
      // possible conflicts: apart from the list and from the scores, for a biller to look at before judging the report
      ai.conflicts = chk.failed ? null : (Array.isArray(chk.conflicts) ? chk.conflicts : []).map(x => norm(String(x || ''))).filter(Boolean).slice(0, 8);
      if (ai.conflicts) out.push({ key: 'conflicts', label: 'Possible conflicts', status: 'na', reason: ai.conflicts.length ? `${ai.conflicts.length} for a biller to check` : 'None found.', conflicts: ai.conflicts });
      ai.scores = chk.scores && typeof chk.scores === 'object' ? chk.scores : null;
      if (ai.scores) ai.scores.sendBack = aiSendBack(ai.scores);
      if (ai.scores) out.push({ key: 'scores', label: 'Scores', status: 'na', reason: String(ai.scores.overall || ''), scores: ai.scores });
      ai.checks = out; ai.checkedAt = Date.now(); ai.entry = entry; ai.final = true;
      ai.run = src.run; // as it is now, not as it was when the PCR was first checked
      aiStoreChecks(ai, src.sent, stored); ai.storedRun = ai.run;
      if (chk.failed && (ai.finalTries || 0) < 3) ai.finalDue = ai.finalDue || Date.now(); else { delete ai.finalDue; delete ai.finalStored; delete ai.finalTries; } // one that did not come back is tried again the next time ESO is open here
    } catch (e) { /* silent: it is the billers', and it is tried again the next time ESO is open here */ }
    aiPapersDone(src);
    if (src.save) src.save(); src.draw();
  }
  // A billers' check that did not finish (the page was shut right after the narrative was written, or the AI did not answer)
  // is done the next time ESO is open on this device with that run still known: once for each loading of the page.
  const aiT0 = Date.now(); let aiFinalResumed = false;
  async function aiFinalResume() {
    if (aiFinalResumed || Date.now() - aiT0 < 6000 || !lastStatus || !catalog || !featureOn('ai')) return;
    aiFinalResumed = true;
    try {
      const all = await sget(null), due = Object.keys(all).filter(k => k.startsWith('ainar:') && all[k] && all[k].ai && all[k].ai.finalDue && all[k].ai.last && Date.now() - all[k].ai.finalDue < 3 * 86400000 && (all[k].ai.finalTries || 0) < 3);
      for (const k of due.slice(0, 3)) {
        const rid = k.slice(6), run = (lastStatus.runs || []).find(r => r.recordId === rid); if (!run) continue;
        if (aiEso && aiEso.recordId === rid && aiEso.ai.busy) continue; // it is being worked on in its own window
        const d = all[k], st = aiEso && aiEso.recordId === rid ? aiEso : { recordId: rid, run: d.ai.run || run.incidentNumber || '', notes: d.notes && typeof d.notes === 'object' ? d.notes : {}, step: d.step || 'check', parts: aiPartsOf(run), ai: { ...aiNew(), ...d.ai, error: '' } };
        st.ai.finalTries = (st.ai.finalTries || 0) + 1;
        await aiFinal(aiSrcEso(st), st.ai.finalStored || null, null);
      }
    } catch (e) { /* tried again at the next loading */ }
  }
  // Papers the paperwork reader has not read (it is off, or they were attached before it was on) are read now, only for what
  // they say: nothing is put on the form and no report is shown. A paper already sent stays on the device for this until the
  // narrative is generated (`kept`), then goes.
  async function aiPapersQuiet(src) {
    const ai = src.ai; ai.docs = ai.docs || [];
    for (const d of (attIndex[src.recordId] || [])) {
      if (d.pdf || ai.docs.some(x => x.id === d.id)) continue;
      const key = attKey(src.recordId, d.id), pages = ((await sget(key))[key] || []).slice(0, 8); if (!pages.length) continue;
      const kind = AI_DOC_KIND[d.type] || 'notes', rep = { id: d.id, type: d.type, quiet: true, busy: false, put: [], not: [], wrong: [], says: '' };
      try {
        if (kind === 'pcs') { if (!d.pcs || !d.pcs.reading) await pcsRead(d, pages[0]); rep.says = (d.pcs && d.pcs.says) || ''; } // read when it was attached: not again
        else if (kind === 'strip') { const r = await aiCall('read', { kind, pages, lists: {} }), x = r.data || {};
          rep.says = (x.vitals || []).map(v => [v.time, v.hr && `HR ${v.hr}`, (v.sys || v.dia) && `BP ${v.sys || '?'}/${v.dia || '?'}`, v.spo2 && `SpO₂ ${v.spo2}`, v.rr && `RR ${v.rr}`, v.etco2 && `EtCO₂ ${v.etco2}`].filter(Boolean).join(' ')).concat((x.ekg || []).map(k => { const what = [norm(k.type || ''), (Array.isArray(k.rhythm) ? k.rhythm : []).map(r => norm(String(r))).filter(Boolean).join(', '), norm(k.notes || '')].filter(Boolean).join('; '); return what ? `${k.time || ''} ECG: ${what}` : ''; })).filter(Boolean).join('; '); }
        else if (kind !== 'facesheet') { const r = await aiCall('read', { kind: 'notes', pages, lists: {} }); rep.says = norm((r.data || {}).says || ''); }
      } catch (e) { rep.says = ''; }
      if (rep.says) ai.docs.push(rep);
    }
  }
  async function aiPapersDone(src) {
    try { await attLoad(); const gone = (attIndex[src.recordId] || []).filter(d => d.kept && d.sent); if (!gone.length) return; for (const d of gone) delete d.kept; await sremove(gone.map(d => attKey(src.recordId, d.id))); await attStore(); } catch (e) { /* they go with the run */ }
  }
  // ---- regular ESO: a button in ESO's own narrative box (beside its OK) opens the same panel over it, for the run as ESO has it
  let aiEsoBtn = null, aiEsoWin = null, aiEsoVal = null, aiEsoAsk = 0; // aiEsoVal: { recordId, left, at }: what ESO's validation still wants but the narrative, as last seen
  async function aiEsoValidate(recordId, fresh) {
    if (Date.now() - aiEsoAsk < (fresh ? 4000 : 800)) return; aiEsoAsk = Date.now();
    const r = await pageAsk('valIssues', { recordId, fresh: !!fresh }, fresh ? 20000 : 8000);
    if (r && Array.isArray(r.issues)) { aiEsoVal = { recordId, left: wantLines(r.issues.filter(i => i.err && i.ref !== 'CHIEFNARRATIVE')).length, at: Date.now() }; layoutAiEso(); if (aiEsoWin) aiEsoDraw(); }
  }
  const aiEsoShelf = () => Array.from(document.querySelectorAll('shelf-panel')).find(p => visible(p.querySelector('h1') || p) && /^NARRATIVE-ENTRY-SHELF/.test((p.parentElement || {}).tagName || '')) || null;
  const aiEsoBox = () => { const sh = aiEsoShelf(); return sh ? Array.from(sh.querySelectorAll('eso-text textarea.input, eso-text textarea:not(.placeholder):not(.hidden)')).find(visible) || null : null; };
  function layoutAiEso() {
    const run = currentRun(), sh = !off() && featureOn('ai') && run && !run.locked && !tplWin ? aiEsoShelf() : null;
    const ok = sh && Array.from(sh.querySelectorAll('.shelf-header-controls button, header button')).find(b => visible(b) && /^OK$/i.test(norm(b.textContent)));
    if (!ok || !shadow || !aiEsoBox()) { if (aiEsoBtn) { aiEsoBtn.remove(); aiEsoBtn = null; } if (aiEsoWin && !sh) aiEsoClose(); return; }
    if (!aiEsoBtn) {
      aiEsoBtn = document.createElement('button'); aiEsoBtn.type = 'button'; aiEsoBtn.dataset.aieso = 'open';
      aiEsoBtn.style.cssText = 'position:fixed;z-index:2147483640;pointer-events:auto;border:0;border-radius:6px;background:#1d4ed8;color:#fff;font:700 15px -apple-system,system-ui,sans-serif;padding:0 16px;cursor:pointer;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,.25)';
      aiEsoBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      aiEsoBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (aiEsoBtn.dataset.aieso === 'open') aiEsoOpen(); });
      shadow.appendChild(aiEsoBtn);
    }
    const r = ok.getBoundingClientRect(), st = aiEso && aiEso.recordId === run.recordId ? aiEso.ai : null;
    const v = aiEsoVal && aiEsoVal.recordId === run.recordId ? aiEsoVal : null, begun = !!(st && st.pre);
    if (!v || Date.now() - v.at > 60000) aiEsoValidate(run.recordId, true); // ESO is asked as the box opens, and now and then while it is open
    const ready = begun || (v && v.left === 0);
    aiEsoBtn.dataset.aieso = ready ? 'open' : 'wait'; aiEsoBtn.disabled = !ready;
    aiEsoBtn.style.background = ready ? '#1d4ed8' : '#e2e8f0'; aiEsoBtn.style.color = ready ? '#fff' : '#475569'; aiEsoBtn.style.cursor = ready ? 'pointer' : 'default'; aiEsoBtn.style.fontWeight = ready ? '700' : '600'; aiEsoBtn.style.fontSize = ready ? '15px' : '13px';
    aiEsoBtn.title = ready ? '' : 'The AI narrative starts with a review of a finished report. It appears once ESO\'s own validation has nothing left but the narrative.';
    aiEsoBtn.textContent = st && st.last ? '✓ AI narrative' : ready ? 'Generate AI Narrative' : !v ? 'AI narrative: reading ESO\'s validation…' : `AI narrative comes when ESO's validation is clear (${v.left} left)`;
    aiEsoBtn.style.display = aiEsoWin ? 'none' : ''; aiEsoBtn.style.height = Math.round(r.height) + 'px'; aiEsoBtn.style.top = Math.round(r.top) + 'px';
    aiEsoBtn.style.left = Math.round(r.left - (aiEsoBtn.getBoundingClientRect().width || 230) - 10) + 'px';
  }
  // ---- The window. Page one: what happened in each part of the call, in the crew's own words: the parts this call had
  // (told by the run's own times: on scene, at the patient, at the destination), each red until something is tapped or said or
  // "Nothing of Note" is pressed, and "Anything else" the same. Its submit is Check PCR. Page two: the check's cards, every one
  // to be answered, then Generate narrative. What is typed is kept with the run on this device (`ainar:<run>`), so Cancel
  // loses nothing.
  // Where the patient was left at the destination, and how the patient was moved there (the owner, 2026-12-08): ESO asks no
  // further than "stretcher out of the ambulance", and the AI asked it of every transport. A box of its own on any call with a
  // destination: one place, one thing the patient was left on, how the patient was moved over (all that apply). It has no
  // Nothing of Note: it is a fact of every transport. The AI is told it, and asks only when it does not fit the run.
  const AI_LEFT = [
    ['w', 'Where in the receiving place?', true, [['ed', 'Emergency department'], ['inpt', 'Inpatient room'], ['icu', 'ICU'], ['cath', 'Cath lab'], ['or', 'Surgery or procedure room'], ['img', 'Imaging (CT, MRI)'], ['ld', 'Labor and delivery'], ['nh', 'Nursing home room'], ['res', 'Residence'], ['oth', 'Somewhere else']]],
    ['o', 'Left on or in?', true, [['bed', 'Bed'], ['edst', 'ED stretcher'], ['chair', 'Chair'], ['recl', 'Recliner'], ['wc', 'Wheelchair'], ['table', 'Procedure table']]],
    ['h', 'How was the patient moved over? (all that apply)', false, [['sheet', 'Draw sheet'], ['board', 'Slide board'], ['pivot', 'Stood and pivoted with help'], ['walk', 'Walked with help'], ['self', 'Moved over without help'], ['lift', 'Lifted by the crew'], ['mech', 'Mechanical lift'], ['staff', 'Receiving staff helped']]],
  ];
  const AI_LEFT_SAYS = { w: 'Left in', o: 'On or in', h: 'Moved over by' };
  const AI_PARTS = { toScene: ['On the way to the scene', () => NARR.toScene], nopt: ['On scene', () => NARR.noPatient], scene: ['On scene', () => NARR.scene], ride: ['During transport', () => NARR.ride],
    left: ['Where the patient was left, and how', () => [], AI_LEFT],
    drop: ['At drop-off', () => NARR.drop.filter(([k]) => !['bed', 'edstretcher', 'triage'].includes(k))], else: ['Anything else the narrative should say?', () => []] };
  function aiPartsOf(run) {
    const t = (run && run.times) || {}, has = (re) => Object.keys(t).some(k => re.test(k) && t[k]);
    if (!Object.values(t).some(Boolean)) return ['toScene', 'scene', 'ride', 'drop', 'else']; // the times are not known here: every part, and Nothing of Note for the ones that were not
    const went = has(/^atDestinationTime$/), patient = went || has(/^atPatientTime$/), scene = patient || has(/^onSceneTime$/);
    return ['toScene'].concat(scene ? [patient ? 'scene' : 'nopt'] : [], went ? ['ride', 'left', 'drop'] : [], ['else']);
  }
  // a box is done by Nothing of Note, a sentence or words; one with questions of its own (where the patient was left) by an answer
  // to each of them, or by words
  const aiNoteDone = (n, part) => { if (!n) return false; const g = part && AI_PARTS[part] && AI_PARTS[part][2]; if (g) return !!norm(n.t || '') || g.every(([k]) => (n.p || []).some(x => String(x).startsWith(k + ':'))); return !!(n.none || (n.p || []).length > 0 || norm(n.t || '')); };
  const aiNoteSaid = (part, n) => { const g = AI_PARTS[part][2];
    if (g) return g.map(([k, , , opts]) => { const got = opts.filter(([o]) => (n.p || []).includes(k + ':' + o)).map(x => x[1]); return got.length ? `${AI_LEFT_SAYS[k]}: ${got.join(', ')}.` : ''; }).filter(Boolean).concat(norm(n.t || '') ? [norm(n.t)] : []).join(' ');
    const mine = (n.p || []).filter(k => /^my:/.test(String(k))).map(k => (n.mine || {})[k] || (aiBubs(part).find(b => b.k === k) || {}).t || '').filter(Boolean);
    return n.none && !(n.p || []).length && !norm(n.t || '') ? 'Nothing of note.' : AI_PARTS[part][1]().filter(([k]) => (n.p || []).includes(k)).map(x => x[1]).concat(mine).map(t => t.replace(/\*\*/g, '')).concat(norm(n.t || '') ? [norm(n.t)] : []).join(' '); };
  // ---- the bubbles of a part of the call: ours, by category, then the person's own in the category they put each in
  const myBubs = (part) => ((settings.myBubbles && settings.myBubbles[part]) || []).filter(b => b && b.id && b.text);
  const aiBubs = (part) => AI_PARTS[part][1]().filter(([k]) => k !== 'none').map(([k, t, c]) => ({ k, t, c: c || 'More' })).concat(myBubs(part).map(b => ({ k: 'my:' + b.id, t: b.text, c: b.cat || 'Mine', mine: true })));
  const aiCats = (part) => [...new Set(aiBubs(part).map(b => b.c))];
  let ownUi = null; // the "Add your own" box that is open: { part, text, cat, newCat, kw: [word indexes] }; `ownEdit`: the part whose own bubbles show their ✕
  let ownEdit = null, ownBack = null; // `ownBack`: the part whose taken-away default buttons are listed, to bring back
  // the default buttons a person took away for themselves (`settings.myBubblesOff[part]`: their keys). Only theirs: nobody else's
  // buttons change, and a button taken away is still said in a note that already has it.
  const offBubs = (part) => ((settings.myBubblesOff && settings.myBubblesOff[part]) || []).map(String);
  const ownWords = (t) => String(t || '').replace(/\*/g, '').trim().split(/\s+/).filter(Boolean);
  const ownText = (u) => { const w = ownWords(u.text); if (!w.length) return ''; let out = '', open = false;
    w.forEach((x, n) => { const k = (u.kw || []).includes(n); if (k && !open) { out += (n ? ' ' : '') + '**'; open = true; } else if (!k && open) { out += '** '; open = false; } else if (n) out += ' '; out += x; });
    if (open) out += '**'; out = out.replace(/\s+/g, ' ').trim(); return /[.!?](\*\*)?$/.test(out) ? out : out + '.'; };
  async function ownSave() { await sset({ settings }); toPage('settings', settings); pushUser(); }
  // one part's box: Nothing of Note, the bubbles by category, the person's own, a box to type or say the rest
  function aiNoteBox(notes, part) {
    const [title, , groups] = AI_PARTS[part], n = notes[part] || {}, done = aiNoteDone(n, part), small = 'style="padding:6px 14px;min-height:36px;font-size:14px"';
    const frame = `border:2px solid ${done ? '#16a34a' : '#dc2626'};background:${done ? '#f0fdf4' : '#fef2f2'};border-radius:12px;padding:10px 12px;margin:0 0 12px`;
    if (groups) return `<div data-ainote="${part}" style="${frame}">
        <div style="margin-bottom:8px"><b style="font-size:16px">${esc(title)}</b></div>
        ${groups.map(([k, ask, one, opts]) => `<div data-aigroup="${k}" style="margin:0 0 10px"><div style="font-weight:700;margin-bottom:6px">${esc(ask)}</div><div class="qa" style="display:flex;flex-wrap:wrap;gap:8px">${opts.map(([o, label]) => `<button type="button" class="bub ${(n.p || []).includes(k + ':' + o) ? 'on' : ''}" data-ainotek="${k}:${o}"${one ? ' data-aione="1"' : ''}>${esc(label)}</button>`).join('')}</div></div>`).join('')}
        <textarea data-ainotetext placeholder="The room or bed number, and anything else about how the patient was left (optional once each question above has an answer)." style="width:100%;box-sizing:border-box;font:inherit;font-size:16px;padding:10px 12px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;margin-top:2px;min-height:52px;display:block">${esc(n.t || '')}</textarea>${aiMicHtml('n:' + part)}</div>`;
    const off = offBubs(part), every = aiBubs(part), gone = every.filter(b => !b.mine && off.includes(b.k)), bubs = every.filter(b => b.mine || !off.includes(b.k) || (n.p || []).includes(b.k));
    const cats = [...new Set(bubs.map(b => b.c))], allCats = aiCats(part), u = ownUi && ownUi.part === part ? ownUi : null, editing = ownEdit === part, backOpen = ownBack === part && gone.length > 0;
    const xBtn = (attr, title) => `<button type="button" ${attr} title="${title}" style="border:1px solid #dc2626;background:#fff;color:#b91c1c;border-radius:50%;width:30px;height:30px;font-weight:800;cursor:pointer">✕</button>`;
    const bub = (b) => `<span style="display:inline-flex;align-items:center;gap:2px"><button type="button" class="bub phr ${(n.p || []).includes(b.k) ? 'on' : ''}" data-ainotek="${esc(b.k)}"${b.mine ? ' data-mine="1" title="One of your own"' : ''}>${kwHtml(b.t)}</button>${!editing ? '' : b.mine ? xBtn(`data-owndel="${esc(b.k.slice(3))}"`, 'Delete this button of yours') : xBtn(`data-defoff="${esc(b.k)}"`, 'Take this button away, for you only. Bring back default buttons lists it again.')}</span>`;
    const back = !backOpen ? '' : `<div data-defbox style="border:2px dashed #64748b;background:#f8fafc;border-radius:12px;padding:10px 12px;margin:0 0 10px"><div style="font-weight:700;margin-bottom:6px">Default buttons you took away: tap one to bring it back</div><div class="qa" style="display:flex;flex-wrap:wrap;gap:8px">${gone.map(b => `<button type="button" class="bub phr" data-defon="${esc(b.k)}" title="${esc(b.c)}">＋ ${kwHtml(b.t)}</button>`).join('')}</div>${gone.length > 1 ? `<div style="margin-top:10px"><button type="button" class="tb sec" data-defall>Bring them all back</button></div>` : ''}</div>`;
    const catName = 'font-size:12px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:#64748b;margin:0 0 6px';
    const editor = !u ? '' : `<div data-ownbox style="border:2px dashed #1d4ed8;background:#eff6ff;border-radius:12px;padding:10px 12px;margin:0 0 10px">
        <div style="font-weight:700;margin-bottom:6px">Your own bubble for "${esc(title)}"</div>
        <input type="text" data-owntext maxlength="160" autocomplete="off" placeholder="What it should say, as you would write it: Patient secured with 3 straps and both rails." value="${esc(u.text || '')}" style="width:100%;box-sizing:border-box;font:inherit;font-size:16px;padding:10px 12px;border:1px solid #cbd5e1;border-radius:10px;background:#fff">
        <div style="font-weight:700;margin:10px 0 6px">Tap the word or words to make blue</div><div data-ownwords style="display:flex;flex-wrap:wrap;gap:6px;min-height:36px">${ownWordsHtml(u)}</div>
        <div style="font-weight:700;margin:10px 0 6px">Which category?</div><div class="qa" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">${allCats.map(c => `<button type="button" class="bub ${u.cat === c && !norm(u.newCat || '') ? 'on' : ''}" data-owncat="${esc(c)}" ${small}>${esc(c)}</button>`).join('')}<input type="text" data-ownnewcat maxlength="40" autocomplete="off" placeholder="or a new category" value="${esc(u.newCat || '')}" style="width:190px;font:inherit;font-size:15px;padding:8px 10px;border:1px solid #cbd5e1;border-radius:20px;background:#fff"></div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px;align-items:center"><button type="button" class="tb pri" data-ownsave>Save my bubble</button><button type="button" class="tb sec" data-owncancel>Cancel</button><span class="muted" data-ownsay></span></div></div>`;
    return `<div data-ainote="${part}" style="${frame}">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px"><b style="font-size:16px;flex:1;min-width:160px">${esc(title)}</b>${bubs.length || part !== 'else' ? `<button type="button" class="bub" data-ownadd ${small} title="A bubble of your own for this part of the call: what it says, its category, and the word to make blue. It is kept for you on every tablet.">＋ Add Your Own</button>${every.length ? `<button type="button" class="bub ${editing ? 'on' : ''}" data-ownedit ${small} title="Show a ✕ on each button: delete one of your own, or take a default one away for yourself">${editing ? 'Done' : 'Delete Buttons'}</button>` : ''}${gone.length ? `<button type="button" class="bub ${backOpen ? 'on' : ''}" data-defback ${small} title="The default buttons you took away, to bring back">Bring back default buttons (${gone.length})</button>` : ''}` : ''}<button type="button" class="bub ${n.none ? 'on' : ''}" data-ainone ${small}>Nothing of Note</button></div>
        ${editor}${back}${cats.map(c => `<div data-aicat="${esc(c)}" style="margin:0 0 10px"><div style="${catName}">${esc(c)}</div><div class="qa" style="display:flex;flex-wrap:wrap;gap:8px">${bubs.filter(b => b.c === c).map(bub).join('')}</div></div>`).join('')}
        <textarea data-ainotetext placeholder="${esc(AI_NUDGE)}" style="width:100%;box-sizing:border-box;font:inherit;font-size:16px;padding:10px 12px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;margin-top:4px;min-height:64px;display:block">${esc(n.t || '')}</textarea>${aiMicHtml('n:' + part)}</div>`;
  }
  const ownWordsHtml = (u) => ownWords(u.text).map((w, n) => `<button type="button" data-ownword="${n}" style="border:1px solid #cbd5e1;background:#fff;border-radius:8px;padding:6px 10px;font:inherit;cursor:pointer;${(u.kw || []).includes(n) ? 'color:#1d4ed8;font-weight:800;font-size:1.12em;border-color:#1d4ed8' : ''}">${esc(w)}</button>`).join('') || '<span class="muted">Type it above first.</span>';
  // the boxes' taps and typing, wherever they are drawn (ESO's narrative window, the Quick PCR's Narrative Data). `paint(el, part)`:
  // a box changed (its colour, and whatever else the place it is in keeps); `draw()`: draw the place again
  function aiNotesWire(root, notes, paint, draw) {
    root.querySelectorAll('[data-ainote]').forEach(el => { const part = el.dataset.ainote, n = notes[part] || (notes[part] = { p: [], t: '', none: false });
      const noneBtn = el.querySelector('[data-ainone]'), unNone = () => { n.none = false; if (noneBtn) noneBtn.classList.remove('on'); };
      if (noneBtn) noneBtn.addEventListener('click', (e) => { n.none = !n.none; e.currentTarget.classList.toggle('on', n.none); paint(el, part); });
      el.querySelectorAll('[data-ainotek]').forEach(b => b.addEventListener('click', () => { const k = b.dataset.ainotek, was = (n.p || []).includes(k);
        // one answer to a question that takes one: the others of it go out
        if (b.dataset.aione) { const pre = k.split(':')[0] + ':'; n.p = (n.p || []).filter(x => !String(x).startsWith(pre)); b.parentNode.querySelectorAll('[data-ainotek]').forEach(x => x.classList.remove('on')); }
        n.p = was ? (n.p || []).filter(x => x !== k) : (n.p || []).concat(k); b.classList.toggle('on', n.p.includes(k));
        if (/^my:/.test(k)) { n.mine = n.mine || {}; if (was) delete n.mine[k]; else n.mine[k] = (aiBubs(part).find(x => x.k === k) || {}).t || ''; } // as it read when it was picked
        if (n.p.length) unNone(); paint(el, part); }));
      el.querySelector('[data-ainotetext]').addEventListener('input', (e) => { n.t = e.target.value; if (norm(n.t)) unNone(); paint(el, part); });
      // a bubble of one's own: made, put in a category, a word of it made blue; deleted
      const add = el.querySelector('[data-ownadd]'); if (add) add.addEventListener('click', () => { ownUi = ownUi && ownUi.part === part ? null : { part, text: '', cat: aiCats(part)[0] || '', newCat: '', kw: [] }; draw(); });
      const edit = el.querySelector('[data-ownedit]'); if (edit) edit.addEventListener('click', () => { ownEdit = ownEdit === part ? null : part; draw(); });
      el.querySelectorAll('[data-owndel]').forEach(b => b.addEventListener('click', async () => { const id = b.dataset.owndel; settings.myBubbles = { ...(settings.myBubbles || {}), [part]: myBubs(part).filter(x => x.id !== id) }; await ownSave(); draw(); }));
      // a default button taken away (for this person only), and brought back from the list of them
      const setOff = async (keys) => { settings.myBubblesOff = { ...(settings.myBubblesOff || {}), [part]: [...new Set(keys)] }; await ownSave(); draw(); };
      el.querySelectorAll('[data-defoff]').forEach(b => b.addEventListener('click', () => setOff(offBubs(part).concat(b.dataset.defoff))));
      el.querySelectorAll('[data-defon]').forEach(b => b.addEventListener('click', () => setOff(offBubs(part).filter(k => k !== b.dataset.defon))));
      const allBack = el.querySelector('[data-defall]'); if (allBack) allBack.addEventListener('click', () => { ownBack = null; setOff([]); });
      const backBtn = el.querySelector('[data-defback]'); if (backBtn) backBtn.addEventListener('click', () => { ownBack = ownBack === part ? null : part; draw(); });
      const box = el.querySelector('[data-ownbox]'), u = ownUi && ownUi.part === part ? ownUi : null;
      if (box && u) {
        const words = box.querySelector('[data-ownwords]'), wireWords = () => words.querySelectorAll('[data-ownword]').forEach(w => w.addEventListener('click', () => { const i = Number(w.dataset.ownword); u.kw = u.kw.includes(i) ? u.kw.filter(x => x !== i) : u.kw.concat(i); words.innerHTML = ownWordsHtml(u); wireWords(); }));
        wireWords();
        box.querySelector('[data-owntext]').addEventListener('input', (e) => { u.text = e.target.value; u.kw = u.kw.filter(i => i < ownWords(u.text).length); words.innerHTML = ownWordsHtml(u); wireWords(); });
        box.querySelectorAll('[data-owncat]').forEach(c => c.addEventListener('click', () => { u.cat = c.dataset.owncat; u.newCat = ''; box.querySelector('[data-ownnewcat]').value = ''; box.querySelectorAll('[data-owncat]').forEach(x => x.classList.toggle('on', x === c)); }));
        box.querySelector('[data-ownnewcat]').addEventListener('input', (e) => { u.newCat = e.target.value; box.querySelectorAll('[data-owncat]').forEach(x => x.classList.toggle('on', !norm(u.newCat) && x.dataset.owncat === u.cat)); });
        box.querySelector('[data-owncancel]').addEventListener('click', () => { ownUi = null; draw(); });
        box.querySelector('[data-ownsave]').addEventListener('click', async () => { const text = ownText(u), say = box.querySelector('[data-ownsay]');
          if (!text) { say.textContent = 'Type what it should say first.'; return; }
          if (myBubs(part).length >= 40) { say.textContent = 'Forty of your own in one part is the most: delete one first.'; return; }
          const cat = norm(u.newCat || '').slice(0, 40) || u.cat || 'Mine', id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
          settings.myBubbles = { ...(settings.myBubbles || {}), [part]: myBubs(part).concat([{ id, cat, text }]) }; ownUi = null; await ownSave(); draw(); });
      } });
  }
  const aiNotesList = (st) => st.parts.filter(p => aiNoteDone(st.notes[p], p)).map(p => [AI_PARTS[p][0], aiNoteSaid(p, st.notes[p])]);
  const aiNotesOpen = (st) => st.parts.filter(p => !aiNoteDone(st.notes[p], p)).length;
  let aiEsoSaveTimer = null;
  const aiEsoSave = (now) => { clearTimeout(aiEsoSaveTimer); const st = aiEso; if (!st) return; const go = () => sset({ ['ainar:' + st.recordId]: { notes: st.notes, step: st.step, ai: { ...st.ai, busy: null, error: '' }, at: Date.now() } }); if (now) go(); else aiEsoSaveTimer = setTimeout(go, 300); };
  async function aiEsoOpen() {
    const run = currentRun(); if (!run || !shadow) return;
    if (!catalog) { toPage('action', { name: 'catalog' }); alert("ESO Save: ESO's field list has not been seen yet on this device. Open the run's Incident tab once, then try again."); return; }
    if (!aiEso || aiEso.recordId !== run.recordId) {
      const k = 'ainar:' + run.recordId, dk = 'qpcr:' + run.recordId, got = await sget([k, dk]), d = got[k], q = got[dk];
      const notes = d && d.notes && typeof d.notes === 'object' ? d.notes : {};
      if (!d && q && q.ans) { // what was once typed for the AI on the Quick PCR's own page is brought along, once
        for (const [part, id] of [['toScene', 'nar:toScene'], ['nopt', 'nar:nopt'], ['scene', 'nar:scene'], ['ride', 'nar:ride'], ['drop', 'nar:drop']]) { const a = q.ans[id]; if (a && typeof a === 'object') notes[part] = { p: (a.p || []).filter(x => x !== 'none'), t: a.t || '', none: (a.p || []).includes('none') }; }
        if (typeof q.ans.note === 'string' && norm(q.ans.note)) notes.else = { p: [], t: q.ans.note, none: false };
      }
      aiEso = { recordId: run.recordId, run: run.incidentNumber || '', notes, step: d && d.step === 'check' && d.ai && d.ai.pre ? 'check' : 'notes', ai: d && d.ai && typeof d.ai === 'object' ? { ...aiNew(), ...d.ai, busy: null, error: '' } : aiNew() };
    }
    aiEso.run = run.incidentNumber || aiEso.run; aiEso.parts = aiPartsOf(run);
    await attLoad(); aiEsoDraw(true);
    // every part already has its note (filled in on the Quick PCR's Narrative Data, or here before): the notes page is not shown
    // again, the PCR is checked at once (the owner, 2026-12-10). With any part still open, the page comes up with what is there.
    { const st = aiEso; if (st && st.step === 'notes' && !st.ai.pre && !st.ai.busy && !aiNotesOpen(st) && st.parts.length) { await aiPre(aiSrcEso(st)); if (aiEso === st && st.ai.pre) { st.step = 'check'; aiEsoSave(); aiEsoDraw(); } } }
  }
  function aiEsoClose() { if (aiMic) { try { aiMic.rec.stop(); } catch (e) { /* stopped */ } aiMic = null; } if (aiEsoWin) { aiEsoWin.remove(); aiEsoWin = null; } aiEsoSave(true); layoutAiEso(); } // Cancel loses nothing: kept at once
  // a box is spoken into: each finished phrase joins it as a sentence (the notes' boxes and the cards' alike)
  let aiMic = null; // { rec, key, interim }
  const aiMicText = (key) => { const [kind, id] = [key.slice(0, 1), key.slice(2)], st = aiEso, notes = st ? st.notes : quickNar ? quickNar.notes : null; if (kind === 'n') return notes ? (notes[id] || (notes[id] = { p: [], t: '', none: false })) : null; return st ? (st.ai.ans[id] || (st.ai.ans[id] = { p: [], t: '' })) : null; };
  const aiMicDraw = () => { if (aiEso) aiEsoDraw(); else if (ed && ed.quick && quickNar) { quickNarSave(); renderEditor(); } };
  const aiMicHtml = (key) => { if (!SpeechCtor) return ''; const on = !!aiMic && aiMic.key === key;
    return `<span data-aimicbox style="display:inline-flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:8px"><button type="button" class="bub ${on ? 'on' : ''}" data-aimic="${esc(key)}" style="padding:8px 14px;min-height:40px;font-size:15px;${on ? 'background:#b91c1c;border-color:#b91c1c;color:#fff' : ''}" title="${on ? 'Stop listening' : 'Say it instead of typing it: each thing you say is added to this box'}">${on ? '■ Stop' : '🎤 Speak'}</button>${on ? `<span class="muted" data-aimicsay>${esc(aiMic.interim || 'Listening…')}</span>` : ''}</span>`; };
  function aiMicToggle(key) {
    if (aiMic) { const same = aiMic.key === key; try { aiMic.rec.stop(); } catch (e) { aiMic = null; } if (same) return; aiMic = null; }
    let rec = null; try { rec = new SpeechCtor(); } catch (e) { rec = null; }
    if (!rec) { alert('ESO Save: this browser cannot take dictation here. Use the microphone key on the keyboard instead.'); return; }
    rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = true;
    const m = aiMic = { rec, key, interim: '' };
    const commit = (said) => { const add = String(said || '').replace(/\s+/g, ' ').trim(), x = aiMicText(key); if (!add || !x) return; const cur = String(x.t || '').replace(/\s+$/, ''); x.t = (cur ? cur + ' ' : '') + add.charAt(0).toUpperCase() + add.slice(1) + (/[.!?]$/.test(add) ? '' : '.'); if ('none' in x) x.none = false; aiEsoSave(); };
    rec.onresult = (e) => { if (aiMic !== m || !aiEso) return; let interim = '', said = false;
      for (let i = e.resultIndex || 0; i < e.results.length; i++) { const r = e.results[i], t = r && r[0] ? r[0].transcript : ''; if (r.isFinal) { commit(t); said = true; } else interim += t; }
      m.interim = interim; if (said) aiMicDraw(); else { const host = aiEsoWin || tplWin, el = host && host.querySelector('[data-aimicsay]'); if (el) el.textContent = interim || 'Listening…'; } };
    rec.onerror = (e) => { const why = e && e.error;
      if (why === 'not-allowed' || why === 'service-not-allowed') alert('ESO Save: the microphone is not allowed for this page. Allow the microphone (and speech recognition) for ESO in the browser\'s settings, then tap Speak again.');
      else if (why === 'audio-capture') alert('ESO Save: no microphone was found.');
      else if (why === 'network') alert('ESO Save: dictation could not reach its service (no signal). Type it, or try again with signal.'); };
    rec.onend = () => { if (aiMic !== m) return; if (m.interim.trim()) commit(m.interim); aiMic = null; aiMicDraw(); };
    try { rec.start(); } catch (e) { aiMic = null; alert('ESO Save: dictation could not start. Use the microphone key on the keyboard instead.'); return; }
    aiMicDraw();
  }
  function aiNotesHtml(st) {
    const open = aiNotesOpen(st), ai = st.ai;
    const box = (part) => aiNoteBox(st.notes, part);
    return `<div data-ainotes><div class="muted" style="margin-bottom:10px">Before the PCR is checked: what happened in each part of this call, in your words. Tap what applies, type or say the rest, or press <b>Nothing of Note</b>. Every box has to be green. The check reads these with the run, so it does not ask what you have already said, and the narrative is written from them.</div>
      ${st.parts.map(box).join('')}
      ${ai.busy === 'check' ? '<div class="aihead" data-aibusy><b>Checking the PCR…</b><div class="muted" style="font-weight:400">The run as ESO has it, your notes, the call log and the paperwork. This can take up to a minute.</div></div>' : ''}
      ${ai.error ? `<div data-aierr style="color:#b91c1c;font-weight:700;margin:0 0 8px">${esc(ai.error)}</div>` : ''}
      ${ai.busy ? '' : `<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">${ai.pre ? '<button type="button" class="tb pri" data-aistep="check">Back to the check</button>' : `<button type="button" class="tb pri" data-ai="check" ${open ? 'disabled style="opacity:.45;cursor:default"' : ''}>Check PCR</button>`}<button type="button" class="tb sec" data-aiesoclose>Cancel</button>
        <span class="muted" data-ainotesleft>${ai.pre ? 'The PCR has been checked. What you change here is used in the narrative; it is not checked again.' : open ? `${open === 1 ? 'One box is' : `${open} boxes are`} still red.` : 'What you put here is kept if you cancel.'}</span></div>`}</div>`;
  }
  function aiEsoDraw(open) {
    if (!aiEso || !shadow || (!aiEsoWin && !open)) return;
    const st = aiEso, src = aiSrcEso(st), keep = aiEsoWin ? (aiEsoWin.querySelector('[data-aiesobody]') || {}).scrollTop : 0;
    if (st.ai.pre && st.step === 'notes' && st.ai.busy) st.step = 'check';
    if (!aiEsoWin) { aiEsoWin = document.createElement('div'); aiEsoWin.className = 'tplwin'; aiEsoWin.dataset.aiesowin = '1'; aiEsoWin.style.cssText = 'background:rgba(15,23,42,.55);align-items:center;justify-content:center'; shadow.appendChild(aiEsoWin); }
    const notes = st.step !== 'check' || !st.ai.pre;
    aiEsoWin.innerHTML = `<div style="background:#f8fafc;border-radius:14px;width:min(820px,calc(100vw - 24px));max-height:calc(100vh - 32px);display:flex;flex-direction:column;box-shadow:0 10px 40px rgba(0,0,0,.35)">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;border-bottom:1px solid #e2e8f0"><b style="font-size:18px">AI narrative${st.run ? ` · ${esc(st.run)}` : ''} <span class="muted" style="font-weight:400;font-size:14px">${notes ? '1 of 2 · your notes of the call' : '2 of 2 · the check, then the narrative'}</span></b><button type="button" class="tb sec" data-aiesoclose>${notes ? 'Cancel' : 'Close'}</button></div>
      <div data-aiesobody style="overflow:auto;padding:14px 16px">${notes ? aiNotesHtml(st) : `${aiPanelHtml(src)}<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:4px"><button type="button" class="tb sec" data-aistep="notes">My notes of the call</button><span class="muted">The narrative lands in ESO's narrative box behind this window; ESO's OK saves it.</span></div>`}</div></div>`;
    aiEsoWin.querySelectorAll('[data-aiesoclose]').forEach(b => b.addEventListener('click', aiEsoClose));
    aiEsoWin.querySelectorAll('[data-aistep]').forEach(b => b.addEventListener('click', () => { st.step = b.dataset.aistep; aiEsoSave(); aiEsoDraw(); }));
    aiEsoWin.querySelectorAll('[data-aimic]').forEach(b => b.addEventListener('click', () => aiMicToggle(b.dataset.aimic)));
    if (notes) {
      const foot = () => { const o = aiNotesOpen(st), btn = aiEsoWin.querySelector('[data-ainotes] [data-ai=check]'), left = aiEsoWin.querySelector('[data-ainotesleft]'); if (btn) { btn.disabled = o > 0; btn.style.opacity = o ? '.45' : ''; btn.style.cursor = o ? 'default' : ''; } if (left && !st.ai.pre) left.textContent = o ? `${o === 1 ? 'One box is' : `${o} boxes are`} still red.` : 'What you put here is kept if you cancel.'; };
      const paint = (el, part) => { const d = aiNoteDone(st.notes[part], part); el.style.borderColor = d ? '#16a34a' : '#dc2626'; el.style.background = d ? '#f0fdf4' : '#fef2f2'; foot(); aiEsoSave(); };
      aiNotesWire(aiEsoWin, st.notes, paint, aiEsoDraw);
      const chk = aiEsoWin.querySelector('[data-ainotes] [data-ai=check]'); if (chk) chk.addEventListener('click', async () => { if (aiNotesOpen(st) || st.ai.busy) return; await aiPre(src); if (aiEso === st && st.ai.pre) { st.step = 'check'; aiEsoSave(); aiEsoDraw(); } });
    } else aiPanelWire(aiEsoWin, src);
    const b = aiEsoWin.querySelector('[data-aiesobody]'); if (b && keep) b.scrollTop = keep;
    aiEsoSave(); layoutAiEso();
  }
  // the billers' copy: one row a run in the website's own table, the check list and nothing that names the patient
  // One row a run, under its number. When the number was corrected since an earlier row of this run was stored, that row is
  // renamed first, so the billers do not keep a row under a number the run no longer has.
  async function aiStoreChecks(ai, sent, was) {
    if (!ai || !ai.run || !Array.isArray(ai.checks)) return;
    if (was && was !== ai.run) await agencyWrite('PATCH', `esosave_run_checks?run_number=eq.${encodeURIComponent(was)}`, { run_number: ai.run }).catch(() => { /* a row under the new number is there already: it is the one written below */ });
    const row = { run_number: ai.run, call_log_entry_id: ai.entry || null, checks: ai.checks, fix_count: ai.checks.filter(c => c.status === 'fix').length, pass_count: ai.checks.filter(c => c.status === 'pass').length, checked_by: user || null, checked_at: new Date(ai.checkedAt || Date.now()).toISOString(), version: api.runtime.getManifest().version, ...(sent ? { sent_to_eso: true, sent_at: new Date().toISOString() } : {}) };
    agencyWrite('POST', 'esosave_run_checks?on_conflict=run_number', row, 'resolution=merge-duplicates,return=minimal').catch(() => { /* the table is the website's to make: until it is there the list stays on the form */ });
  }
  function quickSave() {
    clearTimeout(quickSaveTimer); quickSaveTimer = null;
    if (!ed || !ed.quick) return Promise.resolve();
    const qk = ed.quick;
    const items = ed.items.map(it => { const { _open, _cat, ...rest } = it; return rest; });
    quickAutoKick(); quickAutoSay();
    return sset({ ['qpcr:' + qk.recordId]: { v: 5, test: qk.test || null, testReport: qk.testReport || null, ans: qk.ans, set: qk.set, miss: qk.miss, roles: qk.roles || {}, fsExtra: qk.fsExtra || [], gone: qk.gone || [], multi: qk.multi || {}, known: qk.known || {}, fac: qk.fac || {}, sentAt: qk.sentAt || 0, pushed: qk.pushed || {}, defs: qk.defs || {}, refusedF: qk.refusedF || {}, refusedSay: qk.refusedSay || [], pushedAge: qk.pushedAge == null ? null : qk.pushedAge, pushedPlace: qk.pushedPlace || null, attGone: qk.attGone || [], ai: qk.ai ? { ...qk.ai, busy: null, error: '' } : null, facts: quickFacts(), fields: ed.fields, items, step: qk.step, at: Date.now() } });
  }
  // a new entry under the open tab, its window opened
  const VITAL_READ = /^(bloodPressure\.(bloodPressureSystolic|bloodPressureDiastolic|shockIndex)|pulse\.pulseRate|respiration\.respirationRate|etCO2SPO2CO\.(spO2|etCO2\w*|co|coDecimal)|glucoseAndTemp\.(glucose|temperature[FC])|revisedTraumaScore\.\w+)$/;
  function quickNewItem(root, from) {
    const qk = ed.quick, kind = catalog.items[root]; const A = AX();
    const it = from ? (() => { const { sent, src, _open, _cat, alert, ui, eso, key, was, base, ...rest } = JSON.parse(JSON.stringify(from)); return rest; })()
      : { root, kind, r: rootRef(root), t: rootType(kind), fields: {}, findings: kind === 'assessment' && A ? A.top.map(id => ({ loc: id, id: 'No_Abnormalities' })) : [] };
    // a vital copied from another keeps how it was taken and what was observed, never the numbers read off the patient: they
    // are almost always different, and an old one left in would be glanced over. A pain of 0 stays; any other is asked again.
    if (from && kind === 'vital') for (const k of Object.keys(it.fields)) if (VITAL_READ.test(k) || (k === 'painScale' && Number(it.fields[k].v) > 0)) delete it.fields[k];
    // A vital, an assessment or a treatment never starts with a time (the owner, 2026-12-10, plainly: "none of these things are
    // supposed to already have a time, that's the whole point"): it is being put in at some other moment than when it happened,
    // so when it happened is always asked, with every part of the call offered. Its part is none's until it is picked.
    delete it.when; const part = TIMED.includes(kind) ? phaseOf('atPatient') : qk.step, at0 = TIMED.includes(kind) ? null : Date.now();
    ed.items.push({ ...it, ph: part, at: at0 });
    qk.modal = { item: ed.items.length - 1 };
  }
  // the entry window closes: one left with nothing in it is not kept; one that needs its time stays open until it has it
  function quickCloseItem(force) {
    const qk = ed.quick, m = qk.modal; qk.more = null;
    const it = m && m.item != null ? ed.items[m.item] : null;
    if (it && !it.sent && quickEmpty(it)) { ed.items.splice(m.item, 1); qk.modal = null; return true; }
    if (it && !it.sent && TIMED.includes(it.kind) && !it.at && !it.when && !force) return false;
    qk.modal = null; return true;
  }
  // the run-level fields ESO's validation names (ref -> its message), and the entry fields it has named on a row
  const quickRefs = (q) => { if (q.own) return [OWN_PATIENT[q.own].r]; if (q.weight) return ['PATIENTWEIGHT']; if (q.dateField) return [q.dateField]; if (q.whenField) return [q.whenField]; if (q.clockField) return [q.clockField]; if (q.times2) return ['COMPLAINTONSETTIME', 'COMPLAINTLASTKNOWNWELL']; if (q.field) { const f = quickField(q.field), u = q.under && quickField(q.under); return (f ? [f.r] : []).concat(u ? [u.r] : []); } if (!q.set || !q.opts) return []; try { return (q.set(q.opts[0][0], ed.quick.ans) || []).map(([spec]) => quickField(spec)).filter(Boolean).map(f => f.r); } catch (e) { return []; } };
  function quickWants(skip, all) { // `all`: the run as ESO has it, with nothing taken off for what the form is about to send
    const val = ed.quick.val || {}; const have = new Set((all ? [] : Object.values(ed.fields).map(f => f.r).concat(Object.values(quickOwnFields()).filter(f => f && f.r && !f.clear).map(f => f.r))).concat(skip || []));
    const flat = [...new Set(Object.entries(val).filter(([ref, x]) => x.err && !x.row && !have.has(ref)).map(([, x]) => x.msg).filter(Boolean))];
    // what ESO flags on an entry already on the run (a time out of sequence, something an entry lacks): one line for each
    // kind, with the time of each entry it is about, so it can be found
    // a crew member's role that ESO wants is not "still wanted" when this form is about to send it (the owner's run, 2026-12-10:
    // "Role: Required (2 entries)" with both members' roles picked on the form): everyone has a role here, and at least one
    // differs from what the run holds. Once they are on the run and ESO still asks, it is said again.
    const crew = all ? [] : quickCrew(), sorted = (v) => [...(v || [])].map(String).sort().join(), rolesGo = crew.length > 0 && crew.every(c => c.roles.length) && crew.some(c => sorted(c.roles) !== sorted(c.onRun));
    const by = new Map(); for (const x of (ed.quick.valRows || [])) { if (!x.msg) continue; if (rolesGo && (x.ref === 'PERSONNELROLEIDS' || /^Roles?: /i.test(x.msg))) continue; const g = by.get(x.msg) || { n: 0, at: [] }; g.n++; if (x.when && !g.at.includes(x.when)) g.at.push(x.when); by.set(x.msg, g); }
    const rows = [...by.entries()].map(([msg, g]) => `${msg} (${g.at.length === g.n ? g.at.sort().join(', ') : g.at.length ? `${g.n} entries: ${g.at.sort().join(', ')}…` : g.n === 1 ? 'one entry' : `${g.n} entries`})`);
    return flat.concat(rows).slice(0, 30);
  }
  async function quickValidation(quiet, fresh) {
    const qk = ed && ed.quick; if (!qk) return;
    const r = await pageAsk('valIssues', { recordId: qk.recordId, fresh: !!fresh }, fresh ? 20000 : 8000);
    if (!r || !Array.isArray(r.issues) || !ed || ed.quick !== qk) return;
    const val = {}; for (const i of r.issues) { const cur = val[i.ref]; if (!cur || (i.err && !cur.err)) val[i.ref] = { err: i.err, msg: i.msg, row: i.row }; }
    qk.val = val; qk.valRows = r.issues.filter(i => i.err && i.row).map(i => ({ ref: i.ref, msg: i.msg, when: i.when || null }));
    // asked for on opening the form: drawn at once. Heard of later (ESO validated again after a send or a save): taken in,
    // and drawn only on the review, where the list is, and never under a finger that is typing
    if (!tplWin) return;
    if (!quiet) { renderEditor(); return; }
    const act = shadow && shadow.activeElement, typing = !!act && /^(INPUT|TEXTAREA|SELECT)$/.test(act.tagName);
    if ((qk.view || 'form') === 'form' && !qk.modal && !qk.more && !typing && tplView === 'edit') renderEditor(); // the review is on the one page now
  }
  // done is green, wanted by ESO and not done is red, the rest not done yet is yellow: at a glance, on the page and in an entry's
  // window. A box that is typed in is judged by what is in it now, so it turns as the medic types and turns back when it is erased.
  function quickPaint(W) {
    const set = (el, done) => { if (el.classList.contains('need')) el.dataset.need = '1'; const need = el.dataset.need === '1'; el.classList.toggle('done', done); el.classList.toggle('need', !done && need); el.classList.toggle('todo', !done && !need); };
    const typedIn = (el) => Array.from(el.querySelectorAll('textarea, input[type=text][data-in], input[data-qline]')).filter(i => !i.closest('.dt24'));
    W.querySelectorAll('.body .qq[data-q]').forEach(el => {
      const x = quickAll().find(y => y.q.id === el.dataset.q); if (!x) return;
      const typed = typedIn(el);
      const some = typed.some(i => i.value.trim() !== ''), u = x.q.under && quickField(x.q.under);
      if (x.q.uto && utoOf(x.q)) { set(el, true); return; }
      // a list of sentences is done by a pick or by what is typed; a number with its unit only when it has both
      set(el, x.q.pl ? some || !!quickAnswered(x.q) : x.q.under ? some && (!u || !!ed.fields[u.a]) : typed.length ? some : !!quickAnswered(x.q));
    });
    { const nav = W.querySelector('[data-rednav]'); if (nav) { const form = (ed.quick.view || 'form') === 'form' && !ed.quick.attView && !ed.quick.pick && !ed.quick.testPick;
        const n = form ? W.querySelectorAll('.body .qq.need').length : (ed.quick.redCount || 0); if (form) ed.quick.redCount = n;
        const tot = n + (quickFeedNeed().length ? 1 : 0); nav.classList.toggle('none', !tot); nav.querySelector('[data-redcount]').textContent = tot ? `Red ${tot}` : 'Red 0'; } }
    W.querySelectorAll('.qcard .tf[data-key], .qinline .tf[data-key]').forEach(row => {
      const d = fieldDef(row.dataset.key); if (!d) return;
      if (d.f.t === 'pertinentNegative' && !d.get()) return; // an Unable to obtain not used is not something left undone
      const it = row.dataset.key.includes('|') ? ed.items[Number(row.dataset.key.split('|')[0])] : null;
      // a measurement marked unable to obtain is done too
      const covered = !!it && it.kind === 'vital' && memberFields(it.root).some(p => isPN(p) && it.fields[p.rel] && pnSpec(p) && pnSpec(p)[2].test(d.f.rel || ''));
      const typed = typedIn(row);
      set(row, covered || !!row.querySelector('[data-contwrap]') || (typed.length ? typed.some(i => i.value.trim() !== '') : !!d.get()));
    });
  }
  // to ESO's CAD Import: the form is put away (kept as it is) and the medic is taken to the button; pressing it is theirs
  const cadButton = () => Array.from(document.querySelectorAll('button, a')).find(b => !ours(b) && /^CAD\s*Import$/i.test(norm(b.textContent)) && b.getClientRects().length) || null;
  async function quickToCad() {
    quickCloseItem(true); await quickSave(); await quickAutoFlush(); if (quickNar) { if (aiMic && !aiEso) { try { aiMic.rec.stop(); } catch (e) { /* stopped */ } aiMic = null; } await quickNarSave(true); } ownUi = null; ownEdit = null; closeTemplates(); usePush();
    if (!cadButton()) { const tab = tabElement('INCIDENT'); if (tab) tab.click(); }
    const t0 = Date.now();
    const tick = setInterval(() => {
      const b = cadButton();
      if (b) { clearInterval(tick); try { b.scrollIntoView({ block: 'center' }); } catch (e) { /* older browsers */ } const was = b.style.boxShadow; b.style.boxShadow = '0 0 0 4px #fb923c'; setTimeout(() => { b.style.boxShadow = was; }, 2500); setTimeout(layoutQuick, 300); }
      else if (Date.now() - t0 > 8000) clearInterval(tick);
    }, 300);
  }
  function wireQuick(W) {
    // the draft is kept as it is entered: after every change, tap or redraw
    if (!W._draft) { W._draft = true; for (const ev of ['change', 'click', 'input']) W.addEventListener(ev, () => { if (!ed || !ed.quick) return; clearTimeout(quickSaveTimer); quickSaveTimer = setTimeout(quickSave, 400); }, true); }
    quickSave();
    const qk = ed.quick;
    // to a part of the call: the page is scrolled to its heading (from the feed or the attachments, back to the form first)
    const toSec = (i) => { const b = tplWin.querySelector('.body'), sec = b && b.querySelector(`[data-sec="${i}"]`); if (b) b.scrollTop = sec ? Math.max(0, b.scrollTop + sec.getBoundingClientRect().top - b.getBoundingClientRect().top - 6) : 0; };
    const goto = (i) => { micStop(); attMoreDone(); qk.step = i; if (qk.view !== 'notes') qk.view = 'form'; qk.pick = false; qk.testPick = false; qk.attView = false; qk.shot = null; qk.cam = null; qk.attAsk = null; qk.modal = null; qk.more = null; renderEditor(); toSec(i); };
    // the buttons at the top follow the page as it is scrolled
    { const b = W.querySelector('.body'); if (b && b.querySelector('[data-sec]')) b.addEventListener('scroll', () => { if (!ed || ed.quick !== qk) return; const top = b.getBoundingClientRect().top; let cur = null;
        b.querySelectorAll('[data-sec]').forEach(sec => { if (sec.getBoundingClientRect().top - top <= 70) cur = Number(sec.dataset.sec); });
        if (cur !== null && cur !== qk.step) { qk.step = cur; W.querySelectorAll('.pages [data-step]').forEach(x => x.classList.toggle('on', Number(x.dataset.step) === cur)); const nw = W.querySelector('[data-qnow]'); if (nw) nw.innerHTML = quickNow(cur); } }, { passive: true }); }
    if (qk.view === 'notes' && quickNar && W.querySelector('[data-ainote]')) aiNotesWire(W, quickNar.notes, (el, part) => { const d = aiNoteDone(quickNar.notes[part], part); el.style.borderColor = d ? '#16a34a' : '#dc2626'; el.style.background = d ? '#f0fdf4' : '#fef2f2';
      const left = W.querySelector('[data-narleft]'), o = quickNarOpen(); if (left) left.textContent = o ? `${o === 1 ? 'One part is' : `${o} parts are`} still red.` : 'Every part is done: the AI narrative will not ask for these again.'; quickNarSave(); }, () => { quickNarSave(); renderEditor(); });
    if (qk.view === 'notes') W.querySelectorAll('.body [data-aimic]').forEach(b => b.addEventListener('click', () => aiMicToggle(b.dataset.aimic))); // the Speak button of a notes box (ESO's own window wires its own)
    // Red: to the next or the previous thing that is still red (the entries' feed, when it is what is wanted)
    W.querySelectorAll('[data-qred]').forEach(bn => bn.addEventListener('click', () => {
      const dir = bn.dataset.qred === 'prev' ? -1 : 1;
      if ((qk.view || 'form') !== 'form' || qk.attView || qk.pick || qk.testPick) { qk.view = 'form'; qk.pick = false; qk.testPick = false; qk.attView = false; qk.shot = null; qk.cam = null; renderEditor(); }
      const b = tplWin.querySelector('.body'), reds = Array.from(b.querySelectorAll('.qq.need'));
      if (!reds.length) { if (quickFeedNeed().length) { qk.view = 'feed'; renderEditor(); } return; }
      const top = b.getBoundingClientRect().top, pos = reds.map(x => x.getBoundingClientRect().top - top);
      let k = dir > 0 ? pos.findIndex(y => y > 90) : (() => { let z = -1; pos.forEach((y, n) => { if (y < 20) z = n; }); return z; })();
      if (k < 0) k = dir > 0 ? 0 : reds.length - 1;
      b.scrollTop = Math.max(0, b.scrollTop + pos[k] - 60); reds[k].classList.remove('flash'); void reds[k].offsetWidth; reds[k].classList.add('flash');
    }));
    W.querySelectorAll('[data-step]').forEach(b => b.addEventListener('click', () => goto(Number(b.dataset.step))));
    W.querySelectorAll('[data-qnav]').forEach(b => b.addEventListener('click', () => { if (b.dataset.qnav !== '') goto(Number(b.dataset.qnav)); }));
    const qOf = (el) => { const id = el.closest('[data-q]').dataset.q; return quickAll().find(x => x.q.id === id).q; };
    // a bubble: one answer (the same bubble again takes it back), or all that apply
    W.querySelectorAll('[data-qv]').forEach(b => b.addEventListener('click', () => {
      const q = qOf(b), val = b.dataset.qv, cur = qk.ans[q.id];
      if (q.many) { const arr = Array.isArray(cur) ? cur : []; quickAnswer(q, q.pick ? q.pick(arr, val) : arr.includes(val) ? arr.filter(x => x !== val) : arr.concat([val])); if (q.id === 'alerts') quickAlertsChanged(q); }
      else quickAnswer(q, cur === val ? null : val);
      quickAutos();
      if (!quickShown(QPCR[qk.step])) qk.step = 0;
      renderEditor();
    }));
    W.querySelectorAll('[data-qtext]').forEach(t => t.addEventListener('change', () => { quickAnswer(qOf(t), t.value.trim()); }));
    // the patient: a name typed, the date of birth tapped in part by part, the weight's unit, the height
    W.querySelectorAll('[data-qline]').forEach(t => t.addEventListener('change', () => { quickAnswer(qOf(t), t.value.trim()); }));
    W.querySelectorAll('[data-facpick]').forEach(b => b.addEventListener('click', () => { const qid = b.closest('[data-q]').dataset.q, x = quickAll().find(y => y.q.id === qid); if (!x || !x.q.fac) return; const id = b.dataset.facpick;
      if (String(qk.ans[qid]) === id) quickAnswer(x.q, undefined); // tapped again: un-picked (and cleared on the run with the send, when it is there)
      else { quickAnswer(x.q, /^\d+$/.test(id) ? Number(id) : id); quickPicked(facDef(x.q.fac[0], x.q.fac[1]), id, facAddr(x.q.fac[0], x.q.fac[1])); }
      renderEditor(); }));
    W.querySelectorAll('[data-facmore]').forEach(b => b.addEventListener('click', () => { const qid = b.closest('[data-q]').dataset.q; qk.facMore = qk.facMore || {}; qk.facMore[qid] = !qk.facMore[qid]; renderEditor(); }));
    W.querySelectorAll('[data-scenecopy]').forEach(b => b.addEventListener('click', () => quickSceneCopy()));
    W.querySelectorAll('[data-scenepick]').forEach(b => b.addEventListener('click', () => quickSceneCopy(Number(b.dataset.scenepick))));
    if (qk.attView) quickAttWire(W);
    W.querySelectorAll('[data-qflag]').forEach(b => b.addEventListener('click', () => { const q = qOf(b); quickAnswer(q, qk.ans[q.id] ? null : true); renderEditor(); }));
    W.querySelectorAll('[data-dayrel]').forEach(b => b.addEventListener('click', () => { const q = qOf(b), x = callDay(); x.setDate(x.getDate() - Number(b.dataset.dayrel)); const v = { m: String(x.getMonth() + 1), d: String(x.getDate()), y: String(x.getFullYear()) }, cur = qk.ans[q.id] || {}; qk.dayOpen = null; quickAnswer(q, String(cur.m) === v.m && String(cur.d) === v.d && String(cur.y) === v.y ? null : v); renderEditor(); }));
    W.querySelectorAll('[data-dayother]').forEach(b => b.addEventListener('click', () => { const q = qOf(b); if (qk.dayOpen === q.id) qk.dayOpen = null; else { qk.dayOpen = q.id; quickAnswer(q, null); } renderEditor(); }));
    // a clock time punched in (an arrest's): the day, today unless the day before is tapped; four digits that can be a time
    const clockPut = (el, fn) => { const q = qOf(el), v = { ...(qk.ans[q.id] || {}) }; fn(v); quickAnswer(q, v.t || v.d ? v : null); renderEditor(); };
    W.querySelectorAll('[data-clockday]').forEach(b => b.addEventListener('click', () => clockPut(b, v => { const n = Number(b.dataset.clockday); if (n) v.d = 1; else delete v.d; })));
    W.querySelectorAll('[data-clockk]').forEach(b => b.addEventListener('click', () => clockPut(b, v => {
      const k = b.dataset.clockk, cur = v.t || '', next = k === 'clear' ? '' : k === 'back' ? cur.slice(0, -1) : cur.length >= 4 ? cur : cur + k;
      if (/^\d+$/.test(next) && (Number(next[0]) > 2 || (next.length >= 2 && Number(next.slice(0, 2)) > 23) || (next.length >= 3 && Number(next[2]) > 5))) return;
      v.t = next;
    })));
    // the onset and the last known well: which of the two the pad is for, Same as onset, the day, the digits
    const t2Put = (el, fn) => { const q = qOf(el), v = JSON.parse(JSON.stringify(qk.ans[q.id] || {})); fn(v); for (const k of ['o', 'l']) if (v[k] && !v[k].t) delete v[k]; quickAnswer(q, Object.keys(v).length ? v : null); renderEditor(); };
    W.querySelectorAll('[data-t2pick]').forEach(b => b.addEventListener('click', () => t2Put(b, v => { v.on = b.dataset.t2pick; if (v.on === 'l') v.same = false; })));
    W.querySelectorAll('[data-t2same]').forEach(b => b.addEventListener('click', () => t2Put(b, v => { if (v.same === false) { delete v.same; delete v.l; v.on = 'o'; } else { v.same = false; v.on = 'l'; } })));
    const t2Cur = (v) => { const k = v.on === 'l' && v.same === false ? 'l' : 'o'; return (v[k] = v[k] || {}); };
    W.querySelectorAll('[data-t2day]').forEach(b => b.addEventListener('click', () => t2Put(b, v => { const x = t2Cur(v), n = Number(b.dataset.t2day); if (n) x.d = 1; else delete x.d; })));
    W.querySelectorAll('[data-t2k]').forEach(b => b.addEventListener('click', () => t2Put(b, v => { const x = t2Cur(v), k = b.dataset.t2k, cur = x.t || '', next = k === 'clear' ? '' : k === 'back' ? cur.slice(0, -1) : cur.length >= 4 ? cur : cur + k;
      if (/^\d+$/.test(next) && (Number(next[0]) > 2 || (next.length >= 2 && Number(next.slice(0, 2)) > 23) || (next.length >= 3 && Number(next[2]) > 5))) return;
      x.t = next; if (!next) delete x.d; })));
    W.querySelectorAll('[data-utoq-open]').forEach(b => b.addEventListener('click', () => { const q = qOf(b); qk.utoOpen = qk.utoOpen === q.id ? null : q.id; renderEditor(); }));
    W.querySelectorAll('[data-utoq-pick]').forEach(b => b.addEventListener('click', () => { const q = qOf(b), d = utoDef(q), e = d && listOf(d.l).find(x => String(x.id) === b.dataset.utoqPick); if (e) utoPick(q, e.id); qk.utoOpen = null; renderEditor(); }));
    W.querySelectorAll('[data-utoq-clear]').forEach(b => b.addEventListener('click', () => { utoPick(qOf(b), null); renderEditor(); }));
    // the zip on the pad: five digits; the place follows the zip, so a changed zip drops it
    W.querySelectorAll('[data-zipk]').forEach(b => b.addEventListener('click', () => {
      const k = b.dataset.zipk, cur = qk.ans.zip || '', next = k === 'clear' ? '' : k === 'back' ? cur.slice(0, -1) : cur.length >= 5 ? cur : cur + k;
      if (next === cur) return;
      delete qk.ans.place; delete qk.ans.placeHint; qk.placeFail = null;
      quickAnswer(qOf(b), next || null);
      if (next.length === 5) { const list = (qk.places || {})[next]; if (Array.isArray(list) && list.length === 1) qk.ans.place = list[0]; }
      renderEditor();
    }));
    W.querySelectorAll('[data-place]').forEach(b => b.addEventListener('click', () => {
      const z = qk.ans.zip, list = (qk.places || {})[z]; const p = Array.isArray(list) ? list.find(x => placeKey(x) === b.dataset.place) : null; if (!p) return;
      if (qk.ans.place && placeKey(qk.ans.place) === placeKey(p)) delete qk.ans.place;
      else { qk.ans.place = p; const k = '*|ZIP:' + z, t = quickUse.delta[k] = quickUse.delta[k] || {}; t[placeKey(p)] = (t[placeKey(p)] || 0) + 1; useStore(); clearTimeout(useTimer); useTimer = setTimeout(usePush, 4000); }
      renderEditor();
    }));
    W.querySelectorAll('[data-testsc]').forEach(b => b.addEventListener('click', async () => { await quickTestFill(b.dataset.testsc); if (ed && ed.quick) { await quickSave(); renderEditor(); } }));
    W.querySelectorAll('[data-testbase]').forEach(b => b.addEventListener('click', async () => {
      if (!isAdmin()) return;
      if (b.dataset.testbase === 'set') { testBase = { recordId: qk.recordId, incident: qk.incident || '', at: Date.now() }; await sset({ qpcrTestBase: testBase }); renderEditor(); return; }
      if (!testBase || testBase.recordId === qk.recordId) return;
      toPage('action', { name: 'pushBaseline', recordId: testBase.recordId });
      qk.testPick = false; renderEditor();
      notice('Baseline pulled in', `What was put into ${testBase.incident || 'the baseline run'} by hand is being written to this run. Switch tabs in ESO to see it.`, 6000);
    }));
    W.querySelectorAll('[data-testsave]').forEach(b => b.addEventListener('click', () => {
      const r = qk.testReport; if (!r) return;
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify({ kind: 'esosave-test-call', ...r, answers: qk.ans }, null, 1)], { type: 'application/json' }));
      a.download = `esosave-test-${r.k}-${new Date(r.at).toISOString().slice(0, 19).replace(/[-:T]/g, '')}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }));
    const dobPut = (el, fn) => { const q = qOf(el); const d = { ...(qk.ans[q.id] || {}) }; fn(d); quickAnswer(q, d.m || d.d || d.y ? d : null); renderEditor(); };
    W.querySelectorAll('[data-dobm]').forEach(b => b.addEventListener('click', () => dobPut(b, d => { d.m = String(d.m) === b.dataset.dobm ? '' : b.dataset.dobm; })));
    W.querySelectorAll('[data-doby2]').forEach(b => b.addEventListener('click', () => dobPut(b, d => { d.y = b.dataset.doby2; })));
    W.querySelectorAll('[data-dobk]').forEach(b => b.addEventListener('click', () => dobPut(b, d => {
      const part = b.closest('[data-dobpad]').dataset.dobpad, k = b.dataset.dobk, cur = String(d[part] || ''), len = part === 'd' ? 2 : 4;
      const next = k === 'clear' ? '' : k === 'back' ? cur.slice(0, -1) : cur.length >= len ? cur : cur + k;
      if (part === 'd' && next !== '' && (Number(next) > 31 || next === '00')) return; // not a day
      d[part] = next;
    })));
    W.querySelectorAll('[data-qnum]').forEach(t => t.addEventListener('change', () => { quickAnswer(qOf(t), t.value.trim() === '' ? null : t.value.trim()); }));
    W.querySelectorAll('[data-wunit]').forEach(b => b.addEventListener('click', () => { if (b.dataset.wunit === 'kg') qk.ans.weightUnit = 'kg'; else delete qk.ans.weightUnit; const q = qOf(b), max = b.dataset.wunit === 'kg' ? 453 : 999; quickAnswer(q, Number(qk.ans[q.id]) > max ? null : qk.ans[q.id]); renderEditor(); }));
    const hPut = (el, k, v) => { const q = qOf(el); const h = { ...(qk.ans[q.id] || {}) }; h[k] = String(h[k]) === String(v) ? undefined : v; quickAnswer(q, h.ft || (h.in !== undefined && h.in !== null) ? h : null); renderEditor(); };
    W.querySelectorAll('[data-hft]').forEach(b => b.addEventListener('click', () => hPut(b, 'ft', b.dataset.hft)));
    W.querySelectorAll('[data-hin]').forEach(b => b.addEventListener('click', () => hPut(b, 'in', b.dataset.hin)));
    W.querySelectorAll('[data-qminsv]').forEach(b => b.addEventListener('click', () => { const q = qOf(b); quickMinsSet(q, String(qk.ans[q.id]) === b.dataset.qminsv ? null : b.dataset.qminsv); renderEditor(); }));
    W.querySelectorAll('[data-qmins]').forEach(t => t.addEventListener('change', () => { const n = t.value.replace(/\D/g, ''); quickMinsSet(qOf(t), n === '' ? null : String(Number(n))); renderEditor(); }));
    W.querySelectorAll('[data-qminstime]').forEach(t => t.addEventListener('change', () => { const q = qOf(t); if (!t.value.trim()) quickMinsSet(q, null); else { const hm = hm24(t.value); if (hm) quickMinsTyped(q, hm); } renderEditor(); }));
    W.querySelectorAll('[data-qmore-q]').forEach(b => b.addEventListener('click', () => { qk.ans[b.dataset.qmoreQ] = 'yes'; renderEditor(); }));
    // a role is tapped on and tapped off again, whether it was picked here or was on the run already (it is taken off the run on Send)
    W.querySelectorAll('.crewrow [data-role]').forEach(b => b.addEventListener('click', () => {
      const id = b.closest('.crewrow').dataset.crew, role = b.dataset.role; qk.roles = qk.roles || {};
      const member = quickCrew().find(c => String(c.itemId) === id); if (!member) return;
      qk.roles[id] = member.roles.includes(role) ? member.roles.filter(x => x !== role) : member.roles.concat([role]);
      renderEditor();
    }));
    // entries: a button adds one (offering a copy of one already entered), a chip opens one, ✕ closes
    W.querySelectorAll('[data-qadd]').forEach(b => b.addEventListener('click', () => {
      const root = b.dataset.qadd, kind = catalog.items[root];
      if (COPYABLE.includes(kind) && ed.items.some(it => it.root === root && !quickEmpty(it))) qk.modal = { choose: root }; else quickNewItem(root);
      renderEditor();
    }));
    W.querySelectorAll('[data-listid]').forEach(b => b.addEventListener('click', () => { const root = b.closest('[data-listpick]').dataset.listpick; const kf = memberFields(root).find(x => x.rel === ITEM_KEY[catalog.items[root]]); const e = listOf(kf.l).find(x => String(x.id) === b.dataset.listid); quickListToggle(root, e ? e.id : b.dataset.listid); renderEditor(); }));
    // More: every choice of a long list, to search and tap
    W.querySelectorAll('[data-more]').forEach(b => b.addEventListener('click', () => { qk.more = { key: b.closest('.tf').dataset.key }; renderEditor(); }));
    W.querySelectorAll('[data-morelist]').forEach(b => { if (b.dataset.morelist) b.addEventListener('click', () => { qk.more = { root: b.dataset.morelist }; renderEditor(); }); });
    const moreEl = W.querySelector('[data-qmore]');
    if (moreEl) {
      const t = quickMoreTarget(), list = moreEl.querySelector('.morelist'), box = moreEl.querySelector('[data-moreq]');
      const done = () => { qk.more = null; renderEditor(); };
      box.addEventListener('input', () => { list.innerHTML = quickMoreList(t, box.value.trim().toLowerCase()); });
      list.addEventListener('click', (e) => {
        const b = e.target.closest('[data-moreid]'); if (!b) return;
        const en = t.entries.find(x => String(x.id) === b.dataset.moreid); t.toggle(en ? en.id : b.dataset.moreid);
        if (t.multi) b.classList.toggle('on', t.has(en ? en.id : b.dataset.moreid)); else done();
      });
      moreEl.querySelector('[data-moredone]').addEventListener('click', done);
      moreEl.addEventListener('click', (e) => { if (e.target === moreEl) done(); });
    }
    // the number pad above a number box
    W.querySelectorAll('[data-np]').forEach(b => b.addEventListener('click', () => {
      const inp = b.closest('.tf, .qq').querySelector('[data-in]'); if (!inp) return; const k = b.dataset.np;
      const next = k === 'clear' ? '' : k === 'back' ? inp.value.slice(0, -1) : (k === '.' && inp.value.includes('.') ? inp.value : inp.value + k);
      if (!limitOk(next, inp.dataset.max, inp.dataset.re)) return; // more than ESO takes: not entered
      inp.value = next; inp.dataset.last = next;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    }));
    W.querySelectorAll('[data-in][data-max]').forEach(inp => {
      inp.dataset.last = inp.value;
      inp.addEventListener('input', () => { if (limitOk(inp.value, inp.dataset.max, inp.dataset.re)) inp.dataset.last = inp.value; else inp.value = inp.dataset.last || ''; });
      const low = () => { const under = inp.value !== '' && inp.dataset.min !== '' && Number(inp.value) < Number(inp.dataset.min); inp.classList.toggle('need', under); inp.title = under ? `ESO takes ${inp.dataset.min} or more here` : ''; };
      inp.addEventListener('change', low); low();
    });
    const itemOf = (el) => ed.items[Number(el.closest('.item').dataset.item)];
    W.querySelectorAll('[data-utobtn]').forEach(b => b.addEventListener('click', () => { const it = itemOf(b), rel = b.dataset.utobtn; if (!it) return; const m = qk.modal; m.utoOpen = m.utoOpen || {}; if (it.fields[rel]) { delete it.fields[rel]; m.utoOpen[rel] = false; } else m.utoOpen[rel] = !m.utoOpen[rel]; renderEditor(); }));
    W.querySelectorAll('[data-gcs15]').forEach(b => b.addEventListener('click', () => { const it = itemOf(b); if (it) quickGcs15(it); renderEditor(); }));
    W.querySelectorAll('[data-ordinary]').forEach(b => b.addEventListener('click', () => { const it = itemOf(b); if (it) quickOrdinary(it); renderEditor(); }));
    W.querySelectorAll('[data-treatcat]').forEach(b => b.addEventListener('click', () => { qk.more = { key: `${b.closest('.item').dataset.item}|${ITEM_KEY.treatment}`, cat: b.dataset.treatcat }; renderEditor(); }));
    W.querySelectorAll('[data-treatid]').forEach(b => b.addEventListener('click', () => { const it = itemOf(b); if (it) quickTreatPick(it, b.dataset.treatid); renderEditor(); }));
    W.querySelectorAll('[data-tgroup]').forEach(b => b.addEventListener('click', () => { qk.modal.tgroup = qk.modal.tgroup === b.dataset.tgroup ? null : b.dataset.tgroup; renderEditor(); }));
    // a vital: a value entered or cleared can bring in, or take away, what depends on it
    const openIt = qk.modal && qk.modal.item != null ? ed.items[qk.modal.item] : null;
    // what ESO asks of every vital is outlined until it is there
    if (openIt && openIt.kind === 'vital') for (const rel of vitalNeeds(openIt)) { const row = W.querySelector(`.qcard .tf[data-key="${qk.modal.item}|${rel}"]`); if (row) { row.classList.add('need'); row.title = 'ESO expects this in every vital'; } }
    if (openIt && openIt.kind === 'vital') { const was = vitalVis(openIt); W.querySelectorAll('.qcard [data-in]').forEach(inp => inp.addEventListener('change', () => setTimeout(() => { if (ed && ed.quick && ed.items.includes(openIt) && vitalVis(openIt) !== was) renderEditor(); }, 0))); }
    W.querySelectorAll('[data-utoopen]').forEach(b => b.addEventListener('click', () => { qk.modal.uto = !qk.modal.uto; renderEditor(); }));
    W.querySelectorAll('[data-utoall]').forEach(b => b.addEventListener('click', () => { const it = ed.items[Number(b.closest('.item').dataset.item)]; if (it) quickUtoAll(it, b.dataset.utoall); renderEditor(); }));
    // what ESO's validation wants and the form has not answered is outlined in red, as ESO outlines it
    const val = qk.val || {};
    W.querySelectorAll('.body .qq[data-q]').forEach(el => { const q = qOf(el); if (quickAnswered(q)) return; const hit = quickRefs(q).map(r => val[r]).find(x => x && x.err && !x.row); if (hit) { el.classList.add('need'); el.title = hit.msg; } });
    W.querySelectorAll('.qcard .tf[data-key]').forEach(row => { const d = fieldDef(row.dataset.key); if (!d || d.get()) return; const x = val[d.f.r]; if (x && x.err) { row.classList.add('need'); row.title = x.msg; } });
    // the way to ESO's CAD Import, wherever the times block was last drawn
    if (!W._cad) { W._cad = true; W.addEventListener('click', (e) => { const b = e.target && e.target.closest ? e.target.closest('[data-cadhint]') : null; if (b && ed && ed.quick) quickToCad(); }); }
    quickPaint(W);
    // what is typed counts as it is typed, and stops counting when it is erased
    if (!W._paint) { W._paint = true; for (const ev of ['input', 'change']) W.addEventListener(ev, () => setTimeout(() => { if (ed && ed.quick && tplWin === W) quickPaint(W); }, 0), true); }
    // what a vital lacks, put in on its card in the feed: a number by the pad, a pick by its choices
    W.querySelectorAll('[data-feedmiss]').forEach(b => b.addEventListener('click', () => { const i = Number(b.dataset.fi), same = qk.feedPad && qk.feedPad.i === i && qk.feedPad.rel === b.dataset.feedmiss; qk.feedPad = same ? null : { i, rel: b.dataset.feedmiss, v: '' }; renderEditor(); }));
    W.querySelectorAll('[data-feedkey]').forEach(b => b.addEventListener('click', () => { const p = qk.feedPad, it = p && ed.items[p.i]; if (!it) return; const k = b.dataset.feedkey;
      const m = memberFields(it.root).find(x => x.rel === p.rel); if (!m) return;
      // the number stays on the pad, and its box stays red, until Done: Done puts it on the vital and takes the keys away
      if (k === 'done') { if (!m.l && p.v) it.fields[m.rel] = { r: m.r, t: m.t, v: String(p.v) }; qk.feedPad = null; renderEditor(); return; }
      const lim = quickLimit(m), was = String(p.v || ''), next = k === 'clear' ? '' : k === 'back' ? was.slice(0, -1) : was + k;
      if (next !== '' && (next.length > 3 || !limitOk(next, lim.max, lim.re))) return; // no further than ESO takes
      p.v = next; renderEditor(); }));
    W.querySelectorAll('[data-feedopt]').forEach(b => b.addEventListener('click', () => { const p = qk.feedPad, it = p && ed.items[p.i]; if (!it) return; const m = memberFields(it.root).find(x => x.rel === p.rel), e = m && m.l ? listOf(m.l).find(x => String(x.id) === b.dataset.feedopt) : null; if (!e) return;
      it.fields[m.rel] = { r: m.r, t: m.t, v: e.id, l: m.l }; const left = vitalNeeds(it); qk.feedPad = left.length ? { i: p.i, rel: left[0] } : null; renderEditor(); })); // on to the next thing it lacks
    W.querySelectorAll('canvas[data-helpimg]').forEach(cv => helpDraw(cv)); /* the picture of where Copy and Use are: drawn on a canvas, the way that shows in Safari too */
    W.querySelectorAll('[data-usevital]').forEach(b => b.addEventListener('click', () => { const T = ed.items[Number(b.dataset.useto)], S = ed.items[Number(b.dataset.usevital)]; for (const k of quickVitalGives(T, S)) T.fields[k] = JSON.parse(JSON.stringify(S.fields[k])); renderEditor(); }));
    W.querySelectorAll('[data-copyitem]').forEach(b => b.addEventListener('click', () => { const src = ed.items[Number(b.dataset.copyitem)]; if (src) quickNewItem(src.root, src); renderEditor(); }));
    W.querySelectorAll('[data-newitem]').forEach(b => b.addEventListener('click', () => { quickNewItem(qk.modal.choose); renderEditor(); }));
    W.querySelectorAll('[data-openitem]').forEach(b => b.addEventListener('click', () => { qk.modal = { item: Number(b.dataset.openitem) }; renderEditor(); }));
    W.querySelectorAll('[data-delitem]').forEach(b => b.addEventListener('click', () => { qk.ask = { del: Number(b.dataset.delitem) }; renderEditor(); }));
    W.querySelectorAll('[data-askno]').forEach(b => b.addEventListener('click', () => { qk.ask = null; renderEditor(); }));
    W.querySelectorAll('[data-askyes]').forEach(b => b.addEventListener('click', () => { if (qk.ask && qk.ask.del != null) quickDeleteItem(qk.ask.del); renderEditor(); }));
    quickHeldPaint();
    const veilEl = W.querySelector('[data-qmodal]');
    if (veilEl) veilEl.addEventListener('click', (e) => { if (e.target === veilEl) { quickCloseItem(); renderEditor(); } });
    W.querySelectorAll('[data-itemtime]').forEach(t => t.addEventListener('change', () => {
      const it = ed.items[Number(t.closest('.item').dataset.item)]; if (!it) return;
      const hm = hm24(t.value); if (t.value.trim() && !hm) { t.value = hhmm(it.at); return; } // not a time: what was there stays
      it.at = hm ? stampFor(hm, it.ph) : null; { const r = whenRowOf(whenRows(), it.at); if (r && r.L !== null) it.ph = r.pi; } renderEditor(); // an entry belongs to the part of the call its time is in
    }));
    // a treatment's taps: not performed, prior to arrival (its day and its time), a continuous stop time, today, a site by its side
    const uiOf = (it) => (it.ui = it.ui || {});
    W.querySelectorAll('[data-tflag]').forEach(b => b.addEventListener('click', () => {
      const it = ed.items[Number(b.dataset.ti)], rel = b.dataset.tflag; if (!it) return;
      const m = memberFields(it.root).find(x => x.rel === rel); if (!m) return;
      const on = !(it.fields[rel] && (it.fields[rel].v === true || it.fields[rel].v === 'true'));
      if (on) it.fields[rel] = { r: m.r, t: m.t, v: true }; else delete it.fields[rel];
      if (rel === 'pertinentNegative') { if (on) { for (const k of Object.keys(it.fields)) if (![ITEM_KEY.treatment, 'pertinentNegative', 'provider', 'comments'].includes(k)) delete it.fields[k]; delete it.ui; } else delete it.fields.pertinentNegativeReasons; }
      if (rel === 'priorToArrival') { const ui = uiOf(it); delete ui.ptaD; delete ui.ptaT; it.at = null; }
      renderEditor();
    }));
    W.querySelectorAll('[data-pta]').forEach(box => {
      const it = ed.items[Number(box.dataset.pta)]; if (!it) return;
      box.querySelectorAll('[data-ptaday]').forEach(b => b.addEventListener('click', () => { const ui = uiOf(it), n = Number(b.dataset.ptaday); if (ui.ptaD === n) delete ui.ptaD; else ui.ptaD = n; quickPtaSet(it); renderEditor(); }));
      box.querySelectorAll('[data-ptak]').forEach(b => b.addEventListener('click', () => {
        const ui = uiOf(it), k = b.dataset.ptak, cur = ui.ptaT || '';
        const next = k === 'clear' ? '' : k === 'back' ? cur.slice(0, -1) : cur.length >= 4 ? cur : cur + k;
        // only what can still be a time: hours to 23, minutes to 59
        if (/^\d+$/.test(next) && (Number(next[0]) > 2 || (next.length >= 2 && Number(next.slice(0, 2)) > 23) || (next.length >= 3 && Number(next[2]) > 5))) return;
        ui.ptaT = next; quickPtaSet(it); renderEditor();
      }));
    });
    W.querySelectorAll('[data-cont]').forEach(b => b.addEventListener('click', () => { const row = b.closest('.tf[data-key]'), it = row && itemOfKey(row.dataset.key); if (!it) return; const ui = uiOf(it); if (ui.cont) delete ui.cont; else { ui.cont = true; delete it.fields.stopTime; } renderEditor(); }));
    W.querySelectorAll('[data-dttoday]').forEach(b => b.addEventListener('click', () => { const dEl = b.parentElement.querySelector('[data-dtdate]'); if (!dEl) return; dEl.value = dEl.value === b.dataset.dttoday ? '' : b.dataset.dttoday; dEl.dispatchEvent(new Event('change', { bubbles: true })); b.classList.toggle('on', !!dEl.value); }));
    W.querySelectorAll('[data-sided]').forEach(box => {
      const row = box.closest('.tf[data-key]'), key = row && row.dataset.key, it = itemOfKey(key), d = key && fieldDef(key); if (!it || !d) return;
      const entries = entriesFor(d.f, key), rel = d.f.rel;
      const state = () => { const cur = d.get(), e = cur ? entries.find(x => String(x.id) === String(cur.v)) : null, sd = e ? sideOf(e) : null, st = ((it.ui || {}).side || {})[rel] || {}; return sd ? { s: sd.side, b: sd.base } : { s: st.s || '', b: st.b || '' }; };
      const put = (s, b) => {
        const ui = uiOf(it); (ui.side = ui.side || {})[rel] = { s, b };
        const e = s && b ? entries.find(x => { const sd = sideOf(x); return sd && sd.side === s && sd.base === b; }) : null;
        if (e) { d.set({ r: d.f.r, t: d.f.t, v: e.id, ...(d.f.l ? { l: d.f.l } : {}) }); quickPicked(d.f, e.id, key); } else d.set(null);
        renderEditor();
      };
      box.querySelectorAll('[data-side]').forEach(b => b.addEventListener('click', () => { const st = state(); put(st.s === b.dataset.side ? '' : b.dataset.side, st.b); }));
      box.querySelectorAll('[data-sbase]').forEach(b => b.addEventListener('click', () => { const st = state(); put(st.s, st.b === b.dataset.sbase ? '' : b.dataset.sbase); }));
      box.querySelectorAll('[data-sclear]').forEach(b => b.addEventListener('click', () => put('', '')));
    });
    // a list of sentences: opened, picked from, closed (an AI part closed opens the next one not done yet)
    W.querySelectorAll('[data-mic]').forEach(b => b.addEventListener('click', () => micStart(qOf(b))));
    W.querySelectorAll('[data-plopen]').forEach(b => b.addEventListener('click', () => { qk.plOpen = qOf(b).id; renderEditor(); }));
    W.querySelectorAll('[data-pldone]').forEach(b => b.addEventListener('click', () => { const q = qOf(b), nxt = q.ai ? quickQs(qk.step).find(x => x.ai && x !== q && !quickAnswered(x)) : null; qk.plOpen = nxt ? nxt.id : null; renderEditor(); }));
    const plPut = (q, fn) => { const a = { p: [], ...(qk.ans[q.id] || {}) }; fn(a); if (!a.t) delete a.t; quickAnswer(q, a.p.length || a.t ? a : null); };
    W.querySelectorAll('[data-plk]').forEach(b => b.addEventListener('click', () => { const k = b.dataset.plk; plPut(qOf(b), a => { a.p = a.p.includes(k) ? a.p.filter(x => x !== k) : k === 'none' ? ['none'] : a.p.filter(x => x !== 'none').concat([k]); }); renderEditor(); }));
    W.querySelectorAll('[data-pltext]').forEach(t => t.addEventListener('change', () => plPut(qOf(t), a => { a.t = t.value.trim(); })));
    W.querySelectorAll('[data-qcheck]').forEach(c => c.addEventListener('change', () => { quickAnswer(qOf(c), c.checked ? true : null); renderEditor(); }));
    // when something was done: minutes into a part of the call, or the clock time; the lit choice tapped again takes it back out
    W.querySelectorAll('.when').forEach(box => {
      const all = box.dataset.walert !== undefined || box.dataset.witem !== undefined;
      const rows = whenRows(all), rowOf = (el) => { const w = el.closest('[data-wrow]'); return w ? rows.find(r => r.k === w.dataset.wrow) : null; };
      const put = (ms, r, rel) => {
        if (ms !== null && !r) { const c = whenRowOf(rows, ms); if (c && c.L !== null) r = c; } // a typed time moves an entry only into a part known end to end
        if (box.dataset.witem !== undefined) { const it = ed.items[Number(box.dataset.witem)]; if (!it) return;
          // a part whose start is not on the run yet: the part and the minutes are kept, and become the time when it is
          if (rel && r && r.ms === null) { it.at = null; it.when = { k: rel.k, m: rel.m }; it.ph = r.pi; } else { it.at = ms || null; delete it.when; if (r && ms !== null) it.ph = r.pi; }
          renderEditor(); return; }
        if (box.dataset.walert !== undefined) { const q = qOf(box); quickAnswer(q, ms === null ? null : rel ? { k: rel.k, m: rel.m } : { at: ms }); quickWhenSync(); renderEditor(); return; }
        const hid = box.querySelector('[data-in]'), d = ms === null ? null : new Date(ms), p2 = (n) => String(n).padStart(2, '0');
        hid.value = !d ? '' : box.dataset.wfield === 'time' ? `${p2(d.getHours())}:${p2(d.getMinutes())}:00` : `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
        hid.dispatchEvent(new Event('change', { bubbles: true }));
        const row = box.closest('.tf[data-key]'), fd = row && fieldDef(row.dataset.key); if (fd && ms !== null && /^FAST(ED)?TIMEPERFORMEDDATETIME$/.test(fd.f.r)) alertAt('Stroke Alert', ms);
        setTimeout(() => { if (ed && ed.quick) renderEditor(); }, 0);
      };
      // a part whose start is not on the run yet keeps the minutes themselves (a "when" question only)
      const at = (r, n) => (r.ms === null ? 0 : r.ms + n * 60000);
      box.querySelectorAll('[data-wmin]').forEach(b => b.addEventListener('click', () => { const r = rowOf(b), n = Number(b.dataset.wmin); if (r) put(b.classList.contains('on') ? null : at(r, n), r, all ? { k: r.k, m: n } : null); }));
      box.querySelectorAll('[data-wother]').forEach(t => t.addEventListener('change', (e) => {
        e.stopPropagation(); const r = rowOf(t), n = Number(t.value.trim());
        if (!r || !/^\d+$/.test(t.value.trim())) { t.value = ''; return; }
        if (r.L !== null && n > r.L) { t.value = ''; t.placeholder = 'max ' + r.L; return; } // past the end of this part of the call
        put(at(r, n), r, all ? { k: r.k, m: n } : null);
      }));
      box.querySelectorAll('[data-wtime]').forEach(t => t.addEventListener('change', (e) => { e.stopPropagation(); if (!t.value.trim()) return put(null); const hm = hm24(t.value); if (!hm) { t.value = ''; return; } put(whenStamp(hm, rows)); }));
      box.querySelectorAll('[data-wnow]').forEach(b => b.addEventListener('click', () => put(Math.floor(Date.now() / 60000) * 60000)));
      box.querySelectorAll('[data-wclear]').forEach(b => b.addEventListener('click', () => put(null)));
    });
    // a time or a date and time of the form: the date picked, the time typed in 24 hours; together they are the field's value
    W.querySelectorAll('[data-dt24]').forEach(box => {
      const hid = box.querySelector('[data-in]'), dEl = box.querySelector('[data-dtdate]'), tEl = box.querySelector('[data-dttime]');
      const put = () => {
        const hm = hm24(tEl.value); if (tEl.value.trim() && !hm) { tEl.value = ''; }
        if (hm) tEl.value = hm;
        const today = () => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; };
        if (dEl && hm && !dEl.value) dEl.value = today();
        hid.value = box.dataset.dt24 === 'time' ? (hm ? hm + ':00' : '') : (dEl.value && hm ? `${dEl.value}T${hm}` : '');
        hid.dispatchEvent(new Event('change', { bubbles: true }));
      };
      tEl.addEventListener('change', (e) => { e.stopPropagation(); put(); }); if (dEl) dEl.addEventListener('change', (e) => { e.stopPropagation(); put(); });
    });
    W.querySelectorAll('[data-qact]').forEach(b => b.addEventListener('click', async () => {
      const act = b.dataset.qact;
      if (act === 'close') { quickCloseItem(true); await quickSave(); const rid = qk.recordId, any = !!qk.autoAny, last = await quickAutoFlush(); quickAttAuto(rid); closeTemplates(); usePush();
        // what went by itself is on the run, but ESO's own page still shows what it read before: the open tab is read again (after
        // the last send, when one is still on its way: `onAutoFilled` does it then)
        if (any && !last) reReadOpenTab().catch(() => {}); }
      else if (act === 'closeitem') { quickCloseItem(); renderEditor(); }
      else if (act === 'use') { qk.pick = true; qk.modal = null; renderEditor(); tplLoad().then(() => { if (tplWin && ed && ed.quick && ed.quick.pick) renderEditor(); }).catch(() => {}); }
      else if (act === 'unpick') { qk.pick = false; renderEditor(); }
      else if (act === 'test') { if (isAdmin()) { testBase = (await sget('qpcrTestBase')).qpcrTestBase || null; qk.testPick = true; renderEditor(); } }
      else if (act === 'untest') { qk.testPick = false; renderEditor(); }
      else if (act === 'att') { quickCloseItem(true); await attLoad(); qk.attView = true; qk.pick = false; qk.testPick = false; renderEditor(); }
      else if (act === 'tip') { qk.tip = !qk.tip; renderEditor(); }
      else if (act === 'notes') { quickCloseItem(true); const on = qk.view === 'notes' && !qk.attView && !qk.pick && !qk.testPick; qk.attView = false; qk.shot = null; qk.cam = null; qk.pick = false; qk.testPick = false; ownUi = null; ownEdit = null;
        if (on) { if (aiMic) { try { aiMic.rec.stop(); } catch (e) { /* stopped */ } aiMic = null; } await quickNarSave(true); qk.view = 'form'; renderEditor(); toSec(qk.step); }
        else { if (!quickNar || quickNar.recordId !== qk.recordId) await quickNarLoad(qk.recordId); qk.view = 'notes'; renderEditor(); toSec(qk.step); } }
      else if (act === 'feed') { quickCloseItem(true); const on = qk.view === 'feed' && !qk.attView; qk.attView = false; qk.shot = null; qk.cam = null; qk.pick = false; qk.testPick = false; qk.view = on ? 'form' : 'feed'; renderEditor(); if (on) toSec(qk.step); }
      else if (act === 'unatt') { attMoreDone(); qk.attTip = false; qk.attView = false; qk.shot = null; qk.cam = null; qk.attAsk = null; quickAttAuto(qk.recordId); renderEditor(); }
      else if (act === 'send') { quickCloseItem(true); attMoreDone(); quickSend(); }
      else if (act === 'astpl') {
        quickCloseItem(true);
        const items = ed.items.filter(it => !quickEmpty(it)).map(it => { const { _open, _cat, sent, src, ph, at, alert, ui, eso, key, was, base, ...rest } = it; return rest; });
        if (!Object.keys(ed.fields).length && !items.length) { alert('ESO Save: there is nothing on the form yet to make a template from.'); return; }
        await quickSave();
        startEditor({ id: null, name: '', share: 'private', body: { v: 1, fields: JSON.parse(JSON.stringify(ed.fields)), items: JSON.parse(JSON.stringify(items)) }, _note: `Made from the Quick PCR for ${qk.incident || 'this run'}. Agency-locked fields are left out when it is saved. Untick or remove what should not be in it.` });
      }
    }));
    W.querySelectorAll('[data-usetpl]').forEach(b => b.addEventListener('click', () => {
      const id = b.closest('.tpl').dataset.id; const t = [...tpls.mine, ...tpls.shared, ...tpls.everyone].find(x => x.id === id); if (!t) return;
      const { body, dropped } = applyLocks(onlyOffered(t.body || {}));
      Object.assign(ed.fields, JSON.parse(JSON.stringify(body.fields)));
      for (const it of body.items) { const { src, ...rest } = JSON.parse(JSON.stringify(it)); ed.items.push({ ...rest, ph: qk.step, at: TIMED.includes(rest.kind) ? null : Date.now() }); } // a template's vitals and treatments come with no time either: each is asked
      qk.pick = false; renderEditor();
      notice(`"${t.name}" is on the form`, `${Object.keys(body.fields).length} fields and ${body.items.length} entr${body.items.length === 1 ? 'y' : 'ies'}${dropped ? `; ${dropped} locked by the agency left out` : ''}. Answer the questions, then Send to ESO.`, 4500);
    }));
  }
  async function openQuick() {
    if (!shadow || off() || !featureOn('quickPcr')) return;
    const run = currentRun();
    if (!run || run.locked) { alert('ESO Save: open an unlocked run in ESO first. Quick PCR fills the run that is open.'); return; }
    if (!catalog) { toPage('action', { name: 'catalog' }); alert("ESO Save: ESO's field list has not been seen yet on this device. Open any tab of the run once, then try again."); return; }
    const key = 'qpcr:' + run.recordId; let d = (await sget(key))[key] || {};
    if (d.v !== 5) d = {}; // a draft from an earlier shape of the form does not carry over
    ensureTplWin();
    ed = { quick: { recordId: run.recordId, incident: run.incidentNumber || '', step: 0, pick: false, modal: null, ans: d.ans || {}, set: d.set || {}, miss: d.miss || {}, roles: d.roles && typeof d.roles === 'object' ? d.roles : {}, ai: d.ai && typeof d.ai === 'object' ? { ...d.ai, busy: null, error: '' } : null },
      id: null, name: '', desc: '', share: 'private', people: [], page: 'incident', q: '', from: null, offered: null, note: '',
      fields: onlyOffered({ fields: d.fields || {} }).fields, items: Array.isArray(d.items) ? d.items : [] };
    ed.quick.test = d.test || null; ed.quick.testReport = d.testReport || null; ed.quick.fsExtra = Array.isArray(d.fsExtra) ? d.fsExtra : [];
    ed.quick.gone = Array.isArray(d.gone) ? d.gone : []; ed.quick.multi = d.multi && typeof d.multi === 'object' ? d.multi : {};
    ed.quick.known = d.known && typeof d.known === 'object' ? d.known : {}; ed.quick.fac = d.fac && typeof d.fac === 'object' ? d.fac : {};
    ed.quick.pushed = d.pushed && typeof d.pushed === 'object' ? d.pushed : {}; ed.quick.defs = d.defs && typeof d.defs === 'object' ? d.defs : {}; ed.quick.refusedF = d.refusedF && typeof d.refusedF === 'object' ? d.refusedF : {}; ed.quick.refusedSay = Array.isArray(d.refusedSay) ? d.refusedSay : []; ed.quick.pushedAge = d.pushedAge == null ? null : d.pushedAge; ed.quick.pushedPlace = d.pushedPlace || null; ed.quick.sentAt = d.sentAt || 0; ed.quick.attGone = Array.isArray(d.attGone) ? d.attGone : [];
    await attLoad();
    // what this browser knows of the run (what was done in ESO and what went from here) is taken into the form; a slip in
    // that must never keep the form from opening
    { const mine = ed.quick, r = await pageAsk('knownModels', { recordId: run.recordId }, 8000);
      if (!ed || ed.quick !== mine) return;
      if (r && r.ok) { try { quickTakeRun(r); quickSave(); } catch (e) { toPage('action', { name: 'note', recordId: run.recordId, msg: `Quick PCR: the run could not be taken into the form (${String(e && e.message || e).slice(0, 200)}). The form opened as it was saved.`, level: 'warn' }); try { console.error('esosave quickTakeRun', e); } catch (x) { /* no console */ } } } }
    const step = Number(d.step) || 0; ed.quick.step = QPCR[step] && quickShown(QPCR[step]) ? step : 0;
    // what the agency picks most, for the bubbles: the order is set as the form opens (a read that comes back at once is used; a slow
    // one waits for the next opening, so nothing moves under the medic's finger)
    await useReady; useSnap();
    { const t0 = Date.now(), mine = ed.quick; usePull().then(ok => { if (ok && Date.now() - t0 < 3000 && tplWin && ed && ed.quick === mine && !mine.modal && !mine.more) { useSnap(); renderEditor(); } }); }
    quickAutos();
    tplView = 'edit'; renderEditor();
    tplLoad().catch(() => {});
    quickValidation();
    cadTimesCheck();
    // the notes for the AI narrative are read now, so the Narrative Data button can say whether they are all done
    if (featureOn('ai')) { const rid = ed.quick.recordId; quickNarLoad(rid).then(() => { if (tplWin && ed && ed.quick && ed.quick.recordId === rid && !ed.quick.modal) renderEditor(); }).catch(() => {}); }
  }
  async function quickSend() {
    const run = currentRun();
    if (!run || run.recordId !== ed.quick.recordId) { alert('ESO Save: the run this form is for is not the one open in ESO. Open it, then send.'); return; }
    if (run.locked) { alert('ESO Save: the run is locked.'); return; }
    { const mine = ed.quick, t0 = Date.now(); while (ed && ed.quick === mine && mine.autoBusy && Date.now() - t0 < 10000) await new Promise(r => setTimeout(r, 150)); if (!ed || ed.quick !== mine) return; } // a send the form is making by itself finishes first, so nothing goes twice
    quickAutos();
    const untimed = ed.items.findIndex(it => !it.sent && !quickEmpty(it) && TIMED.includes(it.kind) && !it.at);
    if (untimed >= 0) { ed.quick.step = ed.items[untimed].ph; ed.quick.modal = { item: untimed }; renderEditor(); alert('ESO Save: this one needs its time before the form is sent. Pick one of the times, or type it.'); return; }
    // the place of the patient's zip: looked up again here where it is not known yet (no signal when the zip was typed); only a
    // zip with one place is taken without being asked
    const zq = quickAll().find(x => x.q.zip), zip = zq && quickShown(zq.ph, zq.q) ? String(ed.quick.ans.zip || '') : '';
    if (zip.length === 5 && !ed.quick.ans.place) { const r = await pageAsk('places', { zip }, 16000); if (ed && ed.quick && r && Array.isArray(r.list)) { const p = placePick(zip, r.list); if (p) ed.quick.ans.place = p; } }
    const place = zip.length === 5 ? ed.quick.ans.place || null : null;
    // a new entry goes under an id of its own, so the form knows which entry of the run it became; one that is replaced (an
    // assessment that changed) goes as a new one and the old one comes off
    const replaced = ed.items.filter(it => quickReplaces(it));
    for (const it of ed.items) if ((!it.sent || replaced.includes(it)) && !quickEmpty(it)) it.key = newKey();
    const body = quickBody(), canonOf = Object.fromEntries(Object.entries(body.fields).map(([a, f]) => [a, canonF(f)]));
    quickFinish(body, run);
    const nf = Object.keys(body.fields).length, ni = body.items.length, ne = (body.edits || []).length;
    await attLoad();
    const na = attWaiting(run.recordId).length, extra = (ed.quick.fsExtra || []).slice(), noff = attOf(run.recordId).filter(d => d.sent && d.off).length + (ed.quick.attGone || []).length;
    const pa = quickProtocolAge(), protocolAge = pa && pa.e ? pa.e.id : null; // every protocol on the run gets it, also ones sent before or added on ESO's page
    const ng = (ed.quick.gone || []).length, remove = (ed.quick.gone || []).concat(replaced.filter(it => it.eso).map(it => ({ root: it.root, kind: it.kind, r: it.r || rootRef(it.root), t: it.t || rootType(it.kind), eso: it.eso, n: '' })));
    if (!nf && !ni && !ne && !na && !noff && !extra.length && !ng) { alert('ESO Save: there is nothing new on the form to send.'); return; }
    quickSentMulti = quickSendInfo(run.recordId, body, remove, extra, protocolAge, place, canonOf);
    await quickSave();
    const recordId = run.recordId;
    closeTemplates();
    const what = [nf || extra.length ? `${nf} field${nf === 1 ? '' : 's'}` : '', ni ? `${ni} entr${ni === 1 ? 'y' : 'ies'}` : '', ne ? `${ne} change${ne === 1 ? '' : 's'} to entries already on it` : '', na ? `${na} attachment${na === 1 ? '' : 's'}` : ''].filter(Boolean);
    const off = (ng ? ` ${ng === 1 ? 'One entry is' : `${ng} entries are`} taken off the run (${remove.slice(0, ng).map(x => String(x.n || '').trim() || 'an entry').join(', ')}).` : '') + (noff ? ` ${noff === 1 ? 'One attachment is' : `${noff} attachments are`} taken off the run.` : '');
    askBox('Send this to ESO?', `${what.length ? `${run.incidentNumber || 'This run'} gets ${what.length > 1 ? what.slice(0, -1).join(', ') + ' and ' + what[what.length - 1] : what[0]} from the Quick PCR.` : `${run.incidentNumber || 'This run'}:`}${nf || ni ? ' Anything already on the run for those fields is replaced.' : ''}${off}`, [['Yes, send it', true], ['Not yet', false]], async (yes) => {
      if (!yes) { openQuick(); return; }
      if (nf || ni || ne || extra.length || remove.length) {
        tplFilling = { name: 'Quick PCR', at: Date.now(), quick: recordId };
        showProgress('Sending the Quick PCR to ESO…', 'Starting', 0);
        toPage('action', { name: 'fillTemplate', recordId, body, tplName: 'Quick PCR', tplId: null, items: true, place: place || null, extra, protocolAge, remove });
        return;
      }
      // only paperwork this time
      showVeilMessage('Attaching…', 'The paperwork is going onto the run. Stay on this page until it says attached.');
      const r = await quickAttSend(recordId), o = await quickAttOff(recordId);
      hideVeil();
      if (r && r.refused.length) alert(`ESO Save: ESO would not take ${r.refused.length === 1 ? 'an attachment' : r.refused.length + ' attachments'}:\n${r.refused.map(x => '• ' + x).join('\n')}\n${r.refused.length === 1 ? 'It is' : 'They are'} still on this tablet: open Attach in the Quick PCR.`);
      await reReadOpenTab();
      notice(r && r.sent && !r.left ? 'Attached' : 'Paperwork', [attSays(r), attOffSays(o)].filter(Boolean).join('; ') || 'Nothing went.', 5000);
    });
  }
  // sent: the entries that went are marked, so the next send does not add them again
  let quickSentMulti = null; // the all-that-apply answers of the send under way
  async function quickSent(recordId, p) {
    const key = 'qpcr:' + recordId; const d = (await sget(key))[key]; if (!d) return;
    // What ESO would not take is not on the run: an entry it refused whole stays to be sent again; a value of an entry it refused
    // is taken off the entry here too (the medic was told it was left out), so the form and the run say the same.
    const info = quickSentMulti && quickSentMulti.recordId === recordId ? quickSentMulti : { keys: [], edits: [] };
    quickApplySent(d.items = d.items || [], d, info, p);
    d.roles = {}; d.fsExtra = []; // the roles are the run's now, and what the facesheet gave has gone
    d.gone = (d.gone || []).filter(g => g.bad);
    quickSentMulti = null;
    await sset({ [key]: d });
  }
  // ---- the fill
  let tplFilling = null;
  function fillWithTemplate(t) {
    const run = currentRun();
    if (!run || run.locked) { alert('ESO Save: open an unlocked run first.'); return; }
    if (!t.approved && t.owner_id !== userId) { alert(`ESO Save: "${t.name}" is waiting for a manager's approval.`); return; }
    const { body, dropped } = applyLocks(onlyOffered(t.body || {}));
    for (const it of body.items) if (it.kind === 'assessment') it.findings = axComplete(it.findings);
    for (const f of Object.values(body.fields)) if (f && f.t === 'string' && typeof f.v === 'string') f.v = fillBlanks(f.v, run);
    for (const it of body.items) for (const f of Object.values(it.fields || {})) if (f && f.t === 'string' && typeof f.v === 'string') f.v = fillBlanks(f.v, run);
    const nf = Object.keys(body.fields).length, ni = body.items.length;
    if (!nf && !ni) { alert(`ESO Save: everything in "${t.name}" is locked by the agency, so there is nothing to fill.`); return; }
    const before = run.tplFilled && run.tplFilled[t.id];
    closeTemplates();
    askBox(`Fill this run from "${t.name}"?`, `${run.incidentNumber || 'This run'} gets ${nf} field${nf === 1 ? '' : 's'}${ni ? ` and ${ni} item${ni === 1 ? '' : 's'}` : ''} from the template. Anything already on the run for those fields is replaced.${dropped ? ` ${dropped} thing${dropped === 1 ? '' : 's'} in it ${dropped === 1 ? 'is' : 'are'} locked by the agency and left out.` : ''}${before && ni ? ' This template already filled this run once: its fields are written again; tick below to add its items (vitals, treatments, assessments…) a second time.' : ''}`, [['Yes, fill it', true], ['No', false]], (yes) => {
      if (!yes) return;
      const again = veilAgain;
      tplFilling = { name: t.name, at: Date.now() };
      showProgress(`Filling from "${t.name}"…`, 'Starting', 0);
      toPage('action', { name: 'fillTemplate', recordId: run.recordId, body, tplName: t.name, tplId: t.id, items: before && ni ? again : true });
    });
    if (before && ni && veil) {
      const box = veil.querySelector('.askbox');
      const lab = document.createElement('label'); lab.style.cssText = 'display:flex;gap:8px;align-items:center;justify-content:center;margin:0 0 12px;font-size:15px';
      lab.innerHTML = '<input type="checkbox" data-again style="width:22px;height:22px"> Add the items again';
      box.insertBefore(lab, box.querySelector('.actions'));
      veilAgain = false; lab.querySelector('input').addEventListener('change', (e) => { veilAgain = e.target.checked; });
    } else veilAgain = true;
  }
  let veilAgain = true;
  function showProgress(title, text, frac) {
    if (veil && veil.querySelector('.track')) { veil.querySelector('.prog').textContent = text; veil.querySelector('.fill').style.width = Math.round(frac * 100) + '%'; return; }
    hideVeil(); if (!shadow) return;
    veil = document.createElement('div'); veil.className = 'veil';
    veil.innerHTML = `<div class="box"><div class="spin"></div><h2>${esc(title)}</h2><div class="prog">${esc(text)}</div><div class="track"><div class="fill" style="width:${Math.round(frac * 100)}%"></div></div><div class="why">Every tab is written the way ESO's app saves it; with no signal it is held and pushed later.</div></div>`;
    shadow.appendChild(veil);
  }
  function onTemplateProgress(p) {
    if (!tplFilling) return;
    const label = (TPL_PAGES.find(([k]) => k === p.scope) || [])[1] || p.scope;
    showProgress(`Filling from "${tplFilling.name}"…`, `${label}: ${p.done} of ${p.total} fields${p.held ? ' (held, no signal)' : ''}`, p.total ? p.done / p.total : 0);
  }
  async function onTemplateFilled(p) {
    const name = tplFilling ? tplFilling.name : 'the template'; const quickFor = tplFilling && tplFilling.quick; tplFilling = null;
    hideVeil();
    if (p.ok && quickFor) { await quickSent(quickFor, p); quickTestReport(quickFor, p); }
    // the paperwork goes with the form: after the fields, whatever came of them
    let att = null;
    if (quickFor && attWaiting(quickFor).length) { showVeilMessage('Attaching…', 'The paperwork is going onto the run. Stay on this page until it says attached.'); att = await quickAttSend(quickFor); hideVeil(); }
    const attOff = quickFor ? await quickAttOff(quickFor) : null;
    if (att && att.refused.length) alert(`ESO Save: ESO would not take ${att.refused.length === 1 ? 'an attachment' : att.refused.length + ' attachments'}:\n${att.refused.map(x => '• ' + x).join('\n')}\n${att.refused.length === 1 ? 'It is' : 'They are'} still on this tablet: open Attach in the Quick PCR.`);
    if (!p.ok) { const m = /^ESO refused the (\w+) tab: (HTTP \d+)(.*)$/.exec(p.error || ''); const w = p.written || []; alert(m ? `ESO Save: ESO would not take the ${m[1]} tab from "${name}" (${m[2]}${m[3] || ''}). ${w.length ? `Written before it: ${w.join(', ')}. Nothing after it was written.` : 'Nothing was written.'} Tell Michael which template it was; the details are in the ESO Save log.` : `ESO Save: could not fill from "${name}". ${p.error || ''}`); return; }
    if (p.refused && p.refused.length) alert(`ESO Save: ESO would not take ${p.refused.length} thing${p.refused.length === 1 ? '' : 's'} from "${name}" and ${p.refused.length === 1 ? 'it was' : 'they were'} left out:\n${p.refused.map(r => `• ${r.name} (${r.scope} tab): ${r.error}`).join('\n')}\nEverything else went in. Tell Michael; the details are in the ESO Save log.`);
    await reReadOpenTab();
    notice(`Filled from "${name}"`, `${p.total} fields across ${(p.scopes || []).length} tab${(p.scopes || []).length === 1 ? '' : 's'}${p.held ? ', held until ESO answers' : ''}${att && attSays(att) ? '; ' + attSays(att) : ''}${attOffSays(attOff) ? '; ' + attOffSays(attOff) : ''}. Check them over.`, att && att.left ? 7000 : 4500);
  }
  // the app shows what it has loaded: step off the open tab and back so it re-reads it
  async function reReadOpenTab() {
    const id = lastStatus && lastStatus.currentRecordId;
    const here = lastStatus && lastStatus.lastView && lastStatus.lastView.recordId === id ? lastStatus.lastView.view : null;
    if (here && id && TAB_LABELS[here]) {
      const away = tabElement(here === 'Incident' ? 'PATIENT' : 'INCIDENT'), back = tabElement(TAB_LABELS[here]);
      if (away && back) { away.click(); await waitViewLoaded(here === 'Incident' ? 'Patient' : 'Incident', id, 1500).catch(() => {}); back.click(); await waitViewLoaded(here, id, 3000).catch(() => {}); }
    }
  }
  // ---- the unit's level, from ESO itself: the crew on the run and their certifications (the
  // agency's people in ESO's configuration bundle). A paramedic on the crew makes the unit ALS,
  // whatever they run it as; otherwise BLS. A unit named NT… is non-transport. Set once the unit
  // is known (the CAD import brings it), once per crew and unit, again when either changes.
  const unitLevelDone = {}; // recordId -> the crew+unit it was set for
  function crewLevel(run) {
    const people = (facilityTypes && facilityTypes.crew) || (facilities && facilities.crew) || null;
    if (!people || !run || !run.crewCerts || !run.crewCerts.length) return null;
    let known = false, als = false;
    for (const m of run.crewCerts) {
      const p = people.find(x => x.id === m.id); if (!p) continue;
      const cred = m.cert ? p.creds.find(c => c.id === m.cert) : null;
      const names = cred ? [cred.name] : p.creds.map(c => c.name); // no certification chosen on the run yet: what they hold
      if (!names.length) continue;
      known = true;
      if (names.some(n => /paramedic/i.test(n))) als = true;
    }
    return known ? (als ? 'ALS' : 'BLS') : null;
  }
  setInterval(async () => {
    const run = currentRun();
    if (settings.cadGate === false || !run || run.locked || quickBusy || autoBusy || !onTab('Incident') || shelfOpen() || warming) return;
    const level = crewLevel(run); if (!level) return;
    const cap = fieldReady('UNITCAPABILITYID'), loc = fieldReady('UNITSLEVELOFCAREID');
    if (!cap || !loc) return;
    const unit = norm(fieldValue('UNITID') || ''); const nt = /^NT/i.test(unit);
    if (!unit) return; // no unit yet (it comes with the CAD import): ground or non-transport is not known
    const key = `${run.crewCerts.map(c => c.id + ':' + c.cert).sort().join('|')}#${unit}#${level}`;
    if (unitLevelDone[run.recordId] === key) return;
    unitLevelDone[run.recordId] = key;
    quickBusy = true; lateVeil("Setting the unit's level…", `${level}${nt ? ', non-transport' : ''}`);
    try {
      await setSingle('UNITCAPABILITYID', nt ? `Non-Transport-Medical Treatment (${level} Equipped)` : `Ground Transport (${level} Equipped)`);
      await wait(60);
      await setSingle('UNITSLEVELOFCAREID', level === 'ALS' ? 'ALS-Paramedic' : 'BLS-Basic /EMT');
    } catch (e) { alert("ESO Save: could not set the unit's level. " + (e && e.message ? e.message : '')); }
    endVeil(); quickBusy = false; layoutQuick();
  }, 700);
  // ESO's New Record button (on its records list): greyed out and dead while the agency has it so,
  // for everyone but a manager given New Record; a run is made from a CAD import instead
  function blockNewRecord() {
    const want = !off() && settings.newRecordOff !== false && !canNewRecord();
    for (const b of document.querySelectorAll('button')) {
      if (!/^New Record$/i.test(norm(b.textContent))) continue;
      if (want) { if (!b.dataset.esosaveBlocked) { b.dataset.esosaveBlocked = '1'; b.disabled = true; b.setAttribute('aria-disabled', 'true'); b.style.opacity = '.4'; b.style.cursor = 'not-allowed'; b.title = 'Turned off by the agency: import your run from CAD.'; } }
      else if (b.dataset.esosaveBlocked) { delete b.dataset.esosaveBlocked; b.disabled = false; b.removeAttribute('aria-disabled'); b.style.opacity = ''; b.style.cursor = ''; b.title = ''; }
    }
  }
  setInterval(blockNewRecord, 700);
  // a question or a notice in our own overlay: [label, value] buttons; the value goes to the callback
  function askBox(title, text, buttons, cb) {
    hideVeil();
    if (!shadow) return;
    veil = document.createElement('div');
    veil.className = 'veil';
    veil.innerHTML = `<div class="box askbox"><h2>${esc(title)}</h2><div class="why" style="font-size:15px;margin:10px 0 16px">${esc(text)}</div><div class="actions">${buttons.map(([l], i) => `<button class="a${i ? ' sec' : ''}" data-i="${i}">${esc(l)}</button>`).join('')}</div></div>`;
    veil.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { hideVeil(); if (cb) cb(buttons[Number(b.dataset.i)][1]); }));
    shadow.appendChild(veil);
  }
  function showVeilMessage(title, text) {
    hideVeil();
    if (!shadow) return;
    veil = document.createElement('div');
    veil.className = 'veil';
    veil.innerHTML = `<div class="box"><div class="spin"></div><h2>${esc(title)}</h2><div class="why">${esc(text)}</div></div>`;
    shadow.appendChild(veil);
  }
  // ---------------------------------------------------------------- send after lock
  function showSendPrompt(p) {
    if (off() || settings.sendPrompt === false || !shadow) return;
    hideVeil();
    const dest = (p.fax.ok ? p.fax : p.email).destinationName || 'the destination';
    veil = document.createElement('div');
    veil.className = 'veil';
    veil.style.cursor = 'default';
    veil.innerHTML = `<div class="box"><h2>${esc(p.incidentNumber || 'This run')} is locked</h2>
      <div class="why">${p.historyKnown ? 'It has not been sent yet. ' : ''}Send the chart to <b>${esc(dest)}</b>?</div>
      <div class="row">${p.fax.ok ? '<button class="a" data-act="fax">Send fax</button>' : ''}${p.email.ok ? '<button class="a" data-act="email">Send email</button>' : ''}<button class="a sec" data-act="later">Not now</button></div>
      <div class="why" style="margin-top:10px">${p.fax.ok && p.email.ok ? '' : esc(p.fax.ok ? (p.email.error ? '' : '') : (p.fax.error || ''))}</div></div>`;
    veil.addEventListener('pointerdown', (e) => e.stopPropagation());
    veil.addEventListener('click', (e) => {
      e.stopPropagation();
      const act = e.target.dataset && e.target.dataset.act;
      if (!act) return;
      if (act === 'later') { hideVeil(); toPage('action', { name: 'note', recordId: p.recordId, msg: 'Not sent: the medic chose Not now. It will stay in the Not sent list.', level: 'warn' }); toPage('action', { name: 'scanUnsent' }); return; }
      showVeilMessage(act === 'fax' ? 'Sending fax…' : 'Sending email…', 'Asking ESO to send the chart to ' + dest + '.');
      toPage('action', { name: 'send', recordId: p.recordId, kind: act });
    });
    shadow.appendChild(veil);
  }
  function onSent(p) {
    hideVeil();
    const what = p.kind === 'fax' ? 'Fax' : 'Email';
    if (!p.ok) { alert(`ESO Save: could not ${p.kind} the run. ${p.error || ''}`); return; }
    if (p.held) { alert(`ESO Save: no signal right now. The ${p.kind} is held on this device and will be sent as soon as ESO answers.`); return; }
    showVeilMessage(`${what} sent`, `ESO accepted the ${p.kind}${p.destinationName ? ' to ' + p.destinationName : ''}.`);
    if (veil) { veil.querySelector('.spin').remove(); veil.style.cursor = 'default'; veil.addEventListener('click', hideVeil); }
    setTimeout(() => { if (veil && /sent/.test(veil.textContent)) hideVeil(); }, 2500);
    if (panelOpen) renderPanel();
  }
  // The app only shows what it has loaded: step off the tab and back so it re-reads it
  // Where the medic was: the window's scroll and every scrolled box on the page, each found again
  // after the tab is re-read (the same element when it survived, else the same place in the tree).
  function scrollSnapshot() {
    const path = (el) => { const parts = []; for (let e = el; e && e !== document.body && e.nodeType === 1; e = e.parentElement) { const sibs = e.parentElement ? Array.from(e.parentElement.children).filter(x => x.tagName === e.tagName) : [e]; parts.unshift(`${e.tagName.toLowerCase()}:nth-of-type(${sibs.indexOf(e) + 1})`); } return parts.join(' > '); };
    const boxes = Array.from(document.querySelectorAll('body *')).filter(el => el.scrollTop > 0 && !(host && host.contains(el))).map(el => ({ el, path: path(el), top: el.scrollTop }));
    return { y: window.scrollY, boxes };
  }
  function scrollRestore(snap) {
    if (!snap) return;
    window.scrollTo(0, snap.y);
    for (const b of snap.boxes) { let el = b.el.isConnected ? b.el : null; if (!el) { try { el = document.querySelector(b.path); } catch (e) { el = null; } } if (el) el.scrollTop = b.top; }
  }
  // A tab is re-read by stepping to another tab and back, so ESO draws what was just written; the
  // page comes back scrolled to where the medic was, not to the top.
  async function reloadTab(view) {
    const id = lastStatus && lastStatus.currentRecordId;
    const awayView = view === 'Incident' ? 'Patient' : 'Incident';
    const away = tabElement(TAB_LABELS[awayView]), back = tabElement(TAB_LABELS[view]);
    if (!away || !back) return;
    const snap = scrollSnapshot();
    away.click();
    await waitViewLoaded(awayView, id, 1500).catch(() => {});
    back.click();
    await waitViewLoaded(view, id, 3000).catch(() => {});
    scrollRestore(snap); setTimeout(() => scrollRestore(snap), 150); setTimeout(() => scrollRestore(snap), 600);
  }
  function copyAssessment(rec) {
    if (copyBusy || quickBusy) return;
    copyBusy = true;
    const time = norm((rec.querySelector('.date-and-time') || {}).textContent || '').slice(-8);
    toPage('action', { name: 'copyAssessment', recordId: lastStatus.currentRecordId, key: rec.getAttribute('data-item-id') || '', time });
    setTimeout(() => { if (copyBusy) { copyBusy = false; } }, 20000);
  }
  // a copy shows nothing of its own: the tab is re-read and comes back with the copy on it
  async function onAssessmentCopied(p) {
    if (!p.ok) { copyBusy = false; alert('ESO Save: ' + (p.error || 'could not copy the assessment')); return; }
    await reloadTab('Assessments');
    copyBusy = false;
    setTimeout(layoutQuick, 300);
  }
  // Copy a treatment: a button just left of each saved treatment's time on the Flowchart tab
  // (ESO lists them as grid-rows, each with its key and a date cell), as the vitals copy does
  function layoutTreatmentCopies() {
    const run = currentRun();
    const ok = settings.quickTreatments !== false && run && !run.locked && onTab('FlowchartTreatments') && !shelfOpen();
    const rows = ok ? Array.from(document.querySelectorAll('grid-row[data-key]')).filter(r => r.querySelector('grid-cell.date') && !r.closest('shelf-panel, eso-modal, eso-modal-dialog') && visible(r) && onTop(r)) : [];
    const keep = new Set();
    for (const row of rows) {
      const key = row.getAttribute('data-key'); const cell = row.querySelector('grid-cell.date');
      const cr = cell.getBoundingClientRect(); if (!cr.width) continue;
      const qk = `tc:${key}`; keep.add(qk);
      const b = quickEl(qk, () => {
        const el = document.createElement('button'); el.type = 'button'; el.className = 'allnone tcopy'; el.dataset.group = 'treat-copy'; el.textContent = '⧉'; el.title = 'Enter this treatment again as a new one with the current time, every other value the same';
        el.addEventListener('pointerdown', (e) => e.stopPropagation());
        el.addEventListener('click', (e) => {
          e.preventDefault(); e.stopPropagation();
          if (copyBusy || quickBusy) return;
          copyBusy = true; layoutTreatmentCopies();
          toPage('action', { name: 'copyTreatment', recordId: lastStatus.currentRecordId, key, time: norm(cell.textContent).slice(-8) });
          setTimeout(() => { if (copyBusy) { copyBusy = false; } }, 20000);
        });
        return el;
      });
      b.classList.toggle('busy', copyBusy);
      b.style.visibility = 'hidden'; b.style.display = 'block';
      const w = b.getBoundingClientRect().width || 26, h = b.getBoundingClientRect().height || 24;
      b.style.left = Math.round(cr.left - w - 6) + 'px';
      b.style.top = Math.round(cr.top + (cr.height - h) / 2) + 'px';
      b.style.visibility = '';
    }
    for (const [k, el] of quickEls) if (k.startsWith('tc:') && !keep.has(k)) { el.remove(); quickEls.delete(k); }
  }
  async function onTreatmentCopied(p) {
    if (!p.ok) { copyBusy = false; alert('ESO Save: ' + (p.error || 'could not copy the treatment')); return; }
    await reloadTab('FlowchartTreatments');
    copyBusy = false;
    setTimeout(layoutQuick, 300);
  }
  // Same as LKWT: a button under Onset Time that sets it to the Last Known Well time, as the screen shows it
  // The Last Known Well time as the screen shows it. ESO draws it as a time box and a date box
  // that share one field ref, so both are read; the button goes by what the medic sees, not by
  // what ESO has saved so far.
  function lkwOnScreen() {
    const fs = Array.from(document.querySelectorAll('eso-field[data-field-ref="COMPLAINTLASTKNOWNWELL"]'));
    if (!fs.length) return { time: null, date: null, seen: 'no field' };
    const texts = []; for (const f of fs) { for (const i of f.querySelectorAll('input')) texts.push(norm(i.value || '')); texts.push(norm(f.textContent || '')); }
    const text = texts.join(' ');
    const date = (text.match(/(^|[^\d\/])(\d{1,2}\/\d{1,2}\/\d{4})(?!\d)/) || [])[2], time = (text.match(/(^|[^\d:])(\d{1,2}:\d{2}(?::\d{2})?)(?![\d:])/) || [])[2];
    const seen = `${fs.length} boxes, "${text.slice(0, 160)}"`;
    if (!date || !time) return { time: null, date: null, seen };
    const [mm, dd, yyyy] = date.split('/'); const [h, mi, ss] = time.split(':');
    return { time: `${h.padStart(2, '0')}:${mi}:${ss || '00'}`, date: `${mm.padStart(2, '0')}/${dd.padStart(2, '0')}/${yyyy}`, seen };
  }
  const digitsOf = (v) => String(v == null ? '' : v).replace(/\D/g, '');
  // Digits typed into one of ESO's masked boxes, as a keyboard would send them: a mask that takes
  // the keypress itself puts the digit in; otherwise the digit goes in through the mask here, and
  // the box is told it changed, so ESO's model follows.
  async function typeInto(input, text) {
    input.click(); input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const put = (v) => { setter.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true })); };
    const mask = (input.closest('eso-masked-input') && input.closest('eso-masked-input').getAttribute('mask')) || null;
    const fmt = (digits) => { if (!mask) return digits; let out = '', i = 0; for (const ch of mask) { if (i >= digits.length) break; out += ch === '9' ? digits[i++] : ch; } return out; };
    const keyEv = (type, ch) => { const code = 48 + Number(ch); return new KeyboardEvent(type, { key: ch, code: 'Digit' + ch, keyCode: code, which: code, charCode: type === 'keypress' ? code : 0, bubbles: true, cancelable: true }); };
    if (digitsOf(input.value)) put('');
    let typed = '';
    for (const ch of digitsOf(text)) {
      typed += ch;
      input.dispatchEvent(keyEv('keydown', ch));
      const was = digitsOf(input.value);
      input.dispatchEvent(keyEv('keypress', ch));
      if (digitsOf(input.value) === was) put(fmt(typed));
      input.dispatchEvent(keyEv('keyup', ch));
    }
    if (digitsOf(input.value) !== digitsOf(text)) put(fmt(digitsOf(text)));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.blur(); input.dispatchEvent(new Event('blur', { bubbles: true }));
    if (!(await until(() => digitsOf(input.value) === digitsOf(text), 1500))) throw new Error(`the box took "${input.value}", not ${text}.`);
  }
  // Same as LKWT: read Last Known Well off the screen, open Onset Time's own shelf, type the time
  // into its Time box and the date into its Date box, press OK. ESO saves it, draws it and
  // validates it itself, so nothing is written behind its back and the tab is not re-read.
  async function sameAsLkwUi() {
    const lk = lkwOnScreen();
    if (!lk.time || !lk.date) throw new Error('Last Known Well Time is empty. Enter it first, then press Same as LKWT.');
    const tf = fieldReady('COMPLAINTONSETTIME'); if (!tf) throw new Error('Onset Time is not on the screen.');
    openPicker(tf);
    const shelf = await until(() => Array.from(document.querySelectorAll('shelf-panel')).find(visible), 4000);
    if (!shelf) throw new Error("ESO's time shelf did not open.");
    const maskOf = (i) => `${i.placeholder || ''} ${(i.closest('eso-masked-input') && i.closest('eso-masked-input').getAttribute('mask')) || ''}`;
    const inputs = () => Array.from(shelf.querySelectorAll('eso-masked-input input, input'));
    const timeIn = await until(() => inputs().find(i => /hh:mm|99:99/i.test(maskOf(i))), 2000);
    const dateIn = inputs().find(i => /yyyy|9999/i.test(maskOf(i)));
    if (!timeIn || !dateIn) throw new Error("ESO's time shelf has no time and date boxes.");
    await typeInto(timeIn, lk.time);
    await typeInto(dateIn, lk.date);
    const ok = Array.from(shelf.querySelectorAll('header button, button')).find(b => /^(OK|Done)$/i.test(norm(b.textContent)));
    if (!ok) throw new Error("no OK button on ESO's time shelf.");
    ok.click();
    if (!(await until(() => closed(shelf), 4000))) throw new Error("ESO's time shelf did not close, so it may not have taken the time and date.");
    const shows = () => Array.from(document.querySelectorAll('eso-field[data-field-ref="COMPLAINTONSETTIME"] .display-value')).map(d => norm(d.textContent)).join(' ');
    if (!(await until(() => shows().includes(lk.time) && shows().includes(lk.date), 4000))) throw new Error('Onset Time does not show the Last Known Well time after OK.');
    return lk;
  }
  function layoutLkw() {
    const run = currentRun();
    const f = settings.quickNarrative === false || !run || run.locked || !onTab('Narrative') || shelfOpen() ? null : fieldEl('COMPLAINTONSETTIME');
    if (!f) { dropQuick('lkw:'); return; }
    const box = f.querySelector('.field-area') || f; const r = box.getBoundingClientRect();
    if (!r.width) { dropQuick('lkw:'); return; }
    // the row the field sits in (its time, date, Estimated and UTO): the button goes under the row,
    // level with the time box, so a narrow tablet never pushes it off the screen
    const rowEl = f.closest('tr, grid-row, .field-group, .field-row') || f.parentElement;
    let bottom = r.bottom;
    for (const el of Array.from(rowEl.children)) { const er = el.getBoundingClientRect(); if (er.width && er.top < r.bottom && er.bottom > r.top) bottom = Math.max(bottom, er.bottom); }
    const btn = quickEl('lkw:same', () => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'allnone'; b.dataset.group = 'lkw'; b.title = 'Set Onset Time to the same date and time as Last Known Well Time';
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', async (e) => {
        e.preventDefault(); e.stopPropagation();
        if (copyBusy || quickBusy) return;
        copyBusy = true; layoutQuick(); // the button shows busy; the Onset Time boxes show the result, nothing else is said
        try { await sameAsLkwUi(); }
        catch (err) { alert('ESO Save: ' + err.message); }
        finally { copyBusy = false; setTimeout(layoutQuick, 300); }
      });
      return b;
    });
    btn.textContent = 'Same as LKWT';
    btn.classList.toggle('busy', copyBusy);
    btn.style.visibility = 'hidden'; btn.style.display = 'block';
    btn.style.left = Math.round(r.left) + 'px';
    btn.style.top = Math.round(bottom + 8) + 'px';
    btn.style.visibility = '';
  }
  async function onVitalCopied(p) {
    if (!p.ok) { copyBusy = false; alert('ESO Save: ' + (p.error || 'could not copy the vital')); return; }
    await reloadTab('Vitals');
    copyBusy = false;
    if (p.held) setTimeout(() => alert('ESO Save: no signal right now. The copied vital is held on this device and will be pushed to ESO when signal returns.'), 50);
    setTimeout(decorateVitalRows, 300);
  }
  let rowTimer = null;
  const scheduleRows = (ms) => { clearTimeout(rowTimer); rowTimer = setTimeout(() => { decorateVitalRows(); layoutQuick(); }, ms); };
  const rowObserver = new MutationObserver((muts) => { if (muts.some(m => !ours(m.target) && !(m.target && m.target.classList && m.target.classList.contains('esosave-ride')))) scheduleRows(150); });
  const startRowObserver = () => { if (document.body) rowObserver.observe(document.body, { childList: true, subtree: true, characterData: true }); };
  if (document.body) startRowObserver(); else document.addEventListener('DOMContentLoaded', startRowObserver);
  // While the page scrolls, the layers slide with it by exactly the scrolled distance, one
  // transform per frame (Safari delivers scroll events unevenly; laying everything out on each
  // one made the buttons bounce). A full layout follows once the scrolling settles.
  function slideLayers() {
    const sheets = [quickLayer, copyLayer].map(l => l && l.firstElementChild).filter(Boolean);
    if (scroller && scrollBase) {
      const p = scrollPos(scroller);
      const t = `translate(${Math.round(scrollBase.x - p.x)}px, ${Math.round(scrollBase.y - p.y)}px)`;
      for (const s of sheets) if (s.style.transform !== t) s.style.transform = t;
    }
    if (Date.now() < scrollUntil) { scrollRaf = requestAnimationFrame(slideLayers); return; }
    scrollRaf = 0; scroller = null; scrollBase = null;
    for (const s of sheets) s.style.transform = '';
    decorateVitalRows(); layoutQuick();
  }
  addEventListener('scroll', (e) => {
    const el = e.target && e.target.nodeType === 9 ? document : e.target;
    if (!el || ours(el)) return;
    if (scroller !== el) { for (const s of [quickLayer, copyLayer].map(l => l && l.firstElementChild).filter(Boolean)) s.style.transform = ''; decorateVitalRows(); layoutQuick(); scroller = el; scrollBase = scrollPos(el); }
    scrollUntil = Date.now() + 160;
    if (!scrollRaf) scrollRaf = requestAnimationFrame(slideLayers);
  }, { capture: true, passive: true });
  document.addEventListener('pointerdown', (e) => {
    if (!copyButtons.size || ours(e.target)) return;
    const t = e.target && e.target.closest ? e.target.closest('a, button, [role="tab"], li') : null;
    const label = t && (t.innerText || t.textContent || '').trim().toUpperCase();
    if (label && Object.values(TAB_LABELS).includes(label) && t.getBoundingClientRect().top <= 260) { copyHiddenAt = Date.now(); if (copyLayer) copyLayer.style.display = 'none'; for (const r of rides.values()) r.copyLayer.style.display = 'none'; }
  }, true);
  addEventListener('resize', () => scheduleRows(60));
  setInterval(() => { decorateVitalRows(); layoutQuick(); }, 700);
})();
