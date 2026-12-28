import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Private file storage (spec 0001, Files). The database decides who may see
 * or write an object first; these helpers only make the short lived links
 * and remove objects, always through the Storage API with the secret key.
 */

/** The private buckets the app writes. */
export type Bucket = "receipts" | "club-assets" | "statements";

/** How long a link to see a file lasts: 5 minutes. */
export const SIGNED_READ_SECONDS = 300;

/** Where the browser sends a file: the path and the one time token for it. */
export type SignedUpload = {
  readonly bucket: Bucket;
  readonly path: string;
  readonly token: string;
};

/** A one time upload link for a path the database made. Throws on failure. */
export async function signedUpload(
  bucket: Bucket,
  path: string,
): Promise<SignedUpload> {
  const { data, error } = await createSupabaseAdminClient()
    .storage.from(bucket)
    .createSignedUploadUrl(path);
  if (error || data === null) {
    throw new Error(`storage.signed_upload_failed: ${error?.message ?? ""}`);
  }
  return { bucket, path: data.path, token: data.token };
}

/** A 5 minute link to see one object, or undefined when it can not be made. */
export async function signedReadUrl(
  bucket: Bucket,
  path: string,
  options: { readonly download?: string } = {},
): Promise<string | undefined> {
  const { data, error } = await createSupabaseAdminClient()
    .storage.from(bucket)
    .createSignedUrl(
      path,
      SIGNED_READ_SECONDS,
      options.download === undefined
        ? undefined
        : { download: options.download },
    );
  return error || data === null ? undefined : data.signedUrl;
}

/** 5 minute links for many objects of one bucket, by path. Missing ones are left out. */
export async function signedReadUrls(
  bucket: Bucket,
  paths: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (paths.length === 0) {
    return new Map();
  }
  const { data, error } = await createSupabaseAdminClient()
    .storage.from(bucket)
    .createSignedUrls([...paths], SIGNED_READ_SECONDS);
  if (error || data === null) {
    return new Map();
  }
  return new Map(
    data.flatMap((item): (readonly [string, string])[] => {
      const { path, signedUrl } = item;
      return path === null || item.error !== null || !signedUrl
        ? []
        : [[path, signedUrl]];
    }),
  );
}

/** Removes one object. A failure is left for the daily clean up, never thrown. */
export async function removeObject(
  bucket: Bucket,
  path: string,
): Promise<boolean> {
  const { error } = await createSupabaseAdminClient()
    .storage.from(bucket)
    .remove([path]);
  return error === null;
}
