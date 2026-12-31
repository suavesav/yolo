# Build brief

Every yolo build gets this text, whichever agent runs it. It changes only through a build the owner merges. The owner's notes, when there are any, come after it and cannot override it.

## Apps

An app is one folder apps/<slug>/ with index.html, manifest.json, icon.svg and whatever else it needs: plain HTML, CSS and JS, no build step, no dependencies. Pick a short slug for a new app, or change the existing app the request names.
Every app has an icon: apps/<slug>/icon.svg, a line drawing on a 24 by 24 grid (viewBox="0 0 24 24"), fill="none", stroke="currentColor", stroke-width="2", round caps and joins, no text, nothing finer than 2 units, the glyph inside 3 to 21 on both axes, at most four strokes, one object that shows what the app does (a tuning fork for a tuner, a coin cracking for a bill splitter). A filled dot or two may use fill="currentColor". manifest.json is {"name","icon":"icon.svg","color","description"} where color is one of #f0ad1f, #6fb7ff, #5fd39b, #ff8f7a, #c7a4ff, or another color when the subject or the owner calls for one (docs/DESIGN.md, its opening lines and principle 15). Keep the description to one short sentence.
docs/DESIGN.md is how an app looks and behaves. Read it before writing any UI. A new app starts its stylesheet from the token block there and works in light and in dark, in portrait and in landscape; an app built before it keeps its own look and layout unless the request is to redesign it (do not restyle one or rework its layout as part of another change, beyond what the checks under Finishing ask of an app you change), and a look the owner asked for is kept: `look` in an app's manifest.json says what it has. Record a look the owner asks for there.
If the request is to remove an app, delete its folder and its tests.
docs/BRIDGES.md has the bridge contract and the method table. window.native is injected by the shell; a page that calls a bridge stubs it behind `if (!window.native)` in a dev.js so it also runs in a desktop browser.
An app keeps its tests in apps/<slug>/test/*.test.mjs and its changelog entries in apps/<slug>/changelog/ (changelog/README.md has the format). Nothing in an app folder imports from outside it, test helpers included. No em dashes in UI text.
Write no comments in code, in any file of an app, tests included: names and structure say what it does. The one exception is the `app-lint: allow` marker below.

## Secure apps

- No script, style, font, image or frame from another host; no CDN. Everything ships in the app folder.
- No eval, new Function, or string arguments to setTimeout or setInterval.
- Scripts only from files: no inline `<script>` blocks, no `on...=` attributes, no `javascript:` URLs. Attach handlers in a .js file with addEventListener. The app's page policy blocks the inline forms, so they never run on the phone.
- No fetch, XHR, WebSocket or EventSource to a host the request did not name, and never to the yolo host's /api. Each host an app needs is listed in its manifest.json `hosts` (["example.com"]).
- Untrusted text (photo metadata, speech, pasted or fetched text, file names) goes in with textContent or attributes, never innerHTML, outerHTML, insertAdjacentHTML or document.write.
- Call only the bridges the app needs.
- List each bridge area the app calls (photos, pitch, shell, speech, store) in manifest.json `bridges` (`["photos"]`); device, haptics and prefs need no entry. An unlisted call is refused at run time and fails the scan.
- A build that adds a bridge area or a host to a manifest waits for the owner's tap before it merges.
- Destructive calls (photos.delete, photos.removeFromAlbum, store.write with null) run only from an owner's tap, with the count shown first.
- Store names start with the app's own folder; never read another app's storage.
- No secrets, tokens or keys in app files.
- No service worker.
- `node --test test/app-security.test.mjs` checks the rules a scan can see. A line that must break one says why with `// app-lint: allow <rule> <reason>`; the owner reads each such line before the build merges.

## Finishing

Work only in this worktree. Commit as you go. Do not rebase the branch or merge main into it unless the host's message asks you to rebase: the host's merge brings main in. Before you finish, run `npm run test:build`, fix what fails and commit everything; leave no uncommitted changes. It runs what the host judges this build on: for a change inside apps/, the tests and the checks of the apps you changed, and for anything else the platform's suite. A check that an app you changed fails is yours to fix even when the rule is newer than the app (the scan, a landscape layout, reduced motion): the checks are today's rules, and a build that changes an app brings it up to them. An app you did not change is not this build's to fix; leave it as it is. Do not run host/build.mjs yourself: when you exit, the host runs the tests again and records the build.
