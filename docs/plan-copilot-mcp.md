# Plan: Microsoft 365 Copilot as prepro's AI

Written 2026-12-03, and revised the same day with your decisions. Nothing below is built
yet.

## What this is for

Copilot is prepro's assistant for three jobs. It doesn't write storyboards.

1. **Put tasks into projects.** It turns a thread, a meeting or a sentence typed in Copilot
   into proposed open loops and calendar items on the right project.
2. **Take notes.** It records what a thread or meeting says as a project note: update,
   delay, decision, feedback and so on.
3. **Bring in context.** Copilot can see your Outlook, Teams chats, meetings and files,
   which prepro can't. It can add what it finds there to a project, with the source shown.

**The rule from the intelligence plan still holds:** the nudge engine stays deterministic,
and nothing Copilot returns is written to a project until a person ticks it.

## Why the mailbox

The work network blocks Gemini, and M365 Copilot has no API a web page can call. It *can*
call MCP tools. Storyboarder solved this on 2026-12-01 with a job mailbox on Firebase:
`d:\claudecode\storyboarder-mcp`, live at `https://storyboarder-mcp.web.app`. prepro will
use that same server, and the "storyboarder" in the name is only historical. prepro gets
its own tokens, its own tools, its own wording and its own Copilot agent. It never sees
storyboard jobs, and Storyboarder never sees prepro's.

```
 prepro (team.html / dash / ops)                       M365 Copilot — "Pre-Pro" agent
   │  A. page asks: "read this thread",           ▲      you: "do my prepro jobs"
   │     "review this project"                    │      you: "add a task to the Acme spot…"
   ▼                                              │      you: "note today's Acme call"
 storyboarder-mcp.web.app  ── /api (board token) ─┴─ /mcp (copilot token, app = prepro)
   │  jobs      : page → Copilot → page
   │  inbox     : Copilot → page          (B. Copilot starts it)
   │  directory : page → Copilot          (project names/ids, so Copilot files to the right one)
   ▼
 prepro shows every answer in the usual tick-to-accept list
```

## Decisions (settled 2026-12-03)

| # | Decision |
|---|---|
| D1 | **Gemini is removed** completely: client, model registry, quota and key UI. Copilot is the only AI. |
| D2 | **A separate Copilot Studio agent, "Pre-Pro",** with its own copilot token. The Storyboarder agent isn't touched. |
| D3 | **Team edition only.** The local edition (`index.html`) has no AI after this. |
| D4 | **Work content on the personal Firebase project is OK:** pasted threads, dossiers, the project directory and Copilot's proposals. Everything is deleted when collected or when it expires, and text is never logged. |
| D5 | **Only you have tokens at first.** Teammates see reviews through the shared `prepro/advisory` cache. |

## A. Jobs prepro starts (what extraction and advisory do today)

Every model call already goes through `ppCallLLM` / `ppCallLLMJson` in `prepro-llm.js`, and
it has two callers in `prepro-ai.js`:

| Caller | Job | Schema |
|---|---|---|
| `ppReadThread` | thread → loops, note, schedule | `PP_EXTRACT_SCHEMA` |
| `ppRunAdvisory` | dossier → health, risks, proposed loops | `PP_ADVISORY_SCHEMA` |
| `ppTestConnection` | Settings → test | `{ ok }` |

`ppCallLLM` becomes the Copilot client, so both callers and their `ppNormalize*`
post-processing keep working. What changes:

- **Answers take minutes.** You have to switch to Copilot and say "do my prepro jobs". The
  spinner becomes a banner with that phrase and **Cancel**. There's no client timeout. The
  server already drops jobs that no open tab has polled for 90 s.
- **No JSON repair pass.** The server parses answers tolerantly and refuses ones with keys
  missing, so a second "repair" round trip through Copilot would be wasted.
- **Empty lists are allowed.** The server's `missingKeys()` currently treats `[]` as
  missing. "Nothing actionable in this thread" is a correct empty `commitments` /
  `schedule`, and advisory's `risks` / `proposed` can correctly be empty too. Jobs will
  carry `allowEmpty`.
- **Context from M365.** Job instructions let Copilot add items it finds in your mail,
  Teams or meetings about the same project. Each such item carries a `source` (for
  example "email from Dana, 2 Dec, 'Acme v3 notes'"). Wherever a normaliser checks a
  `quote` against the pasted text, an M365 item is checked against its `source` instead.
  The accept list labels it **"found by Copilot"** so it can't be mistaken for something
  in your paste.

## B. Work Copilot starts (new)

This is where "put tasks in projects, take notes" really pays off: you don't have to be
in prepro. In Copilot you say *"add to the Acme spot: Dana owes us the logo files by
Friday"* or *"take notes on my 2pm Acme call into prepro"*, and they turn up in prepro as
proposals.

- **Directory.** While prepro is open, it uploads a small project directory: id, name,
  client, team names, active or not. That's enough for Copilot to pick the right project
  or ask you which one. There are no tasks or notes in it. It's refreshed when it changes
  and kept until the next upload. Nothing reads `prepro/` from the server, so the
  Firebase rules stay as they are.
- **Inbox.** Copilot calls `propose_prepro_items` with a project id and the same shape as
  extraction (commitments, note, schedule, each with its quote or source).
  - The server stores the proposal until prepro collects it, for up to **7 days** (not
    the job limit of 24 h, because prepro may be closed).
  - prepro shows the inbox count on the project and in a header pill.
  - Opening it gives the usual tick-to-accept list, run through the same `ppNormalize*`
    functions.
- **Reading context back (optional, phase 5).** `get_prepro_project` would return a
  project's dossier, so you could ask Copilot "what's outstanding on Acme?". That means
  uploading dossiers as well. Leave it out until A and B prove useful.

## Server changes (storyboarder-mcp, local git)

1. **Per-token `app`:**
   - Tokens are minted with `npm run token -- <name> <board|copilot> [owner] [app]`; the
     default app is `storyboarder`.
   - Jobs, inbox and directory are scoped by owner **and** app.
   - `/mcp` takes its server instructions, tool list and wording from a per-app table. The
     storyboarder entry is today's text, byte for byte.
2. **prepro tools:**

   | Tool | Copilot uses it to |
   |---|---|
   | `get_prepro_jobs` | fetch jobs prepro queued (read a thread, review a project) |
   | `submit_prepro_result` | answer one, with key checks that honour `allowEmpty` |
   | `report_prepro_problem` | give up on one, with a reason prepro shows |
   | `list_prepro_projects` | read the directory, to file things to the right project |
   | `propose_prepro_items` | put tasks, notes and dates in a project's inbox |

   The agent's instructions are about producing a project, not about storyboards. They
   cover:
   - do every waiting job;
   - propose and never claim to have filed anything (you accept in prepro);
   - always give a source for anything found in M365;
   - ask which project when the name is ambiguous.
3. **`/api` additions for prepro:**
   - `PUT /api/directory`
   - `GET /api/inbox`
   - `DELETE /api/inbox?ids=`
   - `allowEmpty` on `POST /api/jobs`
4. **Size:**
   - A 100 KB extraction prompt has to fit in one Copilot Studio tool result; measure it in
     phase 1.
   - If it doesn't fit, the prepro table hands out less per call, and `PP_PASTE_MAX` drops
     to match.
5. **Tests:**
   - App scoping: prepro tokens can't see storyboarder jobs, and the reverse.
   - `allowEmpty`.
   - The inbox: written by Copilot, collected and deleted by the page, expired after 7 days.
   - A snapshot test that storyboarder's `tools/list` and instructions are unchanged.

## prepro changes (branch `testing`)

1. **Remove Gemini:**
   - Delete `ppCallGemini`, the model registry, the quota, usage and fall-through chain
     code, and `gemini-models.json`.
   - Remove the Settings key, model and usage UI.
   - Remove the "Gemini client" comment blocks in team, dash and ops.
   - Delete the old localStorage keys (`prepro.llm.v1`, `prepro.llm.usage.v1`) once on
     load, so a stale API key doesn't stay on anyone's machine.
2. **`prepro-llm.js` becomes the Copilot client.** It's ported from
   `storyboarder/js/copilotjobs.js` as a classic script, without the `SB` namespace.
   - **Config:** `prepro.copilot.v1` (url, board token) through `LS()`. It never goes into
     `prepro/`.
   - **Jobs:** queue, a short collect window, polling (4 s while visible, 20 s while
     hidden), Cancel, and DELETE after collecting.
   - **Inbox and directory:** poll the inbox while open, and re-upload the directory when
     projects change (debounced).
   - **Errors:** "The Copilot mailbox could not be reached", or the reason Copilot gave.
     The word "Gemini" is never shown.
   - **`ppLlmConfigured()`:** true only in the team edition with a token set, and always
     false when `PREPRO_LOCAL`. The local edition keeps loading `prepro-ai.js` (team code
     calls into it), but every AI entry point stays hidden.
3. **`prepro-ai.js`:**
   - Pass `allowEmpty` on every job.
   - Use provider-neutral messages.
   - Set `model: 'copilot'` on advisory records.
   - Add `source` handling in the extraction normalisers.
   - Add an `ppAcceptInbox` path that reuses the extraction normalisers.
4. **Settings → AI (team.html):**
   - Server URL (prefilled) and board token.
   - **Test connection:** queues a real job, says "now ask Copilot", and passes when the
     answer comes back.
   - The phrase to use in Copilot.
5. **UI:**
   - The waiting banner, with Cancel, in team, dash and ops.
   - The inbox pill and per-project badge.
   - The paste box stays editable while it waits, and an answer arriving never takes focus
     ([[never-steal-the-caret]]).
6. **Ship:**
   - Bump `PREPRO_BUILD`, `version.json` and every `?v=`.
   - Run `node build-index.mjs`.
   - Add a What's New entry ("AI now runs through Microsoft 365 Copilot; Gemini is gone").
   - Mark the Gemini sections of `plan-project-intelligence.md` as superseded.
   - Commit and push.

## Copilot Studio setup (you, about 10 minutes, at work)

1. Create a new agent called **"Pre-Pro"**. I'll write its instructions from the server's
   prepro table.
2. Tools → Add → **Model Context Protocol**:
   - URL: `https://storyboarder-mcp.web.app/mcp`
   - Auth: API key, header `x-api-key`, the bare prepro copilot token (the same as
     Storyboarder).
3. **Check that it can use your work data.** Ask it "summarise my last emails about
   \<a real project\>".
   - If it can, M365 context (A) and meeting notes (B) work.
   - If it can't, enable the agent's work-content/Graph grounding in Copilot Studio, or
     ask IT.
   - Without that grounding, Copilot only works from what prepro or you give it.
4. Publish to M365 Copilot / Teams. Then ask **"any prepro jobs?"** (it should report none)
   and **"list my prepro projects"** (it should list them once prepro has been opened).

## Phases

1. **Server** (me): app scoping, prepro tools, `allowEmpty`, inbox and directory, tests,
   deploy, mint tokens, then a round trip with `curl` + MCP Inspector, including the size
   measurement.
2. **Agent** (you, guided): the setup above, including the work-data check.
3. **prepro A** (me): remove Gemini, add the Copilot client, Settings and the waiting
   banner, and point extraction and advisory at Copilot. Then tests, the headless smoke
   test, build and push. AI at home ends here, as decided.
4. **First real use:**
   - Paste one real thread and run one advisory.
   - Judge whether Copilot's loops and notes are good enough. The normalisers catch shape,
     not judgment.
5. **prepro B** (me): directory upload, inbox, "found by Copilot" labelling, and M365
   sources. Then try "add a task to …" and "take notes on my 2pm call" from Copilot for
   real.
6. **Optional:** `get_prepro_project` (Copilot reads a dossier), if you want to ask Copilot
   about a project's state.

## Risks

- **Work-data grounding** (phase 2): the "bring in context" goal depends on it. It's
  checked before B is built.
- **Tool result size** for large pastes: measured in phase 1.
- **Shared server:** a prepro deploy could break Storyboarder. The snapshot test and the
  "default app = storyboarder" rule guard against that.
- **Copilot invents things:** it may file a guess as fact. The required `source` field,
  the "found by Copilot" label and tick-to-accept are the guard. Nothing is written
  without a person.
