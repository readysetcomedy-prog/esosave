// The reader itself is extension/lifepak.js (one source: the extension, the test page and these tools all use it). It is
// a plain script that leaves a global, as the extension's page scripts do, so it is run here and the global taken.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
vm.runInThisContext(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'extension', 'lifepak.js'), 'utf8'));
export const decodeVitals = globalThis.ESOSAVE_LIFEPAK.decodeVitals, waves = globalThis.ESOSAVE_LIFEPAK.waves, ecgBetween = globalThis.ESOSAVE_LIFEPAK.ecgBetween;
