import { z } from "zod";

export const POSITIONS = [
  "keeper",
  "defender",
  "midfielder",
  "forward",
  "any",
] as const;

export const sendCodeSchema = z.object({
  country: z.string().regex(/^[A-Z]{2}$/),
  nationalNumber: z.string().min(1).max(30),
  channel: z.enum(["whatsapp", "sms"]).optional(),
  captchaToken: z.string().min(1).max(4096),
});

export const verifyCodeSchema = z.object({
  phone: z.string().regex(/^\+[1-9][0-9]{7,14}$/),
  code: z.string().regex(/^[0-9]{6}$/),
});

export const createCardSchema = z.object({
  requestId: z.uuid(),
  // The database tidies and checks the name (app.clean_display_name).
  displayName: z.string().min(1).max(120),
  favouritePosition: z.enum(POSITIONS),
});

export const startPhoneChangeSchema = z.object({
  country: z.string().regex(/^[A-Z]{2}$/),
  nationalNumber: z.string().min(1).max(30),
});

export const confirmPhoneChangeSchema = verifyCodeSchema;

export type StartPhoneChangeInput = z.infer<typeof startPhoneChangeSchema>;
export type ConfirmPhoneChangeInput = z.infer<typeof confirmPhoneChangeSchema>;
export type SendCodeInput = z.infer<typeof sendCodeSchema>;
export type VerifyCodeInput = z.infer<typeof verifyCodeSchema>;
export type CreateCardInput = z.infer<typeof createCardSchema>;
