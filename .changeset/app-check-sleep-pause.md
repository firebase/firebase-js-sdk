---
'@firebase/app-check': patch
'@firebase/app-check-interop-types': patch
---

App Check now pauses proactive token refresh while the browser is offline and respects server throttle windows across reconnects. When the browser comes back online or the tab becomes visible, it refreshes right away if a refresh came due while offline or asleep, or if the last proactive refresh failed while offline or hidden, and re-arms drifted timers after partial sleep. It no longer overwrites expired tokens in IndexedDB, adopts newer valid tokens stored by other tabs, reschedules a sleeping refresher when an on-demand token arrives, and cleans up event listeners and in-flight exchanges on `deleteApp()`.
