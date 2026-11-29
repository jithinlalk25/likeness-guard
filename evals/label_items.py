"""Exports up to 50 gated items to EVALS_DATA/gate_labels.csv for hand labelling (outside the repo).

Fill the empty `label` column with auto, review or ignore (what the right route would have been),
then run `python run.py --suite gate`. Re-running this script keeps labels already filled in and
adds newly gated items until there are 50. Titles are redacted; no URL is exported (look an item up
by its id in the dashboard). minor_stop items are never exported: they are not to be opened.
Usage: python label_items.py
"""

import csv

from common import EVALS_DATA, connect, log, redact

LIMIT = 50
FIELDS = ["item_id", "domain", "platform", "source", "title", "face_band", "face_sim", "nsfw_label",
          "analyst_category", "analyst_recommendation", "analyst_confidence", "analyst_reasons",
          "gate_route", "rules_fired", "gate_version", "label", "comment"]

# Round-robin over the gate's routes (newest first within each), so auto and review items are not
# crowded out by the many ignores.
QUERY = """
with g as (
  select i.*, coalesce(e.action, i.route) as gate_route
    from public.item i
    left join lateral (select action from public.event
                        where item_id = i.id and agent = 'gatekeeper'
                          and action in ('auto', 'review', 'ignore', 'minor_stop')
                        order by at desc limit 1) e on true
   where i.gated_at is not null
     and left(i.id::text, 9) <> 'a0a0a0a0-'  -- synthetic QA rows
     and i.source <> 'manual'               -- added by hand, not found by the pipeline
     and coalesce(i.domain, '') !~ '(\\.invalid|(^|\\.)example\\.(com|org|net)|^localhost|^[0-9.]+)$'
)
select id::text, domain, platform, source, title, face_band, face_sim, nsfw_label,
       llm_verdict->>'category', llm_verdict->>'recommendation', llm_verdict->>'confidence',
       llm_verdict->'reasons', gate_route, array_to_string(rules_fired, ' '), gate_version
  from (select g.*, row_number() over (partition by gate_route order by gated_at desc) as rn from g
         where gate_route <> 'minor_stop') x
 order by rn, gate_route
"""


def main():
    path = EVALS_DATA / "gate_labels.csv"
    old = {r["item_id"]: r for r in csv.DictReader(path.open())} if path.exists() else {}
    keep = {k: r for k, r in old.items() if r.get("label", "").strip()}  # labelled rows always stay
    rows = dict(keep)
    with connect() as conn:
        for rec in conn.execute(QUERY):
            if len(rows) >= LIMIT:
                break
            if rec[0] in rows:
                continue
            (item_id, domain, platform, source, title, band, sim, nsfw, cat, recm, conf, reasons, route, rules,
             version) = rec
            rows[item_id] = {
                "item_id": item_id, "domain": domain, "platform": platform, "source": source,
                "title": redact(title or ""), "face_band": band, "face_sim": f"{sim:.3f}" if sim is not None else "",
                "nsfw_label": nsfw, "analyst_category": cat, "analyst_recommendation": recm,
                "analyst_confidence": conf, "analyst_reasons": redact(" | ".join(reasons or [])),
                "gate_route": route, "rules_fired": rules, "gate_version": version,
                "label": "", "comment": old.get(item_id, {}).get("comment", ""),
            }
    EVALS_DATA.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows.values())
    by_route: dict[str, int] = {}
    for r in rows.values():
        by_route[r["gate_route"]] = by_route.get(r["gate_route"], 0) + 1
    log(f"gate_labels.csv: {len(rows)} items ({len(keep)} already labelled); by gate route: {by_route}")


if __name__ == "__main__":
    main()
