import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Database } from "@/lib/database.types";
import { serverEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  MAX_READ_BYTES,
  READABLE_TYPES,
  RECEIPT_MODEL,
  toReadingFields,
  type ReadableType,
} from "./fields";
import { askReader } from "./reader";

type Job = Database["public"]["Tables"]["jobs"]["Row"];

const sourceSchema = z.object({
  path: z.string().min(1),
  reading_status: z.enum(["pending", "read", "failed"]),
});

const savedSchema = z.object({
  status: z.enum(["read", "failed"]),
  saved: z.boolean(),
});

function isReadable(type: string): type is ReadableType {
  return (READABLE_TYPES as readonly string[]).includes(type);
}

/**
 * The name of what went wrong, without its message: the only thing about
 * an error the job logs or stores (AC-52).
 */
function errorClass(error: unknown): string {
  return error instanceof Error ? error.constructor.name : "unknown_error";
}

/** Saves the reading through the system wrapper. Throws on failure. */
async function save(
  proofId: string,
  fields: Record<string, string | number | null>,
): Promise<"read" | "failed"> {
  const { data, error } = await createSupabaseAdminClient()
    .schema("api")
    .rpc("system_save_reading", {
      proof_id: proofId,
      fields,
      model: RECEIPT_MODEL,
    });
  if (error) {
    throw new Error(`save_reading_failed: ${error.code ?? ""}`);
  }
  return savedSchema.parse(data).status;
}

/**
 * The read_receipt job (spec 0008, AC-41 to AC-44, AC-52): downloads the
 * stored picture, keeps the SHA-256 of its bytes, asks the reader and
 * saves what it found. A picture of the wrong kind or size, or an answer
 * that is not a receipt, saves "failed" at once. An outside failure, a
 * missing key included, throws so the queue tries again; after the last
 * try the database marks the reading failed. Logs only the proof id, the
 * reading status and the error class: never the picture, its link, the
 * model's reply or the key.
 */
export async function runReadReceipt(job: Job): Promise<void> {
  const proofId = job.record_id;
  if (proofId === null) {
    throw new Error("job_without_record");
  }
  const admin = createSupabaseAdminClient();

  const { data: sourceData, error: sourceError } = await admin
    .schema("api")
    .rpc("system_reading_source", { proof_id: proofId });
  if (sourceError) {
    throw new Error(`reading_source_failed: ${sourceError.code ?? ""}`);
  }
  const source = sourceSchema.parse(sourceData);
  if (source.reading_status !== "pending") {
    logger.info("receipts.read.skipped", {
      proof_id: proofId,
      status: source.reading_status,
    });
    return;
  }

  const { data: blob, error: downloadError } = await admin.storage
    .from("receipts")
    .download(source.path);
  if (downloadError || blob === null) {
    throw new Error("storage_download_failed");
  }
  const bytes = Buffer.from(await blob.arrayBuffer());
  const storedHash = createHash("sha256").update(bytes).digest("hex");
  const mediaType = blob.type.split(";")[0]?.trim().toLowerCase() ?? "";

  if (!isReadable(mediaType) || bytes.byteLength >= MAX_READ_BYTES) {
    const status = await save(proofId, {
      status: "failed",
      stored_hash: storedHash,
    });
    logger.info("receipts.read.saved", { proof_id: proofId, status });
    return;
  }

  const apiKey = serverEnv().ANTHROPIC_API_KEY;
  if (apiKey === undefined) {
    logger.error("receipts.read.no_api_key", {
      proof_id: proofId,
      hint: "ANTHROPIC_API_KEY is not set, so receipts can not be read",
    });
    throw new Error("anthropic_key_missing");
  }

  const answer = await askReader(apiKey, {
    base64: bytes.toString("base64"),
    mediaType,
  }).catch((error: unknown) => {
    const name = errorClass(error);
    logger.warn("receipts.read.api_failed", {
      proof_id: proofId,
      error: name,
    });
    throw new Error(name);
  });

  const status = await save(
    proofId,
    answer.kind === "fields"
      ? { ...toReadingFields(answer.fields), stored_hash: storedHash }
      : { status: "failed", stored_hash: storedHash },
  );
  logger.info("receipts.read.saved", { proof_id: proofId, status });
}
