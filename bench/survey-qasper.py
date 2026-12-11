"""Measure top-three lexical retrieval of annotated body evidence in Qasper v0.3."""
import argparse
from collections import Counter
from itertools import combinations
import hashlib
import json
import math
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import unicodedata


def title_prefixes(papers, length):
    groups = {}
    for paper_id, paper in papers.items():
        title = unicodedata.normalize("NFKC", paper["title"]).casefold()
        prefix = " ".join(re.findall(r"\w+", title))[:length]
        groups.setdefault(prefix, []).append(paper_id)
    collisions = {key: ids for key, ids in groups.items() if len(ids) > 1}
    return {"papers": len(papers), "prefixLength": length, "distinctKeys": len(groups),
            "ambiguousPapers": sum(map(len, collisions.values())), "collisions": collisions}


def tokens(text):
    return re.findall(r"[a-z0-9]+", text.lower())


def paragraph_scores(question, vocabulary, frequency, lengths, method):
    query = set(tokens(question["question"]))
    n = len(vocabulary)
    average_length = sum(lengths) / n if n else 0
    scores = []
    for terms, length in zip(vocabulary, lengths):
        score = 0.0
        for word in sorted(query.intersection(terms)):
            df = frequency[word]
            if method == "bm25":
                tf = terms[word]
                normalization = 1.2 * (0.25 + 0.75 * length / average_length)
                score += math.log1p((n - df + 0.5) / (df + 0.5)) * tf * 2.2 / (tf + normalization)
            else:
                score += math.log((n + 1) / (df + 1))
        scores.append(score)
    return scores


def rank_paragraphs(question, vocabulary, frequency, lengths, method):
    scores = paragraph_scores(question, vocabulary, frequency, lengths, method)
    return sorted(range(len(scores)), key=lambda i: -scores[i])


def formula_marker_coverage(papers):
    marker = re.compile(r"\b(?:INLINEFORM|DISPLAYFORM)[0-9]+\b")
    counts = dict.fromkeys(("noEligibleReference", "noMarkedReference", "mixedReferences",
                            "everyReferenceMarked"), 0)
    for paper in papers.values():
        for question in paper["qas"]:
            marked = [any(marker.search(text) for text in answer["evidence"])
                      for annotation in question["answers"]
                      if not (answer := annotation["answer"])["unanswerable"]
                      and any(text.strip() for text in answer["evidence"])]
            if not marked:
                state = "noEligibleReference"
            elif all(marked):
                state = "everyReferenceMarked"
            elif any(marked):
                state = "mixedReferences"
            else:
                state = "noMarkedReference"
            counts[state] += 1
    return counts


def evidence_locations(papers):
    widths = (8, 16, 32, 64, 128)
    ambiguous = Counter({width: 0 for width in widths})
    duplicate_locations = []
    row_count = evidence_count = 0
    for paper_id, paper in papers.items():
        positions = {}
        for section, block in enumerate(paper["full_text"], 1):
            for paragraph, text in enumerate(block["paragraphs"], 1):
                if text.strip():
                    positions.setdefault(text, []).append([section, paragraph])
        evidence = {text for q in paper["qas"] for a in q["answers"]
                    for text in a["answer"]["evidence"] if text in positions}
        row_count += sum(map(len, positions.values()))
        evidence_count += len(evidence)
        for width in widths:
            counts = Counter()
            for text, locations in positions.items():
                counts[text[:width]] += len(locations)
            ambiguous[width] += sum(counts[text[:width]] > 1 for text in evidence)
        for text in sorted(evidence):
            if len(positions[text]) > 1:
                duplicate_locations.append({"paper": paper_id, "positions": positions[text]})
    return {"nonblankBodyRows": row_count, "distinctEvidenceTextsWithinPaper": evidence_count,
            "ambiguousAtPrefixWidth": ambiguous, "ambiguousAtFullText": len(duplicate_locations),
            "duplicateLocations": duplicate_locations}


def capture_window_coverage(papers):
    counts = Counter()
    radii = Counter()
    for paper in papers.values():
        rows = [text for section in paper["full_text"] for text in section["paragraphs"] if text.strip()]
        sizes = [len(re.sub(r"\r\n|\r|\n", " ", text).encode("utf-8")) for text in rows]
        bounds = []
        for center in range(len(rows)):
            for radius in range(3, -1, -1):
                start, stop = max(0, center - radius), min(len(rows), center + radius + 1)
                if sum(sizes[start:stop]) <= 4096:
                    break
            else:
                radius, start, stop = -1, center, center
            radii[radius] += 1
            bounds.append((start, stop))
        body = set(rows)
        vocabulary = [Counter(tokens(text)) for text in rows]
        frequency = Counter(word for terms in vocabulary for word in terms)
        lengths = [sum(terms.values()) for terms in vocabulary]
        for question in paper["qas"]:
            counts["questions"] += 1
            refs = [set(a["answer"]["evidence"]) for a in question["answers"]
                    if not a["answer"]["unanswerable"] and a["answer"]["evidence"]]
            refs = [ref for ref in refs if ref <= body]
            if not refs:
                continue
            counts["evaluable"] += 1
            ranked = rank_paragraphs(question, vocabulary, frequency, lengths, "bm25")
            center = ranked[0]
            start, stop = bounds[center]
            window = set(rows[start:stop])
            counts["centerComplete"] += start < stop and any(ref <= {rows[center]} for ref in refs)
            window_complete = any(ref <= window for ref in refs)
            counts["windowComplete"] += window_complete
            budget = sum(sizes[start:stop])
            remaining = budget
            selected = set()
            for index in ranked:
                if sizes[index] <= remaining:
                    selected.add(rows[index])
                    remaining -= sizes[index]
            ranked_complete = any(ref <= selected for ref in refs)
            counts["rankedComplete"] += ranked_complete
            counts["bothComplete"] += ranked_complete and window_complete
            counts["windowBytes"] += budget
            counts["rankedBytes"] += budget - remaining
    return {"largestFittingRadius": dict(sorted(radii.items())), **counts}


def question_window(words, query, width=16):
    if len(words) <= width:
        return " ".join(words)
    hits = [set(tokens(word)) & query for word in words]
    start = max(range(len(words) - width + 1),
                key=lambda i: len(set().union(*hits[i:i + width])))
    return " ".join(words[start:start + width])


def excerpt_capacity(words, spans, width):
    """Classify how many excerpts can display each requested span intact."""
    if any(len(span.split()) > width for span in spans):
        return "spanTooLong"
    matches = set()
    for i in range(max(1, len(words) - width + 1)):
        window = " ".join(words[i:i + width])
        found = frozenset(span for span in spans if span in window)
        if found == spans:
            return "one"
        if found:
            matches.add(found)
    if any(a | b == spans for a, b in combinations(matches, 2)):
        return "two"
    return "moreThanTwo"


def preview_coverage(papers):
    counts = Counter()
    layouts32 = dict.fromkeys(("both", "contiguousOnly", "splitOnly", "neither"), 0)
    beyond_one = dict.fromkeys(("two", "moreThanTwo", "spanTooLong"), 0)
    single_evidence = dict.fromkeys(("openingFits", "laterWindowOnly", "noWindowFits"), 0)
    question_layouts = dict.fromkeys(("both", "leadingOnly", "questionOnly", "neither"), 0)
    layouts = dict.fromkeys(("both", "leadingOnly", "endsOnly", "neither"), 0)
    for paper in papers.values():
        rows = {}
        for section_no, section in enumerate(paper["full_text"], 1):
            for paragraph_no, text in enumerate(section["paragraphs"], 1):
                record = f"Section {section_no}, paragraph {paragraph_no}: " + " ".join(text.split())
                # Upper bound for a leading JS preview: a grapheme boundary can shorten it further.
                prefix = record.encode("utf-16-le")[:600].decode("utf-16-le", errors="ignore")
                rows.setdefault(text, []).append(prefix)
        for question in paper["qas"]:
            for item in question["answers"]:
                answer = item["answer"]
                spans = {" ".join(span.split()) for span in answer["extractive_spans"] if span.strip()}
                if answer["unanswerable"] or not spans:
                    continue
                counts["extractiveAnnotations"] += 1
                evidence = set(answer["evidence"])
                if not evidence or not evidence <= rows.keys():
                    continue
                bodies = [" ".join(text.split()) for text in evidence]
                if not all(any(span in body for body in bodies) for span in spans):
                    continue
                counts["allSpansInFullEvidence"] += 1
                query = set(tokens(question["question"]))
                leading, ends, selected = [], [], []
                for body in bodies:
                    words = body.split()
                    selected.append(question_window(words, query))
                    leading.append(" ".join(words[:16]))
                    if len(words) <= 16:
                        ends.append(body)
                    else:
                        ends.extend((" ".join(words[:8]), " ".join(words[-8:])))
                in_leading = all(any(span in text for text in leading) for span in spans)
                if len(bodies) == 1:
                    words = bodies[0].split()
                    capacity = "one" if in_leading else excerpt_capacity(words, spans, 16)
                    if capacity == "one":
                        single_evidence["openingFits" if in_leading else "laterWindowOnly"] += 1
                        layouts32["both"] += 1
                    else:
                        single_evidence["noWindowFits"] += 1
                        beyond_one[capacity] += 1
                        windows32 = (" ".join(words[i:i + 32]) for i in range(max(1, len(words) - 31)))
                        contiguous = any(all(span in window for span in spans) for window in windows32)
                        if capacity == "two":
                            layouts32["both" if contiguous else "splitOnly"] += 1
                        else:
                            layouts32["contiguousOnly" if contiguous else "neither"] += 1
                in_ends = all(any(span in text for text in ends) for span in spans)
                layout = ("both" if in_ends else "leadingOnly") if in_leading else ("endsOnly" if in_ends else "neither")
                layouts[layout] += 1
                in_selected = all(any(span in text for text in selected) for span in spans)
                if in_selected:
                    question_layouts["both" if in_leading else "questionOnly"] += 1
                else:
                    question_layouts["leadingOnly" if in_leading else "neither"] += 1
                # A location label is metadata; only the visible paragraph text counts.
                previews = [prefix.split(": ", 1)[1] for text in evidence for prefix in rows[text]]
                visible = sum(any(span in prefix for prefix in previews) for span in spans)
                counts["allVisible" if visible == len(spans) else "partlyVisible" if visible else "noneVisible"] += 1
    return {**counts, "allSpansVisibleAt16WordsPerParagraph": layouts,
            "questionWindowVsOpeningAt16Words": question_layouts,
            "singleEvidenceTextContiguous16Words": single_evidence,
            "singleEvidenceBeyondOne16WordWindow": beyond_one,
            "singleEvidenceAt32Words": layouts32}


def visual_evidence(papers):
    counts = Counter()
    companion_text = Counter(visualOnly=0, allExactBody=0, unmatchedText=0)
    visual_minimum = Counter()
    questions_per_single_visual = Counter()
    marker = "FLOAT SELECTED: "
    filename_papers = {}
    for paper_id, paper in papers.items():
        for item in paper["figures_and_tables"]:
            filename_papers.setdefault(item["file"], set()).add(paper_id)
    visual_word = re.compile(r"\b(?:tables?|figures?|figs?)\b", re.IGNORECASE)
    counts["distinctVisualFilenames"] = len(filename_papers)
    counts["filenamesSharedAcrossPapers"] = sum(len(ids) > 1 for ids in filename_papers.values())
    for paper in papers.values():
        single_visual_questions = Counter()
        caption_files = {item["caption"]: item["file"] for item in paper["figures_and_tables"]}
        body = {text for section in paper["full_text"] for text in section["paragraphs"] if text.strip()}
        captions = Counter(item["caption"] for item in paper["figures_and_tables"])
        for question in paper["qas"]:
            evidence_sets = [set(item["answer"]["evidence"]) for item in question["answers"]
                             if not item["answer"]["unanswerable"] and item["answer"]["evidence"]]
            visual_sets = [group for group in evidence_sets if any(e.startswith(marker) for e in group)]
            counts["questionsChecked"] += 1
            mentions_visual = bool(visual_word.search(question["question"]))
            counts["questionsNamingTableOrFigure"] += mentions_visual
            counts["namedVisualWithSelectedEvidence"] += mentions_visual and bool(visual_sets)
            if not visual_sets:
                continue
            counts["questionsWithVisualEvidence"] += 1
            visual_choices = [{e for e in group if e.startswith(marker)} for group in evidence_sets]
            visual_minimum[min(map(len, visual_choices))] += 1
            pooled_visuals = set.union(*visual_choices)
            counts["questionsWithMoreThanThreePooledVisuals"] += len(pooled_visuals) > 3
            if len(pooled_visuals) == 1:
                caption = next(iter(pooled_visuals))[len(marker):]
                if captions[caption] == 1:
                    single_visual_questions[caption_files[caption]] += 1
            counts["allEvidenceSetsIncludeVisual"] += len(visual_sets) == len(evidence_sets)
            counts["exactBodyOnlyAlternative"] += any(group <= body for group in evidence_sets
                                                       if group not in visual_sets)
            for group in visual_sets:
                counts["visualAnnotations"] += 1
                remaining = {text for text in group if not text.startswith(marker)}
                if not remaining:
                    companion_text["visualOnly"] += 1
                elif remaining <= body:
                    companion_text["allExactBody"] += 1
                else:
                    companion_text["unmatchedText"] += 1
                for e in group:
                    if e.startswith(marker):
                        matches = captions[e[len(marker):]]
                        if matches == 1 and len(filename_papers[caption_files[e[len(marker):]]]) > 1:
                            counts["uniqueCaptionWithCrossPaperFilename"] += 1
                        counts["uniqueCaption" if matches == 1 else
                               "ambiguousCaption" if matches else "missingCaption"] += 1
        questions_per_single_visual.update(single_visual_questions.values())
    return {**counts, "visualAnnotationCompanionText": dict(companion_text),
            "minimumVisualsPerReference": dict(sorted(visual_minimum.items())),
            "questionsPerSharedSingleImage": dict(sorted(questions_per_single_visual.items()))}


def caption_search(papers, question_id=None, include_ties=False, packet_tokens=False, export=None):
    payloads = []
    counts = Counter()
    marker = "FLOAT SELECTED: "
    for paper_id, paper in papers.items():
        questions = paper["qas"]
        if export is not None:
            if export[0] != paper_id:
                continue
            by_id = {q["question_id"]: q for q in questions}
            if any(qid not in by_id for qid in export[1:]):
                return None
            questions = [by_id[qid] for qid in export[1:]]
        if question_id is not None:
            questions = [q for q in questions if q["question_id"] == question_id]
            if not questions:
                continue
        figures = paper["figures_and_tables"]
        top_rows, expanded_rows = set(), set()
        packet_questions = []
        vocabulary = [Counter(tokens(row["caption"])) for row in figures]
        frequency = Counter(term for terms in vocabulary for term in terms)
        lengths = [sum(terms.values()) for terms in vocabulary]
        for question in questions:
            scores = paragraph_scores(question, vocabulary, frequency, lengths, "bm25")
            ranked = sorted(range(len(scores)), key=lambda i: -scores[i])
            shortlist_end = min(3, len(ranked))
            while shortlist_end < len(ranked) and scores[ranked[shortlist_end]] == scores[ranked[2]]:
                shortlist_end += 1
            tied_cutoff = shortlist_end > 3
            words = set(tokens(question["question"]))
            matches = [sorted(words.intersection(terms)) for terms in vocabulary]
            matched = [i for i in ranked if matches[i]]
            if question_id is not None:
                return {"paper": paper_id, "question": question["question"],
                        "tieAcrossThirdPlace": tied_cutoff,
                        "candidates": [{**figures[i], "matchedWords": matches[i],
                                        "basis": "wordMatch" if matches[i] else "paperOrder"}
                                       for i in ranked[:shortlist_end if include_ties else 3]]}
            if export is not None:
                packet_questions.append((question["question_id"], question["question"], ranked[:shortlist_end]))
                continue
            references = []
            for annotation in question["answers"]:
                answer = annotation["answer"]
                selected = {e[len(marker):] for e in answer["evidence"] if e.startswith(marker)}
                if selected and not answer["unanswerable"]:
                    references.append(selected)
            if not references:
                continue
            counts["questions"] += 1
            expanded = {figures[i]["caption"] for i in ranked[:shortlist_end]}
            counts["top3IncludingTiesHits"] += any(group <= expanded for group in references)
            top_rows.update(ranked[:3])
            expanded_rows.update(ranked[:shortlist_end])
            if packet_tokens:
                packet_questions.append((question["question_id"], question["question"], ranked[:shortlist_end]))
            counts["top3CaptionRows"] += min(3, len(ranked))
            counts["top3IncludingTiesRows"] += shortlist_end
            counts["largestExpandedShortlist"] = max(counts["largestExpandedShortlist"], shortlist_end)
            counts["tieAcrossThirdPlace"] += tied_cutoff
            if tied_cutoff:
                # Keep every scoring decision and change only the order within ties.
                reversed_ties = sorted(reversed(ranked), key=lambda i: -scores[i])
                forward = {figures[i]["caption"] for i in ranked[:3]}
                backward = {figures[i]["caption"] for i in reversed_ties[:3]}
                forward_hit = any(group <= forward for group in references)
                backward_hit = any(group <= backward for group in references)
                counts["top3HitOnlyForwardTies"] += forward_hit and not backward_hit
                counts["top3HitOnlyReverseTies"] += backward_hit and not forward_hit
            for name, order in (("sourceOrder", range(len(figures))), ("bm25", ranked), ("matched", matched)):
                for k in (1, 3):
                    shortlist = {figures[i]["caption"] for i in order[:k]}
                    counts[f"{name}Top{k}"] += any(group <= shortlist for group in references)
        counts["distinctTop3CaptionRowsWithinPapers"] += len(top_rows)
        counts["distinctExpandedCaptionRowsWithinPapers"] += len(expanded_rows)
        if packet_questions:
            inline, linked, rows = [], [], {}
            for qid, text, indices in packet_questions:
                candidates = [[i, figures[i]["file"], figures[i]["caption"]] for i in indices]
                inline.append([qid, text, candidates])
                linked.append([qid, text, indices])
                rows.update((row[0], row) for row in candidates)
            for packet in ({"paper": paper_id, "questions": inline},
                           {"paper": paper_id, "questions": linked, "rows": list(rows.values())}):
                payloads.append(json.dumps(packet, ensure_ascii=False, separators=(",", ":")))
            if export is not None:
                sizes = payload_token_counts(payloads)
                return payloads[int(sizes[1] < sizes[0])]
    if export is not None:
        return None
    if packet_tokens:
        sizes = payload_token_counts(payloads)
        pairs = list(zip(sizes[::2], sizes[1::2]))
        counts["expandedCaptionPacketTokens"] = {
            "encoding": "o200k_base", "papers": len(pairs),
            "inline": sum(sizes[::2]), "linked": sum(sizes[1::2]),
            "linkedSmallerPapers": sum(linked < inline for inline, linked in pairs),
            "smallerLayoutPerPaper": sum(min(pair) for pair in pairs)}
    return dict(counts) if question_id is None else None


def repeated_citations(papers):
    coordinates = {}
    questions = {}
    for pid, paper in papers.items():
        body = {(s, p): text for s, section in enumerate(paper["full_text"], 1)
                for p, text in enumerate(section["paragraphs"], 1) if text.strip()}
        coordinates[pid] = body
        positions = {}
        for location, text in body.items():
            positions.setdefault(text, []).append(location)
        for question in paper["qas"]:
            citations = set()
            for row in question["answers"]:
                answer = row["answer"]
                if not answer["unanswerable"]:
                    for text in answer["evidence"]:
                        matches = positions.get(text, [])
                        if len(matches) == 1:
                            citations.add(matches[0])
            questions.setdefault(question["question"], []).append((pid, citations))
    counts = Counter(transfers=0, missingCoordinate=0, differentText=0, identicalText=0)
    for entries in questions.values():
        for source, citations in entries:
            for target, _ in entries:
                if source == target:
                    continue
                for location in citations:
                    counts["transfers"] += 1
                    target_text = coordinates[target].get(location)
                    if target_text is None:
                        counts["missingCoordinate"] += 1
                    elif target_text == coordinates[source][location]:
                        counts["identicalText"] += 1
                    else:
                        counts["differentText"] += 1
    return dict(counts)


def extractive_reuse(papers):
    groups = {}
    for paper_id, paper in papers.items():
        for question in paper["qas"]:
            references = set()
            for row in question["answers"]:
                answer = row["answer"]
                spans = tuple(sorted(span.strip() for span in answer["extractive_spans"]))
                if (answer["unanswerable"] or answer["yes_no"] is not None
                        or answer["free_form_answer"].strip() or not spans or not all(spans)):
                    break
                references.add(spans)
            else:
                if references:
                    groups.setdefault(question["question"], []).append((paper_id, references))

    pairs = shared = wordings = 0
    for entries in groups.values():
        previous_pairs = pairs
        for (first_id, first_refs), (second_id, second_refs) in combinations(entries, 2):
            if first_id != second_id:
                pairs += 1
                shared += bool(first_refs & second_refs)
        wordings += pairs > previous_pairs
    return {"wordings": wordings, "pairs": pairs, "sharedReference": shared,
            "disjointReferences": pairs - shared}


def retrieval_cache_keys(papers):
    global_terms = set()
    global_wordings = set()
    local_groups = {}
    local_wordings = set()
    per_question = Counter(paragraphs=0, utf8Bytes=0)
    per_paper = per_question.copy()
    for paper_id, paper in papers.items():
        if paper["qas"]:
            body = [text for section in paper["full_text"] for text in section["paragraphs"] if text.strip()]
            for field, value in (("paragraphs", len(body)), ("utf8Bytes", sum(len(text.encode("utf8")) for text in body))):
                per_paper[field] += value
                per_question[field] += value * len(paper["qas"])
        for question in paper["qas"]:
            wording = question["question"]
            terms = tuple(sorted(set(tokens(wording))))
            global_terms.add(terms)
            global_wordings.add(wording)
            local_wordings.add((paper_id, wording))
            local_groups.setdefault((paper_id, terms), []).append(question["question_id"])
    return {"questionInstances": sum(map(len, local_groups.values())),
            "bodyIndexInput": {"builtPerQuestion": dict(per_question), "builtPerPaper": dict(per_paper)},
            "globalWordings": len(global_wordings), "globalTermSets": len(global_terms),
            "paperScopedWordings": len(local_wordings), "paperScopedTermSets": len(local_groups),
            "reusableRankings": [{"paperId": paper_id, "questionIds": ids}
                                 for (paper_id, _), ids in local_groups.items() if len(ids) > 1]}


def repeated_questions(papers, normalize=False):
    groups = {}
    for paper_id, paper in papers.items():
        for question in paper["qas"]:
            votes = {row["answer"]["unanswerable"] for row in question["answers"]}
            label = next(iter(votes)) if len(votes) == 1 else None
            wording = question["question"]
            if normalize:
                wording = " ".join(wording.casefold().split())
            groups.setdefault(wording, []).append((paper_id, label))
    totals = Counter(crossPaperWordings=0, crossPaperInstances=0, unanimousInstances=0, minimumFixedLabelErrors=0)
    conflicts = []
    for wording, entries in groups.items():
        if len({p for p, _ in entries}) < 2:
            continue
        totals["crossPaperWordings"] += 1
        totals["crossPaperInstances"] += len(entries)
        answerable = sorted(p for p, label in entries if label is False)
        unanswerable = sorted(p for p, label in entries if label is True)
        totals["unanimousInstances"] += len(answerable) + len(unanswerable)
        totals["minimumFixedLabelErrors"] += min(len(answerable), len(unanswerable))
        if any(a != u for a in answerable for u in unanswerable):
            conflicts.append({"question": wording, "answerablePapers": answerable,
                              "unanswerablePapers": unanswerable})
    return {"uniqueWordings": len(groups), **totals, "conflicts": conflicts}


def abstract_coverage(papers):
    counts = Counter()
    for paper in papers.values():
        abstract = " ".join(paper["abstract"].split())
        for question in paper["qas"]:
            annotations = [row["answer"] for row in question["answers"] if not row["answer"]["unanswerable"]]
            has_evidence = has_extract = partial = complete = extract_visible = False
            for annotation in annotations:
                evidence = [" ".join(s.split()) for s in annotation["evidence"] if s.strip()]
                if not evidence:
                    continue
                has_evidence = True
                matches = [s in abstract for s in evidence]
                partial |= any(matches)
                complete |= all(matches)
                spans = [" ".join(s.split()) for s in annotation["extractive_spans"] if s.strip()]
                if spans:
                    has_extract = True
                    extract_visible |= all(s in abstract for s in spans)
            counts["questions"] += 1
            counts["withAnnotatedEvidence"] += has_evidence
            counts["withAnyEvidenceStringInAbstract"] += partial
            counts["withCompleteEvidenceSetInAbstract"] += complete
            counts["withEvidenceAndExtractiveAnswer"] += has_extract
            counts["withCompleteSpanSetInAbstract"] += extract_visible
            counts["withSpanSetButNoCompleteEvidenceSetInAbstract"] += extract_visible and not complete
    return {"papers": len(papers), **counts}


def polarity_agreement(papers):
    counts = Counter()
    relationships = Counter()
    same_vote = Counter()
    held_out = Counter()
    examples = []
    for paper_id, paper in papers.items():
        for question in paper["qas"]:
            by_vote = {True: [], False: []}
            for annotation in question["answers"]:
                answer = annotation["answer"]
                vote = answer["yes_no"]
                if type(vote) is bool and not answer["unanswerable"]:
                    by_vote[vote].append(frozenset(answer["evidence"]))
            frequencies = {vote: Counter(selections) for vote, selections in by_vote.items()}
            for vote, selections in frequencies.items():
                for evidence, occurrences in selections.items():
                    if not evidence:
                        continue
                    same = occurrences > 1  # Exclude the annotation being scored.
                    opposite = evidence in frequencies[not vote]
                    if opposite:
                        held_out["both" if same else "oppositeOnly"] += occurrences
                    else:
                        held_out["sameOnly" if same else "unmatched"] += occurrences
            for selections in by_vote.values():
                nonempty = [selection for selection in selections if selection]
                if len(nonempty) >= 2:
                    first, *later = nonempty
                    differences = sum(selection != first for selection in later)
                    same_vote["groups"] += 1
                    same_vote["groupsWithAlternatives"] += differences > 0
                    same_vote["laterSelections"] += len(later)
                    same_vote["laterSelectionsDifferentFromFirst"] += differences
            yes, no = by_vote[True], by_vote[False]
            if not (yes or no):
                continue
            counts["withBooleanVote"] += 1
            counts["withMultipleBooleanVotes"] += len(yes) + len(no) >= 2
            counts["withOtherAnswerForms"] += len(yes) + len(no) < len(question["answers"])
            if not (yes and no):
                continue
            counts["withOppositeVotes"] += 1
            identical = 0
            for a in yes:
                for b in no:
                    if not a or not b:
                        relationships["missingEvidenceOnEitherSide"] += 1
                    elif a == b:
                        relationships["sameNonemptySet"] += 1
                        identical += 1
                    elif a & b:
                        relationships["partialOverlap"] += 1
                    else:
                        relationships["disjointNonemptySets"] += 1
            if identical:
                examples.append({"paper": paper_id, "questionId": question["question_id"],
                                 "oppositePairsWithSameEvidence": identical})
    return {"questions": counts, "oppositeAnnotationPairs": relationships,
            "sameEvidenceQuestions": examples, "sameVoteFirstReference": same_vote,
            "heldOutVoteByExactEvidence": held_out}


VOTE_STATES = ("unreviewed", "tied", "sole", "can-tie", "stable")


def agreement_audit_queue(papers, seed):
    strata = {}
    for pid, paper in papers.items():
        fold = int.from_bytes(hashlib.sha256(pid.encode()).digest(), "big") % 5
        for question in paper["qas"]:
            seen = set()
            labels = []
            for answer in question["answers"]:
                worker = answer["worker_id"]
                if worker and worker not in seen:
                    seen.add(worker)
                    labels.append(answer["answer"]["unanswerable"])
                    if len(labels) == 2:
                        break
            if len(labels) == 2 and labels[0] == labels[1]:
                qid = question["question_id"]
                payload = json.dumps([seed, pid, qid], separators=(",", ":")).encode()
                rank = hashlib.sha256(payload).digest()
                strata.setdefault((fold, labels[0]), []).append((rank, pid, qid, question["question"]))
    selected = [row for rows in strata.values() for row in sorted(rows)[:2]]
    return [{"paper": pid, "questionId": qid, "question": text}
            for _, pid, qid, text in sorted(selected)]


def abstention_votes(papers, select=None, *, group_for_review=False):
    states = dict.fromkeys(VOTE_STATES, 0)
    matching_questions = []
    review_by_paper = {}
    groups = Counter()
    evidence = {label: {"withSelectedEvidence": 0, "withoutSelectedEvidence": 0}
                for label in ("answerable", "unanswerable")}
    for paper_id, paper in papers.items():
        for question in paper["qas"]:
            votes = [annotation["answer"]["unanswerable"] for annotation in question["answers"]]
            if any(type(vote) is not bool for vote in votes):
                raise ValueError("expected boolean unanswerable labels")
            for annotation, vote in zip(question["answers"], votes):
                selected = any(text.strip() for text in annotation["answer"]["evidence"])
                label = "unanswerable" if vote else "answerable"
                evidence[label]["withSelectedEvidence" if selected else "withoutSelectedEvidence"] += 1
            abstain = sum(votes)
            answerable = len(votes) - abstain
            groups[(answerable, abstain)] += 1
            if not votes:
                state = "unreviewed"
            elif answerable == abstain:
                state = "tied"
            elif len(votes) == 1:
                state = "sole"
            elif abs(answerable - abstain) == 1:
                state = "can-tie"
            else:
                state = "stable"
            states[state] += 1
            if group_for_review and state != "stable":
                review_by_paper.setdefault(paper_id, []).append({"questionId": question["question_id"], "state": state})
            if state == select:
                matching_questions.append({"paperId": paper_id, "questionId": question["question_id"]})
    if group_for_review:
        return {"paperCount": len(review_by_paper), "questionCount": sum(map(len, review_by_paper.values())),
                "papers": review_by_paper}
    if select is not None:
        return {"state": select, "count": len(matching_questions), "items": matching_questions}

    paired_questions = matching_pairs = total_pairs = 0
    question_rates = []
    for (answerable, unanswerable), count in groups.items():
        pairs = math.comb(answerable + unanswerable, 2)
        if pairs:
            matches = pairs - answerable * unanswerable
            matching_pairs += count * matches
            total_pairs += count * pairs
            paired_questions += count
            question_rates.append(count * matches / pairs)
    return {
        "questions": sum(groups.values()),
        "noVotes": groups[0, 0],
        "singleRemovalStates": states,
        "pairAgreement": {
            "eligibleQuestions": paired_questions, "agreeingPairs": matching_pairs,
            "totalPairs": total_pairs, "pooledRate": matching_pairs / total_pairs if total_pairs else None,
            "meanQuestionRate": math.fsum(question_rates) / paired_questions if paired_questions else None,
        },
        "evidenceByAnnotation": evidence,
        "unanimouslyAnswerable": sum(n for (a, u), n in groups.items() if a and not u),
        "unanimouslyUnanswerable": sum(n for (a, u), n in groups.items() if u and not a),
        "mixed": {
            "answerableMajority": sum(n for (a, u), n in groups.items() if a > u > 0),
            "tie": sum(n for (a, u), n in groups.items() if a == u and a > 0),
            "unanswerableMajority": sum(n for (a, u), n in groups.items() if u > a > 0),
        },
        "votes": [{"answerable": a, "unanswerable": u, "questions": n}
                  for (a, u), n in sorted(groups.items())],
    }


def read_passage(papers, citation):
    paper_id, _, location = citation.rpartition("/")
    position = re.fullmatch(r"S([1-9][0-9]*)P([1-9][0-9]*)", location)
    if not paper_id or not position:
        raise ValueError("expected a paper-qualified passage ID such as PAPER/S1P1")
    if paper_id not in papers:
        raise ValueError(f"unknown paper ID: {paper_id}")
    section, paragraph = map(int, position.groups())
    sections = papers[paper_id]["full_text"]
    if section > len(sections) or paragraph > len(sections[section - 1]["paragraphs"]):
        raise ValueError(f"unknown passage: {citation}")
    return {"id": citation, "text": sections[section - 1]["paragraphs"][paragraph - 1]}


def read_paper_positions(papers, paper_id, positions):
    if paper_id not in papers:
        raise ValueError(f"unknown paper ID: {paper_id}")
    if not positions:
        raise ValueError("expected at least one paper position")
    if any(not re.fullmatch(r"[0-9]+", value) for value in positions):
        raise ValueError("paper position must be a nonnegative integer")
    requested = list(map(int, positions))
    pending = set(requested)
    found = {}
    index = 0
    for section, entry in enumerate(papers[paper_id]["full_text"], 1):
        for paragraph, text in enumerate(entry["paragraphs"], 1):
            if not text.strip():
                continue
            if index in pending:
                found[index] = {"id": f"{paper_id}/S{section}P{paragraph}", "text": text}
                pending.remove(index)
                if not pending:
                    return [found[key] for key in requested]
            index += 1
    missing = next(value for value, key in zip(positions, requested) if key in pending)
    raise ValueError(f"unknown paper position: {paper_id} {missing}")


def read_paper_position(papers, paper_id, position):
    return read_paper_positions(papers, paper_id, [position])[0]


def passage_identity(passage):
    text = passage["text"]
    return {"id": passage["id"], "length": len(text),
            "textSha256": hashlib.sha256(text.encode("utf-8")).hexdigest()}


def passage_page(passage, offset, cap, stop=None):
    text = passage["text"]
    if not 0 <= offset <= len(text):
        raise ValueError(f"Passage offset must be between 0 and {len(text)}")

    if stop is None:
        stop = len(text)
    if not offset <= stop <= len(text):
        raise ValueError(f"Passage end must be between {offset} and {len(text)}")

    def page(end):
        return {"id": passage["id"], "start": offset, "end": end, "length": len(text),
                "text": text[offset:end]}

    return longest_page(offset, stop, cap, page)


def section_directory(papers, offset, cap):
    ids = sorted(papers)
    if not 0 <= offset <= len(ids):
        raise ValueError(f"Directory offset must be between 0 and {len(ids)}")

    def page(end):
        return {"start": offset, "end": end, "length": len(ids),
                "papers": [[pid, len(papers[pid]["full_text"])] for pid in ids[offset:end]]}

    return longest_page(offset, len(ids), cap, page)


def longest_page(offset, length, cap, page):
    # Each additional item increases the serialized size at a fixed start.
    low, high = min(offset + 1, length), length
    while low < high:
        mid = (low + high + 1) // 2
        if len(passage_reply_bytes(page(mid))) <= cap:
            low = mid
        else:
            high = mid - 1
    return page(low)


def passage_reply_bytes(result):
    return (json.dumps(result) + "\n").encode("utf-8")


def section_passages(papers, paper_id, section_id):
    if paper_id not in papers:
        raise ValueError(f"unknown paper ID: {paper_id}")
    sections = papers[paper_id]["full_text"]
    if not re.fullmatch(r"S[1-9][0-9]*", section_id):
        raise ValueError("expected a one-based section ID such as S1")
    for index, section in enumerate(sections, 1):
        if section_id == f"S{index}":
            return {"paper": paper_id, "section": section_id, "heading": section["section_name"],
                    "paragraphs": [{"id": f"{paper_id}/{section_id}P{number}", "text": text}
                                   for number, text in enumerate(section["paragraphs"], 1) if text.strip()]}
    raise ValueError(f"unknown section {section_id} in paper {paper_id}")


def paper_question(papers, paper_id, question_id):
    if paper_id not in papers:
        raise ValueError(f"unknown paper ID: {paper_id}")
    paper = papers[paper_id]
    questions = [q for q in paper["qas"] if q["question_id"] == question_id]
    if len(questions) != 1:
        raise ValueError(f"expected one question {question_id} in {paper_id}, found {len(questions)}")
    return questions[0]


def annotation_evidence(papers, paper_id, question_id, annotation_id):
    question = paper_question(papers, paper_id, question_id)
    paper = papers[paper_id]
    matches = [a for a in question["answers"] if a["annotation_id"] == annotation_id]
    if len(matches) != 1:
        raise ValueError(f"expected one annotation {annotation_id} for {question_id}, found {len(matches)}")
    positions = {}
    normalized_positions = {}
    headings = {}
    for sec, section in enumerate(paper["full_text"], 1):
        heading = section.get("section_name")
        if heading and heading.strip():
            headings.setdefault(heading, []).append(f"S{sec}")
        for para, text in enumerate(section["paragraphs"], 1):
            if text.strip():
                location = f"S{sec}P{para}"
                positions.setdefault(text, []).append(location)
                normalized_positions.setdefault(" ".join(text.split()), []).append(location)
    answer = matches[0]["answer"]
    evidence = []
    marker = "FLOAT SELECTED: "
    for text in answer["evidence"]:
        entry = {"text": text, "exactBodyLocations": positions.get(text, [])}
        if text.startswith(marker):
            caption = text[len(marker):]
            entry["exactCaptionMatches"] = [
                {"index": i, "file": item["file"]}
                for i, item in enumerate(paper["figures_and_tables"], 1) if item["caption"] == caption
            ]
        elif not entry["exactBodyLocations"]:
            candidates = normalized_positions.get(" ".join(text.split()))
            if candidates:
                entry["whitespaceEquivalentBodyLocations"] = candidates
        if text in headings and not text.startswith(marker):
            entry["exactSectionHeadings"] = headings[text]
        evidence.append(entry)
    result = {"paper": paper_id, "questionId": question_id, "annotationId": annotation_id,
              "unanswerable": answer["unanswerable"], "evidence": evidence}
    cited_sections = {section for entry in evidence for section in entry.get("exactSectionHeadings", [])}
    if cited_sections:
        companions = {entry["text"]: entry["exactBodyLocations"] for entry in evidence
                      if entry["exactBodyLocations"] and "exactSectionHeadings" not in entry
                      and "exactCaptionMatches" not in entry}
        outside = [locations for locations in companions.values()
                   if not any(loc.partition("P")[0] in cited_sections for loc in locations)]
        result["exactCompanionCoverage"] = {"distinctTexts": len(companions),
                                            "coveredTexts": len(companions) - len(outside),
                                            "outsideLocationGroups": outside}
    return result


def outside_section_passages(papers, paper_id, question_id, annotation_id):
    record = annotation_evidence(papers, paper_id, question_id, annotation_id)
    coverage = record.get("exactCompanionCoverage")
    if coverage is None:
        raise ValueError("annotation has no exact section heading")
    text_by_location = {loc: entry["text"] for entry in record["evidence"]
                        for loc in entry["exactBodyLocations"]}
    passages = [{"id": f"{paper_id}/{locations[0]}", "text": text_by_location[locations[0]]}
                for locations in coverage["outsideLocationGroups"]]
    return {"paper": paper_id, "questionId": question_id, "annotationId": annotation_id, "passages": passages}



def reference_packets(question):
    def render(packet):
        return json.dumps(packet, ensure_ascii=False, separators=(",", ":"))

    selections = [annotation["answer"]["evidence"] for annotation in question["answers"]]
    passages = list(dict.fromkeys(text for selection in selections for text in selection))
    ids = {text: index for index, text in enumerate(passages)}
    references = [[ids[text] for text in selection] for selection in selections]
    assert [[passages[index] for index in row] for row in references] == selections
    inline_text = render({"references": selections})
    indexed_text = render({"passages": passages, "references": references})
    return inline_text, indexed_text


def review_json_line(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")


def corroborated_review_rows(paper_id, paper, question_ids=None):
    rows = {}
    sizes = {}
    for section, sec in enumerate(paper["full_text"], 1):
        for paragraph, text in enumerate(sec["paragraphs"], 1):
            row = [section, paragraph, text]
            width = len(review_json_line(row))
            if text not in rows or width < sizes[text]:
                rows[text] = row
                sizes[text] = width

    requested = None if question_ids is None else set(question_ids)
    held = set()
    inline = []
    for question in paper["qas"]:
        options = []
        for annotation in question["answers"]:
            texts = {t for t in annotation["answer"]["evidence"] if t.strip() and not t.startswith("FLOAT SELECTED")}
            if texts and texts <= rows.keys():
                options.append(texts)
        if len(options) < 2:
            continue
        counts = Counter(t for option in options for t in option)
        shared = {t for t, count in counts.items() if count >= 2}
        held.update(shared)
        chosen = min(options, key=lambda option: sum(sizes[t] for t in option - held))
        held.update(chosen)
        # Earlier questions influence the original assignment even when only a later one is retried.
        if requested is not None and question["question_id"] not in requested:
            continue
        passages = sorted(rows[t] for t in shared | chosen)
        inline.append([question["question_id"], question["question"], passages])
    if requested is not None:
        missing = requested.difference(row[0] for row in inline)
        if missing:
            raise ValueError(f"Questions not assigned to {paper_id}: {', '.join(sorted(missing))}")
    return inline


def encode_review_rows(paper_id, inline):
    table = []
    indexed = []
    slots = {}
    for question_id, prompt, passages in inline:
        refs = []
        for passage in passages:
            text = passage[2]
            if text not in slots:
                slots[text] = len(table)
                table.append(passage)
            refs.append(slots[text])
        indexed.append([question_id, prompt, refs])
    return min(review_json_line([paper_id, inline]), review_json_line([paper_id, table, indexed]), key=len)


def corroborated_review_packet(paper_id, paper, question_ids=None):
    return encode_review_rows(paper_id, corroborated_review_rows(paper_id, paper, question_ids))


def plan_review_splits(paper_id, rows, cap, *, tokens=False, byte_limit=None, include_digest=False,
                       include_question_digests=False):
    """Minimize packet count, then aggregate measured size, preserving question order."""
    if byte_limit is not None and not tokens:
        raise ValueError("A secondary byte limit requires token planning")
    if not rows:
        return []
    widths = {}
    if tokens:
        spans = [(start, end) for end in range(1, len(rows) + 1) for start in range(end)]
        bodies = [encode_review_rows(paper_id, rows[a:b]).decode("utf-8") for a, b in spans]
        widths = dict(zip(spans, payload_token_counts(bodies), strict=True))
        if byte_limit is not None:
            byte_sizes = {span: len(body.encode("utf-8")) for span, body in zip(spans, bodies)}
    unit = "tokens" if tokens else "bytes"
    best = [(0, 0)]
    previous = []
    for end in range(1, len(rows) + 1):
        candidates = []
        for start in range(end - 1, -1, -1):
            width = widths[start, end] if tokens else len(encode_review_rows(paper_id, rows[start:end]))
            if byte_limit is not None and byte_sizes[start, end] > byte_limit:
                continue
            if width > cap or best[start] is None:
                if not tokens and start == end - 1:
                    raise ValueError(f"Question {rows[start][0]} requires {width} bytes (limit {cap})")
                continue
            count, total = best[start]
            candidates.append((count + 1, total + width, start))
        if not candidates:
            best.append(None)
            previous.append(None)
            continue
        count, total, start = min(candidates)
        best.append((count, total))
        previous.append(start)
    if best[-1] is None:
        if byte_limit is not None:
            for i, row in enumerate(rows):
                if byte_sizes[i, i+1] > byte_limit:
                    raise ValueError(f"No complete split; question {row[0]} alone requires {byte_sizes[i, i+1]} bytes (limit {byte_limit})")
        i = next(i for i in range(len(rows)) if widths[i, i+1] > cap)
        raise ValueError(f"No complete split within {cap} tokens; question {rows[i][0]} alone requires {widths[i, i+1]}")
    plan = []
    end = len(rows)
    while end:
        start = previous[end-1]
        plan.append({"questionIds": [row[0] for row in rows[start:end]],
                     unit: best[end][1] - best[start][1]})
        if byte_limit is not None:
            plan[-1]["bytes"] = byte_sizes[start, end]
        if include_digest:
            plan[-1]["packetSha256"] = hashlib.sha256(encode_review_rows(paper_id, rows[start:end])).hexdigest()
        if include_question_digests:
            plan[-1]["questionSha256"] = {
                row[0]: hashlib.sha256(encode_review_rows(paper_id, [row])).hexdigest()
                for row in rows[start:end]
            }
        end = start
    return plan[::-1]


def reference_packet_sizes(papers, tokenize=False):
    counts = Counter()
    packets = []
    byte_choices = []
    for paper in papers.values():
        for question in paper["qas"]:
            inline_text, indexed_text = reference_packets(question)
            inline = len(inline_text.encode("utf-8"))
            indexed = len(indexed_text.encode("utf-8"))
            if tokenize:
                packets.extend((inline_text, indexed_text))
                byte_choices.append(indexed < inline)
            counts["questions"] += 1
            counts["inlineBytes"] += inline
            counts["indexedBytes"] += indexed
            counts["smallerPacketBytes"] += min(inline, indexed)
            counts["indexedSmaller"] += indexed < inline
            counts["indexedLarger"] += indexed > inline
            counts["equalSize"] += indexed == inline
    if tokenize:
        sizes = payload_token_counts(packets)
        for inline, indexed, use_index in zip(sizes[::2], sizes[1::2], byte_choices, strict=True):
            chosen = indexed if use_index else inline
            counts["inlineTokens"] += inline
            counts["indexedTokens"] += indexed
            counts["tokensChoosingByBytes"] += chosen
            counts["tokensChoosingByTokens"] += min(inline, indexed)
            counts["byteChoiceCostsMoreTokens"] += chosen > min(inline, indexed)
    return dict(counts)


def evidence_agreement(papers):
    counts = Counter()
    for paper in papers.values():
        body = {p for section in paper["full_text"] for p in section["paragraphs"] if p.strip()}
        for question in paper["qas"]:
            groups = {}
            for annotation in question["answers"]:
                answer = annotation["answer"]
                evidence = frozenset(answer["evidence"])
                spans = frozenset(" ".join(s.split()) for s in answer["extractive_spans"] if s.strip())
                if not answer["unanswerable"] and spans and evidence and evidence <= body:
                    groups.setdefault(evidence, Counter())[spans] += 1
            shared = [variants for variants in groups.values() if sum(variants.values()) >= 2]
            if shared:
                counts["questionsWithSharedEvidence"] += 1
                counts["questionsWithDifferentSpans"] += any(len(v) > 1 for v in shared)
            for variants in shared:
                n = sum(variants.values())
                pairs = n * (n - 1) // 2
                same = sum(k * (k - 1) // 2 for k in variants.values())
                counts["sharedEvidenceGroups"] += 1
                counts["groupsWithDifferentSpans"] += len(variants) > 1
                counts["sameSpanPairs"] += same
                counts["differentSpanPairs"] += pairs - same
    return dict(counts)


def neighboring_positions(top, length):
    return {i for center in top for i in (center - 1, center, center + 1) if 0 <= i < length}


def locate_question(papers, question_id):
    matches = [(paper_id, question) for paper_id, paper in papers.items()
               for question in paper["qas"] if question["question_id"] == question_id]
    if len(matches) > 1:
        raise ValueError(f"ambiguous Qasper question ID: {question_id} ({len(matches)} records)")
    return matches[0] if matches else None


def paper_index(paper):
    rows = [(section_no, paragraph_no, text)
            for section_no, section in enumerate(paper["full_text"], 1)
            for paragraph_no, text in enumerate(section["paragraphs"], 1) if text.strip()]
    vocabulary = [Counter(tokens(text)) for _, _, text in rows]
    frequency = Counter(word for terms in vocabulary for word in terms)
    lengths = [sum(terms.values()) for terms in vocabulary]
    return rows, vocabulary, frequency, lengths


def delivered_passages(paths, rows):
    source = {(section, paragraph): text for section, paragraph, text in rows}
    seen = set()
    for path in paths:
        with path.open(encoding="utf-8-sig") as stream:
            for number, line in enumerate(stream, 1):
                row = json.loads(line)
                if (not isinstance(row, list) or len(row) != 3
                        or any(type(i) is not int for i in row[:2])
                        or not isinstance(row[2], str)
                        or source.get(tuple(row[:2])) != row[2]):
                    raise ValueError(f"{path} line {number} does not match a passage in the selected paper")
                seen.add(tuple(row[:2]))
    return seen


def ranked_passage_packet(papers, question_id, cap, previous=(), *, method="overlap"):
    match = locate_question(papers, question_id)
    if match is None:
        raise ValueError(f"Unknown Qasper question ID: {question_id}")
    paper_id, question = match
    rows, vocab, frequency, lengths = paper_index(papers[paper_id])
    if method == "bm25":
        order = rank_paragraphs(question, vocab, frequency, lengths, method)
    else:
        query = sorted(set(tokens(question["question"])))
        weights = {w: math.log((1+len(rows))/(1+frequency[w])) for w in query}
        scores = [sum(weights[w] for w in query if w in terms) for terms in vocab]
        order = sorted(range(len(rows)), key=lambda i: -scores[i])
    seen = delivered_passages(previous, rows) if previous else set()
    packet = bytearray()
    for i in order:
        if rows[i][:2] in seen:
            continue
        line = (json.dumps(rows[i], ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf8")
        if len(line) <= cap - len(packet):
            packet.extend(line)
    return bytes(packet)


def indexed_handoff(paper_id, question, index, method, rank_range=None, exclude_bm25_top=0):
    rows, vocabulary, frequency, lengths = index
    ranked = rank_paragraphs(question, vocabulary, frequency, lengths, method)
    if rank_range is not None:
        first, last = rank_range
        candidates = enumerate(ranked, 1)
        if exclude_bm25_top:
            prior = ranked if method == "bm25" else rank_paragraphs(question, vocabulary, frequency, lengths, "bm25")
            seen = set(prior[:exclude_bm25_top])
            candidates = ((rank, i) for rank, i in candidates if i not in seen)
        passages = [{"rank": rank, "section": rows[i][0], "paragraph": rows[i][1], "text": rows[i][2]}
                    for rank, i in list(candidates)[first - 1:last]]
        return {"paper": paper_id, "questionId": question["question_id"], "question": question["question"],
                "method": method, "rankedParagraphs": len(ranked), "passages": passages}
    selected = sorted(neighboring_positions(ranked[:3], len(rows)))
    return {"paper": paper_id, "questionId": question["question_id"], "question": question["question"],
            "passages": [{"section": rows[i][0], "paragraph": rows[i][1], "text": rows[i][2]}
                         for i in selected]}


def measure(papers, pilot=False, evidence_present=False, method="overlap", neighbors=False, question_id=None, answerability=False, rank_range=None, exclude_bm25_top=0):
    if question_id is not None:
        match = locate_question(papers, question_id)
        if match is None:
            return None
        paper_id, question = match
        if not answerability:
            return indexed_handoff(paper_id, question, paper_index(papers[paper_id]), method, rank_range, exclude_bm25_top)
        selected_question = question
        papers = {paper_id: papers[paper_id]}
    counts = Counter(papers=len(papers))
    cases = []
    for paper_id, paper in papers.items():
        questions = paper["qas"] if question_id is None else [selected_question]
        rows, vocabulary, frequency, lengths = paper_index(paper)
        paragraphs = [text for _, _, text in rows]
        paragraph_bytes = [len(p.encode("utf-8")) for p in paragraphs] if neighbors else []
        if answerability:
            by_label = {True: [], False: []}
            for question in questions:
                flags = {a["answer"]["unanswerable"] for a in question["answers"]}
                if len(flags) != 1 or not paragraphs:
                    counts["excludedQuestions"] += 1
                    continue
                unanswerable = flags.pop()
                best = max(paragraph_scores(question, vocabulary, frequency, lengths, method))
                by_label[unanswerable].append(best)
                label = "unanswerable" if unanswerable else "answerable"
                counts[label] += 1
                counts[label + "WithPositiveScore"] += best > 0
            if by_label[False] and by_label[True]:
                counts["papersWithBothLabels"] += 1
                for positive in by_label[False]:
                    for negative in by_label[True]:
                        outcome = "answerableHigher" if positive > negative else "unanswerableHigher" if positive < negative else "tie"
                        counts[outcome] += 1
            continue
        body = set(paragraphs)
        for question in questions:
            counts["questions"] += 1
            references = []
            for annotation in question["answers"]:
                answer = annotation["answer"]
                evidence = set(answer["evidence"])
                if not answer["unanswerable"] and evidence and evidence <= body:
                    references.append(evidence)
            if not references and not neighbors:
                continue
            ranked = rank_paragraphs(question, vocabulary, frequency, lengths, method)
            top = ranked[:3]
            if neighbors:
                copies = [i for center in top for i in neighboring_positions([center], len(rows))]
                positions = set(copies)
                section_window = {i for center in top for i in neighboring_positions([center], len(rows))
                                  if rows[i][0] == rows[center][0]}
                counts["sectionWindowPositions"] += len(section_window)
                counts["sectionWindowChangedQuestions"] += section_window != positions
                if references:
                    scoped = {paragraphs[i] for i in section_window}
                    adjacent = {paragraphs[i] for i in positions}
                    extra = [i for i in ranked if i not in section_window][:len(positions) - len(section_window)]
                    refilled = scoped | {paragraphs[i] for i in extra}
                    scoped_hit = any(ref <= scoped for ref in references)
                    adjacent_hit = any(ref <= adjacent for ref in references)
                    refilled_hit = any(ref <= refilled for ref in references)
                    ranked_only = {paragraphs[i] for i in ranked[:len(positions)]}
                    ranked_hit = any(ref <= ranked_only for ref in references)
                    expand = bool({"and", "compare"}.intersection(tokens(question["question"])))
                    counts["wordingExpansions"] += expand
                    counts["wordingExpansionsRequiringMultiple"] += expand and all(len(ref) > 1 for ref in references)
                    counts["wordingPolicyComplete"] += adjacent_hit if expand else ranked_hit
                    counts["wordingGainsVsRanking"] += expand and adjacent_hit and not ranked_hit
                    counts["wordingLossesVsRanking"] += expand and ranked_hit and not adjacent_hit
                    counts["sameSizeRankedComplete"] += ranked_hit
                    counts["sectionWindowComplete"] += scoped_hit
                    counts["crossSectionWindowComplete"] += adjacent_hit
                    counts["refilledSectionWindowComplete"] += refilled_hit
                    counts["refilledOnlyVsAdjacent"] += refilled_hit and not adjacent_hit
                    counts["adjacentOnlyVsRefilled"] += adjacent_hit and not refilled_hit
                counts["overlappingWindowQuestions"] += len(copies) > len(positions)
                counts["windowPassageCopies"] += len(copies)
                counts["windowDistinctPositions"] += len(positions)
                counts["windowCopiedBodyBytes"] += sum(paragraph_bytes[i] for i in copies)
                counts["windowDistinctBodyBytes"] += sum(paragraph_bytes[i] for i in positions)
            if not references:
                continue
            counts["eligible"] += 1
            retrieved = {paragraphs[i] for i in top}
            if any(ref <= retrieved for ref in references):
                counts["complete_top_three"] += 1
            if all(len(ref) > 1 for ref in references):
                counts["requires_multiple"] += 1
                if neighbors:
                    # Three search hits plus their immediately adjacent body paragraphs.
                    window = neighboring_positions(top, len(paragraphs))
                    nearby = {paragraphs[i] for i in window}
                    same_budget = {paragraphs[i] for i in ranked[:len(window)]}
                    nearby_hit = any(ref <= nearby for ref in references)
                    ranked_hit = any(ref <= same_budget for ref in references)
                    outcome = {(True, True): "both", (True, False): "neighbors_only",
                               (False, True): "ranked_only", (False, False): "neither"}[nearby_hit, ranked_hit]
                    counts["window_" + outcome] += 1
                    counts["window_paragraph_positions"] += len(window)
                    # Compare a rank-ordered prefix against the same UTF-8 budget, including LF separators.
                    budget = sum(paragraph_bytes[i] for i in window) + max(0, len(window) - 1)
                    used = 0
                    prefix = []
                    for i in ranked:
                        cost = paragraph_bytes[i] + int(bool(prefix))
                        if used + cost > budget:
                            break
                        prefix.append(paragraphs[i])
                        used += cost
                    prefix_set = set(prefix)
                    prefix_hit = any(ref <= prefix_set for ref in references)
                    counts["byte_cap_nearby_hits"] += nearby_hit
                    counts["byte_cap_ranked_hits"] += prefix_hit
                    counts["byte_cap_nearby_only"] += nearby_hit and not prefix_hit
                    counts["byte_cap_ranked_only"] += prefix_hit and not nearby_hit
                    counts["byte_cap_available"] += budget
                    counts["byte_cap_ranked_used"] += used
                    # A second policy spends leftover space on lower-ranked paragraphs that fit.
                    packed = list(prefix)
                    for i in ranked[len(prefix):]:
                        cost = paragraph_bytes[i] + int(bool(packed))
                        if used + cost <= budget:
                            packed.append(paragraphs[i])
                            used += cost
                    packed_set = set(packed)
                    packed_hit = any(ref <= packed_set for ref in references)
                    counts["byte_cap_packed_hits"] += packed_hit
                    counts["byte_cap_packed_only"] += packed_hit and not nearby_hit
                    counts["byte_cap_nearby_only_vs_packed"] += nearby_hit and not packed_hit
                    counts["byte_cap_packed_used"] += used
                for limit in (8, 16, 32):
                    candidates = {paragraphs[i] for i in ranked[:limit]}
                    if any(len(ref) <= 3 and ref <= candidates for ref in references):
                        counts[f"multiple_top_three_possible_from_{limit}"] += 1
                if any(ref <= retrieved for ref in references):
                    counts["multiple_complete_top_three"] += 1
                if pilot and len(cases) < (6 if evidence_present else 3) and all(c["paper"] != paper_id for c in cases):
                    shortlist = sorted(ranked[:8])
                    passages = [paragraphs[i] for i in shortlist]
                    if evidence_present and not any(len(ref) <= 3 and ref <= set(passages) for ref in references):
                        continue
                    capture = "\n".join(" ".join(p.split()) for p in passages)
                    if len(capture.encode("utf-8")) <= 12000:
                        cases.append({
                            "paper": paper_id, "questionId": question["question_id"],
                            "question": question["question"], "capture": capture,
                            "local": [shortlist.index(i) + 1 for i in top],
                            "references": [sorted(passages.index(p) + 1 for p in ref)
                                           for ref in references if ref <= set(passages)],
                        })
    if question_id is not None:
        return None
    if pilot:
        return cases
    return dict(counts)


def payload_token_counts(payloads):
    script = """
const enc = require('js-tiktoken').getEncoding('o200k_base');
const rows = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
console.log(JSON.stringify(rows.map(row => enc.encode(row, [], []).length)));
"""
    return json.loads(subprocess.check_output(["node", "-e", script], input=json.dumps(payloads).encode()))


def review_body_tokens(papers, budget=None, input_budget=None):
    assignments = abstention_votes(papers, group_for_review=True)["papers"]
    bodies = ["\n\n".join(text for section in papers[pid]["full_text"]
                          for text in section["paragraphs"] if text.strip()) for pid in assignments]
    tokens_by_paper = payload_token_counts(bodies)
    if input_budget is not None:
        packets = []
        for (pid, cases), body in zip(assignments.items(), bodies, strict=True):
            wanted = {case["questionId"] for case in cases}
            questions = [q["question_id"] + " " + q["question"] for q in papers[pid]["qas"]
                         if q["question_id"] in wanted]
            packets.append("Questions\n" + "\n".join(questions) + "\n\nBody\n" + body)
        packet_sizes = payload_token_counts(packets)
        rows = [{"paperId": pid, "bodyTokens": body, "inputTokens": size, "questions": len(assignments[pid])}
                for pid, body, size in zip(assignments, tokens_by_paper, packet_sizes, strict=True)]
        fits = [r for r in rows if r["inputTokens"] <= input_budget]
        return {"encoding": "o200k_base", "inputBudget": input_budget, "papers": len(rows),
                "questions": sum(r["questions"] for r in rows), "fittingPapers": len(fits),
                "fittingQuestions": sum(r["questions"] for r in fits),
                "bodyFitsButInputExceeds": [r for r in rows if r["bodyTokens"] <= input_budget < r["inputTokens"]]}
    if budget is not None:
        oversized = [{"paperId": pid, "bodyTokens": count, "questions": len(assignments[pid])}
                     for pid, count in zip(assignments, tokens_by_paper, strict=True) if count > budget]
        return {"encoding": "o200k_base", "bodyTokenBudget": budget, "papers": len(assignments),
                "fittingPapers": len(assignments) - len(oversized),
                "fittingQuestions": sum(map(len, assignments.values())) - sum(row["questions"] for row in oversized),
                "oversized": oversized}
    grouped = sum(tokens_by_paper)
    separate = sum(count * len(questions) for count, questions in
                   zip(tokens_by_paper, assignments.values(), strict=True))
    return {"encoding": "o200k_base", "papers": len(assignments),
            "questions": sum(map(len, assignments.values())), "perQuestionBodyTokens": separate,
            "perPaperBodyTokens": grouped, "repeatedBodyTokens": separate - grouped}


TERMINAL_OUTPUT_LIMIT = 250_000


def utf16_units(text):
    # The worker uses JavaScript String.length for its terminalOutput limit.
    return len(text.encode("utf-16-le")) // 2


def word_bounded_quote(text, quote):
    left = r"(?<!\w)" if re.match(r"\w", quote[0]) else ""
    right = r"(?!\w)" if re.match(r"\w", quote[-1]) else ""
    return re.search(left + re.escape(quote) + right, text) is not None


def assigned_packet_texts(path, question_id, passage_id=None):
    def unique_fields(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("duplicate field in review packet")
            result[key] = value
        return result

    raw = Path(path).read_bytes()
    encoding = "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    packet = json.loads(raw.decode(encoding), object_pairs_hook=unique_fields)
    if isinstance(packet, dict) and "questions" not in packet and isinstance(packet.get("questionId"), str):
        rows = packet.get("passages")
        if not isinstance(rows, list) or not isinstance(packet.get("question"), str):
            raise ValueError("invalid single-question handoff")
        texts = {}
        for row in rows:
            if (not isinstance(row, dict) or not isinstance(row.get("text"), str)
                    or any(type(row.get(k)) is not int or row[k] < 1 for k in ("section", "paragraph"))):
                raise ValueError("invalid passage in single-question handoff")
            key = f"S{row['section']}P{row['paragraph']}"
            if key in texts:
                raise ValueError(f"duplicate passage coordinate in single-question handoff: {key}")
            texts[key] = row["text"]
        packet = {"paper": packet.get("paper"), "questions": [{"id": packet["questionId"], "passages": texts}]}
    if not isinstance(packet, dict) or not isinstance(packet.get("paper"), str) or not isinstance(packet.get("questions"), list):
        raise ValueError("invalid review packet")
    source = packet.get("passages")
    batch = isinstance(source, list)
    id_field = "questionId" if batch else "id"
    matches = [q for q in packet["questions"] if isinstance(q, dict) and q.get(id_field) == question_id]
    if len(matches) != 1:
        raise ValueError("expected exactly one matching question in review packet")
    refs = matches[0].get("allowedPassages" if batch else "passages")
    if not batch and isinstance(refs, dict) and "passages" not in packet:
        source = refs
    elif not isinstance(refs, list):
        raise ValueError("no supplied passage with that ID for this question")
    if passage_id is not None and passage_id not in refs:
        raise ValueError("no supplied passage with that ID for this question")
    wanted = [passage_id] if passage_id is not None else refs
    if any(not isinstance(key, str) for key in wanted):
        raise ValueError("invalid assigned passage ID")
    if batch:
        ids = set(wanted)
        texts = {}
        for row in source:
            if not isinstance(row, dict) or not isinstance(row.get("id"), str) or row["id"] not in ids:
                continue
            if row["id"] in texts:
                raise ValueError("expected exactly one matching passage with text in batch packet")
            texts[row["id"]] = row.get("text")
        source = texts
    if not isinstance(source, dict) or any(not isinstance(source.get(key), str) for key in wanted):
        raise ValueError("no supplied passage with that ID for this question")
    return packet["paper"], {key: source[key] for key in wanted}


def cited_packet_passage(path, question_id, passage_id):
    paper, texts = assigned_packet_texts(path, question_id, passage_id)
    return {"paper": paper, "questionId": question_id, "passageId": passage_id, "text": texts[passage_id]}


def exclude_writer_answer(question):
    writer = question.get("question_writer")
    return {**question, "answers": [a for a in question["answers"] if not writer or a.get("worker_id") != writer]}


def annotation_attribution(papers, *, changes_only=False):
    def review_ids(dataset):
        assignments = abstention_votes(dataset, group_for_review=True)["papers"]
        return {(pid, row["questionId"]) for pid, rows in assignments.items() for row in rows}

    workers = Counter()
    baseline_counts = Counter()
    omission_deltas = {}
    without_writer_answers = {}
    question_count = annotations = missing_worker = repeats = writer_answered = 0
    for pid, paper in papers.items():
        filtered = []
        for question in paper["qas"]:
            question_count += 1
            answers = question["answers"]
            annotations += len(answers)
            ids = [a.get("worker_id") for a in answers]
            known = [w for w in ids if isinstance(w, str) and w.strip()]
            workers.update(known)
            key = (pid, question["question_id"])
            contributions = Counter()
            margin = 0
            for worker, answer in zip(ids, answers):
                vote = answer["answer"]["unanswerable"]
                if type(vote) is not bool:
                    raise ValueError("expected boolean unanswerable labels")
                signed = 1 if vote else -1
                margin += signed
                if isinstance(worker, str) and worker.strip():
                    contributions[worker] += signed
            # Only contributors to this question can change its review state.
            queued = abs(margin) < 2
            baseline_counts[key] += queued
            for worker, signed in contributions.items():
                delta = int(abs(margin - signed) < 2) - int(queued)
                if delta:
                    omission_deltas.setdefault(worker, Counter())[key] += delta
            missing_worker += len(ids) - len(known)
            repeats += len(known) > len(set(known))
            writer = question.get("question_writer")
            writer_answered += writer in known
            filtered.append(exclude_writer_answer(question))
        without_writer_answers[pid] = {"qas": filtered}
    baseline = {key for key, count in baseline_counts.items() if count}
    filtered_queue = review_ids(without_writer_answers)
    if changes_only:
        def by_paper(ids):
            grouped = {}
            for pid, qid in sorted(ids):
                grouped.setdefault(pid, []).append(qid)
            return grouped

        return {"originalQueue": len(baseline), "queueWithoutWriterAnswers": len(filtered_queue),
                "enteredByPaper": by_paper(filtered_queue - baseline),
                "leftByPaper": by_paper(baseline - filtered_queue)}
    ever_entered, ever_left = set(), set()
    sizes, changed_counts = [], []
    for worker in workers:
        entered, left = set(), set()
        for key, delta in omission_deltas.get(worker, {}).items():
            if key not in baseline and delta > 0:
                entered.add(key)
            elif key in baseline and baseline_counts[key] + delta == 0:
                left.add(key)
        ever_entered.update(entered)
        ever_left.update(left)
        sizes.append(len(baseline) + len(entered) - len(left))
        changed_counts.append(len(entered) + len(left))
    return {"questions": question_count, "annotations": annotations, "distinctWorkerIds": len(workers),
            "annotationsMissingWorkerId": missing_worker, "questionsWithRepeatedWorkerId": repeats,
            "annotationsFromFiveMostFrequentIds": sum(n for _, n in workers.most_common(5)),
            "questionsAnsweredByWriter": writer_answered, "originalQueue": len(baseline),
            "queueWithoutWriterAnswers": len(filtered_queue), "enteredQueue": len(filtered_queue - baseline),
            "leftQueue": len(baseline - filtered_queue),
            "leaveOneWorkerOut": {"scenarios": len(sizes), "smallestQueue": min(sizes, default=None),
                                 "largestQueue": max(sizes, default=None),
                                 "largestMembershipChange": max(changed_counts, default=None),
                                 "everEntered": len(ever_entered), "everLeft": len(ever_left),
                                 "baselineAlwaysQueued": len(baseline - ever_left)}}


def evidence_folds(papers, group_wording=False):
    neighbors = {pid: set() for pid in papers}
    first_paper = {}
    for pid, paper in papers.items():
        body = {text.strip() for text in quote_body(paper).values()}
        cited = {" ".join(e.split()) for q in paper["qas"] for a in q["answers"]
                 if not a["answer"]["unanswerable"] for e in a["answer"]["evidence"]}
        keys = {("evidence", text) for text in cited & body}
        if group_wording:
            keys.update(("question", " ".join(q["question"].casefold().split())) for q in paper["qas"])
        for key in keys:
            other = first_paper.setdefault(key, pid)
            if other != pid:
                neighbors[pid].add(other)
                neighbors[other].add(pid)

    components = []
    unseen = set(papers)
    for pid in sorted(papers):
        if pid not in unseen:
            continue
        members = []
        pending = [pid]
        unseen.remove(pid)
        while pending:
            current = pending.pop()
            members.append(current)
            adjacent = unseen & neighbors[current]
            unseen.difference_update(adjacent)
            pending.extend(adjacent)
        weight = sum(len(papers[p]["qas"]) for p in members)
        components.append((weight, sorted(members)))

    folds = [{"fold": i, "questions": 0, "papers": []} for i in range(5)]
    for weight, members in sorted(components, key=lambda item: (-item[0], item[1])):
        target = min(folds, key=lambda row: (row["questions"], len(row["papers"]), row["fold"]))
        target["questions"] += weight
        target["papers"].extend(members)
    return {"components": len(components), "folds": folds}


def body_passages(paper, coordinate=None):
    for s, section in enumerate(paper["full_text"], 1):
        for p, text in enumerate(section["paragraphs"], 1):
            position = f"S{s}P{p}"
            if (coordinate is None or coordinate == position) and text.strip():
                yield position, text


def locate_title_opening(papers, opening, coordinate, *, passage_opening=None, title_ending=None):
    words = opening.casefold().split()
    ending = title_ending.casefold().split() if title_ending else []
    quoted = passage_opening.split() if passage_opening is not None else []
    matches = []
    for paper_id, paper in papers.items():
        title = paper["title"]
        title_words = title.casefold().split()
        if title_words[:len(words)] != words or (ending and title_words[-len(ending):] != ending):
            continue
        for position, text in body_passages(paper, coordinate):
            if not quoted or text.split()[:len(quoted)] == quoted:
                matches.append({"passageId": f"{paper_id}/{position}", "title": title})
    return {"papersChecked": len(papers), "coordinate": coordinate, "matches": matches}


def abbreviation_definitions(papers, short):
    words = r"\s+".join(c + "[a-z]*" for c in short)
    pattern = re.compile(r"(?<![\w-])((?i:" + words + r"))\s*\(" + re.escape(short) + r"\)", re.ASCII)
    matches = []
    for paper_id, paper in papers.items():
        for position, text in body_passages(paper):
            for match in pattern.finditer(text):
                matches.append({"passageId": f"{paper_id}/{position}", "expansion": match[1]})
    return {"abbreviation": short, "papersChecked": len(papers), "matches": matches}


def quote_body(paper, coordinate=None):
    # Boundary spaces keep punctuation literal and prevent partial-word matches.
    return {position: " " + " ".join(text.split()) + " " for position, text in body_passages(paper, coordinate)}


def quote_locations(body, words, also_words=None, *, ordered=False, max_gap_words=None, opening_only=False):
    needle = " " + " ".join(words) + " "
    second = " " + " ".join(also_words) + " " if also_words else None
    candidates = body.items()
    if opening_only:
        candidates = ((pos, text) for pos, text in body.items() if text.startswith(needle))
    if ordered:
        matches = []
        for position, paragraph in candidates:
            start = paragraph.find(needle)
            # Adjacent excerpts share the boundary space. Their words cannot overlap.
            while start >= 0:
                end = start + len(needle) - 1
                following = paragraph.find(second, end)
                if following < 0:
                    break
                if max_gap_words is None or paragraph.count(" ", end, following) <= max_gap_words:
                    matches.append(position)
                    break
                if opening_only:
                    break
                # Try the last opening that ends before this closing. If it still
                # misses the bound, subsequent openings require a later closing.
                closest = paragraph.rfind(needle, start + 1, following + 1)
                start = closest if closest >= 0 else paragraph.find(needle, start + 1)
        return matches
    return [position for position, paragraph in candidates
            if needle in paragraph and (second is None or second in paragraph)]


def quote_match_summary(matches):
    papers = set()
    count = 0
    location = None
    for count, location in enumerate(matches, 1):
        papers.add(location.rsplit("/", 1)[0])
    return {"matchingPaperCount": len(papers), "matchingParagraphCount": count,
            "uniquePaper": next(iter(papers)) if len(papers) == 1 else None,
            "uniqueParagraph": location if count == 1 else None}


def shortest_quote_extensions(body, position, base):
    if position not in body or not base:
        raise ValueError("--extend-quote requires a nonblank paragraph and quote")
    matches = quote_locations(body, base)
    if position not in matches:
        raise ValueError("quote does not occur in the requested paragraph")
    others = [body[key] for key in matches if key != position]
    words = body[position].split()
    # A paragraph contained verbatim in another has no identifying extension.
    if any(body[position] in paragraph for paragraph in others):
        return {"addedWords": None, "quotes": []}
    starts = [i for i in range(len(words) - len(base) + 1) if words[i:i + len(base)] == base]
    for added in range(len(words) - len(base) + 1):
        width = len(base) + added
        candidates = {}
        for i in starts:
            for start in range(max(0, i - added), min(i, len(words) - width) + 1):
                candidates[" ".join(words[start:start + width])] = None
        unique = [q for q in candidates if all(" " + q + " " not in p for p in others)]
        if unique:
            return {"addedWords": added, "quotes": unique}
    raise AssertionError("full target paragraph must identify its source")


def shortest_unique_prefix(body, words):
    # Any paragraph matching a longer prefix also matches all shorter ones.
    if len(quote_locations(body, words)) != 1:
        return None
    low, high = 1, len(words)
    while low < high:
        mid = (low + high) // 2
        if len(quote_locations(body, words[:mid])) == 1:
            high = mid
        else:
            low = mid + 1
    return low


def neighboring_prefix(paper, position):
    body = dict(body_passages(paper))
    if position not in body:
        raise ValueError("unknown nonblank body paragraph in --neighbor-prefix")
    matches = [location for location, text in body.items() if text == body[position]]
    result = {"paragraph": position, "exactTextLocations": matches, "neighbor": None}
    if len(matches) == 1:
        return result
    # Previous wins equal-length ties. Ignore absent or blank immediate neighbors.
    for side, offset in (("previous", -1), ("next", 1)):
        openings = {}
        for location in matches:
            section, number = location.split("P")
            adjacent = f"{section}P{int(number) + offset}"
            openings[location] = body.get(adjacent, "").split()
        words = openings[position]
        needed = 1
        for location, other in openings.items():
            if location == position:
                continue
            shared = 0
            for left, right in zip(words, other):
                if left != right:
                    break
                shared += 1
            needed = max(needed, shared + 1)
        if needed <= len(words) and (result["neighbor"] is None or needed < result["neighbor"]["wordCount"]):
            result["neighbor"] = {"side": side, "wordCount": needed, "quote": " ".join(words[:needed])}
    return result


def archive_quote_scope(papers, local_matches):
    # Index requested quotes so each paragraph is scanned once for all of them.
    trie = {}
    for quote in local_matches:
        node = trie
        for word in quote.split():
            node = node.setdefault(word, {})
        node[None] = quote

    counts = Counter()
    coordinates = Counter()
    for paper in papers.values():
        for position, paragraph in quote_body(paper).items():
            words = paragraph.split()
            found = set()
            for start, word in enumerate(words):
                node = trie.get(word)
                end = start + 1
                while node is not None:
                    if None in node:
                        found.add(node[None])
                    if end == len(words):
                        break
                    node = node.get(words[end])
                    end += 1
            counts.update(found)
            coordinates.update((quote, position) for quote in found)
    lost = []
    unique = 0
    for quote, citations in local_matches.items():
        if counts[quote] == 1:
            unique += len(citations)
        else:
            for paper, position in citations:
                lost.append({"paper": paper, "position": position, "quote": quote,
                             "paragraphMatches": counts[quote],
                             "matchesAtSamePosition": coordinates[quote, position]})
    return {"uniqueInArchive": unique, "lostAfterRemovingPaperId": lost}


def quote_prefix_survey(papers, width, archive_scope=False):
    count = unique = ambiguous_full = 0
    unique_lengths = Counter()
    local_matches = {}
    omitted_words = []
    fixed_words_for_unique = 0
    example = None
    for pid, paper in papers.items():
        body = quote_body(paper)
        body_texts = Counter(text.strip() for text in body.values())
        cited = {" ".join(e.split()) for q in paper["qas"] for a in q["answers"]
                 if not a["answer"]["unanswerable"] for e in a["answer"]["evidence"]}
        for text in sorted(cited.intersection(body_texts)):
            full_words = text.split()
            omitted_words.append(max(0, len(full_words) - 2 * width))
            words = full_words[:width]
            matches = quote_locations(body, words)
            count += 1
            if len(matches) == 1:
                unique += 1
                if archive_scope:
                    local_matches.setdefault(" ".join(words), []).append((pid, matches[0]))
                fixed_words_for_unique += len(words)
                unique_lengths[shortest_unique_prefix(body, words)] += 1
            ambiguous_full += body_texts[text] > 1
            if example is None and len(matches) > 1 and body_texts[text] == 1:
                example = {"paper": pid, "quote": " ".join(words), "matchingParagraphs": matches}
    omitted_words.sort()
    result = {"openingClosingOmittedWords": {
                "fullyCovered": omitted_words.count(0),
                "over100": sum(n > 100 for n in omitted_words),
                "medianNearestRank": omitted_words[(count - 1) // 2] if count else None,
                "p95NearestRank": omitted_words[(95 * count - 1) // 100] if count else None,
                "maximum": omitted_words[-1] if count else None},
            "maxWords": width, "citedBodyTexts": count, "uniqueQuoteLocation": unique,
            "multipleQuoteLocations": count - unique, "duplicateFullParagraph": ambiguous_full,
            "uniquePrefixLengths": dict(sorted(unique_lengths.items())),
            "fixedWordsForUnique": fixed_words_for_unique,
            "shortestWordsForUnique": sum(n * count for n, count in unique_lengths.items()),
            "example": example}
    if archive_scope:
        result["archiveScope"] = archive_quote_scope(papers, local_matches)
    return result


def repeated_evidence_locations(papers, normalize=False):
    def key(text):
        return " ".join(text.split()) if normalize else text

    affected_papers = repeated_texts = paragraphs = questions = 0
    affected_questions = []
    context_counts = {scope: {"groups": 0, "uniqueByHeading": 0, "uniqueWithNeighbors": 0}
                      for scope in ("allRepeated", "citedRepeated")}
    for pid, paper in papers.items():
        positions = {}
        for s, section in enumerate(paper["full_text"], 1):
            for p, text in enumerate(section["paragraphs"], 1):
                if text.strip():
                    positions.setdefault(key(text), []).append((s, p))
                    paragraphs += 1
        repeated = {text: ids for text, ids in positions.items() if len(ids) > 1}
        affected_papers += bool(repeated)
        repeated_texts += len(repeated)
        cited = set()
        for question in paper["qas"]:
            questions += 1
            evidence = {key(text) for annotation in question["answers"]
                        if not annotation["answer"]["unanswerable"]
                        for text in annotation["answer"]["evidence"] if text.strip()}
            cited.update(evidence.intersection(repeated))
            matches = [[f"S{s}P{p}" for s, p in ids] for text, ids in repeated.items() if text in evidence]
            if matches:
                affected_questions.append({"paper": pid, "question": question["question_id"],
                                           "matchingPositions": matches})
        for text, ids in repeated.items():
            headings, contexts = set(), set()
            for s, p in ids:
                section = paper["full_text"][s - 1]
                heading = section["section_name"]
                rows = section["paragraphs"]
                headings.add(heading)
                contexts.add((heading, key(rows[p - 2]) if p > 1 else None,
                              key(rows[p]) if p < len(rows) else None))
            for scope, counts in context_counts.items():
                if scope == "allRepeated" or text in cited:
                    counts["groups"] += 1
                    counts["uniqueByHeading"] += len(headings) == len(ids)
                    counts["uniqueWithNeighbors"] += len(contexts) == len(ids)
    return {"papers": len(papers), "paragraphs": paragraphs, "questions": questions,
            "papersWithRepeatedText": affected_papers, "repeatedTextsWithinPapers": repeated_texts,
            "affectedQuestions": affected_questions, "locationContext": context_counts}


def coverage_state(refs, body, retrieved, suffix=""):
    if not refs:
        return "noAnswerableReferenceWithEvidence"
    body_refs = [ref for ref in refs if ref <= body]
    if not body_refs:
        return "noCompleteBodyReference"
    if any(ref <= retrieved for ref in body_refs):
        return "complete" + suffix
    if any(ref & retrieved for ref in body_refs):
        return "partial" + suffix
    return "none" + suffix


def paper_evidence_coverage(paper_id, paper, depth):
    rows, vocab, frequency, lengths = paper_index(paper)
    body = {text for _, _, text in rows}
    questions = {state: [] for state in ("complete", "partial", "none",
                 "noAnswerableReferenceWithEvidence", "noCompleteBodyReference")}
    for q in paper["qas"]:
        refs = [{text for text in a["answer"]["evidence"] if text.strip()}
                for a in q["answers"] if not a["answer"]["unanswerable"]]
        ranked = rank_paragraphs(q, vocab, frequency, lengths, "bm25")
        selected = {rows[i][2] for i in ranked[:depth]}
        state = coverage_state([ref for ref in refs if ref], body, selected)
        questions[state].append(q["question_id"])
    return {"paper": paper_id, "method": "bm25", "retrievalDepth": depth, "questionIds": questions}


def shared_review_passages(papers, packet_for=None, depth=3, question_ids=None, packet_budget=None, list_oversized=False):
    if packet_for is not None:
        papers = {packet_for: papers[packet_for]} if packet_for in papers else {}
    assignments = abstention_votes(papers, group_for_review=True)["papers"]
    payloads = []
    comparisons = []
    suffix = "InTopThree" if depth == 3 else "WithinDepth"
    coverage = dict.fromkeys(("noAnswerableReferenceWithEvidence", "noCompleteBodyReference",
                              "complete" + suffix, "partial" + suffix, "none" + suffix), 0)
    normalized_coverage = coverage.copy()
    coverage_by_paper = []
    question_states = {}

    def collapse(text):
        return " ".join(text.split())

    for pid, cases in assignments.items():
        paper = papers[pid]
        wanted = {case["questionId"] for case in cases}
        if question_ids is not None:
            if not set(question_ids) <= wanted:
                return None
            wanted = set(question_ids)
        rows = [(f"S{s}P{p}", text) for s, section in enumerate(paper["full_text"], 1)
                for p, text in enumerate(section["paragraphs"], 1) if text.strip()]
        body_texts = {text for _, text in rows}
        if packet_for is None:
            normalized_body = {collapse(text) for text in body_texts}
        words = [Counter(tokens(text)) for _, text in rows]
        lengths = [sum(row.values()) for row in words]
        frequency = Counter(word for row in words for word in row)
        inline, linked, passages = [], [], {}
        paper_coverage = Counter()
        for question in paper["qas"]:
            if question["question_id"] not in wanted:
                continue
            ranked = rank_paragraphs(question, words, frequency, lengths, "bm25")[:depth]
            selected = dict(rows[i] for i in ranked)
            if packet_for is None:
                refs = [set(answer["evidence"]) for annotation in question["answers"]
                        if not (answer := annotation["answer"])["unanswerable"] and answer["evidence"]]
                retrieved = set(selected.values())
                state = coverage_state(refs, body_texts, retrieved, suffix)
                coverage[state] += 1
                paper_coverage[state] += 1
                if packet_budget is not None:
                    question_states[pid, question["question_id"]] = state
                normalized_refs = [{collapse(text) for text in ref} for ref in refs]
                normalized_coverage[coverage_state(normalized_refs, normalized_body,
                                                   {collapse(text) for text in retrieved}, suffix)] += 1
            common = {"id": question["question_id"], "question": question["question"]}
            inline.append({**common, "passages": selected})
            linked.append({**common, "passages": list(selected)})
            passages.update(selected)
        for original, mapped in zip(inline, linked, strict=True):
            assert list(original["passages"].items()) == [(key, passages[key]) for key in mapped["passages"]]
        for packet in ({"paper": pid, "questions": inline}, {"paper": pid, "questions": linked, "passages": passages}):
            payloads.append(json.dumps(packet, ensure_ascii=False, separators=(",", ":")))
        coverage_by_paper.append(paper_coverage)
        comparisons.append((len(inline), sum(len(q["passages"]) for q in inline), len(passages)))
    if packet_for is not None:
        if not payloads:
            return None
        inline_size, linked_size = payload_token_counts(payloads)
        index = int(linked_size < inline_size)
        units = utf16_units(payloads[index])
        return payloads[index], {"terminalOutputFits": units <= TERMINAL_OUTPUT_LIMIT, "utf16Units": units,
                                 "layout": ("inline", "shared")[index], "encoding": "o200k_base",
                                 "tokens": min(inline_size, linked_size)}
    sizes = payload_token_counts(payloads)
    results = {}
    for name, minimum in [("all", 1), ("multipleQuestions", 2)]:
        indices = [i for i, row in enumerate(comparisons) if row[0] >= minimum]
        results[name] = {"papers": len(indices), "questions": sum(comparisons[i][0] for i in indices),
                         "inlinePassages": sum(comparisons[i][1] for i in indices),
                         "uniquePassages": sum(comparisons[i][2] for i in indices),
                         "inlineTokens": sum(sizes[2*i] for i in indices),
                         "linkedTokens": sum(sizes[2*i+1] for i in indices),
                         "linkedSmaller": sum(sizes[2*i+1] < sizes[2*i] for i in indices)}
    chosen_packets = [payloads[i + int(sizes[i + 1] < sizes[i])] for i in range(0, len(sizes), 2)]
    units = list(map(utf16_units, chosen_packets))
    results["terminalOutput"] = {"limitUtf16Units": TERMINAL_OUTPUT_LIMIT, "largestUtf16Units": max(units, default=0),
                                 "overLimitPapers": sum(length > TERMINAL_OUTPUT_LIMIT for length in units)}
    if packet_budget is not None:
        fitting = [i for i in range(len(comparisons)) if min(sizes[2*i:2*i+2]) <= packet_budget]
        results["packetBudget"] = {"tokens": packet_budget, "fittingPapers": len(fitting),
                                   "fittingQuestions": sum(comparisons[i][0] for i in fitting),
                                   "referenceCoverage": {state: sum(coverage_by_paper[i][state] for i in fitting)
                                                         for state in coverage}}
        # Re-encode the same two export layouts with just one of the assigned questions.
        single_payloads, single_ids = [], []
        oversized = []
        for i, (num_questions, _, _) in enumerate(comparisons):
            paper_size = min(sizes[2*i:2*i+2])
            if paper_size <= packet_budget:
                continue
            packet = json.loads(payloads[2*i])
            pid = packet["paper"]
            if num_questions == 1:
                if list_oversized:
                    oversized.append({"paperId": pid, "questionId": packet["questions"][0]["id"], "tokens": paper_size})
                continue
            for row in packet["questions"]:
                mapped = {**row, "passages": list(row["passages"])}
                for single in ({"paper": pid, "questions": [row]},
                               {"paper": pid, "questions": [mapped], "passages": row["passages"]}):
                    single_payloads.append(json.dumps(single, ensure_ascii=False, separators=(",", ":")))
                single_ids.append((pid, row["id"]))
        single_sizes = payload_token_counts(single_payloads) if single_payloads else []
        recovered = Counter()
        for i, (pid, qid) in enumerate(single_ids):
            size = min(single_sizes[2*i:2*i+2])
            if size <= packet_budget:
                recovered[question_states[pid, qid]] += 1
            elif list_oversized:
                oversized.append({"paperId": pid, "questionId": qid, "tokens": size})
        recovered_count = sum(recovered.values())
        results["packetBudget"]["splitOversizedByQuestion"] = {
            "additionalFittingQuestions": recovered_count, "packetsToSend": len(fitting) + recovered_count,
            "additionalReferenceCoverage": {state: recovered[state] for state in coverage}}
        if list_oversized:
            results["packetBudget"]["splitOversizedByQuestion"]["oversizedQuestions"] = sorted(
                oversized, key=lambda row: (row["paperId"], row["questionId"]))
    results["retrievalDepth"] = depth
    results["referenceCoverage"] = coverage
    results["whitespaceNormalizedReferenceCoverage"] = normalized_coverage
    return results


def shortlist_budgets(papers):
    payloads = []
    window_payloads = []
    # Each tuple indexes the BM25 top three, preserving their order in the payload.
    choices = [(0,), (1,), (2,), (0, 1), (0, 2), (1, 2), (0, 1, 2)]
    complete_sets = []
    for paper_id, paper in papers.items():
        rows = [(s, p, text) for s, section in enumerate(paper["full_text"], 1)
                for p, text in enumerate(section["paragraphs"], 1) if text.strip()]
        vocabulary = [Counter(tokens(text)) for _, _, text in rows]
        lengths = [sum(words.values()) for words in vocabulary]
        frequency = Counter(word for words in vocabulary for word in words)
        body = {text for _, _, text in rows}
        for question in paper["qas"]:
            ranked = rank_paragraphs(question, vocabulary, frequency, lengths, "bm25")
            if len(ranked) < 3:
                continue
            references = [set(answer["evidence"]) for row in question["answers"]
                          if not (answer := row["answer"])["unanswerable"] and answer["evidence"]]
            references = [ref for ref in references if ref <= body]
            top = [rows[index] for index in ranked[:3]]
            passages = [f"{paper_id}/S{section}P{paragraph} | {text}" for section, paragraph, text in top]
            windows = [i for center in ranked[:3] for i in sorted(neighboring_positions([center], len(rows)))]
            for selection in (windows, dict.fromkeys(windows)):
                lines = [question["question"]]
                for i in selection:
                    section, paragraph, text = rows[i]
                    lines.append(f"{paper_id}/S{section}P{paragraph} | {text}")
                window_payloads.append("\n".join(lines))
            complete = set()
            for choice in choices:
                payloads.append("\n".join([question["question"], *(passages[i] for i in choice)]))
                selected = {top[i][2] for i in choice}
                if any(ref <= selected for ref in references):
                    complete.add(choice)
            complete_sets.append(complete)
    sizes = payload_token_counts(payloads)
    full_payloads = slice(len(choices) - 1, None, len(choices))
    full_sizes = sizes[full_payloads]
    byte_sizes = [len(text.encode("utf8")) for text in payloads]
    ordered = sorted(full_sizes)
    budgets = []
    for limit in (512, 1024, 2048):
        fit = [size <= limit for size in full_sizes]
        estimated_fit = [size <= 4 * limit for size in byte_sizes[full_payloads]]
        exact_hits = estimated_hits = both = 0
        packed_hits = packed_only = prefix_only = changed = 0
        for i, complete in enumerate(complete_sets):
            start = i * len(choices)
            token_cost = dict(zip(choices, sizes[start:start + len(choices)]))
            byte_cost = dict(zip(choices, byte_sizes[start:start + len(choices)]))
            prefixes = [(0,), (0, 1), (0, 1, 2)]
            prefix = next((c for c in reversed(prefixes) if token_cost[c] <= limit), ())
            estimated_prefix = next((c for c in reversed(prefixes) if byte_cost[c] <= 4 * limit), ())
            packed = ()
            for position in range(3):
                candidate = (*packed, position)
                if token_cost[candidate] <= limit:
                    packed = candidate
            exact = prefix in complete
            estimated = estimated_prefix in complete
            packed_hits += packed in complete
            packed_only += packed in complete and not exact
            prefix_only += exact and packed not in complete
            changed += packed != prefix
            exact_hits += exact
            estimated_hits += estimated
            both += exact and estimated
        budgets.append({"limit": limit, "fits": sum(fit), "completeEvidenceExact": exact_hits,
                        "completeEvidencePacked": packed_hits, "packedOnly": packed_only,
                        "prefixOnly": prefix_only, "differentSelections": changed,
                        "completeEvidenceEstimated": estimated_hits, "completeEvidenceBoth": both,
                        "estimatedFitButOver": sum(e and not f for e, f in zip(estimated_fit, fit)),
                        "estimatedOverButFits": sum(f and not e for e, f in zip(estimated_fit, fit))})
    window_sizes = payload_token_counts(window_payloads)
    separate, merged = window_sizes[::2], window_sizes[1::2]
    window_report = {"separateTokens": sum(separate), "mergedTokens": sum(merged), "budgets": []}
    for limit in (512, 1024, 2048):
        window_report["budgets"].append({
            "limit": limit, "separateFit": sum(size <= limit for size in separate),
            "mergedFit": sum(size <= limit for size in merged),
            "mergedOnly": sum(b <= limit < a for a, b in zip(separate, merged)),
            "separateOnly": sum(a <= limit < b for a, b in zip(separate, merged)),
        })
    return {"encoding": "o200k_base", "adjacentWindows": window_report, "questionsWithThreePassages": len(full_sizes),
            "completeEvidenceWithoutCap": sum(bool(complete) for complete in complete_sets),
            "tokens": {str(p): ordered[math.ceil(p * len(ordered) / 100) - 1] if ordered else None
                       for p in (50, 95, 99, 100)}, "budgets": budgets}


def paper_handoffs(paper_id, paper):
    if not paper["qas"]:
        return
    index = paper_index(paper)
    ids = Counter(question["question_id"] for question in paper["qas"])
    for question in paper["qas"]:
        qid = question["question_id"]
        if ids[qid] > 1:
            raise ValueError(f"ambiguous Qasper question ID: {qid} ({ids[qid]} records)")
        yield indexed_handoff(paper_id, question, index, "bm25")


def verify_packet_digest(payload, expected, parser):
    if expected is not None:
        actual = hashlib.sha256(payload).hexdigest()
        if actual != expected.lower():
            parser.exit(3, f"Packet SHA-256 mismatch: expected {expected}, got {actual}\n")


def packet_bytes(packet, *, compact=False):
    text = json.dumps(packet, separators=(",", ":")) if compact else json.dumps(packet, indent=2)
    return (text + "\n").encode("utf-8")


def bounded_batches(papers, limit, *, include_framing=False, compact=False, include_digest=False):
    size_field = "packetBytes" if include_framing else "sourceBytes"
    def size_of(group):
        packet = merge_handoffs(group)
        if include_framing:
            return len(packet_bytes(packet, compact=compact))
        return sum(len(row["text"].encode("utf-8")) for row in packet["passages"])

    def batch_record(paper_id, group, used):
        row = {"paper": paper_id, "questionIds": [h["questionId"] for h in group], size_field: used}
        if include_digest:
            payload = packet_bytes(merge_handoffs(group), compact=compact)
            row["packetSha256"] = hashlib.sha256(payload).hexdigest()
        return row

    batches, oversized = [], []
    for paper_id, paper in papers.items():
        group = []
        used = 0
        for handoff in paper_handoffs(paper_id, paper):
            candidate = group + [handoff]
            size = size_of(candidate)
            if size > limit and group:
                batches.append(batch_record(paper_id, group, used))
                group = []
                candidate = [handoff]
                size = size_of(candidate)
            if size > limit:
                oversized.append({"paper": paper_id, "questionId": handoff["questionId"], size_field: size})
            else:
                group, used = candidate, size
        if group:
            batches.append(batch_record(paper_id, group, used))
    return {"maxPacketBytes" if include_framing else "maxSourceBytes": limit,
            "assignedQuestions": sum(len(b["questionIds"]) for b in batches),
            "batches": batches, "oversized": oversized}


def mark_previous_assignments(plan, previous):
    by_assignment = {
        (batch["paper"], tuple(batch["questionIds"])): number
        for number, batch in enumerate(previous["batches"], 1)
    }
    for batch in plan["batches"]:
        key = (batch["paper"], tuple(batch["questionIds"]))
        batch["previousBatchNumber"] = by_assignment.get(key)
    plan["previousMaxPacketBytes"] = previous["maxPacketBytes"]


def batch_evidence_coverage(papers, plan):
    counts = Counter(noReference=0, completeWithinAllowed=0, completeOnlyInPacket=0, incompleteInPacket=0)
    extra = []
    for batch in plan["batches"]:
        pid = batch["paper"]
        questions = {q["question_id"]: q for q in papers[pid]["qas"]}
        packet = combined_handoff(papers, batch["questionIds"], selected_paper=pid)
        by_id = {row["id"]: row["text"] for row in packet["passages"]}
        visible = set(by_id.values())
        for row in packet["questions"]:
            qid = row["questionId"]
            refs = [{text for text in a["answer"]["evidence"] if text.strip()}
                    for a in questions[qid]["answers"] if not a["answer"]["unanswerable"]]
            refs = [ref for ref in refs if ref]
            allowed = {by_id[key] for key in row["allowedPassages"]}
            if not refs:
                counts["noReference"] += 1
            elif any(ref <= allowed for ref in refs):
                counts["completeWithinAllowed"] += 1
            elif any(ref <= visible for ref in refs):
                counts["completeOnlyInPacket"] += 1
                extra.append({"paper": pid, "questionId": qid})
            else:
                counts["incompleteInPacket"] += 1
    return {**counts, "packetOnlyQuestions": extra}


def batch_sizes(papers):
    """Compare adjacent question batches in dataset order, without using answer labels."""
    rules = {"single": 1, "pairs": 2, "wholePaper": None}
    sizes_by_rule = {name: [] for name in rules}
    passages_by_rule = Counter()
    for paper_id, paper in papers.items():
        selections = [{(r["section"], r["paragraph"]): len(r["text"].encode("utf-8")) for r in h["passages"]}
                      for h in paper_handoffs(paper_id, paper)]
        for name, width in rules.items():
            step = width or max(len(selections), 1)
            for start in range(0, len(selections), step):
                unique = {}
                for selection in selections[start:start + step]:
                    unique.update(selection)
                sizes_by_rule[name].append(sum(unique.values()))
                passages_by_rule[name] += len(unique)
    results = {}
    for name, sizes in sizes_by_rule.items():
        stats = {"sourceBytes": sum(sizes), "passages": passages_by_rule[name]}
        sizes.sort()
        stats["batches"] = len(sizes)
        stats["p95Bytes"] = sizes[math.ceil(len(sizes) * 0.95) - 1] if sizes else 0
        stats["maxBytes"] = max(sizes, default=0)
        results[name] = dict(stats)
    return results


def paper_comparison(papers, question_ids):
    if len(set(question_ids)) != 2:
        raise ValueError("select two distinct question IDs")
    questions = []
    for question_id in question_ids:
        handoff = measure(papers, method="bm25", question_id=question_id)
        if handoff is None:
            raise ValueError("unknown Qasper question ID")
        paper = handoff["paper"]
        if questions and questions[0]["paper"] == paper:
            raise ValueError("use --combine for questions from the same paper")
        for passage in handoff["passages"]:
            passage["id"] = f"{paper}/S{passage['section']}P{passage['paragraph']}"
        questions.append(handoff)
    return {"questions": questions}


def combined_handoff(papers, question_ids, *, selected_paper=None):
    if selected_paper is None:
        if len(question_ids) != 2 or len(set(question_ids)) != 2:
            raise ValueError("select two distinct question IDs")
    else:
        if selected_paper not in papers:
            raise ValueError(f"unknown Qasper paper ID: {selected_paper}")
        if not question_ids or len(set(question_ids)) != len(question_ids):
            raise ValueError("select one or more distinct question IDs within the paper")
        papers = {selected_paper: papers[selected_paper]}
    handoffs = []
    paper_id = None
    for question_id in question_ids:
        match = locate_question(papers, question_id)
        if match is None:
            raise ValueError("unknown Qasper question ID")
        found_paper, question = match
        if paper_id is None:
            paper_id = found_paper
            index = paper_index(papers[paper_id])
        elif found_paper != paper_id:
            raise ValueError("both questions must belong to the same paper")
        handoffs.append(indexed_handoff(paper_id, question, index, "bm25"))
    return merge_handoffs(handoffs)


def merge_handoffs(handoffs):
    paper_id = handoffs[0]["paper"]
    questions = []
    passages = {}
    for handoff in handoffs:
        allowed = []
        for passage in handoff["passages"]:
            position = (passage["section"], passage["paragraph"])
            location = f"S{position[0]}P{position[1]}"
            allowed.append(location)
            passages[position] = {"id": location, "text": passage["text"]}
        questions.append({"questionId": handoff["questionId"], "question": handoff["question"], "allowedPassages": allowed})
    return {"paper": paper_id, "questions": questions,
            "passages": [passages[position] for position in sorted(passages)]}


def batch_citation_scope(packet, question_id, passage_id):
    question = next((row for row in packet["questions"] if row["questionId"] == question_id), None)
    if question is None:
        raise ValueError(f"question outside the selected packet: {question_id}")
    if not re.fullmatch(r"S[1-9][0-9]*P[1-9][0-9]*", passage_id):
        raise ValueError("invalid passage coordinate: expected uppercase S<section>P<paragraph> with positive integers, e.g. S7P1")
    if passage_id in question["allowedPassages"]:
        scope = "allowed"
    elif any(row["id"] == passage_id for row in packet["passages"]):
        scope = "other_question_only"
    else:
        scope = "absent"
    return {"paper": packet["paper"], "questionId": question_id, "passageId": passage_id, "scope": scope}


def paired_index(papers, report_overlap=False):
    totals = Counter()
    pairs = []
    for paper_id, paper in papers.items():
        candidates = {True: [], False: []}
        for question in paper["qas"]:
            flags = {a["answer"]["unanswerable"] for a in question["answers"]}
            if len(flags) == 1:
                candidates[flags.pop()].append(question)
        if not all(candidates.values()):
            continue
        selected = {}
        payloads = []
        for unanswerable, questions in candidates.items():
            for question in questions:
                handoff = measure({paper_id: paper}, method="bm25", question_id=question["question_id"])
                texts = [p["text"] for p in handoff["passages"]]
                if sum(len(p.encode("utf-8")) for p in texts) > 6500:
                    continue
                if not unanswerable and not any(a["answer"]["evidence"] and set(a["answer"]["evidence"]) <= set(texts)
                                               for a in question["answers"]):
                    continue
                selected["unanswerable" if unanswerable else "answerable"] = question["question_id"]
                if report_overlap:
                    payloads.append({(p["section"], p["paragraph"]): len(p["text"].encode("utf-8"))
                                     for p in handoff["passages"]})
                break
        if len(selected) == 2:
            pairs.append({"paper": paper_id, **selected})
            if report_overlap:
                first, second = payloads
                merged = first | second
                totals["pairsWithOverlap"] += bool(first.keys() & second.keys())
                totals["separatePassages"] += len(first) + len(second)
                totals["uniquePassages"] += len(merged)
                totals["separateTextBytes"] += sum(first.values()) + sum(second.values())
                totals["uniqueTextBytes"] += sum(merged.values())
    if report_overlap:
        return {"pairs": len(pairs), **totals}
    return pairs


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "Paired answer and evidence example for the Qasper test v0.3 archive:\n"
            "python bench/survey-qasper.py ARCHIVE --extractive-answers 1611.06322 "
            "57ee20f494d8ce3fae46028c3f3551d180dba3e0 --check-answer-span Chinese "
            "--check-answer-passage 1611.06322/S10P2\n\n"
            "Replace ARCHIVE with the archive path.\n"
            "Repeat each span, passage or caption option for every item in the proposed answer.\n"
            "The paired check compares the full evidence text set with the annotations for those spans.\n"
            "Read pairedCheck.matchingAnnotationIds in stdout.\nExit 0 means a recorded pair matched, "
            "3 means no pair matched, and 2 indicates a usage error such as an unknown passage ID."
        ),
    )
    parser.add_argument("archive", help="Path to the QASPER archive, or an exported JSON packet with --cited-passage")
    parser.add_argument("--pilot", action="store_true", help="Emit three matched reranking cases and scoring keys")
    parser.add_argument("--evidence-present", action="store_true",
                        help="Emit six pilot cases with a complete reference selectable from eight passages")
    parser.add_argument("--method", choices=("overlap", "bm25"), default="overlap")
    parser.add_argument("--neighbors", action="store_true",
                        help="Compare adjacent context around three hits with equally many ranked paragraphs")
    parser.add_argument("--exclude-bm25-top", type=int, metavar="N",
                        help="Skip the first N BM25 coordinates before applying --rank-range; output ranks retain their original values")
    parser.add_argument("--rank-range", type=int, nargs=2, metavar=("FIRST", "LAST"),
                        help="With --question-id, emit only these inclusive one-based retrieval ranks in score order")
    parser.add_argument("--question-id", help="Emit a worker handoff with adjacent passages and one-based source locations")
    parser.add_argument("--evidence-locations", action="store_true", help="Measure ambiguous paragraph locations for exact evidence prefixes")
    parser.add_argument("--capture-windows", action="store_true", help="Compare bounded BM25 capture windows with complete body evidence sets")
    parser.add_argument("--preview-coverage", action="store_true", help="Measure answer spans visible in leading passage previews")
    parser.add_argument("--check-answer-caption", action="append", metavar="PAPER/INDEX",
                        help="Cite a one-based figure/table caption in a paired answer check; repeat per caption")
    parser.add_argument("--check-answer-passage", action="append", metavar="PAPER/SnPm",
                        help="Require the cited body texts and answer spans to match the same annotation; repeat per passage")
    parser.add_argument("--check-answer-span", action="append", metavar="SPAN",
                        help="Check the full set of supplied spans against each extractive annotation; repeat per span")
    parser.add_argument("--extractive-answers", nargs=2, metavar=("PAPER", "QUESTION"),
                        help="Show each eligible annotation's verbatim answer spans for one paper and question")
    parser.add_argument("--normalized-questions", action="store_true", help="Compare answerability after case folding and collapsing whitespace; retain punctuation")
    parser.add_argument("--repeated-questions", action="store_true", help="Compare answerability for identical question wording across papers")
    parser.add_argument("--abstract-coverage", action="store_true", help="Compare abstract matches for answer spans and selected evidence")
    parser.add_argument("--polarity-agreement", action="store_true", help="Compare evidence sets for opposite yes/no annotations")
    parser.add_argument("--abstention-votes", action="store_true", help="Count answerability votes and unresolved ties per question")
    parser.add_argument("--expect-archive-sha256", metavar="HEX",
                        help="Verify the compressed Qasper archive before reading it")
    parser.add_argument("--passage-end", type=int, metavar="N",
                        help="exclusive end of a requested retry range, in Unicode code points")
    parser.add_argument("--passage-offset", type=int, metavar="N",
                        help="read the longest fitting page from zero-based Unicode code point N")
    parser.add_argument("--max-reply-bytes", type=int, metavar="N",
                        help="cap a source passage or section reply in bytes, including the final LF")
    source_lookup = parser.add_mutually_exclusive_group()
    parser.add_argument("--after-packet", action="append", type=Path, metavar="FILE",
                        help="skip rows already delivered in this paper's ranked passage JSONL (repeatable)")
    source_lookup.add_argument("--ranked-passage-packet", metavar="QUESTION_ID",
                               help="emit whole ranked [section, paragraph, text] JSONL rows within --max-reply-bytes")
    parser.add_argument("--audit-run-id", metavar="ID",
                        help="include a run-specific reply ticket in each agreement audit queue row")
    source_lookup.add_argument("--agreement-audit-queue", type=int, metavar="SEED",
                               help="export up to two agreed questions per paper fold and answerability label for fresh review")
    source_lookup.add_argument("--section-directory", metavar="OFFSET", type=int,
                               help="page sorted paper IDs and section counts under --max-reply-bytes")
    source_lookup.add_argument("--read-paper-position", nargs=2, metavar=("PAPER", "INDEX"),
                               help="read a zero-based nonblank paper position with its original source ID")
    source_lookup.add_argument("--read-paper-positions", nargs="+", metavar="ARG",
                               help="read PAPER INDEX [INDEX ...] in request order as one JSON array")
    source_lookup.add_argument("--read-passage", metavar="PAPER/SnPm",
                               help="Read one exact paragraph at its original archive coordinate, including blank text")
    source_lookup.add_argument("--read-passages", nargs="+", action="extend", metavar="PAPER/SnPm",
                               help="Read source paragraphs in request order as one JSON array")
    parser.add_argument("--passage-manifest", action="store_true",
                        help="return each requested passage ID, code-point length and UTF-8 text SHA-256")
    section_format = parser.add_mutually_exclusive_group()
    section_format.add_argument("--section-or-sizes", action="store_true",
                                help="return a section's size inventory if the complete section exceeds the cap")
    section_format.add_argument("--section-reply-sizes", action="store_true",
                        help="with --section-passages, return nonblank paragraph IDs and bounded single-reply byte lengths")
    source_lookup.add_argument("--section-passages", nargs=2, metavar=("PAPER", "SECTION"),
                        help="Read a section by one-based ID, with original paper-qualified paragraph IDs")
    evidence_lookup = parser.add_mutually_exclusive_group()
    evidence_lookup.add_argument("--annotation-evidence", nargs=3, metavar=("PAPER", "QUESTION", "ANNOTATION"),
                        help="show recorded evidence, exact paragraph, heading and caption matches, and whitespace-equivalent body candidates")
    evidence_lookup.add_argument("--outside-section-passages", nargs=3, metavar=("PAPER", "QUESTION", "ANNOTATION"),
                                 help="Export one exact paragraph per companion text missing from the cited sections")
    parser.add_argument("--reference-packet", metavar="QUESTION_ID", help="Write the smaller UTF-8 JSON evidence packet for one question")
    parser.add_argument("--reference-packet-tokens", action="store_true", help="Include o200k_base token counts in the reference packet comparison")
    parser.add_argument("--reference-packet-sizes", action="store_true", help="Measure lossless per-question evidence indexing in compact JSON bytes")
    parser.add_argument("--evidence-agreement", action="store_true", help="Compare extractive annotations citing exactly the same body evidence")
    parser.add_argument("--answerability", action="store_true", help="Compare top paragraph scores for answerable and unanswerable questions in the same paper")
    parser.add_argument("--paired-index", action="store_true", help="List evaluator-only question IDs for the matched BM25 paper trial")
    parser.add_argument("--paired-overlap", action="store_true", help="Measure shared paragraph text in matched BM25 handoffs")
    parser.add_argument("--compare-papers", nargs=2, metavar=("QUESTION_A", "QUESTION_B"),
                        help="Emit separate BM25 evidence for two papers with paper-qualified passage IDs")
    parser.add_argument("--combine", nargs=2, metavar=("QUESTION_A", "QUESTION_B"),
                        help="Emit one BM25 handoff with separate passage lists for two same-paper questions")
    parser.add_argument("--shortlist-budgets", action="store_true", help="Measure three-passage BM25 payloads with js-tiktoken")
    parser.add_argument("--check-citation", action="append", nargs=2, metavar=("QUESTION_ID", "PASSAGE_ID"),
                        help="classify a citation within the selected --batch-packet; repeat for an ordered list of results")
    parser.add_argument("--compact-packet", action="store_true", help="omit formatting whitespace in the planned or exported JSON packet")
    parser.add_argument("--batch-evidence-coverage", action="store_true", help="score admitted questions against annotated evidence after planning")
    parser.add_argument("--question-sha256", action="store_true",
                        help="include each question's single-question export digest in a review split plan")
    parser.add_argument("--question-digests-for", metavar="PACKET_SHA256",
                        help="return just the question digest mapping for this packet in the review split plan")
    parser.add_argument("--packet-sha256", action="store_true",
                        help="include SHA-256 of each assigned batch's exported JSON bytes including the final LF")
    parser.add_argument("--previous-batch-json-byte-limit", type=int, metavar="BYTES",
                        help="compare with a prior budget on the same archive and packet format; "
                             "mark each current assignment with the matching one-based previous batch number or null")
    parser.add_argument("--batch-json-byte-limit", type=int, metavar="BYTES", help="plan batches under the complete exported JSON byte limit")
    parser.add_argument("--batch-byte-limit", type=int, metavar="BYTES", help="plan consecutive same-paper batches under a UTF-8 passage-text budget")
    parser.add_argument("--expected-packet-sha256", metavar="HEX",
                        help="export only if the packet bytes match the planned SHA-256; mismatch exits 3")
    parser.add_argument("--packet-file", type=Path, metavar="PATH", help="write the exported batch bytes directly to a new file")
    parser.add_argument("--batch-packet", nargs="+", metavar="ID",
                        help="export one planned batch: PAPER_ID followed by its QUESTION_IDs in order")
    parser.add_argument("--batch-sizes", action="store_true", help="Compare source bytes and batch sizes over all paper questions")
    parser.add_argument("--visual-evidence", action="store_true", help="Count selected figures and tables and exact caption matches")
    parser.add_argument("--caption-retrieval", action="store_true", help="Compare BM25 caption ranking with paper order")
    parser.add_argument("--caption-packet", nargs="+", metavar="ID", help="Export the smaller expanded caption packet for PAPER QUESTION [QUESTION ...] in request order (requires js-tiktoken)")
    parser.add_argument("--caption-packet-tokens", action="store_true", help="Compare inline and shared expanded caption rows per paper (requires js-tiktoken)")
    parser.add_argument("--include-caption-ties", action="store_true", help="Include every caption tied with the third candidate in a caption search")
    parser.add_argument("--caption-file", nargs=2, metavar=("PAPER", "FILENAME"),
                        help="Return all caption IDs with an exact filename in the selected paper")
    parser.add_argument("--caption-label", nargs=3, metavar=("PAPER", "KIND", "NUMBER"),
                        help="Find a Table, Figure or Fig. caption by its printed decimal or uppercase Roman numeral")
    parser.add_argument("--caption-search", metavar="QUESTION_ID", help="Find up to three candidate image filenames by caption")
    parser.add_argument("--with-title-ending", metavar="WORDS", help="Require the candidate paper title to end with these complete words in title lookup")
    parser.add_argument("--with-passage-opening", metavar="WORDS", help="Require the cited paragraph to start with these case-sensitive words in title lookup")
    parser.add_argument("--locate-title-opening", nargs="+", metavar="ARG", help="Find papers by opening title words and --at-coordinate: WORDS [PAPER ...]")
    parser.add_argument("--title-prefix", type=int, metavar="CHARS", help="Audit collisions in normalized paper-title prefixes")
    parser.add_argument("--retrieval-cache-keys", action="store_true", help="compare global and paper-scoped lexical ranking keys")
    parser.add_argument("--repeated-citations", action="store_true", help="Check cross-paper reuse of bare paragraph coordinates")
    split_mode = parser.add_mutually_exclusive_group()
    split_mode.add_argument("--plan-review-tokens", type=int, metavar="TOKENS",
                            help="Plan consecutive review packets using measured o200k_base token counts")
    split_mode.add_argument("--plan-review-splits", type=int, metavar="BYTES",
                        help="Plan consecutive question groups within a byte cap for --corroborated-review-packet")
    parser.add_argument("--corroborated-review-packet", metavar="PAPER_ID",
                        help="Export corroborated text and one complete evidence alternative per eligible question")
    parser.add_argument("--review-passage-packet", metavar="PAPER_ID", help="Emit the smaller review passage packet as UTF-8 JSON; token count and layout go to stderr")
    parser.add_argument("--review-question", action="append", metavar="ID", help="Limit a review passage packet to this assigned question; repeat for multiple IDs")
    parser.add_argument("--formula-marker-coverage", action="store_true", help="Count questions with formula placeholders in answerable reference evidence")
    parser.add_argument("--word-boundaries", action="store_true",
                        help="check literal Unicode word boundaries for --check-quote or --locate-quote (including --also-contains)")
    parser.add_argument("--require-distinct-quote", action="store_true",
                        help="with --check-quote, list matching assigned IDs and exit 3 unless only the cited ID matches")
    parser.add_argument("--require-quote-match", action="store_true",
                        help="with --check-quote, exit 3 if the excerpt fails the selected matching rule")
    parser.add_argument("--check-quote", metavar="TEXT",
                        help="with --cited-passage, report whether the supplied passage contains this exact substring")
    parser.add_argument("--require-paper-id", action="store_true",
                        help="with --cited-passage, require the worker to include the saved paper ID before /SxPy")
    parser.add_argument("--cited-passage", nargs=2, metavar=("QUESTION_ID", "PASSAGE_ID"), help="Look up SxPy or PAPER/SxPy in a saved single-question handoff, review or batch packet")
    parser.add_argument("--list-oversized-questions", action="store_true", help="List question IDs and measured payload sizes still over budget after splitting")
    parser.add_argument("--max-packet-tokens", type=int, metavar="TOKENS", help="Enforce an o200k_base packet allowance on export or report coverage among fitting review packets")
    parser.add_argument("--packet-output", type=Path, metavar="NEW_FILE", help="Write a review passage packet directly to a new UTF-8 file")
    parser.add_argument("--paper-coverage", metavar="PAPER",
                        help="group one paper's question IDs by BM25 retrieval coverage of annotated evidence")
    parser.add_argument("--review-depth", type=int, metavar="N", help="Maximum retrieved paragraphs per question for review passage packets (default 3)")
    parser.add_argument("--shared-review-passages", action="store_true", help="Compare inline and shared top-three passage text within paper reviews")
    parser.add_argument("--exclude-writer-answers", action="store_true", help="Remove each question writer's answers before building its review assignment or passage packet")
    parser.add_argument("--writer-review-changes", action="store_true", help="List question IDs entering or leaving review after removing writer answers, grouped by paper")
    parser.add_argument("--annotation-attribution", action="store_true", help="Count worker-ID reuse and measure review queue sensitivity to writer answers")
    parser.add_argument("--extend-quote", nargs=3, metavar=("PAPER", "PARAGRAPH", "QUOTE"),
                        help="find all shortest contiguous quotes containing QUOTE that identify the target paragraph")
    parser.add_argument("--citation-prefix", nargs=2, metavar=("PAPER", "PARAGRAPH"),
                        help="return the shortest opening quote identifying the paragraph, or all full-text matches")
    parser.add_argument("--neighbor-prefix", nargs=2, metavar=("PAPER", "PARAGRAPH"),
                        help="find a shortest adjacent paragraph opening distinguishing an exact-text duplicate in its paper")
    parser.add_argument("--abbreviation", nargs="+", metavar="ARG",
                        help="ABBR [PAPER ...]: locate literal body definitions with matching word initials")
    quote_input = parser.add_mutually_exclusive_group()
    quote_input.add_argument("--locate-quote", nargs="+", metavar="ARG",
                        help="QUOTE [PAPER ...]: find matching paragraphs in the specified papers or throughout the archive")
    quote_input.add_argument("--locate-quote-file", nargs="+", metavar="ARG",
                             help="UTF8_FILE [PAPER ...]: locate quoted text from a file, preserving its line endings")
    parser.add_argument("--quote-locations", nargs=2, metavar=("PAPER", "QUOTE"),
                        help="list body paragraph IDs containing a case-sensitive whole-word sequence; whitespace is collapsed")
    parser.add_argument("--group-wording", action="store_true", help="with --evidence-folds, also group papers with identical case-folded, whitespace-normalized questions")
    parser.add_argument("--evidence-folds", action="store_true", help="group papers sharing cited body text into five question-balanced evaluation folds")
    parser.add_argument("--exact-paragraph", action="store_true",
                        help="with --locate-quote, match the complete body paragraph including whitespace")
    parser.add_argument("--require-unique-paragraph", action="store_true",
                        help="with a quote or title lookup, print its usual result and exit 3 unless exactly one paragraph matches in scope")
    parser.add_argument("--literal-opening", action="store_true",
                        help="locate an exact character prefix of a body paragraph, preserving case and whitespace")
    parser.add_argument("--literal-ending", metavar="TEXT",
                        help="with --literal-opening, also require a disjoint exact suffix in the same paragraph")
    parser.add_argument("--paragraph-opening", action="store_true",
                        help="with quote lookup, match the first excerpt at the start of the paragraph after whitespace normalization")
    parser.add_argument("--at-coordinate", metavar="SnPm",
                        help="with --locate-quote, search only this one-based body coordinate in each selected paper")
    parser.add_argument("--quote-summary", action="store_true",
                        help="with --locate-quote, report match counts and uniquely identified locations")
    parser.add_argument("--max-gap-words", type=int, metavar="N",
                        help="with --followed-by, allow at most N intervening whitespace-delimited words")
    excerpts = parser.add_mutually_exclusive_group()
    excerpts.add_argument("--followed-by", metavar="QUOTE",
                         help="require a second non-overlapping excerpt later in the same paragraph")
    excerpts.add_argument("--also-contains", metavar="QUOTE",
                        help="with --quote-locations or --locate-quote, require both excerpts in the same paragraph in any order")
    parser.add_argument("--archive-scope", action="store_true",
                        help="with --quote-prefix-words, recheck locally unique quotes across every paper")
    parser.add_argument("--quote-prefix-words", type=int, metavar="N",
                        help="count unique locations of the first N whitespace-delimited words of cited body texts")
    parser.add_argument("--repeated-evidence-locations", action="store_true", help="Find annotated evidence matching multiple body paragraph positions in the same paper")
    parser.add_argument("--review-input-budget", type=int, metavar="TOKENS", help="Check each paper body plus its assigned question IDs and texts against an input allowance")
    parser.add_argument("--review-body-budget", type=int, metavar="TOKENS", help="List review papers whose body exceeds the available body-token allowance (equal fits)")
    parser.add_argument("--review-body-tokens", action="store_true", help="Compare paper body tokens for individual and grouped review assignments")
    parser.add_argument("--review-by-paper", action="store_true", help="Group questions needing answerability review by paper")
    parser.add_argument("--vote-cases", choices=VOTE_STATES, help="List paper and question IDs by single-vote removal state")
    args = parser.parse_args()
    split_cap = args.plan_review_tokens if args.plan_review_tokens is not None else args.plan_review_splits
    if split_cap is not None and (args.corroborated_review_packet is None or
            split_cap < 1 or args.max_packet_tokens is not None or
            (args.plan_review_splits is not None and args.max_reply_bytes is not None)):
        if args.plan_review_tokens is not None:
            parser.error("--plan-review-tokens requires a positive cap and --corroborated-review-packet without --max-packet-tokens")
        parser.error("--plan-review-splits requires a positive cap and --corroborated-review-packet without --max-reply-bytes or --max-packet-tokens")
    if args.audit_run_id is not None and (args.agreement_audit_queue is None or not args.audit_run_id.strip()):
        parser.error("--audit-run-id requires --agreement-audit-queue and a nonblank ID")
    if args.section_directory is not None and args.max_reply_bytes is None:
        parser.error("--section-directory requires --max-reply-bytes")
    if args.section_or_sizes and (not args.section_passages or args.max_reply_bytes is None):
        parser.error("--section-or-sizes requires --section-passages and --max-reply-bytes")
    if args.section_reply_sizes and not args.section_passages:
        parser.error("--section-reply-sizes requires --section-passages")
    single_passage = args.read_passage is not None or args.read_paper_position is not None
    if args.passage_manifest and (args.passage_offset is not None or not (
            single_passage or args.read_passages or args.read_paper_positions)):
        parser.error("--passage-manifest requires a passage lookup without --passage-offset")
    if args.passage_end is not None and args.passage_offset is None:
        parser.error("--passage-end requires --passage-offset")
    if args.passage_offset is not None and (not single_passage or args.max_reply_bytes is None):
        parser.error("--passage-offset requires a single passage lookup and --max-reply-bytes")
    if args.after_packet and args.ranked_passage_packet is None:
        parser.error("--after-packet requires --ranked-passage-packet")
    if args.ranked_passage_packet is not None and args.max_reply_bytes is None:
        parser.error("--ranked-passage-packet requires --max-reply-bytes")
    if args.max_reply_bytes is not None:
        if args.max_reply_bytes < 0 or not (args.corroborated_review_packet is not None or args.section_directory is not None or args.section_passages or single_passage or args.read_passages or args.read_paper_positions or args.ranked_passage_packet is not None):
            parser.error("--max-reply-bytes requires a nonnegative cap and a source passage, section or directory lookup, or --corroborated-review-packet")
    if args.expect_archive_sha256 is not None:
        if not re.fullmatch(r"[0-9a-fA-F]{64}", args.expect_archive_sha256):
            parser.error("--expect-archive-sha256 requires 64 hexadecimal digits")
        if args.cited_passage is not None:
            parser.error("--cited-passage reads a packet and cannot verify a source archive")
    if args.locate_quote_file is not None:
        filename, *scope = args.locate_quote_file
        try:
            quote = Path(filename).read_bytes().decode("utf-8-sig")
        except (OSError, UnicodeError) as error:
            parser.error(f"could not read quote file {filename!r}: {error}")
        args.locate_quote = [quote, *scope]
    if args.title_prefix is not None and args.title_prefix < 1:
        parser.error("--title-prefix requires a positive length")
    if args.list_oversized_questions and (not args.shared_review_passages or args.max_packet_tokens is None):
        parser.error("--list-oversized-questions requires --shared-review-passages and --max-packet-tokens")
    if args.max_packet_tokens is not None and (args.max_packet_tokens < 0 or (args.review_passage_packet is None and
            args.corroborated_review_packet is None and not args.shared_review_passages)):
        parser.error("--max-packet-tokens requires a nonnegative allowance and --review-passage-packet, --corroborated-review-packet or --shared-review-passages")
    if args.packet_output is not None and args.review_passage_packet is None:
        parser.error("--packet-output requires --review-passage-packet")
    if args.exclude_writer_answers and not (args.review_by_paper or args.shared_review_passages or
                                           args.review_passage_packet is not None or args.review_body_tokens or
                                           args.review_body_budget is not None or args.review_input_budget is not None):
        parser.error("--exclude-writer-answers requires a review assignment, passage or token-budget mode")
    if args.review_question and args.review_passage_packet is None and args.corroborated_review_packet is None:
        parser.error("--review-question requires --review-passage-packet or --corroborated-review-packet")
    if args.review_depth is not None and (args.review_depth < 1 or
            (not args.shared_review_passages and args.review_passage_packet is None and args.paper_coverage is None)):
        parser.error("--review-depth needs a positive count and a review passage mode")
    if args.review_input_budget is not None and args.review_input_budget < 0:
        parser.error("--review-input-budget must be nonnegative")
    if args.review_body_budget is not None and args.review_body_budget < 0:
        parser.error("--review-body-budget must be nonnegative")
    if args.caption_packet_tokens and not args.caption_retrieval:
        parser.error("--caption-packet-tokens requires --caption-retrieval")
    if args.include_caption_ties and args.caption_search is None:
        parser.error("--include-caption-ties requires --caption-search")
    if args.caption_packet and (len(args.caption_packet) < 2 or len(set(args.caption_packet[1:])) != len(args.caption_packet) - 1):
        parser.error("--caption-packet requires a paper and one or more distinct question IDs")
    if args.group_wording and not args.evidence_folds:
        parser.error("--group-wording requires --evidence-folds")
    if args.require_paper_id and args.cited_passage is None:
        parser.error("--require-paper-id requires --cited-passage")
    if args.require_distinct_quote and args.check_quote is None:
        parser.error("--require-distinct-quote requires --check-quote")
    if args.require_quote_match and args.check_quote is None:
        parser.error("--require-quote-match requires --check-quote")
    if args.word_boundaries and args.check_quote is None and args.locate_quote is None:
        parser.error("--word-boundaries requires --check-quote or --locate-quote")
    if args.word_boundaries and args.locate_quote is not None and (
            args.exact_paragraph or args.paragraph_opening or args.followed_by is not None):
        parser.error("--word-boundaries archive lookup supports unordered excerpts without an opening or exact-paragraph filter")
    if args.check_quote is not None and (args.cited_passage is None or not args.check_quote.strip()):
        parser.error("--check-quote requires --cited-passage and a nonblank excerpt")
    if args.literal_ending is not None and (not args.literal_opening or not args.literal_ending):
        parser.error("--literal-ending requires --literal-opening and a nonempty suffix")
    if args.literal_opening and (args.locate_quote is None or args.paragraph_opening or args.exact_paragraph or
                                 args.word_boundaries or args.also_contains is not None or args.followed_by is not None):
        parser.error("--literal-opening requires a single quote lookup without other match modes")
    if args.paragraph_opening and (args.locate_quote is None or args.exact_paragraph):
        parser.error("--paragraph-opening requires quote lookup and cannot be combined with --exact-paragraph")
    if args.exact_paragraph and (args.locate_quote is None or args.also_contains is not None or args.followed_by is not None):
        parser.error("--exact-paragraph requires --locate-quote with a single excerpt")
    if args.require_unique_paragraph and args.locate_quote is None and args.locate_title_opening is None:
        parser.error("--require-unique-paragraph requires --locate-quote, --locate-quote-file or --locate-title-opening")
    if args.with_title_ending is not None and (args.locate_title_opening is None or not args.with_title_ending.strip()):
        parser.error("--with-title-ending requires --locate-title-opening and nonblank title words")
    if args.with_passage_opening is not None and (args.locate_title_opening is None or not args.with_passage_opening.strip()):
        parser.error("--with-passage-opening requires --locate-title-opening and nonblank paragraph words")
    if args.locate_title_opening is not None and (not args.locate_title_opening[0].strip() or args.at_coordinate is None):
        parser.error("--locate-title-opening requires nonblank title words and --at-coordinate")
    if args.at_coordinate is not None and ((args.locate_quote is None and args.locate_title_opening is None) or
            not re.fullmatch(r"S[1-9][0-9]*P[1-9][0-9]*", args.at_coordinate)):
        parser.error("--at-coordinate requires a quote or title lookup and a coordinate such as S8P1")
    if args.quote_summary and args.locate_quote is None:
        parser.error("--quote-summary requires --locate-quote")
    second_words = (args.also_contains or args.followed_by or "").split()
    if args.max_gap_words is not None and (args.followed_by is None or args.max_gap_words < 0):
        parser.error("--max-gap-words requires --followed-by and a nonnegative integer")
    if args.followed_by is not None and (not second_words or not (args.quote_locations or args.locate_quote)):
        parser.error("--followed-by requires a nonblank excerpt and --quote-locations or --locate-quote")
    if args.also_contains is not None and (not second_words or not (args.quote_locations or args.locate_quote)):
        parser.error("--also-contains requires a nonblank excerpt and --quote-locations or --locate-quote")
    if args.archive_scope and args.quote_prefix_words is None:
        parser.error("--archive-scope requires --quote-prefix-words")
    if args.quote_prefix_words is not None and args.quote_prefix_words < 1:
        parser.error("--quote-prefix-words must be positive")
    if args.batch_byte_limit is not None and args.batch_byte_limit < 0:
        parser.error("--batch-byte-limit must be nonnegative")
    if args.batch_evidence_coverage and args.batch_byte_limit is None and args.batch_json_byte_limit is None:
        parser.error("--batch-evidence-coverage requires a batch byte limit")
    if args.expected_packet_sha256 is not None:
        if (not args.batch_packet and args.corroborated_review_packet is None) or args.check_citation or split_cap is not None:
            parser.error("--expected-packet-sha256 requires a batch or corroborated review packet export")
        if not re.fullmatch(r"[0-9a-fA-F]{64}", args.expected_packet_sha256):
            parser.error("--expected-packet-sha256 requires 64 hexadecimal digits")
    if args.packet_file is not None and (not args.batch_packet or args.check_citation):
        parser.error("--packet-file requires --batch-packet without --check-citation")
    if args.check_citation and not args.batch_packet:
        parser.error("--check-citation requires --batch-packet")
    if args.previous_batch_json_byte_limit is not None:
        if args.batch_json_byte_limit is None:
            parser.error("--previous-batch-json-byte-limit requires --batch-json-byte-limit")
        if args.previous_batch_json_byte_limit < 0:
            parser.error("--previous-batch-json-byte-limit must be nonnegative")
    if args.compact_packet and args.batch_json_byte_limit is None and args.batch_packet is None:
        parser.error("--compact-packet requires --batch-json-byte-limit or --batch-packet")
    if args.question_sha256 and split_cap is None:
        parser.error("--question-sha256 requires a review split plan")
    if args.question_digests_for is not None:
        if split_cap is None or not re.fullmatch(r"[0-9a-fA-F]{64}", args.question_digests_for):
            parser.error("--question-digests-for requires a review split plan and a 64-digit SHA-256 hex digest")
    if args.packet_sha256 and args.batch_json_byte_limit is None and split_cap is None:
        parser.error("--packet-sha256 requires --batch-json-byte-limit or a review split plan")
    if args.batch_json_byte_limit is not None and args.batch_json_byte_limit < 0:
        parser.error("--batch-json-byte-limit must be nonnegative")
    if args.check_answer_caption and not args.check_answer_span:
        parser.error("--check-answer-caption requires --check-answer-span")
    if args.check_answer_passage and not args.check_answer_span:
        parser.error("--check-answer-passage requires --check-answer-span")
    if args.check_answer_span is not None:
        if args.extractive_answers is None:
            parser.error("--check-answer-span requires --extractive-answers")
        if any(not span.strip() for span in args.check_answer_span):
            parser.error("--check-answer-span requires a nonblank span")
    modes = [args.corroborated_review_packet is not None, args.caption_file is not None, args.caption_label is not None, args.extractive_answers is not None, args.abbreviation is not None, args.paper_coverage is not None, args.evidence_folds, args.batch_json_byte_limit is not None, args.batch_packet is not None, args.batch_byte_limit is not None, args.locate_quote is not None, args.citation_prefix is not None, args.extend_quote is not None, args.neighbor_prefix is not None, args.quote_locations is not None, args.quote_prefix_words is not None, args.caption_packet is not None, args.writer_review_changes, args.annotation_attribution, args.repeated_evidence_locations, args.review_input_budget is not None, args.cited_passage is not None, args.formula_marker_coverage, args.review_passage_packet is not None, args.shared_review_passages, args.review_body_budget is not None, args.review_body_tokens, args.review_by_paper, args.vote_cases is not None, args.retrieval_cache_keys, args.repeated_citations, args.locate_title_opening is not None, args.title_prefix is not None, args.reference_packet is not None, args.reference_packet_tokens, args.reference_packet_sizes, args.caption_retrieval, args.caption_search is not None, args.visual_evidence, args.shortlist_budgets, args.batch_sizes, args.compare_papers is not None, args.combine is not None, args.paired_overlap, args.paired_index, args.normalized_questions, args.repeated_questions, args.abstract_coverage, args.polarity_agreement, args.abstention_votes, args.answerability, args.evidence_agreement,
             args.evidence_locations, args.capture_windows, args.preview_coverage, args.question_id is not None, args.neighbors, args.pilot or args.evidence_present]
    if args.exclude_bm25_top is not None and (args.rank_range is None or args.exclude_bm25_top < 0):
        parser.error("--exclude-bm25-top requires --rank-range and a nonnegative count")
    if args.rank_range is not None:
        first, last = args.rank_range
        if args.question_id is None or not 1 <= first <= last:
            parser.error("--rank-range requires --question-id and 1 <= FIRST <= LAST")
    if args.agreement_audit_queue is not None and (args.annotation_evidence or args.outside_section_passages):
        parser.error("select a single corpus measurement or handoff mode")
    if sum(modes) + (args.section_directory is not None) + (args.agreement_audit_queue is not None) > 1:
        parser.error("select a single corpus measurement or handoff mode")
    if args.cited_passage is not None:
        try:
            question_id, citation = args.cited_passage
            cited_paper, separator, cited_id = citation.rpartition("/")
            if args.require_paper_id and not cited_paper:
                raise ValueError("expected a paper-qualified passage ID (PAPER/SxPy)")
            if args.require_distinct_quote:
                paper, texts = assigned_packet_texts(args.archive, question_id)
                if cited_id not in texts:
                    raise ValueError("no supplied passage with that ID for this question")
                matching = [key for key, text in texts.items()
                            if (word_bounded_quote(text, args.check_quote) if args.word_boundaries else args.check_quote in text)]
                passage = {"paper": paper, "questionId": question_id, "passageId": cited_id,
                           "text": texts[cited_id], "matchingAssignedIds": matching}
            else:
                passage = cited_packet_passage(args.archive, question_id, cited_id)
            if separator and cited_paper != passage["paper"]:
                raise ValueError("cited paper ID differs from the saved packet")
            if args.check_quote is not None:
                text = passage.pop("text")
                passage["quoteMatches"] = args.check_quote in text
                if args.word_boundaries:
                    passage["wordBoundedMatch"] = word_bounded_quote(text, args.check_quote)
            print(json.dumps(passage))
            if args.require_distinct_quote and matching != [cited_id]:
                sys.exit(3)
            if args.require_quote_match and not passage["wordBoundedMatch" if args.word_boundaries else "quoteMatches"]:
                sys.exit(3)
        except (OSError, ValueError) as error:
            parser.error(str(error))
        sys.exit(0)
    with open(args.archive, "rb") as raw:
        if args.expect_archive_sha256 is not None:
            digest = hashlib.sha256()
            for chunk in iter(lambda: raw.read(1024 * 1024), b""):
                digest.update(chunk)
            if digest.hexdigest() != args.expect_archive_sha256.lower():
                parser.error("Archive SHA-256 differs")
            raw.seek(0)
        with tarfile.open(fileobj=raw, mode="r:gz") as archive:
            with archive.extractfile("qasper-test-v0.3.json") as source:
                papers = json.load(source)
    if args.exclude_writer_answers:
        papers = {pid: {**paper, "qas": [exclude_writer_answer(q) for q in paper["qas"]]}
                  for pid, paper in papers.items()}
    if args.corroborated_review_packet is not None:
        pid = args.corroborated_review_packet
        if pid not in papers:
            parser.error(f"Unknown paper ID: {pid}")
        try:
            if split_cap is not None:
                rows = corroborated_review_rows(pid, papers[pid], args.review_question)
                lookup = args.question_digests_for
                plan = plan_review_splits(pid, rows, split_cap, tokens=args.plan_review_tokens is not None,
                                          byte_limit=args.max_reply_bytes, include_digest=args.packet_sha256 or bool(lookup),
                                          include_question_digests=args.question_sha256 or bool(lookup))
                if lookup is not None:
                    for group in plan:
                        if group["packetSha256"] == lookup.lower():
                            sys.stdout.buffer.write((json.dumps(group["questionSha256"]) + "\n").encode("utf-8"))
                            break
                    else:
                        parser.exit(3, f"Unknown packet SHA-256 in review split plan: {lookup}\n")
                else:
                    print(json.dumps(plan))
                sys.exit(0)
            packet = corroborated_review_packet(pid, papers[pid], args.review_question)
        except (OSError, subprocess.CalledProcessError) as error:
            parser.error(f"Cannot measure packet tokens; check that Node and js-tiktoken are available: {error}")
        except ValueError as error:
            parser.error(str(error))
        if args.max_reply_bytes is not None and len(packet) > args.max_reply_bytes:
            parser.error(f"Packet requires {len(packet)} bytes (limit {args.max_reply_bytes})")
        if args.max_packet_tokens is not None:
            try:
                required, = payload_token_counts([packet.decode("utf-8")])
            except (OSError, subprocess.CalledProcessError) as error:
                parser.error(f"Cannot measure packet tokens; check that Node and js-tiktoken are available: {error}")
            if required > args.max_packet_tokens:
                parser.error(f"Packet requires {required} o200k_base tokens (limit {args.max_packet_tokens})")
        verify_packet_digest(packet, args.expected_packet_sha256, parser)
        sys.stdout.buffer.write(packet)
        sys.exit(0)
    if args.ranked_passage_packet is not None:
        try:
            packet = ranked_passage_packet(papers, args.ranked_passage_packet, args.max_reply_bytes, args.after_packet, method=args.method)
        except (OSError, ValueError) as error:
            parser.error(str(error))
        sys.stdout.buffer.write(packet)
        sys.exit(0)
    if args.section_directory is not None or args.section_passages or single_passage or args.read_passages or args.read_paper_positions:
        try:
            if args.section_directory is not None:
                result = section_directory(papers, args.section_directory, args.max_reply_bytes)
            elif args.read_paper_positions:
                paper, *positions = args.read_paper_positions
                result = read_paper_positions(papers, paper, positions)
            elif args.read_passages:
                result = [read_passage(papers, citation) for citation in args.read_passages]
            elif args.section_passages:
                result = section_passages(papers, *args.section_passages)
                if args.section_reply_sizes or (args.section_or_sizes and
                                                len(passage_reply_bytes(result)) > args.max_reply_bytes):
                    result["replySizes"] = [[row["id"], len(passage_reply_bytes(row))]
                                            for row in result.pop("paragraphs")]
            else:
                result = (read_paper_position(papers, *args.read_paper_position) if args.read_paper_position
                          else read_passage(papers, args.read_passage))
                if args.passage_offset is not None:
                    result = passage_page(result, args.passage_offset, args.max_reply_bytes, args.passage_end)
            if args.passage_manifest:
                result = ([passage_identity(row) for row in result] if isinstance(result, list)
                          else passage_identity(result))
            if args.max_reply_bytes is None:
                print(json.dumps(result))
            else:
                payload = passage_reply_bytes(result)
                if len(payload) > args.max_reply_bytes:
                    raise ValueError(f"Reply requires {len(payload)} bytes (limit {args.max_reply_bytes})")
                sys.stdout.buffer.write(payload)
        except ValueError as error:
            parser.error(str(error))
        sys.exit(0)
    if args.annotation_evidence or args.outside_section_passages:
        try:
            if args.outside_section_passages:
                packet = outside_section_passages(papers, *args.outside_section_passages)
                print(json.dumps(packet, ensure_ascii=True, separators=(",", ":")))
            else:
                print(json.dumps(annotation_evidence(papers, *args.annotation_evidence)))
        except ValueError as error:
            parser.error(str(error))
        sys.exit(0)
    if args.reference_packet is not None:
        try:
            located = locate_question(papers, args.reference_packet)
        except ValueError as error:
            parser.error(str(error))
        if located is None:
            parser.error("unknown Qasper question ID")
        _, question = located
        encoded = [packet.encode("utf-8") for packet in reference_packets(question)]
        sys.stdout.buffer.write(min(encoded, key=len) + b"\n")
        sys.exit(0)
    if args.extractive_answers is not None:
        paper_id, question_id = args.extractive_answers
        try:
            question = paper_question(papers, paper_id, question_id)
        except ValueError as error:
            parser.error(str(error))
        alternatives = []
        for annotation in question["answers"]:
            answer = annotation["answer"]
            spans = answer["extractive_spans"]
            if spans and all(s.strip() for s in spans) and not answer["unanswerable"]:
                alternatives.append({"annotationId": annotation["annotation_id"], "spans": spans})
        result = {"paper": paper_id, "questionId": question_id, "question": question["question"],
                  "annotations": len(question["answers"]), "extractiveAnswers": alternatives}
        if args.check_answer_span is not None:
            candidate = {s.strip().casefold() for s in args.check_answer_span}
            matches = [a["annotationId"] for a in alternatives
                       if candidate == {s.strip().casefold() for s in a["spans"]}]
            status = "match" if matches else "mismatch" if alternatives else "no_extractive_reference"
            result["answerCheck"] = {"status": status, "matchingAnnotationIds": matches}
            if args.check_answer_passage or args.check_answer_caption:
                body = {f"{paper_id}/{location}": text for location, text in body_passages(papers[paper_id])}
                cited = set()
                for location in args.check_answer_passage or []:
                    if location not in body:
                        parser.error(f"unknown body passage for {paper_id}: {location}")
                    cited.add(body[location])
                paired = []
                available_texts = set(body.values())
                unavailable = "no_complete_body_reference"
                if args.check_answer_caption:
                    captions = {f"{paper_id}/{i}": "FLOAT SELECTED: " + item["caption"]
                                for i, item in enumerate(papers[paper_id]["figures_and_tables"], 1)
                                if item["caption"].strip()}
                    for location in args.check_answer_caption:
                        if location not in captions:
                            parser.error(f"unknown caption for {paper_id}: {location}")
                        cited.add(captions[location])
                    available_texts.update(captions.values())
                    unavailable = "no_complete_body_or_caption_reference"
                pair_status = unavailable if matches else status
                for annotation in question["answers"]:
                    answer = annotation["answer"]
                    if answer["unanswerable"] or candidate != {s.strip().casefold() for s in answer["extractive_spans"]}:
                        continue
                    evidence = {p for p in answer["evidence"] if p.strip()}
                    if evidence and evidence <= available_texts:
                        pair_status = "mismatch"
                    if evidence == cited:
                        paired.append(annotation["annotation_id"])
                result["pairedCheck"] = {"status": "match" if paired else pair_status, "matchingAnnotationIds": paired}
    elif args.retrieval_cache_keys:
        result = retrieval_cache_keys(papers)
    elif args.repeated_citations:
        result = repeated_citations(papers)
    elif args.locate_title_opening is not None:
        opening, *selected = args.locate_title_opening
        unknown = next((pid for pid in selected if pid not in papers), None)
        if unknown is not None:
            parser.error(f"unknown paper in --locate-title-opening: {unknown}")
        scope = {pid: papers[pid] for pid in selected} if selected else papers
        result = locate_title_opening(scope, opening, args.at_coordinate,
                                      passage_opening=args.with_passage_opening, title_ending=args.with_title_ending)
    elif args.title_prefix is not None:
        result = title_prefixes(papers, args.title_prefix)
    elif args.caption_packet:
        packet = caption_search(papers, export=args.caption_packet)
        if packet is None:
            parser.error("unknown paper or question ID in --caption-packet")
        sys.stdout.buffer.write(packet.encode("utf-8"))
        sys.exit(0)
    elif args.caption_file is not None:
        pid, filename = args.caption_file
        if pid not in papers:
            parser.error(f"unknown paper ID: {pid}")
        result = {"paper": pid, "file": filename, "matches": [
            {"captionId": f"{pid}/{index}", "file": item["file"], "caption": item["caption"]}
            for index, item in enumerate(papers[pid]["figures_and_tables"], 1) if item["file"] == filename
        ]}
    elif args.caption_label is not None:
        pid, kind, number = args.caption_label
        if pid not in papers:
            parser.error(f"unknown paper ID: {pid}")
        roman = number and re.fullmatch(r"M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})", number)
        if kind not in ("Table", "Figure") or not (roman or re.fullmatch(r"[1-9][0-9]*", number)):
            parser.error("--caption-label expects Table or Figure and a positive decimal or uppercase Roman numeral")
        prefix = r"(?:Figure|Fig\.?)" if kind == "Figure" else "Table"
        label = re.compile(rf"^{prefix}\s+{number}(?=\s|:|\.(?:\s|$)|$)", re.IGNORECASE)
        result = {"paper": pid, "label": f"{kind} {number}", "matches": [
            {"captionId": f"{pid}/{index}", "file": item["file"], "caption": item["caption"]}
            for index, item in enumerate(papers[pid]["figures_and_tables"], 1) if label.match(item["caption"])
        ]}
    elif args.caption_retrieval or args.caption_search is not None:
        result = caption_search(papers, args.caption_search, args.include_caption_ties, args.caption_packet_tokens)
    elif args.visual_evidence:
        result = visual_evidence(papers)
    elif args.shortlist_budgets:
        result = shortlist_budgets(papers)
    elif args.batch_packet:
        paper_id, *ids = args.batch_packet
        try:
            result = combined_handoff(papers, ids, selected_paper=paper_id)
            if args.check_citation:
                checks = [batch_citation_scope(result, question, passage) for question, passage in args.check_citation]
                result = checks[0] if len(checks) == 1 else checks
            payload = packet_bytes(result, compact=args.compact_packet)
            verify_packet_digest(payload, args.expected_packet_sha256, parser)
            if args.packet_file is None:
                sys.stdout.buffer.write(payload)
            else:
                with args.packet_file.open("xb") as output:
                    output.write(payload)
            sys.exit(0)
        except (OSError, ValueError) as error:
            parser.error(str(error))
    elif args.batch_sizes or args.batch_byte_limit is not None or args.batch_json_byte_limit is not None:
        try:
            if args.batch_json_byte_limit is not None:
                result = bounded_batches(papers, args.batch_json_byte_limit, include_framing=True,
                                         compact=args.compact_packet, include_digest=args.packet_sha256)
                if args.previous_batch_json_byte_limit is not None:
                    previous = bounded_batches(papers, args.previous_batch_json_byte_limit,
                                               include_framing=True, compact=args.compact_packet)
                    mark_previous_assignments(result, previous)
                if args.compact_packet:
                    result["packetFormat"] = "compact"
            else:
                result = batch_sizes(papers) if args.batch_sizes else bounded_batches(papers, args.batch_byte_limit)
            if args.batch_evidence_coverage:
                result["evidenceCoverage"] = batch_evidence_coverage(papers, result)
        except ValueError as error:
            parser.error(str(error))
    elif args.combine or args.compare_papers:
        try:
            result = (combined_handoff(papers, args.combine) if args.combine
                      else paper_comparison(papers, args.compare_papers))
        except ValueError as error:
            parser.error(str(error))
    elif args.paired_index or args.paired_overlap:
        result = paired_index(papers, args.paired_overlap)
    elif args.repeated_questions or args.normalized_questions:
        result = repeated_questions(papers, normalize=args.normalized_questions)
        result["extractiveReuse"] = extractive_reuse(papers)
    elif args.abstract_coverage:
        result = abstract_coverage(papers)
    elif args.polarity_agreement:
        result = polarity_agreement(papers)
    elif args.review_passage_packet is not None:
        packet = shared_review_passages(papers, args.review_passage_packet, args.review_depth or 3, args.review_question)
        if packet is None:
            parser.error("paper or question ID has no matching review assignment")
        text, metadata = packet
        if args.max_packet_tokens is not None and metadata["tokens"] > args.max_packet_tokens:
            parser.error(f"review packet requires {metadata['tokens']} o200k_base tokens, allowance {args.max_packet_tokens}; reduce --review-depth or select fewer questions with --review-question")
        encoded = text.encode("utf-8")
        if args.packet_output is None:
            sys.stdout.buffer.write(encoded)
        else:
            try:
                with args.packet_output.open("xb") as out:
                    try:
                        out.write(encoded)
                        out.flush()
                    except OSError:
                        out.close()
                        args.packet_output.unlink()
                        raise
            except OSError as error:
                parser.error(f"cannot write review packet: {error}")
        print(json.dumps(metadata), file=sys.stderr)
        sys.exit(0)
    elif args.shared_review_passages:
        result = shared_review_passages(papers, depth=args.review_depth or 3, packet_budget=args.max_packet_tokens,
                                        list_oversized=args.list_oversized_questions)
    elif args.annotation_attribution or args.writer_review_changes:
        result = annotation_attribution(papers, changes_only=args.writer_review_changes)
    elif args.abbreviation is not None:
        short, *selected = args.abbreviation
        if not re.fullmatch("[A-Z]{2,6}", short):
            parser.error("--abbreviation requires two to six uppercase ASCII letters")
        for pid in selected:
            if pid not in papers:
                parser.error(f"unknown paper in --abbreviation: {pid}")
        scope = {pid: papers[pid] for pid in selected} if selected else papers
        result = abbreviation_definitions(scope, short)
    elif args.locate_quote is not None:
        quote, *selected = args.locate_quote
        words = quote.split()
        if not words:
            parser.error("--locate-quote requires a nonblank quote")
        unknown = next((pid for pid in selected if pid not in papers), None)
        if unknown is not None:
            parser.error(f"unknown paper in --locate-quote: {unknown}")
        scope = dict.fromkeys(selected) if selected else papers
        if args.exact_paragraph:
            matches = (f"{pid}/{position}" for pid in scope
                       for position, text in body_passages(papers[pid], args.at_coordinate) if text == quote)
        elif args.literal_opening:
            ending = args.literal_ending or ""
            minimum_length = len(quote) + len(ending)
            matches = (f"{pid}/{position}" for pid in scope
                       for position, text in body_passages(papers[pid], args.at_coordinate)
                       if len(text) >= minimum_length and text.startswith(quote) and text.endswith(ending))
        elif args.word_boundaries:
            matches = (f"{pid}/{position}" for pid in scope
                       for position, text in body_passages(papers[pid], args.at_coordinate)
                       if word_bounded_quote(text, quote) and (args.also_contains is None or word_bounded_quote(text, args.also_contains)))
        else:
            matches = (f"{pid}/{position}" for pid in scope
                       for position in quote_locations(quote_body(papers[pid], args.at_coordinate), words, second_words, ordered=args.followed_by is not None,
                                                       max_gap_words=args.max_gap_words, opening_only=args.paragraph_opening))
        result = {"papersChecked": len(scope)}
        if args.literal_opening:
            result["literalOpening"] = True
            if args.literal_ending is not None:
                result["literalEnding"] = args.literal_ending
        if args.word_boundaries:
            result["wordBoundaries"] = True
        if args.paragraph_opening:
            result["paragraphOpening"] = True
        if args.at_coordinate is not None:
            result["coordinate"] = args.at_coordinate
        result.update(quote_match_summary(matches) if args.quote_summary else {"matchingParagraphs": list(matches)})
    elif args.neighbor_prefix is not None:
        pid, position = args.neighbor_prefix
        if pid not in papers:
            parser.error("unknown paper in --neighbor-prefix")
        try:
            result = {"paper": pid, **neighboring_prefix(papers[pid], position)}
        except ValueError as error:
            parser.error(str(error))
    elif args.extend_quote is not None:
        pid, position, quote = args.extend_quote
        if pid not in papers:
            parser.error("unknown paper in --extend-quote")
        try:
            result = {"paper": pid, "paragraph": position,
                      **shortest_quote_extensions(quote_body(papers[pid]), position, quote.split())}
        except ValueError as error:
            parser.error(str(error))
    elif args.citation_prefix is not None:
        pid, position = args.citation_prefix
        if pid not in papers:
            parser.error("unknown paper in --citation-prefix")
        body = quote_body(papers[pid])
        if position not in body:
            parser.error("unknown nonblank body paragraph in --citation-prefix")
        words = body[position].split()
        length = shortest_unique_prefix(body, words)
        result = {"paper": pid, "paragraph": position, "wordCount": length,
                  "quote": " ".join(words[:length]) if length is not None else None,
                  "matchingParagraphs": [position] if length is not None else quote_locations(body, words)}
    elif args.quote_locations is not None:
        pid, quote = args.quote_locations
        if pid not in papers or not quote.split():
            parser.error("--quote-locations requires a known paper and a nonblank quote")
        result = {"paper": pid, "matchingParagraphs": quote_locations(quote_body(papers[pid]), quote.split(), second_words, ordered=args.followed_by is not None,
                                                                    max_gap_words=args.max_gap_words)}
    elif args.paper_coverage is not None:
        if args.paper_coverage not in papers:
            parser.error("unknown paper in --paper-coverage")
        result = paper_evidence_coverage(args.paper_coverage, papers[args.paper_coverage], args.review_depth or 3)
    elif args.evidence_folds:
        result = evidence_folds(papers, group_wording=args.group_wording)
    elif args.quote_prefix_words is not None:
        result = quote_prefix_survey(papers, args.quote_prefix_words, args.archive_scope)
    elif args.repeated_evidence_locations:
        result = {"exact": repeated_evidence_locations(papers),
                  "whitespaceNormalized": repeated_evidence_locations(papers, normalize=True)}
    elif args.review_body_tokens or args.review_body_budget is not None or args.review_input_budget is not None:
        result = review_body_tokens(papers, args.review_body_budget, args.review_input_budget)
    elif args.agreement_audit_queue is not None:
        result = agreement_audit_queue(papers, args.agreement_audit_queue)
        if args.audit_run_id is not None:
            for row in result:
                row["ticket"] = json.dumps([args.audit_run_id, row["paper"], row["questionId"]], separators=(",", ":"))
    elif args.abstention_votes or args.vote_cases is not None or args.review_by_paper:
        result = abstention_votes(papers, args.vote_cases, group_for_review=args.review_by_paper)
    elif args.reference_packet_sizes or args.reference_packet_tokens:
        result = reference_packet_sizes(papers, tokenize=args.reference_packet_tokens)
    elif args.evidence_agreement:
        result = evidence_agreement(papers)
    elif args.formula_marker_coverage:
        result = formula_marker_coverage(papers)
    elif args.evidence_locations:
        result = evidence_locations(papers)
    elif args.capture_windows:
        result = capture_window_coverage(papers)
    elif args.preview_coverage:
        result = preview_coverage(papers)
    else:
        try:
            result = measure(papers, args.pilot or args.evidence_present, args.evidence_present,
                             args.method, args.neighbors, args.question_id, args.answerability, args.rank_range, args.exclude_bm25_top or 0)
        except ValueError as error:
            parser.error(str(error))
    if result is None:
        parser.error("unknown Qasper question ID")
    print(json.dumps(result, indent=2))
    if args.check_answer_span is not None and result["answerCheck"]["status"] != "match":
        sys.exit(3)
    if "pairedCheck" in result and not result["pairedCheck"]["matchingAnnotationIds"]:
        sys.exit(3)
    if args.require_unique_paragraph:
        if args.locate_title_opening is not None:
            count = len(result["matches"])
        elif args.quote_summary:
            count = result["matchingParagraphCount"]
        else:
            count = len(result["matchingParagraphs"])
        if count != 1:
            sys.exit(3)
