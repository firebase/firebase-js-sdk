---
'@firebase/firestore': patch
---

Fixed an issue in Safari/WebKit where deserializing ISO-8601 timestamps with sub-millisecond fractions near the end of a second (such as `.999999999Z` or pre-epoch `.999000001Z`–`.999999999Z`) could round the parsed seconds up by 1 second or throw an out-of-range error at the maximum timestamp (`9999-12-31T23:59:59.999999999Z`).
