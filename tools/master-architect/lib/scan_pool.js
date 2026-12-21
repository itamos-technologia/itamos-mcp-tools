// scan_pool.js — one shared pool of parse worker threads for all scans in this
// server process, balanced like a load balancer (2026-11-19):
//   SCAN_POOL_MAX threads in total (default 60: Monster's 64 threads minus 4 kept
//   for the system); every running scan may use floor(MAX / running scans) of them
//   (1 scan: 60, 2: 30, 4: 15, 10: 6), recomputed on every dispatch, so a scan that
//   finishes hands its share to the others at once.
//   SCAN_POOL_MEM_MB caps the summed RSS growth guard: no new worker is started
//   while the process RSS is above it (default 12000 MB).
//   Idle workers exit after SCAN_POOL_IDLE_MS (default 30 s) to give memory back.
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER_FILE = path.join(HERE, 'scan_worker.js');
// POOL16_20261119: default 16. Measured on llama.cpp: 8 workers 83 s, 60 workers 102 s (the same
// files took ~6x longer each at 60: SMT, cache and memory contention). SCAN_POOL_MAX overrides.
const MAX = Math.max(1, Number(process.env.SCAN_POOL_MAX) || Math.min(16, Math.max(1, os.cpus().length - 4)));
const MEM_MB = Number(process.env.SCAN_POOL_MEM_MB) || 12000;
const IDLE_MS = Number(process.env.SCAN_POOL_IDLE_MS) || 30000;

const idle = [];                 // workers with nothing to do
let total = 0;                   // live workers
const scans = new Map();         // scanKey -> { inflight }
const waiters = [];              // pending dispatches: { scanKey, job, resolve }
let nextId = 1;

function share() { return Math.max(1, Math.floor(MAX / Math.max(1, scans.size))); }

function newWorker() {
  // execArgv [] on purpose: V8 flags such as --expose-gc (which the server runs with)
  // are not allowed on workers; each worker is its own isolate and collects its own garbage.
  const w = new Worker(WORKER_FILE, { execArgv: [] });
  w.pending = null;
  w.on('message', (msg) => {
    const p = w.pending; w.pending = null;
    if (p) { scans.get(p.scanKey) && scans.get(p.scanKey).inflight--; p.resolve(msg); }
    release(w);
  });
  w.on('error', (e) => {
    const p = w.pending; w.pending = null;
    if (p) { scans.get(p.scanKey) && scans.get(p.scanKey).inflight--; p.resolve({ id: p.job.id, error: `worker crashed: ${e.message}` }); }
  });
  w.on('exit', () => {
    total--;
    const i = idle.indexOf(w); if (i >= 0) idle.splice(i, 1);
    const p = w.pending; w.pending = null;
    if (p) { scans.get(p.scanKey) && scans.get(p.scanKey).inflight--; p.resolve({ id: p.job.id, error: 'worker exited' }); }
    pump();
  });
  total++;
  return w;
}

function release(w) {
  clearTimeout(w.idleTimer);
  idle.push(w);
  w.idleTimer = setTimeout(() => {
    const i = idle.indexOf(w);
    if (i >= 0) { idle.splice(i, 1); w.terminate(); }
  }, IDLE_MS);
  w.idleTimer.unref?.();
  pump();
}

function take() {
  while (idle.length) { const w = idle.pop(); clearTimeout(w.idleTimer); return w; }
  if (total < MAX && process.memoryUsage.rss() / 1048576 < MEM_MB) return newWorker();
  return null;
}

function pump() {
  // Serve waiting jobs in arrival order, skipping scans that are at their share.
  for (let i = 0; i < waiters.length; ) {
    const wt = waiters[i];
    const s = scans.get(wt.scanKey);
    if (!s || s.inflight >= share()) { i++; continue; }
    const w = take();
    if (!w) return;
    waiters.splice(i, 1);
    s.inflight++;
    w.pending = wt;
    w.postMessage(wt.job);
  }
}

// One scan registers, parses its jobs (each resolves with the worker's result), unregisters.
export function beginScan(scanKey) { if (!scans.has(scanKey)) scans.set(scanKey, { inflight: 0 }); pump(); }
export function endScan(scanKey) { scans.delete(scanKey); pump(); }
export function parseInPool(scanKey, job) {
  return new Promise((resolve) => {
    waiters.push({ scanKey, job: { ...job, id: nextId++ }, resolve });
    pump();
  });
}
export function poolStats() {
  return { max: MAX, live: total, idle: idle.length, scans: scans.size, share: share(), waiting: waiters.length };
}
