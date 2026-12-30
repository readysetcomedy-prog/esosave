/* Mock of the ESO EHR web API, shaped after a recording of the real app.
 *
 *   POST /ehr/api/PatientCareRecords                         -> {"result":"Success","data":"<id>"}
 *   POST /ehr/api/PatientCareRecords/:id/autosave?scope=X    -> {"result":"Success","data":[{originalKey,newKey,baseAddress}]}
 *   GET  /ehr/api/PatientCareRecords/:id/Views/:view         -> {data:{model,optionalData},meta:{state},responseStatus:null}
 *   GET  /ehr/api/PatientCareRecords/:id/Attachments         -> {data:{model:{attachments:[],incidentNumber}},meta:{state}}
 *   GET  /ehr/api/PatientCareRecords/:id/Validate            -> {issues:[]}
 *   POST /ehr/api/PatientCareRecords/:id/Lock                -> state = locked (the real lock call was not recorded)
 *   GET  /ehr/api/thirdpartydata/partners                    -> []
 *
 * Strictness that matters for the extension: every ADD of a complex item gets a server key, and any
 * later op that references an unknown item key is rejected, exactly like a stale temporary key would be.
 *
 * Test controls: POST /__control {loggedOut, rejectValue, failAutosaves, refuseAutosaves}, GET /__record/:id, GET /__records
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, 'public');

// A Physician Certification (HFS 2270, the ambulance side) as the AI reads it (esosave-ai, read, kind pcs): filled in right but for the
// date signed, made out to JOHN ROE, ordered BLS. An ongoing order, so that its dates hold whatever day the tests run.
function pcsPlain() {
  const day = (n) => { const d = new Date(Date.now() + n * 86400000); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`; };
  const R = { _is_pcs: 'YES', _form_page: 'ambulance', _form_revision: 'R-08-24', _whole_page: 'YES', unsure: [],
    patient_name: 'JOHN ROE', date_of_birth: '03/14/1952', mbi_number: '1EG4-TE5-MK73', medicaid_rin: 'BLANK', commercial_carrier: 'BLANK', policy_number: 'BLANK', insured_id: 'BLANK', medical_condition: 'CVA with left-sided weakness, bed confined, on 2 L oxygen',
    closest_facility_why_not: 'BLANK', service_unavailable_what: 'BLANK', originating_facility_name: 'Mercy General', originating_address: '100 Main St', originating_city: 'Effingham', originating_state: 'IL', originating_zip: '62401', destination_name: 'Sunny Acres', destination_address: '5 Oak Ln', destination_city: 'Altamont', destination_state: 'IL', destination_zip: '62411',
    mn_11_clinical_observation: 'BLANK', mn_12_unable_to_sit: 'BLANK', mn_13_stairs: 'three steps at the door', single_trip_date: 'BLANK', ongoing_start_date: day(-10), ongoing_expiration_date: day(20), has_physician_signature: 'YES', date_signed: 'BLANK',
    ordering_physician_name: 'Dr. Amy Lee', phone_number: '217-555-0100', completing_individual_name: 'Amy Lee' };
  const on = ['transport_type_bls', 'reason_return_snf', 'closest_facility_yes', '_drg_no', '_pps_no', '_transfer_no', 'mn_1_bed_confined', 'mn_3_oxygen', 'mn_8_supervision', 'mn_8_dementia', '_mn_13_cb', 'trip_type_ongoing', '_ct_md'];
  for (const k of ['transport_type_bls', 'transport_type_als', 'transport_type_sct', 'reason_appointment', 'reason_direct_admit', 'reason_initial_snf', 'reason_return_home', 'reason_return_snf', 'reason_return_er', 'closest_facility_yes', 'closest_facility_no', '_drg_yes', '_drg_no', '_pps_yes', '_pps_no', '_transfer_yes', '_transfer_no', '_services', '_inter_patient', '_inter_insurance',
    'mn_1_bed_confined', 'mn_2_isolation', 'mn_3_oxygen', 'mn_4_ventilation', 'mn_5_suctioning', 'mn_6_iv_fluids', '_mn_7_header', 'mn_7_chemical_restraints', 'mn_7_physical_restraints', 'mn_8_supervision', 'mn_8_elopement', 'mn_8_danger', 'mn_8_dementia', 'mn_9_monitoring', 'mn_10_handling', '_mn10_decubitus', '_mn10_contractures', '_mn_11_cb', '_mn_12_cb', '_mn_13_cb',
    'trip_type_single', 'trip_type_ongoing', '_ct_md', '_ct_pa', '_ct_cns', '_ct_rn', '_ct_np', '_ct_dp', '_ct_ltc', '_ct_lpn', '_ct_lvn', '_ct_sw', '_ct_cw']) R[k] = on.includes(k) ? 'CHECKED' : 'UNCHECKED';
  return R;
}

export function parseAddress(addr) {
  const out = [];
  const re = /\['([^']*)'\]|[^.[\]]+/g;
  let m;
  while ((m = re.exec(addr))) out.push(m[1] !== undefined ? { key: m[1], bracket: true } : { key: m[0], bracket: false });
  return out;
}
const isGuidish = (k) => /^[0-9a-f-]{20,}$/i.test(k) || /^esosave-/.test(k);
const findItem = (arr, key) => arr.find(x => x && typeof x === 'object' ? String(x.itemId) === key : String(x) === key);

export function applyToTree(tree, op) {
  const toks = parseAddress(op.address);
  let cur = tree;
  for (let i = 0; i < toks.length - 1; i++) {
    const t = toks[i], nxt = toks[i + 1];
    if (t.bracket) {
      if (Array.isArray(cur)) { let it = findItem(cur, t.key); if (!it) { it = { itemId: t.key }; cur.push(it); } cur = it; }
      else cur = cur[t.key] ?? (cur[t.key] = {});
    } else {
      if (cur[t.key] == null || typeof cur[t.key] !== 'object') cur[t.key] = nxt.bracket ? [] : {};
      cur = cur[t.key];
    }
  }
  const last = toks[toks.length - 1];
  const val = op.value === undefined ? null : op.value;
  if (op.verb === 'DELETE') {
    if (last.bracket && Array.isArray(cur)) { const i = cur.findIndex(x => x && typeof x === 'object' ? String(x.itemId) === last.key : String(x) === last.key); if (i >= 0) cur.splice(i, 1); }
    else if (!Array.isArray(cur)) cur[last.key] = null;
    return;
  }
  if (last.bracket) {
    if (Array.isArray(cur)) {
      const ex = findItem(cur, last.key);
      if (val && typeof val === 'object' && !Array.isArray(val)) { if (ex && typeof ex === 'object') Object.assign(ex, val); else cur.push({ itemId: last.key, ...val }); }
      else if (!ex) cur.push(val === null ? last.key : val);
    } else cur[last.key] = val;
  } else cur[last.key] = val;
}

export function createMockEso() {
  const searches = []; // every question the records list was asked (POST /PatientCareRecords/Search)
const records = new Map();
  const control = { loggedOut: false, rejectValue: null, failAutosaves: 0, refuseAutosaves: 0, failAttachments: 0, faxStatus: 'SUCCESS', userName: 'TEST, MEDIC', userId: 'person-1', dbDown: false, scanner: false, log: [] };
  // a stand-in for the extension's settings table (Supabase's REST shape): one row per ESO login
  const dbUsers = new Map();
  const dbTables = { facilities: [], eso_sync_settings: [], call_log_entries: [], users: [], ambulances: [], biller_row_highlights: [], biller_highlight_history: [], incomplete_run_status: [], incomplete_run_messages: [], form_submissions: [], esosave_run_checks: [], extensions: [] }; // the agency's own tables, seeded by tests
  const dbTpl = { esosave_templates: new Map(), esosave_template_shares: [] }; // the crew's templates
  const faxHistory = []; // agency-wide, like ESO's Fax History
  const emails = [];
  let faxSeq = 7370000;
  let seq = 0;

  function newRecord() {
    const id = randomUUID();
    seq++;
    const rec = {
      id, incidentNumber: `TEST-${String(seq).padStart(4, '0')}`, state: 'draft', locked: false,
      tree: {}, ops: [], mappings: [], knownKeys: new Set(), autosaves: 0,
      incidentDateTime: new Date(), destination: null, // { name, fax, email }
      crew: [{ personnelId: control.userId, itemId: randomUUID(), firstName: null, lastName: null, rank: 0, roleIds: [], certification: ({ 'person-1': 'cred-b1', 'person-2': 'cred-p2', 'person-m': 'cred-bm', 'person-j': 'cred-bj', 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0': 'cred-bg' })[control.userId] || null }].concat(control.partner ? [{ personnelId: control.partner, itemId: randomUUID(), firstName: null, lastName: null, rank: 0, roleIds: [], certification: null }] : []),
    };
    rec.knownKeys.add(rec.crew[0].itemId);
    records.set(id, rec);
    return rec;
  }
  function autosave(rec, ops) {
    if (rec.locked) return [400, { result: 'Failure', message: 'Record is locked' }];
    if (control.failAutosaves > 0) { control.failAutosaves--; return [502, '<html><body>502 Bad Gateway</body></html>', 'text/html']; }
    if (control.refuseAutosaves > 0) { control.refuseAutosaves--; return [500, { result: 'Failure', message: 'Object reference not set to an instance of an object.' }]; }
    // ESO's bookkeeping on a vital is returned in the view but is not a field the app can set
    if (ops.some && ops.some(o => o && /^(MOBILETOMOBILE|SOFTDELETED|FILEID|IMAGETYPE)$/.test(o.fieldRef))) return [500, { errorCode: 'OTHER', correlationId: randomUUID().replace(/-/g, '') }];
    if (!Array.isArray(ops)) return [400, { result: 'Failure', message: 'Body must be an array of operations' }];
    // a value real ESO chokes on with no reason given: the whole batch is refused with a 500, and nothing of it is written
    if (control.reject500 != null && ops.some(o => o && o.value === control.reject500)) return [500, { errorCode: 'OTHER', correlationId: randomUUID().replace(/-/g, '') }];
    // a text longer than the field's own box holds: the same 500 (believed of real ESO, from the ECG notes of 2026-12-10)
    if (ops.some(o => { const c = o && typeof o.value === 'string' && typeof o.address === 'string' ? FIELD_CONFIGS[o.address.replace(/\.\['[^']*'\]/g, '')] : null, n = c && c.constraints && c.constraints.length && c.constraints.length.max; return n && o.value.length > n; })) return [500, { errorCode: 'OTHER', correlationId: randomUUID().replace(/-/g, '') }];
    const mappings = [];
    const localMap = {};
    const rewrite = (s) => s.replace(/[0-9a-f-]{20,}/gi, k => localMap[k] || k);
    for (const raw of ops) {
      if (control.rejectValue != null && raw.value === control.rejectValue) return [400, { result: 'Failure', message: `Rejected value ${control.rejectValue}` }];
      const op = JSON.parse(rewrite(JSON.stringify(raw)));
      const toks = parseAddress(op.address);
      const last = toks[toks.length - 1];
      const complexAdd = op.verb === 'ADD' && last.bracket && (op.isComplexType || ['collectionWithData', 'fieldGroup', 'binary', 'collection'].includes(op.dataType));
      // every guid-looking key in the path (other than the one being added) must be known
      const scalarValueKey = last.bracket && !complexAdd && (op.dataType === 'multiselect' || (op.verb === 'ADD' && (op.value === null || typeof op.value !== 'object')));
      for (let i = 0; i < toks.length; i++) {
        const t = toks[i];
        if (!t.bracket || !isGuidish(t.key)) continue;
        if (i === toks.length - 1 && (complexAdd || scalarValueKey)) continue;
        if (!rec.knownKeys.has(t.key)) return [400, { result: 'Failure', message: `Unknown key ${t.key} in ${op.address}` }];
      }
      if (scalarValueKey && op.verb === 'ADD') rec.knownKeys.add(last.key);
      if (complexAdd && isGuidish(last.key)) {
        const newKey = randomUUID();
        localMap[last.key] = newKey;
        rec.knownKeys.add(newKey);
        mappings.push({ baseAddress: op.address.slice(0, op.address.lastIndexOf('.[')), originalKey: last.key, newKey });
        op.address = op.address.replace(`['${last.key}']`, `['${newKey}']`);
      }
      // as real ESO answered on 2026-12-04: the transport's fields and the level of service are refused on a run with no disposition
      // yet; the weight in kilograms, the height's feet and inches and the LAMS score are ESO's own to work out
      const dsp = rec.tree.incident && rec.tree.incident.disposition;
      if (/^incident\.disposition\.(transportMethodID|transportModeID|transportModeLightsAndSirensUseId|levelOfServiceId)$/.test(op.address) && !(dsp && dsp.unitDispositionItemID != null)) return [400, { errorCode: 'OTHER', correlationId: randomUUID().replace(/-/g, '') }];
      if (/^(patient\.demographics\.(weightKg|heightFtComponent|heightInComponent)|forms\.specialtyForms\.lams\.strokeScore)$/.test(op.address)) return [400, { errorCode: 'OTHER', correlationId: randomUUID().replace(/-/g, '') }];
      applyToTree(rec.tree, op);
      if (op && op.verb === 'EDIT' && op.address === 'incident.response.incidentNumber' && typeof op.value === 'string' && op.value.trim()) rec.incidentNumber = op.value.trim(); // the run's number is the one typed on the Incident page, everywhere
      rec.ops.push(op);
    }
    rec.mappings.push(...mappings);
    rec.autosaves++;
    return [200, { result: 'Success', data: mappings }];
  }
  const VITAL_SHAPE = { avpuId: null, patientSide: null, patientPosture: null, painScale: null, painScaleTypeId: null, mobileToMobile: false, softDeleted: null, fileId: null, imageType: null,
    bloodPressure: { bloodPressureSystolic: null, bloodPressureDiastolic: null, bloodPressureMethodId: null, shockIndex: null },
    pulse: { pulseRate: null, pulseRhythmId: null, pulseStrengthId: null, pulseRateMethodID: null },
    respiration: { respirationRate: null, respirationRhythmId: null, respirationQualityId: null },
    etCO2SPO2CO: { spO2: null, etCO2: null, etCO2mmHg: null, etCO2Percentage: null, etCO2kPa: null, co: null, coDecimal: null, onOxygen: null },
    glucoseAndTemp: { temperatureF: null, temperatureC: null, glucose: null, temperatureMethodId: null },
    cardiacMonitoring: { ecg12LeadIschemia: [], ecg12LeadComments: null, ecgTypeId: null, ecgRhythm: [], ecgMethodOfInterpretationIds: [], ecgNotes: null, isMISuspected: null },
    glasgowComaScale: { glascowComaEyesId: null, glascowComaVerbalId: null, glascowComaMotorId: null, glascowComaTotalScore: null, glasgowComaQualifierIds: [] },
    revisedTraumaScore: { revisedTraumaGcs: null, revisedTraumaBp: null, revisedTraumaRr: null, revisedTraumaTotalScore: null } };
  function realVital(v) {
    const num = (x) => (typeof x === 'string' && x.trim() !== '' && !isNaN(Number(x))) ? Number(x) : x;
    const merge = (shape, val) => { const out = { ...shape }; for (const [k, x] of Object.entries(val || {})) out[k] = (x && typeof x === 'object' && !Array.isArray(x)) ? merge(shape[k] || {}, x) : num(x); return out; };
    return merge(VITAL_SHAPE, v);
  }
  function view(rec, name) {
    const scope = name.charAt(0).toLowerCase() + name.slice(1);
    const model = JSON.parse(JSON.stringify(rec.tree[scope] || {}));
    if (name === 'Incident') {
      model.response = { incidentNumber: rec.incidentNumber, ...(model.response || {}) };
      // roles saved through the app's own ops ride along with the crew list
      model.crew = rec.crew.map(c => { const saved = Array.isArray(model.crew) ? model.crew.find(x => x && String(x.itemId) === String(c.itemId)) : null; return { ...c, roleIds: (saved && Array.isArray(saved.roleIds) ? saved.roleIds : c.roleIds || []).map(Number) }; });
      const t = {}; for (const k of ['psapCall', 'dispatched', 'enRoute', 'onScene', 'atPatient', 'departScene', 'atDestination', 'transferPatient', 'callClosed']) { t[k + 'Time'] = null; t[k + 'Date'] = null; }
      model.incidentTimes = { ...t, ...(model.incidentTimes || {}) };
    }
    if (name === 'Signatures' || name === 'Narrative' || name === 'FlowchartTreatments') model.crew = rec.crew;
    if (name === 'Signatures') { // the provider lines are always there, empty until used, and a signature comes back as ESO returns one
      const ss = model.standardSignatures = model.standardSignatures || {}, ps = ss.providerSignatures = ss.providerSignatures || {};
      for (const s of ['lead', 'first', 'second', 'third']) {
        if (!((s + 'ProviderId') in ps)) ps[s + 'ProviderId'] = null;
        const g = ps[s + 'ProviderSignature'], k = g && g.strokes;
        ps[s + 'ProviderSignature'] = k && typeof k === 'object' && !Array.isArray(k) ? { isNormalized: true, strokes: k.strokes || null, timestamp: k.signTimestamp || null } : { isNormalized: false, strokes: null, timestamp: null, ...(g || {}) };
      }
    }
    if (name === 'Patient') {
      // keyed groups come back as arrays of {itemId,...}, the way ESO returns them
      for (const k of ['patientMedicalHistories', 'patientAllergies', 'patientMedications']) {
        const v = model[k];
        const arr = v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v).map(([id, x]) => ({ itemId: id, comment: null, ...(x && typeof x === 'object' ? x : {}) })) : (Array.isArray(v) ? v : []);
        model[k] = arr.map(x => ({ comment: null, ...x, itemId: /^\d+$/.test(String(x.itemId)) ? Number(x.itemId) : x.itemId }));
      }
      if (!('patientHistoriesPertinentNegativeId' in model)) model.patientHistoriesPertinentNegativeId = null;
    }
    if (name === 'Assessments') {
      model.assessmentsV2 = (model.assessmentsV2 || []).map(a => ({ ...a, findings: (a.findings || []).map(f => ({ present: true, ...f })) }));
      if (!model.assessments) model.assessments = [];
    }
    if (name === 'Narrative') {
      model.patientComplaint = { initialPatientAcuityId: null, finalPatientAcuityId: null, ...(model.patientComplaint || {}) };
      const pt = model.patientTransport || {};
      for (const k of ['howPatientWasMovedToStretcherIds', 'patientMovedFromSceneToAmbulanceMethodIds', 'patientMovedFromAmbulanceToDestinationMethodIds', 'patientPositionDuringTransportIds']) pt[k] = (pt[k] || []).map(x => /^\d+$/.test(String(x)) ? Number(x) : x);
      model.patientTransport = pt;
      model.injuries = { ...(model.injuries || {}), mechanismOfInjuryIds: ((model.injuries || {}).mechanismOfInjuryIds || []).map(x => /^\d+$/.test(String(x)) ? Number(x) : x) };
    }
    if (!('version' in model)) model.version = null;
    // a saved vital comes back the way ESO returns it: numbers for numeric text, every group
    // present with nulls, plus bookkeeping fields the app never saves
    if (name === 'Vitals' && Array.isArray(model.vitalSigns)) model.vitalSigns = model.vitalSigns.map(realVital);
    return {
      data: { model, optionalData: { patients: [{ patientCareRecordId: rec.id, isLocked: rec.locked, firstName: null, lastName: null }], pcrHeader: { isPositiveIdEnabled: true, positiveIdVerified: null } } },
      meta: { configVersion: '5.3.19', state: rec.state, user: { agencyPersonId: control.userId, claims: ['CREW'], fullName: control.userName } },
      responseStatus: null,
    };
  }

  const native = { scans: [], opened: [], consumed: [], claimed: [] };
  function multipart(buf, boundary) {
    const out = [];
    const sep = Buffer.from('--' + boundary);
    let pos = buf.indexOf(sep);
    while (pos !== -1) {
      let start = pos + sep.length;
      if (buf.slice(start, start + 2).toString() === '--') break;
      start += 2; // CRLF
      const hEnd = buf.indexOf('\r\n\r\n', start); if (hEnd === -1) break;
      const headers = buf.slice(start, hEnd).toString('utf8');
      const next = buf.indexOf(sep, hEnd + 4); if (next === -1) break;
      const data = buf.slice(hEnd + 4, next - 2);
      const name = (/name="([^"]*)"/.exec(headers) || [])[1] || '';
      const filename = (/filename="([^"]*)"/.exec(headers) || [])[1];
      const contentType = (/content-type:\s*([^\r\n]+)/i.exec(headers) || [])[1] || null;
      out.push({ name, filename, contentType, data, text: filename === undefined ? data.toString('utf8') : null });
      pos = next;
    }
    return out;
  }
  // a slice of ESO's field catalog (address -> field ref, type, name, list), enough for Templates
  const F = (fieldRef, dataType, displayName, listRef) => ({ fieldRef, dataType, displayName, listRef, associatedListRefs: [], constraints: {}, showField: true, tags: ['PCR_TAB'] });
  const FIELD_CONFIGS = {
    'incident.response.incidentNumber': F('INCIDENTNUMBER', 'string', 'Incident Number'),
    'incident.response.unitId': F('UNITID', 'singleselect', 'Unit', 'UDL.UNIT'),
    'incident.response.runTypeId': F('RUNTYPEID', 'singleselect', 'Run Type', 'SL.RUNTYPE'),
    // a hospital's designation and department, under the scene and under the destination (the call's own: never in a template)
    'incident.scene.predefinedAddress.hospitalDesignationID': F('DISPATCHPREDEFINEDHOSPITALDESIGNATIONID', 'singleselect', 'Hospital Designation', 'SL.HOSPITALDESIGNATION'),
    'incident.scene.predefinedAddress.departmentID': F('DISPATCHPREDEFINEDDEPARTMENTSID', 'singleselect', 'Department', 'UDL.PREDEFINEDLOCATION_DEPARTMENT'),
    'incident.destination.predefinedAddress.hospitalDesignationID': F('DESTINATIONPREDEFINEDHOSPITALDESIGNATIONID', 'singleselect', 'Hospital Designation', 'SL.HOSPITALDESIGNATION'),
    'incident.destination.predefinedAddress.departmentID': F('DESTINATIONPREDEFINEDDEPARTMENTSID', 'singleselect', 'Department', 'UDL.PREDEFINEDLOCATION_DEPARTMENT'),
    'incident.response.priorityId': F('PRIORITYID', 'singleselect', 'Priority', 'SL.RESPONSEPRIORITY'),
    'incident.response.unitCapabilityID': F('UNITCAPABILITYID', 'singleselect', 'Unit Capability', 'SL.RESPONSEPRIORITY'), // ESO sets it from the unit; never offered
    'incident.response.mutualAidID': F('MUTUALAIDID', 'singleselect', 'Mutual Aid', 'SL.MUTUALAID'),
    'incident.response.emdPerformedID': F('EMDPERFORMEDID', 'singleselect', 'EMD Performed', 'SL.EMDPERFORMED'),
    'incident.additionalFactors.dispatchDelays': F('DISPATCHDELAYS', 'multiselect', 'Dispatch Delays', 'SL.DISPATCHDELAY'),
    'incident.additionalFactors.sceneDelays': F('SCENEDELAYS', 'multiselect', 'Scene Delays', 'SL.SCENEDELAY'),
    'incident.crew.roleIds': F('PERSONNELROLEIDS', 'multiselect', 'Roles', 'SL.CREWROLE'),
    // ESO keeps a call time as a clock time (on 01/01/1890) and its day in a field beside it
    ...Object.fromEntries([['psapCall', 'PSAP Call'], ['callReceived', 'Call Received'], ['dispatched', 'Dispatched'], ['enRoute', 'En Route'], ['onScene', 'On Scene'], ['departScene', 'Depart Scene'], ['atDestination', 'At Destination'], ['callClosed', 'Call Closed']].flatMap(([k, n]) => [[`incident.incidentTimes.${k}Time`, F(`${k.toUpperCase()}TIME`, 'time', n)], [`incident.incidentTimes.${k}Date`, F(`${k.toUpperCase()}DATE`, 'date', n + ' Date')]])),
    'incident.incidentTimes.atPatientTime': F('ATPATIENTTIME', 'time', 'At Patient'),
    'incident.incidentTimes.atPatientDate': F('ATPATIENTDATE', 'date', 'At Patient Date'),
    'incident.incidentTimes.transferPatientTime': F('TRANSFERPATIENTTIME', 'time', 'Transfer of Patient'),
    'incident.incidentTimes.transferPatientDate': F('TRANSFERPATIENTDATE', 'date', 'Transfer of Patient Date'),
    'narrative.patientComplaint.secondaryComplaint': F('SECONDARYCOMPLAINT', 'string', 'Secondary Complaint'),
    'narrative.patientComplaint.finalPatientAcuityId': F('FINALPATIENTACUITYID', 'singleselect', 'Final Patient Acuity', 'SL.FINALPATIENTACUITY'),
    'narrative.patientComplaint.initialPatientAcuityId': F('INITIALPATIENTACUITYID', 'singleselect', 'Initial Patient Acuity', 'SL.INITIALPATIENTACUITY'),
    'incident.response.requestedByItemID': F('REQUESTEDBYITEMID', 'singleselect', 'Requested By', 'SL.REQUESTEDBY'),
    'incident.response.isFirstUnitOnSceneID': F('ISFIRSTUNITONSCENE', 'singleselect', 'First EMS Unit on Scene', 'SL.FIRSTUNITONSCENE'),
    // in ESO's own order: the transport's fields and the level of service come before how the call ended, which they depend on
    'incident.disposition.transportMethodID': F('TRANSPORTMETHODID', 'singleselect', 'Transport Method', 'SL.TRANSPORTMETHOD'),
    'incident.disposition.transportModeID': F('TRANSPORTMODEID', 'singleselect', 'Transport Mode', 'SL.TRANSPORTMODE'),
    'incident.disposition.transportModeLightsAndSirensUseId': F('TRANSPORTMODELIGHTSANDSIRENSUSE', 'singleselect', 'Transport Mode Lights & Sirens Use', 'SL.TRANSPORTRESPONSEMODE_LIGHTSSIRENSUSE'),
    'incident.disposition.levelOfServiceId': F('LEVELOFSERVICEID', 'singleselect', 'Level Of Service', 'SL.LEVELOFSERVICE'),
    'incident.disposition.unitDispositionItemID': F('UNITDISPOSITIONITEMID', 'singleselect', 'Unit Disposition', 'SL.UNITDISPOSITION'),
    'incident.disposition.patientEvaluationCareDispositionItemID': F('PATIENTEVALUATIONCAREDISPOSITIONITEMID', 'singleselect', 'Patient Evaluation and/or Care Disposition', 'SL.PATIENTEVALUATIONCAREDISPOSITION'),
    'incident.disposition.crewDispositionItemID': F('CREWDISPOSITIONITEMID', 'singleselect', 'Crew Disposition', 'SL.CREWDISPOSITION'),
    'incident.disposition.transportDispositionItemID': F('TRANSPORTDISPOSITIONITEMID', 'singleselect', 'Transport Disposition', 'SL.TRANSPORTDISPOSITION'),
    'narrative.clinicalImpression.providedCareLevelId': F('PROVIDEDCARELEVELID', 'singleselect', 'Local Protocol Provided Care Level', 'SL.PROVIDEDCARELEVEL'),
    'incident.scene.manualAddress.locationName': F('SCENELOCATIONNAME', 'string', 'Location Name'),
    'patient.demographics.lastName': F('PATIENTLASTNAME', 'string', 'Last Name'),
    'patient.demographics.sexId': F('PATIENTSEXID', 'singleselect', 'Sex', 'SL.SEX'),
    // ESO's Unable to obtain for the patient's own fields, each with its reasons
    'patient.demographics.patientFirstNamePertinentNegativeId': F('PATIENTFIRSTNAMEPERTINENTNEGATIVEID', 'pertinentNegative', 'First Name', 'SL.PERTINENTNEGATIVEFORPATIENTDEMOGRAPHICSWITHUNRESPONSIVE'),
    'patient.demographics.patientLastNamePertinentNegativeId': F('PATIENTLASTNAMEPERTINENTNEGATIVEID', 'pertinentNegative', 'Last Name', 'SL.PERTINENTNEGATIVEFORPATIENTDEMOGRAPHICSWITHUNRESPONSIVE'),
    'patient.demographics.patientSexPertinentNegativeId': F('PATIENTSEXPERTINENTNEGATIVEID', 'pertinentNegative', 'Sex', 'SL.PERTINENTNEGATIVEFORPATIENTDEMOGRAPHICS'),
    'patient.demographics.patientWeightPertinentNegativeId': F('PATIENTWEIGHTPERTINENTNEGATIVEID', 'pertinentNegative', 'Weight', 'SL.PERTINENTNEGATIVEFORPATIENTDEMOGRAPHICS'),
    'patient.demographics.patientRacePertinentNegativeId': F('PATIENTRACEPERTINENTNEGATIVEID', 'pertinentNegative', 'Race', 'SL.PERTINENTNEGATIVEFORPATIENTDEMOGRAPHICSWITHUNRESPONSIVE'),
    'patient.contact.patientAddressPertinentNegativeId': F('PATIENTADDRESSPERTINENTNEGATIVEID', 'pertinentNegative', 'Address', 'SL.PERTINENTNEGATIVEFORPATIENTDEMOGRAPHICS'),
    'patient.demographics.genderId': F('PATIENTGENDERID', 'singleselect', 'Gender', 'SL.GENDER'),
    'patient.contact.advanceDirectivesMultiIds': F('PATIENTADVANCEDIRECTIVESMULTIIDS', 'multiselect', 'Advance Directives', 'SL.ADVANCEDIRECTIVE'), // with the contact details, as on real ESO
    'patient.contact.phoneNumber': F('PATIENTPHONENUMBER', 'string', 'Phone'),
    'patient.demographics.ethnicityId': F('PATIENTETHNICITYID', 'singleselect', 'Ethnicity', 'SL.ETHNICITY'),
    'patient.demographics.weightKg': F('PATIENTWEIGHTKG', 'number', 'Weight'),
    'patient.demographics.weightIsEstimated': F('PATIENTWEIGHTISESTIMATED', 'boolean', 'Is Weight an Estimate?'),
    'patient.demographics.heightFtComponent': F('HEIGHTFTCOMPONENT', 'integer', 'Height'),
    'patient.demographics.heightInComponent': F('HEIGHTINCOMPONENT', 'number', 'Height'),
    'patient.demographics.heightTotalIn': F('HEIGHTTOTALIN', 'number', 'Total inches'),
    'patient.demographics.heightCm': F('HEIGHTCM', 'number', 'Height'),
    'patient.demographics.heightIsEstimated': F('HEIGHTISESTIMATED', 'boolean', 'Is Height an Estimate?'),
    'patient.demographics.weight': F('PATIENTWEIGHT', 'number', 'Weight'),
    'patient.demographics.raceIds': F('PATIENTRACEIDS', 'multiselect', 'Race', 'SL.RACE'),
    'patient.patientMedicalHistories': F('PATIENTMEDICALHISTORY', 'fieldGroup', 'Patient History'),
    'patient.patientMedicalHistories.itemId': F('PATIENTMEDICALHISTORYITEMID', 'singleselect', 'Item', 'SL.MEDICALHISTORY'),
    'patient.patientMedicalHistories.comment': F('PATIENTMEDICALHISTORYCOMMENT', 'string', 'Comments'),
    'patient.patientAllergies': F('PATIENTALLERGY', 'fieldGroup', 'Allergies'),
    'patient.patientAllergies.itemId': F('PATIENTALLERGYITEMID', 'singleselect', 'Item', 'SL.ALLERGY'),
    'patient.patientHistoriesPertinentNegativeId': F('PATIENTHISTORIESPERTINENTNEGATIVEID', 'pertinentNegative', 'Reason Unable To Obtain', 'SL.PERTINENTNEGATIVEHISTORY'),
    'vitals.vitalSigns': F('VITALSIGN', 'collectionWithData', 'Vital Signs'),
    'vitals.vitalSigns.vitalSignDateTime': F('VITALSIGNDATETIME', 'datetime', 'Vital Sign Date Time'),
    'vitals.vitalSigns.bloodPressure.bloodPressureSystolic': F('BLOODPRESSURESYSTOLIC', 'string', 'Systolic'),
    'vitals.vitalSigns.bloodPressure.bloodPressureDiastolic': F('BLOODPRESSUREDIASTOLIC', 'string', 'Diastolic'),
    'vitals.vitalSigns.pulse.pulseRate': { ...F('PULSERATE', 'string', 'Rate'), constraints: { numberRange: { max: 500, min: null, precision: null }, regex: { pattern: '^\\d{0,3}$' } } },
    'vitals.vitalSigns.respiration.respirationRate': { ...F('RESPIRATIONRATE', 'string', 'Rate'), constraints: { numberRange: { max: 100, min: null, precision: null }, regex: { pattern: '^\\d{0,3}$' } } },
    'vitals.vitalSigns.respirationPertinentNegativeId': F('VITALSRESPIRATIONPERTINENTNEGATIVEID', 'pertinentNegative', 'Respiration', 'SL.PNVITAL4'),
    'vitals.vitalSigns.painScale': F('PAINSCALE', 'integer', 'Pain Scale'),
    'vitals.vitalSigns.cardiacMonitoring.ecgTypeId': F('ECGTYPEID', 'singleselect', 'Type', 'SL.ECGTYPE'),
    'vitals.vitalSigns.cardiacMonitoring.ecgRhythm': F('ECGRHYTHM', 'multiselect', 'Rhythm', 'SL.ECGRHYTHM'),
    'vitals.vitalSigns.cardiacMonitoring.ecgNotes': { ...F('ECGNOTES', 'string', 'Notes'), constraints: { length: { max: 255 } } },
    'vitals.vitalSigns.bloodPressure.bloodPressureMethodId': F('BLOODPRESSUREMETHODID', 'singleselect', 'Method', 'SL.BPMETHOD'),
    // a vital's Unable to obtain fields sit beside its groups, not under them, as on real ESO
    'vitals.vitalSigns.bloodPressurePertinentNegativeId': F('VITALSBLOODPRESSUREPERTINENTNEGATIVEID', 'pertinentNegative', 'UTO (Unable to Obtain)', 'SL.PNVITAL4'),
    'vitals.vitalSigns.pulsePertinentNegativeId': F('VITALSPULSEPERTINENTNEGATIVEID', 'pertinentNegative', 'UTO (Unable to Obtain)', 'SL.PNVITAL4'),
    'vitals.vitalSigns.glasgowComaScaleEyesPertinentNegativeId': F('VITALSGLASGOWCOMASCALEEYESPERTINENTNEGATIVEID', 'pertinentNegative', 'UTO (Unable to Obtain)', 'SL.PNVITAL'),
    'vitals.vitalSigns.glasgowComaScale.glascowComaEyesId': F('GLASCOWCOMAEYESID', 'singleselect', 'Eyes', 'SL.GCSEYES'),
    'vitals.vitalSigns.pediatricTraumaScore.pediatricTraumaAirwayId': F('PEDIATRICTRAUMAAIRWAYID', 'singleselect', 'Airway', 'SL.BPMETHOD'),
    'vitals.vitalSigns.glasgowComaScale.glascowComaTotalScore': F('GLASCOWCOMATOTALSCORE', 'integer', 'Total Score'),
    'vitals.vitalSigns.softDeleted': F('VITALSIGNSOFTDELETED', 'boolean', 'Soft Deleted'),
    'flowchartTreatments.treatments': F('FLOWCHARTTREATMENT', 'collectionWithData', 'Treatments'),
    'flowchartTreatments.treatments.flowchartTreatmentRegistryId': F('FLOWCHARTTREATMENTREGISTRYID', 'singleselect', 'Treatment', 'UDL.FLOWCHARTTREATMENTREGISTRY'),
    'flowchartTreatments.treatments.dose': F('FLOWCHARTTREATMENTDOSE', 'number', 'Dose'),
    'flowchartTreatments.treatments.doseUnitId': F('FLOWCHARTTREATMENTDOSEUNITID', 'singleselect', 'Measure', 'UDL.AGENCYFLOWCHARTMEDICATIONMEASURE'),
    'flowchartTreatments.treatments.comments': F('FLOWCHARTTREATMENTCOMMENTS', 'string', 'Comments'),
    'flowchartTreatments.treatments.patientResponse': F('FLOWCHARTTREATMENTPATIENTRESPONSE', 'singleselect', 'Patient Response'),
    'flowchartTreatments.treatments.site': F('FLOWCHARTTREATMENTSITE', 'singleselect', 'Site'),
    'flowchartTreatments.treatments.size': F('FLOWCHARTTREATMENTSIZE', 'singleselect', 'Size'),
    'flowchartTreatments.treatments.fluid': F('FLOWCHARTTREATMENTFLUID', 'singleselect', 'Fluid'),
    'flowchartTreatments.treatments.totalFluid': F('FLOWCHARTTREATMENTTOTALFLUID', 'integer', 'Total Fluid'),
    'flowchartTreatments.treatments.priorToArrival': F('FLOWCHARTTREATMENTPRIORTOARRIVAL', 'boolean', 'Prior To Arrival'),
    'flowchartTreatments.treatments.pertinentNegative': F('FLOWCHARTTREATMENTPERTINENTNEGATIVE', 'boolean', 'Not Performed'),
    'flowchartTreatments.treatments.pertinentNegativeReasons': F('FLOWCHARTTREATMENTPERTINENTNEGATIVEREASONS', 'multiselect', 'Reason Not Performed'),
    'flowchartTreatments.treatments.pressure': F('FLOWCHARTTREATMENTPRESSURE', 'number', 'Pressure'),
    'flowchartTreatments.treatments.stopTime': F('FLOWCHARTTREATMENTSTOPTIME', 'datetime', 'Stop Time'),
    'flowchartTreatments.treatments.genInfoComplicationsMulti': F('FLOWCHARTTREATMENTGENINFOCOMPLICATIONSMULTI', 'multiselect', 'Complication'),
    'flowchartTreatments.treatments.successful': F('FLOWCHARTTREATMENTSUCCESSFUL', 'boolean', 'Successful'),
    'flowchartTreatments.treatments.routeId': F('FLOWCHARTTREATMENTROUTEID', 'singleselect', 'Route', 'UDL.FLOWCHARTROUTE'),
    'flowchartTreatments.treatments.provider': F('FLOWCHARTTREATMENTPROVIDER', 'singleselect', 'Provider'), // no list of its own: ESO offers the run's crew
    'assessments.assessments': F('ASSESSMENT', 'collectionWithData', 'Assessments'),
    'assessments.assessments.mentalStatus.orientation.person': F('ORIENTATIONPERSON', 'singleselect', 'Person', 'SL.ASSESSMENTSUBCATEGORIES'), // ESO's retired form, still in its field list
    'assessments.assessmentsV2': F('ASSESSMENT2', 'collectionWithData', 'Assessments'),
    'assessments.assessmentsV2.findings': F('ASSESSMENT2FINDINGS', 'binary', 'Findings'),
    'assessments.assessmentsV2.abdomenSection.comments': F('ASSESSMENT2ABDOMENSECTIONCOMMENTS', 'string', 'Abdomen Comments'),
    'narrative.clinicalImpression.primaryImpressionId': F('PRIMARYIMPRESSIONID', 'singleselect', 'Primary Impression', 'SL.PRIMARYIMPRESSION'),
    'narrative.narrativeTimes.lastKnownWell': F('LASTKNOWNWELL', 'datetime', 'Last Known Well'),
    'narrative.patientComplaint.complaintLastKnownWell': F('COMPLAINTLASTKNOWNWELL', 'datetime', 'Last Known Well Time'),
    'narrative.patientComplaint.complaintOnsetTime': F('COMPLAINTONSETTIME', 'datetime', 'Onset Time'),
    'narrative.otherFactors.barriersToCareIds': F('BARRIERSTOCAREIDS', 'multiselect', 'Barriers to Care', 'SL.BARRIERSTOCARE'),
    'narrative.otherFactors.alcoholDrugUsageIds': F('ALCOHOLDRUGUSAGEIDS', 'multiselect', 'Alcohol/Drugs', 'SL.ALCOHOLDRUGUSAGE'),
    'narrative.narrativeTimes.lastKnownWellPertinentNegativeID': F('LASTKNOWNWELLPERTINENTNEGATIVEID', 'pertinentNegative', 'UTO', 'SL.PERTINENTNEGATIVEFORTIMES'),
    'narrative.narrative.chiefNarrative': F('CHIEFNARRATIVE', 'string', 'Narrative'),
    'narrative.patientComplaint.chiefComplaint': F('CHIEFCOMPLAINT', 'string', 'Chief Complaint'),
    'narrative.patientComplaint.chiefComplaintDuration': F('CHIEFCOMPLAINTDURATION', 'integer', 'Duration of Chief Complaint'),
    'narrative.patientComplaint.chiefTimeUnitsOfComplaintDuration': F('CHIEFTIMEUNITSOFCOMPLAINTDURATION', 'singleselect', 'Unit', 'SL.TIMEUNITSCHIEFCOMPLAINT'),
    'narrative.otherFactors.isPregnancyId': F('ISPREGNANCYID', 'singleselect', 'Pregnancy?', 'SL.PATIENT_PREGNANCY'),
    'billing.transport.justificationForTransfer': { ...F('BILLINGJUSTIFICATIONFORTRANSFER', 'string', 'Justification for Transfer'), constraints: { length: { max: 255 } } },
    'billing.transport.interfacilityTransferOrMedicalTransportReason': F('BILLINGINTERFACILITYTRANSFERORMEDICALTRANSPORTREASON', 'singleselect', 'Interfacility Transfer or Medical Transport Reason', 'SL.INTERFACILITYTRANSFERORMEDICALTRANSPORTREASON'),
    'narrative.patientComplaint.chiefComplaintAnatomicLocationId': F('CHIEFCOMPLAINTANATOMICLOCATIONID', 'singleselect', 'Anatomic Location', 'SL.CHIEFCOMPLAINTANATOMICLOCATION'),
    'narrative.clinicalImpression.chiefComplaintOrganSystemId': F('CHIEFCOMPLAINTORGANSYSTEMID', 'singleselect', 'Chief Complaint System', 'SL.CHIEFCOMPLAINTORGANSYSTEM'),
    'narrative.clinicalImpression.medicalTraumaId': F('MEDICALTRAUMAID', 'singleselect', 'Medical/Trauma', 'SL.MEDICALTRAUMA'),
    'narrative.injuries.injuryDate': F('INJURYDATE', 'date', 'Date of Injury'),
    'narrative.patientComplaint.isComplaintOnsetTimeEstimated': F('ISCOMPLAINTONSETTIMEESTIMATED', 'boolean', 'Estimated'),
    'narrative.narrativeTimes.isLastKnownWellEstimated': F('ISLASTKNOWNWELLESTIMATED', 'boolean', 'Estimated'),
    'narrative.narrativeTimes.onsetTimePertinentNegativeID': F('ONSETTIMEPERTINENTNEGATIVEID', 'pertinentNegative', 'UTO', 'SL.PERTINENTNEGATIVEFORTIMES'),
    'narrative.patientTransport.howPatientWasMovedToStretcherIds': F('HOWPATIENTWASMOVEDTOSTRETCHERIDS', 'multiselect', 'How was patient moved TO stretcher', 'SL.NARRATIVE_HOWPATIENTWASMOVEDTOSTRETCHER'),
    'narrative.patientTransport.patientMovedFromSceneToAmbulanceMethodIds': F('PATIENTMOVEDFROMSCENETOAMBULANCEMETHODIDS', 'multiselect', 'How was patient moved TO ambulance', 'SL.MOVEDTOAMBULANCE'),
    'narrative.patientTransport.patientMovedFromAmbulanceToDestinationMethodIds': F('PATIENTMOVEDFROMAMBULANCETODESTINATIONMETHODIDS', 'multiselect', 'How was patient moved FROM ambulance', 'SL.MOVEDFROMAMBULANCE'),
    'narrative.patientTransport.patientPositionDuringTransportIds': F('PATIENTPOSITIONDURINGTRANSPORTIDS', 'multiselect', 'Patient Position During Transport', 'SL.POSITIONDURINGTRANSPORT'),
    'narrative.patientTransport.patientConditionAtDestinationId': F('PATIENTCONDITIONATDESTINATIONID', 'singleselect', 'Condition of Patient at Destination', 'SL.CONDITIONATDESTINATION'),
    'narrative.clinicalImpression.protocolsUsed.items': F('PROTOCOLSUSED', 'collectionWithData', 'Protocols Used'),
    'narrative.clinicalImpression.protocolsUsed.items.protocolsUsedId': F('PROTOCOLSUSEDPROTOCOLSUSEDID', 'singleselect', 'Protocols Used', 'SL.PROTOCOLSUSED'),
    'narrative.clinicalImpression.protocolsUsed.items.ageCategoryId': F('PROTOCOLSUSEDAGECATEGORYID', 'singleselect', 'Age Category', 'SL.PROTOCOLAGECATEGORY'),
    'patient.medicalHistoryObtainedFrom': F('PATIENTMEDICALHISTORYFROM', 'multiselect', 'Medical History Obtained From', 'SL.PATIENTMEDICALHISTORYFROM'),
    // the stroke scales as ESO's forms hold them (captured 2026-12-03), and the arrest's time on the narrative
    'forms.specialtyForms.fast.timePerformedDateTime': F('FASTTIMEPERFORMEDDATETIME', 'datetime', 'Time Performed'),
    'forms.specialtyForms.fast.facialDroopIds': F('FASTFACIALDROOP', 'multiselect', 'Facial Droop', 'SL.FAST_SIDE'),
    'forms.specialtyForms.fast.armWeaknessIds': F('FASTARMWEAKNESS', 'multiselect', 'Arm Weakness', 'SL.FAST_SIDE'),
    'forms.specialtyForms.fast.speechId': F('FASTSPEECH', 'singleselect', 'Speech', 'SL.FAST_SPEECH'),
    'forms.specialtyForms.lams.timePerformedDateTime': F('LAMSTIMEPERFORMEDDATETIME', 'datetime', 'Time Performed'),
    'forms.specialtyForms.lams.facialDroopId': F('LAMSFACIALDROOPID', 'singleselect', 'Facial Droop', 'SL.FAST_SIDE'),
    'forms.specialtyForms.lams.armStrengthLeftId': F('LAMSARMSTRENGTHLEFTID', 'singleselect', 'Arm Strength - Left', 'SL.LAMS_ARM'),
    'forms.specialtyForms.lams.armStrengthRightId': F('LAMSARMSTRENGTHRIGHTID', 'singleselect', 'Arm Strength - Right', 'SL.LAMS_ARM'),
    'forms.specialtyForms.lams.gripStrengthLeftId': F('LAMSGRIPSTRENGTHLEFTID', 'singleselect', 'Grip Strength - Left', 'SL.LAMS_GRIP'),
    'forms.specialtyForms.lams.gripStrengthRightId': F('LAMSGRIPSTRENGTHRIGHTID', 'singleselect', 'Grip Strength - Right', 'SL.LAMS_GRIP'),
    'forms.specialtyForms.lams.strokeScore': F('LAMSSTROKESCORE', 'integer', 'Stroke Score'),
    'forms.specialtyForms.lams.strokeSymptomsResolvedId': F('LAMSSTROKESYMPTOMSRESOLVEDID', 'singleselect', 'Stroke Symptoms Resolved', 'SL.STROKESYMPTOMSRESOLVED'),
    'forms.specialtyForms.fast.strokeSymptomsResolvedId': F('FASTSTROKESYMPTOMSRESOLVED', 'singleselect', 'Stroke Symptoms Resolved', 'SL.STROKESYMPTOMSRESOLVED'),
    'forms.specialtyForms.fasted.timePerformedDateTime': F('FASTEDTIMEPERFORMEDDATETIME', 'datetime', 'Time Performed'),
    'forms.specialtyForms.fasted.facialDroopId': F('FASTEDFACIALDROOPID', 'singleselect', 'Facial Droop', 'SL.FAST_SPEECH'),
    'narrative.narrativeTimes.cardiacArrestTime': F('CARDIACARRESTTIME', 'datetime', 'Cardiac Arrest Time'),
    'narrative.narrativeTimes.isCardiacArrestTimeEstimated': F('ISCARDIACARRESTTIMEESTIMATED', 'boolean', 'Estimated'),
    'narrative.narrativeTimes.cardiacArrestPertinentNegativeID': F('CARDIACARRESTPERTINENTNEGATIVEID', 'pertinentNegative', 'UTO', 'SL.PERTINENTNEGATIVEFORTIMES'),
    'billing.details.responseUrgencyId': F('BILLINGRESPONSEURGENCYID', 'singleselect', 'Response Urgency', 'SL.BILLING_RESPONSE_URGENCY'),
    'billing.workRelated.isInjuryWorkRelatedId': F('BILLINGISINJURYWORKRELATEDID', 'singleselect', 'Was the incident work related?', 'SL.BILLING_WASINJURYWORKRELATED'),
    'flowchartTreatments.treatments.route': F('FLOWCHARTTREATMENTROUTE', 'singleselect', 'Route', 'UDL.AGENCYFLOWCHARTMEDICATIONROUTE'),
    'flowchartTreatments.treatments.measure': F('FLOWCHARTTREATMENTMEASURE', 'singleselect', 'Measure', 'UDL.AGENCYFLOWCHARTMEDICATIONMEASURE'), // real ESO's name for it (captures 2026-12-07)
    'narrative.supportingSignsAndSymptomsEnhanced.signsAndSymptomsEnhanced': F('SIGNSANDSYMPTOMSENHANCED', 'collectionWithData', 'Signs/Symptoms'),
    'narrative.supportingSignsAndSymptomsEnhanced.signsAndSymptomsEnhanced.primaryId': F('SIGNSANDSYMPTOMSENHANCEDPRIMARYID', 'singleselect', 'Category', 'SL.SUPPORTINGPRIMARY'),
    'narrative.supportingSignsAndSymptomsEnhanced.signsAndSymptomsEnhanced.signId': F('SIGNSANDSYMPTOMSENHANCEDSIGNID', 'singleselect', 'Sign/Symptom', 'SL.SUPPORTINGSIGNSYMPTOM'),
    'forms.specialtyForms.cpr.witnessedById': F('CPRWITNESSEDBYID', 'singleselect', 'Witnessed By', 'SL.CPRWITNESSEDBY'),
    'billing.transport.physiciansCertificationStatement': F('BILLINGPHYSICIANSCERTIFICATIONSTATEMENT', 'boolean', "Physician's Certification Statement (PCS)"),
    'signatures.standardSignatures.standardRefusal.capacityAssessment.legalIds': F('STANDARDREFUSALLEGALIDS', 'multiselect', 'Legal', 'UDL.STANDARDREFUSAL_LEGAL'),
    'signatures.standardSignatures.patientSignature.strokes': F('PATIENTSIGNATURESTROKES', 'strokes', 'Signature'),
    // the first provider line of the Signatures tab, as ESO Save's own signing writes it (LEADPROVIDER and LEADPROVIDERSIGNATURE)
    'signatures.standardSignatures.providerSignatures.leadProviderId': F('LEADPROVIDER', 'singleselect', 'Provider'),
    'signatures.standardSignatures.providerSignatures.leadProviderSignature.strokes': F('LEADPROVIDERSIGNATURE', 'strokes', 'Signature'),
  };
  const V = (pairs, extra) => ({ values: pairs.map(([itemId, itemName], i) => ({ itemId, itemName, parentItemId: null, ...(extra ? extra(itemId, i) : {}) })) });
  const TPL_LISTS = {
    // the records list's own filters, as ESO names them (0.20.0)
    'UDL.PCRSEARCHFILTER': V([[2, 'Disposition'], [6, 'Status'], [7, 'Deleted'], [9, 'Incident Number'], [10, 'Patient Date of Birth'], [12, 'Patient Last Name'], [15, 'Provider']]),
    'UDL.PCRSEARCHSTATUS': V([[0, 'Draft'], [1, 'Mobile'], [2, 'Locked']]),
    'UDL.PCRSEARCHDELETED': V([[1, 'Yes'], [0, 'No']]),
    'SL.RUNTYPE': V([[325, 'Emergency Interfacility Transfer'], [326, '911 Response (Scene)'], [328, 'Emergency Response (Mutual Aid)'], [324, 'Emergency Response (Intercept)']]),
    'SL.MUTUALAID': V([[6480, 'Mutual Aid Given'], [6481, 'Mutual Aid Received']]),
    'SL.RESPONSEPRIORITY': V([[330, 'Emergent'], [331, 'Non-Emergent']]),
    'SL.EMDPERFORMED': V([[340, 'Yes'], [341, 'No']]),
    'SL.DISPATCHDELAY': V([[350, 'None/No Delay'], [351, 'Weather'], [352, 'Traffic']]),
    'SL.SCENEDELAY': V([[372, 'None/No Delay'], [373, 'Extrication'], [374, 'Crowd']]),
    'SL.ASSESSMENTSUBCATEGORIES': V([[6942, 'Mental Status'], [6944, 'Skin'], [6924, 'Head/Face']]),
    'SL.BPMETHOD': V([[9201, 'Cuff-Automated'], [9202, 'Cuff-Manual Auscultated']]),
    'SL.ECGTYPE': V([[9301, '3-Lead'], [9302, '12-Lead (Left Sided / Normal)']]),
    'SL.ECGRHYTHM': V([[9311, 'Sinus Rhythm'], [9312, 'Left Bundle Branch Block'], [9313, 'Atrial Fibrillation']]),
    'SL.PNVITAL4': V([[9311, 'Patient Refused'], [9312, 'Not Indicated'], [9313, 'Other Reason'], [9314, 'Exam Finding Not Present']]),
    'SL.PNVITAL': V([[9301, 'Patient Refused'], [9302, 'Not Indicated'], [9303, 'Other Reason']]),
    'SL.GCSEYES': V([[9401, '4 - Opens Eyes Spontaneously'], [9402, '3 - Opens Eyes to Voice'], [9403, '2 - Opens Eyes to Pain'], [9404, '1 - No Eye Opening']]),
    'SL.FLOWCHARTPATIENTRESPONSE': V([[9501, 'Improved'], [9502, 'Unchanged'], [9503, 'Worse']]),
    'SL.ALLERGY': V([[9801, 'Abacavir'], [9802, 'Acetaminophen'], [9803, 'Adhesive Tape'], [9804, 'Amoxicillin'], [9805, 'Aspirin'], [9806, 'Bee Venom'], [9807, 'Cephalexin'], [9808, 'Codeine'], [9809, 'Latex'], [9810, 'Morphine'], [518, 'No known allergies'], [9811, 'Penicillin G Benzathine'], [9812, 'Penicillin'], [9813, 'Sulfa Drugs'], [9814, 'Zolpidem']]),
    'SL.MEDICALHISTORY': V([[1337168, 'Hypertension'], [1337170, 'Diabetes'], [1337172, 'COPD']]),
    'SL.PERTINENTNEGATIVEHISTORY': V([[360, 'Unable to Obtain'], [361, 'Not Applicable']]),
    'SL.PERTINENTNEGATIVEFORTIMES': V([[11854, 'Unable to Obtain'], [11855, 'Not Applicable'], [11856, 'Not Indicated'], [11857, 'Other Reason']]),
    'SL.CHIEFCOMPLAINTANATOMICLOCATION': V([[801, 'Abdomen'], [802, 'Back '], [803, 'Chest'], [804, 'General/Global '], [805, 'Head ']]),
    'SL.CHIEFCOMPLAINTORGANSYSTEM': V([[811, 'Cardiovascular'], [812, 'CNS/Neuro '], [813, 'GI '], [814, 'Global/General'], [815, 'Pulmonary']]),
    'SL.BARRIERSTOCARE': V([[7701, 'Hearing Impaired'], [7702, 'Language'], [7703, 'None Noted'], [7704, 'Obesity']]),
    'SL.ALCOHOLDRUGUSAGE': V([[7711, 'Smell of Alcohol on Breath'], [7712, 'Patient Admits to Alcohol Use'], [7713, 'None Reported'], [7714, 'Unknown']]),
    'SL.TIMEUNITSCHIEFCOMPLAINT': V([[7080, 'Seconds '], [7081, 'Minutes'], [7082, 'Hours '], [7083, 'Days'], [7084, 'Weeks '], [7085, 'Months'], [7086, 'Years']]),
    'SL.INTERFACILITYTRANSFERORMEDICALTRANSPORTREASON': V([[9401, 'Cardiac Specialty'], [9402, 'Convenience Transfer (Patient Request)'], [9403, 'Diagnostic Testing'], [9404, 'Dialysis'], [9405, 'Drug and/or Alcohol Rehabilitation Care'], [9406, 'Extended Care'], [9407, 'Maternal/Neonatal'], [9408, 'Medical Specialty Care (Other, Not Listed)'], [9409, 'Neurological Specialty Care'], [9410, 'Palliative/Hospice Care (Home or Facility)'], [9411, 'Pediatric Specialty Care'], [9412, 'Physical Rehabilitation Care'], [9413, 'Psychiatric/Behavioral Care'], [9414, 'Return to Home/Residence'], [9415, 'Surgical Specialty Care (Other, Not Listed)']]),
    'SL.PATIENT_PREGNANCY': V([[9301, 'No'], [9302, 'Possible, Unconfirmed'], [9303, 'Yes, Confirmed 12 to 20 Weeks'], [9304, 'Yes, Confirmed Greater Than 20 Weeks'], [9305, 'Yes, Confirmed Less Than 12 Weeks'], [9306, 'Yes, Weeks Unknown'], [9307, 'Patient Refused'], [9308, 'Unable to Complete']]),
    'SL.INITIALPATIENTACUITY': V([[7791, 'Critical (Red)'], [7792, 'Emergent (Yellow)'], [7793, 'Lower Acuity (Green)']]),
    'SL.REQUESTEDBY': V([[433, 'Patient'], [434, 'Family'], [435, 'Bystander'], [436, 'Physician'], [437, 'NH Staff'], [438, 'Law Enforcement'], [9356, 'Fire Department'], [12696, 'Other Healthcare Provider'], [439, 'Other']]),
    'SL.FIRSTUNITONSCENE': V([[9201, 'Yes'], [9202, 'No']]),
    'SL.FINALPATIENTACUITY': V([[7801, 'Critical (Red)'], [7802, 'Emergent (Yellow)'], [7803, 'Lower Acuity (Green)']]),
    'SL.LEVELOFSERVICE': V([[7811, 'Advanced Life Support'], [7812, 'Basic Life Support'], [7813, 'Critical Care']]),
    'SL.PROVIDEDCARELEVEL': V([[7821, 'ALS - Paramedic'], [7822, 'BLS - All Levels']]),
    'SL.FAST_SIDE': V([[8001, 'Normal'], [8002, 'Left'], [8003, 'Right']]),
    'SL.FAST_SPEECH': V([[8011, 'Normal'], [8012, 'Abnormal']]),
    'SL.LAMS_ARM': V([[8021, 'Normal'], [8022, 'Drifts Down'], [8023, 'Falls Rapidly']]),
    'SL.LAMS_GRIP': V([[8031, 'Normal'], [8032, 'Weak'], [8033, 'None']]),
    'SL.ADVANCEDIRECTIVE': V([[9101, 'Family/Guardian request DNR (but no documentation)'], [9102, 'Living Will'], [9103, 'None'], [9104, 'Other'], [9105, 'Other Healthcare Advanced Directive Form'], [9106, 'State EMS DNR or Medical Order Form']]),
    'SL.ETHNICITY': V([[8311, 'Hispanic or Latino'], [8312, 'Not Hispanic or Latino']]),
    'SL.MEDICALTRAUMA': V([[821, 'Medical'], [822, 'Trauma'], [823, 'Medical & Trauma']]),
    // ESO's own lists as captured 2026-12-02 (the ids are the mock's)
    'SL.NARRATIVE_HOWPATIENTWASMOVEDTOSTRETCHER': V(['Ambulated with assistance', 'Ambulated to stretcher no assistance', 'Isolette', 'Lifted to stretcher', 'Lifted to stretcher via draw-sheet', 'Lifted to stretcher via Hoyer lift', 'Lifted to stretcher with backboard', 'Lifted to stretcher with mega mover', 'Lifted to stretcher with scoop stretcher', 'Non-weight bearing moved with maximum assistance', 'Via stand and pivot', 'Via stair chair', 'Other'].map((n, i) => [15110 + i, n])),
    'SL.MOVEDTOAMBULANCE': V(['Assisted/Walk', 'Backboard', 'Chair', 'Carried', 'Isolette', 'Pediatric Transport Device', 'Stairchair', 'Stretcher', 'Wheelchair', 'Other (Not Listed)'].map((n, i) => [7176 + i, n])),
    'SL.MOVEDFROMAMBULANCE': V(['Assisted/Walk', 'Backboard', 'Chair', 'Carried', 'Isolette', 'Pediatric Transport Device', 'Stairchair', 'Stretcher', 'Wheelchair', 'Other (Not Listed)'].map((n, i) => [7276 + i, n])),
    'SL.POSITIONDURINGTRANSPORT': V(['Ambulance Integrated Car Seat', 'Car Seat', 'Fowlers (Semi-Upright Sitting)', 'Lateral Left', 'Lateral Right', 'Neonatal Ambulance Restraint Device', 'Patient’s Car Seat', 'Pediatric Ambulance Restraint Device', 'Prone', 'Semi-Fowlers', 'Sitting', 'Supine', 'Trendelenburg', 'Other (Not Listed)'].map((n, i) => [7300 + i, n])),
    'SL.CONDITIONATDESTINATION': V([[7401, 'Improved'], [7402, 'Unchanged '], [7403, 'Worse']]),
    'SL.STROKESYMPTOMSRESOLVED': V([[9841, 'No'], [9842, 'Yes, prior to EMS arrival'], [9843, 'Yes, during EMS care']]),
    'SL.TRANSPORTMETHOD': V([[10353, 'Ground-Ambulance'], [10352, 'Air Medical-Rotor Craft'], [10355, 'Ground-Bariatric']]),
    'SL.TRANSPORTMODE': V([[11850, 'Emergent (Immediate Response)'], [11851, 'Emergent Downgraded to Non-Emergent'], [11852, 'Non-Emergent'], [11853, 'Non-Emergent Upgraded to Emergent']]),
    'SL.TRANSPORTRESPONSEMODE_LIGHTSSIRENSUSE': V([[14813, 'Lights and Sirens'], [14814, 'Lights and No Sirens'], [14815, 'No Lights or Sirens']]),
    'SL.UNITDISPOSITION': V([[14402, 'Patient Contact Made'], [14403, 'Canceled on Scene'], [14404, 'Canceled Prior to Arrival at Scene'], [14405, 'No Patient Contact'], [14406, 'No Patient Found']]),
    'SL.PATIENTEVALUATIONCAREDISPOSITION': V([[14410, 'Patient Evaluated and Care Provided'], [14411, 'Patient Evaluated and Refused Care'], [14412, 'Patient Evaluated, No Care Required'], [14413, 'Patient Refused Evaluation and Care']]),
    'SL.CREWDISPOSITION': V([[14415, 'Initiated and Continued Primary Care'], [14416, 'Initiated Primary Care and Transferred to Another EMS Crew'], [14417, 'Provided Care Supporting Primary EMS Crew'], [14418, 'Assumed Primary Care from Another EMS Crew'], [14420, 'Back in Service, No Care or Support Services Required'], [14421, 'Back in Service, Care or Support Services Refused']]),
    'SL.TRANSPORTDISPOSITION': V([[14433, 'Transport by Another EMS Unit/Agency'], [14434, 'Transport by Another EMS Unit/Agency, with a Member of this Crew'], [14435, 'Transport by This EMS Unit (This Crew Only)'], [14436, 'Transport by This EMS Unit, with a Member of Another Crew'], [14439, 'Patient Refused Transport'], [14441, 'No Transport']]),
    'SL.PERTINENTNEGATIVEFORPATIENTDEMOGRAPHICS': V([[9851, 'Patient Refused'], [9852, 'Other Reason']]),
    'SL.PERTINENTNEGATIVEFORPATIENTDEMOGRAPHICSWITHUNRESPONSIVE': V([[9861, 'Patient Refused'], [9862, 'Patient Unresponsive'], [9863, 'Other Reason']]),
    'SL.PROTOCOLAGECATEGORY': V([[9821, 'Adult Only'], [9822, 'General'], [9823, 'Pediatric Only']]),
    'SL.PATIENTMEDICALHISTORYFROM': V([[9831, 'Bystander/Other'], [9832, 'Family '], [9833, 'Health Care Personnel'], [9834, 'Patient']]),
    'SL.PROTOCOLSUSED': V(['Airway', 'Airway-Failed', 'Cardiac Arrest-Asystole', 'General-Cardiac Arrest', 'General-Interfacility Transfers', 'General-IV Access', 'General-Pain Control', 'General-Universal Patient Care/ Initial Patient Contact', 'Injury-General Trauma Management', 'Medical-Abdominal Pain', 'Medical-Altered Mental Status', 'Medical-Cardiac Chest Pain', 'Medical-Seizure', 'Medical-Stroke/TIA'].map((n, i) => [7500 + i, n])),
    'SL.BILLING_RESPONSE_URGENCY': V([[7601, 'Immediate'], [7602, 'Non-Immediate']]),
    'SL.BILLING_WASINJURYWORKRELATED': V([[7611, 'Yes'], [7612, 'No'], [7613, 'Unknown']]),
    'UDL.AGENCYFLOWCHARTMEDICATIONROUTE': { values: ['Auto Injector', 'Blow-By', 'Buccal', 'BVM', 'CPAP', 'Endotracheal Tube (ET)', 'Gastrostomy Tube', 'Inhalation', 'Intraarterial', 'Intradermal', 'Intramuscular (IM)', 'Intranasal', 'Intraocular', 'Intraosseous (IO)', 'Intravenous (IV)', 'Nasal Cannula', 'Oral', 'Sublingual'].map((n, i) => ({ itemId: 9600 + i, itemName: n })) },
    // each treatment says its category and, true or false, each field its form shows (ESO's own list, seen 2026-12-02)
    'UDL.FLOWCHARTTREATMENTREGISTRY': { values: [
      { itemId: 1416, itemName: 'Oxygen', isMedication: true, treatmentCategory: 'Medication', isAgencyActive: true, generalInformation: true, comments: true, dose: true, successful: false, pressure: false },
      { itemId: 1417, itemName: 'Aspirin', isMedication: true, treatmentCategory: 'Medication', isAgencyActive: true, generalInformation: true, comments: true, dose: true, successful: false, pressure: false },
      { itemId: 1418, itemName: 'IV Therapy', isMedication: false, treatmentCategory: 'IV Therapy', isAgencyActive: true, generalInformation: true, comments: true, dose: false, successful: true, stopTime: true, totalFluid: true, pertinentNegative: true, pressure: false },
      { itemId: 1419, itemName: 'CPAP', isMedication: false, treatmentCategory: 'Airway', isAgencyActive: true, generalInformation: true, comments: true, dose: false, successful: true, pressure: true },
      { itemId: 1421, itemName: 'Pacing', isMedication: false, treatmentCategory: 'Defib/Cardio/Pace', isAgencyActive: true, generalInformation: true, comments: true, dose: false, successful: true, pressure: false },
      { itemId: 1422, itemName: 'Stroke Alert', isMedication: false, treatmentCategory: 'Other', isAgencyActive: true, generalInformation: true, comments: true, dose: false, successful: false, pressure: false },
      { itemId: 1499, itemName: 'STEMI Alert', isMedication: false, treatmentCategory: 'Other', isAgencyActive: true, generalInformation: true, comments: true, dose: false, successful: false, pressure: false },
      { itemId: 1420, itemName: 'Leeches', isMedication: false, treatmentCategory: 'Other', isAgencyActive: false, generalInformation: true, comments: true, dose: false, successful: true, pressure: false },
    ] },
    // an IV's own lists, as on real ESO (seen 2026-12-04; the fluids' names are a guess)
    'SL.IVTHERAPYSITE': V([[9701, 'Antecubital-Left'], [9702, 'Antecubital-Right'], [9703, 'External Jugular-Left'], [9704, 'External Jugular-Right'], [9705, 'Femoral-Left IV'], [9706, 'Femoral-Right IV'], [9707, 'Forearm-Left'], [9708, 'Forearm-Right'], [9709, 'Hand-Left'], [9710, 'Hand-Right'], [9731, 'Lower Extremity-Left'], [9732, 'Lower Extremity-Right'], [9733, 'Port-a-Cath - Left'], [9734, 'Port-a-Cath - Right'], [9735, 'Scalp'], [9736, 'Subclavian - Left'], [9737, 'Subclavian - Right'], [9738, 'Umbilical']]),
    'SL.IVTHERAPYSIZE': V([[9741, '14 ga'], [9742, '16 ga'], [9743, '18 ga'], [9744, '20 ga'], [9745, '22 ga'], [9746, '24 ga'], [9747, '19 ga butterfly'], [9748, '21 ga butterfly'], [9749, 'IVAD'], [9750, '15 ga Huber'], [9751, '18/20'], [9752, '20/22'], [9753, '3.5 fr dual lumen umbilical'], [9754, '3.5 fr single lumen umbilical'], [9755, '5 fr dual lumen umbilical'], [9756, '5 fr single lumen umbilical']]),
    'SL.FLUIDIVTHERAPY': V([[9761, 'Blood'], [9762, 'D10'], [9763, 'D5W'], [9764, 'Dextran'], [9765, 'Hetastarch'], [9766, 'Lactated Ringers'], [9767, 'Normal Saline (Cold)'], [9768, 'Normal Saline'], [9769, 'Other'], [9770, 'Plasma'], [9771, 'Saline Lock']]),
    'SL.PROCEDUREREASONNOTPERFORMED': V([[9781, 'Contraindication Noted'], [9782, 'Denied By Order'], [9783, 'Refused'], [9784, 'Unable to Complete'], [9785, 'Order Criteria Not Met']]),
    'SL.MEDICATIONREASONNOTPERFORMED': V([[9791, 'Contraindication Noted'], [9792, 'Denied By Order'], [9793, 'Medication Allergy'], [9794, 'Medication Already Taken'], [9795, 'Refused'], [9796, 'Unable to Complete'], [9797, 'Order Criteria Not Met']]),
    'SL.GENERALCOMPLICATIONS': V([[9711, 'None'], [9712, 'Bleeding']]),
    'SL.MEDICATIONSCOMPLICATIONS': V([[9721, 'None'], [9722, 'Nausea']]),
    'UDL.AGENCYFLOWCHARTMEDICATIONMEASURE': { values: [{ itemId: 9001, itemName: 'L/min', parentItemId: 1416 }, { itemId: 9002, itemName: 'mg', parentItemId: 1417 }, { itemId: 9003, itemName: 'Micrograms per Kilogram per Minute (mcg/kg/min)', parentItemId: 1417 }] },
    'UDL.FLOWCHARTROUTE': { values: [{ itemId: 9101, itemName: 'Nasal Cannula' }, { itemId: 9102, itemName: 'Oral' }] },
    'SL.PRIMARYIMPRESSION': V([[500, 'Chest Pain'], [501, 'Abdominal Pain'], [502, 'Weakness'], [503, 'Stroke']]),
    'SL.SUPPORTINGPRIMARY': V([[711, 'Cardiovascular'], [712, 'Respiratory']]),
    'SL.SUPPORTINGSIGNSYMPTOM': { values: [{ itemId: 791, itemName: 'Chest pain', parentItemId: 711 }, { itemId: 792, itemName: 'Shortness of breath', parentItemId: 712 }] }, // a sign belongs to a category
    'SL.CPRWITNESSEDBY': V([[600, 'Bystander'], [601, 'EMS']]),
    'UDL.STANDARDREFUSAL_LEGAL': V([['aaaa-1', 'Adult'], ['aaaa-2', 'Emancipated minor']]),
    'UDL.UNIT': V([[3001, '23'], [3002, '16']]),
  };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const path = u.pathname.replace(/\/{2,}/g, '/');
    control.log.push({ method: req.method, path: path + u.search, t: Date.now() });
    const chunks = [];
    req.on('data', (c) => { chunks.push(c); });
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const body = raw.toString('utf8');
      const send = (status, payload, type) => {
        const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
        res.writeHead(status, { 'content-type': type || 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(text);
      };
      // ---- test controls
      if (path === '/__control' && req.method === 'POST') { Object.assign(control, JSON.parse(body || '{}')); return send(200, { ok: true, control: { ...control, log: undefined } }); }
      if (path === '/__records') return send(200, [...records.values()].map(r => ({ id: r.id, incidentNumber: r.incidentNumber, state: r.state, autosaves: r.autosaves, ops: r.ops.length })));
      if (path.startsWith('/__record/')) {
        const r = records.get(path.split('/')[2]);
        return r ? send(200, { id: r.id, incidentNumber: r.incidentNumber, state: r.state, tree: r.tree, ops: r.ops, mappings: r.mappings, crew: r.crew, autosaves: r.autosaves, attachments: (r.attachments || []).map(a => ({ itemId: a.itemId, name: a.name, description: a.description, bytes: a.bytes, contentType: a.contentType })) }) : send(404, { error: 'no such record' });
      }
      if (path === '/__log') return send(200, control.log);
      if (path === '/__searches') return send(200, searches);
      // only these runs are left on this ESO: a test of the records list starts from a list it knows (ESO answers a hundred at a time, and a whole run of the tests leaves more than that behind)
      if (path === '/__records_keep' && req.method === 'POST') { const keep = new Set(JSON.parse(body || '[]')); for (const id of [...records.keys()]) if (!keep.has(id)) records.delete(id); return send(200, { ok: true, left: records.size }); }
      if (path === '/__whoami') return send(200, { name: control.userName || '' }); // for the page's own header, as ESO's shows the login
      // shape a record the way an admin would: destination, lock state, incident date
      if (path.startsWith('/__shape/') && req.method === 'POST') {
        const r = records.get(path.split('/')[2]); if (!r) return send(404, { error: 'no such record' });
        const b = JSON.parse(body || '{}');
        if ('destination' in b) r.destination = b.destination;
        if ('locked' in b) { r.locked = !!b.locked; r.state = r.locked ? 'locked' : 'draft'; }
        if (b.incidentDateTime) r.incidentDateTime = new Date(b.incidentDateTime);
        if (b.incidentNumber) r.incidentNumber = b.incidentNumber; // as a CAD import sets it on the real record
        if ('patientName' in b) r.listName = b.patientName; // the name ESO's list shows for the run
        if ('deleted' in b) r.deleted = !!b.deleted;
        if (Array.isArray(b.crew)) { r.crew = b.crew.map(c => ({ itemId: randomUUID(), firstName: null, lastName: null, rank: 0, ...c })); for (const c of r.crew) r.knownKeys.add(c.itemId); }
        return send(200, { ok: true });
      }
      if (path === '/__faxes') return send(200, { faxHistory, emails });
      if (path === '/__db_dump') return send(200, [...dbUsers.values()]);
      if (path === '/__db_tpl_dump') return send(200, { templates: [...dbTpl.esosave_templates.values()], shares: dbTpl.esosave_template_shares });
      if (path === '/__db_tpl_reset' && req.method === 'POST') { dbTpl.esosave_templates.clear(); dbTpl.esosave_template_shares.length = 0; return send(200, { ok: true }); }
      // the templates tables, as PostgREST serves them: eq./in.() filters, or=(...), upsert on the id, delete by filter
      const tm = /^\/__db\/(esosave_templates|esosave_template_shares)$/.exec(path);
      if (tm) {
        if (control.dbDown) { res.writeHead(503); return res.end(); }
        if (req.headers.apikey !== 'test-anon') return send(401, { message: 'No API key found in request' });
        const table = tm[1];
        const rowsOf = () => table === 'esosave_templates' ? [...dbTpl.esosave_templates.values()] : dbTpl.esosave_template_shares.slice();
        const cond = (row, key, expr) => { const m = /^(eq|neq|in|ilike|is)\.(.*)$/.exec(expr); if (!m) return true; if (m[1] === 'eq') return String(row[key]) === m[2]; if (m[1] === 'neq') return String(row[key]) !== m[2]; if (m[1] === 'is') return m[2] === 'null' ? row[key] == null : String(!!row[key]) === m[2]; if (m[1] === 'ilike') return new RegExp('^' + m[2].replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$', 'i').test(String(row[key])); const set = m[2].replace(/^\(|\)$/g, '').split(',').map(x => x.replace(/^"|"$/g, '')).filter(Boolean); return set.includes(String(row[key])); };
        const matches = (row) => {
          for (const [k, v] of u.searchParams) {
            if (k === 'select' || k === 'order' || k === 'limit') continue;
            if (k === 'or') { const parts = v.replace(/^\(|\)$/g, '').split(/,(?![^(]*\))/); if (!parts.some(pt => { const i = pt.indexOf('.'); const key = pt.slice(0, i); const expr = pt.slice(i + 1); return cond(row, key, expr); })) return false; continue; }
            if (!cond(row, k, v)) return false;
          }
          return true;
        };
        if (req.method === 'GET') return send(200, rowsOf().filter(matches));
        const b = JSON.parse(body || '{}');
        if (req.method === 'POST') {
          const rows = Array.isArray(b) ? b : [b]; const out = [];
          for (const r of rows) {
            if (table === 'esosave_templates') {
              const id = r.id || randomUUID();
              if (dbTpl.esosave_templates.has(id) && !/merge-duplicates/.test(req.headers.prefer || '')) return send(409, { code: '23505', message: 'duplicate key' });
              const row = { ...(dbTpl.esosave_templates.get(id) || { created_at: new Date().toISOString(), share: 'private', body: {}, approved: false, approved_by: null, approved_at: null }), ...r, id, updated_at: new Date().toISOString() };
              // the unique indexes: one name per shared category, one per person among private ones
              const same = (x) => x.id !== id && String(x.name).toLowerCase() === String(row.name).toLowerCase();
              if ([...dbTpl.esosave_templates.values()].some(x => same(x) && (row.share === 'private' ? x.share === 'private' && x.owner_id === row.owner_id : x.share === row.share))) return send(409, { code: '23505', message: 'duplicate key value violates unique constraint "esosave_templates_shared_name"' });
              dbTpl.esosave_templates.set(id, row); out.push(row);
            } else {
              if (!dbTpl.esosave_templates.has(r.template_id)) return send(409, { code: '23503', message: 'foreign key' });
              const i = dbTpl.esosave_template_shares.findIndex(x => x.template_id === r.template_id && x.person_id === r.person_id);
              if (i >= 0 && !/merge-duplicates/.test(req.headers.prefer || '')) return send(409, { code: '23505', message: 'duplicate key' });
              if (i >= 0) dbTpl.esosave_template_shares[i] = { ...dbTpl.esosave_template_shares[i], ...r }; else dbTpl.esosave_template_shares.push({ ...r });
              out.push(r);
            }
          }
          return send(201, /return=representation/.test(req.headers.prefer || '') ? out : '');
        }
        if (req.method === 'PATCH') {
          const hit = rowsOf().filter(matches);
          for (const row of hit) Object.assign(row, b, table === 'esosave_templates' ? { updated_at: new Date().toISOString() } : {});
          return send(200, /return=representation/.test(req.headers.prefer || '') ? hit : '');
        }
        if (req.method === 'DELETE') {
          const hit = rowsOf().filter(matches);
          if (table === 'esosave_templates') { for (const row of hit) { dbTpl.esosave_templates.delete(row.id); dbTpl.esosave_template_shares = dbTpl.esosave_template_shares.filter(x => x.template_id !== row.id); } }
          else dbTpl.esosave_template_shares = dbTpl.esosave_template_shares.filter(x => !hit.includes(x));
          return send(200, /return=representation/.test(req.headers.prefer || '') ? hit : '');
        }
        return send(405, { error: 'method' });
      }
      // the ESO Save app's side of the iPad scanner, as the Safari extension handler would answer
      if (path === '/__native' && req.method === 'POST') {
        const m = JSON.parse(body || '{}');
        if (m.type === 'ping') return send(200, { ok: true, native: true, scanner: control.scanner !== false, monitor: !!control.monitor }); // `monitor`: an app that can reach the ESO Save board
        // the app's text reader, as the handler answers for a picture: the text the test has set (none: nothing could be read)
        if (m.type === 'ocr') { native.ocr = (native.ocr || 0) + 1; return send(200, m.image ? { ok: true, text: control.ocrText || null } : { ok: false }); }
        // a claim is a lease: a scan claimed but not consumed within the lease is listed again
        const free = (x) => !x.takenAt || Date.now() - x.takenAt > (native.lease || 180000);
        if (m.type === 'scans') return send(200, { scans: native.scans.filter(free).map(x => ({ id: x.id, type: x.type, record: x.record, incident: x.incident, at: x.at })) });
        if (m.type === 'claim') { const x = native.scans.find(y => y.id === m.id && free(y)); if (!x) return send(200, { scan: null }); const again = !!x.takenAt; x.takenAt = Date.now(); native.claimed.push(m.id); return send(200, { scan: { ...x, takenBefore: again } }); }
        if (m.type === 'consume') { native.scans = native.scans.filter(x => x.id !== m.id); native.consumed.push(m.id); return send(200, { ok: true }); }
        if (m.type === 'open') { native.opened.push(m.url); return send(200, { ok: true }); }
        return send(200, { ok: false });
      }
      if (path === '/__native_seed' && req.method === 'POST') { const b = JSON.parse(body || '{}'); native.scans.push(...(b.scans || [])); if (b.lease) native.lease = b.lease; return send(200, { ok: true }); }
      if (path === '/__native_dump') return send(200, native);
      if (path === '/__native_reset' && req.method === 'POST') { native.scans = []; native.opened = []; native.consumed = []; native.claimed = []; native.lease = 0; return send(200, { ok: true }); }
      // the website's function that tells its managers of a new form: what it was sent is kept for the tests
      if (path === '/__fn/send-notification-email' && req.method === 'POST') { control.mails = control.mails || []; control.mails.push({ auth: req.headers.authorization || '', ...JSON.parse(body || '{}') }); return send(200, { ok: true }); }
      if (path === '/__fn_mails') return send(200, control.mails || []);
      // the agency's AI function (supabase/functions/esosave-ai), stood in for: what it was asked is kept for the tests
      if (path === '/__fn/esosave-ai' && req.method === 'POST') {
        const b = JSON.parse(body || '{}'); control.aiCalls = control.aiCalls || []; control.aiCalls.push(b);
        if (req.headers.apikey !== 'test-anon') return send(401, { message: 'No API key found in request' });
        if (control.aiDown) return send(500, { error: 'OpenAI 503: overloaded' });
        if (b.phase === 'read') { // a piece of paperwork: what a test says it holds, else a plain one of its kind
          const given = control.aiRead && control.aiRead[b.kind];
          const plain = { facesheet: { patient: { last: 'DOE', first: 'JANE', middle: 'Q', dob: '03/14/1952', sex: 'Female', race: 'W', ethnicity: 'NH', address: '812 N 3rd St', city: 'Beecher City, IL 62414', ssn: 'XXX-XX-1234' }, guarantor: {}, primary: { company: 'Medicare' }, secondary: {}, unreadable: ['the work phone'] },
            strip: { vitals: [{ time: '14:22', hr: '88', sys: '142', dia: '90', spo2: '96' }, { time: '', hr: '90' }, { time: '14:25', hr: '91' }, { time: '14:27', spo2: '97' }, { time: '14:31', hr: '69' }], ekg: [{ time: '14:22', type: '', rhythm: [], notes: 'Sinus rhythm, rate 88' }, { time: '14:25', type: '3-Lead', rhythm: ['Sinus Rhythm'], notes: '' }, { time: '14:31', type: '12-Lead (Left Sided / Normal)', rhythm: ['Sinus Rhythm', 'Left Bundle Branch Block'], notes: 'Abnormal ECG' }], unreadable: [] },
            notes: { says: 'Discharge orders: return to the nursing home on 2 L oxygen.' }, pcs: { ...pcsPlain(), ...(control.pcsReading || {}) } }[b.kind];
          const ok = Array.isArray(b.pages) && b.pages.length && b.pages.every(p => /^data:(image\/jpeg|application\/pdf);base64,/.test(p));
          return ok && plain ? send(200, { ok: true, kind: b.kind, data: given || plain }) : send(400, { error: 'no pages' });
        }
        if (b.phase === 'pcs') return send(200, { ok: true, judge: Object.fromEntries((b.want || []).map(k => [k, (control.pcsJudge && control.pcsJudge[k]) || { ok: true, why: '' }])) }); // the checks of a PCS that are a judgment
        if (!b.summary) return send(400, { error: 'summary is required' });
        if (b.phase === 'analyze') return send(200, { ok: true, questions: control.aiQuestions || [{ id: 'q1', question: 'Where was the patient when you arrived?', quickAnswers: ['In bed', 'In a chair', 'On the floor'] }, { id: 'q2', question: 'Who signed, and if not the patient, why?', quickAnswers: ['Patient signed', 'Family signed', 'Unable to sign: altered'] }] });
        if (b.phase === 'review') return send(200, { ok: true, fixes: control.aiFixes || [
          { kind: 'missing', area: 'transport', issue: 'Where the patient was found is not documented.', question: 'Where was the patient when you arrived?', quickAnswers: ['In bed', 'In a chair', 'On the floor'], field: '', tab: '' },
          { kind: 'conflict', area: 'necessity', issue: 'The response priority does not fit the rest of the run.', question: 'What was the response priority?', quickAnswers: ['Emergent'], field: 'Priority', tab: 'incident' },
          { kind: 'missing', area: 'transport', issue: 'To whom care was handed over is not documented.', question: 'Who took over care of the patient, and where?', quickAnswers: ['The ED nurse, in an ED room', 'The floor nurse, at the bedside', 'Nursing home staff'], field: '', tab: '' }],
          passed: [{ area: 'complaint' }, { area: 'history' }, { area: 'assessment' }, { area: 'treatment' }] });
        if (b.phase === 'generate') return send(200, { ok: true, narrative: ['D', 'A', 'C', 'H', 'A', 'Rx', 'T', 'M', 'S'].map((h, i) => `${h}: ${i === 1 && (b.answers || []).length ? b.answers.map(a => a.answer).join(' / ') : 'Stand-in sentence.'}`).join('\n\n') });
        if (b.phase === 'check') return send(200, { ok: true, conflicts: control.aiConflicts || ['The exam marks the legs normal (Assessment 14:13); the crew\'s note of the scene says contractures of both legs.'],
          checks: ['complaint', 'history', 'assessment', 'treatment', 'transport', 'necessity', 'signatures', 'transfer'].map(k => ({ key: k, status: k === 'transport' ? 'fix' : k === 'transfer' ? 'na' : 'pass', reason: k === 'transport' ? 'To whom care was handed over is not documented.' : 'Documented.' })),
          scores: control.aiScores || { quality: { score: 86, says: 'Complete for the call it was, with one gap at hand-over.', raise: ['Say who took over care, and where'] }, audit: { score: 58, says: 'A reviewer could deny it: the reason for the ambulance is thinly supported.', raise: [], limit: 'call' }, overall: 'Well documented for what it was, but the transport itself may not meet the necessity criteria.' } });
        return send(400, { error: 'unknown phase' });
      }
      if (path === '/__fn_ai') return send(200, control.aiCalls || []);
      // the website's own PCS reader (its function validate-pcs): given the page, it answers with what the form ticks and what is wrong with it
      if (path === '/__fn/validate-pcs' && req.method === 'POST') {
        const b = JSON.parse(body || '{}'); control.pcsCalls = control.pcsCalls || []; control.pcsCalls.push(b);
        if (req.headers.apikey !== 'test-anon') return send(401, { message: 'No API key found in request' });
        if (control.aiDown) return send(500, { error: 'Google Cloud Document AI credentials not configured' });
        if (!/^data:(image\/jpeg|application\/pdf);base64,/.test(b.imageUrl || '')) return send(400, { error: 'imageUrl or storagePath required' });
        return send(200, { success: true, data: control.pcsRead || { is_complete: false, errors: ['Date Signed is blank.'], warnings: ['BLS transport with #9 Specialized Monitoring — verify this type of monitoring is within BLS protocol for your region.'], patient_name: 'JOHN ROE', transport_type: 'BLS',
          medical_necessity_reasons: ['Bed confined', 'Oxygen', 'Dementia/Alzheimers', 'Stairs/lifting: three steps at the door'], medical_necessity_summary: 'Patient bed confined, oxygen.', has_physician_signature: true, ordering_physician_name: 'Dr. Lee', originating_facility: 'Mercy General', destination_facility: 'Sunny Acres', _raw_reading: { ...pcsPlain(), ...(control.pcsReading || {}) } } });
      }
      if (path === '/__fn_pcs') return send(200, control.pcsCalls || []);
      if (path === '/__db_seed' && req.method === 'POST') { const b = JSON.parse(body || '{}'); dbTables[b.table] = b.rows || []; return send(200, { ok: true }); }
      // the agency's tables, read the way Supabase's REST answers: ?col=eq.v, ?col=in.(a,b)
      { const m = /^\/__db\/(facilities|eso_sync_settings|call_log_entries|users|ambulances|biller_row_highlights|biller_highlight_history|incomplete_run_status|incomplete_run_messages|form_submissions|esosave_run_checks|extensions)$/.exec(path);
        if (m) {
          if (control.dbDown) { res.writeHead(503); return res.end(); }
          if (req.headers.apikey !== 'test-anon') return send(401, { message: 'No API key found in request' });
          let rows = dbTables[m[1]].slice();
          for (const [k, v] of u.searchParams) {
            if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(k)) continue;
            const eq = /^eq\.(.*)$/.exec(v), inn = /^in\.\((.*)\)$/.exec(v), il = /^ilike\.(.*)$/.exec(v), ge = /^gte\.(.*)$/.exec(v), le = /^lte\.(.*)$/.exec(v);
            if (eq) rows = rows.filter(r => String(r[k]) === eq[1]);
            else if (ge) rows = rows.filter(r => r[k] != null && String(r[k]) >= ge[1]);
            else if (le) rows = rows.filter(r => r[k] != null && String(r[k]) <= le[1]);
            else if (il) rows = rows.filter(r => String(r[k] || '').toLowerCase() === il[1].toLowerCase());
            else if (inn) { const set = inn[1].split(',').map(x => decodeURIComponent(x).replace(/^"(.*)"$/, '$1')); rows = rows.filter(r => set.includes(String(r[k]))); }
          }
          // the website's own writes, as PostgREST takes them: POST adds a row, PATCH changes the rows the filters name
          if (req.method === 'POST' && u.searchParams.get('on_conflict')) { // an upsert: the row with the same values in those columns is changed, else one is added
            const r = JSON.parse(body || '{}'), cols = u.searchParams.get('on_conflict').split(','), hit = dbTables[m[1]].find(x => cols.every(c => String(x[c]) === String(r[c])));
            if (!/resolution=merge-duplicates/.test(req.headers.prefer || '')) return send(409, { message: 'duplicate' });
            if (hit) Object.assign(hit, r); else dbTables[m[1]].push({ id: randomUUID(), ...r }); res.writeHead(201); return res.end(); }
          if (req.method === 'POST') { if (control.dbRefuse === m[1]) return send(400, { message: 'refused' }); const r = JSON.parse(body || '{}'); if (m[1] === 'form_submissions' && r.source != null && !['app', 'web'].includes(r.source)) return send(400, { message: 'violates check constraint form_submissions_source_check' }); /* as the live table has it (seen 2026-12-07) */ dbTables[m[1]].push({ id: randomUUID(), ...(m[1] === 'biller_highlight_history' ? { undone: false } : {}), ...r }); res.writeHead(201); return res.end(); }
          if (req.method === 'PATCH') { if (control.dbRefuse === m[1]) return send(400, { message: 'refused' }); const r = JSON.parse(body || '{}'); for (const row of rows) Object.assign(row, r); res.writeHead(204); return res.end(); }
          const off = Number(u.searchParams.get('offset')) || 0, lim = Number(u.searchParams.get('limit')); if (off) rows = rows.slice(off); if (lim) rows = rows.slice(0, lim);
          return send(200, rows);
        } }
      if (path === '/__db_set' && req.method === 'POST') { const r = JSON.parse(body || '{}'); dbUsers.set(r.name, { settings: {}, ...r, updated_at: r.updated_at || new Date().toISOString() }); return send(200, { ok: true }); }
      // ---- the settings table, the way Supabase's REST answers: GET ?name=eq.X, POST upsert, PATCH ?name=eq.X
      if (path === '/__db/esosave_users') {
        if (control.dbDown) { res.writeHead(503); return res.end(); }
        if (req.headers.apikey !== 'test-anon') return send(401, { message: 'No API key found in request' });
        const eq = /^eq\.(.*)$/.exec(u.searchParams.get('name') || '');
        const pq = /^eq\.(.*)$/.exec(u.searchParams.get('person_id') || '');
        const byPid = pq ? [...dbUsers.values()].find(r => r.person_id === pq[1]) : null;
        const like = /^like\.(.*)\*$/.exec(u.searchParams.get('name') || '');
        // The tests were written for a form that sends when Send to ESO is pressed: the agency's row says so (quickAuto: false)
        // unless a test turns sending by itself on (control.quickAuto, or the row's own value).
        const served = (r) => (r && r.name === '__agency__' && !control.quickAuto && !(r.settings && 'quickAuto' in r.settings) ? { ...r, settings: { ...(r.settings || {}), quickAuto: false } } : r);
        if (req.method === 'GET') return send(200, (pq ? [byPid].filter(Boolean) : eq ? [dbUsers.get(eq[1]) || (eq[1] === '__agency__' && !control.quickAuto ? { name: '__agency__', settings: {} } : null)].filter(Boolean) : like ? [...dbUsers.values()].filter(r => String(r.name).startsWith(like[1])) : [...dbUsers.values()]).map(served));
        const b = JSON.parse(body || '{}');
        if (req.method === 'PATCH' && pq) {
          if (!byPid) return send(200, []);
          if (b.name && b.name !== byPid.name) { dbUsers.delete(byPid.name); byPid.name = b.name; dbUsers.set(b.name, byPid); }
          Object.assign(byPid, b, { updated_at: new Date().toISOString() });
          return send(200, /return=representation/.test(req.headers.prefer || '') ? [byPid] : '');
        }
        if (req.method === 'POST') {
          const rows = Array.isArray(b) ? b : [b];
          const out = [];
          for (const r of rows) {
            if (dbUsers.has(r.name) && !/merge-duplicates/.test(req.headers.prefer || '')) return send(409, { code: '23505', message: 'duplicate key value violates unique constraint' });
            if (r.person_id && [...dbUsers.values()].some(x => x.person_id === r.person_id && x.name !== r.name)) return send(409, { code: '23505', message: 'duplicate key value violates unique constraint "esosave_users_person_id"' });
            const row = { ...(dbUsers.get(r.name) || { settings: {} }), ...r, updated_at: new Date().toISOString() };
            dbUsers.set(r.name, row); out.push(row);
          }
          return send(201, /return=representation/.test(req.headers.prefer || '') ? out : '');
        }
        if (req.method === 'PATCH' && eq) {
          const row = dbUsers.get(eq[1]); if (!row) return send(200, []);
          Object.assign(row, b, { updated_at: new Date().toISOString() });
          return send(200, /return=representation/.test(req.headers.prefer || '') ? [row] : '');
        }
        return send(405, { error: 'method' });
      }
      // ---- static app
      if (path === '/ehr' || path === '/ehr/') return send(200, readFileSync(join(publicDir, 'index.html'), 'utf8'), 'text/html; charset=utf-8');
      if (path === '/ehr/app.js') return send(200, readFileSync(join(publicDir, 'app.js'), 'utf8'), 'text/javascript');
      if (path === '/login/') return send(200, '<html><body><h1>ESO login</h1></body></html>', 'text/html; charset=utf-8');
      // ---- api
      if (!path.startsWith('/ehr/api/')) return send(404, { error: 'not found' });
      if (control.loggedOut) { res.writeHead(302, { location: '/login/?ReturnUrl=' + encodeURIComponent(path) }); return res.end(); }
      const rest = path.slice('/ehr/api/'.length);
      if (rest === 'thirdpartydata/partners') return send(200, { partners: [] });
      // ESO's configuration bundle: every pick list, including the agency's saved facilities
      if (rest.startsWith('configurationBundle/') && req.method === 'GET') return send(200, {
        configVersion: '5.3.19', bundleVersion: '5.3.19.1', mdmVersion: '3.3', fieldConfigs: FIELD_CONFIGS, lists: {
          ...TPL_LISTS,
          'UDL.LOCATIONS': { values: [
            { itemId: 'loc-anderson', itemName: 'Anderson Hospital', locationTypeId: 6540, city: 'Maryville' },
            { itemId: 'loc-stjohns', itemName: "HSHS St. John's", locationTypeId: 6540, city: 'Springfield', locationCode: 'SJ01' },
            { itemId: 'loc-sbl', itemName: 'Sarah Bush Lincoln', locationTypeId: 6540, city: 'Mattoon' },
            { itemId: 'loc-breese', itemName: 'Breese Nursing Home', locationTypeId: 6542, city: 'Breese' },
            { itemId: 'loc-lakeland', itemName: 'Lakeland Rehab & Healthcare', locationTypeId: 6545, city: 'Effingham' },
          ] },
          'UDL.CREW': { values: [
            { itemId: 'person-1', firstName: 'MEDIC', lastName: 'TEST', credentials: [{ credentialName: 'EMT-Basic', personCredentialID: 'cred-b1', credentialId: 'd4874fd4' }] },
            { itemId: 'person-2', firstName: 'PAT', lastName: 'MEDIC', credentials: [{ credentialName: 'EMT-Paramedic', personCredentialID: 'cred-p2', credentialId: '0316067f' }] },
            { itemId: 'person-m', firstName: 'ALEX', lastName: 'JONES', credentials: [{ credentialName: 'EMT-Basic', personCredentialID: 'cred-bm', credentialId: 'd4874fd4' }] },
            { itemId: 'person-j', firstName: 'JANE', lastName: 'SMITH', credentials: [{ credentialName: 'EMT-Basic', personCredentialID: 'cred-bj', credentialId: 'd4874fd4' }] },
            { itemId: 'd4e45fac-ee36-4ac8-bf9a-3fb3e265c0d0', firstName: 'MICHAEL', lastName: 'GASTON', credentials: [{ credentialName: 'EMT-Basic', personCredentialID: 'cred-bg', credentialId: 'd4874fd4' }] },
          ] },
          // a hospital's designation and department, as real ESO keeps them: the designations, the departments, and each
          // saved facility's own departments filed as "<FACILITY ID>-<department number>"
          'SL.HOSPITALDESIGNATION': { values: [[9530, 'Behavioral Health'], [9531, 'Burn Center'], [9532, 'Cancer Center'], [9533, 'Stroke-Primary Stroke Center (PSC)'], [9534, 'Cardiac-STEMI/PCI Capable (24/7)'], [9535, 'Critical Access Hospital'], [9536, 'Hospital (General)'], [9537, 'Labor and Delivery'], [9538, 'Neonatal Center'], [9539, 'Pediatric Center'], [9540, 'Rehab Center'], [9541, 'Stroke-Acute Stroke Ready Hospital (ASRH)'], [9542, 'Stroke-Comprehensive Stroke Center (CSC)']].map(([itemId, itemName]) => ({ itemId, itemName })) },
          'SL.DEPARTMENTS': { values: [[11796, 'Emergency Department'], [11797, 'ICU'], [11798, 'Med/Surg'], [11799, 'Cath Lab']].map(([itemId, itemName]) => ({ itemId, itemName })) },
          'UDL.PREDEFINEDLOCATION_DEPARTMENT': { values: [['LOC-ANDERSON', [11796, 11797, 11798]], ['LOC-STJOHNS', [11796, 11799]]].flatMap(([loc, ds]) => ds.map(d => ({ itemId: `${loc}-${d}`, itemName: String(d) }))) },
          'SL.LOCATIONTYPE': { values: [{ itemId: 6535, itemName: 'Home/Residence' }, { itemId: 6540, itemName: 'Hospital' }, { itemId: 6542, itemName: 'Nursing home' }, { itemId: 6545, itemName: 'Rehabilitation Center' }, { itemId: 6556, itemName: 'Other Specified Place' }] },
          'SL.DESTINATIONTYPE': { values: [{ itemId: 6575, itemName: 'Hospital', parentItemId: 6540 }, { itemId: 6577, itemName: 'Nursing Home', parentItemId: 6542 }, { itemId: 6580, itemName: 'Rehabilitation Center', parentItemId: 6545 }, { itemId: 6582, itemName: 'Home', parentItemId: 6535 }, { itemId: 6588, itemName: 'Other (Not Listed)', parentItemId: 6556 }] },
          // what a facesheet fill needs, as ESO lists them
          'UDL.PLACESSTATES': { values: [{ itemId: 260, stateName: 'Illinois', stateAbbr: 'IL', itemName: 'Illinois' }, { itemId: 261, stateName: 'Indiana', stateAbbr: 'IN', itemName: 'Indiana' }, { itemId: 269, stateName: 'Missouri', stateAbbr: 'MO', itemName: 'Missouri' }] },
          'SL.PHONETYPES': { values: [{ itemId: 12833, itemName: 'Daytime' }, { itemId: 12834, itemName: 'Evening' }, { itemId: 12830, itemName: 'Home' }, { itemId: 12831, itemName: 'Home Mobile' }, { itemId: 12827, itemName: 'Work' }, { itemId: 12828, itemName: 'Work Mobile' }] },
          'SL.SEX': { values: [{ itemId: 15359, itemName: 'Female' }, { itemId: 15360, itemName: 'Male' }, { itemId: 15361, itemName: 'Unknown' }] },
          'SL.GENDER': { values: [{ itemId: 314, itemName: 'Female' }, { itemId: 313, itemName: 'Male' }, { itemId: 10316, itemName: 'Unknown (Unable to Determine)' }] },
          'SL.RACE': { values: [{ itemId: 315, itemName: 'American Indian or Alaska Native' }, { itemId: 316, itemName: 'Asian' }, { itemId: 317, itemName: 'Black or African American' }, { itemId: 10317, itemName: 'Hispanic or Latino' }, { itemId: 1338789, itemName: 'Middle Eastern or North African' }, { itemId: 318, itemName: 'Native Hawaiian or Other Pacific Islander' }, { itemId: 319, itemName: 'White' }] },
          'UDL.BILLINGINSURANCEPRIMARYPAYER': { values: [{ itemId: 6503, itemName: 'Insurance' }, { itemId: 6504, itemName: 'Medicaid' }, { itemId: 6505, itemName: 'Medicare' }, { itemId: 6506, itemName: 'Not Billed (for any reason)' }, { itemId: 6508, itemName: 'Self Pay' }] },
          'SL.BILLING_INSURANCE_RELATIONSHIP': { values: [{ itemId: 5780, itemName: 'Self' }, { itemId: 5781, itemName: 'Spouse' }, { itemId: 5782, itemName: 'Child/Dependent' }, { itemId: 5783, itemName: 'Parent' }, { itemId: 5784, itemName: 'Other Relationship' }] },
          'UDL.INSURANCECOMPANY': { values: [{ isOtherInsurance: true, itemId: '837a41ec-8038-4835-ab43-5c3807219a7f', itemName: 'Other Insurance' }] },
        },
      });
      if (rest.startsWith('WebApi') && req.method === 'POST') return send(200, { result: '', status: 204 });
      // ESO's places table, looked up after a zip is typed: GET /placesSearch?city=&stateId=&zip=
      if (rest === 'placesSearch' && req.method === 'GET') {
        const zip = u.searchParams.get('zip') || '', st = Number(u.searchParams.get('stateId'));
        const places = [{ placeId: 'd18c7e7e-01e7-4498-a5fe-c53f6cde4159', city: 'Salem', stateId: 260, state: 'Illinois', county: 'Marion', zip: '62881' }, { placeId: 'place-brownstown', city: 'Brownstown', stateId: 260, state: 'Illinois', county: 'Fayette', zip: '62418' }, { placeId: 'place-effingham', city: 'Effingham', stateId: 260, state: 'Illinois', county: 'Effingham', zip: '62401' },
          // a zip that lies in two counties, as real ones do
          { placeId: 'place-beecher-e', city: 'Beecher City', stateId: 260, state: 'Illinois', county: 'Effingham', zip: '62414' }, { placeId: 'place-beecher-f', city: 'Beecher City', stateId: 260, state: 'Illinois', county: 'Fayette', zip: '62414' }];
        return send(200, { data: places.filter(p => p.zip === zip && (!u.searchParams.get('stateId') || p.stateId === st)), meta: null, responseStatus: null });
      }
      if (rest.startsWith('custom/lookup')) return send(200, { items: [1, 2, 3] });
      if (rest === 'PatientCareRecords' && req.method === 'POST') { const r = newRecord(); return send(200, { result: 'Success', data: r.id }); }
      const esoDate = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
      const esoStamp = (d) => `${esoDate(d)} @${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      const parseEso = (t) => { const m = /^(\d\d)\/(\d\d)\/(\d{4})/.exec(String(t || '')); return m ? new Date(+m[3], +m[1] - 1, +m[2]) : null; };
      // the records feed: POST /PatientCareRecords/Search {startDate,endDate,index,count,filters:[{fieldRef:'PCRSEARCHSTATUS',itemId:6,value:[2]}]}
      if (rest === 'PatientCareRecords/Search' && req.method === 'POST') {
        const q = JSON.parse(body || '{}');
        if (req.headers['x-mock-list']) searches.push(q); // what the page's records list asked, for the tests: all of it kept (they count them), and not the extension's own searches (the Not sent list, a locked run looked for, Billing), which come when they come
        if (control.searchReject && (q.filters || []).some(f => f.fieldRef === control.searchReject)) return send(500, { errorCode: 'OTHER', correlationId: randomUUID().replace(/-/g, '') });
        const from = parseEso(q.startDate), to = parseEso(q.endDate); if (to) to.setHours(23, 59, 59, 999);
        const st = (q.filters || []).find(f => f.fieldRef === 'PCRSEARCHSTATUS');
        const fOf = (ref) => (q.filters || []).find(f => f.fieldRef === ref), inc = fOf('PCRSEARCHINCIDENTNUMBER'), del = fOf('PCRSEARCHDELETED'), last = fOf('PCRSEARCHPATIENTLASTNAME'), prov = fOf('PCRSEARCHPROVIDER');
        const tplNamed = Object.keys(q).some(k => /template/i.test(k)); // like ESO: with a template named, what is typed is ignored
        const more = (r) => tplNamed ? (del && del.value === 1 ? !!r.deleted : !r.deleted) : ((!inc || String(r.incidentNumber).toLowerCase().includes(String(inc.value).toLowerCase())) && (del && del.value === 1 ? !!r.deleted : !r.deleted) && (!last || 'test'.includes(String(last.value).toLowerCase())) && (!prov || (Array.isArray(prov.value) && prov.value.includes(r.provider || 'person-1'))));
        // ESO's statuses are Draft, Mobile and Locked (2 is Locked): a run is listed if its status is one of those asked for
        const vals = st && Array.isArray(st.value) ? st.value : null, wantLocked = !vals || vals.includes(2), wantOpen = !vals || vals.some(v => v !== 2);
        const only = (q.filters || []).find(f => f.fieldRef === 'MOCKONLYRUNS'); // a stand-in for ESO's other filters (a provider, a unit...): only these run numbers
        const rows = [...records.values()].filter(r => (!from || r.incidentDateTime >= from) && (!to || r.incidentDateTime <= to) && (r.locked ? wantLocked : wantOpen) && (!only || only.value.includes(r.incidentNumber)) && more(r))
          .sort((a, b) => b.incidentDateTime - a.incidentDateTime)
          .map(r => ({ status: r.locked ? 'REPORT_LOCKED' : 'REPORT_UNLOCKED', incidentDateTime: r.incidentDateTime.toISOString(), incidentNumber: r.incidentNumber, unitId: null, sceneLocation: null, patientName: r.listName || 'TEST, PATIENT', leadProviderNonCrewName: null, leadProviderAgencyPersonId: null, cardiacAttachmentCount: 0, otherAttachmentCount: 0, pcrId: r.id, incidentUnitId: null, destinationName: r.destination ? r.destination.name : null, fax: null, deleted: !!r.deleted, callNature: null }));
        const index = Number(q.index) || 0, count = Number(q.count) || 100;
        return send(200, { callNatureIsActive: false, data: rows.slice(index, index + count), meta: null, responseStatus: null });
      }
      if (rest === 'FaxHistory/Search' && req.method === 'POST') {
        const q = JSON.parse(body || '{}');
        const from = parseEso(q.incidentStartDate), to = parseEso(q.incidentEndDate); if (to) to.setHours(23, 59, 59, 999);
        const rows = faxHistory.filter(f => { const r = records.get(f.pcrId); const d = r ? r.incidentDateTime : new Date(); return (!from || d >= from) && (!to || d <= to); }).slice().reverse();
        return send(200, { data: rows });
      }
      const m = /^PatientCareRecords\/([^/]+)(?:\/(.*))?$/.exec(rest);
      if (!m) return send(404, { error: 'unknown api' });
      const rec = records.get(m[1]);
      if (!rec) return send(404, { result: 'Failure', message: 'No such record' });
      const tail = m[2] || '';
      if (tail === 'autosave' && req.method === 'POST') {
        let ops; try { ops = JSON.parse(body); } catch { ops = null; }
        const [st, payload, type] = autosave(rec, ops);
        return send(st, payload, type);
      }
      const v = /^Views\/([^/]+)$/.exec(tail);
      if (v && req.method === 'GET') return send(200, view(rec, v[1]));
      if (tail === 'CardiacMonitor') return send(200, { data: [], hasImportedCases: false });
      rec.attachments = rec.attachments || [];
      if (tail === 'Attachments' && req.method === 'GET') return send(200, { data: { model: { attachments: rec.attachments.map(a => ({ ...a, bytes: undefined })), incidentNumber: rec.incidentNumber } }, meta: { state: rec.state, user: { agencyPersonId: control.userId, claims: ['CREW'], fullName: control.userName } }, responseStatus: null });
      if (tail === 'Attachments' && req.method === 'POST') {
        if (control.failAttachments > 0) { control.failAttachments--; res.writeHead(503); return res.end(); }
        // multipart, as ESO's dialog sends it: a description part and a file part
        const bm = /boundary=([^;]+)/.exec(req.headers['content-type'] || ''); if (!bm) return send(400, { result: 'Failure', message: 'not multipart' });
        const parts = multipart(raw, bm[1].trim());
        const file = parts.find(p => p.name === 'file'), desc = parts.find(p => p.name === 'description');
        if (!file) return send(400, { result: 'Failure', message: 'no file' });
        const ext = (file.filename.split('.').pop() || '').toLowerCase();
        const a = { itemId: randomUUID(), extension: ext, name: file.filename, link: `PatientCareRecords/${rec.id}/Attachments/`, hicCsvLink: null, m2MLink: null, description: desc && desc.text ? desc.text : null, bytes: file.data.length, contentType: file.contentType };
        a.link += a.itemId;
        rec.attachments.push(a);
        return send(200, { result: 'Success', data: { ...a, bytes: undefined, contentType: undefined } });
      }
      const da = /^Attachments\/([^/]+)$/.exec(tail);
      if (da && req.method === 'DELETE') { const before = rec.attachments.length; rec.attachments = rec.attachments.filter(a => a.itemId !== da[1]); return before === rec.attachments.length ? send(404, { result: 'Failure', message: 'no such attachment' }) : send(200, { result: 'Success', data: null }); }
      if (tail.startsWith('Validate')) {
        // ESO's validation summary, as it answers: every issue with its field, tab, reason and severity (1 error, 2 warning); a row's issue names the row
        const at = (a) => a.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), rec.tree);
        const issues = [];
        if (at('incident.response.priorityId') == null) issues.push({ ids: null, fieldRef: 'PRIORITYID', address: 'incident.response.priorityId', summary: 'Required', description: null, categoryId: 2, severityId: 1, label: null });
        if (at('narrative.patientComplaint.chiefComplaintDuration') == null) issues.push({ ids: null, fieldRef: 'CHIEFCOMPLAINTDURATION', address: 'narrative.patientComplaint.chiefComplaintDuration', summary: 'Recommended', description: null, categoryId: 7, severityId: 2, label: null });
        // a time ESO finds out of the call's order, as it flags one (seen 2026-12-07): the entry is named by its id. Here: a set of vitals before the time a test gives
        if (control.outOfSequence) for (const v of Object.values(at('vitals.vitalSigns') || {})) if (v && / (\d\d:\d\d)/.test(v.vitalSignDateTime || '') && / (\d\d:\d\d)/.exec(v.vitalSignDateTime)[1] < control.outOfSequence) issues.push({ ids: [v.itemId], fieldRef: 'VITALSIGNDATETIME', address: 'vitals.vitalSigns.vitalSignDateTime', summary: 'Out of Sequence', description: null, categoryId: 3, severityId: 1, label: null });
        // something ESO requires of each set of vitals that lacks it and is not marked Unable to obtain for it, as a test says: the row is named
        for (const w of (control.vitalWants || [])) for (const v of Object.values(at('vitals.vitalSigns') || {})) { if (!v || v.softDeleted) continue; const got = w.rel.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), v); if ((got == null || got === '') && !(w.pn && v[w.pn] != null)) issues.push({ ids: [v.itemId], fieldRef: w.fieldRef, address: 'vitals.vitalSigns.' + w.rel, summary: 'Required', description: null, categoryId: 3, severityId: 1, label: w.label || null }); }
        for (const x of (control.valExtra || [])) issues.push({ ids: null, description: null, categoryId: 2, severityId: 1, label: null, ...x }); // something else ESO wants, as a test says
        for (const t of (at('flowchartTreatments.treatments') || [])) if (t.provider == null) issues.push({ ids: [t.itemId], fieldRef: 'FLOWCHARTTREATMENTPROVIDER', address: 'flowchartTreatments.treatments.provider', summary: 'Required', description: null, categoryId: 5, severityId: 1, label: 'Provider' });
        control.validations = (control.validations || 0) + 1;
        return send(200, { issues, fieldConfigs: [], severities: [{ itemId: 1, itemName: 'Error' }, { itemId: 2, itemName: 'Warning' }], categories: [] });
      }
      if (/^lock$/i.test(tail) && req.method === 'POST') { rec.state = 'locked'; rec.locked = true; return send(200, { result: 'Success', data: null }); }
      if (/^unlock$/i.test(tail) && req.method === 'POST') { rec.state = 'draft'; rec.locked = false; return send(200, { result: 'Success', data: null }); }
      // fax / email, exactly as ESO answers
      const canSend = (kind) => {
        const d = rec.destination;
        if (!d) return { ok: false, destinationName: null, error: 'This record has no selected destination.', resultCode: -1 };
        if (kind === 'fax' && !d.fax) return { ok: false, destinationName: null, error: "The patient's destination does not have an associated fax number", resultCode: -2 };
        if (kind === 'email' && !d.email) return { ok: false, destinationName: null, error: "The patient's destination does not have an associated email address", resultCode: -2 };
        return { ok: true, destinationName: d.name, error: null, resultCode: 0 };
      };
      if (/^Fax\/CanSend$/i.test(tail) && req.method === 'GET') return send(200, canSend('fax'));
      if (/^Email\/canSend$/i.test(tail) && req.method === 'GET') return send(200, canSend('email'));
      if (/^Fax\/Send$/i.test(tail) && req.method === 'POST') {
        const c = canSend('fax'); if (!c.ok) return send(400, { result: 'Failure', message: c.error });
        faxHistory.push({ itemId: String(++faxSeq), sentAt: esoStamp(new Date()), incident: rec.incidentNumber, destination: rec.destination.name, status: control.faxStatus, pcrId: rec.id });
        return send(200, { result: 'Success', data: null });
      }
      if (/^Email\/Send$/i.test(tail) && req.method === 'POST') {
        const c = canSend('email'); if (!c.ok) return send(400, { result: 'Failure', message: c.error });
        emails.push({ pcrId: rec.id, incident: rec.incidentNumber, destination: rec.destination.name, at: Date.now() });
        return send(200, { result: 'Success', data: null });
      }
      return send(404, { error: 'unknown api: ' + rest });
    });
  });

  return {
    server, records, control, faxHistory, emails,
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`))),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const mock = createMockEso();
  const url = await mock.listen();
  console.log('mock ESO at', url + '/ehr/');
}
