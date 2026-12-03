# Plan: Microsoft 365 Copilot as prepro's AI, through the storyboarder-mcp mailbox

Written 2026-12-03. Nothing below is built yet.

## Why

The work network blocks `generativelanguage.googleapis.com`, so prepro's two AI
features don't work at work. Those features are extraction (paste a thread, get proposed
loops, a note and calendar items) and advisory (read a dossier, say what's slipping).
Storyboarder hit the same wall and solved it on 2026-12-01 with **storyboarder-mcp**
(`d:\claudecode\storyboarder-mcp`, live at `https://storyboarder-mcp.web.app`). That
server is a job mailbox: the page posts text jobs over `/api`, and an M365 Copilot agent
built in Copilot Studio picks them up over `/mcp`, writes the answers and submits them.
The page then polls for the answers. It has been working in real use from Copilot Studio
since 2026-12-01.

This plan puts prepro on that same server. **Copilot replaces Gemini as the writer. The
deterministic nudge engine, the normalisers and the "a human ticks to accept" rule stay
exactly as they are.**

## How it fits prepro

prepro already has a single seam. Every model call goes through `ppCallLLM` /
`ppCallLLMJson` in `prepro-llm.js`, and only two callers use it, both in `prepro-ai.js`:

| Caller | Job | Schema |
|---|---|---|
| `ppReadThread` | extraction | `PP_EXTRACT_SCHEMA` (commitments, note, schedule) |
| `ppRunAdvisory` | advisory | `PP_ADVISORY_SCHEMA` (health, summary, risks, proposed) |
| `ppTestConnection` | Settings → test | `{ ok, model }` |

A `copilot` provider behind `ppCallLLM` therefore covers everything. Both callers already
run `ppNormalize*` on the answer, so Copilot's output is held to the same rules as
Gemini's.

## What's different from Storyboarder, and what that changes

1. **Answers take minutes, not seconds.** With Gemini, extraction is "paste → spinner →
   proposals". With Copilot it becomes "paste → *waiting for Copilot* → you switch to
   Copilot and say the phrase → proposals". So:
   - The pending state needs its own UI: a banner that says what to type in Copilot and
     has a Cancel button. A bare spinner won't do.
   - `PP_LLM_TIMEOUT_MS` and advisory's 120 s timeout don't apply. The job lives as long
     as the tab is open. The server already drops jobs no tab has polled for 90 s.
2. **No repair pass.** `ppCallLLMJson` retries a bad parse with a second "repair the
   JSON" call. On Copilot that would be a second manual round trip. The server already
   parses tolerantly and refuses answers with missing keys, so the copilot path returns the
   result object directly and skips the repair.
3. **Empty arrays are valid prepro answers, but the server rejects them.**
   `missingKeys()` in `core.js` counts `[]` as missing. Extraction requires `commitments`
   and `schedule`, and "nothing in this thread" is a correct `[]`. Advisory's `risks` and
   `proposed` have the same problem. As things stand, Copilot would be told its correct
   answer is wrong. **Server change:** a job can say a key only needs to be present, not
   non-empty. The cleanest version is for the page to send `allowEmpty: [...]` with the
   job.
4. **Quota machinery doesn't apply.** There's no daily budget, no model chain and no 429.
   With Copilot selected:
   - `ppChainSpent()` returns false.
   - The usage table in Settings is hidden.
   - The advisory record's `model` reads `copilot`.
5. **The vocabulary is wrong.** The tools are named `get_storyboard_jobs` etc., and the
   instructions talk about storyboard prompts. If prepro jobs came through them, Copilot
   would be told it was writing storyboard prompts. **Server change:** each token gets an
   `app` (`storyboarder` by default, or `prepro`), and `/mcp` serves tool names,
   descriptions and server instructions for that app. For prepro that means
   `get_prepro_jobs`, `submit_prepro_result`, `report_prepro_problem`, and the phrase
   "do my prepro jobs". **Storyboarder's tokens keep exactly the behaviour they have now.**
   Its agent is working, so this change must not touch it.
6. **The content is more sensitive.** Storyboarder sends shot descriptions. prepro sends
   pasted email threads and meeting notes with names, dates and client details. The data
   path is the same: Firestore on your personal Firebase project, deleted on delivery or
   within 24 h at most, prompt text never logged. It's still work email passing through a
   personal cloud project, so this needs an explicit yes from you (decision D4).

## Decisions

| # | Question | Recommendation |
|---|---|---|
| D1 | Remove Gemini, or keep it as a second provider? | **Keep it** as a choice in Settings, as Storyboarder did. It costs nothing, it works at home, and it's already tested. The writer picker defaults to Copilot once a token is set. |
| D2 | One Copilot agent for both apps, or one each? | **One each.** Add a "Pre-Pro" agent with its own copilot token (`app: prepro`). The Storyboarder agent isn't touched, each agent's instructions stay focused, and either one can be revoked alone. |
| D3 | Offer Copilot in the local edition (`index.html`) too? | **Team edition only** (in a `@team` block or behind `TEAM_EDITION`). Copilot is the work route, the local edition promises "data never leaves the browser", and it keeps Gemini as it is. |
| D4 | Are pasted work emails OK on the personal Firebase project? | Your call. If not, the paste-mode fallback below needs no server at all. |
| D5 | Who on the team gets a token? | **Just you at first.** Tokens are per person: each person needs a board token plus their own Copilot Studio agent. The shared `prepro/advisory` cache still covers teammates, as it did with Gemini keys. |

## Server changes (storyboarder-mcp, local git)

1. **Per-token `app`:**
   - `npm run token -- <name> <board|copilot> [owner] [app]`; the default app is
     `storyboarder`.
   - Jobs are scoped by owner **and** app, so a prepro Copilot never sees storyboard jobs,
     and the reverse.
   - `/mcp` picks tool names, descriptions and `INSTRUCTIONS` from a per-app table. The
     storyboarder entry is today's text, byte for byte.
2. **`allowEmpty`:** each job can list keys for which `[]` / `""` are valid answers.
   `missingKeys()` checks only that those keys are present.
3. **Bigger jobs:**
   - `MAX_JOB_CHARS` (200k) is already above prepro's `PP_PASTE_MAX`.
   - `HAND_OUT_CHARS` (60k) means one large advisory dossier may be handed out alone. That's
     fine.
   - **Check:** a 100 KB extraction prompt has to fit in a Copilot Studio tool result. If
     it doesn't, the prepro table gets a smaller hand-out size, and prepro may need a lower
     `PP_PASTE_MAX` when Copilot is the writer.
4. **Tests:**
   - An app-scoping test: a prepro token can't list or answer storyboarder jobs.
   - An `allowEmpty` test.
   - A test that storyboarder tokens get identical tool names and descriptions (a snapshot
     of today's `tools/list`).
5. Deploy. Mint `prepro-board` (board, app prepro) and `prepro-copilot` (copilot, app
   prepro).

## prepro changes (branch `testing`)

1. **`copilotjobs.js`** (new classic script, loaded before `prepro-llm.js` in team, dash
   and ops). Port it from `storyboarder/js/copilotjobs.js` and drop the `SB` namespace:
   - Config in localStorage under `prepro.copilot.v1` (`url`, `token`), going through
     `LS()`. It never touches `prepro/`. The repo is public and the node is
     wildcard-readable, the same rule as the Gemini key.
   - The queue, a short collect window, polling (4 s visible, 20 s hidden), Cancel, and a
     DELETE after collecting an answer.
   - A page-level banner: *"1 job waiting for Copilot. In Copilot, say: do my prepro
     jobs."* plus **Cancel**. Dash and ops get the same banner.
2. **`prepro-llm.js`:**
   - Add a `provider` setting (`gemini` | `copilot`).
   - `ppLlmConfigured()` is true when the chosen provider has its key or token.
   - `ppCallLLM` routes to `ppCallCopilot`, which posts
     `{ system, text: user, schema, allowEmpty, label }`.
   - `ppCallLLMJson` skips the repair pass for copilot.
   - Quota functions are inert for copilot.
   - Error copy that never says "Gemini" when Copilot is chosen: "storyboarder-mcp could
     not be reached", or Copilot's own `report_*_problem` reason.
3. **`prepro-ai.js`:**
   - Each caller passes `allowEmpty`:
     - extraction: `['commitments', 'schedule']`
     - advisory: `['risks', 'proposed']`
   - The two "No Gemini key set." strings become provider-neutral.
   - `model` on the advisory record comes from the provider.
4. **team.html Settings → AI:**
   - A writer picker.
   - Copilot fields: server URL (prefilled) and board token.
   - Usage and quota rows only for Gemini.
   - **Test connection** queues a real job, says to go to Copilot, and passes when the
     answer comes back.
5. **Extraction UI:**
   - The paste panel shows the waiting banner in place of the spinner.
   - The textarea stays editable, and nothing steals focus when the answer lands
     ([[never-steal-the-caret]]).
   - Proposals arrive in the usual tick-to-accept list.
6. **Advisory UI:** "Review" shows "waiting for Copilot" on that project. A second Review
   on the same project while one is pending is ignored; it doesn't queue a second job.
7. **Build & ship:**
   - `node build-index.mjs` (Copilot sits in `@team` blocks, per D3).
   - Bump `PREPRO_BUILD`, `version.json` and every `?v=`.
   - Commit and push to `testing`.

## Tests

- **Unit tests (existing suites):**
  - The copilot provider against a stub server: queue, batch, resolve, cancel, `gone`,
    `failed`.
  - The token is never serialized into `prepro/`.
  - Copilot answers go through the same `ppNormalize*` path as Gemini's.
  - `allowEmpty` is sent.
- **Headless-Chrome smoke test** (the existing CDP pattern; port 8765 is taken):
  1. Stub `fetch` for `storyboarder-mcp.web.app`.
  2. Paste a thread, see the banner, answer the stub, see the proposals.
  3. Do the same for advisory, and for Cancel.
- **Real round trip from here:** `curl` against `/api` with a real prepro board token,
  then MCP Inspector playing Copilot with the prepro copilot token.

## Copilot Studio setup (you, about 10 minutes, at work)

1. Create a new agent called **"Pre-Pro"**. Its instructions come from a text block in
   the server's per-app table (do every job, follow each job's instructions literally,
   invent nothing).
2. Tools → Add → **Model Context Protocol**:
   - URL: `https://storyboarder-mcp.web.app/mcp`
   - Auth: API key, header `x-api-key`, the bare prepro copilot token (the same setup that
     works for Storyboarder).
3. Publish to M365 Copilot / Teams, then ask **"any prepro jobs?"**. It should report
   none.

## Phases

1. **D1–D5 answered** (you).
2. **Server:** app scoping, `allowEmpty`, tests, deploy, mint tokens, prove the round trip
   with `curl` + Inspector (me).
3. **prepro:** `copilotjobs.js`, the provider, Settings, the waiting UI, tests, build, push
   (me).
4. **Agent:** set it up in Copilot Studio (you, guided).
5. **First real use at work:**
   - Paste one real thread and run one advisory.
   - Compare Copilot's proposals with what Gemini gave on the same text at home.
   - The normalisers catch shape problems but not weak judgment, so this is where we decide
     whether Copilot's extraction is good enough.

## Risks

- **Size limits:** the size of Copilot Studio tool results is still unknown for large
  pastes (see server change 3). Phase 2 measures it.
- **Two manual steps:** every extraction now involves a trip to Copilot. That suits
  advisory (rare, deliberate) better than quick pastes. Paste mode, below, is equally
  manual, so the effort per extraction is about the same either way.
- **Shared server:** a bad deploy for prepro could break Storyboarder. The storyboarder
  tool-list snapshot test and the "default app = storyboarder" rule are the guard.

## Fallback: paste mode (no server)

If D4 is a no, or Copilot Studio rejects a second agent:

1. **"Copy for Copilot"** puts the job (system + prompt + "answer with one JSON block")
   on the clipboard.
2. You paste it into Copilot Chat, copy the reply, and use **"Paste Copilot's answer"**.
3. `ppParseJsonLoose` already handles prose and code fences around the JSON, and the
   normalisers run as usual.

This takes about half a day, and the job format is the same as the MCP route's, so none
of it is wasted.
