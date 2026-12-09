import argparse, hashlib, json, subprocess, zipfile
from collections import Counter
from calendar import monthrange

pin = "d67fd82a711aea0157a9b83175892c6ee60e384a2ddf5bc51f39118453816da8"
parser = argparse.ArgumentParser(description="Replay BGL monthly alert-tag leaders from daily worker counts.")
parser.add_argument("archive")
mode = parser.add_mutually_exclusive_group()
mode.add_argument("--missing-day", "--missing-worker", action="store_true",
                  help="withhold each daily reply with its total alert rows known independently")
mode.add_argument("--tokens", action="store_true", help="measure serialized messages with js-tiktoken o200k_base")
parser.add_argument("--top-tags", type=int, default=1, metavar="K",
                    help="send the K most frequent tags and the highest omitted count in each short reply")
parser.add_argument("--full-through", type=int, metavar="N",
                    help="send complete counts on dates with at most N distinct alert tags")
parser.add_argument("--round-volume", action="store_true",
                    help="round the missing day's volume upward to a power of two, preserving zero")
layout = parser.add_mutually_exclusive_group()
layout.add_argument("--days-per-worker", type=int, default=1, metavar="D",
                    help="group up to D consecutive dates per reply, restarting at each month boundary")
layout.add_argument("--workers-per-month", type=int, metavar="K",
                    help="balance each month's dates across K workers, giving earlier workers the extra dates")
parser.add_argument("--round-robin", action="store_true", help="deal dates cyclically to the K workers")
parser.add_argument("--resolve-ambiguous", action="store_true",
                    help="request omitted tag counts when initial replies leave the monthly leader unresolved")
parser.add_argument("--presence-bits", type=int, choices=(8, 16, 32, 64),
                    help="attach a hashed presence mask for omitted tags to skip known-zero count requests")
args = parser.parse_args()
if args.presence_bits and args.missing_day:
    parser.error("--presence-bits applies to follow-ups when all workers are available")
if args.top_tags < 1:
    parser.error("--top-tags must be positive")
if args.resolve_ambiguous and args.missing_day:
    parser.error("--resolve-ambiguous requires all workers to be available")
if args.workers_per_month is not None and not 1 <= args.workers_per_month <= 30:
    parser.error("--workers-per-month must be between 1 and 30")
if args.round_robin and args.workers_per_month is None:
    parser.error("--round-robin requires --workers-per-month")
if not 1 <= args.days_per_worker <= 31:
    parser.error("--days-per-worker must be between 1 and 31")
if args.round_volume and not args.missing_day:
    parser.error("--round-volume requires --missing-day")
if args.full_through is not None and args.full_through < 0:
    parser.error("--full-through must be nonnegative")
with open(args.archive, "rb") as source:
    if hashlib.file_digest(source, "sha256").hexdigest() != pin:
        raise SystemExit("BGL archive differs from the pinned SHA-256")
    source.seek(0)
    daily = {}
    with zipfile.ZipFile(source) as archive, archive.open("BGL.log") as log:
        for line in log:
            tag, _, date, _ = line.split(None, 3)
            if tag != b"-" and b"2005.07" <= date[:7] <= b"2005.12":
                daily.setdefault(date.decode(), Counter())[tag.decode()] += 1

def presence_bit(tag, width):
    return 1 << (hashlib.sha256(tag.encode("utf-8")).digest()[0] % width)


def certify(packets):
    seen = set().union(*(counts for counts, cap in packets))
    lower = {tag: sum(counts.get(tag, 0) for counts, cap in packets) for tag in seen}
    upper = {tag: sum(counts.get(tag, cap) for counts, cap in packets) for tag in seen}
    unseen = sum(cap for counts, cap in packets)
    if not seen:
        return []
    best = max(lower.values())
    leaders = sorted(t for t in seen if lower[t] == best)
    rival_ceiling = max([unseen] + [upper[t] for t in seen if lower[t] < best])
    if best <= rival_ceiling or (len(leaders) > 1 and any(upper[t] != best for t in leaders)):
        return []
    return leaders


def body(*fields):
    return json.dumps(fields, separators=(",", ":")) + "\n"


results = []
bodies = []
for month in range(7, 13):
    full, short, requests, answers = [], [], [], []
    complete_replies = 0
    assignments = {}
    date_groups = {}
    days = list(range(1, monthrange(2005, month)[1] + 1))
    workers = args.workers_per_month
    if workers is None:
        width = args.days_per_worker
        groups = [days[i:i + width] for i in range(0, len(days), width)]
    elif args.round_robin:
        groups = [days[i::workers] for i in range(workers)]
    else:
        size, extra = divmod(len(days), workers)
        groups = []
        start = 0
        for i in range(workers):
            end = start + size + (i < extra)
            groups.append(days[start:end])
            start = end
    for group in groups:
        dates = [f"2005.{month:02}.{d:02}" for d in group]
        date = dates[0]
        counts = Counter()
        for assigned in dates:
            counts.update(daily.get(assigned, {}))
        assignments[date] = counts
        date_groups[date] = dates
        items = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
        full.append(body(date, dict(items)))
        if args.full_through is not None and len(items) <= args.full_through:
            short.append(full[-1])
            complete_replies += 1
        else:
            omitted = items[args.top_tags:]
            fields = [date, dict(items[:args.top_tags]), omitted[0][1] if omitted else 0]
            if args.presence_bits and omitted:
                mask = 0
                for tag, _ in omitted:
                    mask |= presence_bit(tag, args.presence_bits)
                fields.append(format(mask, "x"))
            short.append(body(*fields))
    received = []
    masks = {}
    for message in short:
        date, counts, *omission = json.loads(message)
        if len(omission) == 2:
            masks[date] = int(omission[1], 16)
        received.append((date, counts, omission[0] if omission else 0))
    if args.missing_day:
        complete = [json.loads(message)[1] for message in full]
        daily_totals = [sum(counts.values()) for counts in complete]
        monthly = sum((Counter(counts) for counts in complete), Counter())
        truth = sorted(tag for tag in monthly if monthly[tag] == max(monthly.values()))
        for lost, (date, _, _) in enumerate(received):
            amount = daily_totals[lost]
            cap = 1 << (amount - 1).bit_length() if args.round_volume and amount else amount
            unknown = ({}, cap)
            initial = [unknown if i == lost else (counts, cap)
                       for i, (_, counts, cap) in enumerate(received)]
            expanded = [unknown if i == lost else (counts, 0)
                        for i, counts in enumerate(complete)]
            first = certify(initial)
            after = certify(expanded)
            assert not first or first == after == truth
            assert not after or after == truth
            row = {"date": date, "missingAlertRows": amount,
                   "initialLeaders": first, "completeSurvivorLeaders": after}
            if workers is not None:
                row["assignedDates"] = date_groups[date]
            elif args.days_per_worker != 1:
                row["throughDate"] = date_groups[date][-1]
            if args.round_volume:
                row["volumeUpperBound"] = cap
            results.append(row)
        continue
    leaders = certify([(counts, cap) for date, counts, cap in received])
    if args.resolve_ambiguous and len(leaders) != 1:
        combined = Counter()
        for date, counts, cap in received:
            combined.update(counts)
            if cap:
                requests.append(body(date))
        for request in requests:
            date, = json.loads(request)
            items = sorted(assignments[date].items(), key=lambda item: (-item[1], item[0]))
            answers.append(body(date, dict(items[args.top_tags:])))
        for answer in answers:
            _, counts = json.loads(answer)
            combined.update(counts)
        truth = Counter()
        for message in full:
            truth.update(json.loads(message)[1])
        assert combined == truth
        maximum = max(combined.values(), default=0)
        winners = sorted(tag for tag, count in combined.items() if count == maximum)
        results.append({"month": month, "leader": winners[0] if len(winners) == 1 else None,
                        "leaders": winners, "count": maximum, "followups": len(requests),
                        "initialReplies": len(received), "status": "expanded"})
        if args.full_through is not None:
            results[-1].update(fullThrough=args.full_through, fullReplies=complete_replies)
        bodies.append([full, short, requests, answers])
        continue
    if len(leaders) != 1:
        results.append({"month": month, "leader": None, "count": None, "followups": 0,
                        "initialReplies": len(received), "status": "unresolved"})
        bodies.append([full, short, requests, answers])
        continue
    leader = leaders[0]
    total = 0
    for date, counts, cap in received:
        total += counts.get(leader, 0)
        if date in masks and not (masks[date] & presence_bit(leader, args.presence_bits)):
            continue
        if leader not in counts and cap:
            requests.append(body(date, leader))
    for request in requests:
        date, tag = json.loads(request)
        answers.append(body(date, assignments[date][tag]))
    total += sum(json.loads(answer)[1] for answer in answers)
    truth = Counter()
    for message in full:
        truth.update(json.loads(message)[1])
    assert [leader] == [tag for tag in truth if truth[tag] == max(truth.values())]
    assert total == truth[leader]
    results.append({"month": month, "leader": leader, "count": total, "followups": len(requests)})
    if workers is not None or args.days_per_worker != 1:
        results[-1]["initialReplies"] = len(received)
    if args.full_through is not None:
        results[-1].update(fullThrough=args.full_through, fullReplies=complete_replies)
    bodies.append([full, short, requests, answers])

if args.tokens:
    script = """
const enc = require('js-tiktoken').getEncoding('o200k_base');
const months = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
console.log(JSON.stringify(months.map(groups => groups.map(messages =>
  messages.reduce((sum, body) => sum + enc.encode(body).length, 0)))));
"""
    output = subprocess.check_output(["node", "-e", script], input=json.dumps(bodies), text=True)
    for result, costs in zip(results, json.loads(output), strict=True):
        initial = "short" if args.full_through is None else "mixed"
        result["tokens"] = dict(zip(("full", initial, "requests", "answers"), costs, strict=True))
print(json.dumps(results, indent=2))
