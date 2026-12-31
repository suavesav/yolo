# Host, launcher and shell

How the three running parts work together: the **host** (a server on the Mac), the **launcher** (the home screen page it serves) and the **shell** (the iPhone app). Read it before changing the server, sign-in, pairing, sync or the launcher.

Building and merging are in [BUILDER.md](BUILDER.md), native methods in [BRIDGES.md](BRIDGES.md), installing and updating in [SETUP.md](SETUP.md).

## Commands

```sh
npm run serve            # the host on http://127.0.0.1:4790, launcher at /
npm test                 # yolo's own tests; an app's tests run in the apps repo
npm run xcodeproj        # write the Xcode project and Info.plist from yolo.config.json
npm run install-phone    # build the shell, install it on the phone, open it
npm run setup -- --check # the state of this install
```

## Layout

```
host/
  serve.mjs              the server and its routes
  identity.mjs           who a caller is, and whether it may change things
  devices.mjs            paired phones and pairing codes
  approvals.mjs          the texts a phone signs to merge a change to yolo
  unlocks.mjs            the texts a phone signs to write to yolo itself
  consent.mjs            the owner's yes to the risks ("The consent screen")
  mac-key.mjs            the Mac's own key ("The Mac check")
  tailnet-listener.mjs   TLS on the tailnet port, and plain http while an old app needs it
  sync-limits.mjs        the most a sync may bring; SyncLimits.swift has the same numbers
  repos.mjs              which repo is yolo's and which holds the apps
  version.mjs            the release number and notes
  launcher/              the launcher: index.html, launcher.css, launcher.js, model.js (logic, no page access)
  build.mjs runner.mjs review.mjs brief.mjs queue.mjs automerge.mjs fence.mjs agents.mjs buildlog.mjs
                         builds (BUILDER.md)
  app-check.mjs app-lint.mjs comments.mjs
                         what an app has to pass
  setup.mjs update.mjs move-apps.mjs deploy.mjs origin.mjs install.sh reinstall.sh profile-days.sh
                         installing and updating (SETUP.md)
  setting.mjs nofollow.mjs gitpath.mjs
                         small helpers: a settings file, safe file opening, a fast git
bin/yolo.mjs             npx github:suavesav/yolo
install.sh               the same for a Mac without Node
Shell/Shell/             the iPhone app; every file here is in the target
  ConsentViewController.swift, Consent.swift, consent.json  the consent screen, and its words
  ShellViewController.swift  the main screen: loads pages, syncs, gestures
  LocalApps.swift        the phone's copy of the launcher and apps
  PreviewData.swift      the copy of an app's saved data that a preview works on
  YoloSchemeHandler.swift  serves that copy to web views
  AppOrigin.swift        the address of each page, and the move of old browser data
  Grants.swift           what each page may call and load
  AppPermissions.swift, PermissionGate.swift  each app's answers for Photos, the microphone and speech
  AskViewController.swift, PermissionListViewController.swift  the question, and the list in Settings
  RefusalStrip.swift     the strip over an app that was refused, with Allow and reload
  ShellView.swift        the view behind it all; it notes a touch on the page
  BridgeDispatcher.swift, bridges/  native methods, one file per area
  FileItem.swift         a file as the share sheet shows it
  native.js              added to every page
  HostSession.swift      every native request to the Mac goes through here
  HostAPI.swift          native calls to the build routes, with the phone's token
  MacKey.swift           checks that the certificate shown is the Mac's
  SyncLimits.swift       the most a sync may bring
  Settings.swift         the server address and other stored settings
  DeviceToken.swift, MergeKey.swift, KeychainSlot.swift  the phone's token and signing key
  PairViewController.swift, PairCode.swift  the pairing sheet
  MergeApproval.swift, ApproveViewController.swift  the Face ID sheet for merging yolo
  EditUnlock.swift       the Face ID sheet for writing to yolo itself
  SignSheet.swift        what those two sheets share
  LogViewController.swift  an app's log, opened over the app
  PreviewPill.swift      Change and Merge over a preview
  PreviewNote.swift      the message that a preview works on a copy
  ErrorPage.swift, firstrun.html  the opening animation and error screens
scripts/                 the Xcode project, the config, the export, the changelog
test/                    yolo's tests
yolo.config.json         this Mac's values, not in git (yolo.config.example.json shows the shape)
```

`Shell/Shell.xcodeproj` and `Shell/Info.plist` are generated and not in git.

An app is a folder in the apps repo: `index.html`, `manifest.json`, its icon and whatever else it needs. Its `test/` and `changelog/` never reach the phone. The manifest has `name`, `icon`, `color` and `description`, and may have `bridges` and `hosts` (what it may use), and `look` (where the owner asked for something other than [DESIGN.md](DESIGN.md)).

## Two repos

Apps live in `<yolo>-apps`, a git repo beside yolo ([SETUP.md](SETUP.md), "The apps repo"). The host looks for it on every request. Until an older install has moved its apps there, the host serves yolo's own `apps/`.

- Lists of builds hold both repos' builds. If both have a record of the same id, the apps repo's counts.
- A route with a build id acts in the repo that has the build. A new app, or a queue item with an `app`, goes to the apps repo. The rest goes to yolo.
- Images are uploaded to yolo's repo and copied to the apps repo when a run there needs them.

## Network

- The host listens on `127.0.0.1:4790` and on this Mac's tailnet addresses, same port. `PORT` changes both, `YOLO_TAILNET_PORT` the tailnet one. It keeps trying the tailnet every 15 seconds, so Tailscale may start later.
- On the tailnet it is `https://<mac>.<tailnet>.ts.net:4790/`, with the Mac's own certificate. A browser on another machine warns about it. On the Mac itself, `127.0.0.1` is plain http.
- Do not put `tailscale serve` or funnel in front of it. Its callers would look like the Mac itself. Setup removes the rule an older version made and warns about others.

## The Mac check

The iPhone app talks only to the Mac it was installed from. Without this, someone running the Wi-Fi could answer to the Mac's name while Tailscale is off, serve their own launcher and collect the phone's token.

- **The key** is `~/.config/yolo/mac-key.pem`. Setup, the host or the install makes it once. A damaged file is an error and is never replaced, because a new key locks out the installed app. Put a backup back, or delete it and run `npm run install-phone`.
- **The app** carries the public half (`YoloKey` in `Info.plist`). An app without one connects to nothing. `build/installed-key` records what was last installed.
- **The connection.** The host makes a certificate from the key at each start. The app compares only the key, so dates, names and restarts do not matter. A wrong key ends the connection before anything is sent, and the app shows "This is not your Mac".

When changing the Swift side:

- Refuse with `.cancelAuthenticationChallenge`. The other ways let iOS decide, and it accepts any public certificate for the name.
- Every native request goes through `HostSession`, and web views ask `MacKey`.
- A page's `fetch` never ends when its connection is refused this way. The shell sends the launcher `yolo:refused`, and the launcher ends its requests itself.
- The app never uses plain http. Only the simulator does, to localhost.

**Older apps.** An app from before this check only speaks plain http. The host answers it on the same port while no phone is paired and until every paired phone has synced over TLS, then refuses with 426. A phone that is gone keeps plain http on until it is removed; `--devices` names it.

**When key and app do not match,** `--probe` answers `install`, `--check` says so, and the reinstall job installs again.

- After a lost key or a new Mac, run `npm run install-phone` for each phone.
- After renaming the Mac or tailnet, run setup with the new server, install, and pair again.

A merge that changes both sides installs the app first and restarts the host after, so for a short time the new app talks to the old host. A host from before this check has no TLS, so the app cannot reach it until the restart.

## Request checks

Two checks come before any route.

- **The address asked for.** The `Host` header must be localhost, one of this Mac's tailnet addresses, or the `server` in the config. Else 421. This stops a website whose name points at this Mac.
- **The caller.** From the tailnet, only the Mac owner's own Tailscale login, for reading too. Else 403. A tagged Mac has no owner, so it refuses everyone.

`GET /api/identity` shows how the host sees the caller.

### Symlinks

App files are never served through a symlink, and must really be inside the app's folder. An app's `test/`, `changelog/` and dot files answer 404.

### The launcher's headers

The launcher's policy allows scripts only from its own files, and no framing. It is written twice, `launcherPolicy` in `model.js` and `Grants.launcherPolicy`, and `test/policy.test.mjs` keeps them equal. Its data arrives as a JSON block, never as script. Apps and previews have a policy of their own ([BRIDGES.md](BRIDGES.md)).

## Routes

| Route | Who |
|---|---|
| Pages and app files, previews, and every other `GET` but `/api/brief` | The checks above |
| Everything that changes builds, the queue, images or settings, and `/api/brief` | "Mutating routes" |
| `PUT /api/brief`, `POST /api/build/<id>/approval`, `POST /api/unlock` | That, and only from the shell itself ("The native lock") |
| `POST /api/host-token`, `/api/pair`, `/api/device` | The shell itself, from the owner's tailnet |
| `POST /api/consent` | The shell itself, with the token of a paired phone ("The consent screen") |

The build routes are listed in [BUILDER.md](BUILDER.md), "Host routes".

- `GET /api/manifest` lists every file the phone should have, with a sha256. `apps` gives each app a mark that changes each time a commit on main removes that folder's page, empty when none did. It is left out when git cannot say.
- `GET /api/app-checks` lists apps that fail the current rules, without any of their code.
- An error that no route expects answers 500 "Something went wrong on your Mac", or closes the connection when the answer has begun. The host logs one line with the method, the path and the place in the code, not the error's own words, since those can hold what was sent. A request that breaks off in its body gets the same line, ending in `broke off`. An `async` listener outside `route()` in `serve.mjs` has no such catch, and an error there ends the host.

## Mutating routes

A request that changes something needs all of:

1. **The header `X-Yolo-Build: 1`.**
2. **An allowed origin:** the launcher on the phone (`yolo://local`), the host's own, or none. Apps on the phone have other origins, so they are refused. A `null` origin is refused, since any page can make one.
3. **A token** in `Authorization: Bearer`. The Mac uses the host token. A phone uses its own device token, which works only from the tailnet node it was paired on.

| Answer | Means |
|---|---|
| 401 `unauthorized` | No token, a wrong one on the Mac, or the host token from another machine |
| 401 `device` | A device token the host does not accept |
| 500 `devices unreadable`, 503 | The host could not read its device list, or Tailscale does not know the caller. Not a bad token. |

Previews, and apps opened in a browser, share the host's origin. The token is what keeps them out, so the launcher holds it in memory and never in `localStorage`. In a browser it asks for the token after each reload; an unpaired phone gets the pairing sheet.

### The native lock

Some routes accept only the shell's own code and no page. The request must be a POST or PUT with `X-Yolo-Shell: 1`, no `Origin` and no `Sec-Fetch-*` headers. A page cannot send that: WebKit adds an origin to those requests, and the host never allows the header across origins.

## Host token

`~/.config/yolo/host-token` belongs to the Mac. No route gives it out, it is refused from other machines, and the fence keeps agents from reading it. It is replaced when a phone is unpaired.

An unpaired shell still calls `POST /api/host-token` at each sync. The answer, 409 `pair`, opens the pairing sheet, and the host notes that the phone has synced.

On the phone, `shell.hostToken` gives the device token only to the launcher's own page, judged by the page the web view last committed (`didCommit`) and not by the address bar. `shell.setServer` is open to the launcher and the shell's own error page only, and also asks in a native alert, since a page that could change the server could replace the launcher.

## Pairing

Each phone pairs once and gets its own token.

1. On the Mac, `npm run setup -- --pair` prints a code: 8 characters, good for 10 minutes and five tries.
2. On the phone, type it in the pairing sheet. The sheet opens by itself on an unpaired phone, once each time the app comes to the front. It also opens from Pair this phone on the home screen or in Settings, and from a long press with three fingers.

The sheet is native, so no page sees the code or the token. It sends `POST /api/pair` with the code and the phone's public signing key.

| Answer | Means |
|---|---|
| 200 | Paired. The token is sent only this once. |
| 400 `bad key`, `bad code` | Malformed. The code is still good. |
| 401 `wrong code` | |
| 410 `no code`, `spent` | None is waiting or it expired; too many wrong tries |
| 503 | Tailscale does not know the phone |

Pairing a phone again replaces it. `--devices` lists phones and `--unpair` removes one at once.

- The phone keeps its token in the Keychain, one per server. The entry's name still starts with `http://`; changing that would unpair everyone.
- iOS keeps Keychain items when an app is deleted, so a fresh install clears them and pairs again.
- The shell drops its token only when the host answers 401 `device`.
- A browser on another machine can look but not change anything.

### Stored files

In `~/.config/yolo`, readable only by the owner and denied to agents: `host-token`, `mac-key.pem`, `pairing.json` (the waiting code, hashed), `devices.json` (each phone's name, node, token hash, signing key, and whether it has synced over TLS) and `consent.json` ("The consent screen"). All are replaced atomically. `pairing.json` and `devices.json` are also changed under a lock, and they and the key are refused if they are links.

### Merging a change to yolo

Merging yolo's own code runs it on the Mac with the owner's full access, so a token is not enough. Any merge in yolo's repo that touches more than `apps/` and `changelog/` needs a signature from a paired phone (`needsApproval`). A terminal on the Mac is not asked, which is also the way without a phone.

1. The phone asks for the text to sign: `POST /api/build/<id>/approval`. It holds the build, the exact commit, the request and the files, yolo's own files first.
2. A native sheet shows that text. Face ID or Touch ID unlocks a key in the phone's Secure Enclave, which signs it. What is signed is what was shown.
3. The merge carries the signature. It counts once, for 5 minutes, for that phone and commit.

- The key is made at pairing. A phone with no Face ID then, or whose Face ID was set up again since, has to pair again. `--devices` shows which can merge.
- A merge without a signature answers 409 with `approve: true`, and the launcher opens the sheet. A browser on the Mac is told the terminal command.
- A build with over 200 of yolo's files is merged in a terminal, since the sheet cannot list them all.

### Writing to yolo itself

Everything the owner types for yolo itself needs Face ID, one message at a time: a new change, something added to a running build, an answer that is not one of the suggested ones. A bad change can break yolo, and the box for it looks like the box for an app. Apps are not asked.

1. The box in yolo's log is locked. A tap opens a native sheet that says what the risk is.
2. Its button gets a text to sign from `POST /api/unlock` and signs it with the key that signs merges. The two texts start differently, so a signature for one is refused for the other.
3. The box opens. The message carries `unlock: {nonce, signature}`, which counts once, for 10 minutes, for that phone.

- **What is signed** is the phone and the time, not the words, which are typed afterwards. The files are approved at Merge.
- **Which messages** (`needsUnlock` in `serve.mjs`). The repo a message lands in decides, not the app it names. The host looks when it is sent and again when it leaves the queue, since a queued message can change lanes in between. While an install still has its apps inside yolo's repo, every message needs an unlock.
- **A suggested answer** needs none. The build has to be asking, the text has to be one of the options it stored, and no image may come with it.
- **A message without one** answers 409 with `unlock: true`, and the launcher asks again. The unlock is taken after every other check and given back when the message is refused for another reason, such as a full queue. It is not given back once the message is stored: a build whose run could not start still holds the text, and Retry sends it without an unlock. The host keeps unlocks in memory, so a restart forgets them.
- **An item in the queue** keeps the fact that it was unlocked. One without it, from before this existed or moved into yolo's lane later, stays there as "Needs Face ID" (`locked: true` in `GET /api/queue`) and does not hold up the items behind it. `POST /api/queue/<id>/unlock` lets it go.
- **Over the sheet** a page can put no dialog and none of the app's own panels, here and at Merge. While one is up, `alert()` in a page returns at once, `confirm()` and `prompt()` answer as if cancelled, and `photos.share`, `photos.play` and `store.share` answer that they are busy, as with the permission question. The file picker and `navigator.share()` come from WebKit and do not go through this check. They have not been tried over the sheet. What was signed is handed over 2 seconds after Face ID at the latest, also when the sheet has not closed.
- **Not covered:** Retry, Rebase, Stop, Drop and Merge, which take no new text (Merge has its own signature); the owner's notes in Settings, which reach yolo's builds too, also a Retry or Rebase that starts over; a terminal on the Mac, which can change yolo's files anyway.
- **A browser on the Mac** cannot write to yolo. Its token is one that a process on the Mac could take.

## The consent screen

Before anything else, the app shows what the risks are and one button, "I accept these risks". The launcher, the sync and the pairing sheet do not exist until it is tapped. On the Mac no build's agent runs until the same words are accepted, so getting around the screen gets nobody a build ([BUILDER.md](BUILDER.md), "run").

- **The words** are in `Shell/Shell/consent.json`. The app, the host and setup all read that file. After a change of substance, raise its `version`: every phone and Mac then asks again. A corrected typo keeps the version.
- **The phone** keeps the accepted version in its own settings, where no page can write. It needs no Mac for that, so the first open works offline.
- **The Mac** keeps `{version, by, at}` in `~/.config/yolo/consent.json`. `by` is `phone` or `terminal`. A build cannot read or write it.
- **From phone to Mac.** Once paired, the app sends `POST /api/consent {version}` after each sync, also one that failed, until the Mac has taken it. If that fails it tries every 30 seconds, 20 times, and again after the next sync. It sends it again each time the app starts, so a Mac that lost its record gets it back.
- **In the terminal** `npm run setup` asks the same before it does anything else ([SETUP.md](SETUP.md), "Manual setup").

| Answer | Means |
|---|---|
| 200 | Recorded. What waited starts ([BUILDER.md](BUILDER.md), "run"). |
| 401 | As for "Mutating routes" |
| 403 | Not the shell's own request, or the Mac's token and not a phone's |
| 409 `version` | The app and the Mac have different versions of the words. Install the app again, or accept in the terminal. |

Only a tap or a typed yes may accept. Do not add a bridge method, a launcher button, a setup flag, a launch argument or an environment variable for it: an app, a build or the agent that runs setup could use one. The simulator is not a paired phone, so there the terminal is the way.

## Shell sync and server

The phone runs from its own copy of the launcher and apps, so it works away from the Mac. The server address is used for syncing, for the launcher's requests and for previews.

- **When it syncs:** at launch, on coming back to the front (not within 30 seconds of the last), on a shake, on a swipe back to the home screen, when the log opens, when a build merges while it is open, and when the launcher asks.
- **How:** it compares the manifest, fetches what changed and swaps the whole copy at once.
- **Limits:** 5,000 files, 50 MB each, 500 MB in all. One file over the limit, or one bad path, stops the whole sync for every app. The launcher says "Not synced" only for a sync it asked for. `npm run check-apps` names an app that is too big; a bad path is named in the sync error.
- **App permissions.** After every sync the shell drops the answers of an app that is gone, or whose mark in the manifest changed: that folder was removed since, and may hold another app. Another server drops them all ([BRIDGES.md](BRIDGES.md), "System permissions").
- After a sync the page gets `yolo:updated`, or `yolo:synced` before a reload. The launcher cancels that reload while something is being typed.

**Getting around.** Swipe from the left edge or shake to leave an app. Swipe from the right edge for its log, which offers Reload if the app changed underneath. A preview has a pill with Change and Merge.

### A preview's data

A preview runs under the app's own name, so its `prefs.*` and `store.*` calls would reach the app's data. They get a copy instead, `<Application Support>/previews/<build>/<app>/` (`PreviewData.swift`).

- **Made** at the first such call of the page, from what the app has saved at that moment. The page's address names the build and the app, and a page cannot name another. If the copy cannot be made, or the Mac does not say which version the build is at, the call fails. It never falls back to the app's data.
- **Renewed** when the build has another `tested` commit. While a build runs or its checks failed there is none, and the copy stays as it is. Do not use `asksAt` for this: it keeps its value when no manifest changed. The version is the one the Mac names at the page's first save or read, not at its load. So a page of the old version that saves for the first time after the new one is ready makes the copy that the new version then opens with. The app's own data is not touched.
- **The owner is told** when a copy is made of something the app has saved: "This is a copy of your data" at the top for 4 seconds (`PreviewNote.swift`). It takes no taps, and its time stops while a question or the refusal strip covers it. The same version does not say it again.
- **A new app** has no data to copy, so its preview keeps its own from version to version.
- **A phone without copies syncs as if there were no previews.** The sync and the launch look for the folder and never make it (`PreviewData.existing`). Only a call that saves or reads makes it (`standard`), and only that call fails when it cannot.
- **Settled by a sync**, after it has the manifest and before it swaps the files. Merge and Drop delete the copy. When the build was a new app, Merge moves the copy into place first, but only while the app's saved data is still what the copy was made from, usually nothing. `info.json` holds a hash of it (`madeFrom`). Otherwise the app keeps what it has and the copy is deleted: it was used first, or another build of the same app was merged. An empty folder is not saved data.
- **A move is files first, prefs last.** It starts by renaming `info.json` to `moving.json`, and the files change place in one rename. When that fails the app has none of the preview's data, and the next sync tries again. Writing prefs cannot fail. Only the end of the process can leave a move half done, and `AppDelegate` finishes it at the next launch, before there is a page that could save (`finishMoves`). Do not finish it later than that: the app's newer prefs would be replaced.
- **Two failures in a row can still lose prefs.** Either the files do not change place and `moving.json` cannot be renamed back, or the move succeeds and then `moving.json` cannot be deleted and the folder cannot be set aside. If the app then saves and the process ends before another sync, the next launch puts the preview's prefs over the app's. This is accepted.
- **A copy that cannot be read** stays where it is and holds up no sync. One whose `info.json` can be read and whose `prefs.json` cannot is deleted once the app has saved something, as a readable one would be. When the app's own files cannot be read, nothing is moved and the copy stays. A folder with neither `info.json` nor `moving.json` is what a stop left behind, and is deleted.
- **Only a build that `/api/history` calls `merged` or `dropped` is settled.** `/api/builds` answers with an empty list when the host cannot read its records, so a build that is missing says nothing, and its copy stays.
- **A new app waits for its data.** If its preview has a copy and the Mac does not say how the build ended, or the copy cannot be moved, the sync fails and the next one tries again. Without that the app could open empty and save, and the copy would then have no place to go. A sync that brings no such app goes on.
- **A merge from the terminal** is not marked `merging`. A sync between its two steps, main moved and the build recorded as merged, brings a new app without its data. The next sync moves the copy into place if the app has saved nothing by then, and deletes it otherwise. If the app is open on the screen at that moment it still shows its empty state, and when it next saves all of it, that replaces what was moved.
- **After Merge or Drop** a preview that is still open gets an error from both areas.
- The sync reads `/api/history` without the token. `HostAPI.list` waits for a sync that is under way, so a sync that called it would wait for itself.

The photo library has no copy: what a preview adds, sorts or deletes there is real.

### One origin per app

The launcher is `yolo://local/`. Each app is `yolo://<app>.yolo.home.arpa/a/<app>/`, so WebKit keeps their storage apart. Previews, and apps in a browser, share the host's origin.

- **Keep the `home.arpa` ending.** It makes all apps one site to WebKit, which deletes a site's `localStorage` after about a week without a tap. With another ending each app would be its own site and lose data sooner. Data that must last goes in `prefs` or `store`.
- The shell checks that a page's address matches its path and corrects it. An app's address serves only that app, and app pages never load on the launcher's.
- The launcher is only the exact path on `local`. An app can put `/` in its own address bar.
- **Old data.** Before December 2026 all pages shared one origin. The first time an app opens, the shell copies the keys that start with `<app>.` or `yolo-<app>-`. If it cannot read them the app does not open, and the next tap tries again. It is done once per app (`storageMoved`).

### Server URL and ATS

- `server` in `yolo.config.json` is written into the app when it is built. The app connects to that host only; Change server can change the port. For another host, install again.
- iOS needs an exception for the Mac's own certificate, so `Info.plist` has one for that host. The exception would also allow plain http, which the shell refuses itself.

### Secure context

A `yolo://` page is not a "secure context", so `getUserMedia`, WebCrypto and service workers do not work in apps. A preview can be one, and the shell refuses `getUserMedia` there. Use a bridge, such as `pitch.*` for the microphone.

### The shell log

Only the simulator test build logs. Read it with:

```sh
xcrun simctl spawn booted log show --last 10m --predicate 'subsystem == "yolo.shell"'
```

Never log tokens, arguments, replies or a URL's query.

## The first-run page

`firstrun.html` is the one page inside the app itself. It plays the opening animation over the first sync, and shows an error screen when a load or sync fails. `screenFor` picks the screen from the error code: Tailscale off, Mac not answering, host not running, phone offline, not a yolo host, a bad address, or not your Mac. Most have steps, Try again and Change server. The shell retries whenever the app comes back to the front.

The launcher shows the same cases with the same titles and steps (`MAC_AWAY` in `model.js`); `test/firstrun.test.mjs` fails when they differ. This page leaves out that the apps still work, since a new phone has none.

A preview that fails to load shows this page too. When the phone has a copy of the launcher, the one button is then Home, which opens that copy and needs no Mac. The left edge does nothing there.

## The launcher

`model.js` holds the logic and is tested without a page. `launcher.js` draws it.

- **Home screen.** App icons, a + for a new app, and a tile for each open build that belongs to no app yet. A build in progress shows a ring with a countdown. A badge means ready, failed, or a question. Hold an icon to reorder or remove.
- **Logs.** yolo's log opens from the right edge of the home screen and lists every build. Each app has its own. Their controls are in [BUILDER.md](BUILDER.md), "The launcher's build controls".
- **The box for yolo itself** is locked until Face ID ("Writing to yolo itself"). `editsYolo` in `model.js` says which boxes that is. The unlock lives in the page's memory. It goes when the message is sent, when an answer from the Mac is lost, when another log or the home screen opens, and when the shell sends `yolo:left` as the app enters the background. `visibilitychange` and losing the front do not lock it: the Face ID prompt takes the front from the app, and the camera may hide the page. The text stays, dimmed. After 10 minutes the box stays open and Send asks once more.
- **Session links** open a build's agent session in solo, when `solo` is set in the config.
- **The countdown** is a guess from the length of past builds: agent, review and tests. It is worked out again as the run moves through those phases, and counts up once it is over.
- **Hints** show once each to a new owner (`nextHint`).
- **Settings** has Appearance, the default agent and model for changes and for new apps, Questions, Review, Auto-merge, Pair this phone, App permissions, the build brief, How it works, Replay intro and the version. It shows the iPhone app's version only when that is behind.
- **App rules.** A card on yolo's log lists apps that fail the current rules. Fix opens the app's log with the request filled in, and sends nothing by itself.

### When the Mac can't be reached

A line says so on the home screen and above the text box in every log. "What to check" opens the steps, Try again and when the Mac last answered. Apps open as usual.

- **What it can tell.** No answer at all (-1001, -1005) looks the same whether the Mac is asleep, off or without Tailscale, so that case lists all three checks and names none as the cause. The phone can tell when it is offline itself, when its own Tailscale looks off (the name is not found), when the Mac answers but the host does not, and when another machine answers. A page's `fetch` carries no code, so a failed one asks `shell.sync` for it.
- **When it shows** (`macReach`, times in `REACH`). A request that has had no answer for 2 seconds starts a check, and 6 seconds without an answer to that shows the line. After 3 of those seconds a second question goes out beside the first and an answer to either counts, because a request sent while the connection drops for a moment, as between Wi-Fi and cellular, may never be answered. A check that fails at once is tried a second time after 2 seconds, except when the phone is offline or another machine answered. An answer to any request, however late, counts as reached. While photos upload the limit is 20 seconds. A page that is open and has heard nothing for 10 seconds asks by itself: a log with no build under way does not load again, and leaving Yolo for a moment (Control Center, or Home and straight back) may give the page no `visibilitychange`. A hidden page asks nothing, and starts its wait again when it comes back, because iOS stops its timers.
- **When it clears.** While the line shows the launcher asks again 5 seconds after the last question ended. One to a silent Mac takes 6 seconds, so that is about every 11. The first answer clears it and loads the log.
- **Restarts.** On the phone, a refused connection in the 60 seconds after a merge or a waiting restart is the host restarting and shows nothing. That is a merge or restart this page knows about: one started elsewhere can show "Yolo isn't running on your Mac" until the host is up. A desktop browser cannot tell a refused connection from silence, so it shows the line until the host is up.
- **What is off meanwhile.** The text box, its buttons, + and every button in the log that needs the Mac. Typed text stays in the box.
- **Sending.** A send first checks that the Mac answers, unless it did in the last 3 seconds. If it does not, nothing was sent and the line says "Not sent". If the answer is lost after the request went out, the launcher cannot know, and says "This may not have been sent". It never sends again by itself. The text box can be changed while a send is on its way: a send that fails puts its text back above what was typed, and one that works takes out only its own part. One send goes out at a time. After a lost answer, a second try that does not go out leaves the warning up. A send uses the choices on the chips when it was tapped, and works out which run it belongs to from the log it loads first. If another page is open when it fails, a toast says so and the reason is in that log.
- **Drafts.** Unsent text is saved on the phone for each place it was typed in (`draft.home`, `draft.log`, `draft.app.<app>` in `prefs`) and removed when the host has it. The page keeps its own copy and holds back a reload, also after a Merge, while one is not saved, as in a desktop browser or past 64 KB. Attached photos are not saved.
- **The saved log** (`log.saved` in `prefs`) is the last history the launcher got, without the fields it does not draw, cut to the 64 KB a `prefs` value may hold: open builds first, then the newest. A log opened with the Mac away shows it, and a build that was running reads "Building when last seen at 10:42".

### Appearance

Auto, Light or Dark applies to the whole app, and pages follow through `prefers-color-scheme`. An app with only a dark look stays dark, and the status bar follows the page's own background.

### Notifications

When a run ends, the host posts `{id, title, body, tag, urgent}` to `notify` in `yolo.config.json`, if it is set. It does so for a build that is ready, merged, failed (unless stopped), needs a rebase or asks a question. solo's `http://127.0.0.1:4747/api/notify` takes that shape. Builds from an interactive session are not announced.

## The reinstall job

With a free Apple account an app stops working after 7 days. `host/reinstall.sh` runs every 30 minutes under launchd and installs again when fewer than 6 days are left, so about daily. It also does so when the installed app has the wrong Mac key.

- It needs the Mac unlocked, the phone reachable by USB or Wi-Fi, and no install by the host under way. Otherwise it tries again next time.
- iOS closes Yolo when it is reinstalled. Its data stays.
- `install.sh` deletes an old profile first, or Xcode would use it again.
- Logs are `~/Library/Logs/yolo.host.log` and `yolo.reinstall.log`.

When the host restarts after a merge it updates this job's launchd file itself. It cannot replace its own while running. When that one is out of date, `--check` says so and the host sends an "Agent needs setup" notification if `notify` is set. `npm run setup -- --refresh --host` fixes it.

## Signing

A free Apple account allows 3 apps per phone and has no push, iCloud or NFC. yolo uses none of those.
