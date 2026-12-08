# tonk

**A little tank, a lot of follow-through.** A local personal agent with a simple chat interface, durable background tasks, a Bash-only model interface, and memory you can inspect in Git.

![The tonk chat interface](docs/tonk-chat.jpg)

## Run

Requires **Node.js 24+**, **Git**, and **Bash**. Use Linux, macOS, or WSL on Windows.

```sh
npm install
npm start
```

Open **http://localhost:3210**, then **Connect model** or **Your workspace**. Enter your provider, model ID, and API key. OpenAI, Anthropic, and OpenAI-compatible endpoints are supported. A local compatible endpoint can be keyless. Choose a model that supports tool calling; browser screenshots also require vision support.

No model key is included. The production app has no simulated agent or canned answers. Tests inject deterministic model fixtures, explicitly in test code.

The service must remain running for background and scheduled work. The chat page can be closed. Data defaults to `.tonk/` beside this README; restart with the same directory to resume pending questions and schedules.

### Enable browsing

```sh
npx playwright install chromium
npm start
```

On Linux, Playwright may also require system browser dependencies: `npx playwright install --with-deps chromium` installs them using your system package manager. Alternatively set `TONK_CHROMIUM_PATH` to an existing compatible Chromium executable.

For a visible browser you can sign into manually:

```sh
TONK_BROWSER_VISIBLE=1 npm start
```

Browser cookies live outside Git under `.tonk/browser/`. Each task has its own browser profile; that profile persists when the task resumes. Browser sessions remain open during a question so you can complete a login in visible mode. Cross-task account sharing and managed credential integrations are not implemented.

Ask naturally, for example: “Open Gmail so I can sign in.” The agent is instructed to pause for necessary sign-in or other manual steps itself, then inspect the page after your reply. You do not need to name an internal command. This handoff is guided by the model prompt, not automatic website-specific login detection.

Open window-mode sessions have **Show browser** and **Minimize browser** controls on their task cards and in task details. These control the existing native Chromium window without restarting it, navigating away, or closing the session. Minimize sends the window to the taskbar or dock; it does not switch the session to headless mode. Windows appear on the computer running tonk, so WSL needs GUI support. This version has no embedded viewer for a remote browser. Headless sessions cannot be made visible without restarting tonk with the flag above.

### Try it

- “Remember that I prefer concise answers and direct trains.”
- “Create a Markdown packing list for a weekend away. Check the file before finishing.”
- “Ask me which day works, then save a plan after I answer.”
- “Delegate two independent approaches to organizing my notes, compare them, and write a recommendation.”
- “Open https://example.com and describe the page.”
- Use **Schedule** in the composer to schedule a task.

Generated files can be downloaded from task details. Tasks show live command records and separate verification evidence. Memory can be searched, edited, and removed in the UI.

### Interface

Start in Chat, then use **Work** to review questions, active tasks, and completed results. **Needs you** brings questions, failures, and interrupted tasks to the front. Conversation activity stays beside the conversation it belongs to, and the composer keeps separate drafts when you switch conversations.

The message box supports normal text copy, cut, paste, and Undo. **Command+Backspace** clears the whole chat draft; other fields retain their normal editing shortcuts. Each chat message has a **Copy** action for its original text, including code and line breaks. Background task updates preserve text selections in unchanged messages.

The interface uses the existing tonk tank mark, forest-green navigation, and orange action color. Its layout was informed by inspected Mobbin references: [Plane's chat composer and suggestions](https://mobbin.com/screens/836a4507-d69f-4bdd-9f02-565c2cec0584?utm_source=chatgpt&utm_medium=ai-assistant&utm_source_platform=mcp) and [Asana's grouped inbox with items requiring action first](https://mobbin.com/screens/ce717ee0-8445-49d2-9dda-227a396cef9a?utm_source=chatgpt&utm_medium=ai-assistant&utm_source_platform=mcp). Those references informed structure; their branding and screenshots are not included in the application.

## What is implemented

| Layer | Behavior |
| --- | --- |
| Chat | Responsive desktop/mobile interface; conversations; question replies; live activity; artifacts; settings. |
| Model | A single `bash` tool; real provider requests; bounded recent context; full transcripts on disk; screenshot delivery as image content. |
| Tasks | SQLite-backed queue, parent/child relationships, persisted questions, scheduled start times, cancellation, restart recovery. |
| Delegation | Independent workspaces, shared readable memory, configurable worker concurrency, completion events waking parents. |
| Memory | Automatic command episodes and before/after workspace snapshots; explicitly curated facts; Git history and historical file lookup. |
| Verification | Actual verification-command exit/output/revision records; evidence marked stale after later file changes or unavailable snapshots. |
| Browser | Playwright navigation, element refs, clicking, typing, key presses, screenshots, isolated persistent task profiles. |
| Web | Text retrieval and best-effort DuckDuckGo HTML search, with explicit errors when a service blocks access. |
| Execution | Native Bash or real Debian Linux/Bash inside Unkernel WebAssembly, with a host command bridge and filesystem mounts. |

This is a runnable first version, not complete Instinct parity. Phone calls, SMS, built-in email/calendar OAuth connectors, payment/booking integrations, voice input, push notifications, and multi-user remote hosting are not implemented. Service actions currently go through Bash or a browser where you have provided access. External actions still need your instructions; prompt guidance is not an enforcement boundary for arbitrary shell code.

## How work runs

The host owns SQLite, model credentials, the event loop, Git storage, and browser processes. Workers own task workspaces. A worker can delegate independent work, ask a question, or schedule a later task. A wait is saved in SQLite and releases execution capacity; it does not repeatedly call the model.

Child completion and user replies make waiting tasks runnable. A host timer wakes scheduled tasks. The browser receives changes over Server-Sent Events. Transport keepalives do not invoke the model.

The default is three concurrent workers, configurable from one to eight. Delegation can nest; there is no hard-coded planning tree. A root goal shares a budget of 100 Bash tool calls across descendants, then pauses for an explicit continuation. At most 100 tasks can remain open, and individual Bash invocations default to a two-minute deadline. These bound execution and accidental runaway delegation without deciding the agent's plan.

### Restart semantics

- Queued tasks and questions survive restart.
- Scheduled tasks run when due, or after the service returns if the time was missed.
- Parents reconcile completed children at startup, recovering a missed wake event.
- An in-flight task becomes **interrupted**; an unfinished command has an **unknown** outcome. It is never blindly replayed.
- Explicit resume tells the model to inspect recorded and external state before acting again.
- Cancellation stops the task and its descendants; native subprocess groups or the guest VM are stopped.

External services cannot generally be rolled back. This system does not claim exactly-once delivery for arbitrary browser actions or shell commands.

## Memory: automatic records, deliberate recall

Every **Bash tool invocation** records a durable command intent, output, exit status, and observed before/after workspace revisions. Multiple shell statements in one invocation share that boundary. Even a read-only invocation receives a distinct command episode; an unchanged file tree reuses its snapshot revision.

Curated facts are separate records with a source task, title, content, and tags. The model chooses when to save or update them. Recording an episode is automatic; promoting a statement into a useful fact is not a background model claiming it is true.

Nothing loads the entire memory store into the prompt. Workers see paths and small CLI capabilities, then inspect what they need with Bash. Recent conversation context is included; older tool exchanges are archived and can be read on demand.

```sh
tonk memory list
tonk memory search "travel"
tonk memory write --title "Travel preference" --content "Prefer direct trains" --tags travel
tonk memory get MEMORY_ID
tonk memory history MEMORY_ID
tonk memory get MEMORY_ID --at MEMORY_REVISION

tonk history list TASK_ID
tonk history files WORKSPACE_REVISION
tonk history show WORKSPACE_REVISION plan.md
tonk history read COMMAND_ID
```

These commands run inside workers. For direct inspection outside the app, the memory repository is ordinary Git, and the workspace repository is bare Git:

```sh
git -C .tonk/memory log --oneline
git --git-dir=.tonk/snapshots.git show REVISION:path/to/file
```

The two repositories have different revision namespaces. `memory get --at` reads curated-memory history. `history show` reads task-workspace history. The historical files are actual stored bytes, not a model reconstruction.

Deleting a memory removes it from the current view; prior Git commits retain it. `.tonk/settings.json`, browser cookies, homes, temporary directories, and SQLite are not added to these repositories. Files with common secret names, dependency directories, and files over 16 MiB are excluded from workspace snapshots. A snapshot failure is recorded and execution can continue.

Snapshots are filesystem scans, not atomic filesystem or process checkpoints. They do not rewind a running process, restore an external service, or capture all of the computer's state. Unkernel's binary VM snapshot mechanism is not wired into this first version; durable workspace files and task records provide recovery. Keep the distinction explicit when extending it.

### Goal evidence

The agent can express assumptions and obligations in ordinary files such as `goal.md`, then call:

```sh
tonk verify "npm test"
```

The host executes the check after the current invocation and appends its **actual** output and exit code to the model's next input. The CLI acknowledgement alone is not evidence. A passing check is labeled **check passed**, not “goal proven.” Later workspace changes make it stale. Tests of external state still require freshness checks even if local files are unchanged.

If Lean is installed in the chosen execution environment, `tonk verify 'lake build'` can run it like any checker. There is no bundled Lean project, proof generator, or assertion that ordinary tests are formal proofs.

## Worker backends

**Local Bash** is the default. It runs with your user permissions, in a task directory, with a separate HOME and a minimal environment. Provider API keys are not passed as environment variables. This is not an OS sandbox: a process with your permissions may read other files you can read. Use Unkernel or a dedicated OS account when isolation matters.

**Unkernel** is a pinned optional dependency. Select it in Settings. The first execution downloads its Debian image; subsequent use uses its cache. It runs real Bash on aarch64 Linux emulated inside WebAssembly. The host exposes:

- `/workspace`: this task's writable directory.
- `/agent/memory`: read-only memory/episode files.
- `/agent/history`: read-only archived transcripts.
- `tonk`: host-backed command, preserving the single Bash tool interface.

VMs are released when a task pauses or finishes; workspace files persist. Packages installed only in guest root storage and unsaved process state do not survive that release. Network access is enabled through Unkernel's host networking backend. Browser automation remains on the host and returns actual screenshots to the model.

Dependencies are pinned in the lockfile. Unkernel is evolving; its smoke test is an explicit compatibility check, not a performance benchmark.

## Configuration

| Variable | Meaning |
| --- | --- |
| `TONK_PORT` | Local HTTP port; default `3210`. |
| `TONK_DATA_DIR` | Durable state directory; default project `.tonk/`. |
| `TONK_API_KEY` | Optional provider key; overrides a stored key. |
| `TONK_PROVIDER` | Initial provider (`openai`, `anthropic`, `compatible`). |
| `TONK_MODEL` | Initial provider model ID. |
| `TONK_BASE_URL` | Initial API root for a compatible endpoint. |
| `TONK_CHROMIUM_PATH` | Existing Chromium executable. |
| `TONK_BROWSER_VISIBLE=1` | Show worker browser windows for manual interaction. |

Settings entered in the UI are local, with file mode `0600` in a private data directory. Keys are omitted from UI responses and known key/token values are redacted from persisted command output. This is not a universal secret detector: do not assume arbitrary passwords typed into commands can be safely published. Relevant context is sent to your selected model provider.

The server listens only on loopback and checks Host/Origin. Do not put this version on a public reverse proxy. Authentication, multi-user boundaries, and public deployment are outside its scope.

### Keep it running

Run under your OS service manager on a machine that remains awake. A Linux user-service template is in `deploy/tonk.service`. Replace both absolute paths, then install it into `~/.config/systemd/user/` and enable it with your normal user-service workflow. The app itself does not silently install a daemon.

For backups, stop the service and copy the entire configured data directory. Memory repositories alone do not contain the durable task queue, provider settings, or browser profiles.

## Validate

```sh
npm test
npm run test:wasm
npm run test:browser
```

- `npm test`: provider serialization, context/tool ordering, native execution, real Git contents, durable task transitions, scheduling, recovery, HTTP+CLI integration, verification, artifact download, and local HTTP boundaries.
- `test:wasm`: a real Unkernel guest runs Bash, calls the host bridge, reads mounted memory/history, changes a durable file, and checks Git revisions.
- `test:browser`: desktop/mobile UI workflow using a clearly labeled deterministic test model. Requires an installed browser. It checks settings, chat, real Bash/files/Git, memory editing/search, history, and resuming a question.
- `TONK_TEST_UNKERNEL=1 npm test` also includes the optional real-WASM cancellation/recovery test.

No paid provider inference or real third-party account action is part of the deterministic suite. No Terminal-Bench score is claimed.

## Source layout

| Path | Responsibility |
| --- | --- |
| `src/server.mjs` | Local HTTP API, live events, UI serving, artifact downloads. |
| `src/engine.mjs` | Persistent work queue, model loop, delegation, waits, checks, command bridge. |
| `src/store.mjs` | SQLite state, settings, memory projections and Git history. |
| `src/runtime.mjs` | Native/WASM execution, snapshots, cancellation. |
| `src/model.mjs` | Provider adapters, prompt, context compaction, image payloads. |
| `src/web.mjs` | Web retrieval, search, browser sessions and screenshots. |
| `bin/` | Shell-facing `tonk` commands and app launcher. |
| `public/` | Buildless, dependency-free chat interface. |
| `test/`, `scripts/` | Deterministic integration tests and runtime/browser smoke tests. |

Project inspirations: [FreeHand](https://github.com/microsoft/FreeHand), [Unkernel](https://github.com/pithings/unkernel), and the personal-agent interaction pattern of [Instinct](https://instinct.com/). This is an independent implementation, not an official integration with those products.
