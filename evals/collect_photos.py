"""Builds the private photo lists for the face and PDQ suites (URLs only; no image is downloaded here).

  face_photos.json  positives: Subject A's public Wikimedia Commons photos (her category tree, plus files whose
                    structured data says they depict her);
                    negatives: Commons photos of other Indian actresses born within AGE_WINDOW years of her,
                    picked on Wikidata (human, Indian, female, actress, has a Commons category), most-linked first.
  pdq_photos.json   public, non-sexual Commons photos: featured lighthouses and bridges, plus a few portraits.

Both files go to EVALS_DATA (outside the repo). Names are read from SUBJECT_NAME_VARIANTS and written only
to that private folder; this script prints counts only.
Usage: python collect_photos.py            (or --dates to refill capture dates only)
"""

import json
import os
import re
import sys

from common import EVALS_DATA, Wikimedia, load_json, log, save_json

WD = "https://www.wikidata.org/w/api.php"
COMMONS = "https://commons.wikimedia.org/w/api.php"
ACTOR = {"Q33999", "Q10800557", "Q10798782", "Q2405480", "Q4610556"}  # actor, film/TV/voice actor, model
AGE_WINDOW = 8
COMPARISON_PEOPLE = 12
PER_PERSON = 5  # candidate photos per comparison person (run.py keeps single-face ones)
POSITIVE_CANDIDATES = 120
THUMB_W = 960
# File titles that suggest several people or non-photos.
SKIP = re.compile(r"\b(and|with|&|team|cast|family|group|crew|poster|logo|signature|collage|trailer|launch of|screening)\b", re.I)


def claim_ids(ent: dict, prop: str) -> list:
    out = []
    for c in ent.get("claims", {}).get(prop, []):
        v = c.get("mainsnak", {}).get("datavalue", {}).get("value")
        out.append(v["id"] if isinstance(v, dict) and "id" in v else v)
    return [v for v in out if v]


def find_subject(w: Wikimedia) -> dict:
    name = json.loads(os.environ["SUBJECT_NAME_VARIANTS"].strip("'"))[0]
    ids = [r["id"] for r in w.api(WD, {"action": "wbsearchentities", "search": name, "language": "en",
                                       "type": "item", "limit": 10})["search"]]
    ents = w.api(WD, {"action": "wbgetentities", "ids": "|".join(ids), "props": "claims"})["entities"]
    for qid in ids:
        e = ents[qid]
        if "Q5" in claim_ids(e, "P31") and "Q668" in claim_ids(e, "P27") and ACTOR & set(claim_ids(e, "P106")):
            born = claim_ids(e, "P569")
            return {"qid": qid, "born": int(born[0]["time"][1:5]) if born else None,
                    "category": (claim_ids(e, "P373") or [None])[0]}
    raise SystemExit("Subject A not found on Wikidata")


def thumb(url: str, width: int) -> str:
    """Original upload URL -> a cached 960 px thumbnail when the original is wider."""
    m = re.match(r"^https://upload\.wikimedia\.org/wikipedia/commons/([0-9a-f])/([0-9a-f]{2})/([^/]+)$", url)
    if not m or width <= THUMB_W:
        return url
    a, ab, name = m.groups()
    return f"https://upload.wikimedia.org/wikipedia/commons/thumb/{a}/{ab}/{name}/{THUMB_W}px-{name}"


def category_files(w: Wikimedia, category: str, limit: int, depth: int = 2, max_cats: int = 25,
                   skip: re.Pattern | None = SKIP) -> list[dict]:
    """JPEG/PNG files of at least 400 px from a category and its subcategories (breadth first)."""
    files, queue, seen = [], [(category, 0)], set()
    while queue and len(files) < limit and len(seen) < max_cats:
        cat, d = queue.pop(0)
        if cat in seen:
            continue
        seen.add(cat)
        r = w.api(COMMONS, {"action": "query", "generator": "categorymembers", "gcmtitle": f"Category:{cat}",
                            "gcmtype": "file", "gcmlimit": 200, "prop": "imageinfo", "iiprop": "url|size|mime"})
        for p in (r.get("query", {}).get("pages") or {}).values():
            ii = (p.get("imageinfo") or [{}])[0]
            if ii.get("mime") not in ("image/jpeg", "image/png"):
                continue
            if min(ii.get("width", 0), ii.get("height", 0)) < 400 or (skip and skip.search(p["title"])):
                continue
            files.append({"title": p["title"], "url": thumb(ii["url"].split("?")[0], ii["width"])})
        if d < depth:
            sc = w.api(COMMONS, {"action": "query", "list": "categorymembers", "cmtitle": f"Category:{cat}",
                                 "cmtype": "subcat", "cmlimit": 100})
            queue += [(m["title"].split(":", 1)[1], d + 1) for m in sc.get("query", {}).get("categorymembers", [])]
    return list({f["url"]: f for f in files}.values())[:limit]


def depicted_files(w: Wikimedia, qid: str, limit: int) -> list[dict]:
    """Files whose structured data says they depict `qid` (Commons "depicts", P180), wherever they are filed."""
    r = w.api(COMMONS, {"action": "query", "generator": "search", "gsrnamespace": 6, "gsrlimit": limit,
                        "gsrsearch": f"haswbstatement:P180={qid}", "prop": "imageinfo", "iiprop": "url|size|mime"})
    out = []
    for p in (r.get("query", {}).get("pages") or {}).values():
        ii = (p.get("imageinfo") or [{}])[0]
        if ii.get("mime") in ("image/jpeg", "image/png") and min(ii.get("width", 0), ii.get("height", 0)) >= 400 \
                and not SKIP.search(p["title"]):
            out.append({"title": p["title"], "url": thumb(ii["url"].split("?")[0], ii["width"])})
    return out


def add_dates(w: Wikimedia, files: list[dict]):
    """Adds each file's capture date (YYYY-MM-DD from Commons metadata, else from the file name) or None."""
    for i in range(0, len(files), 50):
        batch = files[i:i + 50]
        r = w.api(COMMONS, {"action": "query", "titles": "|".join(f["title"] for f in batch), "prop": "imageinfo",
                            "iiprop": "extmetadata", "iiextmetadatafilter": "DateTimeOriginal"})
        meta = {}
        for p in r["query"]["pages"].values():
            em = (p.get("imageinfo") or [{}])[0].get("extmetadata") or {}
            meta[p["title"]] = em.get("DateTimeOriginal", {}).get("value", "") if isinstance(em, dict) else ""
        norm = {n["to"]: n["from"] for n in r["query"].get("normalized", [])}
        meta = {norm.get(t, t): v for t, v in meta.items()}
        for f in batch:
            m = re.search(r"(\d{4})[-:](\d{2})[-:](\d{2})", meta.get(f["title"], "") or f["title"])
            f["date"] = "-".join(m.groups()) if m else None


def comparison_people(w: Wikimedia, subject: dict) -> list[dict]:
    lo, hi = subject["born"] - AGE_WINDOW, subject["born"] + AGE_WINDOW
    rows = w.sparql(f"""
      SELECT ?p ?pLabel ?born ?cat ?links WHERE {{
        ?p wdt:P31 wd:Q5; wdt:P27 wd:Q668; wdt:P21 wd:Q6581072; wdt:P106 ?occ;
           wdt:P569 ?born; wdt:P373 ?cat; wikibase:sitelinks ?links.
        VALUES ?occ {{ wd:Q33999 wd:Q10800557 }}
        FILTER(YEAR(?born) >= {lo} && YEAR(?born) <= {hi})
        SERVICE wikibase:label {{ bd:serviceParam wikibase:language "en". }}
      }} ORDER BY DESC(?links) LIMIT 60""")
    people = {}
    for r in rows:
        qid = r["p"]["value"].rsplit("/", 1)[1]
        if qid != subject["qid"] and qid not in people:
            people[qid] = {"qid": qid, "name": r["pLabel"]["value"], "born": int(r["born"]["value"][:4]),
                           "category": r["cat"]["value"]}
    return list(people.values())


def main():
    w = Wikimedia()
    if "--dates" in sys.argv:  # only (re)fill capture dates in an existing face_photos.json
        data = load_json("face_photos.json", None)
        add_dates(w, data["positives"])
        save_json("face_photos.json", data)
        log(f"dates: {sum(bool(f['date']) for f in data['positives'])} of {len(data['positives'])} positives dated")
        return
    subject = find_subject(w)
    if not subject["category"] or not subject["born"]:
        raise SystemExit("Subject A has no Commons category or birth date on Wikidata")
    positives = category_files(w, subject["category"], POSITIVE_CANDIDATES, depth=3, max_cats=80)
    in_cat = len(positives)
    positives += depicted_files(w, subject["qid"], 200)
    positives = list({f["url"]: f for f in positives}.values())
    add_dates(w, positives)
    log(f"subject: {len(positives)} candidate photos ({in_cat} from her Commons category tree, "
        f"the rest tagged as depicting her)")

    negatives, used = [], []
    for person in comparison_people(w, subject):
        if len(used) == COMPARISON_PEOPLE:
            break
        files = category_files(w, person["category"], PER_PERSON, depth=1, max_cats=4)
        if len(files) >= 3:
            used.append(person)
            negatives += [{**f, "person": len(used)} for f in files]
    log(f"comparison: {len(used)} people, {len(negatives)} candidate photos")
    save_json("face_photos.json", {"_private": "Outside the repo. Never print or commit.",
                                   "subject_born": subject["born"], "positives": positives,
                                   "comparison_people": used, "negatives": negatives})

    pdq = []
    for cat in ("Featured pictures of lighthouses", "Featured pictures of bridges"):
        pdq += [{**f, "kind": "landmark"} for f in category_files(w, cat, 6, depth=0, skip=None)]
    portraits = {}
    for f in negatives:  # one portrait each from the first few comparison people
        portraits.setdefault(f["person"], {**f, "kind": "portrait"})
    pdq += list(portraits.values())[:5]
    save_json("pdq_photos.json", {"_private": "Outside the repo.", "photos": pdq})
    log(f"pdq: {len(pdq)} candidate photos; written to {EVALS_DATA}")


if __name__ == "__main__":
    main()
