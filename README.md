# yolo

Build your own iPhone apps by describing them.
See more at [yolo.savinay.org](https://yolo.savinay.org).

<a href="https://yolo.savinay.org"><img src="docs/demo.gif" width="480" alt="Demo: describe an app and your Mac builds it, try it and keep it, then change the app, and change yolo"></a>

yolo is one iOS app, installed once on your phone. Inside it is a home screen
of small apps that live on your Mac. Tap +, describe the app you want, and a
coding agent on your Mac builds it. When it is ready, preview it and tap Merge,
and it appears on your phone. To change an app, describe the change.

- **Apps are plain web pages.** Each one is a folder of HTML, CSS and
  JavaScript with no build step and no dependencies.
- **They can use the phone.** Apps get photos, the microphone, speech,
  haptics and storage through a small native bridge.
- **They work offline.** The phone keeps its own copy and syncs when it can
  reach your Mac.
- **It runs on your hardware.** Your Mac serves the apps, your own Claude Code
  or Codex account builds them, and your phone reaches the Mac over Tailscale.
  There is no yolo server.

## What you need

- A Mac with [Node](https://nodejs.org) 22 or newer and Xcode
- An iPhone on iOS 17 or newer, and a cable for the first install
- An Apple ID (a free one is enough)
- [Tailscale](https://tailscale.com/download) on both, signed in to the same account
- [Claude Code](https://claude.com/claude-code) or [Codex](https://developers.openai.com/codex)

## Set up

```sh
npx github:suavesav/yolo
```

No `npx` on this Mac? It comes with Node. This installs Node and git if they
are missing, then runs the command above:

```sh
curl -fsSL https://raw.githubusercontent.com/suavesav/yolo/main/install.sh | bash
```

Either one clones yolo to `~/yolo` and opens your coding agent, which checks
what is missing and walks you through the rest one step at a time. Xcode is the
long download. Run the same command again to repair or update an install.

To do it by hand:

```sh
git clone https://github.com/suavesav/yolo.git
cd yolo
npm run setup            # checks your Mac, writes yolo.config.json, starts the host
npm run install-phone    # builds the iOS app and installs it on the connected phone
npm run setup -- --pair  # prints a code; type it in Yolo on the phone
```

If something does not work, `npm run setup -- --check` shows the state of the
install. [docs/SETUP.md](docs/SETUP.md) covers every step and option.

With a free Apple ID, iOS apps expire after 7 days. yolo reinstalls itself
about once a day while your Mac is unlocked and can reach the phone.

## Use

| On the phone | Does |
|---|---|
| Tap + | Describe a new app |
| Swipe in from the right edge | Open the log: describe a change, preview it, merge it |
| Swipe in from the left edge, or shake | Leave an app |
| Hold an icon | Reorder or remove apps |

Your apps are in their own git repo beside this one, `yolo-apps/apps/`, one
folder each, and every change is a commit there. It stays on this Mac: yolo
never pushes it.

## Update

```sh
npm run update
```

Your apps are kept, and an update never conflicts with them. If an update changes something they rely on, it says so
before it starts.

## Where things are

| Folder | Holds |
|---|---|
| `../yolo-apps/apps/` | Your apps |
| `host/` | The server on the Mac, the launcher page and the builder |
| `Shell/` | The iOS app |
| `docs/` | How it all works, written for coding agents and contributors |

To work on yolo, start with [CLAUDE.md](CLAUDE.md). The native methods
an app can call are in [docs/BRIDGES.md](docs/BRIDGES.md). `npm test` runs the
tests.

## What you are trusting

yolo connects your phone to your Mac and lets a coding agent write code there.
Before you install it, know that:

- **A service runs on your Mac.** It starts when you log in, runs as your
  user, and answers only on this Mac and your Tailscale network.
- **A coding agent writes and runs code on your Mac.** yolo runs it in a
  sandbox meant to keep it away from your personal files and passwords. A
  sandbox lowers the risk and does not remove it.
- **Your requests, the photos you attach and app code go to the agent's maker**,
  Anthropic or OpenAI, under your own account with them.
- **Merging is your approval.** App changes wait for your tap unless you turn
  on Auto-merge. Changes to yolo's server and iPhone app always wait, and
  need Face ID on your phone or a command on the Mac. Asking for a change to
  yolo takes Face ID too, each time. Once merged, the server runs with
  your full access to the Mac.
- **Apps can ask to use your photos, microphone and speech recognition.** Yolo
  asks you separately for each app, and you can change your answers in Settings.
- **Anyone who can use your Tailscale account is close to your Mac.** Turn on
  two-factor sign-in there and pair your phone during setup. If you lose the
  phone, remove it from Tailscale too.
- **Updates are code from this repo.** They run on your Mac when you choose to
  update.

yolo comes with no warranty. If that is more access than you want to give, do
not install it.

## License

[MIT](LICENSE)
