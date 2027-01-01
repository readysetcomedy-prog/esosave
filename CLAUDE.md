# esosave

Browser extension (Chrome, and Safari on iPad via the Expo wrapper in `ios-app/`) for the ESO EHR
web app. See README.md for what it does and how it is tested (`npm test`, `npm run test:inline`).

## The website repository: the branch is `claude/fix-pcr-permissions-PHg16`, not `main`

The owner deploys the live site (rmedems.com) from `readysetcomedy-prog/rmedwebsite`, branch
`claude/fix-pcr-permissions-PHg16`. He has said so many times (again on 2027-01-01, after a session looked on `main`
first and reported the branch as if it were news). `main` is months old. So: a fresh clone gives `main`, which is the
wrong place; fetch that branch and read and work there, always. Never push to `main`. Only ESO Save related changes
go into that repository, and "Files changed" are listed for him when any do.

## Testing: the owner's standing rule

Do NOT run the whole suite after an edit, a fix, or a new version. The owner has said this more
than once (last on 2026-12-08, after it was run for five versions in a row): it takes about
half an hour and holds everything up. While working, run only the tests that cover what was
changed (`node --test --test-name-pattern="..." test/e2e.test.mjs`), then commit and push.
The whole suite (both `dist/test` and `ESOSAVE_EXT_DIR=dist/test-inline`) is NOT run before a
tablet build either (the owner, 2026-12-22, after a build of a small vitals change waited on it:
"I can literally build and test it faster... I get it for big changes, but man"). A tablet build
starts the moment he says go, on the covering tests alone: he tests in the app anyway. The whole
suite is run only when he asks for it, or for a big change (something shared by many parts, such
as how a run is read or sent, sign-in, the settings sync, or the build itself), and even then
alongside the build, never ahead of it. Not "to be safe".

## Push into the open run: what the run already held goes too (0.20.29, 2026-12-30)

The owner had himself put on another crew's run to push it into a second run: the signatures and the patient were not
pushed. Why: "Push into the open run" (`restoreInto`, inject.js) replayed only the changes THIS browser recorded, and
he had typed none of that run. His ask, in his words: "simply saving anything to the browser that is in the run you're
opening is enough ... we are simply adding what anyone did. No reason to add the extra step of a new button." And of a
locked run: "It should delete after a time, if they haven't done it by then then no worries."

- **What I told him wrongly, and corrected:** that ESO Save already kept the downloaded tabs in the browser. It did
  only for a run with something saved to it; a run that was only opened was never written to storage (`persist`
  returned early) and was cleared at the next sweep.
- **`pictureInto(src, tgt, wanted)`** runs inside `restoreInto` before the recorded changes are queued (not for the
  test baseline, not into the same run). For each page being pushed it reads the source's tab (`currentModel`: from
  ESO when there is signal, the kept copy otherwise) and the target's, and writes with `saveOpsIsolating`:
  every plain field ESO's field list knows where the target does not hold the same (a No is not written; `S.fcAll` is
  every field config, the call's own included, learned at each load); the entries of the ten kinds in `CATALOG_ITEMS`
  at their own times, added as ESO's screens add them (`PIC_ROOT_REF`, `picRootType`; an assessment's findings one by
  one); a signature's strokes as `{ strokes, signTimestamp }`, only where the target has none. An entry the recorded
  changes add themselves is left to them; one put in from that run before is not put in again (`tgt.pictured`); an
  entry's old id maps to its new one (`tgt.keyMap`) so a recorded change to it still lands. Crew ids are mapped by
  `mapCrew` as before. Never: the run number, ESO's bookkeeping, what ESO works out itself (`PIC_NEVER`), the crew
  list and every other list of a kind not known here (named in the log line), attachments.
- **The run number** still goes with the Incident page when the source has changes recorded here (as it always did,
  for a ruined run restored into a fresh one). A run that was only opened never gives its number.
- **Kept for a day:** a run with its tabs read and nothing saved is now persisted, listed under Current Runs for 24
  hours ("nothing typed on this device; what it holds on ESO can be pushed"), locked or not, the eight opened last
  (`purgeLocked`, content.js; background.js leaves them for the day). Runs with recorded changes clear as before.
- **The picker** offers every page of a run whose tabs are held, not only pages with recorded saves.
- **Not proven on real ESO:** every write here is in the form recorded from ESO's own screens, but a whole run has
  never been pushed this way against the real thing. Patient and other signature lines besides the crew's, and the
  format of the time ESO returns with a signature, are the least certain. What ESO refuses is named in the run's log.
- Test: "a run that was only opened on this device can be pushed into the open run".

## Monitor import from the LIFEPAK 15: the board is STARTED (2026-12-21); the monitor and the iPad side are not

**Where it stands (2026-12-21).** The owner has the two plain boards, no monitor with him, and said "Start the board".
Everything for the board is in `board/` (a PlatformIO project; `pio run` in it builds; the tools are fetched from
PlatformIO's registry, which this environment reaches).
- `board/src/main.cpp`, program 0.1.0: BLE only. A device named "ESO Save XXXX", one service (`7e5a0001-…`): INFO
  (read: a line of text), CTRL (write 0x01 = send the newest), DATA (notify: a start frame with id, size and crc32,
  numbered pieces sized to the connection, an end frame). It holds one made-up transmission (`src/sample_file.h`, made
  by `tools/make_sample.py`: invented readings in the monitor's own layout). No pairing on the link yet. It uses the
  chip's Bluedroid stack (the Arduino BLE library), NOT NimBLE, because the next step adds old Bluetooth
  (BluetoothSerial) beside it and only Bluedroid does both. Built for 4 MB of flash (`huge_app.csv`), so one file
  fits every board he has. 1.1 MB of the 3 MB there is.
- `board/release/esosave-board-0.1.0.bin`: the one file to load at address 0x0 (bootloader, partitions and program
  merged with esptool's `merge_bin`). He loads it from Chrome with Espressif's web page (esptool-js); nothing here
  can load a board.
- `board/tools/lifepak.mjs` reads the vitals out of a transmission (checked against his real files, privately, and
  the printout); `board/tools/link.mjs` is the tablet's side of the link (`pull`, `collector`); `node
  board/tools/check.mjs` checks both against frames made the way the board makes them. `board/release/board-test.html`
  (made by `tools/make_page.mjs`) is those two in one page for Chrome on a computer: find the board, pull, show vitals.
- He loaded 0.1.0 onto a plain board the same day (the loader's log: 1,187,152 bytes at 0x0, hash verified). Whether
  anything SEES it over Bluetooth is not known yet: the iPad's Settings never lists such a device, and he had no
  scanner app. He asked to go straight to ESO Save ("let's just build, it needs built anyway").
- **In ESO Save, 0.20.25 (2026-12-21), the feature `monitorImport` ("Vitals from the monitor"), off for everyone until
  the owner turns it on.** The Quick PCR's vitals page has "📡 Vitals from the monitor" when the feature is on AND the
  app says it can reach the board (`ping` answers `monitor: true`: `nativeMonitor`). `monitorStart` opens
  `esosave://monitor?record=…&incident=…&back=…`, the scanner's hop. The app (`App.js`, `runMonitor`) finds the nearest
  board (`modules/esosave-ble`, Swift, CoreBluetooth: the strongest of the boards that answer in 1.2 s), takes the
  transmission (the same frames and checks as `board/tools/link.mjs`), and leaves it in the shared container as a scan
  with no pages, the bytes in `monitor` (base64) and the board's name. `scanPollNow` takes it (`monitorTake`),
  `monitorPut` reads it (`extension/lifepak.js`, the one reader: the board's tools and test page load the same file)
  and makes vitals by the printout's rule: ONLY a line with a blood pressure; at the monitor's own date and time;
  heart rate off the ECG, else the pulse the SpO₂ probe counted; a line already on the form for that minute is added
  to, not doubled. A transmission whose first line is more than 36 hours from every date of the call is refused (the
  monitor keeps old records and sends whichever is picked). What was put in, left out or had no place is said on the
  page (`monitorBox`). The app needs `NSBluetoothAlwaysUsageDescription` (in `app.json`), or iOS kills it.
- **iPad build 22 (0.20.25), 2026-12-21**: built on Expo and sent to Apple (Apple's tools compiled the new Swift
  module first time). The whole suite before it: 100 of 100 on both builds. He adds his tester group in App Store
  Connect himself (the Apple key Expo holds was not read; he said "no worries").
- **THE ECG IMPORT WORKS on the real monitor, gateway and iPad (the owner, 2026-12-23: "WORKED!").** Board 0.4.3,
  iPad build 24 (ESO Save 0.20.27), "ECG strips from the monitor" turned on for himself, in the order: pull once from
  ESO Save (sets the gateway to take the ECG), transmit, pull again. Not yet told: how long the monitor took to send,
  how long the pull took, what the picture looks like in ESO, and whether the strips' height matches a printed strip.
- **What was really wrong, from the owner's photo of 0.4.3's screen (2026-12-23); board 0.4.4.** The screen after a
  transmit: `5/636K b0 a0 l0 j10 ok`, no "+ECG", 69K of memory free. Read: 5 of 636 KB taken, nothing bad, nothing
  asked again, nothing lost, the last piece ended `j` (ZCRCQ: this monitor wants each piece acknowledged, and they
  are), the last header was data, and it ended as a success. That is a vitals-only receive doing what it is meant to:
  take the first block, send the monitor to the end, call it done. **The gateway was in vitals-only mode every time.**
  The ECG choice is set by the tablet on a pull and was kept only in the settings (NVS), and the one-file image the
  owner loads covers that area with blanks, so every new program forgot it; he transmitted right after each load. So
  0.4.0's "crawl", 0.4.1/0.4.2 "stuck at 5" and 0.4.3 were all the same thing, **the ECG path has not yet run on the
  real monitor**, and my readings of flash, memory and impatience were guesses that the evidence did not support (the
  patience change in 0.4.3 is harmless and stays). I had also not told him that a load resets the choice. What it
  also shows: after being sent to the end of the file this monitor does not finish ("keeps trying"); it has done that
  since 0.3.2 and is why its screen stops at 8 percent. Not solved, not asked for.
  0.4.4: the choice is also kept in the file store (`/mode`), which a load does not touch, and the screen says which
  it will take before anything is sent ("waiting - ECG on" / "waiting - vitals only"). With 0.4.3 as loaded the way
  to test is: pull once from ESO Save with the ECG switch on, then transmit, and look for "+ecg" on the third line.
  Files: `release/esosave-board-display-0.4.4.bin`, `esosave-board-0.4.4.bin`. Compiled, not run on a board.
- **Board 0.4.3 (2026-12-23): the receiver waits out the monitor's silence.** The owner, on 0.4.1/0.4.2 with the ECG
  wanted: the count stands at "about 5 out of over 600" (the first block, the vitals) while "the monitor just keeps
  trying and never works"; the vitals still import. So it was never the flash or the memory (0.4.0 stuck the same way
  for the same reason). **My reading, not proven:** after the first block the monitor says nothing for a while (it is
  getting the rest ready); `ZReceiver::tick` answered ten seconds of silence in a file with "send again from here"
  (ZRPOS); the monitor starts over with a fresh header, falls silent again, and is asked again, for ever (a header
  reset the count of tries). It also explains 0.3.2 "stopping at 8 percent": there the monitor was sent to the end of
  the file, never finished, and the board gave up after 70 seconds and kept the vitals. 0.4.3: a silence inside a
  file is waited out for 90 seconds (`patience`) and asked about at most three times; the same header at the same
  place over and over no longer resets the tries; once the sender has been sent to the end of the file the transfer
  is taken as done after 15 seconds of silence or a minute. A piece that fails its check is still asked for at once.
  The screen's third line while receiving is now `b0 a0 l0 k10 23s +ecg`: bad pieces, times asked again, bytes lost,
  how the last piece ended (h i j k) and the last header's kind, seconds since anything came; and for two minutes
  after ANY receive, good or bad, `5/614K b0 a3 l0 k10 ok`. **If the monitor is in fact waiting for something from
  the board (not just slow), this will not cure it, and that line is what tells which.** Host checks against `sz`
  pass as before. Files: `release/esosave-board-display-0.4.3.bin`, `esosave-board-0.4.3.bin`. Not run on a board.
- **The gateway turns itself off (board 0.4.2, ESO Save 0.20.28, 2026-12-23).** The owner: crews must see when it
  needs charging, so it should be off unless in use ("save battery when they aren't using it but never hold them up by
  turning off when they are"), and turning it on shows the battery. He had loaded 0.4.1 (how its ECG receive went is
  not reported yet). Rules, in `screen()` of the display build: never while receiving or sending or a button is down;
  never on the charger; five minutes with the monitor or tablet connected and nothing moving; fifteen seconds once the
  tablet has taken the newest transmission; two minutes otherwise (just turned on, or received and waiting for the
  tablet: my reading of "done", told to him). The last ten seconds count down on the bottom line and a button keeps
  it on. Off is the same deep sleep as holding a button; the right button turns it on; what it holds is in the flash.
  The first six seconds after turn-on show the battery large ("BATTERY 70%", or CHARGING / FULL). Known soft spot:
  turned on above 4.14 V it cannot tell a full battery from the charger and takes it for the charger, so a freshly
  charged gateway stays on until the voltage has come off the top. The plain board has no battery and never turns off.
  Words for a crew when nothing comes back, since the likeliest reason is now that it is off: the app's not-found
  sentence and hint, and a line in ESO Save's waiting box, say to press its button and look at its battery. The app
  and extension wording needs an iPad build to reach the iPad; the gateway file does not.
  Files: `release/esosave-board-display-0.4.2.bin`, `esosave-board-0.4.2.bin`. Compiled, not run on a board.
- **Board 0.4.0 FAILED on the real monitor; 0.4.1 keeps the ECG another way (2026-12-22).** The owner, with 0.4.0
  set to keep whole reports: "10 minutes and only 3% of the data"; the board went on receiving and never gave up.
  Why is not known from here. The two things 0.4.0 did while the monitor was sending that 0.3.2 did not: it wrote the
  report to the flash as it came (LittleFS, 4 KB at a time), and it used more memory. **0.4.1 does neither.** A report
  is still heard out (not cut short after its first block) when the tablet has asked for the ECG, but nothing is
  written while the monitor sends: `src/ecgkeep.h` reads the lines with a blood pressure out of the first block, then
  judges each five-second piece of lead II as it goes past (the code table and the index come before the waveform in
  a block, so no block is held whole) and keeps only the pieces within six seconds of such a line, in the room behind
  the first block in the 32 KB holding area (about 50 pieces, 16 or so blood pressures; no room is no more pieces,
  not a failure). When the monitor has finished, the first block and the kept pieces, as ONE block in the monitor's
  layout, are written as `/whole.bin`: that is what `04` hands the tablet now, with the same pieces-again scheme. It
  is a few kilobytes, not hundreds, so the tablet's pull is seconds again. Once the report is past the last line
  wanted, the rest is passed over (`wantOnly`), as a vitals-only receive does after the first block. A call with no
  blood pressure keeps no ECG. Nothing changed in ESO Save or the app: the file reads like any other.
  Checked on a computer (`tools/ecgkeep_host.cpp`, fed in uneven pieces, then `node tools/ecgkeep_check.mjs whole
  kept`): the owner's real report, 614,264 bytes, comes to 15,619 with every strip ESO Save would draw the same,
  sample for sample, over six different chunkings; the made-up full report likewise. The screen now shows how a
  receive is going as it goes ("bad N again N lost N", and "+ecg" then "ecg in"), and the bottom line ends with the
  memory free in thousands of bytes ("41K"): **if it crawls again, those numbers say why.** Files:
  `release/esosave-board-display-0.4.1.bin`, `esosave-board-0.4.1.bin`. Compiled, not run on a board.
- **iPad build 24 (2026-12-22): ESO Save 0.20.27**, asked for by the owner ("Build and submit iPad"). Expo build
  `6a8a6a6d-0bd9-41d1-a5f0-49fbca63e416`, submitted to Apple (Expo submission FINISHED). The changed Bluetooth module
  compiled with Apple's tools first time. It carries the ECG import, the battery reminder and the new not-found
  wording; none of it reported run on the iPad yet. The whole suite, run alongside it (a big change): 102 of 102 on
  both builds.
- **ECG import and battery reminder, built 2026-12-22: ESO Save 0.20.27, board program 0.4.0, app changes (needs
  an iPad build).** The owner said yes to: a switch for the ECG with vitals-only staying the default, one picture of
  strips as an ordinary attachment, and a charge reminder. **None of it has run on a real board, monitor or iPad.**
  - *ESO Save 0.20.27.* New feature switch `monitorEcg` ("ECG strips from the monitor"), off for everyone like every
    new feature. On, the hop to the app carries `&ecg=1`; back in Safari, `monitorStrips` takes ten seconds of ECG
    around each line that has a blood pressure, `ecgPages` draws them (25 mm/s on millimetre paper, five strips a
    page, JPEG), and `monitorEcgAttach` puts the picture with the run's papers as type "ECG from the monitor" (one
    for a run: a second go replaces it). From the Quick PCR it waits with the other papers (or goes by itself where
    sending by itself is on); from ESO's Vitals page it is sent at once. What happened is said: strips drawn, none at
    a time with the leads off, or "No ECG came with it" when the report was vitals only. The AI's paper reader leaves
    this picture alone (`from: 'monitor'`). **The foot of the picture says "about 10 mm/mV"**: `ECG_UV = 5` is by eye.
    Battery: the scan now carries the gateway's line about itself (`info`); `battery=NN%` at 20 or less is said with
    the import ("The gateway's battery is at 15%: charge it."), in the Quick PCR's box and on ESO's page.
  - *Board 0.4.0* (`board/release/esosave-board-display-0.4.0.bin`, `esosave-board-0.4.0.bin`). Its own flash layout
    (`board/partitions.csv`: program 1.75 MB, 2.1 MB for what the monitor sends; loading it formats the store, so a
    held transmission is gone after the load). New on the tablet's side: write `02` keep whole reports from now on,
    `03` first block only (kept across power-off; set by the app on every pull); `04` send the whole of the newest
    if it is held, else its first block; `05 [u16]` go back to that piece. With whole reports kept, a transmission is
    not skipped: it is written to `/coming.bin` as it comes and becomes `/whole.bin` when all of it is in; the first
    block is still kept by itself as before. The whole report goes to the tablet from `loop()` a little at a time
    (`wholePump`), 8 ms between pieces, 3 ms slower each time the tablet has to ask for a piece again; after the last
    piece it waits four seconds for such a request. A tablet that asks while a whole report is still coming from the
    monitor is told so (`7f 03`). The line about itself ends `; battery=70%|Charging|Full|USB|none; keep=all|first;
    whole=<bytes>` and is kept fresh for a tablet that has just connected. Screen: SENDING shows percent for a whole
    report, "+ECG" after what is held, and LOW BATTERY in red under 15 percent off the charger.
  - *App.* `EsosaveBle.pull(seconds, whole)`: reads the board's line first; a board that says `keep=` is told the
    choice and asked with `04` or `01`, an older board only ever `01`. For a whole report a missing piece is asked
    for again (`05`), the clock that ends it is ten seconds with no piece, and `progress` events give the percent
    the screen shows. Not found now says "Can't find the gateway. Make sure it is turned on and charged, and within
    a few feet of the iPad." The crew-facing word is "gateway" in everything new (the owner's word); older wording
    still says "board" in places.
  - *Checked here.* The made-up full report (`board/tools/sample_full.bin`, from `make_sample.py`: the sample call
    with lead II drawn from a formula, 09:04:30 to 09:13:00, and a bumped lead so both forms of the long code are in
    it) reads back as drawn (`node board/tools/check.mjs`). New test "the ECG from the monitor has a switch of its
    own" passes on both builds, with the two older monitor tests and the features test. The app's Bluetooth code
    compiles here against stand-ins and, fed frames with pieces lost (two in a row, one late, the very last), asks
    again and ends with the report whole. The board program compiles for both boards; its receiving of a whole
    report rests on the ZMODEM receiver's host checks (whole file from `sz`), not on a run.
  - *Known gaps.* The height of the strips (needs a printed strip with a clean beat). No 12-lead. The other forms of
    the long code. How long the monitor takes to send a whole report to the board (about three minutes to a laptop)
    and the board to the iPad (a guess: half a minute to a minute) are not measured. An old board (0.3.2) with the
    new app gives vitals only, and ESO Save says no ECG came with it.
- **The ECG in the full report is decoded (2026-12-22), reader only: nothing uses it yet.** The owner asked for the
  ECG to come in too, as a choice, with vitals-only staying the default ("if the ecg is becoming a pain... it defaults
  to what it does now"). `extension/lifepak.js` gains `waves(bytes)` and `ecgBetween(list, from, to)`; the layout is
  in its comments. In short: every block of the full report carries the ECG in section 922, packed with the code table
  in section 2, indexed by section 916. Lead II at 125 a second (1-30 Hz) for the whole call in five-second pieces,
  each starting from its own first sample; sample number / 125 = seconds since power-on, and an event's tick / 500 is
  the same clock (rows from `decodeVitals` now carry `tick`). "Initial Rhythm" also has 8 seconds at 500 a second and
  8 seconds of the SpO2 wave at 100: listed by `waves`, not unpacked right (the 500 one uses a longer code form).
  **The long code is not what the table says**: found by test, eight 1s are followed by 13 bits that are the sample
  itself (see the comment). On the owner's real report (71 minutes, 850 pieces): every piece comes to its 625
  samples but 4, pieces join to the next within a few counts (median 5), 69 pieces are marked rough (forms of the
  long code not understood, all in movement). Strips drawn from it show a regular rhythm at the rate the monitor
  printed (72, 70). **Not settled: the height.** By eye against his printed Initial Rhythm strip a count is about
  5 microvolts (200 counts a millivolt); it needs a printed strip with a clean beat to confirm before a strip says
  "10 mm/mV". No 12-lead has been seen (sections 905/906 are empty in his report): that needs a report with one in it.
  ESO side, from his two captures (2026-12-22): the top-right menu's "Cardiac Monitor Files" is ESO's ordinary
  attachment list asked for with `GET /PatientCareRecords/{id}/Attachments?filter=cardiac`; how an attachment comes
  to count as cardiac is not known (the page has no upload there). ESO Save's own upload makes an ordinary attachment.
- **0.3.2 WORKS with the real monitor (the owner, 2026-12-22).** He sent "all" (the full report) from the LIFEPAK to
  the display board: the vitals came in, and the monitor's count stopped at about 8 percent, which is the board
  sending it to the end of the file once the first block is in (`wantOnly`), as meant. So the two 0.3.2 fixes held
  and the skip is honoured by the real monitor. The gauge's "Charging" also reads right on the real board. Not yet
  told: what the monitor's screen says when it stops at 8 percent (done, or failed).
- **Board program 0.3.2 (2026-12-22): the first real transmission failed, and why.** The owner sent one set of vitals
  from the real monitor to the display board on 0.3.1: it crawled ("2 minutes" to 45 percent on the monitor), then the
  board said NOT RECEIVED, "The sender went quiet." Two faults found by reading the code, **neither yet proven on the
  monitor**: (1) arduino-esp32's BluetoothSerial keeps 512 bytes of what arrives and silently discards the rest
  (`RX_QUEUE_SIZE 512`, "RX Full! Discarding"); a vitals report is 4,420 bytes in a burst, so any moment the loop was
  busy lost bytes, each loss a failed check and a request to send again. Now `SerialBT.onData(btData)` puts every byte
  straight into a 16 KB ring of our own (lost bytes are counted). (2) the receiver asked again after 3 seconds of
  quiet; a sender slow to start (this monitor is) finds several requests waiting and starts over for each. Now 10
  seconds, as other ZMODEM receivers, and the receiver readies itself for a fresh header when it asks. Also: once the
  first block (the vitals) is whole it is kept however the rest ended; the skip to the end of a long report is tried
  only when more than 8 KB is left (a vitals-only report is one block and is taken plainly); the tablet is not served
  in the middle of a receive; a failed receive shows its numbers on the screen for two minutes
  ("got of size, bad N, again N, lost N": bad = pieces failing their check, again = times asked to resend, lost = bytes
  the ring could not hold). Host checks against `sz` with the real files pass (7 modes and 4 damaged-byte runs).
  From his photo of 0.3.1: the screen layout reads well; it showed "70%" with a USB cable in, so if that cable was
  powered the gauge's charging detection did not trip (not yet asked).
- **iPad build 23 (2026-12-22): ESO Save 0.20.26**, asked for by the owner ("yes let's go ahead and build for ipad").
  Expo build `02b6732e-69b0-47ea-8309-d1daa0a4f6d8`, submitted to Apple (Expo submission FINISHED). It carries the
  three 0.20.26 changes: the AI paperwork reader switched by kind of paper, no strip reading once the monitor's vitals
  are in, and the monitor button on ESO's own Vitals page. The whole suite, run with it: 101 of 101 on both builds.
  Not yet reported run on the iPad.
- **Board program 0.3.1 (2026-12-22): off, and a steadier battery gauge.** The owner: the display board "is connecting
  to monitor" on 0.3.0 (whether a transmission came through is not reported yet), there was no way to turn it off, and
  the battery number jumped a few percent up and down and said 100% the moment it was plugged in. **Off:** either
  button held three seconds (the bottom line says "Keep holding to turn off..."), not while receiving or sending; the
  screen says OFF, then the chip goes into deep sleep with the screen, its light and the battery divider held off. The
  right-hand button (GPIO 35) or the side reset button turns it on, as a fresh start. **Battery** (`src/battery.h`,
  plain C++, checked on a computer with `tools/batt_host.cpp`: 14 checks pass): 32 samples every two seconds into a
  half-minute average, a lithium cell's curve, shown in steps of 5, only walking down on the battery. The board has
  no wire that says "charging", so plugged in is told from the voltage (a jump that stays, a climb over ten minutes,
  or over 4.23 V): it then says "Charging", and "Full" after twenty minutes at the top; no percent while on the
  charger, because the reading is the charger's. Files: `release/esosave-board-display-0.3.1.bin`,
  `esosave-board-0.3.1.bin`. **Compiled and the gauge checked against made-up voltages only; not run on the board.**
- **Board program 0.3.0 (2026-12-22): the display board.** The LILYGO T-Display V1.1 and its battery came (the battery
  he bought plugs in the right way round: the factory screen read 3.99 V from it). `platformio.ini` now has two
  builds of the one program: `board` (plain) and `tdisplay` (`-DHAS_DISPLAY`, TFT_eSPI set up by build flags:
  ST7789 135x240, MOSI 19, SCLK 18, CS 5, DC 16, RST 23, light 4). The screen (`screen()` in `main.cpp`,
  landscape): the board's name, the battery (GPIO 34 through the board's divider, switched on by GPIO 14; "USB"
  above 4.3 V), one big word (READY, RECEIVING, RECEIVED, SENDING, SENT, NOT RECEIVED), a line under it, which
  record is held (the monitor's power-on time out of the record: `recordWhen`) and how long ago, and the passcode.
  The light goes low after a minute of nothing; the right button (GPIO 35) brings it back. Old-Bluetooth pairing
  now has a fixed passcode, `0000` (`SerialBT.setPin`), for a sender that pairs the old way and asks for one.
  `release/esosave-board-display-0.3.0.bin` (and `esosave-board-0.3.0.bin` for the plain one). **Compiled only:
  neither 0.2.0 nor 0.3.0 has been reported run on a board yet.**
- **0.20.26 (2026-12-21), three things he asked for once it worked:**
  - **The paperwork reader, by kind of paper.** `aiPapers` in the agency's row (`{ facesheet|pcs|strip: false }`; all
    read unless it says otherwise; owner only; Management, "AI paperwork: which papers are read", three ticks).
    `aiReads(kind)` is the reader's feature AND that kind's tick; `aiReadDoc` goes by it, and the Attach tip names only
    what is read. A kind taken off is treated as the whole reader being off is: attached, not read onto the form,
    still read when a narrative is made, for what it says (`aiPapersQuiet`).
  - **A monitor printout is not read once the vitals came from the monitor itself** ("a waste of tokens when they
    already have it"). `mon:<recordId>` is kept in the tablet's storage when an import had lines (cleared with the
    run); with it there, `aiReadDoc` gives the printout a report saying it was not read and asks the AI nothing, and
    `aiPapersQuiet` passes it over too. The printout is attached all the same.
  - **The monitor button on ESO's own Vitals page**, no Quick PCR needed: `layoutMonitor` puts "📡 Vitals from the
    monitor" just above ESO's own Add Vitals (same feature, same app check). `monitorStartEso` makes the same hop
    with `pendingScan.eso`; `scanPollNow` then takes it without opening the form and `monitorToRun` puts the lines
    straight onto the run as a template's entries go (`fillTemplate` with items only, each with its time). The
    run is read first (`runModels`): a minute the run already has a set of vitals for is left alone. What was put
    in is said in a notice. `monitorLines` is the one working-out of the lines, shared with the Quick PCR's
    `monitorPut`. (ESO has a "Monitor Import" button of its own on that page: that is ESO's cloud one, not this.)
- **It worked on his iPad with build 22 and the board (2026-12-21, "holy shit it worked")**: the made-up vitals went
  from the board, through the app, onto the Quick PCR. **Taking the nearest board is right** (his word): boards are
  not to be tied to trucks.
- **Board program 0.2.0 (2026-12-21): receiving.** `board/src/zmodem.h` is the receiving side of ZMODEM in plain C++
  (no Arduino in it). `board/tools/zrx_host.cpp` runs that same file on a computer against lrzsz's `sz` (apt has
  it here): whole files (his real ones, privately), both checks, escaped control characters, small windows, short
  pieces, and a byte damaged on the way at several places, all arrive byte for byte. `wantOnly`: once the first
  block is in (its length is in its own bytes 2..5), the sender is told to carry on from the END of the file
  (ZRPOS at its size, the request a receiver makes to resume), so it sends its "that is all" at once and calls it a
  success: `sz` finishes a 614 KB report after about 60 KB. A hex header's line end (CR LF) before its data has
  to be passed over (ZSINIT comes that way). `main.cpp` now starts old Bluetooth (BluetoothSerial, same name)
  before BLE, feeds what arrives to the receiver, keeps the first block in the flash (LittleFS `/newest.bin`, at most
  32 KB; the id counts up in Preferences) and hands THAT over BLE; until one has been received it still hands over
  the made-up one. INFO now says what it holds, how the last receive ended and the free memory.
  `release/esosave-board-0.2.0.bin`. **Compiled, not run on a board**: whether both Bluetooths start together on the
  chip, and how Tera Term's sender and the monitor's behave, is for him to find.
- **Not tried on a tablet or a board**: the Quick PCR side passes on the stand-in (a made-up transmission seeded as
  the app would leave it); the Swift was type-checked against stand-ins for Apple's frameworks only. Next: the build;
  he tries it with the board; then receiving (old Bluetooth serial + ZMODEM, from his laptop's Tera Term); then the
  monitor. Still to do before real use: pairing on the link, and tying a board to its truck.

## Monitor import: what was planned and learned before the boards came

The owner, 2026-12-17: "add this as a reminder for when I get the board, then we will tackle it
while I have the board, the tablet, the monitor in hand." Nothing is built. Do not start until he
says the boards are here (two ESP32-DevKitC-32E boards, ESP32-WROOM-32E module, 8 MB, USB-C,
ordered 2026-12-17, due 2026-12-20).

**The goal.** Vitals straight from the monitor (LIFEPAK 15 V2) into the Quick PCR, without Stryker's
LIFENET. Scanning the printout (Monitor Printout, read by the AI) stays as it is and is the fallback.

**What is known (from his tests and one file he sent).**
- An iPad pairs with the monitor but no app can receive from it: the monitor speaks only classic
  Bluetooth serial, which iPadOS gives apps no way to use (BLE, or Apple-certified accessories only).
- On his Windows laptop the monitor's transmit WAS received: a Bluetooth serial (COM) port, Tera
  Term, **ZMODEM receive**. So the monitor connects to a serial-port service on the receiving side
  and sends one file by ZMODEM (the file's name comes from the ZMODEM header). With nothing
  listening the monitor says "unable to transmit".
- The file is not encrypted or compressed. Little-endian. It is a run of blocks, each
  `[u16][u32 length of the block][u16]`, then sections. Section 0 is a table: after its 14-byte
  header, 10-byte entries `[u16 id][u32 length][u32 offset]`, the offset counted from one byte past
  the block's start. Every section is `[u16 id][u32 length][8 bytes]`, then records
  `[u8 tag][u16 length][value]` (records nest the same way), then a 2-byte check. A date-time is
  `[u16 year][month][day][hour][minute][second]`.
- Sections seen: 1 the device and the record (model, part and serial numbers, device name, start
  date and time, a record id of the start time and the serial); 919 software id; 920 the test log
  (User Test, the daily self-tests); 923 the event log (decoded below); 925 the vitals log, an entry every 30 seconds with its
  time (not decoded, not needed); 927 configuration and software versions; 924 where it was sent (BLUETOOTH).
- The first file he sent (a 7-minute power-on, nothing connected) has NO readings. It had no
  patient name or id in it. The owner: "No phi ever comes with". No file of his is in this repo
  and none may be (they carry the device's serial, and the later ones a real call's readings).
- **The vitals ARE decoded (2026-12-17, two files of one real call and its printed code summary:
  every line of the printout's event table matched).** They are in section 923, the event log,
  of the first block; section 925 was empty in the small file. Each record of 923 is
  `[u8 tag][u16 length]` then `[u16 index][u16 year][month][day][hour][minute][second][0]
  [u32 ticks since power on, 500 a second][u32 500000]` and then what the tag holds:
  - `0x14` power: one byte, 4 on, 3 off.
  - `0x12` a Vital Signs line (the monitor's own, every 5 minutes, and one with each NIBP and
    with Initial Rhythm): records inside it, `[u8 tag][u16 length][value]`: `0x01` heart rate
    `[u16 value][u8 valid]`; `0x02` SpO2 `[u16 SpO2][u16 pulse rate][u8 valid]`; `0xfc` the
    index of the event it came with (the NIBP record, the Initial Rhythm); `0x09` one byte and
    `0x0a` six, not named; `0x11` and `0x12`, `ff …` on this call: channels that were not in
    use, most likely EtCO2 and respirations, NOT yet told apart (needs a call with capnography).
    A value with valid 0 printed as `---`. `0x01` is absent while there is no ECG.
  - `0x1a` an NIBP reading: `[0]` then four of `[u16 value][u8 valid][0]`: systolic, diastolic,
    mean, pulse rate. A `0x12` with the same time follows it and points at it with `0xfc`.
  - `0x13` Initial Rhythm; `0x15` and, in the big file only, `0x02`: not named, not needed.
- **Two kinds of transmission.** The vitals-only report is one block of about 4 KB with all of
  the above: small enough to pass over BLE whole, in a second or two. The full report of the
  same call is about 600 KB in 79 blocks (the same event log, then section 925 and the
  waveforms): too much for BLE, and nothing the vitals need. So the crew sends the vitals-only
  report, or the board passes on only the first block.

**The plan he settled on.**
- A small board in each truck (the ESP32 above; it has both classic Bluetooth and BLE), powered
  from USB, no battery, no screen. Its one program does what Tera Term did: offers a Bluetooth
  serial port, receives the monitor's file by ZMODEM, keeps it (the newest 50 or so; oldest dropped
  first; ones the iPad has taken go before ones it has not), and offers it over BLE.
- The iPad pulls it: Safari cannot use Bluetooth, the ESO Save APP can. "Monitor import" in the
  Quick PCR; first try it through the native handler with nothing on screen (as the text reader
  runs); if iPadOS will not allow Bluetooth there, the same hop to the app and back as the
  scanner. ESO Save decodes the file (so a wrong reading is fixed in ESO Save, not on the boards),
  shows the readings to confirm, and they go to ESO as vitals do now. This needs an iPad build.
- Each board is told apart by the monitor's serial in the file / the board's name; which monitor
  rides on which truck is set once.

**Considered and set aside** (do not re-propose unless he asks): a cheap Android phone as the
receiver sending through the database (the RuralMed app, a receiver login with one page that never
logs out); Samsara's vehicle Wi-Fi (on for his fleet, 500 MB a month a gateway, and seven gateways
were already out of data from other devices on it); a $10 data SIM (1NCE); the iPad's hotspot (it
stops showing once the iPad leaves the truck). He chose the board because nothing on it updates,
logs out or needs a plan, and because the crews cannot troubleshoot and he cannot be there.

**When he says the boards are here, in this order.**
1. A transmission from a record WITH readings (on himself or a simulator, not a patient) and its
   CODE SUMMARY printout: map the vitals tags against the paper. If the readings are not in the
   file, stop: the board is not worth building.
2. The board's program. The ZMODEM receiving can be tested here first, against a standard sender
   (`sz`), with the protocol code kept separate from the Bluetooth code; only the Bluetooth link to
   the monitor is then untried. He loads it over USB (a driver may be asked for the first time).
3. Pair a board with a monitor (no screen: a fixed code), transmit, and see that the board has the
   file. NOT known: whether the monitor pairs with it and treats it as a place to transmit to.
4. The iPad side (BLE from the ESO Save app), then the decoding and the confirm screen.
None of this has been tried on a board or an iPad; every step above is a plan.

## Settings: locked or open

Every setting (`ALL_SETTINGS` / `SETTING_DEFS` in `extension/content.js`) is either **locked**
or **open**, and which is decided on the Management tab, kept as `locks` in the `__agency__` row.
A locked one is the agency's: its value lives in the agency row, goes to every tablet and is
greyed out for the crew; changed only by the agency owner (`ADMIN`) or a manager holding
`lockSettings`. An open one follows the ESO login through the `esosave_users` table. The default
locks (`DEFAULT_LOCKS`: retention, tab warm-up, call times, fax prompt, Not sent list, the
paperwork question before a lock, the CAD import gate) are what the agency had locked before the
switch existed; everything else starts open. `tplLocks`, `locks` and `managers` are always the
agency's (`AGENCY_ONLY`), never a person's and never a switch. `optOut` ("Don't use ESO Save") is
open: with it on, `off()` in both scripts gates everything (the card folds, no quick buttons, no
prompts, no scan, no outlines, and the app's requests pass straight through unrecorded). The agency row is written by merging
the named keys over what it holds (`pushAgency(keys)`), never wholesale.

The card's panel shows one view at a time (`panelView`: runs, unsent, settings, management); there
is no export and no push into a new run (a restore goes into the run that is open).

**Management** (`managementUi`, `onManagement`): the owner names managers from ESO's crew list
(`facilityTypes.crew`) with per-person permissions (`PERMS`: lockSettings, lockTemplates,
approveTemplates, deleteTemplates), kept as `managers` in the agency row; `can(perm)` gates every
use. Template approval: `esosave_templates.approved/approved_by/approved_at`
(`supabase/esosave_templates_approval.sql`); `tplSave` approves the saver's own when they hold
approveTemplates or the template is private; template field locks (`tplLocks`) are set only there
(`templateLocksBody`: every catalog field by tab, each item as a whole and its parts), never in the
editor, which only shows them; an unapproved shared template is the owner's to use, hidden from
others (`tplLoad`), the queue is `approved=is.false&share=neq.private`.

New features are released by the owner, not by a setting: `features` in the agency row
(`AGENCY_ONLY`, written only by the owner) holds `{ quickPcr, runTemplates }`, each off until
turned on under Management's New features; `featureOn(k)` is true for the owner and for a
manager with the `preview` permission whatever the switch says. Gate a new feature the same way
(add it to `FEATURES`) when the owner wants to try it before the crews have it.

**Before adding any new setting, ask the repo owner whether it is locked or open.** Do not guess.

## The person's row

`esosave_users` is keyed by the login name but carries `person_id` (ESO's agency person id);
the extension finds the row by id first and renames it when the login name changes. Templates
(`esosave_templates`, shares in `esosave_template_shares`) are owned by `owner_id`, that same
id. The Management API does run DDL now (the earlier refusals were the policy statements); the
SQL for these tables was applied from here.

## CAD import and New Record

`gateCad` asks the page (`pageAsk` → `cadInUse` in inject.js) whether the run number is on another
run: ESO's `PatientCareRecords/Search` over the number's own day ±1 (no status filter; if ESO
refuses that, the locked-runs filter as a fallback), every state, the open run excluded. A hit
blocks the import in the owner's words; a failed check blocks too (never guesses). `newRecordOff`
(agency-locked, default on) greys out and disables ESO's New Record button (`blockNewRecord`) for
everyone including the owner; the `newRecord` manager permission (`canNewRecord`, not implied by
being the owner) keeps it.

`run.incidentNumber` is set from the Incident view (`handleView`), from any saved EDIT of
`incident.response.incidentNumber` (`noteIncidentNumber`, called from `handleAutosave`), and from
a header re-read (`refreshHeader`) 600 ms after a non-GET record request whose tail matches
`/import|cad/i` (the CAD import path on real ESO is a guess from the mock; confirm on a real
import). `restoreInto` into a different run adds one held EDIT of the number when the Incident page
is wanted and no recorded batch already carries it.

## Templates

The field catalog comes from ESO's configuration bundle (`fieldConfigs`: address, fieldRef,
dataType, displayName, listRef) in `learnCatalog` (inject.js); `CATALOG_SKIP` names what is the
call's own and is never offered. A template body is `{ fields: { address: { r, t, v, l } }, items:
[{ root, kind, r, t, fields, findings }] }` and is written with the app's own ops (`templateOps`),
one autosave per tab. Item shapes (the ADD value each needs) were recorded from the app. The
assessment layout (`extension/assess-catalog.js`, `layout`: category → sections → locations with
their findings, `na` where a section's No Abnormalities / Not Assessed is written, `one` for
pick-one rows, `top` what ESO seeds Not Assessed) is taken from ESO's own Assessments code, not
PHI; findings are written per location exactly as ESO's screen writes them (recorded 2026-09-20).
ESO's retired `assessments.assessments` and `narrative.supportingSignsAndSymptoms` forms, the unit
capability / level of care (ESO sets them from the unit) and the protocol age category (from the
patient's age) are in `CATALOG_SKIP`: ESO refused each on its own (recorded 2026-09-20). A fill
that ESO refuses (400) is bisected (`saveOpsIsolating`), the refused ops named to the medic.

A template's description is `body.desc` and a run-made template's origin is `body.from`
(`{ record, xf, xi }`: the run, and the offered fields and item sources left out at Save); the
table has no columns for them, and `applyLocks` drops both (a fill does not need them), so
`saveEditor` puts them back after it. **Make a Template** (`makeTemplateFromRun`, content.js)
asks the page for every tab's model (`runModels` in inject.js, through `currentModel`), builds
the body with `bodyFromModels` (catalog fields read at their address; items from each root's
list, each with `src` = root:itemId so an update does not add it twice; no dates or times; no
typed values under `patient.`/`billing.`, `patientsOwn`), applies the locks and opens the
editor. An update (`tplOfRun` finds the template by `from.record`) only adds.

## Quick PCR

`openQuick` puts the template editor in quick mode (`ed.quick = { recordId, incident, step,
pick, ans, set, miss }`). `QPCR` is the interview: phases (the tabs, each a stretch of the call,
with an optional `show(ans)`) holding questions. A question is one of: bubbles (`opts`, `many`
for all that apply), one of ESO's fields (`field`: a fieldRef or `{ a: /address/ }`, with `top`
names for a long list), a kind of entry (`items`: a catalog root), or free text (`text`). `show`
decides the path; `set(v, ans)` returns `[fieldSpec, choiceName]` pairs that `quickAnswer`
resolves against the catalog (`quickField`, `quickValue`: by ESO's own names, never ids) and
writes into `ed.fields`, remembering in `set[qid]` what it wrote so a changed answer takes it
back, and in `miss[qid]` what this ESO lacks. Every answer re-runs `quickSettle`: all the `set`s
afresh, in the order asked, so one can depend on another (`onset` also writes the last known
well unless `lkw`, shown by `quickFoundLike`, is answered) and a later question's field wins.
A `field` question and a `set` must not both own one field. `whenSet` turns "so long before the
call" into an estimated time (`quickCallTime`: the dispatched time) or one of ESO's reasons.
`quickFieldPicked` fills, once and only where empty, what the main problem tells
(`IMPRESSION_PRE`). `quickPrune` clears questions the path no longer
reaches. `auto(ans, run)` answers a question from what is already known (it is then not shown,
`quickAutos`). The owner's rule of 2026-12-03: the form is filled during the call, a tab at a
time, so a question sits where its answer is known (`end` at the foot of the scene tab, never at
dispatch; the scene tab is always shown and its questions are a patient's, `withPatient`, `always`).
`pre(ans, run)` can offer an answer already picked, unlike `auto`, which is not shown (nothing
uses it now: the owner had the level of care offered from `crewLevel` and took it back, the
level of a call being what was done, not the crew's license). `quickAnswer` keeps the answers a cancel prunes aside (`qk.aside`)
and puts them back when the ending is changed to one with a patient. A `mins` question is a call
time asked as minutes after another (`[fromTime, toTime]`); a `crew` question is the run's crew
with `CREW_ROLES` as bubbles (`qk.roles`, in the draft). Both are the call's own, which the
template catalog leaves out: `learnCatalog` keeps their names in `catalog.own` (`times`: each
`incident.incidentTimes.*Time` / `*Date`; `roles`: `incident.crew.roleIds`), and
`quickOwnFields` adds them to the body as the form is sent (a time as ESO keeps it: the clock time
on 01/01/1890, its day in the date field; roles as multiselect adds at
`incident.crew.['<itemId>'].roleIds`, only those not on the run). A `mins` answer is minutes ("2") or, with nothing to count from yet, the time itself
("@13:48"); `quickMinsSet` refuses one past the end of its stretch (`minsEnd`) and
`quickMinsCheck` takes one out that has come to pass it. A crew member's `qk.roles` entry is the
whole set wanted, so a role on the run can be taken off (`del` on the field, a DELETE op in
`templateOps`); `fillTemplate` notes the times and roles it wrote on the run (`noteTimes`,
`noteListOps`). Neither has been confirmed against a real send. `quickPaint` does the colours and
runs again on every `input` and `change`. `quickToCad` puts the form away and shows the medic
ESO's CAD Import button; `layoutQpcr` keeps a Quick PCR button above it. `more: [key, label]` on a question draws a button that opens a follow-up
(the secondary complaint). Colours (`wireQuick`): `.done` green, `.need` red (ESO wants it),
`.todo` yellow, on `.qq` cards and `.qcard .tf` rows. ESO shows Level Of Service with No
Transport too (seen 2026-12-03), so it is no longer under the transport rule in `SHOW_WHEN`.
The Patient tab (0.15.58, `show: qPatient`) is a tab that is not a stretch of the call (no times
beside the tabs). Its own kinds of question: `line` (a typed box), `dob` (`ans.dob = {m, d, y}`,
`dobShow`/`dobDone`), `weight` (`ans.weight` with `ans.weightUnit`), `height` (`ans.height =
{ft, in}`). Name and date of birth are the patient's own (`own:` with `OWN_PATIENT`, written by
`quickOwnFields`, past the template catalog) and `priv` (never in `quickFacts`). Weight and
height are computed in `quickBody` (lb and kg both, total inches and cm, the two "is estimated"
fields always true: the owner's ruling). Real ids, from `facesheet.js`: sex 15359 Female, 15360
Male, 15361 Unknown; gender 314 Female, 313 Male. None of the Patient tab's writes has been
confirmed against a real send.
The owner's rulings of 2026-12-03 (second round): the onset is the last known well, one question
(since 0.15.62 neither is asked: see below); work related is never assumed (asked on the review);
the response urgency follows the kind of call (911, emergency transfer, mutual aid: Immediate; the
other transfers: Non-Immediate); an entry ESO wants is judged across the run (`quickEntryNeeded`:
one assessment anywhere frees the other stretch; vitals are wanted in a stretch until one stretch
has two). Seen in his capture of that day: ESO took the time at the
patient, the crew roles and the provided care level as written; it refused Level Of Service
(Basic Life Support, HTTP 400 "OTHER") on a refusal run, where it had taken the same value on a
transport, and took Advanced Life Support from its own button afterwards: not understood yet.
The owner's rulings of 2026-12-04. A time of something done during the call is asked by the part
of the call (`whenRows`: scene from the time at the patient, ride, destination; each only once its
start is on the run), as minutes into it fitted to the part (`minScale`; never minute 0, never
past the end), or the clock time (`whenStamp`, `whenRowOf`); `quickWhen` draws it for a datetime
field of the form (`data-wfield`, over a hidden `data-in`), for an entry (`data-witem`, beside its
own time box) and for a `when:` question (`data-walert`: the STEMI alert's time, `ans.stemiAt`).
No time is assumed (the exam time is no longer pre-filled); with a time, only its part is drawn.
An alert's Flowchart entry takes the time of its question (`alertAt`). An entry moves to the tab
of the part its time is in (`it.ph`), by a tap, or by a typed time when that part's end is known.
The minutes of `atPatient` and `xfer` are fitted the same way (`quickMinsOpts`). The ending is
Transported ALS / Transported BLS / refused / canceled (`end`: `als`, `bls`; `qWent`): it writes
Level Of Service and Provided Care Level, there is no `level` question, and a refusal writes
neither (so the refused Level Of Service write above no longer happens). `condition` is on the
review under the final acuity and follows the two acuities (`quickCondition`, `ans.condAuto`
marks a value the rule put there; the same acuity twice leaves it to the medic). Requested By and
First EMS Unit on Scene are on the dispatch tab. Advance directives are at
`patient.contact.advanceDirectivesMultiIds` (ref `PATIENTADVANCEDIRECTIVESMULTIIDS`, required by
ESO's validation with a patient; seen in his capture): `CATALOG_SKIP` lets that one field of
`patient.contact` through. The Quick PCR button above CAD Import shows only on the open run's own
pages (`inRunPage`: ESO's address is `#/pcr/<recordId>/...`; its list of records has a CAD Import
button too). A draft is `v: 5`.
The owner's rulings of 2026-12-04 (second round). A list of sentences to tap is a `pl:` question
(`NECESSITY`, `NARR`: `[key, sentence]`, key words marked `**so**`, drawn by `kwHtml`; the answer
is `{ p: [keys], t: typed }`; `qk.plOpen` is the one that is open). `NARR.ride` and `NARR.drop`
are the owner's own sentences, read off a picture of his PCR software (rmedems.com; the top of
his transport list was off the picture); `NARR.toScene` and `NARR.scene` are ours until his are in
hand. `NECESSITY.transfer` is the thirteen items of Illinois' HFS 2270 (R-08-24, read from the
form the owner sent), each `[key, sentence, short name]`; `NECESSITY.e911` is our wording. The AI parts are `need` and `keep` (not pruned when put away by
`aiOff`, a `check:` question); nothing blocks Send to ESO. On a transfer the picks are written to `billing.transport.justificationForTransfer`
(`quickJustification`: short names, comma between, ESO's limit of 255 kept; the owner means to
add what the PCS itself says once the AI reads it) and `ifReason` asks ESO's Interfacility
Transfer or Medical Transport Reason (`QUICK_SHORT` gives a list's bubbles shorter words). ESO
marked both Required on his transfer (capture of 2026-12-04). `billing.medicalNecessities`
(`multiselectWithData`) is still never written.
The review no longer lists the answers (`quickFacts` is still kept in the draft). `under:` on a
field question draws a second field beneath it in the same card (the duration and its unit).
`VITAL_READ` is what a copied vital drops. Only `AI_NUDGE` boxes carry a hint.
The owner's rulings of 2026-12-04 (third round), for every treatment's form: `LIST_TOPS` (by
list key; a top may be a RegExp, the fluids' real names not having been seen) and the fill in
`quickBubbles` (an entry's list never shows More alone); `quickSided` (a list with four or more
"X-Left"/"X-Right" choices: the side, then the place, `SITE_TOPS`; state in `it.ui.side`);
`TREAT_UNITS` beside a number's name; a stop time's Continuous (`it.ui.cont`, nothing written)
and day-of-call button (`callDay`); Not performed and Prior to arrival as taps in the head of
`quickTreatBody` (`data-tflag`; `pertinentNegative` true leaves only `pertinentNegativeReasons`
and the comments and drops the other fields; `priorToArrival` true swaps the time block for
`quickPtaBlock`: `it.ui.ptaD` days before the call, `it.ui.ptaT` four digits, `quickPtaSet`).
`it.ui` is the form's own and is stripped wherever an entry leaves it. In the page world a
treatment's fluids are a list of its own found the other way round (`SL.FLUIDIVTHERAPY`,
`TREAT_OWN`), and the reasons a treatment was not performed are `SL.PROCEDUREREASONNOTPERFORMED`
/ `SL.MEDICATIONREASONNOTPERFORMED` (`TREAT_LISTS`). None of the three writes (fluid, not
performed with its reasons, prior to arrival) has been seen accepted by real ESO. The onset and
the last known well are no longer asked: `quickSettle` derives both from the duration and its
unit (owned as `qk.set.duration`), and a typed box of the form now settles too.
Allergies start with No known allergies and `ALLERGY_TOPS` (RegExps: ESO's 1145 names have not
been seen; a capture now lists the names of a list of up to 1500). History, allergies and home
medications already rank by use like every list (`quickPicked` on a list pick).
The owner's rulings of 2026-12-04 (fourth round). `quickMust` is what must be answered whatever
ESO's validation says (drawn `need` like it): `reqBy` and `firstUnit` always; the scene tab and
the Patient tab once `sceneStarted()`; the transport and destination tabs and five of the
review's questions once `qWent`. Entries keep `quickEntryNeeded` (vitals: until the run has two
sets, wherever taken; `d:vital` is a `need` entry now). `noContact` is a `flag:` question (one
tap, not counted): with it `qPatient` is false and `end` offers `NO_PATIENT` only (`noFound`,
`noContact` are ESO's No Patient Found / No Patient Contact unit dispositions); it shares the
ending's keep-aside of the patient's answers. `nar:nopt` (`NARR.noPatient`, ours) stands in for
`nar:scene`. `toStretcher`/`toAmbulance` follow `end`, shown by `qWent`. A `dob` question with
`days` and `dateField` (the injury's day; ESO keeps no time for it) offers the day of the call
and the day before, and is written by `quickSettle`.
Seen on real ESO, 2026-12-04 (his captures of a send): ESO refuses Transport Method, Transport
Mode, its lights and sirens use and Level Of Service on a run with no disposition yet (HTTP 400
"OTHER"), and its own field order puts them ahead of the four disposition fields: `templateOps`
now ranks those four first (`FIRST`). This is also why Level Of Service was refused on the
refusal run. ESO works out for itself, and refuses to be given, the weight in kilograms
(`weightKg`; pounds are taken), the height's feet and inches (`heightFtComponent`,
`heightInComponent`; total inches and centimetres are taken) and the LAMS stroke score: none is
written any more. The mock ESO answers the same way.
The owner's rulings of that evening: a `when:` question (the stroke exam with `whenField`, the
STEMI alert) always shows every part of the call (`whenRows(true)`); its answer is `{ k, m }`
(minutes into a part) or `{ at }` (a clock time), `whenMs` makes the moment once the part's start
is on the run, `quickSettle` writes the field then, `quickWhenSync` moves the alert's entry, and
both run again when the call's times change. Entries (vitals, assessments, treatments) still
offer only the parts whose start is known. The arrest is a `clock:` question (`{ d, t }`, the day
of the call unless the day before; `clockField`). `quickFieldPicked` adds the trauma alert when
Medical/Trauma is picked as a trauma on an injured patient. `histFrom` is
`patient.medicalHistoryObtainedFrom`. `quickProtocolAges` writes each protocol's
`ageCategoryId` (Adult Only / Pediatric Only; General is never used). That only reaches a
protocol while it is unsent, so since 0.15.75 `quickSend` also passes `protocolAge` (the list
id, from `quickProtocolAge`) to `fillTemplate`, which reads the Narrative view after the fill
and EDITs `…protocolsUsed.items.['<itemId>'].ageCategoryId` (ref `PROTOCOLSUSEDAGECATEGORYID`)
on every protocol of the run that has another value or none (one sent before the feature, or
added on ESO's page: the owner's report of 2026-12-07). The symptoms-resolved
answer is written to FAST and to LAMS (`qk.set.lamsResolved`).
The patient's address (0.15.65): `addr`, `apt` (`optional`: never a must), `zip` (a `zip:`
question, `ans.zip`, `ans.place`). ESO's places for a zip come from `GET /placesSearch?zip=`
(the page world's `places` action, `quickPlaces`); a zip can lie in several counties (62401 has
four places), so only a single place is taken unasked (`placePick`): among several, only the one
an address that came from somewhere else names (`ans.placeHint`: the scene's place or county, a
facesheet's city; a zip typed on the pad drops the hint). **Copy from scene** (`quickSceneCopy`,
the page world's `sceneAddress` action: `scene.predefinedAddress` / `scene.manualAddress` of the
Incident view; both handed over where both are filled, and then the medic picks) fills `addr`,
`apt` and the zip through `quickSetZip`. The place is written as the app writes it
(`patient.contact.address.placeId`, scope none, after the patient tab; `fillTemplate`'s `place`),
with the street, zip, city and state as own fields. Picks are counted under `*|ZIP:<zip>`.
ESO's Unable to obtain for the patient's own fields: `uto:` on a question names the field
(`utoDef`: the catalog's, or `catalog.own.uto` for the names and the address, which a template
never carries), `ans['uto:<id>']` is the reason, written by `quickOwnFields`. ESO has none for
the date of birth, gender, height, ethnicity or advance directives. Not seen accepted by real
ESO yet.
Per-person features (0.15.66): `features.people[<feature>][<person id>] = { on, name }` in the
agency row, written only by the owner from Management (`feat-on`, `feat-off`, `feat-clear`); it
is part of the owner-only New features switch, not a setting of its own, and `featureOn` puts it
ahead of the switch for everyone (the owner always has every feature). The owner asked for it in
those words on 2026-12-05.
Test call (the owner only, `isAdmin()`): `TEST_CALLS` are `[key, name, path answers, particular
choices]`; `quickTestFill` clears the form (sent entries stay) and answers every question the
path reaches, pass after pass, with `TEST_DEFAULT` or the first likely choice; `qk.test` marks
the draft, and after a send `quickTestReport` keeps `{ refused, wants }` (what ESO refused, and
`valIssues` three seconds later) in the draft as `testReport`, shown on the review. It never
opens a run, pulls CAD or sends by itself, and it writes to whatever run is open: runs kept for
testing only. The baseline (`qpcrTestBase` in local storage, `pushBaseline`) is the restore of
a recorded run into the open one (`restoreInto` with `hand`): only batches not marked
`synthetic`, without the incident number.
The alerts (`alerts`, `ALERTS`, `alertPick`; the owner's design, from the chart he built
elsewhere): each alert opens its own `field` questions (`hasAlert`). A stroke is picked by region
because the regions' protocols differ (3 and 6: FAST, then LAMS when `fastPositive`; 4: FAST-ED;
the owner turned those three form tiles on in ESO's admin, 2026-12-03, where a form's fields and
the form itself are switched on in two different places). `lamsScore` and the LAMS time are
worked out in `quickBody`; `quickAlertsChanged` puts the alert's own Flowchart entry in
(`ALERT_TREAT`, marked `alert`, taken out with the alert while unsent) and offers the exam's time
(`sceneMoment`). ESO's CPR, ACS and trauma triage forms are not turned on for this agency, so an
arrest, a STEMI and a trauma open only what its Narrative tab and Flowchart hold; do not write to
a form whose tile is not on. "None of these" writes only the arrest time as Not Indicated.
An entry question (`E(id, root, need)`, `q.entry`) asks for a kind of entry in the flow of its
phase (the owner's rule: in the flow, not buttons above it, so none is forgotten):
`quickEntryCard` draws a list (`LISTED`) as bubbles on the page, and a vital, assessment or
treatment as its chips and one add button (`quickAddLabel`, the owner's wording: "Add a vital",
"Add another vital during this period", "Add a treatment to this time period"); `need` outlines
it and counts it toward the tab until there is one (`quickEntries`). Times are 24-hour on this
form: an entry's time is a text box (`hm24`), a date+time field a date and a 24-hour time
(`data-dt24`), never the browser's AM/PM time box. An entry
opens in its own window (`ed.quick.modal = { item }`, or `{ choose: root }` to offer a copy of an
earlier vital or treatment, `COPYABLE`), is one chip on the tab, and is dropped on close when
empty (`quickEmpty`). A phase's `times` are the two of ESO's incident times shown beside the tabs.
Entries carry `ph` (the tab they were entered under) and `at` (their time, which
`templateOps` writes instead of now; `quickDefaultAt`: now while the stretch is open, null once
it has ended, when `quickTimeOptions` offers times across it and `stampFor` puts the chosen
clock time on the stretch's own day, from `run.dates`). In the form `inputFor` is
`quickInputFor`: `quickBubbles` gives a list of `BUBBLES` (12) or fewer as all bubbles, a longer
one as its most likely (`quickRank`, below; its `*` starting list is `quickTopNames`: the quick
buttons' `CHIP_GROUPS` / `SINGLE_ROWS`, `TREAT_TOPS`, `SIGN_TOPS`, `PROTOCOL_TOPS`, found loosely
by `quickTopFind`, since they only choose which of ESO's real choices show) plus More; a
medication's measures and routes are all bubbles (`ed.quick.more`, `quickMoreTarget`); `quickShort` is a
bubble's words (the quick buttons' short names, the bracketed abbreviation of a measure or
route); a number has its pad on one row beside its box (`.nrow`, `.tf.num`); a boolean is two
bubbles. History, allergies, home medications, signs and protocols are `LISTED`: bubbles, each
pick an entry (`quickListToggle`; a sign takes its category from the list entry's parent and
the first is the primary one: not yet confirmed against real ESO). Two short questions share a
row (`.qq.half` in `.qgrid`). ESO's own required list for a run (its validation summary,
captured 2026-12-01) is what the questions were checked against; still not on the form: the
patient's name, birth date, sex, gender, race and weight, advance directives, the scene's
location type, the destination, crew roles, mileage and the signatures. `quickVitalBody` lays
a vital out (`VITAL_DEPS`, `GCS_ROWS`, `pnPartner` for where an Unable to obtain belongs);
`quickHides` takes off what the answers rule out. The form does not drive ESO's CAD Import (it did, and was dropped 2026-12-03 at the owner's
word: it jumped in and out and raised the notice twice, and he would rather not test that on
Safari again and again); `quickTimes` says "(Pull CAD to update times)" above a stretch missing a
time, and the times follow ESO's as they change. `quickValidation` asks the page for ESO's validation issues (`valIssues`);
unanswered questions and entry fields it names are outlined (`.need`). Since 0.15.76: the
count on a tab (`quickTabs`) is of what is answered and what is red (`quickMust`, a needed
entry, or an error of ESO's on the question's field), so a question that is neither (the
apartment) is never counted as left to do (the owner, 2026-12-07); ESO's issues on an entry
already on the run (`ids` set: a time "Out of Sequence", something an entry lacks) are kept as
`qk.valRows` and listed under "ESO still wants" by kind with each entry's time
(`issueWhen` in inject.js finds the entry by its id in the tab as last read, and
`valIssuesFor` reads the tab first where the entry is not in it); and inject posts `valNew`
when ESO's validation of a run changes, so an open form takes it in (drawn only on the review,
never under a finger that is typing). A vital's fifteen
Unable-to-obtain fields are `VITAL_PN` (`vitals.vitalSigns.<name>PertinentNegativeId`, refs
`VITALS<NAME>PERTINENTNEGATIVEID`, beside the groups and not under them; from ESO's own Unable to
Obtain shelf, captured 2026-12-01): each is drawn after the field it stands in for, and
`quickUtoAll` is the shelf's Mark All. A PN is drawn as one UTO button (`data-utobtn`, reasons
on a tap, `modal.utoOpen`) and dropped as soon as its field has a value. ESO's field list gives
`constraints` as `{ numberRange: { max, min, precision }, regex: { pattern }, length: { max } }`
(`f.c`; `quickLimit`, `limitOk` hold the pad and typing to them; `OWN_LIMITS` where ESO gives
none, the pain scale). `vitalNeeds` is what ESO's validation summary asked of a vital (captured
2026-12-01: AVPU, GCS selection, respiration rate; with one pressure the other and the method;
also "Additional Vitals Set required" on the run). `quickOrdinary` / `quickGcs15` set the usual
findings by ESO's own names. A treatment's 241 fields are flat in the field list and most of
its choice fields carry no list. ESO's treatment list (`UDL.FLOWCHARTTREATMENTREGISTRY`, seen
2026-12-02) says of each treatment its Flowchart category (`treatmentCategory`: Airway, Critical
Care, Defib/Cardio, IV Therapy, Medication, Other), whether the agency uses it
(`isAgencyActive`) and a true/false for each field its form shows; `learnCatalog` keeps these on
the list entry as `cat`, `off` and `ff`, and `ls` (the procedure's own site, size and device
lists, found by its name: `treatOwnLists`, SL.IVTHERAPYSITE). `treatList` gives the General
box's listless choice fields their lists: `l` the general one, `lm` a medication's, `la` an
airway procedure's (SL.GENERALPATIENTRESPONSE / SL.MEDICATIONSPATIENTRESPONSE and so on);
`treatField` picks the one for the treatment at hand wherever the field is drawn or set
(`fieldRow`, `fieldDef`). Which list ESO's screen really uses per kind, and that site/size/device
hold the list item's id, are read from list names, not yet from a saved run: confirm from a
capture. `quickTreatBody` offers the twelve most likely for the kind of call (`quickRank`, `TREAT_MOST`) and `treatCats`,
then the `ff` fields (`TREAT_FIRST` of them, the rest under `TREAT_GROUPS`; `TREAT_FORMS` when a
list was learned before `ff`), then `TREAT_GENERAL`; leaves out choice fields without a list
(`tappable`); offers the run's crew for `provider` (`runCrew`: a crew row's `itemId` is the
value; ESO's crew row has no name, only `personnelId`, so the name comes from the agency's
people in `facilityTypes.crew`; defaulting to the login by that id). A new treatment starts
blank (the owner's rule: nothing carried over from the last one; Copy does that). Most likely first
(the owner's design, 2026-12-03): `quickPicked` counts a pick under each situation it was made in
(`quickCtx`: `t:<kind of call>`, mutual aid as 911; `e:<dispatched as>` for the main problem;
`p:<main problem>` for signs and protocols; `m:<treatment>` for a measure or route; always `*`)
into `quickUse.delta` (storage `qpcrRank`); `usePush` adds the delta to the person's own row
`__use__:<person id>` in the settings table (`{ v: 2, c: { "<situation>|<list>": { id: n } } }`;
rows of another shape are ignored), `usePull` sums everyone's rows into `base` at a login and when
the form opens. `quickRank` orders a list's choices: for each situation, nearest first, the
counts plus the starting list's head start (`SEEDS` for a situation, the quick buttons' names for
`*`; 0.9 × places from the end, so the last is worth less than one pick), then the next
situation fills the gaps. It reads `quickUse.snap`, taken as the form opens (`useSnap`), so the
order never moves while the form is in use. No pinning (the owner: a pinned button that is not the
most used is a slower list). The 911 starting list of treatments is a draft from the owner's
first-line medications; the transfer ones are a short guess. The names in `SEEDS`, `SIGN_TOPS` and
`PROTOCOL_TOPS` are ESO's own, checked against the agency's lists as captured 2026-12-03 (a
capture carries every list's names); that capture also showed every sign naming its category
(440 of 440), all 220 medications marked active (ESO's flag does not narrow them to what the
trucks carry), and the category `Defib/Cardio/Pace` where the Flowchart button reads Defib/Cardio
(`CAT_NAME`). `S.bundleShape` (in a
capture's `pageSide`) records the configuration bundle's top-level keys and raw registry
entries, to learn how ESO ties a treatment to its fields and lists. The owner's rule for this form: fewer questions, less on
the page, no scrolling where it can be helped; ask nothing that is known or does not apply. Locks are not applied there (`lockedHere`). The draft is
`qpcr:<recordId>` (`v: 3`, with `facts` from `quickFacts`, the narrative's inputs; saved after
every change; removed with its run, or after 30 days). `quickSend` posts the same `fillTemplate`
action a template fill does (`tplFilling.quick` set), and `quickSent` marks the draft's items
`sent` once the fill reports ok. The owner's design: yes/no or bubbles, tabs by time, and an AI
layer still to come that asks for what is missing and writes the narrative from the facts,
through a relay that holds the key (nothing of a run goes to it until that is built and he has
the agreements in place). Choice names in `set` are ESO's as recorded in the quick buttons
(`DISPOSITIONS`, `AUTO`, `SINGLE_ROWS`); confirm new ones from a capture, do not guess.

## Quick buttons go through ESO's own controls

A quick button sets a field the way a finger would: ESO's quick-picks, its list shelf (`openPicker`,
`pickRow`, `toggleMulti`), and for a date+time its combo shelf (`sameAsLkwUi`: the time and the
date typed into its masked boxes, `typeInto`, then OK). ESO then saves,
draws and validates on its own. Only the copies (vital, treatment, assessment) and a template fill
write the app's own autosave ops (`sendSynthetic`), and those re-read the tab afterwards
(`reloadTab`, which restores the scroll position).

## Data that may leave the device

A support capture (toolbar popup, `captureTab` in background.js, `snapshotHtml` and the
`capture` message in content.js, `captureState`/`noteRequest` in inject.js) is a file saved on the
computer, handed over by the person; it leaves out signature images, each run's cached `views`
and the session token (`S.xsrf`), and keeps request and response text only for refusals and
errors. When debugging something on ESO's page, ask for a capture rather than outer HTML.
A Quick PCR draft is run data and stays on the device. A template made from a run is saved to
the templates table only when the medic presses Save, after the review screen.
Only the open settings go to the table (`supabase/esosave_users.sql`), among them, since 0.15.70, a
person's own saved signature (`signature`: the owner's ruling of 2026-12-06, made after being told
the table is read with the key every copy of the extension carries; do not move it without asking),
and the `__use__:` rows
(counts of which list choices are picked in the Quick PCR, by person: no run, no patient; the
owner asked for these to be the agency's, 2026-12-02); which runs a login may see
is decided on the tablet from each run's crew list. Recorded runs, signature images, field definitions, the emailed
map and the Not sent list never do. The Supabase Management token lives in `.env.local`
(gitignored) and is never committed; the anon key in `content.js` is public by design.

## The facesheet reader

`extension/facesheet.js` (a UMD file: the `ESOSAVE_FACESHEET` global for the content script, a
module for the app; `scripts/build.mjs` copies it to `ios-app/facesheet.js`) holds
`parseFacesheet`/`facesheetPlan`. The text reader (`enum OCR`, Swift) lives twice, identical: in
the Safari handler (`ocr`: a picture in, its text out, asked by the Quick PCR for a facesheet it
has just kept) and in the app's local Expo module `ios-app/modules/esosave-ocr`
(`EsosaveOcr.read(base64)`, the app's old check-and-retake screen, no longer reached). Two reads
per page (plain, then corrected with the labels as custom words) joined in that order; never
fuzzy label matching (the owner's rule). In the Quick PCR the plan's ops become answers
(`attFacesheetApply`: names, DOB, sex, gender, race, ethnicity, address, zip), and what the form
has no question for (middle name, SSN, phones) is kept as `qk.fsExtra` (in the draft) and sent
with `fillTemplate`'s `extra` (one `saveOps` on the patient scope), then cleared.

## The AI (0.15.77)

The owner's design (talked through 2026-10-28 to 2026-12-07; he has a BAA with OpenAI). Feature
`ai` in `FEATURES` (off for crews until he turns it on; the owner always has it). Everything
goes through one function on the agency's Supabase project, `esosave-ai`
(`supabase/functions/esosave-ai/index.ts` in this repo is its source; `AI_FN`; called with the
anon key like the tables). It holds `OPENAI_API_KEY` (a secret already on that project, used by
the website's own `generate-narrative`). **The key is never in the extension and never in this
repo.** The model is a constant in the function (`MODEL`). The function logs nothing of a run.

- Phases: `analyze` (questions, each with `quickAnswers`), `generate` (the narrative), `check`
  (nine judgments), `read` (a piece of paperwork: `kind` facesheet / pcs / strip, `pages` as
  data URLs, `lists`). The prompts are in the function: the owner's D-CHART-MS sheet word for
  word in meaning (`DCHARTMS`), his Medicare necessity list, and his rules: the headings are
  literally `D:` `A:` `C:` `H:` `A:` `Rx:` `T:` `M:` `S:`; prose, not a recital of vitals and
  data ("the narrative [should] make sense and be well written rather than just full of vitals
  and data"); never invent. Change a rule there, redeploy, and say so in the README.
- `aiSummary()` is what the first three phases are given: the run's times, crew, the age (worked
  out here), `quickFacts()` (which never has a `priv` question: name, date of birth, address,
  zip), every entry in full with its time, the AI boxes and necessity picks, what paperwork is
  attached and what it said (`qk.ai.docs[].says`). Keep identifiers out of it: the test checks.
- **The flow since 0.15.81** (the owner, 2026-12-07; it replaces the three separate buttons).
  `aiPre(src)` is "Check PCR before Narrative": `src.validate()` (ESO's validation asked
  afresh: `valIssues` with `fresh`, which runs `validateRun(run, true)` even with the
  highlight setting off), `aiKnown` (call log, ESO, paperwork), `aiPapersQuiet`, then `check`
  (no narrative; its `consistency` line dropped) and `analyze` together. `aiGen(src)` is
  "Generate narrative": refused while `src.validate()` returns anything (the narrative's own
  "Required" is left out: `quickWants(['CHIEFNARRATIVE'])`); then `generate`, then `check`
  again with the narrative, and `aiStoreChecks` (the billers' row is made here, not before).
  The AI's own "fix" lines never hold the narrative back: only ESO's validation does (ours to
  decide; the owner said "no validation errors"). `aiPanelHtml` / `aiPanelWire` draw the same
  panel for both sources: `aiSrcQuick()` (the form: `aiSummary`, the form's narrative field)
  and `aiSrcEso(st)` (regular ESO: `aiRunSummary` from `runModels` + `bodyFromModels`, which
  leaves out what is typed on the Patient and Billing pages; the narrative is typed into ESO's
  own textarea with an `input` event and saved by ESO's OK). ESO's narrative box is a shelf,
  `<narrative-entry-shelf35ai>` (capture of 2026-12-07; matched by the tag's start), with ESO's
  own disabled "Generate Narrative" in it; our button sits left of its OK (`layoutAiEso`), and
  the panel is a window over it (`aiEsoWin`).
- **Since 0.15.82 the AI always reads the run as ESO has it**, from either place (the owner's
  screenshot of 2026-12-07: the form's check asked for signatures that were in ESO). Both
  sources build `aiRunSummary(r, recordId, notes, docs)` from `runModels`; the Quick PCR adds
  only its notes (`aiNotesForm`; from ESO's box, `aiNotesDraft` reads them out of the run's
  draft), and its card says "Send to ESO first" until `qk.sentAt` (a send closes the form).
  `aiSignatures` walks the Signatures tab's own data (ESO's field list does not describe the
  signature blocks; their shape has never been captured, so it is walked generically: a block
  with a `strokes` child is SIGNED or not; strings whose key looks like a name, title,
  relationship, reason, comment, witness or facility are passed on; an id that is a crew row
  becomes the crew member; the patient's own name becomes "the patient"). **Check it against a
  capture of a signed run's Signatures view when there is one.**
- **ESO's "Confirmation of review" for AI narratives is left alone (the owner's decision,
  2026-12-09).** ESO shows a provider pick and a signature, and adds "This narrative was
  generated with the assistance of AI", only when ITS OWN generator ran in the narrative box
  (`ranAutoGenerateNarrative` in its page; the data has `narrative.narrative.aiNarrativeProviderId`,
  `aiNarrativeProviderSignature` and `aiGeneratedNarrativeStatus`). Ours is typed into the box,
  so none of it appears. The owner does not want the disclosure sentence (crews erase it, and
  it sours a reviewer), and chose to add no confirmation step and to write none of those
  fields. Do not add either, and do not raise it again unless he does. Whether any rule
  requires an attestation was not established here: he was told that is a question for his
  compliance contact.
- **0.20.24: a vital shows what ESO itself still requires of that vital** (the owner: a 12-lead read off the
  monitor made a vital with no blood pressure; "it looks like eso requires them… but on the vitals on the quick pcr
  it turns blue and isn't requiring them"). `vitalNeeds` only knew a fixed list (AVPU, Glasgow, respirations, and a
  pressure's other half). It now also takes, for a vital that is on the run, every field ESO's own validation
  says that row requires (`qk.valRows`, which now carry the row's ids and the reason; only "Required" ones, never
  the time), unless it has been put in here since or its group is marked Unable to obtain. The page side gives
  each issue's rows by ESO's ids AND by the ids the entries were sent under (`rowIds`, from the run's `keyMap`):
  the form knows an entry it just sent only by the id it sent. The feed is redrawn when what ESO wants of a row
  changes. So nothing is guessed about what ESO requires of a 12-lead: ESO says, per vital. NOT seen on real ESO:
  which fields it names for such a vital is not known here (the stand-in was told to require a pressure).
- **0.20.23: "Attaching… Page 3 of 3" no longer stays over ESO's page** (the owner's iPad: "this is never ending.
  However, when i refresh the page, the attachments are all there"). With sending by itself on, shutting the form
  (or leaving its Attach page) sends the paperwork in the background (`quickAttAuto`). That went through
  `quickAttSend`, which marks the send as the crew's own (`attFore`), so each page's progress put the message over
  the page; but only the pressed Send takes it down when done, and the background one never did. Now
  `quickAttSend(recordId, quiet)`: the background send puts nothing over the page. The pages were always going
  onto the run. A new test (scanned pages, the form shut) failed on the left-over message before the fix.
- **The iPad app, 2026-12-18 (no extension change): no reading in the app, and the way back in big letters.** The
  owner: "the scanner is reading the facesheet with apple, then the ai reads it when you go back, we do not want
  the apple part anymore as the ai is significantly better", and "in big letters and an arrow pointing up to where
  you go back into safari". `ios-app/App.js` no longer reads a facesheet (no `esosave-ocr`, no `facesheet.js`, no
  "Read from the facesheet" screen, no combine): every paper is scanned and handed over the same way. The callout
  under iOS's "◀ Safari" link is now `Corner`: an arrow drawn from views (the old one was the character ⬉, which
  may not be in the iPad's font), bobbing, with "TAP ◀ Safari UP HERE" at 38 pt beside it, on every end screen.
  Checked only by bundling the app (`npx expo export --platform ios`) and a drawn mock: not seen on an iPad.
  LEFT AS IT WAS: in the extension, with the `aiPaper` feature off, a facesheet is still read by the app's text
  reader through the native `ocr` message (`attReadFacesheet`); with it on, only the AI reads.
- **0.20.22: a person's signature (and every setting of theirs) stays in the table** (the owner: his signature
  "stays in chrome but when i look in safari it was gone… why is it just browser based?"). It is not browser
  based: it is in his row. Two things were wrong. **(1) It was wiped.** The list's search bar reads the login off
  ESO's page (`listWhoEl`) and calls `syncUser` before any run has told the tablet the person's id (the page side
  only learns the id from a run's own answer). `syncUser` checked the signature against that unknown id, emptied
  it, and wrote the emptied settings to the row: opening ESO on its records list took the signature out of the
  table (the new test did exactly that before the fix). **(2) A tablet wrote its whole copy over the row** on any
  change, so one open since the morning undid what another saved at noon. Now `reconcile` does both jobs
  (`syncUser` and `pushUser` call it, one at a time): the row is read, what was changed here since the two last
  agreed (`syncBase`, kept in the tablet's storage with whose it is, so a change made just before a reload is still one after it) is laid over it, the result is kept here and written only if it
  differs from the row. The signature is checked against the id the tablet knows or, failing that, the row's own,
  and is never dropped for want of an id. **Rule: nothing of a person's is ever written to their row without the
  row being read first.**
- **0.20.21: the guides' pictures on the iPad, the real cause** (the owner, on build 21: "pics still are not
  showing in the how to"). Build 21's own bundle was opened: **the iPad build has no folders.** Xcode puts every
  file of `ios-app/targets/esosave/assets` at the top of the extension's bundle (the folder does not exist yet when
  the project is generated, so no sub-folder is kept as one), so `help/vit-feed.jpg` was `vit-feed.jpg` and
  `icons/icon48.png` was `icon48.png`: the pictures, the icons and the folded card's logo were all looked for where
  they were not. The canvases of 0.20.11 were not the cure (whether ESO's page also stops extension `<img>`s in
  Safari was never shown; canvases stay). Now `scripts/build.mjs` makes the Safari build flat on purpose
  (`flatten`: files moved up, the manifest's icons and resources renamed to match), `test-inline` is flat too so
  the suite runs that layout (the How to use test failed on it before the fix), the background looks for a picture
  in `help/` and then at the top, and the logo falls back the same way (`logoFlat`). **Rule: never count on a
  folder inside the iPad build.** Not seen on the iPad yet (needs a build).
- **0.20.20: the greyed-out New Record button is dead on the iPad too** (the owner: greyed out on both, but on
  Safari a tap still started a run, "which defeats the whole point"). `blockNewRecord` only set `disabled`, which
  stops a click; on a tablet ESO's page answers the touch itself and a disabled button still gets touches. Now
  every part of a tap (touch, pointer, mouse, click) aimed at a `[data-esosave-blocked]` button is stopped at the
  window, in the capture phase, before the page hears it. The stand-in's New Record now answers `touchend` as a
  tap, as a tablet page does; the test failed on that before the fix. Not seen on the iPad yet (needs a build).
- **The whole suite, 2026-12-17, at 0.20.19, and iPad build 21** (asked for with the build). 95 of 96 on both
  builds; the one failure, on both, was the Billing test's new copy check, a slip of the test: in a whole run an
  earlier test's run is also "not in the call log", and the check pressed the first number of that line. It now
  presses its own run's number, and passes with that earlier test before it. Nothing of the extension was wrong.
  Build 21 (0.20.19) was made and sent to Apple from here, the way the owner's other app goes: in `ios-app/`,
  `npx eas-cli build --platform ios --profile production --non-interactive --no-wait`, then
  `npx eas-cli submit --platform ios --id <build id> --profile production --non-interactive --no-wait`, with the
  owner's Expo token in `EXPO_TOKEN` (his, kept outside this repo: never written here). `ios-app/eas.json` names the
  App Store Connect app so the submit asks nothing. Build and submit only when he says so, each time.
- **0.20.19: a run number in the Billing tab copies itself when pressed** (the owner, after his first real check:
  "so i can check them faster"). Every number the check brings back, in every list and in the "not in the call log"
  line, is `[data-billcopy]` (`num()` in `billingUi`): a press copies it, says "✓ copied" for a moment, and does not
  tick the line. His screen also showed ESO's `unitId` is an id, not a truck's name, on real ESO: an id is no longer
  shown (`unit()`); ESO's list has no name for the unit.
- **0.20.18: the Billing check over many months** (the owner checked 01/2025 to 12/2026 to catch up and it sat on
  "Checking…" for minutes). Three things were wrong at that size. `listRuns` stopped at 5000 runs without saying so,
  which would have shown every later call as "not in ESO": it now reads every page (and refuses outright past
  200,000). The website was asked 40 values at a time, one question after another, and about every call log entry
  of the days: it is now 100 a question, four at a time, the call log of the days read whole first (every page, no
  20,000 stop) and only the entries something could be done with asked about on the Incomplete page. And nothing
  showed: the page now says how far it is after each page (`listRunsAt`), shown beside Checking… (`billNote`), and
  the tab waits as long as that keeps coming (`pageAskLong`, 90 s of silence ends it) in place of a flat 4 minutes.
  Values in `in.(…)` are quoted, so a run number typed with a comma cannot break the question. His check did end in
  "ESO did not answer": ESO was answering, seconds a page on a list that long. Days of the user's own are now asked
  a month at a time (`spans` in `listRuns`; each starts on the day the last ended, a run met twice is kept once).
- **0.20.17: the Billing check goes further** (the owner's rules, 2026-12-17; the Billing section below has the
  earlier ones, which still hold where these do not change them). `billPlan` now gives: not locked and already red
  or yellow there → left alone, unless its crew marked it done, then act `undone` (the message `BILL_MSG_OPEN` into
  `incomplete_run_messages` first, then every done mark off: `incomplete_run_status` PATCH `marked_done` false,
  `marked_done_at` null); locked and red → `done` with `mark` (marked done, cleared, as before); locked and yellow →
  `done`, cleared only, with `note` (`BILL_MSG_LOCKED` in the thread) where nobody marked it done, and now ticked
  (it was the user's call before). A message's `sender_id` is the website user of the ESO login (`billWho`), and the
  website's own trigger pushes it to the crew. `listRuns` marks a run `del` where `/delet/i` meets its number or its
  patient's name, and only then passes the name on: those are listed (`bill.del`) and take no part in anything else.
  A run number on more than one live run is `dup`: listed (`bill.dups`), nothing marked. With the user's own days
  `listRuns` is asked with `pad` (a day more each side, so a run ESO dates past midnight still counts as in ESO; the
  tab drops those from every list) and the call log of the days is read (`date` gte/lte, 1000 at a time): an entry
  with a run number, needing a report, on no live run in ESO becomes a row of `bill.cad` (`state: 'none'`), never
  ticked to start with. **What needs no report is `billNoReport`, the owner's rule**: levels Assisting, Stand-By,
  Giveaway, External/Received Posting, Decline No Ambulance, Declined Payor; any Cancelled level without an en
  route time (the website takes the call type off a call cancelled by the sender, so the level is all there is to
  go by); MT/SD/LD/SLD without a transport time; a call type that is not a call. Intercepts, External Aid, Internal
  Aid and Refusal are taken to need one (not yet confirmed by the owner). The same rule leaves a not-locked run of
  such a call unticked. Not seen on real ESO or the live tables yet.
- **0.20.16: the folded-strip example shows only when Monitor Printout is chosen** (0.20.15 put it on the
  Attach page from the start with a Hide button; the owner, told that the tip and its OK come before
  the scanner: "that is actually better so it doesn't have to show if they haven't chosen
  monitor"). 0.20.15 is reverted whole: the drawing is in the tip again, between the words and the
  OK. Do not show it before Monitor Printout is chosen.
- **0.20.14: the example of a folded monitor strip** (the owner, 2026-12-17, with two photographs of a
  real strip to show the look: "draw something similar ... put this in the attachments how to AND
  when they choose monitor and it explains that, it also shows the example"). `help/strip-fold.jpg`
  is a DRAWING (an SVG made in a throwaway script, not a photograph): a strip of three sections (the
  time / event / HR / SpO2 / NIBP table, a 12-lead, a rhythm strip) with FOLD HERE between them,
  then each section scanned as its own page, and the whole strip in one picture crossed out. Every
  reading in it is made up; nothing was taken from his photographs, which are a patient's. It is in
  the Attachments guide (help.js) and in the tip that shows when Monitor Printout is chosen, between
  the words and the button (`canvas[data-stripex]`, drawn by `helpDraw` from `quickAttWire`), and on
  the plain camera's "Another monitor picture?" page.
- **0.20.13: Adult or Child changed after a protocol is on the run; USE vs COPY on the feed** (the owner,
  2026-12-17, on real ESO: a protocol went on as a child's, he switched to Adult, nothing changed and
  the button said Sent. "We need to make sure these things trigger changes when it's something that
  needs more than one thing to trigger something").
  - *Why*: "Adult or child?" sets no field of its own; it is the age category of every protocol.
    A change to it alone went as a send with no fields, and the page side (`fillTemplate`) answered
    "The template is empty" before it reached the protocols; the automatic send then tried again
    every 45 seconds for nothing. `quickPending` did not count it either, so the button said Sent.
  - *Now*: `fillTemplate` counts the protocols' age and the patient's place as something to send.
    `quickBeside()` (content.js) says which of those two is not on the run yet; `quickAutoBody`
    and `quickPending` both go by it. THE RULE: anything that goes to the run beside
    `body.fields` / items / edits / removals must be counted in BOTH places (the page side's
    "is there anything" check and `quickPending`), or a change to it alone is lost silently.
  - *Looked for the same gap elsewhere*: fields worked out from several answers are in
    `body.fields` and compared with `qk.pushed`, so they go when any answer changes. One more
    thing is set only on entries not yet sent: which sign is the primary one (`isPrimary`, in the
    code that adds a sign). Not changed: what he wants there has not been asked.
  - *USE vs COPY*: a box at the very top of the Vitals / Assessments / Treatments page
    (`[data-usevscopy]`), in his words: Copy starts a new one; Use applies another one to one
    already there, the same as a copy except no new one and nothing already in is replaced.
    Under the words, a picture of a vital with Copy and Use marked (`help/use-vs-copy.jpg`), drawn
    by `helpDraw` on a canvas (he reminded: pictures have to be done the way that shows in
    Safari). Retake it, and `vit-feed.jpg`, if the feed's cards change.
  - *The search bar's guide picture* (`list-bar.jpg`) was retaken the same day: the first one showed
    the stand-in's run page under the bar (destination, mileage), not a records list. The picture
    script now dresses the stand-in's list at screenshot time to look like ESO's own (lock, date
    and run number, UNNAMED PATIENT and an address, the provider and unit, the menu) with made-up
    rows. The owner sent a real screenshot only to show the look: NEVER a real employee's name, a
    real address or a real run number in a picture ("don't use that ... name ... change the
    address and the run number").
  - *No real person in a picture or in the tests* (the owner, the same day, of an employee's name
    that was the witness in the controlled substance pictures: "I would rather they not have a
    real person"; "you can use me though"). The pictures were retaken with the owner as the
    witness, and the three employees' names the tests seeded as website users were replaced with
    made-up ones (Jordan Doe, Taylor Hale, Erin Ford). Use only made-up people, or the owner
    (GASTON, MICHAEL), in tests, the stand-in and pictures. The old names remain in this public
    repository's earlier commits.
- **0.20.12: the Quick PCR sends every change, taking an answer out included** (the owner, 2026-12-16, on
  real ESO in Chrome: an answer taken back off the form stayed on the run, the button said Sent, and
  the form filled it back in the next time; "that should have always been how it worked").
  - *Why*: `quickBody` only held the fields that are on the form, so nothing was ever sent for one
    that had left it (only all-that-apply answers and the two facility fields had a way), and
    `quickTakeRun` took any field the form lacked back from the run.
  - *The rule now*: `qk.pushed[a]` is what the run holds for a field FROM THIS FORM (sent from
    here, or read from the run and the same here: `quickTakeRun` sets it where the two agree).
    A field in `pushed` with a value that is neither in the body nor in `ed.fields` goes as
    `{ v: null, clear: true }` (an all-that-apply one as `del` of each choice): `quickBody`, at
    its end. The page side (`templateOps`) sends ESO's own clear: `EDIT` with `''` for a text
    (string, phone, ssn) and `null` for everything else, as recorded runs show ESO doing it.
    `qk.defs[a]` keeps each field's ref and type for that (kept with the draft).
  - *The form does not take it back*: in `quickTakeRun` a field or answer the form lacks is taken
    from the run only when the run changed, or when it is not something taken off here
    (`quickOffHere`). Once ESO has cleared it, `pushed` says cleared and nothing more is sent.
  - *What this also does, on purpose*: a different answer to a question clears what the first
    answer set and the second does not; and a question that leaves the form because the path
    changed (a transport's questions on a refusal) has its answers cleared on the run, since
    `quickSettle` drops them from `ed.fields`. Its answer stays in `qk.ans`, so going back puts
    it on again. A field only hidden by another field (`fieldShown`) is left alone, and so is one
    the agency locked. The owner ruled on the path case the same day: "Keep clearing them".
  - *Not touched, still open from the same report*: the protocols' Adult/Child not changing on
    real ESO though it says sent (`protocolAge` in inject.js edits each protocol's
    `ageCategoryId`; whether ESO takes that is NOT known); the red after emptying a form on
    real ESO (which ops ESO refused is NOT known: the strip names them); the form stopping to
    send by itself "after weird changes". Whether real ESO takes each kind of clear is NOT
    seen: the shapes are from recorded runs, the test is the stand-in.
- **0.20.11: the app's scanner is back, opened from the Quick PCR; guide pictures on Safari** (the owner,
  2026-12-16, after his build: "you took away our scanning camera that scans it and automatically
  attaches it right side up??? ... I said put that camera here and take it away from the eso itself
  so they don't have to leave the program, not to not use it at all").
  - *What went wrong*: 0.15.68 read "the camera moves into the Quick PCR" as "the tablet's plain
    camera, in the page" and stopped opening the app's VisionKit scanner. He meant: the SAME
    scanning camera, opened from the Quick PCR instead of from ESO's Attachments dialog. **"Leave
    the program" is leaving the Quick PCR for ESO's dialog, not the hop to the ESO Save app.** The
    app and its native handler never lost the scanner (`esosave://scan`, `ping` says `scanner`,
    `scans` / `claim` / `consume`).
  - *Now* (`scanStart`, `scanPollNow` in content.js): where the app answers with a scanner
    (`nativeScanner`), `attCapture` opens it for every camera path of the Quick PCR (a type's tap,
    Add a page, the monitor tip's OK), with the run, the type and how many pages (1 for a
    Facesheet or a Physician Certification, 8 for a Monitor Printout, else what is left of 12).
    `pendingScan` (storage, 30 minutes) says a scan is out; back in Safari the pages are listed,
    claimed, re-encoded like a photographed page and put on the Quick PCR by `attPut` (now takes
    a run id), then read as any kept page is. If the tab was loaded again the Quick PCR of that
    run is opened first. A strip on the Attach page says a scan is out, with Cancel the scan.
    With no app (a computer, a phone) the camera and the webcam are as before. NOT seen on an
    iPad yet: the hop to the app and back, and that iPadOS lets `location.href` open the app from
    there (it did from ESO's dialog before 0.15.68).
  - *Guide pictures*: an `<img>` of the extension's own file is ESO's page's to allow, and in
    Safari it is not (blank pictures on the iPad; the rule "pictures are drawn on canvases, never
    `<img>`" was already written below and was not followed). `helpDraw` asks the background for
    the bytes (`helpImg`) and draws a canvas.
  - *The "Not sent to ESO" strip* also names paperwork that was tried and is not on the run, with
    what was said of it: it kept the button at "Send to ESO" with nothing saying why.
  - *Still open*: he reports the Quick PCR on the iPad going back to "Send to ESO" after it
    tries, with nothing else pressed. The cause is NOT known (the stand-in ends on "Sent to ESO").
- **0.20.10: the list bar notices when ESO asked for its list before ESO Save was in** (found by the
  whole run of 2026-12-16: the list test had never passed on the Safari path). Where the page side
  is put in by a script tag (Safari; `dist/test-inline`), it is there a moment after the page
  starts. An ESO that asks for its list sooner than that is answered as ESO asked, and after a
  refresh the bar showed the kept filters over ESO's own list. Now, once a page, when the bar is
  up with filters kept and ESO's list is on screen, content.js sends `listLate`; the page side,
  if it has seen no list question at all (`S.listN`), has ESO asked again (`listGo` `auto`: no
  reload). Whether real ESO on an iPad ever asks that soon is NOT known (its app takes seconds to
  load, the script tag milliseconds): this is a net under it. The stand-in now waits 300 ms
  before its first list question, as a real app would and far less, and asks at once only with
  `localStorage.mockListFast` (the test of this). Without that wait the stand-in's "list that only
  a reload reaches" could never pass on the Safari path.
- **0.20.9: How to use gets a Vitals guide and the monitor-strip tip** (the owner, 2026-12-16). help.js
  only: a guide `vitals` (after Quick PCR, for those with the Quick PCR) on the three things in
  the Quick PCR's feed that get mixed up: the red "missing" buttons on a vital (tap, pad, Done),
  `Use:` under a vital that lacks things (takes the rest from another vital, never its numbers, no
  new vital: the one for a vital off the monitor) and Copy (a NEW vital, without the time or the
  numbers). He does not want a crew copying a vital when they meant to finish one that is already
  there. Pictures `vit-*.jpg` (the owner's Test call for two full vitals, then one with only
  numbers). The attachments guide says to fold a monitor strip and photograph each section.
- **0.20.8: one press on the list bar asks ESO once** (found by the whole run of 2026-12-16). `listSave`
  wrote the person's filters and only then (after waiting for storage) was `listSent` brought up to
  date, so a redraw of the bar landing in between took the change for one that came from the table
  and asked ESO again by itself (`listGo` `auto`); the press's own ask followed. ESO's list was
  loaded two or three times for one Search or Refresh Filters, now and then. `listSave` now calls
  `listStore()` at once. The test counts it (Refresh Filters: one question).
- **The whole suite, 2026-12-16, at 0.20.7** (asked for before a tablet build; the first full run
  since 0.15.83). Both builds failed the same 18 of 93, and every one was the tests, not the
  extension:
  - 17: the stand-in's records list (0.20.0) kept its Filters panel's `shelf-panel` in the page
    while hidden, and the picker tests count `shelf-panel`s to see that ESO's list was closed.
    The stand-in now has that shelf only while the panel is open, as real ESO does. A NEW PART OF
    THE STAND-IN PAGE MUST NOT LEAVE A `shelf-panel` IN THE PAGE.
  - 1: the assessment test's count of buttons on two records was changed from 6 to 7 by a slip in
    0.19.6 (three per record is right).
  - Then one more, only in sequence: the Billing test's made-up list filter went under id 9, which
    the stand-in gives Incident Number, so ESO Save learned it as how ESO sends an incident number
    (`listLearn`, as meant) and the list test after it searched with it. It goes under id 2 now.
  - And three more in the list test, all from running last of 93: the stand-in kept only its last 60
    list questions while the test counts them (all are kept now); it answers 100 runs at a time and
    by then holds more, so the old run fell off the end of "all records" (the test now starts with
    only its own five runs, `/__records_keep`); and the extension's own searches (the Not sent
    list, Billing) were counted with the page's (only the page's are counted now, marked with a
    header). The last of these is how 0.20.8 was found.
  - One Safari-path run of five had eleven more failures, all the card's state (a refusal count of
    2 for 1, then the logged-out and no-signal cards): one early test left a refused save behind.
    It did not come back in four other runs and which test set it off is NOT known.
- **0.20.7: a search on the records list no longer loads the page** (the owner, 2026-12-15: "it does
  refresh the whole page... ESO has a pretty bad habit of being very slow at loading a page"). On
  real ESO neither changing the address nor leaving it and coming back made the list ask again, so
  every search ended in `location.reload()`. ESO's list page is AngularJS with ui-router (the
  captures: `<emr-app ng-strict-di>`, `ng-click`, `ui-sref`), so inject.js now reaches the app's
  injector on that element (`listApp`) and calls `$state.reload(<this state>)` inside `$timeout`
  (`listSoft`): the page's own code starts over, the list asks again (rewritten on its way out as
  before) and nothing is loaded. Order in `listGo`: the address if it has to change (a short wait),
  then this, then the old leave-and-come-back, then the reload as the last resort. `listLog` in a
  capture says which one answered. The stand-in: `localStorage.mockListOk = 'state'`. NOT seen on
  real ESO yet: that its injector is reachable and that the reload makes the list ask is read
  from the markup, not tried.
- **0.20.6: "How to use", the last tab of the card** (the owner, 2026-12-15: guides with pictures,
  so he does not have to write them or walk each person through). The tab lists the guides; one
  opens full screen (the card is too narrow for a picture) with numbered steps, a picture under a
  step, the other guides across the top and previous/next at the foot.
  - *The words and pictures are data*: `extension/help.js` (`ESOSAVE_HELP`: topics `basics`,
    `waste`, `quick`, `attach`, `ai`, `other`, `mgmt`, `billing`; each step `{t, d, img?, need?}`)
    and `extension/help/*.jpg`. help.js is loaded as a content script before content.js; the
    pictures are web-accessible. The code is `helpHas` / `helpTopics` / `helpUi` / `helpOpen` in
    content.js. A picture that is missing is hidden and its words stay.
  - *A guide, and a step in one, shows only to a person who has the thing* (`need`: `quickPcr`,
    `ai`, `aiPaper`, `cadTimes`, `runTemplates`, `waste`, `list`, `mgmt` = a manager, `billing` =
    has the Billing tab, `chrome`). The owner sees them all.
  - *Keeping it true*: when a feature's buttons, wording or order change, change its step in
    help.js and retake its picture. Every picture is of the stand-in ESO with made-up data (never
    a real run, never a real patient): a throwaway script under `test/` that drives the stand-in
    and screenshots it, as the tests do, then is deleted.
  - Not seen on real ESO or the iPad yet. The billers get it with the next publish (the pictures
    are about 1.5 MB more to download).
- **0.20.5: the billers get ESO Save from the website, and it says when it is behind** (the owner,
  2026-12-15). He dropped the Chrome Web Store (a review on every update, private or not) and the
  zip-by-hand idea. How it goes now:
  - *The website's Extensions page* (rmedwebsite, `/extensions`, website only, off for everyone
    until granted) writes the files into a folder on the person's computer ("ESO Save" inside
    Documents) with Chrome's own folder permission: no zip, no unzip. The first time they then
    turn it on in Chrome (Developer mode, Load unpacked). A person sees an extension there only if
    someone with the feature "Extension Access" added them to it (`extension_access`).
  - *Publishing a version to them* (only when he says so; his own copy from the repo is never held
    to it): `node scripts/publish.mjs` writes `store/chrome/` (the Chrome build without the
    `nativeMessaging` permission, which is the iPad app's) and `store/release.json`; commit and
    push; then `node scripts/publish.mjs --sql "what changed"` prints the SQL for the website's
    `extensions` row (version, the list of files, and `base_url` = this repo's raw files AT THAT
    COMMIT, so an install is never a mix of two versions); run it through the Management API.
    The website writes `manifest.json` last.
  - *In ESO Save* (content.js `updAsk` / `updRender`, background.js `selfVersion` / `selfReload`;
    Chrome only, and only a copy loaded from a folder): the `extensions` row is read now and then,
    and a copy behind it shows "ESO Save X is out (you have Y)" with a button to the page. Every
    half minute the background reads the folder's own manifest; when the folder is newer than
    what is running, ESO Save starts itself again on it and loads its ESO tabs again, but never in
    a run: only on the records list (or no run open) with nothing held. Until then it says the
    update is downloaded and waiting.
  - *Tried here* (a real Chromium, a throwaway copy of the extension): with Developer mode on in
    the profile it restarts on the new files and reloads the tab in about 4 s. With Developer mode
    OFF, `chrome.runtime.reload()` leaves the extension disabled: Chrome's rule for a folder-loaded
    extension, and the same thing that happens to it if a person turns Developer mode off. The
    website's install logic was run in a real Chromium against a stand-in folder (all 14 files
    written byte for byte, manifest last, the folder remembered, a wrong or non-empty folder and
    an address that is not ours refused). NOT tried: Chrome's real folder window and its "edit
    files" question on a real computer (they cannot be driven from a test).
- **0.20.4: the list's search box waits for Search when emptied, and is empty after a refresh** (the
  owner, 2026-12-15). ✕ (and deleting the text) only empties the box: Search is lit and nothing is
  asked until it is pressed, so another search can be typed without waiting for the list in
  between; Search with the box empty is a search for nothing. What is typed (a number, a name, a
  provider) does not outlive a refresh of the page: the page side drops `esosave.listText` at
  load, except after the reload the bar itself makes to show a search (`esosave.listKeep`, a note
  `listGo` leaves just before it). The dates and the boxes are kept, as before. Refresh Filters
  still acts at once.
- **0.20.3: the list's search row is centred over the dates and boxes under it** (the owner,
  2026-12-15, after 0.20.2 worked on real ESO: "PERFECT"). `renderListBar`: the top row's box is
  made symmetric about the centre of the row below and its content centred; with too little room
  for that, or the dates and boxes in their drop-down, it is centred in its own stretch.
- **0.20.2: the list's search works for a number, a name and a provider; nothing is searched until
  Search; a provider is typed** (the owner on real ESO with 0.20.0, 2026-12-15, with captures).
  - *Why a number, a last name and a provider found nothing.* ESO's own question names its saved
    template ("Mobile Records", `templateId`) while none of ESO's own filters was changed, and a
    question that names a template is answered by the template: what is typed with it is ignored.
    Seen: the same Incident Number filter (`PCRSEARCHINCIDENTNUMBER`, id 5, text) found 1 run in a
    request without the template (ESO's own panel, 212 bytes) and 100 in ours with it (227 bytes:
    the 15 more are the template). `listRewrite` now leaves every `template` key out, and puts the
    bar's filters first (what is searched for, then status, then Deleted), as ESO's own request
    has them. Status and Deleted had worked with the template named. NOT yet tried on real ESO.
  - *From ESO's bundle* (the same captures, `listDefs`): each filter's reference is in its bundle
    item, so nothing is guessed any more: Incident Number id 5, Patient Last Name 2 (`…LASTNAME`),
    Patient Date of Birth 4 (`PCRSEARCHPATIENTDOB`, not `…DATEOFBIRTH` as 0.20.0 guessed), Provider
    15, Deleted 16 (No 0, Yes 1), Status 6 (Draft 0, Mobile 1, Locked 2). Still from the kind of
    control only: that Provider goes as a list of person ids and a date of birth as MM/DD/YYYY.
  - *Nothing is searched until Search* (the owner: "if I clicked locked, I may want another
    filter"). The dates, the boxes and the button chosen are staged on the bar (`listStage`,
    `listBy`); Search or Enter sends everything at once (`listSearchNow`) and that is what is saved
    as the person's own. The Search button is lit while the bar holds something not searched yet
    (`listDirty`). ✕ and Refresh Filters still act at once.
  - *Provider is typed* (`listMatches`, `listSuggest`): the people the name could be are listed
    under the box; one is picked, then Search. A name that is one person is that person on Enter;
    one that could be several searches nothing until one is picked.
  - *Asking again* (`listGo`): ESO's list is taken to follow its address ("#/search?template=4" a
    template, "#/search" one's own filters, where ESO itself goes once a filter is changed: seen in
    a capture). With something on the bar the address becomes "#/search"; cleared, the template's
    again; already the right one, it is left and come back to, and the question ESO asks on the way
    goes as ESO's own (`S.listPass`). If ESO does not ask, the page is loaded again (the person's
    press only, at most three times in half a minute). Whether real ESO follows its address is NOT
    confirmed: the 0.20.0 the owner tried had only the reload, which is the two spins he saw.
    `pageSide.listLog` in a capture says which happened.
- **0.20.1: the list's search bar no longer reloads the page over and over** (the owner on real
  ESO, 2026-12-15: "opening the filter, doing nothing then closing it and then spinning";
  "sometimes it gives results but it's just the regular ones").
  - *The loop.* The saved filters read back from the table come with their keys in the table's
    own order; the bar compared them as text, took that for a change, and asked ESO again; on
    real ESO that fell through to a reload, and after the reload it happened again. Now compared
    in one fixed order (`listSig`), and a re-ask the bar makes by itself (`auto`) never reloads.
  - *Asking again* (`listGo`), in order: the OK of ESO's Filters panel pressed where it is; the
    list's address left and put back (without `template=`, then with it); the page loaded again
    (only for something the person pressed; at most three times in half a minute, then the bar
    says to refresh). ESO's Filters panel is never opened to try (it showed, and did nothing).
    Which step real ESO answers to is still NOT known.
  - *For a capture.* `pageSide.listLog` (kept through a reload): each time ESO asked for its list,
    what went in its place (dates, each filter's name, id and kind of value: no values), ESO's
    status and, when it was not a success, the start of its answer; each step of `listGo`.
    "The regular ones" means ESO refused the search as worded and ESO's own went instead; the
    log says with what status. Not yet seen.
- **0.20.0: ESO Save's own search bar on ESO's records list** (the owner, 2026-12-15: "I can't find
  that run, it's nowhere" was always ESO's filter, 90 days by default and reset at every refresh).
  - *What it is.* On ESO's list page (`#/search`), in the empty stretch of ESO's two top rows
    (`renderListBar`, `listLayout`, `listFree`: measured, so ESO's own filter chips on the second
    row push the dates and boxes into a drop-down; on a narrow screen the search goes on whichever
    row has room). Searched by Incident # (default), Provider (a pick from ESO's people), Last
    Name, DOB (a date picker); ✕ or emptying the box clears it; a date range with "Leave blank to
    search all records"; Draft, Locked, Deleted; Refresh Filters.
  - *It is the list's filter.* The page side sends ESO's OWN list request with the bar's dates and
    filters in place of ESO's (inject.js `listRewrite`, in the `Search` branch of `pipeline`), so
    the runs show in ESO's own list, with everything that can be done to them there (the owner's
    ruling: not a separate result row). Nothing set on the bar: ESO's request goes untouched. No
    dates: 12/15/2025 (`LIST_FROM`, the agency's first day on ESO) to five days ahead. No status
    box: every status. Draft = every status that is not Locked (Draft 0 and Mobile 1; the agency
    does not use Mobile), Locked = 2. ESO's line "N records found from A - B" is rewritten to the
    dates asked (`listLine`).
  - *Asking again.* `listGo` (action from the bar): ESO's Filters panel is always in the page;
    its OK is clicked; if no list request follows in 1.8 s the panel is opened with ESO's Filters
    button and OK clicked; failing that the page is reloaded. Which of these the real ESO needs
    is NOT known (stand-in only).
  - *Safety.* If ESO answers a rewritten request with anything but success, ESO's own request is
    sent instead, the bar says "ESO would not take that search", and the same thing is not asked
    again until the bar changes (`S.listBad`). Off for everyone under Management (`listSearch`,
    agency-only, on unless false).
  - *Kept.* `settings.listPref` = { by, from, to, draft, locked, deleted }: the person's own, in
    their row of the agency's table, and in `localStorage['esosave.listPref']` so the page side has
    it the moment ESO first asks (a refresh keeps the filter: ESO's first request already goes
    with it). What is typed is `sessionStorage['esosave.listText']`: this tab only, NEVER the
    table (it can be a patient's name or date of birth). A login's filters are never the last
    login's (`syncUser`); on a list that was just refreshed no view has said who is signed in, so
    the name is read from ESO's header (`listWhoEl`, `nav.user .name`) and `syncUser` runs on it;
    a change made before that is kept (`listPending`).
  - *How ESO names the filters.* `LIST_REF` / `LIST_ARR`. Read off ESO's Filters panel (captures
    of 2026-12-15): Status `PCRSEARCHSTATUS` (list of ids), Deleted `PCRSEARCHDELETED` (one id,
    "Yes"), Provider `PCRSEARCHPROVIDER` (list of person ids), Patient Last Name
    `PCRSEARCHPATIENTLASTNAME` (text). **Not seen, written by ESO's pattern:** Incident Number
    `PCRSEARCHINCIDENTNUMBER`, Patient Date of Birth `PCRSEARCHPATIENTDATEOFBIRTH`; whether Deleted
    and Provider really go as one id / a list is from the kind of control, not from a request.
    The id each filter goes under comes from ESO's bundle (`UDL.PCRSEARCHFILTER` by name,
    `listLearnBundle`), and whatever ESO itself sends when its own Filters panel is used is learnt
    and wins (`listLearn`, kept in `localStorage['esosave.listDefs']`). A capture now carries
    `bundleShape.searchLists` and `pageSide.listDefs`: one taken after ESO's own panel was used
    with Incident Number and Patient Date of Birth settles the two unknowns.
  - Also: ESO's saved facility has no property with "code" in its name (capture of 2026-12-15:
    its keys are in `bundleShape.locationKeys`); the call log's `eso_code` is now matched against
    its `facilityId` as well (`learnBundle`, `codes`), then by name as before. Not confirmed that
    `facilityId` is where the code lives.
  - Seen and left alone: the list's `Search` request is filed as a run called "Search" on the page
    side (`handleRecord` → `getRun('Search')`), which logs "Run  is locked…".
- **0.19.8: what was not sent is said at the top; Delete on each entry of the feed, asked first**
  (the owner, 2026-12-14: "they may think it is sent when it isn't").
  - `quickHeld()`: with sending by itself on, an entry with no time yet (set as minutes after a
    part of the call whose time is not on the run) cannot go; it no longer keeps the button yellow
    (`quickPending` leaves it out), so the button reads "✓ Sent to ESO" once the rest has gone, and
    a strip at the very top of the form, above every button (`[data-qheld]`, first in
    `quickFrame`), says "Not sent to ESO:", each thing with why, and "Open it". What ESO would not
    take (`refusedSay`) is listed there too; the red button and the review's list stay. Painted by
    `quickHeldPaint` on every redraw and from `quickAutoSay`. Pressing Send by hand still opens an
    entry that lacks its time, as before. Sending by hand only (the Management switch): no time
    lines, since nothing goes until Send is pressed and that asks for the time.
  - Feed: `[data-delitem]` on each vital, assessment and treatment. Delete asks first in the
    form's own popup (`qk.ask`, `quickAskHtml`, `[data-askyes]` / `[data-askno]`): "Are you sure
    you want to delete it? What is in it will be lost", and that it comes off the run in ESO too
    when it is on it. Remove in an entry's own window asks the same way (Quick PCR only; the
    template editor's Remove is as it was). `quickDeleteItem` does what Remove did.
- **0.19.7: the Quick PCR page does not move on a send** (the owner, 2026-12-14: "it jumps just a
  little every time"). Measured: the form's scroll crept 4 px at every redraw (each tap, and about
  a second after each send by itself). Cause: `renderEditor` puts the page back where it was
  itself, and the browser's scroll anchoring then moved it again when something above settled its
  height. `.tplwin .body` and `.qcard` are `overflow-anchor: none`. The Send button has one width
  whatever it says (`SEND_BASE`), so nothing beside it shifts when its label changes. A question
  that appears above the one tapped still pushes the rest down: that is the form changing, not this.
- **0.19.6: an intercept is its own kind of call and its own ending; "Other" asks each disposition;
  YOUR TRUCK** (the owner, 2026-12-14). "THIS CREW" became **YOUR TRUCK** ("I was the crew member
  who got on the other truck so it is this crew"): `Transported ALS YOUR TRUCK` /
  `Transported BLS YOUR TRUCK`, on the Incident tab and in Quick PCR. New:
  - *Kind of call* (Quick PCR `type`): `intercept` → run type "Emergency Response (Intercept)",
    unscheduled, urgency Immediate; the 911 path (what it was dispatched as is asked).
  - *Ending* `intercept`, "Intercept, rode OTHER TRUCK" (Quick PCR `DISP.intercept`, the Incident
    tab's `DISPO.intercept`): Patient Contact Made · Patient Evaluated and Care Provided ·
    **Assumed Primary Care from Another EMS Crew** · **Transport by Another EMS Unit/Agency, with a
    Member of this Crew** · level ALS (Quick PCR also the care level ALS - Paramedic). The crew
    disposition and the level are this file's choice, said to the owner as such: change them if he
    says otherwise. It counts as went (`qWent`): the ride's questions are asked.
  - *Ending* `other` (Quick PCR only; the Incident tab already had Other…): writes nothing itself;
    under it ESO's own fields are asked as bubbles (`DISPO_QS`: dUnit, dCrew always; dEval,
    dTransport, dLevel, dCare while the unit's is Patient Contact Made). It starts from what the
    ending before it had set (`quickAnswer`, not when read from the run). What follows is told
    from the fields (`otherPatient`, `otherWent`).
  - *Read back from the run* (`quickAnswerOf`, the `end` question's `strict` and `other`): an ending
    is only read as a button's when each of the four dispositions agrees (and the level, where the
    run holds one); a set no button gives reads as Other, each field as the run has it. Before
    this the nearest button was taken and its set written over the run's. An ending answered
    Other is never read back as anything else.
  The names are ESO's, from the owner's own lists (capture of 2026-12-14). Not asked for and not
  done: an Intercept button on the Incident tab's run type row.
- **0.19.5: the two transported buttons say THIS CREW** (the owner, 2026-12-14: "people are clicking
  it even on intercepts"). The Incident tab's quick buttons and Quick PCR's "How did the call end?"
  read **Transported ALS THIS CREW** and **Transported BLS THIS CREW**, capitals as he asked. Only
  the words changed: what each writes is as before (`DISPO.als/bls.text`, the `end` question's
  `opts`). No intercept button was asked for; do not add one unless he does.
- **0.19.4: the call log's scene and destination go on too** (the owner, 2026-12-11: "should be the
  same pull that we are doing for eso? otherwise things like the destination doesn't go in since
  eso doesn't reveal it without your disposition"). What the agency's CAD feed gives ESO is the
  website's `supabase/functions/eso-cad-sync` (rmedwebsite): run number, unit, the times, the
  crew, and, when its settings say so (`eso_sync_settings.send_facilities`), the sending and
  receiving facility with the website's code for each (`facilities.eso_code`, "ESO's own code";
  the website's facilities were imported from ESO). `cadTimesCheck` now also reads the call's
  `sendingfacilityid` / `receivingfacilityid`, finds each among ESO's saved facilities
  (`facilities.items`: by a property of the ESO entry whose name has "code" in it, kept as
  `codes` in `learnBundle`; else by the same name; one match or none) and writes
  `incident.<scene|destination>.predefinedAddress.locationTypeID` then `.predefinedLocationID`
  (refs as ESO's own saves, recorded). The destination waits until the run has a disposition
  and then goes by itself. A place on the run from anywhere else is left alone; a facility ESO
  does not have is said in the log and not guessed. Only when `send_facilities` is on. NOT
  pulled: the unit and the crew (the first CAD pull brings them), a typed address with no
  facility (the website keeps those encrypted). NOT known: which property of ESO's saved
  facility holds the code (`bundleShape.locationKeys` in a capture shows the names); until then
  the name is what matches. NOT tried on real ESO. The stand-in's agency database answers for
  `facilities` and `eso_sync_settings` now.
- **0.19.3: the Send to ESO button says how it stands; ESO's page is read again when the form is
  shut; the call-times notice** (the owner, 2026-12-11). (1) The grey line beside the button is
  gone ("this looks bad"). The button itself: yellow "Send to ESO" while anything on the form is
  not on the run (`quickPending`: fields, entries, changes, removals, paperwork), blue
  "✓ Sent to ESO" once everything is, yellow again as soon as something is entered; red "ESO
  would not take N" when something was refused (`quickSendState`, `quickSendBtn`, `SEND_LOOK`,
  `[data-qact=send][data-state]`; `quickAutoSay` repaints it without redrawing the form). (2)
  What goes by itself IS on the run, but ESO's own page shows what it read before the form
  opened, so the tab behind looked empty ("it will look like it's all gone"): when the form is
  shut after anything went by itself, the open tab is left and opened again (`reReadOpenTab`),
  after the last send when one is still on its way. (3) Call times: on any tab but Incident
  nothing is seen and nothing moves; on the Incident tab with the Quick PCR shut the tab is
  read again after a three-second pause and a notice says "ESO Save Auto Pulled CAD" (his
  words; a tap puts it away).
- **0.19.2: the dispatched time is ESO's PSAP call, call received and dispatched alike** (the
  owner, 2026-12-11: "dispatched should be pulled for all three ... We were having issues with
  scheduled calls saying that they took several days to complete ... Eso doesn't distinguish so
  they told us best to use dispatched time"). `CAD_MAP` is now column → the ESO times it fills;
  the call log's `notified` and `notifieddate` are not read at all. A run where 0.19.1 had
  written call received from the notified time is corrected by itself (ESO Save wrote it, so the
  new value replaces it). **Do not map notified to anything.**
- **0.19.1: call times from the call log** (the owner, 2026-12-11: "what if we updated the times
  ... in real time? ... eso save pulls in and puts it in from the database rather than the cad
  pull"; "it doesn't push unless the run number matches the incident number in eso"; "transport
  is depart scene, ignore returning that's just for dispatchers, ten eight is call closed").
  `cadTimesCheck` (content.js): while a run is open in ESO and unlocked, every 30 s (and when a
  run or the Quick PCR is opened) the agency's `call_log_entries` row whose `runnumber` IS the
  run's incident number is read (exactly one row, or nothing is done) and what is new is written
  through `fillTemplate` (`auto` id, `cadWait`), as the form writes a time: the clock time on
  01/01/1890 and its day in the date field beside it (`ownTimes()`). `CAD_MAP`: notified → call
  received, dispatched, enroute → en route, onscene → on scene, transport → depart scene,
  destination → at destination, teneight → call closed; `returntime` nowhere. A time the run
  lacks is written; a time ESO Save wrote (`cadt:<run>`.wrote) is written again when the call
  log changes it; a time on the run from anywhere else that differs is left alone and the run's
  log says so once. Midnight: a time more than six hours before the one ahead of it is the next
  day's. ESO's own Incident tab is re-read only when nothing was touched for eight seconds and
  the Quick PCR is shut. It is a feature (`cadTimes`, off for everyone until turned on or a name
  is ticked). Not written: PSAP call time, at patient, transfer of patient (the crew's own).
  NOT tried on real ESO; the call log's columns were read by name and type only.
- **0.19.0: the Quick PCR sends by itself** (the owner, 2026-12-11: he put a hospital's designation
  on the form, ESO still wanted it, and "it did not automatically put it into eso without me
  having to send it. I thought we decided to put everything in automatically because the browser
  knows the last thing that was done in both". 0.18.0 had only made Send to ESO send the
  difference; sending in the background was left out then. It is in now.)
  - `quickSave` ends with `quickAutoKick`: 3.5 s after the last change `quickAutoPush` sends what
    changed (`quickAutoBody`): the fields whose value is not the one last sent (`qk.pushed`,
    compared with `canonF`), new entries that are not empty, have their time and whose window is
    shut, changes to entries on the run (`edits`), removals (`gone`). The same `fillTemplate`
    on the page side, with `auto: <id>`: no progress, no prompt, the answer carries the id
    (`onAutoFilled`). Nothing is redrawn under the medic's hands: only the line beside Send to
    ESO (`[data-qauto]`: "Sending to ESO…", "✓ In ESO 13:42").
  - `quickApplySent(items, q, info, p)` puts a send's result onto the form, IN PLACE (entry
    windows hold on to their entry): in memory while the form is open, onto the saved copy when
    it is not (`quickSent`, and `onAutoFilled` when the form was shut meanwhile). `info.snaps`
    is each entry as it was SENT, so what is typed while a send is under way is still a change.
  - Not asked twice: a field ESO refused (`qk.refusedF`), an entry it refused (`it.bad`), a
    change it refused (`it.badEdit`), a removal (`g.bad`) are left alone until they are changed;
    when something else goes in, what was refused before is tried once more (it may have waited
    on that). A whole tab refused (one thing with no reason, HTTP 500) is tried once more 6 s
    on; refused twice it is treated as refused. Any other failure waits 45 s. `qk.refusedSay`
    (`[{k, t}]`) is the list on the review, "ESO would not take (n)", and a line goes when its
    field or entry has gone in.
  - Shut (Close, Pull CAD) or Send to ESO: `quickAutoFlush` waits for a send under way, then
    sends what is left. Send to ESO still sends everything at once. The paperwork goes when the
    Attachments page is left and when the form is shut (`quickAttAuto`).
  - Management > "Quick PCR: sending to ESO": By itself / Only with Send to ESO
    (`settings.quickAuto`, the agency's, on unless turned off). THE TESTS RUN WITH IT OFF: the
    stand-in's settings table serves `quickAuto: false` for the agency unless a test sets it
    (`control.quickAuto` or the row), because they were written for a form that sends on Send.
    "Quick PCR sends by itself" is the test with it on.
  - Also: `quickWants` takes off what the form holds for the call's own fields (a designation,
    a name), and a hospital's designation or department is red while ESO's validation asks for
    it (`quickMust`).
  - NOT tried on real ESO. Not known there: how ESO behaves when the form sends a field before
    the one it depends on (the refused one is tried again when something else goes in).
- **0.18.7: a hospital's designation and department, on the Quick PCR** (the owner, 2026-12-11).
  They are ESO's own fields under the scene and the destination on the Incident tab
  (`incident.<scene|destination>.predefinedAddress.hospitalDesignationID` and `.departmentID`),
  entered by hand in ESO: of 59 recorded runs one had them, and that save was ESO's own, not a
  CAD import. From ESO's setup (`learnBundle`): `SL.HOSPITALDESIGNATION`, `SL.DEPARTMENTS`, and
  `UDL.PREDEFINEDLOCATION_DEPARTMENT`, where a facility's department is filed as
  `<FACILITY ID IN CAPITALS>-<department number>` (seen in ESO's own save: that string is what
  `departmentID` is sent as; the designation is sent as its number). Kept on the card side as
  `facHosp` (stored). The fields' own names come from ESO's field list (`catalog.own.places`);
  the destination's are also known from the recorded save (`FAC_FALLBACK`); the scene's were
  never seen saved, so without the field list the scene is not asked. Questions `sceneDesig`,
  `sceneDept` (Dispatched → On Scene) and `destDesig`, `destDept` (Transport → Destination),
  kind `q.fac = [side, what]`, shown when the run's scene or destination is a saved facility
  whose location type is Hospital or Freestanding ER (`qk.fac`, read from the run in
  `quickTakeRun`). Ten bubbles by the shared ranking (`quickRank`, seeds `FAC_TOP`, use counted
  with `quickPicked`), More for the rest. The answer is the choice's id in `qk.ans`; a bubble
  tapped again is un-picked; it goes with the call's own fields (`quickOwnFields`), and one
  un-picked while the run holds a value goes as `{ clear: true }`: `templateOps` sends ESO's own
  EDIT with null. Optional: never red. NOT tried on real ESO.
- **0.18.6: off for everyone is off for the owner too, with nothing ticked for him** (the owner,
  2026-12-11, with a picture: Quick PCR "Off for everyone, 0 of 101 have it" and the Quick PCR
  button still on his page: "the entire point here is that I need to make sure off for everyone
  is actually working. I can't do that if I can still see it"). 0.18.5 had kept "the owner has
  everything" until a one-time step named him in each list; that step ran only where the
  agency's settings were read after the person's id was known, which on his device was never
  (`userId` comes with the first status, after `syncAgency` at start), so the old rule stayed.
  Both are gone: `featureOn` is the person's own entry, else on for everyone, else a manager's
  "Try new features". No fallback for the owner, no `featuresMove`, no `features.v`. **Do not
  give the owner a feature by being the owner again, in any form, and do not tick anything for
  him: Management must show exactly who has it.** In the tests the owner is named first
  (`ownerNamed`) where he uses a feature.
- **0.18.5: who has a feature is a checklist, and the owner has nothing by being the owner** (the
  owner, 2026-12-11: the old switches were "very confusing": a button that said Off, a dropdown
  with "On for them / Off for them", names that "just sit in there"; he pointed at the website's
  access list, `AccessManagementModal.tsx`, where the tick is who has it and a tag says why).
  Management > New features: two buttons, "Off for everyone" and "On for everyone", the one with
  the tick is how it stands (`seg`, `[data-featall]`, `data-now`); under it People, everyone by
  name with a checkbox: ticked has it (`[data-featp]`). A name that is the exception carries a
  tag ("on by name", "off by name"; "manager: Try new features" for a manager who has what is
  off for everyone), and the line above the list names the exceptions. Ticking a name to what
  everyone has anyway takes it off the list (`featureBase`). The same two-button form for "Only
  for this organization" (`[data-orgset]`: Not required / Required, with "Now: …").
  `featureOn` no longer gives the owner everything: he is in the list like anyone ("if I turn it
  off for everyone and I have not turned it on for myself the default isn't that it's still on
  for me"). (0.18.5 still named him once and kept the old rule until then: wrong, see 0.18.6.)
  **A control here shows how it stands, never what a press would
  do. Do not bring back a single button whose label is ambiguous between the two.**
- **0.18.4: only for this organization** (the owner, 2026-12-11). ESO loads the agency's setup
  from `/ehr/api/configurationBundle/{id}/{version}/root`; the `{id}` was the same in every
  capture (two people, several ESO versions) and is taken to be the organization's. NOT proven:
  every capture was Chrome on Windows, so an id tied to the device cannot be ruled out, which is
  why the requirement is a switch. `classify` (inject.js) notes the id (`S.org`, in the status
  as `org`); content.js keeps it (`orgSeen`, stored). `settings.org = { on, id }` is the
  agency's (`AGENCY_ONLY`, owner only): Management > "Only for this organization" turns it on
  and saves the id the owner's device sees. `orgBlocked()` (required, an id seen, not the saved
  one, not the owner) makes `off()` true on both sides (`orgBlock` to the page), so nothing is
  recorded, held or added; the card says "ESO Save cannot be used with your organization."; no
  row of that sign-in is written to the table. The owner is never shut out; an id not seen yet
  shuts no one out; a device shut out reads the agency row again every 5 minutes. Management
  warns the owner when the device he is on sees another id than the one saved (that would mean
  the id is per device: turn it off). The id is not in the code: the repo is public. A check in
  the extension stops ordinary users only; the table and the AI function are not locked by it.
- **0.18.3: the owner is in each feature's list of names** (the owner, 2026-12-11), so he can turn
  a feature off for himself to see ESO Save as someone without it does, and on again. `featureOn`
  asks the person's own entry (`features.people[k][userId]`) BEFORE `isAdmin()`: with no entry
  the owner has everything, as before. The list adds "(you)" to his name; Remove puts him back
  to having everything. Management itself is `isAdmin()`, not a feature, so it cannot be lost
  this way. Other owner-only things (Test call, what the AI was given, the billers' list in the
  narrative window) are still by `isAdmin()` and do not follow these switches.
- **0.18.2: the narrative pops in and the medic is finished** (the owner, 2026-12-11: "Generate
  narrative, wait till it pops in, finished (for them) ... they don't see the biller summary after
  either, it silently goes to billers only"). `aiGen` closes the window itself when the text is
  in ESO's box and shows the one notice; `aiFinal` is not awaited, sets no busy state and no
  error (a failure is tried again by `aiFinalResume`), and a stale one is dropped when the
  narrative was generated again meanwhile (`ai.finalSeq`). In `aiPanelHtml` the check made with
  the narrative, the scores and the possible conflicts are drawn only for the owner
  (`isAdmin()`), who sees them by opening the window again; a crew member sees none of it. Do
  not put the billers' list back in front of the crew.
- **0.18.1: the medic does not wait for the billers' check** (the owner, 2026-12-11). `aiGen`
  says "Narrative generated" the moment the text is in ESO's box; the check with the narrative
  for the billers is `aiFinal`, which no longer stops when the window is not this run's
  (`src.alive()` is not asked after the narrative is written) and saves its own run's state
  (`src.save`). `ai.finalDue` is set when the narrative is written and cleared when the list is
  stored; `aiFinalResume` (once per page load, 6 s in, runs still known to this browser, up to
  3 days and 3 tries) finishes one the page was shut on or the AI did not answer. Closing the
  window never stopped the check (`aiEsoClose` keeps `aiEso`): what was wrong was that the
  window said to wait and the notice came after. `aiFinal` loads the attachment list afresh,
  so the paperwork line counts what is attached now.
- **0.18.0: the Quick PCR and the run say the same** (the owner, 2026-12-11: "the browser already
  knows ... whatever the last thing the browser says has happened in that run for that thing
  shows up in the quick pcr", and what was pushed stays editable; "same tablet, or push first" is
  his rule, so nothing is asked of ESO for this and other devices do not matter).
  - `knownModels` (inject.js): each tab's saved copy with every batch this browser saw since
    laid over it (ESO's own saves, the form's sends, held ones), plus `keys` (the key map) and the
    attachment list. No request to ESO. A save laid over a copy that already holds it can show a
    list entry twice (a history is filed under its own id): `quickTakeRun` keeps one of each id.
  - `quickTakeRun` (content.js, run in `openQuick`, in a try: a slip there must never keep the
    form from opening) takes that into the form. Entries (`TIMED` and `LISTED` kinds): one made
    in ESO is added (`sent`, `eso` = its id), one changed in ESO since last read (`it.base`)
    takes ESO's content, one no longer on the run is dropped. Fields: a question that is one ESO
    field (`quickDirect`) takes the run's value when the run changed since last read
    (`qk.known`) or the form says nothing; a tapped answer that sets fields is read back from
    its first field (`quickAnswerOf`, `quickLead`); the patient's name, address, date of birth
    and zip are read back too. NOT read back: the minutes and clock-time answers, weight, crew
    (crew already follows the run), alerts. The rule for a clash: the form cannot be worked on
    while ESO's page is, so a change in ESO since the last read is the later one and wins;
    otherwise what was changed here and not sent is kept.
  - A sent entry is no longer locked. `it.was` is the entry as the form and the run last agreed;
    `itemChanged` compares. `quickEditOf` makes the change (`body.edits`): a value EDITed at the
    entry's address (null to clear), a choice of an all-that-apply ADDed or DELETEd, the time
    EDITed (`VITALSIGNDATETIME`, `FLOWCHARTTREATMENTTREATMENTDATE`): all as recorded from ESO's
    own saves. Removing a sent entry puts `{root, eso, r, t, n}` in `qk.gone`: a DELETE at its
    address with the send (recorded for treatments and protocols; the same shape is assumed for
    vitals and assessments, NOT seen from ESO). An assessment that changed, or an entry whose
    own pick changed, is REPLACED (new entry added, old one deleted: `quickReplaces`), because
    how ESO's screen changes a finding has not been seen; comments typed into that assessment
    in ESO do not carry over, and the entry window says so.
  - A new entry is sent under an id the form makes (`it.key`, used by `templateOps`), so the
    form knows which entry of the run it became (`quickSent`); an entry ESO refused whole stays
    unsent, a refused value of an entry is taken off the entry here; an entry of a send that did
    not finish is found on the run by its key at the next opening, so it is not sent twice.
  - Paperwork: `uploadScan` returns the ids ESO gave the pages (`doc.ids`). A sent document has
    Remove (`doc.off`, "comes off the run with Send to ESO", or Keep it on the run);
    `quickAttOff` deletes its pages with the send (`attachRemove` in inject.js: ESO's own
    `DELETE /PatientCareRecords/{id}/Attachments/{itemId}`, the request `observeAttachments`
    already knew from ESO's dialog), and what the AI read from it goes with it. Files added in
    ESO's own dialog are listed ("added in ESO") and come off the same way (`qk.attGone`). A
    document deleted in ESO is dropped from the form when ESO's whole list is known (`attFull`).
  - Not done, on purpose: no clearing of a single-choice field in ESO from the form (a
    question hidden by the path loses its value on the form all the time, and that must not
    wipe ESO); nothing is pushed in the background; ESO's open page is not refreshed beyond
    the re-read of the open tab after a send.
  - NOT tried on real ESO. Tests: "Quick PCR and the run say the same", the camera test (remove
    after sending), the interview test (a protocol put on the run in ESO is now on the form: 8
    entries in the template made from the form, not 7).
- **0.17.15: the monitor's reading is summarised by the AI to fit ESO's ECG notes box** (the
  owner, 2026-12-11: "why wouldn't we just have it summarize in 255 or less instead of gibberish
  if only a segment goes in"). The strip read sends ESO's own limit (`lists.noteMax`, 255 when
  the field list gives none); the prompt's NOTES rule asks for at most limit minus 25 characters,
  complete in itself, the interpretation statements first (an acute MI statement always), then
  the measurements in short form. The cut of 0.17.14 stays as the net behind it. Live trial on a
  made-up 12-lead with ten printed statements, three times: 235, 237 and 243 characters, all whole.
- **0.17.14: a text is cut to the length ESO's own box holds before it is sent** (2026-12-10).
  The 500 catcher named "Notes of the 13:31 entry (vitals tab)": the monitor's reading had been
  written as the ECG notes up to 1,000 characters, and ESO's field list gives that box 255
  (`c.length.max`). Short notes ("12-Lead 1") had gone in before. `templateOps` (inject.js) now
  cuts every text to its field's `c.length.max` at a whole word (`fit`), and the strip reader
  cuts the note the same way so the feed shows what goes in. NOT confirmed on real ESO that the
  length was the cause: the log line says "sent as EDIT string: a text of N characters"; if a
  note of 255 or fewer is still refused, look at its characters next. The stand-in ESO answers
  500 to a text longer than its field's limit.
- **0.17.13: the Narrative Data button is red until every part has its note** (the owner,
  2026-12-10), with the number of parts still open; a tick when none is. The notes are read
  when the form opens (`quickNarLoad`) so the button knows.
- **0.17.12: what a vital lacks is named in red on its card in the feed, and put in there**
  (the owner, 2026-12-10: "Respirations __", not Open and scroll). Each thing `vitalNeeds`
  finds missing is a red box in the card's lines. A tap opens, at the top of the card, the
  number pad for a number or the choices for a pick (`qk.feedPad = { i, rel, v }`). **A number
  is held on the pad and its box stays red, showing what is typed, until Done**; Done is lit
  only once something is typed, puts it on the vital and takes the keys away (his words).
  A pick is taken at the tap and the next missing thing opens.
- **0.17.11: a vital is numbered by its place in time** (the owner, 2026-12-10, so that Use
  says which vital it copies from). `quickVitalNo`: the place among the call's vitals in the
  feed's order (`quickFeedList`), so "Vital 2" is the second one down, and deleting one moves
  the later ones up. The feed's badge, Use, and the entry's window all say the same number
  (`quickName`); it was the order they were entered in before.
- **0.17.10: a person can take a default narrative button away, for themselves, and bring it
  back** (the owner, 2026-12-10). "Delete Buttons" (it was "Edit mine") puts a ✕ on every
  button of a part: on one of their own it deletes it; on a default one it adds its key to
  `settings.myBubblesOff[part]` (in `ALL_SETTINGS`, never lockable: their own row, so nobody
  else's buttons change). "Bring back default buttons (n)" lists the ones taken away; a tap
  brings one back, or all at once. A default button a note already has picked stays on that
  note, and what the note says does not change (`aiNoteSaid` reads the whole list).
- **0.17.9: the long-strip tip when Monitor Printout is picked** (the owner, 2026-12-10):
  `STRIP_TIP`, "For long strips, fold the strip into sections and take a separate picture of
  each section for best results." On a phone or tablet taking a photo (`camNativeNow`), it
  shows with "OK, open the camera" and the camera opens only after that tap (its own camera
  covers the screen, so it has to be read first). On a computer it drops down under the
  buttons and nothing waits on it (it is also on the webcam's page). It is on the "Another
  monitor picture?" page as well. The tests say `__esosaveCam: 'native'` to be a tablet.
- **0.17.8: "Use" on a vital that lacks things** (the owner, 2026-12-10: vitals read off a
  monitor have their numbers and little else, and each had to be opened and redone). In the
  feed, under "ESO expects more in this vital", `Use:` lists the call's other vitals that
  have something to give; a tap takes it into this one (`quickVitalGives`): what a copy
  keeps and this vital has not got. Never a number read off the patient (`VITAL_READ`),
  never the ECG, never an "unable to obtain" for something this vital has; the pain is
  taken (his word). Nothing the vital already holds is changed, and no new entry is made.
- **0.17.7: a vital, an assessment or a treatment never opens with a time** (the owner,
  2026-12-10: "none of these things are supposed to already have a time, that's the whole
  point": they are put in at another moment than when they happened). `quickNewItem` gives a
  `TIMED` entry no `at` (a copy too); so do a template's entries and an entry taken back
  from "prior to arrival". **Do not bring back a "now" default** (0.17.0 had one while the
  call was going on; it was the real cause of 0.17.6's complaint). Entries that do come with
  a time: an alert's (its own question's), and a monitor printout's vitals (printed).
- **0.17.6: an entry's time picker always offers every part of the call** (the owner,
  2026-12-10, for the second time: a new vital that started at "now" showed only "During
  transport", with no way to say on scene or at the destination). `quickWhen` used to keep
  only the part a time falls in once there was one; an entry passes `keepRows`, so on scene,
  during transport and at the destination all stay, whatever times are on the run and
  whether or not the disposition is answered. (Only a refusal or no patient has no
  transport and destination parts.) An alert's time question still folds to its one part.
- **0.17.5: an alert's own details drop in on the form under its time** (the owner,
  2026-12-10: the STEMI choice asked only when it was called). After a `q.when` question the
  form draws the alert's own entry's boxes (`quickTreatBody(it, i, fieldRow, bare)`: the
  treatment's first and general boxes, with no heading and no groups) in a `.qinline` card;
  `renderEditor` hands its row-maker to the form as `itemBody.row`. The rows are the entry's
  own (`data-key="i|rel"`), so the usual wiring and paint apply. The choice reads "STEMI
  Alert". In the feed a crew member's id (a treatment's provider) is said by name.
  **"Cardiac arrest" stays in "Any of these?"**: it is not a Flowchart alert (so it makes no
  entry in the feed), but ESO has a cardiac arrest time that wants either a time or "Not
  Indicated", and that choice is what answers it (`CARDIACARRESTTIME`,
  `CARDIACARRESTPERTINENTNEGATIVEID`). The owner had taken it that ESO had nothing for it.
- **0.17.4: "ESO still wants" does not list the crew's roles when the form is about to send
  them** (the owner's run, 2026-12-10: "Role: Required (2 entries)" with both members' roles
  picked). ESO flags a crew member's role as an entry's item (`valRows`), and only the
  run-level items were taken off for what the form holds. `quickWants` now leaves the Role
  rows out while every member has a role on the form and at least one differs from the run's;
  once they are on the run and ESO still asks, it is listed again. To make the stand-in ESO
  validate again in a test: a save by its own app (`app.edit` + `flush`), then open the form.
- **0.17.3: a monitor's printouts are photographed one after another and read once** (the
  owner, 2026-12-10: "this should be a quick process"). After a monitor picture is kept,
  `attKeep` asks "Another monitor picture?" (`qk.attMore = { docId }`): Yes takes the next
  as a page of the same attachment, No reads it, once (`attMoreDone`, also on leaving the
  page, going to a part of the form, or Send). Up to eight pictures, which is what the
  reader takes. Files were already this way: several picked at once are the pages of one
  attachment, read once (`attFiles`; Monitor Printout is not a one-per-run kind).
- **0.17.2: a facesheet's race or ethnicity printed as a code is matched to ESO's own** (the
  owner's facesheet, 2026-12-10: race "W" was reported as "not one of ESO's"). `raceOf` in
  `facesheet.js`: the words first, then the registration codes (`RACE_CODES`: W/WHT/CAU,
  B/BLK/AA, A, H/HISP, I/AI/AN, P/PI, ME…). A code that could mean two things (N, NA, O, U)
  is not guessed. Ethnicity takes H and N/NH. "Other", "Unknown", "Declined" are nothing to
  put in and are no longer listed under "Could not be put in".
- **0.17.0: the Quick PCR is one page, with a feed for the entries and Narrative Data** (the
  owner's redesign, 2026-12-10; he asked for it built whole and looks at it afterwards).
  - **One page.** `quickContent` draws every shown part of the call (`QPCR`) as a
    `<section data-sec="pi">` under a heading with its times; there is no Next/Back.
    `qk.step` is now "the part the page is at": set by a tap on a part's button (`goto` →
    `toSec`, which scrolls to it) and by the scroll itself (the listener in `wireQuick`
    moves `.on` and redraws `[data-qnow]` without a redraw of the form). The top has, by the
    owner's word, the part's name and two times beside Pull CAD **as well as** on each
    heading. `tplWin._page` is the view (`q:form`, `q:feed`, `q:notes`, `q:att`…), so a
    redraw keeps the place. **Red** (`[data-rednav]`): the count of `.qq.need` on the form
    (plus one when the feed wants something) and a jump to the next or previous.
  - **The feed.** Vitals, assessments and treatments (`TIMED`) are not asked in the parts any
    more (`quickFeedQ` questions are skipped in the form and in the parts' counts): one
    button, `qk.view = 'feed'`, `quickFeed`: three to add, then every entry in the order of
    its time, marked for what it is, with all that was entered (`quickBreakdown`), where in
    the call it was, Copy and Open. What ESO or the form still wants among them is said
    there and turns the button red (`quickFeedNeed`).
  - **An entry's time.** The parts of the call and their minutes are always offered
    (`quickWhen` with `all`): for a part whose start is not on the run yet the entry keeps
    `it.when = { k, m }` and no `at`; `quickWhenSync` makes it a time when that start comes
    in. An entry with neither still cannot be sent. A new entry has no time (0.17.7).
  - **Narrative Data** (`qk.view = 'notes'`, shown where the AI feature is on): the notes the
    AI narrative is written from, on the Quick PCR, in sections under the same buttons. They
    are the same store ESO's narrative window uses (`ainar:<run>`.notes; `quickNar`,
    `quickNarSave` merges into it). In ESO, with every part done and no check made yet, the
    notes page is skipped and the PCR is checked at once; with any part open it comes up
    with what is there. Nobody has to fill it in: the page says so.
  - **Bubbles in categories, and one's own.** `NARR` entries are `[key, sentence, category]`
    (my draft, for him to mark up; old keys kept). `aiNoteBox`/`aiNotesWire` draw and wire a
    part's box in both places. **Add Your Own**: a person's bubbles are
    `settings.myBubbles[part] = [{ id, cat, text }]` (in `ALL_SETTINGS`, never lockable, so
    they go to the person's own row with `pushUser`); the word tapped is kept as `**word**`.
    A picked own bubble is kept in the note as it read (`n.mine`), so deleting the bubble
    later does not empty a note. "Edit mine" shows a ✕ on each.
  - Tests changed with it: the interview test goes to the feed to add entries (`feed()`,
    `form(n)`), `asked()` reads the section the page is at; the narrative test expects the
    straight-to-check; the Narrative Data and own-bubble test is in the paperwork-switch
    test (the one with the AI on).
- **0.16.8: a 12-lead off a printout always goes in, with or without a blood pressure at its
  minute** (the owner, 2026-12-10). `twelve` on the minute's entry, set when the ECG's type
  (ESO's list name, or what the reader gave) says 12-lead; it goes in with whatever else was
  printed at that minute. Any other ECG at a minute with no blood pressure is still left out
  and named. The quiet read for the narrative (`aiPapersQuiet`) now gives an ECG's type and
  rhythm, not only its notes. The stand-in ESO's field list has the ECG boxes now
  (`cardiacMonitoring.ecgTypeId`, `ecgRhythm`, `ecgNotes`).
- **0.16.7: a printout's line becomes vitals only when it has a blood pressure, and a 500
  from ESO is narrowed down** (the owner's run, 2026-12-10: a strip made a dozen entries, one
  per printed minute, and ESO answered the vitals tab with HTTP 500 `{"errorCode":"OTHER"}`
  four times with nothing to say why).
  - **Only a line with a blood pressure is a set of vitals** (`aiReadDoc`, the strip branch):
    a heart rate or an SpO₂ on its own is left out, and the report says which times. An ECG
    rides with the vitals of its minute; an ECG at a minute with no blood pressure is not
    entered, is named under "Could not be put in" (to add by hand), and is still in what the
    paperwork says for the narrative (`rep.skipped`). His rule, to cut the clutter; it means
    a 12-lead printed alone is the crew's to enter.
  - **The strip's date is never used**: only the time of day, on the day of the call (the
    crew changes the date in the entry if the strip is another day's, as they would by hand).
    `hmMin` takes a time only from the start of the string, and the prompt now says so.
  - **`saveOpsIsolating` narrows a 500 like a 400**: halves until the one op ESO chokes on
    stands alone; it is left out and named (with the entry's time for a vital, and how it was
    sent: verb, type, the length of a text, never its words), the rest is written. A 500 can
    also be ESO itself failing, so it counts as a refusal only when something else of the
    batch went in; a single-op batch, or one where nothing went in, fails as before.
    **Unknown: whether ESO writes nothing of a batch it answers 500 to.** If it writes part,
    the retried halves could enter an entry twice: look at the first real one.
  - Not found out: what in that run ESO would not take. Ruled out by the owner: a long ECG
    note, a time in the future, a vital with only a time. Left as a suspect: "Computer
    Interpretation" and notes on an ECG with no type or rhythm (never sent before in his
    captures). The narrowing is how the next one names itself.
- **0.16.6: the PCS checks start as the owner's short list, and older revisions of the form
  are read** (the owner, 2026-12-10, after going through a stack of real ones: handwriting is
  never perfectly legible, about half the facilities still use an older form, and sending a
  crew back over a detail strains the facility more than a possible denial is worth: "if we
  don't give some space, then it will never be right"). What is ticked to start with
  (`PCS_CHECKS`, third value): the ambulance side; the picture is the form and whole; patient
  name first and last; a date of birth on it; a reason box; closest facility Yes/No, and why
  when No; originating facility and destination each with name, city, state and zip; at
  least one medical necessity item; single or ongoing (round trip or repetitive on an older
  form) with its date; signed; date signed; printed name of the ordering physician; printed
  name of the signer; a title; and the name close to the report's. **Everything stricter is
  still a tick box, unticked** (insurance, the condition, BLS/ALS/SCT, items 7/8/10, "due
  to", 60 days, street address, DOB/date/type/places against the run, what the reader was
  unsure of). A box he ticked or unticked himself keeps what he set: only untouched boxes
  follow the new defaults. The rules that came with it:
  - **Close, not equal, for the name** (`pcsNameClose`): the last name within a letter (two
    for a long name) of a word of the name on the paper, the first name the same way, as a
    prefix (Rob/Robert) or as an initial. A three-letter name must match (ROE is not DOE).
    Held against the form's patient, which is the facesheet's once one is read.
  - **Older revisions** (R-7-19 seen in the State's 2019 deck: no BLS/ALS/SCT, a "Type:" row
    of Discharge / Direct Admit / Appointment, no street address, Single / Round trip /
    Repetitive, item 13 "Other (specify)", "Printed Name of Attending Physician (if not
    signed by the physician)"). The reader goes by printed labels and answers
    **`NOT_ON_FORM`** for a blank or box that revision does not print; `pcsCheck` asks
    nothing of those (`N(k)`). Boxes with no key come back as text: `reason_other`,
    `necessity_other`, `title_other` (a title written after the name counts). On an older
    form a physician who signed and printed their own name has given the physician's name.
  - **Stickers**: the name and date of birth are read off a patient label when the blanks
    are empty. **Handwriting**: the prompt says to read it as a person would; "BLANK" is
    only for nothing written. What the reader was unsure of is its own check (`unsure`),
    off; `readable` is only "it is a PCS and the whole page is in the picture".
  - Tried live on made-up forms: the current form (four pictures, 62 of 62 boxes again) and
    R-7-19 twice (one complete with a sticker and untidy writing: nothing to change; one
    with eleven planted gaps: each one found, nothing else). Real ones not yet.
- **0.16.5: a paper that is removed or replaced takes its report with it** (the owner,
  2026-12-09: "no reason to stack those up"). `aiDocsDrop(ids)`, from `attRemove` and from
  the replace path of `attPut`, takes the report out of `qk.ai.docs`: it goes from the
  Attachments page and from "what the paperwork says" that the narrative is written from.
  `aiDocsUi` also shows no report whose paper is not in `attIndex` (drafts from before). What
  the paper put on the form stays (the patient, the reasons, the vitals): it was the medic's
  to change from the moment it went in. That includes a replaced PCS's reasons for the
  ambulance, which stay picked beside the new one's.
- **0.16.4: a template made from a run never takes the run's narrative** (the owner,
  2026-12-09: it is that patient's, and must not land on another patient's report; the
  narrative is not a locked field, so nothing else stopped it). `makeTemplateFromRun` drops
  `narrative.narrative.chiefNarrative` from what it offers and says so in the note ("Left
  out: the narrative (that patient's)"). A narrative typed into a template by hand, with its
  placeholders, is still allowed: do not lock the field. On Update, a template made from that
  run before this that still holds the run's narrative word for word loses it (this one path
  has no test). Not in `bodyFromModels`, which the AI's summary also reads.
- **0.16.2: the AI reads the HFS 2270, not the website's reader** (the owner, 2026-12-09: "the
  whole point of using the smarter ai is that it should be able to read it well enough"; he
  had taken it that the AI was reading it). Measured before switching, on two made-up filled
  forms, each as a clean scan, a tablet-style photo and a webcam-size picture
  (scratchpad `genpcs.cjs`, `cmp.cjs`): the website's reader (Google's form parser, boxes told
  apart by their place on the page) had 54, 54, 53, 62, 44 and 52 of the 62 boxes right, put
  names in the wrong blanks and missed the signature; the AI had 62 of 62 and every blank on
  all six. So `pcsRead` now calls `esosave-ai` (`read`, kind `pcs`): a prompt that lists every
  blank and every box by its printed label and asks only what is on the page, plus `unsure`
  (keys it could not tell) and `_whole_page`. `pcsReading` turns that into the keys `pcsCheck`
  already used (`_orig_*`, `_dest_*`, `completer_type_any_checked`, `_reader: 'ai'`), and
  `pcsAnswer` makes the reasons' labels the form picks from. **The extension no longer calls
  `validate-pcs` at all**; the additions made to it for 0.16.0 are unused (left in place, the
  website's own page is as it was). "The page could be read" is now: the title was found, the
  whole form is in the picture, and anything in `unsure` is named to the crew (a paper read
  before this keeps the older counts rule). A read takes about 17 seconds. The made-up forms
  were drawn by computer: real handwriting has not been tried. This supersedes the 0.15.80
  rule that the website's reader is the one.
- **0.16.1: "Take a photo" on a desktop browser takes it from the webcam** (the owner testing
  in Chrome at a desk, 2026-12-09: it only ever opened the file picker). A file input marked
  `capture` opens the camera on a phone or tablet and is ignored on a desktop. So where the
  device is not a phone or tablet (`camNative`) and has a camera (`camHas`, by
  `enumerateDevices`, which asks nothing), `attCapture` goes to `attWebcam`: the camera's video
  in the Attachments page, "Take the picture" (`camSnap`) makes the same `qk.shot` a photo
  makes. With no camera it falls to the file input as before; when the browser refuses, it
  says why and offers a file. **On a tablet nothing changed, and must not wait on anything
  before the input is clicked**: its camera opens only straight from the tap. The camera is
  stopped by `camStop` on every way out (a watchdog looks for the video every 0.7 s). The
  tests use a stand-in camera (`postMessage({ __esosaveCam: 'on' | 'denied' | null })`, only
  off ESO). ESO's page sent no Permissions-Policy when looked at, so the camera is allowed
  there; not yet tried with a real webcam on real ESO.
- **0.16.0: a Physician Certification is checked against the agency's own list of HFS 2270
  checks, ticked in Management (the owner, 2026-12-09, with the form R-08-24 and the State's
  2019 rules deck).** `PCS_CHECKS` in `content.js` is the list: `[id, group, on by default,
  the label of its tick box]`, in the groups of `PCS_GROUPS`. `pcsOn(id)` reads
  `settings.pcsChecks` (agency-only, admin-only to change; `saveAgency(['pcsChecks'])`), else
  the default. **To add a check: a line in `PCS_CHECKS` and its test in `pcsCheck`; nothing
  else.** `pcsCheck(reading, ctx, judge)` is plain code over what the website's reader read
  (`_raw_reading`), and every line it gives begins "Per HFS 2270 rules, " (his wording, so the
  crew and the facility know it is the form's rule and not an opinion). The rules:
  - **Read once, checked whenever it is shown.** `pcsRead` keeps the reading with the paper
    (`doc.pcs = { at, reading, judge, says }` in `qpcrAtt`); `aiDocLines` and `aiGen` work the
    list out from it with the checks as they are ticked now. So a tick changed in Management
    takes effect on a paper already read, with no second read; the paper is read again only
    when a new one is attached (Replace it). Never store the list of issues.
  - **"The page could be read" is a fact, not an opinion of the picture** (his words: not "a
    dark corner is too dark"). See 0.16.2 for what it rests on now. When the form was not
    found or is cut off, or when the page is the Medicar/Service Car side, that is the only
    line given: nothing else read off such a page can be trusted.
  - **Three checks are the AI's judgment** (`PCS_JUDGED`: the condition is a real medical
    condition, facility names are not abbreviations, what is ticked fits the condition). They
    are off until he ticks them, and the AI is asked (`esosave-ai` phase `pcs`) only for the
    ones that are on, when the paper is read, with the condition, the items ticked and the two
    facility names as written: nothing that names the patient. Its prompt says ok when in
    doubt, because a crew is sent back to the facility on its word.
  - **Checks against the run** are made only where both sides are known (`pcsCtxQuick` on the
    form, `pcsCtxRun` from ESO's models at narrative time), so the list can change by itself
    as the form is filled in.
  - **The billers get it with the check**: one entry `{ key: 'pcs', status: 'na', reason,
    pcs: { ok, issues, checkedAt } }` in `esosave_run_checks.checks` when a read PCS is
    attached; counted nowhere. The website's `EsoSaveCheck.tsx` shows it as a box of its own.
  - **The website's `validate-pcs` was extended for this (additions to the reading only; its
    own rules and answer are untouched, and its page still works as before):** every box it
    mapped, `service_unavailable_what`, `_form_page`, `_form_revision`, `_anchors_missing`,
    `_checkbox_count`. Its `errors` and `warnings` are no longer shown to the crew: the list
    here replaced them, which reverses the 0.15.80 rule that the website's rules were the
    only ones (he asked for his own list, with tick boxes).
  - (The reader this was first built on missed boxes; replaced in 0.16.2.)
- **0.15.99: the complaint's times are checked by arithmetic, here, and the narrative never
  carries both sides of a conflict (the owner's run, 2026-12-09: "how long" 30 hours beside an
  onset 20 minutes before the call; the review did not raise it, and the narrative wrote both
  and remarked on it).** Why: `REVIEW` (asks) and `GENERATE` (writes) are separate calls; the
  writer cannot ask and was told to use the whole run; and a model does not do sums reliably.
  Now: `aiTimeFacts(r, recordId)` works out how long (minutes), the onset against the dispatch
  (`run.dates.dispatchedDate` + `run.times.dispatchedTime`) and the last known well against
  the onset. The summary carries the result ("THE COMPLAINT'S TIMES, WORKED OUT FOR YOU", with
  "THESE DO NOT FIT: …" where they do not), and each misfit is a card of its own, put AHEAD of
  the AI's in `aiPre` (`src.localFixes()`), whatever the AI says: how long against the onset
  (`spansOff`: more than half an hour and half the longer one apart), and a last known well
  after the onset. Its bubbles say which is right, or that both are. `GENERATE` has a rule of
  its own: never two statements that contradict, never commentary on the chart; go by the
  crew's answer, and where nothing settles it claim neither. The Quick PCR's box does the same
  sum (`quickOnsetLkw().clash`): red, and not done, while an onset punched in does not fit
  "how long". **A check that is arithmetic belongs in code, not in the prompt.**
- **0.15.98: the Quick PCR's onset and last known well are one box (the owner, 2026-12-09:
  "just in case the onset isn't the same as last known well").** Question `onsetLkw`
  (`times2`), right under "How long has it been going on?". With nothing punched in it is as
  before: both are the time worked out from how long, before the dispatch, the last known
  well the same as the onset, both marked estimated. The box shows the two times, "Same as
  onset" (lit by default) and a number pad with the day (day of call or the day before):
  tap Onset or Last known well to say which the pad is for; tapping Last known well, or
  Same as onset when lit, gives the last known well a time of its own (`same: false`), and
  Same as onset puts it back. Answer: `{ o: {t, d}, l: {t, d}, same, on }`. `quickOnsetLkw()`
  is the one place the two times are worked out (the settle, the box and `quickAnswered` all
  use it). Not done while the last known well is apart and not punched in; a note when it is
  after the onset.
- **0.15.97: possible conflicts are a list of their own (the owner, 2026-12-09: "separate
  the possible conflicts from the score altogether", so a biller sees whether each is a true
  conflict before judging the report, and tells him of the false ones so the AI can be
  corrected).** `CHECK` returns `conflicts` (up to 8 sentences, each naming both sides and
  where they are) and is told they count for nothing else: never a reason for "fix", never
  lower a score, never in a "raise" list; the items and scores are judged as if each turns
  out not to be one. The `consistency` item is gone from the nine (now eight). The extension
  keeps them in `ai.conflicts`, shows them in a box under the final list (`[data-aiconflicts]`,
  `[data-aiconflict]`) and stores ONE entry of `checks`, key `conflicts` (status `na`). When
  the owner reports a false conflict, the fix is in what the AI is given (`aiRunSummary`,
  `aiSignatures`) or in `CHECK`'s wording. The crew's cards before the narrative ("Does not
  agree") are unchanged.
- **0.15.96: whether a report goes back is a RULE, not the AI's call (the owner, 2026-12-08:
  "it's basically finding something to send back for everything ... the idea is to get the
  billers to stop sending bs back").** `aiSendBack(scores)` in the extension (the function no
  longer returns `sendBack`): **YES** when documentation quality is under 80, or when the
  audit score is under 80 and `audit.limit` is "documentation" (documentation could change
  the outcome); **NO** otherwise, whether the audit score is good or bad (well documented and
  it holds up; or well documented and the call itself holds it down), with the line about
  incorrect data under it. The AI does NOT decide that data is wrong: what it doubts is in the
  checklist for a biller to look into. `why` is made by the rule from the scores' own "would
  raise it" items. The function's cap of 74 for three or more items to fix is gone, so a count
  of items cannot push a report under 80; `limit` "documentation" is only for a fact the crew
  could add that would change whether the claim holds up. **Do not hand this decision back to
  the AI.**
- **0.15.95: two things of ESO's own that the AI took for the crew's (the owner's first real
  scored run, 2026-12-08: "reconcile the lead-provider designation", "correct the adult male
  exam-model selection for the documented female patient").** (1) ESO's data names the
  provider signature lines `lead`, `first`, `second`, `third`; on its page each is just
  "Provider", and ESO Save itself puts saved signatures on the next free line. `aiSignatures`
  passed the key on as "lead provider", so whoever signed line 1 looked like the lead. They
  are now "provider line 1..4", and the section's heading says the line means nothing of the
  role. (2) `anatomicalFigure.anatomicalHumanModelType` is the figure ESO draws the body
  diagram on (its default is an adult male): left out of the entries. **When the AI raises
  something nobody charted, look for a field of ESO's own in what it was given (the owner's
  button shows it).**
- **0.15.94: the send-back answer as the owner settled it (2026-12-08).** One line: "Worth
  sending back to the crew for corrections?" It turns on whether a correction would CHANGE
  THE OUTCOME. Yes in two cases: something the crew can add or correct would change whether
  the claim holds up, or the AI itself sees data that is wrong or contradicts itself (a
  record known to be wrong is corrected whatever the outcome). No when it will not hold up
  whatever is added, or holds up easily as it stands: a gap like who took over care is not
  worth anyone's time then. Under a NO only (`[data-aisendrule]`): "Not worth sending back for
  the score. If any data in the report is incorrect, it still needs to go back to the crew to
  be corrected." That line is for wrong data the AI cannot see (a misspelled name). 0.15.93
  had added a second line ("Worth trying to get through an audit?", `worthAudit`) and an
  always-on rule: the owner did not ask for either and both are gone. **He asks to agree on
  the design in words before code when he says so: do that.**
- **0.15.92: worth sending back to the crew? (the owner, 2026-12-08: "at a glance whether
  it's worth the trouble").** `scores.sendBack = {answer, why}` from `CHECK`: yes only when
  what the crew could still add or correct would make a real difference (a contradiction that
  should not stand, a fillable gap that matters to the claim, poor documentation they can
  fix); no when the report is good enough (no nitpicking) or when the call itself holds it
  down. The function turns a yes into no when there is nothing to fix and nothing listed that
  would raise either score. Shown between the rings and the overall sentence
  (`[data-aisendback="yes|no"]`), stored with the scores.
- **0.15.91: two scores (the owner, 2026-12-08: "our own internal idea of what it should be
  ... gives billers a good idea of if it needs more or it's as good as it's going to get").**
  `CHECK` also returns `scores`: `quality` (documentation quality: how complete, consistent
  and well written FOR THE CALL IT WAS) and `audit` (audit readiness: how the record would
  hold up to a Medicare audit of the transport, which depends on the call itself; `null` when
  no one was transported), each `{score, says, raise[]}`, audit with `limit`
  (documentation | call | none), and `overall`, one sentence reading the two together. The
  function keeps them from contradicting the list: any item to fix caps quality at 89, three
  or more at 74; necessity to fix caps audit at 64. Shown at the head of the final check
  (`aiScoresHtml`, `[data-aiscore]`, `data-band`: 80+ green, 65-79 yellow, 50-64 light red,
  under 50 dark red) and stored for the billers as ONE entry of `checks`, key `scores`
  (status `na`, so not counted). Never present them as a prediction of payment.
- **0.15.90: the billers' row goes under the run's number as it is when the narrative is
  generated (the owner, 2026-12-08: the check said the number was not in the call log, he
  corrected it, and the row still went under the old one).** The row was stored under
  `ai.run`, set at the FIRST check; the final check's call-log line already used the new
  number, so the live row read "Run 261207-075 is in the call log" under run_number
  261208-1121-RMEDEMS. Now `st.run` is refreshed from the page each time `validate` and
  `summary` run (`valIssues` and `runModels` both carry `incidentNumber`), `aiGen` sets
  `ai.run = src.run` before storing, and `aiStoreChecks(ai, sent, was)` first renames an
  earlier row of the same run (`ai.storedRun`) to the new number. **Do not read the run's
  number from `lastStatus.runs` for this: it lagged behind the page in the test.** The row is
  written once, by Generate narrative, after the final check; Check PCR stores nothing.
- **Necessity is not asked about when it is established (the owner, 2026-12-08: asked whether
  a STEMI patient on the monitor could have ridden in a wheelchair).** `REVIEW` first decides
  whether the run documents one reason Medicare accepts (an emergency with acute symptoms, an
  alert, cardiac monitoring or a 12-lead, an IV or medication, oxygen, ALS care): if so it
  raises nothing under "necessity" and never asks whether the patient could walk, sit, pivot
  or ride seated. Those facts are asked only when no accepted reason is documented. `CHECK`
  passes necessity on one documented reason.
- **0.15.89: "Where the patient was left, and how" (the owner, 2026-12-08).** ESO asks no
  further than how the patient left the ambulance, and the AI asked it of every transport. On
  a call with a destination (`aiPartsOf`: `atDestinationTime`) the notes page has a box of its
  own, part `left`, between "During transport" and "At drop-off": `AI_LEFT`, three questions
  (`w` where in the receiving place, one; `o` left on or in, one; `h` how moved over, all that
  apply), picks kept as `w:ed`, `o:bed`, `h:sheet` in `notes.left.p`, a text box for the room
  or bed. No Nothing of Note. Done when each question has an answer, or there are words
  (`aiNoteDone(n, part)`). It reaches the AI with the notes as "Left in: … On or in: … Moved
  over by: …"; `REVIEW` is told it is documented and to raise it only when it does not fit the
  run; `GENERATE` ends T with it. The three "Patient transferred to …" sentences are out of
  the AI's drop-off box.
- **0.15.88: a bubble that has gone to ESO comes off like any other (the owner, 2026-12-08:
  "it will not let me take the first bubble picked off ... this cannot happen").** In the
  Quick PCR's all-that-apply entry pickers (`LISTED`: history, allergy, medication, sign,
  protocol; the bubbles and the More list both go through `quickListToggle`) an entry marked
  `sent` could not be un-picked. Now it is taken off the form at once and remembered in
  `qk.gone` (`{root, kind, r, t, key, id, n}`, kept in the draft); picked again before the
  send it is simply back, still `sent`. Send to ESO passes `remove` to `fillTemplate`, which
  finds the rows on the run (`row[key] == id`) and sends ESO's own delete: `DELETE` at
  `root.['<itemId>']`, the collection's own `fieldRef` and `dataType`, value null (captured
  from ESO's screens for treatments and protocols; a history, medication or allergy is
  addressed by the id of what it is, as ESO's own ops are). The review says what comes off.
  The same for a choice of an all-that-apply FIELD: what each sent (`qk.multi`, set in
  `quickSent` from the send's body) is compared in `quickBody`, and a choice un-picked since
  goes as `del` (a DELETE of that value). **Never make a picked bubble that cannot be
  un-picked.** Still as before: a single-choice answer cleared after a send is not cleared in
  ESO. (Since 0.18.0 a vital, treatment or assessment that was sent is changed or removed on
  the form itself: see 0.18.0.)
- **0.15.87: a test call agrees with itself.** `TEST_CALLS` pinned only the impression, so
  the STEMI call took the first bubble for "What was it dispatched as?" and for the protocol
  and went to ESO as a stroke dispatch on the stroke protocol (the owner, 2026-12-08). Each
  alert scenario now pins `emd`, `s:sign` and `s:protocol` too (the `LISTED` branch of
  `quickTestFill` takes a pin). Nothing on the form itself picks the dispatch complaint or a
  protocol: on a real call they are the crew's taps. The run kept for test calls still holds
  what earlier test calls of another kind sent to it, so the AI check finds real
  contradictions on it; that is the test run, not the form.
- **0.15.86 (the owner's first real trial, 2026-12-08): what the AI was not being given, and
  Acknowledge.** `aiRunSummary` read the run through `bodyFromModels`, the TEMPLATE reader,
  which leaves out every date and time and everything typed on the Patient and Billing pages,
  and ESO's field list has no scene or destination at all. So the AI asked where the patient
  was picked up on a hospital scene and for a last known well time that was on the run. Now:
  "WHERE THE PATIENT WAS AND WHERE THE PATIENT WENT" (`incident.scene` / `.destination`,
  `predefinedAddress` or `manualAddress`: `locationTypeID` named from `facilityTypes`, the
  facility's name; never an address, never the name typed for a home); every date/time field
  (never dob); each entry's own times (`rowOf`); `AI_TYPED` (the transfer's written
  justification and comments, dispatch nature, weight in kg). **When the AI asks for something
  that is on the run, first look at what it was given**: the owner has a button for it at the
  foot of the check ("What the AI was given (owner)", `[data-ai=given]`, `aiGiven`, never
  stored). `REVIEW` is told: trust the run's filled fields, never ask where the patient was
  picked up, never offer an answer the run rules out, two sets of vitals close together are
  normal, and a bubble is a complete answer (never "give time"). **Acknowledge**
  (`[data-aiack]`, `x.ack`, `aiDone`): closes a card; with words they go in the narrative,
  with none the narrative says nothing of it; a `conflict` card is not closed without words.
  It goes to the AI as an answer starting "ACKNOWLEDGED BY THE CREW" (`aiAnswers`), which
  `GENERATE` and `CHECK` know, and to the billers as extra `checks` entries with `ack: true`,
  status `na` (see `docs/billers-check-prompt.md`: the website has to be told to show them).
  A treatment's complications are never set by the Quick PCR itself (a new treatment starts
  with what it is and who did it); a template made from a run carries that run's.
- **0.15.85: the AI never asks for what ESO's validation guarantees (the owner, 2026-12-08:
  "by definition if the narrative is the only validation left, then the signatures are
  present").** `aiRunSummary` opens with "ESO'S OWN VALIDATION: Passed…", and when
  `aiSignatures` reads nothing it says the detail could not be read, never "nothing signed".
  `REVIEW`, `GENERATE` and `CHECK` in `esosave-ai` are told the report has passed ESO's
  validation: never raise a required field or signature, never ask who signed; "signatures"
  is raised in one case only (the owner, 2026-12-08: ESO's section one is "patient or
  parent" and does not say which): when the run shows the patient could not have signed (a
  minor, unresponsive, altered) and nothing says who signed in their place, ONE card asks who
  signed in the patient's section and what they are to the patient, for the narrative to
  state. Never whether there is a signature, never "sign again". S says signatures were
  obtained as documented when no detail could be read. The stand-in AI's example cards no longer ask for a signature.
- **0.15.84: the owner's last word on where it lives (2026-12-08). Nothing of the AI is on the
  Quick PCR**: the `nar:*` questions, `aiOff`, `note` and the `narrative` question are gone
  from `QPCR` (so the form writes no narrative), and so are `aiSrcQuick`, the card and
  `qk.fixed`. The one way in is the button in ESO's narrative box ("Generate AI Narrative").
  The window (`aiEsoDraw`) has two pages. `step: 'notes'`: `AI_PARTS` boxes for
  `aiPartsOf(run)` (from `run.times`: `atDestinationTime` means transported, `atPatientTime`
  a patient, `onSceneTime` a scene; no times known: every part), each `{ p, t, none }`, red
  until `aiNoteDone`; "Nothing of Note" is the button, not the list's first sentence; Speak is
  `aiMicToggle` (its own small recorder, also on the cards); the submit is Check PCR
  (`aiPre`), disabled while `aiNotesOpen`. `step: 'check'`: `aiPanelHtml`, with "My notes of
  the call" to go back (changed notes are used by `generate`, never re-checked). State is
  kept as `ainar:<run>` in storage (purged with the run), saved at once on Cancel; notes once
  typed on the Quick PCR are brought over the first time. The prompts say: think about this
  run, not a fixed list; "Nothing of note." closes a part; **medical necessity is the AI's to
  work out, never asked of the crew** (the owner does not trust crews' reasons), still never
  invented. The Quick PCR's Ambulance necessity question is unchanged (a transfer's
  Justification for Transfer comes from it); on a 911 call its picks now go nowhere: ask the
  owner whether to drop it there.
- **The owner's rules for when it may run (2026-12-08, 0.15.83). Do not loosen them.** "A QA
  after the fact ... given back for corrections before the narrative": it is not to be used
  as a validation of what is left, and not run over and over ("wasting money"). So: no
  Check button until ESO's validation has nothing left but the narrative (`src.left()`: the
  form's `qk.val` or `aiEsoVal`, both free; ESO's box shows a disabled grey line,
  `data-aieso="wait"`); `aiPre` validates first and never calls the function while ESO wants
  anything; a review counts (`ai.audits`, at most `AI_AUDITS` = 3) and Check again is offered
  only when `src.stamp()` (the run's `lastSavedAt`) is past `ai.stamp`, or when the AI's part
  failed (`ai.failedAI`, not counted); `aiLook` re-reads ESO's validation alone; Generate is
  offered only when `aiOpen(ai)` is 0 (every card answered) and ESO is clear.
- **The check is cards to answer** (0.15.82; the owner: "that should be what they see and
  correct ... then generate is at the bottom of those fixes"). `aiPre` asks the function's
  `review` phase once (it replaced `check` + `analyze` before the narrative): `fixes` (kind
  conflict or missing, area, issue, question, quickAnswers, and for a conflict the `field`
  and `tab` exactly as the summary names them) and `passed`. `ai.qs` holds the fixes,
  `ai.ans[id] = { p, t, applied }`. `aiFixField` links a fix to one of ESO's own fields only
  when exactly one non-entry `singleselect` (with a list) or `boolean` field has that name on
  that tab; then the card's bubbles are that field's own choices and `aiApplyFix` saves the
  pick through inject's `aiEdit` (`saveOpsIsolating`, like a template's field) and, from the
  Quick PCR, also sets `ed.fields` and `qk.fixed` (re-applied at the end of `quickSettle`, so
  an answer of the form does not put the old value back). Entries, multi-selects and typed
  fields are never written from a card: they are answered in words. The final `check` (after
  the narrative) is unchanged and is what `aiStoreChecks` stores.
- The owner dropped pulling ESO's changes back into the form's answers (2026-12-07, "forget
  the back to the pcr then if that is difficult"); my reading of that sentence, said back to
  him. Sending the form to ESO as it is filled is still open.
- **Two features**: `ai` (check and narrative) and `aiPaper` (read on attach, put on the form,
  the tip's extra sentence). With `aiPaper` off, `aiPapersQuiet` reads at check time whatever
  pages are still on the device, for `says` only (`quiet: true`: no report, nothing put in; a
  PCS by `validate-pcs`, a printout by `read`/`strip`, anything else but a facesheet by
  `read`/`notes`). A paper sent to ESO stays on the device as `kept` while the AI is on, and
  goes when the narrative is generated (`aiPapersDone`) or with the run.
- Monitor vitals get their methods ticked (`Cuff - Automated`, `Electronic Monitor - Cardiac`,
  `Computer Interpretation`), matched by name in ESO's own lists.
- State is `qk.ai` (in the draft): `qs`, `ans`, `last` (what the AI wrote, to tell a narrative
  the medic changed), `checks`, `checkedAt`, `run`, `entry`, `docs`. UI: `aiNarrativeUi` (on
  the narrative card), `aiCheckUi` (under it), `aiDocsUi` (Attachments page), `aiWire`.
- The check (`aiCheck`) is four lines worked out here (`callLog`, `eso`, `paperwork`,
  `narrative`) and nine from the function; `aiStoreChecks` upserts one row a run into the
  website's `esosave_run_checks` (`on_conflict=run_number`), and `quickSent` marks it
  `sent_to_eso`. **That table is the website's to make** (the prompt for the website's own AI
  is `docs/billers-check-prompt.md`); until it exists the write fails quietly.
- **ESO's narrative field is `narrative.narrative.chiefNarrative`, ref `CHIEFNARRATIVE`**
  (string, 32000; catalog of 2026-12-07). Until 0.15.80 the form's `narrative` question asked
  for `NARRATIVETEXT`, a name only the mock had, so on real ESO the Narrative card (and the AI
  button on it) was never drawn: the owner could not find where to start the AI. The mock has
  the real name now. How ESO itself saves a narrative has never been recorded: the fill sends
  an EDIT of that address as a string; watch the first real one.
- **A PCS is read by the website's own function `validate-pcs`** (0.15.80; since 0.16.0 only
  its reading is used, and what is to change comes from `pcsCheck`, see above; Google Document AI
  over the HFS 2270's boxes, then the website's deterministic `validate`: its `errors` and
  `warnings` are "Wrong with this paperwork", its `medical_necessity_reasons` labels are
  mapped by `PCS_REASONS` to `NECESSITY.transfer` keys). It takes `{ imageUrl }` and a data
  URL works. The owner's rule: that reader is the one to tweak, not a second set of rules
  here. Only the first page goes (the next page of a packet is another form). The reasons are
  kept as `doc.hold` and go in by `aiDocsSettle` (from `quickSettle`) once the call is a
  transfer that was transported; `aiDocLines` words the report for the kind of call as it is
  now. The live function's code can be read with the Management API
  (`GET /functions/<slug>/body`), which is how its rules were learned.
- `attShow` shows a paper large (canvases; a PDF opens in a new tab); a sent paper's pages are
  no longer on the device, and its row says to delete it in ESO.
- Paperwork (`aiReadDoc`, from `attKeep` and `attFiles` when the feature is on; the older
  on-device facesheet reader `attReadFacesheet` is the path when it is off). The owner's rule:
  **put it in, do not ask; then say what was put in and what could not be.** A facesheet's
  answer is shaped like `parseFacesheet`'s so `facesheetPlan` and `attFacesheetApply` do the
  rest. A PCS is given `NECESSITY.transfer` and answers with its keys: they are added to the
  `necessity` answer (so `quickJustification` carries them to ESO), and its `problems` plus a
  name that is not the form's patient are "Wrong with this paperwork". A monitor printout's
  vitals become `vital` items at their printed times (`MAP` of the function's names to ESO's
  member fields; merged into an unsent entry of the same minute), with the ECG type, rhythm
  and notes only as the monitor printed them. Only these three kinds are sent to be read.
- **The AI cost count (2027-01-01): do not take it out, and do not deploy a copy without it.** The website now counts
  what every AI feature costs (table `ai_usage_daily`, written through the database function `ai_usage_add`; both
  are the website's and already exist: nothing is made in the database from here). Each function carries the same
  block, "// ---- AI cost count ----", right under its opening comment: it wraps `fetch`, reads a copy of each
  OpenAI answer after the fact, and adds the tokens under its `AI_FEATURE`. Here that name is exactly `"ESO Save"`
  (any other spelling makes a second row on the website's cost screen). The block came from the website repository's
  `supabase/functions/dispatch-help/index.ts` (branch `claude/fix-pcr-permissions-PHg16`) and only counts: it must
  never change what the function does. The website's session had put it on the running copy first (version 30,
  from the built code, with a copy of this function recovered into the website repository); the owner asked for it
  in this source so a deploy from here keeps it. Done: pasted, and deployed from this source as version 31 with
  `verify_jwt` true. Before deploying, this source and the running copy were compared with types and formatting
  removed: identical. Checked after: one made-up review through the deployed function, and today's "ESO Save" row
  went from 1 call to 2, still one row. **This repository's `index.ts` is the source to deploy from**; the copy in
  the website repository is the built form of the same thing.
- Deploying the function: the Management API, `POST /v1/projects/<ref>/functions/deploy?slug=esosave-ai`
  (multipart: `metadata` JSON with `entrypoint_path`, `name`, `verify_jwt: true`; `file`), with
  a token of the owner's. The owner asked for it to be deployed from a session (2026-12-07).
  **Deployed 2026-12-07** (the token is a network secret for `api.supabase.com` on the owner's
  cloud environment; a session there sends any placeholder bearer and the proxy puts the real
  one in; the first deploy call can answer 502, the second went through). `MODEL` is
  `gpt-6.2-astra`, the model ID the owner read off his OpenAI page; it is a reasoning model, so
  the function sends no temperature and leaves room in `max_completion_tokens` for its
  thinking. After any change to the function file, deploy it again and run a made-up call
  through it (never a real patient's). Tried live that day with a made-up fall and three
  made-up papers: questions about 10 s, narrative about 11 s, check about 15 s, each paper 5 to
  7 s; the narrative kept to the headings and invented nothing; the check is given the crew's
  answers to the AI's questions too (0.15.78), since without them it called them unsupported.
- The mock: `/__fn/esosave-ai` (calls kept at `/__fn_ai`; `control.aiDown`, `aiQuestions`,
  `aiRead`), and the table `esosave_run_checks`.

## Send to Ruralmed: the waste form (0.15.75)

The owner's design (2026-12-07): ESO only, never in the Quick PCR; a button next to OK in ESO's
Controlled Substances form "so they don't miss it", with the owner's note (`WASTE_NOTE`, their
words). All in content.js (`layoutWaste`, `wasteRead`, `wasteOpen`, `wasteDraw`, `wasteSend`),
plus inject.js `wasteInfo` (Flowchart treatments, date of birth, weight, primary impression,
from `currentModel`).

- ESO's form (capture of 2026-12-07): `<eso-shelf>` > `<controlled-substances-signatures>` >
  `shelf-panel` with `h1` and `.shelf-header-controls button` OK; three entries
  (`ng-repeat="i in [0, 1, 2]"`), each with `eso-field[data-field-ref]`
  `CONTROLLSUBSTANCEMEDICATION` (`.display-value`), `CONTROLLSUBSTANCEAMOUNT` (input),
  `CONTROLLSUBSTANCEWITNESSAGENCYPERSONID` (`.display-value`), `CONTROLLSUBSTANCEWITNESSNAME`
  (input), `CONTROLLEDSUBSTANCEWITNESSTITLE` (input, spelled that way) and an `eso-signature`
  (`.signing-area`, `signed-bg` when signed, a canvas). The form is read from the page, not the
  model, so what is on screen is what goes. The element itself can have no size: `wastePanel`
  goes by its `h1`.
- The button is ours, fixed, in the shadow root, placed left of OK each layout pass, and gone
  whenever OK is not the top thing at its own middle (a list or the signing pad over the form).
  The note is a plain element put in as the first child of the form's `main .content` (marked
  `data-esosave-waste-note`), so it scrolls with the form and covers nothing; it is taken out
  with the button. It is the one place ESO Save puts an element inside ESO's own markup.
- **The website's current code is NOT on `main` of `rmedwebsite`.** `main` stops at
  2026-04-22; the live site's work is on the branch `claude/fix-pcr-permissions-PHg16`
  (1,800 commits ahead, pushed daily, seen 2026-12-09; it has `netlify.toml`). A clone that
  fetched only `main` looks months stale: that is what made me call the repo stale on
  2026-12-07 and build the first waste form wrong. Fetch that branch by name before reading
  the site's code. The website's own AI works on that branch too, so nothing is pushed to it
  without the owner's say-so. **The owner's say-so, 2026-12-09: the ESO Save parts of the
  site are edited from here** (so he does not have to carry prompts to the other AI): that is
  `src/components/billers/EsoSaveCheck.tsx` (the badge, the chips, the panel) and nothing
  else of the site without asking. Fetch the branch first (the other AI pushes to it daily),
  run the site's own gate (`npm run typecheck:fatal`, `npx vite build`), commit, push to that
  branch; the push does not go live until the owner deploys. Its `CLAUDE.md` holds live keys:
  never print or copy them. When the shape of `checks` changes here, change that component in
  the same piece of work. For the shape of live data, still check the live table's
  structure with the Management API, names and types only, never
  the values (`jsonb_each` / `jsonb_typeof` over recent rows, `information_schema`,
  `pg_policies`, `pg_constraint`). The first waste form (0.15.75) was built from the repo and
  lacked the tag numbers; the owner caught it.
- The live drug form (`form_submissions`, `form_type` `drug_form`, seen 2026-12-07): ONE row a
  form, `{ form_id: null, form_type, data, submitted_by, status_flag: 'red_alert',
  is_expiration_check: false, expiration_data: null, source: 'web' }` (`source` has a check:
  'app' or 'web' only). `data`: `date` (yyyy-mm-dd), `ambulance_number` (the drug box number),
  `old_tag_number`, `new_tag_number`, `old_tag_missing` (the "No Tag Present" tick),
  `crew_members[]`, `medications[]` of `{ drug_name, drug_dosage, drug_route, drug_time,
  indication, replaced, waste_amount }` with the first one repeated at the top level,
  `run_number`, `patient_age`, `patient_weight`, `notes`, `signatureParamedic { userId,
  dataUrl, name }`, `witnessName`, `signatureWitness { dataUrl }`. `drug_route` is one of IV IM
  IO PO SL IN ET. Then the website's two messages to `functions/v1/send-notification-email`
  (`SITE_FN`; categories `form_drug_administration_red_alert` and `form_drug_administration`).
  The box number and the two tag numbers are three different things (the owner, 2026-12-07).
- The site is moving to real sign-ins (there are `authenticated` policies beside the `anon`
  ones, and an `auth-migrate` function). ESO Save writes as `anon`: if the anon policies are
  ever dropped, the waste form, the Billing tab, the settings and the templates all stop. Say
  so to the owner before that happens.
- A run a form went for is remembered a week (`wasteSent` in storage): the button says so and a
  second send is asked about. Switch: `wasteForm` (`#qwaste`).
- The mock: `app.openControlled(entries)` builds the form; `/__db/form_submissions`;
  `/__fn/send-notification-email` (read back at `/__fn_mails`); the Flowchart's real `measure`
  field. The mock's treatment list has no narcotic, so the test wastes Aspirin.

## Billing (0.15.74)

A tab of the card (`billingUi`, `billFind`, `billMark`, state `bill`), shown where
`can('billing')`: the owner, and managers given the `billing` permission (`PERMS`).

**The list.** `pipeline` (inject.js) keeps ESO's own `POST /PatientCareRecords/Search` body, less
its page, as `S.listQuery` (and `S.listFilter` in the status: the days, how many filters besides
the status, the status values). `listRuns` asks the same question again 100 at a time (as ESO
does), or two days with no filters when the user picks their own. Real ESO (capture of
2026-12-07): the list's status filter reads "Draft, Mobile, Locked" and its body carries three
values for `PCRSEARCHSTATUS` item 6; rows are drawn `locked-bg` or `unlocked-bg`. Locked is
value 2, the one the Not sent list has always used. A second search, the same filters with the
status forced to `[2]`, gives the locked runs; a row is `locked` only if it is among them and
its `status` does not say otherwise, `open` only if it is not among them and its status does not
say locked, else `unsure` and nothing is done with it. Nothing rests on one sign, because a
wrong answer becomes a wrong notification to a crew or a wrongly cleared run. `S.listSeen` (in
the capture) keeps the filters and the count of each `status` that came back: the real words of
`status` have still not been seen (that capture was from 0.15.65).

**The website's side**, read from its code (`readysetcomedy-prog/rmedwebsite`; the owner gave
this session read access on 2026-12-07), all with the anon key the website itself uses:
- "Incomplete" is `biller_row_highlights.highlight_color` 'R' (red) or 'Y' (needs corrections)
  for a `call_log_entry_id`, with `cleared_from_incomplete_at` null; the Incomplete page lists
  exactly those. Row-level security is off on that table and on `biller_highlight_history`.
- Mark incomplete (`BillersPage.handleColorClick`, `IncompletePage.handleRedHighlight`): POST
  `biller_highlight_history` `{ call_log_entry_id, previous_color, new_color: 'R',
  previous_focused, new_focused, changed_by }`; PATCH the entry's highlight `{ highlight_color:
  'R', highlighted_by, highlighted_at, last_incomplete_at, cleared_from_incomplete_at: null }`
  or POST `{ call_log_entry_id, highlight_color: 'R', focused: false, highlighted_by,
  last_incomplete_at }`; once at the end PATCH `biller_highlight_history?undone=eq.true`
  `{ undone: false }`. The trigger `notify_incomplete_assignment` then alerts and pushes to the
  crew: wanted, and why the user is asked first and rows already red or yellow are skipped.
- Mark done and clear (`IncompletePage.handleToggleDone`, `handleClearFromIncomplete`): upsert
  `incomplete_run_status?on_conflict=call_log_entry_id,user_id` `{ call_log_entry_id, user_id,
  not_mine, marked_done: true, marked_done_at }` (`Prefer: resolution=merge-duplicates`; its
  insert policy needs `user_id` to be a real user) only where nobody has marked it done, then
  PATCH the highlight `{ cleared_from_incomplete_at }`. The colour is not touched: on the
  Billers page a red or yellow row with a done mark blinks (`isFullyComplete`).
- `highlighted_by`, `changed_by` and `user_id` are the website's `users.id`: `billWho` takes the
  one user whose first and last name match the ESO login (`sameCrew`), and nothing is written
  where there is not exactly one.
`billPlan(row, entry)` is the one place that says what is done with a run and whether it starts
ticked. If the website changes how it marks a run, change `billMark` to match it. The website
repo's own notes hold live keys: never copy anything from them into this (public) repo.

## Folders, the Tip, and a person's signature (0.15.70)

`SETTING_FOLDERS` is the one list of folders: Settings draws it (`fold(key, title, body, sub)`,
`<details class="fold" data-fold>`), and Management's Settings locks uses the same list. A setting
named in no folder is shown under "Other", so add a new setting's key to a folder. What is open
is `openFold` (storage key `folds`, this device only). Management's parts are folded in
`managementUi` by `mfold` from their `.mh` titles (`m:<title letters>`).

Every quick button or automatic fill on ESO's pages has a switch in `SETTING_DEFS` (the owner's
rule, 2026-12-06): the owner can lock it on or off for everyone, and unlocked it is each person's
own. A new one gets its own entry (open and on to start with, unless the owner says otherwise),
its key in `ALL_SETTINGS`, `DEFAULT_SETTINGS` and a folder of `SETTING_FOLDERS`. `quickFacilities`
is every quick button on the Scene and Destination locations (the saved-facility chips and the
type rows `scenetype`/`desttype`), so locking it off leaves the CAD import as their source;
`quickVitals` is the copy button on saved vitals (0.15.71).

Speak (0.15.72): `micHtml(q)` puts a button on every `ai` box (`pl` questions with `ai` and a
`box`, and the `text` question `note`); `micStart` runs the browser's `SpeechRecognition` /
`webkitSpeechRecognition` (`continuous`, `interimResults`, en-US), `micCommit` adds each final
phrase to the answer as a sentence. Not verified on a real iPad: whether Safari gives a web
extension's content script speech recognition on ESO's page, and its permission prompt. The
audio goes to the browser's speech service (Apple's on an iPad, Google's in Chrome): say so if
asked; nothing but the words is kept. Outside ESO `StandInSpeech` takes words from
`postMessage({ __esosaveSpeech: 'interim' | 'final' | 'error' | 'end', text })`, for the tests.

`ATTACH_TIP` (content.js) is the text of the **ⓘ Tip** beside Attach in the Quick PCR's tab row.
**Update that text when the AI reads the paperwork**: say what each kind of paperwork really
fills by then (the owner's instruction, 2026-12-06). Today only a facesheet fills anything.

`settings.signature = { pid, strokes, auto, at }`: in `ALL_SETTINGS` (so it rides in the person's
row) but with no `SETTING_DEFS` entry and filtered out of `locksIn`, so it can never be locked
(the owner: each person's own). `pid` says whose it is; `mySig()` and `sigOf` use it only for
that person, and `syncUser` drops another login's. Strokes are ESO's own format, taken from
recorded runs: each stroke a flat list x, y, x, y…; the op is `EDIT …providerSignatures.<slot>ProviderSignature.strokes`,
`dataType: 'strokes'`, `isComplexType: true`, value `{ strokes, signTimestamp: 'MM/DD/YYYY HH:MM:SS' }`,
after `EDIT …<slot>ProviderId` (singleselect, the crew row's `itemId`); refs `LEADPROVIDER`,
`LEADPROVIDERSIGNATURE`, `FIRSTPROVIDER…` (seen), `SECONDPROVIDER…`, `THIRDPROVIDER…` (by the same
pattern, not seen). ESO's pad is `<eso-signature-pad width="600" height="250" origin-x="35"
origin-y="172">` and the model calls strokes `isNormalized`; recorded signatures run x 0…0.84,
y -0.2…0.014. The pad here (`SIG`) therefore measures from the line's start in pad widths, x and
y alike. **The y scale is inferred, not proven** (it could be pad heights): if an auto-filled
signature looks squashed or stretched beside one signed in ESO, ask the owner for a capture of a
provider signature drawn as a line along the signature line and a line from the top edge to the
bottom edge of the box, and fix `SIG`. On real ESO (capture of 2026-12-07, 0.15.73) an
auto-filled signature was taken and shown as signed, and all four provider lines are labelled
just "Provider": so `autoSign` (content.js, after each status) asks the page world's `autoSign`
for each crew member of the open run not in `run.autoSigned`, at once, with no regard to roles
(0.15.74; before, it waited for a Lead role). inject.js reads the Signatures view, puts the
person on the line that already names them or else the first free of lead, first, second,
third, never touches a line that is signed or names someone else, writes one `saveOps` batch
(`synthetic: 'autosign'`) and marks `run.autoSigned[pid]`.

## Attachments: the camera is in the Quick PCR

**Read 0.20.11 above first: on an iPad carrying the app, the Quick PCR opens the APP'S SCANNER; the
in-page camera described below is for where there is no app.**

The owner's ruling (2026-12-06, 0.15.68): the paperwork camera is **not on ESO's own pages at
all**, not even as an option. Nothing catches ESO's Camera or Add Attachment, nothing names its
uploads; `sendAttachment` (inject.js) only keeps `run.attachments` current. Do not put a scanner,
a type question or a facesheet fill back on ESO's pages. The setting `scanDocs` is gone.

In the Quick PCR (`quickAttView`, `quickAttWire`, the `📷 Attach` button after the Review & Send tab in `quickFrame`):
the type bubble's own tap opens `<input type=file accept="image/*" capture="environment">`
(`attCapture`: it must be in the tap, so the one-per-run question is drawn on the page, never
an awaited dialog). `photoCanvas` → `findPage` (Otsu, the largest bright patch, its four
extreme points; null unless the patch is clearly a four-sided page, and then the whole photo is
kept) → `warpPage` (`homography`, bilinear). Corners by hand: `s.adjust`, four dots on an SVG.
Pictures are drawn on canvases, never `<img>` (ESO's page decides what an image may load).
From a file (0.15.69): `attFrom()` (`qk.attFrom`, else the camera on a touch device and the file on
a computer); the same input without `capture`, `image/*,application/pdf`, `multiple` unless the
kind is one a run. `attFiles`: pictures → the pages of one document as they are (re-encoded JPEG,
no `findPage`, no preview); each PDF → a document by itself (`pdf: true`, `names: [its name]`, the
data URL kept whole, 20 MB at most) uploaded with `ext: 'pdf'` and `names` (`uploadScan` uses a
page's own name where one is given). `attPut` is the one place a page joins a document.
Storage: the index `qpcrAtt` (`{ run: [{ id, type, n, at, replace, queued, sent, failed,
error, done }] }`) and the pages `qpcrAttP:<run>:<id>` (JPEG data URLs, 0.85, long side at most
2000), apart from the draft so it is not rewritten at every tap. PHI: this device only; the
capture leaves the pages out (background.js). `quickSend` counts them; `onTemplateFilled` (or
`quickSend` itself when there is only paperwork) calls `quickAttSend` → `attPump`, which hands
each document to the page world's `attachUpload` (`uploadScan`: ESO's own multipart POST,
`description` = `<incident>:<type>`, `…PhotoN.jpg`) and waits for its `attached` event
(`attWait`). `net: true` (no signal, 502/503/504, no session) leaves it `queued`: `attRetry`
(every status and every 5 s, 15 s apart) sends it again from any ESO page, only the pages not
gone yet (`done`), under a lease so two tabs do not both send. A refusal is `failed`, shown in
red, not retried by itself. Sent: `sent` set, its pages removed. A run with a queued document
is kept by both purges (content.js `purgeLocked`, background.js `purge`); pages go with their
run, and one never sent goes after 30 days. `purgeLocked` used to clear a run nothing had been
saved to yet (no batches), and with it the form's draft and pages: the Quick PCR is filled before
its first send, so such a run is now kept while it has a draft (`qpcr:<run>`) or a page not on
ESO yet; and the index is read again before the purge changes it (never an old copy written back). Desktop uploads through ESO's dialog stay ESO's
own. Facesheet photos and recordings are PHI: they live in the scratchpad only, never in the
repo. The parser's fixtures in `test/e2e.test.mjs` are made up.

## Validation outlines

`validateRun` (inject.js) GETs ESO's own `/PatientCareRecords/{id}/Validate?lrIsLinked=false`
after each tab load and each acked save (and takes the answer when ESO's summary fetches it).
`applyValidation` reads each `eso-field`'s ref through AngularJS's model controller
(`angular.element(el).controller('ngModel').$viewModel.fieldConfig()`, the way ESO's own
"take me there" matches a field), falling back to the `ng-model` path's tail, and sets
`esosave-val-err` / `esosave-val-warn` plus a `title`. Row issues (`ids` set) are skipped.
Open setting `valHighlight`, on by default. The mock fakes `window.angular` for its fields.

## Refused saves

A refusal (`reject`, status `rejected`) is settled by `settleRejected` (inject.js) after each ack
and when the stored runs are loaded: any of its ops whose address (keys resolved through the
run's `keyMap`) a later acked batch carries is removed, and a refusal with none left becomes
`dropped` with `settled: true`. The card's red count (`barState`) is only the login's own runs
(`mine`) that are not locked, and `buildStatus().rejected` leaves locked runs out. A refusal never
keeps a run on the device: `purgeLocked` (content.js) and `purge` (background.js) skip only runs
with held changes or held sends.
