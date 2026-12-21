#!/usr/bin/env python3
"""Read-only: per category, the most common file extensions in a sandbox slot's architect DB."""
import collections, os, sqlite3, sys

slot = sys.argv[1] if len(sys.argv) > 1 else "/fast/sandboxes/slot_001"
db = os.path.join(slot, ".architect.db")
con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
rows = con.execute("select rel_path, category, language from files").fetchall()
print(f"{db}: {len(rows)} files")
by = collections.defaultdict(collections.Counter)
langs = collections.defaultdict(collections.Counter)
for rel, cat, lang in rows:
    base = os.path.basename(rel)
    ext = os.path.splitext(base)[1].lower() or f"(none: {base[:24]})" if "." not in base[1:] else os.path.splitext(base)[1].lower()
    by[cat][ext] += 1
    langs[cat][lang or "-"] += 1
for cat in sorted(by, key=lambda c: -sum(by[c].values())):
    n = sum(by[cat].values())
    print(f"\n== {cat}: {n} files; languages: {dict(langs[cat].most_common(6))}")
    print("   " + ", ".join(f"{e} {c}" for e, c in by[cat].most_common(25)))
