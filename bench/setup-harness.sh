#!/usr/bin/env bash
# Sets up the official SWE-bench harness in WSL and validates it with the gold patches.
set -euo pipefail
BENCH="$(cd "$(dirname "$0")" && pwd)"
VENV="$HOME/sidekick-bench-venv"
if [ ! -x "$VENV/bin/python" ]; then
  python3 -m venv "$VENV"
  "$VENV/bin/pip" install --quiet --upgrade pip
  "$VENV/bin/pip" install --quiet swebench
fi
"$VENV/bin/python" -c "import swebench, sys; print('swebench', swebench.__version__)"
IDS=$("$VENV/bin/python" -c "import json;print(' '.join(r['instance_id'] for r in json.load(open('$BENCH/'+'${SUBSET:-subset.json}'))))")
cd "$BENCH"
"$VENV/bin/python" -m swebench.harness.run_evaluation \
  --dataset_name SWE-bench/SWE-bench_Verified \
  --predictions_path gold \
  --instance_ids $IDS \
  --max_workers 6 \
  --run_id "gold-${SUBSET:-subset.json}"
