---
'@firebase/data-connect': patch
---

Fixed a mutation sent over the streaming connection being sent again over REST when the stream disconnected before the server responded, which could apply the mutation twice. Mutations that fail on the stream are no longer retried; the returned promise rejects, and the error message says the mutation may or may not have been applied. A mutation rejected while it waited to be sent is also never sent afterwards. Queries still fall back to REST.
