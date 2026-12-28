import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import {
  RECEIPT_INSTRUCTION,
  RECEIPT_MODEL,
  ReceiptFieldsSchema,
  type ReadableType,
  type ReceiptFields,
} from "./fields";

/** What the reader made of one picture. */
export type ReaderAnswer =
  | { readonly kind: "fields"; readonly fields: ReceiptFields }
  | { readonly kind: "unreadable" };

/**
 * Asks the Claude API to read one receipt picture (spec 0008, AC-42). One
 * call, no retries inside: the jobs queue does all retrying, and the 30
 * second limit keeps one job inside the route's time limit. A refusal, an
 * answer that does not fit the schema, or a picture that is not a receipt
 * is "unreadable" (AC-44): asking again would give the same answer. An API
 * error (rate limit, server error, timeout, connection) is thrown, so the
 * job fails and the queue tries again. Tests replace this function.
 */
export async function askReader(
  apiKey: string,
  picture: { readonly base64: string; readonly mediaType: ReadableType },
): Promise<ReaderAnswer> {
  const client = new Anthropic({ apiKey, maxRetries: 0, timeout: 30_000 });
  try {
    const message = await client.messages.parse({
      model: RECEIPT_MODEL,
      max_tokens: 1024,
      output_config: {
        effort: "low",
        format: zodOutputFormat(ReceiptFieldsSchema),
      },
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: picture.mediaType,
                data: picture.base64,
              },
            },
            { type: "text", text: RECEIPT_INSTRUCTION },
          ],
        },
      ],
    });
    const fields = message.parsed_output;
    return message.stop_reason === "refusal" ||
      fields === null ||
      fields === undefined ||
      !fields.is_receipt
      ? { kind: "unreadable" }
      : { kind: "fields", fields };
  } catch (error) {
    // An answer the SDK could not parse is not an outside failure.
    if (
      error instanceof Anthropic.AnthropicError &&
      !(error instanceof Anthropic.APIError)
    ) {
      return { kind: "unreadable" };
    }
    throw error;
  }
}
