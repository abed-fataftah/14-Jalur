import { createHash } from "node:crypto";
import type { Client } from "./accounts";
import { systemClient } from "./clients";
import { must, rid } from "./fixtures";

/**
 * Builders for the spec 0008 database tests: a receipt picture stored
 * through the real two step upload (api.start_upload, then the object put
 * with the secret key, as the browser's signed upload would), and a proof
 * sent through api.send_proof.
 */

const system = systemClient();

/** A small fake picture, different on every call. */
function pictureBytes(): Uint8Array {
  return new TextEncoder().encode(`receipt ${rid()}`);
}

/** Starts an upload as the client and stores the object at the path it got. */
export async function uploadPicture(
  client: Client,
  purpose: "receipt" | "club_qr" = "receipt",
): Promise<{ readonly pendingUploadId: string; readonly path: string }> {
  const bytes = pictureBytes();
  const fingerprint = createHash("sha256").update(bytes).digest("hex");
  const started = must(
    await client
      .schema("api")
      .rpc("start_upload", { purpose, fingerprint, ext: "jpg" }),
  ) as { pending_upload_id: string; path: string; bucket: string };
  const { error } = await system.storage
    .from(started.bucket)
    .upload(started.path, bytes, { contentType: "image/jpeg" });
  if (error) {
    throw new Error(`upload failed: ${error.message}`);
  }
  return { pendingUploadId: started.pending_upload_id, path: started.path };
}

/** Starts a statement upload as the client and stores a small CSV there (spec 0008, AC-49). */
export async function uploadStatement(
  client: Client,
): Promise<{ readonly pendingUploadId: string; readonly path: string }> {
  const bytes = new TextEncoder().encode(`Date,Description,Credit\n${rid()}\n`);
  const fingerprint = createHash("sha256").update(bytes).digest("hex");
  const started = must(
    await client
      .schema("api")
      .rpc("start_upload", { purpose: "statement", fingerprint, ext: "csv" }),
  ) as { pending_upload_id: string; path: string; bucket: string };
  const { error } = await system.storage
    .from(started.bucket)
    .upload(started.path, bytes, { contentType: "text/csv" });
  if (error) {
    throw new Error(`upload failed: ${error.message}`);
  }
  return { pendingUploadId: started.pending_upload_id, path: started.path };
}

/** One target of a proof, as api.send_proof takes it. */
export type ProofTarget =
  | { readonly kind: "booking"; readonly booking_id: string }
  | { readonly kind: "person"; readonly person_id: string }
  | { readonly kind: "balance" };

/** Uploads a picture and sends it as a proof; gives the send's result. */
export async function sendProof(
  client: Client,
  targets: readonly ProofTarget[],
  options: {
    readonly amountSen?: number;
    readonly method?: "qr" | "transfer";
    readonly senderPersonId?: string;
    readonly requestId?: string;
  } = {},
) {
  const upload = await uploadPicture(client);
  return client.schema("api").rpc("send_proof", {
    request_id: options.requestId ?? rid(),
    pending_upload_id: upload.pendingUploadId,
    method: options.method ?? "qr",
    claimed_amount_sen: options.amountSen ?? 1500,
    targets: [...targets],
    sender_person_id: options.senderPersonId,
  });
}

/** Sends a proof and fails the test on a refusal; gives its ids. */
export async function sentProof(
  client: Client,
  targets: readonly ProofTarget[],
  options: Parameters<typeof sendProof>[2] = {},
): Promise<{ readonly proofId: string; readonly activityId: string }> {
  const data = must(await sendProof(client, targets, options)) as {
    proof_id: string;
    activity_id: string;
  };
  return { proofId: data.proof_id, activityId: data.activity_id };
}

/** The pay state of one booking, read straight from the database. */
export async function payState(
  bookingId: string,
): Promise<{ readonly state: string; readonly owedSen: number }> {
  const { Client: PgClient } = await import("pg");
  const db = new PgClient({
    connectionString:
      process.env.SUPABASE_DB_URL ??
      "postgresql://postgres:postgres@127.0.0.1:54422/postgres",
  });
  await db.connect();
  try {
    const result = await db.query<{ state: string; owed_sen: string }>(
      "select state, owed_sen from app.booking_pay_state($1)",
      [bookingId],
    );
    const row = result.rows[0];
    return { state: row?.state ?? "", owedSen: Number(row?.owed_sen ?? 0) };
  } finally {
    await db.end();
  }
}
