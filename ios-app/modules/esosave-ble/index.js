import { requireNativeModule } from 'expo-modules-core';

// the app's link to the ESO Save board (Bluetooth); absent in a build without it, in which case the
// app says it cannot reach the board
let mod = null;
try { mod = requireNativeModule('EsosaveBle'); } catch (e) { mod = null; }
export default mod;
