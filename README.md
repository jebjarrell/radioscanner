# RadioScanner and MobileSIGINT

The active desktop application is [OnTheGo Scanner](MobileSIGINT/OnTheGo%20Scanner/README.md). The root npm scripts forward commands to that directory. Install dependencies there on a fresh checkout. This workspace already has the development dependencies.

```powershell
npm.cmd run mock
```

**Use the demo for initial checks.** Look for the DEMO banner. The scanner uses simulated aircraft, keeps demo storage in memory and disables radio scans and live device checks. Close the window and choose a new SQLite filename to exercise **Save & Quit**. The demo backup cannot be opened as a live session.

`npm.cmd run dev` starts live mode with the configured services, unless `USE_MOCK_DATA` is set. Verify the selected endpoints and storage mode before recording. The default memory session is lost on a crash. For hardware validation use a dedicated test session and keep the receiver log.

## Recovery and validation

- [RF controls, sweep coverage and field checks](MobileSIGINT/OnTheGo%20Scanner/README.md#fixed-tuning-and-preset-sweeps)
- [RF implementation plan and test results](docs/superpowers/plans/2026-12-27-rf-validation.md)
- [Repair record and remaining field checks](docs/SCANNER_REPAIR_2026-12-26.md)
- [Original audit and historical replay](docs/SCANNER_AUDIT_2026-12-26.md). The replay targets the original code. Use `npm.cmd test` with the repaired tree.

Earlier recordings remain unverified. Physical radio calibration, real receiver integration and clean-machine installation are still pending.
