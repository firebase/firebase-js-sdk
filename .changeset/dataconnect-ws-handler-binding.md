---
'@firebase/data-connect': patch
---

Fix WebSocket stream handlers acting on a newer connection when a superseded socket's events arrive late, which could orphan sockets and trigger a reconnect loop.
