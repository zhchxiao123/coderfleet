# CoderFleet desktop

CoderFleet runs several AI coding accounts (Claude Code, Codex, Antigravity and others) in their own Docker containers on one machine. The desktop App manages everything that used to need the `coderfleet` commands: accounts and their login, projects and their containers, the shared image, proxy settings, terminals and conversations.

## Architecture

- **App and backend.** The Electron App talks to a Node.js backend over HTTP with a token. For this computer, the App creates the backend configuration (random token, workspace `~/.coderfleet`) and starts the backend itself. The App can also connect to a backend on another Docker host; remote tokens are kept in the system keychain. The renderer has no network or file access; every request goes through the App's main process.
- **Workspace.** The backend reads and writes the CoderFleet workspace in the Python formats: `config.conf`, `accounts.conf`, `projects.conf`, `accounts/<name>/`. **初始化工作区** creates a new one from the files bundled in `template/` (Dockerfile, entrypoint, helper scripts).
- **Several accounts in one project.** A project is built on one account and can hold more, one of each type and all with the same proxy setting (`SECONDARY_ACCOUNTS` in `projects.conf`; `projectAccounts` in `src/conf.ts` holds the rules, the Projects page's 「账号…」 and `PUT projects/<name>/accounts` change them). They share the project's one container: every account's directory is mounted, and the container has no account-wide environment; each turn brings its own account's (`docker exec --env-file`). A conversation stays with the account it began with; a new one starts with the account the project used last unless another is picked. An added account works once the container is recreated (restart the project); the conversations of a removed one can still be read. Scheduled runs use the account the project used last.
- **Containers.** Each project runs in its account's persistent container (`<type>-<project>`), generated into `docker-compose.yml` (`src/compose.ts`; a test compares its output with a recorded file) and started, stopped and removed with `docker compose` / `docker rm`. The Projects page and `coderfleet-backend containers start|stop|restart [project]` also act on all containers at once (`Lifecycle.startAll/stopAll/restartAll`): stop keeps the containers and takes the relay down with them; an operation on all and one on a single project never run together. Containers of relay accounts join only the internal network, so all their traffic goes through the relay. Software installed with `sudo` inside a container stays until the container is recreated. The shared image is either downloaded (`Lifecycle.pull`: the image `.github/workflows/image.yml` publishes for each App version, for this Docker's processor, tagged with the workspace's image name; the image platform setting follows) or built from the workspace's `Dockerfile` (`Lifecycle.build`); both from the App and `coderfleet-backend image status|pull|build`, and both use Docker's own network.
- **Project images.** A project's container runs the shared image unless the project has its own (`IMAGE` in `projects.conf`, as in the Python version). The Projects page's 「镜像…」 sets the name and edits `projects/<name>/Dockerfile` in the workspace; 保存并构建 builds it with that directory as the context (`Lifecycle.buildProject`), under the given name or `coderfleet-<name>:latest`, and writes the name back. `GET`/`PUT projects/<name>/image`, `POST projects/<name>/image/build` and `coderfleet-backend image project <project> …` are the same thing; all need the main token. The container uses a new image once it is recreated.
- **Turns.** A conversation turn starts a worker inside the project container with `docker exec -d … setsid -w node …`. The workers, the control mailbox and the Claude Agent SDK bundle are copied once per content hash into the project's `.coderfleet-tasks/node-workers-<hash>/`. The backend and the worker share only files in `.coderfleet-tasks`, with the Python service's layout: `<task>.sdk.json`, `<task>.log` (stream-json events), `<task>.exit`, `<task>.sdk-state.json`, `<task>.control/`. After a backend restart, running turns and pending approvals continue; a prompt is never replayed.
  Each account type runs through its official programmatic interface where one exists:

  | Type | Interface |
  | --- | --- |
  | Claude Code | TypeScript Claude Agent SDK with the container's `claude`: tool approvals, native questions, interrupt, resume |
  | Codex | TypeScript Codex SDK (`@openai/codex-sdk`) with the container's `codex`: its own sandbox off (bubblewrap cannot run in a container; the container is the boundary), resume by thread ID |
  | OpenCode | OpenCode SDK (`@opencode-ai/sdk`) against `opencode serve` started on loopback in the container: tool approvals, abort, resume |
  | Pi | Pi's own SDK (`createAgentSession` from the globally installed package), in the worker process; Pi has no approvals |
  | Antigravity, Kimi Code, Grok | Agent Client Protocol over stdio (`agy acp`, `kimi acp`, `grok agent stdio`): tool approvals, interrupt, resume |
  | Hermes | `hermes chat -q --format stream-json` (no TypeScript SDK); plain text on CLIs without that flag |

- **Notifications.** The App's main process long-polls the connected backend's conversation list (`src/notifications.ts`) and shows a system notification when a conversation waits for an approval or an answer, finishes, or fails, unless the App window has focus. Clicking one opens that conversation.
- **Terminals.** Login and project shells run inside containers through `script`, so the host needs no native terminal module. The App shows them with xterm.js.

## 领航 (lead agent)

`src/lead.ts`: a main agent in the backend that takes what the conversations it follows stop on — approvals, questions, a job ready to merge — and settles it or hands it to the user as a plain message in one chat (`ui/js/lead.js`), under a list of the followed conversations that run, wait or failed, grouped by project; a running row carries its turn (`turn`, plus `stopping` once a stop was asked) and has 停下, which is that turn's own `POST turns/<turn>/cancel`. It thinks with the system model (`SYSTEM_LLM_*`), never with an account of the pool, on pi's agent loop (`src/lead-engine.ts`; the SDK is shipped whole in `dist/vendor/pi`, so the backend still has no runtime dependency): pi brings the streamed answer, the retries and the compaction of a long run, while its own file and shell tools are left out. 领航 only decides: it reads the project through `docker exec` in the conversation's own container and acts through the same functions the App's and the phone's requests call (answer a permission, send a message, accept a job). Rules checked in code come before the model: deleting, pushing, publishing, secrets and machine-helper cards always go to the user. What it runs there is held to that in code: `src/lead-commands.ts` is an allowlist of commands that only look and check — reading files (`cat`, `head`, `grep`, `find` without `-exec`/`-delete`, `sed -n '<from>,<to>p'`…), read-only git (`status`, `log`, `diff`, `show`, `blame`, listing branches and tags…), running tests (`npm test`, `npm run test*`, `pytest`, `go test`, `cargo test`, `tsc --noEmit`…) and looking at processes and disks (`ps`, `df`, `du`, `top -b`…); what the shell would rewrite before running (variables, `$'…'`, brace expansion, command or process substitution) is refused, since the words checked would not be the words run, as are subshells, background jobs, here-documents and redirecting output into a file; a word that starts with an unquoted wildcard (it may expand to a name starting with `-`) only reaches commands with no option that writes or runs anything; a quoted digit before `>` is a word, and a backslash-newline joins lines, as in bash; comments are refused, and a file read with `<` must be a plain path; options of allowed tools that write or run code are refused, abbreviated too (`git grep -O`, `find -exec`, `sort -o` / `--outp`…), and each test tool takes only a short list of its own options (filters, how much to print; an option's value must follow it and not look like an option), so snapshot updates, report files, extra tasks or loaded code are not run, and the files, packages and filters it is given must be inside the project (no absolute path such as `/dev/stdin`, no `..`, no braces the tool would expand, no `@file`), and `cd` only goes into a folder of the project; `npx` only as `npx --no` (it would otherwise download a package of that name); and every command joined by `;`, `&&`, `||` or `|` must be on the list (`timeout N` and `xargs` in front of a plain reader are checked through). The fixed rules are checked before it. What then runs is not the text the model wrote but the words as they were checked, each quoted again (`asChecked`; only checked wildcards, `$((digits))` and a leading `~/` stay bare), so the shell cannot read anything else into them. A refused command does not reach the container: the model is told why and what it may run instead, and the run keeps the step as not run (`blocked`). It is off until the user starts it; per conversation the toggle 领航在跟 / 我自己来 decides who is asked. Files the user gives it (picked, pasted or dropped, as in a conversation) are uploaded to `lead/uploads/` in the backend's state directory (`POST lead/uploads`, referred to as `/lead/uploads/<16 hex>-<name>`); the model sees images as images and text files' content, and what it hands to a conversation (`send`, `start_work`, a card's answer) carries them: they are copied into that project's `.coderfleet-uploads` and sent as the message's attachments. While it is on a run (the user's message or a followed conversation's event), the composer's send button turns into 停止 (Esc too): `POST lead/stop { run }` with the `run` key the view shows aborts that model run the way its time limit does (`signal` in `lead-engine.ts`); it is not carried on, the thread gets a line saying so (a conversation's event becomes a card for the user), and what was queued comes next. 领航's run is not a turn of the turn registry, so this is its own route, not `turns/<id>/cancel`. Each run of its model is kept step by step (`src/lead-runs.ts`): the event, what the model wrote between tool calls, each call with its input, clipped output, time and whether it was not run (a fixed rule, or not on the allowlist), and the outcome; no thinking (the model runs without it) and not the material it was given. One run a line in `lead/runs/<UTC day>.jsonl` (0600, kept 30 days and at most 50 MB); the thread lines a run wrote carry its id in `run`, and the App folds the run under them as 怎么判断的 (`GET lead/runs/<id>`; `GET lead/runs?before=<ISO time>` lists the latest 50 without steps; neither is open to the phone yet). State: `lead/thread.jsonl`, `lead/state.json` and `lead/runs/` in the backend's state directory. Design: `docs/plans/lead-agent-design.md`.

## Develop

Requires Node.js 22.19 or newer and Docker.

~~~sh
npm ci
npm run build     # TypeScript, the vendored Claude Agent SDK and xterm.js
npm test
npm run desktop
~~~

`npm run package` builds the desktop App for the current platform under `out/`. `scripts/installers.sh <label> [mac|windows|linux]` turns what is under `out/` into installers under `release/`: `.dmg` (on macOS), a Windows setup program (needs `makensis`), `.deb` and `.tar.gz`. CI does both on every push to `main`.

To review the interface in a browser with sample data (fake Docker and fake CLIs):

~~~sh
node scripts/preview.mjs 5173
CHROMIUM_PATH=/path/to/chrome node scripts/screenshots.mjs /tmp/shots light
~~~

## Remote Docker hosts (SSH)

In **设置 → 后端连接 → 通过 SSH 添加** (or on the welcome page), enter `user@host` or an alias from `~/.ssh/config`. The App uses the system `ssh` with your keys. It does not store passwords; set up key login first (`ssh-copy-id`). Then the App:

1. probes the machine: Linux x86_64 or arm64, and Docker usable by the login user;
2. uploads the bundled backend (`bundles/coderfleet-backend-<version>-linux-<arch>.tar.gz`). The bundle includes its own Node.js runtime, so the host needs only Docker;
3. runs `install.sh`. It installs to `~/.coderfleet-backend/versions/<version>`, keeping the previous version. On first install it creates `config.json` with a random token (workspace `~/.coderfleet`, port 8877, loopback only). Then it starts the service with the first option that works:
   - systemd system service when logging in as root;
   - systemd user service, with linger enabled;
   - a background process. This mode does not survive a reboot.
4. stores the token in the system keychain and forwards a local port to the service through `ssh -N -L`. The tunnel reconnects automatically. No port is opened on the remote host.

When the App ships a newer backend, the connection shows **升级到 …**. Upgrading reinstalls over SSH and keeps the token, workspace and conversations. Turns running in containers continue while the service restarts.

Build the bundles with `npm run package:backend`. It downloads the official Node.js builds, verifies them against `SHASUMS256.txt` and caches them in `.cache/node`. `npm run package` includes the bundles in the App.

A backend you deploy yourself behind HTTPS can still be added with its address and token: run `coderfleet-backend init`, then `coderfleet-backend serve`.

## Status

This is the MVP: accounts, projects, containers, image, settings, terminals and conversations.

Conversations and turns are stored the Python way, in the workspace: `conversations/<id>.json`, `tasks/<id>.json` and `tasks/<id>.log` (`src/store.ts`). Existing history therefore appears in the App as is. Logs from the Python service's CLI backends are converted from each tool's native format (`src/history.ts`, ported from the Python parsers). Turns started in the App are Task records the Python models load: worker output is mirrored into `tasks/<id>.log` as the Python service does for SDK workers, and the App's own fields live under the Task's `node` key. A later turn resumes the conversation's `native_session_id`. Tasks still queued or running in the Python service are shown read-only. Don't run the two services' schedulers on the same conversation at the same time. Not migrated yet: workflows, boards, schedules, Telegram, MCP bridge and the platform assistant.
