#!/usr/bin/env bash
# Grades prediction files in parallel with the official SWE-bench harness (run in WSL).
# Usage: bash evaluate.sh [predictions/<label>.jsonl ...]   (default: all)
set -uo pipefail
BENCH="$(cd "$(dirname "$0")" && pwd)"
VENV="$HOME/sidekick-bench-venv"
cd "$BENCH"
files=("$@"); [ ${#files[@]} -eq 0 ] && files=(predictions/*.jsonl)
for pred in "${files[@]}"; do
  name="$(basename "$pred" .jsonl)"
  ids=$("$VENV/bin/python" -c "import json;print(' '.join(json.loads(l)['instance_id'] for l in open('$pred') if l.strip()))")
  [ -z "$ids" ] && continue
  ( "$VENV/bin/python" -m swebench.harness.run_evaluation --dataset_name SWE-bench/SWE-bench_Verified \
      --predictions_path "$pred" --instance_ids $ids --max_workers 4 --run_id "$name" > "logs/eval-$name.log" 2>&1
    echo "graded $name: $(grep -E 'Instances resolved' "logs/eval-$name.log")" ) &
done
wait