<img src="docs/img/logo.svg" alt="" width="72">

# Likeness Guard

**Always-on AI agents find likeness abuse of a public figure on the live internet (scam ads, impersonation, morphed and AI-generated intimate images), verify each find, and have a checked takedown notice ready in about 15 minutes. Claude reads and drafts; code makes every decision.**

[![CI](https://github.com/jithinlalk25/likeness-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/jithinlalk25/likeness-guard/actions/workflows/ci.yml)

![Live Overview on the evening of 29 Nov, a few hours after the snapshot below: 80% settled outright by code, checked notices a median 15 min after detection](docs/img/overview.jpg)

| 4,972 | 80% | 174 | 15 min | 62 of 243 | $2.31 |
|:--:|:--:|:--:|:--:|:--:|:--:|
| items found on the live internet | settled outright by code (acted on or left alone) | cases staged with checked notices, ready to file | median from detection to a checked notice | AI approvals that code made automatic; it held the rest for more checks | Claude spend for the whole run |

Built for **BUILD 2036** (Hack2skill × TiE Global Summit), track **Applied AI & Agentic Intelligence**. Designed for public figures; tested on one real Indian actress, called **Subject A** everywhere in this repo. Her name appears nowhere in it.

### For judges

| You want to | Go to |
|---|---|
| Check the numbers | [Live results](#live-results), produced by [`evals/run.py`](evals/run.py) ([how each is measured](evals/README.md)) |
| Check the claims in code | [Verify in 2 minutes](#verify-in-2-minutes): tests with no keys, the decision function, the never-send constraint, the agent loop |
| Read the decision rules | [`docs/gate.md`](docs/gate.md): every rule, its inputs and its version history |
| Use the live console | [likeness-guard.vercel.app](https://likeness-guard.vercel.app): the real, running system. The login is on the last slides of the submitted deck |

## The problem

Indian actresses are targets of morphed and AI-generated intimate images, scam ads that use their face, and accounts that pretend to be them. New copies appear faster than anyone can search for them.

India's amended IT Rules (notified 10 Feb 2026, in force 20 Feb 2026) cut the time a platform has to act on a complaint about intimate or morphed images from 24 hours to **2 hours** ([iPleaders](https://blog.ipleaders.in/it-rules-2026/); dates: [Bar & Bench](https://www.barandbench.com/news/law-policy/centre-amends-it-rules-to-regulate-ai-generated-content-takedown-timelines-reduced)). The platform's side is fast now; the victim's side is not. For every copy, on every platform, someone still has to search for it, check that it is her, save the evidence, pick the legal route and write the notice.

Likeness Guard does all five steps on its own. Uncertain items go to an exception queue, where the Investigator agent does the research first. In production a Filer agent files each staged notice under the person's signed mandate, and the Watcher tracks removal.

## How it works

Eleven agents each own one step. pg_cron wakes them; they hand work on through `stage` columns in Postgres, with no orchestrator and no queue.

```mermaid
flowchart TB
  SC["Scout · code<br/>runs each search source"] --> SI["Sifter · code<br/>repeats, allowlist, text"]
  SI --> VE["Verifier · code + ML<br/>face, hash, NSFW in RAM"]
  VE --> AN["Analyst · Claude Haiku<br/>reads text, not images"]
  AN --> GK{"Gatekeeper<br/>gate() in code"}
  GK -->|"left alone"| REC[("kept on record")]
  GK -->|"possible minor"| STOP["hard stop<br/>link only"]
  GK -->|"automatic or review"| CU["Clusterer · code<br/>groups copies into cases"]
  CU -->|automatic| CK["Clerk · code<br/>sealed evidence pack"]
  CU -->|uncertain| P(["Exception queue"])
  P -. asks .-> INV["Investigator<br/>Claude Sonnet, read-only tools"]
  INV -. recommends .-> P
  P -->|confirm| CK
  CK --> CO["Counsel · Claude Sonnet<br/>facts into fixed templates"]
  CO --> CH{"Checker · code<br/>traces every fact"}
  CH -->|pass| ST["Staged notice<br/>ready to file"]
  CH -->|"cannot trace"| P
  ST --> WA["Watcher · code<br/>re-checks every 6 h"]
  ST -. "production only" .-> FI["Filer<br/>under a signed mandate"]
```

| Agent | Kind | Job | Code |
|---|---|---|---|
| Scout | Code | Runs each search source when due, within its daily budget | `scan/` |
| Sifter | Code | Drops repeats and allowlisted accounts, reads the page text, looks for her name | `process/sifter.ts` |
| Verifier | Code + ML | Face match, PDQ hash (Meta's image fingerprint) and NSFW label, computed in RAM by the image worker. Never fetches images from adult sites | `process/verifier.ts` + `worker/` |
| Analyst | Claude Haiku 5.5 | Reads page text and the Verifier's numbers (never the image) and returns a structured verdict with reasons | `_shared/analyst.ts` |
| Gatekeeper | Code | Runs `gate()`: automatic, review, left alone, or minor stop | `_shared/gate.ts` |
| Clusterer | Code | Groups copies into a case: same image (PDQ), same account, or one case per site for intimate content, so each site gets one notice | `process/clusterer.ts` |
| Investigator | Claude Sonnet 5.5, tool loop | On request in the exception queue, researches a held item with read-only tools and recommends a decision | `_shared/investigator.ts` |
| Clerk | Code | Evidence pack: headers, page text, RDAP, hashes, sealed by a manifest SHA-256 | `cases/clerk.ts` |
| Counsel | Claude Sonnet 5.5 + templates | Writes the description and harm; code picks the route, and fixed templates hold the legal wording | `_shared/counsel.ts` |
| Checker | Code | Traces every link, email, domain, hash, date and platform name in a notice and its Send preview to the evidence pack. Anything it cannot trace holds the case in the exception queue | `_shared/checker.ts` |
| Watcher | Code | Re-checks staged links every 6 hours | `watcher/` |

Code paths are under `supabase/functions/`, except the image worker in `worker/`.

**How it fits the Applied AI & Agentic Intelligence track**

| The track asks for | In Likeness Guard |
|---|---|
| Autonomous multi-agent system | pg_cron starts the Scout every 15 minutes, the item pipeline every 2, the case pipeline every 5 and the Watcher every 6 hours. Cases go from search result to staged notice with no manual step |
| Reasoning engine | The Analyst turns messy page text into a structured verdict; `gate()` combines it with code-checked evidence into one decision |
| Vertical AI copilot | The Investigator: Claude Sonnet calls `get_case`, `search_web`, `rdap_lookup` and `fetch_page_text` (in parallel, at most 4 turns and 3 searches), then recommends. It cannot change anything and runs at most 10 times a day |
| Intelligent automation | Evidence sealed by hash, the legal route chosen by code, the notice drafted by Counsel and checked fact by fact |
| Decision-making | AI proposes, code disposes; uncertain items are resolved in the exception queue. Those resolutions feed back: Confirm lets later re-uploads of that image go automatic when the Analyst agrees (rule A1, by design; it has not fired in the live run) and Allowlist silences that account or site |

![How it works (illustrative data): the Gatekeeper is plain code and sends every item down one of four exits; the AI can hold an item back but never make it automatic](docs/img/how-it-works.jpg)

**Why only three Claude agents:** in a legal, intimate-image domain the AI judges and drafts, code decides and verifies, and anything uncertain goes to the exception queue instead of being acted on.

## Bounded autonomy: AI proposes, code disposes

[`gate()`](supabase/functions/_shared/gate.ts) is a pure, tested function, and it alone decides what happens to an item. The Analyst's verdict is one input, next to the face match, the image hash, the NSFW label, the domain class and the allowlist.

**In the live run, the Analyst recommended "approve" on 243 items. `gate()` made 62 automatic and held 181 (151 to the exception queue, 30 possible-minor stops); 67 of the 151 had no face match of "confident" or better and no hash match.**

- **Automatic** only when code-checked evidence is clear-cut: a certain face match on a sexual image with nobody else in frame; a scam ad with a certain face match; a re-upload of an image already in a confirmed case; a profile that uses her name and face, speaks as her and claims to be official.
- **One exception, rule A5:** a known adult site that presents the page as her by full name in its title, URL or snippet is acted on whatever the Analyst's confidence. The Analyst can only hold it back by reading the page as something other than intimate. Images are never fetched from adult sites, so A5 cases are not face-verified.
- **To the exception queue** when anything is uncertain: a weak face match, a news site, parody or fan content, an AI likeness model, or an Analyst that is not sure.
- **Left alone and kept on record** when nothing links the item to her or there is no sign of harm. The AI can lead here only in three narrow cases (unrelated, legitimate news or fan content, or no face match and no harm), and code still checks the face band, hash match, NSFW label and domain class.
- **Hard stop** when anything suggests a minor. The Analyst is told to flag when in doubt, so this is deliberately cautious. Rule R1 runs before every other rule, even the allowlist; it clears every field except the link, ends processing, and the dashboard points to the NCMEC CyberTipline and India's cybercrime portal instead of opening the link.

![Review card (illustrative data): code held an edited photo because the face match was uncertain (R5) and the AI was unsure (R6); the Investigator ran 4 read-only tool steps and recommends Confirm](docs/img/review.jpg)

Every result stores the rules that fired and the gate version (now g6). [`scripts/regate.ts`](scripts/regate.ts) re-runs a new version on stored inputs with no AI calls: on 25 Nov, g6 moved 439 low-signal items out of the exception queue. Full rule table: [`docs/gate.md`](docs/gate.md).

## Live results

The engine ran on the real internet from 23 Nov 10:41 to 24 Nov 08:15 UTC, was paused, and has run again since 28 Nov (paused overnight 28 to 29 Nov). Every number below comes from one snapshot of the live database (`evals/run.py --suite live`, 29 Nov 2026 10:23 UTC), except the face eval (23 Nov).

<!-- EVAL_RESULTS_START -->
| What | Result |
|---|---|
| Items found | **4,972** from 510 domains in 393 scan runs: YouTube 2,140 (8 languages) plus 18 handle-squat probes, Google Images 2,028, Google web 363, Dailymotion 179, Google Lens 58, WordPress 76, Google Videos 58, Hugging Face 9, Google Short videos 43 |
| Who decided | Of 4,819 items the Gatekeeper decided: **80% settled by code** (80 acted on, 1.7%; 3,768 left alone and kept on record, 78.2%), **179 hard safety stops** (3.7%) and **792 to the exception queue** (16.4%). The other 153 items are still in the pipeline or were dropped by the Sifter |
| AI proposes, code disposes | The Analyst recommended "approve" on 243 items; `gate()` made 62 automatic and held 181 (151 to the exception queue, 30 possible-minor stops) |
| Cases staged | **174 cases** (233 items), each with drafted, checked notices: 21 went straight through from search result to staged notice, 3 waited out the image-worker outage, and 150 were cleared through the exception queue. 524 drafts written in all, **0 sent**: the database forbids it |
| Detection to checked notice | **Median 15 min** over 21 straight-through cases. Slower cases in the raw data waited while the engine was paused during development. A platform's clock starts when it receives the complaint, so this measures our side. Cases cleared through the exception queue (150) and cases that waited out the image-worker outage (3) are reported apart and left out of these figures |
| Still online | **51 of 51** items in the 19 cases staged by 28 Nov 06:17 UTC were still online at the Watcher's check (28 Nov 12:17 UTC), a median **4.6 days** after detection. No notice was filed; the platforms took down none on their own |
| Face matching | 26 photos of Subject A vs 28 photos of 12 look-alike Indian actresses, leave-one-out. Every genuine photo scored ≥ 0.607; every look-alike scored ≤ 0.361. The automatic intimate-image and scam-ad rules need ≥ 0.60 ("certain"); at the weak band (≥ 0.30), 6 of 28 look-alikes pass, which is why weak matches never act on their own |
| Claude cost | **$2.31** for 4,897 calls. The Analyst reads an item for about $0.0002; about $0.0065 of Claude per staged case |
| Reliability | 1,108 cron runs in 24 hours, 0 failed to start. 3 items in error (0.06%) |
| Tests | 234 unit tests pass in about a second with no keys (`deno test`), 28 of them for `gate()` |
<!-- EVAL_RESULTS_END -->

The Watcher checks that a page is still up (HTTP status and "not found" text, and the API for YouTube), not that the image is still on it.

**Sources.** Serper (Google web, Images, Videos and News), SerpApi Google Lens, the YouTube Data API in 8 languages with handle-squat probes, Dailymotion, WordPress, Hugging Face, RSS and GDELT (GDELT now off). Since 28 Nov, Bright Data's free tier adds Google's Short videos tab (Reels, TikTok, Shorts). Google News, RSS and GDELT ran but found nothing new. Bing web through Bright Data is wired in but switched off (its responses outlast the 25-second call limit), and Exa, urlscan, Fish Audio, Cloud Vision and Google Alerts are wired in and off until a key is set.

## How it differs

- **US likeness services** (Loti, Vermillio) monitor faces and lean on US routes such as DMCA copyright takedowns; Loti focuses on the US.
- **Enterprise impersonation platforms** (Doppel) protect companies' domains, ads and accounts, not a person's face.
- **StopNCII** prevents re-uploads on partner platforms, but only the person shown can submit, and she must hold the image.
- **Indian takedown services** are manual and lawyer-led, priced per URL; the one we studied runs no detection of its own.

Likeness Guard finds the copies itself, routes them under India's IT Rules 2026 first, and detects *her* (face, PDQ hash, NSFW label) rather than "deepfakes", so one route covers real and morphed images alike. Its autonomy is bounded by code and checked fact by fact, and it stores no image and sends nothing.

## Safety by design

| Rule | How it is enforced |
|---|---|
| Never sends anything | No email or form code exists. `draft.transmitted` has `CHECK (transmitted = false)`, and the Checker asserts it again. "Send" shows a preview |
| Never stores or shows images | The worker reads bytes into RAM, computes numbers and drops them (at least 3,893 images so far, none written to disk). Images are never fetched from adult sites. The dashboard renders no images |
| Claude never sees an image or her name | The Analyst gets text and numbers only (face band, NSFW label, PDQ match). Counsel never sees a link, date or hash: code inserts them from the evidence |
| Subject A stays anonymous | Her name lives only in a server secret; queries use `{name}`; `redact()` runs on every prompt and API response, including percent-encoded text |
| A possible minor is a hard stop | Rule R1 runs first, clears every content field except the link and ends processing. The API refuses to open that link |
| Fetched pages are untrusted data | Page text is fenced as `<untrusted_page_data>`; no AI tool can change state; every URL passes an SSRF guard |
| Explicit search phrases stay private | They load from a private file (`QUERY_TERMS_FILE`). The adult-domain blocklist and the NSFW label names are in the repo as safety classifiers |
| AI spend is capped | Every call is priced and logged. Calls stop at $5 a day, and Counsel and the Investigator stop at 80% of it |

RLS is on with no policies (only Edge Functions touch data), and the `event` audit log is append-only.

![Send preview (illustrative data): the full notice with recipient and text, marked "Likeness Guard never sends."](docs/img/send-preview.jpg)

### Verify in 2 minutes

No keys, no network, no database.

1. **Tests:** `cd supabase/functions && deno test -A --no-lock`: 234 pass in about a second; 4 database-only tests skip themselves.
2. **Code decides:** [`gate()`](supabase/functions/_shared/gate.ts#L132) is a pure function with no I/O; its 28 tests are in [`gate_test.ts`](supabase/functions/_shared/gate_test.ts).
3. **Never sends:** [`check (transmitted = false)`](supabase/migrations/20261123103358_schema.sql#L179) in the schema.
4. **A real agent loop:** [`investigator.ts`](supabase/functions/_shared/investigator.ts): Claude Sonnet with four read-only tools, at most 4 turns, writing only its report.

## Consent and authority

Likeness Guard was built and tested with no contact with Subject A or her representatives, and nothing here implies her consent. This prototype acts for no one: it files nothing and sends nothing. The repo holds no name, image or likeness of her; her name exists only in a server-side secret. Every notice is drafted for "Subject A, via authorised representative" and stays a draft. A real public figure was used because only the live internet shows how well it works. Production runs only under a signed mandate from the person or her authorised representative. The face eval used freely licensed Wikimedia Commons photos, processed in memory; look-alike results are kept as scores only.

## Legal routes

Routes live in [`_shared/routes.ts`](supabase/functions/_shared/routes.ts); the legal wording is fixed text in `_shared/templates/`. Clocks show "if filed now, due by ...". Sub-rule numbers are not cited because sources disagree on them.

| Route | Used for | Clock |
|---|---|---|
| IT Rules 2026, NCII (intimate images shared without consent) | Morphed, intimate or synthetic intimate content on any platform serving India | 2 hours |
| IT Rules 2026, grievance | Impersonation and scam ads | 7 days |
| TAKE IT DOWN Act (US) | Intimate content on large platforms serving the US, with the four statutory elements. Drafted, not staged yet: each platform's notice address still needs a hand-check | 48 hours |
| Platform forms | Instagram, Facebook and X impersonation; YouTube privacy; Google Search NCII and legal removal | none |

![Scam-ad case (illustrative data): three notices from fixed templates, each passed by the Checker; a hashed evidence pack with no images; the legal window; the Watcher status and the agent timeline](docs/img/case.jpg)

## Architecture

```mermaid
flowchart TB
  UI["Dashboard<br/>Next.js static export"] -->|"session token"| EF
  CRON["pg_cron + pg_net"] -->|"x-cron-secret"| EF
  SRC["Search APIs<br/>Serper, SerpApi Lens, YouTube,<br/>Dailymotion, WordPress, Hugging Face,<br/>Bright Data, RSS"] -->|"search results"| EF
  EF["Supabase Edge Functions (Deno)<br/>login, api, scan, process,<br/>cases, watcher, investigate"]
  EF <--> DB[("Postgres + pgvector<br/>Vault, RLS, audit log")]
  EF <-->|"image URLs out;<br/>hashes, labels,<br/>embeddings back"| W["Modal image worker<br/>RAM only: SHA-256, PDQ,<br/>NudeNet, YuNet + AuraFace"]
  EF -->|"redacted text only"| CL["Claude API<br/>Haiku 5.5, Sonnet 5.5"]
```

**No queues, no workflow engine.** Items and cases have a `stage` column. Each cron run claims a batch (`FOR UPDATE SKIP LOCKED` plus a lease), advances it one step and saves. A crashed run's lease expires and the next run retries. Without AI budget or the worker, items wait in their stage.

## Assumptions

- **One shared login.** `APP_USER` / `APP_PASSWORD` are checked by the `login` function, which returns an HMAC-signed token valid for 7 days, with no revocation and no login rate limit.
- **CORS allows any origin.** Every API call still needs the signed token.
- **Public search results only.** No logged-in scraping; Meta and X are reached through Google.
- **No mandate from Subject A**, so nothing is filed or sent.
- **The image worker must be up** for face and hash checks. Without it, items wait in their stage.
- **One subject, one tenant.** In production the subject supplies her own reference photos and a signed authorisation; here the reference faces are freely licensed Commons photos.

## Run it

You need a Supabase project (free plan), a Modal account, Deno 2, Node.js 20+, Python 3.12 with `uv`, and keys for Anthropic, Serper, SerpApi and the YouTube Data API. [`.env.example`](.env.example) lists every variable.

<details>
<summary>Setup steps</summary>

1. **Database.** Apply `supabase/migrations/` in filename order, then create the Vault entries `project_url` and `cron_secret` (SQL in `.env.example`).
2. **Functions.** Copy `.env.example` to `supabase/functions/.env`, fill it in, then:
   ```sh
   npx -y supabase@3.3.0 secrets set --env-file supabase/functions/.env --project-ref <ref>
   for f in login api scan process cases watcher investigate; do
     npx -y supabase@3.3.0 functions deploy "$f" --project-ref <ref> --no-verify-jwt   # functions do their own auth
   done
   ```
3. **Image worker.** `cd worker && uvx --from modal==1.6.4 modal deploy app.py` (details in [`worker/README.md`](worker/README.md)). Put the printed URL in `WORKER_URL` and set a spending limit on Modal.
4. **Subject setup.** `deno run -A --no-lock scripts/setup_subject.ts --all` loads query templates, the allowlist and reference faces from a private file outside the repo (`SUBJECT_FILE`). It prints counts only.
5. **Dashboard.** `cd web && cp .env.example .env.local && npm install && npm run dev`, sign in with `APP_USER` / `APP_PASSWORD`, then switch the engine on (it starts paused).
6. **Tests.** `cd supabase/functions && deno test -A --no-lock`.

</details>

**Develop for free with replay mode.** Search and Claude clients take `LG_MODE`: `live`, `record` (call and save), `replay` (saved responses, no network, no cost) or `mock` (unit tests). Record once with `scripts/record_fixtures.ts`, then run the pipeline with `LG_MODE=replay deno run -A --no-lock scripts/dev_process.ts`. Fixtures contain real URLs, so they stay outside the repo.

**Evals.** [`evals/README.md`](evals/README.md) covers the `face`, `pdq`, `live` and `gate` suites. Results go to `eval_result` with sample sizes and show on the dashboard's Evals screen.

<details>
<summary>Repo layout</summary>

```
web/                    Next.js static dashboard (talks only to the login and api functions)
supabase/
  migrations/           schema, RLS, SQL helpers, seeds, cron jobs, gate versions
  functions/
    _shared/            gate, redact, safeFetch, Claude client, agents, routes, templates, sources
    login/ api/         dashboard sign-in and API
    scan/ process/      Scout; Sifter -> Verifier -> Analyst -> Gatekeeper -> Clusterer
    cases/ watcher/     Clerk -> Counsel -> Checker; liveness re-checks
    investigate/        Investigator agent
worker/                 Modal image worker (Python): in-memory hashing, NSFW label, face embeddings
scripts/                setup, fixture recorder, local runners, regate / reanalyse / reclassify
evals/                  eval suites (labelled data stays outside the repo)
docs/gate.md            the full gate rule table
.github/workflows/      CI: engine tests, dashboard lint, types and build
```
</details>

## Cost and what's next

**Cost.** $2.31 of Claude for the whole run. Haiku reads an item for about $0.0002, with 70% of its input served from the prompt cache, so the $5 daily cap would cover roughly 25,000 reads a day. Supabase and search run on free tiers; the Modal worker scales to zero and is projected at about $0.34 a day at this volume.

**What's next.**
- Filing under a signed mandate, through the subject's authorised representative.
- Several subjects, each with her own reference photos and allowlist.
- Trusted-flagger and grievance-officer channels with the large platforms.
- The Investigator running on every held item as soon as it is held, so exceptions resolve without waiting.
- Gate accuracy measured against hand labels.
- Later, a free tier for ordinary victims, through NGOs and India's cybercrime portal.

## Limits

- **Gate accuracy is not measured yet.** There is no hand-labelled set; the exception queue is ranked by risk instead.
- **One live run.** All numbers come from one run of a few days on one subject.
- **The image worker was off** from 24 Nov 07:21 UTC to 28 Nov 08:22 UTC. Cases found in that gap are reported apart and kept out of the speed figures.
- **A5 cases are not face-verified.** Images are never fetched from adult sites, so those cases rest on the domain, her full name and the Analyst's reading of the page.
- **No deepfake detector:** accuracy is too low to trust, so identity rests on faces and hashes.
- **No age model:** the minor stop relies on the Analyst's reading of the text.
- **PDQ survives resizing, heavy JPEG compression, text overlays and brightness changes, but misses mirrors, small crops (even 2%) and slight rotations (3°).** Face matching covers those. The PDQ eval used only 2 photos; Wikimedia rate-limited the run.
- **Not every platform contact is hand-checked yet.** Website notices go to the registrar's abuse address from the domain's RDAP record (not the hosting provider). TAKE IT DOWN and Facebook impersonation notices wait for a hand-checked contact, so none is staged yet. For a site with no known platform the notice still carries the IT Rules route and its 2-hour clock, although a host outside India acts under its own terms, not Indian law.
- **The Watcher re-checks at most 60 links every 6 hours**, never-checked links first, so many staged links are checked only every few days.
- **The Watcher** cannot see behind login walls or JavaScript-only pages such as X.
- **Out of scope:** Telegram, logged-in or direct scraping of Meta and X (reached through Google only), multiple users, real auth.

## Build, licence and models

Designed 19–22 Nov 2026 and built 23–30 Nov by one developer directing Claude Code agents. The history is squashed into one commit for publication.

Likeness Guard is released under **AGPL-3.0** ([`LICENSE`](LICENSE)).

| Component | Use | Licence |
|---|---|---|
| YuNet (OpenCV Zoo) | Face detection | MIT |
| AuraFace `glintr100` (fal/AuraFace-v1) | Face embeddings | Apache-2.0 |
| NudeNet 3.4.2 `320n` | NSFW label | AGPL-3.0 |
| `pdqhash` | PDQ perceptual hash | MIT bindings around Meta's PDQ (BSD) |
| Claude Haiku 5.5, Claude Sonnet 5.5 | Analyst; Counsel and Investigator | Anthropic API terms |

Model files are pinned by SHA-256; the worker build fails on any mismatch (`worker/models.py`).
