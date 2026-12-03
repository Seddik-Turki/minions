import csv, json, subprocess, sys
from pathlib import Path

root = Path(sys.argv[1])
detector = """
import {firstSevereLine} from './bin/capture-output.mjs';
import {readFileSync} from 'node:fs';
const rows=JSON.parse(readFileSync(0,'utf8'));
console.log(JSON.stringify(rows.map(line=>Boolean(firstSevereLine(line+'\\n')))));
"""
samples = ['Apache', 'BGL', 'Hadoop', 'Zookeeper']
print('sample rows labeled matched other_matches')
for sample in samples:
    source = root / sample / f'{sample}_2k.log_structured.csv'
    with source.open(encoding='utf-8-sig', newline='') as stream:
        records = list(csv.DictReader(stream))
    if [int(row['LineId']) for row in records] != list(range(1, 2001)):
        raise ValueError(f'{sample}: expected 2,000 consecutive LineIds')
    raw = source.with_name(source.name.removesuffix('_structured.csv')).read_bytes().decode('utf-8', errors='replace').split('\n')
    rows = [raw[int(r['LineId'])-1].rstrip('\r') for r in records]
    found = json.loads(subprocess.check_output(['node','--input-type=module','-e',detector],input=json.dumps(rows).encode()))
    labels = [r['Level'].strip().upper() for r in records]
    expected = [level in {'ERROR','FATAL'} for level in labels]
    print(sample,len(rows),sum(expected),sum(x and y for x,y in zip(expected,found)),sum(y and not x for x,y in zip(expected,found)))

