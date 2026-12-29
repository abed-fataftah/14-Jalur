import { describe, expect, it, vi } from "vitest";
import type { ActivityEntry } from "@/features/activity/queries";
import type { ActivityChange } from "@/features/activity/schemas";

// Spec 0007, AC-10: a refusal sentence names the spot the undo wanted and
// the player ("Spot 4 is taken now. Place them by hand from the pitch.").
// undoContextOf picks them from the row: the spot a removal ended on, or
// the spot a move came from. Every other row has none.

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/features/activity/actions", () => ({ undoActivity: vi.fn() }));

const { undoContextOf } =
  await import("@/features/activity/components/undo-confirm");

function entry(
  change: ActivityChange | undefined,
  options: { readonly name?: string } = { name: "Ali" },
): ActivityEntry {
  const name = options.name;
  return {
    id: "e1",
    createdAt: "2026-12-26T10:00:00+00:00",
    action: change?.action ?? "booking_ended",
    area: "bookings",
    actor: { kind: "person", name: "Owner" },
    game: undefined,
    people: [{ personId: "p1", name, last4: undefined }],
    change,
    reason: undefined,
    undone: undefined,
    imported: false,
    canUndo: true,
    needsReason: false,
  };
}

describe("undoContextOf (AC-10)", () => {
  it("gives a removal's spot and the removed player", () => {
    expect(
      undoContextOf(
        entry({ action: "booking_ended", slotNo: 4, status: "removed" }),
      ),
    ).toEqual({ slotNo: 4, name: "Ali" });
  });

  it("gives a move's old spot, where the undo puts them back", () => {
    expect(
      undoContextOf(entry({ action: "booking_moved", fromSlot: 4, toSlot: 7 })),
    ).toEqual({ slotNo: 4, name: "Ali" });
  });

  it("gives nothing for a removal that kept no spot", () => {
    expect(
      undoContextOf(
        entry({
          action: "booking_ended",
          slotNo: undefined,
          status: "removed",
        }),
      ),
    ).toBeUndefined();
  });

  it("gives nothing when the player's name can't be read", () => {
    expect(
      undoContextOf(
        entry({ action: "booking_ended", slotNo: 4, status: "removed" }, {}),
      ),
    ).toBeUndefined();
  });

  it("gives nothing for a row that can't be shown", () => {
    expect(undoContextOf(entry(undefined))).toBeUndefined();
  });

  it.each<ActivityChange>([
    {
      action: "booking_placed",
      slotNo: 2,
      walkUpCreated: false,
      fromWaitlist: false,
    },
    {
      action: "booking_swapped",
      slotNo: 3,
      otherSlotNo: 8,
      otherPersonId: "p2",
    },
    { action: "role_changed", role: "helper" },
    { action: "undo", original: undefined },
  ])("gives nothing for $action", (change) => {
    expect(undoContextOf(entry(change))).toBeUndefined();
  });
});
