# Changelog

One file per entry, one entry per session that changed yolo. Sorted by name
descending, the newest day comes first.

A session that changed one app writes its entry in that app's folder,
`apps/<name>/changelog/`, in the same format. This folder holds the
platform's entries. The reader below lists both.

## Reading

```sh
node scripts/changelog.mjs                   # date, title, file, newest first
node scripts/changelog.mjs --since 2026-09-01
node scripts/changelog.mjs --full --last 5   # the five newest, in full
```

Entries are decisions and the causes of bugs, not a record of the diff. A
"considered and declined" line is a settled decision.

## Writing

Add one file per session, before the session ends:

- Name: `YYYY-MM-DD-<slug>.md`. Today's date, then the title as lowercase
  `a-z0-9` words joined by single hyphens; the slug is 60 characters or fewer.
- Line 1: `# YYYY-MM-DD — <title>`, the same date as the filename, an em dash
  between. Line 2 blank. Then the body.
- One entry per file. A second `# ` line outside a code fence fails the test.
- Content: what changed and why, the pitfalls the next agent would hit, the
  alternatives considered and declined.
- Old entries are deleted from time to time; git history keeps them. An entry
  with a `## Breaking` section stays until an export has carried it.
- Never edit another session's file to add to it.

`test/changelog.test.mjs` parses every file, here and under each app, with
`scripts/changelog.mjs`.

## Breaking changes

A change is breaking when an app or a setup that worked on the last export
stops working, or stops passing, on this one: an app check that an existing
app now fails (a new scan rule, a new stylesheet rule), a bridge method or
a manifest field an app relies on that changes or goes, a config key or a
setup step an owner has to act on. Such a change lands with its warning.
Its entry here has one more section, headed exactly

```
## Breaking
```

and then, written to an owner and naming nothing only this repo has:

1. A first line that is the note's heading in the public file, a few words
   on what changes ("Apps must declare the bridges they use"). The entry's
   own title is not used; it was written for this repo.
2. What stops working, and for which apps or setups, in a sentence or two.
3. How to see what is affected: `npm run check-apps` for an app rule.
4. The way out, on a line that starts `Fix:`. For an app it is what to ask
   for in the launcher, in the words `npm run check-apps` prints
   (`Bring <app> up to the current app rules`); otherwise the command to
   run, or what a build does on its own.

The section runs to the next `## ` heading or the end of the file. The
entries stay in this repo. `scripts/export.mjs` copies the sections of the
entries added since the last export into `UPDATING.md` in the public tree,
under that export's sha, and `npm run update` prints the sections between
an owner's export and the new one before it asks to go on. The export
prints each section it collected in full, to be read before the commit,
and stops when one holds something private: a home path or user name, a
tailnet host, a value from `yolo.config.json`, the name of a file under
`private/` or of an app under `apps/`, a session name, a commit sha other
than the export's own, an ip address, a bundle id or launchd label, a url
that is not the public repo's or localhost. It says which entry, which
kind and which line of the note as it printed it, never the value. The
scan leans to refusing, and an ordinary word can trip it (an app named
like a common word): reword the note, or pass `--allow-note <entry>`
after reading it. It also stops when it cannot tell which export came
last (`--since <sha>` names it, `--no-notes` leaves the file alone),
since notes that are not collected never reach anyone. A heading that
is nearly this one ("## Breaking changes", "## breaking") fails the test:
the export would pass it over and the change would ship unannounced.
