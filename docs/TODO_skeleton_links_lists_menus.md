# TODO: links, lists and menus in the skeleton (embedder titling transition)

Noted 2026-11-08 while testing web_skeleton (sandbox) on a Wikipedia article.
Applies to web_skeleton and, where it fits, to read_file once titling moves to the embedder.

## Problems seen
- Nav regions got run-together link text as their label, e.g. "What links hereRelated changesUpload file..."
  (adjacent link labels glued without separators before the central phrase was picked).
- The Contents region was labelled "3.3 Synthetic data": in a list of equal items the phrase closest
  to the region's mean embedding lands on an arbitrary item.

## Rules (agreed with Konstantinos)
1. Links are never sent to the embedder. Each link stays its own element, in its own place in the
   tree (no grouping into "links (n)").
2. On page open a link shows only that it is a link, plus its title if it has one
   (title attribute / aria-label):
       [e106] link
       [e107] link "Permanent link"
   Reading the element (read e106) returns the link text and its target; from there it can be clicked.
   Purpose: the model sees where links are and what contains them, without being flooded with link text.
3. Only the prose left in a region (after removing links) goes to the embedder for the central phrase.
   A region with no prose left needs no embedding call.
4. Dropdown / nested menus open one level at a time: a menu shows its top-level entries only; each
   submenu is one placeholder element until it is read, which shows that level only. Never expand the
   whole tree.
5. List-like regions (TOC, lists of equal items): label from the region's own heading, else the first
   item, not the embedding-central item.

6. Named controls that wrap a link (a button or element called "Subscribe", "Log in", "Register" ...)
   show their name and that they lead to a link, right away, without a read:
       [e12] button "Subscribe" → link
   Name + link is everything needed to act on it.

