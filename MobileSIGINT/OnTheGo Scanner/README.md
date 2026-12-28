# OnTheGo Scanner

OnTheGo Scanner couples an Electron shell with a Vite/TypeScript renderer to visualize RF and telemetry health on a single map panel. The desktop app orchestrates four backend services, streams consolidated status over WebSockets, and surfaces actionable controls (dependency matrix, retry buttons, waterfall) in the renderer.

## Services at a Glance

| Service | Purpose | Default Endpoint |
| --- | --- | --- |
| RTL-SDR (`rtlTcp`) | Raw IQ capture that drives the RF waterfall and signal status. | `rtl_tcp` on `127.0.0.1:1234` |
| ADS-B (`dump1090`) | Aircraft positions and metadata rendered on the map. | `http://127.0.0.1:8080/data/aircraft.json` |
| Remote ID (`kismet`) | RID availability and drone presence. | `http://127.0.0.1:2501/system/status.json` |
| GPS (`gps`) | Current receiver position and fix age. | `gpsd` on `127.0.0.1:2947` |

The renderer dependency matrix (All Services / RF-only / Localize-only / Offline Demo) greys out layers when the required services are unavailable, and every service row exposes an in-app **Retry** action that proxies `HealthMonitor.retry()`.

## Running the scanner

From this directory, install the locked dependencies with `npm ci`. Development and tests use the system Node version of better-sqlite3. This repair was checked on Windows with Node 22.19.0. If packaging rebuilt the native library for Electron, run `npm rebuild better-sqlite3` before resuming Node development.

- `npm run mock` runs simulated aircraft and GPS. The banner identifies demo data. Radio capture, device checks, live Kismet and Bluetooth are disabled. Settings and session storage use memory. Explicitly saved demo backups are blocked from use as live sessions.
- `npm run dev` launches Electron and the local backend. Clear any demo environment override before live use. The backend listens on loopback. Set `BACKEND_PORT` before launch to override port 3000. The device settings apply after restart and the corresponding host and port environment variables take priority. Set `SCANNER_DISABLE_BLE=1` to skip the optional Bluetooth adapter.
- `npm run lint`, `npm run typecheck` and `npm test` check source and simulated data paths. The receiver integration test uses loopback fixtures and temporary databases.
- `npm run build:win` and `npm run build:linux` build the renderer, desktop shell, preload and backend before packaging. Use an isolated packaging checkout. Native Bluetooth support can require a C++ build environment. The backend runs under Electron in packaged builds.

## Interpreting the display

The desktop plot has an offline background without geographic tiles. The initial view uses the configured center and zoom. The first valid GPS fix centers the plot. Panning does not change the receiver coordinates. A GPS socket without a current valid fix cannot supply distance or tag RF observations.

The active RF control opens one receiver stream. A successful start means commands were sent and samples arrived. It does not prove that the receiver applied the settings. The CSV records commanded tuning and gain, peak level in dBFS and a bin-based width estimate. Keep independent calibration records. A device connectivity test checks the TCP port only.

## Fixed tuning and preset sweeps

Open **RF Scan** in live mode. Choose a **Band**. Leave **Sweep full preset** unchecked to watch one target continuously, or check it to visit the preset in sequence. Set **Gain** and choose **Start**. Stop before changing settings. The dashboard shortcut uses fixed tuning. Demo mode disables radio acquisition.

**Fixed tuning.** At the preset sample rates the radio tunes 32 FFT bins below **Target (MHz)**, moving the target away from the rejected receiver DC bin. The offset is 64 kHz at 2.048 MS/s and 75 kHz at 2.4 MS/s. The displayed span follows the command. A station exactly at the commanded frequency is still in the DC exclusion. Enter that station as the target to observe it. The offset reverses near zero.

**Sweep full preset.** Each step samples up to 384 bins above the DC guard. The scanner shows and records peaks only within the assigned interval. The spectrum, hold and waterfall reset when the frequency axis changes. The strip tracks the displayed spectrum, which may lag the next tuning command while it settles. Expand **Last sample by range** for ages and unsampled intervals. Each timestamp marks the last completed integration on the scanner computer. It stays unchanged during a stall. A stop or retry clears coverage.

| Preset | Sweep limits in MHz | Steps | Nominal time per pass |
| --- | --- | ---: | ---: |
| Airband | 108 to 137 | 38 | 17.1 s |
| Marine | 156 to 162 | 8 | 3.6 s |
| GMRS and FRS | 462 to 468 | 7 | 3.15 s |
| 2m Amateur | 144 to 148 | 6 | 2.7 s |
| 70cm Amateur | 420 to 450 | 34 | 15.3 s |

Ranges include their lower endpoint and exclude their upper endpoint. GMRS and FRS share a range that includes both preset targets. The dashboard combines them because frequency alone cannot distinguish those services. Each step discards at least 50 ms of samples for settling and collects two roughly 200 ms spectra. Device buffering, sample rate and processing affect the actual time. **Brief signals can fall between visits**, even after every range has been sampled. Choose fixed tuning to monitor a specific channel.

**Signal records.** In CSV, `CommandedCenter_Hz` is the tuning command used to label the FFT. `RequestedCenter_Hz` is the fixed target or the midpoint of the assigned sweep interval. Older records without a known request leave this field blank. SQLite stores the same values in `centerHz` and `requestedCenterHz`. Coverage is live session state. A quiet interval need not produce a signal row.

**Validation and limits.** In loopback tests, the scanner found one peak each at 156.800, 462.625 and 467.5625 MHz, and one at 127.564 MHz with a 127.500 MHz target. A repeating half-scale 8-bit tone previously produced 48 peaks. The regression now requires exactly one. A separate simulation covered all 100 steps across the six presets with one signal per spectrum. All 200 spectra returned a single peak within half an FFT bin of its input. Swept peak locations are bin estimates. At 2.4 MS/s the bin spacing is 2343.75 Hz. GMRS and FRS test tones were 781.25 Hz from the nearest bin in sweep mode. When a strong peak appears over an exceptionally quiet background, the detector filters candidates below the complex 8-bit rounding bound (about -45 dBFS). This can hide genuine weak peaks in those conditions. At very low input levels the detector can retain a fundamental down to half a count (about -48 dBFS). Raw spectrum levels remain visible. A seeded noisy test preserves a weak neighbor as a stronger signal moves.

Before field use, compare fixed and swept results with an independent receiver log and known signals, including signals close to step boundaries. Verify the settling allowance on the actual receiver and network. The tests use synthetic IQ and cannot establish hardware accuracy or sensitivity.

## Storage

Memory mode retains observations until exit. Save to a **new** SQLite filename on close. Disk mode writes to `data/session.sqlite` and retains history across launches. Watch disk space as the session grows. Development uses this package as the working directory. Packaged builds use the application user-data directory. Settings and disk-mode telemetry cache are separate from the SQLite session backup. Existing caches are not used to populate live indicators.

## Troubleshooting

| Service | Symptoms | Quick Checks |
| --- | --- | --- |
| RTL-SDR | Waterfall/signal tiles greyed out, no RF markers. | Ensure `rtl_tcp` is listening on `127.0.0.1:1234` and the dongle is powered. |
| ADS-B | Aircraft layer disabled or stuck. | Confirm `dump1090` serves `/data/aircraft.json` on `127.0.0.1:8080`. |
| Remote ID | RID overlay missing, drone badge unavailable. | Start Kismet, confirm Remote ID capture is enabled (`127.0.0.1:2501`). |
| GPS | Dependency matrix blocks localization, GPS icon grey. | Check for fresh GPSD TPV messages with valid coordinates and a 2D or 3D fix. |

When in doubt, use the in-app **Retry** buttons per service and monitor the telemetry badge for reconnection state.

## Opening a Saved Session

Work from a copy of a closed, saved live database. Setting `SESSION_DB_FILE` opens the file **for writing**, applies schema upgrades and appends new observations. Preserve the original. A missing file path can create a new database.

```powershell
$env:SESSION_DB_FILE = 'F:\path\to\session-copy.sqlite'
npm.cmd run dev
Remove-Item Env:SESSION_DB_FILE
```

Rows marked `legacy-unverified` lack reliable provenance. Previous sessions may already have gaps or mixed demo data. Keep them separate from calibration and research datasets.
