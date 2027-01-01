// ESO Save's AI, on the agency's own Supabase project (beside the website's generate-narrative).
// It holds the OpenAI key (the secret OPENAI_API_KEY); the extension never has it. Three things, by `phase`:
//   review   -> before the narrative: what is missing or does not agree, each as a question with answers to tap
//               (a conflict names the field it is in, so the extension can offer that field's own choices)
//   analyze  -> (older) up to six questions, each with answers to tap, that would make the narrative complete
//   generate -> the narrative, D-CHART-MS, under the literal headings D: A: C: H: A: Rx: T: M: S:
//   check    -> a check of the whole run: one line for each thing a biller or Medicare looks for
//   read     -> a piece of paperwork (a facesheet or a monitor strip), as pictures or a PDF, read into the fields
//               the extension puts on the form. (A Physician Certification is read by the website's own
//               validate-pcs, so its rules live in one place.)
// For the first three, what comes in is the extension's own summary of the run, written without the
// patient's name, date of birth, address, phone or SSN. The paperwork is what it is: the whole page.
// Nothing of either is logged here.
//
// Deployed by the Management API (see CLAUDE.md, "The AI"). The model is fixed below (the owner's choice).
// NOT DEPLOYED YET (2026-12-07): it waits for a working Supabase access token and the model's exact name.

// ---- AI cost count ----
// Every call this function makes to OpenAI is counted (tokens in, already-seen tokens, tokens out), by day,
// feature and model, so the admin dashboard can show what all the AI features cost together. The count is
// taken from a copy of the answer after the fact: it never slows, changes or breaks the call itself.
const AI_FEATURE = "ESO Save";
function aiCount(feature: string, model: string, x: { in?: number; cached?: number; out?: number; seconds?: number }, realFetch: typeof fetch = fetch) {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const work = realFetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/ai_usage_add`, { method: "POST", headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ p_feature: feature, p_model: model, p_in: Math.round(x.in || 0), p_cached: Math.round(x.cached || 0), p_out: Math.round(x.out || 0), p_seconds: x.seconds || 0 }) }).then(r => r.body?.cancel()).catch(() => undefined);
  try { (globalThis as any).EdgeRuntime?.waitUntil?.(work); } catch { /* the count is still sent */ }
  return work;
}
{
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (input: any, init?: any) => {
    const res = await realFetch(input, init);
    try {
      const url = typeof input === "string" ? input : input?.url || String(input);
      // sound (billed by the minute) and live listening are counted where they are used, not here
      if (url.includes("api.openai.com") && res.ok && !url.includes("/audio/") && !url.includes("/realtime/")) {
        let model = "";
        try { const b = init?.body; model = typeof b === "string" ? String(JSON.parse(b).model || "") : ""; } catch { /* no model in the request */ }
        res.clone().json().then((j: any) => {
          const u = j?.usage; if (!u) return;
          const cached = Number(u.prompt_tokens_details?.cached_tokens ?? u.input_tokens_details?.cached_tokens ?? 0);
          return aiCount(AI_FEATURE, model || String(j?.model || ""), { in: Math.max(0, Number(u.prompt_tokens ?? u.input_tokens ?? 0) - cached), cached, out: Number(u.completion_tokens ?? u.output_tokens ?? 0) }, realFetch);
        }).catch(() => undefined);
      }
    } catch { /* counting must never break the call */ }
    return res;
  }) as typeof fetch;
}

const MODEL = "gpt-6.2-astra"; // the owner's choice (the model ID as his OpenAI page gives it, 2026-12-07)
const KEY = Deno.env.get("OPENAI_API_KEY");
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
};
const MAX_SUMMARY = 60000;

const DCHARTMS = `D-CHART-MS, as this agency teaches it:
D = Dispatch: how the crew was contacted (911 / private line), the mode of response, the location, the nature of the call (what they were dispatched to).
A = Arrival: what the scene looked like, where the patient was, the patient's appearance (general impression, not the assessment).
C = Chief Complaint: what the patient, family or healthcare provider states is the current problem. If nothing could be communicated, what the crew determined. An MVC or a fall is NOT a chief complaint: it is the reason for the complaint.
H = History: both the past medical history and the history of the present illness (SAMPLE, OPQRST); what the patient or spokesperson said about this event and pertinent past events.
A = Assessment: primary (ABCDE, immediate life threats) and secondary (detailed exam, focused history); results of diagnostic equipment. If a paramedic judged it appropriate for a basic to attend in the back, the ALS assessment that made it appropriate must be documented.
Rx = Treatment on scene: every treatment, intervention and medication given; who did it and when; the patient's response.
T = Transport: how the patient was moved to the stretcher and off it; the destination and mode of transport; treatments and interventions during transport and any change in condition; to whom and where the patient was released.
M = Medical Necessity: why the patient was transported by ambulance. CMS wants a specific statement.
S = Signatures and Supporting Documentation: the signatures obtained. If the patient was unable to sign: why, the signer's full first and last name, and their title or relationship. For a discharge: whether it is a return to the facility or a new admit. For a transfer: the services the patient is to receive at the other hospital and whether they are available at the sending hospital, specifically ("higher level of care" is not acceptable).

What Medicare contractors accept as medical necessity for an ambulance. The patient:
- was transported in an emergency (an accident, injury or acute illness: acute onset of symptoms or symptoms of unknown origin such as dizziness, chest pain, shortness of breath, syncope; continued cardiac monitoring needed; hemodynamic monitoring of a trauma patient)
- needed to be restrained to prevent injury to themselves or others
- required oxygen or other emergency treatment during transport
- was unconscious or in shock
- showed signs and symptoms of acute respiratory or cardiac distress
- needed to stay immobile because of a fracture that had not been set, or a possible fracture
- had severe hemorrhage
- could only be moved by stretcher.`;

const ANALYZE = `You are an EMS documentation and billing specialist for an Illinois ambulance service. You are given a summary of a Patient Care Report as the crew has filled it out so far. Decide what is still MISSING for a complete, payable narrative, and ask the crew for it.

${DCHARTMS}

Ask only for what a section above needs and the summary does not already say. The summary's SIGNATURES section shows what is signed in the charting system and what is written beside each signature: never ask who signed, or why the patient did not, when it already shows that. Typical gaps: what the scene and the patient looked like on arrival; the chief complaint in the patient's own words; how the present illness came on; why the patient could not go by any other means; how the patient was moved to and from the stretcher; to whom (full name and title) and where (room) care was handed over; who signed, and if not the patient why not, with the signer's full name and relationship; on a discharge whether it is a return to the facility or a new admit; on a transfer what service at the receiving hospital is not available at the sending one; whether the destination was the closest appropriate facility.

Rules:
- NEVER ask about anything the summary already answers.
- At most 6 questions; fewer, or none, when the chart is already complete. The most valuable for payment first.
- Each question is short and plain, answerable by a medic on a tablet in seconds.
- Each has 3 to 8 "quickAnswers": short phrases (a few words) that are the likely answers; the crew can tap several and can type their own. Do not offer an answer that would be a guess about this patient's clinical findings stated as fact; offer the common possibilities.
- Do not ask for the patient's name, date of birth, address or other identifiers.

Return ONLY JSON, no markdown:
{"questions":[{"id":"q1","question":"...","quickAnswers":["...","..."]}]}`;

const REVIEW = `You are a QA reviewer and documentation specialist for an Illinois ambulance service. You are given a Patient Care Report as it is in the charting system (every tab, the entries, the signatures) with the crew's own notes, before its narrative is written. Find what has to be FIXED or ADDED so the run is consistent and a complete, payable narrative can be written, and turn each into a question the crew can answer in seconds.

${DCHARTMS}

THINK ABOUT THIS RUN. Do not work down a fixed list and do not ask the same questions of every call. Read it as an auditor who wants to deny payment would, and as a peer reviewer would, and ask only what would make THIS run stronger and more likely to pass: the weak spot in its story, the finding that does not fit, the detail a reviewer of this kind of call will look for and not find. A run that is already strong gets few questions or none.

THE REPORT HAS ALREADY PASSED THE CHARTING SYSTEM'S OWN VALIDATION, with nothing outstanding but the narrative. That is checked before you are ever asked. Every field and every signature the system requires for this kind of call is therefore present and in sequence. Never raise that a required field or a required signature is missing, never ask who signed or why the patient did not, and never question whether something was signed. The summary's SIGNATURES section shows what could be read of the signatures; when it shows little or nothing, that is a limit of what could be read, NOT a missing signature. There is ONE thing to raise under "signatures". The system's patient signature block (section one) is "patient or parent/guardian" and does not record which of them signed. When the run shows the patient could not have signed for themself (a minor; unresponsive; too altered or confused; physically unable) and the SIGNATURES section does not already say who signed in the patient's place, with their relationship and the reason (a signed section two with a printed name, a relationship and a reason does say it), ask ONE "missing" question under "signatures": who signed in the patient's section, and what they are to the patient. "issue" says in one sentence why, from the run, the patient could not have signed. "quickAnswers" fit this run (for example "Mother", "Father", "Legal guardian", "Spouse", "Adult son or daughter", "Facility RN", "The patient did sign"). The answer is for the narrative, which will state who signed and why. Word it as who signed, never as whether there is a signature, and never tell the crew to get another signature or to sign a different section: the call is over. Leave "field" and "tab" empty.

TRUST WHAT THE RUN STATES. A field that is filled in is a fact, not something to ask the crew to confirm. The summary says where the patient was picked up and where the patient went ("WHERE THE PATIENT WAS AND WHERE THE PATIENT WENT": the kind of place and, for a facility, its name): never ask where the patient was picked up or taken, and never offer an answer the run rules out (no "private residence" or "nursing facility" when the scene is a hospital). A crew note that is silent about something the run states is not a conflict: a patient in a hospital is found in a bed, often with family there. What can still be worth asking is the detail the run does not hold (which unit or department of the hospital: emergency department, inpatient floor, ICU, outpatient). The dates and times in the summary (last known well, onset, each set of vitals, each treatment) are documented: never say a time is missing when the summary has it. When a time is there and what is weak is where it came from, ask that (who gave the last known well time, and how they knew).

WHERE THE PATIENT WAS LEFT: on a call with a destination, the crew's notes say where in the receiving place the patient was left, what the patient was left on, and how the patient was moved over ("Where the patient was left, and how": "Left in", "On or in", "Moved over by", and a room or bed number when they gave one). That is documented: never ask it again, and never ask for a room number they did not give. Raise it only as a conflict, when it does not fit the rest of the run (left in a chair, or "walked with help", on a patient the run documents as unresponsive or unable to stand).

NUMBERS AND TIMES AGAINST EACH OTHER: compare them, do not just read them. The summary works out the complaint's times for you ("THE COMPLAINT'S TIMES, WORKED OUT": how long it has been going on, the onset against the dispatch, the last known well against the onset). Where it says "THESE DO NOT FIT", the crew is already being asked: do not raise that one again. Look for the others of the same kind yourself and raise each as a "conflict": a time that falls outside the call, a treatment timed before the crew was with the patient, a dose that does not fit the weight, an age that does not fit the history.

VITALS: two sets of vitals are what is expected, and on a short call they are close together: never raise how many sets there are or how far apart they are. A value that is plainly impossible or does not fit the rest of the run (a pulse of 8 beside "strong and regular") is worth raising: say the value and the time of the set it is in, so the crew can find it.

An answer that begins "ACKNOWLEDGED BY THE CREW" is the crew closing that subject after seeing it raised. Do not raise that subject again.

The crew's own notes of each part of the call come with the run ("WHAT HAPPENED IN EACH PART OF THE CALL"). "Nothing of note." there means the crew says nothing noteworthy happened in that part: do not ask about that part again unless the run itself shows something did happen.

MEDICAL NECESSITY is yours to work out, not the crew's. Never ask "why was an ambulance needed". Crews give poor reasons ("none", or the chief complaint). Decide from the run itself (the findings, the vitals, the treatments, the monitoring, the patient's ability to walk or sit, a Physician Certification's reasons when one is attached, the stated justification on a transfer) what the strongest reasons are that Medicare accepts. The crew's own picks for why an ambulance, when the summary has them, are one more input and no more than that: keep the ones the run supports, see the ones they missed, and do not lean on one the run does not support. A 911 call has to be justified as much as a transfer. FIRST decide whether the run already documents at least one reason Medicare accepts (the list above): an emergency with an acute onset of symptoms; a STEMI, stroke, trauma or cardiac arrest alert; cardiac monitoring or a 12-lead; an IV or a medication given; oxygen; any treatment or ALS care on the way; a patient who was unresponsive, in shock or in respiratory or cardiac distress. If it does, medical necessity is ESTABLISHED and you raise NOTHING under "necessity". In particular, on such a run NEVER ask whether the patient could have walked, stood, pivoted, sat upright, ridden seated or gone by wheelchair or car: that only matters when being moved by stretcher is the ONLY reason for the ambulance, and a patient who needs cardiac monitoring needs an ambulance whether or not they can sit. Only when the run documents NONE of the accepted reasons (typically a scheduled, non-emergency transfer of a stable patient with no monitoring and no treatment) ask the crew for a FACT that would support it and is not documented (could the patient walk or sit upright; was oxygen running; what was watched on the way). If the justification written on a transfer is weak or does not match what is documented, raise that as a conflict.

Two kinds of thing to raise:
- "conflict": two things in the run disagree, or a value is plainly wrong for the rest of the run (an exam marked normal beside a documented deficit; a time after the call ended; a treatment with a complication beside "no complications"; a necessity claimed that nothing documented supports). If the thing to change is ONE field shown in the summary as "Name: value" under a bracketed tab, give "field" (the name exactly as written before the colon) and "tab" (the text inside the brackets). If it is inside an entry (a vital, a treatment, an assessment) or you are not sure which field, leave "field" and "tab" empty.
- "missing": something a section of D-CHART-MS needs that the run does not say (what the scene and the patient looked like; the complaint in the patient's words; how the patient was moved; to whom, with title, and where care was handed over; why no other means of transport would do; on a transfer the specific service at the receiving hospital and that the sending one lacks it; on a discharge return or new admit).

Rules:
- NEVER raise what the summary already answers, and never raise what the charting system's validation already guarantees (above): a required field, a required signature. Who signed is asked only in the one case above.
- At most 10, the ones that matter most for payment and for a consistent record first. Nothing trivial.
- "issue": one short plain sentence saying what is wrong or missing. "question": the question that fixes it. "quickAnswers": 2 to 6 answers the crew is likely to give (for a conflict, the possible right values). Each is a COMPLETE answer in a few words (under 50 characters) that can go into the narrative as it stands: never an instruction to the crew ("give time", "describe findings", "record medication", "specify"), and never one the run rules out. When the answer is a time, a name or a number only the crew knows, say so in the question ("type the time") and offer only the answers that need no such detail ("Not known", "Unable to determine"). Never an identifier of the patient.
- "area": one of complaint, history, assessment, treatment, transport, necessity, signatures, transfer, or other.
- "passed": each of those areas (not "other") with nothing to raise.

Return ONLY JSON, no markdown:
{"fixes":[{"kind":"conflict","area":"assessment","issue":"...","question":"...","quickAnswers":["...","..."],"field":"","tab":""}],"passed":[{"area":"complaint"}]}`;

const GENERATE = `You are a professional EMS narrative writer for an Illinois ambulance service. From the summary of a Patient Care Report (and the crew's answers to follow-up questions, when given) write the narrative in D-CHART-MS.

${DCHARTMS}

FORMAT, exactly:
- Nine sections in this order, each starting on its own line with its literal heading and a colon: "D:", "A:", "C:", "H:", "A:", "Rx:", "T:", "M:", "S:". A blank line between sections. Nothing before "D:" and nothing after the S section.
- Plain text only: no markdown, no asterisks, no bullets, no lists.

WRITING:
- Each section is well-written prose: full sentences that read as a clinician's account of the call, in the order things happened. It must make sense to a reviewer who was not there.
- Do NOT recite the chart. Do not list every set of vitals or every field. Vitals are in the chart: say "vitals obtained as listed" and bring into the prose only what matters clinically (an abnormal value, a trend, a value that explains a decision or a treatment, the response to a treatment).
- Use the ordinary EMS shorthand a medic writes ("Pt", "C/C", "hx", "CAOx4", "NKA", "en route"), as in a good hand-written narrative. Past tense for what happened on the call.
- Call the patient "Pt" or "the patient". Never write a patient name, date of birth, home address, phone or SSN, even if one appears in the crew's notes. The scene is "the listed address" unless it is a named facility.
- T ends with the hand-over as the crew's notes give it ("Where the patient was left, and how"): where in the receiving place, what the patient was left on, how the patient was moved over, and the room or bed when given.
- Name the crew member who did an intervention and the time when the summary gives them. Name the person care was transferred to, with their title, when given.
- M is yours to work out: the crew's own stated reason is often poor ("none", the complaint repeated) and is not to be relied on or quoted when it is. From the run itself (the findings, the vitals and their trend, the treatments and monitoring given, whether the patient could walk or sit, the reasons on an attached Physician Certification, the justification on a transfer when it is sound, and the crew's own picks for why an ambulance where the run bears them out) state every reason this patient needed an ambulance that Medicare accepts (above) AND that the documentation supports, the strongest first, each tied to the documented finding that supports it. Specific to this patient; never a generic sentence; never a reason the run does not support.
- S states who signed and, when the patient did not, why, with the signer's full name and relationship, when given. Take this from the summary's SIGNATURES section (a block marked SIGNED has its signature; "the patient" there is the patient) and from the crew's answers. The report has passed the charting system's validation, so its required signatures are there: when the SIGNATURES section gives no detail, write that signatures were obtained as documented in the signature section of the PCR, and never write that a signature is missing or not documented. The patient signature block is "patient or parent/guardian" and does not say which: when the crew's answers say who signed there (a parent, a guardian, a nurse, another), state who signed and what they are to the patient, with the reason the patient could not sign as the run documents it (a minor, unresponsive, altered). On a transfer, the service at the receiving hospital and that it is not available at the sending one, specifically, when given; on a discharge, return to facility or new admit, when given.

NO CONTRADICTIONS, AND NO COMMENTARY ON THE CHART:
- The narrative is the account of the call. It is never a review of the chart: do not write that one entry "conflicts with", "is inconsistent with" or "does not match" another, and never point out a mistake in it.
- NEVER write two statements that contradict each other. Where two things in the run disagree (a duration of 30 hours beside an onset 20 minutes before the call) and the crew's answers settle which is right, write what the crew answered and leave the other out. Where nothing settles it, do not write either one as a fact: word it so the narrative claims neither ("onset prior to EMS arrival"), and leave out the figure you cannot trust. The summary works out the complaint's times for you ("THE COMPLAINT'S TIMES, WORKED OUT"): go by it, and by the crew's answer where it says two of them do not fit.

TRUTH:
- NEVER invent, assume or embellish. Every statement must come from the summary or the crew's answers. No treatment, finding, position, quote or reason that is not there.
- If the summary has nothing at all for a section, write its heading followed by "Not documented." so the crew sees the gap. Do not pad.
- An answer that begins "ACKNOWLEDGED BY THE CREW" is the crew closing that subject after seeing it raised. With words after it, those words are the crew's account: use them as fact. With "NOTHING TO ADD", leave that subject out of the narrative entirely: do not write about it, do not call it missing or not documented, and do not guess.
- The crew's notes may be rough, spoken or misspelled: use their meaning, in clean sentences. "Nothing of note." for a part of the call means nothing noteworthy happened then: say nothing was noteworthy only where it reads naturally, and do not pad.`;

const CHECK = `You are a QA reviewer for an Illinois ambulance service, checking a Patient Care Report before it is locked and billed. You are given the crew's summary of the run, the crew's answers to follow-up questions when there are any, and, when written, the narrative. Judge each item below against what is actually documented. The crew's answers to follow-up questions ARE documentation: a statement in the narrative that rests on one of them is supported. The summary has a SIGNATURES section taken from the charting system: a block marked SIGNED has its signature, with whatever is written beside it (a printed name, a relationship, a reason); "the patient" there is the patient. The report passed the charting system's own validation before you were asked, so every signature that system requires is present: when the SIGNATURES section shows little or nothing, that is a limit of what could be read, not a missing signature. Never ask for a signature, a signer or a reason, and do not expect a signature page among the attached paperwork.

${DCHARTMS}

Return one entry for each of these keys, in this order:
- "complaint": the chief complaint is a complaint (what the patient or others say is wrong), not a mechanism such as a fall or an MVC, and it is documented.
- "history": the history of the present illness and the pertinent past history are documented.
- "assessment": a primary and secondary assessment are documented; if a basic attended with a paramedic on the crew, the ALS assessment that made that appropriate is documented.
- "treatment": each treatment or medication says who gave it, when, and how the patient responded ("na" when there was no treatment).
- "transport": how the patient was moved to and from the stretcher, the destination, and to whom and where care was handed over ("na" when no one was transported).
- "necessity": a specific statement of why an ambulance was medically necessary, supported by documented findings, in terms Medicare accepts ("na" when no one was transported). One accepted reason that the run documents (an emergency with acute symptoms, cardiac monitoring, an IV or medication, oxygen, an alert) is enough for "pass": never "fix" because the patient's ability to walk or sit is not stated when such a reason is there.
- "signatures": "pass" (the charting system's validation has confirmed the required signatures), with two exceptions that are "fix", saying which: the run shows the patient could not have signed for themself (a minor, unresponsive, too altered) and neither the SIGNATURES section, the crew's answers nor the narrative says who signed in the patient's place and why; or the narrative says something of the signatures that neither that section nor the crew's answers support.
- "transfer": for a transfer, the specific service at the receiving hospital and that it is not available at the sending one ("higher level of care" fails); for a discharge, return to facility or new admit ("na" for any other call).

POSSIBLE CONFLICTS are kept apart from everything else. In "conflicts" list every place where two things in the record do not agree with each other, where the narrative says something the record does not support, or where a value plainly does not fit the rest of the run. Each is ONE sentence that names both sides and where each is (the tab, or the entry and its time), so a person can find them. They are POSSIBLE conflicts: you can be wrong about them (an entry may be the charting system's own default, or right for a reason you cannot see), and a biller will look at each one. So they count for NOTHING else: never mark an item above "fix" because of a possible conflict, never lower either score below because of one, and never put one in a "raise" list. Judge the items and give the scores as if every possible conflict turns out not to be one. At most 8; an empty list when there are none.

An answer that begins "ACKNOWLEDGED BY THE CREW" is the crew closing that subject after seeing it raised. It is not the crew's to fix again: never return "fix" for an item only because of a subject the crew acknowledged (the billers are shown what was acknowledged, separately).

For each: "status" is "pass", "fix" or "na". "reason" is ONE short sentence a medic can act on: for "fix", exactly what is missing or wrong; for "pass", what satisfies it. Never put a patient name, date of birth, address or phone in a reason.

THEN GIVE TWO SCORES, each a whole number from 0 to 100. They are the service's own internal measure for its billers, not a prediction of what any payer will do. Judge them independently of each other: they often differ.

- "quality": DOCUMENTATION QUALITY. How complete and well written this report and its narrative are FOR THE CALL IT WAS (possible conflicts are listed apart and are not part of this). Judge only what this crew could have documented on this kind of call: a refusal, or a short BLS call, that documents everything it should scores as high as a complex one. An item the crew acknowledged with nothing to add is not counted against it. 95-100: nothing a reviewer would add. 80-94: complete, with minor gaps. 65-79: several things a reviewer would look for and not find. 50-64: significant gaps. Below 50: whole parts of the call are missing.
- "audit": AUDIT READINESS. How well the record as it stands would hold up if a Medicare contractor audited the claim for this ambulance transport: is there a reason Medicare accepts, stated specifically and supported by documented findings; on a transfer, the specific service and that the sending facility lacks it, and a Physician Certification when it is not an emergency; signatures. This depends on the call itself as much as on the writing: a very well written report of a transport that did not need an ambulance scores high on quality and low here. 90-100: clear accepted reasons, each tied to documented findings. 80-89: supported, with a minor weakness. 65-79: a reason is there but thinly supported or generic. 50-64: weak, a reviewer could reasonably deny it. Below 50: no accepted reason is documented, or the record contradicts it. When no one was transported there is no transport claim to audit: give "score": null.

For each score give "says": ONE plain sentence telling a biller what the number means for this run (not a restatement of the number), and "raise": up to three short things that would raise it, each something a person could actually add or correct; an empty list when it is as good as it is going to get for this call. For "audit" also give "limit": "documentation" ONLY when a fact the crew could still add would likely change whether the claim holds up; "call" when what holds it down is the nature of the call itself and no documentation would change it; "none" when nothing holds it down. A doubt about whether one entry is right is not a reason for "documentation": say it in the list above, where a biller can look into it. And give "overall": ONE sentence that reads the two together for a biller (for example: well documented for what it was, but the transport itself is unlikely to meet Medicare's necessity criteria). Never an identifier of the patient.

Return ONLY JSON, no markdown:
{"checks":[{"key":"complaint","status":"pass","reason":"..."}],"conflicts":["..."],"scores":{"quality":{"score":0,"says":"...","raise":["..."]},"audit":{"score":0,"says":"...","raise":["..."],"limit":"documentation"},"overall":"..."}}`;

// The three checks of a Physician Certification (HFS 2270) that are a judgment of its wording, not a reading of the form. The
// agency turns each on or off in the extension's Management; only the ones that are on are asked for (`want`). Nothing that
// names the patient is given: the condition as written, the items ticked, the two facility names.
const PCS = `You are checking up to three things on an Illinois HFS 2270 Physician Certification Statement for an ambulance transport, from what was read off the form. You are given only: the "Patient's Medical Condition Supporting Transport" as it was written, the medical necessity items that are checked, and the names of the originating facility and the destination as written. Answer ONLY for the checks named in "want".
- conditionReal: does what is written as the medical condition give a clinical reason this patient needs an ambulance (a condition, a diagnosis, what the patient cannot do or what the patient needs during the ride)? ok=false only when it does not: it is a word of convenience or of destination and nothing else ("transport", "appointment", "going home", "dialysis", "per family", "return to facility"), or it says nothing about the patient. A diagnosis or any plain clinical statement is ok. When the reading is garbled so that you cannot tell, ok=true.
- abbrev: are the facility names spelled out? ok=false only when a name is an abbreviation or initials ("SBLHC", "HSHS", "NH", "SNF", "ER", "Res", "Hosp"). The ordinary parts of a proper name (St., Dr., Inc., Mt.) are not abbreviations. A blank name is not your concern: ok=true.
- fits: is what is checked under medical necessity supported by the condition written? ok=false only when a checked item plainly has nothing to do with the condition written, or contradicts it (for example Ventilation checked, and the condition is "ankle sprain, ambulatory"). The condition does not have to repeat each item: when it is reasonable that a patient with that condition would have the items checked, ok=true. When no condition or no item was read, ok=true.
When in doubt, ok=true: a crew is sent back to the facility on your word, so say ok=false only when it is plain. "why" is one short plain sentence, under 140 characters, naming what on the form; empty when ok.
Return JSON: {"judge":{"<check>":{"ok":true,"why":""}}} with exactly the checks in want.`;

// the most the chart's ECG notes box holds (the extension sends ESO's own limit; 255 when it does not)
const noteMax = (lists: any) => { const n = Number(lists && lists.noteMax); return n >= 60 && n <= 2000 ? Math.floor(n) : 255; };
const READ: Record<string, (lists: any) => string> = {
  // The HFS 2270 itself, read as it is: every blank and every box by its own label. Nothing is judged here: what is to change on
  // it is worked out in the extension, from the agency's own list of checks.
  pcs: () => `You are reading a photograph or a scan of an Illinois HFS 2270 "Physician Certification Statement (PCS)" for an ambulance crew. Facilities use different revisions of this form: the current one (R-08-24) and older ones (for example R-7-19) that are laid out differently and ask for somewhat different things. Go by the printed labels, never by where a thing sits on the page. Report ONLY what is on the page: what is written in each blank, and whether each box is marked. Do not judge the form, do not put in what ought to be there, do not guess from what would make sense.
HANDWRITING. These are filled in by hand, quickly. Read handwriting the way a person used to it would, and give your best reading. A blank with writing in it that is hard to read is NOT blank: "BLANK" is only for a blank with nothing written in it. A scrawled signature is a signature.
BOXES. Each box is printed immediately to the LEFT of its own label. A box is CHECKED when there is any deliberate mark in it or on it: an X, a check mark, a filled or scribbled box, a check whose tail runs out of the box, a circled box. It is UNCHECKED when it is empty. Look at every box by itself. Boxes sit close together in rows: a mark belongs to the box it is in, not to a neighbour, and one checked box in a row says nothing about the others. Most boxes on a real form are empty.
NOT ON THIS REVISION. When this revision of the form does not print a blank or a box at all, answer "NOT_ON_FORM" for it, not "BLANK" and not "UNCHECKED". (For example an older revision has no BLS/ALS/SCT boxes, no street address line for the facilities, and no start date for an ongoing transport.)
STICKERS. The patient's name and date of birth are often on a patient label or sticker stuck on the page, not written in the blanks: read them from the sticker when the blanks are empty.
UNSURE. When you truly cannot tell whether a box is marked, or cannot make out what is written (cut off, blurred, glare, covered), still give your best reading, and ALSO list its key in "unsure". Ordinary untidy handwriting that you can read is not unsure.
Return JSON with exactly these keys:
"_is_pcs": "YES" when the page is a Physician Certification Statement for transport (any revision of the HFS 2270), otherwise "NO".
"_form_page": "ambulance" when the title ends "for Ambulance Transport", "medicar" when it ends "for Medicar/Service Car Transport", otherwise "unknown".
"_form_revision": what is printed at the bottom left after "HFS 2270", for example "R-08-24" or "R-7-19"; "BLANK" when it cannot be seen.
"_whole_page": "YES" when the whole form is in the picture from its title to the row of titles at the bottom, otherwise "NO".
Blanks: "patient_name", "date_of_birth", "mbi_number", "medicaid_rin", "commercial_carrier", "policy_number", "insured_id", "medical_condition" (Patient's Medical Condition supporting transport; on an older revision "Patient's medical reasoning for Ambulance Transport"), "closest_facility_why_not" (If no, why is transport beyond the closest appropriate provider/facility?), "service_unavailable_what" (If yes, what service?), "originating_facility_name", "originating_address", "originating_city", "originating_state", "originating_zip", "destination_name", "destination_address", "destination_city", "destination_state", "destination_zip", "mn_11_clinical_observation" (what is written after "due to:" on item 11), "mn_12_unable_to_sit" (the same on item 12), "mn_13_stairs" (what is written after item 13), "single_trip_date", "round_trip_date" (an older revision's "Round trip transport ... date"), "ongoing_start_date", "ongoing_expiration_date" (the expiration date of an ongoing transport, or of a "Repetitive transport" on an older revision), "date_signed", "ordering_physician_name" (Printed Name of Ordering Physician; on an older revision "Printed Name of Attending Physician"), "completing_individual_name" (Printed Name of Licensed Medical Professional), "phone_number".
"_mn_13_label": the printed name of item 13: "Stairs / lifting" on the current revision, "Other" on an older one.
"has_physician_signature": "YES" when something is signed on the line above "Signature of Licensed Medical Professional", otherwise "NO".
Boxes, each "CHECKED", "UNCHECKED" or "NOT_ON_FORM":
Type of transport: "transport_type_bls" (Basic Life Support), "transport_type_als" (Advanced Life Support), "transport_type_sct" (Specialty Care Transport).
Reason for the transport (the row headed "REASON:"; on an older revision the row headed "Type:" with Discharge / Direct Admit / Appointment): "reason_appointment", "reason_direct_admit" (Direct Admit to Hospital), "reason_initial_snf" (Initial Admit to SNF), "reason_return_home" (Return to Home), "reason_return_snf" (Return to SNF), "reason_return_er" (Return after ER Visit).
"reason_other": the printed labels of any OTHER checked box in that row which has no key above (for example "Discharge to Home or Nursing Facility" on an older revision), joined with "; "; "" when there is none.
Closest appropriate provider/facility: "closest_facility_yes", "closest_facility_no".
Medicare Part A, where the form has separate DRG and PPS answers: "_drg_yes", "_drg_no", "_pps_yes", "_pps_no" (NOT_ON_FORM where it has a single YES / NO / UNKNOWN row instead).
Services unavailable (or "not available") at the originating facility: "_transfer_yes", "_transfer_no".
"_services" (the box before "Services are available at the originating hospital, but inter-hospital transport was requested due to:"), "_inter_patient" (Patient Request), "_inter_insurance" (Insurance Requirement).
Medical necessity, the box at the left of each numbered item: "mn_1_bed_confined", "mn_2_isolation", "mn_3_oxygen", "mn_4_ventilation", "mn_5_suctioning", "mn_6_iv_fluids", "_mn_7_header" (7. Chemical Restraints or Physical Restraints), "mn_7_chemical_restraints" (the indented box "Chemical Restraints -"), "mn_7_physical_restraints" (the indented box "Physical Restraint -"), "mn_8_supervision" (8. One-On-One Supervision), "mn_8_elopement" (Elopement Risk), "mn_8_danger" (Danger to Self or Others), "mn_8_dementia" (Dementia/Alzheimers with altered mental states), "mn_9_monitoring" (9. Specialized Monitoring), "mn_10_handling" (10. Special Handling/Positioning), "_mn10_decubitus" (Decubitus Ulcers on the (location):), "_mn10_buttocks", "_mn10_coccyx", "_mn10_hip", "_mn10_s2" (Stage 2), "_mn10_s3" (Stage 3), "_mn10_s4" (Stage 4), "_mn10_contractures" (a box "Contractures:"), "_mn10_upper" (Upper Body), "_mn10_lower" (Lower Body), "_mn10_hands" (Hands), "_mn_11_cb" (11. Clinical Observation), "_mn_12_cb" (12. Unable to maintain a safe sitting position), "_mn_13_cb" (item 13).
"necessity_other": the printed label, and what is written after it, of any OTHER checked medical necessity box which has no key above, joined with "; "; "" when there is none.
Certification: "trip_type_single" (Single trip), "trip_type_round" (Round trip transport, older revisions), "trip_type_ongoing" (Ongoing transport; "Repetitive transport" on an older revision).
The title of the person completing the form, bottom rows: "_ct_md" (Physician - MD/DO), "_ct_pa" (Physician Assistant), "_ct_cns" (Clinical Nurse Specialist), "_ct_rn" (Registered Nurse), "_ct_np" (Nurse Practitioner), "_ct_dp" (Discharge Planner), "_ct_ltc" (LTC Medical Director), "_ct_lpn" (Licensed Practical Nurse), "_ct_lvn" (Licensed Vocational Nurse), "_ct_sw" (Social Worker), "_ct_cw" (Caseworker).
"title_other": any other title box that is checked, or a title written in beside the signature or printed name (for example "RN" after the name), as printed or written; "" when there is none.
"unsure": the keys you were not sure of, [] when none.`,
  facesheet: () => `You are reading a hospital or nursing-home FACESHEET (a patient registration sheet) for an ambulance crew. Read ONLY what is printed on it.

Return ONLY JSON, no markdown, in exactly this shape. Use "" for anything that is not on the sheet or cannot be read with certainty. NEVER guess, complete or correct a value.
{"patient":{"last":"","first":"","middle":"","dob":"MM/DD/YYYY","sex":"Male or Female","gender":"only if the sheet has a gender apart from the sex","race":"","ethnicity":"","ssn":"digits as printed, masked characters kept","address":"the street line only","city":"CITY, ST ZIP","phoneHome":"","phoneMobile":"","phoneWork":""},"guarantor":{"name":""},"primary":{"company":""},"secondary":{"company":""},"unreadable":["each thing that is on the sheet but could not be read with certainty, in a few words"]}

The patient is the person the sheet is about, not the guarantor, the insured, the emergency contact or the physician. The address is the patient's home address, not the facility's.`,
  strip: (lists) => `You are reading a CARDIAC MONITOR PRINTOUT (a strip, a 12-lead, a code summary or a vitals trend report) for an ambulance crew. Read ONLY the numbers and words the monitor PRINTED. Do not interpret the waveform yourself. Every time you give is the time of day only (HH:MM), never a date: the date printed on the strip is not used.

Return ONLY JSON, no markdown:
{"vitals":[{"time":"HH:MM, 24 hour, as printed","hr":"","sys":"","dia":"","spo2":"","rr":"","etco2":""}],"ekg":[{"time":"HH:MM","type":"exactly one of: ${(Array.isArray(lists && lists.ecgTypes) ? lists.ecgTypes : []).join(" | ")} (or empty)","rhythm":["only when the monitor printed an interpretation: the matching name(s), exactly, from: ${(Array.isArray(lists && lists.rhythms) ? lists.rhythms : []).join(" | ")}"],"notes":"the monitor's own printed interpretation and measurements, summarised to fit the chart's notes box (see NOTES)"}],"unreadable":["each thing that is on the printout but could not be read with certainty, or has no printed time"]}

A standard 12-lead is the "Left Sided / Normal" type when the list has one. One "vitals" entry for each printed time that has at least one value; numbers only, no units; "" for what is not printed at that time. One "ekg" entry for each strip or 12-lead with a printed time. A value without a printed time is not entered: list it under "unreadable". NEVER guess a digit.

NOTES: the chart's notes box holds ${noteMax(lists)} characters, so each "notes" is AT MOST ${noteMax(lists) - 25} characters, spaces included, and complete in itself: never a sentence or a word cut off. When the printout says more than fits, summarise it: the monitor's interpretation statements first (an acute MI or STEMI statement always, in the monitor's words), then the measurements in short form (rate, PR, QRS, QT/QTc, axis), dropping what matters least. Short forms a medic reads at a glance, no filler. Only what is printed.`,
};

// any other paper, read only for what it adds to the narrative (never put on the form)
READ.notes = () => `You are reading a piece of paperwork an ambulance crew attached to a run (a medication list, a transfer packet page, discharge instructions, orders, or something else). In two to five plain sentences, say what on it matters for the crew's narrative of the call: diagnoses, the reason for the transport, orders, medications, relevant history, who sent the patient and where to. Only what is printed. Do NOT include any patient name, date of birth, address, phone, SSN, record number or insurance number.

Return ONLY JSON, no markdown: {"says":"..."}  (an empty string if nothing on it matters for the narrative or it cannot be read)`;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function ask(system: string, user: string | unknown[], asJson: boolean): Promise<string> {
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      model: MODEL,
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
      max_completion_tokens: 16000, // a reasoning model spends part of this thinking before it writes
      ...(asJson ? { response_format: { type: "json_object" } } : {}),
    }),
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`OpenAI ${res.status}: ${t.slice(0, 300)}`);
  }
  const out = await res.json();
  return String(out?.choices?.[0]?.message?.content || "");
}

const parse = (text: string): any => {
  try { return JSON.parse(text.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim()); } catch { return null; }
};
const str = (v: unknown, max: number) => String(v == null ? "" : v).slice(0, max);

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    if (!KEY) return json({ error: "The OpenAI key is not set on this project." }, 500);
    if (!MODEL) return json({ error: "The AI model is not set in the function yet." }, 500);
    const body = await req.json().catch(() => null);
    const phase = body && body.phase;
    if (phase === "read") {
      const make = READ[String(body.kind)]; if (!make) return json({ error: "unknown kind of paperwork" }, 400);
      const pages = (Array.isArray(body.pages) ? body.pages : []).filter((p: unknown) => typeof p === "string" && /^data:(image\/(jpeg|png)|application\/pdf);base64,/.test(p as string)).slice(0, 8);
      if (!pages.length) return json({ error: "no pages" }, 400);
      if (pages.reduce((n: number, p: string) => n + p.length, 0) > 28_000_000) return json({ error: "the paperwork is too large to read" }, 413);
      const parts = [{ type: "text", text: `The paperwork, ${pages.length} page${pages.length === 1 ? "" : "s"}:` }].concat(pages.map((p: string, i: number) =>
        /^data:application\/pdf/.test(p) ? { type: "file", file: { filename: `page${i + 1}.pdf`, file_data: p } } : { type: "image_url", image_url: { url: p, detail: "high" } }) as any);
      const got = parse(await ask(make(body.lists || {}), parts, true));
      if (!got || typeof got !== "object") return json({ error: "The paperwork could not be read. Try a clearer picture." }, 502);
      return json({ ok: true, kind: body.kind, data: got });
    }
    if (phase === "pcs") {
      const want = (Array.isArray(body.want) ? body.want : []).map((k: unknown) => String(k)).filter((k: string) => ["conditionReal", "abbrev", "fits"].includes(k));
      if (!want.length) return json({ ok: true, judge: {} });
      const f = body.facts || {};
      const reasons = (Array.isArray(f.reasons) ? f.reasons : []).slice(0, 20).map((x: unknown) => str(x, 160)).filter(Boolean).join("; ");
      const text = `want: ${want.join(", ")}\nMedical condition as written: ${str(f.condition, 600) || "(nothing read)"}\nMedical necessity items checked: ${reasons || "(none read)"}\nOriginating facility as written: ${str(f.origin, 200) || "(blank)"}\nDestination as written: ${str(f.destination, 200) || "(blank)"}`;
      const got = parse(await ask(PCS, text, true));
      const judge: Record<string, unknown> = {};
      for (const k of want) { const j = got && got.judge && got.judge[k]; if (j && typeof j.ok === "boolean") judge[k] = { ok: j.ok, why: j.ok ? "" : str(j.why, 200) }; }
      return json({ ok: true, judge });
    }
    const summary = str(body && body.summary, MAX_SUMMARY + 1);
    if (!summary.trim()) return json({ error: "summary is required" }, 400);
    if (summary.length > MAX_SUMMARY) return json({ error: "summary is too long" }, 413);
    const answers = Array.isArray(body.answers)
      ? body.answers.slice(0, 12).map((a: any) => `Q: ${str(a && a.question, 400)}\nA: ${str(a && a.answer, 1500)}`).filter((x: string) => !/\nA: $/.test(x)).join("\n\n")
      : "";
    const data = `=== THE RUN, AS THE CREW FILLED IT OUT ===\n${summary}${answers ? `\n\n=== THE CREW'S ANSWERS TO FOLLOW-UP QUESTIONS ===\n${answers}` : ""}`;

    if (phase === "analyze") {
      const got = parse(await ask(ANALYZE, data, true));
      const qs = (got && Array.isArray(got.questions) ? got.questions : []).slice(0, 6)
        .map((q: any, i: number) => ({ id: `q${i + 1}`, question: str(q && q.question, 300), quickAnswers: (Array.isArray(q && q.quickAnswers) ? q.quickAnswers : []).slice(0, 8).map((x: unknown) => str(x, 60)).filter(Boolean) }))
        .filter((q: any) => q.question);
      return json({ ok: true, questions: qs });
    }
    if (phase === "review") {
      const got = parse(await ask(REVIEW, data, true));
      const fixes = (got && Array.isArray(got.fixes) ? got.fixes : []).slice(0, 10).map((f: any) => ({ kind: f && f.kind === "conflict" ? "conflict" : "missing", area: str(f && f.area, 30), issue: str(f && f.issue, 300), question: str(f && f.question, 300),
        quickAnswers: (Array.isArray(f && f.quickAnswers) ? f.quickAnswers : []).slice(0, 8).map((x: unknown) => str(x, 110)).filter(Boolean), field: str(f && f.field, 120), tab: str(f && f.tab, 60) })).filter((f: any) => f.question);
      const passed = (got && Array.isArray(got.passed) ? got.passed : []).slice(0, 12).map((p: any) => ({ area: str(p && p.area, 30) })).filter((p: any) => p.area);
      return json({ ok: true, fixes, passed });
    }
    if (phase === "generate") {
      const narrative = (await ask(GENERATE, data, false)).replace(/\*\*/g, "").trim();
      if (!/^D:/.test(narrative)) return json({ error: "The writer did not return a narrative. Try again." }, 502);
      return json({ ok: true, narrative });
    }
    if (phase === "check") {
      const narrative = str(body.narrative, 20000);
      const got = parse(await ask(CHECK, `${data}\n\n=== THE NARRATIVE ===\n${narrative || "(not written yet)"}`, true));
      const keys = ["complaint", "history", "assessment", "treatment", "transport", "necessity", "signatures", "transfer"];
      const conflicts = (got && Array.isArray(got.conflicts) ? got.conflicts : []).slice(0, 8).map((x: unknown) => str(x, 320)).filter(Boolean);
      const list = got && Array.isArray(got.checks) ? got.checks : [];
      const checks = keys.map((k) => {
        const c = list.find((x: any) => x && x.key === k);
        const status = c && ["pass", "fix", "na"].includes(c.status) ? c.status : "fix";
        return { key: k, status, reason: c ? str(c.reason, 300) : "The reviewer did not answer this one: check it by hand." };
      });
      // the two scores, kept from contradicting the list beside them: a report with things to fix is not shown as nearly perfect,
      // and a transport whose necessity is to fix is not shown as ready for an audit
      const sc = got && got.scores && typeof got.scores === "object" ? got.scores : null;
      const num = (v: unknown) => (typeof v === "number" && isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null);
      const part = (o: any) => ({ score: num(o && o.score), says: str(o && o.says, 300), raise: (Array.isArray(o && o.raise) ? o.raise : []).slice(0, 3).map((x: unknown) => str(x, 160)).filter(Boolean) });
      let scores = null;
      if (sc && (num(sc.quality && sc.quality.score) !== null || num(sc.audit && sc.audit.score) !== null)) {
        const q = part(sc.quality), a = { ...part(sc.audit), limit: ["documentation", "call", "none"].includes(sc.audit && sc.audit.limit) ? sc.audit.limit : "" };
        const fixes = checks.filter((c) => c.status === "fix" && c.key !== "necessity").length;
        if (q.score !== null && fixes >= 1) q.score = Math.min(q.score, 89); // (a count of items does not push it under 80: that line decides whether a report goes back)
        if (a.score !== null && checks.some((c) => c.key === "necessity" && c.status === "fix")) a.score = Math.min(a.score, 64);
        scores = { quality: q, audit: a, overall: str(sc.overall, 300) };
      }
      return json({ ok: true, checks, conflicts, scores });
    }
    return json({ error: "unknown phase" }, 400);
  } catch (e) {
    return json({ error: (e as Error).message || "failed" }, 500);
  }
});
