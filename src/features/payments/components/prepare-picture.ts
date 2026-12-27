"use client";

import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { startUpload } from "../actions";

/** The longest side of the stored copy, in pixels (AC-3). */
const LONGEST_SIDE = 1600;
const QUALITY = 0.85;

/** A picture ready to upload: the shrunk copy and the fingerprint of the original. */
export type PreparedPicture = {
  readonly blob: Blob;
  readonly ext: "jpg" | "webp";
  readonly fingerprint: string;
  /** A local link for the preview. Revoke it when the picture is replaced. */
  readonly previewUrl: string;
};

function hex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function toBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, QUALITY));
}

/**
 * Works out the SHA-256 of the original picture, then shrinks it so the
 * longest side is about 1600 pixels, as WebP where the browser can write it,
 * else JPEG (spec 0001, Files; spec 0008, AC-3). Undefined when the browser
 * can not open the picture (a PDF, or HEIC on most browsers).
 */
export async function preparePicture(
  file: File,
): Promise<PreparedPicture | undefined> {
  if (file.type === "application/pdf") {
    return undefined;
  }
  try {
    const bytes = await file.arrayBuffer();
    const fingerprint = hex(await crypto.subtle.digest("SHA-256", bytes));
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(
      1,
      LONGEST_SIDE / Math.max(bitmap.width, bitmap.height),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (context === null) {
      return undefined;
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();

    const webp = await toBlob(canvas, "image/webp");
    const blob =
      webp !== null && webp.type === "image/webp"
        ? webp
        : await toBlob(canvas, "image/jpeg");
    if (blob === null) {
      return undefined;
    }
    return {
      blob,
      ext: blob.type === "image/webp" ? "webp" : "jpg",
      fingerprint,
      previewUrl: URL.createObjectURL(blob),
    };
  } catch {
    return undefined;
  }
}

/** How an upload ended: the pending upload to record, or the step that failed. */
export type UploadOutcome =
  | { readonly ok: true; readonly pendingUploadId: string }
  | {
      readonly ok: false;
      readonly step: "start" | "upload";
      readonly error: string;
    };

/**
 * The browser half of the two step upload (spec 0001): asks for a path and
 * a one time link, then sends the shrunk picture straight to the private
 * bucket. The picture is recorded only by the next action.
 */
export async function uploadPicture(
  picture: PreparedPicture,
  purpose: "receipt" | "club_qr",
): Promise<UploadOutcome> {
  const started = await startUpload({
    purpose,
    fingerprint: picture.fingerprint,
    ext: picture.ext,
  });
  if (!started.ok) {
    return { ok: false, step: "start", error: started.error };
  }
  const { error } = await createSupabaseBrowserClient()
    .storage.from(started.data.bucket)
    .uploadToSignedUrl(started.data.path, started.data.token, picture.blob, {
      contentType: picture.blob.type,
    });
  return error
    ? { ok: false, step: "upload", error: "upload_failed" }
    : { ok: true, pendingUploadId: started.data.pendingUploadId };
}
