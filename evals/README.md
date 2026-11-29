# Evals

Real measurements for the numbers we quote. Every result is written to the `eval_result` table with its sample size `n` and shown on the dashboard's Evals screen. Nothing is estimated: a metric that has not been measured is written with an empty value and the note "not yet measured".

| Suite | What it measures | Data |
|---|---|---|
| `face` | Precision, recall and false-positive rate of each face band (certain 0.60, confident 0.50, uncertain 0.40, weak 0.30), plus the score distributions | Public Wikimedia Commons photos of Subject A, scored **leave-one-out**: each photo is compared with the stored reference faces minus itself and any copy or crop of it (same file name, or PDQ ≤ 31). A stricter `_strict` row also leaves out references from the same event (same capture date, or the same file name without digits), since photos from one event score higher than independent ones. Negatives: public photos of 12 other Indian actresses of similar age, picked on Wikidata, scored against the full reference set (`match_face()`). Every photo must show a single clear face and is embedded by the worker |
| `pdq` | How often a PDQ hash still matches (≤ 31 bits) or is near-identical (≤ 10 bits) after resize 50%/25%, JPEG q30, 2%/5% crop, mirror, 3° rotation, text overlay and +30% brightness; plus false matches between different photos | Public, non-sexual Commons photos (featured lighthouses and bridges, a few portraits), each checked as `safe` by the worker's NSFW model first. Hashes come from the worker's own code (`worker/pipeline.py`) |
| `live` | Items found by source, the gate's auto/review/ignore/minor_stop split, AI approve vs code, time from first detection to staged notice (per route clock), items still online in a fixed group of staged cases, Claude cost per gated item and per staged case | The live database; re-run any time. Definitions below |
| `gate` | (Not measured yet.) Agreement of `gate()` with hand labels, per class, and how many items went to auto that should not have | Up to 50 real gated items, labelled by hand |

## Live suite definitions

- **Items found:** every item the Scout stored, from any source and at any stage (dropped included), without test fixtures or items added by hand. This is the one "items found" figure; quote it the same way everywhere.
- **Gate split:** the Gatekeeper's own route for each gated item (its last route event, re-gates included), not a later exception-queue resolution.
- **AI approve vs code** (`ai_approve_held_by_code_share`): of the gated items the Analyst recommended approving, the share `gate()` held back instead of making automatic, split into sent to the exception queue, left alone and hard-stopped as a possible minor. A possible-minor stop clears the item's AI verdict and image signals, so its verdict is read from the Analyst's event log. The note also counts how many of the items sent to the exception queue or left alone had no face match of confident or better and no PDQ match (the gate's R5 test). It supersedes `llm_code_disagreements`, the Gatekeeper's own log of high-confidence approvals it sent to review, which is still written.
- **Time to staged:** first detection of the item that opened the case to its staged notice, for cases in stage `staged` or `removed` with no exception-queue decision on the case or its items before staging. Two kinds of case are reported on their own lines instead:
  - **Cleared through the exception queue** (`exception_cleared_cases_staged`): staged after an exception-queue decision, so they waited in that queue.
  - **Outage backlog:** found before the image worker came back and staged after it went down (24 Nov 07:21 UTC). "Came back" is the Verifier's first successful check after that time, or `--worker-back`.
- **Route clock** (`staged_within_2h_share`, `staged_within_7d_share`, ...): each case is compared with the shortest clock among its current drafts (2 h for the IT Rules intimate-image route, 7 days for the grievance route used for scam ads and impersonation). A platform's clock starts when it receives the notice, so this is a speed benchmark, not legal compliance.
- **Still online:** a fixed group, so cases staged later cannot dilute it: cases staged by 28 Nov 06:17 UTC (`--fixed-group-at`) that are now `staged` or `removed`, and their items gated by then. Age is first detection to the Watcher's last check while online (or to first seen down). The Watcher checks that the page is still up.

## Privacy

- No image is ever written to disk. Photos are fetched slowly (one every 12 s, `Retry-After` honoured) into memory, sent to the worker's `/embed` as bytes, and dropped. Embeddings exist only in memory during a run.
- Photo lists, names of comparison people, hand labels and the resumable progress files (scores and skip reasons only) live in `../../evals-data/` (`EVALS_DATA`), outside the repo. Scripts print counts and scores, never names or URLs.
- Exported titles and reasons are passed through `redact()`; no URL is exported for labelling.

## Run

```sh
cd evals
uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python -r requirements.txt
set -a; source /path/to/your.env; set +a   # export the variables from your own env file
# needs WORKER_URL, WORKER_TOKEN, SUBJECT_NAME_VARIANTS, and SUPABASE_DB_URL or SUPABASE_DB_PASSWORD

.venv/bin/python collect_photos.py           # once: private photo lists (Wikidata + Commons)
.venv/bin/python run.py --suite face         # ~20 min (paced downloads); resumable
.venv/bin/python run.py --suite pdq          # ~4 min; resumable
.venv/bin/python run.py --suite live         # seconds; re-run any time (try --dry-run first)
.venv/bin/python label_items.py              # writes evals-data/gate_labels.csv; fill the `label` column
.venv/bin/python run.py --suite gate
```

Add `--dry-run` to print rows instead of writing them; the database session is then read-only. Each run replaces that suite's previous rows. If the reference faces change, the face suite re-scores every photo. The live suite also takes `--fixed-group-at ISO` and `--worker-back ISO` (UTC when no zone is given).

## Files

- `run.py`: the four suites.
- `collect_photos.py`: builds the private photo lists.
- `label_items.py`: exports gated items for hand labelling.
- `common.py`: database, polite Wikimedia access, redaction.
