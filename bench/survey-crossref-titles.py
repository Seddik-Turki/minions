"""Group Crossref records for three journals in January 2020 by normalized title."""
import argparse
from collections import defaultdict
import json
from urllib.parse import urlencode
from urllib.request import urlopen


def normalized_title(row):
    return " ".join(next(iter(row.get("title", [])), "").casefold().split())


def survey(issn, updates=False):
    params = dict(filter="from-pub-date:2020-01-01,until-pub-date:2020-01-31", rows=1000,
                  select="DOI,title,update-to" if updates else "DOI,title,volume,issue,page,article-number")
    url = f"https://api.crossref.org/journals/{issn}/works?" + urlencode(params)
    with urlopen(url, timeout=60) as response:
        data = json.load(response)["message"]
    rows = data["items"]
    if len(rows) != data["total-results"] or len({r["DOI"].lower() for r in rows}) != len(rows):
        raise ValueError("Incomplete or repeated records in journal-month response")
    if updates:
        by_doi = {row["DOI"].lower(): row for row in rows}
        edges = []
        for notice in rows:
            for update in notice.get("update-to", []):
                target = by_doi.get(update["DOI"].lower())
                notice_title = normalized_title(notice)
                target_title = normalized_title(target) if target else ""
                edges.append(dict(notice=notice["DOI"], target=update["DOI"], kind=update.get("type"),
                                  source=update.get("source"), targetInSample=target is not None,
                                  sameTitle=notice_title == target_title if notice_title and target_title else None))
        edges.sort(key=lambda edge: (edge["notice"], edge["target"]))
        return dict(issn=issn, url=url, records=len(rows), edges=edges)
    groups = defaultdict(list)
    for row in rows:
        title = normalized_title(row)
        if title:
            groups[title].append({key: row[key] for key in ("DOI", "volume", "issue", "page", "article-number") if key in row})
    collisions = {title: sorted(values, key=lambda r: r["DOI"]) for title, values in sorted(groups.items()) if len(values)>1}
    return dict(issn=issn, url=url, records=len(rows), titled=sum(map(len, groups.values())), collisions=collisions)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--updates", action="store_true", help="Trace update-to edges to targets in the journal-month sample")
    args = parser.parse_args()
    print(json.dumps([survey(issn, args.updates) for issn in ("0028-0836", "0036-8075", "1756-1833")], indent=2))
