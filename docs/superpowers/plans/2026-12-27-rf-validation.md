# RF detection and coverage implementation plan

**Goal**

Detect signals at the requested frequency without accepting the receiver's DC spike. Reject the demonstrated 8-bit artifacts and let the operator see which parts of a preset have actually been sampled.

**Architecture**

Keep one rtl_tcp connection. Apply a small hardware tuning offset and calculate absolute frequencies from that command. Fixed capture remains the default. Optional sequential scanning uses adjacent ranges on the positive side of the receiver's spectrum, away from the center and edges. Record the command and user request separately. Keep raw spectrum values available even when peak detection rejects a candidate.

**Stack and scope**

TypeScript, Electron, React, fft.js, SQLite and Vitest. Execute tasks in order using the existing feature checkout and the executing-plans workflow. Paths below are relative to `MobileSIGINT/OnTheGo Scanner`. Sources are [the product requirements](../../../MobileSIGINT/OnTheGo%20Scanner/OnTheGo_Scanner_PRD_v4.md) sections US-4.1 and Band Plan Caveats, [the repair record](../../SCANNER_REPAIR_2026-12-26.md), and the 26 December synthetic results. This covers the three critical improvements from section 1. Hardware diagnostics and other roadmap phases remain separate.

## Constraints and review focus

- Keep DC exclusion enabled. Tuning is commanded without hardware readback.
- A repeating 8-bit tone can generate many extra peaks. Verify the entire list and retain genuine nearby and weak signals.
- The FFT origin must match the radio command, including after a retry and at the limits of the unsigned frequency field.
- Existing databases must still open. An unknown historical requested frequency stays blank.
- A range is sampled only after integration. Do not mix pre-retune samples, history or display axes with the next range.
- Stops, failed starts and invalid requests must never create or continue an unintended sweep. Use local synthetic fixtures and temporary databases only.

### Task 1: Reject spurious peaks

**Files** Modify `src/backend/sdr/peakDetector.ts` and `src/backend/sdr/acquisition.test.ts`.

- [x] Add a full-list regression for a repeated 8-bit half-scale tone at bin +32 with `expect(peaks.map(p => p.frequency)).toEqual([127564000])`. Add a seeded weak second signal, nearby signals, drift, noise and DC controls.
- [x] Run `npm.cmd test -- src/backend/sdr/acquisition.test.ts`. Expect the existing detector to return extra peaks.
- [x] Keep the `detectPeaks(bins, startHz, binSizeHz): Peak[]` interface. For exceptionally quiet spectra with a dominant tone, apply the maximum complex rounding error of 8-bit IQ as a conservative detection floor. Preserve raw bins, normal sensitivity and the DC exclusion.
- [x] Repeat the test and run the full suite. Expect exactly one peak from the reference, the correct controls and no false peaks from noise or DC.

### Task 2: Tune off center and preserve measurement provenance

**Files** Add `src/backend/sdr/tuning.ts` and `tuning.test.ts` alongside it. Modify `src/backend/sdr/rfController.ts`, `src/backend/rtlTcpClient.ts`, `src/backend/storage/signalDb.ts`, `src/backend/server.test.ts`, `src/backend/storage/session.test.ts`, `src/renderer/types.ts` and `src/renderer/features/rf/RfControls.tsx`.

- [x] Simulate target frequencies independently of tuning. Assert `expect(commandedCenterHz).toBe(156736000)` for 156.800 MHz at 2.048 MS/s. Also check 462.625 and 467.5625 MHz at 2.4 MS/s, unsigned boundaries, and that the CSV contains both centers. Test migration from an older schema.
- [x] Run `npm.cmd test -- src/backend/server.test.ts src/backend/storage/session.test.ts src/backend/sdr/tuning.test.ts` and confirm the old command or missing provenance fails.
- [x] Implement `offsetCenter(targetHz: number, sampleRate: number): number` with a rounded 32-bin offset for 1024 bins. Add instead of subtracting near zero. Keep the requested center in the controls and retries. Pass the commanded center to the client, FFT and existing database column. Append nullable `requestedCenterHz` and CSV `RequestedCenter_Hz`. Show both values with sufficient precision.
- [x] Verify the end-to-end tests and full suite. A tone at the requested frequency must appear once with the correct absolute frequency.

### Task 3: Sweep a preset and display coverage

**Files** Share preset ranges in `src/types/rf.ts` via `src/renderer/features/rf/bands.ts`. Extend `src/backend/sdr/{tuning,rtlTcpClient,rfController}.ts`, `src/backend/server.ts`, RF status types, `src/renderer/hooks/useRfStream.ts` and `src/renderer/features/rf/{RfPanel,RfControls}.tsx`. Test with `src/backend/sdr/{tuning,sweep}.test.ts`, `src/backend/server.test.ts` and `src/renderer/features/rf/RfControls.test.tsx`.

- [x] Test all preset ranges for adjacency and exact endpoints, rejection of unknown bands, live retunes over one loopback socket, partial blocks, coverage timestamps, stop and restart, and the visible indicator. Assert `expect(coverage[1].lastSampledAt).toBeNull()` before the second step completes.
- [x] Run `npm.cmd test -- src/backend/sdr src/backend/server.test.ts src/renderer/features/rf` and confirm missing sweep behavior.
- [x] Add optional `sweep: true` to scan requests. Use the selected preset's rate and range. Generate half-open steps with `sweepSteps(band: RfBandKey)`, each at most 384 bins wide and starting 32 bins above tuning. Command the next frequency on the same socket after two 200 ms integrations. Discard settling samples and reset integration at every change. Only retain peaks in the current step.
- [x] Publish per-step bounds and last complete sample times. Show current range, sampled fraction and ages including unsampled intervals. Reset spectrum hold and waterfall on axis changes. Keep the dashboard's quick-start control fixed by default.
- [x] Repeat targeted and full tests. Confirm no sweep starts in demo mode and no fresh coverage appears during a stall.

## Release checks

- [x] Run `npm.cmd run lint`, `npm.cmd run typecheck`, `npm.cmd test`, `node node_modules/vite/bin/vite.js build`, `npm.cmd run build:backend` and `git diff --check`. Expect exit 0. Review changes against the pre-task working tree, preserving all earlier uncommitted repairs.
- [x] Document results, the fixed-mode DC location, settling and sweep gaps, and remaining bench checks in the scanner README. A real receiver and independent frequency log are needed to validate field performance.

## Verification record

Completed 27 December 2026 on Windows using Node 22.19.0. All tests used synthetic input or isolated storage.

- The original repeating fixture produced 48 peaks. The new assertions require one. Further failing cases covered fractional bins, small amounts of noise, inputs using the two central ADC codes and a strong, one-bin carrier on low sensitivity. All passed after adjusting the detector. In an additional 75 single-carrier trials at 15 frequencies and five amplitudes, each produced one peak.
- Fixed-target loopback tests recovered the three previously missed preset centers and the offset reference at 127.564 MHz. Tests checked commands, saved rows, CSV and a legacy database. The DC guard remained enabled.
- The sweep integration test checked Marine range transitions, out-of-range rejection, incomplete samples, wraparound, retry and stop. A separate pass against the compiled backend used an in-memory database and one loopback connection per preset. It supplied one tone per step over all six presets, including each preset target. All 100 steps wrapped as planned across the six passes. All 200 spectra recorded a single peak within half a bin. In swept mode GMRS and FRS were 781.25 Hz from the test input. Neither a fixed start nor a sweep opened a receiver in the compiled demo (HTTP 409).
- Review exposed residual peaks at low noise, stale dashboard band limits and imprecise peak labels. Regression tests reproduced each issue and passed after the fixes. UI tests also checked pending ranges, ages, axis changes and clearing the last spectrum on retry.
- Final checks passed with 145 tests in 20 files, lint, TypeScript, Vite renderer and Electron builds, backend compilation and Git whitespace checks. Vite warned that the main JavaScript chunk exceeds 500 kB. The working tree was compared with a source snapshot taken before this task to separate the earlier repairs.

For operation, measurement limits and the physical receiver checks still outstanding, see the [scanner guide](../../../MobileSIGINT/OnTheGo%20Scanner/README.md#fixed-tuning-and-preset-sweeps).
