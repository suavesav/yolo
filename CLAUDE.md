# yolo

One iOS shell app, apps served from the Mac, native APIs as Swift bridges.

## Docs

README.md is for people: what yolo is and how to set it up. Everything an
agent needs beyond this file is in `docs/`. Keep it that way: no reference
material in README.md, no docs at the top level or beside the code.

| Doc | Read it before |
|---|---|
| `docs/BRIDGES.md` | calling or changing a native method |
| `docs/DESIGN.md` | any UI work on an app |
| `docs/HOST.md` | changing the server, auth, pairing, the launcher or sync |
| `docs/BUILDER.md` | changing `host/build.mjs`, the queue, review, the fence or merges |
| `docs/SETUP.md` | changing setup, install or update |
| `docs/BUILD-BRIEF.md` | changing what every build is told |
| `changelog/README.md` | writing a changelog entry |

## Hard rules

- **Zero dependencies.** `package.json` has no dependency fields. Node built-ins
  and vanilla browser JS on the host and app side; Swift with system frameworks
  in the shell. No CocoaPods, no SwiftPM packages.
- **No comments in code**, in any language. Names and structure say what the
  code does; a reason a later change could break goes in the matching doc or a
  test. `test/comments.test.mjs` fails on one, and
  `node host/comments.mjs --fix` removes them. The exceptions are the `#!`
  line and the `app-lint: allow <rule> <reason>` marker, which the app scan
  reads.
- **No build step for apps.** `apps/<name>/index.html` loads as served.
- **`Shell/Shell.xcodeproj` and `Shell/Info.plist` are generated** by
  `scripts/gen-xcodeproj.mjs` from `yolo.config.json` (server, team, bundle
  id; gitignored, `npm run setup` writes it) and are not in git. Edit the
  script or the config and run `npm run xcodeproj`; `host/install.sh` runs it
  before every build. Never edit the pbxproj or the plist. The plist's
  `YoloServer` key is `Settings.defaultServer`; its ATS exception is that
  server's host. Files under `Shell/Shell/` join the target automatically
  (synchronized group), so adding a Swift file needs no project change.
- **Test-only shell code compiles under `YOLO_UITEST`, never `DEBUG`.** The
  phone's install is a Debug build; only a project generated with
  `uiTest` sets `YOLO_UITEST` (`test/shell-uitest-gate.test.mjs`).
- **A bridge is one file** under `Shell/Shell/bridges/` plus one entry in
  `BridgeDispatcher.bridges`. Method names are `<area>.<verb>`. Document new
  methods in the table in `docs/BRIDGES.md` in the same change.
- **`native.js` is injected by the shell.** Apps never ship their own; a page
  that must also run in a desktop browser stubs `window.native` behind
  `if (!window.native)`.
- **Replies stay small.** Lists return ids; a second call fetches details.
  Reply bodies are plist-serialized across the bridge.
- **Scheme handler tasks answer once.** `PhotoSchemeHandler` never uses
  `.opportunistic` (it calls back twice): `w <= 300` is `.fastFormat` with no
  network, larger is `.highQualityFormat`. Never call `didReceive` after `stop`.
- **Secure context.** Plain http on the LAN is not one. The phone loads over
  the tailnet; the simulator uses `http://localhost:4790`.

## Two repos

This file is in two repos. The author's private repo is the source;
`github.com/suavesav/yolo` is the public template, made from it by
`node scripts/export.mjs <clone>`, which copies the tracked tree into a
clone of the public repo minus `apps/`, each app's tests, `changelog/` (its
README stays), the shell's simulator UI tests (present in the private repo
only: the author's own check before a release, run by hand, never by
`npm test` or a build) and everything under `private/` (the author's own
tools; no file that goes public names what is in it). The commit made there
is the public history, which shares nothing with the private history. A
stranger clones the public repo, runs `npm run setup` and has the launcher
with no apps.

The apps are in a repo of their own beside this one, `<yolo>-apps`, on every
install, the author's included. It has its own main, builds and worktrees, and
no remote. `apps/` here stays empty so that an update of yolo never meets an
app: a build here that changes `apps/<name>/` is refused, and so is a build
there that changes anything else. Work that needs both is two builds, yolo's
first. `docs/SETUP.md` has the apps repo and the move into it.

Everything else ships verbatim, so no value of one Mac or one person goes
into a tracked file: no tailnet host, team id, bundle id, solo url, launchd
label, home path or name. Those live in `yolo.config.json` (gitignored) and
`~/.config/yolo/fence.json` (one Mac's extra deny rules). Test fixtures use
placeholders (`tail1234`, `ABCDE12345`, `alice`). `test/fence.test.mjs`
checks the fence template for this Mac's names, in the private repo only;
nothing checks the rest, so this paragraph is the rule. Exceptions: LICENSE, and the old
`com.savinay.*` labels that setup replaces (`host/deploy.mjs`, its test).

## Builds

`host/build.mjs` is the one way work enters and leaves the repo;
`docs/BUILDER.md` is its spec. The same builder serves the apps repo, whose own
`CLAUDE.md` tells a session there how to start. A session opened in this repo
is a build. Enter a git worktree first (a fenced session can write its own worktree and
the repo's `.git`, nothing else under the main checkout), then from inside
it run `node host/build.mjs start --by solo --request "<the task>"`. That
adopts the worktree, renames its branch to `build/<slug>` and prints the
build id. Commit as you go. Never rebase the branch or merge main into it:
merge brings main in on the host, and `ready` refuses a worktree with a
stopped rebase or merge or unmerged files. Finish with
`node host/build.mjs ready <id>`: it runs the tests, records the touched
paths and puts the build in the launcher's log with a Preview.

Never merge into `main` from a session. A session's build waits for
the owner's Merge tap in the launcher; the host then installs the shell on
the phone when `Shell/` changed and restarts itself when `host/` changed, so
a session does not run `install-phone` either.

## Copy

The owner is the only user of their install. No em dashes in any UI text.
Brief labels, no explanatory hint text, errors say what happened.

## App design

`docs/DESIGN.md` is the rule for how an app looks and behaves. The build
prompt names it, so it reaches either agent. Its token block repeats the
launcher's palette (`host/launcher/launcher.css`) and the accent pairs in
`host/launcher/model.js`; `test/design-tokens.test.mjs` fails when they
differ, or when the build prompt's color list does, so a palette change
edits all four. There is no shared stylesheet: each app copies the block, and
`test/app-style.test.mjs` holds an app that has it to it (both themes, no
color outside the two blocks, a landscape layout, reduced motion).
The file is the default, not a limit: an app may decorate, may use its own
accent, and keeps any look the owner asked for, which `look` in its
`manifest.json` records. Every app works in portrait and in landscape. The
wording of DESIGN.md was picked by building the same apps under several
versions and grading the results; a change to it is tested the same way
before it goes in.

## Apps stand alone

An app is its folder in the apps repo: code, tests in
`apps/<name>/test/*.test.mjs`, changelog entries in
`apps/<name>/changelog/`. Nothing under `apps/<name>/` imports or reads from
outside it, test helpers included (an app that needs the fake DOM keeps its
own `test/fake-dom.mjs`); `test/app-worlds.test.mjs` fails on a relative path
that leaves the folder. `test/` here is the platform's tests. The host leaves
an app's `test/` and `changelog/` out of what the phone syncs and serves.

A build that changed only `apps/<name>/` runs that app's tests and the
platform tests that read app folders, taken from this repo's main, not the
suite; a build here runs `npm run test:platform`. So a change to those tests,
`host/`, `scripts/` or `docs/` can fail an app that was passing, and app builds
waiting to merge are tested again after it. `docs/BUILDER.md` has the table.

## Changelog

One file per session: `YYYY-MM-DD-<slug>.md`, first line
`# YYYY-MM-DD — <title>`. A session here writes it under `changelog/`; one in
the apps repo writes it under `apps/<name>/changelog/`. Decisions
and pitfalls, not the diff. Never append to another session's file.

## Done means reviewed

Tests passing, simulator or phone checked, changelog written, committed, then
a fresh agent reviews the diff before `ready`.
