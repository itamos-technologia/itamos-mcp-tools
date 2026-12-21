# TODO: Intent-flow map for documents and memory DBs

Status: idea only, nothing built. Noted 7 Nov 2026.

## Goal

Give large documents (books, manuals, legal texts) and large memory DBs a map of
their logic and intent from first to last page, so an agent can follow *why and
how* things connect, not only *what* each part is about. Labels are rough
pointers only; the underlying segments always hold the real text.

Problem it targets: flat vector search finds chunks that look similar but cannot
follow chains such as "decision -> caused by problem -> later reversed here".

## Building blocks (mostly vector math on embeddings we already compute)

1. **Flow line.** Compare each segment's vector with the next. Sharp similarity
   drops mark changes of direction (new event, argument, phase). The drops split
   the document into phases without reading any text.
2. **Phase nodes.** Each phase = average vector of its segments. Document becomes
   a chain phase 1 -> ... -> phase N.
3. **Back-links.** Compare phases with earlier phases; close matches = callbacks,
   consequences, amendments far apart in the text.
4. **Position in flow.** For any segment: its phase, what came before/after,
   which phases it links to; then drop into segments for the real text.
5. **Optional running state.** Small sequential model (Mamba-style) over phase
   vectors to capture "where we are in the argument". Not needed for 1-4.

Phase labels: reuse the web_skeleton "most central sentence" method (sentence
closest to the phase's average vector). Works at every level of the tree.

## Logic and intent layer (two small classifiers on top of the vectors)

- **Segment intent:** instruction, condition, reason, result, warning,
  definition, example, exception.
- **Relation between linked segments:** sequence, prerequisite, cause,
  condition, contrast/exception, elaboration, reference.
  For memory DBs also: decided, replaced-by, caused-by, depends-on, contradicts.

Result: a typed graph. Queries follow edges:
- "What do I need before this?" -> prerequisite edges
- "Why is this done?" -> cause/reason edges
- "Any exceptions?" -> contrast edges (even 300 pages away)
- "Show me step 2" -> sequence edges (position is not meaning: plain vector
  search on "step 2" fails; use explicit headings/numbering when present, else
  phases, and return neighbour phases so the model can correct an off-by-one)
- "Current GPU plan?" -> follow replaced-by chain to the latest decision

## Training (fits the small task-specific tool-model approach)

- A strong model labels segment roles and relations on a few thousand samples
  once; distill into the two small classifiers (MI50, embedding-like speed).
- Public discourse-relation corpora (RST / PDTB style) cover these relation
  types; check licences before use.

## Open questions / tuning

- Phase-boundary threshold: too sensitive = every paragraph a phase, too loose =
  chapters merge. Needs tuning on real documents.
- Phases won't always match the author's own steps without explicit markers.

## Cheap test before building

1. Take one long document or a few hundred memory entries.
2. Have a strong model label the relations once.
3. Compare plain vector search vs graph-following on 20-30 real questions,
   especially why / what came after / what replaced this.
If the graph clearly wins, train the classifiers.

## Candidate uses

- web_skeleton / read_file document maps
- Memory / chat-history DBs
- NOMOS: legal text is mostly conditions, exceptions, amendments, references
