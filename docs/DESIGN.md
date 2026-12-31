# Design

How a yolo app looks and behaves, as principles. Each one has its reason;
when a case is not covered, decide from the reason. What the owner asked for
wins over this file.

## Tokens

The app's `style.css` starts with this block, copied as is, with `--accent`
set to the app's pair. The head has
`<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`
(without it the safe area insets are 0) and
`<meta name="color-scheme" content="light dark">`, and `html` and `body` both
set `background: var(--bg)`: the shell reads the page's background for its
own backdrop and status bar.

```css
:root{color-scheme:light dark;
  --bg:#f5f4f0;--tile:#fff;--tile2:#eceae4;--ink:#1c1c1e;--dim:#6f6f78;
  --line:rgba(0,0,0,.1);--ok:#14804f;--bad:#c2402e;
  --accent:#1d68c4;--on-accent:#fff;--shadow:0 1px 2px rgba(0,0,0,.06);
  --r:14px;--r-s:10px;--tap:44px;
  --st:env(safe-area-inset-top);--sb:env(safe-area-inset-bottom);
  --sl:env(safe-area-inset-left);--sr:env(safe-area-inset-right)}
@media (prefers-color-scheme:dark){:root{
  --bg:#1c1c1e;--tile:#2c2c2e;--tile2:#3a3a3d;--ink:#f2f2f5;--dim:#9a9aa3;
  --line:rgba(255,255,255,.1);--ok:#5fd39b;--bad:#ff7b74;
  --accent:#6fb7ff;--on-accent:#1c1c1e;--shadow:none}}
```

The manifest `color` is the dark accent. Its light twin, in the same order:

| Dark | Light |
|---|---|
| `#f0ad1f` | `#955d00` |
| `#6fb7ff` | `#1d68c4` |
| `#5fd39b` | `#14804f` |
| `#ff8f7a` | `#b9412b` |
| `#c7a4ff` | `#7a4fd0` |

## Principles

1. **One job per screen.** One primary action, where the thumb reaches. The
   owner uses the app one-handed, outdoors, in the middle of something else.
2. **Content first.** No logo, no title bar chrome, few words. Labels are one
   or two words, buttons are verbs, sentence case, no hint text, no em
   dashes, no exclamation marks. The owner is the only user and already
   knows what the app is.
3. **It feels like an iPhone app, not a web page.** Short tasks open in a
   bottom sheet. A tap shows a pressed state at once; in the web view
   `:active` only fires once the document has a `touchstart` listener, so
   add an empty one. A commit and an error each give a haptic. No hover, no
   confirm dialogs, no zoom on focus, no text selection on controls. A web
   tell breaks the feeling that the phone is doing the work.
4. **A screen uses the height it has.** Content spreads or centers between
   the top and the primary action. A screen that sits in the top half above
   an empty bottom looks unfinished.
5. **The phone rotates freely.** Every screen works in portrait and in
   landscape, where it is about 350pt tall and wide. Rearrange for that
   shape (content beside controls, more columns) so nothing stretches and
   the primary action stays on screen. State survives the rotation.
6. **Everything fits.** The owner types text of any length, numbers grow,
   and the narrowest phone is 320pt wide. Text wraps or ends in an
   ellipsis. Nothing is clipped, nothing widens the page, no row of items
   runs off the side.
7. **Nothing moves under the finger.** When a value, a message or a state
   changes, everything else stays where it was. Room for what comes and
   goes is there from the start. A control that shifts as the owner
   reaches for it gets the wrong tap.
8. **The keyboard takes half the screen.** The field being typed in and the
   button that commits it stay visible while it is open, in a sheet as well
   as on a page.
9. **Text is always readable.** Every piece of text holds 4.5:1 against what
   is behind it, in light and in dark, in every state: secondary, pressed,
   selected, disabled, over decoration. Nothing the owner reads is smaller
   than 14px. The phone is used in sunlight.
10. **Color comes from the tokens.** One accent, for the primary action and
    the current selection. `--ok` and `--bad` mean state and never decorate.
    Color is never the only signal. `--dim` is for secondary facts. Depth is
    a step in surface, not a border.
11. **Targets follow what the screen is for.** Targets are 44pt by default.
    A screen the owner mostly reads (a log, a table, a dense list) may go
    tighter; a control the owner hits mid-task, one-handed, does not.
12. **The shell owns the edges.** Swipes from the left and right edges and
    the shake belong to the shell, so no drag or swipe of the app's own
    starts within 24px of a side. The notch and the home indicator cover
    the safe areas: pad for them, and let the background run under them.
13. **Mistakes are cheap.** A destructive action takes two taps or offers
    undo for a few seconds. What the owner typed survives an error.
14. **Motion has a reason and ends.** A transition is short and runs on
    transform and opacity. Longer motion marks a moment (a win, a finish,
    playback), not a resting screen. All of it stops under
    `prefers-reduced-motion`.
15. **Decoration is welcome and carries no meaning.** Glows, gradients, an
    illustration, a celebration: built from the app's own colors, each with
    a light and a dark value, behind the content. An app may have its own
    accent and its own look when the subject calls for one.
16. **The screen tells the truth.** An empty screen says what goes here and
    offers the button that adds it. Loading keeps the last content. An error
    says what happened, in place, with a retry. Offline is normal: save
    first, with `store.write` or `store.append` under the app's folder
    (every app shares one origin, so not `localStorage`), and never wait on
    the network.

## Before finishing

Go through every screen and every state of each screen at 320 by 568, 390
by 844 and 844 by 390, in light and in dark. Measure in a browser when you
have one; otherwise work it out from your CSS, value by value. For each:

- The longest text the owner could type, and the largest number, are in
  place. Does anything clip, overflow or widen the page?
- Is the primary action on screen without scrolling?
- With the bottom 340pt covered by the keyboard, are the focused field and
  the button that commits it visible?
- Compute the contrast of every text color against what is behind it,
  including secondary, pressed, selected and disabled text. Is each 4.5:1?
- Is any text under 14px, or any input under 16px?
- Change the state (a value updates, a message appears, an item is picked).
  Did anything else change position?
- Is every control 44pt, or is this a screen the owner reads?
- Does any drag start within 24px of a side?
- In landscape, is the screen rearranged, or only squeezed?
- With no data, and with a long list, is the screen still right?
