# tonk

**A little tank, a lot of follow-through.** A local personal agent with a simple chat interface, durable background tasks, a Bash-only model interface, and memory you can inspect in Git.

![The tonk chat interface](docs/tonk-chat.jpg)

## Run

Requires **Node.js 24+**, **Git**, and **Bash**. Use Linux, macOS, or WSL on Windows.

```sh
npm ci
# On Debian 13 x86-64, build the guest MCPFS driver once.
bash scripts/build-mcpfs.sh
npm start
```

Open **http://localhost:3210**, then **Connect model** or **Settings**. Enter your provider, model ID, and API key. OpenAI, Anthropic, and OpenAI-compatible endpoints are supported. A local compatible endpoint can be keyless. Choose a model that supports tool calling; browser screenshots also require vision support.

No model key is included. The production app has no simulated agent or canned answers. Tests inject deterministic model fixtures, explicitly in test code.

The service must remain running for background and scheduled work. The chat page can be closed. Data defaults to `.tonk/` beside this README; restart with the same directory to resume pending questions and schedules.

### Enable browsing

```sh
npx playwright install chromium
npm start
```

On Linux, Playwright may also require system browser dependencies: `npx playwright install --with-deps chromium` installs them using your system package manager. Alternatively set `TONK_CHROMIUM_PATH` to an existing compatible Chromium executable.

### Sign in once with a password manager

1. Run tonk on your desktop and open **http://localhost:3210** in your usual browser. Choose **Settings → Browser accounts → Open sign-in window**. No model is required.
2. In the separate Chrome window, install your usual password manager extension such as Bitwarden or 1Password, or use a passkey. Open the sites you want tonk to use and sign in. Check the site address before autofilling. Skip Chrome sync and decline any prompts to save passwords in Chrome.
3. Lock the extension and close all setup windows. Tasks can now use the sessions the sites keep. To revoke access, reopen setup and sign out of the site or revoke the session in the site's account settings.

**Every task in this workspace shares those accounts.** Use a dedicated account with limited permissions where possible. Pages visited during tasks can appear in snapshots and model context. Protect the data directory and any backups as you would your browser profile.

Setup launches a regular browser with a dedicated profile and no automation connection. Finish any active browser tasks first. Browser actions are unavailable while setup is open. Task windows start with fresh tabs and Playwright's default extension blocking. The browser uses the desktop's normal key store, so older profiles may need to sign in again. Use the same OS account, desktop session, browser executable and data directory for setup and task execution.

Tonk does not copy existing cookies, import password files or run vault CLI commands. Bitwarden support uses its browser extension. Never paste vault tokens, passwords or one-time codes into chat. If the bundled browser cannot install extensions, set `TONK_CHROMIUM_PATH` to an installed compatible desktop Chrome or Chromium executable before starting tonk.

Setup requires the local desktop and a working Chrome sandbox. A remote preview cannot launch a sign-in window on your own computer. On a headless server, run tonk locally instead for this workflow.

For visible browser windows during tasks:

```sh
TONK_BROWSER_VISIBLE=1 npm start
```

Chrome uses one persistent profile in `.tonk/browser/shared/` per data directory. Each task controls its own tabs and popups. All tasks can use the same signed-in accounts, cookies and site storage. Use separate data directories for different people or trust boundaries. Existing per-task profiles stay untouched, so sign in again in the new shared profile. Chrome closes when the last task releases its tabs. Sites decide which logins survive a restart.

### Watch or help a task

Open **Work**, find the task and select **View Chrome**. The viewer requests frames only while open. It works with headless Chromium too. While tonk waits for an answer, choose **Take control**, check the displayed site origin, and click, type or scroll directly in the page. Press Escape to close the viewer. Reply to the task to resume the agent. Navigation ends manual control until you opt in again. The viewer forwards individual keys to the host and supports basic text input. Use the native window for complex shortcuts, clipboard, passkeys or a site that needs desktop integration.

In window mode **Show browser** focuses that task’s tab. **Minimize browser** affects the shared window. The browser remains open across questions while the service runs. A service restart loses live tabs and unsaved forms. Check the current account and state before continuing.

### Inspect and operate Chrome

The Bash interface uses Playwright for both browser actions and web reads/searches. The default observation is an accessibility tree including frame content. Each snapshot replaces the previous references. Take a fresh snapshot after navigation or a handoff. Use the actual refs in your output in place of the examples below.

```sh
tonk browser open https://example.com
tonk browser snapshot
tonk browser find 'Search'
tonk browser act '[["fill","e12","travel"],["click","e13"],["wait","Results"]]'
tonk browser text
tonk browser screenshot
tonk browser tabs
tonk browser new https://example.org
tonk browser switch t1
tonk browser close
```

An action batch accepts up to eight click, fill, type, press, scroll or wait operations. Check the completed count, error and resulting state before taking another action. A submitted action may already have taken effect. Use `tonk browser download REF FILE` to click a download link and save a new file at the workspace root. Use `tonk browser upload REF FILE` for a file input. Uploads require a regular file at the workspace root up to 16 MiB.

The Chrome MCP server is mounted alongside tonk in each MCPFS guest. MCPFS preserves the URI scheme and authority in resource paths. Resource reads are live. A screenshot file read returns PNG bytes inside the guest. The screenshot command explicitly sends an image to the model.

```sh
cd /mcp/chrome
./tools/open --url https://example.com
cat resources/chrome/page/snapshot.yaml
cat resources/chrome/page/page.txt
cat resources/chrome/page/url.txt
cat resources/chrome/page/tabs.json
./tools/click --ref e42
cat resources/chrome/page/screenshot.png > /tmp/viewport.png
```

Keep credentials out of prompts and commands. Browser output can enter task history and model context. Common sensitive fields are masked in screenshots and textbox values are omitted from snapshots. Other page content can still reveal private information. Only grant access to accounts appropriate for this workspace.

### Try it

- “Remember that I prefer concise answers and direct trains.”
- “Create a Markdown packing list for a weekend away. Check the file before finishing.”
- “Ask me which day works, then save a plan after I answer.”
- “Delegate two independent approaches to organizing my notes, compare them, and write a recommendation.”
- “Open https://example.com and describe the page.”
- Use **Schedule** in the composer to schedule a task.

Generated files can be downloaded from task details. Tasks show live command records and separate verification evidence. Memory can be searched, edited, and removed in the UI.

### Interface

Dark mode is on by default. Toggle it in **Settings**. The choice stays in this browser. **Advanced settings** contains worker limits and installed capabilities.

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
| Browser | Playwright snapshots, task tabs, shared profile, file transfers, on-demand screenshots and interactive handoff. |
| Web | Text retrieval and best-effort DuckDuckGo HTML search, with explicit errors when a service blocks access. |
| Execution | Debian Bash in Unkernel WebAssembly, with task tools exposed through OpenAI MCPFS and guest FUSE when installed. |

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
- Cancellation stops the task and its descendants; each affected guest VM stops.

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

Git snapshots record workspace files. They cannot undo an external action. Separately, at a planned wait, tonk attempts to checkpoint the idle Unkernel guest into a private file in `.tonk/guests/`. The next command restores that guest and reconnects MCPFS. The checkpoint is consumed after successful startup and discarded on task completion or cancellation. Checkpoints may contain sensitive guest memory. A failed checkpoint emits `guest.checkpoint_failed` and durable workspace files still survive. Restore requires compatible Unkernel, image and mount settings. Network connections and live browser processes are outside the checkpoint.

### Goal evidence

The agent can express assumptions and obligations in ordinary files such as `goal.md`, then call:

```sh
tonk verify "npm test"
```

The host executes the check after the current invocation and appends its **actual** output and exit code to the model's next input. The CLI acknowledgement alone is not evidence. A passing check is labeled **check passed**, not “goal proven.” Later workspace changes make it stale. Tests of external state still require freshness checks even if local files are unchanged.

If Lean is installed in the chosen execution environment, `tonk verify 'lake build'` can run it like any checker. There is no bundled Lean project, proof generator, or assertion that ordinary tests are formal proofs.

## Task execution

Every task, child task and verification command runs in an Unkernel ARM64 Debian guest. The first execution downloads the versioned Debian image and caches it. Old settings that selected native execution now use Unkernel. A guest startup failure stops execution. Node still handles the UI, scheduling, provider calls, SQLite, Git and Chromium on the host.

### OpenAI MCPFS

The cloud setup builds [OpenAI MCPFS](https://github.com/openai/mcpfs) for the guest. On Debian 13 x86-64, run `bash scripts/build-mcpfs.sh` from the project root with Bash, curl, APT, Debian archive keys, a C toolchain and standard Unix tools. It downloads a pinned Rust toolchain and cross-compiler packages into a user cache and installs the driver under `.tonk-tools/`. Other hosts can supply a compatible ARM64 Linux driver through `TONK_MCPFS_PATH` or skip the build. Restart tonk after installing the driver.

When the driver is present, the guest mounts task-specific stdio MCP servers at `/mcp` with read-only FUSE. The host needs no FUSE device. The normal `tonk` CLI routes through the mounted tools. Without a driver it uses Unkernel's direct command bridge. A configured driver that fails to mount produces a command error.

Inside a task, try these commands.

```sh
cat /mcp/resources/tonk/task/current.json
cat /mcp/resources/tonk/memory/index.json
cat /mcp/resources/tonk/commands/help.txt
/mcp/tools/memory '{"args":["search","travel"]}'
tonk memory search travel
```

OpenAI describes MCPFS as a developer demo. The two built-in servers provide tonk and Chrome tools. Executing a tool can change state even on a read-only mount. The workspace and durable file views continue to use Unkernel's 9p mounts.

- `/workspace`: this task's writable directory.
- `/agent/memory`: read-only memory/episode files.
- `/agent/history`: read-only archived transcripts.
- `/mcp`: tools and resources when MCPFS is installed.

VMs are released when a task pauses or finishes. Workspace files persist independently of checkpoints. Network access uses Unkernel's host networking backend. Chromium runs on the host.

Dependencies are pinned in the lockfile. Unkernel is evolving; its smoke test is an explicit compatibility check, not a performance benchmark.

## Configuration

| Variable | Meaning |
| --- | --- |
| `TONK_MCPFS_PATH` | Host path to an ARM64 Linux `mcpfs-fusefs` executable. Defaults to `.tonk-tools/mcpfs-fusefs` when present. |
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
npm run test:bombadil
```

- `npm test`: provider serialization, context/tool ordering, guest execution, real Git contents, durable task transitions, scheduling, recovery, HTTP+CLI integration, verification, artifact download, and local HTTP boundaries.
- `test:wasm`: a real Unkernel guest runs Bash, calls the host bridge, reads mounted memory/history, changes a durable file, and checks Git revisions.
- `test:browser`: desktop/mobile UI workflow using a clearly labeled deterministic test model. Requires an installed browser. It checks settings, chat, real Bash/files/Git, memory editing/search, history, and resuming a question.
- `test:bombadil` runs six randomized browser scenarios with [Antithesis Bombadil](https://github.com/antithesishq/bombadil) on isolated local data. See [validation](VALIDATION.md) for trace inspection and replay.
- `TONK_TEST_UNKERNEL=1 npm test` also includes the optional real-WASM cancellation/recovery test.

No paid provider inference or real third-party account action is part of the deterministic suite. No Terminal-Bench score is claimed.

## Source layout

| Path | Responsibility |
| --- | --- |
| `src/server.mjs` | Local HTTP API, live events, UI serving, artifact downloads. |
| `src/engine.mjs` | Persistent work queue, model loop, delegation, waits, checks, command bridge. |
| `src/store.mjs` | SQLite state, settings, memory projections and Git history. |
| `src/runtime.mjs` | Unkernel execution, snapshots, cancellation. |
| `src/model.mjs` | Provider adapters, prompt, context compaction, image payloads. |
| `src/web.mjs` | Web retrieval, search, browser sessions and screenshots. |
| `bin/` | Shell-facing `tonk` commands and app launcher. |
| `public/` | Buildless, dependency-free chat interface. |
| `test/`, `scripts/` | Deterministic integration tests and runtime/browser smoke tests. |

Project inspirations: [FreeHand](https://github.com/microsoft/FreeHand), [Unkernel](https://github.com/pithings/unkernel), and the personal-agent interaction pattern of [Instinct](https://instinct.com/). This is an independent implementation, not an official integration with those products.
