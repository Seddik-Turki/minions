"""Regression checks for external-link review accounting.

From the repository root, run with the parser versions used by the replay:
    uv run --no-project --python 3.12 --with markdown-it-py==4.0.0 --with html5lib==1.1 python -m unittest discover -s bench -p test_external_link_plan.py
Add --offline after 'uv run' when the packages are already cached.
"""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


@unittest.skipUnless(importlib.util.find_spec("markdown_it") and importlib.util.find_spec("html5lib"),
                     "requires the compare-markdown-presets.py script dependencies")
class ExternalLinkPlanTest(unittest.TestCase):
    def test_shared_fetch_completes_only_nonempty_pages_with_all_urls_checked(self):
        with tempfile.TemporaryDirectory() as directory:
            pages = []
            for index, hrefs in enumerate([["https://x.test/", "https://y.test/"],
                                           ["https://x.test/#a", "https://x.test/#b"], ["#local"]]):
                path = Path(directory) / f"{index}.html"
                path.write_text("".join(f'<a href="{href}">link</a>' for href in hrefs), encoding="utf8")
                pages.append(path)
            cmd = [sys.executable, Path(__file__).with_name("compare-markdown-presets.py"), "--external-link-plan", *pages]
            self.assertNotIn("pageCoverage", json.loads(subprocess.check_output(cmd)))
            for urls, expected in [(["https://x.test/"], [False, True, False]),
                                   (["https://x.test/", "https://y.test/"], [True, True, False])]:
                args = [arg for url in urls for arg in ("--checked-url", url)]
                rows = json.loads(subprocess.check_output(cmd + args))["pageCoverage"]
                self.assertEqual([row["requiredUrls"] for row in rows], [2, 1, 0])
                self.assertEqual([row["complete"] for row in rows], expected)

    def test_retry_packet_renumbers_only_referring_pages(self):
        url = "https://example.test/doc"
        with tempfile.TemporaryDirectory() as directory:
            pages = []
            for i, destinations in enumerate([["https://other.test/"], ["#local", url + "#one"], [], [url, url + "#two"]]):
                page = Path(directory) / f"page {i}.html"
                page.write_text("".join(f'<a href="{s}">link</a>' for s in destinations), encoding="utf8")
                pages.append(page)
            cmd = [sys.executable, Path(__file__).with_name("compare-markdown-presets.py"), "--external-link-plan", *pages]
            data = subprocess.check_output(cmd + ["--retry-url", url])
            report = json.loads(data)
            self.assertEqual(report["pages"], [str(pages[1]), str(pages[3])])
            self.assertEqual(report["occurrences"], 3)
            self.assertEqual([job["url"] for job in report["jobs"]], [url])
            rows = report["jobs"][0]["locations"]
            self.assertEqual([(r["page"], r["anchorPosition"], r["suffix"]) for r in rows],
                             [(1, 2, "#one"), (2, 1, ""), (2, 2, "#two")])
            self.assertEqual(data, (json.dumps(report, ensure_ascii=False, separators=(",", ":")) + "\n").encode())
            combined = json.loads(subprocess.check_output(cmd + ["--retry-url", url, "--retry-url", "https://other.test/",
                                                                  "--retry-url", url]))
            self.assertEqual(combined["pages"], [str(pages[i]) for i in (0, 1, 3)])
            self.assertEqual(combined["occurrences"], 4)
            self.assertEqual([job["url"] for job in combined["jobs"]], ["https://other.test/", url])
            self.assertEqual([r["page"] for r in combined["jobs"][1]["locations"]], [2, 3, 3])
            for args in [["--retry-url", url, "--retry-url", url + "#one"], ["--retry-url", url, "--checked-url", url]]:
                failure = subprocess.run(cmd + args, capture_output=True)
                self.assertEqual((failure.returncode, failure.stdout), (2, b""))

    def test_saved_assignment_rejects_changed_citation_mapping(self):
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "example.html"
            anchor = '<a href="https://example.test/#one">visit</a>'
            page.write_text(anchor, encoding="utf8")
            cmd = [sys.executable, Path(__file__).with_name("compare-markdown-presets.py"),
                   "--external-link-plan", page, "--assign-workers", "2"]
            result = subprocess.check_output(cmd)
            report = json.loads(result)
            self.assertEqual(report["assignments"], [{"worker": 1, "jobs": [1], "pages": [1]}])
            guarded = cmd + ["--expected-assignment-sha256", report["assignmentSha256"]]
            self.assertEqual(subprocess.check_output(guarded), result)
            for html in [anchor.replace("#one", "#two"), '<a href="#local"></a>' + anchor]:
                page.write_text(html, encoding="utf8")
                rejected = subprocess.run(guarded, capture_output=True)
                self.assertEqual((rejected.returncode, rejected.stdout), (3, b""))

    def test_locate_old_anchor_keeps_all_exact_destinations(self):
        with tempfile.TemporaryDirectory() as directory:
            before = Path(directory) / "before.html"
            after = Path(directory) / "after.html"
            before.write_text('<a></a><a href="x#one"></a><a href=""></a><a href="gone"></a>', encoding="utf8")
            after.write_text('<a href=""></a><a href="x#one"></a><a href="x#two"></a><a href="x#one"></a>', encoding="utf8")
            cmd = [sys.executable, Path(__file__).with_name("compare-markdown-presets.py"),
                   "--compare-html-links", before, after]
            base = json.loads(subprocess.check_output(cmd))
            for pos, href, matches in [(2, "x#one", [2, 4]), (3, "", [1]), (4, "gone", [])]:
                report = json.loads(subprocess.check_output(cmd + ["--locate-old-anchor", str(pos)]))
                self.assertEqual(report.pop("oldAnchor"), {"position": pos, "href": href,
                                 "matchingPositions": matches, "samePosition": pos in matches})
                self.assertEqual(report, base)
            for pos in (0, 1, 5):
                rejected = subprocess.run(cmd + ["--locate-old-anchor", str(pos)], capture_output=True)
                self.assertEqual((rejected.returncode, rejected.stdout), (2, b""))
