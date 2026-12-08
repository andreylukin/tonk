# Implementation validation

## Automated checks actually run

`TONK_TEST_UNKERNEL=1 npm test`: **39 tests passed, 0 failed, 0 skipped**.

The suite exercises real SQLite persistence, native Bash subprocesses, the authenticated internal CLI, actual Git object contents, HTTP artifact downloads, and a real Unkernel Linux guest. Provider/agent decisions use deterministic test fixtures; there are no provider credentials in the test suite.

Coverage includes:

- OpenAI/Anthropic-compatible wire formats, image bytes, tool ordering, context compaction, error redaction and cancellation.
- Native command stdout/stderr/exit status, timeout and process-group cancellation, workspace serialization, binary/mode/symlink snapshots, and preservation of unrelated project Git state.
- Questions and schedules across restart, delegated-child wakeups with a single execution slot, lost-wakeup reconciliation, interrupted commands with unknown outcomes, budget continuation and decline.
- Memory view recovery, verification evidence and invalidation, completed-task state preserved during shutdown.
- Real HTTP-to-Bash-to-CLI execution, memory writes, question/reply, actual check execution, generated-file download and restart persistence.
- Host/Origin checks, worker authentication, omission of provider keys from responses, and artifact path confinement.
- Real WASM Bash execution, host callbacks, read-only mounts, durable files, cancellation and guest recreation.
- Responses API fallback and browser-mode information in the agent prompt.
- Browser handoffs through the actual HTTP/CLI loop: a normal user request, a durable question, window controls without model polling, a normal reply, a fresh page snapshot, and completion. The model and Chromium are explicitly injected fixtures; this checks the host lifecycle, not live-model compliance or a real login.
- Browser window controls preserve the same context and page, restore a minimized window's prior maximized state, reject missing/headless sessions, discard manually closed sessions, and clean up cancelled or failed browser startup. These cases exercise the Chromium protocol boundary with test doubles.

After the local preview routing adjustment, `node --test test/server.test.mjs` was run again: **2 passed**.

`node scripts/wasm-smoke.mjs` independently exercises a real Debian/Bash guest, host bridge, mounted memory/history, and Git workspace revisions.

## Browser observations

The actual application was opened in the supported preview browser. After the Mobbin-informed redesign, desktop and narrow mobile layouts were inspected against the original UI. The live app without credentials correctly presents model setup.

A separate, temporary QA preview injected a deterministic model into the real application and used isolated SQLite/Git data. Through the browser, the following were verified:

- Conversation drafts, scheduled dates, and reply intent remain separate when switching conversations.
- Starting a new task while a question waits creates separate work and leaves the original question pending.
- The new task runs real Bash, writes a file, records a passing verification check, and exposes its file link and command evidence.
- Replying inside task details resumes the original task; the open dialog changes to its completed outcome through live events.
- The Needs you filter includes questions, failures, and interruptions while excluding passive waits on delegated work.
- Memory creation and search work, and the new memory's actual Git revision appears in History.
- Settings save successfully; mobile navigation closes with Escape, restores focus, and has no horizontal overflow in the narrow test frame.

The temporary fixture and its runtime data are outside the published source. No application JavaScript error appeared during the checks; unrelated browser-extension errors were observed.

The standalone Playwright UI suite was **not completed** in this environment: the browser binary download endpoint returned HTTP 403, and the preinstalled Chromium launcher had no executable behind it. The suite has regression checks for the new draft/reply behavior and is included for execution after a normal local Chromium installation. Responsive rendering was checked in the supported preview browser; physical mobile keyboard behavior and the host's autonomous browser action path remain unverified here.

The later Show browser / Minimize browser controls passed syntax and protocol/lifecycle checks. Native window minimization on a real desktop or WSL GUI, and live-model sign-in handoff behavior, have not been verified in this environment.

After the chat-editing update, the actual app with the temporary QA fixture was checked in the supported Chromium browser:

- A real clipboard round trip preserved multiline text, Unicode, and emoji; native cut and paste worked.
- Meta+Backspace cleared the entire composer and native Undo restored the draft. The cleared draft stayed empty after switching away and back.
- Copy message wrote the original multiline message to the clipboard.
- Selected message text remained copyable while another tab resumed a task, changing its status and appending its answer through real SSE updates. The clipboard was reset to a marker before the final copy to ensure this was not a stale clipboard result.

These checks used Chromium on Linux, with Control for native clipboard/Undo shortcuts and Meta+Backspace for the added clear shortcut. Native macOS and Firefox editing have not been checked. The standalone browser script now contains equivalent clipboard and selection regression coverage, but remains unrun here.

## Not claimed

- No live paid-provider inference or quality benchmark was run.
- No real account login, email, purchase, booking, or phone call was performed.
- No Terminal-Bench result or comparison with Instinct is claimed.
- No formal Lean proof or deterministic replay of arbitrary external systems is implemented.
- Workspace snapshots do not imply VM/process/external-service rollback.

The delivered source excludes generated runtime data, keys, browser profiles, package caches, and test screenshots.
