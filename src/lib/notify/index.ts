import "server-only";
import { randomUUID } from "node:crypto";
import twilio from "twilio";
import { serverEnv } from "@/lib/env";
import { logger, maskPhone } from "@/lib/logger";
import { toNoticeFailure, type NoticeFailure } from "./failures";
import type { TemplateVariables } from "./templates";

/**
 * The one sender module. Every outgoing message leaves through here, and
 * only from the jobs route (a notice is a job row first, then a send).
 * Features never call Twilio directly (spec 0009).
 */
export type OutgoingMessage = {
  readonly noticeId: string;
  /** The receiving phone number, E.164. */
  readonly to: string;
  /** The approved Twilio Content template id (HX...). */
  readonly contentSid: string;
  readonly variables: TemplateVariables;
  /** Where Twilio reports delivery: /api/twilio/status?notice=<id>. */
  readonly statusCallback: string;
};

/** How a send went: Twilio's message id, or why it failed. */
export type SendResult =
  | { readonly ok: true; readonly sid: string; readonly faked: boolean }
  | ({ readonly ok: false } & NoticeFailure);

type NotifyMode = "log" | "allowlist" | "live";

/** True when this mode really sends to this number. Pure. */
export function sendsFor(
  mode: NotifyMode,
  allowlist: string | undefined,
  to: string,
): boolean {
  switch (mode) {
    case "log":
      return false;
    case "allowlist":
      return (allowlist ?? "")
        .split(",")
        .map((entry) => entry.trim())
        .includes(to);
    case "live":
      return true;
  }
}

/**
 * Sends one approved WhatsApp template (AC-18). In log mode, and in
 * allowlist mode for a number not on the list, nothing is sent and a fake id
 * log_<uuid> comes back. Never logs the number in full or the variables.
 */
export async function sendWhatsApp(
  message: OutgoingMessage,
): Promise<SendResult> {
  const env = serverEnv();

  if (!sendsFor(env.NOTIFY_MODE, env.NOTIFY_ALLOWLIST, message.to)) {
    logger.info("notify.send.faked", {
      notice_id: message.noticeId,
      mode: env.NOTIFY_MODE,
      to: maskPhone(message.to),
    });
    return { ok: true, sid: `log_${randomUUID()}`, faked: true };
  }

  const sid = env.TWILIO_ACCOUNT_SID;
  const token = env.TWILIO_AUTH_TOKEN;
  const from = env.TWILIO_WHATSAPP_FROM;
  if (sid === undefined || token === undefined || from === undefined) {
    // env.ts refuses this at start; kept so the types hold.
    return { ok: false, reason: "unknown", permanent: false };
  }

  try {
    const sent = await twilio(sid, token).messages.create({
      from: from.startsWith("whatsapp:") ? from : `whatsapp:${from}`,
      to: `whatsapp:${message.to}`,
      contentSid: message.contentSid,
      contentVariables: JSON.stringify(message.variables),
      statusCallback: message.statusCallback,
    });
    return { ok: true, sid: sent.sid, faked: false };
  } catch (error) {
    const failure = toNoticeFailure(error);
    logger.warn("notify.send.failed", {
      notice_id: message.noticeId,
      reason: failure.reason,
      permanent: failure.permanent,
    });
    return { ok: false, ...failure };
  }
}
