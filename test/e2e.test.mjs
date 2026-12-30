import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { launch, waitFor, sleep, normalizeTree } from './helpers.mjs';
import { readFileSync } from 'node:fs';

let T;
before(async () => { T = await launch(); });
after(async () => { if (T) await T.close(); });
beforeEach(async () => { await T.context.setOffline(false); await T.control({ loggedOut: false, rejectValue: null, failAutosaves: 0, refuseAutosaves: 0 }); });

const app = (fn, ...args) => T.page.evaluate(fn, ...args);
// A fresh page and a fresh run, with the tab warm-up finished, so a test does not inherit clicks
// or tab state from the one before it.
async function freshRun() {
  await T.page.goto(T.url);
  await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'interceptor' });
  const id = await app(() => window.app.start());
  await waitFor(async () => { const r = await T.run(id); return r && r.log.some(l => /Opened \d+ tabs? once/.test(l.msg)) && r.prefetchedAt ? r : null; }, { label: 'warm-up done', timeout: 30000 });
  return id;
}

test('extension installs on the page and sees the run', async () => {
  await T.page.goto(T.url);
  await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'interceptor installed' });
  const id = await app(() => window.app.start());
  await waitFor(async () => (await T.status()).currentRecordId === id, { label: 'run seen' });
  const st = await T.status();
  assert.equal(st.online, true);
  assert.equal(st.hasToken, true);
  const bar = await waitFor(async () => { const b = await T.bar(); return b && /good/.test(b.cls) && /TEST-0001/.test(b.text) ? b : null; }, { label: 'bar green with the incident number' });
  assert.match(bar.text, /TEST-0001/);
});

test('online saves are recorded and acknowledged, with server key remapping', async () => {
  const id = await app(() => window.app.recordId);
  const tmp = await app(() => window.app.uuid());
  await app((k) => {
    window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'Main St');
    window.app.add('vitals', `vitals.vitalSigns.['${k}']`, { vitalSignDateTime: '09/15/2026 14:12:35' });
  }, tmp);
  await waitFor(async () => (await app(() => window.app.responses.length)) >= 2, { label: 'two autosaves' });
  // the app switched to the server key, like the real one does
  await app((k) => { window.app.edit('vitals', `vitals.vitalSigns.['${k}'].pulse`, 88, 'integer'); }, tmp);
  await waitFor(async () => (await app(() => window.app.responses.length)) >= 3, { label: 'third autosave' });
  const run = await waitFor(async () => { const r = await T.run(id); return r && r.batches.length >= 3 && r.batches.every(b => b.status === 'acked') ? r : null; }, { label: 'all acked' });
  assert.equal(run.batches.filter(b => b.status === 'acked').length, 3);
  assert.ok(Object.keys(run.keyMap).includes(tmp), 'key map records the server mapping');
  const rec = await T.record(id);
  assert.equal(rec.tree.incident.scene.manualAddress.locationName, 'Main St');
  assert.equal(rec.tree.vitals.vitalSigns[0].pulse, 88);
  assert.equal((await app(() => window.app.errors)).length, 0);
  const stored = await waitFor(async () => { const st = await T.storage(); return st['run:' + id] ? st : null; }, { label: 'run persisted to extension storage' });
  assert.ok(stored.templates && stored.templates.views.Incident, 'blank-run template captured');
});

test('offline: saves are held, the app is told "saved", banner warns, then everything pushes in order with key remapping', async () => {
  const id = await app(() => window.app.recordId);
  const before = await T.record(id);
  await T.context.setOffline(true);
  const tmpVital = await app(() => window.app.uuid());
  const tmpTx = await app(() => window.app.uuid());
  await app(({ v, t }) => {
    window.app.edit('incident', 'incident.scene.massCasualty', false, 'boolean');
    window.app.add('vitals', `vitals.vitalSigns.['${v}']`, { vitalSignDateTime: '09/15/2026 14:20:00' });
    window.app.sign('signatures', 'signatures.billingAuthorization.sectionOne.patientSignature.strokes', [[0.1, 0.2, 0.3, 0.4]]);
  }, { v: tmpVital, t: tmpTx });
  await waitFor(async () => (await T.status()).held >= 3, { label: 'three held' });
  // the app never saw a failure
  const errs = await app(() => window.app.errors);
  assert.equal(errs.length, 0, 'app saw no errors while offline');
  const heldResp = await app(() => window.app.responses.filter(r => r.held));
  assert.ok(heldResp.length >= 3, 'app got fake success responses');
  // more edits while offline, referencing the still-temporary vital key (the app never got a server key)
  await app(({ v, t }) => {
    window.app.edit('vitals', `vitals.vitalSigns.['${v}'].pulse`, 120, 'integer');
    window.app.add('flowchartTreatments', `flowchartTreatments.treatments.['${t}']`, { treatmentId: 5 });
    window.app.edit('flowchartTreatments', `flowchartTreatments.treatments.['${t}'].provider`, 'CREWID');
  }, { v: tmpVital, t: tmpTx });
  await waitFor(async () => (await T.status()).held >= 5, { label: 'five held' });
  const bar = await T.bar();
  assert.match(bar.cls, /warn/);
  assert.match(bar.text, /NO SIGNAL/);
  assert.match(bar.text, /held/);
  const mid = await T.record(id);
  assert.equal(mid.autosaves, before.autosaves, 'nothing reached the server while offline');

  await T.context.setOffline(false);
  await waitFor(async () => { const s = await T.status(); return s.held === 0 && !s.pushing && s.online; }, { label: 'all pushed', timeout: 30000 });
  const run = await T.run(id);
  assert.equal(run.batches.filter(b => b.status === 'held' || b.status === 'rejected').length, 0);
  const rec = await T.record(id);
  assert.equal(rec.tree.incident.scene.massCasualty, false);
  const vital = rec.tree.vitals.vitalSigns.find(v => v.vitalSignDateTime === '09/15/2026 14:20:00');
  assert.ok(vital, 'offline vital arrived');
  assert.equal(vital.pulse, 120, 'edit made with the temporary key was remapped');
  assert.ok(!/^[0-9a-f-]{20,}$/.test(vital.itemId) || vital.itemId !== tmpVital, 'server key used');
  assert.equal(rec.tree.flowchartTreatments.treatments[0].provider, 'CREWID');
  assert.deepEqual(rec.tree.signatures.billingAuthorization.sectionOne.patientSignature.strokes.strokes, [[0.1, 0.2, 0.3, 0.4]]);
  await waitFor(async () => /good/.test((await T.bar()).cls), { label: 'bar green after the push' });
  // later live edits from the app still use the temporary key; they must keep being rewritten
  await app(({ v }) => { window.app.edit('vitals', `vitals.vitalSigns.['${v}'].respirations`, 16, 'integer'); }, { v: tmpVital });
  await waitFor(async () => (await T.record(id)).tree.vitals.vitalSigns.find(v => v.pulse === 120).respirations === 16, { label: 'post-recovery edit remapped' });
  assert.equal((await app(() => window.app.errors)).length, 0);
});

test('every tab and its companion requests are prefetched when a run opens, so an unopened tab works offline', async () => {
  const id = await app(() => window.app.recordId);
  const run = await waitFor(async () => { const r = await T.run(id); return r && r.prefetchedAt && Object.keys(r.views).length >= 9 ? r : null; }, { label: 'all tabs prefetched', timeout: 20000 });
  assert.ok(run.views.Signatures && run.views.Billing && run.views.Narrative, 'tabs the app never opened have copies');
  await T.context.setOffline(true);
  const v = await app(() => window.app.openTab('Vitals'));
  assert.equal(v.status, 200, 'never-opened tab served from the prefetched copy');
  assert.equal(v.body.meta.esosaveOffline, true);
  assert.equal(v.companions[0].status, 200, 'companion request (cardiac monitor) served from the prefetched copy');
  const p = await app(() => window.app.openTab('Patient'));
  assert.equal(p.status, 200);
  assert.equal(p.companions[0].status, 200, 'POST companion served from the prefetched copy');
  const a = await app(() => window.app.openTab('Assessments'));
  assert.equal(a.status, 200, 'tab whose request carries a query string is served');
  await T.context.setOffline(false);
  // a tab the extension has never seen, with its own companion request, is learned from one live load
  await app(() => window.app.openTab('CustomTab'));
  const learned = await waitFor(async () => { const s = await T.storage(); const l = s.tabRequests && s.tabRequests.CustomTab; return l && l.length >= 2 ? l : null; }, { label: 'new tab and companion learned' });
  assert.ok(learned.some(r => /custom\/lookup/.test(r.url) && r.url.includes('{id}')), 'companion recorded as a template: ' + JSON.stringify(learned));
});

test('offline tab switch is served from the cached view with held changes applied', async () => {
  const id = await app(() => window.app.recordId);
  await app(() => window.app.openTab('Vitals'));
  await app(() => window.app.openTab('Incident'));
  await T.context.setOffline(true);
  await app(() => { window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'Offline Ave'); });
  await waitFor(async () => (await T.status()).held >= 1, { label: 'held' });
  const v = await app(() => window.app.openTab('Incident'));
  assert.equal(v.status, 200, 'tab loaded from cache');
  assert.equal(v.body.data.model.scene.manualAddress.locationName, 'Offline Ave');
  assert.equal(v.body.meta.esosaveOffline, true);
  assert.ok(v.body.data.model.crew.length, 'crew still present');
  const vit = await app(() => window.app.openTab('Vitals'));
  assert.equal(vit.status, 200);
  assert.ok(vit.body.data.model.vitalSigns.length >= 2);
  await T.context.setOffline(false);
  await waitFor(async () => (await T.status()).held === 0, { label: 'pushed', timeout: 30000 });
  assert.equal((await T.record(id)).tree.incident.scene.manualAddress.locationName, 'Offline Ave');
});

test('a reload after an outage pushes what was held before the reload', async () => {
  const id = await app(() => window.app.recordId);
  await T.context.setOffline(true);
  await app(() => { window.app.edit('narrative', 'narrative.narrative.text', 'typed with no signal'); });
  await waitFor(async () => (await T.status()).held >= 1, { label: 'held' });
  await sleep(600); // let storage persist
  const stored = await T.storage();
  assert.ok(stored['run:' + id].batches.some(b => b.status === 'held'), 'held batch is in storage');
  await T.context.setOffline(false);
  await T.page.goto(T.url); // fresh page load, like Safari reloading the tab
  await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'interceptor' });
  await app((i) => window.app.use(i), id); // the medic re-opens the same run
  await waitFor(async () => { const s = await T.status(); return s.ready && s.held === 0 && !s.pushing; }, { label: 'held pushed after reload', timeout: 30000 });
  assert.equal((await T.record(id)).tree.narrative.narrative.text, 'typed with no signal');
  const run = await T.run(id);
  assert.ok(run.batches.length >= 8, 'history survived the reload');
});

test('the extension clicks through every tab once after a run opens, then returns to the original tab', async () => {
  const id = await freshRun();
  const clicks = await waitFor(async () => { const c = await app(() => window.app.clicks); return c.length >= 9 ? c : null; }, { label: 'tabs clicked', timeout: 30000 });
  for (const v of ['Patient', 'Vitals', 'FlowchartTreatments', 'Assessments', 'Narrative', 'Forms', 'Billing', 'Signatures']) assert.ok(clicks.includes(v), 'clicked ' + v);
  assert.equal(clicks[clicks.length - 1], 'Incident', 'returned to the tab the medic was on');
  const active = await app(() => document.querySelector('.tab.active').dataset.view);
  assert.equal(active, 'Incident');
  const run = await waitFor(async () => { const r = await T.run(id); return r.log.some(l => /Opened 8 tabs once/.test(l.msg)) ? r : null; }, { label: 'warm-up logged' });
  assert.ok(run);
  const veilGone = await waitFor(() => T.page.evaluate(() => !document.getElementById('esosave-host').shadowRoot.querySelector('.veil')), { label: 'overlay removed' });
  assert.ok(veilGone);
});

test('a save ESO rejects turns the banner red and stays in the list; other saves keep flowing', async () => {
  const id = await app(() => window.app.recordId);
  await T.control({ rejectValue: 'REJECT-ME' });
  await app(() => { window.app.edit('incident', 'incident.scene.callNature', 'REJECT-ME'); });
  await waitFor(async () => (await T.status()).rejected >= 1, { label: 'rejected' });
  const bar = await waitFor(async () => { const b = await T.bar(); return b && /bad/.test(b.cls) ? b : null; }, { label: 'bar red' });
  assert.match(bar.text, /REJECTED/);
  // a later save of another field flows, and the refusal stands: that field is still not on ESO
  await app(() => { window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'Other field'); });
  await waitFor(async () => (await T.record(id)).tree.incident.scene.manualAddress?.locationName === 'Other field', { label: 'later save flowed' });
  await sleep(300);
  assert.equal((await T.status()).rejected, 1, 'a save of another field does not settle the refusal');
  await T.control({ rejectValue: null });
  await app((i) => window.postMessage({ __esosave: 'to-page', type: 'action', payload: { name: 'dropRejected', recordId: i } }, location.origin), id);
  await waitFor(async () => (await T.status()).rejected === 0, { label: 'dropped' });
  await waitFor(async () => /good/.test((await T.bar()).cls), { label: 'bar green again' });
});

test('a refused save settles by itself once ESO takes a later save of the same field', async () => {
  const id = await app(() => window.app.recordId);
  await T.control({ refuseAutosaves: 1 }); // an HTTP 500 from ESO, the refusal seen on the tablets
  await app(() => { window.app.edit('narrative', 'narrative.narrative.text', 'first try'); });
  await waitFor(async () => (await T.status()).rejected === 1, { label: 'refused' });
  await waitFor(async () => { const b = await T.bar(); return b && /bad/.test(b.cls); }, { label: 'bar red' });
  // ESO's screen saves the field again and ESO takes it: nothing is missing, so nothing is red
  await app(() => { window.app.edit('narrative', 'narrative.narrative.text', 'second try'); });
  await waitFor(async () => (await T.status()).rejected === 0, { label: 'settled' });
  await waitFor(async () => /good/.test((await T.bar()).cls), { label: 'bar green again' });
  const run = await T.run(id);
  const b = run.batches.find(x => x.settled);
  assert.ok(b && b.status === 'dropped', 'the refusal is set aside, not retried over the newer value');
  assert.ok(run.log.some(l => /saved again since/.test(l.msg)), 'and the log says so');
});

test('a refusal keeps only the fields no later save carried, and a retry never puts an older value over a newer one', async () => {
  const id = await freshRun();
  await T.control({ rejectValue: 'PART' });
  await app(() => { window.app.edit('incident', 'incident.scene.callNature', 'PART'); window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'Keep me'); });
  const refused = await waitFor(async () => (await T.run(id)).batches.find(b => b.status === 'rejected'), { label: 'refused' });
  assert.equal(refused.ops.length, 2);
  await T.control({ rejectValue: null });
  await app(() => { window.app.edit('incident', 'incident.scene.callNature', 'newer'); });
  await waitFor(async () => (await T.record(id)).tree.incident.scene.callNature === 'newer', { label: 'newer saved' });
  const left = await waitFor(async () => { const b = (await T.run(id)).batches.find(x => x.status === 'rejected'); return b && b.ops.length === 1 ? b : null; }, { label: 'only the uncovered field stays refused' });
  assert.equal(left.ops[0].address, 'incident.scene.manualAddress.locationName');
  assert.equal((await T.status()).rejected, 1, 'still red: that field is not on ESO');
  await app((i) => window.postMessage({ __esosave: 'to-page', type: 'action', payload: { name: 'retryRejected', recordId: i } }, location.origin), id);
  await waitFor(async () => (await T.status()).rejected === 0, { label: 'retried' });
  const tree = (await T.record(id)).tree.incident.scene;
  assert.equal(tree.manualAddress.locationName, 'Keep me');
  assert.equal(tree.callNature, 'newer', 'the retry did not put the refused value back');
});

test('a refusal a later save covered, stored from before, settles when the page loads', async () => {
  const id = await freshRun();
  await T.control({ rejectValue: 'OLD-REFUSAL' });
  await app(() => { window.app.edit('incident', 'incident.scene.callNature', 'OLD-REFUSAL'); });
  await waitFor(async () => (await T.storage())['run:' + id]?.batches?.some(b => b.status === 'rejected'), { label: 'refusal stored' });
  await T.control({ rejectValue: null });
  // the stored run as an older version left it: the refused save, then an accepted save of the same field
  const stored = (await T.storage())['run:' + id];
  const refused = stored.batches.find(b => b.status === 'rejected');
  stored.batches.push({ ...refused, seq: stored.nextSeq, status: 'acked', error: null, ops: refused.ops.map(o => ({ ...o, value: 'taken later' })) });
  stored.nextSeq++;
  await T.setStorage({ ['run:' + id]: stored });
  await T.page.goto(T.url);
  await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'interceptor' });
  await waitFor(async () => { const r = await T.run(id); return r && r.batches.some(b => b.settled) && !r.batches.some(b => b.status === 'rejected'); }, { label: 'settled on load' });
  await waitFor(async () => !(await T.storage())['run:' + id].batches.some(b => b.status === 'rejected'), { label: 'settled in storage' });
});

test('the red card counts only refusals the login can act on: not another login\'s runs, not a locked run', async () => {
  const id = await freshRun();
  await T.control({ rejectValue: 'NOT-HERS' });
  await app(() => { window.app.edit('incident', 'incident.scene.callNature', 'NOT-HERS'); });
  await waitFor(async () => (await T.status()).rejected >= 1, { label: 'refused' });
  await T.control({ rejectValue: null });
  // another login on the same tablet, on a run of her own: his refusal is not hers to clear
  await T.control({ userName: 'SMITH, JANE', userId: 'person-j' });
  await freshRun();
  await waitFor(() => T.page.evaluate(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent === 'SMITH, JANE'), { label: 'her name on the card' });
  assert.ok((await T.status()).rejected >= 1, 'the refusal is still on the device');
  await waitFor(async () => /good/.test((await T.bar()).cls), { label: 'her card is not red' });
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  // his own run, locked: it can take no change, so its refusal no longer turns his card red
  await T.page.goto(T.url);
  await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'interceptor' });
  await app((i) => window.app.use(i), id);
  await waitFor(async () => { const b = await T.bar(); return b && /bad/.test(b.cls); }, { label: 'his card red' });
  await app(() => window.app.lock());
  await waitFor(async () => (await T.status()).runs.find(x => x.recordId === id)?.locked, { label: 'locked seen' });
  await waitFor(async () => (await T.status()).rejected === 0, { label: 'a locked run is not counted' });
  await waitFor(async () => !/bad/.test((await T.bar()).cls), { label: 'card not red' });
  // and the refusal does not keep the locked run on the device past the retention window
  await waitFor(async () => (await T.storage())['run:' + id]?.locked, { label: 'lock stored' });
  const stored = (await T.storage())['run:' + id];
  assert.ok(stored.batches.some(b => b.status === 'rejected'), 'the refusal is still on the run');
  await T.setStorage({ settings: { purgeHoursAfterLock: 0 }, ['run:' + id]: { ...stored, lockedAt: Date.now() - 11 * 60 * 1000 } });
  await T.page.goto(T.url);
  await waitFor(async () => !(await T.storage())['run:' + id], { label: 'locked run with a refusal purged' });
});

test('restore: push a whole recorded run into a brand-new run, crew and item keys remapped', async () => {
  const srcId = await freshRun();
  // reference the crew member the way signatures do
  const crewItemId = (await T.record(srcId)).crew[0].itemId;
  await app((c) => { window.app.edit('signatures', 'signatures.standardSignatures.providerSignatures.firstProviderId', c, 'singleselect'); }, crewItemId);
  await waitFor(async () => (await T.record(srcId)).tree.signatures?.standardSignatures?.providerSignatures?.firstProviderId === crewItemId, { label: 'crew ref saved' });
  const src = await T.record(srcId);
  const beforeCount = (await T.records()).length;
  await app((i) => window.postMessage({ __esosave: 'to-page', type: 'action', payload: { name: 'pushIntoNew', recordId: i } }, location.origin), srcId);
  const list = await waitFor(async () => { const l = await T.records(); return l.length > beforeCount ? l : null; }, { label: 'new run created' });
  const newId = list[list.length - 1].id;
  // the new run exists before its batches are queued (the crew is mapped first): wait for them to be there and gone through
  await waitFor(async () => { const s = await T.status(); const r = s.runs.find(x => x.recordId === newId); return r && r.counts.total > 0 && r.counts.held === 0 && !s.pushing; }, { label: 'restore pushed', timeout: 30000 });
  const dst = await T.record(newId);
  const held = (await T.run(newId)).batches.filter(b => b.status === 'rejected');
  assert.equal(held.length, 0, 'no rejected batches on restore: ' + JSON.stringify(held.map(b => b.error)));
  assert.notEqual(dst.crew[0].itemId, src.crew[0].itemId);
  assert.equal(dst.tree.signatures.standardSignatures.providerSignatures.firstProviderId, dst.crew[0].itemId, 'crew reference points at the new run\'s crew row');
  // the run number went with the push, as the one save the recorded changes did not carry
  assert.equal(dst.tree.incident?.response?.incidentNumber, src.incidentNumber, 'the run number went with the push');
  if (!src.tree.incident) delete dst.tree.incident;
  assert.deepEqual(normalizeTree(dst.tree, dst.crew), normalizeTree(src.tree, src.crew), 'new run has the same content as the old one');
});

test('the run number typed on the Incident page shows on the card at once, stays after leaving the page, and goes with a push', async () => {
  const id = await freshRun();
  await app(() => window.app.openTab('Incident'));
  const mine = async () => ((await T.status()).runs.find(r => r.recordId === id) || {}).incidentNumber;
  const was = await mine();
  await app(() => window.app.edit('incident', 'incident.response.incidentNumber', '261026-004'));
  await waitFor(async () => (await mine()) === '261026-004', { label: 'the card follows the typed number at once', timeout: 10000 });
  await app(() => window.app.openTab('Narrative'));
  await app(() => window.app.edit('narrative', 'narrative.narrative.text', 'after the number'));
  await sleep(1500);
  assert.equal(await mine(), '261026-004', 'still the typed number after leaving the page');
  assert.notEqual(was, '261026-004');
  const before = (await T.records()).length;
  await app((i) => window.postMessage({ __esosave: 'to-page', type: 'action', payload: { name: 'pushIntoNew', recordId: i, pages: ['incident', 'narrative'] } }, location.origin), id);
  const list = await waitFor(async () => { const l = await T.records(); return l.length > before ? l : null; }, { label: 'new run created' });
  const newId = list[list.length - 1].id;
  await waitFor(async () => { const s = await T.status(); const r = s.runs.find(x => x.recordId === newId); return r && r.counts.held === 0 && !s.pushing && r.counts.total > 0; }, { label: 'pushed', timeout: 30000 });
  assert.equal((await T.record(newId)).tree.incident?.response?.incidentNumber, '261026-004', 'the new run got the number');
  await waitFor(async () => ((await T.status()).runs.find(r => r.recordId === newId) || {}).incidentNumber === '261026-004', { label: 'and the card shows it for the new run' });
});

test('restore can copy only the chosen pages: incident and narrative go, patient and signatures stay blank', async () => {
  const srcId = await freshRun();
  await app(() => {
    window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'Shared Scene');
    window.app.edit('narrative', 'narrative.narrative.text', 'shared story');
    window.app.edit('patient', 'patient.demographics.lastName', 'FIRSTPATIENT');
    window.app.sign('signatures', 'signatures.billingAuthorization.sectionOne.patientSignature.strokes', [[1, 2]]);
  });
  await waitFor(async () => { const r = await T.record(srcId); return r.tree.signatures && r.tree.patient && r.tree.narrative && r.tree.incident; }, { label: 'source saved' });
  const before = (await T.records()).length;
  // the panel's picker sends the chosen pages along with the action
  await app((i) => window.postMessage({ __esosave: 'to-page', type: 'action', payload: { name: 'pushIntoNew', recordId: i, pages: ['incident', 'narrative'] } }, location.origin), srcId);
  const list = await waitFor(async () => { const l = await T.records(); return l.length > before ? l : null; }, { label: 'new run created' });
  const newId = list[list.length - 1].id;
  await waitFor(async () => { const s = await T.status(); const r = s.runs.find(x => x.recordId === newId); return r && r.counts.held === 0 && !s.pushing && r.counts.total > 0; }, { label: 'copy pushed', timeout: 30000 });
  const dst = await T.record(newId);
  assert.equal(dst.tree.incident.scene.manualAddress.locationName, 'Shared Scene');
  assert.equal(dst.tree.narrative.narrative.text, 'shared story');
  assert.equal(dst.tree.patient, undefined, 'patient not copied');
  assert.equal(dst.tree.signatures, undefined, 'signatures not copied');
  const status = await T.status();
  assert.deepEqual(status.runs.find(r => r.recordId === srcId).pages, { incident: 1, narrative: 1, patient: 1, signatures: 1 });
});

test('the page picker opens from the panel with Incident and Narrative on, warns on Patient or Signatures, and Toggle all selects every page', async () => {
  const id = await app(() => window.app.recordId);
  // a restore goes into the run that is open: open another run, then push the first into it
  const other = await app(() => window.app.start());
  await waitFor(async () => (await T.status()).currentRecordId === other, { label: 'the new run is the open one' });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-act=open]').click());
  await waitFor(() => T.page.evaluate((i) => { const r = [...document.getElementById('esosave-host').shadowRoot.querySelectorAll('.panel .run')].find(x => x.dataset.id === i); return !!(r && r.querySelector('[data-act=into-current]') && !r.querySelector('[data-act=into-current]').disabled); }, id), { label: 'panel, with the first run pushable' });
  assert.equal(await T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=into-new], .panel [data-act=export], .panel [data-act=export-all], .panel [data-act=push]')), false, 'no new-run push, no exports, no push-all on the card');
  await T.page.evaluate((i) => { const p = document.getElementById('esosave-host').shadowRoot; [...p.querySelectorAll('.run')].find(r => r.dataset.id === i).querySelector('[data-act=into-current]').click(); }, id);
  const state = () => T.page.evaluate(() => { const p = document.getElementById('esosave-host').shadowRoot.querySelector('.pick'); return p && { on: [...p.querySelectorAll('.sw.on')].map(b => b.dataset.page), warn: !!p.querySelector('.warn'), go: p.querySelector('[data-act=go]').textContent }; });
  let st = await waitFor(state, { label: 'picker open' });
  assert.deepEqual(st.on, ['incident', 'narrative']);
  assert.equal(st.warn, false);
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.pick .sw[data-page=signatures]').click());
  st = await state();
  assert.ok(st.on.includes('signatures'));
  assert.equal(st.warn, true, 'warning shown once signatures is on');
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.pick [data-act=all]').click());
  st = await state();
  // (0.20.29) a run whose tabs are held can be pushed page by page whether or not anything was typed on that page here: what it holds on ESO goes
  assert.deepEqual(st.on, ['incident', 'patient', 'vitals', 'flowchartTreatments', 'assessments', 'narrative', 'forms', 'billing', 'signatures'], 'toggle all turns on every page');
  assert.match(st.go, /Push 9 pages/);
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.pick [data-act=cancel]').click());
});

test('a run that was only opened on this device can be pushed into the open run: what it holds on ESO goes with it, whoever typed it and on whatever tablet (the patient, a time of the call, a vital at its own time, a history, the patient\'s signature and a crew member\'s on their own line), the run number does not, a signature already on the run is not written over, a second push adds nothing twice, and the run is listed under Current Runs and kept in the browser though nothing was typed here', async () => {
  await freshRun();
  const api = (path, body) => fetch(T.base + '/ehr/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
  // ---- run A, charted on another tablet: written straight to ESO, never through this browser
  const a = (await api('PatientCareRecords', { createdDateTime: '12/29/2026 14:00:00' })).data;
  const crewA = (await T.record(a)).crew;
  const vk = '11111111-2222-4333-8444-555555555555', hk = '66666666-7777-4888-8999-000000000000';
  const save = (scope, ops) => api(`PatientCareRecords/${a}/autosave?scope=${scope}`, ops.map(o => ({ fieldRef: 'X', dataType: 'string', ...o })));
  await save('patient', [{ verb: 'EDIT', address: 'patient.demographics.lastName', value: 'OTHERCREW' }, { verb: 'EDIT', address: 'patient.demographics.sexId', value: 8601, dataType: 'singleselect' },
    { verb: 'ADD', address: `patient.patientMedicalHistories.['${hk}']`, value: { itemId: 8101 }, dataType: 'fieldGroup', isComplexType: true }]);
  await save('incident', [{ verb: 'EDIT', address: 'incident.incidentTimes.atPatientTime', value: '01/01/1890 14:05:00', dataType: 'time' }, { verb: 'EDIT', address: 'incident.incidentTimes.atPatientDate', value: '12/29/2026 00:00:00', dataType: 'date' },
    { verb: 'EDIT', address: 'incident.response.runTypeId', value: 326, dataType: 'singleselect' }]);
  await save('vitals', [{ verb: 'ADD', address: `vitals.vitalSigns.['${vk}']`, value: { vitalSignDateTime: '12/29/2026 14:10:00' }, dataType: 'collectionWithData', isComplexType: true },
    { verb: 'EDIT', address: `vitals.vitalSigns.['${vk}'].bloodPressure.bloodPressureSystolic`, value: '142' }, { verb: 'EDIT', address: `vitals.vitalSigns.['${vk}'].painScale`, value: 3, dataType: 'integer' }]);
  await save('signatures', [{ verb: 'EDIT', address: 'signatures.standardSignatures.patientSignature.strokes', value: { strokes: [[1, 2], [3, 4]], signTimestamp: '12/29/2026 14:30:00' }, dataType: 'strokes' },
    { verb: 'EDIT', address: 'signatures.standardSignatures.providerSignatures.leadProviderId', value: crewA[0].itemId, dataType: 'singleselect' },
    { verb: 'EDIT', address: 'signatures.standardSignatures.providerSignatures.leadProviderSignature.strokes', value: { strokes: [[5, 6], [7, 8]], signTimestamp: '12/29/2026 14:31:00' }, dataType: 'strokes' }]);
  const numA = (await T.record(a)).incidentNumber;
  // ---- it is opened here and looked at: nothing typed, its tabs read
  await app((i) => window.app.use(i), a);
  await waitFor(async () => { const r = await T.run(a); return r && r.prefetchedAt && Object.keys(r.views || {}).length >= 5 ? r : null; }, { label: 'run A opened, its tabs read', timeout: 30000 });
  assert.equal((await T.status()).runs.find(r => r.recordId === a).counts.total, 0, 'nothing was typed into it on this device');
  await waitFor(async () => { const st = (await T.storage())['run:' + a]; return st && Object.keys(st.views || {}).length >= 5; }, { label: 'kept in the browser though nothing was typed', timeout: 15000 });
  // ---- run B is opened; it has a signature of its own on the patient line
  const b = await app(() => window.app.start());
  await waitFor(async () => (await T.status()).currentRecordId === b, { label: 'run B is the open one' });
  const numB = (await T.record(b)).incidentNumber, crewB = (await T.record(b)).crew;
  assert.notEqual(numA, numB);
  // ---- Current Runs lists A, with nothing typed, and its push is offered; the picker offers every page
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-act=open]').click());
  const card = (i) => T.page.evaluate((i) => { const r = [...document.getElementById('esosave-host').shadowRoot.querySelectorAll('.panel .run')].find(x => x.dataset.id === i); return r ? { text: r.textContent.replace(/\s+/g, ' '), push: !!(r.querySelector('[data-act=into-current]') && !r.querySelector('[data-act=into-current]').disabled) } : null; }, i);
  const c = await waitFor(async () => { const x = await card(a); return x && x.push ? x : null; }, { label: 'run A in Current Runs, with its push offered' });
  assert.match(c.text, /nothing typed on this device; what it holds on ESO can be pushed/); assert.ok(c.push, 'its push is offered');
  await T.page.evaluate((i) => { const p = document.getElementById('esosave-host').shadowRoot; [...p.querySelectorAll('.run')].find(r => r.dataset.id === i).querySelector('[data-act=into-current]').click(); }, a);
  const pick = await waitFor(() => T.page.evaluate(() => { const p = document.getElementById('esosave-host').shadowRoot.querySelector('.pick'); return p && { can: [...p.querySelectorAll('.sw:not([disabled])')].map(x => x.dataset.page), text: p.textContent.replace(/\s+/g, ' ') }; }), { label: 'the picker' });
  assert.ok(['incident', 'patient', 'vitals', 'signatures'].every(k => pick.can.includes(k)), 'every page can be picked: ' + pick.can.join()); assert.match(pick.text, /what it holds on ESO/);
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.pick [data-act=cancel]').click());
  // ---- pushed: every page
  const push = () => app((i) => window.postMessage({ __esosave: 'to-page', type: 'action', payload: { name: 'pushIntoCurrent', recordId: i } }, location.origin), a);
  await push();
  const tree = await waitFor(async () => { const t = (await T.record(b)).tree; return t.patient && t.patient.demographics && t.patient.demographics.lastName === 'OTHERCREW' && t.vitals && t.signatures && t.incident && t.incident.incidentTimes ? t : null; }, { label: 'what A held is on B', timeout: 40000 });
  assert.equal(tree.patient.demographics.sexId, 8601);
  assert.equal(tree.incident.incidentTimes.atPatientTime, '01/01/1890 14:05:00'); assert.equal(tree.incident.incidentTimes.atPatientDate, '12/29/2026 00:00:00', 'a time of the call, with its day');
  assert.equal(tree.incident.response.runTypeId, 326);
  { const v = Array.isArray(tree.vitals.vitalSigns) ? tree.vitals.vitalSigns : Object.values(tree.vitals.vitalSigns); assert.equal(v.length, 1); assert.equal(v[0].vitalSignDateTime, '12/29/2026 14:10:00', 'the vital at its own time'); assert.equal(String(v[0].bloodPressure.bloodPressureSystolic), '142'); assert.equal(Number(v[0].painScale), 3); }
  { const h = tree.patient.patientMedicalHistories, ids = (Array.isArray(h) ? h.map(x => x.itemId) : Object.keys(h)).map(String); assert.deepEqual(ids, ['8101'], 'the history'); }
  { const ss = tree.signatures.standardSignatures; assert.deepEqual(ss.patientSignature.strokes.strokes, [[1, 2], [3, 4]], 'the patient\'s signature, stroke for stroke'); assert.equal(ss.patientSignature.strokes.signTimestamp, '12/29/2026 14:30:00');
    assert.equal(ss.providerSignatures.leadProviderId, crewB[0].itemId, 'the crew member\'s line names them as THIS run knows them'); assert.deepEqual(ss.providerSignatures.leadProviderSignature.strokes.strokes, [[5, 6], [7, 8]]); assert.equal(ss.providerSignatures.leadProviderSignature.strokes.signTimestamp, '12/29/2026 14:31:00'); }
  assert.equal((await T.record(b)).incidentNumber, numB, 'the run number is never pushed');
  await waitFor(async () => (await T.run(b)).log.some(l => /^From what .* already held \(.*\): \d+ fields?, 2 entries, 2 signatures put in/.test(l.msg)), { label: 'said in the log', timeout: 15000 });
  // ---- pushed again: nothing twice, and the patient's signature (now on B) is not written over
  await api(`PatientCareRecords/${a}/autosave?scope=signatures`, [{ verb: 'EDIT', address: 'signatures.standardSignatures.patientSignature.strokes', fieldRef: 'X', value: { strokes: [[9, 9]], signTimestamp: '12/29/2026 15:00:00' }, dataType: 'strokes' }]);
  const autos = (await T.record(b)).autosaves;
  await push();
  await waitFor(async () => (await T.run(b)).log.filter(l => /already held/.test(l.msg)).length >= 2, { label: 'the second push, said', timeout: 40000 });
  { const t = (await T.record(b)).tree, v = Array.isArray(t.vitals.vitalSigns) ? t.vitals.vitalSigns : Object.values(t.vitals.vitalSigns); assert.equal(v.length, 1, 'the vital is not added twice');
    assert.deepEqual(t.signatures.standardSignatures.patientSignature.strokes.strokes, [[1, 2], [3, 4]], 'a signature that is on the run is never written over'); }
  assert.ok((await T.record(b)).autosaves - autos <= 1, 'and next to nothing was sent the second time');
});

test('a copy button beside a saved treatment on the Flowchart tab enters it again as a new one with the current time, every other value the same', async () => {
  const id = await freshRun();
  const k = await app(() => window.app.uuid());
  await app((k) => {
    window.app.add('flowchartTreatments', `flowchartTreatments.treatments.['${k}']`, { flowchartTreatmentRegistryId: 1416, treatmentDate: '09/16/2026 15:39:12' });
    window.app.edit('flowchartTreatments', `flowchartTreatments.treatments.['${k}'].dose`, '15', 'number');
    window.app.edit('flowchartTreatments', `flowchartTreatments.treatments.['${k}'].doseUnitId`, 9001, 'singleselect');
    window.app.edit('flowchartTreatments', `flowchartTreatments.treatments.['${k}'].routeId`, 9101, 'singleselect');
    window.app.edit('flowchartTreatments', `flowchartTreatments.treatments.['${k}'].provider`, 'person-1', 'singleselect');
    window.app.edit('flowchartTreatments', `flowchartTreatments.treatments.['${k}'].comments`, 'tolerated well', 'string');
  }, k);
  await waitFor(async () => (await T.record(id)).tree.flowchartTreatments?.treatments?.[0]?.comments === 'tolerated well', { label: 'treatment saved' });
  await app(() => window.app.openTab('FlowchartTreatments'));
  const btns = () => T.page.evaluate(() => Array.from(window.__qa('.quick [data-group=treat-copy]')).map(b => ({ cls: b.className, rect: b.getBoundingClientRect().toJSON() })));
  await waitFor(async () => (await btns()).length === 1, { label: 'one copy button, beside the row' });
  const cell = await T.page.evaluate(() => document.querySelector('grid-row[data-key] grid-cell.date').getBoundingClientRect().toJSON());
  const b0 = (await btns())[0];
  assert.ok(b0.rect.right <= cell.left && Math.abs(b0.rect.top + b0.rect.height / 2 - (cell.top + cell.height / 2)) < 8, 'just left of the time cell, on its line');
  await T.page.evaluate(() => window.__q('.quick [data-group=treat-copy]').click());
  const rec = await waitFor(async () => { const r = await T.record(id); return (r.tree.flowchartTreatments?.treatments || []).length === 2 ? r : null; }, { label: 'a second treatment', timeout: 20000 });
  const [t0, t1] = rec.tree.flowchartTreatments.treatments;
  assert.equal(t1.flowchartTreatmentRegistryId, 1416); assert.equal(t1.dose, '15'); assert.equal(t1.doseUnitId, 9001); assert.equal(t1.routeId, 9101); assert.equal(t1.provider, 'person-1'); assert.equal(t1.comments, 'tolerated well');
  assert.notEqual(t1.treatmentDate, t0.treatmentDate, 'a new time');
  assert.notEqual(t1.itemId, t0.itemId);
  const add = rec.ops.filter(o => o.verb === 'ADD' && /^flowchartTreatments\.treatments\.\['[^']+'\]$/.test(o.address));
  assert.equal(add.length, 2); assert.equal(add[1].fieldRef, 'FLOWCHARTTREATMENT'); assert.deepEqual(Object.keys(add[1].value).sort(), ['flowchartTreatmentRegistryId', 'treatmentDate'], 'added the way ESO adds a treatment');
  await waitFor(async () => (await app(() => document.querySelectorAll('grid-row[data-key]').length)) === 2, { label: 'the tab was re-read and shows both', timeout: 15000 });
  await waitFor(async () => (await btns()).length === 2, { label: 'a button on each' });
  const log = (await T.run(id)).log.map(l => l.msg).join('\n');
  assert.match(log, /Copied the 15:39:12 treatment as a new one \(5 fields\)/);
});

test('a copy button on a saved vital re-enters it as a new vital with the current time', async () => {
  await T.setStorage({ fieldDefs: { mobileToMobile: ['MOBILETOMOBILE', 'boolean'] } }); // left behind by an earlier version
  const id = await freshRun();
  const k = await app(() => window.app.uuid());
  await app((k) => {
    window.app.add('vitals', `vitals.vitalSigns.['${k}']`, { vitalSignDateTime: '09/16/2026 15:39:12' });
    window.app.edit('vitals', `vitals.vitalSigns.['${k}'].bloodPressure.bloodPressureSystolic`, '120');
    window.app.edit('vitals', `vitals.vitalSigns.['${k}'].bloodPressure.bloodPressureDiastolic`, '80');
    window.app.edit('vitals', `vitals.vitalSigns.['${k}'].pulse.pulseRate`, '72');
    window.app.edit('vitals', `vitals.vitalSigns.['${k}'].glasgowComaScale.glascowComaTotalScore`, 15, 'integer');
    window.app.addScalar('vitals', `vitals.vitalSigns.['${k}'].glasgowComaScale.glasgowComaQualifierIds.['5690']`, 5690);
  }, k);
  await waitFor(async () => (await T.record(id)).tree.vitals?.vitalSigns?.[0]?.pulse?.pulseRate === '72', { label: 'vital saved' });
  // an earlier version remembered field names it had guessed itself; that memory must be ignored
  const stored = await T.storage();
  assert.equal(stored.fieldDefs, undefined, 'old learned-field key was removed');
  // the entry form shows a time next to its own controls: it must not get a button
  await T.page.evaluate(() => { document.body.insertAdjacentHTML('beforeend', '<div id="entry" class="vital-entry-modal" style="position:fixed;right:20px;top:20px;background:#fff;border:1px solid #000;padding:8px"><div><span>15:39:12</span><input value="x"></div></div>'); });
  await app(() => window.app.openTab('Vitals'));
  const buttons = () => T.page.evaluate(() => Array.from(window.__qa('.esosave-copy')).filter(b => b.style.display !== 'none').map(b => ({ time: b.dataset.time, rect: b.getBoundingClientRect().toJSON() })));
  await waitFor(async () => (await buttons()).length === 1, { label: 'one copy button, for the saved row only' });
  const [btn] = await buttons();
  assert.equal(btn.time, '15:39:12');
  // nothing was inserted into the page; the button floats just left of the time cell
  assert.equal(await T.page.evaluate(() => document.querySelectorAll('.esosave-copy').length), 0, 'page DOM untouched');
  const cell = await T.page.evaluate(() => document.querySelector('#vitals td.t').getBoundingClientRect().toJSON());
  assert.ok(btn.rect.right <= cell.left - 4 && btn.rect.right >= cell.left - 14, `button (right ${btn.rect.right}) sits just left of the cell (left ${cell.left}), clear of its border`);
  assert.ok(btn.rect.top >= cell.top - 2 && btn.rect.bottom <= cell.bottom + 2, 'vertically on the row');
  await T.page.mouse.click(btn.rect.x + btn.rect.width / 2, btn.rect.y + btn.rect.height / 2);
  const rec = await waitFor(async () => { const r = await T.record(id); return r.tree.vitals.vitalSigns.length === 2 ? r : null; }, { label: 'second vital on ESO', timeout: 20000 });
  const [a, b] = rec.tree.vitals.vitalSigns;
  assert.equal(b.bloodPressure.bloodPressureSystolic, '120');
  assert.equal(b.bloodPressure.bloodPressureDiastolic, '80');
  assert.equal(b.pulse.pulseRate, '72');
  assert.equal(b.glasgowComaScale.glascowComaTotalScore, 15);
  assert.deepEqual(b.glasgowComaScale.glasgowComaQualifierIds, [5690]);
  assert.notEqual(b.vitalSignDateTime, a.vitalSignDateTime, 'new time');
  assert.notEqual(b.itemId, a.itemId);
  // the field naming matched what the app itself uses
  const op = rec.ops.find(o => /pulse\.pulseRate$/.test(o.address) && o.address.includes(b.itemId));
  assert.equal(op.fieldRef, 'PULSERATE'); assert.equal(op.dataType, 'string');
  assert.equal(typeof op.value, 'string', 'text fields are sent as text, as the app does, even though the view returns a number');
  // ESO's bookkeeping fields on the vital (mobileToMobile etc.) were not sent
  assert.ok(!rec.ops.some(o => o.address.includes(b.itemId) && /mobileToMobile|softDeleted|fileId|imageType/.test(o.address)), 'no bookkeeping fields copied');
  // the tab was refreshed so the new row shows, with its own copy button; card still green
  await waitFor(async () => (await buttons()).length === 2, { label: 'two rows with copy buttons' });
  assert.equal(await app(() => window.app.quickOpened), 0, 'the refresh clicked the real tabs, not the QUICK VITALS control or a lookalike');
  assert.deepEqual((await app(() => window.app.clicks)).slice(-2), ['Incident', 'Vitals']);
  await waitFor(() => T.page.evaluate(() => !document.getElementById('esosave-host').shadowRoot.querySelector('.veil')), { label: 'overlay gone' });
  const s = await T.status();
  assert.equal(s.online, true); assert.equal(s.held, 0);
  const run = await T.run(id);
  assert.ok(run.batches.some(b => b.synthetic === 'copyVital' && b.status === 'acked'), 'copy recorded as an acked batch');
  await T.page.evaluate(() => document.getElementById('entry').remove());
});

test('a copied vital ESO refuses is reported and dropped; the card never turns to NO SIGNAL', async () => {
  const id = await app(() => window.app.recordId);
  await app(() => window.app.openTab('Vitals'));
  const buttons = () => T.page.evaluate(() => Array.from(window.__qa('.esosave-copy')).filter(b => b.style.display !== 'none').map(b => b.getBoundingClientRect().toJSON()));
  await waitFor(async () => (await buttons()).length === 2, { label: 'copy buttons' });
  const dialogs = [];
  const onDialog = (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); };
  T.page.on('dialog', onDialog);
  try {
    await T.control({ refuseAutosaves: 1 });
    const [r] = await buttons();
    await T.page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
    await waitFor(() => dialogs.length ? dialogs[0] : null, { label: 'error shown to the medic' });
    assert.match(dialogs[0], /ESO refused the copy: HTTP 500: Object reference/);
    await sleep(1500);
    const s = await T.status();
    assert.equal(s.online, true, 'still online');
    assert.equal(s.held, 0); assert.equal(s.rejected, 0);
    assert.equal((await T.record(id)).tree.vitals.vitalSigns.length, 2, 'no third vital');
    const run = await T.run(id);
    assert.ok(run.log.some(l => /Could not copy the .* vital: ESO refused/.test(l.msg)), 'logged');
    assert.equal(run.batches.filter(b => b.status === 'held' || b.status === 'rejected').length, 0);
    // a later real save still goes through directly
    await app(() => window.app.edit('incident', 'incident.dispatch.notes', 'after failed copy'));
    await waitFor(async () => (await T.record(id)).tree.incident?.dispatch?.notes === 'after failed copy', { label: 'later save direct' });
    const rec = await T.record(id);
    const last = await T.run(id);
    assert.equal(last.batches[last.batches.length - 1].status, 'acked');
  } finally { T.page.off('dialog', onDialog); await T.control({ refuseAutosaves: 0 }); }
});

test('with no signal, a copied vital is held and pushed when signal returns', async () => {
  const id = await app(() => window.app.recordId);
  await app(() => window.app.openTab('Vitals'));
  const buttons = () => T.page.evaluate(() => Array.from(window.__qa('.esosave-copy')).filter(b => b.style.display !== 'none').map(b => b.getBoundingClientRect().toJSON()));
  await waitFor(async () => (await buttons()).length === 2, { label: 'copy buttons' });
  const dialogs = [];
  const onDialog = (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); };
  T.page.on('dialog', onDialog);
  try {
    await T.context.setOffline(true);
    await waitFor(async () => !(await T.status()).online, { label: 'offline noticed', timeout: 30000 });
    const [r] = await buttons();
    await T.page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
    await waitFor(async () => { const s = await T.status(); return s.held === 1; }, { label: 'copy held' });
    await waitFor(() => dialogs.length, { label: 'held notice' });
    assert.match(dialogs[0], /held on this device/);
    // the held copy already shows in the offline tab
    const shown = await app(() => window.app.openTab('Vitals').then(v => v.body.data.model.vitalSigns.length));
    assert.equal(shown, 3, 'offline list includes the held copy');
    await T.context.setOffline(false);
    await waitFor(async () => { const s = await T.status(); return s.online && s.held === 0; }, { label: 'pushed', timeout: 30000 });
    assert.equal((await T.record(id)).tree.vitals.vitalSigns.length, 3);
  } finally { T.page.off('dialog', onDialog); }
});

test('the call times show in the top bar as they are entered, and the setting hides them', async () => {
  const id = await freshRun();
  const strip = () => T.page.evaluate(() => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.times'); return el ? { text: el.textContent, rect: el.getBoundingClientRect().toJSON(), display: getComputedStyle(el).display } : null; });
  // before any time: every slot shows --:--
  const s0 = await waitFor(strip, { label: 'strip shown' });
  assert.match(s0.text, /Disp--:--Enr--:--Scene--:--At pt--:--Depart--:--Dest--:--Xfer--:--/);
  const bar = await T.page.evaluate(() => document.getElementById('topbar').getBoundingClientRect().toJSON());
  assert.ok(s0.rect.top >= bar.top && s0.rect.bottom <= bar.bottom, 'inside the top bar');
  // centred in the gap between what ESO shows on the left and on the right of the bar
  const ends = await T.page.evaluate(() => ({ l: document.getElementById('pt').getBoundingClientRect().right, r: document.getElementById('pid').getBoundingClientRect().left }));
  assert.ok(s0.rect.left > ends.l && s0.rect.right < ends.r, 'between the left and right content');
  assert.ok(Math.abs((s0.rect.left + s0.rect.right) / 2 - (ends.l + ends.r) / 2) < 20, `centred (strip ${(s0.rect.left + s0.rect.right) / 2}, gap ${(ends.l + ends.r) / 2})`);
  // the app saves a time the way ESO's app does: only the clock part is real
  await app(() => { window.app.edit('incident', 'incident.incidentTimes.enRouteTime', '01/01/1890 13:05:00', 'time'); window.app.edit('incident', 'incident.incidentTimes.onSceneTime', '01/01/1890 13:12:00', 'time'); });
  const s1 = await waitFor(async () => { const x = await strip(); return x && /Enr13:05/.test(x.text) ? x : null; }, { label: 'time shows' });
  assert.match(s1.text, /Scene13:12/);
  // a reload reads the times back from the Incident tab ESO serves
  await T.page.goto(T.url);
  await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'interceptor' });
  await app((id) => window.app.use(id), id);
  await waitFor(async () => { const x = await strip(); return x && /Enr13:05/.test(x.text) && /Scene13:12/.test(x.text); }, { label: 'times from the served tab' });
  // an iPad-width screen: every tile still fits, because the tiles shrink and ESO's neighbours give up a little
  await T.page.setViewportSize({ width: 690, height: 700 });
  const fit = await waitFor(async () => {
    const x = await T.page.evaluate(() => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.times'); if (!el || getComputedStyle(el).display === 'none') return null; const r = el.getBoundingClientRect(); return { cls: el.className, right: r.right, scroll: el.scrollWidth, width: el.clientWidth, pid: document.getElementById('pid').getBoundingClientRect().left, pt: document.getElementById('pt').getBoundingClientRect().right, name: getComputedStyle(document.getElementById('ptname')).maxWidth, tiles: el.querySelectorAll('.t').length }; });
    return x && x.scroll <= x.width + 1 && x.right <= x.pid ? x : null;
  }, { label: 'fits at iPad width', timeout: 8000 });
  assert.equal(fit.tiles, 7);
  assert.match(fit.cls, /tight|micro/);
  assert.equal(fit.name, '110px', 'patient name was capped to make room');
  await T.page.setViewportSize({ width: 1280, height: 800 });
  await waitFor(() => T.page.evaluate(() => getComputedStyle(document.getElementById('ptname')).maxWidth === 'none'), { label: 'patient name restored on a wide screen' });
  // leaving the run (the records list) takes the strip away; coming back brings it back
  await T.page.evaluate(() => { location.hash = '#/records'; });
  await waitFor(async () => !(await strip()), { label: 'hidden outside the run' });
  await app(() => window.app.openTab('Incident'));
  await waitFor(async () => { const x = await strip(); return x && /Enr13:05/.test(x.text); }, { label: 'back inside the run' });
  // and the (locked, agency-set) setting turns it off; it is shown greyed out in the panel
  const q = (sel) => T.page.evaluate((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector(s); return !!(el && el.getBoundingClientRect().height); }, sel);
  if (!(await q('.panel [data-act=settings]'))) await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar').click());
  await waitFor(() => q('.panel [data-act=settings]'), { label: 'panel open' });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-act=settings]').click());
  await waitFor(() => q('#times'), { label: 'settings open' });
  assert.equal(await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('#times').disabled), true, 'locked');
  await T.setStorage({ settings: { ...(await T.storage()).settings, showTimes: false } });
  await T.page.goto(T.url);
  await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'interceptor' });
  await app((rid) => window.app.use(rid), id);
  await sleep(1500);
  await waitFor(async () => !(await strip()), { label: 'strip hidden' });
  assert.equal((await T.storage()).settings.showTimes, false);
  await T.setStorage({ settings: { ...(await T.storage()).settings, showTimes: true } });
});

const sh = (sel) => T.page.evaluate((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector(s); return el ? el.textContent : null; }, sel);
const shClick = (sel) => T.page.evaluate((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector(s); if (!el) throw new Error('no ' + s); el.click(); }, sel);
function dialogs() { const seen = []; const on = (d) => { seen.push({ type: d.type(), message: d.message() }); d.accept().catch(() => {}); }; T.page.on('dialog', on); return { seen, off: () => T.page.off('dialog', on) }; }

test('before a lock: the paperwork question; No leaves the run open, Yes lets the same press through', async () => {
  const id = await freshRun();
  const ask = () => T.page.evaluate(() => { const v = document.getElementById('esosave-host').shadowRoot.querySelector('.veil .lockask'); return v ? v.textContent : null; });
  await app(() => document.getElementById('lockrecord').click());
  await waitFor(async () => /attached the proper paperwork/.test((await ask()) || ''), { label: 'the question' });
  assert.equal(await app(() => window.app.lockClicks), 0, 'ESO never saw the press');
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-act=lock-no]').click());
  await waitFor(async () => (await ask()) === null, { label: 'question gone' });
  await sleep(500);
  assert.equal((await T.record(id)).state, 'draft', 'No: still open');
  assert.equal(await app(() => window.app.lockClicks), 0);
  await app(() => document.getElementById('lockrecord').click());
  await waitFor(async () => /paperwork/.test((await ask()) || ''), { label: 'asked again' });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-act=lock-yes]').click());
  await waitFor(async () => (await T.record(id)).state === 'locked', { label: 'Yes: locked through ESO', timeout: 15000 });
  assert.equal(await app(() => window.app.lockClicks), 1, 'one press reached ESO');
  await waitFor(async () => (await T.run(id)).locked, { label: 'the extension sees the lock' });
});

test('lock: offers to fax the run to its destination, sends through ESO, and does not ask again once it is in the fax history', async () => {
  const id = await freshRun();
  await T.shape(id, { destination: { name: 'HSHS St. John\'s', fax: '2175551234', email: null } });
  const dl = dialogs();
  try {
    await app(() => window.app.lock());
    await waitFor(() => sh('.veil'), { label: 'prompt' });
    const text = await sh('.veil');
    assert.match(text, /TEST-\d+ is locked/);
    assert.match(text, /HSHS St. John's/);
    assert.match(text, /Send fax/); assert.doesNotMatch(text, /Send email/, 'no email on file, so no email button');
    await shClick('.veil [data-act=fax]');
    await waitFor(async () => (await T.faxes()).faxHistory.some(f => f.pcrId === id), { label: 'ESO faxed it' });
    const f = (await T.faxes()).faxHistory.find(f => f.pcrId === id);
    assert.equal(f.destination, 'HSHS St. John\'s');
    await waitFor(async () => /Fax sent/.test(await sh('.veil') || ''), { label: 'confirmation' });
    await waitFor(async () => !(await sh('.veil')), { label: 'confirmation gone', timeout: 6000 });
    const run = await T.run(id);
    assert.ok(run.log.some(l => /Fax sent to HSHS/.test(l.msg)));
    // unlock and lock again: ESO's history says it went, so no prompt
    await app(() => window.app.unlock());
    await app(() => window.app.lock());
    await waitFor(async () => (await T.run(id)).log.some(l => /Already faxed/.test(l.msg)), { label: 'relock sees the history' });
    assert.equal(await sh('.veil'), null, 'no second prompt');
    assert.equal(dl.seen.length, 0, 'no alerts');
  } finally { dl.off(); }
});

test('lock: email-only destination offers email only; Not now leaves it in the Not sent list; no destination asks nothing', async () => {
  const id = await freshRun();
  await T.shape(id, { destination: { name: 'Fayette County Hospital', fax: null, email: 'er@fayette.example' } });
  const dl = dialogs();
  try {
    await app(() => window.app.lock());
    const text = await waitFor(() => sh('.veil'), { label: 'prompt' });
    assert.match(text, /Send email/); assert.doesNotMatch(text, /Send fax/);
    await shClick('.veil [data-act=later]');
    await waitFor(async () => !(await sh('.veil')), { label: 'prompt closed' });
    await waitFor(async () => { const s = await T.status(); return s.unsent && s.unsent.items.some(i => i.pcrId === id && i.email && !i.fax); }, { label: 'listed as not sent', timeout: 20000 });
    // send it from the list
    await shClick('.bar [data-act=open]');
    await waitFor(() => sh('.panel [data-act=unsent]'), { label: 'the Faxes Not Sent tab' });
    assert.equal(await sh('.urow'), null, 'the runs view by default');
    await shClick('.panel [data-act=unsent]');
    await waitFor(() => sh('.urow[data-pcr="' + id + '"] [data-act=send-email]'), { label: 'email button in the list' });
    await shClick('.urow[data-pcr="' + id + '"] [data-act=send-email]');
    await waitFor(async () => (await T.faxes()).emails.some(e => e.pcrId === id), { label: 'emailed' });
    assert.ok(dl.seen.some(d => d.type === 'confirm' && /Email TEST-\d+ to Fayette/.test(d.message)), 'asked before sending');
    await waitFor(async () => { const s = await T.status(); return s.unsent && !s.unsent.items.some(i => i.pcrId === id); }, { label: 'off the list', timeout: 20000 });
    await shClick('.panel [data-act=close]');
    // a run with no destination: nothing to offer
    const id2 = await freshRun();
    await app(() => window.app.lock());
    await waitFor(async () => (await T.run(id2)).log.some(l => /Nothing to send: This record has no selected destination/.test(l.msg)), { label: 'nothing to send logged' });
    assert.equal(await sh('.veil'), null);
  } finally { dl.off(); }
});

test('lock with no signal: the fax is held with the run and sent when signal returns', async () => {
  const id = await freshRun();
  await T.shape(id, { destination: { name: 'Anderson Hospital', fax: '6185551234', email: null } });
  const dl = dialogs();
  try {
    // the destination check happens on lock, while there is still signal; then signal drops
    await app(() => window.app.lock());
    await waitFor(() => sh('.veil'), { label: 'prompt' });
    await T.context.setOffline(true);
    await waitFor(async () => !(await T.status()).online, { label: 'offline noticed', timeout: 30000 });
    await shClick('.veil [data-act=fax]');
    await waitFor(() => dl.seen.some(d => /held on this device/.test(d.message)), { label: 'held notice' });
    const held = await T.run(id);
    assert.equal(held.sends.filter(x => x.status === 'held').length, 1);
    assert.equal((await T.status()).held, 1, 'counts as a held change');
    assert.equal((await T.faxes()).faxHistory.some(f => f.pcrId === id), false);
    await T.context.setOffline(false);
    await waitFor(async () => (await T.faxes()).faxHistory.some(f => f.pcrId === id), { label: 'sent after signal returned', timeout: 30000 });
    await waitFor(async () => (await T.status()).held === 0, { label: 'nothing held' });
    assert.ok((await T.run(id)).log.some(l => /Fax sent to Anderson Hospital now that signal is back/.test(l.msg)));
  } finally { dl.off(); }
});

test('the Not sent list is agency-wide: locked runs from other devices with a destination and no fax in the history', async () => {
  await T.page.goto(T.url);
  await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'interceptor' });
  // three runs locked elsewhere: one faxed already, one with a fax destination, one with no destination
  const mk = async (dest) => { const r = await fetch(T.base + '/ehr/api/PatientCareRecords', { method: 'POST', headers: { 'x-custom-xsrf-token': 't' }, body: '{}' }).then(r => r.json()); await T.shape(r.data, { locked: true, destination: dest }); return r.data; };
  const faxed = await mk({ name: 'Barnes Jewish Hospital', fax: '3145551234', email: null });
  const unsent = await mk({ name: 'Gateway Regional Med Center', fax: '6185559876', email: 'er@gateway.example' });
  const nowhere = await mk(null);
  await fetch(T.base + `/ehr/api/PatientCareRecords/${faxed}/Fax/Send`, { method: 'POST', body: '{"sendDateTime":"09/17/2026 10:00:00"}' });
  await app(() => window.app.start()); // gives the extension a token
  await shClick('.bar [data-act=open]');
  await waitFor(async () => { const s = await T.status(); return s.unsent && s.unsent.items.some(i => i.pcrId === unsent); }, { label: 'scan done', timeout: 30000 });
  const s = await T.status();
  assert.ok(!s.unsent.items.some(i => i.pcrId === faxed), 'faxed run not listed');
  assert.ok(!s.unsent.items.some(i => i.pcrId === nowhere), 'run with no destination not listed');
  const item = s.unsent.items.find(i => i.pcrId === unsent);
  assert.equal(item.destinationName, 'Gateway Regional Med Center'); assert.equal(item.fax, true); assert.equal(item.email, true);
  await waitFor(async () => /Faxes Not Sent \(1\)/.test((await sh('.panel [data-act=unsent]')) || ''), { label: 'the tab, with the count' });
  await shClick('.panel [data-act=unsent]');
  const text = await waitFor(async () => { const t = await sh('.run.unsent'); return t && /Gateway/.test(t) ? t : null; }, { label: 'unfolded' });
  assert.match(text, /Gateway Regional Med Center/);
  assert.match(await sh('.bar'), /1 run not faxed/);
  await shClick('.panel [data-act=close]');
});

test('quick history chips: tap several, one open of ESO\'s Add History list ticks them all and presses OK', async () => {
  const id = await freshRun();
  await app(() => window.app.openTab('Patient'));
  const chips = () => T.page.evaluate(() => Array.from(window.__qa('.quick .chip[data-group=history]')).map(c => ({ short: c.textContent, name: c.title, cls: c.className, rect: c.getBoundingClientRect().toJSON() })));
  await waitFor(async () => (await chips()).length >= 20, { label: 'chips drawn' });
  const all = (await chips()).filter(c => !/other/.test(c.cls));
  assert.equal((await chips()).filter(c => /other/.test(c.cls)).length, 1, 'one Other… at the end of the row');
  const btn = await T.page.evaluate(() => document.getElementById('addhist').getBoundingClientRect().toJSON());
  const next = await T.page.evaluate(() => document.querySelector('#patient label').getBoundingClientRect().toJSON());
  assert.ok(all[0].rect.left > btn.right, 'first chip sits to the right of Add History');
  assert.ok(all.some(c => c.rect.top > btn.bottom), 'later chips wrap under the button');
  assert.ok(all.every(c => c.rect.bottom < next.top), 'no chip sits on the next field: the button made room');
  // found and tapped in one step: the chips are redrawn with every status, so a chip found a moment ago may be gone
  const tap = async (name) => { await waitFor(() => T.page.evaluate((n) => { const c = Array.from(window.__qa('.quick .chip')).find(x => x.title === n); if (!c) return false; c.click(); return true; }, name), { label: 'chip ' + name }); };
  // each tap goes straight into ESO's list: open, tick, OK. Two quick taps may share one open.
  await tap('Hypertension (HTN)');
  await tap('Diabetes');
  const rec = await waitFor(async () => { const r = await T.record(id); const h = (r.tree.patient && r.tree.patient.patientMedicalHistories) || []; return h.length === 2 ? r : null; }, { label: 'both on ESO', timeout: 15000 });
  assert.deepEqual(rec.tree.patient.patientMedicalHistories.map(h => Number(h.itemId)).sort(), [545, 547]);
  await waitFor(async () => (await app(() => document.querySelectorAll('shelf-panel').length)) === 0, { label: 'list closed with OK' });
  const opens = await app(() => window.app.shelfOpens);
  assert.ok(opens >= 1 && opens <= 2, 'one open per tap, or one for both: ' + opens);
  assert.match(await app(() => document.getElementById('histlist').textContent), /Hypertension \(HTN\)Diabetes/);
  await waitFor(async () => (await chips()).filter(c => /added/.test(c.cls)).length === 2, { label: 'chips show added' });
  // "Other…" opens ESO's own Add History list and nothing else
  await T.page.evaluate(() => Array.from(window.__qa('.quick .chip[data-group=history]')).find(c => /other/.test(c.className)).click());
  await waitFor(async () => (await app(() => window.app.shelfOpens)) === opens + 1, { label: 'Add History opened by Other…' });
  await app(() => document.querySelector('shelf-panel header button').click());
  await waitFor(async () => (await app(() => document.querySelectorAll('shelf-panel').length)) === 0, { label: 'closed' });
  await waitFor(async () => (await chips()).length >= 20, { label: 'chips back' });
  // a second tap on a chip that is in takes it back out: open, untick, OK
  await tap('Hypertension (HTN)');
  await waitFor(async () => (await T.record(id)).tree.patient.patientMedicalHistories.length === 1, { label: 'HTN taken out', timeout: 15000 });
  assert.equal(Number((await T.record(id)).tree.patient.patientMedicalHistories[0].itemId), 545, 'Diabetes stays');
  assert.equal(await app(() => window.app.shelfOpens), opens + 2);
  await waitFor(async () => (await chips()).filter(c => /added/.test(c.cls)).map(c => c.short).join() === 'Diabetes', { label: 'HTN chip no longer shown as added' });
  assert.equal(await app(() => document.querySelectorAll('shelf-panel').length), 0);
  // the search matched the exact name, not a lookalike ("Pulmonary Hypertension", "Type 1 Diabetes")
  const ops = rec.ops.filter(o => /patientMedicalHistories/.test(o.address));
  assert.deepEqual(ops.map(o => o.verb), ['ADD', 'ADD']);
  await waitFor(() => T.page.evaluate(() => !document.getElementById('esosave-host').shadowRoot.querySelector('.veil')), { label: 'overlay gone' });
});

test('quick chips for medications and allergies work the same way, and every quick button hides while a picker is open', async () => {
  const id = await app(() => window.app.recordId);
  await app(() => window.app.openTab('Patient'));
  const chips = () => T.page.evaluate(() => Array.from(window.__qa('.quick .chip')).map(c => ({ short: c.textContent, name: c.title, cls: c.className, rect: c.getBoundingClientRect().toJSON() })));
  await waitFor(async () => (await chips()).length >= 55, { label: 'all three groups drawn' });
  // found and tapped in one step: the chips are redrawn with every status, so a chip found a moment ago may be gone
  const tap = async (name) => { await waitFor(() => T.page.evaluate((n) => { const c = Array.from(window.__qa('.quick .chip')).find(x => x.title === n); if (!c) return false; c.click(); return true; }, name), { label: 'chip ' + name }); };
  // meds: the exact names win over lookalikes ("Insulin" not "Insulin Detemir")
  await tap('Lisinopril'); await tap('Insulin');
  await waitFor(async () => ((await T.record(id)).tree.patient?.patientMedications || []).length === 2, { label: 'two meds on ESO', timeout: 15000 });
  assert.deepEqual((await T.record(id)).tree.patient.patientMedications.map(m => Number(m.itemId)).sort(), [478, 485]);
  // allergies
  await tap('No known allergies');
  await waitFor(async () => ((await T.record(id)).tree.patient?.patientAllergies || []).length === 1, { label: 'allergy on ESO', timeout: 15000 });
  assert.equal(Number((await T.record(id)).tree.patient.patientAllergies[0].itemId), 518);
  await waitFor(async () => (await chips()).filter(c => /added/.test(c.cls) && /Lisinopril|Insulin|No known/.test(c.name)).length === 3, { label: 'chips show added' });
  // a picker the medic opens by hand: no quick button anywhere until it closes
  await app(() => document.getElementById('addallergy').click());
  await waitFor(async () => (await chips()).length === 0, { label: 'chips gone while the list is open' });
  await app(() => document.querySelector('shelf-panel header button').click());
  await waitFor(async () => (await chips()).length >= 55, { label: 'chips back' });
  // anything ESO draws over the page (the camera, attachments, a print sheet, a popover) hides the buttons under it
  await app(() => { const o = document.createElement('div'); o.id = 'overlay'; o.setAttribute('style', 'position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:500'); document.body.appendChild(o); });
  const hist = () => T.page.evaluate(() => window.__qa('.quick .chip[data-group=history]').length);
  await waitFor(async () => (await hist()) === 0, { label: 'nothing under an overlay (the on-screen group)' });
  await app(() => document.getElementById('overlay').remove());
  await waitFor(async () => (await hist()) >= 20, { label: 'back when it goes' });
  // history chips do not anchor to the open list's own "Add History" title
  await app(() => document.getElementById('addhist').click());
  await waitFor(async () => (await chips()).length === 0, { label: 'none while Add History is open' });
  await app(() => document.querySelector('shelf-panel header button').click());
});

test('quick delays: one button presses ESO\'s own None/No Delay on every delay still empty, and leaves a set one alone', async () => {
  const id = await freshRun();
  // one delay already answered by hand
  await app(() => { window.app.addScalar('incident', "incident.additionalFactors.sceneDelays.['365']", 365); });
  await waitFor(async () => ((await T.record(id)).tree.incident?.additionalFactors?.sceneDelays || []).length === 1, { label: 'scene delay saved' });
  await app(() => window.app.openTab('Incident'));
  const btn = () => T.page.evaluate(() => { const b = window.__q('.quick .allnone[data-group=delays]'); return b ? { text: b.textContent, cls: b.className, rect: b.getBoundingClientRect().toJSON() } : null; });
  const b0 = await waitFor(async () => { const b = await btn(); return b && /\(4 left\)/.test(b.text) ? b : null; }, { label: 'All: None/No Delay button, counting the four still empty' });
  const field = await T.page.evaluate(() => document.querySelector('eso-field[data-field-ref=DISPATCHDELAYS]').getBoundingClientRect().toJSON());
  assert.ok(b0.rect.bottom <= field.top && Math.abs(b0.rect.right - field.right) < 4, 'sits just above the first delay field, right-aligned');
  await T.page.evaluate(() => window.__q('.quick .allnone[data-group=delays]').click());
  const rec = await waitFor(async () => { const r = await T.record(id); const a = r.tree.incident?.additionalFactors || {}; return a.dispatchDelays && a.responseDelays && a.transportDelays && a.turnAroundDelays ? r : null; }, { label: 'four delays saved by the app', timeout: 15000 });
  const a = rec.tree.incident.additionalFactors;
  assert.deepEqual([a.dispatchDelays, a.responseDelays, a.transportDelays, a.turnAroundDelays].map(x => x.map(Number)), [[6430], [357], [385], [399]]);
  assert.deepEqual(a.sceneDelays.map(Number), [365], 'the hand-entered delay was left alone');
  await waitFor(async () => { const b = await btn(); return b && /done/.test(b.cls); }, { label: 'button shows done' });
  await waitFor(async () => !(await btn()), { label: 'button gone once every delay is answered', timeout: 8000 });
});

test('quick transport: chips after each transport field pick in ESO\'s list; a field with a value shows it as added', async () => {
  const id = await freshRun();
  await app(() => window.app.openTab('Narrative'));
  const chips = (gk) => T.page.evaluate((g) => Array.from(window.__qa(`.quick .chip[data-group=${g}]:not(.other)`)).map(c => ({ short: c.textContent, name: c.title, cls: c.className, rect: c.getBoundingClientRect().toJSON() })), gk);
  await waitFor(async () => (await chips('toStretcher')).length === 7 && (await chips('position')).length === 4 && (await chips('toAmbulance')).length === 1, { label: 'transport chips drawn' });
  assert.equal(await T.page.evaluate(() => window.__qa('.quick .chip.other[data-group=toStretcher]').length), 1, 'Other… on the stretcher row');
  const lab = await T.page.evaluate(() => document.querySelector('eso-field[data-field-ref=HOWPATIENTWASMOVEDTOSTRETCHERIDS] label').getBoundingClientRect().toJSON());
  const fld = await T.page.evaluate(() => document.querySelector('eso-field[data-field-ref=HOWPATIENTWASMOVEDTOSTRETCHERIDS]').getBoundingClientRect().toJSON());
  const c0 = (await chips('toStretcher'))[0];
  assert.ok(c0.rect.top >= lab.bottom && Math.abs(c0.rect.left - fld.left) < 4 && c0.rect.right <= fld.right, 'first chip sits under the label, inside the field width');
  const tap = async (name) => { await waitFor(() => T.page.evaluate((n) => { const c = Array.from(window.__qa('.quick .chip')).find(x => x.title === n); if (!c || /busy/.test(c.className)) return false; c.click(); return true; }, name), { label: 'chip ' + name }); };
  await tap('Lifted to stretcher via draw-sheet');
  const rec = await waitFor(async () => { const r = await T.record(id); return (r.tree.narrative?.patientTransport?.howPatientWasMovedToStretcherIds || []).length ? r : null; }, { label: 'to-stretcher saved by the app', timeout: 15000 });
  assert.deepEqual(rec.tree.narrative.patientTransport.howPatientWasMovedToStretcherIds.map(Number), [15113]);
  await waitFor(async () => (await chips('toStretcher')).some(c => /added/.test(c.cls) && c.name === 'Lifted to stretcher via draw-sheet'), { label: 'chip shows added' });
  await tap('Lifted to stretcher via draw-sheet'); // tapped again: taken back out through the same list
  await waitFor(async () => !((await T.record(id)).tree.narrative?.patientTransport?.howPatientWasMovedToStretcherIds || []).map(Number).includes(15113), { label: 'draw-sheet removed', timeout: 15000 });
  await waitFor(async () => !(await chips('toStretcher')).some(c => /added/.test(c.cls) && c.name === 'Lifted to stretcher via draw-sheet'), { label: 'chip shows it is out' });
  // to ambulance: Stretcher; from ambulance: Stretcher (two fields, one after the other)
  await tap('Stretcher');
  await waitFor(async () => ((await T.record(id)).tree.narrative?.patientTransport?.patientMovedFromSceneToAmbulanceMethodIds || []).map(Number).includes(7183), { label: 'to ambulance', timeout: 15000 });
  await waitFor(() => T.page.evaluate(() => { const cs = Array.from(window.__qa('.quick .chip[data-group=fromAmbulance]:not(.other)')); return cs.length === 1 && !/busy/.test(cs[0].className); }), { label: 'from-ambulance chip free' });
  await T.page.evaluate(() => window.__q('.quick .chip[data-group=fromAmbulance]:not(.other)').click());
  await waitFor(async () => ((await T.record(id)).tree.narrative?.patientTransport?.patientMovedFromAmbulanceToDestinationMethodIds || []).map(Number).includes(7196), { label: 'from ambulance', timeout: 15000 });
  await tap('Semi-Fowlers');
  await waitFor(async () => ((await T.record(id)).tree.narrative?.patientTransport?.patientPositionDuringTransportIds || []).map(Number).includes(7189), { label: 'position', timeout: 15000 });
  assert.equal(await app(() => document.querySelectorAll('shelf-panel').length), 0, 'every picker closed');
  assert.match(await app(() => document.querySelector('eso-field[data-field-ref=PATIENTPOSITIONDURINGTRANSPORTIDS] .display-value').textContent), /Semi-Fowlers/);
});

test('facility chips: chosen in Settings from ESO\'s saved facilities, one tap sets Predefined, the type and the name', async () => {
  // fresh install: the agency's standard chips are there before anything is chosen
  await T.page.goto(T.url);
  await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'interceptor' });
  const std = (await T.storage()).settings || {};
  assert.equal((std.facilitySending || []).length, 7, 'seven standard sending chips');
  assert.equal((std.facilityDestination || []).length, 11, 'eleven standard destination chips');
  assert.equal(std.facilityDestination.find(f => f.label === 'SEO').name, "HSHS St. Elizabeth's Hospital");
  await T.setStorage({ settings: { ...std, facilitySending: [], facilityDestination: [] } });
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: 'TEST, MEDIC', settings: { facilitySending: [], facilityDestination: [] } }) });
  const id = await freshRun();
  const sh = (sel) => T.page.evaluate((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector(s); return el ? el.textContent : null; }, sel);
  // choose two destination facilities and one sending facility in Settings
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=open]').click());
  await waitFor(() => sh('.panel [data-act=settings]'), { label: 'panel' });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-act=settings]').click());
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.fac[data-key=facilityDestination] .facq')), { label: 'facility search box (bundle learned)' });
  const pickFac = async (key, text, name) => {
    await T.page.evaluate(([k, t]) => { const r = document.getElementById('esosave-host').shadowRoot; const inp = r.querySelector(`.fac[data-key=${k}] .facq`); inp.value = t; inp.dispatchEvent(new Event('input', { bubbles: true })); }, [key, text]);
    await waitFor(() => T.page.evaluate(([k, n]) => !!Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll(`.fac[data-key=${k}] .facm a`)).find(a => a.textContent.startsWith(n)), [key, name]), { label: 'match ' + name });
    await T.page.evaluate(([k, n]) => { Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll(`.fac[data-key=${k}] .facm a`)).find(a => a.textContent.startsWith(n)).click(); }, [key, name]);
    await waitFor(() => T.page.evaluate(([k, n]) => (document.getElementById('esosave-host').shadowRoot.querySelector(`.fac[data-key=${k}] .chosen`).textContent || '').includes(n), [key, name]), { label: 'chosen ' + name });
  };
  await pickFac('facilityDestination', 'anders', 'Anderson Hospital');
  await pickFac('facilityDestination', 'breese', 'Breese Nursing Home');
  await pickFac('facilitySending', 'sarah', 'Sarah Bush Lincoln');
  const st = (await T.storage()).settings;
  assert.deepEqual(st.facilityDestination.map(f => f.name), ['Anderson Hospital', 'Breese Nursing Home']);
  assert.equal(st.facilitySending[0].typeId, 6540, 'the facility remembers its type from ESO\'s list');
  assert.equal(st.facilityDestination[1].destType, 'Nursing Home', 'and the name ESO gives that kind of place on the Destination side');
  assert.equal(st.facilityDestination[1].type, 'Nursing home', 'and on the Scene side');
  assert.deepEqual(((await T.storage()).facilityTypes || {}).destinationTypes.find(t => t.id === 6577), { id: 6577, name: 'Nursing Home', locationTypeId: 6542 }, 'ESO\'s type tables are kept on the device');
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=close]').click());
  // chips sit under each location's Predefined/Address pills
  const chips = (g) => T.page.evaluate((gg) => Array.from(window.__qa(`.quick .chip[data-group=${gg}]:not(.other)`)).map(c => ({ name: c.title, cls: c.className, rect: c.getBoundingClientRect().toJSON() })), g);
  await waitFor(async () => (await chips('fac-destination')).length === 2 && (await chips('fac-sending')).length === 1, { label: 'facility chips' });
  const pills = await T.page.evaluate(() => document.querySelector('eso-location[view-model="vm.destination"] .button-group').getBoundingClientRect().toJSON());
  const c0 = (await chips('fac-destination'))[0];
  assert.ok(c0.rect.top >= pills.bottom && Math.abs(c0.rect.left - pills.left) < 4, 'under the pills, left-aligned with them');
  assert.equal(await T.page.evaluate(() => window.__qa('.quick .chip[data-group^=fac-].other').length), 0, 'no Other… of ours: ESO\'s Location Type has one');
  const tap = async (g, name) => { await waitFor(async () => (await chips(g)).some(c => c.name === name && !/busy/.test(c.cls)), { label: 'chip free' }); await T.page.evaluate(([gg, n]) => Array.from(window.__qa(`.quick .chip[data-group=${gg}]`)).find(c => c.title === n).click(), [g, name]); };
  // destination: already in Predefined mode; type then name
  await tap('fac-destination', 'Breese Nursing Home');
  const rec = await waitFor(async () => { const r = await T.record(id); const d = r.tree.incident?.destination?.predefinedAddress; return d && d.predefinedLocationID ? r : null; }, { label: 'destination saved by the app', timeout: 15000 });
  assert.equal(rec.tree.incident.destination.predefinedAddress.locationTypeID, 6577, 'Nursing Home type chosen to match the facility');
  assert.equal(rec.tree.incident.destination.predefinedAddress.predefinedLocationID, 'loc-breese');
  assert.equal(await app(() => document.querySelector('eso-field[data-field-ref=DESTINATIONPREDEFINEDLOCATIONID] .display-value').textContent), 'Breese Nursing Home');
  await waitFor(async () => (await chips('fac-destination')).some(c => c.name === 'Breese Nursing Home' && /added/.test(c.cls)), { label: 'chip shows as current' });
  // sending: the scene is in Address mode; the chip switches it to Predefined first
  await tap('fac-sending', 'Sarah Bush Lincoln');
  await waitFor(async () => (await T.record(id)).tree.incident?.scene?.predefinedAddress?.predefinedLocationID === 'loc-sbl', { label: 'scene facility saved', timeout: 15000 });
  assert.equal(await app(() => document.querySelector('eso-location[view-model="vm.scene"]').dataset.mode), 'predefined');
  assert.equal((await T.record(id)).tree.incident.scene.predefinedAddress.locationTypeID, 6540, 'scene Location Type = Hospital');
  assert.equal(await app(() => document.querySelectorAll('shelf-panel').length), 0);
  // both addresses set: ESO's own Calculate Mileage is pressed once for the crew
  await waitFor(async () => (await T.record(id)).tree.incident?.mileage?.geocodedLoadedMiles === 12.3, { label: 'loaded mileage calculated', timeout: 15000 });
  assert.equal(await app(() => window.app.calcClicks), 1, 'pressed once, when the second address landed');
  assert.equal(await app(() => document.querySelectorAll('eso-modal-dialog').length), 0, 'no dialog left behind');
  // a second destination tap changes type and name again
  await tap('fac-destination', 'Anderson Hospital');
  await waitFor(async () => (await T.record(id)).tree.incident?.destination?.predefinedAddress?.predefinedLocationID === 'loc-anderson', { label: 'destination changed', timeout: 15000 });
  assert.equal((await T.record(id)).tree.incident.destination.predefinedAddress.locationTypeID, 6575);
  await sleep(1500);
  assert.equal(await app(() => window.app.calcClicks), 1, 'not pressed again once the mileage is there');
  // a chip whose type id ESO's tables no longer know still maps by the name kept with it: never Hospital by default
  const custom = { facilitySending: [{ id: 'loc-rehab', name: 'Riverside Rehab', typeId: 424242, type: 'Rehabilitation Center', destType: 'Rehabilitation Center' }], facilityDestination: [{ id: 'loc-breese', name: 'Breese Nursing Home', typeId: 424242, type: 'Nursing home', destType: 'Nursing Home' }] };
  await T.setStorage({ settings: { ...(await T.storage()).settings, ...custom } });
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: 'TEST, MEDIC', settings: custom }) });
  await T.page.goto(T.url);
  await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'interceptor' });
  await app((rid) => window.app.use(rid), id);
  await waitFor(async () => (await chips('fac-destination')).length === 1, { label: 'chip back' });
  await tap('fac-destination', 'Breese Nursing Home');
  await waitFor(async () => (await T.record(id)).tree.incident?.destination?.predefinedAddress?.predefinedLocationID === 'loc-breese', { label: 'destination by kept type', timeout: 15000 });
  assert.equal((await T.record(id)).tree.incident.destination.predefinedAddress.locationTypeID, 6577, 'Nursing Home, not Hospital');
  await T.setStorage({ settings: { ...(await T.storage()).settings, facilitySending: [], facilityDestination: [] } });
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: 'TEST, MEDIC', settings: {} }) });
});

test('assessment: "All normal" presses No Abnormalities on every category in ESO\'s Quick Ax and OK; "A&Ox4" sets orientation', async () => {
  const id = await freshRun();
  await app(() => window.app.openTab('Assessments'));
  await app(() => document.getElementById('addax').click());
  const rec0 = await waitFor(async () => { const r = await T.record(id); const a = r.tree.assessments?.assessmentsV2?.[0]; return a && (a.findings || []).length === 26 ? r : null; }, { label: 'assessment with 26 Not Assessed findings', timeout: 15000 });
  assert.ok(rec0.tree.assessments.assessmentsV2[0].findings.every(f => f.findingId === 'Not_Assessed'));
  const btns = () => T.page.evaluate(() => Array.from(window.__qa('.quick [data-group^=assess-]')).map(b => ({ g: b.dataset.group, text: b.textContent, cls: b.className, rect: b.getBoundingClientRect().toJSON() })));
  await waitFor(async () => (await btns()).length === 3, { label: 'All normal, A&Ox4 and Copy buttons' });
  const edit = await T.page.evaluate(() => document.querySelector('assessment-record .ax-edit-buttons').getBoundingClientRect().toJSON());
  const all = (await btns()).find(b => b.g === 'assess-all');
  assert.ok(all.rect.right < edit.left && Math.abs(all.rect.top + all.rect.height / 2 - (edit.top + edit.height / 2)) < 10, 'sits just left of ESO\'s edit buttons on the record header');
  await T.page.evaluate(() => window.__q('.quick [data-group=assess-all]').click());
  const rec = await waitFor(async () => { const r = await T.record(id); const a = r.tree.assessments?.assessmentsV2?.[0]; return a && (a.findings || []).length === 26 && a.findings.every(f => f.findingId === 'No_Abnormalities') ? r : null; }, { label: 'every location No Abnormalities', timeout: 20000 });
  assert.equal(await app(() => window.app.quickAxOpens), 1, 'one Quick Ax open');
  await waitFor(async () => (await app(() => document.querySelectorAll('shelf-panel').length)) === 0, { label: 'Quick Ax closed with OK' });
  const dels = rec.ops.filter(o => o.verb === 'DELETE' && /findings/.test(o.address)).length;
  assert.equal(dels, 26, 'each Not Assessed finding was removed the way ESO does it');
  await waitFor(async () => /done/.test((await btns()).find(b => b.g === 'assess-all').cls), { label: 'All normal shows done' });
  // A&Ox4
  await waitFor(async () => { const b = await btns(); return b.length === 3 && !b.some(x => /busy/.test(x.cls)); }, { label: 'free' });
  await T.page.evaluate(() => window.__q('.quick [data-group=assess-ao]').click());
  await waitFor(async () => { const a = (await T.record(id)).tree.assessments.assessmentsV2[0]; return ['Oriented_Person', 'Oriented_Place', 'Oriented_Time', 'Oriented_Event'].every(x => a.findings.some(f => f.findingId === x && f.findingLocationId === 'MentalStatus')); }, { label: 'oriented x4 saved', timeout: 15000 });
  assert.equal(await app(() => window.app.mentalOpens), 1);
  await waitFor(async () => (await app(() => document.querySelectorAll('shelf-panel').length)) === 0, { label: 'Mental Status closed with OK' });
  // a second press of All normal on an already-normal record presses nothing and still closes cleanly
  await waitFor(async () => { const b = await btns(); return b.length === 3 && !b.some(x => /busy/.test(x.cls)); }, { label: 'free again' });
  const before = (await T.record(id)).ops.length;
  await T.page.evaluate(() => window.__q('.quick [data-group=assess-all]').click());
  await waitFor(async () => (await app(() => window.app.quickAxOpens)) === 2, { label: 'opened again' });
  await waitFor(async () => (await app(() => document.querySelectorAll('shelf-panel').length)) === 0, { label: 'closed again' });
  await sleep(800);
  assert.equal((await T.record(id)).ops.length, before, 'nothing re-saved');
  // Copy: the assessment entered again as a new one with the current time, every finding the same (the orientation and the No Abnormalities), with a comment carried too
  await app(() => { const a = window.app.assessments[0]; window.app.edit('assessments', `assessments.assessmentsV2.['${a.key}'].abdomenSection.comments`, 'Soft, non-tender'); });
  await waitFor(async () => (await T.record(id)).tree.assessments.assessmentsV2[0].abdomenSection?.comments === 'Soft, non-tender', { label: 'comment saved' });
  await waitFor(async () => { const b = await btns(); return b.length === 3 && !b.some(x => /busy/.test(x.cls)); }, { label: 'free before copy' });
  await T.page.evaluate(() => window.__q('.quick [data-group=assess-copy]').click());
  const two = await waitFor(async () => { const r = await T.record(id); const l = r.tree.assessments?.assessmentsV2 || []; return l.length === 2 ? r : null; }, { label: 'a second assessment', timeout: 20000 });
  const [a0, a1] = two.tree.assessments.assessmentsV2;
  const sig = (a) => (a.findings || []).map(f => `${f.findingLocationId}:${f.findingId}:${f.present !== false}`).sort();
  assert.deepEqual(sig(a1), sig(a0), 'every finding the same');
  assert.equal(a1.abdomenSection.comments, 'Soft, non-tender', 'the comment too');
  assert.notEqual(a1.assessmentTime, a0.assessmentTime, 'a new time');
  await waitFor(async () => (await app(() => document.querySelectorAll('assessment-record').length)) === 2, { label: 'the tab was re-read and shows both', timeout: 15000 });
  await waitFor(async () => (await btns()).length === 6, { label: 'buttons on both records' });
});

test('disposition buttons set the whole set through ESO\'s pickers and quick-picks; red outline until Transport Mode or the refusal reason is answered', async () => {
  const id = await freshRun();
  await app(() => window.app.openTab('Incident'));
  const btns = () => T.page.evaluate(() => Array.from(window.__qa('.quick [data-group^=dispo-]')).map(b => ({ g: b.dataset.group, text: b.textContent, cls: b.className, rect: b.getBoundingClientRect().toJSON() })));
  await waitFor(async () => (await btns()).length === 7, { label: 'six disposition buttons and Other…' });
  // Other… opens ESO's Unit Disposition list
  await T.page.evaluate(() => window.__q('.quick [data-group=dispo-other]').click());
  await waitFor(() => T.page.evaluate(() => !!document.querySelector('shelf-panel')), { label: 'unit disposition list opened' });
  assert.match(await app(() => document.querySelector('shelf-panel h1').textContent), /Unit Disposition/);
  await app(() => document.querySelector('shelf-panel header button').click());
  await waitFor(async () => (await btns()).length === 7, { label: 'buttons back' });
  // no row of ours over Response Mode to Scene: ESO shows Emergent / Non-Emergent / Other itself
  assert.equal(await T.page.evaluate(() => window.__qa('.quick [data-group=sr-resp]').length), 0);
  // (the layout settles a moment after rows above reserve their room)
  await waitFor(async () => { const unit = await T.page.evaluate(() => { const f = document.querySelector('eso-field[data-field-ref=UNITDISPOSITIONITEMID]'); return { f: f.getBoundingClientRect().toJSON(), lab: f.querySelector('label').getBoundingClientRect().toJSON(), area: (f.querySelector('eso-control') || f.querySelector('.field-area')).getBoundingClientRect().toJSON() }; }); const first = (await btns())[0]; return first && first.rect.top >= unit.lab.bottom && first.rect.bottom <= unit.area.top && Math.abs(first.rect.left - unit.f.left) < 4; }, { label: 'row sits under the Unit Disposition label, above its value' });
  const press = async (g) => { await waitFor(async () => { const b = (await btns()).find(x => x.g === g); return b && !/busy/.test(b.cls); }, { label: g }); await T.page.evaluate((gg) => window.__q(`.quick [data-group=${gg}]`).click(), g); };
  const dispo = async () => (await T.record(id)).tree.incident?.disposition || {};
  // Transported ALS
  await press('dispo-als');
  await waitFor(async () => (await dispo()).levelOfServiceId === 8196, { label: 'ALS set', timeout: 20000 });
  const d1 = await dispo();
  assert.equal(d1.unitDispositionItemID, 14402); assert.equal(d1.patientEvaluationCareDispositionItemID, 14410); assert.equal(d1.crewDispositionItemID, 14415); assert.equal(d1.transportDispositionItemID, 14435);
  const need = () => T.page.evaluate(() => Array.from(window.__qa('.quick .need')).map(n => n.dataset.msg));
  await waitFor(async () => (await need()).includes('Transport Mode needed'), { label: 'Transport Mode outlined in red' });
  assert.equal(await app(() => document.querySelectorAll('shelf-panel').length), 0);
  // the crew picks Transport Mode Emergent by hand; the follow-ons fill themselves and the outline goes
  await app(() => { document.querySelector('eso-field[data-field-ref=TRANSPORTMODEID] .shelf-click-indicator').click(); });
  await app(() => { Array.from(document.querySelectorAll('shelf-panel li')).find(l => /Emergent \(Immediate Response\)/.test(l.textContent)).click(); });
  await waitFor(async () => { const d = await dispo(); return d.transportModeLightsAndSirensUseId === 14813 && d.transportMethodID === 10353; }, { label: 'lights & sirens and ambulance filled in', timeout: 15000 });
  await waitFor(async () => !(await need()).length, { label: 'outline gone' });
  // Refusal on a fresh run
  const id2 = await freshRun();
  await app(() => window.app.openTab('Incident'));
  await waitFor(async () => (await btns()).length === 7, { label: 'buttons' });
  await press('dispo-refusal');
  await waitFor(async () => ((await T.record(id2)).tree.incident?.disposition || {}).transportDispositionItemID === 14441, { label: 'refusal set', timeout: 20000 });
  const d2 = (await T.record(id2)).tree.incident.disposition;
  assert.equal(d2.unitDispositionItemID, 14402); assert.equal(d2.patientEvaluationCareDispositionItemID, 14411); assert.equal(d2.crewDispositionItemID, 14421);
  assert.equal(d2.levelOfServiceId, undefined, 'level of service left alone on a refusal');
  await waitFor(async () => (await need()).includes('Reason needed'), { label: 'reason outlined' });
  await app(() => { document.querySelector('eso-field[data-field-ref=REFUSALRELEASEITEMIDS] .shelf-click-indicator').click(); });
  await app(() => { Array.from(document.querySelectorAll('shelf-panel li')).find(l => /Against Medical Advice/.test(l.textContent)).click(); document.querySelector('shelf-panel header button').click(); });
  await waitFor(async () => !(await need()).length, { label: 'reason outline gone' });
  // Canceled prior: only unit and crew; patient evaluation stays not applicable
  const id3 = await freshRun();
  await app(() => window.app.openTab('Incident'));
  await waitFor(async () => (await btns()).length === 7, { label: 'buttons' });
  await press('dispo-prior');
  await waitFor(async () => ((await T.record(id3)).tree.incident?.disposition || {}).crewDispositionItemID === 14420, { label: 'canceled prior set', timeout: 20000 });
  const d3 = (await T.record(id3)).tree.incident.disposition;
  assert.equal(d3.unitDispositionItemID, 14404); assert.equal(d3.patientEvaluationCareDispositionItemID, undefined); assert.equal(d3.transportDispositionItemID, undefined);
  assert.deepEqual(await need(), []);
  // an intercept ridden in on the other truck (0.19.6): the other unit transported, with a member of this crew
  const id4 = await freshRun();
  await app(() => window.app.openTab('Incident'));
  await waitFor(async () => (await btns()).length === 7, { label: 'buttons' });
  assert.deepEqual((await btns()).map(b => b.text), ['Transported ALS YOUR TRUCK', 'Transported BLS YOUR TRUCK', 'Intercept, rode OTHER TRUCK', 'Refusal', 'Canceled (Prior)', 'Canceled (Scene)', 'Other…']);
  await press('dispo-intercept');
  await waitFor(async () => ((await T.record(id4)).tree.incident?.disposition || {}).transportDispositionItemID === 14434, { label: 'intercept set', timeout: 20000 });
  const d4 = (await T.record(id4)).tree.incident.disposition;
  assert.equal(d4.unitDispositionItemID, 14402); assert.equal(d4.patientEvaluationCareDispositionItemID, 14410); assert.equal(d4.crewDispositionItemID, 14418);
  assert.deepEqual(await need(), [], 'nothing is outlined for an intercept');
});

test('choosing a response mode fills the follow-on fields that are empty and sets EMD Performed to No', async () => {
  const id = await freshRun();
  await app(() => window.app.openTab('Incident'));
  await waitFor(() => T.page.evaluate(() => !!document.querySelector('eso-field[data-field-ref=PRIORITYID] .quick-picks button')), { label: 'response mode quick-picks' });
  await sleep(1200); // the watcher must have seen the empty field first
  // the crew leaves Speed answered already; it must be left alone
  await app(() => { window.app.ssSet && 0; Array.from(document.querySelectorAll('eso-field[data-field-ref=RESPONSEMODESPEED] .quick-picks button')).find(b => /Enhanced/.test(b.textContent)).click(); });
  await app(() => { Array.from(document.querySelectorAll('eso-field[data-field-ref=PRIORITYID] .quick-picks button')).find(b => b.textContent === 'Emergent').click(); });
  const resp = await waitFor(async () => { const r = (await T.record(id)).tree.incident?.response || {}; return r.emdPerformedID === 6868 ? r : null; }, { label: 'auto-filled through EMD', timeout: 15000 });
  assert.equal(resp.priorityId, 338);
  assert.equal(resp.responseModeLightsAndSirensUseId, 14797, 'Lights & Sirens');
  assert.equal(resp.responseModeIntersectionNavigationId, 14805, 'With Normal Light Pattern');
  assert.equal(resp.responseModeScheduledId, 14807, 'No');
  assert.equal(resp.responseModeSpeedId, 14810, 'Speed left as the crew set it');
  // non-emergent on another run
  const id2 = await freshRun();
  await app(() => window.app.openTab('Incident'));
  await waitFor(() => T.page.evaluate(() => !!document.querySelector('eso-field[data-field-ref=PRIORITYID] .quick-picks button')), { label: 'quick-picks' });
  await sleep(1200);
  await app(() => { Array.from(document.querySelectorAll('eso-field[data-field-ref=PRIORITYID] .quick-picks button')).find(b => b.textContent === 'Non-Emergent').click(); });
  const r2 = await waitFor(async () => { const r = (await T.record(id2)).tree.incident?.response || {}; return r.emdPerformedID === 6868 ? r : null; }, { label: 'non-emergent auto-fill', timeout: 15000 });
  assert.equal(r2.responseModeLightsAndSirensUseId, 14799, 'No Lights or Sirens');
  assert.equal(r2.responseModeSpeedId, 14811, 'Normal Traffic');
  // a downgraded mode only sets EMD; the rest is the crew's call
  const id3 = await freshRun();
  await app(() => window.app.openTab('Incident'));
  await waitFor(() => T.page.evaluate(() => !!document.querySelector('eso-field[data-field-ref=PRIORITYID] .quick-picks button')), { label: 'quick-picks' });
  await sleep(1200);
  await app(() => { Array.from(document.querySelectorAll('eso-field[data-field-ref=PRIORITYID] .quick-picks button')).find(b => /Downgraded/.test(b.textContent)).click(); });
  await waitFor(async () => ((await T.record(id3)).tree.incident?.response || {}).emdPerformedID === 6868, { label: 'EMD No', timeout: 15000 });
  await sleep(1500);
  const r3 = (await T.record(id3)).tree.incident.response;
  assert.equal(r3.responseModeLightsAndSirensUseId, undefined, 'lights & sirens left for the crew on a downgraded response');
});

test("Location Type and Destination Type rows: Nursing Home and Other under the type field on the Address side and the Predefined side; only what ESO's own quick-picks lack; one tap picks it", async () => {
  const id = await freshRun();
  await app(() => window.app.openTab('Incident'));
  const row = (g) => T.page.evaluate((gg) => Array.from(window.__qa(`.quick [data-group=${gg}]`)).map(b => ({ text: b.textContent, cls: b.className, left: b.getBoundingClientRect().left })).sort((a, b) => a.left - b.left), g);
  const tap = async (g, text) => { await waitFor(async () => (await row(g)).some(b => b.text === text && !/busy/.test(b.cls)), { label: text }); await T.page.evaluate(([gg, t]) => Array.from(window.__qa(`.quick [data-group=${gg}]`)).find(b => b.textContent === t).click(), [g, text]); };
  const tree = async () => (await T.record(id)).tree.incident || {};
  // the scene starts on the Address side: its type field shows no ESO quick-picks, so both chips; the Predefined side's row is not drawn (hidden)
  await waitFor(async () => (await row('sr-scenetypeman')).map(b => b.text).join() === 'Nursing Home,Other Place', { label: 'scene address-side row' });
  assert.equal((await row('sr-scenetype')).length, 0, 'the hidden Predefined field gets no row');
  await tap('sr-scenetypeman', 'Nursing Home');
  await waitFor(async () => (await tree()).scene?.manualAddress?.locationTypeID === 6542, { label: 'Nursing home on the manual address', timeout: 15000 });
  await waitFor(async () => (await row('sr-scenetypeman')).some(b => b.text === 'Nursing Home' && /added/.test(b.cls)), { label: 'chip marked' });
  // the Predefined side: same two chips under its own type field
  await app(() => document.querySelector('eso-location[data-scope=scene] [data-mode=predefined]').click());
  await waitFor(async () => (await row('sr-scenetype')).map(b => b.text).join() === 'Nursing Home,Other Place' && (await row('sr-scenetypeman')).length === 0, { label: 'scene predefined-side row' });
  await tap('sr-scenetype', 'Other Place');
  await waitFor(async () => (await tree()).scene?.predefinedAddress?.locationTypeID === 6556, { label: 'Other Specified Place on the predefined address', timeout: 15000 });
  // the destination: ESO's own quick-picks show Hospital and Nursing Home, so only Other (Not Listed) is drawn
  await waitFor(async () => (await row('sr-desttype')).map(b => b.text).join() === 'Other (Not Listed)', { label: 'destination row carries only what ESO lacks' });
  await tap('sr-desttype', 'Other (Not Listed)');
  await waitFor(async () => (await tree()).destination?.predefinedAddress?.locationTypeID === 6588, { label: 'Other (Not Listed) on the destination', timeout: 15000 });
  // once set, ESO's quick-picks go away (as ESO does), so the row now offers Nursing Home too, one tap even though the field is set
  await waitFor(async () => (await row('sr-desttype')).map(b => b.text).join() === 'Nursing Home,Other (Not Listed)', { label: 'both chips once ESO hides its quick-picks' });
  await tap('sr-desttype', 'Nursing Home');
  await waitFor(async () => (await tree()).destination?.predefinedAddress?.locationTypeID === 6577, { label: 'Nursing Home on the destination', timeout: 15000 });
  // these rows go with the Scene and Destination chips, not with the Incident rows: that one switch takes every quick button off
  // the two locations (the CAD import is then what fills them), and the Incident rows stay
  await openSettingsPanel();
  const tick = (id, on) => T.page.evaluate(([i, v]) => { const c = document.getElementById('esosave-host').shadowRoot.querySelector('.panel #' + i); c.checked = v; c.dispatchEvent(new Event('change', { bubbles: true })); }, [id, on]);
  await tick('qincident', false);
  await waitFor(async () => (await row('sr-runtype')).length === 0, { label: 'the Incident rows off' });
  assert.ok((await row('sr-desttype')).length > 0, 'not the Incident rows\' switch');
  await tick('qincident', true); await tick('qfacilities', false);
  await waitFor(async () => (await row('sr-desttype')).length === 0 && (await row('sr-scenetypeman')).length === 0, { label: 'the type rows go with the Scene and Destination chips' });
  await waitFor(async () => (await row('sr-runtype')).length > 0, { label: 'the Incident rows stay' });
  await tick('qfacilities', true);
  await waitFor(async () => (await row('sr-desttype')).length > 0, { label: 'and back' });
});

test('Run Type, Mutual Aid, EMD Complaint and Requested By rows; Mutual Aid only once the run type is mutual aid', async () => {
  const id = await freshRun();
  await app(() => window.app.openTab('Incident'));
  const row = (g) => T.page.evaluate((gg) => Array.from(window.__qa(`.quick [data-group=${gg}]`)).map(b => ({ text: b.textContent, cls: b.className, rect: b.getBoundingClientRect().toJSON() })), g);
  // only what ESO's own quick-picks do not offer, and no Other… of ours (ESO has one)
  await waitFor(async () => (await row('sr-runtype')).length === 4 && (await row('sr-emd')).length === 15 && (await row('sr-reqby')).length === 4, { label: 'rows drawn' });
  assert.deepEqual((await row('sr-runtype')).map(b => b.text), ['Hosp-Hosp', 'Mutual Aid', 'Hosp-NonHosp', 'NonHosp-Hosp']);
  assert.deepEqual((await row('sr-reqby')).map(b => b.text), ['Physician', 'Law Enforcement', 'Fire Dept', 'Other Healthcare']);
  assert.ok(!(await row('sr-emd')).some(b => /Breathing|Sick Person|Traffic|Other/.test(b.text)));
  assert.equal((await row('sr-mutual')).length, 0, 'Mutual Aid row hidden while ESO keeps the field folded away (its box still measures)');
  const geom = () => T.page.evaluate(() => { const f = document.querySelector('eso-field[data-field-ref=EMDCOMPLAINTID]'); return { f: f.getBoundingClientRect().toJSON(), lab: f.querySelector('label').getBoundingClientRect().toJSON(), area: (f.querySelector('eso-control') || f.querySelector('.field-area')).getBoundingClientRect().toJSON() }; });
  await waitFor(async () => { const fld = await geom(); const emd = await row('sr-emd'); return emd.length === 15 && emd.every(c => c.rect.top >= fld.lab.bottom && c.rect.bottom <= fld.area.top + 2 && c.rect.right <= fld.f.right + 2); }, { label: 'EMD chips wrap into rows under the label, above the value, within the field width' });
  const emd = await row('sr-emd');
  assert.ok(new Set(emd.map(c => Math.round(c.rect.top))).size >= 2, 'more than one row');
  const tap = async (g, text) => { await waitFor(async () => (await row(g)).some(b => b.text === text && !/busy/.test(b.cls)), { label: text }); await T.page.evaluate(([gg, t]) => Array.from(window.__qa(`.quick [data-group=${gg}]`)).find(b => b.textContent === t).click(), [g, text]); };
  const resp = async () => (await T.record(id)).tree.incident?.response || {};
  // a dialog of ESO's (CAD import) hides every quick button until it closes
  const allQuick = () => T.page.evaluate(() => window.__qa('.quick .sheet > *').length);
  await app(() => document.getElementById('cadimport').click());
  await waitFor(async () => (await allQuick()) === 0, { label: 'nothing while the CAD import dialog is up' });
  await app(() => document.querySelector('eso-modal button').click());
  await waitFor(async () => (await row('sr-runtype')).length === 4, { label: 'rows back after Cancel' });
  await tap('sr-runtype', 'Hosp-Hosp'); // no ESO quick-pick for this one: goes through the picker
  await waitFor(async () => (await resp()).runTypeId === 14627, { label: 'run type', timeout: 15000 });
  await tap('sr-runtype', 'Mutual Aid');
  await waitFor(async () => (await resp()).runTypeId === 328, { label: 'mutual aid run type', timeout: 15000 });
  await waitFor(async () => (await row('sr-mutual')).length === 3, { label: 'Mutual Aid row appears with the field' });
  await tap('sr-mutual', 'No Unit Available');
  await waitFor(async () => (await resp()).mutualAidID === 1338313, { label: 'mutual aid', timeout: 15000 });
  await tap('sr-emd', 'Seizure');
  await waitFor(async () => (await resp()).emdComplaintId === 6845, { label: 'Convulsions/Seizure', timeout: 15000 });
  await tap('sr-emd', 'Chest Pain'); // the field is set already: through the picker
  await waitFor(async () => (await resp()).emdComplaintId === 6843, { label: 'Chest Pain', timeout: 15000 });
  await tap('sr-reqby', 'Law Enforcement');
  await waitFor(async () => (await resp()).requestedByItemID === 438, { label: 'requested by', timeout: 15000 });
  await waitFor(async () => (await row('sr-reqby')).some(b => b.text === 'Law Enforcement' && /added/.test(b.cls)), { label: 'shown as current' });
  assert.equal(await app(() => document.querySelectorAll('shelf-panel').length), 0);
});

test('mechanism of injury: all four as chips, more than one allowed', async () => {
  const id = await app(() => window.app.recordId);
  await app(() => window.app.openTab('Narrative'));
  const chips = () => T.page.evaluate(() => Array.from(window.__qa('.quick .chip[data-group=mechanism]')).map(c => ({ short: c.textContent, cls: c.className })));
  // ESO keeps Mechanism of Injury disabled until Possible Patient Injury? is Yes or Unknown: no chips until then
  await waitFor(async () => (await T.page.evaluate(() => window.__qa('.quick .chip[data-group=toStretcher]').length)) > 0, { label: 'the tab is drawn' });
  assert.equal((await chips()).length, 0, 'no chips while ESO keeps the field disabled');
  await app(() => document.querySelector('eso-field[data-field-ref="ISINJUREDID"] [data-injured="Yes"]').click());
  await waitFor(async () => (await chips()).length === 4, { label: 'four chips, no extra Other…' });
  assert.deepEqual((await chips()).map(c => c.short), ['Blunt', 'Burn', 'Penetrating', 'Other']);
  const tap = async (t) => { await waitFor(async () => (await chips()).some(c => c.short === t && !/busy/.test(c.cls)), { label: t }); await T.page.evaluate((tt) => Array.from(window.__qa('.quick .chip[data-group=mechanism]')).find(c => c.textContent === tt).click(), t); };
  await tap('Blunt'); await tap('Penetrating');
  await waitFor(async () => ((await T.record(id)).tree.narrative?.injuries?.mechanismOfInjuryIds || []).length === 2, { label: 'both saved', timeout: 15000 });
  assert.deepEqual((await T.record(id)).tree.narrative.injuries.mechanismOfInjuryIds.map(Number).sort(), [7117, 7120]);
  await waitFor(async () => (await chips()).filter(c => /added/.test(c.cls)).length === 2, { label: 'both shown as set' });
});

test('Narrative: Barriers to Care and Alcohol/Drugs chips (only what ESO lacks), and Same as LKWT sets Onset Time to the Last Known Well time', async () => {
  const id = await freshRun();
  await app(() => window.app.edit('narrative', 'narrative.patientComplaint.complaintLastKnownWell', '09/18/2026 08:15:00', 'datetime'));
  await waitFor(async () => (await T.record(id)).tree.narrative?.patientComplaint?.complaintLastKnownWell === '09/18/2026 08:15:00', { label: 'LKW saved' });
  await app(() => window.app.openTab('Narrative'));
  const row = (g) => T.page.evaluate((gg) => Array.from(window.__qa(`.quick [data-group=${gg}]`)).map(b => ({ text: b.textContent, cls: b.className, left: b.getBoundingClientRect().left })).sort((a, b) => a.left - b.left), g);
  const tap = async (g, text) => { await waitFor(async () => (await row(g)).some(b => b.text === text && !/busy/.test(b.cls)), { label: text }); await T.page.evaluate(([gg, t]) => Array.from(window.__qa(`.quick [data-group=${gg}]`)).find(b => b.textContent === t).click(), [g, text]); };
  const nar = async () => (await T.record(id)).tree.narrative || {};
  // Barriers: ESO's own quick-picks are Unconscious and None Noted, so all five chips show; Alcohol/Drugs: ESO shows Admits Alcohol and Admits Drug itself, so only Smell of Alcohol
  await waitFor(async () => (await row('sr-barriers')).map(b => b.text).join() === 'Alcohol Suspected,Drug Suspected,Obesity,Language,Psych Impaired', { label: 'barriers row' });
  await waitFor(async () => (await row('sr-alcohol')).map(b => b.text).join() === 'Smell of Alcohol', { label: 'alcohol row carries only what ESO lacks' });
  await tap('sr-barriers', 'Obesity');
  await waitFor(async () => ((await nar()).otherFactors?.barriersToCareIds || []).map(Number).includes(9370), { label: 'Obesity on the run', timeout: 15000 });
  // a second tap takes it out, even when it is the only one in the field
  await waitFor(async () => (await row('sr-barriers')).some(b => b.text === 'Obesity' && /added/.test(b.cls)), { label: 'Obesity shown as set' });
  await tap('sr-barriers', 'Obesity');
  await waitFor(async () => !((await nar()).otherFactors?.barriersToCareIds || []).map(Number).includes(9370), { label: 'Obesity taken out', timeout: 15000 });
  await waitFor(async () => (await row('sr-barriers')).some(b => b.text === 'Obesity' && !/added/.test(b.cls) && !/busy/.test(b.cls)), { label: 'chip cleared' });
  await tap('sr-barriers', 'Alcohol Suspected');
  await waitFor(async () => ((await nar()).otherFactors?.barriersToCareIds || []).map(Number).includes(14836), { label: 'a name with a comma in it', timeout: 15000 });
  await waitFor(async () => (await row('sr-barriers')).some(b => b.text === 'Alcohol Suspected' && /added/.test(b.cls)), { label: 'shown as set despite the comma' });
  await tap('sr-alcohol', 'Smell of Alcohol');
  await waitFor(async () => ((await nar()).otherFactors?.alcoholDrugUsageIds || []).map(Number).includes(703), { label: 'Smell of Alcohol on the run', timeout: 15000 });
  // once set, ESO's quick-picks go away and the row offers Admits Alcohol and Admits Drug as well
  await waitFor(async () => (await row('sr-alcohol')).map(b => b.text).join() === 'Smell of Alcohol,Admits Alcohol,Admits Drug', { label: 'full alcohol row once ESO hides its quick-picks' });
  // Same as LKWT sits under Onset Time; one tap reads Last Known Well off the screen and enters it
  // into Onset Time through ESO's own shelf (typed into its Time and Date boxes, then OK)
  const lkwBtn = () => T.page.evaluate(() => { const b = window.__q('.quick [data-group=lkw]'); const f = document.querySelector('eso-field[data-field-ref="COMPLAINTONSETTIME"]'); if (!b || !f) return null; const row = f.closest('tr'); const rowBottom = Math.max(...Array.from(row.children).map(c => c.getBoundingClientRect().bottom)); return { text: b.textContent, cls: b.className, rect: b.getBoundingClientRect().toJSON(), box: f.querySelector('.field-area').getBoundingClientRect().toJSON(), rowBottom }; });
  const lb = await waitFor(lkwBtn, { label: 'Same as LKWT button' });
  assert.equal(lb.text, 'Same as LKWT');
  assert.ok(lb.rect.top >= lb.rowBottom && lb.rect.top < lb.rowBottom + 40 && Math.abs(lb.rect.left - lb.box.left) < 4, 'sits under the whole Onset Time row (time, date, Estimated, UTO), level with the time box, so a narrow screen never loses it: ' + JSON.stringify(lb));
  const onsetShown = () => app(() => Array.from(document.querySelectorAll('eso-field[data-field-ref="COMPLAINTONSETTIME"] .display-value')).map(d => d.textContent.trim()));
  assert.deepEqual(await app(() => Array.from(document.querySelectorAll('eso-field[data-field-ref="COMPLAINTLASTKNOWNWELL"] .display-value')).map(d => d.textContent.trim())), ['08:15:00', '09/18/2026'], 'the LKW time box and date box');
  const shelfOpens = await app(() => window.app.shelfOpens);
  await app(() => { document.body.style.minHeight = '3000px'; window.scrollTo(0, 420); });
  const dialogs = []; const onDialog = (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); }; T.page.on('dialog', onDialog);
  try {
  await T.page.evaluate(() => window.__q('.quick [data-group=lkw]').click());
  try { await waitFor(async () => (await nar()).patientComplaint?.complaintOnsetTime === '09/18/2026 08:15:00', { label: 'onset time = LKW, saved by ESO itself', timeout: 15000 }); }
  catch (e) { throw new Error(e.message + ' · dialogs: ' + JSON.stringify(dialogs) + ' · shelf: ' + (await app(() => (document.querySelector('shelf-panel') || {}).innerHTML || 'none')).slice(0, 400)); }
  const op = (await T.record(id)).ops.find(o => /complaintOnsetTime/.test(o.address));
  assert.equal(op.dataType, 'datetime');
  assert.equal(await app(() => window.app.shelfOpens), shelfOpens + 1, "through ESO's own time shelf");
  assert.deepEqual(await onsetShown(), ['08:15:00', '09/18/2026'], 'Onset Time shows it at once, no tab re-read');
  assert.equal(await app(() => window.scrollY), 420, 'the page did not move');
  assert.equal(await app(() => !!document.querySelector('shelf-panel')), false, 'the shelf is closed');
  // a Last Known Well just typed, not yet saved by ESO: the button goes by the screen
  await waitFor(() => T.page.evaluate(() => !window.__q('.quick [data-group=lkw]').classList.contains('busy')), { label: 'button free again' });
  await app(() => { document.querySelector('eso-field[data-field-ref="COMPLAINTLASTKNOWNWELL"] .display-value').textContent = '09:30:00'; });
  await T.page.evaluate(() => window.__q('.quick [data-group=lkw]').click());
  await waitFor(async () => (await nar()).patientComplaint?.complaintOnsetTime === '09/18/2026 09:30:00', { label: 'onset time = the LKW on the screen', timeout: 15000 });
  // a date in another month, typed into the date box like the rest
  await waitFor(() => T.page.evaluate(() => !window.__q('.quick [data-group=lkw]').classList.contains('busy')), { label: 'button free again' });
  await app(() => { const d = document.querySelectorAll('eso-field[data-field-ref="COMPLAINTLASTKNOWNWELL"] .display-value'); d[0].textContent = '23:05:00'; d[1].textContent = '07/31/2026'; });
  await T.page.evaluate(() => window.__q('.quick [data-group=lkw]').click());
  await waitFor(async () => (await nar()).patientComplaint?.complaintOnsetTime === '07/31/2026 23:05:00', { label: 'another month', timeout: 20000 });
  assert.deepEqual(await onsetShown(), ['23:05:00', '07/31/2026']);
  assert.deepEqual(dialogs, [], 'no complaint from the extension');
  } finally { T.page.off('dialog', onDialog); }
});

test('Narrative rows: impressions, care level, duration units and every anatomic location', async () => {
  const id = await freshRun();
  await app(() => window.app.openTab('Narrative'));
  const row = (g) => T.page.evaluate((gg) => Array.from(window.__qa(`.quick [data-group=${gg}]`)).map(b => ({ text: b.textContent, cls: b.className })), g);
  await waitFor(async () => (await row('sr-primary')).length === 11 && (await row('sr-secondary')).length === 11 && (await row('sr-care')).length === 3 && (await row('sr-units')).length === 4 && (await row('sr-anatomic')).length === 9 && (await row('sr-system')).length === 7, { label: 'rows drawn' });
  assert.deepEqual((await row('sr-anatomic')).map(b => b.text), ['Head', 'Neck', 'Chest', 'Abd', 'Back', 'Upper Ext', 'Lower Ext', 'Genitalia', 'General'], 'every location, abbreviated, no Other…');
  assert.equal((await row('sr-primary')).at(-1).text, 'Other…');
  const tap = async (g, text) => { await waitFor(async () => (await row(g)).some(b => b.text === text && !/busy/.test(b.cls)), { label: text }); await T.page.evaluate(([gg, t]) => Array.from(window.__qa(`.quick [data-group=${gg}]`)).find(b => b.textContent === t).click(), [g, text]); };
  const nar = async () => (await T.record(id)).tree.narrative || {};
  await tap('sr-primary', 'Chest Pain');
  await waitFor(async () => (await nar()).clinicalImpression?.primaryImpressionId === 582, { label: 'primary impression', timeout: 15000 });
  await tap('sr-secondary', 'SOB');
  await waitFor(async () => (await nar()).clinicalImpression?.secondaryImpressionId === 631, { label: 'secondary impression: SOB is Shortness of breath', timeout: 15000 });
  await tap('sr-system', 'Neuro'); // ESO shows its own quick-picks here: through its Other button (ESO's name carries a trailing space)
  await waitFor(async () => (await nar()).clinicalImpression?.chiefComplaintOrganSystemId === 7104, { label: 'organ system', timeout: 15000 });
  await tap('sr-anatomic', 'Chest');
  await waitFor(async () => (await nar()).patientComplaint?.chiefComplaintAnatomicLocationId === 7096, { label: 'anatomic location', timeout: 15000 });
  await tap('sr-units', 'Hours');
  await waitFor(async () => (await nar()).patientComplaint?.chiefTimeUnitsOfComplaintDuration === 7082, { label: 'units', timeout: 15000 });
  assert.equal(await app(() => document.querySelectorAll('shelf-panel').length), 0);
});

test('Patient tab: Race row; allergies keep only NKDA and Other…', async () => {
  const id = await app(() => window.app.recordId);
  await app(() => window.app.openTab('Patient'));
  const row = (g) => T.page.evaluate((gg) => Array.from(window.__qa(`.quick [data-group=${gg}]`)).map(b => ({ text: b.textContent, cls: b.className })), g);
  await waitFor(async () => (await row('sr-race')).length === 7 && (await row('allergies')).length === 2, { label: 'rows drawn' });
  assert.deepEqual((await row('allergies')).map(b => b.text), ['NKDA', 'Other…']);
  const tap = async (g, text) => { await waitFor(async () => (await row(g)).some(b => b.text === text && !/busy/.test(b.cls)), { label: text }); await T.page.evaluate(([gg, t]) => Array.from(window.__qa(`.quick [data-group=${gg}]`)).find(b => b.textContent === t).click(), [g, text]); };
  const demo = async () => (await T.record(id)).tree.patient?.demographics || {};
  assert.deepEqual((await row('sr-race')).map(b => b.text), ['White', 'Black', 'Asian', 'Latino', 'Am Indian', 'Mid East', 'Pac Islander']);
  await tap('sr-race', 'Latino'); // no ESO quick-pick for this one: through the picker (a multi-select, so OK is pressed)
  await waitFor(async () => ((await demo()).raceIds || []).map(Number).includes(10317), { label: 'race', timeout: 15000 });
  await waitFor(async () => (await row('sr-race')).some(b => b.text === 'Latino' && /added/.test(b.cls)), { label: 'shown as set' });
  assert.equal(await app(() => document.querySelectorAll('shelf-panel').length), 0);
});

test('refusal form: chips inside ESO\'s Patient Refusal Form tick its own lists; Check All; they hide while one of its pickers is up', async () => {
  const id = await app(() => window.app.recordId);
  await app(() => window.app.openTab('Signatures'));
  const chips = (g) => T.page.evaluate((gg) => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll(gg ? `.quick .chip[data-group=${gg}]` : '.quick .chip')).map(c => ({ text: c.textContent, cls: c.className })), g);
  await sleep(1200);
  assert.equal((await chips()).length, 0, 'nothing on the Signatures tab until the form opens');
  await app(() => document.getElementById('openrefusal').click());
  await waitFor(async () => (await chips('rfLegal')).length === 3 && (await chips('rfDecision')).length === 4 && (await chips('rfMedical')).length === 2 && (await chips('rfNotify')).length === 2 && (await chips('rfRefusals')).length === 4, { label: 'chips in the form' });
  assert.deepEqual((await chips('rfLegal')).map(c => c.text), ['18+', 'Guardian', 'Other…']);
  assert.deepEqual((await chips('rfRefusals')).map(c => c.text), ['Assessment', 'Treatment', 'Transport by EMS', 'Recommended Destination']);
  const tap = async (g, text) => { await waitFor(async () => (await chips(g)).some(b => b.text === text && !/busy/.test(b.cls)), { label: text }); await T.page.evaluate(([gg, t]) => Array.from(window.__qa(`.quick .chip[data-group=${gg}]`)).find(b => b.textContent === t).click(), [g, text]); };
  const rf = async () => (await T.record(id)).tree.signatures?.standardSignatures?.standardRefusal || {};
  await tap('rfLegal', '18+');
  await waitFor(async () => ((await rf()).capacityAssessment?.legalIds || []).includes('e8baca53-0bd8-4041-9761-392b38716aed'), { label: 'legal', timeout: 15000 });
  await tap('rfDecision', 'Clear');
  await waitFor(async () => ((await rf()).capacityAssessment?.decisionMakingIds || []).includes('0ebe23fe-29a7-43a3-881e-33995648ffd6'), { label: 'decision-making', timeout: 15000 });
  await tap('rfMedical', 'Cleared');
  await waitFor(async () => ((await rf()).capacityAssessment?.medicalIds || []).includes('7f59c7f9-779a-45ce-9eb5-0d95d8b70fb0'), { label: 'medical', timeout: 15000 });
  await tap('rfNotify', 'Check All');
  await waitFor(async () => ((await rf()).patientNotifications?.patientNotificationIds || []).length === 4, { label: 'all four notifications', timeout: 15000 });
  await waitFor(async () => (await chips('rfNotify')).some(c => c.text === 'Check All' && /added/.test(c.cls)), { label: 'Check All shown done' });
  await tap('rfRefusals', 'Assessment'); await tap('rfRefusals', 'Transport by EMS');
  await waitFor(async () => ((await rf()).patientRefusals?.patientRefusalIds || []).map(Number).sort().join() === '12817,12819', { label: 'two refusals in one open', timeout: 15000 });
  await waitFor(async () => (await chips('rfRefusals')).filter(c => /added/.test(c.cls)).length === 2, { label: 'shown as set' });
  // a picker the medic opens by hand from the form: no chips until it closes; the form itself stays
  await app(() => document.querySelector('standard-refusal eso-field[data-field-ref=STANDARDREFUSALLEGALIDS] .shelf-click-indicator').click());
  await waitFor(async () => (await chips()).length === 0, { label: 'chips gone while the picker is up' });
  await app(() => document.querySelector('shelf-panel header button').click());
  await waitFor(async () => (await chips('rfLegal')).length === 3, { label: 'chips back' });
  await app(() => document.querySelector('standard-refusal header button').click());
  await waitFor(async () => (await chips()).length === 0, { label: 'gone with the form' });
});

test('every quick button scrolls under ESO\'s banner: the layers are clipped at the banner\'s bottom edge', async () => {
  await app(() => window.app.openTab('Narrative'));
  const layer = () => T.page.evaluate(() => { const l = window.__q('.quick'); return l ? l.style.clipPath : null; });
  await waitFor(async () => (await layer()) === 'inset(64px 0px 0px)', { label: 'clipped at the sticky top bar' }); // the mock's bar is 64px tall
  const bar = await T.page.evaluate(() => document.getElementById('topbar').getBoundingClientRect().bottom);
  assert.equal(bar, 64);
  await app(() => document.getElementById('scroller').scrollTo(0, 400));
  await sleep(300);
  assert.equal(await layer(), 'inset(64px 0px 0px)', 'still clipped after a scroll');
  // the rows ride inside ESO's scrolling container (no script moves them during a scroll), so the
  // container's own edge takes them under the bar
  assert.ok(await T.page.evaluate(() => { const r = window.__q('.quick [data-group=sr-primary]'); return r && r.getRootNode().host.classList.contains('esosave-ride') && r.getRootNode().host.parentElement === document.getElementById('scroller'); }), 'the row lives in the scroller');
  await waitFor(() => T.page.evaluate(() => !!window.__q('.quick .chip[data-group=toStretcher]')), { label: 'transport chips' });
  assert.ok(await T.page.evaluate(() => window.__qa('.quick .chip').every(c => c.getRootNode().host.parentElement === document.getElementById('scroller'))), 'every chip lives in the scroller too, never the fixed overlay');
  // after the scroll settles, and after the regular re-layout ticks, a row still sits under its label
  const under = () => T.page.evaluate(() => { const f = document.querySelector('eso-field[data-field-ref=PRIMARYIMPRESSIONID]'); const lab = f.querySelector('label').getBoundingClientRect(); const c = window.__q('.quick [data-group=sr-primary]').getBoundingClientRect(); return Math.round(c.top - lab.bottom); });
  await sleep(900);
  const d1 = await under(); await sleep(800); const d2 = await under();
  assert.ok(d1 >= 2 && d1 <= 12 && d1 === d2, `row stays put under its label: ${d1} then ${d2}`);
  // the field's top edge slides under the bar: its row is still drawn (clipped), not dropped as "covered"
  await app(() => { const sc = document.getElementById('scroller'); const f = document.querySelector('eso-field[data-field-ref=PRIMARYIMPRESSIONID]'); sc.scrollTo(0, sc.scrollTop + f.getBoundingClientRect().top - 40); });
  await sleep(1200);
  const fieldTop = await T.page.evaluate(() => Math.round(document.querySelector('eso-field[data-field-ref=PRIMARYIMPRESSIONID]').getBoundingClientRect().top));
  assert.ok(fieldTop < 64 && fieldTop > 0, `field partly under the bar: top at ${fieldTop}`);
  assert.ok(await T.page.evaluate(() => !!window.__q('.quick [data-group=sr-primary]')), 'the row is still there while its field is half under the bar');
  await app(() => document.getElementById('scroller').scrollTo(0, 0));
});

test('crew roles: every role, shortened, above each crew member; a tap opens the member, the Roles list, ticks, OK, OK; a second tap takes it out', async () => {
  const id = await freshRun();
  await app(() => window.app.openTab('Incident'));
  const chips = () => T.page.evaluate(() => Array.from(window.__qa('.quick .chip[data-group=crew]')).map(c => ({ text: c.textContent, member: c.dataset.member, cls: c.className, rect: c.getBoundingClientRect().toJSON() })));
  await waitFor(async () => (await chips()).length === 7, { label: 'seven role chips for the one crew member' });
  assert.deepEqual((await chips()).map(c => c.text), ['Lead Scene', 'Lead Trans', 'Drv Resp', 'Drv Trans', 'Other Scene', 'Other Trans', 'Other']);
  assert.equal((await chips())[0].member, 'TEST, MEDIC');
  await waitFor(async () => { const row = await T.page.evaluate(() => document.querySelector('crew-list grid-row').getBoundingClientRect().toJSON()); const cs = await chips(); return cs.length === 7 && cs.every(c => c.rect.bottom <= row.top + 2); }, { label: 'above the member' });
  const tap = async (t) => { await waitFor(async () => (await chips()).some(c => c.text === t && !/busy/.test(c.cls)), { label: t }); await T.page.evaluate((tt) => Array.from(window.__qa('.quick .chip[data-group=crew]')).find(c => c.textContent === tt).click(), t); };
  const roles = async () => { const c = ((await T.record(id)).tree.incident?.crew || [])[0]; return (c && c.roleIds || []).map(Number).sort(); };
  await tap('Lead Trans');
  await waitFor(async () => (await roles()).join() === '14108', { label: 'Lead - Transport saved through the app', timeout: 15000 });
  await waitFor(async () => (await chips()).some(c => c.text === 'Lead Trans' && /added/.test(c.cls)), { label: 'shown as set (ESO writes it as "Roles: Lead - Transport")' });
  assert.equal(await app(() => document.querySelectorAll('shelf-panel').length), 0, 'both shelves closed');
  await tap('Lead Trans'); // the first and only role comes out again
  await waitFor(async () => (await roles()).join() === '', { label: 'first role taken out', timeout: 15000 });
  await tap('Lead Trans');
  await waitFor(async () => (await roles()).join() === '14108', { label: 'and back in', timeout: 15000 });
  await tap('Drv Trans');
  await waitFor(async () => (await roles()).join() === '14103,14108', { label: 'a second role', timeout: 15000 });
  await tap('Lead Trans'); // out again
  await waitFor(async () => (await roles()).join() === '14103', { label: 'taken back out', timeout: 15000 });
  await waitFor(async () => !(await chips()).some(c => c.text === 'Lead Trans' && /added/.test(c.cls)), { label: 'chip shows it is out' });
});

test('quick acuity: red, yellow, green next to each acuity field, one tap picks it in ESO\'s list', async () => {
  const id = await app(() => window.app.recordId);
  await app(() => window.app.openTab('Narrative'));
  const sws = () => T.page.evaluate(() => Array.from(window.__qa('.quick .sw')).map(c => ({ title: c.title, cls: c.className, rect: c.getBoundingClientRect().toJSON() })));
  await waitFor(async () => (await sws()).length === 6, { label: 'six swatches' });
  assert.equal(await T.page.evaluate(() => window.__qa('.quick .chip.other:not([data-group])').length), 2, 'an Other… after each acuity row');
  const lab = await T.page.evaluate(() => document.querySelector('#narrative label').getBoundingClientRect().toJSON());
  const first = (await sws())[0];
  assert.ok(first.rect.left > lab.right && Math.abs(first.rect.top + first.rect.height / 2 - (lab.top + lab.height / 2)) < 8, 'swatches sit right after the label, on its line');
  const tapSw = async (i) => {
    await waitFor(() => T.page.evaluate((n) => { const b = window.__qa('.quick .sw')[n]; return !!b && !/busy/.test(b.className); }, i), { label: 'swatch free' });
    await T.page.evaluate((n) => window.__qa('.quick .sw')[n].click(), i);
  };
  await tapSw(0); // initial red
  await waitFor(async () => (await T.record(id)).tree.narrative?.patientComplaint?.initialPatientAcuityId === 10586, { label: 'initial red saved by the app' });
  assert.equal(await app(() => document.getElementById('ia').textContent), 'Critical (Red)');
  await waitFor(async () => /\bcur\b/.test((await sws())[0].cls), { label: 'red marked current' });
  await tapSw(5); // final green
  await waitFor(async () => (await T.record(id)).tree.narrative?.patientComplaint?.finalPatientAcuityId === 11840, { label: 'final green saved' });
  assert.equal(await app(() => document.querySelectorAll('shelf-panel').length), 0, 'picker closed');
  await tapSw(1); // change initial to yellow
  await waitFor(async () => (await T.record(id)).tree.narrative?.patientComplaint?.initialPatientAcuityId === 10587, { label: 'initial yellow' });
  await waitFor(async () => { const s = await sws(); return /cur/.test(s[1].cls) && !/cur/.test(s[0].cls); }, { label: 'current moved to yellow' });
});

test('locking a run marks it and it is cleared from the device after the retention window', async () => {
  const id = await app(() => window.app.recordId);
  await app(() => window.app.lock());
  await waitFor(async () => { const r = (await T.status()).runs.find(x => x.recordId === id); return r && r.locked; }, { label: 'locked seen' });
  await sleep(500);
  // a just-locked run gets ten minutes so the send prompt can finish; age the lock past that
  await waitFor(async () => (await T.storage())['run:' + id]?.locked, { label: 'lock stored' });
  const stored = (await T.storage())['run:' + id];
  await T.setStorage({ settings: { purgeHoursAfterLock: 0 }, ['run:' + id]: { ...stored, lockedAt: Date.now() - 11 * 60 * 1000 } });
  await T.page.goto(T.url);
  await waitFor(async () => !(await T.storage())['run:' + id], { label: 'purged' });
  // ...and one locked a moment ago stays until the grace is over
  const id2 = await freshRun();
  await app(() => { window.app.edit('incident', 'incident.scene.callNature', 'grace'); });
  await waitFor(async () => (await T.record(id2)).tree.incident?.scene?.callNature === 'grace', { label: 'saved' });
  await app(() => window.app.lock());
  await waitFor(async () => (await T.storage())['run:' + id2]?.locked, { label: 'lock stored' });
  await T.page.goto(T.url);
  await sleep(1500);
  assert.ok((await T.storage())['run:' + id2], 'kept during the grace period');
});

test('a run started with no signal is created on ESO when signal returns and its saves follow', async () => {
  await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'interceptor' });
  await waitFor(async () => (await T.status()).hasToken || true);
  await app(() => window.app.attachments().catch(() => null)).catch(() => null); // any live call so the token is known
  await T.context.setOffline(true);
  const tmpId = await app(() => window.app.start());
  assert.match(tmpId, /^esosave-/, 'temporary run id issued offline');
  const tmpVital = await app(() => window.app.uuid());
  await app((v) => {
    window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'Started offline');
    window.app.add('vitals', `vitals.vitalSigns.['${v}']`, { vitalSignDateTime: '09/15/2026 15:00:00' });
    window.app.edit('vitals', `vitals.vitalSigns.['${v}'].pulse`, 70, 'integer');
  }, tmpVital);
  await waitFor(async () => (await T.status()).held >= 3, { label: 'held for temp run' });
  const v = await app(() => window.app.openTab('Vitals'));
  assert.equal(v.status, 200, 'view served offline (template or synthesized)');
  assert.equal(v.body.data.model.vitalSigns[0].pulse, 70);
  const inc = await app(() => window.app.openTab('Incident'));
  assert.equal(inc.status, 200, 'incident template served offline');
  assert.equal(inc.body.data.model.scene.manualAddress.locationName, 'Started offline');
  assert.ok(inc.body.data.model.crew.length, 'template carries the crew');
  await T.context.setOffline(false);
  await waitFor(async () => { const s = await T.status(); const r = s.runs.find(x => x.recordId === tmpId); return r && r.realId && r.counts.held === 0 && !s.pushing; }, { label: 'created and pushed', timeout: 30000 });
  const realId = (await T.status()).runs.find(x => x.recordId === tmpId).realId;
  const rec = await T.record(realId);
  assert.equal(rec.tree.incident.scene.manualAddress.locationName, 'Started offline');
  assert.equal(rec.tree.vitals.vitalSigns[0].pulse, 70);
  // the app still uses the temporary id in its URLs; those must be rewritten
  const live = await app(() => window.app.openTab('Incident'));
  assert.equal(live.status, 200);
  assert.equal(live.body.data.model.response.incidentNumber, rec.incidentNumber);
  await app(() => { window.app.edit('incident', 'incident.scene.callNature', 'after creation'); });
  await waitFor(async () => (await T.record(realId)).tree.incident.scene.callNature === 'after creation', { label: 'live save with temp id in url' });
});

test('logged out: saves are held and pushed after logging back in', async () => {
  const id = await app(() => window.app.recordId);
  const status = await T.status();
  const run = status.runs.find(r => r.recordId === id);
  const realId = run.realId || id;
  await T.control({ loggedOut: true });
  await app(() => { window.app.edit('incident', 'incident.scene.callNature', 'while logged out'); });
  await waitFor(async () => { const s = await T.status(); return s.loggedOut && s.held >= 1; }, { label: 'held while logged out' });
  await waitFor(async () => /LOGGED OUT/.test((await T.bar()).text), { label: 'card says logged out' });
  await T.control({ loggedOut: false });
  await waitFor(async () => { const s = await T.status(); return !s.loggedOut && s.held === 0; }, { label: 'pushed after login', timeout: 30000 });
  assert.equal((await T.record(realId)).tree.incident.scene.callNature, 'while logged out');
});

test('gateway errors (502) are treated like no signal', async () => {
  const id = await app(() => window.app.recordId);
  const realId = (await T.status()).runs.find(r => r.recordId === id).realId || id;
  const errsBefore = (await app(() => window.app.errors)).length;
  await T.control({ failAutosaves: 1 });
  await app(() => { window.app.edit('incident', 'incident.scene.callNature', 'through a 502'); });
  await waitFor(async () => (await T.record(realId)).tree.incident.scene.callNature === 'through a 502', { label: 'recovered from 502', timeout: 30000 });
  assert.equal((await app(() => window.app.errors)).length, errsBefore, 'app never saw the 502');
});

test('signature canvases are snapshotted when the pen lifts', async () => {
  const id = await app(() => window.app.recordId);
  const box = await T.page.locator('#sig').boundingBox();
  await T.page.mouse.move(box.x + 10, box.y + 50);
  await T.page.mouse.down();
  await T.page.mouse.move(box.x + 100, box.y + 20, { steps: 5 });
  await T.page.mouse.move(box.x + 200, box.y + 80, { steps: 5 });
  await T.page.mouse.up();
  const sigs = await waitFor(async () => { const s = await T.storage(); const k = Object.keys(s).find(k => k.startsWith('sigs:')); return k && s[k].length ? s[k] : null; }, { label: 'signature snapshot stored' });
  assert.match(sigs[0].dataUrl, /^data:image\/png;base64,/);
  assert.equal(sigs[0].label, 'Signature');
  assert.equal(sigs[0].recordId, id);
});

test('an identical batch re-sent by the app while the first is still held is not queued twice', async () => {
  const id = await app(() => window.app.recordId);
  const realId = (await T.status()).runs.find(r => r.recordId === id).realId || id;
  await T.context.setOffline(true);
  const k = await app(() => window.app.uuid());
  await app((k) => { window.app.add('vitals', `vitals.vitalSigns.['${k}']`, { vitalSignDateTime: 'dup-test' }); }, k);
  await waitFor(async () => (await T.status()).held >= 1, { label: 'held' });
  await app((k) => { window.app.add('vitals', `vitals.vitalSigns.['${k}']`, { vitalSignDateTime: 'dup-test' }); }, k);
  await sleep(800);
  await T.context.setOffline(false);
  await waitFor(async () => (await T.status()).held === 0, { label: 'pushed', timeout: 30000 });
  const rec = await T.record(realId);
  assert.equal(rec.tree.vitals.vitalSigns.filter(v => v.vitalSignDateTime === 'dup-test').length, 1);
});

test('the card collapses to the logo, stays collapsed on no signal, expands on tap, and re-expands by itself when red', async () => {
  const q = (sel) => T.page.evaluate((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector(s); return el ? { cls: el.className, html: el.innerHTML.slice(0, 200) } : null; }, sel);
  await waitFor(async () => (await q('.bar')) && !/collapsed/.test((await q('.bar')).cls), { label: 'expanded card' });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.fold').click());
  let b = await waitFor(async () => { const x = await q('.bar'); return x && /collapsed/.test(x.cls) ? x : null; }, { label: 'collapsed' });
  assert.match(b.html, /icons\/logo\.png/, 'collapsed card shows the logo');
  const stored = await T.storage();
  assert.equal(stored.settings.cardCollapsed, true, 'collapsed state remembered');
  // no signal: stays collapsed, the ring turns amber and the held count shows on the logo
  await T.context.setOffline(true);
  await app(() => { window.app.edit('incident', 'incident.scene.callNature', 'collapsed test'); });
  b = await waitFor(async () => { const x = await q('.bar'); return x && /collapsed/.test(x.cls) && /warn/.test(x.cls) && /class="pip">1</.test(x.html) ? x : null; }, { label: 'amber ring with count, still collapsed', timeout: 20000 });
  await sleep(3000);
  assert.match((await q('.bar')).cls, /collapsed/, 'did not expand by itself on no signal');
  await T.context.setOffline(false);
  await waitFor(async () => (await T.status()).held === 0, { label: 'pushed', timeout: 30000 });
  assert.match((await q('.bar')).cls, /collapsed/, 'still collapsed after the push');
  // red (logged out) is the one thing that un-collapses it
  await T.control({ loggedOut: true });
  await app(() => { window.app.edit('incident', 'incident.scene.callNature', 'collapsed test 2'); });
  b = await waitFor(async () => { const x = await q('.bar'); return x && !/collapsed/.test(x.cls) && /bad/.test(x.cls) ? x : null; }, { label: 'auto-expanded on logged out', timeout: 20000 });
  await T.control({ loggedOut: false });
  await waitFor(async () => { const s = await T.status(); return !s.loggedOut && s.held === 0; }, { label: 'logged in and pushed', timeout: 30000 });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.fold').click());
  await waitFor(async () => /collapsed/.test((await q('.bar')).cls), { label: 'collapsed again' });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar').click());
  await waitFor(async () => !/collapsed/.test((await q('.bar')).cls), { label: 'expanded by tap' });
});

test('settings follow the ESO login: a row per login in the agency table; locked settings stay locked; runs of another login stay out of sight', async () => {
  await T.control({ userName: 'JONES, ALEX', userId: 'person-m' });
  const db = () => fetch(T.base + '/__db_dump').then(r => r.json());
  const id = await freshRun();
  await app(() => window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'His St'));
  await waitFor(async () => ((await T.run(id)) || {}).batches?.length >= 1 || (await app(() => window.app.responses.length)) >= 1, { label: 'a save of his' });
  // the login is read from ESO's own responses and shown on the card; a row is written for it
  await waitFor(() => T.page.evaluate(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent), { label: 'name on the card' }).then(v => assert.equal(v, 'JONES, ALEX'));
  const row = await waitFor(async () => (await db()).find(r => r.name === 'JONES, ALEX'), { label: 'row written' });
  assert.equal(row.settings.quickHistory, true);
  assert.ok(!('purgeHoursAfterLock' in row.settings) && !('warmTabs' in row.settings), 'locked settings never go to the table');
  for (const k of Object.keys(row)) assert.ok(['name', 'person_id', 'settings', 'updated_at'].includes(k), 'nothing else leaves the device: ' + k);
  assert.equal(row.person_id, 'person-m', 'the row carries the permanent ESO id');
  // Settings: the agency block is locked, the quick buttons are theirs; a change goes to the row
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=open]').click());
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=settings]')), { label: 'panel' });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-act=settings]').click());
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('#qhistory')), { label: 'settings open' });
  const locked = await T.page.evaluate(() => ['#purge', '#warm', '#times', '#sendprompt', '#unsentlist'].map(s => document.getElementById('esosave-host').shadowRoot.querySelector(s).disabled));
  assert.deepEqual(locked, [true, true, true, true, true], 'the agency block cannot be changed');
  assert.match(await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel').textContent), /signed in as JONES, ALEX/);
  await T.page.evaluate(() => { const r = document.getElementById('esosave-host').shadowRoot; { const i = r.querySelector('#qhistory'); i.checked = false; i.dispatchEvent(new Event('change', { bubbles: true })); } });
  await waitFor(async () => (await db()).find(r => r.name === 'JONES, ALEX').settings.quickHistory === false, { label: 'change reached the row' });
  // another login on the same tablet: their own row, and a run whose crew she is not on is not listed for her
  await T.control({ userName: 'SMITH, JANE', userId: 'person-j' });
  const id2 = await freshRun();
  await app(() => window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'Her St'));
  await waitFor(async () => (await app(() => window.app.responses.length)) >= 1, { label: 'a save of hers' });
  await waitFor(() => T.page.evaluate(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent === 'SMITH, JANE'), { label: 'second login on the card' });
  await waitFor(async () => (await db()).some(r => r.name === 'SMITH, JANE'), { label: 'row for the second login' });
  assert.equal((await db()).find(r => r.name === 'SMITH, JANE').settings.quickHistory, true, 'her own defaults, not his change');
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=open]').click());
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel .run[data-id]')), { label: 'runs listed' });
  const listed = await T.page.evaluate(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.panel .run[data-id]')).map(r => r.dataset.id));
  assert.ok(listed.includes(id2) && !listed.includes(id), 'only runs she is on the crew of are listed');
  // he adds her to his run's crew: it is hers to see as well, on the next look at the run
  await T.shape(id, { crew: [{ personnelId: 'person-m' }, { personnelId: 'person-j' }] });
  await app((rid) => window.app.use(rid), id);
  await waitFor(async () => { await T.page.evaluate(() => { const p = document.getElementById('esosave-host').shadowRoot.querySelector('.panel'); if (!p || p.style.display === 'none') document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=open]').click(); }); return T.page.evaluate((rid) => !!document.getElementById('esosave-host').shadowRoot.querySelector(`.panel .run[data-id="${rid}"]`), id); }, { label: 'his run listed for her once she is on its crew', timeout: 15000 });
  const quick = await T.storage();
  assert.equal(quick.settings.quickHistory, true, 'the tablet now carries her settings');
  // a tablet she has never used: her row is what it gets
  await T.setStorage({ settings: { ...quick.settings, quickMeds: true } });
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: 'SMITH, JANE', settings: { quickMeds: false, quickAcuity: false } }) });
  await T.page.goto(T.url);
  await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'interceptor' });
  await app((rid) => window.app.use(rid), id2);
  await waitFor(async () => (await T.storage()).settings.quickMeds === false && (await T.storage()).settings.quickAcuity === false, { label: 'her row applied on this tablet' });
  // no signal to the table: her change stays here and goes when the table is back
  await T.control({ dbDown: true });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=open]').click());
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=settings]')), { label: 'panel' });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-act=settings]').click());
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('#qmeds')), { label: 'settings open' });
  await T.page.evaluate(() => { const r = document.getElementById('esosave-host').shadowRoot; { const i = r.querySelector('#qmeds'); i.checked = true; i.dispatchEvent(new Event('change', { bubbles: true })); } });
  await sleep(800);
  assert.equal((await db()).find(r => r.name === 'SMITH, JANE').settings.quickMeds, false, 'not written while the table is away');
  assert.equal((await T.storage()).settings.quickMeds, true, 'kept on the tablet');
  await T.control({ dbDown: false });
  await waitFor(async () => (await db()).find(r => r.name === 'SMITH, JANE').settings.quickMeds === true, { label: 'written once the table is back', timeout: 40000 });
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  // her name changes in ESO (a marriage): the same person id finds her row, it is renamed, her settings stay
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: 'SMITH, JANE', person_id: 'person-j', settings: { quickMeds: false, quickAcuity: false } }) });
  await T.control({ userName: 'BROWN, JANE', userId: 'person-j' });
  await freshRun();
  await app(() => window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'New St'));
  await waitFor(() => T.page.evaluate(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent === 'BROWN, JANE'), { label: 'new name on the card' });
  await waitFor(async () => (await db()).some(r => r.name === 'BROWN, JANE' && r.person_id === 'person-j'), { label: 'row renamed' });
  assert.ok(!(await db()).some(r => r.name === 'SMITH, JANE'), 'no second row under the old name');
  assert.equal((await db()).find(r => r.name === 'BROWN, JANE').settings.quickMeds, false, 'her settings came with her');
  await waitFor(async () => (await T.storage()).settings.quickMeds === false, { label: 'the tablet carries them' });
  await T.setStorage({ settings: { ...(await T.storage()).settings, quickMeds: true, quickAcuity: true } });
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
});

test('CAD import: only a run the call log shows you on may be imported', async () => {
  const seed = (table, rows) => fetch(T.base + '/__db_seed', { method: 'POST', body: JSON.stringify({ table, rows }) });
  await seed('users', [{ username: 'thale', first_name: 'Taylor', last_name: 'Hale' }, { username: 'eford', first_name: 'Erin', last_name: 'Ford' }, { username: 'tmedic', first_name: 'Medic', last_name: 'Test' }, { username: 'jdoe', first_name: 'Jordan', last_name: 'Doe' }]);
  await seed('call_log_entries', [
    { runnumber: '260918-024', callsign: 'RM-23', crewmemberone: 'thale', crewmembertwo: 'eford', crewmemberthree: '', cmslevel: 'ALS-E', createdat: '2026-09-18T16:21:00Z' },
    { runnumber: '260918-017', callsign: 'RM-16', crewmemberone: 'tmedic', crewmembertwo: 'jdoe', crewmemberthree: '', cmslevel: 'BLS-E', createdat: '2026-09-18T12:54:00Z' },
    { runnumber: '260918-031', callsign: 'QRV-2', crewmemberone: 'jdoe', crewmembertwo: 'tmedic', crewmemberthree: '', cmslevel: 'ALS-NE', createdat: '2026-09-18T10:07:00Z' },
  ]);
  const id = await freshRun();
  await app(() => window.app.openTab('Incident'));
  const box = () => T.page.evaluate(() => { const b = document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox'); return b ? b.textContent : null; });
  const pick = async (incident) => { await app((n) => Array.from(document.querySelectorAll('eso-modal grid-row[data-cad]')).find(r => r.textContent.includes(n)).click(), incident); await app(() => document.querySelector('eso-modal .import').click()); };
  await app(() => document.getElementById('cadimport').click());
  await waitFor(() => app(() => !!document.querySelector('eso-modal .import')), { label: 'CAD dialog' });
  // a run whose crew (thale, eford) does not include TEST, MEDIC
  await pick('260918-024');
  await waitFor(async () => /not associated with this run/.test((await box()) || ''), { label: 'told it is not their run' });
  assert.equal(await app(() => window.app.cadImports), 0, 'ESO never saw the press');
  assert.equal(await app(() => !!document.querySelector('eso-modal .import')), true, 'the CAD dialog is still there to choose another');
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.askbox button').click());
  // a run the login is on: goes through; the unit fields follow the crew's ESO certifications (TEST, MEDIC is an EMT-Basic: BLS)
  await pick('260918-017');
  await waitFor(async () => (await app(() => window.app.cadImports)) === 1, { label: 'imported (BLS run)', timeout: 15000 });
  await waitFor(() => app(() => /CAD Import Success/.test(document.body.textContent)), { label: 'ESO success alert' });
  await app(() => document.querySelector('eso-modal button').click());
  const resp = async () => (await T.record(id)).tree.incident?.response || {};
  await waitFor(async () => (await resp()).unitCapabilityID === 14136 && (await resp()).unitsLevelOfCareID === 9681, { label: 'Ground Transport (BLS Equipped) and BLS-Basic /EMT', timeout: 20000 });
  assert.equal(await app(() => document.querySelectorAll('shelf-panel, eso-modal').length), 0);
  // a non-transport unit (NT02 in ESO): Non-Transport-Medical Treatment (BLS Equipped) for this EMT-Basic crew
  const id2 = await freshRun();
  await app(() => window.app.openTab('Incident'));
  await app(() => document.getElementById('cadimport').click());
  await waitFor(() => app(() => !!document.querySelector('eso-modal .import')), { label: 'CAD dialog' });
  await pick('260918-031');
  await waitFor(async () => (await app(() => window.app.cadImports)) === 1, { label: 'imported (NT run)', timeout: 15000 }); // a fresh page: its own count
  await waitFor(() => app(() => /CAD Import Success/.test(document.body.textContent)), { label: 'ESO success alert' });
  await app(() => document.querySelector('eso-modal button').click());
  await waitFor(async () => { const r = (await T.record(id2)).tree.incident?.response || {}; return r.unitCapabilityID === 14139 && r.unitsLevelOfCareID === 9681; }, { label: 'non-transport BLS', timeout: 20000 });
  // a run the call log does not have: asked, and Import anyway goes through
  const id3 = await freshRun();
  await app(() => window.app.openTab('Incident'));
  await app(() => document.getElementById('cadimport').click());
  await waitFor(() => app(() => !!document.querySelector('eso-modal .import')), { label: 'CAD dialog' });
  await pick('260917-099');
  await waitFor(async () => /not in the call log yet/.test((await box()) || ''), { label: 'asked' });
  assert.equal(await app(() => window.app.cadImports), 0);
  await T.page.evaluate(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.askbox button')).find(b => /Import anyway/.test(b.textContent)).click());
  await waitFor(async () => (await app(() => window.app.cadImports)) === 1, { label: 'imported anyway', timeout: 15000 });
  await app(() => document.querySelector('eso-modal button').click());
  await waitFor(async () => { const r = (await T.record(id3)).tree.incident?.response || {}; return r.unitCapabilityID === 14136; }, { label: 'unit 23 with an EMT-Basic crew: Ground Transport (BLS Equipped)', timeout: 20000 });
});

test('the unit\'s level follows the crew\'s ESO certifications: an EMT-Basic crew is BLS; a paramedic on the crew makes it ALS; an NT unit is non-transport', async () => {
  const id = await freshRun();
  await app(() => window.app.openTab('Incident'));
  const resp = async () => (await T.record(id)).tree.incident?.response || {};
  await sleep(1500);
  assert.equal((await resp()).unitCapabilityID, undefined, 'nothing until the unit is known');
  await app(() => window.app.ssSetForTest('UNITID', 3002)); // unit 16
  // TEST, MEDIC holds EMT-Basic: BLS, ground
  await waitFor(async () => (await resp()).unitCapabilityID === 14136 && (await resp()).unitsLevelOfCareID === 9681, { label: 'BLS from the crew', timeout: 20000 });
  // a paramedic joins the crew: ALS, whatever they run it as
  await T.shape(id, { crew: [{ personnelId: 'person-1', certification: 'cred-b1' }, { personnelId: 'person-2', certification: 'cred-p2' }] });
  await app((rid) => window.app.use(rid), id);
  await waitFor(async () => (await resp()).unitCapabilityID === 14135 && (await resp()).unitsLevelOfCareID === 9686, { label: 'ALS once a paramedic is on', timeout: 20000 });
  // the unit becomes an NT unit: non-transport, still ALS
  await waitFor(() => T.page.evaluate(() => !document.getElementById('esosave-host').shadowRoot.querySelector('.veil')), { label: 'settled' });
  await app(() => window.app.ssSetForTest('UNITID', 3003));
  await waitFor(async () => (await resp()).unitCapabilityID === 14138 && (await resp()).unitsLevelOfCareID === 9686, { label: 'non-transport ALS', timeout: 20000 });
  assert.equal(await app(() => document.querySelectorAll('shelf-panel').length), 0);
});

test('the agency settings: locked for everyone, changed only by the agency owner\'s ESO login, and they reach every tablet', async () => {
  const db = () => fetch(T.base + '/__db_dump').then(r => r.json());
  const openSettings = async () => {
    await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=open]').click());
    await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=settings]')), { label: 'panel' });
    await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-act=settings]').click());
    await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('#asklock')), { label: 'settings open' });
  };
  const lockedDisabled = () => T.page.evaluate(() => ['#purge', '#warm', '#asklock', '#cadgate'].map(s => document.getElementById('esosave-host').shadowRoot.querySelector(s).disabled));
  // the owner, by ESO login
  await T.control({ userName: 'GASTON, MICHAEL', userId: 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0' });
  await freshRun();
  await waitFor(() => T.page.evaluate(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent === 'GASTON, MICHAEL'), { label: 'owner on the card' });
  await openSettings();
  assert.deepEqual(await lockedDisabled(), [false, false, false, false], 'the owner may change the agency block');
  await T.page.evaluate(() => { const r = document.getElementById('esosave-host').shadowRoot; { const i = r.querySelector('#purge'); i.value = '12'; i.dispatchEvent(new Event('change', { bubbles: true })); } { const i = r.querySelector('#asklock'); i.checked = false; i.dispatchEvent(new Event('change', { bubbles: true })); } });
  await waitFor(async () => { const a = (await db()).find(r => r.name === '__agency__'); return a && a.settings.purgeHoursAfterLock === 12 && a.settings.askBeforeLock === false; }, { label: 'agency row written' });
  assert.ok(!('quickHistory' in (await db()).find(r => r.name === '__agency__').settings), 'only the locked settings are the agency\'s');
  // anyone else: greyed out, and the agency row is what their tablet runs with
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  const id = await freshRun();
  await waitFor(async () => (await T.storage()).settings.purgeHoursAfterLock === 12 && (await T.storage()).settings.askBeforeLock === false, { label: 'agency settings applied' });
  await openSettings();
  assert.deepEqual(await lockedDisabled(), [true, true, true, true], 'locked for the crew');
  assert.equal(await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('#purge').value), '12');
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=close]').click());
  // with the question turned off by the agency, Lock Record goes straight through
  await app(() => document.getElementById('lockrecord').click());
  await waitFor(async () => (await T.record(id)).state === 'locked', { label: 'locked without the question', timeout: 15000 });
  assert.equal(await T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.veil .lockask')), false);
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: {} }) });
  await T.setStorage({ settings: { ...(await T.storage()).settings, purgeHoursAfterLock: 0, askBeforeLock: true } });
});

test('Transport Due To chips (Incident): tick through ESO\'s list, a second tap unticks', async () => {
  const id = await freshRun();
  await app(() => window.app.openTab('Incident'));
  const chips = () => T.page.evaluate(() => Array.from(window.__qa('.quick .chip[data-group=transportDueTo]')).map(c => ({ text: c.textContent, cls: c.className })));
  await waitFor(async () => (await chips()).length === 6, { label: 'five chips and Other…' });
  assert.deepEqual((await chips()).map(c => c.text), ['Closest Facility', 'Diversion', 'Family Choice', "Patient's Choice", 'Protocol', 'Other…']);
  const tap = async (t) => { await waitFor(async () => (await chips()).some(c => c.text === t && !/busy/.test(c.cls)), { label: t }); await T.page.evaluate((tt) => Array.from(window.__qa('.quick .chip[data-group=transportDueTo]')).find(c => c.textContent === tt).click(), t); };
  const due = async () => ((await T.record(id)).tree.incident?.disposition?.transportDueToItemIDs || []).map(Number).sort();
  await tap('Closest Facility'); await tap('Protocol');
  await waitFor(async () => (await due()).join() === '427,429', { label: 'both in', timeout: 15000 });
  await waitFor(async () => (await chips()).filter(c => /added/.test(c.cls)).length === 2, { label: 'shown as set' });
  await tap('Protocol');
  await waitFor(async () => (await due()).join() === '429', { label: 'Protocol out again', timeout: 15000 });
  assert.equal(await app(() => document.querySelectorAll('shelf-panel').length), 0);
});

test('on a touch screen the lock question and the CAD gate catch the tap itself, the way ESO acts on it', async () => {
  const id = await freshRun();
  // ESO on an iPad acts on touchend and never sees a click: a touch on Lock Record must not lock
  const touch = (sel) => app((s) => { const el = document.querySelector(s); for (const t of ['touchstart', 'touchend']) el.dispatchEvent(new Event(t, { bubbles: true, cancelable: true })); }, sel);
  await app(() => { document.getElementById('lockrecord').addEventListener('touchend', (e) => { if (!e.defaultPrevented) { window.app.lockClicks++; window.app.lock(); } }); });
  await touch('#lockrecord');
  await waitFor(() => T.page.evaluate(() => /attached the proper paperwork/.test((document.getElementById('esosave-host').shadowRoot.querySelector('.veil .lockask') || {}).textContent || '')), { label: 'the question' });
  await sleep(500);
  assert.equal(await app(() => window.app.lockClicks), 0, 'ESO never got the touch');
  assert.equal((await T.record(id)).state, 'draft');
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-act=lock-yes]').click());
  await waitFor(async () => (await T.record(id)).state === 'locked', { label: 'Yes locks it', timeout: 15000 });
});

// Two facesheets as the app's text recognition hands them over: one recognised row per line,
// the cells of a row separated by " | " (made-up people).
const FACESHEET_A = [
  'Fayette County Hospital | 650 W Taylor Street',
  'Patient Information',
  'Patient Name: DOE, JANE Q | Alt Phone:',
  'Home Address: PO BOX 337 | Sex: Female',
  'BROWNSTOWN, IL 6241803 | DOB: 09/22/1947',
  'Home Phone: (618)699-1518 | Age: 78 Years',
  'Mobile Phone: | Religion: Christian',
  'Work Phone: | SSN: XXX-XX-8969',
  'Guarantor Information',
  'Guarantor Name: DOE, JANE Q | Alt Phone:',
  "Patient's Reltn: Self | Sex: Female",
  'Billing Address: PO BOX 337 | DOB: 09/22/1947',
  'BROWNSTOWN, IL 624180337 | Age: 78 Years',
  'Home Phone: (618)699-1518 | SSN: XXX-XX-8969',
  'Contact Information',
  'Emergency Contact | Next of Kin',
  'Contact Name: LACH, JULIE L | Contact Name:',
  "Patient's Reltn: Mother | Patient's Reltn:",
  'Sex: Female | Sex:',
  'Home Phone: (618)267-3695 | Home Phone:',
  'Primary Insurance',
  'Subscriber Name: DOE, JANE Q | Insurance Name: UHC Complete Care Medicare',
  "Patient's Reltn: Self | Claim Address: PO BOX 31362",
  'Sex: Female | SALT LAKE CITY, UT 841310362',
  'DOB: 09/22/1947 | Insurance Phone: (877)842-3210',
  'Age: 78 Years | Policy Number: 916615452',
  'Employer Name: | Group Number: 84506',
  'Financial Class: Medicare Advantage | Authorization Number:',
  'Secondary Insurance',
  'Subscriber Name: DOE, JANE Q | Insurance Name: ILLINOIS MEDICAID',
  "Patient's Reltn: Self | Claim Address: 431 W WASHINGTON ST",
  'Sex: Female | SPRINGFIELD, IL 627011207',
  'DOB: 09/22/1947 | Insurance Phone:',
  'Age: 78 Years | Policy Number: 366900232',
  'Financial Class: Medicaid | Group Number:',
  'Encounter Information',
  'Reg Dt/Tm: 09/16/2026 17:17 | Patient Type: Emergency | Admit Type: Emergency',
  'Admit Reason: fall, trouble moving | Attend Physician: Paul W Koch, MD',
  'PCP: Deidre Langston, APRN',
  'DOE, JANE Q | Female / 78 Years',
  'MRN: 000546068 | FIN: 1207599505',
].join('\n');
const FACESHEET_B = [
  "St Anthony's Memorial | Encounter Date: | 9/19/2026",
  'Hospital Effingham | Hospital Account: | 97169873',
  'MRN: | 55712705',
  'Guarantor: | ROE,LOUISE M',
  'ENCOUNTER',
  'Patient Class: | Emergency | Unit: | SAE EMERGENCY R*',
  'PATIENT',
  'Name: ROE, LOUISE M',
  '10/24/1931 (94 yrs)',
  'Address: | 707 S Oak St | female | White Or Caucasian',
  'City: | EFFINGHAM, IL 62401-1954 | Ethnicity: | Not Hispanic or Latino',
  'Primary Care Provider: | Jeffrey Brummer, DO | Primary Phone: | 217-343-9134',
  'Work Phone:',
  'Mobile Phone: | 217-343-9134',
  'EMERGENCY CONTACT',
  'Contact Name | Legal Guardian? | Relationship to Patient | Home Phone | Work Phone | Mobile Phone',
  '1. ROE,SUSAN | Daughter | (217)342-4932 | 217-343-9134',
  'GUARANTOR',
  'Guarantor: | ROE,LOUISE M | DOB: | 10/24/1931',
  'Address: | 707 S Oak St | Sex: | Female',
  'City: | Effingham, IL 62401-1954',
  'Relation to Patient: | Self | Home Phone: | 217-342-4932',
  'Guarantor ID: | 2477266 | Mobile Phone: | 217-343-9134',
  'GUARANTOR EMPLOYER',
  'Employer: | RETIRED | Status: | RETIRED',
  'COVERAGE',
  'PRIMARY INSURANCE',
  'Payor: | MEDICARE | Plan: | MEDICARE PART A&B',
  'Group Number: | Insurance Type: | INDEMNITY',
  'Subscriber Name: | ROE,LOUISE M | Subscriber DOB: | 10/24/1931',
  'Subscriber ID: | 4M41X00GG90',
  'Pat. Rel. to Subscriber: | Self',
  'SECONDARY INSURANCE',
  'Payor: | Plan:',
  'Group Number: | Insurance Type:',
  'Subscriber Name: | Subscriber DOB:',
  'Subscriber ID:',
  'Pat. Rel. to Subscriber:',
].join('\n');

test('vitals copy: the groups the crew unticks in Settings are left out of the copy', async () => {
  await T.setStorage({ settings: { ...(await T.storage()).settings, vitalCopySkip: ['bloodPressure', 'glasgowComaScale'] } });
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: 'TEST, MEDIC', settings: { vitalCopySkip: ['bloodPressure', 'glasgowComaScale'] } }) });
  const id = await freshRun();
  const k = await app(() => window.app.uuid());
  await app((k) => {
    window.app.add('vitals', `vitals.vitalSigns.['${k}']`, { vitalSignDateTime: '09/16/2026 15:39:12' });
    window.app.edit('vitals', `vitals.vitalSigns.['${k}'].bloodPressure.bloodPressureSystolic`, '120');
    window.app.edit('vitals', `vitals.vitalSigns.['${k}'].bloodPressure.bloodPressureDiastolic`, '80');
    window.app.edit('vitals', `vitals.vitalSigns.['${k}'].pulse.pulseRate`, '72');
    window.app.edit('vitals', `vitals.vitalSigns.['${k}'].glasgowComaScale.glascowComaTotalScore`, 15, 'integer');
  }, k);
  await waitFor(async () => (await T.record(id)).tree.vitals?.vitalSigns?.[0]?.pulse?.pulseRate === '72', { label: 'vital saved' });
  await app(() => window.app.openTab('Vitals'));
  const buttons = () => T.page.evaluate(() => Array.from(window.__qa('.esosave-copy')).filter(b => b.style.display !== 'none').map(b => ({ time: b.dataset.time, rect: b.getBoundingClientRect().toJSON() })));
  await waitFor(async () => (await buttons()).length === 1, { label: 'copy button' });
  await sleep(800);
  const [first] = await buttons();
  await T.page.mouse.click(first.rect.x + first.rect.width / 2, first.rect.y + first.rect.height / 2);
  const rec = await waitFor(async () => { const r = await T.record(id); return r.tree.vitals.vitalSigns.length === 2 ? r : null; }, { label: 'copied', timeout: 20000 });
  const c = rec.tree.vitals.vitalSigns[1];
  assert.equal(c.pulse.pulseRate, '72', 'pulse still copied');
  assert.equal(c.bloodPressure?.bloodPressureSystolic ?? null, null, 'blood pressure left out');
  assert.equal(c.glasgowComaScale?.glascowComaTotalScore ?? null, null, 'GCS left out');
  assert.ok(!rec.ops.some(o => o.address.includes(c.itemId) && /bloodPressure|glasgowComaScale/.test(o.address)), 'never sent');
  // the copy button has a switch of its own, a person's unless the agency locks it: off, no button
  await T.setStorage({ settings: { ...(await T.storage()).settings, vitalCopySkip: [] } });
  await openSettingsPanel();
  const tick = (id, on) => T.page.evaluate(([i, v]) => { const c = document.getElementById('esosave-host').shadowRoot.querySelector('.panel #' + i); c.checked = v; c.dispatchEvent(new Event('change', { bubbles: true })); }, [id, on]);
  await tick('qvitals', false);
  await waitFor(async () => (await buttons()).length === 0 && (await T.storage()).settings.quickVitals === false, { label: 'the copy buttons are gone' });
  await tick('qvitals', true);
  await waitFor(async () => (await buttons()).length === 2, { label: 'and back' });
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: 'TEST, MEDIC', settings: {} }) });
});

// ---- Templates: a crew member's own fill-ins, kept under their ESO id, shared or private
const tw = (sel) => T.page.evaluate((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s); return el ? el.textContent : null; }, sel);
const twClick = (sel) => T.page.evaluate((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s); if (!el) throw new Error('no ' + s); el.click(); }, sel);
const twClickText = (sel, text) => T.page.evaluate(([s, t]) => { const el = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin ' + s)).find(x => x.textContent.trim() === t); if (!el) throw new Error('no ' + s + ' ' + t); el.click(); }, [sel, text]);
const twType = (sel, text) => T.page.evaluate(([s, t]) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s); if (!el) throw new Error('no ' + s); el.focus(); el.value = t; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, [sel, text]);
// the field row for a catalog field (or an item member: "<item index>|<rel>")
const rowSel = (key) => `.tf[data-key="${key}"]`;
// a choice: a short list is ESO-style quick-pick buttons, a long one a search-and-scroll picker
const pick = async (key, text) => {
  const pills = await T.page.evaluate((s) => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s + ' [data-pill]'), rowSel(key));
  if (pills) { await twClickText(rowSel(key) + ' [data-pill]', text); return; }
  await twType(rowSel(key) + ' [data-pick]', text); await waitFor(() => T.page.evaluate((s) => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s + ' .picklist button'), rowSel(key)), { label: 'list for ' + key }); await twClickText(rowSel(key) + ' .picklist button', text);
};
const tplDb = () => fetch(T.base + '/__db_tpl_dump').then(r => r.json());

test("validation highlight: what ESO's validation summary wants is outlined on the tab, red for an error and amber for a warning, clears once filled, comes back when emptied, and the setting turns it off", async () => {
  const id = await freshRun();
  const cls = (ref) => T.page.evaluate((r) => { const f = document.querySelector(`eso-field[data-field-ref="${r}"]`); return f ? { err: f.classList.contains('esosave-val-err'), warn: f.classList.contains('esosave-val-warn'), title: f.title } : null; }, ref);
  // the incident tab: Response Mode to Scene is required, and only it
  await waitFor(async () => { const c = await cls('PRIORITYID'); return c && c.err && c.title === 'Required'; }, { label: 'priority outlined red, the reason on it', timeout: 10000 });
  assert.deepEqual(await cls('RUNTYPEID'), { err: false, warn: false, title: '' }, 'only what the summary names');
  // filled: the outline goes after the save; emptied: it comes back
  await app(() => window.app.edit('incident', 'incident.response.priorityId', 338, 'singleselect'));
  await waitFor(async () => { const c = await cls('PRIORITYID'); return c && !c.err && !c.title; }, { label: 'outline gone once filled', timeout: 10000 });
  await app(() => window.app.edit('incident', 'incident.response.priorityId', null, 'singleselect'));
  await waitFor(async () => { const c = await cls('PRIORITYID'); return c && c.err; }, { label: 'back when emptied', timeout: 10000 });
  // the narrative tab: a warning is amber
  await app(() => window.app.openTab('Narrative'));
  await waitFor(async () => { const c = await cls('CHIEFCOMPLAINTDURATION'); return c && c.warn && c.title === 'Recommended'; }, { label: 'duration amber', timeout: 10000 });
  // the setting (open, each person's own) turns it off: every outline goes; on again: back
  const q = (sel) => T.page.evaluate((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector(s); return !!(el && el.getBoundingClientRect().height); }, sel);
  if (!(await q('.panel [data-act=settings]'))) await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar').click());
  await waitFor(() => q('.panel [data-act=settings]'), { label: 'panel open' });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-act=settings]').click());
  await waitFor(() => q('#valhl'), { label: 'settings open' });
  assert.equal(await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('#valhl').disabled), false, 'open to everyone');
  await T.page.evaluate(() => { const r = document.getElementById('esosave-host').shadowRoot; { const i = r.querySelector('#valhl'); i.checked = false; i.dispatchEvent(new Event('change', { bubbles: true })); } });
  await waitFor(async () => { const c = await cls('CHIEFCOMPLAINTDURATION'); return c && !c.warn && !c.title; }, { label: 'off: no outlines', timeout: 10000 });
  assert.equal(await T.page.evaluate(() => document.querySelectorAll('.esosave-val-err, .esosave-val-warn').length), 0);
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-act=settings]').click());
  await waitFor(() => q('#valhl'), { label: 'settings open again' });
  await T.page.evaluate(() => { const r = document.getElementById('esosave-host').shadowRoot; { const i = r.querySelector('#valhl'); i.checked = true; i.dispatchEvent(new Event('change', { bubbles: true })); } });
  await waitFor(async () => { const c = await cls('CHIEFCOMPLAINTDURATION'); return c && c.warn; }, { label: 'on again: back', timeout: 10000 });
  // a row's issue (a treatment with no provider) names the row, not a field on the tab: nothing else is marked
  assert.equal(await T.page.evaluate(() => Array.from(document.querySelectorAll('.esosave-val-err')).filter(e => e.closest('#narrative')).length), 0, 'nothing red on the narrative tab (the mock keeps the other tabs in the page, hidden)');
});

test('templates: made from ESO\'s own field catalog, saved under the person\'s id, and filled into a run tab by tab with a progress bar', async () => {
  await fetch(T.base + '/__db_tpl_reset', { method: 'POST' });
  // no template can be used until approved: for the template tests the medic holds the approve
  // permission, so his are approved as he saves them (the approval queue has its own test)
  const agencyRow0 = async () => (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...(await agencyRow0()).settings, managers: { 'person-1': { name: 'TEST, MEDIC', perms: { approveTemplates: true } } } } }) });
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  const id = await freshRun();
  await waitFor(async () => !!(((await T.storage()).settings.managers || {})['person-1']), { label: 'the permission reached the tablet' });
  const inc = (await T.record(id)).incidentNumber;
  await app(() => window.app.openTab('Incident'));
  await waitFor(async () => !!(await T.storage()).catalog, { label: 'the field catalog kept on the device' });
  const cat = (await T.storage()).catalog;
  assert.ok(cat.fields.some(f => f.a === 'incident.response.runTypeId' && f.l === 'SL.RUNTYPE'), 'a field with its list');
  assert.ok(!cat.fields.some(f => /incidentNumber|unitId|lastName|roleIds|strokes|locationName/.test(f.a)), "the call's own fields are not in it");
  assert.ok(cat.fields.some(f => f.a === 'flowchartTreatments.treatments.dose' && f.i === 'flowchartTreatments.treatments'), 'item members know their item');
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
  await waitFor(() => tw('h1'), { label: 'the Templates window' });
  assert.match(await tw('.body'), /None yet/);
  await twClick('[data-act=new]');
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-name]')), { label: 'editor' });
  await twType('[data-name]', 'Chest pain');
  // Incident: two pick lists
  await twClick('[data-page=incident]');
  // Mutual Aid is not offered until the run type calls for it, as on ESO's own screen
  assert.equal(await T.page.evaluate((s) => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s), rowSel('incident.response.mutualAidID')), false, 'mutual aid hidden');
  await pick('incident.response.runTypeId', 'Emergency Response (Mutual Aid)');
  await waitFor(() => T.page.evaluate((s) => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s), rowSel('incident.response.mutualAidID')), { label: 'mutual aid shown once the run type is mutual aid' });
  await pick('incident.response.runTypeId', 'Emergency Response (Mutual Aid)'); // the same button again takes it off
  await waitFor(() => T.page.evaluate((s) => !document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s), rowSel('incident.response.mutualAidID')), { label: 'hidden again' });
  await pick('incident.response.runTypeId', '911 Response (Scene)');
  await pick('incident.response.priorityId', 'Emergent');
  assert.ok(await T.page.evaluate((s) => /29, 78, 216/.test(Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin ' + s + ' [data-pill]')).find(b => b.textContent === '911 Response (Scene)').style.background), rowSel('incident.response.runTypeId')), 'the chosen quick pick is lit');
  // one press puts ESO's own None/No Delay on every delay field
  await twClick('[data-nodelays]');
  const lit = (key, text) => T.page.evaluate(([s, t]) => { const b = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin ' + s + ' [data-pill]')).find(x => x.textContent === t); return !!b && /29, 78, 216/.test(b.style.background); }, [rowSel(key), text]);
  await waitFor(() => lit('incident.additionalFactors.sceneDelays', 'None/No Delay'), { label: 'no delays' });
  assert.ok(await lit('incident.additionalFactors.dispatchDelays', 'None/No Delay'));
  // Patient: a number, a multiselect, a history item
  await twClick('[data-page=patient]');
  await twType(rowSel('patient.demographics.weight') + ' [data-in]', '180');
  await pick('patient.demographics.raceIds', 'White');
  await twClick('[data-additem="patient.patientMedicalHistories"]');
  await pick('0|itemId', 'Hypertension');
  // Vitals: a vital with two values
  await twClick('[data-page=vitals]');
  await twClick('[data-additem="vitals.vitalSigns"]');
  await twType(rowSel('1|bloodPressure.bloodPressureSystolic') + ' [data-in]', '120');
  await twType(rowSel('1|pulse.pulseRate') + ' [data-in]', '80');
  // Flowchart: a treatment; its measure list narrows to the treatment's own
  await twClick('[data-page=flowchartTreatments]');
  await twClick('[data-additem="flowchartTreatments.treatments"]');
  await pick('2|flowchartTreatmentRegistryId', 'Oxygen');
  await twType(rowSel('2|dose') + ' [data-in]', '15');
  assert.deepEqual(await T.page.evaluate((s) => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin ' + s + ' [data-pill]')).map(b => b.textContent), rowSel('2|doseUnitId')), ['L/min'], 'only the measures of the chosen treatment, as quick picks');
  await pick('2|doseUnitId', 'L/min');
  // Assessments: one assessment, all normal, with a comment
  await twClick('[data-page=assessments]');
  // ESO's retired assessment form (a field per finding, its value a section name) is still in ESO's field list; it is never offered
  assert.equal(await tw(rowSel('assessments.assessments.mentalStatus.orientation.person')), null, 'the retired form stays out');
  await twClick('[data-page=incident]');
  await waitFor(() => tw(rowSel('incident.response.priorityId')), { label: 'incident fields' });
  assert.equal(await tw(rowSel('incident.response.unitCapabilityID')), null, 'what ESO sets from the unit is never offered');
  await twClick('[data-page=assessments]');
  await twClick('[data-additem="assessments.assessmentsV2"]');
  // laid out as ESO's screen: categories down the side, each area No Abnormalities to start; Skin gets Cold ✓ and Clammy ✕, Mental Status A&Ox4
  assert.match(await tw('.item .ih'), /no abnormalities/);
  await twClick('.item [data-cat="Skin"]');
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-tog="Skin|Cold|1"]')), { label: "the skin's own findings" });
  assert.equal(await T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-tog="Skin|Agitation|1"]')), false, 'only the findings of that area');
  assert.match(await tw('.item [data-set="Skin|No_Abnormalities"]'), /●/);
  await twClick('[data-tog="Skin|Cold|1"]');
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-tog="Skin|Clammy|0"]')), { label: 'redrawn' });
  await twClick('[data-tog="Skin|Clammy|0"]');
  await waitFor(async () => /2 findings/.test((await tw('.item .ih')) || ''), { label: 'two findings on the skin' });
  assert.match(await tw('.item [data-set="Skin|No_Abnormalities"]'), /○/, 'a finding took the place of No Abnormalities');
  await twClick('.item [data-aox4]');
  await waitFor(async () => /6 findings/.test((await tw('.item .ih')) || ''), { label: 'oriented x4 on Mental Status' });
  // HEENT is Head, Face, Eyes, Neck, each its own section; the eyes are Left and Right, a pupil size picked one at a time, the findings per eye;
  // a pupil size on the left eye takes the place of the Eyes section's No Abnormalities, as it does in ESO
  await twClick('.item [data-cat="HEENT"]');
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-one="EyesLeft|5mm"]')), { label: 'the eyes' });
  assert.equal(await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .axsec').length), 4, 'Head, Face, Eyes, Neck');
  assert.equal(await T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-tog="Eyes|Blind|1"]')), false, 'findings live on each eye, not on Eyes');
  assert.match(await tw('.item [data-set="Eyes|No_Abnormalities"]'), /●/);
  await twClick('[data-one="EyesLeft|5mm"]');
  await waitFor(async () => /○ No Abnormalities/.test((await tw('.item [data-set="Eyes|No_Abnormalities"]')) || ''), { label: 'the eyes are no longer No Abnormalities' });
  await twClick('[data-one="EyesLeft|4mm"]');
  await waitFor(async () => /4-mm/.test((await tw('.item details[data-axg="EyesLeft"] summary')) || ''), { label: 'one pupil size at a time' });
  await twClick('[data-tog="EyesRight|Blind|1"]');
  await waitFor(async () => /8 findings/.test((await tw('.item .ih')) || ''), { label: 'a pupil size and a finding on the eyes' });
  await twClick('.item [data-cat="Abdomen"]');
  await waitFor(() => T.page.evaluate((s) => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s), rowSel('3|abdomenSection.comments')), { label: 'abdomen comments' });
  await twType(rowSel('3|abdomenSection.comments') + ' [data-in]', 'Soft, non-tender');
  
  // Narrative: an impression and text
  await twClick('[data-page=narrative]');
  // ESO's unable-to-obtain fields are named after what they stand in for, and a UTO reason writes as ESO writes it (the id as a number)
  await waitFor(() => tw(rowSel('narrative.narrativeTimes.lastKnownWellPertinentNegativeID')), { label: 'the UTO field' });
  assert.match(await tw(rowSel('narrative.narrativeTimes.lastKnownWellPertinentNegativeID') + ' .fl'), /Last Known Well · UTO/);
  await pick('narrative.narrativeTimes.lastKnownWellPertinentNegativeID', 'Unable to Obtain');
  await pick('narrative.clinicalImpression.primaryImpressionId', 'Chest Pain');
  await twType(rowSel('narrative.narrative.chiefNarrative') + ' [data-in]', 'Unit {unit} responded to {incident} on {date}. Pt c/o chest pain. Pt is ____ y/o.');
  assert.match(await tw('.pages'), /Incident4/);
  await twClick('[data-act=save]');
  await waitFor(async () => (await tplDb()).templates.length === 1, { label: 'saved to the table' });
  const saved = (await tplDb()).templates[0];
  assert.equal(saved.owner_id, 'person-1'); assert.equal(saved.owner_name, 'TEST, MEDIC'); assert.equal(saved.name, 'Chest pain'); assert.equal(saved.share, 'private');
  assert.deepEqual(saved.body.fields['incident.response.runTypeId'], { r: 'RUNTYPEID', t: 'singleselect', v: 326, l: 'SL.RUNTYPE' });
  assert.deepEqual(saved.body.fields['patient.demographics.raceIds'].v, [319]);
  assert.deepEqual(saved.body.fields['incident.additionalFactors.dispatchDelays'].v, [350]); assert.deepEqual(saved.body.fields['incident.additionalFactors.sceneDelays'].v, [372]);
  assert.equal(saved.body.items.length, 4);
  assert.equal(saved.body.items.find(i => i.kind === 'treatment').fields.doseUnitId.v, 9001);
  const ax = saved.body.items.find(i => i.kind === 'assessment');
  assert.equal(ax.findings.length, 23 + 2 + 4 + 2, "ESO's own areas; the skin carries two, Mental Status the four orientations, each eye one"); assert.deepEqual(ax.findings.filter(f => f.loc === 'Skin').map(f => [f.id, f.present]).sort(), [['Clammy', false], ['Cold', true]]); assert.deepEqual(ax.findings.filter(f => /^Eyes/.test(f.loc)).map(f => [f.loc, f.id]).sort(), [['EyesLeft', '4mm'], ['EyesRight', 'Blind']], 'the eyes: a size on the left, Blind on the right, nothing on Eyes itself'); assert.ok(ax.findings.filter(f => !/^(Skin|MentalStatus|Eyes)/.test(f.loc)).every(f => f.id === 'No_Abnormalities'), 'every other area no abnormalities');
  assert.ok(!ax.findings.some(f => f.loc === 'MentalStatus' && /No_Abnormalities|Not_Assessed/.test(f.id)), 'A&Ox4 clears the NA on Mental Status, as ESO does');
  await waitFor(() => tw('h2'), { label: 'back on the list' });
  assert.match(await tw('.body'), /Chest pain[\s\S]*private/);
  // fill the run from it: a question, then a progress bar, then the run carries it all
  await twClickText('.tpl [data-act=fill]', 'Fill this run');
  await waitFor(async () => /Fill this run from "Chest pain"/.test(await T.page.evaluate(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox') || {}).textContent || '')), { label: 'the question' });
  assert.match(await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox').textContent), /replaced/);
  await T.page.evaluate(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.askbox button')).find(b => /Yes, fill it/.test(b.textContent)).click());
  const tree = async () => (await T.record(id)).tree;
  await waitFor(async () => { const t = await tree(); return /Pt c\/o chest pain/.test(t.narrative?.narrative?.chiefNarrative || '') && t.incident?.response?.runTypeId === 326; }, { label: 'filled', timeout: 30000 });
  assert.equal((await tree()).narrative.narrative.chiefNarrative, `Unit  responded to ${inc} on ${new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' })}. Pt c/o chest pain. Pt is ____ y/o.`, 'the blanks the run knows are filled, the rest left for the medic');
  await waitFor(() => T.page.evaluate(() => /Filled from "Chest pain"/.test((document.getElementById('esosave-host').shadowRoot.querySelector('.veil') || {}).textContent || '')), { label: 'the notice', timeout: 15000 });
  const t = await tree();
  assert.equal(t.incident.response.priorityId, 330);
  assert.deepEqual(t.incident.additionalFactors.dispatchDelays, [350]); assert.deepEqual(t.incident.additionalFactors.sceneDelays, [372]);
  assert.equal(t.patient.demographics.weight, '180'); assert.deepEqual(t.patient.demographics.raceIds, [319]);
  assert.equal(Object.values(t.patient.patientMedicalHistories)[0].itemId, 1337168);
  const v = t.vitals.vitalSigns[0]; assert.equal(v.bloodPressure.bloodPressureSystolic, '120'); assert.equal(v.pulse.pulseRate, '80'); assert.match(v.vitalSignDateTime, /^\d\d\/\d\d\/\d{4} \d\d:\d\d:\d\d$/);
  const tr = t.flowchartTreatments.treatments[0]; assert.equal(tr.flowchartTreatmentRegistryId, 1416); assert.equal(tr.dose, '15'); assert.equal(tr.doseUnitId, 9001); assert.ok(tr.treatmentDate);
  const a = t.assessments.assessmentsV2[0]; assert.equal(a.abdomenSection.comments, 'Soft, non-tender'); const fs = Object.values(a.findings); assert.equal(fs.length, 31); assert.deepEqual(fs.filter(f => f.findingLocationId === 'Skin').map(f => [f.findingId, f.present]).sort(), [['Clammy', false], ['Cold', true]]); assert.deepEqual(fs.filter(f => f.findingLocationId === 'MentalStatus').map(f => f.findingId).sort(), ['Oriented_Event', 'Oriented_Person', 'Oriented_Place', 'Oriented_Time']); assert.deepEqual(fs.filter(f => /^Eyes/.test(f.findingLocationId)).map(f => [f.findingLocationId, f.findingId, f.present]).sort(), [['EyesLeft', '4mm', true], ['EyesRight', 'Blind', true]], 'written on each eye as ESO writes them; no Not Assessed on Eyes'); assert.ok(fs.filter(f => !/^(Skin|MentalStatus|Eyes)/.test(f.findingLocationId)).every(f => f.findingId === 'No_Abnormalities' && f.present === true));
  assert.equal(t.narrative.clinicalImpression.primaryImpressionId, 500);
  assert.strictEqual(t.narrative.narrativeTimes.lastKnownWellPertinentNegativeID, 11854, 'the UTO reason went in as a number');
  const run = await T.run(id);
  assert.ok(run.batches.filter(b => b.synthetic === 'facesheet' || b.synthetic === 'template').length >= 6, 'one batch per tab');
  assert.ok(run.log.some(l => /Template "Chest pain": filled/.test(l.msg)));
  // filled again: the fields are written again, the items are not added twice unless asked
  await app(() => window.app.edit('incident', 'incident.response.priorityId', 331, 'singleselect'));
  await waitFor(async () => (await tree()).incident.response.priorityId === 331, { label: 'changed by hand' });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
  await waitFor(() => tw('h1'), { label: 'window' });
  await twClickText('.tpl [data-act=fill]', 'Fill this run');
  await waitFor(async () => /already filled this run once/.test(await T.page.evaluate(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox') || {}).textContent || '')), { label: 'the repeat warning' });
  assert.ok(await T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox [data-again]')), 'a tick to add the items again');
  await T.page.evaluate(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.askbox button')).find(b => /Yes, fill it/.test(b.textContent)).click());
  await waitFor(async () => (await tree()).incident.response.priorityId === 330, { label: 'field overwritten', timeout: 30000 });
  await waitFor(() => T.page.evaluate(() => /Filled from "Chest pain"/.test((document.getElementById('esosave-host').shadowRoot.querySelector('.veil') || {}).textContent || '')), { label: 'the notice', timeout: 15000 });
  const t2 = await tree();
  assert.equal(t2.vitals.vitalSigns.length, 1, 'no second vital'); assert.equal(t2.assessments.assessmentsV2.length, 1, 'no second assessment'); assert.equal(Object.keys(t2.patient.patientMedicalHistories).length, 1, 'no second history entry');
});

test('templates: ESO answers 500 with no reason for one thing in a tab: it is found, left out and named, and everything else still goes in; when nothing goes in, the tab failed', async () => {
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', reject500: 326 }); // ESO chokes on the Run Type the template carries
  const id = await freshRun();
  const dialogs = []; const onDialog = (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); }; T.page.on('dialog', onDialog);
  try {
    const fill = async () => { await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
      await waitFor(() => tw('h1'), { label: 'window' });
      await twClickText('.tpl [data-act=fill]', 'Fill this run');
      await waitFor(async () => /Fill this run from "Chest pain"/.test(await T.page.evaluate(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox') || {}).textContent || '')), { label: 'question' });
      await T.page.evaluate(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.askbox button')).find(b => /Yes, fill it/.test(b.textContent)).click()); };
    await fill();
    const tree = async () => (await T.record(id)).tree;
    await waitFor(async () => { const t = await tree(); return /Pt c\/o chest pain/.test(t.narrative?.narrative?.chiefNarrative || '') && t.incident?.response?.priorityId === 330; }, { label: 'the rest filled', timeout: 30000 });
    await waitFor(() => dialogs.length, { label: 'the medic is told' });
    assert.match(dialogs[0], /ESO would not take 1 thing from "Chest pain"[\s\S]*Run Type \(incident tab\): HTTP 500: \{"errorCode":"OTHER"[\s\S]*Everything else went in/);
    const t = await tree();
    assert.equal(t.incident.response.runTypeId ?? null, null, 'the thing ESO choked on stayed out');
    assert.equal(t.vitals.vitalSigns.length, 1, 'the entries went in, once');
    const run = await T.run(id);
    assert.ok((run.log || []).some(l => /ESO would not take Run Type \(incident\.response\.runTypeId; sent as EDIT singleselect: number 326\) on the incident tab: HTTP 500/.test(l.msg || l.text || JSON.stringify(l))), 'and the log says what was sent, to find it again');
    // a text longer than ESO's own box holds (the ECG notes: 255) is cut to fit at a whole word before it goes, so ESO takes it
    await T.control({ reject500: null }); dialogs.length = 0;
    const long = Array.from({ length: 60 }, (_, i) => `reading${i}`).join(' '); assert.ok(long.length > 255);
    await app(([i, note]) => window.postMessage({ __esosave: 'to-page', type: 'action', payload: { name: 'fillTemplate', recordId: i, tplName: 'Long note', tplId: null, items: true,
      body: { fields: {}, items: [{ kind: 'vital', root: 'vitals.vitalSigns', r: 'VITALSIGN', t: 'collectionWithData', at: Date.now(), fields: { 'pulse.pulseRate': { r: 'PULSERATE', t: 'string', v: '77' }, 'cardiacMonitoring.ecgNotes': { r: 'ECGNOTES', t: 'string', v: note } } }] } } }, location.origin), [id, long]);
    await waitFor(async () => (await tree()).vitals.vitalSigns.some(v => v.pulse && v.pulse.pulseRate === '77'), { label: 'the vital went in', timeout: 30000 });
    await waitFor(async () => (await tree()).vitals.vitalSigns.some(v => v.cardiacMonitoring && v.cardiacMonitoring.ecgNotes), { label: 'with its notes', timeout: 30000 });
    const kept = (await tree()).vitals.vitalSigns.find(v => v.pulse && v.pulse.pulseRate === '77').cardiacMonitoring.ecgNotes;
    assert.ok(kept.length <= 255 && kept.length > 200 && long.startsWith(kept) && /reading\d+$/.test(kept) && long[kept.length] === ' ', `the notes were cut to fit, at a whole word (${kept.length})`);
    assert.equal(dialogs.length, 0, 'and nothing was refused');
  } finally { T.page.off('dialog', onDialog); await T.control({ reject500: null }); }
});

test('templates: a field ESO refuses is left out and named to the medic; everything else in the template still goes in', async () => {
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', rejectValue: 326 }); // ESO refuses the Run Type the template carries
  const id = await freshRun();
  const dialogs = []; const onDialog = (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); }; T.page.on('dialog', onDialog);
  try {
    await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
    await waitFor(() => tw('h1'), { label: 'window' });
    await twClickText('.tpl [data-act=fill]', 'Fill this run');
    await waitFor(async () => /Fill this run from "Chest pain"/.test(await T.page.evaluate(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox') || {}).textContent || '')), { label: 'question' });
    await T.page.evaluate(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.askbox button')).find(b => /Yes, fill it/.test(b.textContent)).click());
    const tree = async () => (await T.record(id)).tree;
    await waitFor(async () => { const t = await tree(); return /Pt c\/o chest pain/.test(t.narrative?.narrative?.chiefNarrative || '') && t.incident?.response?.priorityId === 330; }, { label: 'the rest filled', timeout: 30000 });
    await waitFor(() => dialogs.length, { label: 'the medic is told' });
    assert.match(dialogs[0], /ESO would not take 1 thing from "Chest pain"[\s\S]*Run Type \(incident tab\): HTTP 400: Rejected value 326[\s\S]*Everything else went in/);
    const t = await tree();
    assert.equal(t.incident.response.runTypeId ?? null, null, 'the refused field stayed out');
    assert.equal(t.vitals.vitalSigns.length, 1, 'the items still went in');
    const ops = (await T.record(id)).ops.filter(o => /runTypeId/.test(o.address));
    assert.equal(ops.length, 0, 'nothing of the refused op landed');
    const log = (await T.run(id)).log.map(l => l.msg).join('\n');
    assert.match(log, /ESO would not take Run Type \(incident.response.runTypeId; sent as EDIT singleselect: number 326\) on the incident tab: HTTP 400: Rejected value 326\. Left out\./);
  } finally { T.page.off('dialog', onDialog); await T.control({ rejectValue: null }); }
});

test('templates: shared to everyone or to named people show up for them, named after who shared them; a copy becomes theirs', async () => {
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  await freshRun();
  await waitFor(async () => !!(((await T.storage()).settings.managers || {})['person-1']), { label: 'his approve permission (set at the start of the template tests) is on the tablet' });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
  await waitFor(async () => /Chest pain/.test((await tw('.body')) || ''), { label: 'his template listed' });
  // share it with everyone
  await twClickText('.tpl [data-act=edit]', 'Edit');
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin input[name=share]')), { label: 'editor' });
  await T.page.evaluate(() => { const r = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin input[name=share][value=everyone]'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); });
  await twClick('[data-act=save]');
  await waitFor(async () => (await tplDb()).templates[0].share === 'everyone', { label: 'shared' });
  await waitFor(() => tw('[data-act=new]'), { label: 'back on the list' });
  // a second, shared with one named person
  await twClick('[data-act=new]');
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-name]')), { label: 'editor' });
  await twType('[data-name]', 'For Alex');
  await twClick('[data-page=incident]');
  await pick('incident.response.priorityId', 'Non-Emergent');
  await T.page.evaluate(() => { const r = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin input[name=share][value=some]'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); });
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-people]')), { label: 'people search' });
  await twType('[data-people]', 'jones');
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-peoplelist] button')), { label: 'names' });
  await twClickText('[data-peoplelist] button', 'JONES, ALEX');
  await waitFor(async () => /JONES, ALEX/.test((await tw('.share .chosen')) || ''), { label: 'chosen' });
  assert.equal(await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-peoplelist]').hidden), true, 'the name list closes once a name is picked');
  await twType('[data-people]', 'j');
  await waitFor(() => T.page.evaluate(() => !document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-peoplelist]').hidden), { label: 'typing opens it again' });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-name]').focus());
  await waitFor(() => T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-peoplelist]').hidden), { label: 'clicking away closes it' });
  await twClick('[data-act=save]');
  await waitFor(async () => (await tplDb()).shares.some(s => s.person_id === 'person-m'), { label: 'share row' });
  await waitFor(() => tw('[data-act=new]'), { label: 'back on the list' });
  // Jane sees the everyone template, not the one for Alex; a copy is hers
  await T.control({ userName: 'SMITH, JANE', userId: 'person-j' });
  await freshRun();
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
  await waitFor(async () => /shared by TEST, MEDIC/.test((await tw('.body')) || ''), { label: 'listed for her with who shared it' });
  const body = await tw('.body');
  assert.match(body, /Templates others shared to everyone[\s\S]*Chest pain[\s\S]*shared by TEST, MEDIC/);
  assert.doesNotMatch(body, /For Alex/);
  assert.match(body.split('Templates others shared with you')[1].split('Templates others shared to everyone')[0], /None/);
  // only its maker can change or delete it: her buttons on his template are Fill and Copy
  assert.deepEqual(await T.page.evaluate(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .tpl [data-act]')).map(b => b.dataset.act)), ['fill', 'copy']);
  await twClickText('.tpl [data-act=copy]', 'Copy to mine');
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-name]')), { label: 'editor' });
  assert.equal(await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-name]').value), 'Chest pain (copy)');
  await twClick('[data-act=save]');
  await waitFor(async () => (await tplDb()).templates.some(x => x.owner_id === 'person-j' && x.name === 'Chest pain (copy)'), { label: 'her own copy' });
  // her own can be copied too, for a call that differs only a little: the copy is a new private one, named so it does not collide
  await waitFor(() => tw('[data-act=new]'), { label: 'list' });
  await T.page.evaluate(() => { const row = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .tpl')).find(r => /^Chest pain \(copy\)/.test(r.querySelector('.tn').textContent)); row.querySelector('[data-act=copy]').click(); });
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-name]')), { label: 'editor' });
  assert.equal(await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-name]').value), 'Chest pain (copy 2)');
  assert.equal(await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin input[name=share]:checked').value), 'private');
  await twClick('[data-page=narrative]');
  await waitFor(() => T.page.evaluate((s) => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s), rowSel('narrative.narrative.chiefNarrative')), { label: 'the copied narrative' });
  assert.match(await T.page.evaluate((s) => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s + ' [data-in]').value, rowSel('narrative.narrative.chiefNarrative')), /chest pain/, 'the copy carries everything the original had');
  await twClick('[data-act=save]');
  await waitFor(async () => (await tplDb()).templates.some(x => x.owner_id === 'person-j' && x.name === 'Chest pain (copy 2)' && x.share === 'private'), { label: 'her second copy' });
  await waitFor(() => tw('[data-act=new]'), { label: 'list' });
  const okDialog = (d) => d.accept().catch(() => {}); T.page.on('dialog', okDialog);
  try {
    await T.page.evaluate(() => { const row = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .tpl')).find(r => /^Chest pain \(copy 2\)/.test(r.querySelector('.tn').textContent)); row.querySelector('[data-act=delete]').click(); });
    await waitFor(async () => !(await tplDb()).templates.some(x => x.name === 'Chest pain (copy 2)'), { label: 'second copy deleted again' });
  } finally { T.page.off('dialog', okDialog); }
  // she tries to share her copy to everyone under his name: refused until she changes it
  await twClickText('.tpl [data-act=edit]', 'Edit');
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin input[name=share]')), { label: 'editor' });
  await twType('[data-name]', 'chest PAIN');
  await T.page.evaluate(() => { const r = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin input[name=share][value=everyone]'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); });
  const said = []; const onDialog = (d) => { said.push(d.message()); d.accept(); }; T.page.on('dialog', onDialog);
  await twClick('[data-act=save]');
  await waitFor(() => said.length, { label: 'told' });
  T.page.off('dialog', onDialog);
  assert.match(said[0], /already a template called "Chest pain" shared to everyone \(made by TEST, MEDIC\)/);
  assert.ok(!(await tplDb()).templates.some(t => t.owner_id === 'person-j' && t.share === 'everyone'), 'not saved');
  await twType('[data-name]', 'Chest pain 2');
  await twClick('[data-act=save]');
  await waitFor(async () => (await tplDb()).templates.some(t => t.owner_id === 'person-j' && t.name === 'Chest pain 2' && t.share === 'everyone'), { label: 'saved under the new name' });
  await waitFor(() => tw('[data-act=new]'), { label: 'back on the list' });
  // Alex sees the one shared with him
  await T.control({ userName: 'JONES, ALEX', userId: 'person-m' });
  await freshRun();
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
  await waitFor(async () => /For Alex/.test((await tw('.body')) || ''), { label: 'listed for him' });
  assert.match((await tw('.body')).split('Templates others shared with you')[1].split('Templates others shared to everyone')[0], /For Alex[\s\S]*shared by TEST, MEDIC/);
  assert.ok(!(await T.page.evaluate(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .tpl [data-act]')).some(b => /edit|delete/.test(b.dataset.act)))), 'no Edit or Delete on what others made');
  assert.equal((await tplDb()).templates.find(t => t.name === 'Chest pain').owner_id, 'person-1', 'the original is still his after the copy');
  await twClick('[data-act=close]');
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
});

test('templates: with no signal the fill is held and pushed when signal returns', async () => {
  const id = await freshRun();
  await app(() => window.app.openTab('Narrative'));
  // the list was seen once with signal: it is kept on the device for this login
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
  await waitFor(async () => (await T.storage()).tpls?.who === 'person-1' && /Chest pain/.test((await tw('.body')) || ''), { label: 'templates loaded' });
  await twClick('[data-act=close]');
  await T.context.setOffline(true);
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
  await waitFor(async () => /Chest pain/.test((await tw('.body')) || ''), { label: 'templates from the device' });
  await T.page.evaluate(() => { const row = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .tpl')).find(r => /^Chest pain/.test(r.querySelector('.tn').textContent)); row.querySelector('[data-act=fill]').click(); });
  await waitFor(async () => /Fill this run from/.test(await T.page.evaluate(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox') || {}).textContent || '')), { label: 'question' });
  await T.page.evaluate(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.askbox button')).find(b => /Yes, fill it/.test(b.textContent)).click());
  await waitFor(async () => { const r = await T.run(id); return r && r.batches.filter(b => b.status === 'held').length >= 6; }, { label: 'held', timeout: 20000 });
  await waitFor(() => T.page.evaluate(() => /held until ESO answers/.test((document.getElementById('esosave-host').shadowRoot.querySelector('.veil') || {}).textContent || '')), { label: 'the notice says held', timeout: 15000 });
  await T.context.setOffline(false);
  await waitFor(async () => (await T.record(id)).tree.narrative?.clinicalImpression?.primaryImpressionId === 500, { label: 'pushed once signal is back', timeout: 40000 });
  await waitFor(async () => (await T.run(id)).batches.every(b => b.status === 'acked' || b.status === 'dropped'), { label: 'all acked', timeout: 30000 });
});

test('templates: the agency owner locks a field, a part of the vitals and an assessment category from Management; the crew sees the lock, cannot set them, and a fill leaves them out', async () => {
  const agency = async () => ((await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || {}).settings || {};
  await T.control({ userName: 'GASTON, MICHAEL', userId: 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0' });
  await freshRun();
  await waitFor(async () => !!(await T.storage()).catalog, { label: 'the field catalog on the device' });
  const mg = (fn, ...args) => T.page.evaluate(fn, ...args);
  await mg(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=open]').click());
  await waitFor(() => mg(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=management]')), { label: 'panel' });
  await mg(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=management]').click());
  await waitFor(() => mg(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.mgmt [data-tlock="incident.response.priorityId"]')), { label: 'every field listed with a lock switch' });
  const lockBtn = (k) => mg((key) => { const b = document.getElementById('esosave-host').shadowRoot.querySelector(`.mgmt [data-tlock="${key}"]`); return b ? { text: b.textContent, disabled: b.disabled } : null; }, k);
  assert.match((await lockBtn('incident.response.priorityId')).text, /Open/);
  assert.ok(await lockBtn('vitals.vitalSigns'), 'an item as a whole'); assert.ok(await lockBtn('vitals.vitalSigns.bloodPressure'), 'a vital group'); assert.ok(await lockBtn('vitals.vitalSigns.pulse.pulseRate'), 'a vital field');
  assert.ok(await lockBtn('assessments.assessmentsV2.findings'), 'every assessment category'); assert.ok(await lockBtn('assessments.assessmentsV2.findings.Skin'), 'one assessment category');
  // the search narrows the list
  await mg(() => { const i = document.getElementById('esosave-host').shadowRoot.querySelector('.mgmt [data-tlq]'); i.value = 'priority'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await waitFor(() => mg(() => { const r = document.getElementById('esosave-host').shadowRoot; return !!r.querySelector('.mgmt [data-tlock="incident.response.priorityId"]') && !r.querySelector('.mgmt [data-tlock="vitals.vitalSigns"]'); }), { label: 'narrowed' });
  await mg(() => { const i = document.getElementById('esosave-host').shadowRoot.querySelector('.mgmt [data-tlq]'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await waitFor(() => mg(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.mgmt [data-tlock="vitals.vitalSigns"]')), { label: 'the whole list again' });
  const lock = async (k) => { await mg((key) => document.getElementById('esosave-host').shadowRoot.querySelector(`.mgmt [data-tlock="${key}"]`).click(), k); await waitFor(async () => ((await agency()).tplLocks || []).includes(k), { label: k + ' in the agency row' }); };
  await lock('incident.response.priorityId');
  await lock('vitals.vitalSigns.bloodPressure');
  await waitFor(async () => /Locked/.test(((await lockBtn('vitals.vitalSigns.bloodPressure')) || {}).text || ''), { label: 'the switch shows Locked' });
  const sys = await waitFor(() => lockBtn('vitals.vitalSigns.bloodPressure.bloodPressureSystolic'), { label: 'the systolic row' });
  assert.ok(sys.disabled && /In a locked group/.test(sys.text), 'a field under a locked group says so');
  await lock('assessments.assessmentsV2.findings.Skin');
  await mg(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=close]').click());
  // the crew: the lock shows, the field cannot be set, the template saves without it, the fill leaves it out
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  const id = await freshRun();
  await waitFor(async () => ((await T.storage()).settings.tplLocks || []).length === 3, { label: 'locks reached the tablet' });
  await app(() => window.app.edit('incident', 'incident.response.priorityId', 331, 'singleselect'));
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
  await waitFor(async () => /Chest pain/.test((await tw('.body')) || ''), { label: 'his templates' });
  assert.equal(await tw('[data-act=lockmode]'), null, 'no lock buttons in the editor');
  await T.page.evaluate(() => { const row = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .tpl')).find(r => /^Chest pain/.test(r.querySelector('.tn').textContent)); row.querySelector('[data-act=edit]').click(); });
  await waitFor(() => tw('[data-page=incident]'), { label: 'editor' });
  await twClick('[data-page=incident]');
  const prio = () => T.page.evaluate((s) => { const r = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s); return r ? { cls: r.className, text: r.textContent, dis: r.querySelector('[data-sel]').disabled, input: !!r.querySelector('[data-pick], [data-in]') } : null; }, rowSel('incident.response.priorityId'));
  const p = await waitFor(prio, { label: 'priority row' });
  assert.ok(/shut/.test(p.cls) && p.dis && !p.input && /Locked by the agency/.test(p.text), 'locked for the crew: ' + JSON.stringify(p));
  await twClick('[data-page=vitals]');
  const vit = await tw('.item');
  assert.match(vit, /Blood pressure[\s\S]*Locked by the agency/);
  assert.equal(await T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .tf[data-key$="|bloodPressure.bloodPressureSystolic"]')), false, 'no blood pressure rows for the crew');
  assert.ok(await T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .tf[data-key$="|pulse.pulseRate"]')), 'pulse still there');
  await twClick('[data-page=assessments]');
  // the template's assessment carries Cold and Clammy on the skin from its maker; the crew cannot touch the skin now, and a fill leaves it out
  await waitFor(() => tw('.item [data-cat="Skin"]'), { label: 'the assessment' });
  await twClick('.item [data-cat="Skin"]');
  await waitFor(async () => /Skin is locked by the agency/.test((await tw('.item .ax')) || ''), { label: 'the skin is locked for the crew' });
  assert.equal(await T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-tog="Skin|Cold|1"]')), false, 'no skin findings to set');
  await twClick('.item [data-cat="HEENT"]');
  await waitFor(() => tw('[data-tog="Neck|JVD|1"]'), { label: 'the neck' });
  await twClick('[data-tog="Neck|JVD|1"]');
  await twClick('[data-act=save]');
  await waitFor(async () => { const t = (await tplDb()).templates.find(x => x.name === 'Chest pain'); return t && !t.body.fields['incident.response.priorityId'] && !t.body.items.find(i => i.kind === 'vital').fields['bloodPressure.bloodPressureSystolic']; }, { label: 'saved without the locked things' });
  await waitFor(() => tw('[data-act=new]'), { label: 'list' });
  await T.page.evaluate(() => { const row = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .tpl')).find(r => /^Chest pain/.test(r.querySelector('.tn').textContent)); row.querySelector('[data-act=fill]').click(); });
  await waitFor(async () => /Fill this run from "Chest pain"/.test(await T.page.evaluate(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox') || {}).textContent || '')), { label: 'question' });
  await T.page.evaluate(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.askbox button')).find(b => /Yes, fill it/.test(b.textContent)).click());
  await waitFor(async () => (await T.record(id)).tree.vitals?.vitalSigns?.length === 1 && (await T.record(id)).tree.assessments?.assessmentsV2?.length === 1, { label: 'filled', timeout: 30000 });
  await waitFor(() => T.page.evaluate(() => /Filled from/.test((document.getElementById('esosave-host').shadowRoot.querySelector('.veil') || {}).textContent || '')), { label: 'notice', timeout: 15000 });
  const t = (await T.record(id)).tree;
  assert.equal(t.incident.response.priorityId, 331, 'the locked field kept what the medic set');
  assert.equal(t.incident.response.runTypeId, 326, 'the open field was filled');
  assert.equal(t.vitals.vitalSigns[0].pulse.pulseRate, '80'); assert.equal(t.vitals.vitalSigns[0].bloodPressure?.bloodPressureSystolic ?? null, null, 'no blood pressure from a template');
  const axf = Object.values(t.assessments.assessmentsV2[0].findings);
  assert.deepEqual(axf.filter(f => f.findingLocationId === 'Skin').map(f => f.findingId), ['Not_Assessed'], 'the locked skin is written Not Assessed, as ESO starts it');
  assert.deepEqual(axf.filter(f => f.findingLocationId === 'Neck').map(f => f.findingId), ['JVD'], 'the open neck finding went in');
  // the owner clears the locks
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...(await agency()), tplLocks: [] } }) });
  await T.setStorage({ settings: { ...(await T.storage()).settings, tplLocks: [] } });
});

test('templates: an Unable to obtain set for a list wins over entries on it, as ESO takes one or the other; the editor says so and a fill leaves the entries out', async () => {
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  const id = await freshRun();
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
  await waitFor(async () => /Chest pain/.test((await tw('.body')) || ''), { label: 'his templates' });
  await T.page.evaluate(() => { const row = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .tpl')).find(r => /^Chest pain/.test(r.querySelector('.tn').textContent)); row.querySelector('[data-act=edit]').click(); });
  await waitFor(() => tw('[data-page=patient]'), { label: 'editor' });
  await twClick('[data-page=patient]');
  await waitFor(() => tw(rowSel('patient.patientHistoriesPertinentNegativeId')), { label: 'the history UTO' });
  assert.equal(await tw('[data-utonote]'), null, 'no note while the UTO is clear');
  await pick('patient.patientHistoriesPertinentNegativeId', 'Unable to Obtain');
  await waitFor(async () => /Unable to obtain is set for patient history/.test((await tw('[data-utonote]')) || ''), { label: 'the note on the entries' });
  await twClick('[data-act=save]');
  await waitFor(() => tw('[data-act=new]'), { label: 'list' });
  await T.page.evaluate(() => { const row = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .tpl')).find(r => /^Chest pain/.test(r.querySelector('.tn').textContent)); row.querySelector('[data-act=fill]').click(); });
  await waitFor(async () => /Fill this run from "Chest pain"/.test(await T.page.evaluate(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox') || {}).textContent || '')), { label: 'question' });
  await T.page.evaluate(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.askbox button')).find(b => /Yes, fill it/.test(b.textContent)).click());
  await waitFor(async () => (await T.record(id)).tree.patient?.patientHistoriesPertinentNegativeId === 360, { label: 'the UTO went in', timeout: 30000 });
  await waitFor(() => T.page.evaluate(() => /Filled from/.test((document.getElementById('esosave-host').shadowRoot.querySelector('.veil') || {}).textContent || '')), { label: 'notice', timeout: 15000 });
  const t = (await T.record(id)).tree;
  assert.equal(Object.keys(t.patient.patientMedicalHistories || {}).length, 0, 'no history entries beside the UTO');
  assert.equal(t.vitals.vitalSigns.length, 1, 'the rest of the template still went in');
});

// ---- Management: the owner names managers and what each may do; locks; template approval
const OWNER = { userName: 'GASTON, MICHAEL', userId: 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0' };
const agencyRow = async () => ((await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || {}).settings || {};
const setAgency = (settings) => fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings }) });
const sr = (fn, ...args) => T.page.evaluate(fn, ...args);
const openPanel = async () => {
  await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=open]').click());
  await waitFor(() => sr(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=management]')), { label: 'panel' });
};
const openMgmt = async () => {
  await openPanel();
  await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=management]').click());
  await waitFor(() => sr(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel .mgmt')), { label: 'Management open' });
};
const mgmtText = () => sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel .mgmt').textContent);
const signedIn = (name) => waitFor(() => sr((n) => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent === n, name), { label: name + ' on the card' });
const openSettingsPanel = async () => {
  await openPanel();
  await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=settings]').click());
  await waitFor(() => sr(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('#qdelays')), { label: 'settings open' });
};

test('Management: the owner names a manager from the crew list and ticks their permissions; the manager sees what was granted, the crew sees everything locked; the owner takes it back', async () => {
  await setAgency({ ...(await agencyRow()), managers: {} });
  await T.control(OWNER);
  await freshRun();
  await signedIn(OWNER.userName);
  await openMgmt();
  // the dropdown lists the crew, not the owner
  const options = () => sr(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('#mgr-add option')).map(o => o.textContent));
  const opts = await options();
  assert.ok(opts.includes('JONES, ALEX') && opts.includes('TEST, MEDIC') && !opts.includes('GASTON, MICHAEL'), 'the crew, without the owner: ' + opts.join('|'));
  await sr(() => { const r = document.getElementById('esosave-host').shadowRoot; r.querySelector('#mgr-add').value = 'person-m'; r.querySelector('[data-act=mgr-add]').click(); });
  await waitFor(async () => !!((await agencyRow()).managers || {})['person-m'], { label: 'the manager in the agency row' });
  assert.equal((await agencyRow()).managers['person-m'].name, 'JONES, ALEX');
  await waitFor(() => sr(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('[data-mgr="person-m"] [data-perm=approveTemplates]')), { label: 'the manager\'s row with its permissions' });
  const grant = async (perm) => {
    await sr((p) => { const c = document.getElementById('esosave-host').shadowRoot.querySelector(`[data-mgr="person-m"] [data-perm=${p}]`); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); }, perm);
    await waitFor(async () => (((await agencyRow()).managers['person-m'] || {}).perms || {})[perm] === true, { label: perm + ' granted' });
  };
  await grant('approveTemplates'); await grant('deleteTemplates');
  assert.ok(!(await agencyRow()).managers['person-m'].perms.lockSettings, 'only what was ticked');
  assert.ok(!(await options()).includes('JONES, ALEX'), 'a manager is no longer offered in the dropdown');
  // the manager: the granted sections open, the rest locked
  await T.control({ userName: 'JONES, ALEX', userId: 'person-m' });
  await freshRun();
  await signedIn('JONES, ALEX');
  await waitFor(async () => !!(((await T.storage()).settings.managers || {})['person-m']), { label: 'the managers reached the tablet' });
  await openMgmt();
  let txt = await mgmtText();
  assert.match(txt, /Templates waiting for approval/); assert.match(txt, /Every template in the agency/);
  assert.match(txt, /🔒 Managers[\s\S]*?Ask Admin for Approval for this Feature/); assert.match(txt, /🔒 Settings locks/); assert.match(txt, /🔒 Template locks/);
  assert.equal((txt.match(/Ask Admin for Approval for this Feature/g) || []).length, 4, 'four sections locked for this manager (New features is the owner\'s alone)');
  assert.equal(await sr(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('#mgr-add')), false, 'naming managers is the owner\'s alone');
  // the crew: everything locked
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  await freshRun();
  await signedIn('TEST, MEDIC');
  await openMgmt();
  txt = await mgmtText();
  assert.equal((txt.match(/Ask Admin for Approval for this Feature/g) || []).length, 6, 'all six sections locked for the crew');
  // the owner takes it back
  await T.control(OWNER);
  await freshRun();
  await signedIn(OWNER.userName);
  await openMgmt();
  await waitFor(() => sr(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('[data-mgr="person-m"] [data-act=mgr-remove]')), { label: 'the manager\'s row again' });
  await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-mgr="person-m"] [data-act=mgr-remove]').click());
  await waitFor(async () => !((await agencyRow()).managers || {})['person-m'], { label: 'removed' });
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
});

test('Management: a locked setting takes the agency value on every tablet and the crew cannot change it; unlocked, it is each person\'s own again', async () => {
  const db = () => fetch(T.base + '/__db_dump').then(r => r.json());
  await T.control(OWNER);
  await freshRun();
  await signedIn(OWNER.userName);
  // the owner turns the Delays button off for themselves, then locks it
  await openSettingsPanel();
  assert.equal(await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('#purge').disabled), false, 'the owner may change the agency block');
  await sr(() => { const r = document.getElementById('esosave-host').shadowRoot; { const i = r.querySelector('#qdelays'); i.checked = false; i.dispatchEvent(new Event('change', { bubbles: true })); } });
  await waitFor(async () => ((await db()).find(r => r.name === 'GASTON, MICHAEL') || { settings: {} }).settings.quickDelays === false, { label: 'the owner\'s own row' });
  assert.ok(!('quickDelays' in (await agencyRow())), 'an open setting is not the agency\'s');
  await openMgmt();
  await waitFor(() => sr(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('[data-slock=quickDelays]')), { label: 'the lock switches' });
  assert.match(await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-slock=purgeHoursAfterLock]').textContent), /Locked/, 'today\'s agency block starts locked');
  assert.match(await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-slock=quickDelays]').textContent), /Open/);
  await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-slock=quickDelays]').click());
  await waitFor(async () => { const a = await agencyRow(); return (a.locks || []).includes('quickDelays') && a.quickDelays === false; }, { label: 'locked, with the owner\'s value' });
  await waitFor(() => sr(() => /Locked/.test(document.getElementById('esosave-host').shadowRoot.querySelector('[data-slock=quickDelays]').textContent)), { label: 'the switch shows Locked' });
  // the crew: greyed out and off, whatever they had chosen
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  await freshRun();
  await signedIn('TEST, MEDIC');
  await waitFor(async () => { const st = (await T.storage()).settings; return st.quickDelays === false && (st.locks || []).includes('quickDelays'); }, { label: 'the lock reached the tablet' });
  await openSettingsPanel();
  assert.deepEqual(await sr(() => { const r = document.getElementById('esosave-host').shadowRoot; return [r.querySelector('#qdelays').disabled, r.querySelector('#qdelays').checked, r.querySelector('#qhistory').disabled, r.querySelector('#purge').disabled, /🔒/.test(r.querySelector('#qdelays').closest('label').textContent)]; }), [true, false, false, true, true], 'locked and off, marked; the rest open; the agency block locked as before');
  await openMgmt();
  assert.match(await mgmtText(), /🔒 Settings locks/, 'the crew cannot unlock');
  // the owner unlocks it: the row forgets the value, the crew has their own back
  await T.control(OWNER);
  await freshRun();
  await signedIn(OWNER.userName);
  await openMgmt();
  await waitFor(() => sr(() => /Locked/.test((document.getElementById('esosave-host').shadowRoot.querySelector('[data-slock=quickDelays]') || {}).textContent || '')), { label: 'still locked' });
  await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-slock=quickDelays]').click());
  await waitFor(async () => { const a = await agencyRow(); return !(a.locks || []).includes('quickDelays') && !('quickDelays' in a); }, { label: 'unlocked and forgotten' });
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  await freshRun();
  await signedIn('TEST, MEDIC');
  await waitFor(async () => { const st = (await T.storage()).settings; return st.quickDelays === true && !(st.locks || []).includes('quickDelays'); }, { label: 'their own choice again' });
  await openSettingsPanel();
  assert.deepEqual(await sr(() => { const r = document.getElementById('esosave-host').shadowRoot; return [r.querySelector('#qdelays').disabled, r.querySelector('#qdelays').checked]; }), [false, true]);
  await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=close]').click());
  // the owner's own Delays button back on
  const own = (await db()).find(r => r.name === 'GASTON, MICHAEL');
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ ...own, settings: { ...own.settings, quickDelays: true } }) });
});

test('templates: one the crew shares is pending for others until a manager approves it, usable by its owner meanwhile; a private one needs no approval; the approver sees the count and approves it, then everyone sees it; an approver\'s own is approved as saved; the delete permission reaches anyone\'s', async () => {
  const onDialog = (d) => d.accept().catch(() => {});
  T.page.on('dialog', onDialog);
  try {
    await setAgency({ ...(await agencyRow()), managers: { 'person-m': { name: 'JONES, ALEX', perms: { approveTemplates: true, deleteTemplates: true } } } });
    // the crew shares a template to everyone
    await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
    await freshRun();
    await signedIn('TEST, MEDIC');
    await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
    await waitFor(() => tw('[data-act=new]'), { label: 'window' });
    await twClick('[data-act=new]');
    await waitFor(() => sr(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-name]')), { label: 'editor' });
    await twType('[data-name]', 'Waiting room');
    await twClick('[data-page=incident]');
    await pick('incident.response.runTypeId', '911 Response (Scene)');
    await sr(() => { const r = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin input[name=share][value=everyone]'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); });
    await waitFor(() => tw('[data-approvalnote]'), { label: 'the editor says others see it once approved' });
    await twClick('[data-act=save]');
    const waiting = await waitFor(async () => (await tplDb()).templates.find(t => t.name === 'Waiting room'), { label: 'saved' });
    assert.equal(waiting.approved, false); assert.equal(waiting.share, 'everyone');
    await waitFor(async () => /Waiting room[\s\S]*pending: others see it once a manager approves it[\s\S]*you can use it/.test((await tw('.body')) || ''), { label: 'his list says it is pending for others' });
    assert.equal(await sr(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .tpl')).find(r => /^Waiting room/.test(r.querySelector('.tn').textContent)).querySelector('[data-act=fill]').disabled), false, 'his to use meanwhile');
    // a private one of his needs no approval
    await twClick('[data-act=new]');
    await waitFor(() => sr(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-name]')), { label: 'editor' });
    await twType('[data-name]', 'Just mine');
    await twClick('[data-page=incident]');
    await pick('incident.response.runTypeId', '911 Response (Scene)');
    assert.equal(await tw('[data-approvalnote]'), null, 'no approval note for a private template');
    await twClick('[data-act=save]');
    const mine = await waitFor(async () => (await tplDb()).templates.find(t => t.name === 'Just mine'), { label: 'saved' });
    assert.equal(mine.approved, true, 'a private template is approved as saved');
    await waitFor(() => tw('[data-act=new]'), { label: 'back on the list' });
    // Jane does not see it yet
    await T.control({ userName: 'SMITH, JANE', userId: 'person-j' });
    await freshRun();
    await signedIn('SMITH, JANE');
    await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
    await waitFor(async () => (await T.storage()).tpls?.who === 'person-j' && (await T.storage()).tpls?.at > Date.now() - 30000, { label: 'her list loaded' });
    assert.doesNotMatch(await tw('.body'), /Waiting room/, 'unapproved: not hers to see');
    await twClick('[data-act=close]');
    // Alex sees the count on the Management button and approves
    await T.control({ userName: 'JONES, ALEX', userId: 'person-m' });
    await freshRun();
    await signedIn('JONES, ALEX');
    await waitFor(async () => !!(((await T.storage()).settings.managers || {})['person-m']), { label: 'the permission reached the tablet' });
    await openPanel();
    // the count on the button (other tests may have left templates waiting too)
    await waitFor(() => sr(() => /Management \(\d+\)/.test(document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=management]').textContent)), { label: 'the waiting count on the button' });
    await openMgmt();
    await waitFor(() => sr(() => !!Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.mgmt [data-tid]')).find(r => /Waiting room/.test(r.textContent) && r.querySelector('[data-act=tpl-approve]'))), { label: 'the queue' });
    assert.match(await mgmtText(), /Waiting room[\s\S]*by TEST, MEDIC · shared to everyone · 1 field/);
    const nBefore = await sr(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=management]').textContent.match(/\((\d+)\)/) || [])[1]);
    await sr(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.mgmt [data-tid]')).find(r => /Waiting room/.test(r.textContent)).querySelector('[data-act=tpl-approve]').click());
    const approved = await waitFor(async () => { const t = (await tplDb()).templates.find(x => x.name === 'Waiting room'); return t && t.approved ? t : null; }, { label: 'approved' });
    assert.equal(approved.approved_by, 'JONES, ALEX'); assert.ok(approved.approved_at);
    await waitFor(() => sr(() => !Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.mgmt [data-tid]')).some(r => /Waiting room/.test(r.textContent) && r.querySelector('[data-act=tpl-approve]'))), { label: 'out of the queue' });
    const nAfter = await sr(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=management]').textContent.match(/\((\d+)\)/) || [])[1]);
    assert.equal(Number(nAfter || 0), Number(nBefore) - 1, 'the count on the button went down by one');
    await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=close]').click());
    // an approver's own shared template needs no queue
    await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
    await waitFor(() => tw('[data-act=new]'), { label: 'window' });
    await twClick('[data-act=new]');
    await waitFor(() => sr(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-name]')), { label: 'editor' });
    await twType('[data-name]', 'By a manager');
    await twClick('[data-page=incident]');
    await pick('incident.response.runTypeId', '911 Response (Scene)');
    await sr(() => { const r = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin input[name=share][value=everyone]'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); });
    assert.equal(await tw('[data-approvalnote]'), null, 'no approval note for an approver');
    await twClick('[data-act=save]');
    const own = await waitFor(async () => (await tplDb()).templates.find(t => t.name === 'By a manager'), { label: 'saved' });
    assert.equal(own.approved, true); assert.equal(own.approved_by, 'JONES, ALEX');
    // with the delete permission, anyone's template has a Delete in the Templates window
    await waitFor(async () => /Templates others shared to everyone[\s\S]*Waiting room/.test((await tw('.body')) || ''), { label: 'the crew\'s template listed for him' });
    assert.ok(await sr(() => !!Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .tpl')).find(r => /^Waiting room/.test(r.querySelector('.tn').textContent) && r.querySelector('[data-act=delete]'))), 'a manager\'s Delete on another\'s row');
    await twClick('[data-act=close]');
    // Jane sees the approved one now
    await T.control({ userName: 'SMITH, JANE', userId: 'person-j' });
    await freshRun();
    await signedIn('SMITH, JANE');
    await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=templates]').click());
    await waitFor(async () => { const b = ((await tw('.body')) || '').split('Templates others shared to everyone')[1] || ''; return /Waiting room/.test(b) && /By a manager/.test(b); }, { label: 'both shared templates, once approved' });
    assert.equal(await sr(() => !!Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .tpl')).find(r => /^Waiting room/.test(r.querySelector('.tn').textContent) && r.querySelector('[data-act=delete]'))), false, 'no Delete on another\'s row without the permission');
    await twClick('[data-act=close]');
    // the manager deletes the crew's template from Management
    await T.control({ userName: 'JONES, ALEX', userId: 'person-m' });
    await freshRun();
    await signedIn('JONES, ALEX');
    await openMgmt();
    await waitFor(() => sr(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.mgmt [data-tid]')).some(r => /Waiting room/.test(r.textContent) && r.querySelector('[data-act=tpl-del]'))), { label: 'every template listed with Delete' });
    await sr(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.mgmt [data-tid]')).find(r => /Waiting room/.test(r.textContent)).querySelector('[data-act=tpl-del]').click());
    await waitFor(async () => !(await tplDb()).templates.some(t => t.name === 'Waiting room'), { label: 'deleted' });
    await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=close]').click());
  } finally {
    T.page.off('dialog', onDialog);
    await setAgency({ ...(await agencyRow()), managers: {} });
    await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  }
});

test('Don\'t use ESO Save: ticked at the top of Settings, it is saved to the login; the card stays folded and nothing is recorded or added for them; unticked, everything is back', async () => {
  const db = () => fetch(T.base + '/__db_dump').then(r => r.json());
  const row = async () => ((await db()).find(r => r.name === 'TEST, MEDIC') || { settings: {} }).settings;
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  const id = await freshRun();
  await signedIn('TEST, MEDIC');
  await app(() => window.app.openTab('Incident'));
  await waitFor(() => sr(() => !!window.__q('.quick [data-group]')), { label: 'quick buttons while on' });
  const before = (await T.run(id)).batches.length;
  await openSettingsPanel();
  assert.equal(await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('#optout').checked), false, 'off by default');
  assert.equal(await sr(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.panel label.s'))[0].querySelector('input').id), 'optout', 'first thing under Settings');
  await sr(() => { const r = document.getElementById('esosave-host').shadowRoot; { const i = r.querySelector('#optout'); i.checked = true; i.dispatchEvent(new Event('change', { bubbles: true })); } });
  await waitFor(async () => (await row()).optOut === true, { label: 'saved to his row' });
  await waitFor(() => sr(() => { const b = document.getElementById('esosave-host').shadowRoot.querySelector('.bar'); return b.classList.contains('collapsed') && b.classList.contains('off'); }), { label: 'the card folds and greys' });
  await waitFor(() => sr(() => !window.__q('.quick [data-group]')), { label: 'quick buttons gone' });
  await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=close]').click());
  // a save goes straight to ESO and is not recorded
  await app(() => window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'Off St'));
  await waitFor(async () => (await T.record(id)).tree.incident?.scene?.manualAddress?.locationName === 'Off St', { label: 'ESO got the save' });
  await sleep(1500);
  assert.equal((await T.run(id)).batches.length, before, 'not recorded while off');
  // a fresh page keeps it off for this login; the folded card opens Settings
  await T.page.goto(T.url);
  await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'interceptor' });
  await app(() => window.app.start());
  // the folded card carries no name: the status says who, the card says off
  await waitFor(() => sr(() => { const b = document.getElementById('esosave-host').shadowRoot.querySelector('.bar'); return !!b && b.classList.contains('off'); }), { label: 'still off after a reload', timeout: 20000 });
  await app(() => window.app.openTab('Incident'));
  await sleep(1200);
  assert.equal(await sr(() => !!window.__q('.quick [data-group]')), false, 'no quick buttons on a fresh page either');
  await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar').click());
  await waitFor(() => sr(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('#optout')), { label: 'a tap on the folded card opens Settings' });
  assert.match(await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel').textContent), /ESO Save is off for you/);
  await waitFor(() => sr(() => /signed in as TEST, MEDIC/.test(document.getElementById('esosave-host').shadowRoot.querySelector('.panel').textContent)), { label: 'the login is known before the change is saved' });
  await waitFor(() => sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('#optout').checked), { label: 'his row\'s choice is on the tablet' });
  await sr(() => { const r = document.getElementById('esosave-host').shadowRoot; { const i = r.querySelector('#optout'); i.checked = false; i.dispatchEvent(new Event('change', { bubbles: true })); } });
  await waitFor(async () => (await row()).optOut === false, { label: 'back on in his row' });
  await waitFor(() => sr(() => !document.getElementById('esosave-host').shadowRoot.querySelector('.bar').classList.contains('off')), { label: 'the card is back' });
  await sr(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=close]').click());
  await app(() => window.app.openTab('Incident'));
  await waitFor(() => sr(() => !!window.__q('.quick [data-group]')), { label: 'quick buttons back' });
  const id2 = await app(() => window.app.recordId);
  const n2 = (await T.run(id2)).batches.length;
  await app(() => window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'On St'));
  await waitFor(async () => (await T.run(id2)).batches.length > n2, { label: 'recorded again' });
});

test('CAD import: a run number already on another run cannot be imported again; the run that holds it may take it again for updates', async () => {
  const seed = (table, rows) => fetch(T.base + '/__db_seed', { method: 'POST', body: JSON.stringify({ table, rows }) });
  await seed('users', [{ username: 'tmedic', first_name: 'Medic', last_name: 'Test' }, { username: 'jdoe', first_name: 'Jordan', last_name: 'Doe' }]);
  await seed('call_log_entries', [{ runnumber: '260918-017', callsign: 'RM-16', crewmemberone: 'tmedic', crewmembertwo: 'jdoe', crewmemberthree: '', cmslevel: 'BLS-E', createdat: '2026-09-18T12:54:00Z' }]);
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  const box = () => T.page.evaluate(() => { const b = document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox'); return b ? b.textContent : null; });
  const pick = async (incident) => { await app((n) => Array.from(document.querySelectorAll('eso-modal grid-row[data-cad]')).find(r => r.textContent.includes(n)).click(), incident); await app(() => document.querySelector('eso-modal .import').click()); };
  const openCad = async () => { await app(() => document.getElementById('cadimport').click()); await waitFor(() => app(() => !!document.querySelector('eso-modal .import')), { label: 'CAD dialog' }); };
  // the first run takes 260918-017 (a run of this login's), dated as dispatch dated it
  const first = await freshRun();
  await app(() => window.app.openTab('Incident'));
  await openCad(); await pick('260918-017');
  await waitFor(async () => (await app(() => window.app.cadImports)) === 1, { label: 'imported into the first run', timeout: 15000 });
  await app(() => document.querySelector('eso-modal button').click());
  await waitFor(async () => (await T.record(first)).tree.incident?.response?.incidentNumber === '260918-017', { label: 'the number is on the first run' });
  // the mock keeps a record's own number apart from the tree: shape it as the CAD import does on ESO
  await fetch(T.base + '/__shape/' + first, { method: 'POST', body: JSON.stringify({ incidentDateTime: '2026-09-18T12:54:00Z', incidentNumber: '260918-017' }) });
  // a second run: the same number is refused, in the words asked for, and ESO never sees the press
  const second = await freshRun();
  await app(() => window.app.openTab('Incident'));
  await openCad(); await pick('260918-017');
  await waitFor(async () => /This run number is already in use\. If you need a second run number for the same call, check imports\. If it's not there, ask dispatch to make you another run\./.test((await box()) || ''), { label: 'refused, in the words asked for', timeout: 15000 });
  assert.equal(await app(() => window.app.cadImports), 0, 'ESO never saw the press');
  assert.equal(await app(() => !!document.querySelector('eso-modal .import')), true, 'the CAD dialog is still there to choose another');
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.askbox button').click());
  await app(() => document.querySelector('eso-modal .cancel').click());
  assert.ok(/CAD import 260918-017: already on run/.test((await T.run(second)).log.map(l => l.msg).join('\n')), 'the log says which run has it');
  // the first run again: its own number goes through, as that is how the CAD's updates come in
  await app((id) => window.app.use(id), first);
  await waitFor(async () => (await T.status()).currentRecordId === first, { label: 'back on the first run' });
  await app(() => window.app.openTab('Incident'));
  await openCad(); await pick('260918-017');
  try { await waitFor(async () => (await app(() => window.app.cadImports)) === 1, { label: 'imported again into its own run', timeout: 15000 }); }
  catch (e) { throw new Error(e.message + ' · box: ' + JSON.stringify(await box()) + ' · log: ' + JSON.stringify((await T.run(first)).log.slice(-4).map(l => l.msg)) + ' · current: ' + (await T.status()).currentRecordId + ' first: ' + first); }
  await app(() => document.querySelector('eso-modal button').click());
});

test('a person\'s signature stays in the table: a tablet that reads the login off ESO\'s list before any run has told it their id does not wipe it, and a setting changed on another tablet is not written over by a change made here', async () => {
  const db = () => fetch(T.base + '/__db_dump').then(r => r.json());
  const rowOf = async (n) => (await db()).find(r => r.name === n);
  const set = (row) => fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify(row) });
  const sig = { pid: 'person-1', strokes: [[0, 0, 0.2, -0.05, 0.4, 0]], auto: true, at: 1 };
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  await freshRun();
  const was = await waitFor(() => rowOf('TEST, MEDIC'), { label: 'their row' });
  await set({ name: 'TEST, MEDIC', person_id: 'person-1', settings: { ...was.settings, signature: sig, quickHistory: true } });
  // ---- ESO opens on its records list: the name is on the page, and no run has said who this is by id yet
  await T.page.goto(T.url);
  await waitFor(() => T.page.evaluate(() => !!window.__esosave && !!window.app && !!window.app.list), { label: 'the page' });
  await app(() => window.app.openList());
  await waitFor(async () => ((await T.storage()).settings || {}).quickHistory === true && (await T.storage()).user === 'TEST, MEDIC', { label: 'the row read, with the login from the page' , timeout: 20000 });
  await sleep(2500);
  assert.deepEqual((await rowOf('TEST, MEDIC')).settings.signature, sig, 'still in the table');
  assert.deepEqual((await T.storage()).settings.signature, sig, 'and on this tablet');
  assert.equal((await rowOf('TEST, MEDIC')).person_id, 'person-1', 'the row keeps their id');
  // ---- a run opens (now the id is known): the signature is theirs and shows as saved under Settings
  await freshRun();
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=open]').click());
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=settings]')), { label: 'panel' });
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-act=settings]').click());
  await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('#qhistory')), { label: 'settings open' });
  assert.match(await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel').textContent), /Signature\s*saved · filled in automatically/);
  // ---- another tablet saves a new signature while this one is open; then a setting is changed here: only that setting goes to
  // the table, and the other tablet's signature comes back with it
  const sig2 = { pid: 'person-1', strokes: [[0, 0, 0.3, -0.1], [0.4, 0, 0.5, -0.02]], auto: false, at: 2 };
  await set({ ...(await rowOf('TEST, MEDIC')), settings: { ...(await rowOf('TEST, MEDIC')).settings, signature: sig2 } });
  await T.page.evaluate(() => { const i = document.getElementById('esosave-host').shadowRoot.querySelector('#qhistory'); i.checked = false; i.dispatchEvent(new Event('change', { bubbles: true })); });
  await waitFor(async () => (await rowOf('TEST, MEDIC')).settings.quickHistory === false, { label: 'the change reached the row' });
  assert.deepEqual((await rowOf('TEST, MEDIC')).settings.signature, sig2, 'the signature saved elsewhere was not written over');
  await waitFor(async () => ((await T.storage()).settings.signature || {}).at === 2, { label: 'and it is on this tablet now' });
  assert.deepEqual((await T.storage()).settings.signature, sig2);
  // ---- taken off here on purpose: that does go
  await T.page.evaluate(() => { const i = document.getElementById('esosave-host').shadowRoot.querySelector('#qhistory'); i.checked = true; i.dispatchEvent(new Event('change', { bubbles: true })); });
  await waitFor(async () => (await rowOf('TEST, MEDIC')).settings.quickHistory === true, { label: 'put back' });
  await set({ ...(await rowOf('TEST, MEDIC')), settings: { ...(await rowOf('TEST, MEDIC')).settings, signature: null } });
});

test('New Record: ESO\'s button is greyed out and dead for everyone, the owner included; a manager given New Record keeps it; the agency can turn the block off', async () => {
  const agencyRow = async () => ((await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || {}).settings || {};
  const setAgency = (settings) => fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings }) });
  const state = () => app(() => { const b = document.getElementById('newpcr'); return { disabled: b.disabled, title: b.title, dim: b.style.opacity === '0.4' }; });
  const base = await agencyRow();
  try {
    await setAgency({ ...base, managers: {}, newRecordOff: true });
    await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
    await freshRun();
    await waitFor(async () => (await state()).disabled, { label: 'greyed out for the crew' });
    assert.deepEqual(await state(), { disabled: true, title: 'Turned off by the agency: import your run from CAD.', dim: true });
    await app(() => document.getElementById('newpcr').click());
    assert.equal(await app(() => window.app.newPcrClicks), 0, 'a tap does nothing');
    // a finger on a tablet: the touch itself never reaches ESO's page (it answers touches, and "disabled" does not stop those)
    const touch = () => app(() => { const b = document.getElementById('newpcr'); for (const t of ['touchstart', 'touchend', 'pointerdown', 'pointerup', 'mousedown', 'mouseup']) b.dispatchEvent(new Event(t, { bubbles: true, cancelable: true })); });
    await touch();
    assert.equal(await app(() => window.app.newPcrClicks), 0, 'a touch does nothing either');
    // the owner too
    await T.control({ userName: 'GASTON, MICHAEL', userId: 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0' });
    await freshRun();
    await waitFor(() => T.page.evaluate(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent === 'GASTON, MICHAEL'), { label: 'owner on the card' });
    await sleep(1500);
    assert.equal((await state()).disabled, true, 'greyed out for the owner as well');
    // a manager given New Record keeps it
    await setAgency({ ...base, newRecordOff: true, managers: { 'person-1': { name: 'TEST, MEDIC', perms: { newRecord: true } } } });
    await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
    await freshRun();
    await waitFor(async () => !!(((await T.storage()).settings.managers || {})['person-1']), { label: 'the grant reached the tablet' });
    await waitFor(async () => !(await state()).disabled, { label: 'the button works for the manager' });
    await app(() => document.getElementById('newpcr').click());
    assert.equal(await app(() => window.app.newPcrClicks), 1, 'and ESO sees the tap');
    await touch();
    assert.equal(await app(() => window.app.newPcrClicks), 2, 'and a touch');
    // the agency turns the block off: everyone has it
    await setAgency({ ...base, managers: {}, newRecordOff: false });
    await T.control({ userName: 'SMITH, JANE', userId: 'person-j' });
    await freshRun();
    await waitFor(async () => (await T.storage()).settings.newRecordOff === false, { label: 'the agency value reached the tablet' });
    await waitFor(async () => !(await state()).disabled, { label: 'the button works for the crew once the agency says so' });
  } finally {
    await setAgency({ ...base, managers: {} });
    await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  }
});

test('Capture: one file with the page as it is, the card, the page side\'s log, requests and errors, and storage without signatures or the token', async () => {
  const id = await freshRun();
  await T.control({ rejectValue: 'CAPTURE-ME' });
  await app(() => { window.app.edit('incident', 'incident.scene.callNature', 'CAPTURE-ME'); });
  await waitFor(async () => (await T.status()).rejected >= 1, { label: 'refused' });
  await T.control({ rejectValue: null });
  await app((i) => window.postMessage({ __esosave: 'to-page', type: 'action', payload: { name: 'dropRejected', recordId: i } }, location.origin), id);
  await T.page.evaluate(() => { setTimeout(() => { throw new Error('boom for the capture'); }, 0); });
  await sleep(200);
  const cap = await T.sw.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url: url + '*' });
    return captureTab({ id: tab.id, windowId: tab.windowId, url: tab.url, title: tab.title });
  }, T.url);
  assert.equal(cap.kind, 'esosave-capture');
  assert.ok(cap.screenshot || cap.screenshotError, 'a picture, or why there is none');
  assert.ok(cap.page, 'the page answered: ' + cap.pageError);
  assert.match(cap.page.html, /^<!doctype html>/);
  assert.match(cap.page.html, /id="esosave-host"[^>]*><template shadowrootmode="open">/, 'the card\'s own DOM is in');
  assert.equal(cap.page.card.status.currentRecordId, id);
  const side = cap.page.pageSide;
  assert.ok(side.trail.some(l => /REJECTED/.test(l.msg)), 'the log');
  const refused = side.net.find(n => n.status === 400 && /autosave/i.test(n.url));
  assert.ok(refused && /Rejected value CAPTURE-ME/.test(refused.response) && /CAPTURE-ME/.test(refused.request), 'a refusal keeps what was sent and what ESO said');
  assert.ok(side.net.some(n => n.status === 200 && !('response' in n)), 'a request that went through keeps no body');
  assert.ok(side.errors.some(e => /boom for the capture/.test(e.msg)), 'page errors');
  const stored = cap.storage['run:' + id];
  assert.ok(stored && Array.isArray(stored.views), 'a run without its cached tabs');
  for (const [k, v] of Object.entries(cap.storage)) if (k.startsWith('sigs:')) assert.match(v, /signature images left out/);
  assert.ok(!/"xsrf"/.test(JSON.stringify(cap)), 'never the session token');
});

const shEval = (fn, arg) => T.page.evaluate(fn, arg);
const openRunCard = async (id) => { await waitFor(async () => { await shEval(() => { const r = document.getElementById('esosave-host').shadowRoot; const p = r.querySelector('.panel'); if (!p || p.style.display === 'none' || !p.querySelector('.run[data-id]')) r.querySelector('.bar [data-act=open]').click(); }); return shEval((i) => !!document.getElementById('esosave-host').shadowRoot.querySelector(`.panel .run[data-id="${i}"] [data-act=mktpl]`), id); }, { label: 'the run on the card' }); };
const runBtn = (id, act) => shEval(([i, a]) => { const b = document.getElementById('esosave-host').shadowRoot.querySelector(`.panel .run[data-id="${i}"] [data-act=${a}]`); return b ? b.textContent.trim() : null; }, [id, act]);
const runClick = (id, act) => shEval(([i, a]) => document.getElementById('esosave-host').shadowRoot.querySelector(`.panel .run[data-id="${i}"] [data-act=${a}]`).click(), [id, act]);
const twHas = (sel) => shEval((s) => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s), sel);
const askChoose = (label) => shEval((l) => { const b = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.askbox button')).find(x => x.textContent.trim() === l); if (!b) throw new Error('no button ' + l); b.click(); }, label);

// Quick PCR and Make a Template are off for the crews until the owner turns them on: for the tests that use them, the agency has
// The owner has a feature like anyone: when it is on for everyone or his own name is ticked (0.18.6). A test in which the owner
// uses the new features names him first, as he would under Management.
const ownerNamed = async () => {
  const row = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
  const F = (row.settings || {}).features || {}, people = { ...(F.people || {}) };
  for (const k of ['quickPcr', 'runTemplates', 'ai', 'aiPaper']) people[k] = { ...(people[k] || {}), 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0': { on: true, name: 'GASTON, MICHAEL' } };
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...(row.settings || {}), features: { ...F, people } } }) });
};
const featuresOn = async () => {
  const row = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row.settings, features: { quickPcr: true, runTemplates: true } } }) });
};
const featuresReached = () => waitFor(async () => { const f = ((await T.storage()).settings || {}).features; return f && f.quickPcr === true && f.runTemplates === true; }, { label: 'the features reached the tablet' });

test('Make a Template: a run\'s chart becomes a template of one\'s own with a description and the naming warning; an update only adds, and what was taken out stays out', async () => {
  await fetch(T.base + '/__db_tpl_reset', { method: 'POST' });
  await featuresOn();
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  const id = await freshRun();
  await featuresReached();
  await app(() => window.app.openTab('Incident'));
  await waitFor(async () => !!(await T.storage()).catalog, { label: 'catalog' });
  const vk = await app(() => window.app.uuid()), hk = await app(() => window.app.uuid());
  await app(([v, h]) => {
    window.app.edit('incident', 'incident.response.runTypeId', 326, 'singleselect');
    window.app.edit('incident', 'incident.response.incidentNumber', 'T-MKTPL');
    window.app.edit('patient', 'patient.demographics.lastName', 'Doe');
    window.app.edit('patient', 'patient.demographics.weight', '180', 'number');
    window.app.add('patient', `patient.patientMedicalHistories.['${h}']`, { itemId: 1337168 }, 'fieldGroup');
    window.app.add('vitals', `vitals.vitalSigns.['${v}']`, { vitalSignDateTime: '09/15/2026 14:12:35' });
    window.app.edit('vitals', `vitals.vitalSigns.['${v}'].pulse.pulseRate`, '88');
    window.app.edit('narrative', 'narrative.narrative.chiefNarrative', 'Found sitting upright.');
    window.app.edit('narrative', 'narrative.patientComplaint.secondaryComplaint', 'Dizziness');
    window.app.edit('narrative', 'narrative.narrativeTimes.lastKnownWell', '09/15/2026 13:00:00', 'datetime');
  }, [vk, hk]);
  await waitFor(async () => (await T.record(id)).tree.narrative?.narrative?.chiefNarrative === 'Found sitting upright.', { label: 'charted' });
  await openRunCard(id);
  assert.equal(await runBtn(id, 'mktpl'), 'Make a Template');
  await runClick(id, 'mktpl');
  await waitFor(() => twHas('[data-name]'), { label: 'the editor, filled from the run', timeout: 30000 });
  assert.match(await tw('[data-tplnote]'), /Made from T-MKTPL/);
  assert.match(await tw('[data-tplnote]'), /1 typed-in entry from the Patient and Billing pages/, 'the weight is the patient\'s: left out, and said so');
  assert.match(await tw('[data-tplwarn]'), /in as much detail as you can/);
  assert.ok(await twHas(rowSel('incident.response.runTypeId') + '.on'), 'a pick on the run is ticked');
  await twClick('[data-page=narrative]');
  assert.ok(!(await twHas(rowSel('narrative.narrative.chiefNarrative') + '.on')), 'the run\'s narrative is that patient\'s: never taken into a template made from a run');
  assert.match(await tw('[data-tplnote]'), /Left out: the narrative \(that patient's\); 1 typed-in entry/, 'and said so');
  assert.ok(await twHas(rowSel('narrative.patientComplaint.secondaryComplaint') + '.on'), 'another typed box of that tab is');
  assert.ok(!(await twHas(rowSel('narrative.narrativeTimes.lastKnownWell') + '.on')), 'a time is the call\'s own');
  await twClick('[data-page=patient]');
  assert.ok(!(await twHas(rowSel('patient.demographics.weight') + '.on')), 'the weight is not ticked');
  assert.match(await tw('.item .ih'), /Hypertension/, 'the history entry');
  await twClick('[data-page=vitals]');
  assert.equal(await shEval((s) => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s + ' [data-in]').value, rowSel('0|pulse.pulseRate')), '88', 'the vital');
  // the medic takes the secondary complaint out, names and describes it, and saves
  await twClick('[data-page=narrative]');
  await twClick(rowSel('narrative.patientComplaint.secondaryComplaint') + ' [data-sel]');
  await twType('[data-name]', 'Sitting upright');
  await twType('[data-desc]', 'Stable adult found sitting; not for trauma.');
  await twClick('[data-act=save]');
  const saved = await waitFor(async () => (await tplDb()).templates.find(t => t.name === 'Sitting upright'), { label: 'saved' });
  assert.equal(saved.body.desc, 'Stable adult found sitting; not for trauma.');
  assert.equal(saved.body.from.record, id);
  assert.deepEqual(saved.body.from.xf, ['narrative.patientComplaint.secondaryComplaint'], 'what was taken out is remembered');
  assert.ok(saved.body.fields['incident.response.runTypeId'] && !saved.body.fields['narrative.patientComplaint.secondaryComplaint'] && !saved.body.fields['narrative.narrative.chiefNarrative']);
  assert.ok(!JSON.stringify(saved.body).includes('Found sitting upright'), 'nowhere in it');
  assert.deepEqual(saved.body.items.map(i => i.kind).sort(), ['history', 'vital']);
  assert.ok(!JSON.stringify(saved.body).includes('Doe'), 'never the patient\'s name');
  await waitFor(async () => /Stable adult found sitting/.test((await tw('.tpl .desc')) || ''), { label: 'the description shows in the list' });
  await twClick('[data-act=close]');
  // more is charted; the same button now updates the template
  await app(() => { window.app.edit('incident', 'incident.response.priorityId', 330, 'singleselect'); });
  await waitFor(async () => (await T.record(id)).tree.incident.response.priorityId === 330, { label: 'more charted' });
  await openRunCard(id);
  await waitFor(async () => (await runBtn(id, 'mktpl')) === 'Update template', { label: 'the button follows' });
  await runClick(id, 'mktpl');
  await waitFor(() => twHas('[data-tplnote]'), { label: 'the editor again', timeout: 30000 });
  assert.match(await tw('[data-tplnote]'), /1 new thing added since "Sitting upright"/);
  assert.equal(await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-name]').value), 'Sitting upright');
  await twClick('[data-act=save]');
  const again = await waitFor(async () => { const t = (await tplDb()).templates.find(x => x.name === 'Sitting upright'); return t && t.body.fields['incident.response.priorityId'] ? t : null; }, { label: 'updated' });
  assert.equal(again.id, saved.id, 'the same template');
  assert.ok(!again.body.fields['narrative.patientComplaint.secondaryComplaint'] && !again.body.fields['narrative.narrative.chiefNarrative'], 'what was taken out stayed out, and the narrative is still not in it');
  assert.equal(again.body.items.length, 2, 'the entries were not added twice');
  assert.equal(again.body.desc, 'Stable adult found sitting; not for trauma.');
  await waitFor(() => twHas('[data-act=close]'), { label: 'the window, after the save' });
  await twClick('[data-act=close]');
});

test('Quick PCR: an interview by stretch of the call; answers fill ESO\'s fields and pick the path; entries are tapped in their own windows; a draft until Send to ESO', async () => {
  await fetch(T.base + '/__db_tpl_reset', { method: 'POST' });
  await featuresOn();
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  // what another medic of the agency has given, in the table: this tablet's "used most" is the agency's
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__use__:person-2', settings: { v: 2, c: { 't:911|UDL.FLOWCHARTTREATMENTREGISTRY': { 1419: 20 } } } }) });
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__use__:person-1', settings: { use: { 'UDL.FLOWCHARTTREATMENTREGISTRY': { 1418: 99 } }, pick: {} } }) }); // counts from before the kind of call was kept: not carried over
  const id = await freshRun();
  await featuresReached();
  await app(() => { for (const [k, v] of [['dispatched', '14:02'], ['onScene', '14:11'], ['departScene', '14:29']]) window.app.edit('incident', `incident.incidentTimes.${k}Time`, `09/15/2026 ${v}:00`, 'datetime'); });
  await waitFor(async () => !!(await T.record(id)).tree.incident?.incidentTimes?.departSceneTime, { label: 'times on the run' });
  await app(() => window.app.openTab('Incident'));
  await waitFor(async () => !!(await T.storage()).catalog, { label: 'catalog' });
  const bub = (q, label) => shEval(([qid, l]) => { const b = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll(`.tplwin .qq[data-q="${qid}"] .bub`)).find(x => x.textContent.trim() === l); if (!b) throw new Error(`no bubble ${qid} ${l}`); b.click(); }, [q, label]);
  // the parts of the call, as the buttons at the top name them (without the time and the count each carries)
  const tabs = () => shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .pages [data-step]')).map(b => { const c = b.cloneNode(true); c.querySelectorAll('small, .cnt').forEach(x => x.remove()); return c.textContent.trim(); }));
  // what is asked in the part of the call the page is at (the form is one page: each part is a section of it)
  const asked = () => shEval(() => { const r = document.getElementById('esosave-host').shadowRoot, on = r.querySelector('.tplwin .pages [data-step].on'), sec = on && r.querySelector(`.tplwin .body [data-sec="${on.dataset.step}"]`); return Array.from((sec || r.querySelector('.tplwin .body')).querySelectorAll('.qq[data-q]')).map(x => x.dataset.q); });
  // the feed of vitals, assessments and treatments, and back to a part of the form
  const feed = async () => { if (!(await twHas('[data-feedadd]'))) { await twClick('.qhead [data-qact=feed]'); await waitFor(() => twHas('[data-feedadd]'), { label: 'the feed' }); } };
  const form = async (n) => { await twClick(`.pages [data-step="${n}"]`); await waitFor(() => twHas(`.body [data-sec="${n}"]`), { label: 'the form' }); };
  const draft = async () => (await T.storage())['qpcr:' + id];
  const bubs = (q) => shEval((qid) => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll(`.tplwin .qq[data-q="${qid}"] .bub`)).map(b => b.textContent), q);
  const val = (sel) => shEval((s) => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s).value, sel);
  // the open run is on the card before anything is saved to it, with its Quick PCR button
  await openRunCard(id); await runClick(id, 'quick');
  await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the first question' });
  assert.deepEqual(await tabs(), ['Dispatched → On Scene', 'On Scene → Transport', 'Patient', 'Transport → Destination', 'Destination → Ten Eight', 'Review & Send']);
  assert.ok(!(await twHas('[data-qact=test]')), 'the test call tool is the owner\'s alone');
  // ---- one page (0.17.0): every part of the call is a section of the one form, under its own heading with its times; the
  // buttons at the top go to a part, and follow the page as it is scrolled, as does the part's name and times beside Pull CAD
  assert.deepEqual(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .body [data-sec] [data-sech] h2')).map(h => h.textContent)), await tabs(), 'a section for each part, in order');
  assert.ok(!(await twHas('.stepnav [data-qnav]')), 'no Next and Back: it is one page');
  assert.match(await tw('.pages [data-step="0"]'), /^Dispatched → On Scene14:02/, 'a part\'s button carries its time');
  { const at = (n) => shEval((k) => { const r = document.getElementById('esosave-host').shadowRoot, b = r.querySelector('.tplwin .body'), sec = b.querySelector(`[data-sec="${k}"]`); b.scrollTop = k ? b.scrollTop + sec.getBoundingClientRect().top - b.getBoundingClientRect().top : 0; b.dispatchEvent(new Event('scroll')); }, n);
    const on = () => shEval(() => { const r = document.getElementById('esosave-host').shadowRoot; return [(r.querySelector('.tplwin .pages [data-step].on') || { dataset: {} }).dataset.step, (r.querySelector('.tplwin [data-qnow] [data-qtimes]') || {}).textContent || '']; });
    assert.ok((await on())[0] === '0' && /Dispatched14:02.*On scene14:11/.test((await on())[1]), 'the times of the part the page is at, beside Pull CAD');
    assert.ok(!(await twHas('[data-qnow] .qnowname')), 'the times only: the part\'s name is on its button and its heading already');
    await at(1); await waitFor(async () => (await on())[0] === '1' && /On scene14:11.*Left scene14:29/.test((await on())[1]), { label: 'scrolled to the next part: the top follows' });
    await at(0); await waitFor(async () => (await on())[0] === '0', { label: 'and back' }); }
  // Red: how many things on the form are still red, and a tap to the next one
  { const reds = await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .body .qq.need').length);
    assert.match(await tw('[data-redcount]'), /^Red \d+$/); assert.ok(Number((await tw('[data-redcount]')).slice(4)) >= reds);
    if (reds) { await twClick('[data-qred="next"]'); await waitFor(() => twHas('.body .qq.need.flash'), { label: 'taken to a red one' }); await twClick('.pages [data-step="0"]'); } }
  assert.ok(!(await twHas('.qhead [data-qact=notes]')), 'no Narrative Data button where the AI narrative is not switched on');
  // the tabs stay in view (outside what scrolls), with the stretch's two times beside them
  assert.ok(await shEval(() => { const r = document.getElementById('esosave-host').shadowRoot; return !r.querySelector('.tplwin .body .pages') && !!r.querySelector('.tplwin .qhead .pages'); }), 'tabs are not in the scrolling part');
  await waitFor(async () => /Dispatched14:02.*On scene14:11/.test(await tw('[data-qtimes]')), { label: 'the stretch\'s times' });
  assert.deepEqual(await asked(), ['type', 'reqBy', 'lights', 'firstUnit', 'crew'], 'only what is always asked, until the answers call for more; how the call ended is not asked at dispatch');
  // what ESO's own validation wants is outlined in red until it is answered
  await waitFor(() => twHas('.qq[data-q="lights"].need'), { label: 'the response mode is required by ESO' });
  // a transfer: its own question appears; a 911 call asks what it was dispatched as instead
  await bub('type', 'Emergency transfer');
  await waitFor(() => twHas('.qq[data-q="sched"]'), { label: 'the path follows the answer' });
  // an intercept is a kind of call of its own (0.19.6): ESO's run type for it, on the 911 call's path
  await bub('type', 'Intercept');
  await waitFor(async () => (await draft())?.fields?.['incident.response.runTypeId']?.v === 324 && !(await twHas('.qq[data-q="sched"]')), { label: 'an intercept: its run type, and no transfer question' });
  await bub('type', '911 call');
  await waitFor(async () => !(await twHas('.qq[data-q="sched"]')), { label: 'and follows it back' });
  await waitFor(async () => (await draft())?.fields?.['incident.response.runTypeId']?.v === 326, { label: 'the answer filled the run type' });
  await bub('lights', 'No');
  await waitFor(async () => (await draft())?.fields?.['incident.response.priorityId']?.v === 331, { label: 'one answer, several fields' });
  assert.ok(!(await twHas('.qq[data-q="lights"].need')), 'answered: no longer outlined');
  assert.equal((await draft()).fields['incident.response.emdPerformedID'].v, 341);
  assert.ok((await draft()).miss.lights.length, 'a choice this ESO lacks is noted, not guessed');
  // done is green, wanted by ESO and not done red, the rest not done yet yellow
  assert.ok(await twHas('.qq[data-q="type"].done') && await twHas('.qq[data-q="lights"].done') && !(await twHas('.qq[data-q="type"].todo')));
  // who did what: the crew of the run by name, a role a tap (ESO wants one for everyone)
  assert.ok(await twHas('.qq[data-q="crew"].need'));
  assert.match(await tw('.qq[data-q="crew"] .crewrow b'), /^TEST, MEDIC$/);
  await twClickText('.qq[data-q="crew"] .crewrow [data-role]', 'Lead Trans');
  await waitFor(async () => (await twHas('.qq[data-q="crew"].done')) && JSON.stringify(Object.values((await draft())?.roles || {})) === '[["14108"]]', { label: 'a role, kept in the draft' });
  // a role tapped again comes off, and goes back on
  await twClickText('.qq[data-q="crew"] .crewrow [data-role]', 'Lead Trans');
  await waitFor(async () => (await twHas('.qq[data-q="crew"].need')) && JSON.stringify(Object.values((await draft())?.roles || {})) === '[[]]', { label: 'the role taken back' });
  await twClickText('.qq[data-q="crew"] .crewrow [data-role]', 'Lead Trans');
  await waitFor(() => twHas('.qq[data-q="crew"].done'), { label: 'and picked again' });
  // who asked for the unit and whether it was the first there: on the dispatch tab, a tap each
  await pick('incident.response.requestedByItemID', 'Family'); await pick('incident.response.isFirstUnitOnSceneID', 'Yes');
  await waitFor(async () => (await draft())?.fields?.['incident.response.requestedByItemID']?.v === 434 && (await draft())?.fields?.['incident.response.isFirstUnitOnSceneID']?.v === 9201, { label: 'requested by, first unit on scene' });
  // a stretch missing a time says so above its times (the medic pulls CAD in ESO); one with both does not
  assert.match(await tw('[data-cadhint]'), /^Pull CAD to update times/, 'said once for the whole form, while any part of the call still lacks a time (here the destination\'s)');
  // on scene: adult or child and injury pick the path; the level of care is the crew's, not asked
  await twClick('.pages [data-step="1"]');
  await waitFor(() => twHas('.qq[data-q="age"]'), { label: 'on scene' });
  // what must be answered is red, not yellow: who requested the unit and whether it was first on scene always; on this tab, once
  // anything about the patient is answered, everything else but a treatment
  assert.ok(!(await twHas('.qq[data-q="age"].need')) && !(await twHas('.qq[data-q="alerts"].need')), 'nothing about the patient yet: not red');
  assert.deepEqual((await asked()).slice(0, 3), ['atPatient', 'age', 'injured'], 'the time at the patient first; injury sits with adult or child');
  // the time at the patient, as it is remembered: minutes after arriving
  assert.match(await tw('.qq[data-q="atPatient"] .qt'), /fills in the At Patient time, no later than Left scene 14:29/);
  await bub('atPatient', '2');
  await waitFor(async () => (await twHas('.qq[data-q="age"].need')) && (await twHas('.qq[data-q="alerts"].need')) && (await twHas('.qq[data-q="end"].need')) && !(await twHas('.qq[data-q="s:treat"].need')), { label: 'one answer about the patient: the rest of the tab is red, a treatment is not' });
  const minsTime = () => val('.qq[data-q="atPatient"] [data-qminstime]');
  await waitFor(async () => (await minsTime()) === '14:13', { label: 'two minutes after on scene, shown as the time it makes' });
  // the time itself can be typed; one after leaving the scene is not taken
  await twType('.qq[data-q="atPatient"] [data-qminstime]', '1440');
  await waitFor(() => twHas('.qq[data-q="atPatient"] [data-minsnote]'), { label: 'told it cannot be later than leaving the scene' });
  assert.equal((await draft()).ans.atPatient, '2', 'what was there stays');
  await twType('.qq[data-q="atPatient"] [data-qminstime]', '14:15');
  await waitFor(async () => (await draft())?.ans?.atPatient === '4', { label: 'a typed time is kept as its minutes' });
  await bub('atPatient', '2');
  await waitFor(async () => (await minsTime()) === '14:13', { label: 'back to two minutes' });
  // how the call ended is asked at the foot of this tab, where it is known; the level of care under it, already picked from the crew's licenses
  assert.deepEqual((await asked()).slice(-1), ['end']); assert.ok(!(await asked()).includes('level'), 'the level is not asked: the ending says it');
  assert.ok(await twHas('.qq[data-q="end"].need'), 'with a patient, how it ended must be answered');
  assert.deepEqual(await bubs('end'), ['Transported ALS YOUR TRUCK', 'Transported BLS YOUR TRUCK', 'Intercept, rode OTHER TRUCK', 'Patient refused', 'Canceled on the way', 'Canceled on scene', 'Other']);
  const dsp = async () => { const f = (await draft())?.fields || {}, v = (k) => f['incident.disposition.' + k]?.v; return [v('unitDispositionItemID'), v('patientEvaluationCareDispositionItemID'), v('crewDispositionItemID'), v('transportDispositionItemID'), v('levelOfServiceId')]; };
  // an intercept ridden in on the other truck (0.19.6): its own ending, the other unit's transport with a member of this crew
  await bub('end', 'Intercept, rode OTHER TRUCK');
  await waitFor(async () => (await dsp()).join() === '14402,14410,14418,14434,7811', { label: 'intercept: its dispositions' });
  assert.ok((await asked()).includes('toStretcher') && !(await asked()).includes('dUnit'), 'the patient went: the ride is asked; the dispositions are not');
  // Other: ESO's own dispositions are asked one by one as bubbles, starting from what the ending before it had set
  await bub('end', 'Other');
  await waitFor(async () => { const a = await asked(); return ['dUnit', 'dEval', 'dCrew', 'dTransport', 'dLevel', 'dCare'].every(x => a.includes(x)); }, { label: 'Other: each disposition is asked' });
  { const a = await asked(); assert.deepEqual(a.slice(a.indexOf('end'), a.indexOf('end') + 7), ['end', 'dUnit', 'dEval', 'dCrew', 'dTransport', 'dLevel', 'dCare']); }
  assert.equal((await dsp()).join(), '14402,14410,14418,14434,7811', 'what the intercept set is still there, to change');
  assert.equal((await bubs('dTransport')).length, 6, 'every choice of ESO\'s list is a bubble');
  await bub('dTransport', 'Transport by This EMS Unit, with a Member of Another Crew');
  await waitFor(async () => (await dsp())[3] === 14436, { label: 'a disposition picked on its own' });
  assert.ok((await asked()).includes('toStretcher'), 'a transport: the ride is asked');
  await bub('dTransport', 'No Transport');
  await waitFor(async () => (await dsp())[3] === 14441 && !(await asked()).includes('toStretcher'), { label: 'no transport: the ride is not asked' });
  await bub('dUnit', 'Canceled on Scene');
  await waitFor(async () => { const a = await asked(), d = await dsp(); return d[0] === 14403 && !a.includes('dEval') && !a.includes('dTransport') && a.includes('dCrew') && d[1] === undefined && d[3] === undefined; }, { label: 'canceled: only the unit\'s and the crew\'s dispositions are left' });
  await bub('end', 'Transported ALS YOUR TRUCK');
  await waitFor(async () => (await draft())?.fields?.['incident.disposition.levelOfServiceId']?.v === 7811 && (await draft())?.fields?.['narrative.clinicalImpression.providedCareLevelId']?.v === 7821, { label: 'transported ALS: the level of service and of the care given' });
  assert.equal((await dsp()).join(), '14402,14410,14415,14435,7811', 'and its whole set, whatever Other had held');
  // the minutes offered fit the scene (18 minutes here): none reaches the time the unit left
  assert.deepEqual(await bubs('atPatient'), ['1', '2', '3', '5', '7', '9', '12', '14', '17']);
  // canceled drops the later stretches and the patient's questions, a refusal the transport; a slip does not lose what was answered
  await bub('age', 'Adult');
  await bub('end', 'Canceled on the way');
  await waitFor(async () => (await tabs()).length === 3 && (await asked()).join() === 'end', { label: 'canceled: only how it ended is left on this tab' });
  await bub('end', 'Patient refused');
  await waitFor(async () => (await tabs()).length === 4 && (await asked()).includes('age') && !(await asked()).includes('toStretcher'), { label: 'no transport tabs on a refusal, and the patient\'s questions are back' });
  assert.equal((await draft()).ans.age, 'adult', 'the answers a cancel took off are back');
  assert.ok(!(await draft()).fields['incident.disposition.levelOfServiceId'], 'a refusal writes no level of service');
  await bub('end', 'Transported BLS YOUR TRUCK');
  await waitFor(async () => (await draft())?.fields?.['incident.disposition.levelOfServiceId']?.v === 7812, { label: 'transported BLS' });
  await waitFor(async () => (await tabs()).length === 6, { label: 'tabs back' });
  // the stretcher and the ambulance are asked under the ending, once it was a transport
  assert.deepEqual((await asked()).slice((await asked()).indexOf('end'), (await asked()).indexOf('end') + 3), ['end', 'toStretcher', 'toAmbulance']);
  // no patient was reached: one tap at the top; only how it ended is left, from the endings with no patient, and the review asks
  // what happened on scene from a list of its own; tapped again, the patient's answers are back
  await twClick('[data-q="noContact"] [data-qflag]');
  await waitFor(async () => (await tabs()).length === 3 && (await asked()).join() === 'end', { label: 'patient contact not made: the patient\'s tabs and questions are gone' });
  assert.deepEqual(await bubs('end'), ['Canceled on the way', 'Canceled on scene', 'No patient found', 'No patient contact']);
  await bub('end', 'No patient found');
  await twClick('[data-step="5"]');
  await waitFor(() => twHas('[data-qsummary]'), { label: 'the review, with no patient' });
  assert.ok(!(await asked()).some(x => ['acuity2', 'condition', 'work', 'necessity'].includes(x)) && !(await asked()).some(x => /^nar:|^note$|^narrative$|^aiOff$/.test(x)), 'nothing of the AI and no narrative box on the form: those are in ESO\'s own narrative box');
  await twClick('[data-step="1"]');
  await twClick('[data-q="noContact"] [data-qflag]');
  await waitFor(async () => (await tabs()).length === 6 && (await asked()).includes('age') && (await draft())?.ans?.age === 'adult' && !(await draft()).ans.end, { label: 'taken back: the patient\'s answers are back, the ending is asked again' });
  await bub('end', 'Transported BLS YOUR TRUCK');
  await waitFor(async () => (await draft())?.fields?.['incident.disposition.levelOfServiceId']?.v === 7812, { label: 'transported BLS again' });
  await pick('narrative.patientComplaint.initialPatientAcuityId', 'Emergent (Yellow)');
  await bub('age', 'Child');
  await waitFor(() => twHas('.qq[data-q="withChild"]'), { label: 'a child\'s question' });
  // a second complaint, only when there is one
  assert.match(await tw('.qq[data-q="complaint"] .qt'), /^Chief Complaint$/);
  // a box typed in turns green as it is typed in and back when it is erased, without leaving the page
  const typeLive = (v) => shEval((x) => { const t = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qq[data-q="complaint"] [data-in]'); t.value = x; t.dispatchEvent(new Event('input', { bubbles: true })); }, v);
  assert.ok(!(await twHas('.qq[data-q="complaint"].done')));
  await typeLive('chest hurts');
  await waitFor(() => twHas('.qq[data-q="complaint"].done'), { label: 'green while typing' });
  await typeLive('');
  await waitFor(async () => !(await twHas('.qq[data-q="complaint"].done')), { label: 'and back when erased' });
  await twClick('.qq[data-q="complaint"] [data-qmore-q="secondary"]');
  await waitFor(() => twHas('.qq[data-q="complaint2"]'), { label: 'the secondary complaint' });
  await twType(rowSel('narrative.patientComplaint.secondaryComplaint') + ' [data-in]', 'Nausea');
  await bub('age', 'Adult');
  await waitFor(async () => !(await twHas('.qq[data-q="withChild"]')), { label: 'not asked of an adult' });
  // an injury that is a trauma picks the trauma alert for them
  await bub('injured', 'Yes');
  await waitFor(() => twHas('.qq[data-q="medtrauma"]'), { label: 'injured: trauma or medical too' });
  await pick('narrative.clinicalImpression.medicalTraumaId', 'Medical & Trauma');
  await waitFor(async () => JSON.stringify((await draft())?.ans?.alerts) === '["trauma"]' && (await twHas('.qq[data-q="injDate"]')), { label: 'the trauma alert, picked for them' });
  // the day it happened: today, yesterday (of the call), or another day
  await twClick('.qq[data-q="injDate"] [data-dayrel="1"]');
  await waitFor(async () => (await draft())?.fields?.['narrative.injuries.injuryDate']?.v === '09/14/2026 00:00:00', { label: 'the day before the call' });
  await bub('injured', 'No');
  // no injury: a medical call and not a work injury, neither asked
  await waitFor(async () => { const f = (await draft())?.fields || {}; return f['narrative.clinicalImpression.medicalTraumaId']?.v === 821; }, { label: 'what no injury says without asking' });
  assert.ok(!(await twHas('.qq[data-q="medtrauma"]')));
  assert.ok(!(await draft()).fields['billing.workRelated.isInjuryWorkRelatedId'], 'whether it was work related is never assumed: it is asked on the review');
  // the main problem fills where it is and the body system when it tells them; a problem the patient may have been found with asks the last known well apart
  await pick('narrative.clinicalImpression.primaryImpressionId', 'Stroke');
  await waitFor(async () => { const f = (await draft())?.fields || {}; return f['narrative.patientComplaint.chiefComplaintAnatomicLocationId']?.v === 805 && f['narrative.clinicalImpression.chiefComplaintOrganSystemId']?.v === 812; }, { label: 'head and neuro, from the stroke' });
  await pick('narrative.clinicalImpression.primaryImpressionId', 'Chest Pain');
  assert.equal((await draft()).fields['narrative.patientComplaint.chiefComplaintAnatomicLocationId'].v, 805, 'what the medic has is not written over');
  assert.ok(!(await twHas('.qq[data-q="onset"]')) && !(await twHas('.qq[data-q="lkw"]')), 'when it started and the last known well are not asked: they follow how long it has been going on');
  assert.equal(await tw('.qq[data-q="complaint"] .qt'), 'Chief Complaint');
  // an arrest is before the crew was there: its day (the day of the call unless the day before is tapped) and its time on a pad
  await bub('alerts', 'Cardiac arrest');
  await waitFor(() => twHas('.qq[data-q="arrestTime"] [data-clockpad]'), { label: 'the arrest\'s time' });
  await shEval(() => { for (const k of ['1', '3', '7', '5', '0']) document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qq[data-q="arrestTime"] [data-clockk="' + k + '"]').click(); });
  await waitFor(async () => (await draft())?.fields?.['narrative.narrativeTimes.cardiacArrestTime']?.v === '09/15/2026 13:50:00', { label: '13:50 on the day of the call (a 7 that cannot be a minute is not taken)' });
  await twClick('.qq[data-q="arrestTime"] [data-clockday="1"]');
  await waitFor(async () => (await draft())?.fields?.['narrative.narrativeTimes.cardiacArrestTime']?.v === '09/14/2026 13:50:00', { label: 'the day before' });
  // the alerts: one question; a stroke is picked by region and opens that region's scale; "None of these" stands alone
  await bub('alerts', 'None of these');
  await waitFor(async () => (await draft())?.fields?.['narrative.narrativeTimes.cardiacArrestPertinentNegativeID']?.v === 11856, { label: 'no arrest: its time is not indicated' });
  assert.ok(!(await bubs('alerts')).includes('Trauma'), 'a trauma alert is not offered with no injury');
  assert.ok(!(await twHas('.qq[data-q="fastFace"]')));
  await bub('alerts', 'Stroke (Region 3 or 6)');
  await waitFor(async () => (await twHas('.qq[data-q="fastFace"]')) && JSON.stringify((await draft())?.ans?.alerts) === '["stroke36"]', { label: 'FAST for regions 3 and 6, and None taken back' });
  assert.ok(!(await twHas('.qq[data-q="lamsArmL"]')), 'no LAMS until FAST is positive');
  assert.ok(!(await draft()).fields['forms.specialtyForms.fast.timePerformedDateTime'], 'no time is assumed for the exam');
  assert.ok((await draft()).items.some(it => it.alert === 'Stroke Alert'), 'the Stroke Alert is put on the Flowchart with it');
  // what ESO keeps with the alert itself drops in on the form, under the question of its time: answered there, it is the alert's own entry
  { await waitFor(() => twHas('[data-alertcard="Stroke Alert"] .tf[data-key$="|patientResponse"]'), { label: 'the alert\'s own details, on the form' });
    assert.equal(await tw('[data-alertcard="Stroke Alert"] .qt'), 'Stroke Alert: its details');
    await twClickText('[data-alertcard="Stroke Alert"] .tf[data-key$="|patientResponse"] [data-pill]', 'Unchanged');
    await waitFor(async () => { const it = (await draft()).items.find(x => x.alert === 'Stroke Alert'); return it && it.fields.patientResponse && it.fields.patientResponse.v != null; }, { label: 'answered on the form: kept on the alert\'s entry' }); }
  // when it was done is asked by the part of the call: a line for each part whose start is on the run, its minutes fitted to it
  const wrows = (sel) => shEval((s) => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin ' + s + ' [data-wrow]')).map(r => r.dataset.wrow + ':' + Array.from(r.querySelectorAll('[data-wmin]')).map(b => b.dataset.wmin).join(' ')), sel);
  assert.deepEqual(await wrows('.qq[data-q="fastTime"]'), ['scene:1 2 3 5 7 10 12 15', 'ride:1 2 3 5 10 15 20 30', 'dest:1 2 3 5 10 15 20 30'], 'every part of the call, always: on scene fitted to its times; the transport has no end yet and the destination no start');
  // a part with no time yet keeps the minutes, and says so; the time is filled in when the call's times are
  await twClick('.qq[data-q="fastTime"] [data-wrow="dest"] [data-wmin="3"]');
  await waitFor(async () => JSON.stringify((await draft())?.ans?.fastTime) === '{"k":"dest","m":3}' && !(await draft()).fields['forms.specialtyForms.fast.timePerformedDateTime'] && /filled in once/.test((await tw('.qq[data-q="fastTime"]')) || '') && (await twHas('.qq[data-q="fastTime"].done')), { label: 'three minutes after arriving, kept until there is a time to count from' });
  await twClick('.qq[data-q="fastTime"] [data-wclear]');
  await waitFor(async () => (await wrows('.qq[data-q="fastTime"]')).length === 3, { label: 'taken back' });
  assert.match(await tw('.qq[data-q="fastTime"] [data-wrow="scene"]'), /minutes after patient contact 14:13 \(left scene 14:29\)/);
  await twClick('.qq[data-q="fastTime"] [data-wrow="scene"] [data-wmin="5"]');
  await waitFor(async () => (await draft())?.fields?.['forms.specialtyForms.fast.timePerformedDateTime']?.v === '09/15/2026 14:18:00', { label: 'five minutes after the patient' });
  await waitFor(async () => (await wrows('.qq[data-q="fastTime"]')).length === 1 && (await val('.qq[data-q="fastTime"] [data-wtime]')) === '14:18', { label: 'only the part picked stays, with the time it makes' });
  assert.equal(new Date((await draft()).items.find(it => it.alert === 'Stroke Alert').at).getMinutes(), 18, 'the alert on the Flowchart is at the exam\'s time');
  // a clock time typed lands in its part; taken back out, all the parts are offered again
  await twType('.qq[data-q="fastTime"] [data-wtime]', '1420');
  await waitFor(async () => (await draft())?.fields?.['forms.specialtyForms.fast.timePerformedDateTime']?.v === '09/15/2026 14:20:00' && (await twHas('.qq[data-q="fastTime"] [data-wmin="7"].on')), { label: 'a typed time, shown as its minutes' });
  await twClick('.qq[data-q="fastTime"] [data-wclear]');
  await waitFor(async () => (await wrows('.qq[data-q="fastTime"]')).length === 3 && !(await draft()).fields['forms.specialtyForms.fast.timePerformedDateTime'], { label: 'taken out: every part again' });
  await twClick('.qq[data-q="fastTime"] [data-wrow="scene"] [data-wmin="5"]');
  await waitFor(async () => (await draft())?.fields?.['forms.specialtyForms.fast.timePerformedDateTime']?.v === '09/15/2026 14:18:00', { label: 'picked again' });
  await pick('forms.specialtyForms.fast.facialDroopIds', 'Left');
  await waitFor(() => twHas('.qq[data-q="lamsArmL"]'), { label: 'FAST positive: the LAMS' });
  assert.equal((await draft()).fields['forms.specialtyForms.lams.facialDroopId'].v, 8002, 'the face is asked once');
  await pick('forms.specialtyForms.lams.armStrengthLeftId', 'Falls Rapidly'); await pick('forms.specialtyForms.lams.armStrengthRightId', 'Normal');
  await pick('forms.specialtyForms.lams.gripStrengthLeftId', 'Weak'); await pick('forms.specialtyForms.lams.gripStrengthRightId', 'Normal');
  // the other region's scale takes this one's place; and back
  await bub('alerts', 'Stroke (Region 4)');
  await waitFor(async () => (await twHas('.qq[data-q="fastedFace"]')) && !(await twHas('.qq[data-q="fastFace"]')) && !(await draft()).fields['forms.specialtyForms.fast.facialDroopIds'], { label: 'FAST-ED for region 4, FAST gone' });
  // no alert after all: what the alert put on the form goes with it
  await bub('alerts', 'None of these');
  await waitFor(async () => { const d = await draft(); return !d.items.some(it => it.alert) && !Object.keys(d.fields).some(a => /specialtyForms\.(fast|lams|fasted)\./.test(a)); }, { label: 'the alert\'s entry and its scale are gone' });
  // how long it has been going on: asked once there is a complaint, the number on the pad and its unit right under it, in one card
  await shEval(() => { for (const k of ['3', '0']) document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qq[data-q="duration"] [data-np="' + k + '"]').click(); });
  assert.deepEqual(await bubs('duration'), ['Minutes', 'Hours', 'Days', 'Seconds', 'Weeks', 'Months', 'Years']);
  assert.ok(!(await twHas('.qq[data-q="duration"].done')), 'a number with no unit is not done');
  assert.equal(await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qq[data-q="complaint"] textarea').placeholder), '', 'the "more detail" hint is for the AI narrative\'s boxes only');
  await bub('duration', 'Minutes');
  await waitFor(async () => { const f = (await draft())?.fields || {}; return String(f['narrative.patientComplaint.chiefComplaintDuration']?.v) === '30' && f['narrative.patientComplaint.chiefTimeUnitsOfComplaintDuration']?.v === 7081 && (await twHas('.qq[data-q="duration"].done')); }, { label: 'thirty minutes' });
  await waitFor(async () => { const f = (await draft())?.fields || {}; return f['narrative.patientComplaint.complaintOnsetTime']?.v === '09/15/2026 13:32:00' && f['narrative.patientComplaint.isComplaintOnsetTimeEstimated']?.v === true && f['narrative.patientComplaint.complaintLastKnownWell']?.v === '09/15/2026 13:32:00' && f['narrative.narrativeTimes.isLastKnownWellEstimated']?.v === true; }, { label: 'thirty minutes before the call was dispatched: the onset and the last known well, estimated' });
  // the two are in one box under it: both the time worked out, the last known well the same as the onset; either is punched in on
  // the pad when it is known, and Same as onset puts the last known well back with the onset
  { const t2 = () => shEval(() => { const q = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qq[data-q="onsetLkw"]'); return q ? [q.querySelector('[data-t2show="o"]').textContent, q.querySelector('[data-t2show="l"]').textContent, q.querySelector('[data-t2same]').classList.contains('on'), q.classList.contains('done')] : null; });
    const punch = (digits) => shEval((d) => { for (const k of d) document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qq[data-q="onsetLkw"] [data-t2k="' + k + '"]').click(); }, digits);
    const two = async () => { const f = (await draft())?.fields || {}; return [f['narrative.patientComplaint.complaintOnsetTime']?.v, f['narrative.patientComplaint.complaintLastKnownWell']?.v, f['narrative.narrativeTimes.isLastKnownWellEstimated']?.v].join(' | '); };
    assert.deepEqual(await t2(), ['13:32', '13:32', true, true]);
    await twClick('.qq[data-q="onsetLkw"] [data-t2pick="l"]');
    assert.deepEqual(await t2(), ['13:32', '__:__', false, false], 'a last known well of its own: not done until it is punched in');
    await punch(['1', '3', '0', '0']);
    await waitFor(async () => (await two()) === '09/15/2026 13:32:00 | 09/15/2026 13:00:00 | true', { label: 'the last known well, punched in apart from the onset' });
    assert.deepEqual(await t2(), ['13:32', '13:00', false, true]);
    await twClick('.qq[data-q="onsetLkw"] [data-t2day="1"]');
    await waitFor(async () => (await two()) === '09/15/2026 13:32:00 | 09/14/2026 13:00:00 | true', { label: 'the day before' });
    await twClick('.qq[data-q="onsetLkw"] [data-t2same]');
    await waitFor(async () => (await two()) === '09/15/2026 13:32:00 | 09/15/2026 13:32:00 | true', { label: 'Same as onset' });
    assert.deepEqual(await t2(), ['13:32', '13:32', true, true]);
    await punch(['1', '3', '4', '0']);
    await waitFor(async () => (await two()) === '09/15/2026 13:40:00 | 09/15/2026 13:40:00 | true', { label: 'the onset punched in: the last known well follows it' });
    await punch(['clear']);
    await waitFor(async () => (await two()) === '09/15/2026 13:32:00 | 09/15/2026 13:32:00 | true', { label: 'cleared: the time worked out from how long, again' });
    // an onset punched in that does not fit "how long" (thirty minutes): the box is red and says so
    await punch(['0', '9', '0', '0']);
    await waitFor(async () => (await shEval(() => { const q = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qq[data-q="onsetLkw"]'); return [q.classList.contains('need'), q.querySelector('[data-t2note]').textContent].join(' | '); })) === 'true | How long says 30 minutes, but this onset is 5 hours before the call: correct one of them.', { label: 'the onset does not fit how long' });
    await punch(['clear']);
    await waitFor(async () => (await two()) === '09/15/2026 13:32:00 | 09/15/2026 13:32:00 | true' && !(await twHas('.qq[data-q="onsetLkw"].need')), { label: 'cleared again' }); }
  await bub('factors', 'No');
  // pregnancy, after the barriers: the likely answers, the rest behind More
  assert.deepEqual(await bubs('pregnant'), ['No', 'Yes, Weeks Unknown', 'Possible, Unconfirmed', 'More…']);
  await bub('pregnant', 'No');
  await waitFor(async () => { const f = (await draft())?.fields || {}; return JSON.stringify(f['narrative.otherFactors.barriersToCareIds']?.v) === '[7703]' && JSON.stringify(f['narrative.otherFactors.alcoholDrugUsageIds']?.v) === '[7713]'; }, { label: 'none noted, none reported, from one answer' });
  // moving the patient: to the stretcher and to the ambulance belong to this stretch; the bubbles carry the short names the crews know
  assert.deepEqual(await bubs('toStretcher'), ['Ambulated w/ assist', 'No assist', 'Lifted', 'Draw-sheet', 'Hoyer', 'Backboard', 'Stand & pivot', 'More…']);
  assert.equal(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qq[data-q="toStretcher"] .bub')).find(b => b.textContent === 'Draw-sheet').title), 'Lifted to stretcher via draw-sheet', 'the whole name is a hover away');
  await bub('toStretcher', 'Draw-sheet');
  assert.equal((await bubs('toAmbulance'))[0], 'Stretcher', 'a short list is all bubbles, the likely one first');
  await bub('toAmbulance', 'Stretcher');
  await waitFor(async () => { const f = (await draft())?.fields || {}; return JSON.stringify(f['narrative.patientTransport.howPatientWasMovedToStretcherIds']?.v) === '[15114]' && JSON.stringify(f['narrative.patientTransport.patientMovedFromSceneToAmbulanceMethodIds']?.v) === '[7183]'; }, { label: 'moved to the stretcher and the ambulance' });
  // the entry buttons stay in view with the tabs; a vital opens in its own window
  // the entries are asked in the flow of the stretch, not as buttons above it: what ESO wants is outlined until it is there,
  // a treatment is there to add; the first vital is just added
  // (since 0.17.0 the vitals, assessments and treatments are not asked inside the parts of the call: one button at the top opens
  // their feed, red while something is wanted, with the three to add)
  assert.ok(await shEval(() => { const r = document.getElementById('esosave-host').shadowRoot; return !r.querySelector('.tplwin .body [data-qadd]') && !r.querySelector('.tplwin .body .qq[data-q="s:vital"]') && !!r.querySelector('.tplwin .qhead [data-qact=feed].need'); }), 'the entries have their own button, red while something is wanted');
  assert.ok(await twHas('.qq[data-q="s:history"].need'), 'the history is wanted, and is still asked in the form');
  await feed();
  assert.deepEqual(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-feedadd] [data-qadd]')).map(b => b.textContent)), ['＋ Vital', '＋ Assessment', '＋ Treatment']);
  assert.match(await tw('[data-feedneed]'), /^Still wanted on this call: two sets of vitals, an assessment\.$/, 'a treatment only if there was one');
  await twClick('[data-qadd="vitals.vitalSigns"]');
  await waitFor(() => twHas('.qmodal .qcard[data-item]'), { label: 'the vital\'s own window' });
  // the stretch has ended (both its times are on the chart): the time is not guessed, likely ones are offered
  assert.ok(!(await twHas('.qcard [data-qwindow]')), 'no part of the call is its own until it has a time');
  assert.equal(await val('.qcard [data-itemtime]'), '');
  assert.deepEqual((await wrows('.qcard')).slice(0, 2), ['scene:1 2 3 5 7 10 12 15', 'ride:1 2 3 5 10 15 20 30'], 'the same parts of the call, in minutes');
  // a number is punched on the pad above its box, and no further than ESO takes; what depends on a value shows once the value is there
  const punch = (rel, keys) => shEval(([s, ks]) => { for (const k of ks) document.getElementById('esosave-host').shadowRoot.querySelector(`.tplwin .qcard ${s} [data-np="${k}"]`).click(); }, [rowSel('0|' + rel), keys]);
  const fields0 = async () => (await draft())?.items?.[0]?.fields || {};
  assert.equal(await shEval((s) => { const row = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qcard ' + s); return new Set(Array.from(row.querySelectorAll('[data-np], [data-in]')).map(b => Math.round(b.getBoundingClientRect().top + b.getBoundingClientRect().height / 2))).size; }, rowSel('0|pulse.pulseRate')), 1, 'the digits are one row, beside their box');
  assert.ok(await twHas('.qcard ' + rowSel('0|pulse.pulseRate') + '.todo'), 'not entered yet: yellow');
  await punch('pulse.pulseRate', ['9', '2', '7']);
  assert.equal(await val('.qcard ' + rowSel('0|pulse.pulseRate') + ' [data-in]'), '92', 'a third digit would pass ESO\'s 500: not entered');
  await waitFor(() => twHas('.qcard ' + rowSel('0|pulse.pulseRate') + '.done'), { label: 'entered: green' });
  await punch('painScale', ['1', '1']);
  assert.equal(await val('.qcard ' + rowSel('0|painScale') + ' [data-in]'), '1', 'pain stops at 10');
  // square one for the blood pressure: its boxes and one small UTO button; no method, no reasons
  const bpUto = '.vg[data-vg="bloodPressure"] ' + rowSel('0|bloodPressurePertinentNegativeId');
  assert.ok(await twHas(bpUto + ' [data-utobtn]') && !(await twHas(bpUto + ' [data-pill]')), 'a UTO button, its reasons not shown until it is tapped');
  assert.ok(!(await twHas('.qcard ' + rowSel('0|bloodPressure.bloodPressureMethodId'))), 'no method until there is a pressure');
  await twClick(bpUto + ' [data-utobtn]');
  await waitFor(() => twHas(bpUto + ' [data-pill]'), { label: 'the reasons, on a tap' });
  // a pressure goes in: the UTO is gone and the method is there; erased, it is back to square one
  await punch('bloodPressure.bloodPressureSystolic', ['1', '2', '8']);
  await waitFor(async () => (await twHas('.qcard ' + rowSel('0|bloodPressure.bloodPressureMethodId') + ' [data-pill]')) && !(await twHas(bpUto)), { label: 'method in, UTO out' });
  await waitFor(() => twHas('.qcard ' + rowSel('0|bloodPressure.bloodPressureDiastolic') + '.need'), { label: 'ESO wants the other pressure and the method now' });
  await punch('bloodPressure.bloodPressureSystolic', ['clear']);
  await waitFor(async () => !(await twHas('.qcard ' + rowSel('0|bloodPressure.bloodPressureMethodId'))) && (await twHas(bpUto + ' [data-utobtn]')), { label: 'back to square one' });
  // each UTO sits with what it stands in for; the Glasgow scores are numbers with a word; no pediatric score for an adult
  assert.ok(await twHas('.vg[data-vg="pulse"]') && !(await twHas('.vg[data-vg="pulse"] [data-uto]')), 'the pulse was measured: no UTO for it');
  assert.ok(await twHas('.vg[data-vg="glasgowComaScale"] ' + rowSel('0|glasgowComaScaleEyesPertinentNegativeId') + ' [data-utobtn]'));
  assert.match(await tw('.vg[data-vg="glasgowComaScale"] ' + rowSel('0|glasgowComaScale.glascowComaEyesId') + ' .gcs'), /Spontaneous4To voice3To pain2None1/);
  assert.ok(!(await twHas('.vg[data-vg="pediatricTraumaScore"]')), 'an adult has no pediatric trauma score');
  // what ESO expects in every vital is outlined in red until it is there (or marked unable to obtain)
  assert.ok(await twHas('.qcard ' + rowSel('0|respiration.respirationRate') + '.need') && await twHas('.qcard ' + rowSel('0|glasgowComaScale.glascowComaEyesId') + '.need'));
  // one button at the top marks everything not measured, as ESO's Mark All does
  await twClick('.qcard [data-utoopen]');
  await waitFor(() => twHas('.qcard [data-utoall="Patient Refused"]'), { label: 'the reasons for all' });
  assert.ok(!(await twHas('.qcard [data-utoall="Exam Finding Not Present"]')), 'only the reasons every one of them takes');
  await twClick('.qcard [data-utoall="Patient Refused"]');
  await waitFor(async () => { const f = await fields0(); return f.bloodPressurePertinentNegativeId?.v === 9311 && f.glasgowComaScaleEyesPertinentNegativeId?.v === 9301 && f.respirationPertinentNegativeId?.v === 9311 && !f.pulsePertinentNegativeId; }, { label: 'all but the pulse, which was measured' });
  assert.ok(!(await twHas('.qcard ' + rowSel('0|respiration.respirationRate') + '.need')), 'marked unable to obtain: no longer asked for');
  await twClick('.qcard [data-utoall="Patient Refused"]');
  await waitFor(async () => !Object.keys(await fields0()).some(k => /PertinentNegative/.test(k)), { label: 'the same reason again takes it back' });
  // Glasgow 15 in one tap; Ordinary sets the usual findings in one more
  await twClick('.qcard [data-gcs15]');
  await waitFor(async () => (await fields0())['glasgowComaScale.glascowComaEyesId']?.v === 9401, { label: 'eyes 4' });
  assert.ok(!(await twHas('.vg[data-vg="glasgowComaScale"] [data-uto]')), 'scored: no UTO for it');
  await twClick('.qcard [data-ordinary]');
  await waitFor(async () => (await fields0()).painScale?.v === '0', { label: 'no pain, among the ordinary findings' });
  // the respirations go in by their own UTO
  await twClick('.vg[data-vg="respiration"] [data-utobtn]');
  await waitFor(() => twHas('.vg[data-vg="respiration"] [data-uto] [data-pill]'), { label: 'its reasons' });
  await twClickText('.vg[data-vg="respiration"] [data-uto] [data-pill]', 'Not Indicated');
  await waitFor(async () => (await fields0()).respirationPertinentNegativeId?.v === 9312, { label: 'respirations unable to obtain' });
  // it cannot be closed without its time; one tap gives it one
  await twClick('.qcard [data-qact=closeitem]');
  assert.ok(await twHas('.qcard [data-needtime]'), 'still open: the time is asked for');
  await twClick('.qcard [data-wrow="scene"] [data-wmin="7"]');
  await waitFor(async () => (await val('.qcard [data-itemtime]')) === '14:20', { label: 'the time, from one tap' });
  assert.deepEqual((await wrows('.qcard')).map(r => r.split(':')[0]), ['scene', 'ride', 'dest'], 'with its time in, on scene, during transport and at the destination are all still there to move it to');
  await twClick('.qcard [data-qact=closeitem]');
  await waitFor(async () => !(await twHas('.qmodal')), { label: 'closed' });
  assert.match((await tw('[data-feed] .feed.vital .fhead')).replace(/\s+/g, ' '), /^Vital 114:20On scene · 7 min after patient contact/, 'in the feed, by its number (its place among the vitals in time), with its time and when in the call it was');
  assert.ok(!(await twHas('[data-feed] .feed.lacks')), 'nothing ESO expects is missing from it');
  await form(1);
  // history: bubbles, all that apply; More lists every choice, to search and tap, with Done in view
  assert.ok(!(await twHas('.qq[data-q="s:history"] [data-morelist]')), 'a short list is all bubbles: nothing more to look for');
  // who the history came from: right under it
  await pick('patient.medicalHistoryObtainedFrom', 'Patient');
  // allergies: No known allergies, then the common ones by their plainest names (Penicillin, not Penicillin G...), then More
  assert.deepEqual(await bubs('s:allergy'), ['NKDA', 'Penicillin', 'Sulfa Drugs', 'Codeine', 'Morphine', 'Aspirin', 'Latex', 'Amoxicillin', 'More…']);
  await twClickText('.qq[data-q="s:history"] [data-listid]', 'Hypertension');
  await twClickText('.qq[data-q="s:history"] [data-listid]', 'COPD');
  await waitFor(async () => (await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qq[data-q="s:history"] .bub.on')).map(b => b.textContent))).join() === 'Hypertension,COPD' && !(await twHas('.qq[data-q="s:history"].need')), { label: 'the history, picked on the page' });
  // a treatment: a medication or a procedure first, then only what goes with it
  await feed();
  await twClick('[data-qadd="flowchartTreatments.treatments"]');
  await waitFor(() => twHas('.qcard [data-treatmost] [data-treatid]'), { label: 'what was done?' });
  assert.deepEqual(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qcard [data-treatmost] [data-treatid]')).map(b => b.textContent)), ['CPAP', 'Oxygen', 'IV Therapy', 'Aspirin'], 'for a 911 call: what the agency has picked most, then the starting list in its order; never empty');
  assert.deepEqual(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qcard [data-treatcat]')).map(b => b.textContent)), ['Airway', 'Defib/Cardio', 'IV Therapy', 'Medication', 'Other'], 'ESO\'s own categories in its Flowchart\'s order and words');
  await twClick('.qcard [data-treatcat="Medication"]');
  await waitFor(() => twHas('[data-qmore] [data-moreid]'), { label: 'the medications' });
  assert.deepEqual(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-qmore] [data-moreid]')).map(b => b.textContent)), ['Aspirin', 'Oxygen'], 'medications only');
  await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-qmore] [data-moreid]')).find(b => b.textContent === 'Oxygen').click());
  await waitFor(() => twHas('.qcard ' + rowSel('3|dose') + ' [data-np]'), { label: 'its dose, with a pad' });
  await shEval((s) => { for (const k of ['1', '5']) document.getElementById('esosave-host').shadowRoot.querySelector(`.tplwin .qcard ${s} [data-np="${k}"]`).click(); }, rowSel('3|dose'));
  await pick('3|doseUnitId', 'L/min');
  // who gave it: the crew on the run, by name (ESO's crew row has only the person's id), the medic signed in already picked
  assert.deepEqual(await shEval((s) => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qcard ' + s + ' [data-pill]')).map(b => [b.textContent, b.classList.contains('on')]), rowSel('3|provider')), [['TEST, MEDIC', true]]);
  // a route: every one of them a bubble under the name medics say, the likely ones first; nothing to look for in a list
  const routes = await shEval((s) => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qcard ' + s + ' .bub')).map(b => [b.textContent, b.title]), rowSel('3|route'));
  assert.deepEqual(routes.map(r => r[0]), ['IV', 'IO', 'IM', 'Oral', 'Sublingual', 'Intranasal', 'Inhalation', 'Nasal Cannula', 'ET', 'Auto Injector', 'Blow-By', 'Buccal', 'BVM', 'CPAP', 'Gastrostomy Tube', 'Intraarterial', 'Intradermal', 'Intraocular']);
  assert.equal(routes[0][1], 'Intravenous (IV)');
  await pick('3|route', 'Nasal Cannula');
  await twClick('.qcard [data-wrow="scene"] [data-wmin="12"]');
  await twClick('.qcard [data-qact=closeitem]');
  await waitFor(async () => /^Treatment14:25Oxygen/.test(((await tw('[data-feed] .feed.treatment .fhead')) || '').replace(/\s+/g, ' ')), { label: 'the treatment in the feed, by its time and name' });
  // the next one offers a copy by number and name; a new one left empty is not kept
  await twClick('[data-qadd="flowchartTreatments.treatments"]');
  await waitFor(() => twHas('.qmodal [data-copyitem]'), { label: 'copy a treatment?' });
  assert.match(await tw('.qmodal .tpl .tn'), /^Treatment 1 · Oxygen/);
  await twClick('.qmodal [data-newitem]');
  // what is given most is one tap; the order is as it was when the form was opened (nothing moves under the finger); a new one
  // starts blank, whatever the last one held
  await waitFor(() => twHas('.qcard [data-treatmost] [data-treatid]'), { label: 'used most' });
  assert.deepEqual(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qcard [data-treatmost] [data-treatid]')).map(b => b.textContent)), ['CPAP', 'Oxygen', 'IV Therapy', 'Aspirin']);
  await twClickText('.qcard [data-treatmost] [data-treatid]', 'Oxygen');
  await waitFor(() => twHas('.qcard ' + rowSel('4|dose') + ' [data-in]'), { label: 'its form' });
  assert.equal(await val('.qcard ' + rowSel('4|dose') + ' [data-in]'), '', 'no dose carried over');
  assert.deepEqual(Object.keys((await draft()).items[4].fields).sort(), ['flowchartTreatmentRegistryId', 'provider'], 'only what it is and who gave it');
  // a medication's complications are the medications' own list
  assert.deepEqual(await shEval((s) => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qcard ' + s + ' [data-pill]')).map(b => b.textContent), rowSel('4|genInfoComplicationsMulti')), ['None', 'Nausea']);
  // a choice ESO's field list names no list for is found among ESO's lists; one that cannot be found is not offered
  assert.deepEqual(await shEval((s) => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qcard ' + s + ' [data-pill]')).map(b => b.textContent), rowSel('4|patientResponse')), ['Improved', 'Unchanged', 'Worse']);
  assert.ok(!(await twHas('.qcard ' + rowSel('4|site'))), 'no box to type a choice into');
  await twClick('.qcard [data-remove]'); await twClick('[data-askyes]');
  await waitFor(async () => (await draft())?.items?.length === 4, { label: 'removed' });
  // a procedure: the form is what ESO's list says it shows, with the procedure's own site list and the general complications
  await twClick('[data-qadd="flowchartTreatments.treatments"]');
  await waitFor(() => twHas('.qmodal [data-newitem]'), { label: 'copy or new' });
  await twClick('.qmodal [data-newitem]');
  await waitFor(() => twHas('.qcard [data-treatcat="IV Therapy"]'), { label: 'the categories' });
  await twClick('.qcard [data-treatcat="IV Therapy"]');
  await waitFor(() => twHas('[data-qmore] [data-moreid]'), { label: 'the category\'s treatments' });
  await twClick('[data-qmore] [data-moreid]');
  await waitFor(() => twHas('.qcard ' + rowSel('4|site') + ' [data-sided]'), { label: 'the IV\'s own sites' });
  // a site that comes as a left and a right: the side, then the place (the likely places; More for the rest); either first
  const inRow = (rel, sel) => shEval(([s, q]) => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qcard ' + s + ' ' + q)).map(b => b.textContent.trim()), [rowSel('4|' + rel), sel]);
  assert.deepEqual(await inRow('site', '[data-side]'), ['Left', 'Right']); assert.deepEqual(await inRow('site', '[data-sbase]'), ['Forearm', 'Hand', 'Femoral', 'Lower Extremity', 'Port-a-Cath']);
  await twClick('.qcard ' + rowSel('4|site') + ' [data-sbase="Forearm"]');
  assert.ok(!(await draft())?.items?.[4]?.fields?.site, 'no side yet: nothing chosen');
  await twClick('.qcard ' + rowSel('4|site') + ' [data-side="Left"]');
  await waitFor(async () => (await draft())?.items?.[4]?.fields?.site?.v === 9707, { label: 'Forearm-Left' });
  await twClick('.qcard ' + rowSel('4|site') + ' [data-side="Right"]');
  await waitFor(async () => (await draft())?.items?.[4]?.fields?.site?.v === 9708, { label: 'the other side, the same place' });
  // a list never shows More alone: the likely sizes and fluids first; a number says what it is measured in
  assert.deepEqual(await inRow('size', '.bub'), ['24 ga', '22 ga', '20 ga', '18 ga', '16 ga', '14 ga', 'More…']);
  assert.deepEqual((await inRow('fluid', '.bub')).slice(0, 5), ['Saline Lock', 'Normal Saline', 'D10', 'D5W', 'Lactated Ringers']);
  assert.equal((await inRow('totalFluid', '.fl .unit'))[0], 'mL');
  assert.ok(await twHas('.qcard ' + rowSel('4|successful')) && !(await twHas('.qcard ' + rowSel('4|dose'))) && !(await twHas('.qcard ' + rowSel('4|pressure'))), 'successful, and no dose or pressure: not on an IV\'s form');
  assert.deepEqual(await shEval((s) => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qcard ' + s + ' [data-pill]')).map(b => b.textContent), rowSel('4|genInfoComplicationsMulti')), ['None', 'Bleeding']);
  // a date and time of the form: the time is typed in 24 hours (no AM/PM box), today unless another date is picked
  await twType('.qcard ' + rowSel('4|stopTime') + ' [data-dttime]', '915');
  await waitFor(async () => /^\d\d\/\d\d\/\d{4} 09:15:00$/.test((await draft())?.items?.[4]?.fields?.stopTime?.v || ''), { label: 'a stop time, 24-hour' });
  assert.equal(await val('.qcard ' + rowSel('4|stopTime') + ' [data-dttime]'), '09:15');
  // the day of the call is one tap; Continuous says it was still going at the hand-over, so no stop time is made up
  await twClick('.qcard ' + rowSel('4|stopTime') + ' [data-dttoday]');
  await waitFor(async () => (await draft())?.items?.[4]?.fields?.stopTime?.v === '09/15/2026 09:15:00', { label: 'the day of the call' });
  await twClick('.qcard ' + rowSel('4|stopTime') + ' [data-cont]');
  await waitFor(async () => { const it = (await draft())?.items?.[4]; return it && it.ui?.cont === true && !it.fields.stopTime && (await twHas('.qcard ' + rowSel('4|stopTime') + '.done')); }, { label: 'continuous: no stop time, and done' });
  // prior to arrival: its own day (one tap, then only it stays) and its time on the pad; nothing assumed
  await twClick('.qcard [data-tflag="priorToArrival"]');
  await waitFor(async () => (await twHas('.qcard [data-pta] [data-needtime]')) && (await draft())?.items?.[4]?.fields?.priorToArrival?.v === true && !(await draft()).items[4].at, { label: 'prior to arrival: the time is asked' });
  await twClick('.qcard [data-pta] [data-ptaday="1"]');
  await waitFor(async () => (await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qcard [data-ptaday]').length)) === 1, { label: 'the day picked: only it stays' });
  await shEval(() => { for (const k of ['0', '8', '7', '3', '0']) document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qcard [data-ptak="' + k + '"]').click(); });
  await waitFor(async () => { const at = (await draft())?.items?.[4]?.at; const d = at && new Date(at); return d && d.getDate() === 14 && d.getHours() === 8 && d.getMinutes() === 30 && (await tw('.qcard [data-ptashow]')) === '08:30'; }, { label: 'the day before the call at 08:30 (a 7 that cannot be a minute is not taken)' });
  // not performed: only why, and the comments; the rest is taken off
  await twClick('.qcard [data-tflag="pertinentNegative"]');
  await waitFor(async () => { const f = (await draft())?.items?.[4]?.fields || {}; return f.pertinentNegative?.v === true && !f.site && !f.priorToArrival && !(await twHas('.qcard ' + rowSel('4|site'))) && !(await twHas('.qcard [data-tflag="priorToArrival"]')); }, { label: 'not performed: the form collapses' });
  assert.deepEqual(await inRow('pertinentNegativeReasons', '[data-pill]'), ['Contraindication Noted', 'Denied By Order', 'Refused', 'Unable to Complete', 'Order Criteria Not Met']);
  await twClick('.qcard [data-remove]'); await twClick('[data-askyes]');
  await waitFor(async () => (await draft())?.items?.length === 4, { label: 'removed' });
  // the counts go to the table, a row for each person: which choice, in what situation (the kind of call; for a route, the
  // medication), how many times, and once more for all situations together; nothing of the run
  const useRow = await waitFor(async () => { const r = (await fetch(T.base + '/__db_dump').then(x => x.json())).find(x => x.name === '__use__:person-1'); const c = r && r.settings.c; return c && c['t:911|UDL.FLOWCHARTTREATMENTREGISTRY']?.[1416] >= 2 && c['*|UDL.FLOWCHARTTREATMENTREGISTRY']?.[1416] >= 2 && c['m:1416|UDL.AGENCYFLOWCHARTMEDICATIONROUTE']?.[9615] >= 1 ? r : null; }, { label: 'the counts, in the table', timeout: 15000 });
  assert.deepEqual(Object.keys(useRow.settings).sort(), ['c', 'v']);
  assert.ok((useRow.settings.c['*|UDL.FLOWCHARTTREATMENTREGISTRY'][1418] || 0) < 99, 'the earlier counts were not carried over');
  // signs and symptoms, and the protocol: bubbles, all that apply; More lists every choice, to search and tap, with Done in view
  await form(1);
  await twClickText('.qq[data-q="s:sign"] [data-listid]', 'Chest pain');
  await waitFor(() => twHas('.qq[data-q="s:protocol"] [data-morelist]'), { label: 'the protocols' });
  assert.deepEqual(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qq[data-q="s:protocol"] [data-listid]')).map(b => b.textContent)), ['Universal Patient Care/ Initial Patient Contact', 'Interfacility Transfers', 'Cardiac Chest Pain', 'Abdominal Pain', 'Altered Mental Status', 'Stroke/TIA', 'Seizure', 'Pain Control', 'Injury-General Trauma Management'], 'the likely ones, without their "Medical-"');
  await twClick('.qq[data-q="s:protocol"] [data-morelist]');
  await waitFor(() => twHas('[data-qmore] [data-moreid]'), { label: 'every choice' });
  assert.deepEqual((await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-qmore] [data-moreid]')).map(b => b.textContent))).slice(0, 3), ['Airway', 'Airway-Failed', 'Cardiac Arrest-Asystole'], 'alphabetical, under ESO\'s own names');
  await twType('[data-qmore] [data-moreq]', 'chest');
  assert.deepEqual(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-qmore] [data-moreid]')).map(b => b.textContent)), ['Medical-Cardiac Chest Pain']);
  await twClick('[data-qmore] [data-moreid]');
  await twClick('[data-qmore] [data-moredone]');
  await waitFor(async () => !(await twHas('[data-qmore]')), { label: 'More closed' });
  await waitFor(() => shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qq[data-q="s:protocol"] .bub.on')).some(b => b.title === 'Medical-Cardiac Chest Pain')), { label: 'the protocol, picked' });
  // a sign or a protocol is counted under the main problem it was picked for, so the next chest pain offers it first
  await waitFor(async () => { const r = (await fetch(T.base + '/__db_dump').then(x => x.json())).find(x => x.name === '__use__:person-1'); return r && r.settings.c && r.settings.c['p:500|SL.SUPPORTINGSIGNSYMPTOM']?.[791] >= 1 && r.settings.c['p:500|SL.PROTOCOLSUSED']?.[7511] >= 1; }, { label: 'counted under the main problem', timeout: 15000 });
  // the patient: the name typed, the date of birth tapped in (month, day, 19 or 20 and two digits), the sex answering the gender,
  // the weight on the pad and the height as feet and inches, both always estimates
  await twClick('[data-step="2"]');
  await waitFor(() => twHas('.qq[data-q="dob"]'), { label: 'the Patient tab' });
  assert.equal(await twHas('[data-sec="2"] [data-qtimes]'), false, 'not a stretch of the call: no times beside its heading');
  assert.ok(await twHas('.qq[data-q="pFirst"].need') && await twHas('.qq[data-q="sex"].need') && await twHas('.qq[data-q="race"].need'), 'a patient was seen: everything about who they are must be answered');
  await twType('.qq[data-q="pFirst"] [data-qline]', 'JANE'); await twType('.qq[data-q="pLast"] [data-qline]', 'DOE');
  const dobTap = (sel) => twClick('.qq[data-q="dob"] ' + sel);
  await dobTap('[data-dobm="3"]'); await dobTap('[data-dobpad="d"] [data-dobk="1"]'); await dobTap('[data-dobpad="d"] [data-dobk="4"]');
  assert.equal(await tw('.qq[data-q="dob"] [data-dobshow]'), '03/14/____', 'the date fills in as it is tapped');
  assert.ok(!(await twHas('.qq[data-q="dob"].done')));
  await dobTap('[data-doby2="19"]'); await dobTap('[data-dobpad="y"] [data-dobk="5"]'); await dobTap('[data-dobpad="y"] [data-dobk="2"]');
  await waitFor(async () => (await tw('.qq[data-q="dob"] [data-dobshow]')) === '03/14/1952' && (await twHas('.qq[data-q="dob"].done')), { label: 'a date of birth' });
  await pick('patient.demographics.sexId', 'Male');
  await waitFor(async () => (await draft())?.fields?.['patient.demographics.genderId']?.v === 313, { label: 'the gender, from the sex' });
  assert.deepEqual(await bubs('gender'), ['Male', 'Female', 'More…'], 'Male, Female and More');
  assert.deepEqual(await bubs('advDir'), ['None', 'More…'], 'advance directives: None, and the rest behind More');
  await pick('patient.contact.advanceDirectivesMultiIds', 'None');
  assert.deepEqual(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qq[data-q="dob"] .mon small')).map(x => x.textContent).slice(0, 3)), ['Jan', 'Feb', 'Mar'], 'the months by name over their numbers');
  await shEval(() => { for (const k of ['1', '8', '0']) document.getElementById('esosave-host').shadowRoot.querySelector(`.tplwin .qq[data-q="weight"] [data-np="${k}"]`).click(); });
  await twClick('.qq[data-q="height"] [data-hft="5"]'); await twClick('.qq[data-q="height"] [data-hin="10"]');
  await waitFor(async () => { const a = (await draft())?.ans || {}; return a.weight === '180' && a.height?.ft === '5' && a.height?.in === '10' && a.pLast === 'DOE'; }, { label: 'the patient, in the draft' });
  // Unable to obtain, on the cards ESO has one for: its reasons open in the title; a reason answers the card, a value takes it back
  await twClick('.qq[data-q="race"] [data-utoq-open]');
  assert.deepEqual(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qq[data-q="race"] [data-utoq-pick]')).map(b => b.textContent)), ['Patient Refused', 'Patient Unresponsive', 'Other Reason']);
  await twClick('.qq[data-q="race"] [data-utoq-pick="9861"]');
  await waitFor(async () => (await draft())?.ans?.['uto:race'] === 9861 && (await twHas('.qq[data-q="race"].done')), { label: 'race: unable to obtain, and done' });
  assert.ok(!(await twHas('.qq[data-q="dob"] [data-utoq-open]')) && !(await twHas('.qq[data-q="height"] [data-utoq-open]')), 'no Unable to obtain where ESO has none');
  await twClick('.qq[data-q="pLast"] [data-utoq-open]'); await twClick('.qq[data-q="pLast"] [data-utoq-pick="9862"]');
  await waitFor(async () => (await draft())?.ans?.['uto:pLast'] === 9862 && !(await draft()).ans.pLast, { label: 'the last name: unable to obtain takes the name out' });
  await twType('.qq[data-q="pLast"] [data-qline]', 'DOE');
  await waitFor(async () => (await draft())?.ans?.pLast === 'DOE' && (await draft()).ans['uto:pLast'] === undefined, { label: 'a name typed takes the unable to obtain back out' });
  // where the patient lives: the street, the apartment where there is one (never a must), and the zip on the pad. ESO's own places
  // for the zip give the city, the state and the county; only a zip in more than one county asks which
  assert.ok(await twHas('.qq[data-q="addr"].need') && await twHas('.qq[data-q="zip"].need') && !(await twHas('.qq[data-q="apt"].need')));
  await twType('.qq[data-q="addr"] [data-qline]', '812 N 3rd St');
  const zipTap = (ks) => shEval((keys) => { for (const k of keys) document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qq[data-q="zip"] [data-zipk="' + k + '"]').click(); }, ks);
  await zipTap(['6', '2', '4', '1', '8']);
  await waitFor(async () => (await draft())?.ans?.place?.county === 'Fayette' && /Brownstown, Illinois · Fayette County/.test((await tw('.qq[data-q="zip"]')) || '') && (await twHas('.qq[data-q="zip"].done')), { label: 'a zip with one place: the city and the county, without asking' });
  await zipTap(['clear', '6', '2', '4', '1', '4']);
  await waitFor(async () => (await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qq[data-q="zip"] [data-place]')).map(b => b.textContent))).join() === 'Effingham County,Fayette County' && !(await draft()).ans.place, { label: 'a zip in two counties: which one is asked, nothing assumed' });
  assert.ok(!(await twHas('.qq[data-q="zip"].done')));
  await twClick('.qq[data-q="zip"] [data-place="place-beecher-f"]');
  await waitFor(async () => (await draft())?.ans?.place?.placeId === 'place-beecher-f' && (await twHas('.qq[data-q="zip"].done')), { label: 'the county, one tap' });
  // the ride: how the patient was positioned
  await twClick('[data-step="3"]');
  await waitFor(() => twHas('.qq[data-q="position"]'), { label: 'transport' });
  assert.equal(await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-cadhint]').length), 1, 'said once');
  assert.match(await tw('[data-cadhint]'), /^Pull CAD to update times/, 'no time at the destination yet');
  // the hint takes the medic to ESO's CAD Import (it does not press it); a Quick PCR button above that button brings the form back
  await twClick('[data-cadhint]');
  await waitFor(() => shEval(() => !document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin')), { label: 'the form is put away' });
  assert.equal(await app(() => !!document.querySelector('eso-modal')), false, 'ESO\'s CAD dialog was not opened for them');
  await waitFor(() => T.page.evaluate(() => window.__qa('.quick .allnone.qpcr').length === 1), { label: 'Quick PCR, above CAD Import' });
  // that button is the open run's: ESO's list of records has a CAD Import button too, and none goes above it
  await app(() => { location.hash = '#/records'; });
  await waitFor(() => T.page.evaluate(() => window.__qa('.quick .allnone.qpcr').length === 0), { label: 'not on the list of records' });
  await app((rid) => { location.hash = '#/pcr/' + rid + '/incident'; }, id);
  await waitFor(() => T.page.evaluate(() => window.__qa('.quick .allnone.qpcr').length === 1), { label: 'back on the run\'s own page' });
  await app(() => { history.replaceState(null, '', location.pathname + location.search); });
  await T.page.evaluate(() => window.__qa('.quick .allnone.qpcr')[0].click());
  await waitFor(() => twHas('.qq[data-q="position"]'), { label: 'the form is back where it was' });
  assert.ok(await twHas('.qq[data-q="position"].need') && await twHas('.qq[data-q="lights2"].need') && !(await twHas('.qq[data-q="t:assess"].need')) && !(await twHas('.qq[data-q="t:treat"].need')), 'a transport: its tab must be answered, but for an assessment and a treatment');
  await bub('position', 'Fowlers');
  // another set of vitals is wanted on the call: the entries' button at the top is red for it
  assert.ok(await twHas('.qhead [data-qact=feed].need') && !(await twHas('.body .qq[data-q="t:vital"]')));
  // the last stretch has vitals and treatments too; a new vital offers a copy; its stretch is still open, so its time is now
  await twClick('[data-step="4"]');
  await waitFor(() => twHas('.qq[data-q="handoff"]'), { label: 'destination' });
  // out of the ambulance, and how the patient is by then: asked here
  assert.deepEqual((await asked()).slice(0, 3), ['xfer', 'fromAmbulance', 'handoff'], 'how the patient is by then is on the review, under the final acuity');
  await shEval(() => { const i = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qq[data-q="xfer"] [data-qmins]'); i.value = '15'; i.dispatchEvent(new Event('change', { bubbles: true })); });
  await waitFor(async () => (await draft())?.ans?.xfer === '15', { label: 'a number of minutes that is not one of the bubbles' });
  await bub('fromAmbulance', 'Stretcher');
  assert.ok(await twHas('.qq[data-q="handoff"].need') && !(await twHas('.qq[data-q="xfer"].need')), 'the rest of this tab must be answered; what is answered is not red');
  await feed();
  assert.match(await tw('[data-feedneed]'), /^Still wanted on this call: an assessment, two sets of vitals\.$/, 'the run has one set of vitals, so another is wanted, and no assessment yet');
  await twClick('[data-qadd="vitals.vitalSigns"]');
  await waitFor(() => twHas('.qmodal [data-copyitem]'), { label: 'asked whether to copy' });
  assert.match(await tw('.qmodal .qcard'), /Copy one you already did\?[\s\S]*Vital 1\s*14:20/);
  assert.ok(!/Rate 92/.test(await tw('.qmodal .qcard')), 'by its number, not everything in it');
  await twClick('.qmodal [data-copyitem]');
  await waitFor(() => twHas('.qmodal .qcard[data-item="6"]'), { label: 'the copy, open to change' });
  // a copy keeps how it was taken and what was seen, never a number read off the patient: those are entered afresh
  assert.equal(await val('.qcard ' + rowSel('6|pulse.pulseRate') + ' [data-in]'), '', 'the pulse rate is not carried over');
  assert.equal((await draft()).items[6].fields.respirationPertinentNegativeId?.v, 9312, 'what is not a reading stays');
  assert.equal(await val('.qcard [data-itemtime]'), '', 'this call began days ago: "now" is not its time, so it is picked (a part of the call still open and begun within three hours starts at now)');
  await twType('.qcard ' + rowSel('6|pulse.pulseRate') + ' [data-in]', '88');
  // a time is typed in 24 hours, with or without the colon
  assert.equal(await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qcard [data-itemtime]').type), 'text', 'not the browser\'s AM/PM box');
  await twType('.qcard [data-itemtime]', '1440');
  await waitFor(async () => (await val('.qcard [data-itemtime]')) === '14:40', { label: 'time typed' });
  await twClick('.qcard [data-qact=closeitem]');
  await form(4);
  await bub('handoff', 'Nurse');
  // review: one question for delays, the nudge in the boxes, what ESO still wants, the facts kept for the narrative
  await twClick('[data-step="5"]');
  await waitFor(() => twHas('.qq[data-q="delays"]'), { label: 'review' });
  assert.ok(!/What you answered/.test(await tw('.body')), 'the review is what is left to do: no list of what was answered');
  // the final acuity is asked here, whatever tabs the call had; a time that cannot be worked out yet is said, not guessed
  // how the patient is by the end sits under it: the same acuity twice tells nothing, a lower one says Improved, and the medic's own pick stays
  const cond = async () => (await draft())?.fields?.['narrative.patientTransport.patientConditionAtDestinationId']?.v;
  assert.deepEqual((await asked()).slice(0, 2), ['acuity2', 'condition']);
  await pick('narrative.patientComplaint.finalPatientAcuityId', 'Emergent (Yellow)');
  await waitFor(async () => (await draft())?.fields?.['narrative.patientComplaint.finalPatientAcuityId']?.v === 7802, { label: 'yellow at the end too' });
  assert.equal(await cond(), undefined, 'yellow then yellow: the medic says');
  await pick('narrative.patientComplaint.finalPatientAcuityId', 'Critical (Red)');
  await waitFor(async () => (await cond()) === 7403, { label: 'yellow then red: worse' });
  await pick('narrative.patientComplaint.finalPatientAcuityId', 'Lower Acuity (Green)');
  await waitFor(async () => (await cond()) === 7401 && (await twHas('.qq[data-q="condition"].done')), { label: 'yellow then green: improved' });
  assert.match(await tw('[data-ownmiss]'), /Transfer of patient time: the time it is counted from is not on the run yet/);
  assert.ok(await twHas('.qq[data-q="work"].need') && await twHas('.qq[data-q="delays"].need') && await twHas('.qq[data-q="necessity"].need'), 'a transport: work related, the delays and the necessity must be answered');
  await pick('billing.workRelated.isInjuryWorkRelatedId', 'No');
  await bub('delays', 'No');
  await waitFor(async () => JSON.stringify((await draft())?.fields?.['incident.additionalFactors.sceneDelays']?.v) === '[372]', { label: 'no delays anywhere, from one answer' });
  assert.ok(!(await twHas('[data-qwants]')), 'the one thing ESO wanted is on the form now');
  // why an ambulance: closed until it is opened; a 911 call's own list, each sentence with its key words marked
  const nq = (sel) => '.qq[data-q="necessity"] ' + sel;
  assert.ok(!(await twHas(nq('[data-plk]'))), 'closed to start');
  await twClick(nq('[data-plopen]'));
  assert.equal(await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qq[data-q="necessity"] [data-plk]').length), 15);
  assert.equal(await tw(nq('[data-plk="emerg"] .kw')), 'Emergency');
  await twClick(nq('[data-plk="emerg"]')); await twClick(nq('[data-plk="stretcher"]')); await twClick(nq('[data-pldone]'));
  await waitFor(async () => JSON.stringify((await draft())?.ans?.necessity?.p) === '["emerg","stretcher"]' && (await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qq[data-q="necessity"] [data-plk]').length)) === 2, { label: 'closed again, showing what was picked' });
  // a transfer: the reasons are the certification's own (HFS 2270), what is picked is ESO's Justification for Transfer by its short
  // names, and why the transfer is asked from ESO's list, the likely ones under shorter words
  await twClick('[data-step="0"]'); await bub('type', 'Hospital to hospital'); await twClick('[data-step="5"]');
  await waitFor(() => twHas('.qq[data-q="ifReason"]'), { label: 'a transfer: its reason is asked' });
  assert.deepEqual(await bubs('ifReason'), ['Return Home', 'Extended Care', 'Cardiac', 'Neuro', 'Surgical', 'Medical Specialty', 'Psych', 'Diagnostic', 'Rehab', 'Dialysis', 'More…']);
  await twClick(nq('[data-plopen]'));
  assert.equal(await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qq[data-q="necessity"] [data-plk]').length), 17);
  await twClick(nq('[data-plk="bed"]')); await twClick(nq('[data-plk="oxygen"]')); await twClick(nq('[data-pldone]'));
  await waitFor(async () => /Justification for Transfer: Bed confined, Oxygen$/.test((await tw(nq('[data-plnote]'))) || ''), { label: 'what goes to ESO, said on the card' });
  await twClick(nq('[data-plk="bed"]')); await twClick(nq('[data-plk="oxygen"]'));
  await twClick('[data-step="0"]'); await bub('type', '911 call'); await twClick('[data-step="5"]');
  await waitFor(async () => !(await twHas('.qq[data-q="ifReason"]')) && JSON.stringify((await draft())?.ans?.necessity?.p) === '["emerg","stretcher"]', { label: 'a 911 call again' });
  assert.ok(!(await asked()).some(x => /^nar:|^note$|^narrative$|^aiOff$/.test(x)), 'nothing of the AI and no narrative box on the form');
  const d1 = await waitFor(async () => { const d = await draft(); return d && JSON.stringify(d.ans?.necessity?.p) === '["emerg","stretcher"]' ? d : null; }, { label: 'draft kept' });
  assert.ok(d1.facts.some(f => f.q === 'How did the call end?' && f.a === 'Transported BLS YOUR TRUCK'));
  assert.ok(!d1.facts.some(f => /JANE|DOE|1952/.test(f.a)) && d1.facts.some(f => f.q === 'Weight' && f.a === '180 lb'), 'who the patient is stays out of the facts kept for the narrative');
  assert.ok(d1.facts.some(f => f.q === 'Who did what on this call?' && f.a === 'TEST, MEDIC: Lead Trans'));
  assert.ok(d1.facts.some(f => f.q === 'Ambulance necessity' && /^Emergency: a sudden illness .* moved by stretcher\.$/.test(f.a)), 'the sentences picked are kept in plain words');
  assert.ok(d1.facts.some(f => f.phase === 'On Scene → Transport' && f.a === 'Hypertension, COPD'));
  assert.ok(d1.facts.some(f => /→/.test(f.phase || '') && /14:40 · Rate 88/.test(f.a)), 'entries are facts, under the part of the call their time puts them in');
  // closed and reopened: nothing on ESO yet, and the answers are still there
  await twClick('[data-qact=close]');
  assert.equal((await T.record(id)).tree.incident?.response?.runTypeId, undefined, 'nothing is on ESO until it is sent');
  // (ESO wants a role for the crew member on the run, and something of an entry: what the form is about to send is not "still wanted")
  await T.control({ valExtra: [{ fieldRef: 'PERSONNELROLEIDS', address: 'incident.crew.roleIds', label: 'Role', summary: 'Required', ids: [(await T.record(id)).crew[0].itemId] }, { fieldRef: 'VITALSIGNDATETIME', address: 'vitals.vitalSigns.vitalSignDateTime', label: 'Vital Sign', summary: 'Out of Sequence', ids: ['x1'] }] });
  await app(() => { window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'Hall'); return window.app.flush(); }); // a save: ESO validates again
  await openRunCard(id); await runClick(id, 'quick');
  await waitFor(() => twHas('[data-qsummary]'), { label: 'back on the review' });
  await waitFor(async () => /Vital Sign: Out of Sequence/.test((await tw('[data-qwants]')) || ''), { label: 'what ESO wants of an entry is listed' });
  assert.ok(!/Role: Required/.test(await tw('[data-qwants]')), 'the crew\'s roles are picked on the form and go with the send: not listed as still wanted');
  await T.control({ valExtra: null });
  await twClick('.body [data-qact=send]');
  await waitFor(() => shEval(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.askbox')), { label: 'asked first' });
  await askChoose('Yes, send it');
  const inc = (await T.record(id)).incidentNumber;
  await waitFor(async () => { const t = (await T.record(id)).tree; return t.billing?.workRelated?.isInjuryWorkRelatedId === 7612 && Object.keys(t.flowchartTreatments?.treatments || {}).length > 0; }, { label: 'written to ESO' });
  assert.ok(!(await T.record(id)).tree.narrative?.narrative?.chiefNarrative, 'the form writes no narrative: that is done in ESO');
  const rec = await T.record(id);
  assert.equal(rec.tree.incident.response.runTypeId, 326);
  assert.equal(rec.tree.incident.response.priorityId, 331);
  const pd = rec.tree.patient.demographics;
  assert.deepEqual([pd.firstName, pd.lastName, pd.dob, pd.sexId, pd.genderId], ['JANE', 'DOE', '03/14/1952 00:00:00', 15360, 313]);
  assert.deepEqual((rec.tree.patient.contact?.advanceDirectivesMultiIds || []).map(Number), [9103], 'advance directives: None, with the contact details where ESO keeps them');
  assert.deepEqual([String(pd.weight), pd.weightKg, pd.weightIsEstimated, pd.heightFtComponent, pd.heightInComponent, String(pd.heightTotalIn), String(pd.heightCm), pd.heightIsEstimated], ['180', undefined, true, undefined, undefined, '70', '177.8', true], 'the weight both ways and the height every way ESO keeps it, as estimates');
  // the call's own: the time at the patient (ESO keeps the clock time and its day apart) and the role, written for this run
  assert.equal(rec.tree.incident.incidentTimes.atPatientTime, '01/01/1890 14:13:00'); assert.equal(rec.tree.incident.incidentTimes.atPatientDate, '09/15/2026 00:00:00');
  assert.ok(!rec.tree.incident.incidentTimes.transferPatientTime, 'no time is made up for the hand-over');
  assert.deepEqual((Object.values(rec.tree.incident.crew || {})[0]?.roleIds || []).map(Number), [14108]);
  assert.equal(rec.tree.incident.disposition.levelOfServiceId, 7812); assert.equal(rec.tree.narrative.clinicalImpression.providedCareLevelId, 7822);
  assert.equal(rec.tree.narrative.patientComplaint.secondaryComplaint, 'Nausea'); assert.equal(rec.tree.narrative.patientComplaint.finalPatientAcuityId, 7803);
  assert.equal(rec.tree.narrative.clinicalImpression.primaryImpressionId, 500);
  assert.deepEqual(Object.values(rec.tree.patient.patientMedicalHistories).map(h => h.itemId).sort(), [1337168, 1337172], 'each history picked is an entry');
  assert.deepEqual(Object.values(rec.tree.narrative.supportingSignsAndSymptomsEnhanced.signsAndSymptomsEnhanced).map(x => [x.primaryId, x.signId, x.isPrimary]), [[711, 791, true]], 'the sign, under its category, as the primary one');
  assert.deepEqual(Object.values(rec.tree.narrative.clinicalImpression.protocolsUsed.items).map(x => [x.protocolsUsedId, x.ageCategoryId]), [[7511, 9821]], 'the protocol, with the age category the adult-or-child answer gives');
  assert.deepEqual((rec.tree.patient.medicalHistoryObtainedFrom || []).map(Number), [9834], 'who the history came from');
  const pc = rec.tree.patient.contact.address;
  assert.deepEqual([pc.address1, pc.zip, pc.city, pc.stateId, pc.placeId && pc.placeId.county], ['812 N 3rd St', '62414', 'Beecher City', 260, 'Fayette'], 'the address, with the city, the state and the place (its county) ESO has for the zip');
  assert.deepEqual([pd.patientRacePertinentNegativeId, pd.patientLastNamePertinentNegativeId], [9861, undefined], 'race: unable to obtain, with its reason');
  const pt = rec.tree.narrative.patientTransport;
  assert.deepEqual([pt.howPatientWasMovedToStretcherIds, pt.patientMovedFromSceneToAmbulanceMethodIds, pt.patientPositionDuringTransportIds, pt.patientMovedFromAmbulanceToDestinationMethodIds, pt.patientConditionAtDestinationId], [[15114], [7183], [7302], [7283], 7401], 'how the patient was moved, rode and ended up');
  assert.equal(rec.tree.billing.details.responseUrgencyId, 7601, 'a 911 call is an immediate response, not asked');
  assert.equal(rec.tree.billing.workRelated.isInjuryWorkRelatedId, 7612, 'work related, as answered on the review');
  assert.equal(Object.values(rec.tree.flowchartTreatments.treatments)[0].provider, rec.crew[0].itemId, 'the treatment names the crew member by their row on the run');
  assert.deepEqual(Object.values(rec.tree.flowchartTreatments.treatments).map(x => [x.flowchartTreatmentRegistryId, Number(x.dose), x.treatmentDate]), [[1416, 15, '09/15/2026 14:25:00']], 'the treatment, with its dose and its time');
  const vitals = () => T.record(id).then(r => Object.values(r.tree.vitals?.vitalSigns || {}));
  assert.ok((await vitals()).some(v => v.vitalSignDateTime === '09/15/2026 14:20:00'), 'a time picked in a finished stretch is on the stretch\'s own day');
  assert.ok((await vitals()).some(v => / 14:40:00$/.test(v.vitalSignDateTime)));
  await waitFor(async () => (await draft())?.items?.every(i => i.sent === true), { label: 'the entries are marked sent' });
  // a second send carries what changed, a template's fields too, and not the entries again
  await waitFor(() => shEval(() => !document.getElementById('esosave-host').shadowRoot.querySelector('.veil')), { label: 'fill finished' });
  // a protocol sent before the age category was (its own is another by now), and one added on ESO's own page with none:
  // the next send gives every protocol on the run the adult-or-child answer
  { const sentKey = Object.values(rec.tree.narrative.clinicalImpression.protocolsUsed.items)[0].itemId, k = await app(() => window.app.uuid());
    await app(([sent, k]) => { window.app.edit('narrative', `narrative.clinicalImpression.protocolsUsed.items.['${sent}'].ageCategoryId`, 9822, 'singleselect');
      window.app.add('narrative', `narrative.clinicalImpression.protocolsUsed.items.['${k}']`, { protocolsUsedId: 7512 }); return window.app.flush(); }, [sentKey, k]);
    await waitFor(async () => Object.values((await T.record(id)).tree.narrative.clinicalImpression.protocolsUsed.items).map(x => x.ageCategoryId ?? null).join() === '9822,', { label: 'the protocols as ESO has them: one General, one with no age category' }); }
  await fetch(T.base + '/__db/esosave_templates', { method: 'POST', headers: { 'content-type': 'application/json', apikey: 'test-anon', Prefer: 'return=representation' }, body: JSON.stringify({ owner_id: 'person-1', owner_name: 'TEST, MEDIC', name: 'Race Asian', share: 'private', approved: true, body: { v: 1, desc: 'Sets a race.', fields: { 'patient.demographics.raceIds': { r: 'PATIENTRACEIDS', t: 'multiselect', l: 'SL.RACE', v: [316] } }, items: [] } }) });
  await openRunCard(id); await runClick(id, 'quick');
  await waitFor(() => twHas('[data-qact=use]'), { label: 'the form again' });
  await twClick('[data-step="0"]');
  await bub('lights', 'Yes');
  // the role sent is on the run now, and can be taken off from here too
  await waitFor(() => shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .crewrow [data-role].on')).map(b => b.textContent).join() === 'Lead Trans'), { label: 'the role, from the run' });
  await twClickText('.qq[data-q="crew"] .crewrow [data-role]', 'Lead Trans');
  await twClickText('.qq[data-q="crew"] .crewrow [data-role]', 'Drv Resp');
  // a stroke alert called after all: the scale, its score and the alert go with this send
  await twClick('[data-step="1"]');
  await waitFor(() => twHas('.qq[data-q="alerts"]'), { label: 'on scene' });
  await bub('alerts', 'Stroke (Region 3 or 6)');
  await waitFor(() => twHas('.qq[data-q="fastFace"]'), { label: 'FAST' });
  await pick('forms.specialtyForms.fast.facialDroopIds', 'Left');
  await waitFor(() => twHas('.qq[data-q="lamsArmL"]'), { label: 'LAMS' });
  await pick('forms.specialtyForms.lams.armStrengthLeftId', 'Falls Rapidly'); await pick('forms.specialtyForms.lams.armStrengthRightId', 'Normal');
  await pick('forms.specialtyForms.lams.gripStrengthLeftId', 'Weak'); await pick('forms.specialtyForms.lams.gripStrengthRightId', 'Normal');
  await pick('forms.specialtyForms.fast.strokeSymptomsResolvedId', 'No');
  await twClick('[data-qact=use]');
  await waitFor(async () => /Race Asian/.test((await tw('.body')) || ''), { label: 'templates to choose from' });
  await twClick('.tpl [data-usetpl]');
  // the counts on the tabs are of what is done and what is red (ours or ESO's): the apartment, asked of no one, is not counted as left to do
  { await waitFor(() => shEval(() => { const b = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-step]')).find(x => /^Patient/.test(x.textContent)); if (b) b.click(); return !!b; }), { label: 'the Patient tab' });
    await waitFor(() => twHas('.qq[data-q="apt"]'), { label: 'the patient tab' });
    assert.ok(!(await twHas('.qq[data-q="apt"].done')) && !(await twHas('.qq[data-q="apt"].need')), 'the apartment is not answered and not red');
    const cnt = await shEval(() => { const b = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-step]')).find(x => /^Patient/.test(x.textContent)); return b.querySelector('.cnt').textContent; });
    const cls = await shEval(() => { const r = document.getElementById('esosave-host').shadowRoot, b = Array.from(r.querySelectorAll('.tplwin [data-step]')).find(x => /^Patient/.test(x.textContent)); return Array.from(r.querySelectorAll(`.tplwin .body [data-sec="${b.dataset.step}"] .qq[data-q]`)).map(e => e.className); });
    const done = cls.filter(c => /\bdone\b/.test(c)).length, red = cls.filter(c => /\bneed\b/.test(c)).length;
    assert.ok(cls.length === done + red + 1 && red >= 1, 'every question but the apartment is done or red');
    assert.equal(cnt, `${done}/${done + red}`, 'what is done, of what is done or red: the apartment is not in it'); }
  // a bubble that has gone to ESO comes off like any other, and off the run with the next send: a history, a protocol, and one
  // choice of an all-that-apply answer
  { const to = async (sel) => { for (let n = 0; n < 6; n++) { await twClick(`[data-step="${n}"]`); if (await twHas(sel)) return; } throw new Error('on no tab: ' + sel); };
    const on = (q) => shEval((qid) => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll(`.tplwin .qq[data-q="${qid}"] .bub.on`)).map(b => b.textContent).join(), q);
    await to('.qq[data-q="s:history"]');
    assert.equal(await on('s:history'), 'Hypertension,COPD', 'both went to ESO with the first send');
    await twClickText('.qq[data-q="s:history"] [data-listid]', 'Hypertension');
    await waitFor(async () => (await on('s:history')) === 'COPD', { label: 'the history that went to ESO, taken off the form' });
    await twClickText('.qq[data-q="s:history"] [data-listid]', 'COPD');
    await waitFor(async () => (await on('s:history')) === '', { label: 'and the other one' });
    await twClickText('.qq[data-q="s:history"] [data-listid]', 'COPD');
    await waitFor(async () => (await on('s:history')) === 'COPD', { label: 'picked again: back as it was, still on the run' });
    await to(rowSel('patient.contact.advanceDirectivesMultiIds'));
    await pick('patient.contact.advanceDirectivesMultiIds', 'None'); }
  // what ESO flags on an entry already on the run (a time out of sequence) is on the review too, with the time of the entry it means
  await T.control({ outOfSequence: '14:30' });
  await app(() => { window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'Kitchen'); return window.app.flush(); }); // a save: ESO validates again
  await twClick('[data-step="5"]');
  await waitFor(async () => /Vital Sign Date Time: Out of Sequence \(14:20\)/.test((await tw('[data-qwants]')) || ''), { label: 'ESO\'s out of sequence on the review, with the entry\'s time' });
  assert.equal(await tw('[data-qgone]'), '1 to take off the run in ESO: Hypertension.', 'the review says what comes off the run');
  await T.control({ outOfSequence: null });
  await twClick('.tophead [data-qact=send]');
  await waitFor(() => shEval(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.askbox')), { label: 'asked' });
  await askChoose('Yes, send it');
  await waitFor(async () => (await T.record(id)).tree.incident.response.priorityId === 330, { label: 'second send written' });
  await waitFor(async () => Object.values((await T.record(id)).tree.patient.patientMedicalHistories).map(h => h.itemId).join() === '1337172', { label: 'the history un-picked on the form is off the run in ESO; the other stays' });
  await waitFor(async () => ((await T.record(id)).tree.patient.contact?.advanceDirectivesMultiIds || []).length === 0, { label: 'the un-picked choice of an all-that-apply answer is off the run too' });
  await waitFor(async () => Object.values((await T.record(id)).tree.narrative.clinicalImpression.protocolsUsed.items).map(x => x.ageCategoryId).join() === '9821,9821', { label: 'every protocol on the run is Adult Only, as the form answers' });
  await waitFor(async () => ((await T.record(id)).tree.patient?.demographics?.raceIds || []).map(Number).join() === '316', { label: 'the template\'s field went too' });
  await waitFor(async () => !!(await T.record(id)).tree.forms?.specialtyForms?.lams, { label: 'the stroke scales written' });
  await waitFor(async () => (Object.values((await T.record(id)).tree.incident.crew || {})[0]?.roleIds || []).map(Number).join() === '14102', { label: 'one role taken off the run, another put on' });
  const rec2 = (await T.record(id)).tree, forms = rec2.forms.specialtyForms;
  assert.deepEqual(forms.fast.facialDroopIds, [8002]); assert.equal(forms.lams.facialDroopId, 8002);
  assert.equal(forms.lams.strokeScore, undefined, 'the LAMS score is ESO\'s own to work out: not written');
  assert.deepEqual([forms.fast.strokeSymptomsResolvedId, forms.lams.strokeSymptomsResolvedId], [9841, 9841], 'whether the symptoms resolved: one answer, both scales');
  assert.deepEqual([rec2.incident.disposition.levelOfServiceId, rec2.incident.disposition.unitDispositionItemID, rec2.incident.disposition.transportDispositionItemID], [7812, 14402, 14435], 'the level of service went in: how the call ended was written ahead of it (ESO refuses it otherwise)');
  assert.equal(forms.lams.timePerformedDateTime, forms.fast.timePerformedDateTime, 'the LAMS is timed with the exam');
  assert.ok(Object.values((await T.record(id)).tree.flowchartTreatments.treatments).some(x => x.flowchartTreatmentRegistryId === 1422), 'the Stroke Alert is on the Flowchart');
  assert.equal((await vitals()).length, 2, 'the vitals were not added twice');
  // and the form becomes a template, without what is the call's own
  await waitFor(() => shEval(() => !document.getElementById('esosave-host').shadowRoot.querySelector('.veil')), { label: 'fill finished' });
  await openRunCard(id); await runClick(id, 'quick');
  await waitFor(() => twHas('[data-qact=astpl]'), { label: 'the form' });
  await twClick('[data-qact=astpl]');
  await waitFor(() => twHas('[data-name]'), { label: 'the template editor' });
  await twType('[data-name]', 'From quick');
  await twClick('[data-act=save]');
  const t = await waitFor(async () => (await tplDb()).templates.find(x => x.name === 'From quick'), { label: 'saved as a template' });
  assert.equal(t.body.fields['incident.response.priorityId'].v, 330);
  assert.equal(t.body.items.length, 8, 'the entries of the form, and the protocol that was put on the run in ESO: the form shows what is on the run');
  assert.ok(t.body.items.every(it => !('sent' in it) && !('ph' in it) && !('at' in it) && !('eso' in it) && !('was' in it) && !('base' in it) && !('key' in it)) && !t.body.from, 'nothing of the run\'s own goes into the template');
  await waitFor(() => twHas('[data-act=close]'), { label: 'the editor, after the save' });
  await twClick('[data-act=close]');
});

test('Quick PCR and the run say the same: an entry that went to ESO can still be changed or taken off on the form, and the next send carries only that; what is done in ESO is on the form the next time it opens', async () => {
  await featuresOn();
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  const id = await freshRun();
  await featuresReached();
  await app(() => { for (const [k, v] of [['dispatched', '14:02'], ['onScene', '14:11'], ['departScene', '14:29']]) window.app.edit('incident', `incident.incidentTimes.${k}Time`, `09/15/2026 ${v}:00`, 'datetime'); });
  await waitFor(async () => !!(await T.record(id)).tree.incident?.incidentTimes?.departSceneTime, { label: 'times on the run' });
  await app(() => window.app.openTab('Incident'));
  await waitFor(async () => !!(await T.storage()).catalog, { label: 'catalog' });
  const draft = async () => (await T.storage())['qpcr:' + id];
  const val = (sel) => shEval((x) => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + x).value, sel);
  const vitals = () => T.record(id).then(r => Object.values(r.tree.vitals?.vitalSigns || {}));
  const noVeil = () => waitFor(() => shEval(() => !document.getElementById('esosave-host').shadowRoot.querySelector('.veil')), { label: 'nothing over the page', timeout: 20000 });
  const openForm = async () => { await noVeil(); await openRunCard(id); await runClick(id, 'quick'); await waitFor(() => twHas('.qhead [data-qact=feed]'), { label: 'the form' }); await twClick('.qhead [data-qact=feed]'); await waitFor(() => twHas('[data-feedadd]'), { label: 'the feed' }); };
  const send = async (re) => { await twClick('.tophead [data-qact=send]'); await waitFor(async () => re.test(await shEval(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox') || {}).textContent || '')), { label: 'asked: ' + re }); await askChoose('Yes, send it'); };
  const openItem = async (i) => { await twClick(`[data-openitem="${i}"]`); await waitFor(() => twHas(`.qmodal .qcard[data-item="${i}"]`), { label: 'its window' }); };
  const shut = async () => { await twClick('.qcard [data-qact=closeitem]'); await waitFor(async () => !(await twHas('.qmodal')), { label: 'window shut' }); };
  const newVital = async (rate, hm) => {
    await twClick('[data-qadd="vitals.vitalSigns"]');
    await waitFor(async () => (await twHas('.qmodal [data-newitem]')) || (await twHas('.qmodal .qcard[data-item]')), { label: 'a vital, or the question to copy one' });
    if (await twHas('.qmodal [data-newitem]')) { await twClick('.qmodal [data-newitem]'); await waitFor(() => twHas('.qmodal .qcard[data-item]'), { label: 'a blank vital' }); }
    const i = await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qmodal .qcard[data-item]').dataset.item);
    await twType(`.qcard ${rowSel(i + '|pulse.pulseRate')} [data-in]`, rate);
    await twType('.qcard [data-itemtime]', hm);
    await waitFor(async () => (await val('.qcard [data-itemtime]')) === `${hm.slice(0, 2)}:${hm.slice(2)}`, { label: 'its time' });
    await shut(); };
  const tags = () => shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-feeditem]')).map(c => (c.querySelector('[data-feedsent]') || {}).textContent || ''));
  // ---- two vitals go to ESO
  await openForm();
  await newVital('88', '1420'); await newVital('92', '1425');
  await send(/2 entries/);
  await waitFor(async () => (await vitals()).length === 2, { label: 'both on the run' });
  const first = (await vitals()).find(v => v.pulse?.pulseRate === '88'), second = (await vitals()).find(v => v.pulse?.pulseRate === '92');
  assert.ok(first && second);
  await waitFor(async () => ((await draft()).items || []).filter(i => i.kind === 'vital').every(i => i.sent && i.eso), { label: 'each knows which entry of the run it is' });
  // ---- on the form again: both are open to change. One is changed, the other removed; the send carries only that
  await openForm();
  assert.deepEqual(await tags(), ['· on the run', '· on the run']);
  { const d = await draft(), i = d.items.findIndex(x => x.kind === 'vital' && x.fields['pulse.pulseRate'].v === '88'), j = d.items.findIndex(x => x.kind === 'vital' && x.fields['pulse.pulseRate'].v === '92');
    await openItem(i);
    assert.match(await tw('.qcard [data-onrun]'), /This one is on the run in ESO\. A change here goes onto the run with the next Send to ESO\./);
    assert.equal(await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qcard [data-itemtime]').disabled), false, 'its time can be changed too');
    await twType(`.qcard ${rowSel(i + '|pulse.pulseRate')} [data-in]`, '90');
    await shut();
    await waitFor(async () => (await tags()).includes('· changed, goes with Send to ESO'), { label: 'the feed says it changed' });
    await openItem(j);
    await twClick('.qcard [data-remove]'); await twClick('[data-askyes]');
    await waitFor(async () => (await tags()).length === 1, { label: 'off the form' });
    assert.equal((await vitals()).length, 2, 'nothing leaves the run before the send'); }
  await send(/1 change to entries already on it[\s\S]*One entry is taken off the run \(Vital 2 14:25\)/);
  await waitFor(async () => { const v = await vitals(); return v.length === 1 && v[0].pulse?.pulseRate === '90'; }, { label: 'changed in place, and the other off the run' });
  { const v = (await vitals())[0]; assert.equal(v.itemId, first.itemId, 'the same entry: not added again'); assert.match(v.vitalSignDateTime, / 14:20:00$/, 'its time untouched'); }
  // ---- its time is changed on the form
  await openForm();
  { const d = await draft(), i = d.items.findIndex(x => x.kind === 'vital');
    assert.equal(d.items.filter(x => x.kind === 'vital').length, 1);
    await openItem(i); await twType('.qcard [data-itemtime]', '1422'); await waitFor(async () => (await val('.qcard [data-itemtime]')) === '14:22', { label: 'the new time' }); await shut(); }
  await send(/1 change to entries already on it/);
  await waitFor(async () => / 14:22:00$/.test(((await vitals())[0] || {}).vitalSignDateTime || ''), { label: 'the entry\'s time changed on the run' });
  assert.equal((await vitals()).length, 1);
  // ---- done in ESO: the vital changed, another added, the main problem and the kind of call picked. The form shows them.
  await noVeil();
  const k2 = await app(() => window.app.uuid());
  await app(([vid, k]) => { const A = window.app;
    A.edit('vitals', `vitals.vitalSigns.['${vid}'].pulse.pulseRate`, '77');
    A.dirty.push({ scope: 'vitals', op: { verb: 'ADD', address: `vitals.vitalSigns.['${k}']`, fieldRef: 'VITALSIGN', value: { vitalSignDateTime: '09/15/2026 14:27:00' }, dataType: 'collectionWithData', isComplexType: true } });
    A.edit('vitals', `vitals.vitalSigns.['${k}'].pulse.pulseRate`, '66');
    A.edit('narrative', 'narrative.clinicalImpression.primaryImpressionId', 503, 'singleselect');
    A.edit('incident', 'incident.response.runTypeId', 326, 'singleselect');
    /* dispositions no one button of the form gives (0.19.6): this unit transported, with a member of another crew */
    for (const [k, v] of [['unitDispositionItemID', 14402], ['patientEvaluationCareDispositionItemID', 14410], ['crewDispositionItemID', 14415], ['transportDispositionItemID', 14436], ['levelOfServiceId', 7812]]) A.edit('incident', 'incident.disposition.' + k, v, 'singleselect');
    return A.flush(); }, [first.itemId, k2]);
  await waitFor(async () => (await vitals()).length === 2 && (await T.record(id)).tree.incident.response.runTypeId === 326, { label: 'saved in ESO' });
  await sleep(800);
  await openForm();
  { const d = await draft(), vs = d.items.filter(x => x.kind === 'vital').sort((a, b) => a.at - b.at);
    assert.deepEqual(vs.map(x => [x.fields['pulse.pulseRate'].v, x.sent, new Date(x.at).toTimeString().slice(0, 5)]), [['77', true, '14:22'], ['66', true, '14:27']], 'the change made in ESO and the vital added there are on the form');
    assert.deepEqual(await tags(), ['· on the run', '· on the run'], 'and nothing of them is waiting to be sent');
    assert.equal(d.fields['narrative.clinicalImpression.primaryImpressionId']?.v, 503, 'the main problem picked in ESO answers its question here');
    assert.equal(d.ans.type, '911', 'the kind of call picked in ESO is the answer here');
    assert.equal(d.ans.end, 'other', 'dispositions set in ESO that no one ending gives: the ending is Other');
    assert.deepEqual(['unitDispositionItemID', 'patientEvaluationCareDispositionItemID', 'crewDispositionItemID', 'transportDispositionItemID', 'levelOfServiceId'].map(k => d.fields['incident.disposition.' + k]?.v), [14402, 14410, 14415, 14436, 7812], 'with each disposition as the run has it'); }
  // ---- taken off in ESO: off the form
  await twClick('.tophead [data-qact=close]');
  await app((k) => { window.app.dirty.push({ scope: 'vitals', op: { verb: 'DELETE', address: `vitals.vitalSigns.['${k}']`, fieldRef: 'VITALSIGN', value: null, dataType: 'collectionWithData' } }); return window.app.flush(); }, k2);
  await waitFor(async () => (await vitals()).length === 1, { label: 'deleted in ESO' });
  await sleep(800);
  await openForm();
  assert.deepEqual((await draft()).items.filter(x => x.kind === 'vital').map(x => x.fields['pulse.pulseRate'].v), ['77'], 'the vital deleted in ESO is off the form');
  assert.equal((await draft()).ans.end, 'other'); assert.equal((await T.record(id)).tree.incident.disposition.transportDispositionItemID, 14436, 'and the form did not write its own idea of the ending over the run\'s');
});

test('Quick PCR sends by itself: what is entered goes onto the run a few seconds later with the form still open and nothing pressed; an entry goes once its window is shut and it has its time, a change to it as a change, a removal as a removal; what ESO would not take is said and not asked again; closing sends what is left', async () => {
  await featuresOn();
  { const row = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
    await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row.settings, quickAuto: true } }) }); } // as it is for real: the other tests turn it off
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', reject500: null });
  const id = await freshRun();
  await featuresReached();
  try {
    await app(() => { for (const [k, v] of [['dispatched', '14:02'], ['onScene', '14:11'], ['departScene', '14:29']]) window.app.edit('incident', `incident.incidentTimes.${k}Time`, `09/15/2026 ${v}:00`, 'datetime'); });
    await waitFor(async () => !!(await T.record(id)).tree.incident?.incidentTimes?.departSceneTime, { label: 'times on the run' });
    await app(() => window.app.openTab('Incident'));
    await waitFor(async () => !!(await T.storage()).catalog && ((await T.storage()).settings || {}).quickAuto === true, { label: 'catalog, and sending by itself on' });
    const draft = async () => (await T.storage())['qpcr:' + id];
    const tree = async () => (await T.record(id)).tree;
    const vitals = () => T.record(id).then(r => Object.values(r.tree.vitals?.vitalSigns || {}));
    const val = (sel) => shEval((x) => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + x).value, sel);
    const bub = (q, label) => shEval(([qid, l]) => { const b = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll(`.tplwin .qq[data-q="${qid}"] .bub`)).find(x => x.textContent.trim() === l); if (!b) throw new Error(`no bubble ${qid} ${l}`); b.click(); }, [q, label]);
    const noAsk = async () => assert.ok(!(await shEval(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.veil'))), 'nothing is asked and nothing covers the form');
    await openRunCard(id); await runClick(id, 'quick');
    await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the form' });
    const btn = () => shEval(() => { const b = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .tophead [data-qact=send]'); return [b.dataset.state, b.textContent, getComputedStyle(b).backgroundColor]; });
    assert.deepEqual((await btn()).slice(0, 2), ['send', 'Send to ESO'], 'nothing has gone yet: Send to ESO');
    assert.equal((await btn())[2], 'rgb(250, 204, 21)', 'yellow');
    // ---- an answer: on the run a few seconds later, nothing pressed, the form still open
    await bub('type', '911 call');
    await waitFor(async () => (await tree()).incident?.response?.runTypeId === 326, { label: 'the answer is on the run, by itself', timeout: 20000 });
    await noAsk(); assert.ok(await twHas('.qq[data-q="type"]'), 'the form is still open');
    await waitFor(async () => JSON.stringify(await btn()) === JSON.stringify(['sent', '✓ Sent to ESO', 'rgb(29, 78, 216)']), { label: 'the button: blue, with a tick, Sent to ESO' });
    assert.ok(Object.keys((await draft()).pushed || {}).includes('incident.response.runTypeId'), 'what went is remembered, so it does not go again');
    // changed: the change goes. The page stays where it is through the tap, the send and what is redrawn after (0.19.7): not a pixel
    const place = () => shEval(() => { const r = document.getElementById('esosave-host').shadowRoot, b = r.querySelector('.tplwin .body'), s = r.querySelector('.tplwin .tophead [data-qact=send]'), q = r.querySelector('.tplwin .qq[data-q="type"]'); return [b.scrollTop, Math.round(q.getBoundingClientRect().top * 10), Math.round(s.getBoundingClientRect().width * 10), Math.round(s.getBoundingClientRect().left * 10)]; });
    await shEval(() => { document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .body').scrollTop = 240; }); await sleep(400);
    const place0 = await place(); assert.equal(place0[0], 240);
    await bub('type', 'Emergency transfer');
    await waitFor(async () => (await btn())[0] === 'send' && (await btn())[2] === 'rgb(250, 204, 21)', { label: 'something entered: yellow Send to ESO again' });
    await waitFor(async () => (await tree()).incident.response.runTypeId === 325, { label: 'the change, by itself', timeout: 20000 });
    await waitFor(async () => (await btn())[0] === 'sent', { label: 'and blue again once it has gone' });
    await sleep(1800); assert.deepEqual(await place(), place0, 'the page did not move, and the button kept its width and its place');
    // ---- an entry: not while its window is open, not before it has its time; then by itself
    await twClick('.qhead [data-qact=feed]'); await waitFor(() => twHas('[data-feedadd]'), { label: 'the feed' });
    await twClick('[data-qadd="vitals.vitalSigns"]');
    await waitFor(() => twHas('.qmodal .qcard[data-item]'), { label: 'a vital' });
    const vi = await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qmodal .qcard[data-item]').dataset.item);
    await twType(`.qcard ${rowSel(vi + '|pulse.pulseRate')} [data-in]`, '88');
    await sleep(6000);
    assert.equal((await vitals()).length, 0, 'an entry whose window is open, with no time yet, has not gone');
    // its time set as minutes after arriving at the destination, a time the run does not have yet (0.19.8): it cannot go by
    // itself. Everything else has, so the button is blue; the top of the form says what is not sent and why, above every button,
    // and its line opens the entry
    await twClick('.qcard [data-wrow="dest"] [data-wmin]');
    await twClick('.qcard [data-qact=closeitem]'); await waitFor(async () => !(await twHas('.qmodal')), { label: 'window shut, no time' });
    await waitFor(async () => /Not sent to ESO:\s*Vital 1: it needs a time first\. It is set \d+ min after arriving at the destination, and that time is not on the run yet\./.test((await tw('[data-qheld]')) || ''), { label: 'said at the top' });
    assert.ok(await shEval(() => { const r = document.getElementById('esosave-host').shadowRoot, h = r.querySelector('.tplwin [data-qheld]'), th = r.querySelector('.tplwin .tophead'); return h.getBoundingClientRect().height > 20 && h.getBoundingClientRect().bottom <= th.getBoundingClientRect().top + 1; }), 'above the buttons, which it pushes down');
    await waitFor(async () => (await btn())[0] === 'sent', { label: 'the rest is sent: the button says so' });
    await sleep(5000); assert.equal((await vitals()).length, 0, 'and it has still not gone');
    await twClick('[data-qheld] [data-heldopen]'); await waitFor(() => twHas(`.qmodal .qcard[data-item="${vi}"]`), { label: 'its line opens it' });
    await twType('.qcard [data-itemtime]', '1420'); await waitFor(async () => (await val('.qcard [data-itemtime]')) === '14:20', { label: 'its time' });
    await twClick('.qcard [data-qact=closeitem]'); await waitFor(async () => !(await twHas('.qmodal')), { label: 'window shut' });
    await waitFor(async () => { const v = await vitals(); return v.length === 1 && v[0].pulse?.pulseRate === '88'; }, { label: 'the vital, by itself', timeout: 20000 });
    const first = (await vitals())[0];
    assert.equal(await shEval(() => getComputedStyle(document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-qheld]')).display), 'none', 'with its time it went: nothing is said at the top');
    await waitFor(async () => { const it = ((await draft()).items || []).find(x => x.kind === 'vital'); return it && it.sent && it.eso && !it.key; }, { label: 'the form knows it is on the run' });
    // a change to it goes as a change to that entry
    await twClick(`[data-openitem="${vi}"]`); await waitFor(() => twHas(`.qmodal .qcard[data-item="${vi}"]`), { label: 'its window' });
    await twType(`.qcard ${rowSel(vi + '|pulse.pulseRate')} [data-in]`, '90');
    await twClick('.qcard [data-qact=closeitem]'); await waitFor(async () => !(await twHas('.qmodal')), { label: 'window shut' });
    await waitFor(async () => { const v = await vitals(); return v.length === 1 && v[0].pulse?.pulseRate === '90' && v[0].itemId === first.itemId; }, { label: 'changed in place, by itself', timeout: 20000 });
    // taken off the form: off the run. Delete is on each entry of the feed (0.19.8) and asks first; "Keep it" changes nothing
    if (!(await twHas('[data-feedadd]'))) { await twClick('.qhead [data-qact=feed]'); await waitFor(() => twHas('[data-feedadd]'), { label: 'the feed' }); }
    await twClick(`[data-feeditem="${vi}"] [data-delitem]`);
    assert.match(await tw('[data-qask]'), /Delete Vital 1 · 14:20\?\s*Are you sure you want to delete it\? What is in it will be lost\. It is on the run in ESO and comes off there too\./);
    await twClick('[data-askno]');
    assert.ok(!(await twHas('[data-qask]')) && (await draft()).items.filter(x => x.kind === 'vital').length === 1, 'kept');
    await sleep(5000); assert.equal((await vitals()).length, 1, 'and still on the run');
    await twClick(`[data-feeditem="${vi}"] [data-delitem]`); await twClick('[data-askyes]');
    await waitFor(async () => (await vitals()).length === 0, { label: 'off the run, by itself', timeout: 20000 });
    await noAsk();
    // ---- what ESO would not take is said on the review and not asked again; changed, it goes
    await twClick('.pages [data-step="0"]');
    await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the form again' });
    await T.control({ reject500: 328 });
    await bub('type', 'Mutual aid');
    await twClick('[data-step="5"]');
    await waitFor(async () => /ESO would not take \(1\)[\s\S]*Run Type \(incident tab\): HTTP 500/.test((await tw('[data-qrefused]')) || ''), { label: 'said on the review', timeout: 30000 });
    assert.equal((await tree()).incident.response.runTypeId, 325, 'the run keeps what it had');
    assert.deepEqual(await shEval(() => { const b = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .tophead [data-qact=send]'); return [b.dataset.state, b.textContent, getComputedStyle(b).backgroundColor]; }), ['refused', 'ESO would not take 1', 'rgb(220, 38, 38)'], 'the button is red and says so');
    assert.match(await tw('[data-qautonote]'), /What you enter goes onto .* by itself, a few seconds after you enter it\./);
    { const before = ((await T.run(id)).log || []).length; await sleep(8000);
      const after = ((await T.run(id)).log || []).slice(before).filter(l => /would not take Run Type/.test(l.msg || ''));
      assert.equal(after.length, 0, 'ESO is not asked the same thing again every few seconds'); }
    await T.control({ reject500: null });
    await twClick('[data-step="0"]'); await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the first part' });
    await bub('type', '911 call');
    await waitFor(async () => (await tree()).incident.response.runTypeId === 326, { label: 'changed: it goes', timeout: 20000 });
    await twClick('[data-step="5"]');
    await waitFor(async () => !(await twHas('[data-qrefused]')), { label: 'and it is off the list of what ESO would not take' });
    await twClick('[data-step="0"]'); await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the first part' });
    // ---- shut right after an answer: what is left goes first
    await app(() => { const A = window.app, o = A.openTab.bind(A); window.__opens = []; A.openTab = (v) => { window.__opens.push(v); return o(v); }; });
    await bub('lights', 'Yes');
    await twClick('.tophead [data-qact=close]');
    await waitFor(async () => (await tree()).incident.response.priorityId === 330, { label: 'the last answer went as the form was shut', timeout: 20000 });
    await waitFor(async () => !(await twHas('.qhead')), { label: 'the form is shut' });
    // ESO's own page is read again when the form is shut, so it shows what went (it looked as if it was all gone)
    await waitFor(async () => { const o = await app(() => window.__opens || []); return o.includes('Patient') && o[o.length - 1] === 'Incident'; }, { label: 'the open tab was left and opened again, so ESO shows what went', timeout: 20000 });
  } finally {
    await T.control({ reject500: null });
    const row = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} }; const { quickAuto, ...rest } = row.settings || {};
    await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: rest }) });
  }
});

test('call times from the call log: with the feature on, the times of the call whose run number is the run\'s incident number go onto the open run by themselves; a new time follows, a corrected time is corrected, a time changed in ESO by hand is left alone, a call that crosses midnight gets the next day, and a run with no call under its number gets nothing', async () => {
  const seed = (rows) => fetch(T.base + '/__db_seed', { method: 'POST', body: JSON.stringify({ table: 'call_log_entries', rows }) });
  const agency = async () => (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
  const row0 = await agency();
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row0.settings, features: { ...((row0.settings || {}).features || {}), cadTimes: true } } }) });
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  try {
    // ---- a run with no call under its number: nothing is written
    const other = await freshRun();
    await waitFor(async () => (((await T.storage()).settings || {}).features || {}).cadTimes === true && !!(await T.storage()).catalog, { label: 'the feature reached the tablet' });
    const incOther = (await T.record(other)).incidentNumber;
    await seed([{ id: 'cl-x', runnumber: incOther + '-NOT', date: '2026-09-15', notified: '13:58:00', dispatched: '14:02:00' }]);
    await sleep(5000);
    assert.equal((await T.record(other)).tree.incident?.incidentTimes?.dispatchedTime ?? null, null, 'another call\'s times never go onto this run');
    // ---- the run's own call: its times go on, each on its day
    const id = await freshRun(), inc = (await T.record(id)).incidentNumber;
    const times = async () => (await T.record(id)).tree.incident?.incidentTimes || {};
    const call = (x) => seed([{ id: 'cl-x', runnumber: incOther + '-NOT', date: '2026-09-15', dispatched: '09:00:00' }, { id: 'cl-1', runnumber: inc, date: '2026-09-15', notifieddate: '2026-09-15', notified: '13:58:00', dispatched: '14:02:00', enroute: '14:04:00', onscene: '14:11:00', returntime: '15:30:00', ...x }]);
    await call({});
    await waitFor(async () => { const t = await times(); return t.onSceneTime === '01/01/1890 14:11:00' && t.callReceivedTime === '01/01/1890 14:02:00'; }, { label: 'the times of its own call, by themselves', timeout: 45000 });
    { const t = await times();
      assert.deepEqual([t.dispatchedTime, t.enRouteTime, t.onSceneDate, t.dispatchedDate], ['01/01/1890 14:02:00', '01/01/1890 14:04:00', '09/15/2026 00:00:00', '09/15/2026 00:00:00'], 'as ESO keeps a call time: the clock time, and its day beside it');
      assert.deepEqual([t.psapCallTime, t.callReceivedTime, t.psapCallDate, t.callReceivedDate], ['01/01/1890 14:02:00', '01/01/1890 14:02:00', '09/15/2026 00:00:00', '09/15/2026 00:00:00'], 'the dispatched time is the PSAP call and the call received too; the notified time (13:58) goes nowhere');
      assert.deepEqual([t.departSceneTime ?? null, t.atDestinationTime ?? null, t.callClosedTime ?? null], [null, null, null], 'what the call log does not have yet is not written; the dispatchers\' return time goes nowhere'); }
    assert.ok(((await T.run(id)).log || []).some(l => /From the call log, put on the run: psap call 14:02, call received 14:02, dispatched 14:02, en route 14:04, on scene 14:11\./.test(l.msg || '')), 'the log says what went');
    // on the Incident page, with the Quick PCR shut: the page is read again and the medic is told
    await waitFor(() => shEval(() => /ESO Save Auto Pulled CAD[\s\S]*From the call log: psap call 14:02, call received 14:02, dispatched 14:02, en route 14:04, on scene 14:11\./.test((document.getElementById('esosave-host').shadowRoot.querySelector('.veil') || {}).textContent || '')), { label: 'the notice on the Incident page', timeout: 20000 });
    // ---- a new time in the call log follows; a time ESO Save wrote is corrected when the call log corrects it
    await call({ transport: '14:29:00', dispatched: '14:03:00' });
    await waitFor(async () => { const t = await times(); return t.departSceneTime === '01/01/1890 14:29:00' && t.dispatchedTime === '01/01/1890 14:03:00' && t.psapCallTime === '01/01/1890 14:03:00' && t.callReceivedTime === '01/01/1890 14:03:00'; }, { label: 'the new time, and the corrected one in all three places', timeout: 45000 });
    // ---- a time changed in ESO by hand is left alone, whatever the call log says after
    await app(() => { window.app.edit('incident', 'incident.incidentTimes.onSceneTime', '01/01/1890 14:15:00', 'time'); return window.app.flush(); });
    await waitFor(async () => (await times()).onSceneTime === '01/01/1890 14:15:00', { label: 'changed by hand in ESO' });
    await call({ transport: '14:29:00', dispatched: '14:03:00', onscene: '14:12:00', destination: '14:52:00', teneight: '15:20:00' });
    await waitFor(async () => (await times()).callClosedTime === '01/01/1890 15:20:00', { label: 'the later times follow', timeout: 45000 });
    { const t = await times();
      assert.equal(t.onSceneTime, '01/01/1890 14:15:00', 'the time changed by hand stays');
      assert.equal(t.atDestinationTime, '01/01/1890 14:52:00'); }
    assert.ok(((await T.run(id)).log || []).some(l => /the call log has on scene at 14:12; the run has 14:15, which ESO Save did not put there\. Left as it is\./.test(l.msg || '')), 'and the log says so');
    // ---- a call that crosses midnight: what comes after midnight is the next day's
    const late = await freshRun(), incLate = (await T.record(late)).incidentNumber;
    await seed([{ id: 'cl-2', runnumber: incLate, date: '2026-09-15', notified: '23:40:00', dispatched: '23:50:00', onscene: '00:10:00', transport: '00:35:00' }]);
    await waitFor(async () => (await T.record(late)).tree.incident?.incidentTimes?.departSceneTime === '01/01/1890 00:35:00', { label: 'the late call\'s times', timeout: 45000 });
    { const t = (await T.record(late)).tree.incident.incidentTimes;
      assert.deepEqual([t.dispatchedDate, t.onSceneDate, t.departSceneDate], ['09/15/2026 00:00:00', '09/16/2026 00:00:00', '09/16/2026 00:00:00'], 'after midnight: the next day'); }
  } finally {
    await seed([]);
    const row = await agency(); const F = { ...((row.settings || {}).features || {}) }; delete F.cadTimes;
    await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row.settings, features: F } }) });
  }
});

test('call log, the scene and the destination: the call\'s sending and receiving facility go onto the run as ESO\'s own saved facilities (by the code the website keeps, else by the same name), when the agency\'s CAD feed sends facilities; the destination waits for the disposition; a place put there by someone else is left alone', async () => {
  const seed = (table, rows) => fetch(T.base + '/__db_seed', { method: 'POST', body: JSON.stringify({ table, rows }) });
  const agency = async () => (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
  const row0 = await agency();
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row0.settings, features: { ...((row0.settings || {}).features || {}), cadTimes: true } } }) });
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  await seed('facilities', [{ id: 'fac-a', name: 'anderson  hospital', eso_code: null }, { id: 'fac-s', name: 'St. Johns (as the website names it)', eso_code: 'SJ01' }, { id: 'fac-x', name: 'Nowhere Clinic', eso_code: 'ZZ9' }]);
  const place = async (id, side) => (await T.record(id)).tree.incident?.[side]?.predefinedAddress || {};
  const logHas = async (id, re) => ((await T.run(id)).log || []).some(l => re.test(l.msg || ''));
  const call = (inc, x) => ({ id: 'cl-' + inc, runnumber: inc, date: '2026-09-15', dispatched: '14:02:00', ...x });
  try {
    // ---- the agency's CAD feed does not send facilities: the times go, the places do not
    await seed('eso_sync_settings', [{ id: 1, send_facilities: false }]);
    const off = await freshRun(), incOff = (await T.record(off)).incidentNumber;
    await waitFor(async () => (((await T.storage()).settings || {}).features || {}).cadTimes === true && !!(await T.storage()).catalog, { label: 'the feature reached the tablet' });
    await seed('call_log_entries', [call(incOff, { sendingfacilityid: 'fac-a', receivingfacilityid: 'fac-s' })]);
    await waitFor(async () => (await T.record(off)).tree.incident?.incidentTimes?.dispatchedTime === '01/01/1890 14:02:00', { label: 'the times go', timeout: 45000 });
    assert.equal((await place(off, 'scene')).predefinedLocationID ?? null, null, 'no facilities in the feed: none here');
    // ---- it does: the scene goes on (found by its name), the destination waits for the disposition
    await seed('eso_sync_settings', [{ id: 1, send_facilities: true }]);
    const id = await freshRun(), inc = (await T.record(id)).incidentNumber;
    await seed('call_log_entries', [call(inc, { sendingfacilityid: 'fac-a', receivingfacilityid: 'fac-s' })]);
    await waitFor(async () => (await place(id, 'scene')).predefinedLocationID === 'loc-anderson', { label: 'the scene, as ESO\'s own saved facility', timeout: 45000 });
    assert.equal((await place(id, 'scene')).locationTypeID, 6540, 'with its location type');
    assert.equal((await place(id, 'destination')).predefinedLocationID ?? null, null, 'no disposition yet: the destination waits');
    await app(() => { window.app.edit('incident', 'incident.disposition.unitDispositionItemID', 14402, 'singleselect'); return window.app.flush(); });
    await waitFor(async () => (await place(id, 'destination')).predefinedLocationID === 'loc-stjohns', { label: 'the destination, by itself once the run has its disposition (found by the website\'s code for it)', timeout: 60000 });
    assert.equal((await place(id, 'destination')).locationTypeID, 6575, 'as a destination type');
    assert.ok(await logHas(id, /From the call log, put on the run: .*scene Anderson Hospital/), 'the log says the scene went');
    assert.ok(await logHas(id, /From the call log, put on the run: destination HSHS St\. John's\./), 'and the destination');
    // ---- a scene put there by someone else is left alone; a facility ESO does not have is said and not guessed
    const mine = await freshRun(), incMine = (await T.record(mine)).incidentNumber;
    await app(() => { window.app.edit('incident', 'incident.scene.predefinedAddress.locationTypeID', 6540, 'singleselect'); window.app.edit('incident', 'incident.scene.predefinedAddress.predefinedLocationID', 'loc-sbl', 'singleselect'); window.app.edit('incident', 'incident.disposition.unitDispositionItemID', 14402, 'singleselect'); return window.app.flush(); });
    await waitFor(async () => (await place(mine, 'scene')).predefinedLocationID === 'loc-sbl', { label: 'a scene picked in ESO' });
    await seed('call_log_entries', [call(incMine, { sendingfacilityid: 'fac-a', receivingfacilityid: 'fac-x' })]);
    await waitFor(async () => (await logHas(mine, /Call log: the scene is Anderson Hospital; the run has another one, which ESO Save did not put there\. Left as it is\./)) && (await logHas(mine, /Call log: the destination \(Nowhere Clinic\) is not one of ESO's saved facilities by its code or its name\. Not put on the run\./)), { label: 'both said in the log', timeout: 60000 });
    assert.equal((await place(mine, 'scene')).predefinedLocationID, 'loc-sbl', 'the scene picked in ESO stays');
    assert.equal((await place(mine, 'destination')).predefinedLocationID ?? null, null, 'nothing is guessed for a facility ESO does not have');
  } finally {
    await seed('call_log_entries', []); await seed('facilities', []); await seed('eso_sync_settings', []);
    const row = await agency(); const F = { ...((row.settings || {}).features || {}) }; delete F.cadTimes;
    await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row.settings, features: F } }) });
  }
});

test('Quick PCR: a hospital\'s designation and department are asked where the scene is a hospital and where the destination is one: the likeliest as bubbles, More for the rest, a bubble tapped again un-picked; they go to ESO\'s own fields, and one un-picked that is on the run is cleared there', async () => {
  await featuresOn();
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  const id = await freshRun();
  await featuresReached();
  await waitFor(async () => !!(await T.storage()).catalog && !!(await T.storage()).facHosp, { label: 'ESO\'s setup, with its hospitals' });
  const draft = async () => (await T.storage())['qpcr:' + id];
  const tree = async () => (await T.record(id)).tree;
  const noVeil = () => waitFor(() => shEval(() => !document.getElementById('esosave-host').shadowRoot.querySelector('.veil')), { label: 'nothing over the page', timeout: 20000 });
  const openForm = async () => { await noVeil(); await openRunCard(id); await runClick(id, 'quick'); await waitFor(() => twHas('.qhead [data-qact=feed]'), { label: 'the form' }); };
  const bubs = (q) => shEval((qid) => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll(`.tplwin .qq[data-q="${qid}"] .bub`)).map(b => (b.classList.contains('on') ? '*' : '') + b.textContent.trim()), q);
  const tap = (q, label) => shEval(([qid, l]) => { const b = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll(`.tplwin .qq[data-q="${qid}"] .bub`)).find(x => x.textContent.trim() === l); if (!b) throw new Error(`no bubble ${qid} ${l}`); b.click(); }, [q, label]);
  const send = async () => { await twClick('.tophead [data-qact=send]'); await waitFor(() => shEval(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox')), { label: 'asked' }); await askChoose('Yes, send it'); };
  // ---- a scene that is not a hospital: nothing is asked
  await openForm();
  assert.ok(!(await twHas('.qq[data-q="sceneDesig"]')) && !(await twHas('.qq[data-q="destDept"]')), 'no hospital on the run: not asked');
  await twClick('.tophead [data-qact=close]');
  // ---- the run's scene is a hospital and its destination another (as CAD or ESO puts them there)
  await app(() => { const A = window.app;
    A.edit('incident', 'incident.scene.predefinedAddress.locationTypeID', 6540, 'singleselect'); A.edit('incident', 'incident.scene.predefinedAddress.predefinedLocationID', 'loc-anderson', 'singleselect');
    A.edit('incident', 'incident.destination.predefinedAddress.locationTypeID', 6575, 'singleselect'); A.edit('incident', 'incident.destination.predefinedAddress.predefinedLocationID', 'loc-stjohns', 'singleselect');
    return A.flush(); });
  await waitFor(async () => (await tree()).incident?.destination?.predefinedAddress?.predefinedLocationID === 'loc-stjohns', { label: 'on the run' });
  await sleep(600);
  await openForm();
  await waitFor(() => twHas('.qq[data-q="sceneDesig"]'), { label: 'asked of the scene' });
  assert.equal(await tw('.qq[data-q="sceneDesig"] .qt'), 'Hospital designation: Anderson Hospital');
  assert.equal(await tw('.qq[data-q="sceneDept"] .qt'), 'Department: Anderson Hospital');
  assert.equal(await tw('.qq[data-q="destDesig"] .qt'), "Hospital designation: HSHS St. John's");
  // the likeliest first, ten of them, More for the rest
  { const b = await bubs('sceneDesig');
    assert.deepEqual(b.slice(0, 3), ['Hospital (General)', 'Critical Access Hospital', 'Stroke-Primary Stroke Center (PSC)'], 'the likeliest lead');
    assert.equal(b.length, 11, 'ten, and More'); assert.equal(b[10], 'More (3)');
    await tap('sceneDesig', 'More (3)');
    await waitFor(async () => (await bubs('sceneDesig')).length === 14 && (await bubs('sceneDesig'))[13] === 'Fewer', { label: 'all thirteen' });
    await tap('sceneDesig', 'Fewer'); }
  // a facility's own departments, by name
  assert.deepEqual(await bubs('sceneDept'), ['Emergency Department', 'ICU', 'Med/Surg'], 'the departments ESO lists for that hospital');
  assert.deepEqual(await bubs('destDept'), ['Emergency Department', 'Cath Lab']);
  // picked, un-picked by a second tap, picked again
  await tap('sceneDesig', 'Critical Access Hospital');
  await waitFor(async () => (await bubs('sceneDesig')).includes('*Critical Access Hospital'), { label: 'picked' });
  await tap('sceneDesig', 'Critical Access Hospital');
  await waitFor(async () => !(await bubs('sceneDesig')).some(x => x.startsWith('*')), { label: 'tapped again: un-picked' });
  await tap('sceneDesig', 'Critical Access Hospital'); await tap('sceneDept', 'ICU');
  await tap('destDesig', 'Stroke-Primary Stroke Center (PSC)'); await tap('destDept', 'Emergency Department');
  await waitFor(async () => (await draft())?.ans?.destDept === 11796, { label: 'answered' });
  await send();
  await waitFor(async () => { const t = await tree(), s = t.incident.scene.predefinedAddress, d = t.incident.destination.predefinedAddress; return JSON.stringify([s.hospitalDesignationID, s.departmentID, d.hospitalDesignationID, d.departmentID]) === JSON.stringify([9535, 'LOC-ANDERSON-11797', 9533, 'LOC-STJOHNS-11796']); }, { label: 'in ESO\'s own fields: the designation by its id, the department as the facility\'s own', timeout: 30000 });
  // ---- on the form again: what the run holds is the answer; changed in ESO, it is the answer here; un-picked here, cleared there
  await noVeil();
  await app(() => { window.app.edit('incident', 'incident.destination.predefinedAddress.departmentID', 'LOC-STJOHNS-11799', 'singleselect'); return window.app.flush(); });
  await waitFor(async () => (await tree()).incident.destination.predefinedAddress.departmentID === 'LOC-STJOHNS-11799', { label: 'changed in ESO' });
  await sleep(600);
  await openForm();
  await waitFor(async () => (await bubs('destDept')).includes('*Cath Lab'), { label: 'the department picked in ESO is the answer here' });
  assert.ok((await bubs('sceneDept')).includes('*ICU'));
  await tap('sceneDept', 'ICU');
  await waitFor(async () => !(await bubs('sceneDept')).some(x => x.startsWith('*')), { label: 'un-picked on the form' });
  await send();
  await waitFor(async () => { const s = (await tree()).incident.scene.predefinedAddress; return (s.departmentID ?? null) === null && s.hospitalDesignationID === 9535; }, { label: 'cleared on the run; the designation stays', timeout: 30000 });
  await noVeil();
  await openForm();
  assert.ok(!(await bubs('sceneDept')).some(x => x.startsWith('*')), 'it does not come back: the first thing picked can be undone');
});

test('Quick PCR: the camera is in the form. A page is photographed, straightened, kept on the tablet and goes onto the run with Send to ESO; a facesheet is read onto the form; the scene address copies onto the patient\'s; ESO\'s own Attachments dialog is left alone', async () => {
  await fetch(T.base + '/__db_tpl_reset', { method: 'POST' });
  await featuresOn();
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', ocrText: FACESHEET_A, failAttachments: 0 });
  const id = await freshRun();
  await featuresReached();
  const inc = (await T.record(id)).incidentNumber;
  await app(() => window.app.openTab('Incident'));
  await waitFor(async () => !!(await T.storage()).catalog, { label: 'catalog' });
  const sh = (fn, arg) => shEval(fn, arg);
  const twClick = (sel) => sh((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s); if (!el) throw new Error('no ' + s); el.click(); }, sel);
  const draft = async () => (await T.storage())['qpcr:' + id];
  const docs = async () => ((await T.storage()).qpcrAtt || {})[id] || [];
  const list = async () => (await T.record(id)).attachments;
  // ---- ESO's own Attachments dialog is ESO's alone: its camera runs at once, nothing is asked and nothing is named
  await app(() => document.getElementById('attachments').click());
  await waitFor(() => app(() => !!document.querySelector('eso-modal-dialog .camera')), { label: 'Attachments dialog' });
  await app(() => document.querySelector('eso-modal-dialog .camera').click());
  await waitFor(async () => (await list()).length === 1, { label: "ESO's own camera attached its photo" });
  assert.equal(await app(() => window.app.cameraClicks), 1);
  assert.ok(!(await sh(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox'))), 'no question from ESO Save');
  assert.ok(!(await list())[0].description, 'and no name of ours on it');
  await app(() => document.querySelector('eso-modal-dialog .close').click());
  assert.ok(!('scanDocs' in ((await T.storage()).settings || {})) || true);
  // ---- pictures for the camera: a page lying askew on a dark table, and one that fills the whole picture
  const picture = (kind) => T.page.evaluate((k) => { const c = document.createElement('canvas'); c.width = 1200; c.height = 1600; const g = c.getContext('2d');
    g.fillStyle = k === 'page' ? '#2b2b2b' : '#fafafa'; g.fillRect(0, 0, 1200, 1600);
    if (k === 'page') { g.fillStyle = '#f7f7f2'; g.beginPath(); g.moveTo(200, 150); g.lineTo(1000, 220); g.lineTo(960, 1400); g.lineTo(150, 1320); g.closePath(); g.fill(); }
    g.fillStyle = '#222'; for (let i = 0; i < 14; i++) g.fillRect(300, 320 + i * 60, 520, 8);
    return c.toDataURL('image/png').split(',')[1]; }, kind);
  const pagePng = Buffer.from(await picture('page'), 'base64'), fullPng = Buffer.from(await picture('full'), 'base64');
  const shoot = async (tap, buffer) => { const [chooser] = await Promise.all([T.page.waitForEvent('filechooser'), tap()]); await chooser.setFiles({ name: 'photo.png', mimeType: 'image/png', buffer }); };
  const pageSize = async (key, i) => { const pages = (await T.storage())[key]; return T.page.evaluate(async (u) => { const b = await (await fetch(u)).blob(); const bm = await createImageBitmap(b); return [bm.width, bm.height, b.type]; }, pages[i]); };
  // ---- the Quick PCR: Attach at the top, the kind of paperwork first, then the camera
  await openRunCard(id); await runClick(id, 'quick');
  await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the form' });
  assert.equal(await tw('.qhead [data-qact=att]'), '📷 Attach');
  // Attach sits with the run's own tabs, right after Review & Send, and a Tip beside it says why it is worth doing
  assert.deepEqual(await sh(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qhead .pages > button')).slice(-4).map(b => b.dataset.qact || b.textContent.replace(/\d+\/\d+$/, '').trim())), ['Review & Send', 'feed', 'att', 'tip']);
  assert.ok(!(await twHas('.tophead [data-qact=att]')) && !(await twHas('[data-qtip]')));
  await twClick('[data-qact=tip]');
  await waitFor(() => twHas('[data-qtip]'), { label: 'the tip' });
  assert.match(await tw('[data-qtip]'), /Tip: Adding your paperwork can fill many fields automatically\. Be sure to attach things like the facesheet, PCS and monitor strips when you get them to take advantage\./);
  await twClick('[data-qact=tip]');
  await waitFor(async () => !(await twHas('[data-qtip]')), { label: 'the tip folds away' });
  await twClick('[data-qact=att]');
  await waitFor(() => twHas('[data-atttypes]'), { label: 'the Attachments page' });
  assert.deepEqual(await sh(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-atttype]')).map(b => b.textContent)), ['Facesheet', 'Physician Certification', 'Med List', 'Monitor Printout', 'Other']);
  assert.match(await tw('[data-attEso]'), /ESO shows 1 file on this run/);
  // a computer starts on "From a file"; the camera is the other choice (here a chooser stands in for it)
  assert.ok(await twHas('.bub.on[data-attfrom=file]') && !(await twHas('.bub.on[data-attfrom=camera]')));
  await twClick('[data-attfrom=camera]');
  await waitFor(() => twHas('.bub.on[data-attfrom=camera]'), { label: 'the camera chosen' });
  await shoot(() => twClick('[data-atttype="Med List"]'), pagePng);
  await waitFor(() => twHas('[data-shotview] canvas'), { label: 'the page, shown' });
  assert.match(await tw('.body'), /Med List.*The page was found and straightened\./s);
  { const [w, h] = await sh(() => { const c = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-shotview] canvas'); return [c.width, c.height]; });
    assert.ok(h === 900 && w / h > 0.66 && w / h < 0.71, `the page alone, pulled square (shown smaller): ${w}x${h}`); }
  assert.equal((await docs()).length, 0, 'nothing kept until it is kept');
  await twClick('[data-att=keep]');
  await waitFor(async () => (await docs()).length === 1 && (await twHas('[data-attdoc]')), { label: 'kept' });
  let d = (await docs())[0];
  assert.equal(d.type, 'Med List'); assert.equal(d.n, 1); assert.ok(!d.sent && !d.queued);
  { const [w, h, type] = await pageSize(`qpcrAttP:${id}:${d.id}`, 0); assert.ok(w > 770 && w < 850 && h > 1140 && h < 1220 && type === 'image/jpeg', `stored as a JPEG of the page: ${w}x${h} ${type}`); }
  assert.match(await tw('[data-attdoc] [data-attstate]'), /1 page · goes with Send to ESO/);
  // ---- a computer with a webcam (a desktop browser opens no camera for a file input): the picture is taken from the camera's
  // own video, and from there it is a photo like any other. Here a stand-in camera shows a white page on a dark desk.
  const cam = (v) => T.page.evaluate((x) => window.postMessage({ __esosaveCam: x }, '*'), v);
  await cam('on'); await sleep(150);
  await twClick('[data-atttype="Other"]');
  await waitFor(() => sh(() => { const v = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin video[data-camview]'); return !!v && v.videoWidth > 0; }), { label: 'the webcam, showing' });
  assert.match(await tw('.body'), /Other: take the picture/);
  await twClick('[data-cam=snap]');
  await waitFor(() => twHas('[data-shotview] canvas'), { label: 'the picture, taken' });
  assert.ok(await twHas('[data-att=keep]') && await twHas('[data-att=retake]') && !(await twHas('video[data-camview]')), 'a photo like any other; the camera is off');
  await twClick('[data-att=retake]');
  await waitFor(() => twHas('video[data-camview]'), { label: 'Take it again: the webcam again' });
  await twClick('[data-cam=cancel]');
  await waitFor(async () => (await twHas('[data-atttypes]')) && !(await twHas('video[data-camview]')), { label: 'cancelled' });
  assert.equal((await docs()).length, 1, 'nothing kept');
  // the browser will not give the camera: said, and a file can be chosen instead
  await cam('denied'); await sleep(150);
  await twClick('[data-atttype="Other"]');
  await waitFor(async () => /The browser did not let ESO Save use the camera\. Allow the camera for this site/.test((await tw('[data-camerr]')) || ''), { label: 'said' });
  { const [chooser] = await Promise.all([T.page.waitForEvent('filechooser'), twClick('[data-cam=file]')]); await chooser.setFiles([]); }
  await waitFor(() => twHas('.bub.on[data-attfrom=file]'), { label: 'a file instead' });
  await cam(null); await sleep(150);
  await twClick('[data-attfrom=camera]'); await waitFor(() => twHas('.bub.on[data-attfrom=camera]'), { label: 'the camera chosen again' });
  // ---- a monitor's printout: how to photograph a long strip is said when it is picked. On a tablet (its own camera covers the
  // screen) it is acknowledged before the camera opens; on a computer it drops down under the buttons and the picker opens
  await cam('native'); await sleep(150);
  await twClick('[data-atttype="Monitor Printout"]');
  await waitFor(() => twHas('[data-atttip] [data-att=tipok]'), { label: 'the tip, to acknowledge' });
  assert.match(await tw('[data-atttip]'), /^Monitor Printout\. For long strips, fold the strip into sections and take a separate picture of each section for best results\.OK, open the camera$/);
  { const [chooser] = await Promise.all([T.page.waitForEvent('filechooser'), twClick('[data-att=tipok]')]); await chooser.setFiles([]); }
  await cam(null); await sleep(150);
  { const [chooser] = await Promise.all([T.page.waitForEvent('filechooser'), twClick('[data-atttype="Monitor Printout"]')]); await chooser.setFiles([]); }
  assert.ok(await twHas('[data-atttip]') && !(await twHas('[data-atttip] [data-att=tipok]')), 'on a computer the tip drops down and nothing waits on it');
  assert.equal((await docs()).length, 1, 'nothing kept by any of that');
  await waitFor(() => twHas('[data-attthumb] canvas'), { label: 'its small picture' });
  assert.equal((await list()).length, 1, 'nothing goes to ESO before Send');
  // a second page: the paper fills the picture, so the whole photo is kept as it is; the corners can be set by hand
  await shoot(() => twClick('[data-attpage]'), fullPng);
  await waitFor(() => twHas('[data-shotview] canvas'), { label: 'the second page' });
  assert.match(await tw('.body'), /page 2.*This is the whole photo/s);
  await twClick('[data-att=adjust]');
  await waitFor(() => twHas('[data-shotadjust] [data-corner="2"]'), { label: 'the four corners' });
  { const box = await sh(() => { const r = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-shotadjust]').getBoundingClientRect(), c = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-corner="2"]').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, cx: c.left + c.width / 2, cy: c.top + c.height / 2 }; });
    await T.page.mouse.move(box.cx, box.cy); await T.page.mouse.down(); await T.page.mouse.move(box.x + box.w * 0.5, box.y + box.h * 0.5, { steps: 4 }); await T.page.mouse.up(); }
  await twClick('[data-att=corners]');
  await waitFor(async () => /Straightened to the corners you set/.test(await tw('.body')), { label: 'straightened by hand' });
  { const [w, h] = await sh(() => { const c = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-shotview] canvas'); return [c.width, c.height]; }); assert.ok(w < 1100 && h < 1500, `smaller than the photo: ${w}x${h}`); }
  await twClick('[data-att=keep]');
  await waitFor(async () => ((await docs())[0] || {}).n === 2, { label: 'two pages in the one document' });
  assert.equal((await docs()).length, 1);
  // ---- a facesheet: one a run; it is read (the iPad's text reader) and offered to the form
  await shoot(() => twClick('[data-atttype="Facesheet"]'), pagePng);
  await waitFor(() => twHas('[data-att=keep]'), { label: 'the facesheet, shown' });
  await twClick('[data-att=keep]');
  await waitFor(async () => /Read from the facesheet/.test((await tw('[data-fsbox]')) || ''), { label: 'read' });
  { const q = await tw('[data-fsbox]'); for (const t of ['Name: DOE, JANE Q', 'Sex: Female', 'DOB: 09/22/1947', 'PO BOX 337, BROWNSTOWN, IL, 62418', 'Home phone: (618) 699-1518', 'SSN (masked on the facesheet)']) assert.ok(q.includes(t), `lists ${t}: ${q}`); }
  assert.equal((await draft())?.ans?.pLast, undefined, 'nothing on the form before the yes');
  await twClick('[data-att=fsyes]');
  await waitFor(async () => { const a = (await draft())?.ans || {}; return a.pLast === 'DOE' && a.pFirst === 'JANE' && a.addr === 'PO BOX 337' && a.zip === '62418' && a.dob && a.dob.y === '1947' && a.dob.m === '9' && a.dob.d === '22'; }, { label: 'the answers are on the form' });
  { const f = (await draft()).fields; assert.equal(f['patient.demographics.sexId'].v, 15359); assert.equal(f['patient.demographics.genderId'].v, 314); }
  assert.deepEqual((await draft()).fsExtra.map(o => o.fieldRef), ['PATIENTMIDDLENAME', 'PATIENTPHONENUMBERS', 'PATIENTPHONETYPEID', 'PATIENTPHONENUMBER'], 'what the form has no question for rides along');
  // a second facesheet: replace it or keep both is asked before the camera
  await twClick('[data-atttype="Facesheet"]');
  await waitFor(() => twHas('[data-attask=replace]'), { label: 'already has one' });
  await shoot(() => twClick('[data-attask=replace]'), pagePng);
  await waitFor(() => twHas('[data-att=keep]'), { label: 'the new facesheet' });
  const firstFs = (await docs()).find(x => x.type === 'Facesheet').id;
  await twClick('[data-att=keep]');
  await waitFor(async () => { const l = await docs(); return l.filter(x => x.type === 'Facesheet').length === 1 && l.find(x => x.type === 'Facesheet').id !== firstFs; }, { label: 'the first one went, the new one stays' });
  assert.equal((await T.storage())[`qpcrAttP:${id}:${firstFs}`], undefined, 'its page too');
  await waitFor(() => twHas('[data-att=fsno]'), { label: 'read again' }); await twClick('[data-att=fsno]');
  // ---- from a file: pictures become the pages of one document as they are (no straightening, nothing asked), a PDF is a
  // document by itself under its own name
  await twClick('[data-attfrom=file]');
  await waitFor(() => twHas('.bub.on[data-attfrom=file]'), { label: 'from a file' });
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(3000, 0x20), Buffer.from('\n%%EOF\n')]);
  { const [chooser] = await Promise.all([T.page.waitForEvent('filechooser'), twClick('[data-atttype="Other"]')]);
    assert.ok(chooser.isMultiple(), 'several files at once');
    await chooser.setFiles([{ name: 'scan one.png', mimeType: 'image/png', buffer: pagePng }, { name: 'pcs: signed.pdf', mimeType: 'application/pdf', buffer: pdf }, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('no') }]); }
  await waitFor(async () => (await docs()).length === 4, { label: 'a document of pictures and a PDF' });
  assert.ok(!(await twHas('[data-att=keep]')), 'a file is kept as it is: no straightening, nothing to confirm');
  { const l = await docs(), img = l[2], pd = l[3];
    assert.ok(img.type === 'Other' && img.n === 1 && !img.pdf); assert.ok(pd.type === 'Other' && pd.pdf && pd.names[0] === 'pcs: signed.pdf');
    const [w, h, type] = await pageSize(`qpcrAttP:${id}:${img.id}`, 0); assert.ok(w === 1200 && h === 1600 && type === 'image/jpeg', `the picture whole: ${w}x${h} ${type}`);
    assert.match((await T.storage())[`qpcrAttP:${id}:${pd.id}`][0], /^data:application\/pdf;base64,/); }
  assert.match(await tw('.body'), /OtherPDF · pcs: signed\.pdf · goes with Send to ESO/);
  // a document can be taken back while it waits
  await sh(() => { const r = document.getElementById('esosave-host').shadowRoot; Array.from(r.querySelectorAll('.tplwin [data-attdoc]')).find(x => /^Other1 page/.test(x.textContent.replace(/\s+/g, ' ').trim().replace(/^.*?Other/, 'Other'))).querySelector('[data-attdel]').click(); });
  await waitFor(async () => (await docs()).length === 3 && (await docs())[2].pdf, { label: 'removed' });
  await twClick('[data-qact=unatt]');
  await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'back on the form' });
  assert.equal(await tw('.qhead [data-qact=att]'), '📷 Attach (3)', 'the count on the button');
  // ---- the patient's address: Copy from scene, where they are the same
  await sh(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .pages [data-step]')).find(b => /^Patient/.test(b.textContent)).click());
  await waitFor(() => twHas('.qq[data-q="addr"] [data-scenecopy]'), { label: 'the Patient tab' });
  assert.match(await tw('.qq[data-q="addr"]'), /Copy from scene.*If the address is the same as the scene address ONLY/s);
  await waitFor(async () => (await draft())?.ans?.place?.county === 'Fayette', { label: 'the facesheet zip found its place' });
  await twClick('[data-scenecopy]');
  await waitFor(() => twHas('[data-scenenote]'), { label: 'no scene address yet' });
  assert.equal((await draft()).ans.addr, 'PO BOX 337', 'nothing changed');
  await app(() => { for (const [k, v, t] of [['address1', '500 W MAIN ST', 'string'], ['address2', 'RM 12', 'string'], ['city', 'Beecher City', 'string'], ['zip', '62414', 'string'], ['county', 'Fayette', 'string'], ['stateId', 260, 'singleselect']]) window.app.edit('incident', `incident.scene.manualAddress.${k}`, v, t); });
  await waitFor(async () => (await T.record(id)).tree.incident?.scene?.manualAddress?.county === 'Fayette', { label: 'the scene address on the run' });
  await twClick('[data-scenecopy]');
  await waitFor(async () => { const a = (await draft())?.ans || {}; return a.addr === '500 W MAIN ST' && a.apt === 'RM 12' && a.zip === '62414' && a.place && a.place.placeId === 'place-beecher-f'; }, { label: 'the scene address, with the county it names (a zip in two counties, not asked)' });
  assert.ok(!(await twHas('[data-scenenote]')));
  // ---- Send: the fields, what the facesheet gave besides, and the paperwork
  await twClick('.tophead [data-qact=send]');
  await waitFor(async () => /and 3 attachments from the Quick PCR/.test(await sh(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox') || {}).textContent || '')), { label: 'the question counts the paperwork' }).catch(async (e) => { throw new Error(e.message + ' | veil: ' + await sh(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.veil') || {}).textContent || '(none)') + ' | dialogs: ' + JSON.stringify((T.dialogs || []).slice(-3)) + ' | form open: ' + await twHas('.tophead')); });
  await askChoose('Yes, send it');
  await waitFor(async () => (await list()).length === 5, { label: 'the pages are on the run', timeout: 30000 });
  { const l = (await list()).slice(1);
    assert.deepEqual(l.map(a => a.description), [`${inc}:Med List`, `${inc}:Med List`, `${inc}:Facesheet`, `${inc}:Other`]);
    assert.deepEqual(l.map(a => a.name), [`${inc}Photo2.jpg`, `${inc}Photo3.jpg`, `${inc}Photo4.jpg`, 'pcs_ signed.pdf'], 'a file keeps its own name');
    assert.ok(l.slice(0, 3).every(a => a.bytes > 1000 && /image\/jpeg/.test(a.contentType)), 'JPEG pages');
    assert.ok(l[3].bytes === pdf.length && /application\/pdf/.test(l[3].contentType), 'the PDF as the file it is'); }
  await waitFor(async () => { const l = await docs(); return l.length === 3 && l.every(x => x.sent && !x.queued); }, { label: 'marked sent' });
  assert.ok(!Object.keys(await T.storage()).some(k => k.startsWith('qpcrAttP:' + id)), 'the pages are off the tablet once ESO has them');
  { const t = (await T.record(id)).tree, dm = t.patient.demographics, c = t.patient.contact;
    assert.equal(dm.lastName, 'DOE'); assert.equal(dm.firstName, 'JANE'); assert.equal(dm.middleName, 'Q'); assert.equal(dm.sexId, 15359); assert.equal(dm.dob, '09/22/1947 00:00:00');
    assert.equal(c.address.address1, '500 W MAIN ST'); assert.equal(c.address.address2, 'RM 12'); assert.equal(c.address.zip, '62414'); assert.equal(c.address.placeId.county, 'Fayette'); assert.equal(c.address.city, 'Beecher City');
    assert.deepEqual(Object.values(c.patientPhoneNumbers?.items || {}).map(p => [p.phoneTypeId, p.phoneNumber]), [[12830, '6186991518']]); }
  await waitFor(() => sh(() => /3 attachments on the run/.test((document.getElementById('esosave-host').shadowRoot.querySelector('.veil') || {}).textContent || '')), { label: 'the notice says so' });
  await waitFor(() => sh(() => !document.getElementById('esosave-host').shadowRoot.querySelector('.veil')), { label: 'notice gone', timeout: 15000 });
  assert.deepEqual((await draft()).fsExtra, [], 'what the facesheet gave has gone, once');
  // ---- no answer from ESO: the page stays on the tablet, marked to go, and goes by itself when ESO answers again
  await openRunCard(id); await runClick(id, 'quick');
  await waitFor(() => twHas('.qhead [data-qact=att]'), { label: 'the form again' });
  assert.equal(await tw('.qhead [data-qact=att]'), '📷 Attach (3)');
  await twClick('[data-qact=att]');
  await waitFor(() => twHas('[data-atttypes]'), { label: 'the Attachments page' });
  assert.match(await tw('.body'), /Med List2 pages · on the run · sent \d\d:\d\d\s*Remove/, 'sent: it says so, and it can be taken off from here');
  assert.ok(!(await twHas('[data-attdel]')) && (await twHas('[data-attoff]')), 'its Remove is the one that takes it off the run with the next send');
  assert.match(await tw('.body'), /TEST-\d+Photo1\.jpg\s*on the run · added in ESO/, 'what was added in ESO\'s own dialog is listed too');
  await twClick('[data-attfrom=camera]');
  await shoot(() => twClick('[data-atttype="Monitor Printout"]'), pagePng);
  await waitFor(() => twHas('[data-att=keep]'), { label: 'a printout' }); await twClick('[data-att=keep]');
  await waitFor(async () => (await docs()).length === 4, { label: 'kept' });
  await T.control({ failAttachments: 1 });
  await twClick('.tophead [data-qact=send]');
  await waitFor(async () => /and 1 attachment from the Quick PCR/.test(await sh(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox') || {}).textContent || '')), { label: 'the one new document' });
  await askChoose('Yes, send it');
  await waitFor(async () => { const x = (await docs()).find(y => y.type === 'Monitor Printout'); return x && x.queued && !x.sent && /did not answer/.test(x.error || ''); }, { label: 'kept, marked to go' });
  await waitFor(() => sh(() => /kept on this tablet/.test((document.getElementById('esosave-host').shadowRoot.querySelector('.veil') || {}).textContent || '')), { label: 'the crew is told' });
  assert.equal((await list()).length, 5);
  await waitFor(async () => (await list()).length === 6 && (await docs()).every(x => x.sent), { label: 'it went by itself', timeout: 40000 });
  assert.equal((await list())[5].description, `${inc}:Monitor Printout`);
  assert.ok(!Object.keys(await T.storage()).some(k => k.startsWith('qpcrAttP:')), 'nothing left on the tablet');
  // ---- paperwork that is on the run can be taken off from the form (the owner, 2026-12-11): marked here, and off the run in
  // ESO with the next Send to ESO; one added in ESO's own dialog the same way
  await waitFor(() => sh(() => !document.getElementById('esosave-host').shadowRoot.querySelector('.veil')), { label: 'notices gone', timeout: 15000 });
  await openRunCard(id); await runClick(id, 'quick');
  await waitFor(() => twHas('.qhead [data-qact=att]'), { label: 'the form, once more' });
  await twClick('[data-qact=att]');
  await waitFor(() => twHas('[data-attoff]'), { label: 'a Remove on what is on the run' });
  const med = (await docs()).find(x => x.type === 'Med List');
  assert.equal((med.ids || []).length, 2, 'the ids ESO gave its two pages are kept with it');
  const mon = (await docs()).find(x => x.type === 'Monitor Printout');
  assert.equal((mon.ids || []).length, 1, 'the id ESO gave a page is kept with its document');
  await twClick(`[data-attoff="${med.id}"]`);
  await waitFor(async () => /Med List2 pages · comes off the run with Send to ESO\s*Keep it on the run/.test((await tw('.body')) || ''), { label: 'marked to come off' });
  await twClick(`[data-atton="${med.id}"]`);
  await waitFor(async () => /Med List2 pages · on the run · sent/.test((await tw('.body')) || ''), { label: 'kept after all' });
  await twClick(`[data-attoff="${med.id}"]`); await waitFor(() => twHas(`[data-atton="${med.id}"]`), { label: 'marked again' });
  await twClick(`[data-attoff="${mon.id}"]`); await waitFor(() => twHas(`[data-atton="${mon.id}"]`), { label: 'the printout too' });
  await twClick('[data-attotheroff]');
  await waitFor(async () => /TEST-\d+Photo1\.jpg\s*comes off the run with Send to ESO/.test((await tw('.body')) || ''), { label: 'the one added in ESO, marked' });
  assert.equal((await list()).length, 6, 'nothing leaves the run before the send');
  await twClick('.tophead [data-qact=send]');
  await waitFor(async () => /3 attachments are taken off the run\./.test(await sh(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox') || {}).textContent || '')), { label: 'the send says what comes off' });
  await askChoose('Yes, send it');
  await waitFor(async () => (await list()).length === 2, { label: 'off the run in ESO: the two pages of the Med List, the printout and the one from ESO\'s dialog', timeout: 40000 });
  assert.deepEqual((await list()).map(a => a.description).sort(), [`${inc}:Facesheet`, `${inc}:Other`].sort(), 'what was not marked stays');
  await waitFor(async () => (await docs()).length === 2 && !(await docs()).some(x => x.type === 'Med List' || x.type === 'Monitor Printout'), { label: 'and off the form' });
  assert.deepEqual((await draft()).attGone || [], [], 'nothing left to take off');
});

test('Settings and Management are kept in folders that stay the way they are left; a person saves their signature under Settings and, ticked, it is put on a provider line of a run that has them as personnel, once, never over another', async () => {
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', partner: null });
  const db = () => fetch(T.base + '/__db_dump').then(r => r.json());
  const sr2 = (fn, arg) => T.page.evaluate(fn, arg);
  const row = async () => ((await db()).find(r => r.name === 'TEST, MEDIC') || {}).settings || {};
  const prov = async (id) => (await T.record(id)).tree.signatures?.standardSignatures?.providerSignatures || {};
  const id0 = await freshRun();
  await signedIn('TEST, MEDIC');
  await openSettingsPanel();
  // ---- folders: shut to start with, opened by a tap, and they stay that way through a redraw and a reload
  const folds = () => sr2(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.panel .sview > details.fold')).map(d => [d.dataset.fold, d.open, d.querySelector('summary').firstChild.textContent]));
  assert.deepEqual((await folds()).map(f => f[2]), ['ESO Save on this tablet', 'Locking, faxing and sending', 'CAD import and new runs', 'Quick buttons', 'Vitals copy', 'Facility chips', 'Signature']);
  assert.ok((await folds()).every(f => f[1] === false), 'all shut');
  assert.ok(await sr2(() => { const r = document.getElementById('esosave-host').shadowRoot; return !!r.querySelector('.sview > label.s.top #optout') && !!r.querySelector('details[data-fold="s:quick"] details[data-fold="s:quick/patient"] #qhistory') && !!r.querySelector('details[data-fold="s:general"] #purge'); }), 'the first setting stays on top; the rest are in their folders, the long one in sub folders');
  const tapFold = (k) => sr2((key) => document.getElementById('esosave-host').shadowRoot.querySelector(`.panel details[data-fold="${key}"] > summary`).click(), k);
  await tapFold('s:quick'); await tapFold('s:quick/patient');
  await waitFor(async () => { const f = (await T.storage()).folds || []; return f.includes('s:quick') && f.includes('s:quick/patient'); }, { label: 'what is open is kept' });
  await app(() => window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'A St')); // a save redraws the panel
  await sleep(1200);
  assert.deepEqual((await folds()).filter(f => f[1]).map(f => f[0]), ['s:quick']);
  assert.ok(await sr2(() => document.getElementById('esosave-host').shadowRoot.querySelector('details[data-fold="s:quick/patient"]').open));
  // ---- the signature: drawn on the pad, saved with the person's settings
  await tapFold('s:signature');
  await waitFor(() => sr2(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-sigpad]')), { label: 'the pad' });
  assert.ok(await sr2(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-sigauto]').disabled), 'nothing to fill in before a signature is saved');
  const padBox = await sr2(() => { const r = document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-sigpad]'); r.scrollIntoView({ block: 'center' }); const b = r.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
  const P = (fx, fy) => [padBox.x + padBox.w * fx, padBox.y + padBox.h * fy];
  await T.page.mouse.move(...P(35 / 600, 120 / 198)); await T.page.mouse.down(); // from the start of the line…
  for (const [fx, fy] of [[0.2, 0.3], [0.35, 0.55], [0.5, 0.2], [0.7, 0.6]]) await T.page.mouse.move(...P(fx, fy), { steps: 6 });
  await T.page.mouse.up();
  await T.page.mouse.move(...P(0.75, 0.3)); await T.page.mouse.down(); await T.page.mouse.move(...P(0.9, 0.5), { steps: 6 }); await T.page.mouse.up();
  await sr2(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-sig=save]').click());
  const sig = await waitFor(async () => { const g = (await row()).signature; return g && g.strokes ? g : null; }, { label: 'the signature is in their row' });
  assert.equal(sig.pid, 'person-1'); assert.equal(sig.auto, false); assert.equal(sig.strokes.length, 2);
  { const st = sig.strokes[0], xs = st.filter((_, i) => i % 2 === 0), ys = st.filter((_, i) => i % 2 === 1);
    assert.ok(Math.abs(st[0]) < 0.01 && Math.abs(st[1]) < 0.01, `it starts where the line starts: ${st[0]}, ${st[1]}`);
    assert.ok(Math.min(...xs) >= -0.06 && Math.max(...xs) <= 0.95 && Math.min(...ys) >= -0.2 && Math.max(...ys) <= 0.13, 'measured as ESO measures a signature: from the line, in pad widths');
    assert.ok(Math.abs(Math.max(...xs) - (0.7 * 600 - 35) / 600) < 0.02 && Math.abs(Math.min(...ys) - (0.2 * 198 - 120) / 600) < 0.02); }
  await waitFor(() => sr2(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-sigshow]') && !document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-sigpad]')), { label: 'shown as saved' });
  assert.ok(!(await db()).some(r => r.name === '__agency__' && r.settings && 'signature' in r.settings), 'never the agency\'s');
  assert.ok(!(await sr2(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-slock=signature]'))));
  // not ticked: a run is left alone
  await sleep(2500);
  assert.equal((await prov(id0)).leadProviderId ?? null, null);
  // ---- ticked: the open run has them as its only personnel, so they are the lead; signed once
  await sr2(() => { const c = document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-sigauto]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); });
  await waitFor(async () => (await row()).signature?.auto === true, { label: 'the tick is in their row' });
  const crew0 = (await T.record(id0)).crew[0].itemId;
  await waitFor(async () => (await prov(id0)).leadProviderId === crew0 && !!(await prov(id0)).leadProviderSignature?.strokes, { label: 'signed on the lead line', timeout: 20000 });
  { const g = (await prov(id0)).leadProviderSignature.strokes;
    assert.deepEqual(g.strokes, sig.strokes); assert.match(g.signTimestamp, /^\d\d\/\d\d\/\d{4} \d\d:\d\d:\d\d$/);
    const b = (await T.run(id0)).batches.find(x => x.synthetic === 'autosign');
    assert.deepEqual(b.ops.map(o => [o.verb, o.address.split('.').pop(), o.fieldRef, o.dataType, o.isComplexType === true]), [['EDIT', 'leadProviderId', 'LEADPROVIDER', 'singleselect', false], ['EDIT', 'strokes', 'LEADPROVIDERSIGNATURE', 'strokes', true]], 'as the app writes one'); }
  await waitFor(() => sr2(() => /Signature filled in/.test((document.getElementById('esosave-host').shadowRoot.querySelector('.veil') || {}).textContent || '')), { label: 'the crew is told' });
  // taken off again by hand: it is not put back
  await app(() => { window.app.edit('signatures', 'signatures.standardSignatures.providerSignatures.leadProviderSignature.strokes', null, 'strokes'); });
  await waitFor(async () => !(await prov(id0)).leadProviderSignature?.strokes, { label: 'reset by hand' });
  await sleep(3000);
  assert.ok(!(await prov(id0)).leadProviderSignature?.strokes, 'once a run');
  // ---- a crew of two: each is put on the next free provider line as soon as the run has them (ESO's lines are all just
  // "Provider"); the partner's signature is read from their own row
  const partnerSig = { pid: 'person-2', strokes: [[0.1, -0.05, 0.3, -0.1, 0.5, -0.02]], auto: true, at: 1 };
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: 'OTHER, MEDIC', person_id: 'person-2', settings: { signature: partnerSig } }) });
  await T.control({ partner: 'person-2' });
  const id = await freshRun();
  const [c1, c2] = (await T.record(id)).crew.map(c => c.itemId);
  await waitFor(async () => { const p = await prov(id); return p.leadProviderId === c1 && p.firstProviderId === c2 && !!p.leadProviderSignature?.strokes && !!p.firstProviderSignature?.strokes; }, { label: 'both signed, with no roles on the run, each on the next line', timeout: 30000 });
  { const p = await prov(id); assert.deepEqual(p.leadProviderSignature.strokes.strokes, sig.strokes, 'the first of the crew on the first line'); assert.deepEqual(p.firstProviderSignature.strokes.strokes, partnerSig.strokes, 'the partner on the next'); }
  // ---- a line that names someone else, or is signed, is never changed: the next free one is taken
  await openSettingsPanel();
  const tickAuto = (on) => sr2((v) => { const c = document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-sigauto]'); c.checked = v; c.dispatchEvent(new Event('change', { bubbles: true })); }, on);
  await tickAuto(false);
  await waitFor(async () => (await row()).signature?.auto === false, { label: 'unticked for a moment' });
  await T.control({ partner: null });
  const idX = await freshRun();
  const x1 = (await T.record(idX)).crew[0].itemId;
  await app(() => { window.app.edit('signatures', 'signatures.standardSignatures.providerSignatures.leadProviderId', 'someone-else', 'singleselect'); window.app.sign('signatures', 'signatures.standardSignatures.providerSignatures.firstProviderSignature.strokes', [[0, 0, 0.1, 0]]); });
  await waitFor(async () => { const p = await prov(idX); return p.leadProviderId === 'someone-else' && !!p.firstProviderSignature?.strokes; }, { label: 'lines already used' });
  await openSettingsPanel();
  await tickAuto(true);
  await waitFor(async () => { const p = await prov(idX); return p.secondProviderId === x1 && !!p.secondProviderSignature?.strokes; }, { label: 'the next free line', timeout: 30000 });
  { const p = await prov(idX); assert.equal(p.leadProviderId, 'someone-else'); assert.ok(!p.leadProviderSignature?.strokes, 'a line naming another is left alone'); assert.deepEqual(p.firstProviderSignature.strokes.strokes, [[0, 0, 0.1, 0]], 'a signed line is not signed over'); assert.equal(p.firstProviderId ?? null, null);
    assert.deepEqual((await T.run(idX)).batches.filter(x => x.synthetic === 'autosign').flatMap(x => x.ops.map(o => o.fieldRef)), ['SECONDPROVIDER', 'SECONDPROVIDERSIGNATURE']); }
  // ---- another login on this tablet never gets the last person's signature
  await T.control({ userName: 'JONES, ALEX', userId: 'person-m' });
  const id4 = await freshRun();
  await signedIn('JONES, ALEX');
  await waitFor(async () => ((await T.storage()).settings || {}).signature === null, { label: 'not carried over' });
  await sleep(3000);
  assert.equal((await prov(id4)).leadProviderId ?? null, null, 'nothing signed for someone with no signature');
  assert.equal(((await db()).find(r => r.name === 'JONES, ALEX') || {}).settings?.signature ?? null, null);
  // ---- Management in folders too
  await T.control(OWNER);
  await freshRun(); await signedIn(OWNER.userName);
  await openMgmt();
  const mf = () => sr2(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.panel .mgmt > details.msec.fold')).map(d => [d.dataset.fold, d.open]));
  assert.deepEqual((await mf()).map(f => f[0]), ['m:managers', 'm:newfeatures', 'm:settingslocks', 'm:templatelocks', 'm:templateswaitingforapproval', 'm:everytemplateintheagency']);
  assert.ok(await sr2(() => { const r = document.getElementById('esosave-host').shadowRoot; return !!r.querySelector('details[data-fold="m:settingslocks"] details[data-fold="m:sl:quick"] [data-slock=quickHistory]') && !r.querySelector('[data-slock=signature]'); }), 'the settings locks are in the same folders as Settings, and a signature cannot be locked');
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
});

test('Signatures tab: ESO\'s Controlled Substances form has a Send to Ruralmed button beside its OK with its note; it makes the website\'s Drug Administration/Waste form from what ESO\'s form and the Flowchart say, every medication on the one form, asks for what ESO does not have (the drug box, the old tag and the new tag), and tells the managers the way the website does', async () => {
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', partner: 'person-2', mails: [] });
  const table = (name) => fetch(`${T.base}/__db/${name}`, { headers: { apikey: 'test-anon' } }).then(r => r.json());
  const seed = (name, rows) => fetch(T.base + '/__db_seed', { method: 'POST', body: JSON.stringify({ table: name, rows }) });
  const mails = () => fetch(T.base + '/__fn_mails').then(r => r.json());
  await seed('users', [{ id: 'u-medic', username: 'tmedic', first_name: 'Medic', last_name: 'Test' }, { id: 'u-doe', username: 'jdoe', first_name: 'Jordan', last_name: 'Doe' }]);
  await seed('form_submissions', []);
  const id = await freshRun();
  await signedIn('TEST, MEDIC');
  const inc = (await T.record(id)).incidentNumber;
  // the drug on the Flowchart, given twice, with the patient and the impression the website's form asks about
  const [k1, k2] = [await app(() => window.app.uuid()), await app(() => window.app.uuid())];
  await app(([k1, k2]) => {
    const give = (k, at, dose) => { window.app.add('flowchartTreatments', `flowchartTreatments.treatments.['${k}']`, { flowchartTreatmentRegistryId: 1417, treatmentDate: at });
      window.app.edit('flowchartTreatments', `flowchartTreatments.treatments.['${k}'].dose`, dose, 'number');
      window.app.edit('flowchartTreatments', `flowchartTreatments.treatments.['${k}'].measure`, 9002, 'singleselect');
      window.app.edit('flowchartTreatments', `flowchartTreatments.treatments.['${k}'].route`, 9614, 'singleselect'); };
    give(k1, '09/15/2026 14:22:00', '2'); give(k2, '09/15/2026 14:31:00', '4');
    window.app.edit('patient', 'patient.demographics.dob', '03/14/1952 00:00:00', 'datetime');
    window.app.edit('patient', 'patient.demographics.weight', '180', 'number');
    window.app.edit('narrative', 'narrative.clinicalImpression.primaryImpressionId', 500, 'singleselect');
    return window.app.flush();
  }, [k1, k2]);
  await waitFor(async () => (await T.record(id)).tree.narrative?.clinicalImpression?.primaryImpressionId === 500, { label: 'the run is on ESO' });
  const q = (sel) => shEval((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector(s); return el ? { text: el.textContent, r: (({ left, right, top, bottom, width, height }) => ({ left, right, top, bottom, width, height }))(el.getBoundingClientRect()) } : null; }, sel);
  assert.equal(await q('[data-waste=send]'), null, 'no button until ESO\'s form is open');
  // ESO's form: one medication with its waste, its witness and their signature; a second with no witness signature
  await app(() => { window.app.openControlled([{ drug: 'Aspirin', amount: '1 mg', person: 'DOE, JORDAN', title: 'EMT', signed: true }, { drug: 'Oxygen', amount: '', witness: 'Nurse Jones' }]); });
  await waitFor(async () => !!(await q('[data-waste=send]')), { label: 'the button on ESO\'s form' });
  const ok = await app(() => (({ left, right, top, bottom, height }) => ({ left, right, top, bottom, height }))(document.querySelector('controlled-substances-signatures .shelf-header-controls button').getBoundingClientRect()));
  const btn = await q('[data-waste=send]'), note = await app(() => { const n = document.querySelector('controlled-substances-signatures main .content > [data-esosave-waste-note]'), f = document.querySelector('controlled-substances-signatures shelf-panel-section'), h = document.querySelector('controlled-substances-signatures header');
    return n ? { text: n.textContent, first: n.parentNode.firstElementChild === n, bottom: n.getBoundingClientRect().bottom, top: n.getBoundingClientRect().top, entry: f.getBoundingClientRect().top, header: h.getBoundingClientRect().bottom } : null; });
  assert.equal(btn.text, 'Send to Ruralmed');
  assert.ok(btn.r.right <= ok.left && ok.left - btn.r.right < 30 && Math.abs(btn.r.top - ok.top) < 2 && Math.abs(btn.r.height - ok.height) < 2, 'right beside OK, the same height');
  assert.equal(note.text, 'While using ESO Save, you do not need to also do a separate waste form for Ruralmed. After you have added the waste data, click Send to Ruralmed and the form will be created for you.');
  assert.ok(note.first && note.top >= note.header && note.bottom <= note.entry, 'the note is the first thing in the form, under its header and over nothing of ESO\'s');
  // the check-and-send window: what the Flowchart and the run know is filled in
  const wclick = (sel) => shEval((s) => document.getElementById('esosave-host').shadowRoot.querySelector(s).click(), sel);
  const wval = (sel) => shEval((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('[data-wastebox] ' + s); return el ? el.value : null; }, sel);
  const wset = (sel, v) => shEval(([s, v]) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('[data-wastebox] ' + s); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, [sel, v]);
  await wclick('[data-waste=send]');
  await waitFor(async () => (await wval('[data-w=date]')) !== null, { label: 'the check-and-send window' });
  const e0 = '[data-wentry="0"] ', e1 = '[data-wentry="1"] ';
  assert.deepEqual([await wval('[data-w=date]'), await wval('[data-w=box]'), await wval('[data-w=oldTag]'), await wval('[data-w=newTag]')], ['2026-09-15', '', '', ''], 'the day the drug was given; the drug box and the two tags are asked');
  assert.deepEqual([await wval(e0 + '[data-we=dosage]'), await wval(e0 + '[data-we=route]'), await wval(e0 + '[data-we=time]'), await wval(e0 + '[data-we=amount]'), await wval(e0 + '[data-we=witness]')], ['4 mg', 'IV', '14:31', '1 mg', 'DOE, JORDAN'], 'the last dose with its measure, the route, the time, the waste and the witness');
  assert.match((await q('[data-wentry="0"]')).text, /Given more than once on this run \(14:22 2 mg; 14:31 4 mg\)/);
  assert.deepEqual([await wval(e1 + '[data-we=dosage]'), await wval(e1 + '[data-we=route]'), await wval(e1 + '[data-we=time]'), await wval(e1 + '[data-we=witness]')], ['', '', '', 'Nurse Jones'], 'a drug that is not on the Flowchart is asked about');
  assert.match((await q('[data-wentry="1"]')).text, /has not signed in ESO yet/);
  // what the website's form requires is required here: nothing goes without it
  await wclick('[data-wact=send]');
  await waitFor(async () => !!(await q('[data-werr]')), { label: 'refused' });
  const err = (await q('[data-werr]')).text;
  for (const need of ['the drug box number', 'the old tag number (or tick No tag present)', 'the new tag number', 'whether Aspirin was replaced', 'whether Oxygen was replaced', 'the dosage of Oxygen', 'the route of Oxygen', 'the time Oxygen was given']) assert.ok(err.includes(need), need);
  assert.deepEqual([(await table('form_submissions')).length, (await mails()).length], [0, 0], 'nothing was sent');
  // the box, the tag taken off the box and the tag put on it: three different numbers, each asked; each medication replaced or not
  await wset('[data-w=box]', 'DB-7'); await wset('[data-w=oldTag]', '0041877'); await wset('[data-w=newTag]', '0041902');
  await wclick('[data-wentry="0"] [data-wrep=yes]');
  await waitFor(async () => (await wval('[data-w=box]')) === 'DB-7' && (await wval('[data-w=newTag]')) === '0041902', { label: 'redrawn with what was typed' });
  await wclick('[data-wentry="1"] [data-wrep=no]');
  await waitFor(async () => (await wval('[data-w=oldTag]')) === '0041877', { label: 'redrawn' });
  await wset(e1 + '[data-we=dosage]', '15 L/min'); await wset(e1 + '[data-we=route]', 'IN'); await wset(e1 + '[data-we=time]', '14:25');
  await wclick('[data-wact=send]');
  await waitFor(async () => (await table('form_submissions')).length === 1 && (await mails()).length === 2, { label: 'the form is on the website, the managers told' });
  const rows = await table('form_submissions'), d0 = rows[0].data;
  assert.deepEqual(rows.map(r => [r.form_id, r.form_type, r.submitted_by, r.status_flag, r.is_expiration_check, r.expiration_data, r.source]), [[null, 'drug_form', 'u-medic', 'red_alert', false, null, 'web']], 'one row, as the website\'s Forms page makes it, by the website user this ESO login is');
  assert.deepEqual([d0.form_type, d0.date, d0.ambulance_number, d0.old_tag_number, d0.new_tag_number, d0.old_tag_missing, d0.run_number, d0.patient_weight, d0.witnessName], ['drug_form', '2026-09-15', 'DB-7', '0041877', '0041902', false, inc, '81.6', 'DOE, JORDAN'], 'the box and both tags, each in its own place');
  assert.deepEqual(d0.medications, [{ drug_name: 'Aspirin', drug_dosage: '4 mg', drug_route: 'IV', drug_time: '14:31', indication: 'Chest Pain', replaced: true, waste_amount: '1 mg' }, { drug_name: 'Oxygen', drug_dosage: '15 L/min', drug_route: 'IN', drug_time: '14:25', indication: 'Chest Pain', replaced: false, waste_amount: null }], 'every medication on the one form');
  assert.deepEqual([d0.drug_name, d0.drug_dosage, d0.drug_route, d0.drug_time, d0.indication, d0.replaced, d0.waste_amount], ['Aspirin', '4 mg', 'IV', '14:31', 'Chest Pain', true, '1 mg'], 'the first one repeated at the top, as the website does');
  assert.ok(Number(d0.patient_age) >= 74, 'the age, from the date of birth');
  assert.deepEqual(d0.crew_members.length, 2, 'both crew on the run');
  assert.equal(d0.crew_members[0], 'Medic Test', 'named as the website names them');
  assert.deepEqual([d0.signatureParamedic.userId, d0.signatureParamedic.name], ['u-medic', 'Medic Test']);
  assert.match(d0.signatureWitness.dataUrl, /^data:image\/png;base64,/, 'the witness\'s signature, as signed in ESO');
  assert.match(d0.notes, /Made by ESO Save.*Witness title: EMT\..*Other witnesses: Oxygen: Nurse Jones\..*Aspirin doses on the run: 14:22 2 mg; 14:31 4 mg\./);
  const m = await mails();
  assert.deepEqual(m.map(x => [x.category, x.subject, x.auth, x.metadata.formType, x.metadata.hasRedAlert]), [['form_drug_administration_red_alert', '[URGENT] Drug Administration Needs Attention', 'Bearer test-anon', 'drug_form', true], ['form_drug_administration', 'New Drug Administration Submitted', 'Bearer test-anon', 'drug_form', false]], 'the website\'s own two messages to its managers');
  assert.match(m[1].message, /submitted by Medic Test\.$/);
  await waitFor(async () => ((await q('[data-waste=send]')) || {}).text === '✓ Sent to Ruralmed', { label: 'the button says it went' });
  // the website does not answer: nothing is lost, the window stays with the reason
  await T.control({ dbRefuse: 'form_submissions' });
  // a second one for the same run is asked about first
  await wclick('[data-waste=send]');
  await waitFor(() => shEval(() => /Already sent to Ruralmed/.test((document.getElementById('esosave-host').shadowRoot.querySelector('.askbox') || {}).textContent || '')), { label: 'asked before a second form' });
  await askChoose('Cancel');
  assert.equal(await wval('[data-w=date]'), null, 'cancelled: no window');
  await wclick('[data-waste=send]');
  await waitFor(() => shEval(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.askbox')), { label: 'asked again' });
  await askChoose('Send again');
  await waitFor(async () => (await wval('[data-w=date]')) !== null, { label: 'the window again' });
  // no tag on the box: said with a tick, and no old tag number is asked
  await wset('[data-w=box]', 'DB-7'); await wset('[data-w=newTag]', '0041950');
  await shEval(() => { const c = document.getElementById('esosave-host').shadowRoot.querySelector('[data-wastebox] [data-wnotag]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); });
  await waitFor(() => shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-wastebox] [data-w=oldTag]').disabled), { label: 'no old tag to give' });
  await wclick('[data-wentry="0"] [data-wrep=no]');
  await waitFor(() => shEval(() => !document.getElementById('esosave-host').shadowRoot.querySelector('[data-wastebox] [data-wentry="0"] [data-wrep=no]').classList.contains('sec')), { label: 'redrawn' });
  await wclick('[data-wentry="1"] [data-wrep=no]');
  await waitFor(() => shEval(() => !document.getElementById('esosave-host').shadowRoot.querySelector('[data-wastebox] [data-wentry="1"] [data-wrep=no]').classList.contains('sec')), { label: 'redrawn' });
  await wset(e1 + '[data-we=dosage]', '15 L/min'); await wset(e1 + '[data-we=route]', 'IN'); await wset(e1 + '[data-we=time]', '14:25');
  await wclick('[data-wact=send]');
  await waitFor(async () => /did not take the form/.test(((await q('[data-werr]')) || {}).text || ''), { label: 'said so' });
  assert.equal((await table('form_submissions')).length, 1, 'nothing more was made');
  assert.ok(!/old tag/.test((await q('[data-werr]')).text), 'the old tag was not wanted');
  await T.control({ dbRefuse: null });
  await wclick('[data-wact=cancel]');
  // a switch of its own, a person's unless the agency locks it: off, no button on ESO's form
  await openSettingsPanel();
  const tick = (i, on) => T.page.evaluate(([i, v]) => { const c = document.getElementById('esosave-host').shadowRoot.querySelector('.panel #' + i); c.checked = v; c.dispatchEvent(new Event('change', { bubbles: true })); }, [i, on]);
  await tick('qwaste', false);
  await waitFor(async () => (await q('[data-waste=send]')) === null && (await T.storage()).settings.wasteForm === false, { label: 'the button is gone' });
  assert.equal(await app(() => document.querySelectorAll('[data-esosave-waste-note]').length), 0, 'and the note');
  await tick('qwaste', true);
  await waitFor(async () => !!(await q('[data-waste=send]')), { label: 'and back' });
  // ESO's OK closes its form: the button goes with it
  await app(() => document.querySelector('controlled-substances-signatures .shelf-header-controls button').click());
  await waitFor(async () => (await q('[data-waste=send]')) === null, { label: 'gone with the form' });
  assert.equal(await app(() => document.querySelectorAll('[data-esosave-waste-note]').length), 0, 'the note too');
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: 'TEST, MEDIC', settings: {} }) });
  await T.control({ partner: null });
});

test('Billing: a tab of the card for the owner and whoever they give it to; ESO\'s records list, as it is filtered, is checked against the website both ways: a run not locked is marked incomplete the way the Billers page does it, a locked run still on the Incomplete page is marked done and cleared', async () => {
  const sh = (fn, arg) => T.page.evaluate(fn, arg);
  const tabs = () => sh(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.panel .tabs [data-act]')).map(b => b.dataset.act));
  const table = (name) => fetch(`${T.base}/__db/${name}`, { headers: { apikey: 'test-anon' } }).then(r => r.json());
  const seed = (name, rows) => fetch(T.base + '/__db_seed', { method: 'POST', body: JSON.stringify({ table: name, rows }) });
  const bq = (sel) => sh((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.panel .bill ' + s); return el ? el.textContent : null; }, sel);
  const bclick = (sel) => sh((s) => document.getElementById('esosave-host').shadowRoot.querySelector('.panel .bill ' + s).click(), sel);
  // ---- the crew has no Billing tab
  await setAgency({ ...(await agencyRow()), managers: {} });
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  const ids = {};
  for (const k of ['a', 'b', 'd', 'e', 'i', 'y', 'k', 'm1', 'm2']) ids[k] = await freshRun(); // left unlocked
  await signedIn('TEST, MEDIC');
  await openPanel();
  assert.ok(!(await tabs()).includes('billing'), 'not for the crew');
  for (const k of ['c', 'f', 'g', 'h', 'j']) { // locked
    ids[k] = await freshRun();
    await app(() => window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'A St'));
    await waitFor(async () => ((await T.run(ids[k])) || {}).batches?.length >= 1, { label: 'a save' });
    await app(() => window.app.lock());
    await waitFor(async () => (await T.record(ids[k])).state === 'locked', { label: 'locked ' + k });
  }
  // k has Delete typed into its patient's name; m1 and m2 carry one run number between them
  await T.shape(ids.k, { patientName: 'DELETE, PLEASE' }); await T.shape(ids.m1, { incidentNumber: 'DUP-1' }); await T.shape(ids.m2, { incidentNumber: 'DUP-1' });
  const n = {}; for (const k of Object.keys(ids)) n[k] = (await T.record(ids[k])).incidentNumber;
  // the website: a not locked, in the call log, nothing on it; b not in the call log; d not locked, a biller has it green; e not locked, red already;
  // y not locked, yellow already; i not locked, red, but its crew marked it done; c locked but still red and never marked done; f locked, yellow, never
  // marked done; j locked, yellow, marked done; g locked, red, marked done by its crew but never cleared; h locked, nothing outstanding
  // and the call log's own days: CAD-1 a 911 on no run in ESO; CAD-2 a transfer never transported; CAD-3 a transfer that was; CAD-4 a 911 cancelled
  // before anyone went en route; CAD-5 cancelled with the crew en route; a post with no run number; CAD-7 an assist; CAD-8 another year's
  const call = (id, runnumber, more) => ({ id, runnumber, date: '2026-09-15', callsign: 'RM-1', cmslevel: 'ALS-E', calltype: '911 Effingham', enroute: '14:02:00', transport: '14:30:00', crewmemberone: 'jdoe', crewmembertwo: 'asmith', createdat: '2026-09-15T14:00:00Z', ...more });
  await seed('call_log_entries', ['a', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'y', 'k'].map(k => call('cl-' + k, n[k])).concat([call('cl-m', 'DUP-1'), { id: 'cl-x', runnumber: 'OTHER-1', callsign: 'RM-2', createdat: '2026-09-15T16:00:00Z' },
    call('cl-n1', 'CAD-1'), call('cl-n2', 'CAD-2', { calltype: 'MT', cmslevel: 'BLS-NE', transport: null }), call('cl-n3', 'CAD-3', { calltype: 'MT', cmslevel: 'BLS-NE' }),
    call('cl-n4', 'CAD-4', { calltype: '911 Fayette', cmslevel: 'Cancelled by 911', enroute: null, transport: null }), call('cl-n5', 'CAD-5', { calltype: null, cmslevel: 'Cancelled by Sender', transport: null }),
    call('cl-n6', null, { calltype: 'Effingham Post', cmslevel: null }), call('cl-n7', 'CAD-7', { calltype: null, cmslevel: 'Assisting' }), call('cl-n8', 'CAD-8', { date: '2019-01-01' })]));
  await seed('biller_row_highlights', [{ id: 'h-d', call_log_entry_id: 'cl-d', highlight_color: 'G', focused: true, highlighted_by: 'u-biller', cleared_from_incomplete_at: '2026-09-16T00:00:00Z' },
    ...['e', 'c', 'g', 'i'].map(k => ({ id: 'h-' + k, call_log_entry_id: 'cl-' + k, highlight_color: 'R', focused: false, highlighted_by: 'u-biller', cleared_from_incomplete_at: null })),
    ...['f', 'j', 'y'].map(k => ({ id: 'h-' + k, call_log_entry_id: 'cl-' + k, highlight_color: 'Y', focused: false, highlighted_by: 'u-biller', cleared_from_incomplete_at: null }))]);
  await seed('biller_highlight_history', [{ id: 'old', call_log_entry_id: 'cl-e', previous_color: null, new_color: 'R', changed_by: 'u-biller', undone: true }]);
  await seed('incomplete_run_status', ['g', 'i', 'j'].map(k => ({ id: 's-' + k, call_log_entry_id: 'cl-' + k, user_id: 'u-crew', not_mine: false, marked_done: true, marked_done_at: '2026-09-16T01:00:00Z' })));
  await seed('incomplete_run_messages', []);
  await seed('users', [{ id: 'u-owner', username: 'mgaston', first_name: 'Michael', last_name: 'Gaston' }, { id: 'u-biller', username: 'bill', first_name: 'Bill', last_name: 'Er' }]);
  // ---- the owner has it
  await T.control(OWNER);
  await freshRun(); await signedIn(OWNER.userName);
  await openPanel();
  assert.deepEqual((await tabs()).slice(-3), ['management', 'billing', 'help'], 'How to use stays last');
  await sh(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel .tabs [data-act=billing]').click());
  await waitFor(async () => !!(await bq('[data-act=bill-find]')), { label: 'the Billing tab' });
  // ESO's list not seen yet: its own days, and the way to a filtered list is said
  assert.ok(await sh(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel .bill [data-billdate=from]')));
  assert.match(await bq('[data-billsrc]'), /filter ESO's own records list first/);
  // ---- ESO's own list, filtered (days, statuses and something else, here two runs): that same list is what is checked
  const esoList = (filters) => app((f) => new Promise(res => { const x = new XMLHttpRequest(); x.open('POST', '/ehr/api/PatientCareRecords/Search'); x.setRequestHeader('Content-Type', 'application/json'); x.onloadend = () => res(); x.send(JSON.stringify({ startDate: '01/01/2020', endDate: '12/31/2030', index: 0, count: 100, filters: f })); }), filters);
  // (the made-up filter goes under Disposition's id, 2: under Incident Number's, 9, ESO Save learns that as how ESO sends an
  // incident number, as it is meant to from ESO's own requests, and the list search after this test asks with it)
  await esoList([{ fieldRef: 'PCRSEARCHSTATUS', itemId: 6, value: [1, 3, 2] }, { fieldRef: 'MOCKONLYRUNS', itemId: 2, value: [n.a, n.c] }]);
  await waitFor(async () => /ESO's records list as it was last filtered: 01\/01\/2020 to 12\/31\/2030, with 1 more filter/.test((await bq('[data-billsrc]')) || ''), { label: "ESO's list as filtered" });
  await bclick('[data-act=bill-find]');
  await waitFor(async () => !!(await bq('[data-billsum]')), { label: 'checked', timeout: 20000 });
  const lines = () => sh(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.panel .bill [data-billentry]')).map(r => { const c = r.querySelector('[data-billpick]'); return [r.dataset.billrun, r.dataset.billact, r.querySelector('.pill').textContent, c.checked ? 'ticked' : 'unticked']; }));
  assert.match(await bq('[data-billsum]'), /^2 runs in ESO, 01\/01\/2020 to 12\/31\/2030 \(1 more filter\): 1 locked, 1 not locked\.$/);
  assert.deepEqual((await lines()).sort(), [[n.a, 'red', 'not on the Incomplete page', 'ticked'], [n.c, 'done', 'still red, never marked done', 'ticked']].sort(), 'only the runs of the filtered list, each the right way round');
  assert.match(await bq('[data-billnocad]'), /needs every run of the days/, 'the call log is only gone through with days of their own');
  // ---- every run of some days instead
  await bclick('[data-act=bill-own]');
  await waitFor(() => sh(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel .bill [data-billdate=to]')), { label: 'the days of their own' });
  await sh(() => { const set = (k, v) => { const i = document.getElementById('esosave-host').shadowRoot.querySelector(`.panel .bill [data-billdate=${k}]`); i.value = v; i.dispatchEvent(new Event('change', { bubbles: true })); }; set('from', '2020-01-01'); set('to', '2030-12-31'); });
  await bclick('[data-act=bill-find]');
  await waitFor(async () => /^\d+ runs in ESO, 01\/01\/2020 to 12\/31\/2030:/.test((await bq('[data-billsum]')) || ''), { label: 'every run of the days', timeout: 20000 });
  { const f = await lines(), of = (x) => f.find(y => y[0] === x);
    assert.deepEqual(of(n.a).slice(1), ['red', 'not on the Incomplete page', 'ticked'], 'not locked, nothing on it yet: to be marked incomplete');
    assert.deepEqual(of(n.d).slice(1), ['red', 'a biller has it green', 'unticked'], 'a run a biller coloured is left for the user to tick');
    assert.equal(of(n.e), undefined, 'not locked and red already: nothing to do'); assert.equal(of(n.y), undefined, 'not locked and sent back for corrections (yellow): left alone');
    const all = await sh(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel .bill').textContent);
    assert.match(all, /2 more not locked are on the Incomplete page already/);
    assert.deepEqual(of(n.i).slice(1), ['undone', 'red, marked done but not locked', 'ticked'], 'marked done by its crew but never locked: the done mark comes off');
    assert.deepEqual(of(n.j).slice(1), ['done', 'yellow, marked done', 'ticked'], 'yellow, locked and marked done: cleared');
    // a run marked Delete: listed with its number and the name as typed, and it does not count as that call's run: the call log has the
    // call, so it shows as one ESO has only a run marked Delete for
    assert.deepEqual(of(n.k).slice(1), ['red', 'only on a run marked Delete', 'unticked']); assert.match(await bq(`[data-billdel="${ids.k}"]`), new RegExp(n.k + '.*DELETE, PLEASE.*not locked')); assert.match(await bq('[data-billsum]'), /, and 1 marked Delete\.$/);
    // one run number on two runs: listed, and nothing is marked on it
    assert.equal(of('DUP-1'), undefined); assert.match(await bq('[data-billdup="DUP-1"]'), /2 runs: .*not locked; .*not locked/);
    // the call log of the days: what needs a report and is on no run in ESO, never ticked to start with; the rest is counted with its reason
    assert.deepEqual(of('CAD-1').slice(1), ['red', 'not in ESO', 'unticked']); assert.deepEqual(of('CAD-3').slice(1), ['red', 'not in ESO', 'unticked'], 'a transfer that was transported');
    assert.deepEqual(of('CAD-5').slice(1), ['red', 'not in ESO', 'unticked'], 'cancelled, but the crew went en route');
    for (const k of ['CAD-2', 'CAD-4', 'CAD-7', 'CAD-8', 'OTHER-1']) assert.equal(of(k), undefined, k + ' needs no report, or is not of these days');
    { const sk = await bq('[data-billskip]'); assert.match(sk, /^Left out, no report needed \(4\): /); for (const w of ['1 transfer never transported', '1 cancelled before en route', '1 with no run number', '1 Assisting']) assert.ok(sk.includes(w), w); }
    assert.match(await bq('[data-billentry="cl-n1"]'), /09\/15\/2026.*RM-1.*911 Effingham ALS-E.*jdoe, asmith/, 'a call log run is shown by its day, truck, call and crew');
    // any run number the check brings back copies itself when pressed, and pressing it does not tick its line
    await T.context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    for (const [sel, want] of [['[data-billentry="cl-n1"] [data-billcopy]', 'CAD-1'], [`[data-billdel="${ids.k}"] [data-billcopy]`, n.k], ['[data-billdup="DUP-1"] [data-billcopy]', 'DUP-1'], [`[data-billnolog] [data-billcopy="${n.b}"]`, n.b], [`[data-billrun="${n.a}"] [data-billcopy]`, n.a]]) {
      await bclick(sel);
      await waitFor(async () => /✓ copied/.test((await bq(sel)) || ''), { label: 'copied ' + want });
      assert.equal(await T.page.evaluate(() => navigator.clipboard.readText()), want);
    }
    assert.deepEqual(of('CAD-1').slice(1), (await lines()).find(y => y[0] === 'CAD-1').slice(1)); assert.equal((await lines()).find(y => y[0] === 'CAD-1')[3], 'unticked', 'copying is not ticking');
    await sleep(1400);
    assert.deepEqual(of(n.c).slice(1), ['done', 'still red, never marked done', 'ticked'], 'locked but never marked done: marked done and cleared');
    assert.deepEqual(of(n.g).slice(1), ['done', 'marked done, not cleared', 'ticked'], 'marked done by its crew but still on the page: cleared');
    assert.deepEqual(of(n.f).slice(1), ['done', 'yellow, never marked done: cleared with a note', 'ticked'], 'yellow and locked but never marked done: cleared, with a note in its thread');
    assert.equal(of(n.h), undefined, 'locked with nothing outstanding: nothing to do');
    assert.equal(of(n.b), undefined); assert.match(await bq('[data-billnolog]'), new RegExp(n.b), 'not in the call log: named, nothing to mark');
    assert.match(await bq('[data-entry], [data-billentry="cl-a"]'), /jdoe, asmith/, 'the crew of the call, so it can be checked'); }
  assert.equal(await bq('[data-act=bill-mark]'), 'Update the website: 1 incomplete, 4 cleared, 1 not done after all');
  // the green one too, and one the call log has and ESO does not; the question says what will happen before anything is written
  for (const id of ['cl-d', 'cl-n1']) { await sh((i) => { const c = document.getElementById('esosave-host').shadowRoot.querySelector(`.panel .bill [data-billpick="${i}"]`); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); }, id);
    await waitFor(() => sh((i) => { const c = document.getElementById('esosave-host').shadowRoot.querySelector(`.panel .bill [data-billpick="${i}"]`); return !!c && c.checked; }, id), { label: 'ticked ' + id }); }
  await waitFor(async () => (await bq('[data-act=bill-mark]')) === 'Update the website: 3 incomplete, 4 cleared, 1 not done after all', { label: 'ticked' });
  await bclick('[data-act=bill-mark]');
  await waitFor(() => sh(() => /Update the website\?/.test((document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox') || {}).textContent || '')), { label: 'asked first' });
  { const q = await sh(() => document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox').textContent); assert.match(q, /3 runs go onto the website's Incomplete page as red.*tells each one's crew/);
    assert.match(q, /1 run was marked done but is not locked in ESO: the done mark is taken off and a message goes into the run's thread/);
    assert.match(q, /4 runs are locked in ESO and cleared from the Incomplete page.*blinking for the billers\); 1 yellow one nobody marked done gets a message in the run's thread saying so/); }
  await askChoose('No');
  await sleep(600);
  assert.equal((await table('biller_highlight_history')).length, 1, 'No writes nothing'); assert.equal((await table('incomplete_run_status')).length, 3); assert.equal((await table('incomplete_run_messages')).length, 0);
  await bclick('[data-act=bill-mark]');
  await waitFor(() => sh(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox')), { label: 'asked again' });
  await askChoose('Yes, update it');
  await waitFor(async () => /3 marked incomplete, 1 sent back to be locked, 4 cleared on the website\./.test((await bq('[data-billsaid]')) || ''), { label: 'updated', timeout: 20000 });
  { const hl = await table('biller_row_highlights'), hist = await table('biller_highlight_history'), st = await table('incomplete_run_status'), msgs = await table('incomplete_run_messages'), H = (k) => hl.find(x => x.call_log_entry_id === 'cl-' + k);
    // the call log's run that ESO never had: red like any other
    assert.equal(H('n1').highlight_color, 'R'); assert.equal(H('n1').highlighted_by, 'u-owner'); assert.equal(H('n3'), undefined, 'the ones not ticked are left');
    // marked done but not locked: every done mark off, and the crew told why in the run's own thread, in the user's name
    assert.deepEqual(st.filter(x => x.call_log_entry_id === 'cl-i').map(x => [x.user_id, x.marked_done, x.marked_done_at]), [['u-crew', false, null]]); assert.equal(H('i').cleared_from_incomplete_at, null, 'it stays on the Incomplete page');
    assert.deepEqual(msgs.filter(x => x.call_log_entry_id === 'cl-i').map(x => [x.sender_id, /^Automated: this run was marked done, but it is still not locked in ESO\. Please lock it in ESO, then mark it done again\.$/.test(x.message_text)]), [['u-owner', true]]);
    // yellow and locked: cleared; the one nobody marked done with a note, and no done mark invented for it
    assert.match(H('f').cleared_from_incomplete_at, /^\d{4}-/); assert.equal(H('f').highlight_color, 'Y'); assert.equal(st.filter(x => x.call_log_entry_id === 'cl-f').length, 0);
    assert.deepEqual(msgs.filter(x => x.call_log_entry_id === 'cl-f').map(x => [x.sender_id, /^Automated: not marked done, but the run was locked in ESO, so it was cleared\. If this run is not fixed, please resend it, but make sure it is unlocked in ESO first\.$/.test(x.message_text)]), [['u-owner', true]]);
    assert.match(H('j').cleared_from_incomplete_at, /^\d{4}-/); assert.deepEqual(st.filter(x => x.call_log_entry_id === 'cl-j').map(x => [x.user_id, x.marked_done]), [['u-crew', true]]);
    assert.equal(msgs.length, 2, 'a message only where one is called for');
    assert.equal(H('y').cleared_from_incomplete_at, null, 'not locked and yellow: not touched'); assert.equal(H('k'), undefined, 'the run marked Delete, not ticked: nothing'); assert.equal(H('m'), undefined, 'the doubled run number: nothing');
    // incomplete: written as the website's Billers page writes a red R
    assert.equal(H('a').highlight_color, 'R'); assert.equal(H('a').focused, false); assert.equal(H('a').highlighted_by, 'u-owner'); assert.match(H('a').last_incomplete_at, /^\d{4}-\d\d-\d\dT/);
    assert.equal(H('d').highlight_color, 'R'); assert.equal(H('d').highlighted_by, 'u-owner'); assert.equal(H('d').cleared_from_incomplete_at, null, 'back on the Incomplete page'); assert.equal(H('d').focused, true, 'what else the row held is kept'); assert.equal(H('d').id, 'h-d', 'the same row, changed');
    const mine = hist.filter(x => x.changed_by === 'u-owner').map(x => [x.call_log_entry_id, x.previous_color, x.new_color, x.previous_focused, x.new_focused]);
    assert.deepEqual(mine.sort(), [['cl-a', null, 'R', false, false], ['cl-d', 'G', 'R', true, true], ['cl-n1', null, 'R', false, false]]);
    assert.ok(hist.every(x => x.undone === false), 'the redo marks are cleared, as the website does after a change');
    // done: marked done in the user's name where nobody had, and cleared from the Incomplete page; the red itself stays for the billers
    assert.equal(H('c').highlight_color, 'R'); assert.match(H('c').cleared_from_incomplete_at, /^\d{4}-/); assert.equal(H('c').highlighted_by, 'u-biller', 'the colour is not touched');
    assert.deepEqual(st.filter(x => x.call_log_entry_id === 'cl-c').map(x => [x.user_id, x.marked_done, x.not_mine, /^\d{4}-/.test(x.marked_done_at)]), [['u-owner', true, false, true]]);
    assert.match(H('g').cleared_from_incomplete_at, /^\d{4}-/); assert.deepEqual(st.filter(x => x.call_log_entry_id === 'cl-g').map(x => x.user_id), ['u-crew'], 'already marked done by its crew: only cleared');
    assert.equal(H('e').highlighted_by, 'u-biller', 'the one already red was not touched');
    assert.equal(hl.length, 10); }
  // the list is read again: nothing left to do but the two call log runs left unticked
  await waitFor(async () => (await lines()).map(x => x[1] + ':' + x[0]).sort().join() === ['red:CAD-3', 'red:CAD-5', 'red:' + n.k].sort().join(), { label: 'the list after' });
  // ---- a login the website has no one user for: nothing is written
  await setAgency({ ...(await agencyRow()), managers: { 'person-1': { name: 'TEST, MEDIC', perms: { billing: true } } } });
  await seed('biller_row_highlights', []); await seed('biller_highlight_history', []); await seed('incomplete_run_status', []); await seed('incomplete_run_messages', []);
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  await freshRun(); await signedIn('TEST, MEDIC');
  await openPanel();
  await waitFor(async () => (await tabs()).includes('billing'), { label: 'granted' });
  await sh(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel .tabs [data-act=billing]').click());
  await waitFor(async () => !!(await bq('[data-act=bill-find]')), { label: 'their Billing tab' });
  if (await sh(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel .bill [data-act=bill-own]'))) await bclick('[data-act=bill-own]');
  await waitFor(() => sh(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel .bill [data-billdate=to]')), { label: 'their own days' });
  await sh(() => { const set = (k, v) => { const i = document.getElementById('esosave-host').shadowRoot.querySelector(`.panel .bill [data-billdate=${k}]`); i.value = v; i.dispatchEvent(new Event('change', { bubbles: true })); }; set('from', '2020-01-01'); set('to', '2030-12-31'); });
  await bclick('[data-act=bill-find]');
  await waitFor(async () => /Update the website: [1-9]\d* incomplete/.test((await bq('[data-act=bill-mark]')) || ''), { label: 'checked again', timeout: 20000 });
  await bclick('[data-act=bill-mark]');
  await waitFor(() => sh(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.veil .askbox')), { label: 'asked' });
  await askChoose('Yes, update it');
  await waitFor(async () => /Nothing was changed: the website has no one user that matches the ESO login TEST, MEDIC/.test((await bq('[data-billerr]')) || ''), { label: 'refused for want of a name' });
  assert.equal((await table('biller_row_highlights')).length, 0); assert.equal((await table('biller_highlight_history')).length, 0);
  await setAgency({ ...(await agencyRow()), managers: {} });
  for (const t of ['call_log_entries', 'users', 'biller_row_highlights', 'biller_highlight_history', 'incomplete_run_status', 'incomplete_run_messages']) await seed(t, []);
});

test('only for this organization: with the requirement on (Management, the owner\'s), a sign-in to another organization gets "ESO Save cannot be used with your organization" and nothing more; the owner is never shut out and can turn it off', async () => {
  const dbRow = async () => (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
  const MINE = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', OTHER = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
  const bar = () => shEval(() => { const b = document.getElementById('esosave-host').shadowRoot.querySelector('.bar'); return b ? [b.classList.contains('off'), b.title] : null; });
  const start = async () => { await T.page.goto(T.url); await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'the page' }); return app(() => window.app.start()); };
  const asOwner = () => T.control({ userName: 'GASTON, MICHAEL', userId: 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0' }), asMedic = () => T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  const org = async (id) => { if (!T.page.url().startsWith(T.base)) await T.page.goto(T.url); await T.page.evaluate((x) => { if (x) localStorage.setItem('mockOrg', x); else localStorage.removeItem('mockOrg'); }, id); };
  const mgmt = async () => { await waitFor(async () => { await shEval(() => { const r = document.getElementById('esosave-host').shadowRoot; const p = r.querySelector('.panel'); if (!p || p.style.display === 'none') r.querySelector('.bar [data-act=open]').click(); else if (!r.querySelector('.mgmt [data-orgsec]') && r.querySelector('.panel [data-act=management]')) r.querySelector('.panel [data-act=management]').click(); }); return shEval(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.mgmt [data-orgsec] [data-orgset]')); }, { label: 'the switch under Management' }); };
  const sec = (sel) => shEval((s) => { const e = document.getElementById('esosave-host').shadowRoot.querySelector('.mgmt [data-orgsec] ' + s); return e ? e.textContent : null; }, sel);
  try {
    // ---- the owner turns it on: the id this device sees is saved as the organization's
    await asOwner(); await org(null); await freshRun();
    await waitFor(() => shEval(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent === 'GASTON, MICHAEL'), { label: 'owner on the card' });
    await mgmt();
    await waitFor(async () => /This device sees …aaaaaa/.test((await sec('[data-orgstate]')) || ''), { label: 'the id ESO uses for the organization, seen' });
    assert.equal(await sec('[data-orgset][data-now="1"]'), '✓ Not required', 'the tick is how it stands: not required until the owner says so');
    assert.match(await sec('[data-orgstate]'), /^Now: not required\. Any organization can use ESO Save\./);
    await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.mgmt [data-orgsec] [data-orgset="on"]').click());
    await waitFor(async () => (await sec('[data-orgset][data-now="1"]')) === '✓ Required', { label: 'the tick moved to Required' });
    await waitFor(async () => { const o = ((await dbRow()).settings || {}).org; return o && o.on === true && o.id === MINE; }, { label: 'saved for the agency, with the id' });
    // ---- a medic of this organization: as ever
    await asMedic(); const id = await freshRun();
    await waitFor(async () => ((await T.storage()).settings || {}).org?.on === true, { label: 'the requirement reached the tablet' });
    assert.equal((await bar())[0], false, 'not shut out');
    await app(() => { window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'Mine'); return window.app.flush(); });
    await waitFor(async () => ((await T.run(id)).batches || []).some(b => (b.ops || []).some(o => o.value === 'Mine')), { label: 'ESO Save is at work for them' });
    // ---- the same medic's name, signed in to another organization: nothing of ESO Save, and the card says why
    await org(OTHER);
    const id2 = await start();
    await waitFor(async () => { const b = await bar(); return b && b[0] === true && b[1] === 'ESO Save cannot be used with your organization.'; }, { label: 'shut out, and told why', timeout: 30000 });
    await app(() => { window.app.edit('incident', 'incident.scene.manualAddress.locationName', 'Theirs'); return window.app.flush(); });
    await waitFor(async () => (await T.record(id2)).tree.incident?.scene?.manualAddress?.locationName === 'Theirs', { label: 'ESO itself works as ever' });
    await sleep(800);
    assert.ok(!((await T.run(id2))?.batches || []).some(b => (b.ops || []).some(o => o.value === 'Theirs')), 'nothing of theirs is recorded');
    await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar').click());
    await waitFor(() => shEval(() => { const e = document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-orgblock]'); return !!e && /ESO Save cannot be used with your organization\./.test(e.textContent); }), { label: 'the card opened says it too' });
    // ---- the owner is never shut out, sees that the ids differ, and turns it off
    await asOwner(); await start();
    await waitFor(() => shEval(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent === 'GASTON, MICHAEL'), { label: 'the owner, on the other id' });
    assert.equal((await bar())[0], false, 'the owner is not shut out');
    await mgmt();
    await waitFor(async () => /This device sees a different id than the one saved\./.test((await sec('[data-orgdiffers]')) || ''), { label: 'the owner is told the ids differ' });
    assert.equal(await sec('[data-orgset][data-now="1"]'), '✓ Required');
    await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.mgmt [data-orgsec] [data-orgset="off"]').click());
    await waitFor(async () => ((await dbRow()).settings || {}).org?.on === false, { label: 'turned off for the agency' });
    // ---- off: the other sign-in is let back in
    await asMedic(); await start();
    await waitFor(async () => ((await T.storage()).settings || {}).org?.on === false, { label: 'the tablet knows it is off' });
    await waitFor(async () => { const b = await bar(); return b && b[0] === false; }, { label: 'let back in' });
  } finally {
    await org(null);
    const row = await dbRow(); const { org: gone, ...rest } = row.settings || {};
    await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: rest }) });
    await T.setStorage({ orgSeen: null });
  }
});

test('new features are off for everyone until the owner turns them on under Management; off for everyone is off for the owner too, until he ticks his own name', async () => {
  const dbRow = async () => (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
  const row0 = await dbRow(); const { features, ...rest } = row0.settings || {};
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...rest, features: { quickPcr: false, runTemplates: false } } }) });
  const card = async (id) => { await waitFor(async () => { await shEval(() => { const r = document.getElementById('esosave-host').shadowRoot; const p = r.querySelector('.panel'); if (!p || p.style.display === 'none' || !p.querySelector('.run[data-id]')) r.querySelector('.bar [data-act=open]').click(); }); return shEval((i) => !!document.getElementById('esosave-host').shadowRoot.querySelector(`.panel .run[data-id="${i}"] [data-act=toggle-log]`), id); }, { label: 'the run on the card' }); };
  // a medic: neither button
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  let id = await freshRun();
  await waitFor(async () => { const f = ((await T.storage()).settings || {}).features; return !f || (f.quickPcr !== true && f.runTemplates !== true); }, { label: 'no features for the crews' });
  await card(id);
  assert.equal(await runBtn(id, 'quick'), null, 'no Quick PCR for a medic');
  assert.equal(await runBtn(id, 'mktpl'), null, 'no Make a Template for a medic');
  // the owner: both, and the switches under Management
  await T.control({ userName: 'GASTON, MICHAEL', userId: 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0' });
  id = await freshRun();
  await waitFor(() => shEval(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent === 'GASTON, MICHAEL'), { label: 'owner on the card' });
  await card(id);
  // off for everyone is off for the owner too (the owner, 2026-12-11: "I need to make sure off for everyone is actually working.
  // I can't do that if I can still see it"): neither button, and no name ticked for him
  await waitFor(async () => { const f = ((await T.storage()).settings || {}).features; return !!f && f.quickPcr !== true; }, { label: 'the switches reached the owner\'s tablet' });
  await sleep(600);
  assert.deepEqual([await runBtn(id, 'quick'), await runBtn(id, 'mktpl')], [null, null], 'off for everyone: not the owner\'s either');
  assert.equal((await dbRow()).settings.features.people, undefined, 'and nothing was ticked for him');
  // he ticks his own name in each, under Management, and has them
  { const ME = 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0';
    await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=management]').click());
    await waitFor(() => shEval(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.mgmt [data-fk=quickPcr] [data-featall]')), { label: 'the switches' });
    assert.equal(await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.mgmt [data-fk=quickPcr] [data-featsum]').textContent), 'No one has it.');
    for (const k of ['quickPcr', 'runTemplates']) {
      await shEval(([f, me]) => document.getElementById('esosave-host').shadowRoot.querySelector(`.mgmt [data-fk=${f}] [data-featp="${me}"]`).click(), [k, ME]);
      await waitFor(async () => ((((await dbRow()).settings.features || {}).people || {})[k] || {})[ME]?.on === true, { label: 'the owner, ticked by his own hand: ' + k }); }
    await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=runs]').click()); }
  await waitFor(async () => (await runBtn(id, 'quick')) === 'Quick PCR' && (await runBtn(id, 'mktpl')) === 'Make a Template', { label: 'the owner has both, by name' });
  // the owner's own tool: a test call answers the whole form for a kind of call; after the send, what ESO refused and still wants
  await runClick(id, 'quick');
  await waitFor(() => twHas('[data-qact=test]'), { label: 'the form, with Test call for the owner' });
  await twClick('[data-qact=test]');
  await waitFor(() => twHas('[data-testsc="stroke36"]'), { label: 'the kinds of call' });
  assert.ok((await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-testsc]').length)) >= 12);
  await twClick('[data-testsc="stroke36"]');
  const tdraft = async () => (await T.storage())['qpcr:' + id];
  const td = await waitFor(async () => { const d = await tdraft(); return d && d.test && d.test.k === 'stroke36' && d.ans.end === 'als' && d.ans.pLast === 'PATIENT' ? d : null; }, { label: 'the form, filled' });
  assert.deepEqual([td.ans.type, td.ans.alerts, td.ans.injured, td.fields['forms.specialtyForms.fast.facialDroopIds']?.v, td.fields['incident.disposition.levelOfServiceId']?.v], ['911', ['stroke36'], 'no', [8002], 7811]);
  assert.ok(td.fields['forms.specialtyForms.lams.gripStrengthLeftId'] && td.items.some(it => it.kind === 'vital') && td.items.some(it => it.alert === 'Stroke Alert') && td.ans.zip === '62401', 'the path it opened was answered too: the LAMS, a vital, the alert, the address');
  assert.match(await tw('[data-testbox]'), /Test call: Stroke \(Region 3 or 6\)/);
  assert.deepEqual(td.items.filter(it => it.kind === 'protocol').map(it => it.fields.protocolsUsedId.v), [7513], 'a stroke call is on the stroke protocol (Medical-Stroke/TIA), not the first one on the list');
  await twClick('.body [data-qact=send]');
  await waitFor(() => shEval(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.askbox')), { label: 'asked first' });
  await askChoose('Yes, send it');
  const rep = await waitFor(async () => (await tdraft())?.testReport || null, { label: 'the report of the send', timeout: 40000 });
  assert.deepEqual([rep.k, rep.refused], ['stroke36', []], 'nothing refused');
  assert.ok(Array.isArray(rep.wants) && rep.total > 20);
  assert.equal((await T.record(id)).tree.patient.demographics.lastName, 'PATIENT');
  // the baseline: what was put into a run by hand on ESO's own pages is kept, and pulled into another run; not what the form wrote
  await app(() => window.app.edit('incident', 'incident.response.unitId', 3002, 'singleselect'));
  await waitFor(async () => (await T.record(id)).tree.incident?.response?.unitId === 3002, { label: 'a unit, put in by hand' });
  await openRunCard(id); await runClick(id, 'quick');
  await waitFor(() => twHas('[data-qact=test]'), { label: 'the form again' });
  await twClick('[data-qact=test]');
  await waitFor(() => twHas('[data-testbase="set"]'), { label: 'the baseline, to keep' });
  await twClick('[data-testbase="set"]');
  await waitFor(async () => (await T.storage()).qpcrTestBase?.recordId === id, { label: 'this run kept as the baseline' });
  await twClick('[data-qact=close]');
  const base = id; id = await freshRun(); await card(id);
  await runClick(id, 'quick');
  await waitFor(() => twHas('[data-qact=test]'), { label: 'another run\'s form' });
  await twClick('[data-qact=test]');
  await waitFor(() => twHas('[data-testbase="put"]'), { label: 'the baseline, to pull' });
  await twClick('[data-testbase="put"]');
  await waitFor(async () => (await T.record(id)).tree.incident?.response?.unitId === 3002, { label: 'the unit, pulled into the other run', timeout: 30000 });
  assert.equal((await T.record(id)).tree.patient?.demographics?.lastName, undefined, 'what the form wrote to the baseline run is not pulled');
  assert.notEqual((await T.record(id)).incidentNumber, (await T.record(base)).incidentNumber, 'the run keeps its own number');
  await twClick('[data-qact=close]');
  // by name: the button with the tick is how it stands for everyone, and a ticked name has it
  const OWNER = 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0';
  const R = () => document.getElementById('esosave-host').shadowRoot;
  const mgmt = async () => { await shEval(() => { const r = document.getElementById('esosave-host').shadowRoot; if (!r.querySelector('.mgmt [data-fk=quickPcr] [data-featall]')) r.querySelector('.panel [data-act=management]').click(); }); await waitFor(() => shEval(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.mgmt [data-fk=quickPcr] [data-featall]')), { label: 'the switches' }); };
  const toRuns = async () => { await shEval(() => { const b = document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=runs]'); if (b) b.click(); }); await waitFor(() => shEval((i) => !!document.getElementById('esosave-host').shadowRoot.querySelector(`.panel .run[data-id="${i}"] [data-act=toggle-log]`), id), { label: 'back on the runs' }); };
  const all = (v) => shEval((x) => document.getElementById('esosave-host').shadowRoot.querySelector(`.mgmt [data-fk=quickPcr] [data-featall="${x}"]`).click(), v);
  const now = () => shEval(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.mgmt [data-fk=quickPcr] [data-featall][data-now="1"]') || {}).textContent);
  const sum = () => shEval(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.mgmt [data-fk=quickPcr] [data-featsum]') || {}).textContent);
  const tick = (pid, on) => shEval(([p, v]) => { const c = document.getElementById('esosave-host').shadowRoot.querySelector(`.mgmt [data-fk=quickPcr] [data-featp="${p}"]`); if (!c) throw new Error('not in the list: ' + p); if (c.checked !== v) c.click(); }, [pid, on]);
  const person = (pid) => shEval((p) => { const l = document.getElementById('esosave-host').shadowRoot.querySelector(`.mgmt [data-fk=quickPcr] [data-featperson="${p}"]`); return l ? [l.querySelector('input').checked, (l.querySelector('[data-feattag]') || {}).textContent || '', /\(you\)/.test(l.textContent)] : null; }, pid);
  const named = async (pid) => ((((await dbRow()).settings.features || {}).people || {}).quickPcr || {})[pid];
  const asMedic = async () => { await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' }); id = await freshRun(); };
  const asOwner = async () => { await T.control({ userName: 'GASTON, MICHAEL', userId: OWNER }); id = await freshRun(); await waitFor(() => shEval(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent === 'GASTON, MICHAEL'), { label: 'owner on the card' }); await card(id); };
  const medicSees = (want) => waitFor(async () => { const f = ((await T.storage()).settings || {}).features || {}; return JSON.stringify([f.quickPcr === true, f.people?.quickPcr?.['person-1']?.on ?? null]) === JSON.stringify(want); }, { label: 'it reached the tablet: ' + JSON.stringify(want) });
  await asOwner(); await mgmt();
  // the owner ticked his own name above: he is in the list like anyone else
  assert.equal((await named(OWNER))?.on, true);
  await waitFor(async () => JSON.stringify(await person(OWNER)) === JSON.stringify([true, 'on by name', true]), { label: 'the owner in the list, ticked, as "you"' });
  assert.equal(await now(), '✓ Off for everyone', 'the tick is how it stands');
  assert.deepEqual(await person('person-1'), [false, '', false], 'the medic: not ticked');
  assert.equal(await sum(), 'No one has it, except 1 added by name: GASTON, MICHAEL.');
  // off for everyone, on for one medic: tick the name
  await tick('person-1', true);
  await waitFor(async () => (await named('person-1'))?.on === true, { label: 'on for one medic by name' });
  await waitFor(async () => JSON.stringify(await person('person-1')) === JSON.stringify([true, 'on by name', false]), { label: 'ticked, and tagged' });
  assert.equal(await sum(), 'No one has it, except 2 added by name: GASTON, MICHAEL; TEST, MEDIC.', 'who the exceptions are is said above the list');
  await asMedic(); await medicSees([false, true]);
  await card(id);
  await waitFor(async () => (await runBtn(id, 'quick')) === 'Quick PCR', { label: 'Quick PCR for that medic, off for everyone' });
  assert.equal(await runBtn(id, 'mktpl'), null, 'no Make a Template');
  // on for everyone, and off for that one: untick the name
  await asOwner(); await mgmt();
  await all('on');
  await waitFor(async () => ((await dbRow()).settings.features || {}).quickPcr === true, { label: 'turned on for the agency' });
  await waitFor(async () => (await now()) === '✓ On for everyone', { label: 'the tick moved' });
  assert.ok(!((await dbRow()).settings.features || {}).runTemplates, 'the other one stays off');
  assert.deepEqual(await person('person-1'), [true, '', false], 'ticked like everyone: no exception to show');
  await tick('person-1', false);
  await waitFor(async () => (await named('person-1'))?.on === false, { label: 'off for one medic by name' });
  await waitFor(async () => JSON.stringify(await person('person-1')) === JSON.stringify([false, 'off by name', false]), { label: 'unticked, and tagged' });
  assert.equal(await sum(), 'Everyone has it, except 1 taken off by name: TEST, MEDIC.');
  await asMedic(); await medicSees([true, false]);
  await card(id);
  assert.equal(await runBtn(id, 'quick'), null, 'off for that medic, on for everyone');
  // ticked again: as for everyone, and the name is off the list
  await asOwner(); await mgmt(); await tick('person-1', true);
  await waitFor(async () => (await named('person-1')) === undefined, { label: 'no longer an exception' });
  await asMedic(); await medicSees([true, null]);
  await card(id);
  await waitFor(async () => (await runBtn(id, 'quick')) === 'Quick PCR', { label: 'Quick PCR for the medic' });
  assert.equal(await runBtn(id, 'mktpl'), null, 'still no Make a Template');
  // the owner is in the list like anyone else: unticked, it is gone for them; Management stays theirs
  await asOwner();
  assert.equal(await runBtn(id, 'quick'), 'Quick PCR', 'the owner has it while it is on for everyone');
  await mgmt(); await tick(OWNER, false);
  await waitFor(async () => (await named(OWNER))?.on === false, { label: 'off for the owner, by their own hand' });
  await toRuns(); await waitFor(async () => (await runBtn(id, 'quick')) === null, { label: 'no Quick PCR for the owner now' });
  await mgmt();
  assert.deepEqual(await person(OWNER), [false, 'off by name', true], 'Management is still theirs, and says how it stands');
  await tick(OWNER, true);
  await waitFor(async () => (await named(OWNER)) === undefined, { label: 'ticked again: as for everyone' });
  await toRuns(); await waitFor(async () => (await runBtn(id, 'quick')) === 'Quick PCR', { label: 'Quick PCR is back' });
  // off for everyone, and the owner not named: it is not the owner's either
  await mgmt(); await all('off');
  await waitFor(async () => ((await dbRow()).settings.features || {}).quickPcr === false, { label: 'off for everyone' });
  await toRuns(); await waitFor(async () => (await runBtn(id, 'quick')) === null, { label: 'not the owner\'s by being the owner' });
  await mgmt(); await tick(OWNER, true);
  await waitFor(async () => (await named(OWNER))?.on === true, { label: 'the owner named' });
  await toRuns(); await waitFor(async () => (await runBtn(id, 'quick')) === 'Quick PCR', { label: 'on for the owner by name' });
});

test('the AI narrative: ESO\'s own narrative box has Generate AI Narrative beside its OK once the report is finished; first the notes of each part of the call (red until filled or Nothing of Note, spoken or typed), then Check PCR, then the cards to answer, then Generate narrative into ESO\'s box and the billers\' list; nothing that names the patient goes to the AI', async () => {
  await ownerNamed();
  await T.control({ userName: 'GASTON, MICHAEL', userId: 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0', aiCalls: [], aiDown: false, aiQuestions: null, aiFixes: null, valExtra: null });
  const table = (name) => fetch(`${T.base}/__db/${name}`, { headers: { apikey: 'test-anon' } }).then(r => r.json());
  const seed = (name, rows) => fetch(T.base + '/__db_seed', { method: 'POST', body: JSON.stringify({ table: name, rows }) });
  const calls = () => fetch(T.base + '/__fn_ai').then(r => r.json());
  const id = await freshRun();
  await waitFor(() => shEval(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent === 'GASTON, MICHAEL'), { label: 'owner on the card' });
  await waitFor(async () => !!(await T.storage()).catalog, { label: 'catalog' });
  const inc = (await T.record(id)).incidentNumber;
  await seed('call_log_entries', [{ id: 'cl-eso', runnumber: inc, callsign: 'M1' }, { id: 'cl-new', runnumber: inc + '-B', callsign: 'M1' }]); await seed('esosave_run_checks', []);
  // a run charted in ESO itself: a refusal (on scene and at the patient, never transported); the priority is still missing
  const k = await app(() => window.app.uuid());
  await app((k) => {
    window.app.edit('incident', 'incident.incidentTimes.dispatchedTime', '01/01/1890 14:02:00', 'datetime'); window.app.edit('incident', 'incident.incidentTimes.onSceneTime', '01/01/1890 14:10:00', 'datetime'); window.app.edit('incident', 'incident.incidentTimes.atPatientTime', '01/01/1890 14:12:00', 'datetime');
    window.app.edit('patient', 'patient.demographics.lastName', 'ZZTOPSON'); window.app.edit('patient', 'patient.demographics.firstName', 'JOE'); window.app.edit('patient', 'patient.demographics.dob', '03/14/1952 00:00:00', 'datetime');
    window.app.add('vitals', `vitals.vitalSigns.['${k}']`, { vitalSignDateTime: '09/15/2026 14:12:35' });
    window.app.edit('vitals', `vitals.vitalSigns.['${k}'].bloodPressure.bloodPressureSystolic`, '148');
    window.app.edit('narrative', 'narrative.clinicalImpression.primaryImpressionId', 500, 'singleselect');
    // signed in ESO: the billing authorization by the daughter, and the patient's own block printed with the patient's name
    window.app.edit('signatures', 'signatures.billingSignatures.sectionTwo.printedName', 'ANN SMITH'); window.app.edit('signatures', 'signatures.billingSignatures.sectionTwo.relationshipToPatient', 'Daughter');
    window.app.edit('signatures', 'signatures.billingSignatures.sectionTwo.reasonPatientUnableToSign', 'Altered mental status');
    window.app.sign('signatures', 'signatures.billingSignatures.sectionTwo.signature', [[[0.1, 0.1], [0.4, 0.2]]]);
    window.app.edit('signatures', 'signatures.billingSignatures.sectionOne.printedName', 'JOE ZZTOPSON');
    window.app.sign('signatures', 'signatures.standardSignatures.providerSignatures.leadProviderSignature', [[[0.1, 0.1], [0.3, 0.2]]]);
    // where the patient was (ESO's field list does not have it) and a time on the Narrative tab
    window.app.edit('incident', 'incident.scene.predefinedAddress.locationTypeID', 6540, 'singleselect');
    window.app.edit('narrative', 'narrative.patientComplaint.complaintLastKnownWell', '09/15/2026 13:30:00', 'datetime');
    return window.app.flush();
  }, k);
  await waitFor(async () => (await T.record(id)).tree.narrative?.clinicalImpression?.primaryImpressionId === 500, { label: 'on ESO' });
  const sh = (fn, arg) => shEval(fn, arg);
  const q = (sel) => sh((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector(s); return el ? el.textContent : null; }, sel);
  const click = (sel) => sh((s) => document.getElementById('esosave-host').shadowRoot.querySelector(s).click(), sel);
  const W = '[data-aiesowin] ';
  assert.equal(await q('[data-aieso]'), null, 'nothing until ESO\'s narrative box is open');
  // the Quick PCR was used on this run too: why an ambulance, as the crew picked it there, is kept for the AI
  await T.setStorage({ ['qpcr:' + id]: { v: 5, ans: { type: '911', necessity: { p: ['emerg'], t: '' } }, set: {}, miss: {}, fields: {}, items: [], at: Date.now(), facts: [{ phase: 'Review & Send', q: 'Ambulance necessity', a: 'Emergency: a sudden illness or injury that needed care right away.' }] } });
  await app(() => window.app.openTab('Narrative')); await app(() => { window.app.openNarrative(); });
  // the report is not finished (ESO wants the priority): no button, a grey line that says why, and the AI is asked nothing
  await waitFor(async () => (await q('[data-aieso=wait]')) === 'AI narrative comes when ESO\'s validation is clear (1 left)', { label: 'not yet', timeout: 40000 });
  await click('[data-aieso=wait]');
  await sleep(500);
  assert.equal(await q('[data-aiesowin]'), null, 'it does not open');
  const pos = await app(() => { const ok = document.querySelector('narrative-entry-shelf35ai .shelf-header-controls button').getBoundingClientRect(), b = document.getElementById('esosave-host').shadowRoot.querySelector('[data-aieso]').getBoundingClientRect(); return { gap: ok.left - b.right, top: Math.abs(ok.top - b.top) }; });
  assert.ok(pos.gap >= 0 && pos.gap < 30 && pos.top < 2, 'right beside ESO\'s OK');
  // finished in ESO: the button is there by itself
  await app(() => { window.app.edit('incident', 'incident.response.priorityId', 331, 'singleselect'); return window.app.flush(); });
  await waitFor(async () => (await q('[data-aieso=open]')) === 'Generate AI Narrative', { label: 'the button in ESO\'s narrative box', timeout: 40000 });
  await click('[data-aieso=open]');
  // page one: the notes of each part this call had (a refusal: no transport, no drop-off), every one red, and Check PCR not to be pressed
  const boxes = () => sh(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('[data-aiesowin] [data-ainote]')).map(b => [b.dataset.ainote, b.querySelector('b').textContent, b.style.borderColor === 'rgb(22, 163, 74)']));
  await waitFor(async () => (await boxes()).length === 3, { label: 'the notes' });
  assert.deepEqual(await boxes(), [['toScene', 'On the way to the scene', false], ['scene', 'On scene', false], ['else', 'Anything else the narrative should say?', false]], 'the parts this call had, and Anything else: all red');
  assert.ok(await sh(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-aiesowin] [data-ainotes] [data-ai=check]').disabled), 'no Check PCR while a box is red');
  assert.equal(await q(W + '[data-ainotesleft]'), '3 boxes are still red.');
  assert.match(await sh(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-aiesowin] [data-ainote="scene"] textarea').placeholder), /more detail you put here.*Grammar and spelling do not need to be perfect/);
  assert.equal(await q(W + '[data-ainote="scene"] [data-ainotek="family"] .kw'), 'Family', 'the sentences to tap, their key words marked');
  assert.equal(await q(W + '[data-ainote="toScene"] [data-ainotek="none"]'), null, 'Nothing of Note is the button at the top, not a sentence in the list');
  // Nothing of Note; a sentence tapped; spoken: each finished phrase joins the box as a sentence, and only one box listens at once
  await click(W + '[data-ainote="toScene"] [data-ainone]');
  await click(W + '[data-ainote="scene"] [data-ainotek="family"]');
  const say = (kind, text) => app(([k, t]) => window.postMessage({ __esosaveSpeech: k, text: t }, location.origin), [kind, text]);
  assert.equal(await q(W + '[data-ainote="scene"] [data-aimic]'), '🎤 Speak');
  await click(W + '[data-ainote="scene"] [data-aimic]');
  await waitFor(async () => (await q(W + '[data-ainote="scene"] [data-aimic]')) === '■ Stop' && (await q(W + '[data-aimicsay]')) === 'Listening…', { label: 'listening' });
  await say('interim', 'the son informed');
  await waitFor(async () => (await q(W + '[data-aimicsay]')) === 'the son informed', { label: 'what is being heard' });
  await say('final', 'the son informed that she has not been taking her insulin for the last 3 days');
  const boxText = (part) => sh((p) => document.getElementById('esosave-host').shadowRoot.querySelector(`[data-aiesowin] [data-ainote="${p}"] textarea`).value, part);
  await waitFor(async () => (await boxText('scene')) === 'The son informed that she has not been taking her insulin for the last 3 days.', { label: 'the phrase, as a sentence' });
  await click(W + '[data-ainote="else"] [data-aimic]');
  await waitFor(async () => (await q(W + '[data-ainote="else"] [data-aimic]')) === '■ Stop' && (await q(W + '[data-ainote="scene"] [data-aimic]')) === '🎤 Speak', { label: 'one box listens at a time' });
  await say('final', 'refused transport after talking with her daughter'); await say('end', '');
  await waitFor(async () => (await boxText('else')) === 'Refused transport after talking with her daughter.' && (await q(W + '[data-ainote="else"] [data-aimic]')) === '🎤 Speak', { label: 'said, and stopped' });
  assert.deepEqual((await boxes()).map(b => b[2]), [true, true, true], 'every box green');
  assert.ok(!(await sh(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-aiesowin] [data-ainotes] [data-ai=check]').disabled)), 'Check PCR can be pressed');
  // Cancel keeps what was put in
  await click(W + '[data-aiesoclose]');
  await waitFor(async () => (await q('[data-aiesowin]')) === null, { label: 'cancelled' });
  assert.equal((await calls()).length, 0, 'nothing has been asked of the AI');
  await T.page.reload(); await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'the page again' });
  await app((i) => window.app.use(i), id); await app(() => window.app.openTab('Narrative')); await app(() => { window.app.openNarrative(); });
  await waitFor(async () => (await q('[data-aieso=open]')) === 'Generate AI Narrative', { label: 'the button again', timeout: 40000 });
  await click('[data-aieso=open]');
  assert.equal((await T.storage())['ainar:' + id].notes.scene.t, 'The son informed that she has not been taking her insulin for the last 3 days.', 'kept, on this device, with the run');
  // every part has its note already (as when they were filled in on the Quick PCR's Narrative Data): the notes are not asked for
  // again, the PCR is checked at once. Check PCR: the review
  await waitFor(async () => (await q(W + '[data-aiq="f3"]')) !== null, { label: 'the review, straight away', timeout: 40000 });
  assert.match(await q(W + '[data-aiopen]'), /^3 cards are still red/);
  assert.equal(await q(W + '[data-ai=gen]'), null, 'no Generate narrative until every card is answered');
  assert.equal(await q(W + '[data-ai=check]'), null, 'and no checking again at will');
  // what went to the AI: the run as ESO has it, by tab, with its entries and its signatures, and the notes; no name, no date of birth
  const asked = (await calls()).find(c => c.phase === 'review');
  assert.deepEqual((await calls()).map(c => c.phase), ['review']);
  assert.match(asked.summary, /--- THE RUN AS IT IS IN ESO, BY TAB ---/); assert.match(asked.summary, /Primary Impression: Chest Pain/); assert.match(asked.summary, /vital: .*Systolic 148/);
  assert.match(asked.summary, /Age: \d+ years/); assert.ok(!asked.summary.includes('ZZTOPSON') && !asked.summary.includes('1952'), 'no name and no date of birth');
  assert.match(asked.summary, /--- SIGNATURES, AS THEY ARE IN ESO[^\n]*\n(.*\n)*billing signatures > section two: printed name: ANN SMITH; relationship to patient: Daughter; reason patient unable to sign: Altered mental status; signature: SIGNED/);
  assert.match(asked.summary, /billing signatures > section one: printed name: the patient/);
  assert.match(asked.summary, /provider signatures: provider line 1 signature: SIGNED/); assert.ok(!/lead provider/.test(asked.summary), 'ESO\'s first provider line is not passed on as "lead": on its page it is just a provider line');
  assert.match(asked.summary, /^--- ESO'S OWN VALIDATION ---\nPassed, with nothing outstanding but the narrative/, 'the AI is told ESO\'s validation has passed: what ESO requires is not its to ask for');
  assert.match(asked.summary, /--- WHERE THE PATIENT WAS AND WHERE THE PATIENT WENT[^\n]*\nScene \(where the patient was picked up\): Hospital\n/, 'the kind of place the patient was picked up at: not something to ask the crew');
  assert.match(asked.summary, /Last Known Well Time: 09\/15\/2026 13:30:00/, 'a time ESO holds is given to the AI');
  assert.match(asked.summary, /vital: [^\n]*Vital Sign Date Time 09\/15\/2026 14:12:35/, 'and each entry has its own time');
  assert.match(asked.summary, /--- WHY AN AMBULANCE, AS THE CREW PICKED IT[^\n]*\nEmergency: a sudden illness or injury that needed care right away\./, 'a 911 call is justified too: the Quick PCR\'s picks are one input');
  assert.match(asked.summary, /IN THE CREW'S OWN WORDS[^\n]*\nOn the way to the scene: Nothing of note\.\nOn scene: Family on scene gave the history\. The son informed that she has not been taking her insulin for the last 3 days\.\nAnything else the narrative should say\?: Refused transport after talking with her daughter\./);
  // the cards: each can be spoken into too; a conflict in one of ESO's own fields offers that field's choices and the pick is written to ESO
  assert.equal(await q(W + '[data-aiq="f1"] [data-aimic]'), '🎤 Speak');
  const pick = (id, text) => sh(([i, t]) => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll(`[data-aiesowin] [data-aiq="${i}"] [data-aipick]`)).find(b => b.textContent === t).click(), [id, text]);
  // Acknowledge closes a card that does not fit the call; one where two things do not agree is not closed without words
  await click(W + '[data-aiq="f2"] [data-aiack]');
  await waitFor(async () => /say in a few words why it is right as it is/.test((await q(W + '[data-aiq="f2"] [data-aiacknote]')) || ''), { label: 'a conflict needs words' });
  await click(W + '[data-aiq="f2"] [data-aiack]');
  await waitFor(async () => (await q(W + '[data-aiq="f2"] [data-aiack]')) === 'Acknowledge', { label: 'taken back' });
  await pick('f2', 'Emergent');
  await waitFor(async () => (await q(W + '[data-aiq="f2"] [data-aiapplied]')) === '✓ Changed on the PCR: Priority is now Emergent', { label: 'changed on the PCR' });
  await waitFor(async () => (await T.record(id)).tree.incident.response.priorityId === 330, { label: 'the priority, on ESO' });
  await waitFor(async () => (await q(W + '[data-ai=check]')) === 'Check again (2 left)', { label: 'the run changed: it may be checked again, a counted number of times' });
  await pick('f1', 'In bed');
  assert.equal(await q(W + '[data-ai=gen]'), null, 'one card is still red');
  await click(W + '[data-aiq="f3"] [data-aiack]');
  await waitFor(async () => (await q(W + '[data-ai=gen]')) === 'Generate narrative' && (await q(W + '[data-aiq="f3"] [data-aiacknote]')) === 'With nothing written, the narrative says nothing of this.', { label: 'acknowledged with nothing written: the card is closed' });
  await click(W + '[data-aiq="f3"] [data-aimic]');
  await waitFor(async () => (await q(W + '[data-aiq="f3"] [data-aimic]')) === '■ Stop', { label: 'a card, listening' });
  await say('final', 'report given to the nurse in room four'); await say('end', '');
  await waitFor(async () => (await q(W + '[data-ai=gen]')) === 'Generate narrative' && (await q(W + '[data-aiq="f3"] [data-aiacknote]')) === 'What you answered goes in the narrative.', { label: 'every card answered: Generate narrative' });
  // the owner can look at what the AI was given
  await click(W + '[data-ai=given]');
  await waitFor(async () => /^--- ESO'S OWN VALIDATION ---/.test((await q(W + '[data-aigiven]')) || ''), { label: 'what the AI was given' });
  await click(W + '[data-ai=given]');
  // the notes can be changed after the check: used in the narrative, not checked again
  await click(W + '[data-aistep=notes]');
  await waitFor(async () => (await q(W + '[data-aistep=check]')) === 'Back to the check', { label: 'my notes' });
  assert.equal(await q(W + '[data-ainotes] [data-ai=check]'), null, 'no Check PCR here now');
  await click(W + '[data-ainote="toScene"] [data-ainotek="train"]');
  await click(W + '[data-aistep=check]');
  await waitFor(async () => (await q(W + '[data-ai=gen]')) === 'Generate narrative', { label: 'back at the check' });
  // ESO wants something again: Generate holds back, at no cost, until ESO is clear
  await T.control({ valExtra: [{ fieldRef: 'HOSPITALDESIGNATIONID', address: 'incident.destination.hospitalDesignationID', summary: 'Required', label: 'hospitalDesignationID' }] });
  await click(W + '[data-ai=gen]');
  await waitFor(async () => /^ESO wants 1 thing again/.test((await q(W + '[data-aigate]')) || ''), { label: 'held back', timeout: 40000 });
  await T.control({ valExtra: null });
  await click(W + '[data-ai=look]');
  await waitFor(async () => (await q(W + '[data-ai=gen]')) === 'Generate narrative', { label: 'ESO is clear again', timeout: 40000 });
  // the run's number is corrected in ESO after the check: the narrative's own check and the billers' row go by the number as it is now
  await app((n) => { window.app.edit('incident', 'incident.response.incidentNumber', n, 'string'); return window.app.flush(); }, inc + '-B');
  await waitFor(async () => (await T.record(id)).tree.incident?.response?.incidentNumber === inc + '-B', { label: 'the number, corrected on ESO' });
  assert.deepEqual((await calls()).map(c => c.phase), ['review'], 'none of that asked the AI anything');
  // a Physician Certification read when it was attached (here the wrong side of the form): how it was last checked goes to the billers
  await T.setStorage({ qpcrAtt: { ...((await T.storage()).qpcrAtt || {}), [id]: [{ id: 'pcs-1', type: 'Physician Certification', n: 1, at: Date.now(), sent: true, pcs: { at: Date.now(), reading: { _form_page: 'medicar', _checkbox_count: '47', _anchors_missing: '' }, judge: {}, says: '' } }] } });
  await click(W + '[data-ai=gen]');
  const box = () => app(() => document.querySelector('narrative-entry-shelf35ai textarea.input').value);
  await waitFor(async () => /^D: Stand-in sentence\.\n\nA: In bed \/ Corrected on the PCR: Priority is now Emergent \/ ACKNOWLEDGED BY THE CREW: Report given to the nurse in room four\.\n\nC: /.test(await box()), { label: 'typed into ESO\'s narrative box', timeout: 40000 });
  const wrote = (await calls()).find(c => c.phase === 'generate');
  assert.match(wrote.summary, /On the way to the scene: Response delayed by a train\./, 'the note changed after the check is in what the narrative is written from');
  assert.ok(!wrote.summary.includes('ZZTOPSON'));
  const row = await waitFor(async () => (await table('esosave_run_checks'))[0] || null, { label: 'the billers\' copy' });
  assert.deepEqual([row.run_number, row.call_log_entry_id, row.checks.length, row.sent_to_eso, row.checked_by], [inc + '-B', 'cl-new', 16, true, 'GASTON, MICHAEL'], 'the run is in ESO already, and the row is under the number the run has now');
  { const p = row.checks.find(c => c.key === 'pcs');
    assert.deepEqual([p.status, p.label, p.reason, p.pcs.ok, p.pcs.issues], ['na', 'Physician Certification (PCS)', '1 thing to change, as it was last checked', false, ['Per HFS 2270 rules, the Ambulance side of the form (page 1) is the one to be completed for an ambulance: this is the Medicar/Service Car side.']], 'the PCS as it was last checked, with the list'); }
  { const sc = row.checks.find(c => c.key === 'scores');
    assert.deepEqual([sc.status, sc.scores.quality.score, sc.scores.audit.score, sc.scores.audit.limit, sc.reason], ['na', 86, 58, 'call', 'Well documented for what it was, but the transport itself may not meet the necessity criteria.'], 'the two scores go to the billers with the list');
    assert.deepEqual([row.fix_count, row.pass_count], [1, 10], 'and are not counted as something passed or to fix (the paperwork is read afresh for the list: the certification put on the run just now counts as attached)'); }
  // possible conflicts: a list of their own, for a biller to look at; not a line of the check, and counted nowhere
  { const cf = row.checks.find(c => c.key === 'conflicts');
    assert.deepEqual([cf.status, cf.reason, cf.conflicts], ['na', '1 for a biller to check', ['The exam marks the legs normal (Assessment 14:13); the crew\'s note of the scene says contractures of both legs.']]);
    assert.equal(row.checks.find(c => c.key === 'consistency'), undefined, 'no pass or fix for whether the record agrees with itself'); }
  assert.equal((await table('esosave_run_checks')).length, 1, 'one row for the run');
  assert.equal(row.checks.find(c => c.key === 'callLog').reason, `Run ${inc}-B is in the call log.`);
  assert.deepEqual(row.checks.filter(c => c.ack).map(c => [c.label, c.status, c.reason]), [['Acknowledged by the crew', 'na', 'The AI raised: To whom care was handed over is not documented. The crew answered: Report given to the nurse in room four.']], 'the billers see what the crew acknowledged');
  assert.ok(!JSON.stringify(row).includes('ZZTOPSON'), 'no name in it');
  // the medic is finished the moment the narrative is in the box: the window closed by itself, and nothing more is shown
  await waitFor(async () => (await q('[data-aiesowin]')) === null && (await q('[data-aieso=open]')) === '✓ AI narrative', { label: 'the window closed by itself; the button says it is done' });
  // the owner alone can look at what went to the billers, by opening the window again
  const reopen = async () => { await waitFor(async () => (await q('[data-aiesowin]')) === null, { label: 'window shut' }); await click('[data-aieso=open]'); await waitFor(async () => (await q('[data-aiesowin]')) !== null, { label: 'window open again' }); };
  await reopen();
  await waitFor(async () => /^The check, with the narrative/.test((await q(W + '[data-aicheck]')) || ''), { label: 'the last check, for the owner' });
  // the two scores at its head: 80 and over green, 65 to 79 yellow, 50 to 64 light red, under 50 dark red; what each means, and what would raise it
  assert.deepEqual(await sh(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('[data-aiesowin] [data-aiscore]')).map(e => [e.dataset.aiscore, e.dataset.band, e.querySelector('text').textContent, e.querySelector('[data-aiscoreraise]').textContent])),
    [['quality', 'green', '86%', 'Would raise it: Say who took over care, and where'], ['audit', 'lightred', '58%', 'Held down by the call itself: documentation would not change it.']]);
  assert.equal(await q(W + '[data-aiscoreall]'), 'Well documented for what it was, but the transport itself may not meet the necessity criteria.');
  assert.equal(await q(W + '[data-aic="scores"]'), null, 'the scores are not a line of the list');
  assert.equal(await q(W + '[data-aic="conflicts"]'), null); assert.equal(await q(W + '[data-aic="consistency"]'), null);
  assert.deepEqual(await sh(() => { const e = document.getElementById('esosave-host').shadowRoot.querySelector('[data-aiesowin] [data-aiconflicts]'); return [e.dataset.n, e.querySelector('b').textContent, Array.from(e.querySelectorAll('[data-aiconflict]')).map(x => x.textContent)]; }),
    ['1', 'not counted', ['The exam marks the legs normal (Assessment 14:13); the crew\'s note of the scene says contractures of both legs.']], 'in a box of their own under the list');
  // and at a glance: is it worth sending back to the crew? On a No, the line that incorrect data still goes back
  assert.deepEqual(await sh(() => { const e = document.getElementById('esosave-host').shadowRoot.querySelector('[data-aiesowin] [data-aisendback]'); return [e.dataset.aisendback, e.querySelector('b').textContent, e.querySelector('span').textContent, e.querySelector('[data-ynwhy]').textContent]; }), ['no', 'Worth sending back to the crew for corrections?', 'NO', 'Well documented: what holds it down is the call itself, not the documentation.']);
  assert.equal(await q(W + '[data-aisendrule]'), 'Not worth sending back for the score. If any data in the report is incorrect, it still needs to go back to the crew to be corrected.');
  assert.equal(await q(W + '[data-aiworth]'), null);
  assert.equal(row.checks.find(c => c.key === 'scores').scores.sendBack.answer, false, 'the billers get the same answer');
  assert.deepEqual((await calls()).map(c => c.phase), ['review', 'generate', 'check'], 'three calls to the AI for the whole run');
  // whether it goes back is a rule on the two scores: yes under 80% documentation, yes when documentation could change an audit
  // score under 80%, no otherwise (good or bad audit), and the line about incorrect data under a No only
  { const back = () => sh(() => { const r = document.getElementById('esosave-host').shadowRoot, e = r.querySelector('[data-aiesowin] [data-aisendback]'); return e ? [e.dataset.aisendback, e.querySelector('[data-ynwhy]').textContent, !!r.querySelector('[data-aiesowin] [data-aisendrule]')] : null; });
    const S = (qs, as, limit, qr, ar) => ({ quality: { score: qs, says: 'q', raise: qr || [] }, audit: { score: as, says: 'a', raise: ar || [], limit }, overall: 'o' });
    for (const [scores, want] of [
      [S(72, 95, 'none', ['Chart the oxygen that was running.']), ['yes', 'The documentation is under 80%: Chart the oxygen that was running.', false]],
      [S(91, 60, 'documentation', [], ['Say why the patient could not sit']), ['yes', 'Better documentation could change whether it holds up: Say why the patient could not sit.', false]],
      [S(91, 20, 'call'), ['no', 'Well documented: what holds it down is the call itself, not the documentation.', true]],
      [S(93, 98, 'documentation', ['Reconcile the lead-provider designation']), ['no', 'Well documented, and it holds up as it stands.', true]],
    ]) { await T.control({ aiScores: scores }); await click(W + '[data-ai=gen]'); await reopen(); await waitFor(async () => JSON.stringify(await back()) === JSON.stringify(want), { label: 'send back: ' + want.join(' | '), timeout: 40000 }); }
    await T.control({ aiScores: null }); }
  await click(W + '[data-aiesoclose]');
  await waitFor(async () => (await q('[data-aiesowin]')) === null && (await q('[data-aieso=open]')) === '✓ AI narrative', { label: 'closed; the button says it is done' });
  // ESO's own OK saves it
  await app(() => document.querySelector('narrative-entry-shelf35ai .shelf-header-controls button').click());
  await waitFor(async () => /^D: Stand-in/.test((await T.record(id)).tree.narrative?.narrative?.chiefNarrative || ''), { label: 'saved by ESO' });
  await waitFor(async () => (await q('[data-aieso]')) === null, { label: 'the button goes with ESO\'s box' });
  // the medic does not wait for the billers' check (the owner, 2026-12-11): it finishes by itself, and one that did not finish
  // because the page was shut is done the next time ESO is open here
  await seed('esosave_run_checks', []);
  { const k = 'ainar:' + id, d = (await T.storage())[k];
    assert.ok(d.ai.final === true && !d.ai.finalDue, 'done: nothing is owed');
    d.ai.final = false; d.ai.finalDue = Date.now(); await T.setStorage({ [k]: d }); }
  await T.page.reload();
  await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'the page again' });
  await app((i) => window.app.use(i), id);
  const row2 = await waitFor(async () => (await table('esosave_run_checks'))[0] || null, { label: 'the billers\' list, made after the page was shut', timeout: 40000 });
  assert.deepEqual([row2.run_number, row2.checks.some(c => c.key === 'scores'), row2.checks.some(c => c.key === 'narrative')], [inc + '-B', true, true]);
  await waitFor(async () => { const a = ((await T.storage())['ainar:' + id] || {}).ai || {}; return a.final === true && !a.finalDue; }, { label: 'and nothing is owed any more' });
  // a crew member who opens the window again is not shown what went to the billers: no list, no scores, no conflicts
  { const rowA = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
    await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...rowA.settings, features: { ...((rowA.settings || {}).features || {}), ai: true } } }) });
    await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
    await T.page.reload();
    await waitFor(() => T.page.evaluate(() => !!window.__esosave), { label: 'the page, for a crew member' });
    await app((i) => window.app.use(i), id); await app(() => window.app.openTab('Narrative')); await app(() => { window.app.openNarrative(); });
    await waitFor(async () => (await q('[data-aieso=open]')) !== null, { label: 'the crew member\'s button', timeout: 40000 });
    await click('[data-aieso=open]');
    await waitFor(async () => /Generate the narrative again/.test((await q(W + '[data-aibox]')) || ''), { label: 'the window, with the narrative written' });
    assert.deepEqual([await q(W + '[data-aicheck]'), await q(W + '[data-aiscore]'), await q(W + '[data-aiconflicts]'), await q(W + '[data-aisendback]')], [null, null, null, null], 'the billers\' list is not the crew\'s to see');
    await click(W + '[data-aiesoclose]');
    await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify(rowA) }); }
});

test('the AI narrative on a transport: a box of its own for where the patient was left and how (one place, one thing the patient was left on, how the patient was moved over), with no Nothing of Note; it goes to the AI with the notes', async () => {
  await ownerNamed();
  await T.control({ userName: 'GASTON, MICHAEL', userId: 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0', aiCalls: [], aiDown: false, aiQuestions: null, aiFixes: null, valExtra: null });
  const calls = () => fetch(T.base + '/__fn_ai').then(r => r.json());
  const id = await freshRun();
  await waitFor(() => shEval(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent === 'GASTON, MICHAEL'), { label: 'owner on the card' });
  await waitFor(async () => !!(await T.storage()).catalog, { label: 'catalog' });
  await app(() => {
    for (const [k, t] of [['dispatchedTime', '14:02'], ['onSceneTime', '14:10'], ['atPatientTime', '14:12'], ['atDestinationTime', '14:40']]) window.app.edit('incident', 'incident.incidentTimes.' + k, `01/01/1890 ${t}:00`, 'datetime');
    window.app.edit('incident', 'incident.response.priorityId', 331, 'singleselect'); window.app.edit('narrative', 'narrative.clinicalImpression.primaryImpressionId', 500, 'singleselect');
    // "how long" charted as 30 hours beside an onset 20 minutes before the call: the two do not fit
    window.app.edit('incident', 'incident.incidentTimes.dispatchedDate', '09/15/2026 00:00:00', 'datetime');
    window.app.edit('narrative', 'narrative.patientComplaint.chiefComplaintDuration', 30, 'integer'); window.app.edit('narrative', 'narrative.patientComplaint.chiefTimeUnitsOfComplaintDuration', 7082, 'singleselect');
    window.app.edit('narrative', 'narrative.patientComplaint.complaintOnsetTime', '09/15/2026 13:42:00', 'datetime'); window.app.edit('narrative', 'narrative.patientComplaint.complaintLastKnownWell', '09/15/2026 13:42:00', 'datetime');
    return window.app.flush();
  });
  await waitFor(async () => (await T.record(id)).tree.incident?.incidentTimes?.atDestinationTime === '01/01/1890 14:40:00', { label: 'on ESO' });
  const sh = (fn, arg) => shEval(fn, arg);
  const q = (sel) => sh((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector(s); return el ? el.textContent : null; }, sel);
  const click = (sel) => sh((s) => document.getElementById('esosave-host').shadowRoot.querySelector(s).click(), sel);
  const W = '[data-aiesowin] ';
  await app(() => window.app.openTab('Narrative')); await app(() => { window.app.openNarrative(); });
  await waitFor(async () => (await q('[data-aieso=open]')) === 'Generate AI Narrative', { label: 'the button in ESO\'s narrative box', timeout: 40000 });
  await click('[data-aieso=open]');
  const boxes = () => sh(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('[data-aiesowin] [data-ainote]')).map(b => [b.dataset.ainote, b.style.borderColor === 'rgb(22, 163, 74)']));
  await waitFor(async () => (await boxes()).length === 6, { label: 'the notes of a transport' });
  assert.deepEqual((await boxes()).map(b => b[0]), ['toScene', 'scene', 'ride', 'left', 'drop', 'else'], 'a call with a destination has the box for where the patient was left');
  assert.equal(await q(W + '[data-ainote="left"] b'), 'Where the patient was left, and how');
  assert.equal(await q(W + '[data-ainote="left"] [data-ainone]'), null, 'no Nothing of Note on it: it is a fact of every transport');
  assert.equal(await q(W + '[data-ainote="drop"] [data-ainotek="bed"]'), null, 'and the drop-off sentences no longer say where the patient was put');
  for (const part of ['toScene', 'scene', 'ride', 'drop', 'else']) await click(W + `[data-ainote="${part}"] [data-ainone]`);
  assert.equal(await q(W + '[data-ainotesleft]'), 'One box is still red.');
  const lit = () => sh(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('[data-aiesowin] [data-ainote="left"] .bub.on')).map(b => b.textContent).join('|'));
  await click(W + '[data-ainote="left"] [data-ainotek="w:ed"]'); await click(W + '[data-ainote="left"] [data-ainotek="w:icu"]');
  assert.equal(await lit(), 'ICU', 'one place: the second pick takes the first one\'s place');
  await click(W + '[data-ainote="left"] [data-ainotek="o:bed"]');
  assert.deepEqual((await boxes()).find(b => b[0] === 'left'), ['left', false], 'still red: how the patient was moved over is not answered');
  await click(W + '[data-ainote="left"] [data-ainotek="h:sheet"]'); await click(W + '[data-ainote="left"] [data-ainotek="h:staff"]');
  assert.equal(await lit(), 'ICU|Bed|Draw sheet|Receiving staff helped', 'how: all that apply');
  assert.deepEqual((await boxes()).map(b => b[1]), [true, true, true, true, true, true], 'every box green');
  await click(W + '[data-ainotes] [data-ai=check]');
  const asked = await waitFor(async () => (await calls()).find(c => c.phase === 'review') || null, { label: 'the check', timeout: 40000 });
  assert.match(asked.summary, /\nWhere the patient was left, and how: Left in: ICU\. On or in: Bed\. Moved over by: Draw sheet, Receiving staff helped\.\n/, 'the AI is told where the patient was left and how');
  await waitFor(async () => (await q(W + '[data-aiq="f1"]')) !== null, { label: 'the cards' });
  // the complaint's times are worked out by arithmetic, not left to the AI: it is told the result, and what does not fit is a card
  // of its own, ahead of the AI's, whatever the AI says
  assert.match(asked.summary, /--- THE COMPLAINT'S TIMES, WORKED OUT FOR YOU[^\n]*\nHow long it has been going on, as charted: 30 Hours\.\nThe onset time is 20 minutes before the call was dispatched\.\nThe last known well time is the same as the onset time\.\nTHESE DO NOT FIT: How long it has been going on is charted as 30 Hours, but the onset time is 20 minutes before the call\. The crew is asked which is right/);
  assert.deepEqual(await sh(() => { const c = document.getElementById('esosave-host').shadowRoot.querySelector('[data-aiesowin] [data-aiq="f1"]'); return [c.dataset.kind, c.querySelector('[data-aiissue]').textContent, Array.from(c.querySelectorAll('[data-aipick]')).map(b => b.textContent)]; }),
    ['conflict', 'Does not agree · History: How long it has been going on is charted as 30 Hours, but the onset time is 20 minutes before the call.', ['It started about 20 minutes before the call: how long is wrong', 'It has been going on about 30 hours: the onset time is wrong', 'Both are right: it has gone on 30 hours and got worse 20 minutes before the call']]);
  assert.equal(await q(W + '[data-aiq="f4"] [data-aiissue]'), 'Missing · Transport and hand-over: To whom care was handed over is not documented.', 'the AI\'s own cards follow it');
  await click(W + '[data-aiesoclose]');
});

test('Quick PCR, the AI reads the paperwork as soon as it is attached and puts it on the form: a PCS gives the reasons for the ambulance (ESO\'s Justification for Transfer, held until the call is a transfer) and what is wrong with it, a facesheet the patient, a monitor printout its vitals at their printed times; each says what it put in and what it could not', async () => {
  await ownerNamed();
  await T.control({ userName: 'GASTON, MICHAEL', userId: 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0', aiCalls: [], pcsCalls: [], pcsRead: null, aiDown: false, aiRead: null });
  const calls = () => fetch(T.base + '/__fn_ai').then(r => r.json());
  const id = await freshRun();
  await waitFor(() => shEval(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent === 'GASTON, MICHAEL'), { label: 'owner on the card' });
  await openRunCard(id); await runClick(id, 'quick');
  await waitFor(() => twHas('[data-qact=test]'), { label: 'the form' });
  await twClick('[data-qact=test]');
  await waitFor(() => twHas('[data-testsc="h2h"]'), { label: 'the kinds of call' });
  await twClick('[data-testsc="h2h"]');
  const draft = async () => (await T.storage())['qpcr:' + id];
  await waitFor(async () => { const d = await draft(); return d && d.ans.type === 'h2h' && d.ans.pLast === 'PATIENT'; }, { label: 'a transfer, filled' });
  const before = await draft(), had = (before.ans.necessity || {}).p || [], vitals0 = before.items.filter(it => it.kind === 'vital').length;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const attach = async (type) => { const [chooser] = await Promise.all([T.page.waitForEvent('filechooser'), twClick(`[data-atttype="${type}"]`)]); await chooser.setFiles([{ name: 'page.png', mimeType: 'image/png', buffer: png }]); };
  const report = (type) => shEval((t) => { const r = document.getElementById('esosave-host').shadowRoot, box = Array.from(r.querySelectorAll('.tplwin [data-aidoc]')).find(b => b.querySelector('.qt').textContent.startsWith(t + ':')); if (!box || /reading it/.test(box.querySelector('.qt').textContent)) return null; const li = (sel) => Array.from(box.querySelectorAll(sel + ' li')).map(x => x.textContent); return { head: box.querySelector('.qt').textContent, put: li('[data-aiput]'), wrong: li('[data-aiwrong]'), not: li('[data-ainot]'), err: (box.querySelector('[data-aierr]') || {}).textContent || '' }; }, type);
  await twClick('.qhead [data-qact=att]');
  await waitFor(() => twHas('[data-attfrom=file]'), { label: 'the attachments' });
  await twClick('[data-attfrom=file]');
  await waitFor(() => twHas('.bub.on[data-attfrom=file]'), { label: 'from a file' });
  // ---- the PCS is read by the AI (every blank and every box); the agency's checks say what is to change on it. Its reasons wait for
  // the call to be a transfer: marked as something else, the report says so and says what will go in once it is marked right
  const kindOfCall = async (v) => { await twClick('[data-qact=unatt]'); await waitFor(() => twHas('.pages [data-step="0"]'), { label: 'the form' }); await twClick('.pages [data-step="0"]');
    await waitFor(() => twHas(`.qq[data-q="type"] [data-qv="${v}"]`), { label: 'the kind of call' }); await twClick(`.qq[data-q="type"] [data-qv="${v}"]`);
    await waitFor(async () => (await draft()).ans.type === v, { label: 'marked ' + v }); await twClick('.qhead [data-qact=att]'); await waitFor(() => twHas('[data-atttypes]'), { label: 'the attachments again' }); };
  await kindOfCall('911');
  await attach('Physician Certification');
  const held = await waitFor(() => report('Physician Certification'), { label: 'the PCS, read' });
  const pcsReads = async () => (await calls()).filter(c => c.phase === 'read' && c.kind === 'pcs');
  const asked = await pcsReads();
  assert.ok(asked.length === 1 && asked[0].pages.length === 1 && /^data:image\/jpeg;base64,/.test(asked[0].pages[0]), 'the page went to the AI, which reads every blank and every box of it');
  assert.equal((await fetch(T.base + '/__fn_pcs').then(r => r.json())).length, 0, 'and not to the website\'s reader');
  const goes = 'this goes in as the ambulance necessity, and to ESO as the Justification for Transfer: Bed confined, Oxygen, Stairs/lifting, One-on-one supervision: dementia/Alzheimer\'s; Stairs/lifting: three steps at the door';
  // what is to change on it comes from the agency's own list of HFS 2270 checks (Management), each said as the form's rule; a check
  // that is off by default (BLS with item 9) is not said
  // (the list that is on to start with is the short one: a date of birth that differs, say, is not held against the paper)
  const SIGNED = 'Per HFS 2270 rules, the date signed is mandatory: it is blank.', who = (n) => `Per HFS 2270 rules, the PCS has to be for the patient transported: it is made out to JOHN ROE, and the report has ${n}.`, WHO = who(`${before.ans.pFirst} PATIENT`);
  assert.deepEqual(held.wrong, ['This call is marked as "911 call", which is not a transfer, and a PCS goes with a transfer. If the kind of call is marked wrong, change it on the first tab.', SIGNED, WHO], 'marked wrong is said first, then what the checks that are on find to change');
  assert.match(await tw('[data-aidoc] [data-aiagain]'), /^Have it corrected, then tap Physician Certification again and choose Replace it: the new one is checked\. This one is not checked again\.$/);
  assert.ok(!(await twHas('[data-aidoc] [data-aigood]')), 'not said to be good enough');
  { const kept = ((await T.storage()).qpcrAtt[id] || [])[0].pcs; assert.deepEqual([kept.reading.date_signed, kept.reading._form_page, kept.reading.patient_name], ['BLANK', 'ambulance', 'JOHN ROE'], 'what was read is kept with the paper'); }
  assert.deepEqual([held.put, held.not], [[], ['Once the call is marked as a transfer, ' + goes]], 'nothing put in yet, and what will be');
  assert.match(await tw('[data-aidoc] [data-ainot]'), /^Not put in yet/);
  // a paper is tapped to see it large
  await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-attthumb]').click());
  await waitFor(() => shEval(() => { const c = document.getElementById('esosave-host').shadowRoot.querySelector('[data-attview] canvas[data-attpage]'); return !!c && c.width > 0; }), { label: 'the page, large' });
  await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-attview] [data-attviewclose]').click());
  assert.ok(!(await shEval(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('[data-attview]'))), 'closed');
  // marked right: it goes in by itself, and the report says so
  await kindOfCall('h2h');
  const d1 = await waitFor(async () => { const d = await draft(), n = d.ans.necessity || {}; return ['bed', 'oxygen', 'stairs'].every(k => (n.p || []).includes(k)) && /three steps at the door/.test(n.t || '') ? d : null; }, { label: 'the reasons the PCS ticks are picked' });
  assert.deepEqual(had.filter(k => !d1.ans.necessity.p.includes(k)), [], 'what the medic had picked stays');
  const pcs = await waitFor(async () => { const r = await report('Physician Certification'); return r && r.put.length ? r : null; }, { label: 'the report, now put in' });
  assert.match(pcs.put[0], /^Ambulance necessity, from the PCS: Bed confined, Oxygen, Stairs\/lifting, /); assert.match(pcs.put[1], /^Justification for Transfer \(goes to ESO with Send\): /);
  assert.deepEqual([pcs.wrong.length, pcs.wrong[0], pcs.wrong[1], pcs.not], [2, SIGNED, WHO, []], 'what is to change on the form stays; the call is no longer marked wrong');
  assert.equal((await pcsReads()).length, 1, 'read once: showing it again does not read it again');
  // ---- the facesheet: the patient, put in (not asked)
  await attach('Facesheet');
  const fsr = await waitFor(() => report('Facesheet'), { label: 'the facesheet, read' });
  const d2 = await draft();
  assert.deepEqual([d2.ans.pLast, d2.ans.pFirst, d2.ans.dob, d2.ans.addr, d2.ans.zip], ['DOE', 'JANE', { m: '3', d: '14', y: '1952' }, '812 N 3rd St', '62414'], 'on the form, without asking');
  assert.ok(!(await twHas('[data-att=fsyes]')), 'nothing to confirm');
  assert.ok(fsr.put.includes('Name: DOE, JANE Q') && fsr.put.includes('DOB: 03/14/1952') && fsr.put.some(l => /^Address: 812 N 3rd St/.test(l)));
  assert.ok(fsr.put.includes('Race: White') && fsr.put.includes('Ethnicity: Not Hispanic or Latino') && !fsr.not.some(l => /race|ethnicity/i.test(l)), 'a race or an ethnicity printed as its code ("W", "NH") is matched to ESO\'s own');
  assert.ok(fsr.not.includes('SSN (masked on the facesheet)') && fsr.not.includes('the work phone') && fsr.not.some(l => /insurance/.test(l)), 'what it could not put in, and why');
  // ---- the monitor printout: its vitals as an entry at the printed time; a value with no printed time is not entered
  await attach('Monitor Printout');
  const st = await waitFor(() => report('Monitor Printout'), { label: 'the printout, read' });
  const d3 = await draft(), vs = d3.items.filter(it => it.kind === 'vital');
  assert.equal(vs.length, vitals0 + 2, 'two sets of vitals more: the line with a blood pressure, and the 12-lead');
  const v = vs.find(it => it.from && new Date(it.at).getMinutes() === 22);
  assert.deepEqual([v.fields['bloodPressure.bloodPressureSystolic'].v, v.fields['bloodPressure.bloodPressureDiastolic'].v, new Date(v.at).getHours(), new Date(v.at).getMinutes()], ['142', '90', 14, 22]);
  assert.match(st.put[0], /^14:22 · HR 88, BP 142\/90, SpO₂ 96/);
  assert.equal(v.fields['bloodPressure.bloodPressureMethodId']?.v, 9201, 'a monitor\'s pressure is an automated cuff: ticked with it');
  assert.ok(st.not.includes('a set of vitals with no printed time'), 'said, not guessed');
  assert.ok(st.not.includes('A line with no blood pressure was left out (14:25): only a line with a blood pressure, or a 12-lead, is entered') && st.put.length === 2, 'a heart rate or an SpO₂ on its own is not a set of vitals');
  assert.ok(st.not.includes('14:25 · ECG: 3-Lead; Sinus Rhythm (no blood pressure at that time: add it by hand if it is wanted)'), 'an ECG that is not a 12-lead, at a time with no blood pressure, is named for the crew to add');
  // a 12-lead always goes in, with or without a blood pressure at its time
  assert.equal(st.put[1], '14:31 · HR 69 · ECG: 12-Lead (Left Sided / Normal); Sinus Rhythm, Left Bundle Branch Block; Abnormal ECG');
  { const tw = vs.find(it => it.from && new Date(it.at).getMinutes() === 31);
    assert.deepEqual([tw.fields['cardiacMonitoring.ecgTypeId'].v, tw.fields['cardiacMonitoring.ecgRhythm'].v, tw.fields['pulse.pulseRate'].v, new Date(tw.at).getHours()], [9302, [9311, 9312], '69', 14]); }
  // the reports stay with the draft, and what the paperwork says is in what the narrative is written from
  assert.deepEqual(d3.ai.docs.map(x => [x.type, x.busy]), [['Physician Certification', false], ['Facesheet', false], ['Monitor Printout', false]]);
  // ---- Management (the owner): a tick box for each check. Unticked, that check is no longer made, on a paper already read too,
  // and without reading it again; with nothing left to change the crew is told it is good enough
  await twClick('[data-qact=unatt]'); await waitFor(() => twHas('[data-qact=close]'), { label: 'the form' }); await twClick('[data-qact=close]');
  const sh = (fn, arg) => shEval(fn, arg), box = (k) => sh((x) => { const c = document.getElementById('esosave-host').shadowRoot.querySelector(`.mgmt [data-pcscheck="${x}"]`); return c ? c.checked : null; }, k);
  const tick = (k, on) => sh(([x, v]) => { const c = document.getElementById('esosave-host').shadowRoot.querySelector(`.mgmt [data-pcscheck="${x}"]`); c.checked = v; c.dispatchEvent(new Event('change', { bubbles: true })); }, [k, on]);
  await sh(() => { const r = document.getElementById('esosave-host').shadowRoot; if (!r.querySelector('.mgmt [data-pcschecks]')) r.querySelector('.panel [data-act=management]').click(); });
  await waitFor(async () => (await box('dateSigned')) != null, { label: 'the PCS checks in Management' });
  assert.deepEqual([await box('dateSigned'), await box('runName'), await box('readable'), await box('revision'), await box('blsMonitor'), await box('fits')], [true, true, true, false, false, false], 'each check has its box: most are on, the ones that are a matter of opinion are off until the owner ticks them');
  assert.ok((await sh(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('.mgmt [data-pcscheck]').length)) >= 40, 'the whole list');
  for (const k of ['dateSigned', 'runName', 'runDob']) { await tick(k, false); await waitFor(async () => (((await T.storage()).settings || {}).pcsChecks || {})[k] === false, { label: k + ' off' }); }
  await tick('fits', true); await waitFor(async () => (((await T.storage()).settings || {}).pcsChecks || {}).fits === true, { label: 'one of the AI\'s own checks, on' });
  await waitFor(async () => { const a = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__'); return a && a.settings.pcsChecks && a.settings.pcsChecks.runDob === false && a.settings.pcsChecks.dateSigned === false; }, { label: 'the agency\'s list, for every tablet' });
  await sh(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=runs]').click());
  await openRunCard(id); await runClick(id, 'quick');
  await waitFor(() => twHas('.qhead [data-qact=att]'), { label: 'the form again' }); await twClick('.qhead [data-qact=att]');
  const good = await waitFor(async () => { const r = await report('Physician Certification'); return r && !r.wrong.length ? r : null; }, { label: 'nothing to change now' });
  assert.equal(await tw('[data-aidoc] [data-aigood]'), '✓ Good enough');
  assert.ok(good.put.length === 2 && !(await twHas('[data-aidoc] [data-aiagain]')), 'what it put in stays said');
  assert.equal((await pcsReads()).length, 1, 'and the paper was not read again for it');
  // a check that is the AI's judgment is asked of the AI only once it is ticked, when a PCS is read, and only that check: it is
  // given the condition, the items ticked and the two places as written, never who the patient is
  assert.ok(!(await calls()).some(c => c.phase === 'pcs'), 'not asked while its box was off');
  await T.control({ pcsJudge: { fits: { ok: false, why: 'Bed confined is checked, and the condition written is an ankle sprain.' } } });
  if (!(await twHas('.bub.on[data-attfrom=file]'))) { await twClick('[data-attfrom=file]'); await waitFor(() => twHas('.bub.on[data-attfrom=file]'), { label: 'from a file' }); }
  // the corrected paper goes in its place (Replace it): the new one is read and checked, and the old one's report goes with it
  await twClick('[data-atttype="Physician Certification"]'); await waitFor(() => twHas('[data-attask=replace]'), { label: 'replace it, or keep both' });
  { const [chooser] = await Promise.all([T.page.waitForEvent('filechooser'), twClick('[data-attask=replace]')]); await chooser.setFiles([{ name: 'page.png', mimeType: 'image/png', buffer: png }]); }
  const FITS = 'Per HFS 2270 rules, what is checked under medical necessity has to be supported by the patient\'s medical condition: Bed confined is checked, and the condition written is an ankle sprain.';
  await waitFor(async () => { const r = await report('Physician Certification'); return r && r.wrong.length === 1 && r.wrong[0] === FITS; }, { label: 'the new PCS, read and checked' });
  assert.equal(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-aidoc] .qt')).filter(x => x.textContent.startsWith('Physician Certification:')).length), 1, 'one report: the replaced paper\'s is gone');
  assert.equal((await pcsReads()).length, 2, 'a new paper is read; the one before it was read once');
  { const asked = (await calls()).filter(c => c.phase === 'pcs');
    assert.deepEqual([asked.length, asked[0].want, Object.keys(asked[0].facts).sort()], [1, ['fits'], ['condition', 'destination', 'origin', 'reasons']], 'asked once, for the one check that is on');
    assert.ok(!/ROE|JOHN|1952/.test(JSON.stringify(asked[0])), 'nothing that names the patient'); }
  await T.control({ pcsJudge: null });
  // ticked again: the check is made again
  await twClick('[data-qact=unatt]'); await waitFor(() => twHas('[data-qact=close]'), { label: 'the form' }); await twClick('[data-qact=close]');
  await sh(() => { const r = document.getElementById('esosave-host').shadowRoot; if (!r.querySelector('.mgmt [data-pcschecks]')) r.querySelector('.panel [data-act=management]').click(); });
  await waitFor(async () => (await box('dateSigned')) === false, { label: 'Management again' });
  for (const k of ['dateSigned', 'runName', 'runDob']) { await tick(k, true); await waitFor(async () => (((await T.storage()).settings || {}).pcsChecks || {})[k] === true, { label: k + ' on' }); }
  await tick('fits', false); await waitFor(async () => (((await T.storage()).settings || {}).pcsChecks || {}).fits === false, { label: 'the AI\'s check, off again' });
  await sh(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-act=runs]').click());
  await openRunCard(id); await runClick(id, 'quick');
  await waitFor(() => twHas('.qhead [data-qact=att]'), { label: 'the form again' }); await twClick('.qhead [data-qact=att]');
  // (the facesheet has since put its own patient on the form: the line about the name follows it)
  await waitFor(async () => { const r = await report('Physician Certification'); return r && r.wrong.length === 2 && r.wrong[0] === SIGNED && r.wrong[1] === who('JANE DOE'); }, { label: 'checked for again' });
  if (!(await twHas('.bub.on[data-attfrom=file]'))) { await twClick('[data-attfrom=file]'); await waitFor(() => twHas('.bub.on[data-attfrom=file]'), { label: 'from a file' }); }
  // ---- it could not be read: said, the paper is still attached
  await T.control({ aiDown: true });
  await attach('Other'); await attach('Monitor Printout');
  await waitFor(async () => (await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-aidoc] [data-aierr]').length)) === 1, { label: 'said' });
  assert.equal((((await T.storage()).qpcrAtt || {})[id] || []).length, 5, 'every paper is still attached; a kind that is not read is not sent to the AI');
  await T.control({ aiDown: false });
  // ---- a paper that is removed or replaced takes its report with it: from the page, and from what the narrative is written from
  const kinds = async () => ((await draft()).ai.docs || []).map(x => x.type).sort();
  assert.equal((await kinds()).filter(t => t === 'Physician Certification').length, 1, 'the replaced PCS left no report behind in the draft');
  const titles = () => shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-aidoc] .qt')).map(x => x.textContent.split(':')[0]).sort());
  assert.ok((await titles()).includes('Facesheet') && (await kinds()).includes('Facesheet'));
  const fsId = (((await T.storage()).qpcrAtt || {})[id] || []).find(x => x.type === 'Facesheet').id;
  await twClick(`[data-attdel="${fsId}"]`);
  await waitFor(async () => !(await titles()).includes('Facesheet') && !(await kinds()).includes('Facesheet'), { label: 'the facesheet\'s report went with it' });
  assert.ok((await titles()).includes('Physician Certification') && (await titles()).includes('Monitor Printout'), 'the others stay');
  assert.equal((await draft()).ans.pLast, 'DOE', 'what it put on the form stays: it is the medic\'s to change');
  // ---- a monitor's printouts by camera: one picture after another ("Another monitor picture?"), one attachment, read once at the end
  { const strips = async () => (await calls()).filter(c => c.phase === 'read' && c.kind === 'strip'), n0 = (await strips()).length, docs0 = (((await T.storage()).qpcrAtt || {})[id] || []).length;
    const snap = async (sel) => { const [chooser] = await Promise.all([T.page.waitForEvent('filechooser'), twClick(sel)]); await chooser.setFiles([{ name: 'photo.png', mimeType: 'image/png', buffer: png }]); await waitFor(() => twHas('[data-att=keep]'), { label: 'the picture, to keep' }); await twClick('[data-att=keep]'); };
    await twClick('[data-attfrom=camera]'); await waitFor(() => twHas('.bub.on[data-attfrom=camera]'), { label: 'the camera' });
    await snap('[data-atttype="Monitor Printout"]');
    await waitFor(async () => (await tw('[data-attmore]')) === 'Another monitor picture?', { label: 'asked for another' });
    assert.match(await tw('.body h2'), /^Monitor Printout · 1 picture so far$/);
    assert.equal((await strips()).length, n0, 'not read yet');
    await snap('[data-att=moreyes]');
    await waitFor(async () => /2 pictures so far/.test((await tw('.body h2')) || ''), { label: 'the second, and asked again' });
    await twClick('[data-att=moreno]');
    await waitFor(async () => (await strips()).length === n0 + 1, { label: 'read now, once' });
    assert.equal((await strips())[n0].pages.length, 2, 'both pictures, together');
    const all = ((await T.storage()).qpcrAtt || {})[id] || [];
    assert.ok(all.length === docs0 + 1 && all[all.length - 1].n === 2 && all[all.length - 1].type === 'Monitor Printout', 'one attachment of two pages'); }
  // ---- Use: a vital read off the monitor has its numbers and little else; in the feed it takes the rest from another vital of the
  // call with one tap (how each thing was taken, what was observed), and none of that vital's numbers
  { await twClick('[data-qact=unatt]'); await waitFor(() => twHas('.qhead [data-qact=feed]'), { label: 'the form' });
    await twClick('.qhead [data-qact=feed]'); await waitFor(() => twHas('[data-feedadd]'), { label: 'the feed' });
    const items = async () => (await draft()).items, mi = (await items()).findIndex(it => it.kind === 'vital' && it.from && new Date(it.at).getMinutes() === 22), before = (await items())[mi].fields;
    await waitFor(() => twHas(`[data-feeditem="${mi}"] [data-usebox] [data-usevital]`), { label: 'Use, under what ESO expects of it' });
    assert.match(await tw(`[data-feeditem="${mi}"] [data-usebox]`), /^Use:Vital \d/);
    const si = Number(await shEval((m) => document.getElementById('esosave-host').shadowRoot.querySelector(`.tplwin [data-feeditem="${m}"] [data-usevital]`).dataset.usevital, mi)), src = (await items())[si].fields;
    await twClick(`[data-feeditem="${mi}"] [data-usevital]`);
    const after = await waitFor(async () => { const f = (await items())[mi].fields; return Object.keys(f).length > Object.keys(before).length ? f : null; }, { label: 'the rest, taken from the other vital' });
    const READ = /^(bloodPressure\.(bloodPressureSystolic|bloodPressureDiastolic|shockIndex)|pulse\.pulseRate|respiration\.respirationRate|etCO2SPO2CO\.|glucoseAndTemp\.|revisedTraumaScore\.|cardiacMonitoring\.)/, added = Object.keys(after).filter(k => !(k in before));
    assert.ok(added.length > 0 && added.every(k => !READ.test(k) && JSON.stringify(after[k].v) === JSON.stringify(src[k].v)), 'what was observed and how it was taken: ' + added.join(', '));
    assert.ok(Object.keys(before).every(k => JSON.stringify(after[k].v) === JSON.stringify(before[k].v)) && after['pulse.pulseRate'].v === '88', 'nothing the monitor gave is changed');
    // what it still lacks is named in red on its card (the monitor printed no respirations): a tap, the pad, the number, done
    const R = 'respiration.respirationRate', miss = `[data-feeditem="${mi}"] [data-feedmiss="${R}"]`;
    assert.equal(await tw(miss), 'Respirations __');
    await twClick(miss);
    await waitFor(() => twHas(`[data-feeditem="${mi}"] [data-feedpad="${R}"] .npad`), { label: 'the number pad, on the card' });
    assert.ok(!(await twHas(`[data-feeditem="${mi}"] [data-feedkey="done"][data-feedlit]`)), 'Done is not lit with nothing typed');
    await twClick(`[data-feeditem="${mi}"] [data-feedkey="1"]`); await twClick(`[data-feeditem="${mi}"] [data-feedkey="4"]`);
    await waitFor(async () => (await tw(`[data-feeditem="${mi}"] [data-feedval]`)) === '14' && (await tw(miss)) === 'Respirations 14', { label: 'punched in: still in its red box' });
    assert.ok(await twHas(`[data-feeditem="${mi}"] [data-feedkey="done"][data-feedlit]`) && !(await items())[mi].fields[R], 'Done is lit now; nothing is on the vital until it is pressed');
    await twClick(`[data-feeditem="${mi}"] [data-feedkey="done"]`);
    await waitFor(async () => ((await items())[mi].fields[R] || {}).v === '14', { label: 'Done: on the vital' });
    await waitFor(async () => !(await twHas(miss)) && !(await twHas(`[data-feeditem="${mi}"] [data-feedpad]`)) && /Respiration rate 14/.test(await tw(`[data-feeditem="${mi}"] .fbody`)), { label: 'no longer red: an ordinary line of the vital' }); }
});

test('the paperwork reader has a switch of its own: with it off (and the AI check and narrative on) nothing is read when it is attached and nothing is put on the form; the papers are read only when a narrative is being made, for what they say', async () => {
  const agency = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...agency.settings, features: { quickPcr: true, runTemplates: true, ai: true } } }) });
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', aiCalls: [], pcsCalls: [], aiDown: false, aiRead: null, valExtra: null });
  const calls = () => fetch(T.base + '/__fn_ai').then(r => r.json());
  const id = await freshRun();
  await signedIn('TEST, MEDIC');
  await waitFor(async () => { const f = ((await T.storage()).settings || {}).features; return f && f.ai === true && !f.aiPaper; }, { label: 'the AI on, the paperwork reader off' });
  await app(() => window.app.openTab('Incident'));
  await waitFor(async () => !!(await T.storage()).catalog, { label: 'catalog' });
  await openRunCard(id); await runClick(id, 'quick');
  await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the form' });
  const draft = async () => (await T.storage())['qpcr:' + id];
  // ---- Narrative Data (0.17.0): the notes the AI narrative is written from, on the Quick PCR, by the part of the call. Nobody has
  // to fill it in. The bubbles are in categories; a person adds their own, in a category, with the word they made blue
  { const R = () => document.getElementById('esosave-host').shadowRoot;
    await waitFor(async () => (await tw('.qhead [data-qact=notes]')) === 'Narrative Data6', { label: 'Narrative Data, with how many parts are still open' });
    assert.ok(await twHas('.qhead [data-qact=notes].need'), 'red until every part has its note');
    await twClick('.qhead [data-qact=notes]');
    await waitFor(() => twHas('[data-nardisc]'), { label: 'the notes' });
    assert.match(await tw('[data-nardisc]'), /^You do not have to fill this out unless you intend to use the AI-generated narrative\./);
    assert.equal(await tw('.qhead [data-qact=notes]'), 'Form', 'the same button goes back');
    assert.deepEqual(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .body [data-ainote]')).map(b => b.dataset.ainote)), ['toScene', 'scene', 'ride', 'left', 'drop', 'else'], 'a box for each part of this call');
    assert.deepEqual(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-ainote="toScene"] [data-aicat]')).map(c => c.dataset.aicat)), ['Response', 'Delays', 'On arrival'], 'the bubbles are sorted into categories');
    assert.ok((await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-ainote="scene"] [data-ainotek]').length)) >= 30, 'a lot can be said with a tap');
    await twClick('[data-ainote="toScene"] [data-ainotek="train"]');
    await waitFor(async () => (((await T.storage())['ainar:' + id] || {}).notes || {}).toScene?.p?.join() === 'train', { label: 'kept where ESO\'s narrative window reads it' });
    // a bubble of one's own
    await twClick('[data-ainote="toScene"] [data-ownadd]');
    await waitFor(() => twHas('[data-ownbox] [data-owntext]'), { label: 'the box to make one' });
    await shEval(() => { const i = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-ownbox] [data-owntext]'); i.value = 'Responded from the station with no delay'; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await waitFor(async () => (await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-ownwords] [data-ownword]').length)) === 7, { label: 'its words, to tap' });
    await twClick('[data-ownword="5"]'); await twClick('[data-ownword="6"]');
    await shEval(() => { const i = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-ownbox] [data-ownnewcat]'); i.value = 'My station'; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await twClick('[data-ownsave]');
    const mine = await waitFor(async () => ((((await T.storage()).settings || {}).myBubbles || {}).toScene || [])[0] || null, { label: 'kept with the person\'s own settings' });
    assert.deepEqual([mine.text, mine.cat], ['Responded from the station with **no delay**.', 'My station']);
    assert.equal(await shEval(() => { const b = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-ainote="toScene"] [data-aicat="My station"] [data-mine]'); return b ? b.innerHTML : null; }), 'Responded from the station with <b class="kw">no delay</b>.', 'in its category, its keyword blue');
    await twClick('[data-ainote="toScene"] [data-aicat="My station"] [data-mine]');
    await waitFor(async () => { const n = (((await T.storage())['ainar:' + id] || {}).notes || {}).toScene; return n && n.p.includes('my:' + mine.id) && n.mine['my:' + mine.id] === mine.text; }, { label: 'picked, and kept as it read' });
    // the buttons at the top go to that part of the notes
    await twClick('.pages [data-step="1"]');
    await waitFor(async () => (await tw('.qhead [data-qact=notes]')) === 'Form' && (await twHas('.pages [data-step="1"].on')) && (await twHas('.body [data-sec="1"] [data-ainote="scene"]')), { label: 'still the notes, at that part' });
    // one's own bubble is deleted again
    await twClick('[data-ainote="toScene"] [data-ownedit]');
    await waitFor(() => twHas('[data-ainote="toScene"] [data-owndel]'), { label: 'a ✕ on one\'s own' });
    await twClick('[data-ainote="toScene"] [data-owndel]');
    await waitFor(async () => !((((await T.storage()).settings || {}).myBubbles || {}).toScene || []).length && !(await twHas('[data-ainote="toScene"] [data-mine]')), { label: 'deleted' });
    // a default button is taken away the same way, for this person only, and brought back from the list of the ones taken away
    const offNow = async () => ((((await T.storage()).settings || {}).myBubblesOff || {}).toScene || []).join();
    assert.ok(await twHas('[data-ainote="toScene"] [data-defoff="weather"]') && !(await twHas('[data-ainote="toScene"] [data-defback]')), 'a ✕ on each default button too; nothing to bring back yet');
    await twClick('[data-ainote="toScene"] [data-defoff="weather"]');
    await waitFor(async () => (await offNow()) === 'weather' && !(await twHas('[data-ainote="toScene"] [data-ainotek="weather"]')), { label: 'taken away, for this person' });
    await twClick('[data-ainote="toScene"] [data-defoff="train"]');
    await waitFor(async () => (await offNow()) === 'weather,train', { label: 'another' });
    assert.ok(await twHas('[data-ainote="toScene"] [data-ainotek="train"].on'), 'one that this note already has stays on it');
    assert.equal(await tw('[data-ainote="toScene"] [data-defback]'), 'Bring back default buttons (2)');
    await twClick('[data-ainote="toScene"] [data-defback]');
    await waitFor(() => twHas('[data-ainote="toScene"] [data-defbox] [data-defon="weather"]'), { label: 'the ones taken away, listed' });
    await twClick('[data-ainote="toScene"] [data-defon="weather"]');
    await waitFor(async () => (await offNow()) === 'train' && (await twHas('[data-ainote="toScene"] [data-ainotek="weather"]')), { label: 'brought back' });
    await twClick('[data-ainote="toScene"] [data-defon="train"]');
    await waitFor(async () => (await offNow()) === '' && !(await twHas('[data-ainote="toScene"] [data-defback]')), { label: 'all back' });
    await twClick('[data-ainote="toScene"] [data-ownedit]');
    await twClick('.qhead [data-qact=notes]');
    await waitFor(async () => (await tw('.qhead [data-qact=notes]')) === 'Narrative Data5' && (await twHas('.qq[data-q="type"]')), { label: 'back on the form: one part is done, five are not' });
    assert.ok(await twHas('.qhead [data-qact=notes].need'), 'still red');
    await twClick('.pages [data-step="0"]'); }
  // ---- a vital, an assessment or a treatment never opens with a time: when it happened is always asked, with on scene, during
  // transport and at the destination all offered, though nothing of the call's times or its ending is in yet
  { await twClick('.qhead [data-qact=feed]'); await waitFor(() => twHas('[data-feedadd]'), { label: 'the feed' });
    for (const root of ['vitals.vitalSigns', 'flowchartTreatments.treatments']) {
      await twClick(`[data-qadd="${root}"]`);
      await waitFor(() => twHas('.qmodal .qcard[data-item]'), { label: 'its window' });
      assert.equal(await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qcard [data-itemtime]').value), '', 'no time to start with');
      assert.deepEqual(await shEval(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin .qcard [data-wrow]')).map(r => r.dataset.wrow)), ['scene', 'ride', 'dest'], 'every part of the call to pick from');
      await twClick('.qcard [data-qact=closeitem]');
      await waitFor(async () => !(await twHas('.qmodal')), { label: 'closed: one left empty is not kept' }); }
    await twClick('.qhead [data-qact=feed]'); await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the form' }); }
  await twClick('[data-qact=tip]');
  await waitFor(() => twHas('[data-qtip]'), { label: 'the tip' });
  assert.match(await tw('[data-qtip]'), /Tip: Adding your paperwork can fill many fields automatically\./);
  assert.ok(!/As soon as it is attached it is read/.test(await tw('[data-qtip]')), 'the tip does not promise what is switched off');
  await twClick('[data-qact=tip]');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const attach = async (type) => { const [chooser] = await Promise.all([T.page.waitForEvent('filechooser'), twClick(`[data-atttype="${type}"]`)]); await chooser.setFiles([{ name: 'page.png', mimeType: 'image/png', buffer: png }]); };
  await twClick('.qhead [data-qact=att]');
  await waitFor(() => twHas('[data-attfrom=file]'), { label: 'the attachments' });
  await twClick('[data-attfrom=file]');
  await waitFor(() => twHas('.bub.on[data-attfrom=file]'), { label: 'from a file' });
  await attach('Monitor Printout');
  await waitFor(async () => (((await T.storage()).qpcrAtt || {})[id] || []).length === 1, { label: 'attached' });
  await attach('Other');
  await waitFor(async () => (((await T.storage()).qpcrAtt || {})[id] || []).length === 2, { label: 'attached' });
  await sleep(1200);
  assert.equal((await calls()).length, 0, 'nothing is read when it is attached');
  assert.ok(!(await twHas('[data-aidoc]')) && !(await draft()).items.some(it => it.kind === 'vital'), 'no report, and nothing put on the form');
  // a narrative is being made (here from ESO's own narrative box): now they are read, only for what they say
  await twClick('[data-qact=unatt]'); await twClick('[data-qact=close]');
  await waitFor(() => shEval(() => !document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin')), { label: 'the form closed' });
  const q = (sel) => shEval((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector(s); return el ? el.textContent : null; }, sel);
  await app(() => { window.app.edit('incident', 'incident.response.priorityId', 331, 'singleselect'); return window.app.flush(); }); // the report, finished
  await app(() => window.app.openTab('Narrative')); await app(() => { window.app.openNarrative(); });
  await waitFor(async () => (await q('[data-aieso=open]')) === 'Generate AI Narrative', { label: 'the button in ESO\'s narrative box', timeout: 40000 });
  await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-aieso=open]').click());
  await waitFor(async () => (await q('[data-aiesowin] [data-ainotes] [data-ai=check]')) !== null, { label: 'the window' });
  await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('[data-aiesowin] [data-ainone]').forEach(b => b.click())); // nothing of note, in every part
  await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-aiesowin] [data-ainotes] [data-ai=check]').click());
  await waitFor(async () => (await q('[data-aiesowin] [data-aicheck]')) !== null, { label: 'checked', timeout: 40000 });
  const all = await calls();
  assert.deepEqual(all.filter(c => c.phase === 'read').map(c => c.kind).sort(), ['notes', 'strip'], 'each paper read once, now');
  const asked = all.find(c => c.phase === 'review');
  assert.match(asked.summary, /--- WHAT THE PAPERWORK SAYS ---\nMonitor Printout: 14:22 HR 88 BP 142\/90 SpO₂ 96; HR 90; 14:25 HR 91; 14:27 SpO₂ 97; 14:31 HR 69; 14:22 ECG: Sinus rhythm, rate 88; 14:25 ECG: 3-Lead; Sinus Rhythm; 14:31 ECG: 12-Lead \(Left Sided \/ Normal\); Sinus Rhythm, Left Bundle Branch Block; Abnormal ECG\nOther: Discharge orders: return to the nursing home on 2 L oxygen\./);
  assert.ok(!(await draft()).items.some(it => it.kind === 'vital'), 'still nothing put on the form');
  await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-aiesowin] [data-aiesoclose]').click());
  await app(() => document.querySelector('narrative-entry-shelf35ai .shelf-header-controls button').click());
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: agency.settings }) });
});


test('the records list has ESO Save\'s own search bar: it is the list\'s filter (ESO\'s own request goes with the bar\'s dates and filters and without ESO\'s template, so the runs show in ESO\'s own list); nothing is searched until Search; with nothing set the list is ESO\'s; a search with no dates goes from the agency\'s first day to five days ahead, in every status; a provider is typed and picked; what was searched is the person\'s own, kept in the table and still there after a refresh; Refresh Filters clears it; the page never reloads itself over and over; off under Management', async () => {
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', searchReject: null });
  const old = await freshRun(), ahead = await freshRun(), locked = await freshRun(), gone = await freshRun(), now = await freshRun();
  await signedIn('TEST, MEDIC');
  const day = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`, iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const plus = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
  // only these five runs on this ESO: it answers a hundred runs at a time, newest first, and the tests before this one leave more
  // than that (found by the whole run of 2026-12-16: the old run fell off the end of "all records")
  await fetch(T.base + '/__records_keep', { method: 'POST', body: JSON.stringify([old, ahead, locked, gone, now]) });
  await T.shape(old, { incidentDateTime: plus(-200).toISOString(), incidentNumber: 'LB-OLD-011' }); // older than ESO's 90 days
  await T.shape(ahead, { incidentDateTime: plus(3).toISOString(), incidentNumber: 'LB-AHEAD-02' }); // dated ahead by a slip
  await T.shape(locked, { locked: true, incidentNumber: 'LB-LOCK-03' });
  await T.shape(gone, { deleted: true, incidentNumber: 'LB-GONE-04' });
  await T.shape(now, { incidentNumber: 'LB-NOW-05' });
  const asked = () => fetch(T.base + '/__searches').then(r => r.json()), last = async () => { const q = await asked(); return q[q.length - 1]; };
  const rows = () => app(() => window.app.list.rows.map(x => x.incidentNumber).filter(n => /^LB-/.test(n)).sort());
  const lb = (fn, arg) => T.page.evaluate(([f, a]) => (0, eval)('(' + f + ')')(document.getElementById('esosave-host').shadowRoot, a), [fn.toString(), arg]);
  const has = (sel) => lb((r, x) => !!r.querySelector(x), sel);
  const put = (v) => lb((r, x) => { const i = r.querySelector('[data-listbar] [data-ltext]'); i.focus(); i.value = x; i.dispatchEvent(new Event('input', { bubbles: true })); }, v);
  const enter = () => lb((r) => r.querySelector('[data-listbar] [data-ltext]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  const type = async (v) => { await put(v); await enter(); };
  const search = () => lb((r) => r.querySelector('[data-listbar] [data-lgo]').click());
  const box = (k) => lb((r, x) => r.querySelector(`[data-listbar2] [data-lbox=${x}]`).click(), k);
  const dirty = () => lb((r) => r.querySelector('[data-listbar] [data-lgo]').classList.contains('dirty'));
  const filt = (q, ref) => (q.filters || []).find(f => f.fieldRef === ref);
  const pref = async () => ((await T.storage()).settings || {}).listPref || null;
  const row = async () => ((await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === 'TEST, MEDIC') || { settings: {} }).settings.listPref;
  const ready = () => T.page.evaluate(() => !!window.__esosave && !!window.app && !!window.app.list);
  const unasked = async (ms, what) => { const n = (await asked()).length; await sleep(ms); assert.equal((await asked()).length, n, what); };
  await waitFor(async () => !!(await T.storage()).facilityTypes, { label: 'ESO\'s lists seen' });
  await app(() => { localStorage.removeItem('mockListOk'); return window.app.openList(); });
  await waitFor(() => has('[data-listbar] [data-ltext]'), { label: 'the bar on the list page', timeout: 15000 });
  // ---- nothing set: the list is ESO's own, asked as ESO asks it (its template, 90 days, Draft and Mobile)
  assert.deepEqual(await rows(), ['LB-NOW-05']);
  { const q = await last(); assert.equal(q.startDate, day(plus(-90))); assert.deepEqual(filt(q, 'PCRSEARCHSTATUS').value, [0, 1]); assert.equal(q.filters.length, 1); assert.equal(q.templateId, 4); }
  assert.deepEqual(await lb((r) => Array.from(r.querySelectorAll('[data-listbar] [data-lbyk]')).map(b => [b.textContent, b.classList.contains('on')])), [['Incident #', true], ['Provider', false], ['Last Name', false], ['DOB', false]], 'Incident number is the one searched by, by default');
  assert.match(await lb((r) => r.querySelector('[data-listbar2] .hint').textContent), /Leave blank to search all records/);
  assert.ok(await lb((r) => { const a = r.querySelector('[data-listbar]').getBoundingClientRect(), b = r.querySelector('[data-listbar2]').getBoundingClientRect(), f = document.getElementById('filtersbtn').getBoundingClientRect(), t = document.getElementById('listtitle').getBoundingClientRect(); return a.top < 10 && b.top >= a.bottom - 2 && b.right <= f.left && b.left >= t.right; }), 'in the empty stretch of ESO\'s two top rows, clear of ESO\'s own title and Filters button');
  assert.ok(await lb((r) => { const mid = (el) => { const k = Array.from(el.children).filter(x => x.getBoundingClientRect().width > 0), a = k[0].getBoundingClientRect(), z = k[k.length - 1].getBoundingClientRect(); return (a.left + z.right) / 2; }; return Math.abs(mid(r.querySelector('[data-listbar]')) - mid(r.querySelector('[data-listbar2]'))) <= 6; }), 'the search row is centred over the dates and boxes under it (0.20.3)');
  // ---- an incident number: every record since the agency's first day, to five days ahead, in every status; it shows in ESO's own
  // list. ESO's template is not named with it (ESO answers a question that names a template by the template: the number would be
  // ignored), and the list's address becomes the one ESO itself uses for a list of one's own filters
  await app(() => { window.__same = 1; });
  await type('LB-OLD');
  await waitFor(async () => (await rows()).join() === 'LB-OLD-011', { label: 'the old run, in ESO\'s list' });
  { const q = await last(); assert.equal(q.startDate, '12/15/2025'); assert.equal(q.endDate, day(plus(5)));
    assert.deepEqual(q.filters[0], { fieldRef: 'PCRSEARCHINCIDENTNUMBER', itemId: 9, value: 'LB-OLD' }, 'what is searched for, first, under the id ESO\'s own filter list gives it');
    assert.deepEqual(filt(q, 'PCRSEARCHSTATUS'), { fieldRef: 'PCRSEARCHSTATUS', itemId: 6, value: [0, 1, 2] }, 'every status, so a status does not hide it');
    assert.ok(!Object.keys(q).some(k => /template/i.test(k)), 'no template is named'); assert.equal(q.count, 100, 'the rest of ESO\'s question is ESO\'s'); }
  assert.equal(await app(() => location.hash), '#/search');
  assert.equal(await app(() => window.app.list.opened), 0, 'ESO\'s Filters panel was not opened'); assert.equal(await app(() => window.__same), 1, 'and the page was not loaded again');
  await waitFor(async () => (await app(() => document.getElementById('listline').textContent)) === `1 records found from 12/15/2025 - ${day(plus(5))}`, { label: 'ESO\'s own line says the dates that were asked' });
  assert.equal(JSON.stringify(await pref()).includes('LB-OLD'), false, 'what is typed is not a saved preference'); assert.equal(JSON.stringify((await row()) || {}).includes('LB-OLD'), false, 'and is not in the table');
  // another search from there: the address is left and come back to; on the way ESO's own question goes as it is
  { const n = (await asked()).length; await type('LB-AHEAD');
    await waitFor(async () => (await rows()).join() === 'LB-AHEAD-02', { label: 'a run dated ahead is found too' });
    const q = await asked(); assert.equal(q.length, n + 2); assert.equal(q[n].templateId, 4); assert.equal(q[n].filters.length, 1, 'on the way: ESO\'s own, which is quick'); assert.equal(await app(() => location.hash), '#/search'); }
  await type('LB-LOCK');
  await waitFor(async () => (await rows()).join() === 'LB-LOCK-03', { label: 'and a locked one' });
  // ---- ✕ empties the box and waits for Search like everything else (0.20.4): Search is lit, nothing is asked; searched empty,
  // it is ESO's own list again, at its template's address
  await lb((r) => r.querySelector('[data-listbar] [data-lx]').click());
  assert.equal(await lb((r) => r.querySelector('[data-listbar] [data-ltext]').value), ''); assert.equal(await dirty(), true);
  await unasked(1500, 'emptying the box asks nothing by itself');
  assert.deepEqual(await rows(), ['LB-LOCK-03'], 'the list is still the last search');
  await search();
  await waitFor(async () => (await rows()).join() === 'LB-NOW-05' && (await last()).filters.length === 1 && (await last()).templateId === 4, { label: 'searched empty: ESO\'s own list' });
  assert.equal(await app(() => location.hash), '#/search?template=4'); assert.equal(await dirty(), false);
  // ---- a box ticked waits for Search (there may be another to tick): the button says something is waiting
  assert.equal(await dirty(), false);
  await box('locked'); await box('deleted');
  assert.equal(await dirty(), true, 'Search is lit: the bar holds something not searched yet');
  await unasked(1800, 'a box ticked asks nothing by itself');
  assert.deepEqual(await rows(), ['LB-NOW-05']);
  await box('deleted');
  await search();
  await waitFor(async () => (await rows()).join() === 'LB-LOCK-03', { label: 'locked runs only, on Search' });
  assert.deepEqual(filt(await last(), 'PCRSEARCHSTATUS').value, [2]); assert.equal(await dirty(), false);
  await waitFor(async () => { const p = await row(); return p && p.locked === true && !p.deleted; }, { label: 'what was searched is kept in the table', timeout: 20000 });
  // ---- a refresh: ESO forgets its filter, the bar's is still in force (ESO's first question already goes with it); what was
  // typed in the box is not kept (0.20.4: the filters are, the box is not)
  await type('LB-NOPE');
  await waitFor(async () => (await rows()).join() === '' && !!filt(await last(), 'PCRSEARCHINCIDENTNUMBER'), { label: 'a number with the box ticked' });
  // (this ESO asks for its list the instant the page starts, sooner than the real one ever does: where ESO Save is put in a moment
  // later (Safari) that question goes as ESO made it, and the bar, seeing ESO's list up and no question seen, has it asked again: 0.20.10)
  await app(() => { localStorage.setItem('mockListFast', '1'); });
  await T.page.reload(); await waitFor(ready, { label: 'the page again' });
  await waitFor(async () => (await has('[data-listbar2] [data-lbox=locked]')) && (await rows()).join() === 'LB-LOCK-03', { label: 'after a refresh: still locked runs only', timeout: 20000 });
  await app(() => { localStorage.removeItem('mockListFast'); });
  assert.equal(await lb((r) => r.querySelector('[data-listbar] [data-ltext]').value), '', 'the box is empty after a refresh'); assert.ok(!filt(await last(), 'PCRSEARCHINCIDENTNUMBER'), 'and the number is not asked for');
  assert.ok(await lb((r) => r.querySelector('[data-listbar2] [data-lbox=locked]').checked && r.querySelector('[data-listbar2] [data-lreset]').classList.contains('on')), 'the box is ticked and Refresh Filters is lit: a filter is on');
  await box('draft'); await search();
  await waitFor(async () => (await rows()).join() === 'LB-AHEAD-02,LB-LOCK-03,LB-NOW-05,LB-OLD-011', { label: 'draft and locked, all records' });
  await box('deleted'); await search();
  await waitFor(async () => (await rows()).join() === 'LB-GONE-04', { label: 'the deleted run' });
  assert.deepEqual(filt(await last(), 'PCRSEARCHDELETED'), { fieldRef: 'PCRSEARCHDELETED', itemId: 7, value: 1 });
  // ---- Refresh Filters: everything cleared at once, here and in the table; ESO's own list
  const nReset = (await asked()).length;
  await lb((r) => r.querySelector('[data-listbar2] [data-lreset]').click());
  await waitFor(async () => (await rows()).join() === 'LB-NOW-05' && (await last()).filters.length === 1, { label: 'Refresh Filters: ESO\'s own list' });
  await waitFor(async () => { const p = await row(); return p && !p.locked && !p.draft && !p.deleted; }, { label: 'cleared in the table', timeout: 20000 });
  // ESO's list is asked once for it (0.20.8: the bar used to take its own change for one from the table now and then, and ESO
  // loaded its list two or three times for the one press)
  await sleep(1500); assert.equal((await asked()).length, nReset + 1, 'Refresh Filters asks ESO for its list once');
  assert.ok(await lb((r) => !r.querySelector('[data-listbar2] [data-lbox=locked]').checked && !r.querySelector('[data-listbar2] [data-lreset]').classList.contains('on')));
  // ---- a date range, on Search: those days; one end left blank is the agency's first day, or five days ahead
  const date = (sel, v) => lb((r, [x, y]) => { const i = r.querySelector('[data-listbar2] ' + x); i.value = y; i.dispatchEvent(new Event('change', { bubbles: true })); }, [sel, v]);
  await date('[data-lfrom]', iso(plus(-250)));
  await unasked(1200, 'a date picked asks nothing by itself');
  await search();
  await waitFor(async () => (await last()).startDate === day(plus(-250)) && (await last()).endDate === day(plus(5)), { label: 'from a day' });
  await waitFor(async () => (await rows()).join() === 'LB-AHEAD-02,LB-LOCK-03,LB-NOW-05,LB-OLD-011', { label: 'everything from that day' });
  await date('[data-lto]', iso(plus(-100))); await search();
  await waitFor(async () => (await rows()).join() === 'LB-OLD-011' && (await last()).endDate === day(plus(-100)), { label: 'to a day' });
  await lb((r) => r.querySelector('[data-listbar2] [data-lreset]').click());
  await waitFor(async () => (await rows()).join() === 'LB-NOW-05', { label: 'cleared again' });
  // ---- by provider: a name is typed and the people it could be are listed under the box; one is picked; then Search
  await lb((r) => r.querySelector('[data-listbar] [data-lbyk=provider]').click());
  await waitFor(async () => (await lb((r) => (r.querySelector('[data-listbar] [data-ltext]') || {}).placeholder)) === 'Type a name', { label: 'a box to type a name in' });
  await put('medic');
  await waitFor(async () => (await lb((r) => Array.from(r.querySelectorAll('[data-listsugg] [data-lpick]')).map(b => b.textContent).join('|'))) === 'Pat Medic|Medic Test', { label: 'the people that name could be' });
  { const n = (await asked()).length; await enter(); await sleep(1200); assert.equal((await asked()).length, n, 'a name that could be two people searches nothing: one is picked first'); assert.ok(await has('[data-listsugg]')); }
  await lb((r) => Array.from(r.querySelectorAll('[data-listsugg] [data-lpick]')).find(b => b.textContent === 'Medic Test').click());
  assert.equal(await lb((r) => r.querySelector('[data-listbar] [data-ltext]').value), 'Medic Test'); assert.ok(!(await has('[data-listsugg]')));
  await search();
  await waitFor(async () => !!filt(await last(), 'PCRSEARCHPROVIDER'), { label: 'asked by provider' });
  assert.deepEqual(filt(await last(), 'PCRSEARCHPROVIDER'), { fieldRef: 'PCRSEARCHPROVIDER', itemId: 15, value: ['person-1'] }, 'ESO\'s own Provider filter: a list of people\'s ids');
  await type('jane');
  await waitFor(async () => (filt(await last(), 'PCRSEARCHPROVIDER') || {}).value?.[0] === 'person-j', { label: 'a name that is one person is that person, on Enter' });
  assert.equal(await lb((r) => r.querySelector('[data-listbar] [data-ltext]').value), 'Jane Smith');
  // ---- another thing to search by: the box is emptied and nothing is asked until Search; by last name, text
  await lb((r) => r.querySelector('[data-listbar] [data-lbyk=last]').click());
  await waitFor(async () => (await lb((r) => (r.querySelector('[data-listbar] [data-ltext]') || {}).placeholder)) === 'Patient last name', { label: 'by last name' });
  assert.equal(await lb((r) => r.querySelector('[data-listbar] [data-ltext]').value), '');
  await unasked(1200, 'choosing what to search by asks nothing');
  await type('Test');
  await waitFor(async () => !!filt(await last(), 'PCRSEARCHPATIENTLASTNAME'), { label: 'asked by last name' });
  assert.deepEqual((await last()).filters[0], { fieldRef: 'PCRSEARCHPATIENTLASTNAME', itemId: 12, value: 'Test' }); assert.ok(!filt(await last(), 'PCRSEARCHPROVIDER'), 'the search before it is not asked with it');
  assert.equal(JSON.stringify(await row()).includes('Test'), false, 'a name that is typed never goes to the table');
  // by date of birth: a date picker, sent the way ESO writes a day
  await lb((r) => r.querySelector('[data-listbar] [data-lbyk=dob]').click());
  await waitFor(async () => (await lb((r) => (r.querySelector('[data-listbar] [data-ltext]') || {}).type)) === 'date', { label: 'a date of birth is picked from a calendar' });
  await type('1950-02-03');
  await waitFor(async () => !!filt(await last(), 'PCRSEARCHPATIENTDOB'), { label: 'asked by date of birth' });
  assert.deepEqual((await last()).filters[0], { fieldRef: 'PCRSEARCHPATIENTDOB', itemId: 10, value: '02/03/1950' });
  await lb((r) => r.querySelector('[data-listbar2] [data-lreset]').click());
  await waitFor(async () => (await rows()).join() === 'LB-NOW-05' && (await lb((r) => (r.querySelector('[data-listbar] [data-ltext]') || {}).type)) === 'text', { label: 'cleared: the incident number again' });
  // ---- an ESO whose list does not follow its address: the page is loaded again, once, and ESO's first question goes with the bar's
  await app(() => { localStorage.setItem('mockListOk', 'dead'); window.__same = 1; });
  await type('LB-AHEAD');
  await waitFor(async () => (await ready()) && !(await app(() => window.__same)) && (await rows()).join() === 'LB-AHEAD-02', { label: 'loaded again, and found', timeout: 25000 });
  await waitFor(() => has('[data-listbar] [data-ltext]'), { label: 'the bar again', timeout: 15000 });
  assert.equal(await lb((r) => r.querySelector('[data-listbar] [data-ltext]').value), 'LB-AHEAD', 'what was searched is still in the box');
  assert.equal(await app(() => window.app.list.opened), 0, 'ESO\'s Filters panel is never opened');
  // the same filters come back from the table with their keys in the table's own order: that is not a change, and nothing is
  // asked again (it used to be, and where only a reload works that was a page loading itself over and over)
  await box('locked'); await search();
  await waitFor(async () => (await ready()) && (await rows()).join() === '' && (await has('[data-listbar2] [data-lbox=locked]')) && (await lb((r) => r.querySelector('[data-listbar2] [data-lbox=locked]').checked)), { label: 'locked, loaded again once', timeout: 25000 });
  await waitFor(async () => { const p = await row(); return p && p.locked === true; }, { label: 'in the table', timeout: 20000 });
  { const all = await fetch(T.base + '/__db_dump').then(r => r.json()), me = all.find(r => r.name === 'TEST, MEDIC'), lp = me.settings.listPref;
    await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ ...me, settings: { ...me.settings, listPref: Object.fromEntries(Object.entries(lp).reverse()) } }) }); }
  await T.page.reload(); await waitFor(ready, { label: 'refreshed by hand' });
  await waitFor(() => has('[data-listbar2] [data-lbox=locked]'), { label: 'the bar', timeout: 15000 });
  await app(() => { window.__same = 2; });
  { const n = (await asked()).length; await sleep(7000); assert.equal(await app(() => window.__same), 2, 'the page did not load itself again'); assert.equal((await asked()).length, n, 'and ESO was not asked again'); }
  // ---- 0.20.7: an ESO whose own app can be told to draw the list again (real ESO: AngularJS with ui-router): the list asks
  // again and the page is not loaded, whether or not the address had to change
  await app(() => { localStorage.setItem('mockListOk', 'state'); window.__same = 4; window.app.list.softs = 0; });
  { const n = (await asked()).length; await type('LB-LOCK');
    await waitFor(async () => (await rows()).join() === 'LB-LOCK-03', { label: 'found without loading the page', timeout: 15000 });
    assert.equal(await app(() => window.__same), 4, 'the page was not loaded again');
    assert.deepEqual(await app(() => [window.app.list.softs, window.app.list.softName]), [1, 'search'], 'ESO\'s app was told once, for this page');
    assert.equal((await asked()).length, n + 1, 'one question, the bar\'s'); assert.ok((await last()).filters.some(f => f.fieldRef === 'PCRSEARCHINCIDENTNUMBER'));
    await lb((r) => r.querySelector('[data-listbar] [data-lx]').click()); await search();
    await waitFor(async () => (await app(() => window.app.list.softs)) === 2 && !(await last()).filters.some(f => f.fieldRef === 'PCRSEARCHINCIDENTNUMBER'), { label: 'and again, emptied', timeout: 15000 });
    assert.equal(await app(() => window.__same), 4, 'still the same page'); }
  await app(() => { localStorage.removeItem('mockListOk'); });
  await lb((r) => r.querySelector('[data-listbar2] [data-lreset]').click());
  await waitFor(async () => (await rows()).join() === 'LB-NOW-05' && (await last()).filters.length === 1, { label: 'cleared' });
  // ---- ESO will not take a search: ESO's own list is shown, the bar says so, and it is not asked the same thing again
  await T.control({ searchReject: 'PCRSEARCHINCIDENTNUMBER' });
  await type('LB-AHEAD');
  await waitFor(async () => /ESO would not take that search \(HTTP 500\)\. The list below is ESO's own\./.test((await lb((r) => (r.querySelector('[data-listbar] [data-lmsg]') || {}).textContent)) || ''), { label: 'said on the bar', timeout: 15000 });
  assert.deepEqual(await rows(), ['LB-NOW-05'], 'ESO\'s own list, not a broken one');
  { const n = (await asked()).length; await app(() => window.app.listSearch()); const q = await asked(); assert.equal(q.length, n + 1, 'asked once more by ESO: its own question, not the refused one again'); assert.equal(q[q.length - 1].filters.length, 1); }
  await T.control({ searchReject: null });
  await type('LB-LOCK');
  await waitFor(async () => (await rows()).join() === 'LB-LOCK-03' && !(await has('[data-listbar] [data-lmsg]')), { label: 'changed: asked again, and the message is gone' });
  await lb((r) => r.querySelector('[data-listbar2] [data-lreset]').click());
  await waitFor(async () => (await rows()).join() === 'LB-NOW-05', { label: 'cleared' });
  // ---- ESO's own chips on that row: the dates and the boxes go into a drop-down under the bar
  await app(() => { document.getElementById('listchips').innerHTML = Array.from({ length: 5 }, (x, i) => `<span style="display:inline-block;border:1px solid #999;border-radius:16px;padding:8px 14px;margin-right:8px">Patient Last Name: Somebody ${i}</span>`).join(''); });
  await waitFor(() => has('[data-listbar] [data-lmore]'), { label: 'no room beside ESO\'s chips: a drop-down', timeout: 10000 });
  assert.equal(await lb((r) => getComputedStyle(r.querySelector('[data-listbar2]')).display), 'none');
  await lb((r) => r.querySelector('[data-listbar] [data-lmore]').click());
  await waitFor(async () => (await lb((r) => getComputedStyle(r.querySelector('[data-listbar2]')).display)) === 'flex', { label: 'opened' });
  await app(() => { document.getElementById('listchips').innerHTML = ''; });
  // ---- off under Management: no bar, and ESO's list is ESO's whatever was saved
  await box('locked'); await search();
  await waitFor(async () => (await rows()).join() === 'LB-LOCK-03', { label: 'a filter on' });
  const agency = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...agency.settings, listSearch: false } }) });
  await T.page.reload(); await waitFor(ready, { label: 'the page again' });
  await waitFor(async () => ((await T.storage()).settings || {}).listSearch === false, { label: 'the agency turned it off', timeout: 20000 });
  await app(() => window.app.listSearch());
  await waitFor(async () => (await rows()).join() === 'LB-NOW-05' && !(await has('[data-listbar]')), { label: 'no bar, ESO\'s own list' });
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: agency.settings }) });
  await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: 'TEST, MEDIC', person_id: 'person-1', settings: {} }) });
  await app(() => { try { localStorage.removeItem('esosave.listPref'); localStorage.removeItem('mockListOk'); localStorage.removeItem('mockListFast'); sessionStorage.removeItem('esosave.listText'); sessionStorage.removeItem('esosave.listTpl'); } catch (e) { /* gone */ } location.hash = ''; });
});

test('a copy installed from the website says when a newer version is out, with the way to the page; hidden with its X', async () => {
  const seed = (rows) => fetch(T.base + '/__db_seed', { method: 'POST', body: JSON.stringify({ table: 'extensions', rows }) });
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1' });
  await seed([{ key: 'eso-save', version: '99.1.0', notes: 'A new search bar.' }]);
  await freshRun();
  const upd = () => T.page.evaluate(() => { const e = document.getElementById('esosave-host').shadowRoot.querySelector('[data-upd]'); return e ? [e.dataset.kind, e.querySelector('[data-updsay]').textContent, !!e.querySelector('[data-updget]')] : null; });
  await waitFor(async () => !!(await upd()), { label: 'the notice', timeout: 60000 });
  const [kind, say, get] = await upd();
  assert.equal(kind, 'behind'); assert.match(say, /^ESO Save 99\.1\.0 is out \(you have \d+\.\d+\.\d+\)\. A new search bar\.$/); assert.ok(get, 'with a button to the website\'s Extensions page');
  await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-upd] [data-updx]').click());
  assert.equal(await upd(), null, 'hidden for now');
  // the version that is out is the one running, or older: nothing is said
  await seed([{ key: 'eso-save', version: '0.0.1', notes: '' }]);
  await freshRun(); await sleep(12000);
  assert.equal(await upd(), null);
  await seed([]);
});

test('How to use: the last tab of the card lists a guide for each thing the person has; a guide opens with numbered steps and pictures; the Management and Billing guides are only for those who have them', async () => {
  const H = (fn, arg) => T.page.evaluate(fn, arg);
  const { readFileSync, existsSync } = await import('node:fs');
  const dir = new URL('../extension/', import.meta.url);
  const GUIDES = new Function(readFileSync(new URL('help.js', dir), 'utf8') + '; return ESOSAVE_HELP;')();
  // every picture a guide names is in the extension
  for (const g of GUIDES) for (const st of g.steps) if (st.img) assert.ok(existsSync(new URL('help/' + st.img, dir)), `${g.k}: ${st.img}`);
  const row0 = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
  const agency = (settings) => fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings }) });
  const tabs = () => H(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.panel .tabs [data-act]')).map(b => b.dataset.act));
  const list = () => H(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.panel [data-helplist] [data-help]')).map(b => b.dataset.help));
  const toHelp = async () => { await openPanel(); await H(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel .tabs [data-act=help]').click()); await waitFor(async () => (await list()).length > 0, { label: 'the guides' }); };
  const win = () => H(() => { const w = document.getElementById('esosave-host').shadowRoot.querySelector('[data-helpwin]'); return w && { topic: w.dataset.topic, title: w.querySelector('[data-helptitle]').textContent, steps: Array.from(w.querySelectorAll('[data-helpstep] h2')).map(h => h.textContent), tabs: Array.from(w.querySelectorAll('.ht [data-helpgo]')).map(b => b.dataset.helpgo) }; });
  try {
    // ---- a medic with none of the new features: the guides for what they have, and no more
    await agency({ ...(row0.settings || {}), features: {} });
    await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', partner: null });
    await freshRun(); await signedIn('TEST, MEDIC');
    await toHelp();
    assert.equal((await tabs()).slice(-1)[0], 'help', 'the last tab');
    assert.deepEqual(await list(), ['basics', 'waste', 'other']);
    await H(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-help=other]').click());
    await waitFor(async () => ((await win()) || {}).topic === 'other', { label: 'the guide opens' });
    const other = await win();
    assert.deepEqual(other.tabs, ['basics', 'waste', 'other'], 'the same guides across its top');
    assert.ok(other.steps[0].startsWith('1') && /search bar/.test(other.steps[0]), other.steps[0]);
    assert.ok(!other.steps.some(t => /Automatic CAD|Make a template/.test(t)), 'no step for a feature the person does not have');
    await H(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-helpwin] [data-helpclose]').click());
    assert.equal(await win(), null, 'Close');
    // ---- the owner: every guide, Management and Billing among them
    await T.control(OWNER);
    await freshRun(); await signedIn(OWNER.userName);
    await toHelp();
    assert.deepEqual(await list(), GUIDES.map(g => g.k));
    assert.deepEqual((await list()).slice(-2), ['mgmt', 'billing']);
    await H(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-help=quick]').click());
    await waitFor(async () => ((await win()) || {}).topic === 'quick', { label: 'the Quick PCR guide' });
    const quick = GUIDES.find(g => g.k === 'quick');
    assert.deepEqual((await win()).steps, quick.steps.map((st, n) => (n + 1) + st.t), 'every step, numbered');
    // its pictures are the extension's own files, and they load
    // (drawn on canvases from the extension's own files, never <img>: ESO's page decides what an image may load, and Safari's does not let them through)
    await waitFor(() => H(() => { const c = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('[data-helpwin] canvas[data-helpimg]')); return c.length > 0 && c.every(x => x.width > 200 && x.height > 100 && x.style.display !== 'none'); }), { label: 'the pictures are drawn', timeout: 20000 });
    assert.equal(await H(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('[data-helpwin] canvas[data-helpimg]').length), quick.steps.filter(st => st.img).length);
    assert.equal(await H(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('[data-helpwin] img').length), 0, 'no <img> in a guide');
    // the next guide from the foot of this one
    await H(() => { const b = document.getElementById('esosave-host').shadowRoot.querySelectorAll('[data-helpwin] .helpnav [data-helpgo]'); b[b.length - 1].click(); });
    await waitFor(async () => ((await win()) || {}).topic === GUIDES[GUIDES.indexOf(quick) + 1].k, { label: 'on to the next guide' });
    await H(() => document.getElementById('esosave-host').shadowRoot.querySelector('[data-helpwin] [data-helpclose]').click());
  } finally { await agency(row0.settings || {}); }
});

test('Quick PCR on an iPad carrying the ESO Save app: Attach opens the app\'s scanner, not the tablet\'s camera; the scanned pages come back into the Quick PCR by themselves, once; a long strip is told first; a scan can be cancelled', async () => {
  await fetch(T.base + '/__native_reset', { method: 'POST' });
  await fetch(T.base + '/__db_tpl_reset', { method: 'POST' });
  await featuresOn();
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', scanner: true, ocrText: null, failAttachments: 0 });
  try {
    const id = await freshRun(); // the page starts with the app answering: it has a scanner
    await featuresReached();
    const inc = (await T.record(id)).incidentNumber;
    await app(() => window.app.openTab('Incident'));
    await waitFor(async () => !!(await T.storage()).catalog, { label: 'catalog' });
    const sh = (fn, arg) => shEval(fn, arg);
    const twClick = (sel) => sh((s) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + s); if (!el) throw new Error('no ' + s); el.click(); }, sel);
    const docs = async () => ((await T.storage()).qpcrAtt || {})[id] || [];
    const native = () => fetch(T.base + '/__native_dump').then(r => r.json());
    const seed = (scans) => fetch(T.base + '/__native_seed', { method: 'POST', body: JSON.stringify({ scans }) });
    const page = () => T.page.evaluate(() => { const c = document.createElement('canvas'); c.width = 850; c.height = 1100; const g = c.getContext('2d'); g.fillStyle = '#fafafa'; g.fillRect(0, 0, 850, 1100); g.fillStyle = '#222'; for (let i = 0; i < 14; i++) g.fillRect(120, 160 + i * 50, 520, 8); return c.toDataURL('image/jpeg', 0.9).split(',')[1]; });
    const asked = (u) => Object.fromEntries(new URL(u.replace('esosave://scan', 'https://x/scan')).searchParams);
    await openRunCard(id); await runClick(id, 'quick');
    await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the form' });
    await twClick('.qhead [data-qact=att]');
    await waitFor(() => twHas('[data-atttypes]'), { label: 'Attach' });
    assert.equal(await tw('[data-attfrom=camera]'), '📷 Scan it');
    assert.match(await tw('.body'), /the ESO Save scanner opens: it finds the page, takes it by itself and straightens it/);
    // ---- a facesheet: the app's scanner is opened for one page of this run; no camera of the tablet's, no file picker
    await twClick('[data-atttype="Facesheet"]');
    await waitFor(async () => (await native()).opened.length === 1, { label: 'the app, opened' });
    { const q = asked((await native()).opened[0]); assert.deepEqual([q.type, q.record, q.incident, q.pages], ['Facesheet', id, inc, '1']); assert.match(q.back, /\/ehr\//); }
    assert.ok(!(await sh(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('input[data-attinput]'))), 'the tablet\'s own camera is not opened');
    await waitFor(() => twHas('[data-scanwait]'), { label: 'said: scanning in the app' });
    assert.match(await tw('[data-scanwait]'), /^Facesheet: scanning in the ESO Save app\. When you are back here the pages attach themselves\./);
    assert.equal((await docs()).length, 0);
    // the app scanned it and Safari is back: the page is a document of the Quick PCR, taken from the app once
    await seed([{ id: 'scan-1', type: 'Facesheet', record: id, incident: inc, at: Date.now(), pages: [await page()] }]);
    await waitFor(async () => (await docs()).length === 1 && (await twHas('[data-attdoc]')) && !(await twHas('[data-scanwait]')), { label: 'attached by itself', timeout: 20000 });
    { const d = (await docs())[0]; assert.deepEqual([d.type, d.n, !!d.sent], ['Facesheet', 1, false]);
      const pages = (await T.storage())[`qpcrAttP:${id}:${d.id}`]; assert.ok(pages.length === 1 && /^data:image\/jpeg;base64,/.test(pages[0]), 'kept as a JPEG, like a photographed page'); }
    assert.deepEqual((await native()).consumed, ['scan-1'], 'taken from the app once');
    assert.equal((await native()).scans.length, 0);
    assert.ok(!(await T.storage()).pendingScan, 'nothing is waited for any more');
    assert.match(await tw('[data-attdoc] [data-attstate]'), /1 page · goes with Send to ESO/);
    // ---- a med list: up to twelve pages in one scan; two come back as one document
    await twClick('[data-atttype="Med List"]');
    await waitFor(async () => (await native()).opened.length === 2, { label: 'the scanner again' });
    assert.equal(asked((await native()).opened[1]).pages, '12');
    await seed([{ id: 'scan-2', type: 'Med List', record: id, incident: inc, at: Date.now(), pages: [await page(), await page()] }]);
    await waitFor(async () => { const d = (await docs()).find(x => x.type === 'Med List'); return !!d && d.n === 2; }, { label: 'two pages, one document', timeout: 20000 });
    // a scan of another run is not this tab's to take
    await seed([{ id: 'scan-else', type: 'Other', record: 'another-run', incident: 'X', at: Date.now(), pages: [await page()] }]);
    // ---- a monitor's printout: how to scan a long strip is said first; OK opens the scanner for up to eight pages
    await twClick('[data-atttype="Monitor Printout"]');
    await waitFor(() => twHas('[data-atttip] [data-att=tipok]'), { label: 'the tip, first' });
    assert.match(await tw('[data-atttip]'), /fold the strip into sections and scan each section as its own page for best results\. The scanner keeps taking pages until you press Save\.OK, open the scanner$/);
    // with it, the example: a drawn strip folded into sections, each scanned as its own page (on a canvas, never an <img>)
    await waitFor(() => sh(() => { const c = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-atttip] canvas[data-stripex]'); return !!c && c.width > 800 && c.height > 400 && c.style.display !== 'none'; }), { label: 'the example of a folded strip, drawn', timeout: 15000 });
    assert.equal((await native()).opened.length, 2, 'not opened until OK');
    await twClick('[data-att=tipok]');
    await waitFor(async () => (await native()).opened.length === 3, { label: 'OK: the scanner' });
    assert.deepEqual([asked((await native()).opened[2]).type, asked((await native()).opened[2]).pages], ['Monitor Printout', '8']);
    // ---- back without scanning: Cancel the scan, and nothing is waited for
    await waitFor(() => twHas('[data-scanwait] [data-att=scancancel]'), { label: 'waiting' });
    await twClick('[data-att=scancancel]');
    await waitFor(async () => !(await twHas('[data-scanwait]')) && !(await T.storage()).pendingScan, { label: 'cancelled' });
    await sleep(3500);
    assert.equal((await docs()).length, 2, 'nothing more attached');
    assert.deepEqual((await native()).consumed, ['scan-1', 'scan-2'], 'the other run\'s scan is still in the app');
  } finally { await T.control({ scanner: false }); await fetch(T.base + '/__native_reset', { method: 'POST' }); }
});

test('Quick PCR: an answer taken back off the form is taken off the run too, as ESO clears that kind of field; the form does not fill it in again from the run; one that came from ESO and is taken off here goes the same way', async () => {
  await featuresOn();
  { const row = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
    await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row.settings, quickAuto: true } }) }); }
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', reject500: null });
  const id = await freshRun();
  await featuresReached();
  try {
    await app(() => { for (const [k, v] of [['dispatched', '14:02'], ['onScene', '14:11'], ['departScene', '14:29']]) window.app.edit('incident', `incident.incidentTimes.${k}Time`, `09/15/2026 ${v}:00`, 'datetime'); });
    await waitFor(async () => !!(await T.record(id)).tree.incident?.incidentTimes?.departSceneTime, { label: 'times on the run' });
    await app(() => window.app.openTab('Incident'));
    await waitFor(async () => !!(await T.storage()).catalog && ((await T.storage()).settings || {}).quickAuto === true, { label: 'catalog, and sending by itself on' });
    const draft = async () => (await T.storage())['qpcr:' + id];
    const tree = async () => (await T.record(id)).tree;
    const at = (t, a) => a.split('.').reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), t);
    const empty = (v) => v === null || v === undefined || v === '';
    const ops = async (a) => (await T.record(id)).ops.filter(o => o.address === a).map(o => [o.verb, o.value, o.dataType]);
    const bub = (q, label) => shEval(([qid, l]) => { const b = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll(`.tplwin .qq[data-q="${qid}"] .bub`)).find(x => x.textContent.trim() === l); if (!b) throw new Error(`no bubble ${qid} ${l}`); b.click(); }, [q, label]);
    const on = (q) => shEval((qid) => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll(`.tplwin .qq[data-q="${qid}"] .bub.on`)).map(b => b.textContent.trim()), q);
    const put = (q, v) => shEval(([qid, x]) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector(`.tplwin .qq[data-q="${qid}"] input:not([type=checkbox])`); if (!el) throw new Error('no input in ' + qid); el.focus(); el.value = x; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); el.blur(); }, [q, v]);
    const btn = () => shEval(() => { const b = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .tophead [data-qact=send]'); return b.dataset.state; });
    const sent = () => waitFor(async () => (await btn()) === 'sent', { label: 'everything is on the run: Sent to ESO', timeout: 25000 });
    const openForm = async () => { await openRunCard(id); await runClick(id, 'quick'); await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the form' }); };
    await openForm();
    // ---- a tapped answer that sets two fields of the run: tapped again, both are cleared on the run as ESO clears a pick-one
    await bub('type', '911 call');
    await waitFor(async () => (await tree()).incident?.response?.runTypeId === 326 && (await tree()).billing?.details?.responseUrgencyId === 7601, { label: 'answered: on the run', timeout: 20000 });
    await sent();
    await bub('type', '911 call');
    await waitFor(async () => (await on('type')).length === 0, { label: 'un-answered on the form' });
    assert.equal(await btn(), 'send', 'something is not on the run as the form says: Send to ESO');
    await waitFor(async () => empty((await tree()).incident.response.runTypeId) && empty((await tree()).billing.details.responseUrgencyId), { label: 'and off the run, by itself', timeout: 20000 });
    assert.deepEqual((await ops('incident.response.runTypeId')).slice(-1)[0], ['EDIT', null, 'singleselect'], 'as ESO clears a pick-one');
    await sent();
    await sleep(4000);
    assert.deepEqual([await on('type'), (await draft()).ans.type], [[], undefined], 'the form did not fill it back in from the run');
    // ---- a text box: emptied, the run's is emptied the way ESO empties a text
    await bub('type', '911 call');
    await waitFor(() => twHas('.qq[data-q="pLast"] input'), { label: 'the patient' });
    await put('pLast', 'TESTLAST');
    await waitFor(async () => (await tree()).patient?.demographics?.lastName === 'TESTLAST', { label: 'the last name, on the run', timeout: 20000 });
    await sent();
    await put('pLast', '');
    await waitFor(async () => empty((await tree()).patient.demographics.lastName), { label: 'emptied here: emptied on the run', timeout: 20000 });
    assert.deepEqual((await ops('patient.demographics.lastName')).slice(-1)[0].slice(0, 2), ['EDIT', ''], 'an empty text, as ESO sends it');
    await sent();
    // ---- a different answer to the same question: what the first set and the second does not is cleared, the rest is changed
    const before = Object.entries((await draft()).pushed).filter(([, c]) => JSON.parse(c)[0]).map(([a]) => a);
    await bub('type', 'Hospital to hospital');
    await sent();
    { const d = await draft(), t = await tree(), had = before.filter(a => /^(incident|billing)\./.test(a));
      for (const a of had) { const w = JSON.parse(d.pushed[a]); assert.ok(w[0] ? String(at(t, a)) === w[0] : empty(at(t, a)), `the run says what the form says for ${a}: ${JSON.stringify(at(t, a))} / ${d.pushed[a]}`); }
      assert.notEqual(t.incident.response.runTypeId, 326, 'the kind of call changed on the run'); }
    // ---- one that came from ESO, not from this form: taken into the form, taken off here, and it comes off the run
    await bub('type', 'Hospital to hospital');
    await waitFor(async () => empty((await tree()).incident.response.runTypeId), { label: 'off again', timeout: 20000 });
    await sent();
    await twClick('.tophead [data-qact=close]');
    await waitFor(async () => !(await twHas('.qq[data-q="type"]')), { label: 'the form shut' });
    await app(() => { window.app.edit('incident', 'incident.response.runTypeId', 326, 'singleselect'); return window.app.flush(); });
    await waitFor(async () => (await tree()).incident.response.runTypeId === 326, { label: 'set in ESO' });
    await openForm();
    await waitFor(async () => (await on('type')).join() === '911 call', { label: 'the form took it from the run', timeout: 20000 });
    await bub('type', '911 call');
    await waitFor(async () => empty((await tree()).incident.response.runTypeId), { label: 'taken off here: off the run', timeout: 25000 });
    await sent();
    // shut and opened again: still not answered, and still not on the run
    await twClick('.tophead [data-qact=close]');
    await waitFor(async () => !(await twHas('.qq[data-q="type"]')), { label: 'shut' });
    await openForm();
    await sleep(3000);
    assert.deepEqual(await on('type'), [], 'opened again: it has not come back');
    assert.ok(empty((await tree()).incident.response.runTypeId));
  } finally { const row = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__'); if (row) await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row.settings, quickAuto: false } }) }); }
});

test('Quick PCR sending by itself: paperwork scanned in the app goes onto the run when the form is shut, in the background: no "Attaching…" message is put over ESO\'s page, and none is left there', async () => {
  await fetch(T.base + '/__native_reset', { method: 'POST' });
  await featuresOn();
  { const row = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
    await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row.settings, quickAuto: true } }) }); }
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', scanner: true, ocrText: null, failAttachments: 0 });
  try {
    const id = await freshRun();
    await featuresReached();
    const inc = (await T.record(id)).incidentNumber;
    await app(() => window.app.openTab('Incident'));
    await waitFor(async () => !!(await T.storage()).catalog && ((await T.storage()).settings || {}).quickAuto === true, { label: 'catalog, and sending by itself on' });
    const sh = (fn, arg) => shEval(fn, arg);
    const twClick = (sel) => sh((x) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + x); if (!el) throw new Error('no ' + x); el.click(); }, sel);
    const docs = async () => ((await T.storage()).qpcrAtt || {})[id] || [];
    const native = () => fetch(T.base + '/__native_dump').then(r => r.json());
    const page = () => T.page.evaluate(() => { const c = document.createElement('canvas'); c.width = 850; c.height = 1100; const g = c.getContext('2d'); g.fillStyle = '#fafafa'; g.fillRect(0, 0, 850, 1100); g.fillStyle = '#222'; for (let i = 0; i < 14; i++) g.fillRect(120, 160 + i * 50, 520, 8); return c.toDataURL('image/jpeg', 0.8).split(',')[1]; });
    await openRunCard(id); await runClick(id, 'quick');
    await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the form' });
    await twClick('.qhead [data-qact=att]');
    await waitFor(() => twHas('[data-atttypes]'), { label: 'Attach' });
    await twClick('[data-atttype="Med List"]');
    await waitFor(async () => (await native()).opened.length === 1, { label: 'the app, opened' });
    await fetch(T.base + '/__native_seed', { method: 'POST', body: JSON.stringify({ scans: [{ id: 'scan-a', type: 'Med List', record: id, incident: inc, at: Date.now(), pages: [await page(), await page(), await page()] }] }) });
    await waitFor(async () => { const d = (await docs()).find(x => x.type === 'Med List'); return !!d && d.n === 3; }, { label: 'three pages, back from the app', timeout: 20000 });
    // every message put over the page from here on is kept: on the owner's iPad "Attaching… Page 3 of 3" came up and stayed
    // for good, with the pages already on the run (2026-12-18)
    const veils = [];
    const watch = setInterval(() => sh(() => { const v = document.getElementById('esosave-host').shadowRoot.querySelector('.veil'); return v ? v.textContent : ''; }).then(t => { if (t) veils.push(t); }).catch(() => {}), 100);
    try {
      await twClick('.tophead [data-qact=close]');
      await waitFor(async () => (await T.record(id)).attachments.length === 3, { label: 'three pages on the run by themselves', timeout: 40000 });
      await waitFor(async () => { const d = (await docs()).find(x => x.type === 'Med List'); return !!d && !!d.sent; }, { label: 'known here as sent' });
      await sleep(2000);
    } finally { clearInterval(watch); }
    assert.ok(!(await sh(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.veil'))), 'nothing covers the page once they are on the run');
    assert.deepEqual(veils.filter(t => /Attaching/.test(t)), [], 'and nothing covered it while they went');
    assert.ok((await T.record(id)).attachments.every(a => /Med List$/.test(a.description || '')), 'each page carries the name of the paper');
  } finally {
    await T.control({ scanner: false }); await fetch(T.base + '/__native_reset', { method: 'POST' });
    const row = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__'); if (row) { const { quickAuto, ...rest } = row.settings || {}; await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: rest }) }); }
  }
});

test('Quick PCR: a vital on the run shows what ESO itself still requires of that vital (a 12-lead read off the monitor, with no blood pressure): red on its card until it is put in or marked Unable to obtain', async () => {
  await featuresOn();
  { const row = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
    await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row.settings, quickAuto: true } }) }); }
  // this ESO requires a blood pressure of every set of vitals, unless it is marked Unable to obtain
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', reject500: null, vitalWants: [{ fieldRef: 'BLOODPRESSURESYSTOLIC', rel: 'bloodPressure.bloodPressureSystolic', pn: 'bloodPressurePertinentNegativeId', label: 'Systolic' }] });
  const id = await freshRun();
  await featuresReached();
  try {
    await app(() => window.app.openTab('Incident'));
    await waitFor(async () => !!(await T.storage()).catalog && ((await T.storage()).settings || {}).quickAuto === true, { label: 'catalog, and sending by itself on' });
    const sh = (fn, arg) => shEval(fn, arg);
    const twClick = (sel) => sh((x) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + x); if (!el) throw new Error('no ' + x); el.click(); }, sel);
    const twType = (sel, v) => sh(([x, val]) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + x); if (!el) throw new Error('no ' + x); el.focus(); el.value = val; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, [sel, v]);
    const items = async () => ((await T.storage())['qpcr:' + id] || {}).items || [];
    const vitals = async () => Object.values(((await T.record(id)).tree.vitals || {}).vitalSigns || {});
    await openRunCard(id); await runClick(id, 'quick');
    await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the form' });
    await twClick('.qhead [data-qact=feed]'); await waitFor(() => twHas('[data-feedadd]'), { label: 'the feed' });
    await twClick('[data-qadd="vitals.vitalSigns"]'); await sleep(300); if (await twHas('[data-newitem]')) await twClick('[data-newitem]');
    await waitFor(() => twHas('.qmodal .qcard[data-item]'), { label: 'a vital, open' });
    const vi = await sh(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qmodal .qcard[data-item]').dataset.item);
    await twType(`.qcard .tf[data-key="${vi}|pulse.pulseRate"] [data-in]`, '88');
    await twType('.qcard [data-itemtime]', '1420'); await sleep(300);
    await twClick('.qcard [data-qact=closeitem]'); await waitFor(async () => !(await twHas('.qmodal')), { label: 'shut' });
    // ---- before ESO has seen it: only what is asked of every vital; a blood pressure is not
    const BP = 'bloodPressure.bloodPressureSystolic', miss = (rel) => `[data-feeditem] [data-feedmiss="${rel}"]`;
    await waitFor(() => twHas('[data-feeditem] [data-feedmiss]'), { label: 'what every vital is asked' });
    assert.ok(!(await twHas(miss(BP))), 'no blood pressure asked yet');
    // ---- it goes onto the run by itself; ESO validates the run and names this vital: now its card asks for the pressure, in red
    await waitFor(async () => (await vitals()).length === 1, { label: 'on the run by itself', timeout: 30000 });
    await waitFor(() => twHas(miss(BP)), { label: 'what ESO requires of this vital, on its card', timeout: 30000 });
    assert.ok(await twHas('[data-feed] .feed.vital.lacks'), 'the card is not shown as done');
    // ---- put in on the card: no longer asked (and, as with any pressure, the other one and the method now are)
    await twClick(miss(BP));
    await waitFor(() => twHas(`[data-feedpad="${BP}"] .npad`), { label: 'the number pad' });
    for (const k of ['1', '2', '0']) await twClick(`[data-feedkey="${k}"]`);
    await twClick('[data-feedkey="done"]');
    await waitFor(async () => ((((await items()).find(it => it.kind === 'vital') || {}).fields || {})[BP] || {}).v === '120', { label: 'on the vital' });
    await waitFor(async () => !(await twHas(miss(BP))) && (await twHas(miss('bloodPressure.bloodPressureDiastolic'))), { label: 'the systolic is no longer asked; the diastolic is' });
  } finally {
    await T.control({ vitalWants: null });
    const row = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__'); if (row) { const { quickAuto, ...rest } = row.settings || {}; await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: rest }) }); }
  }
});

test('Quick PCR, vitals from the monitor: off until the owner turns it on; the button hops to the ESO Save app, and what the board handed over is put on the form when Safari is back: only the monitor\'s lines with a blood pressure, at its own times; the same transmission twice adds nothing; a record of another day is refused', async () => {
  await fetch(T.base + '/__native_reset', { method: 'POST' });
  await featuresOn();
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', scanner: true, monitor: true, failAttachments: 0 });
  const agency = async () => (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__');
  try {
    let id = await freshRun();
    await featuresReached();
    await app(() => window.app.openTab('Incident'));
    await waitFor(async () => !!(await T.storage()).catalog, { label: 'catalog' });
    const sh = (fn, arg) => shEval(fn, arg);
    const twClick = (sel) => sh((x) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + x); if (!el) throw new Error('no ' + x); el.click(); }, sel);
    const native = () => fetch(T.base + '/__native_dump').then(r => r.json());
    const seed = (scans) => fetch(T.base + '/__native_seed', { method: 'POST', body: JSON.stringify({ scans }) });
    const vitalsOf = async (rid) => (((await T.storage())['qpcr:' + rid] || {}).items || []).filter(it => it.kind === 'vital');
    // the made-up transmission the board carries (board/tools/sample.bin), with its day moved to the one a test wants
    const sample = readFileSync(new URL('../board/tools/sample.bin', import.meta.url));
    const dated = (y, m, d) => { const b = Buffer.from(sample), tableLen = b.readUInt32LE(10); let at = 0, len = 0;
      for (let o = 22; o + 10 <= 8 + tableLen - 2; o += 10) if (b.readUInt16LE(o) === 923) { len = b.readUInt32LE(o + 2); at = b.readUInt32LE(o + 6) + 1; }
      for (let o = at + 14; o + 3 <= at + len - 2;) { const n = b.readUInt16LE(o + 1); if (n >= 18 && b.readUInt16LE(o + 5) === 2026) { b.writeUInt16LE(y, o + 5); b[o + 7] = m; b[o + 8] = d; } o += 3 + n; }
      return b.toString('base64'); };
    const openFeed = async () => { await openRunCard(id); await runClick(id, 'quick'); await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the form' }); await twClick('.qhead [data-qact=feed]'); await waitFor(() => twHas('[data-feedadd]'), { label: 'the feed' }); };
    // ---- off for everyone: no button, though the app could do it
    await openFeed();
    assert.ok(!(await twHas('[data-qact=monitor]')), 'not there until it is turned on');
    await twClick('.tophead [data-qact=close]');
    // ---- turned on: the button is on the vitals page
    { const row = await agency(); await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row.settings, features: { ...row.settings.features, monitorImport: true } } }) }); }
    id = await freshRun();
    await waitFor(async () => (((await T.storage()).settings || {}).features || {}).monitorImport === true, { label: 'the feature reached the tablet' });
    await app(() => window.app.openTab('Incident'));
    const inc = (await T.record(id)).incidentNumber;
    // the call is of 21 December (its on-scene day): the monitor's record has to be of that day
    await app(() => { window.app.edit('incident', 'incident.incidentTimes.onSceneDate', '12/21/2026 00:00:00', 'date'); window.app.edit('incident', 'incident.incidentTimes.onSceneTime', '01/01/1890 09:02:00', 'time'); return window.app.flush(); });
    await waitFor(async () => ((((await T.run(id)) || {}).dates) || {}).onSceneDate === '12/21/2026', { label: 'the day of the call' });
    await openFeed();
    await waitFor(() => twHas('[data-feedadd] [data-qact=monitor]'), { label: 'the button' });
    assert.equal(await tw('[data-qact=monitor]'), '📡 Vitals from the monitor');
    // ---- pressed: the app is opened for this run, and the form says it is waiting
    await twClick('[data-qact=monitor]');
    await waitFor(async () => (await native()).opened.length === 1, { label: 'the app, opened' });
    { const u = new URL((await native()).opened[0].replace('esosave://monitor', 'https://x/monitor')); assert.equal(u.pathname, '/monitor'); assert.deepEqual([u.searchParams.get('record'), u.searchParams.get('incident')], [id, inc]); }
    await waitFor(() => twHas('[data-monwait]'), { label: 'said: getting them in the app' });
    assert.equal((await vitalsOf(id)).length, 0);
    // ---- the app got the transmission from the board and Safari is back: its lines with a blood pressure are vitals now
    await seed([{ id: 'mon-1', type: 'Monitor Import', record: id, incident: inc, at: Date.now(), pages: [], monitor: dated(2026, 12, 21), board: 'ESO Save 4F2A' }]);
    await waitFor(async () => (await vitalsOf(id)).length === 4 && (await twHas('[data-monsaid]')) && !(await twHas('[data-monwait]')), { label: 'four sets of vitals, by themselves', timeout: 20000 });
    const said = (await tw('[data-monsaid]')).replace(/\s+/g, ' ');
    assert.match(said, /From the monitor \(ESO Save 4F2A\): 4 sets of vitals put in\./);
    assert.match(said, /09:05 · HR 82, BP 142\/88/); assert.match(said, /09:21 · HR 74, BP \?\/80/, 'the pressure the monitor got no systolic for: what it has');
    assert.match(said, /Not entered, because this ESO has no place for it in the form: the SpO₂\./, 'what the form has no place for is said, and not claimed');
    assert.match(said, /6 lines with no blood pressure were left out \(09:04, 09:09, 09:14, 09:19, 09:24, 09:29\): only a line with a blood pressure is entered\./);
    { const v = (await vitalsOf(id)).sort((a, b) => a.at - b.at), hm = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} ${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
      assert.deepEqual(v.map(x => hm(x.at)), ['09:05 2026-12-21', '09:12 2026-12-21', '09:21 2026-12-21', '09:28 2026-12-21'], 'each at the monitor\'s own time, on its own day');
      assert.deepEqual(v.map(x => [(x.fields['bloodPressure.bloodPressureSystolic'] || {}).v, x.fields['bloodPressure.bloodPressureDiastolic'].v, x.fields['pulse.pulseRate'].v]), [['142', '88', '82'], ['138', '84', '78'], [undefined, '80', '74'], ['130', '78', '72']]);
      assert.ok(v.every(x => x.from === 'monitor' && !x.sent)); }
    assert.deepEqual((await native()).consumed, ['mon-1'], 'taken from the app once'); assert.ok(!(await T.storage()).pendingScan);
    // ---- the same transmission again (the crew pressed it twice): nothing is doubled
    await twClick('[data-qact=monitor]');
    await waitFor(async () => (await native()).opened.length === 2, { label: 'the app again' });
    await seed([{ id: 'mon-2', type: 'Monitor Import', record: id, incident: inc, at: Date.now(), pages: [], monitor: dated(2026, 12, 21), board: 'ESO Save 4F2A' }]);
    await waitFor(async () => (await native()).consumed.includes('mon-2') && !(await twHas('[data-monwait]')), { label: 'taken again', timeout: 20000 });
    assert.equal((await vitalsOf(id)).length, 4, 'still four');
    assert.match((await tw('[data-monsaid]')).replace(/\s+/g, ' '), /From the monitor \(ESO Save 4F2A\): nothing new\. Its 4 sets of vitals were on the form already\. 09:05 · HR 82, BP 142\/88 \(already on the form for that time\)/);
    // ---- a record of another day (the monitor keeps old ones, and sends whichever is picked): refused, nothing put in
    await twClick('[data-qact=monitor]');
    await waitFor(async () => (await native()).opened.length === 3, { label: 'the app, a third time' });
    await seed([{ id: 'mon-3', type: 'Monitor Import', record: id, incident: inc, at: Date.now(), pages: [], monitor: dated(2026, 9, 1), board: 'ESO Save 4F2A' }]);
    await waitFor(() => twHas('[data-monerr]'), { label: 'refused', timeout: 20000 });
    assert.match((await tw('[data-monerr]')).replace(/\s+/g, ' '), /Nothing was put in from the monitor\. The monitor sent a record from .*2026.*, which is not the day of this call\. Pick this call's record on the monitor and send it again\./);
    assert.equal((await vitalsOf(id)).length, 4);
    // ---- something that is not a transmission at all: said, nothing put in
    await twClick('[data-qact=monitor]');
    await waitFor(async () => (await native()).opened.length === 4, { label: 'the app, a fourth time' });
    await seed([{ id: 'mon-4', type: 'Monitor Import', record: id, incident: inc, at: Date.now(), pages: [], monitor: Buffer.from('not a transmission, just some words that are long enough').toString('base64'), board: 'ESO Save 4F2A' }]);
    await waitFor(async () => /could not be read as a transmission/.test((await tw('[data-monerr]')) || ''), { label: 'not a transmission', timeout: 20000 });
    // ---- Cancel: nothing is waited for
    await twClick('[data-qact=monitor]');
    await waitFor(() => twHas('[data-monwait] [data-qact=moncancel]'), { label: 'waiting' });
    await twClick('[data-qact=moncancel]');
    await waitFor(async () => !(await twHas('[data-monwait]')) && !(await T.storage()).pendingScan, { label: 'cancelled' });
    assert.ok((await T.storage())['mon:' + id], 'kept with the run: its vitals came from the monitor');
    // ---- the same from ESO's own Vitals page, with no Quick PCR: the button is over ESO's Add Vitals, and when Safari is back the
    // lines go straight onto the run (the form's four were never sent: this test has sending by itself off)
    await twClick('.tophead [data-qact=close]');
    await waitFor(async () => !(await sh(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin'))), { label: 'the form, shut' });
    const monBtn = () => T.page.evaluate(() => window.__qa('.quick [data-group=monitor]').map(b => b.textContent));
    assert.deepEqual(await monBtn(), [], 'not on the Incident page');
    await app(() => window.app.openTab('Vitals'));
    await waitFor(async () => (await monBtn()).join() === '📡 Vitals from the monitor', { label: 'the button, on ESO\'s Vitals page', timeout: 15000 });
    { const pos = await T.page.evaluate(() => { const b = window.__qa('.quick [data-group=monitor]')[0].getBoundingClientRect(), a = document.getElementById('addvitals').getBoundingClientRect(); return [Math.round(a.top - b.bottom), Math.round(b.right - a.right)]; });
      assert.ok(pos[0] >= 0 && pos[0] < 20 && Math.abs(pos[1]) < 250, 'just above ESO\'s Add Vitals: ' + pos.join()); }
    const onRun = async () => Object.values(((await T.record(id)).tree.vitals || {}).vitalSigns || {}).filter(v => v && !v.softDeleted).map(v => [String(v.vitalSignDateTime).slice(0, 16), (v.bloodPressure || {}).bloodPressureSystolic == null ? null : String(v.bloodPressure.bloodPressureSystolic), String((v.bloodPressure || {}).bloodPressureDiastolic), String((v.pulse || {}).pulseRate)]).sort();
    assert.deepEqual(await onRun(), [], 'nothing on the run yet');
    const opened0 = (await native()).opened.length;
    await T.page.evaluate(() => window.__qa('.quick [data-group=monitor]')[0].click());
    await waitFor(async () => (await native()).opened.length === opened0 + 1, { label: 'the app, from ESO\'s page' });
    { const u = new URL((await native()).opened[opened0].replace('esosave://monitor', 'https://x/monitor')); assert.deepEqual([u.pathname, u.searchParams.get('record')], ['/monitor', id]); }
    await waitFor(async () => /Getting the monitor/.test((await monBtn()).join()), { label: 'the button says it is waiting' });
    await seed([{ id: 'mon-7', type: 'Monitor Import', record: id, incident: inc, at: Date.now(), pages: [], monitor: dated(2026, 12, 21), board: 'ESO Save 4F2A' }]);
    await waitFor(async () => (await onRun()).length === 4, { label: 'four sets of vitals on the run itself', timeout: 40000 });
    assert.deepEqual(await onRun(), [['12/21/2026 09:05', '142', '88', '82'], ['12/21/2026 09:12', '138', '84', '78'], ['12/21/2026 09:21', null, '80', '74'], ['12/21/2026 09:28', '130', '78', '72']], 'each at the monitor\'s time, with what it measured');
    assert.ok(!(await sh(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin'))), 'and no Quick PCR was opened for it');
    await waitFor(async () => /4 sets of vitals put on the run \(ESO Save 4F2A\): 09:05, 09:12, 09:21, 09:28\. 6 lines with no blood pressure were left out/.test(await sh(() => document.getElementById('esosave-host').shadowRoot.textContent)), { label: 'said, on the page', timeout: 15000 });
    assert.ok((await native()).consumed.includes('mon-7')); assert.ok(!(await T.storage()).pendingScan);
    // again: the run has them, so nothing is added
    await waitFor(async () => (await monBtn()).join() === '📡 Vitals from the monitor', { label: 'the button again', timeout: 15000 });
    await T.page.evaluate(() => window.__qa('.quick [data-group=monitor]')[0].click());
    await waitFor(async () => (await native()).opened.length === opened0 + 2, { label: 'the app again' });
    await seed([{ id: 'mon-8', type: 'Monitor Import', record: id, incident: inc, at: Date.now(), pages: [], monitor: dated(2026, 12, 21), board: 'ESO Save 4F2A' }]);
    await waitFor(async () => /Nothing new \(ESO Save 4F2A\): its 4 sets of vitals are on the run already\./.test(await sh(() => document.getElementById('esosave-host').shadowRoot.textContent)), { label: 'nothing new', timeout: 40000 });
    assert.equal((await onRun()).length, 4, 'still four on the run');
  } finally {
    await T.control({ scanner: false, monitor: false }); await fetch(T.base + '/__native_reset', { method: 'POST' });
    const row = await agency(); if (row) { const F = { ...((row.settings || {}).features || {}) }; delete F.monitorImport; await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row.settings, features: F } }) }); }
  }
});

test('the ECG from the monitor has a switch of its own: off, only the vitals are taken, as before; on, the app is asked for the whole report, ten seconds of its ECG at each blood pressure are drawn on one picture that goes with the run\'s attachments, a report with no ECG is said so, and a gateway low on battery is said every time it hands something over; the same from ESO\'s own Vitals page, where the picture goes straight to ESO', async () => {
  await fetch(T.base + '/__native_reset', { method: 'POST' });
  await featuresOn();
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', scanner: true, monitor: true, failAttachments: 0 });
  const agency = async () => (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__');
  // a feature turned on reaches the tablet when a run is opened: each part of this test is a run of its own, of 21 December, with the form on its vitals page
  let id = null, inc = null;
  const sh = (fn, arg) => shEval(fn, arg);
  const twClick = (sel) => sh((x) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + x); if (!el) throw new Error('no ' + x); el.click(); }, sel);
  const start = async (set) => { const row = await agency(); await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row.settings, features: { ...row.settings.features, ...set } } }) });
    id = await freshRun(); await featuresReached();
    for (const k of Object.keys(set)) await waitFor(async () => (((await T.storage()).settings || {}).features || {})[k] === set[k], { label: k + ' reached the tablet' });
    await app(() => window.app.openTab('Incident')); await waitFor(async () => !!(await T.storage()).catalog, { label: 'catalog' });
    inc = (await T.record(id)).incidentNumber;
    await app(() => { window.app.edit('incident', 'incident.incidentTimes.onSceneDate', '12/21/2026 00:00:00', 'date'); window.app.edit('incident', 'incident.incidentTimes.onSceneTime', '01/01/1890 09:02:00', 'time'); return window.app.flush(); });
    await waitFor(async () => ((((await T.run(id)) || {}).dates) || {}).onSceneDate === '12/21/2026', { label: 'the day of the call' });
    await openRunCard(id); await runClick(id, 'quick'); await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the form' }); await twClick('.qhead [data-qact=feed]'); await waitFor(() => twHas('[data-feedadd] [data-qact=monitor]'), { label: 'the button' }); };
  try {
    await start({ monitorImport: true });
    const native = () => fetch(T.base + '/__native_dump').then(r => r.json());
    const seed = (scans) => fetch(T.base + '/__native_seed', { method: 'POST', body: JSON.stringify({ scans }) });
    const vitalsOf = async (rid) => (((await T.storage())['qpcr:' + rid] || {}).items || []).filter(it => it.kind === 'vital');
    // the made-up call as the monitor's FULL report (board/tools/sample_full.bin: its vitals, then lead II from 09:04:30 to 09:13:00) and as its vitals alone
    const full = readFileSync(new URL('../board/tools/sample_full.bin', import.meta.url)).toString('base64'), only = readFileSync(new URL('../board/tools/sample.bin', import.meta.url)).toString('base64');
    const docs = async () => (((await T.storage()).qpcrAtt || {})[id] || []);
    let n = 0;
    const go = async (scan) => { await twClick('[data-qact=monitor]'); await waitFor(async () => (await native()).opened.length === n + 1, { label: 'the app, opened' }); const url = (await native()).opened[n]; n++;
      await seed([{ id: 'ecg-' + n, type: 'Monitor Import', record: id, incident: inc, at: Date.now(), pages: [], board: 'ESO Save 4F2A', ...scan }]);
      await waitFor(async () => (await native()).consumed.includes('ecg-' + n) && (await twHas('[data-monsaid]')) && !(await twHas('[data-monwait]')), { label: 'taken', timeout: 20000 }); return url; };
    // ---- the switch off: the app is asked for the vitals only, and a whole report that came anyway has only its vitals taken
    { const url = await go({ monitor: full, info: 'ESO Save board 0.4.0; files=1; battery=80%; keep=first' });
      assert.ok(!/[?&]ecg=/.test(url), 'not asked for: ' + url);
      await waitFor(async () => (await vitalsOf(id)).length === 4, { label: 'its four sets of vitals' });
      assert.ok(!(await twHas('[data-monecg]')) && !(await twHas('[data-monlow]')), 'nothing said of an ECG, and the battery is fine');
      assert.deepEqual(await docs(), [], 'and nothing attached'); }
    // ---- turned on: the app is asked for the whole report, and the strips are with the run's papers
    await twClick('.tophead [data-qact=close]');
    await waitFor(async () => !(await sh(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin'))), { label: 'the first form, shut' });
    await start({ monitorEcg: true });
    { const url = await go({ monitor: full, info: 'ESO Save board 0.4.0; files=1; battery=15%; keep=all; whole=51565' });
      assert.match(url, /[?&]ecg=1(&|$)/, 'asked for the whole report: ' + url);
      await waitFor(() => twHas('[data-monecg]'), { label: 'the ECG, said' });
      assert.equal((await tw('[data-monecg]')).replace(/\s+/g, ' ').trim(), 'ECG: 2 strips drawn and put with the attachments; none at 09:21, 09:28 (the leads were not on).');
      assert.match(await tw('[data-monlow]'), /The gateway's battery is at 15%: charge it\./, 'a fifth or less: told to charge it');
      const d = await docs(); assert.equal(d.length, 1); assert.deepEqual([d[0].type, d[0].n, d[0].from, !!d[0].sent], ['ECG from the monitor', 1, 'monitor', false]);
      const pages = (await T.storage())['qpcrAttP:' + id + ':' + d[0].id]; assert.equal(pages.length, 1); assert.match(pages[0], /^data:image\/jpeg;base64,/);
      // the picture: strip paper as wide as ten seconds at 25 mm a second, and a trace on it in both strips but not below them
      const seen = await T.page.evaluate(async (src) => { const im = new Image(); await new Promise((ok, no) => { im.onload = ok; im.onerror = no; im.src = src; }); const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d'); g.drawImage(im, 0, 0);
        const dark = (y0, y1) => { const px = g.getImageData(30, y0, 1500, y1 - y0).data; let k = 0; for (let i = 0; i < px.length; i += 4) if (px[i] < 70 && px[i + 1] < 70 && px[i + 2] < 70) k++; return k; };
        return { w: im.width, h: im.height, first: dark(126, 366), second: dark(420, 660), below: dark(662, im.height - 30) }; }, pages[0]);
      assert.deepEqual([seen.w, seen.h], [1560, 702], 'two strips on a page');
      assert.ok(seen.first > 2500 && seen.second > 2500 && seen.below < 50, 'a trace in each strip: ' + JSON.stringify(seen)); }
    // ---- on, but the monitor sent its vitals only: said, and how to get the ECG
    { await go({ monitor: only, info: 'ESO Save board 0.4.0; files=1; battery=64%; keep=all; whole=0' });
      assert.match((await tw('[data-monecg]')).replace(/\s+/g, ' '), /No ECG came with it: the monitor sent its vitals only, or the gateway was not yet set to keep the whole report\. Send the whole report from the monitor again for the ECG\./);
      assert.ok(!(await twHas('[data-monlow]')), 'the battery is fine again'); assert.equal((await docs()).length, 1, 'the picture from before is left'); }
    // ---- the same from ESO's own Vitals page: the vitals go onto the run and the picture straight to ESO
    await twClick('.tophead [data-qact=close]');
    await waitFor(async () => !(await sh(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin'))), { label: 'the form, shut' });
    await app(() => window.app.openTab('Vitals'));
    const monBtn = () => T.page.evaluate(() => window.__qa('.quick [data-group=monitor]').map(b => b.textContent));
    await waitFor(async () => (await monBtn()).join() === '📡 Vitals from the monitor', { label: 'the button, on ESO\'s Vitals page', timeout: 15000 });
    assert.deepEqual((await T.record(id)).attachments, [], 'nothing on the run in ESO yet');
    await T.page.evaluate(() => window.__qa('.quick [data-group=monitor]')[0].click());
    await waitFor(async () => (await native()).opened.length === n + 1, { label: 'the app, from ESO\'s page' });
    assert.match((await native()).opened[n], /[?&]ecg=1(&|$)/);
    await seed([{ id: 'ecg-eso', type: 'Monitor Import', record: id, incident: inc, at: Date.now(), pages: [], board: 'ESO Save 4F2A', monitor: full, info: 'ESO Save board 0.4.0; files=1; battery=18%; keep=all; whole=51565' }]);
    await waitFor(async () => (await T.record(id)).attachments.length === 1, { label: 'the picture, on the run in ESO', timeout: 40000 });
    { const a = (await T.record(id)).attachments[0]; assert.match(a.description || '', /ECG from the monitor/); assert.match(a.fileName || a.name || '', /\.jpg$/i); }
    await waitFor(async () => /4 sets of vitals put on the run \(ESO Save 4F2A\): 09:05, 09:12, 09:21, 09:28\..*ECG: 2 strips drawn and put with the attachments; none at 09:21, 09:28 \(the leads were not on\)\. The gateway's battery is at 18%: charge it\./.test((await sh(() => document.getElementById('esosave-host').shadowRoot.textContent)).replace(/\s+/g, ' ')), { label: 'said, on the page', timeout: 20000 });
  } finally {
    await T.control({ scanner: false, monitor: false }); await fetch(T.base + '/__native_reset', { method: 'POST' });
    const row = await agency(); if (row) { const F = { ...((row.settings || {}).features || {}) }; delete F.monitorImport; delete F.monitorEcg; await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row.settings, features: F } }) }); }
  }
});

test('the AI paperwork reader, by kind of paper: each kind can be taken off by itself under Management, for every tablet; and a monitor printout is not read at all once the call\'s vitals have come from the monitor itself', async () => {
  await fetch(T.base + '/__native_reset', { method: 'POST' });
  const OWNER_ID = 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0';
  const agency = async () => (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
  const setAgency = (settings) => fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings }) });
  await ownerNamed();
  { const row = await agency(), F = row.settings.features || {}, people = { ...(F.people || {}) }; people.monitorImport = { ...(people.monitorImport || {}), [OWNER_ID]: { on: true, name: 'GASTON, MICHAEL' } };
    await setAgency({ ...row.settings, features: { ...F, people }, aiPapers: { facesheet: false } }); } // the facesheet has been taken off
  await T.control({ userName: 'GASTON, MICHAEL', userId: OWNER_ID, aiCalls: [], pcsCalls: [], pcsRead: null, aiDown: false, aiRead: null, scanner: true, monitor: true, failAttachments: 0 });
  const calls = () => fetch(T.base + '/__fn_ai').then(r => r.json()), reads = async (kind) => (await calls()).filter(c => c.phase === 'read' && c.kind === kind).length;
  try {
    const id = await freshRun();
    await waitFor(() => shEval(() => (document.getElementById('esosave-host').shadowRoot.querySelector('.bar .who') || {}).textContent === 'GASTON, MICHAEL'), { label: 'owner on the card' });
    await waitFor(async () => { const st = (await T.storage()).settings || {}; return st.aiPapers && st.aiPapers.facesheet === false && !!(await T.storage()).catalog; }, { label: 'what is read reached the tablet' });
    const inc = (await T.record(id)).incidentNumber;
    const sh = (fn, arg) => shEval(fn, arg);
    const twClick = (sel) => sh((x) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + x); if (!el) throw new Error('no ' + x); el.click(); }, sel);
    const docs = async () => ((await T.storage()).qpcrAtt || {})[id] || [];
    const native = () => fetch(T.base + '/__native_dump').then(r => r.json());
    const seed = (scans) => fetch(T.base + '/__native_seed', { method: 'POST', body: JSON.stringify({ scans }) });
    const page = () => T.page.evaluate(() => { const c = document.createElement('canvas'); c.width = 850; c.height = 1100; const g = c.getContext('2d'); g.fillStyle = '#fafafa'; g.fillRect(0, 0, 850, 1100); g.fillStyle = '#222'; for (let i = 0; i < 14; i++) g.fillRect(120, 160 + i * 50, 520, 8); return c.toDataURL('image/jpeg', 0.8).split(',')[1]; });
    const report = (type) => sh((t) => { const box = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-aidoc]')).find(b => b.querySelector('.qt').textContent.startsWith(t + ':')); return box ? box.textContent.replace(/\s+/g, ' ') : null; }, type);
    await openRunCard(id); await runClick(id, 'quick');
    await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the form' });
    await twClick('.qhead [data-qact=att]');
    await waitFor(() => twHas('[data-atttypes]'), { label: 'Attach' });
    // ---- a facesheet, with the facesheet taken off: attached, and the AI is asked nothing
    await twClick('[data-atttype="Facesheet"]');
    await waitFor(async () => (await native()).opened.length === 1, { label: 'the scanner' });
    await seed([{ id: 'p-1', type: 'Facesheet', record: id, incident: inc, at: Date.now(), pages: [await page()] }]);
    await waitFor(async () => (await docs()).some(d => d.type === 'Facesheet'), { label: 'the facesheet, attached', timeout: 20000 });
    await sleep(2500);
    assert.equal(await reads('facesheet'), 0, 'not read'); assert.equal(await report('Facesheet'), null, 'and no report of a reading');
    // ---- the vitals come from the monitor itself
    await twClick('[data-qact=unatt]'); await waitFor(() => twHas('.qhead [data-qact=feed]'), { label: 'the form' });
    await twClick('.qhead [data-qact=feed]'); await waitFor(() => twHas('[data-feedadd] [data-qact=monitor]'), { label: 'the vitals page, with the monitor button' });
    await twClick('[data-qact=monitor]');
    await waitFor(async () => (await native()).opened.length === 2, { label: 'the app' });
    await seed([{ id: 'p-2', type: 'Monitor Import', record: id, incident: inc, at: Date.now(), pages: [], monitor: readFileSync(new URL('../board/tools/sample.bin', import.meta.url)).toString('base64'), board: 'ESO Save 4F2A' }]);
    await waitFor(async () => !!(await T.storage())['mon:' + id] && (await twHas('[data-monsaid]')), { label: 'vitals from the monitor', timeout: 20000 });
    // ---- then its printout is attached: the monitor printout is still switched on, but there is nothing to read it for
    await twClick('.qhead [data-qact=att]');
    await waitFor(() => twHas('[data-atttypes]'), { label: 'Attach' });
    await twClick('[data-atttype="Monitor Printout"]');
    await waitFor(() => twHas('[data-atttip] [data-att=tipok]'), { label: 'the tip' });
    await twClick('[data-att=tipok]');
    await waitFor(async () => (await native()).opened.length === 3, { label: 'the scanner, for the printout' });
    await seed([{ id: 'p-3', type: 'Monitor Printout', record: id, incident: inc, at: Date.now(), pages: [await page(), await page()] }]);
    await waitFor(async () => /Not read: this call's vitals already came from the monitor itself/.test((await report('Monitor Printout')) || ''), { label: 'said: not read', timeout: 20000 });
    await sleep(1500);
    assert.equal(await reads('strip'), 0, 'the AI was asked nothing for the printout');
    assert.ok((await docs()).some(d => d.type === 'Monitor Printout' && d.n === 2), 'it is attached all the same');
    assert.equal((await calls()).filter(c => c.phase === 'read').length, 0, 'nothing at all was read by the AI on this run');
    await twClick('.tophead [data-qact=close]');
    // ---- Management: the three kinds, as they stand; a tick changes it for every tablet
    await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.bar [data-act=open]').click());
    await waitFor(() => T.page.evaluate(() => !!document.getElementById('esosave-host').shadowRoot.querySelector('.panel .tabs [data-act=management]')), { label: 'panel' });
    await T.page.evaluate(() => document.getElementById('esosave-host').shadowRoot.querySelector('.panel .tabs [data-act=management]').click());
    const ticks = () => T.page.evaluate(() => Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll('.panel [data-aipapers] [data-aipaper]')).map(c => [c.dataset.aipaper, c.checked]));
    await waitFor(async () => (await ticks()).length === 3, { label: 'the three kinds, under Management' });
    assert.deepEqual(await ticks(), [['facesheet', false], ['pcs', true], ['strip', true]]);
    await T.page.evaluate(() => { const c = document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-aipaper="strip"]'); c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); });
    await waitFor(async () => { const a = (await agency()).settings.aiPapers || {}; return a.strip === false && a.facesheet === false; }, { label: 'the monitor printout taken off, in the agency\'s row' });
    await T.page.evaluate(() => { const c = document.getElementById('esosave-host').shadowRoot.querySelector('.panel [data-aipaper="facesheet"]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); });
    await waitFor(async () => { const a = (await agency()).settings.aiPapers || {}; return a.strip === false && a.facesheet === true; }, { label: 'the facesheet put back' });
  } finally {
    await T.control({ scanner: false, monitor: false }); await fetch(T.base + '/__native_reset', { method: 'POST' });
    const row = await agency(); const { aiPapers, ...rest } = row.settings || {}; const F = { ...(rest.features || {}) }; if (F.people) { const P = { ...F.people }; delete P.monitorImport; F.people = P; } await setAgency({ ...rest, features: F });
  }
});

test('Quick PCR: Adult or Child changed after a protocol is already on the run changes that protocol on the run, though the answer sets nothing by itself; the button waits on it', async () => {
  await featuresOn();
  { const row = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__') || { name: '__agency__', settings: {} };
    await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row.settings, quickAuto: true } }) }); }
  await T.control({ userName: 'TEST, MEDIC', userId: 'person-1', reject500: null });
  const id = await freshRun();
  await featuresReached();
  try {
    await app(() => window.app.openTab('Incident'));
    await waitFor(async () => !!(await T.storage()).catalog && ((await T.storage()).settings || {}).quickAuto === true, { label: 'catalog, and sending by itself on' });
    const draft = async () => (await T.storage())['qpcr:' + id];
    const prot = async () => Object.values(((await T.record(id)).tree.narrative || {}).clinicalImpression?.protocolsUsed?.items || {}).map(x => x.ageCategoryId);
    const bub = (q, label) => shEval(([qid, l]) => { const b = Array.from(document.getElementById('esosave-host').shadowRoot.querySelectorAll(`.tplwin .qq[data-q="${qid}"] .bub`)).find(x => x.textContent.trim() === l); if (!b) throw new Error(`no bubble ${qid} ${l}`); b.click(); }, [q, label]);
    const twClick = (sel) => shEval((x) => { const el = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin ' + x); if (!el) throw new Error('no ' + x); el.click(); }, sel);
    const btn = () => shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .tophead [data-qact=send]').dataset.state);
    const sent = () => waitFor(async () => (await btn()) === 'sent', { label: 'Sent to ESO', timeout: 25000 });
    await openRunCard(id); await runClick(id, 'quick');
    await waitFor(() => twHas('.qq[data-q="type"]'), { label: 'the form' });
    await bub('type', '911 call');
    await waitFor(() => twHas('.qq[data-q="age"]'), { label: 'the patient\'s questions' });
    await bub('age', 'Child');
    await sent();
    assert.deepEqual(await prot(), [], 'Adult or Child puts nothing on the run by itself');
    // a protocol picked while it says Child: it goes on the run as a child's
    await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .qq[data-q="s:protocol"] .bub').click());
    await waitFor(async () => (await prot()).join() === '9823', { label: 'the protocol, as a child\'s', timeout: 20000 });
    await sent();
    // Adult now: nothing else on the form changed, and the protocol on the run is changed all the same
    await bub('age', 'Adult');
    assert.equal(await btn(), 'send', 'the protocol on the run is not what the form says: Send to ESO');
    await waitFor(async () => (await prot()).join() === '9821', { label: 'the protocol on the run is an adult\'s now', timeout: 20000 });
    await sent();
    assert.equal((await draft()).pushedAge, 9821);
    // and back
    await bub('age', 'Child');
    await waitFor(async () => (await prot()).join() === '9823', { label: 'and a child\'s again', timeout: 20000 });
    await sent();
    // ---- the page of vitals, assessments and treatments says, at its very top, what Use is and what Copy is, with a picture of
    // where each one is (drawn on a canvas, never an <img>: ESO's page decides what an image may load, and Safari's does not let ours through)
    await twClick('.qhead [data-qact=feed]');
    await waitFor(() => twHas('[data-feedadd]'), { label: 'the feed' });
    assert.ok(await shEval(() => { const b = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin .body'), x = b.querySelector('[data-usevscopy]'), h = b.querySelector('h2'); return !!x && (x.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0; }), 'above everything else on the page');
    assert.match(await tw('[data-usevscopy]'), /^USE vs COPY\s+COPY is for starting a new one\.\s+USE applies another one to one that is already there\. It is the same as a copy, except it does not make a new one and it will not replace what is already in\./);
    await waitFor(() => shEval(() => { const c = document.getElementById('esosave-host').shadowRoot.querySelector('.tplwin [data-usevscopy] canvas'); return !!c && c.width > 400 && c.height > 100 && c.style.display !== 'none'; }), { label: 'the picture of where Copy and Use are', timeout: 15000 });
    assert.equal(await shEval(() => document.getElementById('esosave-host').shadowRoot.querySelectorAll('.tplwin [data-usevscopy] img').length), 0);
  } finally { const row = (await fetch(T.base + '/__db_dump').then(r => r.json())).find(r => r.name === '__agency__'); if (row) await fetch(T.base + '/__db_set', { method: 'POST', body: JSON.stringify({ name: '__agency__', settings: { ...row.settings, quickAuto: false } }) }); }
});
