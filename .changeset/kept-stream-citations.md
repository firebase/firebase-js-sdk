---
'@firebase/ai': patch
---

Fixed an issue where the aggregated response of a streaming request lost its `citationMetadata` when a later chunk had no citations.
