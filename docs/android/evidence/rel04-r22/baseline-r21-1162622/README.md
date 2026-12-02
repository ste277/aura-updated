# R21 baseline for R22 (39282)

Runtime: R21 (head `1162622`, runtime `dde6e70a`). These are the unchanged 39278 probes (the 39278 manifest verified 30/30).

- `review-39278-limits.log`: a multibyte value of **1,200,007 UTF-8 bytes accepted**; a 25,000-element array returned `nodes` after **25,000 child reads** (exit 1). The depth, node-count and ASCII byte boundaries are as stated.
- `review-39278-contradictory-discard.log`: retired-conflict-first, retired-conflict-last, idb-conflict and opaque-v2 each leave an **exact** payload where unknown is required (exit 1). The comparable control is exact. The unrelated record is kept, no other marker is written, and nothing is sent.
