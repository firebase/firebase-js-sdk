---
'@firebase/data-connect': patch
---

Fixed a mutation sent over the streaming connection being sent again when the stream disconnected before the server responded, which could apply it twice. A mutation that fails on the stream now rejects and is never re-sent; the app decides whether to retry.
