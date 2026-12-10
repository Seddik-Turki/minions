import json
import re
from pathlib import Path

receipt = json.loads((Path(__file__).parent / 'receipts/schema-headers.json').read_text(encoding='utf-8'))
schema = receipt['schema']
headers, expected = zip(*receipt['rows'])

def tokens(text):
    return set(re.findall('[a-z0-9]+', text.lower()))

def exact(header):
    return next((key for key in schema if key == '_'.join(header.lower().split())), None)

def lexical(header):
    matches = [key for key, description in schema.items()
               if tokens(header) <= tokens(key + ' ' + description)]
    return exact(header) or (matches[0] if len(matches) == 1 else None)

def score(name, answers):
    assert len(answers) == len(expected)
    assert all(answer is None or answer in schema for answer in answers)
    correct = sum(a == e for a, e in zip(answers, expected))
    false_matches = sum(a is not None and a != e for a, e in zip(answers, expected))
    print(f'{name}: {correct}/{len(expected)} correct, {false_matches} incorrect proposed mappings')

score('Exact', list(map(exact, headers)))
score('Exact plus unique token containment', list(map(lexical, headers)))
for run in receipt['results']:
    if run['status'] != 'completed':
        print(run['format'], run['status'], run['attemptReason'])
        continue
    answer = run['answer'].strip().removeprefix('```json').removesuffix('```').strip()
    score(run['format'], json.loads(answer))

