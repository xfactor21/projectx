# ProjectX AAA Upgrade — Phase Log

## Phase 0 — Forensic Audit & Baseline

**Status:** IN PROGRESS · Gate not passed  
**Base:** `develop` / `c2894156c3554ada10e81289a700880ad65003e3`  
**Audit branch:** `feat/projectx-phase0-forensic-audit`

### Baseline verification (2027-01-02)

Evidence: GitHub Actions push workflows on the exact base commit.

- `npm ci` — PASS.
- `npm run build` — PASS (`tsc -b && vite build`).
- `npm run lint` — PASS WITH 1 WARNING (`middleware.js:4:61`, unnecessary escape).
- `npm test` — PASS, 99 tests / 99 passed / 0 failed.
- `cargo test` on Windows — PASS, 13 tests / 13 passed / 0 failed; 3 dead-code warnings for unused ZIP safety constants in `src-tauri/src/imports.rs:178-180`.
- Windows NSIS installer — PASS (workflow run 53303337386).
- Android internal-test APK — PASS (workflow run 53303337405).
- Web/CI — PASS (workflow run 53303337377).

Not run by the current baseline workflows: exact `npx tsc --noEmit`, exact `npx oxlint`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo build`/check, Playwright E2E. Asset budget and client-env scanner do not exist.

### Baseline metrics

- CSS: 56 files / 391,659 bytes.
- Tracked images: 17 / 13,271,848 bytes; runtime/public/resource images: 14 / 12,978,780 bytes.
- Vite output: JS 457.40 kB (gzip 130.83 kB); CSS 352.50 kB (gzip 70.73 kB).
- Tests: JS 99; Rust 13.
- Lint warnings: 1; Rust dead-code warnings: 3; failures: 0.

### Confirmed findings

See [AUDIT-BASELINE-v3.12.md](AUDIT-BASELINE-v3.12.md). No P0 was confirmed. P1/P2 findings remain open and must be remediated in the relevant phases. No runtime source or database migration was modified for this baseline-only commit.

### Gate requirements still open

1. Remediate confirmed source-security defects and add regression tests.
2. Run requested TypeScript/Oxlint/Rust fmt/clippy commands on the branch.
3. Make baseline verification warning-free, with exact logs attached to this file.
4. Re-run full Phase 0 suite after each meaningful fix and record commit SHA + output.
5. Do not begin Phase 1 until all Phase 0 criteria are met.
