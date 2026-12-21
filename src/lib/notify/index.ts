import "server-only";

/**
 * The one sender module. Every outgoing message leaves through here, and
 * only from the jobs route (a notice is a job row first, then a send).
 * Features never call Twilio directly. Feature 9 fills in the channels.
 */
export type Notice = {
  /** The receiving phone number in international form. */
  to: string;
  /** The approved WhatsApp template to use. */
  template: string;
  /** Values for the template, already in the receiving person's language. */
  values: Record<string, string>;
};

export async function sendWhatsApp(notice: Notice): Promise<never> {
  void notice;
  throw new Error("notify_not_configured");
}
