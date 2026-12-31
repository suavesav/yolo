# Setup and updating

How yolo gets onto a Mac and a phone, where your apps are kept, and how updates work. What is being installed is described in [HOST.md](HOST.md).

## Requirements

- A Mac with Node 22 or newer
- Xcode, signed in to an Apple ID (Settings > Accounts; a free one is enough)
- Tailscale on the Mac and the phone
- Claude Code or Codex, signed in
- An iPhone on iOS 17 or newer, connected by USB once: unlock it, tap Trust, turn on Developer Mode

## The first-run command

```sh
npx github:suavesav/yolo   # clones to ~/yolo, or the folder you name
```

It clones yolo and opens your coding agent, which walks you through the rest. In an install that is already there, it updates yolo first and then opens the agent, which can also repair it. It finds the checkout this Mac's host runs from, unless you name a folder.

- `--agent claude|codex` picks the agent. Otherwise it is the one in the config, then the only one installed, and it asks if both or neither are. It offers to install a missing one.
- `--yes` answers its questions.

### A Mac without Node

```sh
curl -fsSL https://raw.githubusercontent.com/suavesav/yolo/main/install.sh | bash
curl -fsSL https://raw.githubusercontent.com/suavesav/yolo/main/install.sh | bash -s -- ~/code/yolo --agent codex   # with arguments
```

`install.sh` uses only what comes with macOS. It opens Apple's installer if git is missing, installs Node from nodejs.org after asking and checking its signature, and then runs the command above.

- An older Node from Homebrew, nvm or the like is left alone. The script names it and stops.
- Keep the braces around `main` on its last line. They make a download that was cut short do nothing.
- It gets the terminal from stdout. Do not change that to `/dev/tty`: the agent it opens cannot read keys from there on macOS.

### The setup skill

The agent follows `.claude/skills/setup/SKILL.md`. It runs `node host/setup.mjs --probe --json`, does the step named in `next`, and repeats. The steps, in order:

1. `tailscale`
2. `xcode`
3. `signing`: an Apple ID in Xcode
4. `agent`: the coding agent, where the host can find it
5. `iphone`: the phone connected, with Developer Mode on
6. `setup`: the config, the launchd jobs and the apps repo
7. `install`: Yolo on the phone, and trusting the developer there
8. `sync`: Yolo opened once and the risks accepted
9. `pair`: the phone paired with the Mac

Then you build your first app.

`next` is `worktree` or `elsewhere` when run from the wrong copy of yolo, and `null` when all is done. `install` comes up again when the installed app has expired or does not match the Mac's key.

## Manual setup

```sh
git clone https://github.com/suavesav/yolo.git && cd yolo
npm run setup            # asks you to accept the risks, then for each value, then starts the host
npm run install-phone    # builds Yolo and installs it on the connected phone
npm run setup -- --pair  # after opening Yolo once: prints a code to type on the phone
```

The risks are the ones the app shows when it is first opened ([HOST.md](HOST.md), "The consent screen"). Type `yes` or `no`; `no` sets nothing up. Accepting in one place is enough for builds to start, but the app always asks once itself.

On a free account the first install ends with `developer not trusted` (exit 3). Trust it on the phone under Settings > General > VPN & Device Management.

With more than one iPhone paired to the Mac, pick one: `DEVICE=<name or udid> npm run install-phone`.

## Setup flags

`npm run setup -- <flags>`. `--help` lists them.

| Flag | Does |
|---|---|
| none | Sets up or repairs the install. It restarts the host, even a busy one. |
| `--yes` | Takes the defaults without asking. Stops if a value has none, such as when there are several teams or phones. It does not accept the risks: the phone asks, and builds wait until then. |
| `--server`, `--team`, `--bundle-id`, `--device`, `--agent` | Set one value |
| `--solo`, `--notify` | Set those two urls; `''` clears them ([HOST.md](HOST.md), "Notifications") |
| `--check` | Shows the state of the install, and whether the risks are accepted |
| `--probe [--json]` | Lists the setup steps and the next one. Changes nothing. |
| `--pair [name]`, `--devices`, `--unpair <name\|id>` | Phones ([HOST.md](HOST.md), "Pairing") |
| `--refresh` | Updates the reinstall job if its launchd file is out of date. With `--host` the host's too, when it is idle. |
| `--uninstall` | Removes the launchd jobs. Your apps, the config, `~/.config/yolo` and the app on the phone stay. |

An unknown flag changes nothing.

### Exit codes

| Command | 0 | 1 | 2 |
|---|---|---|---|
| `npm run setup` | done | an error, a value that is not valid, or you did not accept the risks | an unknown flag, or one without its value |
| `npm run update` | updated, nothing to do, skipped, or you said no | refused, or the restart or install failed | wrong usage |
| `npm run move-apps` | done | refused, or old copies remain | wrong usage |

Setup exits 130 when stopped at a question, with nothing set up. `npx github:suavesav/yolo` ends with the agent's own code, or 1 if it stopped before opening it.

### When to run setup again

After renaming the Mac or the tailnet: `npm run setup -- --server <the new url>`, then `npm run install-phone`, then pair again. The app only connects to the address it was built for.

### Where values live

- `yolo.config.json`: the server, Apple team, bundle id, agent, and the `solo` and `notify` urls. Not in git.
- `~/.config/yolo/`: the host token, the Mac's key, paired phones, settings, the queue. Back up `mac-key.pem`: with it, a new Mac under the same name works with the app already on the phone.

## The apps repo

Your apps are in their own git repo beside yolo, always named `<yolo>-apps`. That is what lets yolo update without touching them. Nothing backs it up, so copy it or add a remote yourself.

Its git config `yolo.root` names the yolo it belongs to. Without that it is not used. To move an install, move both folders, keep the names matching and run setup.

Setup, the first-run command, updates and `npm run move-apps` all check it (`settleApps` in `host/move-apps.mjs`):

| Found | What happens |
|---|---|
| Nothing | It is made |
| Nothing, and yolo has apps now or in its history | The apps are moved out of yolo |
| An apps repo whose yolo is gone | It is connected to this one |
| One that belongs to another yolo, or some other folder | Refused |

### The move

`npm run move-apps` moves the apps of an install from before there were two repos. It can be run again and picks up where it stopped.

1. It copies the apps, their history and their build records into `<yolo>-apps.moving`, checks the copy, and renames it into place.
2. It takes the apps out of yolo's main. The old main is kept as `refs/yolo/backup/<time>`.

It is refused, with nothing changed, while a build is open or the host is busy, was not restarted or does not answer; when main is dirty, not checked out or was moved by hand; from a worktree; or when one of the two folders is something it does not know. Files git does not track stay where they are. If only the second step is refused, the apps have already moved and the old copies stay in yolo until you run it again.

To see an app as it was: `git show refs/yolo/backup/<time>:apps/<name>/index.html`.

## Updating

```sh
npm run update             # in the checkout
npx github:suavesav/yolo   # from anywhere; then opens the agent
```

### What it does

1. Fetches the public repo. If there is something new, prints the release notes and any breaking changes, and asks.
2. Checks your apps against the new rules. If one would fail, it lists them and asks again.
3. Brings yolo up to date. A yolo you have not changed is simply moved forward. If you have changed it, the two are merged and tested in a separate copy first, and your main moves only if the tests pass.
4. Restarts the host if `host/` changed, and installs Yolo on the phone if `Shell/` changed. If the phone is not reachable it prints `install owed`; run `npm run install-phone` when it is. A checkout the host does not run from is updated without either.
5. Moves apps that are still inside yolo to the apps repo. This has to come after the restart, since an older host would show no apps. If the host is busy or a build is open it is skipped; run `npm run move-apps` later.
6. Lists what to ask for in the launcher for each app that needs work, such as `Bring <app> up to the current app rules`.

`--yes` answers the questions. With no terminal and no `--yes`, nothing changes and it exits 0.

### Refusals

It stops with nothing changed, and says why, when:

- the release and your own changes to yolo touch the same lines (it lists the files and your commits);
- yolo's tests fail on the two together;
- the release adds a file where you have one git does not track;
- a build, merge or install is under way in either repo;
- main was moved by something other than a merge or an update;
- it cannot fetch, the public history was rewritten, or it may not write to `~/.config/yolo`.

It skips a checkout that is on another branch, has uncommitted changes, is a worktree, or whose `origin` is not the public repo. To update a fork from itself, set `git config yolo.template <its url>`.

### When main moved

If it says `main moved outside a merge`, look at `git log`. If you made that change and want to keep it, run `node host/build.mjs trust-main`. If an update was interrupted, the message says what to run.

### Versions

Each public commit is a release. The number is `version` in `package.json`: `0.8.0` is shown as `v0.8`, `0.8.1` as `v0.8.1`. Settings and `--check` show it, and it is the iPhone app's version too.

- [RELEASES.md](RELEASES.md) has the notes, newest first. Its first section must match `package.json`; a test checks.
- The iPhone app is only reinstalled when `Shell/` changed, so its number can be lower than the Mac's and still be current.
- `scripts/export.mjs` makes a release. It refuses uncommitted changes, private values, a version that is not newer, and missing notes.
- Do not change the commit subject `Export from yolo at <sha>`. Installed copies find releases by it.
- A changelog entry with a "Breaking" section is added to `UPDATING.md` in the public repo, which the update shows before it asks.
