"""Group Crossref records for three journals in January 2020 by normalized title."""
from collections import defaultdict
import json
from urllib.parse import urlencode
from urllib.request import urlopen


def survey(issn):
    params = dict(filter="from-pub-date:2020-01-01,until-pub-date:2020-01-31", rows=1000,
                  select="DOI,title,volume,issue,page,article-number")
    url = f"https://api.crossref.org/journals/{issn}/works?" + urlencode(params)
    with urlopen(url, timeout=60) as response:
        data = json.load(response)["message"]
    rows = data["items"]
    if len(rows) != data["total-results"] or len({r["DOI"].lower() for r in rows}) != len(rows):
        raise ValueError("Incomplete or repeated records in journal-month response")
    groups = defaultdict(list)
    for row in rows:
        title = " ".join(next(iter(row.get("title", [])), "").casefold().split())
        if title:
            groups[title].append({key: row[key] for key in ("DOI", "volume", "issue", "page", "article-number") if key in row})
    collisions = {title: sorted(values, key=lambda r: r["DOI"]) for title, values in sorted(groups.items()) if len(values)>1}
    return dict(issn=issn, url=url, records=len(rows), titled=sum(map(len, groups.values())), collisions=collisions)


if __name__ == "__main__":
    print(json.dumps([survey(issn) for issn in ("0028-0836", "0036-8075", "1756-1833")], indent=2))
