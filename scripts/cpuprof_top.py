#!/usr/bin/env python3
"""Summarize a V8 .cpuprofile: self time per function (top N) and per source file.
Usage: cpuprof_top.py file.cpuprofile [N]"""
import json, sys, collections

prof = json.load(open(sys.argv[1]))
n = int(sys.argv[2]) if len(sys.argv) > 2 else 30
nodes = {x["id"]: x for x in prof["nodes"]}
samples, deltas = prof["samples"], prof["timeDeltas"]
self_us = collections.Counter()
for sid, dt in zip(samples, deltas):
    self_us[sid] += dt
total = sum(self_us.values())
by_fn, by_file = collections.Counter(), collections.Counter()
for nid, us in self_us.items():
    cf = nodes[nid]["callFrame"]
    url = cf.get("url", "").split("/")[-1] or "(native)"
    by_fn[f'{cf.get("functionName") or "(anon)"}  [{url}:{cf.get("lineNumber", -1) + 1}]'] += us
    by_file[url] += us
print(f"total sampled: {total/1e6:.1f} s")
print("== by file")
for k, v in by_file.most_common(15):
    print(f"{v/1e6:8.1f} s {100*v/total:5.1f}%  {k}")
print("== by function (self)")
for k, v in by_fn.most_common(n):
    print(f"{v/1e6:8.1f} s {100*v/total:5.1f}%  {k}")
