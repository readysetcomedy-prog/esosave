// Makes release/board-test.html: one page, nothing to install, that finds the board from Chrome or Edge on a computer
// (not Safari, not an iPad: they give a web page no Bluetooth), asks it for its newest transmission and shows the vitals.
// The reader and the link are the same code the tablet's side uses, written into the page.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const here = dirname(fileURLToPath(import.meta.url)), src = (f) => readFileSync(join(here, f), 'utf8').replace(/^export /gm, '');
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ESO Save board test</title>
<style>
body{font:16px/1.45 system-ui,Segoe UI,Arial,sans-serif;margin:0;background:#f1f5f9;color:#0f172a}
main{max-width:860px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:26px;margin:0 0 6px} p{margin:8px 0}
button{font:inherit;font-weight:700;font-size:18px;background:#15803d;color:#fff;border:0;border-radius:10px;padding:14px 26px;cursor:pointer;margin:14px 0}
button:disabled{opacity:.5;cursor:default}
#say{font-weight:700;margin:10px 0;min-height:24px} #say.bad{color:#b91c1c} #say.good{color:#15803d}
.box{background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:14px 16px;margin:14px 0}
table{border-collapse:collapse;width:100%} th,td{text-align:left;padding:6px 10px;border-bottom:1px solid #e2e8f0;white-space:nowrap} th{font-size:13px;color:#475569}
.muted{color:#64748b;font-size:14px} code{background:#e2e8f0;border-radius:4px;padding:1px 5px}
</style></head><body><main>
<h1>ESO Save board test</h1>
<p>Plug the board into power, then press the button and pick the device named <b>ESO Save</b> with four letters or numbers after it.</p>
<button id="go">Find the board</button>
<div id="say"></div>
<div class="box" id="info" hidden></div>
<div class="box" id="out" hidden></div>
<p class="muted">Use Chrome or Edge on a computer with Bluetooth. Safari and iPads do not give a web page Bluetooth, so this page cannot work there.</p>
</main><script>
${readFileSync(join(here, '..', '..', 'extension', 'lifepak.js'), 'utf8')}
const { decodeVitals } = ESOSAVE_LIFEPAK;
${src('link.mjs')}
const $ = (id) => document.getElementById(id), say = (t, cls) => { $('say').textContent = t; $('say').className = cls || ''; };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const show = (x) => x == null ? '---' : x;
$('go').addEventListener('click', async () => {
  if (!navigator.bluetooth) { say('This browser gives a web page no Bluetooth. Use Chrome or Edge on a computer.', 'bad'); return; }
  $('go').disabled = true; $('info').hidden = true; $('out').hidden = true;
  let device = null;
  try {
    say('Looking for the board…');
    device = await navigator.bluetooth.requestDevice({ filters: [{ services: [UUIDS.svc] }] });
    say('Connecting to ' + (device.name || 'the board') + '…');
    const server = await device.gatt.connect();
    say('Asking for its newest transmission…');
    const t0 = performance.now(), r = await pull(server), ms = Math.round(performance.now() - t0);
    $('info').hidden = false; $('info').innerHTML = '<b>' + esc(device.name || 'The board') + '</b> says: ' + esc(r.info) + '<div class="muted">' + r.file.length.toLocaleString() + ' bytes came across in ' + (ms / 1000).toFixed(1) + ' seconds, and match what the board sent.</div>';
    const v = decodeVitals(r.file);
    if (!v.ok) { say('It came across whole, but it could not be read as a transmission: ' + v.error, 'bad'); return; }
    $('out').hidden = false;
    $('out').innerHTML = '<div class="muted">Monitor on ' + esc((v.start || '').replace('T', ' ')) + (v.stop ? ', off ' + esc(v.stop.replace('T', ' ')) : '') + '</div><table><tr><th>Time</th><th>Event</th><th>HR</th><th>SpO2</th><th>Pulse</th><th>Blood pressure</th></tr>'
      + v.rows.map((x) => '<tr><td>' + esc(x.time.slice(11)) + '</td><td>' + esc(x.kind) + '</td><td>' + show(x.hr) + '</td><td>' + show(x.spo2) + '</td><td>' + show(x.pulse) + '</td><td>' + (x.bp ? (x.bp.sys == null ? '--' : x.bp.sys) + '/' + (x.bp.dia == null ? '--' : x.bp.dia) + ' (' + show(x.bp.mean) + ')' : '') + '</td></tr>').join('') + '</table>';
    say(v.rows.length + ' lines of vitals read from the board.', 'good');
  } catch (e) {
    say(e && e.name === 'NotFoundError' ? 'No board was picked.' : 'It did not work: ' + (e && e.message ? e.message : e), 'bad');
  } finally {
    try { if (device && device.gatt.connected) device.gatt.disconnect(); } catch (e) { /* gone already */ }
    $('go').disabled = false;
  }
});
</script></body></html>
`;
writeFileSync(join(here, '..', 'release', 'board-test.html'), page);
console.log('release/board-test.html', page.length, 'bytes');
