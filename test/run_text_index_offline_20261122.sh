#!/bin/bash
# Sandbox env (from mcp-sandbox-public.service) + the new switch ITAMOS_POINTERS=embed; summarizer off.
cd /tank/projects/mcp-sandbox-public/test
env ITAMOS_EMBEDDER_MODEL=qwen3-embedding ITAMOS_EMBED_DIMS=1024 ITAMOS_EMBED_DOC_PLAIN=1 ITAMOS_EMBED_PIECE_TOKENS=1800 \
  "ITAMOS_EMBED_QUERY_PREFIX=Instruct: Given a web search query, retrieve relevant passages that answer the query
Query: " ITAMOS_POINTERS=embed ITAMOS_TEXT_MEANING_ABS=0.55 ITAMOS_TEXT_MEANING_MIN=0.45 ITAMOS_SUMMARIZER_URL= ITAMOS_COSTS_DB=/tmp/ti_test_costs.db \
  node text_index_offline_20261122.mjs 2>&1 | grep -v ExperimentalWarning
