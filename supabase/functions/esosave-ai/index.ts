// ESO Save's AI, on the agency's own Supabase project (beside the website's generate-narrative).
// It holds the OpenAI key (the secret OPENAI_API_KEY); the extension never has it. Three things, by `phase`:
//   analyze  -> up to six questions, each with answers to tap, that would make the narrative complete
//   generate -> the narrative, D-CHART-MS, under the literal headings D: A: C: H: A: Rx: T: M: S:
//   check    -> a check of the whole run: one line for each thing a biller or Medicare looks for
//   read     -> a piece of paperwork (a facesheet, a Physician Certification, a monitor strip), as pictures or
//               a PDF, read into the fields the extension puts on the form
// For the first three, what comes in is the extension's own summary of the run, written without the
// patient's name, date of birth, address, phone or SSN. The paperwork is what it is: the whole page.
// Nothing of either is logged here.
//
// Deployed by the Management API (see CLAUDE.md, "The AI"). The model is fixed below (the owner's choice).
// NOT DEPLOYED YET (2026-12-07): it waits for a working Supabase access token and the model's exact name.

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

Ask only for what a section above needs and the summary does not already say. Typical gaps: what the scene and the patient looked like on arrival; the chief complaint in the patient's own words; how the present illness came on; why the patient could not go by any other means; how the patient was moved to and from the stretcher; to whom (full name and title) and where (room) care was handed over; who signed, and if not the patient why not, with the signer's full name and relationship; on a discharge whether it is a return to the facility or a new admit; on a transfer what service at the receiving hospital is not available at the sending one; whether the destination was the closest appropriate facility.

Rules:
- NEVER ask about anything the summary already answers.
- At most 6 questions; fewer, or none, when the chart is already complete. The most valuable for payment first.
- Each question is short and plain, answerable by a medic on a tablet in seconds.
- Each has 3 to 8 "quickAnswers": short phrases (a few words) that are the likely answers; the crew can tap several and can type their own. Do not offer an answer that would be a guess about this patient's clinical findings stated as fact; offer the common possibilities.
- Do not ask for the patient's name, date of birth, address or other identifiers.

Return ONLY JSON, no markdown:
{"questions":[{"id":"q1","question":"...","quickAnswers":["...","..."]}]}`;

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
- Name the crew member who did an intervention and the time when the summary gives them. Name the person care was transferred to, with their title, when given.
- M must be a specific statement of why THIS patient needed an ambulance, in terms Medicare accepts (above), resting only on findings that are documented in the summary. Use the crew's own necessity picks. Never a generic sentence.
- S states who signed and, when the patient did not, why, with the signer's full name and relationship, when given. On a transfer, the service at the receiving hospital and that it is not available at the sending one, specifically, when given; on a discharge, return to facility or new admit, when given.

TRUTH:
- NEVER invent, assume or embellish. Every statement must come from the summary or the crew's answers. No treatment, finding, position, quote or reason that is not there.
- If the summary has nothing at all for a section, write its heading followed by "Not documented." so the crew sees the gap. Do not pad.
- The crew's notes may be rough, spoken or misspelled: use their meaning, in clean sentences.`;

const CHECK = `You are a QA reviewer for an Illinois ambulance service, checking a Patient Care Report before it is locked and billed. You are given the crew's summary of the run, the crew's answers to follow-up questions when there are any, and, when written, the narrative. Judge each item below against what is actually documented. The crew's answers to follow-up questions ARE documentation: a statement in the narrative that rests on one of them is supported. Signatures are captured in the charting system itself, so the absence of a signature page among the attached paperwork is not a problem.

${DCHARTMS}

Return one entry for each of these keys, in this order:
- "complaint": the chief complaint is a complaint (what the patient or others say is wrong), not a mechanism such as a fall or an MVC, and it is documented.
- "history": the history of the present illness and the pertinent past history are documented.
- "assessment": a primary and secondary assessment are documented; if a basic attended with a paramedic on the crew, the ALS assessment that made that appropriate is documented.
- "treatment": each treatment or medication says who gave it, when, and how the patient responded ("na" when there was no treatment).
- "transport": how the patient was moved to and from the stretcher, the destination, and to whom and where care was handed over ("na" when no one was transported).
- "necessity": a specific statement of why an ambulance was medically necessary, supported by documented findings, in terms Medicare accepts ("na" when no one was transported).
- "signatures": who signed is documented, and when the patient did not sign: why, the signer's full name and relationship.
- "transfer": for a transfer, the specific service at the receiving hospital and that it is not available at the sending one ("higher level of care" fails); for a discharge, return to facility or new admit ("na" for any other call).
- "consistency": the narrative agrees with the rest of the run (times, treatments, findings); nothing in it contradicts the entries or is absent from them ("na" when there is no narrative yet).

For each: "status" is "pass", "fix" or "na". "reason" is ONE short sentence a medic can act on: for "fix", exactly what is missing or wrong; for "pass", what satisfies it. Never put a patient name, date of birth, address or phone in a reason.

Return ONLY JSON, no markdown:
{"checks":[{"key":"complaint","status":"pass","reason":"..."}]}`;

const READ: Record<string, (lists: any) => string> = {
  facesheet: () => `You are reading a hospital or nursing-home FACESHEET (a patient registration sheet) for an ambulance crew. Read ONLY what is printed on it.

Return ONLY JSON, no markdown, in exactly this shape. Use "" for anything that is not on the sheet or cannot be read with certainty. NEVER guess, complete or correct a value.
{"patient":{"last":"","first":"","middle":"","dob":"MM/DD/YYYY","sex":"Male or Female","gender":"only if the sheet has a gender apart from the sex","race":"","ethnicity":"","ssn":"digits as printed, masked characters kept","address":"the street line only","city":"CITY, ST ZIP","phoneHome":"","phoneMobile":"","phoneWork":""},"guarantor":{"name":""},"primary":{"company":""},"secondary":{"company":""},"unreadable":["each thing that is on the sheet but could not be read with certainty, in a few words"]}

The patient is the person the sheet is about, not the guarantor, the insured, the emergency contact or the physician. The address is the patient's home address, not the facility's.`,
  pcs: (lists) => `You are reading a PHYSICIAN CERTIFICATION STATEMENT (PCS) for a non-emergency ambulance transport in Illinois (for example form HFS 2270), for an ambulance crew. Read ONLY what is on the form.

The reasons an ambulance can be medically necessary, each with its key:
${(Array.isArray(lists && lists.reasons) ? lists.reasons : []).map((r: any) => `- ${String(r[0])}: ${String(r[1])}`).join("\n")}

Return ONLY JSON, no markdown:
{"isPcs":true,"patientName":"as written on the form","reasons":["the key of each reason above that the form ticks or states"],"otherReasons":"any reason written on the form that matches none of the keys, in the form's own words, else empty","says":"one or two plain sentences: why the certifier says this patient needs an ambulance, in the form's own terms","signed":true,"signerName":"printed name of the certifier","signerCredential":"MD, DO, PA, NP, CNS, RN, discharge planner...","dateSigned":"MM/DD/YYYY","problems":["each thing that is wrong with or missing from the form, one plain sentence each"]}

What counts as a problem (list every one that applies, and nothing that does not):
- it is not a PCS at all, or a page is missing or unreadable
- no patient name
- no reason is ticked or written; or the only reason is vague
- "bed confined" is ticked without all three of: unable to get up from bed without assistance, unable to ambulate, unable to sit in a chair or wheelchair
- the certifier's signature is missing
- the certifier's printed name is missing or cannot be read
- the certifier's credentials are missing, or are not a physician, PA, NP, CNS, RN or discharge planner
- the date signed is missing
- something is crossed out or written over
Never invent a problem and never guess at a tick: a box counts as ticked only when it plainly is.`,
  strip: (lists) => `You are reading a CARDIAC MONITOR PRINTOUT (a strip, a 12-lead, a code summary or a vitals trend report) for an ambulance crew. Read ONLY the numbers and words the monitor PRINTED. Do not interpret the waveform yourself.

Return ONLY JSON, no markdown:
{"vitals":[{"time":"HH:MM, 24 hour, as printed","hr":"","sys":"","dia":"","spo2":"","rr":"","etco2":""}],"ekg":[{"time":"HH:MM","type":"exactly one of: ${(Array.isArray(lists && lists.ecgTypes) ? lists.ecgTypes : []).join(" | ")} (or empty)","rhythm":["only when the monitor printed an interpretation: the matching name(s), exactly, from: ${(Array.isArray(lists && lists.rhythms) ? lists.rhythms : []).join(" | ")}"],"notes":"the monitor's own printed interpretation and measurements (rate, PR, QRS, QT/QTc, axis, statements), as printed"}],"unreadable":["each thing that is on the printout but could not be read with certainty, or has no printed time"]}

One "vitals" entry for each printed time that has at least one value; numbers only, no units; "" for what is not printed at that time. One "ekg" entry for each strip or 12-lead with a printed time. A value without a printed time is not entered: list it under "unreadable". NEVER guess a digit.`,
};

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
    if (phase === "generate") {
      const narrative = (await ask(GENERATE, data, false)).replace(/\*\*/g, "").trim();
      if (!/^D:/.test(narrative)) return json({ error: "The writer did not return a narrative. Try again." }, 502);
      return json({ ok: true, narrative });
    }
    if (phase === "check") {
      const narrative = str(body.narrative, 20000);
      const got = parse(await ask(CHECK, `${data}\n\n=== THE NARRATIVE ===\n${narrative || "(not written yet)"}`, true));
      const keys = ["complaint", "history", "assessment", "treatment", "transport", "necessity", "signatures", "transfer", "consistency"];
      const list = got && Array.isArray(got.checks) ? got.checks : [];
      const checks = keys.map((k) => {
        const c = list.find((x: any) => x && x.key === k);
        const status = c && ["pass", "fix", "na"].includes(c.status) ? c.status : "fix";
        return { key: k, status, reason: c ? str(c.reason, 300) : "The reviewer did not answer this one: check it by hand." };
      });
      return json({ ok: true, checks });
    }
    return json({ error: "unknown phase" }, 400);
  } catch (e) {
    return json({ error: (e as Error).message || "failed" }, 500);
  }
});
