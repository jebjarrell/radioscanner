# RadioScanner review · 26 December 2026

**Hold field collection and research use.** A scan can report success before it connects, label samples with a frequency it never commanded, and export noise as strong signals. Preserve existing recordings and exports as unverified. A CSV alone cannot establish what the receiver was tuned to, whether a feed was live, or how many observations were missed.

**Attribution.** I found no evidence of deliberate sabotage in the scanner source and history I reviewed. I found no scanner training loop, model weights, inference pipeline, or evaluation code. The application uses signal processing, protocol parsers and rules. These defects occur in ordinary operation and could contaminate data for later ML work. Code and commit metadata cannot establish intent.

## Which copy is running?

| Scope | Evidence |
| --- | --- |
| Files directly under `F:\radioscanner` | All 95 files under `src` match commit `c52df377` from 17 November 2025 after line-ending normalization. They are untracked in this checkout. Node 22.19.0 reported five TypeScript errors, missing `jsdom` and an incompatible installed SQLite binary (ABI 115, required 127). |
| Git branch `feature/trd-prd-compliance` at `a1f45c99` | Git expects `MobileSIGINT/OnTheGo Scanner/`. All 228 tracked paths under `MobileSIGINT/` appear deleted in the working tree. This includes source, tests, firmware and documents. Git still contains them. The committed scanner has 105 source and test files. Compared with the root, 17 differ, 14 exist only in Git and four exist only at the root. |
| Isolated export of the Git version | Clean lockfile install with lifecycle scripts disabled. Lint, TypeScript, 88 tests across 10 files and the Vite build passed. Those tests use simulated parser inputs and prepared spectrum bins. They do not verify tuning, acquisition, live GPS, BLE startup, session recovery or the installer. |

**Preserve the current files before reconciling Git.** Avoid staging the entire checkout, resetting it or running a cleanup on the untracked root. Compare against a separate clean checkout of the feature branch, including any uncommitted settings or data. The local `main` branch contains a different reference tree, including vendor ML examples. It is not the scanner baseline.

The root has additional failures that Git already addresses. In `src/renderer/components/MapContainer.tsx:28,48` the map expects a missing style API. In `src/renderer/hooks/useWebSocket.ts:38` spectrum messages replace telemetry and `features/drone/hooks/useDrones.ts:15` dereferences the missing drone object. The root also reads `session_storage_mode` while the UI saves `session.storageMode` (`src/backend/storage/db.ts:32`, `server.ts:568`). A request for disk storage can leave the session in memory.

## Critical findings in both versions

Paths below are relative to the scanner directory. Line numbers refer to `a1f45c99` unless marked otherwise.

### 1. The receiver and the labels can disagree

**Reproduced.** A simulated socket received **zero commands** for two different presets. The scan API returned HTTP 200 before any connection event. Replaying one identical half-scale complex tone at a +64 kHz offset produced the following signal CSV values.

| Selected center | Exported MHz | Exported dBFS | Exported bandwidth |
| --- | ---: | ---: | ---: |
| 127.500 MHz | 127.564 | +48.166 | 2,000 Hz |
| 156.800 MHz | 156.864 | +48.166 | 2,000 Hz |

The scan client opens a socket and forwards bytes. It never sends frequency, rate or gain commands. The controller uses the requested values to calculate the axis, ignores span, and stores bin spacing as signal bandwidth. The other RTL client has a placeholder `tune()`. It opens its own connection for health monitoring, which can occupy the single active stream of the [reference rtl_tcp server](https://github.com/osmocom/rtl-sdr/blob/master/src/rtl_tcp.c#L559-L613). That server [handles tuning commands explicitly](https://github.com/osmocom/rtl-sdr/blob/master/src/rtl_tcp.c#L299-L315).

Evidence in `src/backend/sdr/rtlTcpClient.ts:33–75`, `sdr/rfController.ts:46–85`, `rtlTcpClient.ts:39–73,126–129`, `health.ts:208–215` and `server.ts:578–600`.

**Acceptance check.** Share one device connection. Request the configured tuning, validate the receiver header and wait for usable samples before reporting success. Verify a known reference signal at two settings against an independently configured receiver. Distinguish requested, commanded and independently verified settings in the recording.

### 2. The same samples give different results depending on how TCP splits them

**Reproduced.** One 2,048-byte block produced a spectrum. Splitting it into 1,000 and 1,048 bytes produced none. Joining two different blocks into one discarded the second block. The scan client also forwards the receiver header as samples. The FFT processes only the first 1,024 complex samples per callback and retains no remainder.

A half-scale bin-centered tone measured +48.17 dBFS instead of roughly −6.02 dBFS on a full-scale complex-tone reference. The FFT magnitude lacks window and transform normalization. The display clips positive results at 0. DC moves to bin 512 after the FFT shift, but the detector skips low edge bins instead. An injected DC offset became the strongest peak with DC exclusion enabled.

**Noise control.** Seeded noise with no tone produced the maximum 50 peaks on all 11 emitted frames. At a fixed clock, 101 blocks produced 51 frames despite the 5 Hz setting. These are synthetic checks, not a measured field false-alarm rate. The dashboard counts recent rows from a 200-row query, so a single recurring peak can contribute repeatedly.

Evidence in `src/backend/sdr/psdEngine.ts:39–93`, `sdr/peakDetector.ts:79–125,183–198`, `sdr/rfController.ts:31–39,76–82`, `server.ts:419–420`, `src/renderer/features/rf/EnhancedRfWaterfall.tsx:25–26,83` and `components/DashboardCounters.tsx:54–60,138`.

**Acceptance check.** Replay identical bytes across arbitrary chunk boundaries and compare spectra. Verify amplitude and bandwidth against multiple known tones, reject DC, measure noise-only false positives and decouple the display clock from acquisition. Do this before selecting alert thresholds.

### 3. The map can show a GPS lock without a position

**Reproduced.** The client sent `?WATCH={"enable":false}`, installed zero data listeners and reported connected with a null fix after receiving a simulated valid position. [GPSD documents the watch flag](https://www.gpsd.io/gpsd_json.html) as disabling updates. The GPS status ages out after ten seconds without a refreshed check. The map labels a connection “Locked” and draws GPS and RTL icons at fixed offsets from the map center. Distances can use the configured map center, which defaults to New York City. Signal inserts always store null coordinates.

Evidence in `src/backend/gpsClient.ts:41–74,86–117`, `health.ts:300–304`, `storage/signalDb.ts:33–36`, `src/renderer/map/MapPanel.ts:851–887,939–943` and `hooks/useUserPosition.ts:20–30`.

**Acceptance check.** Test connection without a fix, a valid fix, loss of fix, reconnection and map panning. Show the position source and age. Suppress distance when the origin is unknown.

### 4. Save & Quit can lose the only copy of a session

**Reproduced with Electron and child-process doubles.** The quit sequence was `backend SIGTERM → stats request → dialog pending → app.exit(0)`. The cleanup listener stops the backend and forces exit independently of the save listener. [Electron documents immediate exit](https://www.electronjs.org/docs/latest/api/app#appexitexitcode). Closing the final window also leaves the save handler without a window. The default session is in memory.

Evidence in `src/main/main_cleanup.ts:37–47`, `src/main/index.ts:109–176,183–243,285–289` and `src/backend/storage/db.ts:25–57`.

**Acceptance check.** Give one handler ownership of quit. Test cancel, a slow save, a failed write, a window close and a successful reopen with verified row counts. Stop the backend only after the decision and completed backup.

## Other findings that affect research and operation

**High · Drone detections can disappear without a clear warning.** With Node 22.19.0 and the locked Noble entry point, substituting an in-memory Bluetooth binding exposed only a default export. Startup threw `this.noble.on is not a function` and registered no discovery listeners. The exception is caught. The ambient declaration promises named functions, and the tests feed packets directly. See `src/backend/clients/bluetoothRidClient.ts:96–121`, `src/types/noble.d.ts:22–33` and [Node’s CommonJS interop guidance](https://nodejs.org/api/esm.html#interoperability-with-commonjs). Test real initialization separately from decoding.

A successful Kismet status check plus a simulated HTTP 401 from its UAV feed yielded `ridEnabled: true` and an empty list. The dashboard can say “No drones detected” while detection is unavailable. [Kismet records last-seen in seconds](https://github.com/kismetwireless/kismet/blob/master/devicetracker.cc#L1355-L1358). A current seconds-based fixture exported as **January 1970** because the app treats it as milliseconds, also excluding it from the 30-second count. Verify the deployed Kismet response shape and authentication, track each source separately and preserve uncertain times. See `src/backend/kismetClient.ts:59–77`, `clients/kismetRid.ts:54–93,132`, `server.ts:401–416` and `src/renderer/components/DashboardCounters.tsx:46,119–122`.

**High · A stopped aircraft feed can look current.** A sighting two seconds old still appeared two seconds old to the renderer after a simulated 120-second outage. Feed health correctly went offline, but the last snapshot remained available. The backend stamps it with processing time and the UI subtracts the original age from the current clock again. Preserve the original observation time and stop refreshing stale positions. See `src/backend/dump1090Client.ts:141–164`, `health.ts:292–316`, `server.ts:248–260` and `src/renderer/features/aircraft/adapters.ts:25`.

**High · Demo and live data can mix.** With `USE_MOCK_DATA=1`, the mock server still invoked the Bluetooth start method, fetched the simulated Kismet feed and attempted an RTL connection. Mock aircraft use random values. The same cache, SQLite tables and exports lack a source-mode field. A test run could contaminate later analysis if it shares storage. Isolate mock data and disable device I/O in demo mode. See `src/backend/health.ts:98–103,434–448`, `mockClients.ts:108–134,291–322`, `server.ts:231–235,578–590` and `src/renderer/contexts/TelemetryContext.tsx:29–65`.

**High · Saved sessions and exports are incomplete.**

- On the next insert after an hour, the signal store deleted all 100 earlier test rows and kept only the new one. The same cleanup applies to disk-backed sessions and can prune old rows when resuming a saved file in place. Work from a copy. See `src/backend/storage/signalDb.ts:38,54–65` and `storage/db.ts:25–28`.
- Aircraft storage overwrites the previous observation for each ICAO identifier and retains at most 500 aircraft. It cannot provide track history. The health-summary batch is explicitly discarded. Separate aircraft and signal writers do exist. See `src/backend/storage/aircraftDb.ts:5,23–74` and `health.ts:399–405`.
- The bulk Drone CSV option returned HTTP 400, “Unsupported table.” With one current drone, the session database had only aircraft and signal data tables. Single-drone export reads only the current frame, so it cannot recover past detections. See `src/renderer/components/ExportDialog.tsx:99–106` and `src/backend/server.ts:231–235,398–416,603–629`.
- In the committed version the settings panel promises no session data on disk in memory mode, yet IndexedDB stores up to ten telemetry frames and 500 aircraft independent of that setting. The displayed cache time is the reload time. Make retention explicit, separate cache from capture and test deletion. See `src/renderer/components/EnhancedSettingsPanel.tsx:629–637`, `contexts/TelemetryContext.tsx:32–65` and `services/telemetryCache.ts:8–13,85–126`.

**High · Saved endpoints can be ignored.** With the RTL port set to 4567 before server startup, the settings API returned 4567 while the scan client tried 1234. Service constructors read environment variables and defaults. Main telemetry also hardcodes port 3000. A successful settings test does not establish which source the scanner uses. See `src/config/index.ts:51–61`, `src/backend/health.ts:416–431`, `sdr/rtlTcpClient.ts:52–55` and `src/renderer/contexts/TelemetryContext.tsx:23`.

**High · A packaged installation lacks its backend entry point.** Vite emitted the renderer, main and preload, with no server bundle. The package file list omits `src/backend/server.ts`, yet the packaged launcher still spawns system Node against that source and `tsx/esm`, a development dependency. Verify an installer on a clean machine without a checkout. See `src/main/index.ts:40–60`, `package.json:46,68,82–90` and `vite.config.ts`. I did not install or run an installer.

**High · Avoid Setup (Dry Run).** The VS Code task calls `setup_v4.sh --dry-run`. With sufficient privileges the script reaches package upgrades and service changes before an unconditional exit. The dry-run handling, Kismet configuration, backup and verification functions are below that exit. I did not execute the script. See `.vscode/tasks.json:4–8` in the repository root and `setup_v4.sh:70–79,445–486`.

**Additional cautions.** The bundled map style supplies a background with no geographic tiles. Alternate styles use external URLs while the desktop content policy limits network access. Verify actual geography offline. Review the origin prefix checks and unrestricted save destination in `src/backend/server.ts:184–201,423–445` and the unfiltered external link handler in `src/main/index.ts:272–275` against [Electron’s guidance](https://www.electronjs.org/docs/latest/tutorial/security#15-do-not-use-shellopenexternal-with-untrusted-content). These are defensive review points. I found no evidence of a covert upload in the application paths examined.

**Separate sensor firmware in Git.** `MobileSIGINT/Sensor Node/main/main.c:32–38` emits zero coordinates and a constant 1970 timestamp, acknowledged in `MobileSIGINT/claude.md`. `sensor_fusion.c:4–35` uses the larger of two fingerprint counts and assigns 0.90 confidence to two empty counts. Treat these as unvalidated rules. Neither the confidence nor the estimated people count is ground truth for a training set.

## Scope and recovery order

1. Preserve both layouts and any sessions. Use the committed scanner as a recovery candidate. Reconcile the untracked root separately.
2. Establish an end-to-end RF reference test, reliable GPS and explicit feed health. Require mock/live separation and correct observation times.
3. Verify exports, retention, quit and reopen with known counts before collecting anything irreplaceable. Validate the installed app offline with the intended devices.
4. For earlier data, check independent receiver logs, timestamps and mode records. Keep unverified rows out of training, evaluation and field-performance claims. Retain originals for comparison.

I inspected the working scanner, the local feature-branch history and committed scanner, plus the tracked sensor reporting and classification code. The disabled GPS watch was present in `24cafac6` and the scan client already lacked tuning writes in `d5d65fa6`. The latter carries mixed author and co-author metadata. The July 2026 visual-check commit `a1f45c99` describes a synthetic input. I found no prior working tuning path removed in the scanner history. I did not audit every dependency, vendor example, other workbench or external news claim. No physical radio, Bluetooth adapter, GPS, live Kismet installation or existing session database was used.

Dynamic checks used simulated sockets and feed responses, in-memory SQLite through Node’s SQLite API, and Electron event doubles. Server route checks used Fastify injection with listening disabled. The shutdown check observed handler order with the backend child mocked. These results identify code paths, not field performance.

## Reproduce the RF and retention checks

This is the replay verified against `a1f45c99` with Node 22.19.0 and the locked dependencies. Run the PowerShell block from the scanner package directory in an isolated checkout. It replaces the socket and clock only in this new process and uses an in-memory database. Expected results for the reviewed code are zero writes, the two CSV values above, 100 rows reduced to one, zero frames from the split block, and eleven counts of 50.

```powershell
@'
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { SignalDatabase } from './src/backend/storage/signalDb.ts';
import { RfController } from './src/backend/sdr/rfController.ts';

const db = new DatabaseSync(':memory:');
const records = new SignalDatabase(db);
const rf = new RfController(records);
let socket, writes = 0, now = 1798320000000, frames = [];
Date.now = () => now;
net.createConnection = () => {
  socket = Object.assign(new EventEmitter(), {
    write() { writes++; return true; },
    destroy() {}
  });
  return socket;
};
rf.on('spectrum', f => frames.push(f));
const tone = Buffer.from(Array.from({ length: 2048 }, (_, i) => {
  const phase = 2 * Math.PI * 32 * (i >> 1) / 1024;
  return Math.round(127.5 * (1 + 0.5 * Math.cos(phase - (i % 2) * Math.PI / 2)));
}));
async function start(centerHz) {
  now += 1000;
  frames = [];
  await rf.start({ centerHz, sampleRate: 2048000, gain: 20 });
  socket.emit('connect');
  socket.emit('data', Buffer.from('52544c30000000050000001d', 'hex'));
}
for (const center of [127500000, 156800000]) {
  await start(center);
  socket.emit('data', tone);
  const peak = frames[0].peaks[0];
  const row = records.exportToCsv().split('\n').find(
    line => line.includes(',' + peak.frequency / 1e6 + ',')
  );
  console.log({ center, writes, row });
}
console.log('Rows before expiry', records.getCount());
now += 3600001;
records.insertPeak(now, 101, -55, 2000);
console.log('Rows after expiry', records.getCount());
await start(127500000);
socket.emit('data', tone.subarray(0, 1000));
socket.emit('data', tone.subarray(1000));
console.log('Frames from split block', frames.length);
await start(127500000);
let seed = 2468;
function sample() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return 124 + (seed >>> 29);
}
for (let i = 0; i < 21; i++)
  socket.emit('data', Buffer.from(Array.from({ length: 2048 }, sample)));
console.log('Noise peaks per frame', frames.map(f => f.peaks.length));
await rf.stop();
db.close();
'@ | node --import tsx/esm --input-type=module -
```
