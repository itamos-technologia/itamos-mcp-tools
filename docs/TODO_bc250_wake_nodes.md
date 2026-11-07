# TODO: BC-250 wake-on-LAN nodes behind the LLM router

Status: idea, not started (Nov 2026). Router: `router/llm-router.js` (:8090 summarizer, :8091 embedder).

**BC-250 rejected (7 Nov 2026):** LLVM declares no dot instructions for gfx1013 (no INT8 dot4 /
INT4 dot8, same class as the V340's gfx900), so it is only ~half an MI50 in FP16 at
€250–330. The wake/sleep node design below is kept for other self-contained nodes with
INT8 dot support.

## Idea
Cheap self-contained AMD BC-250 boards (Zen 2 + RDNA2 gfx1013, 16 GB GDDR6 shared,
~448 GB/s, ~220 W under load) as extra embedder / small-model nodes.
Each node: small local M.2 SSD (64–128 GB: OS + llama.cpp Vulkan build + models).
They sleep when not needed and are woken by Monster when load rises.
Backend: Vulkan (RADV). ROCm can be compiled for gfx1013, but it is not used here: the
16 GB is shared by the OS, the model and the users' jobs, and ROCm's runtime is too heavy
for that margin; Vulkan is light.

## Node states in the router
`up` (gets traffic) · `waking` (WoL sent, no traffic until /health ok) ·
`draining` (no new traffic, in-flight finish) · `asleep` · `down` (failed to wake / error).

## Wake
- When embedder load on Monster (token budget in use / capacity) > 80%: send WoL to the
  next asleep node (`wakeonlan <MAC>` from Monster).
- Poll its `/health`; route to it only once it answers. Requests keep going to Monster
  meanwhile — the 20% headroom covers the wake time.
- One node at a time; next one only if load is still > 80% after the previous is up.
- Fixed order (node 1, 2, 3 …) so the same nodes take the light load.
- No /health within the wake timeout → mark `down`, try the next node, log it.

## Sleep (load drops)
- When total load stays < 30% for 10–15 min: pick the LAST woken node, set `draining`,
  wait until its in-flight requests finish, then `ssh node systemctl suspend`.
- Repeat one node at a time while load stays low; Monster's own GPUs never sleep.
- Gap between 80% wake / 30% sleep (and the time window) prevents flapping.

## Model already loaded while asleep
- Suspend-to-RAM (S3): the GDDR6 is the system memory, so a model held in it survives
  sleep → wake in seconds, few watts asleep. FIRST TEST: does the BC-250 BIOS support S3,
  and does llama-server's Vulkan context survive resume?
- Fallback if no S3: wake from off (S5), boot from M.2, llama-server loads the model
  (~1.2 GB embedder) → ~30 s; the 80% threshold still covers it.

## Check on the first board
- WoL enabled in BIOS (Realtek RTL8111H supports it).
- Standby / S3 / idle / load watts.
- Embedder throughput (Qwen3-Embedding-0.6B F16/Q8_0, Vulkan) vs a V340 die.
- Re-enabling the 2 disabled CPU cores / extra CUs (community patches) — stability.
- Gigabit Ethernet is fine for embeddings (requests are a few KB).

## Sandboxes on the nodes too (local compute)
The user sandboxes can run on the nodes as well, not only the models: e.g. 5 threads per
user, 2 users per node (10 threads; the rest for the node's OS + llama-server), working on
the node's local SSD instead of Monster's ZFS pool.
- Simplest shape: each node runs its own copy of the sandbox server with 2 slots; Monster's
  front door routes each session to the node that holds its slot (sticky per session).
- Monster fills its own 10 slots first; when they are full (or at 80%), wake the next node.
- Sleep rule counts sandboxes too: a node sleeps only when it has no live sandbox AND its
  model load is low. Sandboxes already expire after 10 min idle, so nodes empty naturally.
- Storage: per-slot quota (2G now) on the node SSD; 128 GB is safer than 64 GB once
  OS + models + 2 users' clones share it.
- Memory: 16 GB shared by the embedder (model + KV), 2 users' processes and the OS —
  measure; maybe a smaller KV (-c) on nodes that host users.
- SECURITY: nodes run untrusted user code → own VLAN/subnet; they reach Monster only
  through the router / sandbox API ports, never its internal services, ZFS or SSH.
  Same isolation as on Monster (per-slot user, namespaces, quotas).
- Node agent / sandbox server must start on boot (and after S3 resume) before /health
  reports ready.

