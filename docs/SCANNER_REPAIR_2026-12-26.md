# Scanner repair record, 26 December 2026

**Ready for controlled testing. Field calibration is still open.** The [original audit](SCANNER_AUDIT_2026-12-26.md) describes the old checkout. Keep earlier recordings out of research datasets unless you can corroborate tuning, time and source independently.

## Recovery

- Preserved the local scanner, settings and documents in `.git-archives/scanner-pre-repair-20261226.zip`. Verified all 205 entries. SHA-256 was `554b19b9f649fec8296af2bbef677907321fcfa2048beded875759d4d974aa94`.
- Compared against a separate checkout of `feature/trd-prd-compliance` at `a1f45c99`. Restored all 228 missing tracked files under `MobileSIGINT`. Moved the older untracked application into `.git-archives/legacy-scanner-20261226`. Both archives are local and ignored by Git.
- The original root `data/settings.sqlite`, WAL and shared-memory file still matched their archived bytes after testing. A consistent SQLite copy in the [active application](../MobileSIGINT/OnTheGo%20Scanner/README.md) passed integrity checking with 32 settings. No earlier session database was found in this workspace. Keep any external sessions and exports unchanged.
- Run `npm.cmd run mock` from the repository root to exercise demo mode. Package installs belong in the active application directory. The development database and the installed application's user-data directory are separate.

## Changes and evidence

| Area | Check and observed result |
| --- | --- |
| RF acquisition | One scan connection validates the RTL0 header, requests rate, frequency and gain, discards initial samples and waits for a full IQ block. The loopback test checked distinct tuning commands at 127.5 and 156.8 MHz. A simulated +64 kHz tone exported at 127.564 and 156.864 MHz. |
| Signal measurement | Feeding identical bytes whole and in 999-byte fragments produced identical spectra. The half-scale reference registered about -6.02 dBFS. The seeded noise and DC checks produced no peaks. These checks do not measure field false-positive rates. |
| Position and feed health | GPSD requires a valid recent fix. Invalid, partial, expired and disconnected messages were tested. The plot centers on the first fix. Kismet timestamps use milliseconds after conversion. A failed UAV request shows unavailable. A simulated Bluetooth adapter tested initialization and discovery. |
| Session history | The simulated feed saved all 501 distinct positioned aircraft despite the 500-aircraft display limit. Repeated snapshots deduplicate by observation time. Absent numeric measurements stay empty in storage. Drone exports use historical source rows. Old RF peaks survived a simulated gap exceeding one hour. |
| Separation and saving | Demo runs use memory, skip live services and reject RF starts. A saved demo database is rejected in live mode. Tests covered the legacy disk preference, cancel, a failed save, duplicate close, delayed completion, no overwrite, SQLite integrity and reopening. |
| Desktop packaging | The build includes compiled backend JavaScript. A hidden Electron 29.4.6 test loaded the Windows x64 package archive with an isolated profile and automated dialogs. The renderer connected on a nondefault port, showed the demo banner and initialized the plot. Two successful runs each saved 40 mock aircraft observations, zero RF and drone rows and no live database. Both backups passed SQLite integrity checks. The temporary test build was unsigned and excluded optional Bluetooth. |
| Setup | Git Bash syntax and `setup_v4.sh --dry-run` passed. No privileged setup was applied. The full Linux installer still makes broad system changes. |

The final run passed lint, TypeScript checks, **102 tests in 15 files**, Vite production output and backend compilation. Repeat from the repository root with `npm.cmd run lint`, `npm.cmd run typecheck` and `npm.cmd test -- --maxWorkers=3 --minWorkers=1`. The packaged desktop check was a separate local exercise. The original audit replay uses a simulated receiver that predates header validation.

## Before trusting field results

1. On the intended receiver, check an independent reference signal at two center frequencies. Compare the peak frequency, amplitude and width to the reference and keep the receiver log. The CSV marks the settings as commanded. The protocol supplies no confirmation that the hardware applied them. A bin-based width and dBFS are insufficient for calibrated physical power measurements.
2. Check GPS loss and recovery, real aircraft timestamps, Kismet authentication and the deployed UAV payload. Verify Bluetooth separately with a compatible native build. The Windows packaging attempt with Bluetooth stopped because the required Visual C++ toolchain was unavailable. Test a clean installation without the source tree before distributing it. No installation or publication was performed.
3. Exercise a long disk session with the intended services. Compare observation counts and timestamps before and after reopening a copy. Monitor disk usage. Memory mode requires an explicit save and cannot survive an abrupt process exit.
4. The desktop uses an offline position plot without geographic tiles. Aircraft class and band labels are heuristics. Do not treat them, map positions inferred from a feed, or separate Sensor Node firmware estimates as ground truth. That firmware was restored unchanged.
