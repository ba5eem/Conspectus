# Verifying a deletion receipt

When an event is destroyed, Conspectus issues a deletion receipt listing every removal step and whether it was verified. Since S20 the receipt is **signed** with an Ed25519 key, so you can check it without trusting the platform's database.

## What is signed

All receipt fields except `signature`, serialized as canonical JSON (object keys sorted recursively, no whitespace). `signature.value` is the base64 Ed25519 signature of those bytes. `issuedAt` is added by the API when displaying the receipt and is not part of the signed document (the signed `completedAt` is).

## How to verify

1. Download the signed receipt (event page → *Download signed receipt*).
2. Fetch the public key: `GET /api/receipts/public-key` returns `{ alg, keyId, publicKeyPem }`. The `keyId` must match `signature.keyId`.
3. Verify, for example with Node (in Docker, nothing installed on the host):

```bash
docker run --rm -v "$PWD:/w" -w /w node:24-slim node -e '
const c=require("crypto"),f=require("fs");
const r=JSON.parse(f.readFileSync("receipt.json"));const k=JSON.parse(f.readFileSync("key.json"));
const {signature,...rest}=r;
const canon=v=>v===null||typeof v!=="object"?JSON.stringify(v):Array.isArray(v)?"["+v.map(canon).join(",")+"]":"{"+Object.keys(v).filter(x=>v[x]!==undefined).sort().map(x=>JSON.stringify(x)+":"+canon(v[x])).join(",")+"}";
console.log(c.verify(null,Buffer.from(canon(rest)),c.createPublicKey(k.publicKeyPem),Buffer.from(signature.value,"base64"))?"valid":"INVALID");'
```

`POST /api/receipts/verify` does the same check server-side for convenience.

## What a receipt proves, and what it doesn't

- It proves that *this platform* recorded these removal steps and their verification results, and that the record hasn't been altered since signing.
- It does not prove physical erasure of disk blocks: Docker volume removal deletes files, not a forensic wipe. See the `notes` field and SECURITY.md.
- The signing key is derived from the platform master key. Rotating the master key changes the public key; keep the key you fetched alongside your receipt if you need long-term verification.
