import { createTranslator } from "next-intl";
import { z } from "zod";
import messages from "../../../messages/en.json" with { type: "json" };

/** What api.system_auto_reply decides for an incoming message (spec 0009, AC-22). */
export const autoReplySchema = z.discriminatedUnion("reply", [
  z.object({ reply: z.literal(false) }),
  z.object({
    reply: z.literal(true),
    known: z.boolean(),
    locale: z.string().min(2),
    owner_name: z.string().nullish(),
    owner_phone: z.string().nullish(),
  }),
]);

export type AutoReply = z.infer<typeof autoReplySchema>;

/**
 * The automatic reply's text, or undefined when no reply is due. A known
 * member also gets the owner's name and number; anyone else, or a club with
 * no owner set, gets the general text with no personal details. Pure.
 */
export function autoReplyText(reply: AutoReply): string | undefined {
  if (!reply.reply) {
    return undefined;
  }
  // English is the only language in this slice (design.md, Languages).
  const t = createTranslator({
    locale: "en",
    messages,
    namespace: "notify.autoReply",
  });
  const ownerName = reply.owner_name ?? undefined;
  const ownerPhone = reply.owner_phone ?? undefined;
  if (!reply.known || ownerName === undefined || ownerPhone === undefined) {
    return t("unknown");
  }
  return t("known", { ownerName, ownerPhone });
}
