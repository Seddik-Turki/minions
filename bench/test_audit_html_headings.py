import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class HeadingAuditTest(unittest.TestCase):
    def test_block_sequence_digest(self):
        script = Path(__file__).with_name("audit-html-headings.py")
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "index.html"
            for blocks in ([], ["A", "B"], ["B", "A"], ["A", "A"], ["A"], ["AB"], ["", "AB"]):
                page.write_text("<pre>outside</pre><main>" + "".join(
                    f"<pre><b>{text}</b></pre>" for text in blocks) + "</main>", encoding="utf-8")
                raw = b"".join(hashlib.sha256(text.encode()).digest() for text in blocks)
                output = subprocess.check_output([sys.executable, script, page, "--scope", "main",
                                                  "--block-sequence-sha256"])
                self.assertEqual(json.loads(output), {"blocks": len(blocks), "sha256": hashlib.sha256(raw).hexdigest()})

    def test_expected_sequence_rejects_stale_review(self):
        script = Path(__file__).with_name("audit-html-headings.py")
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "index.html"
            cmd = [sys.executable, script, page, "--scope", "main", "--block-sequence-sha256"]
            page.write_text("<main><pre>A</pre><pre>B</pre></main>")
            original = subprocess.check_output(cmd)
            pin = json.loads(original)["sha256"].upper()
            page.write_text("<main>New prose<pre>A</pre><pre>B</pre></main>")
            self.assertEqual(subprocess.check_output([*cmd, "--expect-block-sequence-sha256", pin]), original)
            page.write_text("<main><pre>B</pre><pre>A</pre></main>")
            for supplied, status in [(pin, 1), ("invalid", 2)]:
                result = subprocess.run([*cmd, "--expect-block-sequence-sha256", supplied], capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (status, b""))
                self.assertTrue(result.stderr)

    def test_compare_blocks_first_difference(self):
        script = Path(__file__).with_name("audit-html-headings.py")
        with tempfile.TemporaryDirectory() as directory:
            old, new = [Path(directory) / name for name in ("old.html", "new.html")]
            for before, after, expected in [("AB", "AB", None), ("ABC", "ACB", 2), ("A", "AA", 2),
                                            ("AB", "A", 2), ("", "A", 1), ("", "", None)]:
                for page, blocks in [(old, before), (new, after)]:
                    page.write_text("<main>" + "".join(f"<pre>{x}</pre>" for x in blocks) + "</main>")
                cmd = [sys.executable, script, new, "--compare-blocks", old, "--scope", "main", "--require-main"]
                self.assertEqual(json.loads(subprocess.check_output(cmd)), {
                    "previousBlocks": len(before), "currentBlocks": len(after), "firstDifference": expected})
            old.write_text("<pre>outside</pre>")
            result = subprocess.run(cmd, capture_output=True)
            self.assertEqual((result.returncode, result.stdout), (1, b""))
            self.assertIn(b"no main landmark", result.stderr)

    def test_review_window_handles_empty_sides_and_trimmed_suffix(self):
        script = Path(__file__).with_name("audit-html-headings.py")
        with tempfile.TemporaryDirectory() as directory:
            old, new = [Path(directory) / name for name in ("old.html", "new.html")]
            for before, after, window in [("ABA", "ABA", None), ("ABBA", "ABA", (3, 1, 0)),
                                          ("AC", "ABC", (2, 0, 1)), ("ABCZ", "AXYZ", (2, 2, 2)),
                                          ("", "AA", (1, 0, 2)), ("AB", "", (1, 2, 0))]:
                for page, text in [(old, before), (new, after)]:
                    page.write_text("".join(f"<pre>{x}</pre>" for x in text))
                cmd = [sys.executable, script, new, "--compare-blocks", old, "--review-window"]
                result = json.loads(subprocess.check_output(cmd))
                expected = None if window is None else dict(zip(("firstBlock", "previousCount", "currentCount"), window))
                self.assertEqual(result["reviewWindow"], expected)
            invalid = subprocess.run([sys.executable, script, new, "--review-window"], capture_output=True)
            self.assertEqual((invalid.returncode, invalid.stdout), (2, b""))

    def test_json_key_audit(self):
        script = Path(__file__).with_name("audit-html-headings.py")
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "index.html"
            blocks = [r'[{"o":{"x":1,"\u0078":2}}]', '[{"x":1},{"x":2}]', '{"x":1,"x":2} trailing',
                      'NaN', '42', '""']
            page.write_text("<pre>42</pre><main>\n" + "\n".join(f"<pre>{x}</pre>" for x in blocks) + "</main>")
            result = json.loads(subprocess.check_output([sys.executable, script, page, "--scope", "main",
                                                         "--audit-json-keys"]))
            self.assertEqual(result, {"blocks": 6, "parsed": 4, "findings": [
                {"number": 1, "line": 2, "column": 1, "repeats": [{"key": "x", "occurrences": 2}]}]})

    def test_property_fragments_are_opt_in(self):
        script = Path(__file__).with_name("audit-html-headings.py")
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "examples.html"
            blocks = ['"hello"', '"x":1,"x":2', '  ', '"k":{"b":1,"b":2} trailing', '"k":{"b":1,"b":2}']
            page.write_text("".join(f"<pre>{x}</pre>" for x in blocks))
            cmd = [sys.executable, script, page, "--audit-json-keys"]
            self.assertEqual(json.loads(subprocess.check_output(cmd)), {"blocks": 5, "parsed": 1, "findings": []})
            report = json.loads(subprocess.check_output([*cmd, "--include-property-fragments"]))
            self.assertEqual((report["parsed"], report["propertyFragments"]), (1, 2))
            self.assertEqual([(r["number"], r["repeats"], r["propertyFragment"]) for r in report["findings"]],
                             [(2, [{"key": "x", "occurrences": 2}], True), (5, [{"key": "b", "occurrences": 2}], True)])

    def test_finding_digest_survives_a_moved_fragment(self):
        script = Path(__file__).with_name("audit-html-headings.py")
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "index.html"
            example = '<pre>"a":1,\n"a":2</pre>'
            page.write_text(example)
            cmd = [sys.executable, script, page]
            audit = subprocess.check_output([*cmd, "--audit-json-keys", "--include-property-fragments",
                                             "--finding-digests"])
            digest = json.loads(audit)["findings"][0]["sha256"]
            page.write_text("<pre>0</pre>" + example)
            self.assertEqual(json.loads(subprocess.check_output(
                [*cmd, "--read-block", "2", "--expect-block-sha256", digest]))["number"], 2)
            page.write_text("<pre>0</pre>" + example.replace("1", "3"))
            stale = subprocess.run([*cmd, "--read-block", "2", "--expect-block-sha256", digest],
                                   capture_output=True)
            self.assertEqual((stale.returncode, stale.stdout), (1, b""))

    def test_article_and_navigation_on_one_page(self):
        script = Path(__file__).with_name("audit-html-headings.py")
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "index.html"
            page.write_text('<main><h1>A</h1><nav><h5>B</h5></nav>\n'
                            'é<h3>C</h3></main><div role="main"><h6>D</h6></div>',
                            encoding="utf-8")
            for scope, expected in [("page", [(1, 5), (3, 6)]), ("main", [(1, 3)])]:
                output = subprocess.check_output([sys.executable, script, page, "--scope", scope])
                report = json.loads(output)
                self.assertEqual(report["mainLandmarks"], 2)
                self.assertEqual([(p["from"]["level"], p["to"]["level"])
                                  for p in report["jumps"]], expected)
                if scope == "main":
                    self.assertEqual(report["jumps"][0]["to"], {"line": 2, "column": 2, "level": 3})

    def test_inventory_text_positions_and_scope(self):
        script = Path(__file__).with_name("audit-html-headings.py")
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "index.html"
            page.write_text("<nav><h4>Skip</h4></nav>\n<main>😀<h2>A &amp; <b>B</b>\n"
                            " C</h2><h3/></main><main><h1>Last", encoding="utf-8")
            command = [sys.executable, script, page, "--scope", "main"]
            basic = json.loads(subprocess.check_output(command))
            report = json.loads(subprocess.check_output([*command, "--inventory"]))
            self.assertEqual(report.pop("inventory"), [
                {"line": 2, "column": 8, "level": 2, "text": "A & B C"},
                {"line": 3, "column": 8, "level": 3, "text": ""},
                {"line": 3, "column": 26, "level": 1, "text": "Last"}])
            self.assertEqual(report, basic)

    def test_find_all_headings_with_parent_and_landmark_boundaries(self):
        script = Path(__file__).with_name("audit-html-headings.py")
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "index.html"
            page.write_text("<main><h1>A</h1><h3>x &amp; y</h3><nav><h3>x &amp; y</h3></nav>"
                            "<div role='main'><h3>x &amp; y</h3></div><h2>x &amp; y</h2></main>"
                            "<main><h1>B</h1><h2>x &amp; y</h2></main>", encoding="utf-8")
            base = [sys.executable, script, page, "--scope", "main"]
            cmd = [*base, "--find-heading", " x  & y "]
            matches = json.loads(subprocess.check_output(cmd))["matches"]
            self.assertEqual([m["parent"] for m in matches], ["A", None, "A", "B"])
            self.assertEqual(json.loads(subprocess.check_output([*cmd, "--parent-heading", "A"])),
                             {"matches": [matches[0], matches[2]]})
            self.assertEqual(json.loads(subprocess.check_output([*base, "--find-heading", "X & Y"])),
                             {"matches": []})
            for args in [["--parent-heading", "A"], ["--inventory", "--find-heading", "A"]]:
                rejected = subprocess.run([*base, *args], capture_output=True)
                self.assertEqual((rejected.returncode, rejected.stdout), (2, b""))

    def test_fragment_links_check_target_identity_and_scope(self):
        script = Path(__file__).with_name("audit-html-headings.py")
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "page.html"
            page.write_text('<main><section id="café"><h2 id="title">Intro'
                            '<a class="headerlink" href="#caf%C3%A9"></a>'
                            '<a class="headerlink" href="#caf%C3%A9"></a>'
                            '<a class="headerlink" href="#title"></a>'
                            '<a class="headerlink" href="#outside"></a>'
                            '<a class="headerlink" href="other#title"></a></h2></section>'
                            '<h3 id="dup">Next<a class="headerlink" href="#dup"></a></h3></main>'
                            '<nav id="outside"><b id="dup"></b></nav>', encoding="utf-8")
            cmd = [sys.executable, script, page, "--scope", "main", "--fragment-links"]
            inventory = json.loads(subprocess.check_output([*cmd, "--inventory"]))["inventory"]
            self.assertEqual([x["fragmentLinks"] for x in inventory], [["#caf%C3%A9", "#title"], []])
            found = json.loads(subprocess.check_output([*cmd, "--find-heading", "Intro"]))["matches"]
            self.assertEqual(found, [{**inventory[0], "parent": None}])
            rejected = subprocess.run(cmd, capture_output=True)
            self.assertEqual((rejected.returncode, rejected.stdout), (2, b""))

    def test_read_block_preserves_decoded_text_and_checks_digest(self):
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "page.html"
            page.write_bytes("<nav><pre>skip</pre></nav>\r\n<main>é<pre>A&amp;<b>β</b>\r\n"
                             " B</pre><pre></pre></main>".encode())
            cmd = [sys.executable, Path(__file__).with_name("audit-html-headings.py"), page, "--scope", "main"]
            text = "A&β\r\n B"
            digest = hashlib.sha256(text.encode()).hexdigest()
            result = subprocess.check_output([*cmd, "--read-block", "1", "--expect-block-sha256", digest.upper()])
            self.assertEqual(json.loads(result), {"number": 1, "line": 2, "column": 8,
                                                 "text": text, "sha256": digest})
            self.assertEqual(json.loads(subprocess.check_output([*cmd, "--read-block", "2"]))["text"], "")
            for args, code in [(["--read-block", "2", "--expect-block-sha256", digest], 1),
                               (["--read-block", "3"], 1), (["--read-block", "0"], 2),
                               (["--expect-block-sha256", digest], 2)]:
                run = subprocess.run([*cmd, *args], capture_output=True)
                self.assertEqual((run.returncode, run.stdout), (code, b""))

    def test_find_block_digest_reports_all_positions(self):
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "page.html"
            page.write_bytes(b"<pre>A&amp;B\r\n</pre>\n<main><pre>A&amp;B\r\n</pre>\n"
                             b"<pre>other</pre><pre><b>A</b>&amp;B\r\n</pre></main>")
            cmd = [sys.executable, Path(__file__).with_name("audit-html-headings.py"), page,
                   "--scope", "main", "--find-block-sha256"]
            digest = hashlib.sha256(b"A&B\r\n").hexdigest()
            result = json.loads(subprocess.check_output([*cmd, digest.upper()]))
            self.assertEqual(result["matches"], [{"number": 1, "line": 3, "column": 7},
                                                 {"number": 3, "line": 5, "column": 17}])
            self.assertEqual(json.loads(subprocess.check_output([*cmd, "0" * 64])), {"matches": []})
            for args in [["bad"], [digest, "--read-block", "1"], [digest, "--expect-block-sha256", digest]]:
                run = subprocess.run([*cmd, *args], capture_output=True)
                self.assertEqual((run.returncode, run.stdout), (2, b""))

    @unittest.skipUnless(sys.version_info >= (3, 12), "needs 3.12 grammar")
    def test_recipe_grammar_and_prompt_boundary(self):
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "page.html"
            page.write_text("<pre>async def f[T](): pass</pre><pre>def g(): pass\n&gt;&gt;&gt; g()</pre>")
            cmd = [sys.executable, Path(__file__).with_name("audit-html-headings.py"), page, "--recipe-functions"]
            for grammar, number, state, names in [
                    ("3.11", "1", "unparsed", []), ("3.12", "1", "full", ["f"]),
                    ("3.11", "2", "prefix", ["g"])]:
                row = json.loads(subprocess.check_output([*cmd, grammar, "--read-block", number]))
                self.assertEqual(row["parsed"], state)
                self.assertEqual(row["grammar"], grammar)
                self.assertEqual(row["functions"], [{"name": name, "blockLine": 1} for name in names])
            stale = subprocess.run([*cmd, "3.12", "--read-block", "1", "--expect-block-sha256", "0"*64],
                                   capture_output=True)
            self.assertEqual((stale.returncode, stale.stdout), (1, b""))

    def test_read_numbered_prompt(self):
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "page.html"
            page.write_bytes(b"<pre>&gt;&gt;&gt; f()\r\n1\r\n&gt;&gt;&gt; f()\r\n2\r\n</pre>")
            cmd = [sys.executable, Path(__file__).with_name("audit-html-headings.py"), page]
            for number in (1, 2):
                result = json.loads(subprocess.check_output([*cmd, "--read-block", "1", "--prompt", str(number)]))
                self.assertEqual((result["prompt"], result["source"], result["expectedOutput"]),
                                 (number, "f()\n", f"{number}\n"))
                self.assertNotIn("text", result)
                self.assertNotIn("setup", result)
                with_setup = json.loads(subprocess.check_output(
                    [*cmd, "--read-block", "1", "--prompt", str(number), "--include-setup"]))
                expected_setup = [] if number == 1 else [{"source": "f()\n", "expectedOutput": "1\n"}]
                self.assertEqual(with_setup, {**result, "setup": expected_setup})
            for args, status in [(["--include-setup"], 2), (["--prompt", "1"], 2), (["--read-block", "1", "--prompt", "0"], 2),
                                 (["--read-block", "1", "--prompt", "3"], 1)]:
                run = subprocess.run([*cmd, *args], capture_output=True)
                self.assertEqual((run.returncode, run.stdout), (status, b""))

    def test_setup_from_returns_only_the_requested_suffix(self):
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "page.html"
            page.write_text("<pre>>>> x = 10\n>>> x += 1\n>>> print(x)\n11\n</pre>")
            cmd = [sys.executable, Path(__file__).with_name("audit-html-headings.py"), page, "--read-block", "1"]
            target = [*cmd, "--prompt", "3"]
            full = json.loads(subprocess.check_output([*target, "--include-setup"]))
            for first in (1, 2, 3):
                result = json.loads(subprocess.check_output([*target, "--setup-from", str(first)]))
                self.assertEqual(result, {**full, "setupFrom": first, "setup": full["setup"][first - 1:]})
            for args in ([*target, "--setup-from", "0"], [*target, "--setup-from", "4"],
                         [*cmd, "--setup-from", "1"], [*target, "--include-setup", "--setup-from", "2"]):
                result = subprocess.run(args, capture_output=True)
                self.assertEqual((result.returncode, result.stdout), (2, b""))

    def test_prompt_preserves_inline_directives_in_source_and_setup(self):
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "page.html"
            page.write_text("<pre>>>> unknown()  #doctest: +SKIP\n"
                            ">>> print('a b')  # doctest: +NORMALIZE_WHITESPACE\na   b\n</pre>",
                            encoding="utf-8")
            result = json.loads(subprocess.check_output(
                [sys.executable, Path(__file__).with_name("audit-html-headings.py"), page,
                 "--read-block", "1", "--prompt", "2", "--include-setup"]))
            self.assertEqual(result["source"], "print('a b')  # doctest: +NORMALIZE_WHITESPACE\n")
            self.assertEqual(result["expectedOutput"], "a   b\n")
            self.assertEqual(result["setup"], [{"source": "unknown()  #doctest: +SKIP\n", "expectedOutput": ""}])

    def test_required_landmark(self):
        script = Path(__file__).with_name("audit-html-headings.py")
        with tempfile.TemporaryDirectory() as directory:
            page = Path(directory) / "index.html"
            for markup, expected in [("<h1>A</h1>", 1), ("<main></main>", 0)]:
                page.write_text(markup, encoding="utf-8")
                run = subprocess.run([sys.executable, script, page, "--scope", "main", "--require-main"],
                                     capture_output=True)
                self.assertEqual(run.returncode, expected)
                if expected:
                    self.assertEqual(run.stdout, b"")
                    self.assertIn(b"no main landmark", run.stderr)
                else:
                    self.assertEqual(json.loads(run.stdout)["headings"], 0)
