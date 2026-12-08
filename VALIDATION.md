# Implementation validation

## Automated checks actually run

`TONK_TEST_UNKERNEL=1 npm test`: **30 tests passed, 0 failed, 0 skipped**.

The suite exercises real SQLite persistence, native Bash subprocesses, the authenticated internal CLI, actual Git object contents, HTTP artifact downloads, and a real Unkernel Linux guest. Provider/agent decisions use deterministic test fixtures; there are no provider credentials in the test suite.

Coverage includes:

- OpenAI/Anthropic-compatible wire formats, image bytes, tool ordering, context compaction, error redaction and cancellation.
- Native command stdout/stderr/exit status, timeout and process-group cancellation, workspace serialization, binary/mode/symlink snapshots, and preservation of unrelated project Git state.
- Questions and schedules across restart, delegated-child wakeups with a single execution slot, lost-wakeup reconciliation, interrupted commands with unknown outcomes, budget continuation and decline.
- Memory view recovery, verification evidence and invalidation, completed-task state preserved during shutdown.
- Real HTTP-to-Bash-to-CLI execution, memory writes, question/reply, actual check execution, generated-file download and restart persistence.
- Host/Origin checks, worker authentication, omission of provider keys from responses, and artifact path confinement.
- Real WASM Bash execution, host callbacks, read-only mounts, durable files, cancellation and guest recreation.

After the local preview routing adjustment, `node --test test/server.test.mjs` was run again: **2 passed**.

`node scripts/wasm-smoke.mjs` independently exercises a real Debian/Bash guest, host bridge, mounted memory/history, and Git workspace revisions.

## Browser observations

The actual application was opened in the supported preview browser. The desktop chat layout, settings dialog, memory editor, live state updates, and history view rendered correctly. A memory was saved through the UI, appeared in the live memory list, and its real Git commit appeared in History. The app correctly showed that no model was configured and that the host browser dependency was not installed. No application JavaScript error appeared in the browser console during those checks; unrelated browser-extension errors were observed.

The standalone Playwright UI suite was **not completed** in this environment: the browser binary download endpoint returned HTTP 403, and the preinstalled Chromium launcher had no executable behind it. The suite is included for execution after a normal local Chromium installation. Mobile rendering and the host's autonomous browser action path therefore remain unverified here.

## Not claimed

- No live paid-provider inference or quality benchmark was run.
- No real account login, email, purchase, booking, or phone call was performed.
- No Terminal-Bench result or comparison with Instinct is claimed.
- No formal Lean proof or deterministic replay of arbitrary external systems is implemented.
- Workspace snapshots do not imply VM/process/external-service rollback.

The delivered source excludes generated runtime data, keys, browser profiles, package caches, and test screenshots.
