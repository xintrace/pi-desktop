# Pi Desktop

**English** | [中文](README.zh-CN.md)

**A macOS desktop harness for the [pi coding agent](https://pi.dev)** — a native app for `pi`, with chat,
tool approvals, file diffs and session history in one window, plus a browser client for the same
sessions on your phone. If you use the `pi` coding agent from a terminal and want a desktop GUI, this is
it. macOS · Electron · React · TypeScript.

Latest release: **[v20261221194438.0.0](https://github.com/xintrace/pi-desktop/releases/tag/v20261221194438.0.0)** (macOS arm64, unsigned).

![Pi Desktop](docs/screenshots/en-home.png)

## What is this

Pi Desktop brings the pi coding agent into a desktop app: one independent agent process per project,
with chat, tool calls, approvals, file changes and session history in a single window. The app bundles
the pi SDK and runs it on Electron's built-in Node, so no separate pi CLI is required. Models, keys,
extensions and session history keep using `~/.pi/agent`.

The UI is built around light/dark themes, 0.5px hairlines, compact density, and a single accent color
used only for focus and send.

## Usage and memory

Open **Global usage** in Settings to see token and cost totals by date and model, charted by day, week or month.
**Long-term memory** lets you manage personal and workspace notes for new sessions.

## Computer control

On macOS the app ships a small native helper so the model can work with local apps: listing running
apps, observing a window with its Accessibility Tree and screenshot, then pressing elements, setting
values, typing, scrolling or clicking by coordinate.

- Turn it on from **Settings › Computer control**. Grants belong to the helper app, **Pi Desktop Computer
  Use**, not to Pi Desktop itself — the tab shows the current Accessibility and Screen Recording state,
  opens the matching system prompt, and refreshes a stale result after you grant access in System Settings.
  Building the helper needs the Xcode Command Line Tools; other hosts skip it.
- Observation is granted per app and remembered in the tab, where it can be revoked. Actions are approved
  one by one and never receive a reusable “same arguments, this chat” grant, because two identical clicks
  can mean very different things.
- Terminals and Pi Desktop itself sit on a native protected list and cannot be driven at all. Neither auto
  mode nor full access removes that guard.

## pi session capabilities

- `/` completion in the composer includes extension commands and file-based prompt templates; commands
  are passed through to pi unchanged.
- `!command` runs a shell command in the workspace and adds its output to context; `!!command` shows the
  result without adding it to context.
- The **Session tree** view reads pi's session tree, lets you continue from any user message while keeping
  the old branch, and can ask the model for a branch summary before jumping.
- Extension `ctx.ui` requests for select, confirm, input and editor are rendered as desktop dialogs.
- The command palette exports HTML/JSONL, imports JSONL sessions, and shares chats through Radius when
  signed in, otherwise through a private gist.
- Project `.pi` / `.agents` resources stay disabled until you confirm the trust banner; trust is required
  before project skills, extensions, packages and `.pi/mcp.json` load.
- **Settings › Models** signs providers in or out with OAuth or an API key. `Cmd+Shift+M` cycles enabled
  models (hold Option to cycle backward).
- **Settings › MCP** supports OAuth sign-in, sign-out and reconnect for HTTP servers; reconnect reloads
  the current chat, and credentials are stored in pi's `mcp-auth.json`.
- Sessions resume where they were: after a refresh, or after switching projects and back, the app rejoins
  the agent channel that is still running the chat instead of opening a stopped copy of it.

## Subagents and execution trace

Delegated work and the path that produced a result stay attached to the session instead of disappearing
into raw tool output.

### Subagents

- Type `@` and choose **Subagents**, or let the model call its subagent tool, to start a delegated run.
- The **Subagents** view lists every run in the current session with its agent, status, duration, task,
  token usage, changed-file and command counts, and model.
- A run detail shows its task, changed files, commands, residual risks, review findings, diff summary and
  notes. Tabs expose the final result, execution transcript and original input.
- Subagent tool cards and the in-chat subagent strip update while work is running and link directly to
  the matching run detail.

![Subagent run detail with execution summary, changed files, commands and review findings](docs/screenshots/en-subagents.png)

### Execution trace

- Open the **Trace** view from the header view menu, the Trace action on an assistant reply, or
  `Cmd+Shift+2` (`Ctrl+Shift+2` outside macOS).
- The overview summarizes turns, tool calls, failures, subagents, changed files, tokens, optional cost
  and total time.
- **By turn** groups the goal, final result, subagents, changed files, tool steps and collapsed
  thinking/intermediate replies. **Timeline** shows the same events as a per-turn Gantt-style view.
- Filter to errors, files, subagents or approvals. Select an event to inspect its timing, parameters and
  output, jump back to the corresponding chat message, or open the linked subagent run.

![Execution trace grouped by turn with statistics, filters, tool steps and subagent results](docs/screenshots/en-trace.png)

## Mobile browser access

Pi Desktop can serve its responsive interface to a phone browser. Enable it from
**Settings › Remote access**, pair the phone with the displayed code, then open the LAN address.
Cloudflare Quick Tunnel adds a temporary HTTPS address for access outside the local network without a
domain or router configuration.

<p align="center">
  <img src="docs/screenshots/en-mobile-20261216122142.png" width="360" alt="Pi Desktop mobile browser interface">
</p>

## Web app

The same interface can run as a standalone web server without launching Electron, reusing the existing
agent host, workspaces, sessions, settings, plugins, MCP, subagents and file tooling. The web skin uses a
white canvas, light sidebar, hairline borders and a neutral black accent.

The web app keeps only the file panel. Opening the right sidebar shows the project tree directly. The
embedded terminal and built-in browser are not exposed on the web. HTTP(S) links and HTML file previews
open in a new browser tab, while Markdown previews and relative images stay inside the file panel.

### Start the web app

```bash
npm install
npm run web
```

`npm run web` builds the frontend and backend, then listens on every interface (default `::`) and
prints the public IP, LAN addresses and access token. To build and launch separately:

```bash
npm run web:build
npm run web:start
```

Example startup output:

```text
[web] listening on http://127.0.0.1:30141
[web] local:  http://127.0.0.1:30141
[web] public: http://[2409:8a55:xxxx::1]:30141
[web] lan:    http://192.168.0.199:30141
[web] egress: 120.229.x.x (carrier egress address; forward port 30141 on the router to reach this machine)
[web] token:  xxxxxxxx (generated for this run)
```

Terminal output is English only; the Chinese README carries the same explanation.

Addresses are plain IPs — no domain and no tunnel. A carrier-assigned IPv6 address is reachable
directly from other devices. The IPv4 shown is the carrier egress address, which usually does not point
at this machine until the router forwards the port. **Local access (127.0.0.1, localhost, ::1) needs no
token** — just open `http://127.0.0.1:30141`. LAN and public addresses require it; when
`PI_HARNESS_WEB_TOKEN` is unset a random token is generated and printed. Pass `--local` (or set
`PI_HARNESS_WEB_LOCAL=1`) to listen on 127.0.0.1 only:

```bash
npm run web:start -- --local --port 8080 --no-open
```

The token exemption only applies to requests from a loopback peer whose Host is a loopback name, so a
malicious page cannot point its own domain at 127.0.0.1 and skip the token. Anyone holding the address
and the token can drive the agent on this computer, so do not share them.
`npm run web:dev` listens locally only (Vite serves the page); use `web:start` when you need a public
address.

### Open a project and use the web UI

1. Select **Open project** in the sidebar. The in-browser directory picker reads directories from the
   computer running the Web server, and the current path can also be typed directly.
2. Choose a workspace and create or resume a session as in the desktop app.
3. Use the header button or `Cmd/Ctrl+J` to open the file panel. Selecting HTML opens a separate,
   reloadable preview tab with relative resources resolved from the HTML file's directory.
4. Plugin management and application settings remain available from the sidebar.

All file operations run on the Web server host. Opening a file with its default application, revealing it
in Finder, and listing installed fonts therefore affect that computer, not the browser device. Dock badges,
native update installation and native file pickers are not available in the Web UI.

### Remote access

The default startup already prints the public IP and LAN addresses. To pin the token (the generated one
changes on every restart), set it yourself:

```bash
PI_HARNESS_WEB_TOKEN='replace-with-a-long-random-token' \
  npm run web:start -- --port 30141 --no-open
```

Open `http://<server-address>:30141`, enter the token on the login page, or use
`http://<server-address>:30141/?token=<token>` once to establish the HttpOnly session cookie.
On the same computer, `http://127.0.0.1:30141` opens without a token.

Configuration is available through CLI flags and environment variables:

| Variable | Purpose |
| --- | --- |
| `PI_HARNESS_WEB_HOST` | Listener address, default `::` (all interfaces) |
| `PI_HARNESS_WEB_PORT` | Listener port, default `30141` |
| `PI_HARNESS_WEB_TOKEN` | LAN/public access token; local access is exempt, generated when unset |
| `PI_HARNESS_WEB_LOCAL` | Set to `1` to listen on loopback only, same as `--local` |
| `PI_HARNESS_WEB_DATA` | Web settings, market cache and log directory |
| `PI_HARNESS_WEB_ALLOW_REMOTE` | Explicitly allow a non-loopback listener without a token when set to `1` |
| `PI_HARNESS_WEB_ALLOWED_ORIGINS` | Comma-separated origins allowed by the development proxy |
| `PI_HARNESS_WORKSPACE` | Workspace to open on startup |

Run `npm run web:start -- --help` for all CLI options.

### Development and rebuilds

```bash
npm run web:dev
```

The Vite frontend listens on `30141`, proxies `/api` to the backend on `30142`, hot-reloads renderer code
and restarts the backend when server code changes. Development mode listens on loopback only; use
`web:start` when you need a public address. Use `PI_HARNESS_WEB_DEV_PORT` and
`PI_HARNESS_WEB_BACKEND_PORT` to change those ports.

The production `web:start` process loads the built backend once. After running `npm run web:build`, restart
the service to pick up server changes. `npm run web` performs the rebuild and restart as one command.

## Download

Grab the `.dmg` from the [latest release](https://github.com/xintrace/pi-desktop/releases/tag/v20261221194438.0.0),
open it and drag **Pi Desktop** into `Applications`.

The build is unsigned, so macOS will refuse the first launch. Either right-click the app and choose
**Open**, or allow it under **System Settings › Privacy & Security**. Updates follow the same path:
the app downloads the new `.dmg` into `~/Downloads`, opens it, and quits so you can drag the new copy
over the old one.

## What works today

### Chat & agent

- Streaming output, collapsible thinking, tool cards with input/output/duration.
- Inline approval before dangerous tools (bash / edit / write / unknown): allow once / always in this session /
  allow this tool from now on / deny. **Allow this tool from now on** appears for bash and powershell when the
  command cannot be narrowed to an argv prefix (`bash -lc`, `node script.mjs`, compound commands): the rest of
  the chat stops asking for that tool, while hard blocks and the workspace boundary still apply.
  File writes (edit / write) are no longer confirmed file by file: **Allow all writes in this workspace** stops
  asking for the rest of the chat, while writes stay limited to the current workspace and protected config
  directories are still refused.
- A permission chip next to the model and reasoning controls switches between **Ask each time**, **Auto-approve** and
  **Full access**; the choice is stored per session and every new chat starts in Ask each time.
- Hard blocks for `rm -rf /`, `mkfs`, `dd of=/dev/*`, `sudo`, shutdown, fork bombs, etc.; writes are restricted to the workspace.
- Per-turn token usage, duration and finish time; **branch any turn** into a new session.
- Added/modified files per turn (+N −M), preview on the right or expand a diff; the file list is persisted with the session.
- Hover a user message for **Copy / Edit**; editing prefills the composer and stops an in-flight run; resending replaces
  the original message and everything after it.
- A **message rail** on the left of the chat lists every turn in this session: collapsed to turn numbers, expands on
  hover into a scrollable list of previews, and clicking one jumps to that message.
- A session counts as read once you scroll or click inside it — no need to open every message.

### Message queue

While a turn is running, pressing `Enter` no longer interrupts it: the message goes into a queue shown above the
composer. Each queued message can be **edited**, **deleted**, or **sent now**; sending now injects it into the current
turn as steering, and the queue drains automatically when the turn ends.

### References in the composer

Everything you attach shows up as a removable card above the input, and is sent to the model in the right shape:

- **Project files** — type `@` and pick a file, or right-click a changed file and choose “Reference in chat”.
  Sent as `@relative/path` so pi reads it itself.
- **Local files & images** — click the `+` at the left edge of the input (multi-select), or drop files onto the
  composer. Text files are inlined as `<file name="…">`; images are attached as real image parts and shown as
  thumbnails.
- **Screenshots** — paste an image (or several at once) into the input to attach all of them. Same-named
  screenshots are numbered (`shot.png`, `shot 2.png`); only adding the same file again is skipped.
- **Conversation excerpts** — select text in the chat and click “Reference in chat”; it is quoted into the message.

Limits: images up to 8 MB, inlined text up to 256 KB per file (larger files should be referenced with `@` instead),
512 KB of inlined text per message, and 12 files per add. Anything rejected is shown on the card with the reason.

### Projects & sessions

- **Parallel projects**: one agent process per project; background work continues when you switch.
- **Built-in default workspace**: `~/.pi/desktop-workspace`, not tied to any project — handy for quick
  questions, drafts and experiments. It sits at the bottom of the sidebar, has no
  “remove from list” action, and never mixes into your project list.
- **New chats follow the project you are viewing**: switch projects and the next chat starts in the
  one on screen. The breadcrumb's project menu switches projects directly (the tick marks the project
  you are in) instead of pinning a separate landing directory. For git repositories you can also pick
  a branch and tick `worktree` to start the chat inside a new git worktree.
- **Reorder projects by dragging**: drag a project row onto a new position; the order is saved and
  survives a restart. The default workspace stays pinned at the bottom and is not draggable.
- Hover a project in the sidebar for a `+` that starts a chat in that project.
- Sessions grouped by project, cross-project search, rename, loading skeletons and retry.
- Hover a session for archive and a “⋯” menu; rename, branch, archive, or delete permanently.
- A new session appears in the sidebar only after its first message is sent; empty drafts do not take up a row.
- Running sessions show a breathing indicator; sending a message moves the session to the top.
- Archived sessions can be restored or batch-deleted in Settings › Archive.
- Session files are compatible with the terminal `pi`, so you can continue a session in either place.

### Files

- **Right-side file panel** toggled from the header; the “File” tab is the project directory tree.
- **Session card** at the right edge of the chat (the “⋯” button in the header) shows the project, the
  current branch and the uncommitted changes of the working tree, and links straight to the diff list.
  Its **output files** row lists what this session produced that git does not track.
- Click a file to open it in a **tab**; multiple files can stay open, switch and close independently.
  Switching projects reloads the tree and clears open files.
- Files are **syntax highlighted** by type (TS / JS / Python / Go / Rust / Java / Swift / SQL / YAML …)
  and functions, classes and import blocks can be **folded**.
- Markdown files switch between **preview and source**.
- Hover a file **or folder** in the tree to reference it into the chat; right-click for reference, open (files) and reveal in Finder.
- **Fullscreen a file** from the panel header (`Esc` to exit): it fills the chat area while the sidebar stays visible; code fills the width, Markdown keeps a comfortable line width.
- Select text inside a file preview to quote it into the composer, or use the quote button in the panel header.
- Binary and oversized files (>256 KB) are flagged; open them in the default app if needed.
- Right-click a changed file to reference it, open it in the panel, reveal it in Finder, or toggle its diff.
- **Changes follow every worktree**: a chat started in a git worktree, a subagent in its own worktree, or
  the agent running `git worktree add` all keep their files in the change list, and opening one reads and
  diffs it from the worktree it belongs to.
- Type `@` to browse project files (directories and paths, with search); type `/` for built-in commands
  (`/new`, `/compact`, `/tools`, `/settings`) or skills.

### Built-in browser

- A **Browser** tab in the right sidebar opens pages by URL; `Cmd+Shift+B` opens it from anywhere.
- HTTP(S) links in chats and file previews, plus pages opened by plugins through `window.pi.browserOpen`, open in the
  built-in browser instead of leaving the app.
- It uses a persistent, isolated session for cookies and sign-in state; `target=_blank` links continue in the same panel.
- The toolbar supports back, forward, reload/stop and “open in system browser”; native pages step aside for Settings,
  the tools dialog and the command palette.
- Pages run in an isolated `WebContentsView` and camera, microphone, location and other system permissions are denied by default.

### Notifications

- The macOS Dock badge shows how many sessions still need you (unread results plus pending approvals,
  counted once per session) and clears when everything is read.
- A finished turn or a new approval request raises a native macOS notification, unless that session is
  the one currently on screen in the focused window; clicking the notification jumps back to the session.

### Models & usage

- **Real vendor logos** in the model list and picker (OpenAI / Claude / DeepSeek / Gemini / Kimi / Qwen / GLM / Grok,
  etc.), matched by model id — gateway providers still show the real vendor.
- Enable/hide models, set the default, add providers/models, edit existing models.
- Reasoning effort as a list (off / low / medium / high / max); centered status bar with cumulative tokens, cache hit rate and context usage.
- Click tokens/cache for a usage breakdown, click context for the system/tools/messages split.
- **Context management**: `Cmd+K` opens a global palette that searches sessions, message text, files, commands,
  models, skills, plugins and settings. Settings › Context offers compaction strategies (balanced, decisions,
  code, recent), up to 12 pinned context notes, and redaction of likely secrets from summaries.
- An embedded PTY terminal is available from the header or `Cmd+``; each workspace keeps its own login shell.

### Modes & tools

- Modes are listed in the bottom-right of the composer: **Auto** / Standard / Read-only / Chat only / Full,
  plus custom modes. New sessions start in **Auto**.
- **Auto mode** mounts only `read`, `bash`, `edit`, `write` plus two meta tools, `find_tools` and `use_tools`.
  When the model needs another capability it searches by keyword and activates the tools it found, so the
  first request stays small and the tool list grows on demand.
- “Manage tools…” selects the tools available to the current conversation (built-in / subagent / MCP / extension).
  The choice is stored per session and restored when you reopen it.

### Settings

- **General**: language (English / 中文, English by default), default file opener and notifications.
- **Appearance**: theme, page font, code font and sidebar session layout. Both fonts come from a
  searchable system font picker with a size setting, 14px by default.
- **Remote access**: LAN mobile access, port, pairing code and optional Cloudflare Quick Tunnel.
- **Models**: list, add/edit, default model, vendor icons.
- **Skills**: create, install from a local folder (folder picker built in) or GitHub (`SKILL.md`), manual-only switch.
- **Subagents**: `pi-subagents` ships with the app, no extension install and no dedicated settings page needed; its
  built-in profiles come with the package and the model decides on its own when to delegate. Run status stays in the
  session's Subagents view.
- **Computer control**: helper app permissions, per-app observation grants and how they can be revoked.
- **Plugins**: install/uninstall `npm:` / `git:` packages; a curated marketplace that also syncs the pi.dev catalog; per-plugin enable/disable switch;
  automatic update checks in Plugin manager with a manual recheck and per-plugin update button;
  install/uninstall/update never writes into the conversation; npm is discovered automatically when launched from Finder.
- **MCP**: write JSON to global or project `.pi/mcp.json`; accepts `mcpServers`, VS Code `servers`, Zed
  `context_servers`, opencode `mcp`, single servers, name maps, URLs, command lines and
  `pi` / `claude` / `codex` / `gemini` / `code --add-mcp` commands. Clickable format examples are built in.
- **Archive**: restore, delete permanently, batch delete.
- **About**: app identity, app version, bundled pi SDK version, and a manual **Check for updates** button.

### Updates

- Packaged builds check GitHub Releases automatically about 3 seconds after launch
  (`PI_HARNESS_NO_UPDATE_CHECK=1` disables it) and report the result in a bottom-left notice.
- When the build is signed, the update is downloaded and installed through `electron-updater`.
  Unsigned builds download the `.dmg` to `~/Downloads`, open it, and quit so the old copy can be replaced,
  since Squirrel rejects a mismatched signature. If a conversation is still running, the app asks first.
- If there is no new version the notice says so and dismisses itself after a few seconds; the same check is
  available manually in Settings › About.
- The bottom-left notice is hidden while Settings is open so it cannot be clipped by the full-page settings view.

## More surfaces

The app also covers:

- **Turn files** — every file touched in a turn, plus `@` references.
- **File panel** — right-side tabs for diffs, files and previews.
- **Session actions** — rename, smart rename, branch, archive and delete from the sidebar. Smart rename
  asks the model for a short title from the chat's user and assistant text only, so tool output and
  paths never leak into it.
- **Quote selection** — select text in a reply and quote it into the next message.
- **Models** — per-vendor model list with logos and reasoning levels.
- **MCP** — paste any common MCP config format and it is normalized for you.
- **Plugins** — manage installed plugins, toggle them, check for updates and browse the marketplace.
- **Archive** — restore, delete permanently or batch delete sessions.

## Quick start

Requirements:

- macOS
- Node.js ≥ 22.19 and npm
- A working pi agent configuration: `~/.pi/agent/models.json` plus credentials (the app does not ship API keys)

```bash
git clone https://github.com/xintrace/pi-desktop.git pi-desktop
cd pi-desktop
npm install
npm run dev
```

Other commands:

```bash
npm run typecheck  # TypeScript checks
npm run build      # build main / preload / renderer
npm run web:build  # build the web UI and standalone web server
npm run web:start  # listen on all interfaces and print public IP / LAN addresses
npm run dist       # unsigned macOS arm64 .app and .dmg in release/
```

## Security model

- Read-only tools (read / ls / grep / find, …) run without prompting.
- bash / edit / write / unknown tools require approval.
- Command tools (bash / powershell) also offer **allow this tool from now on**: the tool stops prompting for the
  rest of the chat, while hard blocks (`sudo`, `rm -rf /`, …) and the write-path boundary still apply. The grant
  lives in host memory and disappears when the chat closes.
- Three per-session permission modes: **Ask each time** (default), **Auto-approve** (sensitive tools run without
  prompting, destructive commands are still blocked), and **Full access** (no approval and no command or path
  blocking; turning it on requires an explicit risk confirmation). The picker marks the setting as chat-scoped and
  tags Full access as risky.
- Destructive commands are hard-blocked; writes must stay inside the workspace.
- Computer control adds a second guard rail: observation grants and action approvals are separate, actions
  never become reusable identical-argument grants, and a native list refuses terminals and Pi Desktop itself
  even in Full access.
- Blocks and approvals are returned to the model and shown in the conversation.
- Referenced local files are read by the main process only when you attach them; nothing outside the
  paths you pick is read.
- File links in a chat open anywhere on the machine when the request comes from this computer (skill
  docs and sibling projects included); the web client opened over LAN or the internet is still limited
  to the workspace, recent projects, `~/.pi` and the app data directory.

## Architecture

```text
src/agent-host/index.mjs       standalone Node process: pi SDK, event normalization, approvals, sessions
src/agent-host/auto-tools.mjs  find_tools / use_tools meta tools for auto mode
src/agent-host/computer-use/   computer_list_apps / observe / act, native helper client and protocol checks
native/computer-use/           Swift helper compiled into its own app bundle for TCC grants
src/main/                      window, IPC, one host per workspace, persisted settings, updater
src/main/review-scan.ts        pure parsers that merge the status of every worktree
src/web/                       standalone web server: HTTP API, WebSocket events, auth
src/preload/index.ts           contextBridge allowlist
src/renderer/                  React + zustand, custom UI
src/shared/protocol.ts         shared types and protocol
scripts/                       icon generation, CDP verification, packaging helpers
build/                         app icon
```

The renderer never touches Node. Agents run in separate processes; the main process restarts a crashed host
and restores its session. The UI depends only on the app's own `HostEvent` protocol, not on pi SDK types.

## Known limitations

- macOS arm64 packaging only; builds are unsigned, so installation and updates need a manual confirmation.
- Computer control needs macOS 14 or newer and the bundled helper. System permission prompts are yours to
  answer: the app can open the matching pane but never approves them for you.
- Plugin update checks use the pi SDK and depend on npm/git network availability.
- The embedded terminal uses a login shell in the current workspace. macOS builds depend on the `node-pty`
  native module and must be repackaged and verified after architecture or OS upgrades.
- `pi-subagents` ships with the app, so the `subagent` tools are available by default; the model decides on its own
  when a delegated run is worthwhile.
- OAuth login still goes through pi; the app only edits `models.json`.
- The plugin marketplace syncs the pi.dev catalog and caches it for 6 hours, falling back to a built-in curated list when offline; version updates are checked separately.
- When launched from Finder, PATH is narrow: npm is discovered automatically, but `rg` / `fd` availability still
  depends on PATH.

## Credits

- [pi coding agent](https://pi.dev) — agent runtime and SDK
- [@lobehub/icons](https://github.com/lobehub/lobe-icons) — vendor logo paths (MIT); trademarks belong to their owners
- Electron / React / Vite / zustand

---

If you run into issues, please open a GitHub issue with your macOS version, Node version and the relevant logs.
