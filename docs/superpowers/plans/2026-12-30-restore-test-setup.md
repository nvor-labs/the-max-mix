# Restore a kept setup: plan

**Goal:** hold the logo in the wizard to put a kept setup back and open the app.

**Spec:** [the design](../specs/2026-12-30-restore-test-setup-design.md)

**Constraints:** this repository only; secrets never logged; the routes answer only the copy of the app the Pi serves;
specific tests only, as CI runs the suites.

## Review focus

- A reset in the middle of a run: the device is kept as soon as it is linked, not at Done.
- A half-finished run never blanks the kept copy.
- A phone linked the kiosk a second before the hold: its device is kept.
- Chromium loses its storage at Done: the next start puts it back.
- The kept file is not readable by others, and root never follows a link the kiosk user made.

## Tasks

- [x] **1. The kept file** (`server/src/test-setup.ts`). `mergeSaved(saved, update)`, `testSetup({...})` with `state()`,
      `setOn(isOn)`, `save(update)`, `collect()`, `restore()`, `done()`, `soloistKeys`. Tests: merge rules, off keeps
      nothing, what restore puts back and leaves.
- [x] **2. What it reads.** `Nmcli.joined()` (the network and its password); `SoloistPlayer`'s `keys` option (remember a
      key, use it on `no-key`); `SoloistBridge`'s `onSignedIn`.
- [x] **3. Bluetooth keys** (`server/src/kiosk-bonds.ts save|restore|forget`, `kiosk-bonds@.service`, polkit, actions).
- [x] **4. The reset** (`kiosk-first-boot.ts`): keep both files with their modes and owner; no links, 2 MiB at most;
      `tmpfiles.d`; `kiosk-reset` waits for a save under way.
- [x] **5. Routes** (`server/src/routes/test-setup.ts`): `GET /test-setup`, `POST /test-setup`, `/test-setup/save`,
      `/test-setup/restore`, `/test-setup/done`.
- [x] **6. The app** (`web/src/countdown/testSetup.ts`): start, save on change, begin and resume a restore;
      `applyConfig()` out of `seedConfig.ts`.
- [x] **7. The wizard and the debug console:** the hold on both logos, the restoring page, the switch.
- [x] **8. READMEs, the test map, the `kiosk-reset` header, lint, pull request.**
