# Sample payloads

- `single.json`: one message (the REST body can be one object, an array, or `{"messages": [...]}`)
- `batch.json`: a batch (max 500 per request); use one per offline-buffer flush
- `response-200.json`: per-message results (`accepted`, `duplicate`, `rejected` with errors)
- `response-429.json`: rate limited: nothing stored; retry after `retryAfterSeconds`, and keep batches under `limitPer10s`
