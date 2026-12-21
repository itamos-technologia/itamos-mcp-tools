#!/usr/bin/env python3
"""Compare two architect DBs of the same repo scanned from different folders (by relative path).
Usage: compare_scan_dbs_20261119.py <old.db> <old_root> <new.db> <new_root>"""
import sqlite3, sys, collections

def load(db, root):
    c = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    files = {}
    for fid, ap, addr, ps in c.execute("SELECT id, abs_path, address, parse_status FROM files"):
        if ap.startswith(root):
            files[fid] = (ap[len(root):].lstrip('/'), addr, ps)
    mods = collections.defaultdict(list)
    for fid, addr, name, kind, ls, le in c.execute("SELECT file_id, address, name, kind, line_start, line_end FROM modules"):
        if fid in files: mods[files[fid][0]].append((addr, name, kind, ls, le))
    meths = collections.defaultdict(list)
    for fid, addr, name, kind, ls, le in c.execute(
        "SELECT m.file_id, me.address, me.name, me.kind, me.line_start, me.line_end FROM methods me JOIN modules m ON me.module_id = m.id"):
        if fid in files: meths[files[fid][0]].append((addr, name, kind, ls, le))
    imps = collections.defaultdict(list)
    for fid, ip, rid, ext, line, ek in c.execute("SELECT file_id, import_path, resolved_file_id, is_external, line, edge_kind FROM imports"):
        if fid in files:
            tgt = files[rid][0] if rid in files else (None if rid is None else 'other')
            ipr = ip[len(root):] if ip.startswith(root) else ip
            imps[files[fid][0]].append((ipr, tgt, ext, line, ek))
    return files, mods, meths, imps

o = load(sys.argv[1], sys.argv[2]); n = load(sys.argv[3], sys.argv[4])
of = {v[0]: v for v in o[0].values()}; nf = {v[0]: v for v in n[0].values()}
print(f"files: old {len(of)} new {len(nf)}; only old {len(set(of)-set(nf))}, only new {len(set(nf)-set(of))}")
same_addr = sum(1 for k in of if k in nf and of[k][1] == nf[k][1])
print(f"same file address: {same_addr}/{len(of)}")
ps_diff = [k for k in of if k in nf and of[k][2] != nf[k][2]]
print(f"parse_status differs: {len(ps_diff)}  {ps_diff[:5]}")
for label, i in (("segments (modules)", 1), ("methods", 2), ("imports", 3)):
    keys = set(o[i]) | set(n[i])
    diff = [k for k in keys if sorted(o[i].get(k, [])) != sorted(n[i].get(k, []))]
    to = sum(len(v) for v in o[i].values()); tn = sum(len(v) for v in n[i].values())
    print(f"{label}: old {to} new {tn}; files differing {len(diff)}")
    for k in sorted(diff)[:8]:
        print(f"   {k}: old {len(o[i].get(k, []))} new {len(n[i].get(k, []))}")
