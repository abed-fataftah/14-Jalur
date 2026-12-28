import { createHash } from "node:crypto";

/** A UUID as its 16 bytes. */
function uuidBytes(uuid: string): Buffer {
  return Buffer.from(uuid.replaceAll("-", ""), "hex");
}

/** 16 bytes written as a UUID. */
function uuidText(bytes: Buffer): string {
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

/**
 * The request id of one approval inside "Approve all" (spec 0008, AC-48):
 * a UUID version 5 with the batch id as namespace and the proof id as name.
 * The same batch always gives the same ids, so a retried batch approves
 * nothing twice. Pure.
 */
export function batchRequestId(batchId: string, proofId: string): string {
  const hash = createHash("sha1")
    .update(uuidBytes(batchId))
    .update(proofId.toLowerCase(), "utf8")
    .digest()
    .subarray(0, 16);
  const bytes = Buffer.from(hash);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  return uuidText(bytes);
}
