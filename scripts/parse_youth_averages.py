#!/usr/bin/env python3
"""Turn the association's youth averages PDF into averages/<season>.json rows.

Usage: parse_youth_averages.py forms/youth-averages-2025-26.pdf averages/youth-2025-26.json
Same row format as the adult file: n name, a average, t flags, g games, l center, id USBC ID.
"""
import json
import re
import subprocess
import sys

ROW = re.compile(r"^\s*(?:(?P<n>[A-Z].*?)\s{2,})?(?P<id>\d{2,4}-\d{3,6})\s+(?P<a>\d{1,3})\s*(?P<t>[*RLS]*)\s+(?P<g>\d+)\s+(?P<l>[A-Z]{2}\w*)\s*$")
FLAG = re.compile(r"^\s*([*RLS]{1,3})\s*$")          # flags wrapped onto the line below
SKIP = re.compile(r"^\s*(Sorted By|Name\s+National ID|\* = Average|$)")


def parse(text):
    rows, name = [], None
    for line in text.replace("\f", "\n").splitlines():
        if SKIP.match(line):
            continue
        m, f = ROW.match(line), FLAG.match(line)
        if m:
            name = m["n"] or name
            rows.append({"n": name, "a": int(m["a"]), "t": m["t"], "g": int(m["g"]), "l": m["l"], "id": m["id"]})
        elif f and rows and not rows[-1]["t"]:
            rows[-1]["t"] = f[1]
        else:
            sys.exit(f"unrecognised line: {line!r}")
    names = {}
    for r in rows:
        if names.setdefault(r["id"], r["n"]) != r["n"]:
            sys.exit(f"ID {r['id']} has two names: {names[r['id']]} / {r['n']}")
        if ("*" in r["t"]) != (r["g"] < 21):         # the report stars averages under 21 games
            sys.exit(f"star does not match games: {r}")
    return rows


if __name__ == "__main__":
    src, dst = sys.argv[1:]
    out = parse(subprocess.run(["pdftotext", "-layout", src, "-"], capture_output=True, text=True, check=True).stdout)
    with open(dst, "w") as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(",", ":"))
    print(f"{len(out)} averages, {len({r['id'] for r in out})} bowlers")
