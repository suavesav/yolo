# Bridges

The contract between an app's page and the shell's native code, and the table of every bridge method with its parameters and result.

## Bridge contract

The shell injects `native.js` into the main frame of every page. Pages never
bundle their own copy. The bridge answers only the main frame of a page whose
host is the server's host; the offline page (empty origin) gets `shell.*` only.
Navigation is held to the server's host: a tapped link elsewhere opens in
Safari itself (not an in-app Safari view, which has no password manager),
an https load into an iframe is allowed (the frame gets no bridge), and any
other off-origin load is cancelled. A connection to the server's host and port
is accepted only with the Mac's key (HOST.md, "The Mac check").

```js
const info = await native('device.info');            // { model, name, system, shellVersion, screen }
await native('haptics.impact', { style: 'light' });
const url = photoURL(id, 800);                        // photo://asset/<encoded id>?w=800
```

`native(method, params)` returns a promise. Swift replies with a value or an
error string; the string becomes the rejection's `Error.message`. Values are
JSON-shaped (objects, arrays, strings, numbers, booleans, null). Keep replies
small: lists return ids, details come from a second call.

An app calls a bridge area only when its `manifest.json` lists the area in
`"bridges"` (`"bridges": ["photos", "shell"]`). The areas that need listing are
`photos`, `pitch`, `shell`, `speech` and `store`; `device`, `haptics` and
`prefs` are free and need no entry. A call to an unlisted area rejects with
`not granted: <area>`. `store.*` names start with the app's own folder, and
`prefs` keys are per app. The app lint (`host/app-lint.mjs`) fails an
unlisted call (`undeclared-bridge`) and an entry that names no area
(`bad-grant`); an allow line excuses neither.

### System permissions

iOS asks once for all of yolo, so the shell asks again for each app
(`AppPermissions.swift`, `PermissionGate.swift`). The first call that needs
one of these shows the owner a native question with the app's name, Allow and
Don't Allow. iOS asks after an Allow, when it has not asked before.

| Permission | Methods | Error when refused |
|---|---|---|
| Photos | `photos.*`, `photo://` images | `photos: denied`; `photos.authorize` resolves with `{ status: 'denied' }`; an image gets a 403 |
| Speech Recognition | `speech.start`, `speech.read` | `speech denied` |
| Microphone | `pitch.start`, `pitch.read`, `speech.start`, `speech.read` | `microphone denied` |

- The answer is kept for each app and each permission. The owner changes it
  under App permissions in Settings. A refused app is not asked about again.
- When a refused app makes a call that needs the permission, the shell puts a
  strip over the top of it: "Photos is off for “Photo Sorter”" with the button
  "Allow and reload". The app has nothing to do for it. The strip shows once
  for each permission each time the app is opened from the launcher, and after a
  Don't Allow not before the owner touches the app again. When iOS has the permission off it
  says so, and its button opens the iOS settings.
- When iOS itself has refused yolo, the call fails with the same error, no
  question shows and no answer is kept. The App permissions list says which
  permission is off in iOS. Its switches still move, and count once iOS has
  it on again.
- Calls made while a question is open wait for its answer. A second
  permission waits its turn.
- A call that needs an answer, from the owner or from iOS, fails with `busy`
  and no answer is kept when the app is not in front (its log is open,
  something else is over it, the phone left yolo) or when its page goes before
  the owner answers. Try again on the next tap. An app that has both answers
  goes on working behind its log.
- A preview asks for itself and holds the answer until it is closed. Opening
  it again from its card or the log asks again.
- Removing an app removes its answers. An app opened by its address on the
  server, not from the phone's copy, gets none of these methods. Neither
  does the launcher.
- WebKit's own `getUserMedia` is refused on every page, and its
  `webkitSpeechRecognition` is taken out.
- The question shows the manifest's `name`, on one line, 40 characters at most.
  The folder follows it when the name matches another app's or yolo's, or has
  letters outside a to z (accents are fine).
- iOS keeps one selection of photos for all of yolo: under Limited Access
  every allowed app sees the same ones.

Every file of an app is sent with a `Content-Security-Policy`, the same
string from the shell for `yolo://<app>.yolo.home.arpa/a/<app>/` (`Grants.policy`) and
from the host for `/a/<app>/` and `/preview/<id>/a/<app>/` (`pagePolicy`
in `host/launcher/model.js`): scripts from the app's own files only (no
inline script, no `on...=` attributes, no eval), styles from its files and
inline, images, media and fetches from its own origin plus the hosts its
manifest lists under `"hosts"` (any port, http or https; ws and wss for
fetches), and frames from those hosts only.
`photo:`, `data:` and `blob:` images load. A preview's hosts come from
the commit its grants do, for the Preview link that names it. The lint
fails an inline script (`inline-script`) and an inline handler or
`javascript:` URL (`inline-handler`); an allow line excuses neither.

On the Swift side a bridge is one file under `Shell/Shell/bridges/`:

```swift
struct DeviceBridge: Bridge {
    let permissions: [SystemPermission] = []

    func register(_ r: inout Registry) {
        r["device.info"] = { _ in
            let device = UIDevice.current
            return [
                "model": device.model,
                "name": device.name,
                "system": "iOS " + device.systemVersion,
                "shellVersion": Settings.shellVersion,
                // screen: { w, h, scale } from the window's screen
            ] as [String: Any]
        }
    }
}
```

and one entry in `BridgeDispatcher.bridges`. Handlers run on the main actor and
may `throw`; the error's description is what JS sees.

`permissions` names every system permission the bridge uses, in the order the
owner is asked. Each method then waits for the answer, so a new method is
covered without more work. `freeMethods` lists the ones that use none
(`pitch.tone`), and `whenRefused` the ones that answer in place of failing. A
bridge for a new permission also adds it to `SystemPermission` with its title,
its error, its symbol and its iOS status, and its usage text to
`scripts/gen-xcodeproj.mjs`. `test/app-permissions.test.mjs` fails on a bridge
that uses a permission without naming it, in its own file or through another
one, and on a framework the test does not know.

### Methods

| Method | Params | Result |
|---|---|---|
| `device.info` | | `{ model, name, system, shellVersion, screen: { w, h, scale } }` |
| `haptics.impact` | `{ style: light|medium|heavy }` | `{ ok: true }` |
| `shell.reload` | | reloads the page |
| `shell.welcome` | | `{ ok: true }`; plays the opening animation over a sync, then loads the launcher (the error screen when the sync fails and nothing is synced yet); error `not the launcher` from any other page |
| `shell.getAppearance` | | `{ mode }`, one of `auto`, `light`, `dark` |
| `shell.setAppearance` | `{ mode }` | `{ mode }` after applying it to every window; error `bad mode` for any other value, `not the launcher` from any other page |
| `shell.getServer` | | `{ url }`, https except for localhost in the simulator. When a connection to it shows another key, the launcher gets a `yolo:refused` event with `detail.error`; its requests in flight never settle by themselves |
| `shell.setServer` | `{ url }` | asks in a native alert (Cancel or Switch), then `{ url }` and loads it; error `cancelled` on Cancel or when the alert is torn down with the log, `busy` while an earlier ask is up, `bad url` for anything but an http(s) URL with a host and no user or password, a message naming the Mac when the host is not the one the app was installed for, `no shell` with no shell view, the sync's reason when the new server does not answer (the old one stays), `not the launcher` from any page other than the launcher's committed document or the offline page |
| `shell.sync` | | `{ changed, at }` after pulling changed files from the server, in a sync of its own when one is already running; error with the reason when the server is unreachable, ending in the NSURLError code in parentheses when there is one (`server unreachable: ... (-1001)`) |
| `shell.status` | | `{ server, lastSync, files, pending, paired, needsPair, asksPerApp }` (`lastSync` ISO8601 or null, `files` in the local copy, `pending` true while a sync runs, `paired` true when the shell holds a device token for the server, `needsPair` true when the host answered that it takes only a paired phone and this one holds no token, `asksPerApp` true in a shell that has `shell.permissions`) |
| `shell.pair` | | `{ ok: true }` once the native sheet for the code from `setup --pair` is up; the code and the token stay in the shell, and the sheet reports the result. Errors `busy` while a pair request is in flight, the sheet is already up or it could not be shown, `no shell` with no shell view, `not the launcher` from any page other than the launcher's committed document |
| `shell.permissions` | | `{ ok: true }` once the native list of apps and their answers is up; the page never learns or sets an answer. Errors `busy` when it could not be shown, `not the launcher` from any page other than the launcher's committed document |
| `shell.approveMerge` | `{ id }` | `{ ok: true }` once the build has merged. Shows the native sheet for a change to yolo itself, signs with Face ID or Touch ID and sends the merge ([HOST.md](HOST.md), "Merging a change to yolo"). Errors `cancelled` when the sheet is closed, `busy`, `bad build`, `no shell`, the host's own reason, and `not the launcher` from any other page |
| `shell.unlockYolo` | `{ apps? }` | `{ nonce, signature, seconds }`, which goes as `unlock` with one message for yolo itself within `seconds` ([HOST.md](HOST.md), "Writing to yolo itself"). Shows the native sheet each time and signs with Face ID or Touch ID; the reply comes once the sheet is gone, so the page can focus its text box. `apps` true when the message is for an app that is still inside yolo's repo, which changes the sheet's text. Errors `cancelled` when the sheet is closed, `busy`, `no shell`, a sentence when the phone has no key, and `not the launcher` from any other page |
| `shell.hostToken` | `{ refresh? }` | `{ token }` for the current server, after any sync in flight and one fetch when none is held or `refresh` is true; error `no host token` when the host gave none (local, as in the simulator, or unreachable); error `not the launcher` from any page other than the launcher's committed document |
| `shell.saveBrief` | `{ owner, base }` | `{ status, body }`: the host's answer to `PUT /api/brief`, sent natively with the token and `X-Yolo-Shell` (200 with the brief, 409 `notes changed` with the current one, 413 over the cap); errors `bad params`, `no host token`, `server unreachable`, `not the launcher` from any page other than the launcher's committed document |
| `shell.attachScreen` | | `{ id }` after a snapshot of the main web view (the app under the log), at most 1600 px on its longest side as a JPEG at 0.8, is posted to `/api/attach` with the host token; errors `no shell`, `snapshot failed`, `no host token`, the host's `error` (else `HTTP <status>`), `not the launcher` from any page other than the launcher's committed document |
| `shell.closeLog` | | `{ closed }`, true when a log over an app was dismissed; false when none is presented (the page then navigates home itself) |
| `shell.appChanged` | | `{ changed }`, true when the synced files of the app in the main view differ from the ones it was loaded from (false over a preview or the launcher, and for an app no longer in the copy); the shell sends the log page a `yolo:app` event when this may have changed; error `not the launcher` from any page other than the launcher's committed document |
| `shell.reloadApp` | | `{ reloaded }`, true when the log was closed and the app under it reloaded; false when no log is presented; error `not the launcher` from any page other than the launcher's committed document |
| `prefs.get` | `{ key }` | `{ value }`, the stored string or null (`key` matches `^[a-z0-9.-]{1,64}$`, else error `bad key`; kept in UserDefaults, survives reinstall) |
| `prefs.set` | `{ key, value }` | `{ ok: true }`; `value` null or missing removes the key; error `value too large` when `value` is not a string of at most 65536 bytes |
| `photos.authorize` | | `{ status: authorized|limited|denied|restricted|notDetermined }`; `denied` too when the owner refused this app |
| `photos.pickLimited` | | `{ ok: true }` after the limited-library picker closes |
| `photos.list` | `{ mediaType?: image|video|any, subtype?: screenshot|live|burst|selfie, album?: id, year?, month?, excludeFavorites?, excludeSorted?, sort?: newest|oldest|largest, offset?, limit? }` | `{ ids, total }` (limit capped at 500; `mediaType` defaults to `image`, `sort` to `newest`) |
| `photos.meta` | `{ ids }` | `[{ id, created, width, height, favorite, mediaType, duration, live, screenshot, burstId, bytes, albums: [{ id, title }] }]` (`duration` seconds, 0 for stills; `bytes` null when unknown; `albums` the user albums holding the photo, the Sorted album left out) |
| `photos.albums` | | `[{ id, title, count, kind: user|smart }]` (non-empty albums; the Sorted album is left out) |
| `photos.groups` | `{ window?: seconds (3), includeSorted?, offset?, limit? (50), ...the list filters }` | `{ groups: [[id, ...], ...], total, sorted: [id, ...] }` (stills taken within `window` of the previous one, or sharing a burst; 2 to 12 per group; with `subtype: burst`, one group per burst, the burst's pick first, up to 60 frames per group, `window` ignored; without `includeSorted`, sorted photos are left out and `sorted` is empty; with it, groups keep sorted photos for context, every group has at least one unsorted photo, and `sorted` lists the sorted ids among the returned groups) |
| `photos.markSorted` | `{ ids }` | `{ ok, count }` (adds to the album "Sorted by Yolo", created on first use) |
| `photos.unmarkSorted` | `{ ids }` | `{ ok, count }` |
| `photos.play` | `{ id }` | `{ ok: true }` when the native player is dismissed (video: AVPlayerViewController; Live Photo: PHLivePhotoView); error `not playable` for a still |
| `photos.createAlbum` | `{ title }` | `{ id, title }` (returns the existing user album when one has that exact title; with limited Photos access the app may not see an existing album and can create a duplicate) |
| `photos.addToAlbum` | `{ ids, album }` | `{ ok, count }`; errors `photos: no album`, `photos: album is read-only`, `photos: use markSorted` for the Sorted album |
| `photos.removeFromAlbum` | `{ ids, album }` | `{ ok, count }` |
| `photos.share` | `{ ids }` | `{ completed, activity }` after the system share sheet closes (full-resolution image files, the video file for a video; at most 20 ids) |
| `photos.favorite` | `{ ids, value }` | `{ ok, count }` |
| `photos.delete` | `{ ids }` | `{ deleted }`; error `cancelled` if the system sheet is declined |
| `photos.thumbnail` | `{ id, w }` | `{ dataURL }` (fallback when `photo://` images are blocked) |
| `pitch.start` | | `{ sampleRate }` after the mic starts; errors `microphone denied`, `pitch: no microphone input`, `pitch: stopped` when the page went first. Session `.playAndRecord`, mode `.measurement`; stops when the app goes to the background or another page loads |
| `pitch.read` | `{ gate?: rms (0.005) }` | `{ freq, clarity, rms }`, `freq` in Hz or null below the gate or with no clear period (YIN over the latest 4096 samples, 60 to 1100 Hz); error `pitch: not started` |
| `pitch.stop` | | `{ ok: true }` |
| `pitch.tone` | `{ freq, seconds? (2.5) }` | `{ ok: true }` once a triangle tone starts (20 to 4000 Hz, decays over `seconds`) |
| `store.read` | `{ name }` | `{ text, bytes }`; `text` null and `bytes` 0 when the file does not exist (`name` matches `^[a-z0-9][a-z0-9._-]{0,63}(/[a-z0-9][a-z0-9._-]{0,63}){0,3}$`, first segment the app folder, else error `bad name`) |
| `store.append` | `{ name, text }` | `{ bytes }`, the file size after; appends `text` as given (the caller adds the newline), creating parent folders; error `value too large` over 8 MiB |
| `store.write` | `{ name, text }` | `{ bytes }`; atomic replace; `text` null or missing removes the file and answers `{ bytes: 0 }`; error `value too large` over 8 MiB |
| `store.list` | `{ prefix? }` | `[{ name, bytes, modified }]`, files only, recursive, `name` relative to `store/`, `modified` ISO8601, filtered to names starting with `prefix` |
| `store.share` | `{ name }` | `{ completed, activity }` after the system share sheet closes with the file; errors `bad name`, `store: no file` when it does not exist, `store: busy` while something else is presented |
| `speech.start` | `{ locale? }` (BCP 47, device locale) | `{ onDevice }` once audio runs; stops `pitch.*` first; errors `speech denied`, `microphone denied`, `speech: unavailable`, `speech: stopped` when the page went first, `speech: <reason>`. A no-op with the same reply while running; stops when the app goes to the background or another page loads |
| `speech.read` | | `{ text, final, error }`: everything said so far (`""` before any; on-device recognition starts a fresh transcript after a pause and the shell joins them), `final` true once the recognizer gave its final result (audio has then stopped), `error` a string when the task failed (iOS ends one after about a minute of silence) else null; error `speech: not started` |
| `speech.stop` | | `{ text }` after ending audio and waiting up to 2 s for the final result; `{ text: "" }` when not running |

`store.*` files live under `<Application Support>/store/` in the app
container, which a reinstall keeps and the device backup includes.

In a preview, `prefs.*` and `store.*` work on a copy of the app's data, with
the same names, replies and errors (HOST.md, "A preview's data"). They can
also fail with an error that starts with `preview: `:

| Error | When |
|---|---|
| `preview: no answer from the Mac` | the first call could not learn which version the build is at; the next call asks again |
| `preview: this change is merged or dropped` | the page was left open after its change ended |
| `preview: <reason>` | the copy could not be made |

A new bridge that saves something of an app on the phone does the same: add
its area to `PreviewData.areas`, take the place to save from
`PreviewCopy.of(params)`, and add what it saves to the copy.
`test/preview-data.test.mjs` fails for a bridge that writes files or
UserDefaults without it. `photos.*` changes the real library in a preview too.

Thumbnails: `<img src="photo://asset/<percent-encoded localIdentifier>?w=800">`,
served by `PhotoSchemeHandler` as JPEG, aspect-fit inside `w` x `w`. A request
with `w` of 300 or less is answered from the local thumbnail without touching
the network (fast, possibly soft); larger sizes fetch from iCloud when needed.
