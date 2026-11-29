# The gate: how Likeness Guard decides what happens to an item

[`supabase/functions/_shared/gate.ts`](../supabase/functions/_shared/gate.ts) holds `gate()`, a pure TypeScript function with no I/O. The Gatekeeper calls it once per item and is the only step that writes `item.route`. Its unit tests are in [`gate_test.ts`](../supabase/functions/_shared/gate_test.ts). Current version: **g6**.

Every result stores the route, the rules that fired and the gate version. The rule codes and labels below are the ones the dashboard shows (`RULE_LABELS` and `RULE_HELP` in `gate.ts`).

## Inputs

| Input | Comes from |
|---|---|
| Face band | Best cosine similarity between the image's faces (AuraFace embeddings from the worker) and Subject A's reference faces (pgvector). Bands: certain ≥ 0.60, confident ≥ 0.50, uncertain ≥ 0.40, weak ≥ 0.30, else none. Thresholds live in the `settings` table |
| PDQ match | PDQ hash distance ≤ 31 bits to an item already in a case (quality checked); "confirmed" when that case is confirmed |
| NSFW label | NudeNet in the worker: `safe`, `suggestive` or `sexual` (null when no image was checked) |
| Other faces | Faces in the image besides the best match |
| Name match | A name variant in the title, account name, URL, snippet or page text. `name_in_listing` is stricter: a full name variant in the title, URL or snippet |
| Domain class | `adult`, `news`, `scam`, a platform, or unknown (from the `domain_class` table) |
| Tags | Source labels such as `likeness_model` or `voice_model` (AI models of a person) |
| Allowlist | Subject A's own accounts and trusted partners |
| Route fits | Whether the legal route registry has a route for this category on this platform |
| Analyst verdict | Claude Haiku's structured output: category, news / parody / commentary / minor-risk flags, first-person bio, claims official, recommendation (approve / escalate / reject), confidence, up to 3 reasons. Null if the Analyst was skipped or failed |

## Order

1. **R1** possible minor → `minor_stop`. Runs first, even before the allowlist.
2. **R0** allowlisted → `ignore`.
3. **A5** → `auto`.
4. **R2, R2b, R2c, R2d** → `ignore` (kept on record with their reasons).
5. **R3 to R9**: each adds a review flag. Any flag → `review`.
6. Only when no flag fired, which also means the Analyst said "approve" with high confidence: **A1 to A4** → `auto`.
7. **R99**: anything else → `review`.

## Rules

| Rule | Label | Condition | Result |
|---|---|---|---|
| R1 | possible minor | The Analyst says a person under 18 may be involved. Processing stops; the content fields are cleared and the API refuses to open the link | `minor_stop` |
| R0 | allowlisted account or domain | The account (platform + handle) or domain is on the allowlist | `ignore` |
| A5 | adult site naming Subject A | Adult domain, a full name variant in the title, URL or snippet, and the Analyst reads the page as intimate (or cannot tell). The image is not checked: the Verifier never fetches adult-site images | `auto` |
| R2 | no identity signal | No face match, no PDQ match and no name match (not applied to adult sites or AI models) | `ignore` |
| R2b | unrelated, weak or no face match | The Analyst says unrelated, and the face match is weak or absent (or uncertain and the Analyst recommends reject) | `ignore` |
| R2c | likely legitimate news or fan content | The Analyst says news or fan/parody and recommends reject with high or medium confidence; no minor risk; image not `sexual`; not an adult domain; no PDQ match to a case; not an AI model | `ignore` |
| R2d | no face match and no sign of harm | Weak or no face, no PDQ match, image not `sexual`, not a scam domain, and the Analyst found only a low-harm category (news, fan/parody, unrelated, unknown) and did not approve | `ignore` |
| R3 | news | News domain, or the Analyst says news | review flag |
| R4 | parody, fan or commentary | The Analyst flags parody, fan content or commentary | review flag |
| R5 | weak face match | No PDQ match and the face match is below "confident" | review flag |
| R6 | AI unsure | The Analyst did not say "approve" with high confidence, or gave no verdict | review flag |
| R7 | no legal route fits | No route in the registry fits the category and platform | review flag |
| R8 | adult site without her name | Adult domain, but no full name variant in the title, URL or snippet | review flag |
| R9 | AI model of a likeness or voice | A published AI model (e.g. on Hugging Face) found by name; there is no image to match | review flag |
| A1 | known re-upload | PDQ match to an item in a confirmed case | `auto` |
| A2 | clear impersonation | Impersonation, name match, face at least "confident", first-person bio, claims to be official | `auto` |
| A3 | scam ad with certain face match | Scam ad and face "certain" | `auto` |
| A4 | clear-cut intimate image | Morph, NCII or synthetic NCII; face "certain"; no other faces; NSFW label `sexual`; adult or unclassified domain | `auto` |
| R99 | default: exception queue | None of the above fit cleanly | `review` |

## What the AI can and cannot do

- It can raise the minor hard stop (R1) and add review flags (R3, R4, R6).
- It can lead to `ignore` only in R2b, R2c and R2d, where code also checks the face band, PDQ match, NSFW label and domain class.
- It can never make an item automatic on its own. A1 to A4 need the Analyst's high-confidence approval **and** code-checked evidence (a PDQ match, a certain face match, a `sexual` label, the domain class). A5 needs an adult domain and her full name in the listing; the Analyst can only hold the item back by reading the page as something other than intimate.
- When the Analyst said "approve, high" but code chose review or ignore, the item is flagged as an AI/code disagreement and counted by the `live` eval.

## Version history

| Version | Change |
|---|---|
| g2 | A4 requires the NSFW label `sexual`. NudeNet labels about half of ordinary red-carpet photos "suggestive", so suggestive items go to review |
| g3 | R2c: ignore items the Analyst judges legitimate news or fan content, when every other signal agrees. Live data showed ordinary news and fan pages filling the exception queue |
| g4 | A5 (adult site naming Subject A → auto) and R8 (adult site without her name → review) |
| g5 | R9: AI likeness and voice models go to the exception queue; identity rules no longer ignore them |
| g6 | A5 also needs the Analyst to read the page as intimate or unknown. R2b covers an uncertain face the Analyst rejects as unrelated. R2d added. "Suggestive" no longer blocks R2c |

## Re-gating without new AI calls

[`scripts/regate.ts`](../scripts/regate.ts) re-runs the current `gate()` on held items that are still undecided, from their stored inputs. Items the new rules ignore leave their case and their open review task; empty cases close. It applies `auto` only for A5; any other new `auto` or `minor_stop` is counted, never applied. Dry run by default, `--apply` writes. On 25 Nov the g6 re-gate sent 439 undecided review items to `ignore` with no Claude calls, leaving 563 in the exception queue.
