import { createHmac, createPrivateKey, createPublicKey, sign, verify, createHash, type KeyObject } from 'node:crypto';

/**
 * Signed deletion receipts (S20, SPEC §8). The platform signs each receipt with an Ed25519 key derived
 * from the master key; the public key is published at /api/receipts/public-key, so anyone holding a
 * receipt can verify it without trusting the platform's database (see docs/deletion-receipts.md).
 */
export const RECEIPT_ALG = 'Ed25519';

/** JSON with object keys sorted recursively: the exact bytes that are signed. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

export interface ReceiptKey { privateKey: KeyObject; publicKeyPem: string; keyId: string }

export function receiptKey(masterKey: Buffer): ReceiptKey {
  const seed = createHmac('sha256', masterKey).update('conspectus:deletion-receipt-signing:v1').digest();
  // PKCS#8 DER wrapper for a raw 32-byte Ed25519 seed (RFC 8410).
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
  const privateKey = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  const publicKeyPem = createPublicKey(privateKey).export({ format: 'pem', type: 'spki' }).toString();
  const keyId = createHash('sha256').update(publicKeyPem).digest('hex').slice(0, 16);
  return { privateKey, publicKeyPem, keyId };
}

export interface ReceiptSignature { alg: typeof RECEIPT_ALG; keyId: string; value: string; signedFields: 'all except signature (canonical JSON, keys sorted)' }

export function signReceipt<T extends Record<string, unknown>>(receipt: T, key: ReceiptKey): T & { signature: ReceiptSignature } {
  const value = sign(null, Buffer.from(canonicalJson(receipt)), key.privateKey).toString('base64');
  return { ...receipt, signature: { alg: RECEIPT_ALG, keyId: key.keyId, value, signedFields: 'all except signature (canonical JSON, keys sorted)' } };
}

export function verifyReceipt(signed: Record<string, unknown>, publicKeyPem: string): boolean {
  const { signature, ...rest } = signed as { signature?: ReceiptSignature };
  if (!signature || signature.alg !== RECEIPT_ALG) return false;
  try {
    return verify(null, Buffer.from(canonicalJson(rest)), createPublicKey(publicKeyPem), Buffer.from(signature.value, 'base64'));
  } catch { return false; }
}
