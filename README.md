# ESO Save

A browser extension for the ESO EHR web app (www.esosuite.net) that makes sure a run is never lost
to bad signal or a hung page.

- **Every change is kept on the device** the moment ESO's app tries to save it, and stays there until
  ESO's server confirms it.
- **No signal? Keep charting.** Saves that cannot reach ESO are held, the app is told "saved", and a
  card in the corner of the page turns amber and says so. Every tab's data is fetched quietly the
  moment a run opens, and each tab is clicked through once while the medic is idle so its code is
  loaded too, so switching to a tab you never opened still works. Even starting a new run
  works; ESO assigns the incident number when signal returns.
- **Signal back? Everything pushes itself**, in the original order, and the card turns green only when
  ESO has really accepted every change. Signatures are just data in those saves, so they go too.
- **Reloaded page, hung run, ruined run?** Open Current Runs on the card and push a whole recorded run
  back into the run that is open with one tap (open a new run first to restore into a fresh one).
  What the run already held on ESO goes with the push too, whoever typed it and on whatever tablet: a
  run that was only opened on this device stays under Current Runs for a day and can be pushed into
  the open run, page by page.
- **Always loud.** Logged out, a change ESO rejected, a run that has been held for a while: the card
  turns red or amber and stays that way until it is resolved. There is a per-run log of everything
  that was sent and when.
- **Signature images as a backup.** Every signature pad is snapshotted as a PNG when the pen lifts,
  in case one never makes it into ESO.
- **Call times in the top bar.** Dispatched, en route, on scene, at patient, depart scene, at
  destination and transfer of patient sit in the empty part of ESO's dark top bar as HH:MM, updated
  the moment a time is entered, so nobody has to leave the page to work out when something happened.
  Can be turned off in Settings.
- **Fax or email at lock.** The moment a run is locked, the extension asks ESO whether the run's
  destination has a fax number or an email address and whether a fax has already gone (ESO's own
  fax history). If there is somewhere to send it and it has not been sent, a prompt offers Send fax
  or Send email right there in the run, and sends through ESO's own call. With no signal the send is
  held with the run and goes when signal returns. Unlock and relock asks again until it has gone.
- **Validation outlines.** Every field on the open tab that ESO's own validation summary names is
  outlined, red for an error and amber for a warning, with the reason on it (hover or hold). ESO
  is asked again after each tab load and each save, so a field clears the moment it is filled and
  comes back if it is emptied; opening ESO's summary refreshes it too. An issue on one row of a
  list (one treatment's provider) is left to ESO's summary, which names the row. Each person's
  own setting, on to start, off if the outlines get in the way.
- **Not sent list.** Agency-wide, on any device: locked runs from the last 15 days that have a fax or
  email destination and no fax in ESO's history, with Fax and Email buttons. The card's words carry
  the count; the list itself is in the opened card, folded until tapped, not a button on the card's front.
  Emails leave no history in ESO, so a run emailed from a device without the extension still shows.
  Both are settings, on by default.
- **Quick buttons.** One-tap chips for the common history items and home medications (each list
  ends with None Reported) and NKDA for allergies sit beside Add History, Add Medications and Add
  Allergies on the Patient tab; each tap opens ESO's own list, ticks the row and presses OK, the way
  a finger would (taps that land while a list is being worked ride the next open). A second tap on
  a chip that is in opens the same list, unticks it and presses OK, so it comes back out. They hide while
  any ESO picker is open, and every button scrolls under
  ESO's top bar and tab strip with the page. A Race row (every race, shortened) sits under the Race label. Every button also
  hides while ESO draws anything over its field (a dialog, attachments, the camera, a print
  sheet, the patient popover). On the Incident tab, one "All: None/No Delay" button above the delay fields
  presses ESO's own None button on every delay still empty, leaving any already answered alone. On
  the Narrative tab, chips after each transport field (moved to stretcher, to and from the
  ambulance, position during transport) pick in ESO's list the same way. Facility chips under the
  Scene and Destination locations start as the agency's standard set (short labels, ids from ESO's
  saved facilities) and can be added to or trimmed per device in Settings, which searches the
  facilities ESO's configuration bundle carries; a tap selects Predefined, sets the type to match
  and picks the name. Each chip keeps the kind of place ESO says it is, on the Scene side (location
  type) and on the Destination side (destination type), so a nursing home sets Nursing Home and a
  rehab sets Rehabilitation Center, never Hospital by default; ESO's type tables are kept on the
  **Records list search bar.** At the top of ESO's records list, ESO Save has its own bar: search by
  incident number, provider, patient last name or date of birth, a date range (blank searches
  every record), and Draft / Locked / Deleted. It is the list's own filter (the runs show in
  ESO's list), it is kept for each person through a refresh and across devices, and **Refresh
  Filters** clears it. Off under Management if it ever gets in the way.
  device from the last bundle seen, and Settings shows the type beside each chip. On the Assessments tab, "Normal" on each assessment opens ESO's own Quick Ax,
  presses No Abnormalities on every category still unset and presses OK; "A&Ox4" opens Mental Status
  and presses Alert and Oriented x4. On the Incident tab, Transported ALS YOUR TRUCK / Transported BLS YOUR TRUCK, Intercept (rode OTHER TRUCK), Refusal, Canceled
  (Prior) and Canceled (Scene) set the whole disposition set through ESO's pickers (Closest
  Facility, Diversion, Family Choice, Patient's Choice and Protocol chips sit under Transport Due
  To), then outline
  Transport Mode or Reason for Refusal in red until answered; choosing Emergent or Non-Emergent for
  the response or transport mode fills the lights/sirens, intersection, scheduled, speed and method
  fields still empty and sets EMD Performed to No. Rows for Run Type, Mutual Aid, EMD Complaint
  and Requested By sit under their labels; Nursing Home and Other sit under the Location Type
  (Scene) and Destination Type (Destination) fields on both the Predefined and the Address side,
  and a chip ESO's own quick-picks already show for that field is left out, so the row only ever
  adds what ESO lacks; Mechanism of Injury chips on the Narrative tab. Every
  row sits under the label of the field it fills, and carries only what ESO's own quick-picks do
  not already offer (where ESO shows its own buttons and Other, the row has no Other… of its own).
  Mutual Aid stays hidden until the run type is mutual aid, as in ESO. Also on the Narrative tab: the ten
  most common impressions above Primary and Secondary Impression, ALS Paramedic / BLS above Local
  Protocol Provided Care Level, Psych / Neuro / GI / Immune / Reproductive / Pulmonary / Renal above
  Chief Complaint System (ESO shows the other three itself), Minutes / Hours / Days above the complaint duration's unit, and every anatomic location (abbreviated) above Anatomic
  Location. Every row ends with "Other…", which simply opens ESO's own list (a row that already
  holds every choice has no need of one). Every pick takes its row straight from the open list;
  only a list too long to show it all gets the name typed into its search box first, and the
  overlay only appears when a pick takes longer than a blink.   Inside ESO's Patient Refusal Form (Signatures tab) chips sit by its own lists: 18+ / Guardian
  under Legal, Clear / Drug-Alcohol / Threat under Decision-Making, Cleared under Medical, Check
  All under the patient notifications and all four Patient Refusals; they show while the form is
  open and hide while one of its pickers is up. Red, yellow and green buttons next to Initial and Final Patient Acuity pick the
  colour in ESO's list. Nothing is written behind the app's back: the buttons do what a finger would
  in ESO's pickers, so the screen and the save are ESO's. Each group is a setting, on by default.
- **Settings follow the ESO login.** The extension reads who is signed in to ESO from the app's own
  responses and shows the name on the card. The crew's settings (the quick-button switches and the
  facility chips) live in one agency table, one row per login, written when the login is first
  seen and whenever they change something; a tablet they have never used gets their row, a login
  the table has never seen starts from the agency defaults. The settings above the quick buttons
  (retention, tab warm-up, call times, fax prompt, Not sent list) are set in the code and shown
  locked. A run recorded on a tablet is its crew's: the Runs panel lists a run for any login on its
  personnel list (the login's agency person id against the crew's), so a partner added to the run
  sees it too and nobody else does; held changes still push whoever is signed in. Only those
  settings go to the table (`supabase/esosave_users.sql`), and the Quick PCR's counts of which
  choices are picked most; never a run nor which runs were worked; with no signal the tablet's copy stands and the row is written when signal returns.
- **Crew roles.** On the Incident tab every role (Lead Scene, Lead Trans, Drv Resp, Drv Trans,
  Other Scene, Other Trans, Other) sits above each crew member. A tap does what a finger would:
  opens the member, opens Roles, ticks the role, OK, OK. A second tap takes the role back out.
- **Before a lock.** ESO's Lock Record press is caught and a question shown first: "Have you
  attached the proper paperwork for this run, or acknowledge it's not required?" Yes lets the
  same press through to ESO; No leaves the run open. A locked setting.
- **CAD import gate.** The Import press in ESO's CAD Import dialog is caught first. The chosen
  incident number is looked up in the agency's call log, its crew usernames mapped to names
  through the agency's users, and only a run that lists the signed-in ESO login goes through;
  otherwise: "You are not associated with this run, please choose another or inform dispatch."
  A run the call log does not have yet asks before importing. A locked setting.
- **Unit level from the crew.** Unit Capability and Unit's Level of Care follow the crew on the run
  and their certifications in ESO (the agency's people in ESO's own configuration bundle): a
  paramedic on the crew makes the unit ALS, whatever they run it as; otherwise BLS. A unit named
  NT… is non-transport. Set once the unit is known (the CAD import brings it), once per crew and
  unit, again when either changes. Under the CAD gate's setting.
- **Settings and Management are kept in folders** (0.15.70). Settings: Don't use ESO Save stays on
  top, then ESO Save on this tablet, Locking, faxing and sending, CAD import and new runs, Quick
  buttons (sub folders by ESO tab: Incident, Patient, Narrative, Flowchart and Assessments,
  Refusal form), Vitals copy, Facility chips (Sending, Destination) and Signature. Management:
  Managers (a sub folder for each manager), New features, Settings locks (the same folders as
  Settings), Template locks (by tab, as before), Templates waiting for approval, and Every
  template in the agency (by who made them once there are more than six). A folder shows how
  many settings it holds and how many are locked. All start shut; a tap opens one, and what is
  open stays open on that device, through redraws and the next time the panel is opened.
- **The AI** (0.15.77; the flow below since 0.15.81). Two features the owner turns on under
  Management, each by itself (the owner always has both): **AI check and narrative**, and
  **AI paperwork**. The OpenAI key is never in the extension: the agency's own Supabase project
  has a small function, `esosave-ai` (its source is in `supabase/functions/esosave-ai`), that
  holds it.
  - **Two scores (0.15.91).** With the narrative, the final check gives a Documentation
    quality score (how well the report is written for the call it was) and an Audit
    readiness score (how it would hold up to a Medicare audit, which depends on the call
    itself), each with a sentence on what it means and what would raise it. 80 and over is
    green, 65 to 79 yellow, 50 to 64 light red, under 50 dark red. They are the service's own
    internal measure for its billers, not a prediction of payment. With them, one line answers
    "Worth sending back to the crew for corrections?" with YES or NO and why (0.15.96). It is
    a rule on the two scores, not the AI's opinion: YES when documentation is under 80%, or
    when better documentation could change an audit score under 80%; NO otherwise, whether the
    audit score is good or bad. Under a NO it says that incorrect data still has to go back to
    the crew to be corrected; what the AI doubts is in the checklist for a biller to look at.
  - **The Quick PCR is one page (0.17.0).** Every part of the call is on one scrolling form,
    each under its own heading with its times. The buttons at the top go to a part and follow
    the page as it is scrolled; **Red** jumps to the next thing still red. **Vitals /
    Assessments / Treatments** is one button with a feed of everything entered, in time
    order, each with Copy. **Narrative Data** holds the notes for the AI narrative, by part of
    the call, with bubbles in categories and **Add Your Own** for a person's own bubbles
    (kept for them on every tablet). It only needs filling in when the AI narrative is used.
  - **Monitor printouts: only lines with a blood pressure (0.16.7).** A printed line becomes
    a set of vitals only when it has a blood pressure; a heart rate or SpO₂ on its own is
    left out, and the report says which times. A 12-lead always goes in (0.16.8), blood
    pressure or not. The times go in on the day of the call.
  - **A tab is no longer lost over one thing (0.16.7).** When ESO answers a save with its
    unexplained error 500, ESO Save finds the one thing ESO would not take, leaves it out,
    writes the rest, and names it.
  - **PCS checks: a short list to start with, and older forms (0.16.6).** A PCS is now held
    to the basics only: a first and last name close to the patient's, a date of birth (a
    sticker counts), a reason box, closest facility answered (and why, when No), where from
    and where to (name, city, state, zip), a medical necessity box, single or ongoing with
    its date, a signature with printed name, date signed, the physician's printed name, and
    a title. Older revisions of the form are read too, and are not asked for what they do
    not print. Every stricter check is still in Management, unticked.
  - **Make a Template leaves the narrative out (0.16.4).** A template made from a run never
    takes that run's narrative, so one patient's narrative cannot be put on another's report.
    A narrative written into a template by hand is still allowed.
  - **The AI reads the PCS (0.16.2).** The form's blanks and boxes are read by the AI itself
    (before, by the website's form reader, which mixed up boxes on photos). What it was not
    sure of is named to the crew. Reading one takes about 17 seconds.
  - **A webcam for "Take a photo" (0.16.1).** On a desktop or laptop browser, "Take a photo"
    opens the computer's camera in the Attachments page (the browser asks once to allow it).
    The picture is then handled like one from a tablet. Without a camera, a file is chosen.
  - **Physician Certification checks (0.16.0).** A PCS (HFS 2270) is checked as soon as it is
    attached, against the agency's own list of checks. The crew is told either "Good enough"
    or exactly what has to be changed, each line starting "Per HFS 2270 rules, ...". It is
    checked again only when a corrected one is attached in its place. **Management → PCS
    checks (HFS 2270)** has a tick box for every check (the right form, patient information,
    transport information, medical necessity, certification and signature, against the run);
    untick one and it is no longer looked at, on every tablet. Three of them are the AI's
    judgment of the wording and are off until ticked. The billers get the result with the
    report's check: what was to change, or that nothing was.
  - **Times that do not fit (0.15.99).** "How long it has been going on", the onset time and
    the last known well time are checked against each other by arithmetic, not by the AI.
    Where they do not fit (30 hours beside an onset 20 minutes before the call), the crew
    gets a card asking which is right, and the Quick PCR's own box turns red. The narrative
    never states both sides of a conflict and never remarks on the chart.
  - **Possible conflicts (0.15.97).** What the AI thinks does not agree in the record is
    listed in a box of its own under the final check. It is not counted in the scores or in
    what is to fix, because the AI can be wrong about these: a biller looks at each one, and
    the ones that are not real conflicts are reported so the AI can be corrected.
  - **Where the patient was left, and how (0.15.89).** On a call with a destination, the notes
    page has a box for it: where in the receiving place (ED, inpatient room, ICU…), what the
    patient was left on (bed, ED stretcher, chair…) and how the patient was moved over (draw
    sheet, slide board, with help…), with room for the room or bed number. The AI is told it
    and asks only when it does not fit the rest of the run.
  - **Onset and last known well (0.15.98).** One box under "How long has it been going on?":
    both times start as the one worked out from how long, the last known well the same as
    the onset. Either can be punched in on the number pad (24-hour, day of call or the day
    before); "Same as onset" puts the last known well back with the onset.
  - **Un-picking after a send (0.15.88).** On the Quick PCR, a history, allergy, medication,
    sign or protocol that already went to ESO can be tapped off like any other bubble: it
    comes off the form at once and off the run in ESO with the next Send to ESO (the review
    lists what comes off). The same for one choice of an all-that-apply answer.
  - **Acknowledge (0.15.86).** Every card has an Acknowledge button for a question that
    does not fit the call. With words written, they go in the narrative; with none, the
    narrative says nothing of it. A card where two things in the run do not agree needs a few
    words. The billers see every acknowledged card with what the crew wrote.
  - **What the AI is given (0.15.86).** The run as ESO has it: where the patient was picked
    up and taken (the kind of place and a facility's name, never an address), every date and
    time on the run, each entry's own time, the written reason for a transfer. The owner has
    a button at the foot of the check to see exactly what the AI was given.
  - **The AI does not ask for what ESO already requires (0.15.85).** It is only ever asked
    once ESO's validation has nothing left but the narrative, and it is told so: it never asks
    for a signature or a field ESO requires. The one signature question it may ask: ESO's
    patient signature is "patient or parent" and does not say which, so when the run shows the
    patient could not have signed (a minor, unresponsive, altered) it asks who signed in the
    patient's place, and the narrative says so. It asks about what ESO cannot
    judge: whether the run agrees with itself and whether the story would pass an audit.
  - **One way in, in ESO itself (0.15.84; the owner's design of 2026-12-08).** Nothing of the
    AI is on the Quick PCR any more: no AI narrative boxes, no "not using the AI" tick, no
    narrative box. ESO's own narrative box (Narrative tab, Add Narrative) has **Generate AI
    Narrative** beside its OK, the same for a run charted with the Quick PCR or without it.
    It appears only once ESO's own validation has nothing left but the narrative (before
    that, a grey line in its place says so, and nothing is spent): it is an audit of a
    finished report, not a list of what is left. A medic who does not want it simply writes
    the narrative in ESO.
  - **Page one: the crew's notes of the call.** A box for each part this call had (on the
    way to the scene; on scene; during transport and at drop-off only where the run's own
    times show a transport) and **Anything else the narrative should say?**. Each has the
    sentences to tap (their key words marked), a box to type in, **Speak**, and **Nothing of
    Note** at its top. Every box is red until it has something or Nothing of Note is pressed.
    The submit is **Check PCR**, there only when every box is green; **Cancel** keeps what was
    put in (with the run, on that device).
  - **Page two: the check.** The AI reads the run as ESO has it (every tab, the entries, the
    signatures) with those notes, and thinks about that run: what would make it stronger and
    more likely to pass an audit, not the same questions every time. What comes back is three
    lines known without the AI (the call log, ESO's validation, the paperwork) and **a card
    for each thing that is missing or does not agree**, with answers to tap, a box, and Speak.
    A conflict in one of ESO's own choice fields offers that field's choices and the pick is
    written to the PCR. **Every card has to be answered**; then **Generate narrative** is at
    the bottom. The notes can still be changed after the check (My notes of the call): the
    narrative uses them, and they are not checked again.
  - **Medical necessity is the AI's to work out**, not the crew's (the owner: crews write
    "none"). It is never asked "why an ambulance"; it reads the findings, vitals, treatments,
    monitoring, an attached PCS and a transfer's stated justification, and states the reasons
    Medicare accepts that the documentation supports. It asks only for a fact that would
    settle it. It still may not invent anything. The Quick PCR still asks **Ambulance
    necessity** (a 911 call has to be justified too): those picks go to the AI as one input,
    when the narrative is generated on the device the Quick PCR was filled on.
  - **Generate narrative** writes it into ESO's box (ESO's OK saves it), then checks the run
    once more with the narrative: **that list is what the billers get**. Three calls to the AI
    for a run. Check again is offered only after the run has changed in ESO, at most twice
    more; ESO wanting something again is looked at with Look at ESO again, at no cost.
  - **AI paperwork is its own switch** (it costs money for every paper). On: each facesheet,
    PCS and monitor printout is read the moment it is attached and put on the form, and the
    Tip beside Attach says so. Off: nothing is read when attached and nothing is put on the
    form; the papers still on the device are read only when Check PCR before Narrative is
    pressed, and only for what they say, to help the narrative (a paper sent to ESO meanwhile
    is kept on the device for this until the narrative is generated).
  - **A monitor's numbers are automated**: vitals put in from a monitor printout are ticked
    Cuff - Automated (the pressure) and Electronic Monitor - Cardiac (the pulse), and an ECG
    the monitor itself read is ticked Computer Interpretation.
  - **Where it starts:** the **Narrative** card at the bottom of Review & Send has the button
    **Write the narrative with AI**. Nothing has to be done first: no narrative, no minimum of
    answers (the more of the form is filled, the better it writes). It is there when the AI is
    on for the person and "I am not using the AI generator" is not ticked. **Until 0.15.80 that
    card never showed on real ESO** (ESO's narrative field is `chiefNarrative`, ref
    `CHIEFNARRATIVE`; the form looked for a name only the test stand-in had), so neither the
    box nor the button could be seen, and ESO's "Narrative: Required" was left standing.
  - **It writes the narrative**, D-CHART-MS, under the literal headings `D:` `A:` `C:` `H:`
    `A:` `Rx:` `T:` `M:` `S:` as the agency teaches them, as prose that reads as an account of
    the call: it does not recite the chart ("vitals obtained as listed", and only what matters
    clinically), never invents (a section with nothing says "Not documented."), and never
    writes the patient's name. It lands in ESO's narrative box on the form for the medic to
    read and correct, and goes with Send to ESO. A narrative already in the box is only
    replaced after asking.
  - **It checks the run** (Check the run, under the narrative): the run number is in the call
    log, what ESO's own validation still wants, the paperwork (a PCS on a transfer), the
    narrative, and the AI's own reading of the chief complaint, history, assessment,
    treatments, transport and hand-over, medical necessity, signatures, transfer or discharge
    details and whether the narrative agrees with the run (it is given the crew's answers to
    the AI's questions too, 0.15.78: they are documentation). Each line is ✓, ! with what to fix,
    or – where it does not apply. The list is kept for the billers, one row a run by run
    number, in the website's table `esosave_run_checks` (no name in it), and marked sent when
    the run goes to ESO.
  - **It reads the paperwork as soon as it is attached, and puts it in** (nothing is asked). A
    **facesheet** fills the patient (name, date of birth, sex, race, ethnicity, address; the
    middle name, SSN and phones ride with the next send). A **Physician Certification** picks
    the reasons for the ambulance it ticks, which become ESO's Justification for Transfer, and
    says **what is wrong with it** (not signed, no printed name or credentials, no date, bed
    confined without all three conditions, made out to someone else). Since 0.16.2 a PCS is
    read by the AI and checked against the agency's own list (see above); it reads the form's
    one page. Its reasons **wait for the call to be a
    transfer**: with the kind of call not picked, or picked as something else, the report says
    so ("marked as 911 call, which is not a transfer...") and says exactly what will go in, and
    it goes in by itself as soon as the call is marked a transfer that was transported. A **monitor printout**
    adds its vitals as entries at their printed times, with what the monitor itself printed of
    the ECG; a value with no printed time is not entered, and the waveform is never
    interpreted. A paper in the list is **tapped to see it large** (every page as wide as the
    screen; a tap on a page for its full size). One that has gone to ESO says it must be
    deleted in ESO's own Attachments now. Each paper gets a report on the Attachments page: **Put on the form**,
    **Wrong with this paperwork**, **Could not be put in**.
  What goes to the AI for the questions, the narrative and the check is the run in words
  without the patient's name, date of birth, address, zip, phone or SSN (the age is worked out
  on the device). The paperwork goes as it is, the whole page. Both go to the agency's function
  and from there to OpenAI, under the agency's agreement with OpenAI; the function logs nothing.
- **Send to Ruralmed** (0.15.75), in ESO's own **Controlled Substances** form on the Signatures
  tab (not in the Quick PCR). A blue **Send to Ruralmed** button sits right beside ESO's OK, and
  the first thing in the form is the note: "While using ESO Save, you do not need to also do a
  separate waste form for Ruralmed. After you have added the waste data, click Send to Ruralmed
  and the form will be created for you." The button opens a check-and-send window that makes the
  Ruralmed website's **Drug Administration/Waste form**: one form for the run, with every
  medication on ESO's form (it has three places) in it, as the website's own form is now
  (0.15.79; before, one form for each medication and no tag numbers):
  - From ESO's form: the medication, the amount wasted, the witness (the crew member picked, or
    the name typed), the witness's title, and the witness's signature as it was signed there.
  - From the run: the run number, the crew, the patient's age and weight, the primary impression
    as the indication, and, from the Flowchart, the dose with its measure, the route and the
    time of that drug (matched by the drug's name; given more than once, the last is shown and
    every dose goes in the notes). The day is the day the drug was given.
  - Asked, because ESO's form has no place for them and the website requires them: the **drug
    box number**, the **old tag number** (the tag taken off the box; or **No tag present**),
    the **new tag number** (the tag put on to reseal it), and for each medication **Replaced /
    Not replaced**. The box and the two tags are three different numbers. Anything the Flowchart did not give (dose,
    route, time) is asked too. Nothing is sent until every field the website requires is there.
  - The paramedic is the website user whose name matches the ESO login, with their saved
    signature (Settings, Signature) where they have one.
  The website's form has one witness: the first named on ESO's form, with their signature; a
  different witness for another medication is named in the notes.
  The form lands on the website's Forms page flagged red like any new drug form, and the
  website's managers get its usual two messages (the urgent one and the "new form" one). The
  button then reads **✓ Sent to Ruralmed**; pressing it again asks first, since a second send
  makes a second form. If the website does not answer, the window stays with the reason and
  nothing is lost. The button has its own switch (Settings, Quick buttons, Signatures tab:
  on, a person's own unless the owner locks it).
- **Billing** (0.15.74, a tab of the card beside Management). Only the agency's owner has it, and
  whoever the owner gives **Billing tab** to under Management, Managers. Its first tool, **Check
  ESO's list against the website**, takes ESO's own records list exactly as it is filtered (the
  days, a provider, a unit, anything: the tab shows the days and how many more filters) and asks
  ESO the same question again, every page of it. **Use my own days** checks every run of two
  days instead. Each run is told locked or not locked (ESO's statuses are Draft, Mobile and
  Locked; a run ESO is not clear about is left alone) and looked up by run number in the
  agency's call log, with its crew shown so it can be checked. The website is then brought in
  line both ways:
  - **Not locked in ESO: mark incomplete.** Ticked where the website has nothing on the run yet;
    listed unticked where a biller has it green (or purple, grey, blue) or the call log has it
    as a Giveaway, a cancelled or declined call or a Stand-By; one already red or yellow there
    is left alone and only counted.
  - **Locked in ESO, still on the Incomplete page: mark done and clear.** For the report that
    was finished but never marked done. Ticked where it is red (never marked done, or marked
    done but never cleared); a yellow one (corrections were asked for) is listed unticked.
  - Runs not in the call log are named; there is nothing to mark for them.
  **Update the website: N incomplete, M done** asks first, naming the runs, then writes what
  the website itself writes. Incomplete: what the red **R** on its Billers page does (a line in
  the highlight history, and the run's row set to red in the user's name), after which the
  website tells each run's crew itself, as it does for a biller. Done: the run is marked done
  in the user's name (where nobody had) and cleared from the Incomplete page; its red stays on
  the Billers page, where a run marked done blinks for the billers. Everything is in the name
  of the website user whose first and last name match the ESO login; with no one such user
  nothing is written. Nothing here is written to ESO.
- **Say it instead of typing it** (0.15.72). Each box the AI narrative is written from (the box
  on every "AI narrative" card of the Quick PCR's review, and "Anything else the narrative should
  say?") has a **🎤 Speak** button. Tap it and talk: what is being heard shows beside the button,
  and each finished phrase is added to the box as a sentence of its own, after whatever is
  already there, typed or spoken. **■ Stop** (or a tap on another box's Speak, or leaving the tab)
  ends it; one box listens at a time. The listening is the browser's own speech recognition: on
  an iPad the dictation its keyboard's microphone key uses, in Chrome on a computer Google's.
  ESO Save keeps only the words. A browser with no speech recognition shows no button; the
  microphone must be allowed for ESO's page the first time.
- **Every setting has both controls** (0.15.71 closes the last gaps). Under Management, Settings
  locks, the owner (or a manager with that permission) locks or opens each one; a locked one takes
  the agency's value on every tablet and is greyed out for the crew, an open one is each person's
  own to tick or untick under Settings. To make the CAD import the only quick way to fill the
  scene and the destination, untick **Scene and Destination chips** (Settings, Quick buttons,
  Incident tab) and lock it; unlock it to give the chips back. That one switch now covers the
  saved-facility chips and the Nursing Home / Other rows under the two location types (those
  rows used to go with the Incident rows). The copy button on saved vitals, the one quick
  button that had no switch, has its own now (Settings, Vitals copy), on to start with.
- **Signature** (0.15.70, the last folder under Settings, each login's own and never lockable).
  A pad with a signature line: sign it once, **Save my signature**; Sign again or Remove it
  later. Under it, **Fill in your crew signature on new runs automatically?** Ticked, when the
  run open in ESO has that person as personnel, ESO Save picks their name on a provider
  signature line of the Signatures tab and puts the saved signature on it, with the time, the
  way ESO's own pad writes one, and says so in a short notice. Everyone on the crew who saved a
  signature and ticked the box is signed for, whoever is signed in on the tablet (the owner's
  ruling). Each takes the next free provider line as soon as the run has them, in the order
  the run lists its crew: ESO's four provider lines are all just "Provider" (seen on ESO,
  2026-12-07), so there is nothing to wait for and no lead to tell apart (0.15.74; before, it
  waited for the roles). A line already signed, or naming someone else, is never changed, and a
  person is signed for once a run: a signature reset by
  hand in ESO is not put back. The signature is kept with the person's settings in the agency
  table, so it follows them to any tablet; that table is read with the key every copy of the
  extension carries (the owner was told and chose this). It is left out of captures, and a
  different login on the same tablet never inherits it.
- **Settings save as they are changed.** No Save button: a tick, an untick or a number typed is
  saved at once, to the login's row or, for a locked setting, the agency row, and the panel keeps
  its place instead of jumping back to the top.
- **Don't use ESO Save.** The first thing under Settings, each login's own: ticked, the card stays
  folded and grey for them and nothing the extension does runs (no quick buttons, templates,
  copies, call times, validation outlines, fax prompt or offline holding; their saves go
  straight to ESO), on any tablet they sign in to, until they untick it. A tap on the folded card
  opens Settings. Changes held before it was ticked still push, since they are real saves.
- **One run number, one run.** A CAD entry whose run number is already on another run is never
  imported again: ESO's records of that number's own day (a day either side, every state) are
  checked first, and the crew is told "This run number is already in use. If you need a second run
  number for the same call, check imports. If it's not there, ask dispatch to make you another
  run." The run that already holds the number may import it again, which is how it gets the CAD's
  updates. If ESO's records cannot be read, the import waits rather than guesses.
- **The run number follows the Incident page.** The card, the times strip and the run's log show
  the number the moment it is typed and saved on the Incident page (no need to leave the page and
  come back), the Incident header is read again right after a CAD import so an imported number is
  known without the page being opened, and a push into a NEW run carries the number along with the
  Incident page's other changes.
- **New Record greyed out.** ESO's New Record button is greyed out and does nothing for everyone,
  the owner included: a run starts from a CAD import, so no run is ever made without its dispatch
  number. An agency-locked setting (so it can be unlocked or turned off under Management without a
  rebuild), and a manager given New Record under Management, by the owner alone, keeps the button.
- **Agency settings.** A locked setting is the agency's: one agency row in the table, read by
  every tablet, greyed out for the crew. Which settings are locked is itself the agency's choice,
  made under Management; the original block (retention, tab warm-up, call times, fax prompt, Not
  sent list, the lock question, the CAD gate) starts locked and everything else open.
- **Management.** A tab on the card for the agency owner and the managers they name. The owner
  picks anyone on ESO's crew list from a dropdown, makes them a manager and ticks what they may
  do, each on their own: lock and unlock settings (and set the locked ones for every tablet),
  lock and unlock template fields, approve templates, delete anyone's template. A permission is
  taken back by unticking it, a manager by Remove. Everyone sees the tab; a section not granted
  shows locked with "Ask Admin for Approval for this Feature". The owner's and an approving
  manager's own templates are approved as they are saved, and so is anyone's private template; a
  template anyone else shares (with everyone or with named people) is pending until approved in
  Management (its count on the Management button): its owner can use it meanwhile, the people it
  is shared with see it once approved, and a change to it puts it back in the queue.
- **Loaded mileage.** Once the scene and the destination both have an address (a predefined
  place, or a typed street, city, state and zip), ESO's own Calculate Mileage button is pressed
  once for the crew, and again only if an address changes. A complaint ESO raises about it is
  closed; nothing else is touched. A setting, on by default. Every quick button also hides while
  one of ESO's dialogs (CAD import, a confirmation) is up.
- **Paperwork: the camera is in the Quick PCR, and nowhere on ESO's own pages** (the owner's
  ruling, 0.15.68). ESO's Attachments dialog is ESO's alone again: its Camera and Add Attachment
  work exactly as ESO made them, nothing is asked and nothing is named. In the Quick PCR
  **📷 Attach** sits with the run's own tabs, right after Review & Send, so it is always in
  sight (0.15.70; it was at the top before); it shows how many documents this form has attached
  (`📷 Attach (2)`). Beside it, **ⓘ Tip** unfolds a line under the tabs: "Adding your paperwork
  can fill many fields automatically. Be sure to attach things like the facesheet, PCS and
  monitor strips when you get them to take advantage." (Today only a facesheet fills anything,
  the Patient tab on an iPad; the tip is there ahead of the AI reading the rest.) It opens the Attachments page: tap what the paperwork is (Facesheet,
  Physician Certification, Med List, Monitor Printout or Other) and the iPad's camera opens right
  there, in Safari, with no trip to the ESO Save app and back (on a desktop it is a file
  chooser). The photo comes back onto the form: the page is found (paper on something darker),
  pulled square and cropped, and shown with **Keep it**, **Take it again**, **Set the corners by
  hand** (four dots to drag onto the paper's corners) and **Cancel**. Where the edges cannot be
  told from what is behind the paper (a pale table, the page filling the picture) the whole
  photo is kept as it is and the form says so; nothing is guessed. A Med List, a Monitor Printout
  and an Other take up to 12 pages (**＋ Add a page**); a run keeps one Facesheet and one
  Physician Certification, and a second one asks **Replace it** or **Keep both** before the
  camera. A document still waiting can be removed. Pages are kept on the tablet (never in the
  agency's table, never in a capture) and go onto the run with **Send to ESO**, after the
  fields, by the same request ESO's own dialog sends: described `260918-021:Facesheet`, named
  `…Photo1.jpg`, `…Photo2.jpg` as ESO names them. The question before the send counts them
  ("12 fields and 2 attachments"). With no answer from ESO the pages stay on the tablet marked
  to go and go by themselves when ESO answers again, from whichever ESO page is open (a run
  with paperwork still to go is not cleared from the device); a page of a document that did go
  is never sent twice. One ESO refuses is shown as refused, in red, and is not tried again by
  itself. Once ESO has a document its pages are gone from the tablet.
  **From a file** (0.15.69): a switch above the kinds, **📷 Take a photo** / **📁 From a file**. A
  computer starts on the file, a tablet on the camera. From a file, the chooser takes pictures
  and PDFs (several at once for a Med List, a Monitor Printout or an Other; on an iPad it is
  the Photos library or the Files app). Pictures become the pages of one document as they are:
  nothing is straightened and nothing is asked. A PDF (up to 20 MB) is a document by itself and
  goes to ESO as the file it is, under its own name. A facesheet picture is read the same way
  (a PDF is not read). Anything else is left out and named. A run that has nothing
  saved to ESO yet is no longer cleared from the tablet while the Quick PCR holds a draft or a
  page for it (the form is filled before its first send).
  A **Facesheet** is read as soon as it is kept, by the iPad's own text recognition (the ESO
  Save app's reader, asked from Safari without opening the app), and the form shows what was
  found, name, sex and gender (the same unless the sheet names a gender of its own), DOB, race,
  ethnicity, address and phones, before anything is used. **Put these on the form** answers the
  Patient tab with them (the medic sees them there and can change them; the zip finds its city
  and county the usual way, the sheet's city choosing among several); what the form has no
  question for (a middle name, an unmasked SSN, the phones) rides along with the next Send as
  the Patient page's own saves. The insurance, the insured and the Billing page are the billing
  office's and are never touched. A masked SSN and anything not on ESO's lists is left blank
  and named. On a desktop the facesheet is attached and named but not read (no text recognition
  there). On an iPad carrying the app, Attach in the Quick PCR opens the app's own scanner
  (it finds the page, takes it by itself and straightens it); back in Safari the pages attach
  themselves in the Quick PCR.
- **New features are off for the crews until the owner turns them on.** Under Management, **New
  features** has a switch for Quick PCR and one for Make a Template. Off (as they start), a
  feature is there only for the agency's owner and for a manager given "Try new features", so it
  can be tried before it is released; on, everyone has it. Under each switch the owner can
  also name people: **On for them** gives one person the feature while it is off for the crews,
  **Off for them** keeps it from one person while it is on for everyone, and Remove puts them
  back with everyone. Only the owner changes the switches and the names.
- **Test call** (the owner's own button in the Quick PCR's header). It lists kinds of call
  (two refusals, no patient found, canceled, medical, child, stroke by region, STEMI, cardiac
  arrest, trauma, the four transfers, mutual aid); one tap answers the whole form for that kind
  with a made-up patient (TEST, PATIENT), every question its path reaches, so it can be sent to
  a run kept for testing without tapping it in by hand. Nothing goes to ESO until Send to ESO
  is pressed. After the send the review shows what ESO refused and what its own validation
  still requires on the run, and **Save this report** keeps that as a file. The same screen
  keeps a **baseline**: a run into which the unit, the scene and destination addresses,
  signatures and the like were put once by hand on ESO's own pages. **Pull the baseline into
  this run** writes those same things to the run that is open (never its run number, and
  nothing a template or the Quick PCR wrote), so each test call starts from what a real call
  already has. The baseline run must stay unlocked to stay on the device.
- **Quick PCR.** A Quick PCR button on the open run under Current Runs (the run open in ESO is
  always listed there, saved to yet or not): the call as an interview, built to be fast. The
  tabs are the stretches of the call (Dispatched → On Scene, On Scene → Transport, Patient,
  Transport → Destination, Destination → Ten Eight, then Review & Send); they stay in view while the page
  scrolls, with the two times of the open stretch beside them, large (as ESO holds them, `--:--`
  where there is none yet). The first questions are the kind of call and how it ended; every
  answer after is a Yes/No or a bubble, and only what the path calls for is asked: a transfer
  gets a transfer's questions, a child a child's, a cancel or a refusal drops the tabs that did
  not happen, and what one answer already says is not asked again (the ending says the level of
  care). An answer fills the ESO fields that follow from it ("No" to lights and
  sirens sets the response mode, the lights and sirens use, the intersection and speed fields
  and EMD Performed; "No" to delays sets None/No Delay on every delay field) and is kept as a
  fact for the narrative. Where a question is one of ESO's own fields, its choices are the
  bubbles; a long list shows the most used, then the whole list to search. Vitals, assessments,
  treatments and the lists (signs and symptoms, history, allergies, home medications, protocols)
  are asked in the flow of the stretch they belong to, like any other question, so none is
  forgotten: what ESO wants (on scene everything but a treatment; on the way another set of
  vitals) is outlined in red and counts toward the tab until it is there, and the rest is there
  to add ("Add a treatment to this time period"; at the destination a vital, an assessment and a
  treatment are all three to add). Once there is one the button reads "Add another vital during
  this period". A list is picked right on the page. A time is 24-hour everywhere on the form, as
  ESO shows it, typed with or without the colon. The form is meant to be filled as the call
  goes, a tab at a time, so nothing is asked before it can be known: how the call ended is
  asked at the foot of the scene tab. **Intercept, rode OTHER TRUCK** is the ending when a member
  of the crew rode in on the other unit's truck (ESO's "Transport by Another EMS Unit/Agency, with
  a Member of this Crew"); **Other** asks each of ESO's dispositions as bubbles, for any ending
  the buttons do not give. Intercept is also one of the kinds of call. (A cancel leaves only that question there, and a slip of
  the finger does not lose the answers). The ending says the level too, as the quick buttons on ESO's page do:
  **Transported ALS YOUR TRUCK** or **Transported BLS YOUR TRUCK** fills ESO's Level Of Service and Local Protocol
  Provided Care Level, so neither is asked (a refusal or a cancel writes no level). The final acuity is on the review,
  and under it how the patient is by then: a lower acuity at the end than at the start picks
  Improved, a higher one Worse (the medic can change it); the same acuity twice picks nothing,
  since a patient can improve and still be yellow. Dispatched has who requested the unit and
  whether it was the first EMS unit on scene, and the crew of
  the run by name with the roles as bubbles (the quick buttons' own; tapped on and tapped off again, a role
  already on the run included). The time at the patient is asked as minutes from on scene (bubbles, any other number, or the
  time itself; a bubble shows the time it makes; once both ends of the stretch are on the run
  the bubbles are fitted to it: 1 to 9 for a nine-minute scene, spread out for a longer one, none
  past its end), and the
  hand-over as minutes from arriving at the destination: each is written as that call time once
  the time it counts from is on the run, and may not pass the end of its stretch (leaving the
  scene; ten eight). One that does once CAD brings that time in is taken back out, and said. Under the chief
  complaint, Add Secondary Complaint opens a second box. **Any of these?** on the scene tab is the alerts in one question: a stroke is picked by region
  and opens that region's scale (3 and 6: FAST, then LAMS when FAST is positive, its score worked
  out; 4: FAST-ED); a
  stroke or a STEMI puts its alert on the Flowchart, at the time given for the exam or for the
  alert. **When something was done** (a stroke exam, a STEMI alert, an arrest, and the time of
  any vital, assessment or treatment) is asked by the part of the call: a line each for On scene
  (from patient contact), During transport and At destination, once that part's start is on the
  run, with up to eight choices of minutes into it, fitted to the part where its end is known
  (never the minute it started or after it ended), a box for another number, and one box for the
  clock time, which lands in the part it falls in. No time is assumed. Once one is picked the
  other parts leave the page; Change, or the lit choice tapped again, brings them back. An entry
  timed in another part of the call is listed on that part's tab; a trauma (offered with an injury) opens the
  injury's kind, cause, place and day; a cardiac arrest its time; None of these says only that no
  alert was called. What is done is outlined green, what
  ESO wants and is not done red, the rest not done yet yellow, each a light fill inside a darker border, on the page
  and in an entry's window; a box that is typed in turns as it is typed in and back when it is
  erased. Ordinary in a vital also sets a regular rhythm and normal quality for the
  respirations. Each vital, assessment or treatment opens in its own window,
  closed with ✕, and shows in its card as one line; a new vital or treatment offers to copy one
  already entered (a copied vital keeps how it was taken and what was seen, never a number read
  off the patient: pressure, pulse, respirations, SpO2, EtCO2, CO, glucose and temperature are
  entered afresh, and so is a pain above 0); each row of an entry sits in its own outlined box,
  so a bubble is never taken for its neighbour's; each carries the time it was entered (changeable), which is the time it is
  written with. In an entry's window everything is tapped: a list of twelve or fewer is all
  bubbles; a longer one shows about two rows of the likely ones (what this tablet's medics have
  picked most, then the quick buttons' own choices) and **More**, which opens every choice in
  alphabetical order to search and tap, with Done kept in view. A bubble says as little as it
  can (the quick buttons' short names, "IV" for Intravenous (IV), "mcg/kg/min" for a measure);
  the whole name is in More and on the bubble's tooltip. History, allergies, home medications,
  signs and symptoms and the protocol are picked that way, all that apply, each pick an entry; a
  number has its pad on one row beside its box (0-9, ← and C; under the box on a narrow
  screen); Yes/No is two bubbles; who gave a treatment is the run's crew by name, the medic
  signed in already picked. The narrative page's own questions sit in the stretch they belong
  to: on scene the chief complaint, where on the body and which body system (both filled from
  the main problem when it tells them), how long it has been going on (which also writes the onset time and the last known well, that
  long before the call was dispatched, both marked estimated: neither is asked), barriers and alcohol or drugs (one "no" sets
  None Noted and None Reported), how the patient got to the stretcher and to the ambulance; on
  the way, how the patient rode; at the destination, how they got out of the ambulance and how
  they are by then. No injury also says Medical and not work related, and the kind of call says
  the response urgency, without asking. The **Patient** tab (there once a patient was reached)
  is who the patient is: first and last name; the date of birth tapped, not typed (a row of the
  months 1 to 12, a row of digits for the day, a row with 19 and 20 and digits for the year, the
  date filling in above as it is tapped); sex (Male, Female, Unknown) and gender (Male, Female,
  More; picking the sex picks the same gender where none is picked yet); the weight on the number
  pad, in pounds unless kg is tapped; the height as a row of feet and a row of inches (weight and
  height are always written as estimates); race and ethnicity as bubbles; advance directives
  (None, and the rest behind More; ESO wants them for every patient). The months carry their names over their numbers. The name and the date of birth are never kept as facts for
  the narrative. Two short questions share a row. A vital is laid out in
  its groups. Each thing has one small **UTO** button with what it stands in for; its reasons
  show when it is tapped, and once a value is entered the UTO is gone (a value and an Unable to
  obtain are never both kept), back again if the value is erased. One button at the top,
  **Unable to obtain…**, gives one reason to everything not measured, as ESO's Mark All does;
  **Ordinary** sets a regular strong pulse, pain 0 on the numeric scale, alert, Glasgow 15 and
  normal for the patient; **15** on the Glasgow box sets the three scores. A number goes no
  further than ESO takes (its own limits from its field list, shown in the empty box; pain stops
  at 10). What ESO's validation asks of every vital (AVPU, the Glasgow scores, a respiration
  rate, and with one pressure the other and the method) is outlined in red until it is there or
  marked unable to obtain, and a vital still missing some is red on the tab. A treatment starts
  with what was done: the twelve most likely for that kind of call first, one tap each (the
  thirteenth falls off), then every one of ESO's own categories as its Flowchart has them (Airway, Critical Care,
  Defib/Cardio, IV Therapy, Medication, Other; ESO's treatment list names each treatment's
  category), each opening its list to search and tap. A new treatment starts blank, however the
  last one of its kind was given (a copy is the button for that); who did it is the medic signed
  in when they are on the run's crew. Then only what ESO's own list says that treatment's form
  shows (dose, measure and route for a medication; pressure, flow rate, PEEP and FiO₂ for CPAP;
  Successful and a site for an IV), then who did it, the patient's response, complications,
  medical control and comments. **Most likely first.** Every pick in the Quick PCR is counted in the situation it was made
  in: the kind of call for most lists (mutual aid counts as 911), what it was dispatched as for
  the main problem, the main problem for the signs and the protocol, the medication for its
  measure and route. A list's bubbles are the most picked in the situation at hand, the gaps
  filled from all situations together, so a hospital transfer and a 911 call each offer their own
  treatments first. No list starts empty: a starting list ranks its choices with a head start
  that shrinks down the list, so the first pick of anything else takes the last place and the top
  ones take a few picks to move. The counts are the agency's: each medic's are a row of their own
  in the settings table (which choice of which of ESO's lists, in what situation, how many
  times; nothing of the run or the patient), and every tablet shows the sum. The order is set
  when the form opens and does not move while it is in use. A medication's measures and routes
  are all bubbles, the likely ones first. A choice ESO's field list names no list for is found among ESO's lists
  where it can be (the response, medical control and complications, a medication's or an airway
  procedure's own; a procedure's own site, size and device); one that cannot is not offered. Entries are named by their number ("Vital 2", "Treatment 1 ·
  Oxygen"), on the tab and where a copy is offered; the Glasgow scores are numbers with a word
  above each; what only matters once something else is entered (a method, a rhythm) shows only
  then; a pediatric score is not shown for an adult, and with no injury the injury findings and
  scores leave the assessment and the vitals. An entry's time follows its stretch: while the
  stretch is still open (its end is not on the chart) it is now; once both times are on the
  chart and the end has passed, the time is left empty, the stretch is shown, and a few likely
  times across it are offered to tap (on the stretch's own day), and the window does not close
  without one. Where a stretch is missing one of its two times, a **Pull CAD to update times** button
  shows above them: it puts the form away (kept as it is) and takes the medic to ESO's CAD
  Import button without pressing it, and a **Quick PCR** button above that button opens the
  form again (it is always there on the Incident tab, as one more way in). The form follows
  ESO's times as they change. What ESO's own validation of the
  run requires and the form has not answered is outlined in red, as ESO outlines it, and listed
  on the review. Since 0.15.76 that list also has what ESO flags on an entry already on the run
  (a vital, a treatment or an assessment whose time is **Out of Sequence**, something an entry
  lacks), one line for each kind with the time of each entry it means, and it follows ESO's
  validation as it changes. The number on each tab counts what is done out of what is done or
  red (wanted by us or by ESO): a question that is neither, like the apartment where there is
  none, is never counted as left to do. The review is what is left to do (there is no list of what was answered; the
  answers are still kept as facts for the narrative). **Ambulance necessity** is there for a
  transported patient: opened, it is a list of sentences to tap, all that apply, one list for a
  911 call (what Medicare counts as needing an ambulance) and one for a transfer (the thirteen
  reasons of Illinois' Physician Certification Statement, HFS 2270), each with its key words
  larger and in blue so the one that fits is seen at a glance; closed again it shows only what
  was picked. On a transfer what is picked is written to ESO's **Justification for Transfer**,
  by short names with commas between (ESO's box holds 255 characters; whole reasons only), and
  the card says what will be written; the review also asks the **reason for the transfer** from
  ESO's own list, the ten likeliest as bubbles under shorter words, the rest behind More. **For the AI narrative** (the writer itself is
  not built yet) the review asks what happened in each part of the call the same way (on the
  way to the scene, on scene, during transport, at drop-off, each with "Nothing noteworthy
  happened in this timeframe" and a box for what no sentence says); each part is wanted,
  outlined red until done, unless **I am not using the AI generator** is ticked, which puts
  them away without losing what was picked. Only the AI narrative's own boxes carry the hint
  that more detail makes a better narrative and that grammar and spelling need not be perfect.
  The time a stroke exam was done or a STEMI alert was called always shows a line for each
  part of the call, with or without the call's times: a number of minutes into a part is kept
  as that ("3 minutes after arriving on scene") and becomes the clock time as soon as the
  call's times are on the run; no date is asked (the day is the call's). When a cardiac arrest
  happened is asked otherwise, since it is before the crew was there: the day of the call unless
  the day before is tapped, and the time punched on a pad. An injury marked Trauma or Medical &
  Trauma picks the trauma alert. Under the patient's history, who it was obtained from. Each
  protocol picked is written with the age category the adult-or-child answer gives: Adult Only
  for an adult, Pediatric Only for a child. Since 0.15.75 every send also sets it on every
  protocol already on the run, so one sent before, or added on ESO's own page with none or with
  another, is brought in line (before, a protocol once sent was never touched again). Whether a
  stroke's symptoms resolved is one answer written to both scales where two were done.
  The Patient tab ends with where the patient lives: the street, the apartment where there is
  one (never a must), and the zip punched on the pad. ESO's own table of places gives the city,
  the state and the county for the zip, without asking, and they are written with the address;
  only a zip that lies in more than one county asks which, one tap, the one this agency picks
  most for that zip first. With no answer from ESO the lookup is made again when the form is
  sent; a zip in several counties with none picked is left for ESO. Each card ESO has an Unable
  to obtain for (first and last name, sex, weight, race, address) has a small **UTO** button
  in its title that opens ESO's reasons; a reason answers the card and a value takes it back.
  **What must be answered is red, not yellow**, whatever ESO's own validation says of it yet, so
  it is not passed over: who requested the unit and whether it was the first on scene, always;
  on the scene tab, once anything about the patient is answered, everything else on it but a
  treatment (the alerts are answered by None of these); then everything on the Patient tab;
  once the call ended in a transport, everything on the two tabs after it but an assessment and
  a treatment, and the review's acuity, condition, work related, necessity and delays. Vitals
  are wanted on every stretch until the run has two sets. How the patient got to the stretcher
  and to the ambulance are asked under how the call ended, once it was a transport.
  **Patient contact not made**, at the top of the scene tab, takes the patient's questions
  and tabs away in one tap (tapped again, they and their answers come back): how the call ended
  is then asked from the endings with no patient (canceled on the way or on scene, no patient
  found, no patient contact), and the review asks what happened on scene from a list of its
  own. The day of an injury is a tap (today, yesterday) or the date of birth's rows for another
  day.
  The allergies start with No known allergies and the common ones (penicillin, sulfa, codeine,
  morphine, aspirin, latex...); like the history and the home medications, what is picked most
  takes their places.
  A treatment's window follows the same rules for every treatment. A list never shows More
  alone: its likely choices come first (an IV's sizes 24 to 14 ga, its fluids, the oxygen
  devices; where nothing is known to be likely, the first of ESO's own list). A site that ESO
  lists as a left and a right is picked as **Left or Right** and then the place (forearm, hand,
  femoral, lower extremity, port-a-cath; More for the rest), in either order. A number says
  what it is measured in beside its name (total fluid mL, flow rate L/min). A stop time has a
  button for the day of the call and **Continuous**, which means it was still going at the
  hand-over and writes no stop time. **Not performed** and **Prior to arrival** are a tap each
  at the top: not performed (called for and not done) leaves only why and the comments; prior
  to arrival asks its own day (the day of the call or the day before, one tap) and its time,
  punched on a pad.
  After the chief complaint the scene tab asks how long it has been going on (the number on the
  pad, its unit right under it), and after the barriers to care whether the patient is
  pregnant. On a wide screen the
  form sits in one centred column. A choice this agency's ESO does not have is not set and is
  named on the review. Everything is a draft kept on this device and comes back when the form is
  reopened; nothing is on ESO until **Send to ESO**, which writes each tab the way a template
  fill does (held with no signal, refusals named). The form stays afterwards: more can be
  answered and sent again, and an entry already sent is not sent twice. The form and the run say
  the same: when it opens, the form shows what this browser knows of the run (what was done in
  ESO as well as here), an entry or a document that went to ESO can still be changed or removed
  on the form, and the next **Send to ESO** carries only that change. Unless the agency turns it
  off under Management, the form sends by itself: what is entered goes onto the run a few
  seconds later, in the background. **Use a template** brings
  one onto the form; **Save as template** makes one from it. The agency's template locks do not
  apply to what a medic enters here. The narrative is typed by hand for now; the answers are kept
  with the draft as the facts an AI writer will be given. The questions are one list (`QPCR` in
  content.js), meant to be honed.
  **Copy from scene** (on the Address card, marked "If the address is the same as the scene
  address ONLY") puts the run's scene address on the patient: the street, the apartment, the zip,
  and the scene's own county where its zip lies in several. A run with no scene address yet
  says so and changes nothing.
- **Make a Template (from a run).** Each run under Current Runs has **Make a Template**: it reads
  every tab of the run as ESO has it now and opens the template editor with all of it ticked, to
  name, describe, trim and save as a private template. Never offered: the call's own things (as
  for any template), dates and times, anything typed in on the Patient and Billing pages (a
  weight, a policy number: that patient's), and fields the agency locked. Once made, the button
  reads **Update template**: it adds what the run has gained since, leaves what the template
  holds as saved, and does not bring back what was taken out. Nothing is saved without Save.
- **A template has a description** as well as a name, shown wherever it is listed, and the editor
  warns to title and describe it in detail and to take out anything that identifies the patient.
- **Templates.** A Templates button on the card. Anyone can make their own fill-ins from ESO's own
  field list (the configuration bundle names every field on every tab, its type and its pick
  list): the editor is a mock chart, laid out as close to ESO's own as it can be. Tick a
  field, give it a value (a short list is a row of quick-pick buttons like ESO's own, a long one
  a search-and-scroll picker, a tick list for multi-picks, a date or time picker, yes/no, text;
  every list that has a None puts it first, one tap), a field that ESO only shows once another
  is answered (Mutual Aid agency, Transport Mode, the injury details, the refusal reasons) is
  shown and filled the same way, only once that answer is picked; and add items too: a vital
  laid out as ESO's vitals card (Blood Pressure, Pulse, Respirations, SpO2, GCS with its total
  worked out, and the rest), a treatment (its measure and route quick picks narrow to the
  treatment), an assessment laid out as ESO's own Assessments screen, from ESO's own layout
  code (the categories down the side; each category's sections, Head, Face, Eyes and Neck under
  HEENT say; each section's locations, each eye, each lung field, each side of each spinal
  level, each finger and toe, with only the findings ESO offers there, each a check or an X, a
  pupil size, a pulse or a capillary refill picked one at a time; No Abnormalities and Not
  Assessed per section written where ESO writes them; the category's comments; everything
  starts No Abnormalities on the areas ESO seeds, one button does all of it, one does Alert and
  Oriented x4; ESO's retired one-field-per-finding assessment form, still in its field list, is
  never offered; an Unable to obtain set for the history, allergies, medications or immunizations
  stands in for that list, so entries on it are left out of a fill and the editor says so, as ESO
  takes one or the other; the same for what ESO sets itself, the unit's capability and level of care and
  the protocol age category, and its retired signs form), ESO's unable-to-obtain reasons named
  after what each stands in for (Last Known Well · UTO), a history entry,
  an allergy, a home
  medication, a sign or symptom, a protocol. What is the call's own (incident number, unit,
  vehicle, shift, crew, times, the addresses, the patient's name, DOB and SSN, signatures) is
  never offered. Templates are kept in the agency's table under the person's ESO id (so a name
  change loses nothing), private, or shared with everyone or with named people; the list shows
  My templates (each marked private, shared with everyone or shared with some people), Templates
  others shared with you and Templates others shared to everyone, each with who shared it; a
  template appears once, under its maker. Any template, your own or one shared with you, can be copied: the copy is a new
  private one of your own, named "(copy)", "(copy 2)"..., to change and share as you like, so a
  call that differs only a little from a saved one starts from that one; only a template's maker
  can change or delete it. A name is used once per shared category across the agency (one "Refusal" shared to
  everyone and one shared with named people may both exist, two shared to everyone may not) and
  once among a person's own private ones; the editor says so and asks for a change, "Refusal2"
  say, and the table's own unique indexes hold the line. The agency owner, or a manager with that permission, can lock any field, any
  kind of item (vitals as a whole) or a part of one (blood pressure, the skin of an assessment) under
  Management, where every field a template can carry is listed by tab with a Locked/Open switch and a
  search: the crew sees the lock in the editor, cannot set it, and a fill leaves it out, so a template
  can never make up what the crew must measure themselves. A narrative can be prewritten per
  call type with blanks (____) to fill on the run; {incident}, {unit}, {date} and {time} are
  filled in from the run. Filling needs an open, unlocked
  run: a question first, then a progress bar as each tab is written with the same saves ESO's
  app makes, replacing what is there; with no signal it is held like any save and pushed
  later. Should ESO refuse a tab's batch (HTTP 400), the batch is split until the refused
  fields stand alone: they are left out and named to the medic with ESO's own reason (and
  written to the run's log with ESO's full reply), and everything else still goes in. The list seen last is kept on the device, so it works with no signal.
- **Copy a treatment.** A small copy button just left of each saved treatment's time on the
  Flowchart tab enters it again as a new treatment with the current time: dose, measure, route,
  provider, response, lot, expiry, comments, every field ESO's field list knows for a treatment
  the same, written the way ESO's own shelf writes them. A setting, on by default.
- **Copy an assessment.** A Copy button beside Normal on each saved assessment enters it again
  as a new assessment with the current time: every finding on every location, present or not,
  and each category's comments, written as ESO's own screen writes them. For the patient whose
  assessment barely changes between checks.
- **Same as LKWT.** A button under Onset Time on the Narrative tab sets it to the same date and
  time as Last Known Well Time, read off the screen (its time box and its date box; a time just
  typed that ESO has not saved yet counts) and entered through ESO's own time shelf: typed into
  its Time box and its Date box the way a keyboard would, then OK. ESO saves
  it, draws it and validates it itself; nothing is written behind its back and the tab is not
  re-read. The re-reads the vitals, treatment and assessment copies still need bring the page back
  to where the medic was scrolled, not to the top. Rows under Barriers to Care (Alcohol
  Suspected, Drug Suspected, Obesity, Language, Psych Impaired) and Alcohol/Drugs (Smell of
  Alcohol, Admits Alcohol, Admits Drug) sit under those fields, only what ESO's own quick-picks
  lack.
- **Copy a vital.** A small copy button floats just left of each saved vital's time in the Vitals
  tab; tapping it re-enters that vital as a new one with the current time, every other value the
  same. Only fields the app itself has been seen saving are copied, and the run log names any that
  were not. Settings lists the groups a vital is made of (blood pressure, pulse, respirations,
  SpO2/EtCO2/CO, glucose and temperature, pain, AVPU, side and posture, GCS, trauma score, ECG):
  untick one and the copy leaves it out, for things that change every time.
- **Quick things say nothing.** A quick button, a chip, a copy or Same as LKWT shows no screen and
  no "done" message: the tab comes back with the copy on it, the boxes show the time. Only work
  that takes a while and must not be left (attaching pages, a template fill)
  holds the screen and says when it is done. An error is still said.
- **Attaching shows what it is doing.** While the Quick PCR's pages go onto the run a veil says
  what is attaching and which page it is on, and asks the crew to stay on the page until it
  says attached; the notice after the send says how many attachments are on the run and how
  many were kept on the tablet for want of an answer. The open tab is re-read afterwards, so
  ESO's Attachments list is fresh the next time its dialog opens.
- **Not sent list.** Its own view on the card, Faxes Not Sent, with the count on the tab.

Nothing is invented. The extension only replays what ESO's own app tried to send.

Every quick button sits in a host of the extension's own inside ESO's scrolling container, so it
rides with the page natively (no script moves it during a scroll) and the container's own edge
takes it under the banner. Only buttons over ESO's fixed panels (the refusal form) live in the
fixed overlay.

## How it works

ESO's web app talks to its server with a small set of calls, recorded from a real run:

| Call | Meaning |
| --- | --- |
| `POST /ehr/api/PatientCareRecords` | start a run; returns the record id |
| `POST /ehr/api/PatientCareRecords/{id}/autosave?scope=incident` | save a batch of field edits for one tab (every ~10 s) |
| `GET  /ehr/api/PatientCareRecords/{id}/Views/Vitals` | load a tab; carries the run state (`draft` or locked) |
| `POST /ehr/api/PatientCareRecords/{id}/lock` | lock (`unlock` likewise); body `{lockDateTime}` |
| `GET  /ehr/api/PatientCareRecords/{id}/Fax/CanSend` | `{ok, destinationName, error}`; `Email/canSend` likewise |
| `POST /ehr/api/PatientCareRecords/{id}/Fax/Send` | body `{sendDateTime}`; `Email/Send` likewise |
| `POST /ehr/api/FaxHistory/Search` | `{incidentStartDate, incidentEndDate}` → every fax sent, agency-wide |
| `POST /ehr/api/PatientCareRecords/Search` | the records feed; status filter value 2 = locked |

Each autosave is a list of `EDIT` / `ADD` / `DELETE` operations with a field address and value. New
list items (a vital, a treatment, a finding, a signed form) get a temporary key from the app and the
server answers with the real key. Signatures are sent as stroke coordinates inside the same batches.

The extension wraps the page's `XMLHttpRequest`. Each autosave is recorded, then sent. If the send
fails with a network error, a gateway error or a timeout, the batch is marked **held**, the app gets
a success response, and the medic keeps working. A probe every few seconds notices when ESO answers
again; held batches are pushed in order, temporary keys are rewritten to the keys ESO assigned, and
the app's later edits keep being rewritten so nothing goes stale.

Restoring into a different run reuses the same machinery: every recorded batch is queued against the
target run, with item keys and crew row ids remapped, then pushed.

Locked runs are detected from the state ESO returns and are cleared from the device after a
configurable number of hours (default 0: cleared as soon as the lock is seen). A change ESO refused
does not keep a run: a locked run can take no change, so it is cleared on the same schedule, and
the 30-day clean-up applies whatever the run holds except changes still waiting to be sent.

A refused save settles by itself once ESO takes a later save of the same fields (ESO's own screen
saves again after an error): it is set aside and the run's log says so. Only fields no later save
carried stay refused, and **Retry rejected** sends only those, never an older value over a newer one.

## What is verified and what is not

Verified against a mock of ESO's API built from the recording (`npm test`):

- hold / fake-success / push-in-order / key remapping, including edits made offline against
  not-yet-created list items and edits made after signal returns
- a real recorded run (53 batches, 284 field operations, all signature spots) replayed with the
  connection cut produces exactly the same record as the same run online
- offline tab switching from cached views, offline run creation, reload after an outage, login
  expiry, gateway errors, rejected saves, duplicate re-sends, restore into a new run with crew
  remapping, lock detection and purge, signature snapshots
- both injection paths: Chrome's `world: "MAIN"` and the bundled-script fallback Safari uses

Not yet verified on the real ESO, and the first things to watch on a real call:

1. **Email/Send.** Recorded: lock, unlock, fax CanSend and Send, email canSend, fax history and the
   feed. Not recorded: the email Send call itself (no email-capable destination was to hand); it is
   assumed to mirror Fax/Send. If Send email ever fails, the error shown is ESO's own.
2. **How ESO's app reacts to the fake "saved"** for an `ADD` while offline: it keeps its temporary
   key and the extension rewrites it later. The mock is strict about this and it passes; the real
   server should behave the same since it is the same contract.
3. **Session token.** Replays reuse the token ESO's app sends with every request. After a fresh
   login the extension waits until it sees the app make one request before pushing.
4. **Signature pad snapshots** find the label by looking near the canvas. On ESO the label text may
   need tuning; the image is captured regardless.

6. **The AI** (0.15.77; the function is live since 2026-12-07 on `gpt-6.2-astra`). The suite
   tests it against a stand-in of the function. The live function was tried once with a made-up
   fall and three made-up papers and did what it should (a narrative under the headings with
   nothing invented; the planted faults of the PCS found; every printed vital read). It has not
   seen a real call or a real photographed paper yet: the questions it asks, the quality of the
   narrative, the check's judgment and how well it reads real paperwork are still to be seen. The first things to look at: that a
   narrative reads well and invents nothing, that a real facesheet, PCS and monitor printout
   put in the right values (check every one against the paper at first), and how long each
   takes on the tablet's signal.
5. **Send to Ruralmed** (0.15.75) is built from one capture of ESO's Controlled Substances form
   and the website's own code, and tested against stand-ins of both. To watch on the first real
   one: the button beside OK and the note on an iPad, that the medication's name on ESO's form
   finds the same drug on the Flowchart, that the witness's signature comes across, and that the
   form shows on the website's Forms page and the managers get their messages.

Known limit: ESO's app batches edits for about ten seconds before saving. If the page is reloaded
inside that window, those ten seconds of typing were never handed to the extension. The signature
snapshot covers the signature; other fields in that window are lost, same as today.

## Install

### Chrome / Edge (station computers, Chromebooks)

1. `npm install && npm run build`
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, pick `dist/chrome`.
3. For managed devices, IT can push the same folder (zipped) through the `ExtensionInstallForcelist`
   policy without the Web Store.

### Safari on iPad (no Mac needed)

Safari only loads extensions that arrive inside an iOS app, so the repo carries a tiny Expo app in
`ios-app/` whose only job is to hold the extension. Expo's cloud build service (EAS) generates the
Xcode project and builds it on Apple hardware, the same way your other Expo app is built.

One-time setup:

1. Put your Apple Team ID in `ios-app/app.json` under `ios.appleTeamId` (it is on
   developer.apple.com under Membership). Change `ios.bundleIdentifier` if you want a different one;
   it must not collide with your other app.
2. In `ios-app/`: `npm install`, then `npx eas-cli login` and `npx eas-cli init` to link the project
   to your Expo account.

Every release:

```
npm run build                       # in the repo root: refreshes ios-app/targets/esosave/assets
cd ios-app
npx eas-cli build --platform ios --profile production
npx eas-cli submit --platform ios --latest
```

Then add the build to TestFlight testers in App Store Connect like any other build. On each iPad,
one time: Settings › Apps › Safari › Extensions › ESO Save › on, and allow it for esosuite.net. The
app's only screen repeats those steps and has an Open Settings button.

Notes:

- `ios-app/targets/esosave/assets` is the Safari build of the extension (a non-persistent background
  page instead of a service worker, otherwise identical). It is generated by `npm run build`, and EAS
  regenerates it itself after installing dependencies, so it is not committed.
- `eas.json` pins the build image to `sdk-57` (Xcode 26.6). Do not set it to `latest`: that is
  Xcode 27, and an app built with the iOS 27 SDK must use UIKit's scene life cycle or iOS 27 stops
  it at launch, which Expo SDK 57's app shell does not do (build 1.0.0 (16) crashed that way on
  every iPad on iOS 27). Move to Expo SDK 58, whose shell has a SceneDelegate, before Apple starts
  requiring the iOS 27 SDK for uploads.
- `npx expo prebuild -p ios --no-install` inside `ios-app/` regenerates the Xcode project locally
  and is a quick check that the target still resolves; it runs on Windows and Linux too.
- Safari ignores the `world: "MAIN"` manifest entry; the extension detects that and loads the same
  script from its bundle instead (tested).
- Use the Safari app itself, not a home-screen shortcut: extensions do not run in home-screen web apps.

The app carries a document scanner (VisionKit). The Quick PCR's Attach opens it (`esosave://scan`),
and the extension takes the scanned pages from the app when Safari is back (0.20.11; from 0.15.68
to 0.20.10 nothing opened it, by mistake). The extension also asks the app's side for the
text reader: the extension's native handler (`SafariWebExtensionHandler.swift`) reads a facesheet
picture with Vision and hands the text back through native messaging, with no app on screen.

## Using it

- The card in the bottom-left corner of every ESO page shows the state: green (signal OK, everything saved),
  amber (no signal, or changes held), blue (pushing), red (logged out or ESO rejected a change on one
  of the signed-in login's own runs that is not locked yet: what they can see in Details and act on). The
  "–" collapses it to just the logo with a coloured ring (and a count of held changes); tap the logo
  to expand. It stays collapsed through amber (no signal, changes held) and only expands by itself
  when it turns red.
- Tap the card or **Runs** to open the panel. It shows one thing at a time: **Current Runs**,
  **Faxes Not Sent**, **Settings**, **Management**, **Billing** (for those who have it) or
  **How to use** (guides with pictures for each thing the person has; the words are
  `extension/help.js`, the pictures `extension/help/`). Current Runs lists every run recorded on the
  device, how many saves are held, and per run:
  - **Push into the open run** — first pick which pages to copy (Incident and Narrative are on by
    default; Toggle all for a full recovery). Turning on Patient or Signatures shows a warning:
    those overwrite the target run's patient details and signatures, so only for the same patient.
    To restore into a fresh run, open a new run in ESO first, then push into it.
  - **Log** — what happened to each save, and the signature images kept as a backup.
  - **Clear** — remove the run from the device.
- The toolbar icon shows the number of held changes and offers export/clear when ESO is not open.
- **Capture for support** (toolbar popup, Chrome): with the ESO tab in front, **Capture this tab**
  saves one file, `esosave-capture-<date>-<time>.json`, to Downloads. It holds a picture of the tab,
  the page as it is at that moment (what is typed in it, ESO Save's card and any same-origin frames;
  elements not on screen are marked `data-capture-unseen`), the card's state, the page side's last
  300 log lines, its last 200 requests to ESO (with what was sent and what ESO answered for every
  refusal or error), the page's script errors, and the extension's storage without signature
  images or each tab's cached copy. It holds what is on the screen, patient details included, and
  never the session's token.

## Privacy

Everything recorded is protected health information and stays in the extension's local storage on
that device only. A Quick PCR draft is the same: on the device, with its run, until it is sent to ESO. Templates
are meant to carry no patient: they are the crew member's own fill-ins (one made from a run
leaves out what was typed on the Patient and Billing pages, and the editor warns before a save)
and go to
the agency's table (`esosave_templates`, `esosave_template_shares`) under their ESO id. It is never sent anywhere but ESO, with three exceptions the owner asked for. The AI (0.15.77, where the owner has turned it on): the run in words without the patient's name, date of birth or address, and the attached paperwork as it is, go through the agency's own function to OpenAI, under the agency's agreement with OpenAI. And two to the agency's own website: the Billing tab's marks (run numbers only) and Send to Ruralmed (the waste form: run number, drug, dose, waste, witness and their signature, the patient's age and weight, the impression; no name). Locked runs are purged automatically as soon as the lock is seen; a
retention window can be set in Settings.

## Development

```
npm install
npm run build              # dist/chrome, dist/safari (copied into ios-app), dist/test, dist/test-inline
npm test                   # end-to-end suite against the mock ESO (headless Chromium + extension)
npm run test:inline        # same suite through the Safari-style injection path
ESOSAVE_RECORDING=path/to/recording.json npm run test:recording   # replay a real recording (kept out of the repo)
npm run mock               # run the mock ESO by hand at http://127.0.0.1:PORT/ehr/
```

Layout:

- `extension/inject.js` — page-world interceptor: recording, holding, pushing, remapping, restore
- `extension/content.js` — storage, the bar and the panel
- `extension/background.js` — toolbar badge, scheduled purge
- `test/mock-eso/` — mock of ESO's API and a fake app that saves exactly like the real one
- `test/e2e.test.mjs` — scenarios; `test/recording.test.mjs` — real-recording replay
- `ios-app/` — Expo wrapper that carries the extension onto iPads through EAS Build and TestFlight.
  (A Bluetooth "monitor test" screen was tried and removed: the LIFEPAK 15 uses classic Bluetooth,
  which iPad apps cannot open without the maker's MFi approval, and its data format is Stryker's own.
  Monitor data reaches ESO through LIFENET and the Monitor Import button, not through a device link.)
- `scripts/make-icons.mjs` — regenerates every icon size and the iOS icon from one square logo image
