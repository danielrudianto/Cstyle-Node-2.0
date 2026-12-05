#!/usr/bin/env python3
"""
Ringkasan query MongoDB yang lambat, dari log mongod.

MongoDB sudah mencatat setiap query di atas 100 ms ("Slow query") ke
/var/log/mongodb/mongod.log — log 2,2 GB yang dirotasi 5 Des 2026 isinya
sebagian besar justru ini. Skrip ini mengelompokkan per koleksi + bentuk
query, lalu mengurutkan menurut TOTAL waktu: yang paling atas adalah yang
paling banyak menghabiskan waktu server, bukan sekadar yang paling lambat
sekali jalan.

Pemakaian (hanya membaca):
    sudo python3 scripts/slow-queries.py /var/log/mongodb/mongod.log.1.gz
    sudo python3 scripts/slow-queries.py /var/log/mongodb/mongod.log
"""

import gzip
import json
import sys
from collections import defaultdict


def shape(value, depth=0):
    """Bentuk filter tanpa nilainya: {"storeID": 1, "date": {"$gte": 1}}."""
    if depth > 3:
        return "…"
    if isinstance(value, dict):
        return {k: shape(v, depth + 1) for k, v in sorted(value.items())}
    if isinstance(value, list):
        return [shape(value[0], depth + 1)] if value else []
    return 1


def describe(cmd):
    for op in ("find", "aggregate", "count", "distinct", "update", "delete", "findAndModify", "insert", "getMore"):
        if op in cmd:
            if op == "find":
                return op, json.dumps({"filter": shape(cmd.get("filter", {})), "sort": shape(cmd.get("sort", {}))})
            if op == "aggregate":
                stages = [list(s.keys())[0] for s in cmd.get("pipeline", [])]
                first = cmd.get("pipeline", [{}])[0]
                return op, json.dumps({"stages": stages, "match": shape(first.get("$match", {}))})
            if op in ("count", "distinct"):
                return op, json.dumps({"query": shape(cmd.get("query", {})), "key": cmd.get("key")})
            if op == "findAndModify":
                return op, json.dumps({"query": shape(cmd.get("query", {}))})
            if op in ("update", "delete"):
                return op, "-"
            return op, "-"
    return "lain", "-"


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)

    path = sys.argv[1]
    opener = gzip.open if path.endswith(".gz") else open

    groups = defaultdict(lambda: {"n": 0, "total": 0, "max": 0, "plans": defaultdict(int), "docs": 0})
    first_t = last_t = None
    lines = 0

    with opener(path, "rt", errors="replace") as f:
        for line in f:
            if '"Slow query"' not in line:
                continue
            try:
                e = json.loads(line)
            except ValueError:
                continue
            a = e.get("attr", {})
            ns = a.get("ns", "?")
            if ns.startswith(("admin.", "local.", "config.")):
                continue
            op, sh = describe(a.get("command", {}))
            key = (ns, op, sh)
            g = groups[key]
            ms = a.get("durationMillis", 0)
            g["n"] += 1
            g["total"] += ms
            g["max"] = max(g["max"], ms)
            g["plans"][a.get("planSummary", "?")[:40]] += 1
            g["docs"] = max(g["docs"], a.get("docsExamined", 0))
            t = e.get("t", {}).get("$date")
            first_t = first_t or t
            last_t = t
            lines += 1

    print(f"{lines:,} slow query, {first_t} s/d {last_t}\n")
    top = sorted(groups.items(), key=lambda kv: -kv[1]["total"])[:20]
    for (ns, op, sh), g in top:
        plan = max(g["plans"], key=g["plans"].get)
        print(f"{g['total'] / 1000:>9,.0f} dtk total | {g['n']:>7,}x | rata {g['total'] / g['n']:>6,.0f} ms | maks {g['max']:>6,} ms | dokumen diperiksa maks {g['docs']:,}")
        print(f"           {ns}  {op}  [{plan}]")
        print(f"           {sh[:200]}\n")


if __name__ == "__main__":
    main()
