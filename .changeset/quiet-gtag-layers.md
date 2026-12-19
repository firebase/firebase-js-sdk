---
'@firebase/analytics': patch
---

Fixed `getAnalytics()` adding a second gtag.js script when the page already has one without an `l` parameter, and skipping the script when an existing one uses a different data layer whose name contains the one Firebase uses.
