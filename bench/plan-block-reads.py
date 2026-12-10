"""Plan contiguous follow-up reads from a [blockCount, hexBitmap] worker reply."""
import argparse
import json
import re
from pathlib import Path


def plan(packet, rows, width, max_reads=None, max_rows=None):
    if max_reads is None and max_rows is None:
        raise ValueError("supply a read limit or a row budget")
    if max_rows is not None and max_rows < 0:
        raise ValueError("row budget must be nonnegative")
    if rows < 0 or width < 1 or (max_reads is not None and max_reads < 1):
        raise ValueError("rows must be nonnegative and block width and max reads must be positive")
    count = (rows + width - 1) // width
    if (not isinstance(packet, list) or len(packet) != 2 or
            type(packet[0]) is not int or packet[0] != count):
        raise ValueError(f"expected a block index with {count} blocks")
    hex_bits = packet[1]
    if (not isinstance(hex_bits, str) or len(hex_bits) != 2 * ((count + 7) // 8)
            or not re.fullmatch("[0-9a-fA-F]*", hex_bits)):
        raise ValueError("expected two hexadecimal digits per bitmap byte")
    bits = bytes.fromhex(hex_bits)
    if count % 8 and bits[-1] >> (count % 8):
        raise ValueError("nonzero padding bits after last block")
    runs = []
    selected = 0
    for block in range(count):
        if bits[block // 8] & (1 << (block % 8)):
            selected += 1
            first, last = block * width + 1, min(rows, (block + 1) * width)
            if runs and runs[-1][1] + 1 == first:
                runs[-1][1] = last
            else:
                runs.append([first, last])
    gaps = sorted((right[0] - left[1] - 1, i)
                  for i, (left, right) in enumerate(zip(runs, runs[1:])))
    if max_reads is None:
        remaining = max_rows - sum(last - first + 1 for first, last in runs)
        bridges = set()
        for cost, i in gaps:
            if cost > remaining:
                break
            bridges.add(i)
            remaining -= cost
    else:
        bridges = {i for _, i in gaps[:max(0, len(runs) - max_reads)]}
    ranges = []
    for i, (first, last) in enumerate(runs):
        if i - 1 in bridges:
            ranges[-1][1] = last
        else:
            ranges.append([first, last])
    return {"selectedBlocks": selected, "rowsToRead": sum(last - first + 1 for first, last in ranges),
            "dataRowRanges": ranges}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("packet", type=Path, help="JSON block index, lowest bit marks the first block")
    parser.add_argument("--rows", type=int, required=True, help="total data records, excluding headers")
    parser.add_argument("--block-width", type=int, required=True)
    parser.add_argument("--max-reads", type=int, help="maximum inclusive one-based data row ranges")
    parser.add_argument("--max-rows", type=int, help="row budget; alone, minimize reads within this budget; exit 3 if infeasible")
    args = parser.parse_args()
    if args.max_reads is None and args.max_rows is None:
        parser.error("supply --max-reads or --max-rows")
    if args.max_rows is not None and args.max_rows < 0:
        parser.error("--max-rows must be nonnegative")
    try:
        result = plan(json.loads(args.packet.read_text(encoding="utf-8-sig")),
                      args.rows, args.block_width, args.max_reads, args.max_rows)
    except (OSError, ValueError) as error:
        parser.exit(1, f"Could not plan block reads: {error}\n")
    print(json.dumps(result, separators=(",", ":")))
    if args.max_rows is not None and result["rowsToRead"] > args.max_rows:
        parser.exit(3)
