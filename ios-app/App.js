import { useEffect, useRef, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { Animated, Image, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import DocumentScanner, { ResponseType } from 'react-native-document-scanner-plugin';
import { Directory, File, Paths } from 'expo-file-system';
import EsosaveBle from './modules/esosave-ble';

// The app carries the ESO Save extension for Safari, and lends it a document scanner: the
// extension opens esosave://scan?type=…&record=…&incident=…&pages=N from ESO's Attachments
// dialog, the pages are scanned here (VisionKit: edges found, page straightened) and left in the
// shared container, and the extension picks them up and attaches them when Safari is back.
// The app reads nothing off a page any more (the owner, 2026-12-18): it used to read a facesheet with the iPad's own
// text recognition and show what it found, and then the AI read it again back in ESO, far better. A facesheet is now
// scanned and handed over like any other paper.
// It also fetches the cardiac monitor's vitals (the owner, 2026-12-21): the extension opens esosave://monitor?record=…,
// the app finds the ESO Save board over Bluetooth (Safari has none), takes the transmission the monitor sent it, and
// leaves it in the same shared container, as a scan with no pages and the transmission in `monitor`. The extension
// reads the vitals out of it and puts them on the run when Safari is back. The app does not read it.
const APP_GROUP = 'group.com.ruralmedems.esosave';
const SCANS_DIR = 'scans';

function scansDir() {
  const base = Paths.appleSharedContainers && Paths.appleSharedContainers[APP_GROUP];
  if (!base) throw new Error('The shared container is missing. Reinstall ESO Save.');
  const dir = new Directory(base, SCANS_DIR);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}
function pruneOld() {
  try {
    const dir = scansDir();
    const taken = new Directory(dir, 'taken');
    for (const f of [...dir.list(), ...(taken.exists ? taken.list() : [])]) {
      if (!(f instanceof File) || !/\.json$/.test(f.name)) continue;
      const stamp = Number((/^(\d+)-/.exec(f.name) || [])[1]);
      if (stamp && Date.now() - stamp > 24 * 3600 * 1000) f.delete();
    }
  } catch (e) { /* nothing to prune */ }
}
function parseScanUrl(url) {
  const m = /^esosave:\/\/(scan|monitor)\??(.*)$/i.exec(url || '');
  if (!m) return null;
  const q = {};
  for (const part of m[2].split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    const k = decodeURIComponent(i < 0 ? part : part.slice(0, i)), v = i < 0 ? '' : decodeURIComponent(part.slice(i + 1).replace(/\+/g, ' '));
    q[k] = v;
  }
  const back = /^https:\/\/(www\.)?esosuite\.net\//i.test(q.back || '') ? q.back : 'https://www.esosuite.net/ehr/';
  // `ecg=1`: the whole report is wanted, for its ECG (the owner's switch in ESO Save); without it the vitals only
  if (m[1].toLowerCase() === 'monitor') return { monitor: true, ecg: q.ecg === '1', type: 'Monitor Import', record: q.record || '', incident: q.incident || '', pages: 0, back };
  return { type: q.type || 'Other', record: q.record || '', incident: q.incident || '', pages: Math.max(1, Math.min(20, Number(q.pages) || 1)), back };
}
// the monitor's transmission, left for the extension the way a scan is: no pages, the bytes in `monitor`
function saveMonitor(req, got) {
  const dir = scansDir();
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  new File(dir, id + '.json').write(JSON.stringify({ id, type: 'Monitor Import', record: req.record, incident: req.incident, at: Date.now(), pages: [], monitor: got.file, board: got.name || '', info: got.info || '' }));   // `info`: the gateway's own line about itself (its battery is in it)
  return id;
}
function saveScan(req, pages) {
  const dir = scansDir();
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const f = new File(dir, id + '.json');
  f.write(JSON.stringify({ id, type: req.type, record: req.record, incident: req.incident, at: Date.now(), pages }));
  return id;
}
// a scan not yet taken by the extension is dropped (the crew scanned it again)
function dropScan(id) {
  try { const f = new File(scansDir(), id + '.json'); if (f.exists) f.delete(); } catch (e) { /* taken already, or gone */ }
}
// Back to ESO: iOS puts a small "◀ Safari" link in the top-left corner of the screen whenever this app was opened from
// Safari, and that link returns to the very tab the scan left from. Opening the run's address ourselves went to whatever
// browser the iPad calls its default, so the screen points the crew at that corner instead: a big arrow, drawn (the arrow
// character it used to be is not in the iPad's font), moving, straight under the link, with the words in big letters beside it.
function Corner({ children }) {
  const lift = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const a = Animated.loop(Animated.sequence([
      Animated.timing(lift, { toValue: -12, duration: 450, useNativeDriver: true }),
      Animated.timing(lift, { toValue: 0, duration: 450, useNativeDriver: true }),
    ]));
    a.start();
    return () => a.stop();
  }, [lift]);
  return (
    <View style={styles.corner} pointerEvents="none">
      <Animated.View style={[styles.arrow, { transform: [{ translateY: lift }] }]}>
        <View style={styles.arrowHead} />
        <View style={styles.arrowStem} />
      </Animated.View>
      <View style={styles.cornerWords}>
        <Text style={styles.cornerBig}>TAP ◀ Safari UP HERE</Text>
        <Text style={styles.cornerText}>{children}</Text>
      </View>
    </View>
  );
}

export default function App() {
  const [scan, setScan] = useState(null);   // the request from Safari
  const [state, setState] = useState('idle'); // idle | scanning | done | cancelled | error
  const [count, setCount] = useState(0);
  const [error, setError] = useState('');
  const [board, setBoard] = useState(''); // the board the monitor's vitals came from
  const [part, setPart] = useState(null); // how far a whole report has come, in hundredths
  const busy = useRef(false);
  const savedId = useRef(null);

  async function runScanner(req) {
    if (busy.current) return;
    busy.current = true;
    setScan(req); setState('scanning'); setError('');
    try {
      const r = await DocumentScanner.scanDocument({ responseType: ResponseType.Base64, croppedImageQuality: 90, maxNumDocuments: req.pages });
      const pages = ((r && r.scannedImages) || []).slice(0, req.pages);
      if (r && r.status === 'cancel' || !pages.length) { setState(savedId.current ? 'done' : 'cancelled'); return; }
      if (savedId.current) dropScan(savedId.current);
      savedId.current = saveScan(req, pages);
      setCount(pages.length);
      setState('done');
    } catch (e) {
      setError(String((e && e.message) || e)); setState('error');
    } finally { busy.current = false; }
  }
  // the monitor's vitals: found, asked for and left for the extension; what went wrong is said in words
  async function runMonitor(req) {
    if (busy.current) return;
    busy.current = true;
    setScan(req); setState('scanning'); setError(''); setBoard(''); setPart(null);
    let sub = null;
    try {
      if (!EsosaveBle) throw new Error('This version of the app cannot reach the gateway.');
      try { sub = EsosaveBle.addListener('progress', (e) => { if (e && e.size > 0) setPart(Math.min(100, Math.floor(e.got * 100 / e.size))); }); } catch (e) { sub = null; }
      const got = await EsosaveBle.pull(25, !!req.ecg);
      if (!got || !got.file) throw new Error('The gateway handed nothing over.');
      if (savedId.current) dropScan(savedId.current);
      savedId.current = saveMonitor(req, got);
      setBoard(got.name || '');
      setState('done');
    } catch (e) {
      setError(String((e && e.message) || e)); setState('error');
    } finally { busy.current = false; try { if (sub) sub.remove(); } catch (e) { /* nothing to stop */ } }
  }
  useEffect(() => {
    pruneOld();
    const handle = (url) => { const req = parseScanUrl(url); if (req) { savedId.current = null; if (req.monitor) runMonitor(req); else runScanner(req); } };
    Linking.getInitialURL().then(handle).catch(() => {});
    const sub = Linking.addEventListener('url', (e) => handle(e.url));
    return () => sub.remove();
  }, []);

  if (scan && scan.monitor) {
    return (
      <View style={styles.scanPage}>
        <StatusBar style="light" />
        <Image source={require('./assets/icon.png')} style={styles.logo} />
        <Text style={styles.scanTitle}>ESO Save</Text>
        {state === 'scanning' && (
          <>
            <Text style={styles.scanLead}>Getting the vitals{scan.ecg ? ' and the ECG' : ''} from the monitor{scan.incident ? ` for ${scan.incident}` : ''}…</Text>
            {part !== null && <Text style={styles.scanBig}>{part}%</Text>}
            <Text style={styles.scanHint}>{scan.ecg ? 'Keep the iPad near the gateway. The vitals take a few seconds; with the ECG of a long call it can be a minute.' : 'Keep the iPad near the gateway. This takes a few seconds.'}</Text>
          </>
        )}
        {state === 'done' && (
          <>
            <Corner>to go back to ESO</Corner>
            <Text style={styles.scanLead}>The monitor's vitals came across{board ? ` from ${board}` : ''}.</Text>
            <Text style={styles.scanBig}>Tap ◀ Safari in the top-left corner</Text>
            <Text style={styles.scanHint}>That takes you back to the run, and the vitals are put on the form there.</Text>
            <Pressable style={styles.linkBtn} onPress={() => runMonitor(scan)}><Text style={styles.linkText}>Get them again instead</Text></Pressable>
          </>
        )}
        {state === 'error' && (
          <>
            <Corner>to go back to ESO</Corner>
            <Text style={styles.scanLead}>The vitals could not be got. {error}</Text>
            <Pressable style={styles.bigBtn} onPress={() => runMonitor(scan)}><Text style={styles.bigBtnText}>Try again</Text></Pressable>
            <Text style={styles.scanHint}>The gateway turns itself off when it is not being used. Press its button to turn it on (its screen shows its battery), send the vitals from the monitor if you have not yet (Transmit), then Try again. Or tap ◀ Safari in the top-left corner to go back to ESO.</Text>
          </>
        )}
      </View>
    );
  }
  if (scan) {
    return (
      <View style={styles.scanPage}>
        <StatusBar style="light" />
        <Image source={require('./assets/icon.png')} style={styles.logo} />
        <Text style={styles.scanTitle}>ESO Save</Text>
        {state === 'scanning' && <Text style={styles.scanLead}>Scanning {scan.type}{scan.incident ? ` for ${scan.incident}` : ''}…</Text>}
        {state === 'done' && (
          <>
            <Corner>to go back to ESO</Corner>
            <Text style={styles.scanLead}>{count === 1 ? 'One page' : `${count} pages`} scanned as {scan.incident ? scan.incident + ':' : ''}{scan.type}</Text>
            <Text style={styles.scanBig}>Tap ◀ Safari in the top-left corner</Text>
            <Text style={styles.scanHint}>That takes you back to the run, and the {count === 1 ? 'page attaches itself' : 'pages attach themselves'}.{scan.type === 'Facesheet' ? ' It is read onto the form there.' : ''}</Text>
            <Pressable style={styles.linkBtn} onPress={() => runScanner(scan)}><Text style={styles.linkText}>Scan it again instead</Text></Pressable>
          </>
        )}
        {state === 'cancelled' && (
          <>
            <Corner>to go back to ESO</Corner>
            <Text style={styles.scanLead}>Nothing was scanned.</Text>
            <Pressable style={styles.bigBtn} onPress={() => runScanner(scan)}><Text style={styles.bigBtnText}>Scan</Text></Pressable>
            <Text style={styles.scanHint}>Or tap ◀ Safari in the top-left corner to go back without scanning.</Text>
          </>
        )}
        {state === 'error' && (
          <>
            <Corner>to go back to ESO</Corner>
            <Text style={styles.scanLead}>The scanner could not run: {error}</Text>
            <Pressable style={styles.bigBtn} onPress={() => runScanner(scan)}><Text style={styles.bigBtnText}>Try again</Text></Pressable>
            <Text style={styles.scanHint}>Or tap ◀ Safari in the top-left corner to go back to ESO.</Text>
          </>
        )}
      </View>
    );
  }
  return (
    <ScrollView contentContainerStyle={styles.container}>
      <StatusBar style="light" />
      <Text style={styles.title}>ESO Save</Text>
      <Text style={styles.lead}>This app carries the ESO Save extension for Safari and its paperwork scanner. You never need to open it yourself once the extension is turned on.</Text>
      <View style={styles.card}>
        <Text style={styles.h}>Turn it on (one time)</Text>
        <Text style={styles.step}>1. Open Settings, then Apps, then Safari, then Extensions.</Text>
        <Text style={styles.step}>2. Tap ESO Save and turn it on.</Text>
        <Text style={styles.step}>3. Under "Allow on websites", set esosuite.net to Allow.</Text>
        <Text style={styles.step}>4. Open ESO in Safari. A green ESO Save card appears in the bottom-left corner of the page.</Text>
        <Pressable style={styles.btn} onPress={() => Linking.openSettings()}>
          <Text style={styles.btnText}>Open Settings</Text>
        </Pressable>
      </View>
      <View style={styles.card}>
        <Text style={styles.h}>What it does</Text>
        <Text style={styles.step}>Keeps every change to a run on this iPad until ESO confirms it saved. If signal drops, keep charting: the card turns amber, and everything pushes itself when signal returns. If a run is lost, the Runs button on the card puts it back.</Text>
        <Text style={styles.step}>Paperwork: pressing Camera in ESO's Attachments dialog asks what the paperwork is, opens this scanner, and attaches the straightened pages to the run under that name. A facesheet is read onto the form once you are back in ESO.</Text>
        <Text style={styles.step}>Always use the Safari app itself, not a home-screen shortcut. Extensions do not run in home-screen web apps.</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scanPage: { flex: 1, backgroundColor: '#15803d', alignItems: 'center', justifyContent: 'center', padding: 32 },
  logo: { width: 180, height: 180, borderRadius: 40, marginBottom: 18 },
  scanTitle: { fontSize: 40, fontWeight: '800', color: '#fff', marginBottom: 10 },
  scanLead: { fontSize: 20, color: '#fff', textAlign: 'center', marginBottom: 26, lineHeight: 28 },
  bigBtn: { backgroundColor: '#fff', borderRadius: 16, paddingVertical: 22, paddingHorizontal: 48, minWidth: 320, alignItems: 'center' },
  bigBtnText: { color: '#15803d', fontWeight: '800', fontSize: 26 },
  scanBig: { fontSize: 36, fontWeight: '900', color: '#fff', textAlign: 'center', lineHeight: 44 },
  scanHint: { fontSize: 17, color: '#d1fae5', textAlign: 'center', marginTop: 14, lineHeight: 24 },
  // the callout that sits just under iOS's own "◀ Safari" link in the top-left corner
  corner: { position: 'absolute', top: 40, left: 14, flexDirection: 'row', alignItems: 'flex-start' },
  arrow: { alignItems: 'center', marginRight: 16 },
  arrowHead: { width: 0, height: 0, borderLeftWidth: 38, borderRightWidth: 38, borderBottomWidth: 50, borderLeftColor: 'transparent', borderRightColor: 'transparent', borderBottomColor: '#fde047' },
  arrowStem: { width: 28, height: 64, backgroundColor: '#fde047', borderBottomLeftRadius: 6, borderBottomRightRadius: 6 },
  cornerWords: { marginTop: 22, flexShrink: 1 },
  cornerBig: { fontSize: 38, fontWeight: '900', color: '#fde047', lineHeight: 46 },
  cornerText: { fontSize: 24, fontWeight: '700', color: '#fde047', lineHeight: 30 },
  linkBtn: { marginTop: 28, padding: 10 },
  linkText: { color: '#fff', fontSize: 16, textDecorationLine: 'underline' },
  container: { padding: 24, paddingTop: 72, backgroundColor: '#15803d', minHeight: '100%' },
  title: { fontSize: 34, fontWeight: '800', color: '#fff' },
  lead: { fontSize: 17, color: '#fff', marginTop: 8, marginBottom: 20, lineHeight: 24 },
  card: { backgroundColor: '#fff', borderRadius: 14, padding: 18, marginBottom: 16, marginTop: 12 },
  h: { fontSize: 18, fontWeight: '700', marginBottom: 8, color: '#111' },
  step: { fontSize: 16, lineHeight: 23, color: '#222', marginBottom: 6 },
  b: { fontWeight: '700' },
  btn: { backgroundColor: '#1d4ed8', borderRadius: 10, paddingVertical: 12, alignItems: 'center', marginTop: 10 },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 16 },
});
