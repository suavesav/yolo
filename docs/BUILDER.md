# The builder

How `host/build.mjs` takes a request to a merged change: starting a build, running the agent, review, tests, merging and deploying. Read it before changing any of those.

Tokens, pairing and request checks are in [HOST.md](HOST.md). The rules for writing an app are in [BUILD-BRIEF.md](BUILD-BRIEF.md).

## How a build works

1. **Start.** A request gets a record, a branch `build/<slug>` and a worktree.
2. **Run.** A coding agent (Claude or Codex) works in the worktree inside a sandbox, "the fence".
3. **Review.** A second agent run checks the diff and fixes what it finds.
4. **Ready.** The host runs the tests. If they pass, the build is `pending` and has a Preview.
5. **Merge.** The host rebases the branch on main, tests again if anything relevant moved, and fast-forwards main. This takes the owner's tap unless auto-merge allows it.
6. **Deploy.** A change to `Shell/` is installed on the phone. A change to `host/` restarts the host.

Everything is local. Nothing is pushed.

A build is started from the launcher, a terminal, or an agent session ("Builds from an interactive session"). `--by` records which: `launcher`, `laptop` or `solo`. solo is an optional session manager some owners run; see [HOST.md](HOST.md), "Notifications".

## The two repos

yolo and the owner's apps are separate git repos: `<yolo>` and `<yolo>-apps` ([SETUP.md](SETUP.md), "The apps repo"). The same builder serves both. `repoRole` in `host/repos.mjs` says which one it is in, and that decides:

| | yolo | apps repo |
|---|---|---|
| A build may change | anything but `apps/<name>/` | only `apps/<name>/` |
| Tests | yolo's own suite | the app's tests and yolo's checks on apps |
| Agent's test command | `npm run test:build` | `node "<yolo>/host/build.mjs" test` |
| Write to it from the phone | Face ID for each message | no question |
| Merge from the phone | Face ID | a tap, or auto-merge |
| After the merge | install the shell, restart the host | nothing; the phone syncs |

- `requirePlace` refuses a build that changes the wrong repo's files, in `ready` and again in `merge`.
- Prompts are written for yolo's repo. `fromAppsRepo` rewrites their paths and commands for the apps repo, and `appsRepoRules` adds a short section saying where yolo is.
- Each repo has its own main, records, logs, worktrees and merge lock.
- An install that has not moved its apps yet has no apps repo. yolo's repo then takes app builds too, and they need Face ID as changes to yolo do. `host/move-apps.mjs` makes the move.

## Where things are kept

| Path | Holds |
|---|---|
| `.git/builds.jsonl` | The build records |
| `.git/builds/<id>.log`, `<id>.install.log` | What the agent did; the shell install after a merge |
| `.git/attach/` | Images sent with requests |
| `<repo>-worktrees/build-<slug>` | A build's worktree. `start` from inside a linked worktree adopts that one instead. |
| `~/.config/yolo/trusted-main.json` | Main's head after the last merge, per repo |
| `~/.config/yolo/runners/<id>` | The pid of a build's runner |
| `~/.config/yolo/queue.json`, `review.json`, `automerge.json`, `brief.md` | The queue, two settings, the owner's notes |
| `~/.config/yolo/consent.json` | That the owner accepted the risks |

A run can write parts of `.git` but nothing in `~/.config/yolo`. Anything the host must be able to trust goes in the second.

## The record

`builds.jsonl` is append-only. Each change of state adds a full record, and the last line for an id is the current one. `build.mjs` writes it, and `move-apps.mjs` writes the apps repo's first copy. The fence stops a run from writing it.

- **Identity:** `id` (`<slug>-<4 hex>`), `slug`, `request`, `app`, `by`, `at`.
- **Git:** `branch`, `worktree`, `commit` (main's head once merged).
- **State:** `state`, `note` (why it failed or waits), `question` (`{q, options, at}` while `asking`).
- **Agent:** `agent`, `session`, `model`, `effort`, `ask` (may it ask the owner a question), `review`.
- **Processes:** `pid` (the runner) and `agentPid`. A session can write the record, so these are never killed: `pid` is only checked to see if the runner is alive. Stopping goes by the runner file.
- **Prompt:** `brief` (hash of the build brief last sent), `attach` (image ids), `changes` (each follow-up: `{text, at, attach?, auto?}`; `auto` marks one the host sent itself).
- **Tested:** `tested` (branch head), `testedOn` (main's head), `testSecs`, `rules` (apps repo only: the git tree ids of yolo's `host`, `test`, `docs` and `scripts`).
- **Scope:** `touched` (top-level paths), `apps`, `tapOnly` (changed files that always need a tap).
- **Approval:** `allows`, `asks` ("Allows and asks") and `asksAt`, the head whose manifests `asks` describes. The preview reads manifests at `asksAt`.
- **Failure:** `taken` (app folder names another build has), `checks` (yolo's checks the app failed).
- **Timing:** `started`, `built`, `phases` (`{committing, reviewing, testing}`, for the countdown).
- **Other:** `restore` (`{id, commit}`), `rebased` (the head a merge rebased to before it stopped).

A record from before a field existed reads it as empty.

## States

`requested → building → pending → merged` is the normal path.

| From | To | When |
|---|---|---|
| `requested`, `building` | `failed` | The agent, its runner or the tests failed, it ran past 60 minutes, or the owner stopped it (note `Stopped`) |
| `building` | `asking` | The run ended with a question. The answer continues it. |
| `pending` | `needs-rebase` | The merge found a conflict, or main changed lines next to the build's |
| `pending`, `failed`, `asking`, `needs-rebase` | `building` | `continue`, `retry` or `rebase`, or the host sending it back |
| any open state | `dropped` | `drop` |

`laptop-only` is an old state that merges like `pending`.

When the host starts, it picks up runs that are still going and marks a run whose runner is gone as `failed`.

## Commands

`node host/build.mjs <command>`. From the apps repo, call yolo's copy by its full path.

| Command | Does |
|---|---|
| `start --request "..." [--app a] [--by b] [--session s]` | Makes the record, branch and worktree and prints the id. Refuses a slug an open build uses. |
| `run <id> [--model] [--effort] [--agent] [--ask] [--review low\|medium]` | Runs the agent on a `requested` build |
| `continue <id> "..."` | Sends a follow-up to the build's agent. For an `asking` build it is the answer. |
| `retry <id>` | Runs the last message of a `failed` build again |
| `rebase <id>` | Has the agent rebase a `needs-rebase` build onto main |
| `ready <id>` | Runs the tests and marks the build `pending` |
| `merge <id>` | Merges it. Run this from the main checkout, since the build's worktree is removed. |
| `drop <id>` | Removes the worktree and branch. It does not stop a running agent; use Stop first. |
| `restore <id> --app <name>` | Starts a build that puts an app back to how a merged build left it |
| `test` | Runs what `ready` will run, for the worktree it is called in |
| `list [--all] [--json]` | Open builds with preview paths; `--all` is the last 20 in any state |
| `trust-main` | Records main's head after the owner moved main by hand |

`npm run check-apps [app ...]` prints which current app rules each app fails.

### run

- `run` starts `host/runner.mjs` as a separate process, which starts the agent. The runner outlives a host restart, and the next host picks it up.
- The agent is the one in `yolo.config.json`, or `--agent`. The build keeps it for follow-ups.
- Claude runs as `claude -p` with `claudeFlags`; Codex as `codex exec --json` with `CODEX_FLAGS`. Both are in `host/agents.mjs`. `YOLO_AGENT_BIN` names another binary.
- The agent tests its own work but does not call `ready`. The runner does, after the review.
- If the tests fail, `note` names the failing tests.

**The risks come first.** No build's agent starts until the owner has accepted them ([HOST.md](HOST.md), "The consent screen"). `runAgent` checks, so this holds for `run`, `continue`, `retry` and `rebase`. The build stays as it was. The host's routes answer 409 before they make a build or queue an item, and what is already queued waits. A follow-up held for a run that has ended, and a build the host would send back, wait with their build, which is not merged before them. Removing the follow-up lets the build go on. A build that a session has made its own in the meantime (`ready --by`) is not merged when the wait ends, and its follow-up goes back to its lane. Until the yes, `GET /api/queue` gives the risks as the `error` of every item. `start`, `ready` and `merge` do not check: they start no agent, and an interactive session cannot read the record.

**Questions.** With `--ask`, the agent may end on a line `QUESTION: ...` (500 characters) and up to four `OPTION: ...` lines (80 each). Longer text is cut. The build becomes `asking` and the phone is told. Without `--ask`, a question only goes in the note and the build is tested as usual.

### continue, retry and rebase

- They resume the agent's session in the same worktree, after waiting up to 60 seconds for the last run to be gone.
- If Claude no longer has the session, or a `failed` build never had one, the build starts again in the same worktree with the full prompt, every follow-up and all the images (`restartPrompt`). `continue` refuses any other build with no session. `rebase` starts again the same way, with its own prompt.
- A plain resume sends no brief, since the session has it. Any fresh start sends the current one, and is refused if the brief's core cannot be read.
- `rebase` is not reviewed.
- `rebase` on a `needs-rebase` build is refused when its worktree has uncommitted changes or its branch moved since `ready`. A session may still be working there, and the agent would commit or lose its work. The session finishes and runs `ready`.
- `retry` and `rebase` take `--agent`, which counts only where there is no session. Without it `retry` uses the build's own agent and `rebase` the configured one.

### ready

In order, it refuses:

1. a worktree with an unfinished rebase, merge, cherry-pick or revert, or unmerged files;
2. uncommitted or untracked files, and files git was told to ignore changes to;
3. a branch with no commits, or one that adds a symlink;
4. files that belong in the other repo;
5. a new app whose folder name is taken by main or by another build that is ready.

Then it runs the tests and records the result.

### merge

1. Takes the merge lock ("One merge at a time").
2. Refuses if the main checkout is not on `main`, is dirty, or `main` is not the head in `trusted-main.json` (`main moved outside a merge`), or if the branch is not at the head that was tested.
3. Checks for the owner's Face ID signature when a phone or browser merges a change to yolo ([HOST.md](HOST.md), "Merging a change to yolo"). A terminal is not asked. This is checked again after the rebase, against the files the rebased branch changes.
4. Rebases on a detached HEAD. A conflict becomes `needs-rebase` with the files in the note. The result must hold the same changes as the tested commits ("Comparing the rebase").
5. When it is merging without a tap, checks that it may ("What merges without a tap").
6. Tests the rebased tree. It skips this when the branch and main are both as `ready` tested them. An app build also skips it when main gained only other apps, or changelog entries of its own app. In the apps repo, `rules` must match too, so a change to yolo tests waiting app builds again.
7. Fast-forwards main to the exact commit it tested, records it in `trusted-main.json`, removes the worktree and branch, and deploys.

#### Comparing the rebase

`sameCommits` compares patch ids, which cover the lines around a change as well as the change, spaces and line ends included (`--verbatim`). They leave out line numbers. A commit that main already has is left out of the comparison, as `git rebase` leaves it out: there git ignores spaces, so the ids for that are `--stable`. It refuses in two ways, and both leave main and the branch as they were:

- **Main changed lines next to the build's**, or already has some of the build's own lines. Git finds no conflict, but nobody has tested the two together. The build becomes `needs-rebase` and the note names the files. The agent's rebase puts the branch on main, so the next merge has nothing to compare unless main moves again.
- **Anything else** is `rebase result does not match the tested commits`, and the build stays `pending`. The host cannot confirm that git made that result, so it is not offered as a rebase.

To tell them apart, the host replays the tested commits on main itself with `git merge-tree`, outside the worktree. Only a result with the same files after every commit counts as the first. This decides what the owner is offered and never lets a merge through. A branch with a merge commit in it stays `pending` with `this build has a merge commit`, since a rebase drops what was changed in the merge. That covers only a rebase without a conflict: after a conflict the build is `needs-rebase` like any other, and the agent has to carry those changes over.

- The refusal keeps `by`, so a session's build does not become a host run by being refused.
- `git patch-id` must name every commit that has a diff. If it ends early or its input breaks, the merge is refused with `git patch-id: ...` and the build stays `pending`; a short list could otherwise compare as equal.
- A refused merge in a terminal prints the `rebase` command.

### restore

- Puts `apps/<name>/` back to its state at that merge and keeps the current changelog entries. Comments are removed, since old versions may have them.
- It is tested like any build, and an app that would gain access to more than it has on main asks again.
- From the launcher it merges on its own.

### Who else may move main

`trusted-main.json` is how a merge notices that something other than a merge changed main. With no entry for a repo there is nothing to compare, so main is accepted as it is. Besides merges and `trust-main`, these write it:

- The first agent run in a repo that has no entry.
- `npm run update` and `npm run move-apps`, after their own changes to main.
- `repairTrust`, only when the recorded commit is not in this clone, or main has not moved since the clone was made.
- `settleCleanTrust`, after a move that was interrupted, only when main is what the move would have produced.

## When the host sends a build back

After a failed run the host may continue the build itself, before it tells the owner (`sendBack` in `host/serve.mjs`):

- **`taken`:** another build took the app's folder name. The agent is asked to rename its app, at most twice per build.
- **`checks`:** the app failed only yolo's checks (`APP_CONTRACT`), not its own tests. The agent is asked to fix them, once after each message from the owner.

Any other failure waits for the owner. A host that starts up also looks for builds to send back.

## Which tests a build runs

`ready`, `merge` and `test` all choose by the files the build changed. `ready` and `merge` run them in a sandbox.

| Build | Runs |
|---|---|
| In the apps repo (`appScripts`) | The tests of each app it changed, and yolo's five checks on apps (`APP_CONTRACT`) for those apps only. The checks come from the installed yolo. |
| In yolo (`testScripts`) | `npm run test:platform` |
| In yolo with no apps repo, changing only apps | As in the apps repo |
| In yolo with no apps repo, changing apps and more | `npm run test:platform` and the tests of the apps it changed |

- An app build is checked only on the apps it changed, so an older app that fails a newer rule does not block other builds. The build that changes that app has to fix it.
- `YOLO_TEST_APPS` holds the app names and `YOLO_APPS_DIR` their folder. A name with no folder is an error, so a run cannot pass by checking nothing.
- The apps repo's command uses the `spec` reporter, because `failedChecks` reads its output.
- The sandbox also blocks the host's own port, and `open`, `launchctl` and `osascript`.

### Writing tests

- A test passes when run alone and leaves nothing open.
- Use `tempDir` and the helpers in `test/lifecycle.mjs`, except in the `APP_CONTRACT` files, which are copied elsewhere on their own.
- A test that merges in a separate process gives it a temporary `HOME`, since a merge writes to `~/.config/yolo`.
- Test files run in parallel, and the longest one sets the total time. Split a file that takes over about 40 seconds.

## One merge at a time

A merge holds a lock file per repo in `~/.config/yolo`, from the rebase until main's new head is recorded. The host and the terminal share it. An update holds both repos' locks.

- A second merge waits: up to 30 minutes after a tap or in a terminal, 10 after a run. When its turn comes it reads the build again and stops if the build changed.
- A lock is taken over when its process is gone, it is over an hour old, or it is still empty after 10 seconds.
- `continue`, `rebase` and `drop` still work while a build's merge waits. Once it holds the lock they answer 409 `merging`.
- `restore` answers 409 `busy` during any merge, and the host does not restart during one.

## Deploy after a merge

`host/deploy.mjs` acts on a merge in yolo's repo:

- **`Shell/` changed:** runs `host/install.sh`, 30 minutes at most. Installs run one after another.
- **`host/` changed:** the host exits and launchd starts it on the new code, once no merge or install is running. Agent runs carry on through it.

A terminal merge does the same in the foreground and leaves a busy host to restart itself. `GET /api/deploy` has the state, which the launcher shows as a banner. In it, `restart: 'manual'` means the host is not under launchd, and `twoRepos` tells `move-apps` that this host can serve the apps repo.

The launchd jobs are covered in [HOST.md](HOST.md), "The reinstall job".

## Host routes

Routes that change something need the checks in [HOST.md](HOST.md), "Mutating routes". Text that lands in yolo's own repo also needs `unlock: {nonce, signature}` in the body of `/api/build`, `/continue` and `/api/queue` ([HOST.md](HOST.md), "Writing to yolo itself").

| Route | Body | Does |
|---|---|---|
| `GET /api/builds` | | Open builds. `merging: true` marks one being merged; it is never stored. |
| `GET /api/history` | | The latest record of up to 300 builds, newest first |
| `POST /api/build` | `{request, app?, agent?, model?, effort?, ask?, review?, attach?}` | `start` and `run` |
| `POST /api/build/<id>/continue` | `{text, model?, effort?, attach?}` | `continue` |
| `POST /api/build/<id>/retry`, `/rebase` | `{model?, effort?}` | `retry`, `rebase` |
| `POST /api/build/<id>/approval` | | What the phone signs to merge a change to yolo |
| `POST /api/build/<id>/merge` | `{approval?}` | `merge` |
| `POST /api/build/<id>/drop`, `/stop` | | `drop`; "Stop" |
| `POST /api/build/<id>/restore` | `{app}` | `restore` |
| `GET /api/build/<id>/log?lines=N` | | The end of the log, shortened, at most 200 lines |
| `GET /api/build/<id>/stream` | | The same, live |
| `GET /api/queue`, `POST /api/queue`, `POST /api/queue/<id>/remove` | `{text, app?, build?, ...}` as for a build | "The queue" |
| `POST /api/unlock` | | What the phone signs to write to yolo itself |
| `POST /api/queue/<id>/unlock` | `{unlock}` | Lets an item go that waits for Face ID |
| `POST /api/attach`, `GET /api/attach/<id>` | image bytes | "Images" |
| `GET /api/brief`, `PUT /api/brief` | `{owner, base}` | "The build brief" |
| `GET`, `POST /api/settings/review` | `{level}` | "The review step" |
| `GET`, `POST /api/settings/merge` | `{auto}` or `{app, auto}` | "The auto-merge setting" |
| `GET /api/deploy` | | "Deploy after a merge" |
| `GET /preview/<id>/a/<app>/...` | | The app as the build has it |

A bad field answers 400 and nothing starts.

- **Agents.** The host offers the configured agent and any other that is installed.
- **Models.** Codex's list comes from its CLI: the newest model of each family the account has, read again after 10 minutes. The names in `host/launcher/model.js` are used when the CLI gives none. A saved choice that is no longer offered becomes the newest of its family. Claude's names always mean the current version.
- **Effort** is one of `EFFORTS` in `host/agents.mjs`. Codex runs `max` as `xhigh`.

**Previews.** Files come from the build's worktree, except `manifest.json`. That comes from git at `asksAt` and only while the build is `pending`, so the page gets the access the owner was shown and not what a run wrote since. The launcher's link carries `?at=<sha>`; if that is out of date the answer is 409 `Asks moved`. The app's extra hosts are allowed only when it matches.

**Stream.** Server-sent events, each a JSON object: `{t:'line', kind, text}`, `{t:'state', state, note}`, then `{t:'end'}`. At most 12 at once, then 503.

### Stop

Stops a `building` build and marks it `failed` with `Stopped`. The session is kept, so it can be continued.

The runner leads a process group, and stopping kills the group. An agent can start processes that leave it, so the runner also looks at the process table every 5 seconds and remembers those. The runner kills them when the run ends. Stop looks once and kills the group and whatever is still below the runner, so it misses a process that left the group and lost its parent.

### Images

- JPEG, PNG, HEIC or WebP, up to 12 MB each and 4 per message. The first bytes must match the type.
- The prompt names each file for the agent to read. A run can read `.git/attach/` but not write it, or it could put words in another build's prompt.
- They are deleted after 7 days.

### The queue

Instructions wait in a lane, one per app and one for yolo itself. When a lane is free, its oldest item becomes a build.

- An app's lane is busy while any build of that app is open, including one that failed or waits for a tap. yolo's lane is busy only while the build it last started is open.
- An item sent with `build` is a follow-up for that running build. It is delivered when the run ends. If the build was stopped, merged or dropped, or refuses it, the item goes back to its lane.
- An item sent from a new app's log follows the app to the folder it ends up in.
- At most 50 items. One that could not start shows why and is tried again.
- When the queue file cannot be saved, for example on a full disk, a new item is refused. An item that started or was removed stays gone, and the host tries to save that every 10 seconds. If the host stops before it could, the item is back at the next start.
- An item for yolo itself that no phone has unlocked waits, and the items behind it go ahead. A follow-up like that goes back to its lane when the run ends. `GET /api/queue` marks it `locked`, and `appsLocked` says that text for an app needs an unlock too.

## The launcher's build controls

- **+** starts a new app. Each app has a log, and so does yolo.
- **An open entry in a log** shows what its state allows: Preview, Merge (only when ready), Rebase, Retry, Stop, Drop. Stop and Drop take two taps. The last five earlier versions of an app offer Restore.
- **The composer at the bottom of a log** is always there. In yolo's log it is locked until Face ID ([HOST.md](HOST.md), "Writing to yolo itself"). What it does is decided by `composerAction` and `yoloAction` in `host/launcher/model.js`. It answers a question, adds to the running build, continues an open one, or queues or starts a new one. While a build runs, a chip switches between adding to it and queueing the next change.
- **Refresh.** The page asks for history and the queue every 5 seconds while a build is active or merging, and every 15 while something waits.

## The prompt

`composePrompt` puts together the request, the images, the build's id and branch, whether the agent may ask a question, and the build brief.

### The build brief

The brief is what every build is told. It has two parts, read by `host/brief.mjs`:

- **The core,** `docs/BUILD-BRIEF.md`, always from yolo's main checkout. It changes only through a merged build. A build does not start without it.
- **The owner's notes,** `~/.config/yolo/brief.md`, up to 4000 characters. They come after the core and cannot override it.

The notes are edited in the launcher's Settings on a paired phone, through `shell.saveBrief`. A browser can only show them. `base` in the PUT is the hash that was read, so a change made elsewhere is refused with 409 and not overwritten.

`brief` on the record is the hash of those two parts, before the apps repo's rewriting.

## The review step

After the agent finishes, a second run of the same agent and model reviews the work in a new session, before the tests. The code is `host/review.mjs` and `reviewBuild` in `host/build.mjs`.

- **Levels:** `low` is no review, and `medium`, the default, is a review. `high` is shown as coming soon and cannot be chosen.
- The setting is in the launcher's Settings, and one build can override it. A build keeps its level for follow-ups.
- The reviewer has the same fence as the builder. It reads the diff, checks it against a list (`reviewPrompt`), fixes what it finds and commits with `Review: ...`.
- What it reads from the build is treated as data. The design rules, the bridge docs and the brief come from main, not from the worktree the build could change. The request and the owner's notes are quoted at the end.

**Outcome.** `review` on the record has the `state` (`running`, `done`, `failed`, `skipped`), the reviewer's `commits` and a `note`.

- A review counts only when the reviewer exited cleanly, kept the builder's commits and left nothing uncommitted. Otherwise the worktree goes back to where the builder left it.
- A build that changes files agents read as instructions (`CLAUDE.md`, `AGENTS.md`, `.claude/`, `.codex/`, the brief) is not reviewed and is marked `failed` here.
- A failed review never merges on its own. The owner can still merge it.
- Leftover processes are killed before and after the review, so nothing changes the files during it or during the tests.

## The auto-merge setting

Off by default. When on, app builds the launcher started merge by themselves once they pass. It can be set for yolo as a whole and for each app (`host/automerge.mjs`). A settings file that cannot be read counts as off.

### What merges without a tap

All of these must hold, checked again after the rebase:

- auto-merge is on for every app the build changed;
- it changed only `apps/` and `changelog/`, and none of `TAP_ONLY`;
- it has no allows or asks, and its review did not fail;
- the host ran it. A session's build waits, until the owner continues, retries or rebases it from the launcher. From then on it counts as a host run.

A change to anything outside `apps/` and `changelog/` always waits. A held build says why in its note. Turning the setting on does not merge builds that are already waiting. A restore ignores the setting, since the owner tapped for it.

## App rules

### The app scan

`host/app-lint.mjs` reads each app's HTML, SVG, JS and CSS line by line for breaches of the "Secure apps" rules in the brief. `RULES` lists what it looks for. It covers everything the host serves, so not `test/` and `changelog/`.

- A line can be excused with `app-lint: allow <rule> <reason>`, except for the rules in `NO_ALLOW`.
- A file over 2 MB is reported as `not-scanned`; split it up. So is one that cannot be read.

### Allows and asks

Two things in an app build always need the owner's tap, and the launcher shows them:

- **Allows:** new lines that excuse themselves from the scan.
- **Asks:** bridges or hosts an app's manifest gains.

## The fence

The fence is the sandbox for the agents yolo runs. It is built for each run by `host/fence.mjs` from `deploy/agent-settings.json`. The aim is that a run can change its own worktree and nothing that runs later outside the sandbox, and cannot read the owner's files or secrets or reach the internet.

`host/fence.mjs` and `test/fence.test.mjs` have the full path lists. This section says what must stay true.

### What a run can write

- Its worktree and the repo's `.git`, minus the parts others trust: main and the remote refs, the index, config, hooks, the build records and logs, `attach/`, and other worktrees' data.
- Temporary folders. Claude's own, `/private/tmp/claude-<uid>`, is shared with the owner's other Claude sessions. That gap is not closed.
- Nothing in the other repo or in `~/.config/yolo`.

### What a run can read

All of the home folder is denied, and a short list is given back: the worktree and `.git`, git's config files, Node and npm, the agent's own install, and for an app build the parts of yolo in `YOLO_READS`. Secrets stay denied by name on top of that.

- A path that is, contains or sits inside a denied one is never given back.
- The list is worked out from the Mac as it is when the run starts. If a folder cannot be listed, the run stops.
- Claude's Read tool follows permission rules and not the sandbox, and there a deny always wins. So each other entry in the home folder gets a deny of its own.

### Network

Only this Mac (localhost). No websites.

### Claude

These settings hold the fence up. Do not remove one without a replacement.

- `failIfUnavailable` and `allowUnsandboxedCommands: false`: no sandbox, no run.
- `strictAllowlist`: without it the allowed hosts are only a prompt, and the run's permission mode says yes to every prompt.
- `blockWritesOutsideWorkingDirectories`: Edit and Write run outside the sandbox and need a rule of their own.
- `--setting-sources ''`: none of the owner's settings, hooks, plugins, skills or `CLAUDE.md` load, since one of those could loosen the sandbox. `ownerSettings` carries over the model, effort, sign-in and proxy. Commands the agent runs do not see the sign-in values.
- Auto memory is off. It is shared between worktrees and would let one build speak to the next.
- `--tools` keeps only the five in `CLAUDE_TOOLS`. Others reach the owner's Claude account.
- `CLAUDE_MIN`: an older CLI ignores settings it does not know, so a run on one is stopped.

### Codex

The same lists become a permissions profile on the command line (`codexFenceArgs`). The owner's Codex config, rules, plugins, apps, browser and web search are off, so a model set in `~/.codex/config.toml` does not apply.

Adding another agent means an entry in `host/agents.mjs` and a fence that has been tried against its real CLI.

### The npm cache

Each build has its own, in its worktree's git directory. The owner's `~/.npm` is out of reach, since a package changed there would later run outside the sandbox.

### This Mac's own rules

`~/.config/yolo/fence.json` can add `denyRead` and `denyWrite`, `deny` (rules for Claude's file tools, which do nothing for Codex), and `allowRead` for something the fence does not know, such as a toolchain. An `allowRead` that would open a denied path is ignored with a warning.

### Git calls by the host

A run can write inside `.git`, so the host does not trust what it finds there.

- Before a git call in a worktree it checks that the worktree's pointers are what git made, then passes the directories itself.
- Hooks, signing and replaced objects are off, and main is always `refs/heads/main` or a sha.
- Its own files under `.git` are opened without following links.
- `gitPath` asks `xcode-select`, never `xcrun`, whose cache is in a temp folder a run can write. It puts the real git ahead of Apple's slow `/usr/bin/git`. It is skipped on a Mac with only the Command Line Tools, where that breaks the Swift compiler.

## Builds from an interactive session

An agent session the owner opens in either repo is a build too. The repo's `CLAUDE.md` tells it how: enter a worktree, `start`, commit, `ready`. It then shows in the launcher with a Preview and waits for the tap.

- It does not get the fence above. Its sandbox is whatever the owner's own agent settings give it.
- It must not rebase or merge main in. The merge does that, and a sandboxed session can get stuck halfway.
- The host sends no notification for it.
- Rebase works for it without a recorded session: a new agent of the configured kind runs in the same worktree, inside the fence. Leave a session that is still open there alone until the run ends, since both would write the same files. The host cannot see an open session, only what it left in the worktree.
