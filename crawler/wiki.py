"""Fills knowledge-panel summaries from Wikipedia (the MediaWiki API) and records where each came from.

Runs in the weekly crawl, so visitors' searches are never sent to Wikipedia: only the page titles already listed in
docs/data/panels.json (the "wiki" field) are looked up, here, by the crawler.

For each panel with a "wiki" title this sets:
  summary  the first few sentences of the Wikipedia article (unless the panel has "keepSummary": true)
  source   { name, title, url, historyUrl, license, licenseUrl, rev, fetched, shortened }  - used for the credit line
It never fails the crawl: if Wikipedia can't be reached, panels are left exactly as they were.
"""
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

API = "https://en.wikipedia.org/w/api.php"
UA = "SPSSearchBot/1.0 (https://github.com/8493834/search; open an issue there to contact us)"
BATCH = 20          # the API gives intro extracts for up to 20 titles per request
MAX_CHARS = 600
LICENSE = "CC BY-SA 4.0"
LICENSE_URL = "https://creativecommons.org/licenses/by-sa/4.0/"
PANELS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "data", "panels.json")


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def wiki_url(title):
    return "https://en.wikipedia.org/wiki/" + urllib.parse.quote(title.replace(" ", "_"), safe="(),'!:_-.")


def history_url(title):
    return "https://en.wikipedia.org/w/index.php?title=" + urllib.parse.quote(title.replace(" ", "_"), safe="(),'!:_-.") + "&action=history"


def tidy(text):
    """Collapse whitespace, drop stray markup, cut at a sentence end under MAX_CHARS. Returns (text, was_shortened)."""
    t = re.sub(r"\s+", " ", text or "").strip()
    t = re.sub(r"\s*\[\d+\]", "", t)  # footnote marks like [1]
    if len(t) <= MAX_CHARS:
        return t, False
    cut = t[:MAX_CHARS]
    m = list(re.finditer(r"[.!?](?=\s|$)", cut))
    cut = cut[: m[-1].end()] if m and m[-1].end() > 150 else cut.rsplit(" ", 1)[0] + "…"
    return cut, True


def lookup(titles, get=fetch):
    """titles -> { requested title: {title, extract, rev} } for the pages that exist."""
    qs = urllib.parse.urlencode({
        "action": "query", "format": "json", "formatversion": "2", "redirects": "1",
        "prop": "extracts|revisions", "exintro": "1", "explaintext": "1", "exlimit": "max",
        "rvprop": "ids", "titles": "|".join(t.replace("_", " ") for t in titles),
    })
    data = get(API + "?" + qs).get("query", {})
    # requested -> final title (the API normalises "_" and follows redirects)
    step = {}
    for n in data.get("normalized", []):
        step[n["from"]] = n["to"]
    for r in data.get("redirects", []):
        step[r["from"]] = r["to"]
    pages = {p.get("title"): p for p in data.get("pages", []) if not p.get("missing") and p.get("extract")}
    out = {}
    for t in titles:
        name = t.replace("_", " ")
        for _ in range(3):
            name = step.get(name, name)
        p = pages.get(name)
        if p:
            revs = p.get("revisions") or [{}]
            out[t] = {"title": p["title"], "extract": p["extract"], "rev": revs[0].get("revid")}
    return out


def main(path=PANELS, get=fetch, today=None):
    if not os.path.isfile(path):
        print("No docs/data/panels.json in the repo, so there are no panels to fill. Skipping.")
        return
    with open(path, encoding="utf-8") as f:
        panels = json.load(f)
    todo = sorted({p["wiki"] for p in panels if p.get("wiki")})
    found = {}
    for i in range(0, len(todo), BATCH):
        try:
            found.update(lookup(todo[i:i + BATCH], get))
        except Exception as e:  # network trouble: keep going with what we have
            print("Wikipedia lookup failed:", e, file=sys.stderr)
        time.sleep(1)  # be gentle with their servers
    today = today or time.strftime("%Y-%m-%d", time.gmtime())
    changed = 0
    for p in panels:
        hit = found.get(p.get("wiki"))
        if not hit:
            continue
        text, shortened = tidy(hit["extract"])
        if not text:
            continue
        src = {"name": "Wikipedia", "title": hit["title"], "url": wiki_url(hit["title"]), "historyUrl": history_url(hit["title"]),
               "license": LICENSE, "licenseUrl": LICENSE_URL, "rev": hit["rev"], "fetched": today, "shortened": shortened}
        if not p.get("keepSummary"):
            p["summary"] = text
        if p.get("source") != src:
            p["source"] = src
            changed += 1
    if found:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(panels, f, indent=1, ensure_ascii=False)
            f.write("\n")
    print(f"Wikipedia: {len(found)} of {len(todo)} pages found, {changed} panels updated.")


if __name__ == "__main__":
    main()
