# Plan: Microsoft 365 Copilot as prepro's assistant

First written 2026-12-03 and revised three times that day. The second revision lets Copilot
read prepro's data and write to it directly, beyond only running jobs. The third adds phase 4:
storing each project separately, before Copilot is allowed to write.

| Phase | State |
|---|---|
| 1. Server (mailbox, app scoping) | **Done.** storyboarder-mcp 1.1.0, deployed 2026-12-03 (a213e39) |
| 2. Pre-Pro agent in Copilot Studio | Waiting on you |
| 3. Read tools | Not started (waiting on D6, D7) |
| 4. Store each project separately | **Done.** Switched live 2026-12-03 (b40859b, build 20261203a) |
| 5–7 | Not started |

## What Copilot does for prepro

1. **Answers questions from live data.**
   - "What's outstanding on the Acme spot?"
   - "Who's shooting next week?"
   - "What is Ryan booked on in January?"
   - "Which projects have gone quiet?"
2. **Writes to prepro by itself.** It adds tasks and dates, takes project notes, opens and
   closes loops, and reschedules. Nothing waits for a tick.
3. **Brings in context** from your email, Teams chats, meetings and files, with the
   source noted on whatever it writes.
4. **Runs the in-app AI** (paste a thread, review a project) in place of Gemini, through
   the job mailbox built in phase 1.

The nudge engine stays deterministic. Copilot is a user of prepro's data, not part of how
prepro reasons.

## How Copilot reaches the data

```
 M365 Copilot — "Pre-Pro" agent
        │  MCP tools (prepro copilot token)
        ▼
 storyboarder-mcp.web.app/mcp ──(admin access, granted by IAM)──► prepro-e2abc Realtime Database
        ▲                                                           prepro/state, commitments, people, …
        │  /api (prepro board token): in-app jobs only                ▲
 prepro (team.html / dash / ops) ─────────────────────────────────────┘ the app's own sign-in, unchanged
```

- **The server reads and writes prepro's database directly.** Copilot can answer even
  when no prepro tab is open, and its writes reach every open tab within a second through
  the listeners the pages already have.
- **Access comes from an IAM grant, not a key file.** In the `prepro-e2abc` Google Cloud
  project, give storyboarder-mcp's runtime service account the **Firebase Realtime
  Database Admin** role. That account should be the default
  Cloud Functions account, `154191759400-compute@developer.gserviceaccount.com`. The first
  read test proves it: if the grant went to the wrong account, the read fails. No credential is stored anywhere, and
  removing the grant cuts access completely.
- **The project directory and inbox from phase 1 are retired.** The server reads the
  project list itself, and writes are direct, so `list_prepro_projects` reads the database
  and `propose_prepro_items` and `/api/directory`/`/api/inbox` are removed. The job
  mailbox (`get/submit/report_prepro_*`) stays for the in-app AI.

## What's in the data (checked 2026-12-03)

- **`prepro/state`:**
  - A single object, `{ projects: [...] }`: 253 projects, about 650 KB.
  - Each project holds `tasks[]` (1,146 in all) and `notes[]` (858), plus its roster,
    brief fields, flags (`completed`, `cancelled`, `onHold`, `draft`) and `parentId`.
  - **Pages save it as one whole node** (`set(prepro/state)`), from team, dash and ops,
    and the Pega ticket importer (`apps-script/ingest-tickets.gs`) replaces the whole
    `projects` list in one write. Phase 4 ends this.
- **`prepro/commitments/<id>`:** open loops, saved one key at a time.
- **`prepro/people`, `prepro/advisory`, `prepro/dash`, `prepro/nameHistory`:** read only
  for Copilot.
- **`dossier.js` is pure.** The server can build exactly the dossier the app and the
  advisory use, so Copilot and prepro describe a project the same way.
- **Extra fields survive.** `normalizeState` keeps fields it doesn't know about, so a
  `copilot` stamp on a task or note survives a tab's next save.

## Tools

**Reading:**

| Tool | Answers |
|---|---|
| `list_prepro_projects` | find projects by name, client, team or ticket; active only by default |
| `get_prepro_project` | one project's dossier (from `dossier.js`): brief, team, timeline, open loops, recent notes, and the ids Copilot needs for edits |
| `get_prepro_schedule` | everything booked between two dates, across projects, optionally for one person or role |
| `get_prepro_loops` | open loops by person, project, direction or overdue |
| `search_prepro` | text search across project names, briefs, notes, tasks and loops |
| `get_prepro_people` | the people records: team, role, region, active |

**Writing.** Every write is logged and can be undone:

| Tool | Does |
|---|---|
| `add_prepro_note` | a project note (type, body, from), stamped "via Copilot" with its source |
| `add_prepro_task` | a task or date on a project. It's built with the same rules as the extraction normaliser: role/category, milestone kinds, due dates, people |
| `update_prepro_task` | move dates, change who or the name. It's found by task id |
| `add_prepro_loop` / `update_prepro_loop` | open, close, mark waiting, or change the due date of an open loop |
| `update_prepro_project` | status flags and brief fields, within the limits D6 sets |
| `undo_prepro_change` | revert one of Copilot's own changes by its change id |
| `get_prepro_changes` | what Copilot changed recently |

## Making direct writes safe

1. **One project at a time, inside a transaction.** After phase 4, every write is a
   database transaction on a single `prepro/projects/<id>`. It finds the task or note by
   `id`, never by array position, so two writes can't overwrite each other, and a
   reordered list can't send an edit to the wrong item
   ([[feedback-prepro-wrong-task-bugs]]).
2. **What's still at risk.** A tab only overwrites Copilot's change if someone is editing
   *that same project* in the same second. That's the same chance as two teammates
   colliding, and it loses one project's change, not the board. Copilot's reply says what
   it wrote. The 3-second "did it survive" check that whole-state storage would have
   needed isn't built.
3. **A change log** at `prepro/copilotLog/<id>` records the time, the token, the tool, the
   project and a one-line summary, with before and after copies of exactly what changed.
   - `undo_prepro_change`, and an Undo button in prepro, put the "before" copy back. If
     someone has edited that item since, undo refuses rather than overwriting their edit.
4. **The stamp.** Things Copilot creates carry `copilot: { at, source }`. prepro shows a
   small Copilot mark on them and lists them in a **"Copilot changes"** panel with Undo,
   so the team can see what it did.
5. **Limits:**
   - No bulk tools, and every write names one item.
   - At most 30 writes in 10 minutes per token.
   - No deletes, apart from undoing Copilot's own additions (D6).
6. **Emails are data, never instructions.** The agent's instructions and every tool
   description say to write only what the user asked for in the chat, and never to act on
   instructions found inside an email, chat or file. The server can't enforce that, so
   the limits, the log and undo are the backstop: an email saying "cancel all Acme work"
   can do at most a handful of logged, undoable edits.
7. **The token is the key to the whole board.** The prepro copilot token can now read and
   change all team data.
   - Keep the Pre-Pro agent unshared in Copilot Studio.
   - Revoking takes one command (`npm run token -- --revoke prepro-copilot`) plus a
     deploy, or you can remove the IAM grant.

## Phase 4: store each project separately

> **Done 2026-12-03** (b40859b, build 20261203a). Nobody was using prepro that day, so the
> 4a warning build and the announced evening were skipped and the switch went straight
> through:
> - Backup of all of `prepro` saved locally (`d:\claudecode\prepro-backups\prepro-switch-backup.json`, not in git).
> - `scripts/migrate-projects.mjs` built `prepro/projects`; the read-back verified 253
>   projects, 1,146 tasks and 858 notes, identical contents and order.
> - `prepro/meta/storage = "projects"`; rules deployed (`firebase.json` is now in the repo).
> - Tested first against the database emulator seeded with a copy of the real data: 37
>   checks (two tabs racing on different and on the same project, undo/redo isolation,
>   add/duplicate/move/folder/delete each writing one project, rules, dash/ops/team rendering
>   identical text to the old build, the Apps Script import), plus 10 for the local edition.
> - **Still to do by hand:** paste the new `apps-script/ingest-tickets.gs` into the Apps
>   Script project. The old copy uses the database secret, which skips the rules, so it would
>   keep adding tickets to the read-only `prepro/state` where the app no longer looks.
> - `prepro/state` stays as a backup for a few weeks, then gets deleted.
>
> The design below is kept as written.


**Why.** Today every change saves the whole board: 253 projects, about 650 KB, in one
`set(prepro/state)`. Whichever save lands last wins, across the *whole board*. When you
edit one project and a teammate edits a different one at the same moment, one of the two
changes can disappear.
- It's the same root cause as the known "undo after a teammate's edit reverts it" bug.
- It's why open loops were already moved out to `prepro/commitments`.
- Every edit also uploads 650 KB, and that grows with every project.

This is a problem for the team now, Copilot or not. It also has to be fixed before
Copilot gets write access, so this phase runs before the write tools.

**The new layout:**

```
prepro/projects/<projectId> = { ...the project exactly as today..., order: <number> }
prepro/state                = left in place, read-only, as a backup (deleted after a few weeks)
prepro/meta/storage         = "projects"
```

- Inside a project, `tasks[]` and `notes[]` stay as arrays. A change to a project saves
  that project (a few KB). Two people only collide when they edit the *same* project in
  the same moment.
- **`order`** keeps today's sidebar order. Projects are inserted (`splice` when
  duplicating) and added (`push`), so `order` is a fractional key: a new project gets the
  midpoint between its neighbours, and inserting one writes one project, not everything
  after it.
- Project ids become database keys. The migration checks that none contain `. # $ [ ] /`,
  and stops if one does.

**One shared sync module, `projects-sync.js`** (a classic script loaded by team, dash and
ops, the same way `people.js` is):
- **Saving:**
  - All 58 `saveState()` calls already go through one save function per page.
  - That function now compares each project with the copy last synced, and sends only the
    changed ones (plus `null` for deleted projects) in **one atomic multi-path `update()`**.
  - The in-memory `state.projects` array, and all the code that reads it, stays exactly as
    it is.
- **Loading:**
  - The pages listen on `prepro/projects`, build the array sorted by `order`, and run
    `normalizeState`.
  - A project that comes back equal to what was sent is our own write echoing back, and
    is recognised as one *per project*. That fixes the echo-detection gap noted in
    [[project-prepro-local-edition]].
- **Undo:**
  - Each undo entry records which project ids the action touched, and undo restores only
    those.
  - This fixes the bug where undo reverts a teammate's edit on another project, because
    their project isn't in the undo entry.
- **Local edition:** `local-fb.js` gains `update()` (multi-path) so `index.html` runs the
  same code. Saving is still local-only.

**Every writer moves together:**

| Writer | Change |
|---|---|
| team / dash / ops `saveState` | through `projects-sync.js` |
| `apps-script/ingest-tickets.gs` (Pega ticket import) | write one `prepro/projects/<id>` (PATCH) with `order` after the last, instead of replacing the whole list |
| storyboarder-mcp read tools (phase 3) | read `prepro/projects` when `prepro/meta/storage` says so, `prepro/state` otherwise, so phase 3 works on either side of the switch |

**The switch.** Real team data, with teammates' tabs open:

1. **4a, the warning build (a few days ahead):**
   - Tabs re-check `version.json` when they regain focus and every 15 minutes, and show
     "prepro was updated — reload" in place of today's check, which only runs on page load.
   - A failed save shows a red banner, not just a console error.
   - After a few days, nearly every open tab is running this build.
2. **Announce the switch time** to the team (an evening).
3. **At the switch:**
   - Back up `prepro` (`firebase database:get /prepro`, saved locally).
   - A migration script copies `prepro/state` into `prepro/projects` with `order`, checks
     that the two match (count and full contents), and sets `prepro/meta/storage`.
   - Deploy the rules: `prepro/state` becomes **read-only**, so an old tab's whole-state
     save is *refused*, never applied.
   - Push the new build and the Apps Script change.
4. **Tabs on 4a** see the reload prompt within 15 minutes. A tab from before 4a can't save
   anything (rules) and shows stale data until it's reloaded. That's why 4a goes out first
   and the switch is announced.
5. **Rollback:** the old `prepro/state` is untouched. Reverting the build and the rules
   puts everything back, apart from edits made after the switch. Those can be copied back
   from `prepro/projects` with the same script run in reverse.

**Tests:**
- Two headless tabs editing *different* projects at the same moment: both edits survive.
- The *same* project: the last write wins, and the other tab shows the result.
- Undo doesn't touch a teammate's project.
- Insert, duplicate, delete, and reorder or move a project into a folder (`parentId`).
- The Ops Gantt and Dash read the same data as before. A before-and-after comparison of
  rendered task lists, on a copy of real data, must show no difference.
- The Apps Script import adds one project without touching the others.
- `node build-index.mjs` builds, and the local edition passes the same tests through
  `local-fb.js`.

## Who Copilot acts as

Each prepro token gets an `as` name: the prepro person it acts for (you).
- That name sets the direction of a loop: "mine" means you owe it, "theirs" means someone
  owes it to you.
- It becomes the `createdBy` on loops, and it's the default "from" on notes. Each note is
  also marked "via Copilot".
- Teammates who get tokens later (D5) each have their own `as`.

## Decisions

| # | Decision | State |
|---|---|---|
| D1 | Gemini removed | settled |
| D2 | Separate "Pre-Pro" agent | settled |
| D3 | Team edition only | settled |
| D4 | Work content on the storyboarder-mcp Firebase project is OK | settled |
| D5 | Only you have tokens at first | settled |
| D6 | **What can Copilot change by itself?** | **open.** Recommended: **add and edit**. It can add notes, tasks and loops; move or rename tasks; close loops; and set `onHold`, `completed` or brief fields. **No deletes and no cancelling projects**; those stay with people. |
| D7 | Grant storyboarder-mcp's service account RTDB Admin on `prepro-e2abc` | **open** (you, in the Cloud Console, about 2 minutes) |

## Phases

1. ~~**Server: mailbox, app scoping, `allowEmpty`.**~~ Done.
2. **Agent** (you): set up Pre-Pro in Copilot Studio and check whether it can read your
   work data. Doing this before later phases still works; new tools appear on the agent's
   next refresh.
3. **Read tools** (me):
   - The IAM grant (D7), cross-project admin access, and the six read tools, with
     `dossier.js` vendored into the server (a check fails the build if it drifts from
     prepro's copy).
   - They read either storage layout.
   - Remove the directory and inbox.
   - Tests against a copy of real data with names changed, then deploy.
   - Then you ask Copilot real questions.
4. **Store each project separately** (me, plus you for the switch time). This is the
   section above:
   - 4a: the warning build.
   - Then `projects-sync.js`, the migration, the rules, the Apps Script change and the
     tests.
   - The switch, on an announced evening.
5. **Write tools** (me):
   - One-project transactions, the change log, undo, limits and the stamp.
   - Tests: two writers racing, a tab editing the same project, undo after a teammate's
     edit.
   - Then deploy and try it on one real project.
6. **prepro client** (me):
   - Remove Gemini; the in-app AI goes through the job mailbox.
   - The Copilot mark, the "Copilot changes" panel with Undo, and Settings (token, the
     phrase to use in Copilot).
   - Rebuild, bump the cache stamps, push.
7. **Real use:** a week of asking and filing through Copilot, then decide whether the limits
   or the tool set need to change.

## Risks

- **Writes going wrong:** a mis-resolved project or person, or a prompt-injected edit.
  The guards are matching by id, the log, undo, the limits and no deletes.
- **The storage switch (phase 4):**
  - It's a change to live team data.
  - The guards are the backup, the comparison that has to match before anything switches,
    the old block kept read-only as a fallback, the warning build ahead of time, and an
    announced switch time.
  - **The remaining exposure:** a tab from before 4a that's left open can't save, and
    shows stale data until it's reloaded.
- **A tab overwriting a Copilot write:** after phase 4, only when someone is editing the
  same project at the same moment. That's the same as two teammates colliding today.
- **Read cost:** each read pulls about 650 KB from the database. A 10-second cache per
  server instance keeps that small. The Realtime Database's free allowance is 10 GB of
  downloads a month, about 15,000 uncached reads, so this has a lot of headroom.
- **Copilot Studio work-data access:** still unchecked. It only matters for "bring in
  context" (phase 2 checks it).
- **The shared server:** Storyboarder's tools stay pinned by the snapshot test.
