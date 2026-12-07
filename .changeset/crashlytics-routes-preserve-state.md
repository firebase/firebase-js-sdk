---
'@firebase/crashlytics': patch
---

Fixed `<CrashlyticsRoutes>` unmounting and remounting its route subtree on pathname transitions by resetting `CrashlyticsErrorBoundary` via a `pathname` prop in `componentDidUpdate` instead of changing `key`.
