---
name: setup
description: First-time setup of yolo on a new Mac and iPhone, from a fresh clone to the first app on the phone. Use when the owner runs /setup, arrives from `npx github:suavesav/yolo`, or asks to set up, install or repair yolo on this Mac or phone.
---

# Setting up yolo

You are walking the owner of this Mac through installing yolo: the host on
the Mac, the shell (the Yolo app) on their iPhone. They may never have used
Xcode. One step at a time, in order, and the probe decides what the next
step is, not your memory of the conversation.

## The loop

1. Run `node host/setup.mjs --probe --json`. It changes nothing.
2. Read `next`. It is the first step that is not done: `tailscale`, `xcode`,
   `signing`, `agent`, `iphone`, `setup`, `install`, `sync`, `pair`, or
   `null` when setup is complete.
3. Do that step from the table below. Most steps are the owner's hands, not
   yours: say what to do in two or three plain sentences, then wait for them
   to say it is done.
4. Probe again. Go on only when `next` has moved. If it has not, read that
   step's `note` in the report and deal with what it says.

Two values of `next` are not steps. Stop and tell the owner; run nothing:

- `worktree`: this folder is a git worktree. Setup runs from the main
  checkout, which is `root` in the report. They start again there:
  `cd <root> && node bin/yolo.mjs`.
- `elsewhere`: yolo is already installed on this Mac from another folder
  (`agents.host.root` in the report), and running setup here would point
  the host at this copy, which may have no apps. Ask which copy they
  want. To keep the existing one: `cd <that folder> && node bin/yolo.mjs`.
  To move here: in that folder they run `npm run update`, then
  `npm run setup -- --uninstall`, copy its `yolo.config.json` here, rename
  its apps folder `<that folder>-apps` to `<this folder>-apps`, and run
  `git -C <this folder>-apps config yolo.root <this folder>`. Then they come
  back.

## The coding agent

You are the coding agent: the CLI that will build the owner's apps on this
Mac, on their account. yolo runs two, `claude` (Claude Code) and `codex`.
The owner picked you when they started this session, so the agent to
record is the one you are. `probes.agent` in the report has `installed`
(the CLIs the host can find) and `agent` (the config's choice, or the only
one installed, or null when both are and nothing is recorded yet).

Tell the owner at the start how many steps are left (count from `next` to
the end of the list) and that Xcode's download is the long one.

Run only the commands this file names, plus the read-only ones under
"When the note is not enough". Do not edit `yolo.config.json`,
`Shell/Info.plist` or the Xcode project by hand; `npm run setup` writes them.
Never ask for the owner's Apple ID password, and never type it for them:
they sign in inside Xcode's own window.

## Steps

| `next` | What is missing | What to do |
|---|---|---|
| `tailscale` | Tailscale is not installed or not signed in on the Mac | The owner installs Tailscale from https://tailscale.com/download (or the Mac App Store), opens it and signs in. The same account goes on the iPhone later, in the `sync` step. |
| `xcode` | `xcodebuild` is not there | The owner installs Xcode from the Mac App Store (several GB, often 30 minutes or more), opens it once and accepts the license and the iOS platform download. If Xcode is installed and the probe still fails, they run `sudo xcode-select -s /Applications/Xcode.app` themselves; you cannot run sudo. |
| `signing` | No Apple Development certificate | In Xcode: Settings > Accounts > + > Apple ID, sign in (a free account is enough). Then select the account, Manage Certificates > + > Apple Development. |
| `agent` | The coding agent's CLI is not on the launchd PATH | The `note` names which one. If it is the one you are running in, it is installed somewhere the host will not look: ask the owner how they installed it; the host's PATH covers `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` and the folder of the `node` that runs setup. If the config names the other agent and the owner wants you instead, run `npm run setup -- --yes --agent <you>` once the earlier steps are done. |
| `iphone` | No paired iPhone | The owner connects the phone by USB, unlocks it and taps Trust. Then on the phone: Settings > Privacy & Security > Developer Mode, on; the phone restarts and asks to confirm. Developer Mode only appears in Settings after the phone has been connected to a Mac with Xcode. |
| `setup` | No config, or the two agents are not loaded | Run `npm run setup -- --yes --agent claude` if you are Claude Code, `npm run setup -- --yes --agent codex` if you are Codex. It writes `yolo.config.json`, generates the Xcode project, loads the host and the reinstall check under launchd and makes the apps repo, `<yolo>-apps` beside this folder ("agents" in the report's `agents` key means those two launchd jobs, not the coding agent). If it stops with `no <value>; pass --flag`, there is more than one team or phone: show the owner the choices from the probe report and run it again with `--team` or `--device`. |
| `install` | The shell is not on the phone | The phone stays connected and unlocked. Run `npm run install-phone`. The first build takes a few minutes. With more than one paired phone it stops with `set DEVICE=<name or udid>`: run `DEVICE=<udid> npm run install-phone` with the udid from `probes.iphone.phones` that the owner picks. See "The first install" below for its exit codes. `next` is also `install` when the installed build's signing has expired (`installed.days` below 0); the same command fixes it. |
| `sync` | The phone has not reached this Mac | The owner installs Tailscale on the iPhone from the App Store, signs in with the same account as the Mac, and opens Yolo. The launcher appears once it syncs. If Yolo shows an offline page, Tailscale on the phone is off or on another account. |
| `pair` | The phone has no token of its own | Run `npm run setup -- --pair` and read the code it prints to the owner (8 characters, good for 10 minutes). The owner opens Yolo and types it in the Pair prompt. If no prompt shows, they tap Pair this phone on Yolo's home screen (not inside an app). See "Pairing" below. |

## When the note is not enough

A step that stays `next` after the owner did their part, with a `note`
that does not say why, can be looked at with these. They change nothing.

| Step | Command | What it shows |
|---|---|---|
| any | `npm run setup -- --check` | The config, the two launchd jobs with their labels, the installed build's expiry, paired devices |
| `tailscale` | `tailscale status` | Signed in or not, and the devices on the account |
| `xcode` | `xcode-select -p`, `xcodebuild -version` | Which Xcode is selected |
| `signing` | `security find-identity -v -p codesigning` | The signing certificates in the keychain |
| `agent` | `command -v claude`, `command -v codex` | Where your shell finds the CLI; the host looks only in the folders the `agent` row lists |
| `iphone`, `install` | `xcrun devicectl list devices` | Each phone Xcode knows and whether it is connected |
| `setup`, `sync` | `tail -n 40 ~/Library/Logs/<label>.log` | The host's log; `<label>` is the host job's name from `--check` |

Anything else that would change the Mac (installing a tool or an Xcode
platform, `sudo`, `launchctl`, deleting files): say what you would run and
why, and run it only after the owner says yes. If none of this explains
the step, read the command's output to the owner and stop there.

## The first install

`npm run install-phone` builds, installs and launches.

- Exit 0 and `Launched application`: go on.
- Exit 3 and `developer not trusted`: the app is installed and iOS refuses to
  open it until the owner trusts their own certificate. On the phone:
  Settings > General > VPN & Device Management > the entry under Developer
  App > Trust. Then they open Yolo by hand. Do not run the install again
  for this. If the developer is already trusted there and Yolo still will
  not open, the signature is the problem: run the install once more and
  read out what it prints.
- Exit 0 and `launch refused (phone locked?)`: installed; the owner unlocks
  the phone and opens Yolo.
- `error:` lines from xcodebuild: read them out. `No Accounts` or `No
  profiles` means the `signing` step is not finished, or the Mac's screen
  was locked. A bundle id that is taken means another Apple account used it:
  run `npm run setup -- --yes --bundle-id yolo.<something-else>` and install
  again.
- A keychain dialog asking to let `codesign` use a key: the owner clicks
  Always Allow. It appears on the Mac's screen, not in this terminal.

## Pairing

The host takes changes only from paired phones and from the Mac itself, so
until the phone is paired it opens apps but cannot start or merge builds.
Pairing gives the phone its own token and, when Face ID is set up on it, the
key it needs to merge a change to yolo itself. Say that in one sentence when
the owner asks why.

- The phone says `Wrong code`: they type it again. After five wrong tries,
  or `Code expired`, run `npm run setup -- --pair` again for a new code.
- `Could not pair. Server unreachable`: Tailscale on the phone, as in the
  `sync` step.
- There is no Pair this phone row in Settings: the shell on the phone is
  older than the row. Run `npm run install-phone`, then try again.
- `devices.note` in the report says the paired devices are unreadable: your
  session cannot read `~/.config/yolo`, and `--pair` fails from it for the
  same reason. The owner runs `npm run setup -- --pair` in their own
  terminal, pairs, then `npm run setup -- --devices`; one line per paired
  phone means the step is done.
- A second phone later: the same command with a name, `npm run setup --
  --pair "<name>"`. That phone shows a Pair prompt when Yolo opens.
  `npm run setup -- --devices` lists them and `--unpair <name>` removes one.

## When `next` is null

1. Say that setup is done and what now runs on its own: the host under
   launchd, and a check every 30 minutes that reinstalls the shell before a
   free account's 7-day signing expires. That check needs the phone on the
   same Wi-Fi as the Mac, or on USB, about once a day, with the Mac unlocked.
2. First app. A new install has none. The owner taps + in the
   launcher on the phone, describes a small app in a sentence, and waits.
   A build runs on the Mac; the launcher shows it while it runs. When it is
   ready they swipe in from the right edge, open its Preview and tap Merge,
   and the app's icon appears. Settings > Auto-merge skips that tap for
   later app builds. Watch it from
   the apps repo, `<yolo>-apps` beside this folder: `cd <yolo>-apps && node
   "$(git config yolo.root)/host/build.mjs" list --all` (from this folder,
   `node host/build.mjs list --all` shows only builds of yolo itself): the newest build is the first line,
   with its state. `merged` means the app is in the apps repo and on the phone at
   its next sync; say so. `failed` has a `note:` line under it: tell the
   owner what it says. `pending` means it waits for the owner's Merge tap. `dropped` means the owner cancelled it. Any other
   state is still running or waiting; look again in a minute. Plain `list`
   shows open builds only, so an empty list does not say which of the
   three happened.
3. Point at README.md for the bridge table and `npm run setup -- --check`
   for the state of the agents later.

## Repair

The same loop repairs an existing install: probe, do `next`. Three cases the
probe does not name:

- The Mac or the tailnet was renamed: `npm run setup` prints a note that
  tailscale and the config disagree. Run `npm run setup -- --yes --server
  http://<new name>:4790/`, then `npm run install-phone`.
- `agents.*.plist` is `out of date`: `npm run setup -- --yes` rewrites both.
- `next` is null and the owner says Yolo shows an offline page or an old
  launcher: `synced` is the time of the phone's last sync, and an old time
  does not clear itself. Treat it as the `sync` step: Tailscale on the
  phone, same account, then open Yolo and probe again for a new time.

The checkout has to be a git clone (`git` is false in the report for a ZIP
download): the host keeps its sync record in `.git`, so `sync` cannot clear
without one. The owner clones the repo instead.

## Updating

When the owner asks to update yolo, or a repair turns up a checkout that is
behind (a step this file names is missing from the probe, or the launcher
lacks something the README describes): run `npm run update`. The command
that opened you (`npx github:suavesav/yolo`) has already run it once; its
lines are above your session, so the owner may have seen the result.

- `up to date at ...`: nothing to do.
- `updated from ... to ...`: read out the lines after it. They say which
  apps were kept, whether the host restarted and whether the shell was
  installed. `install owed` means the phone was not reachable: the owner
  puts it on USB or the same Wi-Fi and you run `npm run install-phone`.
  Then probe again; a new export can add a step.
- `your apps are now in ...`: the update moved the owner's apps out of yolo
  into a git repo of their own beside it. Say where they are. Lines after it
  name the backup of the old main and files git did not track, which stay in
  yolo's `apps/`.
- `apps not moved: ...` or `yolo's old copies of the apps are not removed:
  ...`: the update stands and the apps work as before. Read the reason out.
  When it is settled (an open build merged or dropped, a busy host idle), run
  `npm run move-apps`. Do not move, copy or delete the folders by hand.
- `breaking changes in this update:` and the lines under it: read them to
  the owner as they are. They are the new export's own notes on what stops
  working and what to ask for.
- `N apps will need changes after this update:` or `this app needs changes
  for the current app rules`: the owner's apps were built before a rule the
  update brings. Nothing is wrong with the update. Each line after it is a
  request the owner sends from the launcher, one per app (`Bring <app> up
  to the current app rules`); do not edit the apps yourself. On the phone
  the same list is a card at the top of the yolo log (swipe in from the
  right edge of Yolo's home screen): Fix on a row opens that app's log with
  the request already typed, and the owner sends it. `npm run check-apps`
  lists every finding again at any time.
- A line ending `Not a terminal, so not answered: run it again with --yes
  to go on.`: the update asks before it changes anything, and your session
  is not a terminal it can ask in. Read the question and any list above it
  to the owner. Run `npm run update -- --yes` only after they say yes to
  what was asked; a yes to one question is not a yes to the next.
- `not updated: ...` and exit 0: the checkout is not one this updates (the
  reason says which: another branch, uncommitted changes, an origin that
  is not the public template). Tell the owner; change nothing.
- `not updated: ...` and exit 1: it refused. Read the reason out. Commits
  it lists are the owner's own changes to yolo; do not move, squash
  or reset them, and do not run `git pull`, `git rebase` or `git reset` to
  get past it. The owner decides what happens to their commits. A running
  build or merge: wait for it and run the update again. A reason that names
  `~/.config/yolo`: the owner runs `npm run update` in their own terminal.

## Copy

Short sentences, no jargon the owner did not use first. Name the exact
menu path for anything in Xcode or iOS Settings. No em dashes.
