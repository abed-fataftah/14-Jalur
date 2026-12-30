import { beforeEach, describe, expect, it, vi } from "vitest";

// Spec 0011 AC-22, AC-23: recording a refund on a player's money page. The
// database is the boundary, so the Supabase client, the caller, the page
// cache, storage and the event log are mocked. What is checked is the
// action's own work: Zod first (a helper may only be named on a cash
// refund), a visitor stopped before the wrapper, the arguments it sends, the
// money pages refreshed, and each refusal turned into its named error.

const rpc = vi.fn();
const getCaller = vi.fn();
const revalidatePath = vi.fn();
const trackEvent = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/auth/caller", () => ({ getCaller }));
vi.mock("@/lib/track", () => ({ trackEvent }));
vi.mock("@/lib/storage", () => ({
  removeObject: vi.fn(),
  signedUpload: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc }),
}));

const { recordRefund } = await import("@/features/payments/actions");

const REQUEST_ID = "00000000-0000-4000-8000-000000000001";
const PAYER_ID = "00000000-0000-4000-8000-0000000000c1";
const HELPER_ID = "00000000-0000-4000-8000-0000000000c2";
const PAYMENT_ID = "00000000-0000-4000-8000-0000000000f1";
const ACTIVITY_ID = "00000000-0000-4000-8000-0000000000a9";

const TRANSFER = {
  requestId: REQUEST_ID,
  payerPersonId: PAYER_ID,
  method: "transfer" as const,
  amountSen: 1500,
};

function refused(name: string) {
  return { data: null, error: { code: "P0001", message: name } };
}

beforeEach(() => {
  vi.clearAllMocks();
  getCaller.mockResolvedValue({ kind: "person", personId: HELPER_ID });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("recordRefund (AC-22, AC-23)", () => {
  it("records a transfer refund and gives what credit is left", async () => {
    rpc.mockResolvedValue({
      data: {
        payment_id: PAYMENT_ID,
        credit_sen: "500",
        refundable_sen: 300,
        activity_id: ACTIVITY_ID,
      },
      error: null,
    });

    const result = await recordRefund({ ...TRANSFER, note: "  Bank in  " });

    expect(result).toEqual({
      ok: true,
      data: {
        paymentId: PAYMENT_ID,
        creditSen: 500,
        refundableSen: 300,
        activityId: ACTIVITY_ID,
      },
    });
    expect(rpc).toHaveBeenCalledWith("record_refund", {
      request_id: REQUEST_ID,
      payer_person_id: PAYER_ID,
      method: "transfer",
      amount_sen: 1500,
      paid_by_person_id: undefined,
      note: "Bank in",
    });
    expect(trackEvent).toHaveBeenCalledWith("refund_recorded", {
      method: "transfer",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("names who handed cash back on a cash refund", async () => {
    rpc.mockResolvedValue({
      data: {
        payment_id: PAYMENT_ID,
        credit_sen: 0,
        refundable_sen: 0,
        activity_id: ACTIVITY_ID,
      },
      error: null,
    });

    await recordRefund({
      ...TRANSFER,
      method: "cash",
      paidByPersonId: HELPER_ID,
    });

    expect(rpc).toHaveBeenCalledWith(
      "record_refund",
      expect.objectContaining({ method: "cash", paid_by_person_id: HELPER_ID }),
    );
  });

  it("refuses a helper named on a transfer refund", async () => {
    const result = await recordRefund({
      ...TRANSFER,
      paidByPersonId: HELPER_ID,
    });

    expect(result).toMatchObject({ ok: false, error: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses 0 sen and a note over 200 characters", async () => {
    const none = await recordRefund({ ...TRANSFER, amountSen: 0 });
    const long = await recordRefund({ ...TRANSFER, note: "a".repeat(201) });

    expect(none).toMatchObject({ ok: false, error: "invalid_input" });
    expect(long).toMatchObject({ ok: false, error: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("stops a visitor before the wrapper", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    const result = await recordRefund(TRANSFER);

    expect(result).toMatchObject({ ok: false, error: "not_signed_in" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    "not_enough_credit",
    "more_than_held",
    "own_payment_not_allowed",
    "not_allowed",
  ] as const)("passes %s on and refreshes nothing", async (name) => {
    rpc.mockResolvedValue(refused(name));

    const result = await recordRefund(TRANSFER);

    expect(result).toMatchObject({ ok: false, error: name });
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(trackEvent).not.toHaveBeenCalled();
  });
});
