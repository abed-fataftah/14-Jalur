import { z } from "zod";
import { POWERS } from "@/lib/auth/roles";

export const setRoleSchema = z.object({
  requestId: z.uuid(),
  memberId: z.uuid(),
  role: z.enum(["player", "helper"]),
});

export const setHelperPowersSchema = z.object({
  requestId: z.uuid(),
  memberId: z.uuid(),
  powers: z.array(z.enum(POWERS)).max(POWERS.length),
});

export const movePhoneSchema = z.object({
  requestId: z.uuid(),
  memberId: z.uuid(),
  personId: z.uuid(),
  country: z.string().regex(/^[A-Z]{2}$/),
  nationalNumber: z.string().min(1).max(30),
});

export type MovePhoneInput = z.infer<typeof movePhoneSchema>;
export type SetRoleInput = z.infer<typeof setRoleSchema>;
export type SetHelperPowersInput = z.infer<typeof setHelperPowersSchema>;
