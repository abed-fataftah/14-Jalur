import { Client as PgClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, localParts } from "@/lib/game-time";
import {
  newPerson,
  newSignIn,
  newSignedInPerson,
  signIn,
  uniqueName,
  type Client,
} from "./accounts";
import { systemClient } from "./clients";
import {
  addCharge,
  charge,
  must,
  newClub,
  pay,
  randomPhone,
  recordPayment,
  rid,
} from "./fixtures";
import {
  sendProof,
  sentProof,
  uploadPicture,
  uploadStatement,
} from "./payments";

// Spec 0007, build step 5: the guard against a write that forgets to record.
// Every api write wrapper (every api function that takes a request_id) is
// called once through its real door, and must leave exactly one activity
// row under that request id, whose id the wrapper returns. A new wrapper
// that is missing from the list below fails the first test, so it can't skip
// recording silently. The rows written here are then checked for names and
// full phones (AC-15).

const KL = "Asia/Kuala_Lumpur";
const DB_URL =
  process.env.SUPABASE_DB_URL ??
  "postgresql://postgres:postgres@127.0.0.1:54422/postgres";

const system = systemClient();
const db = new PgClient({ connectionString: DB_URL });

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

/** Every api write wrapper. Each one records exactly one activity row. */
const RECORDED_WRAPPERS = [
  "add_field",
  "admin_add_booking",
  "admin_move_booking",
  "admin_remove_booking",
  "approve_proof",
  "book_spot",
  "cancel_game",
  "complete_sign_up",
  "create_game",
  "import_statement",
  "leave_game",
  "merge_people",
  "move_my_booking",
  "move_phone",
  "record_cash",
  "record_handover",
  "record_refund",
  "reject_proof",
  "remind_unpaid",
  "retry_notice",
  "admin_add_waiting",
  "admin_move_waiting",
  "admin_remove_waiting",
  "join_waitlist",
  "leave_waitlist",
  "save_waitlist_settings",
  // Cancel rules, no shows and credits (spec 0011).
  "save_cancel_settings",
  "mark_no_show",
  "clear_no_show",
  "let_off",
  "stop_game",
  "offer_spot",
  "withdraw_handover",
  "answer_handover",
  "system_answer_waitlist",
  "save_notice_settings",
  "save_payment_settings",
  "send_proof",
  "set_block_exempt",
  "set_helper_powers",
  "set_role",
  "stop_series",
  "system_add_charge",
  "system_record_payment",
  "system_reverse_charge",
  "system_reverse_payment",
  "system_set_owner",
  "undo_activity",
  "undo_merge",
  "update_game",
  "withdraw_proof",
] as const;

type RecordedWrapper = (typeof RECORDED_WRAPPERS)[number];

/** One call of a wrapper: the request id it sent and what it returned. */
type Call = { readonly requestId: string; readonly data: unknown };

type GameArgs = {
  readonly request_id: string;
  readonly field_id: string;
  readonly local_date: string;
  readonly local_start: string;
  readonly duration_minutes: number;
  readonly players_per_side: number;
  readonly formation: string;
  readonly player_limit: number;
  readonly price_sen: number;
  readonly positions_matter: boolean;
  readonly repeat_weekly: boolean;
  readonly keepers_open_hours: number;
};

/** The ids of the activity rows this file wrote, for the privacy check. */
const written: string[] = [];

function gameArgs(fieldId: string, weekly = false): GameArgs {
  return {
    request_id: rid(),
    field_id: fieldId,
    local_date: addDays(localParts(new Date(), KL).date, 3),
    local_start: "21:00",
    duration_minutes: 90,
    players_per_side: 7,
    formation: "2-3-1",
    player_limit: 14,
    price_sen: 1500,
    positions_matter: false,
    repeat_weekly: weekly,
    keepers_open_hours: 24,
  };
}

/** A club with a signed in owner and one field. */
async function clubWithOwner() {
  const clubId = await newClub();
  const owner = await newSignedInPerson(clubId, { role: "owner" });
  const field = must(
    await owner.client.schema("api").rpc("add_field", {
      request_id: rid(),
      name: `Field ${rid().slice(0, 8)}`,
    }),
  ) as { field_id: string };
  return { clubId, owner, fieldId: field.field_id };
}

/** A club, its owner and a game the owner made, with the args it used. */
async function clubWithGame(weekly = false) {
  const club = await clubWithOwner();
  const args = gameArgs(club.fieldId, weekly);
  const game = must(
    await club.owner.client.schema("api").rpc("create_game", args),
  ) as { game_id: string };
  return { ...club, args, gameId: game.game_id };
}

/** Books a spot as the client and gives the booking id. */
async function bookingOf(
  client: Client,
  gameId: string,
  slot: number,
): Promise<string> {
  const data = must(
    await client.schema("api").rpc("book_spot", {
      request_id: rid(),
      game_id: gameId,
      slot_no: slot,
    }),
  ) as { booking_id: string };
  return data.booking_id;
}

/** A game with one signed in player booked on spot 1. */
async function gameWithBooking() {
  const club = await clubWithGame();
  const player = await newSignedInPerson(club.clubId);
  const bookingId = await bookingOf(player.client, club.gameId, 1);
  return { ...club, player, bookingId };
}

/** A game with one booking whose kickoff was an hour ago (spec 0011). */
async function startedGameWithBooking() {
  const game = await gameWithBooking();
  must(
    await system
      .from("games")
      .update({ starts_at: new Date(Date.now() - 3_600_000).toISOString() })
      .eq("id", game.gameId),
  );
  return game;
}

/** Marks the booking as a no show that still owes, as the owner. */
async function markNoShow(owner: Client, bookingId: string): Promise<void> {
  must(
    await owner.schema("api").rpc("mark_no_show", {
      request_id: rid(),
      booking_id: bookingId,
      still_owes: true,
    }),
  );
}

/**
 * A game in a club that allows hand overs, a booked player, and a friend
 * the player offered the spot to (spec 0011, AC-25).
 */
async function gameWithHandover() {
  const game = await gameWithBooking();
  must(
    await system
      .from("clubs")
      .update({ hand_over_on: true })
      .eq("id", game.clubId),
  );
  const friend = await newSignedInPerson(game.clubId);
  const offered = must(
    await game.player.client.schema("api").rpc("offer_spot", {
      request_id: rid(),
      game_id: game.gameId,
      to_person_id: friend.personId,
    }),
  ) as { handover_id: string };
  return { ...game, friend, handoverId: offered.handover_id };
}

/** A game with every spot booked, so players can wait for it (spec 0010). */
async function fullGame() {
  const club = await clubWithGame();
  const spots = must(
    await system
      .from("spots")
      .select("slot_no")
      .eq("game_id", club.gameId)
      .eq("status", "open"),
  );
  // One statement at a time: every booking locks the same game.
  await spots.reduce(async (before, spot) => {
    await before;
    must(
      await club.owner.client.schema("api").rpc("admin_add_booking", {
        request_id: rid(),
        game_id: club.gameId,
        slot_no: spot.slot_no,
        walk_up_name: uniqueName("Full"),
      }),
    );
  }, Promise.resolve());
  return club;
}

/** A full game with two signed in players on its waitlist, in order. */
async function fullGameWithTwoWaiting() {
  const club = await fullGame();
  const join = async () => {
    const player = await newSignedInPerson(club.clubId);
    const joined = must(
      await player.client
        .schema("api")
        .rpc("join_waitlist", { request_id: rid(), game_id: club.gameId }),
    ) as { entry_id: string };
    return { ...player, entryId: joined.entry_id };
  };
  const first = await join();
  const second = await join();
  return { ...club, waiting: [first, second] as const };
}

/** Runs one call with a fresh request id and fails on any error. */
async function run(
  call: (requestId: string) => PromiseLike<{
    data: unknown;
    error: { message: string } | null;
  }>,
): Promise<Call> {
  const requestId = rid();
  const data = must(await call(requestId));
  return { requestId, data };
}

/** One scenario per wrapper: set up what it needs, then call it once. */
const SCENARIOS: Record<RecordedWrapper, () => Promise<Call>> = {
  add_field: async () => {
    const { owner } = await clubWithOwner();
    return run((request_id) =>
      owner.client
        .schema("api")
        .rpc("add_field", { request_id, name: uniqueName("Field") }),
    );
  },
  create_game: async () => {
    const { owner, fieldId } = await clubWithOwner();
    return run((request_id) =>
      owner.client
        .schema("api")
        .rpc("create_game", { ...gameArgs(fieldId), request_id }),
    );
  },
  update_game: async () => {
    const { owner, args, gameId } = await clubWithGame();
    return run((request_id) =>
      owner.client.schema("api").rpc("update_game", {
        ...args,
        request_id,
        game_id: gameId,
        expected_version: 1,
        apply_to: "this",
        price_sen: 1800,
      }),
    );
  },
  cancel_game: async () => {
    const { owner, gameId } = await clubWithGame();
    return run((request_id) =>
      owner.client.schema("api").rpc("cancel_game", {
        request_id,
        game_id: gameId,
        stop_series: false,
      }),
    );
  },
  stop_series: async () => {
    const { owner, gameId } = await clubWithGame(true);
    return run((request_id) =>
      owner.client
        .schema("api")
        .rpc("stop_series", { request_id, game_id: gameId }),
    );
  },
  book_spot: async () => {
    const { clubId, gameId } = await clubWithGame();
    const player = await newSignedInPerson(clubId);
    return run((request_id) =>
      player.client
        .schema("api")
        .rpc("book_spot", { request_id, game_id: gameId, slot_no: 3 }),
    );
  },
  move_my_booking: async () => {
    const { player, gameId } = await gameWithBooking();
    return run((request_id) =>
      player.client
        .schema("api")
        .rpc("move_my_booking", { request_id, game_id: gameId, slot_no: 2 }),
    );
  },
  leave_game: async () => {
    const { player, gameId } = await gameWithBooking();
    return run((request_id) =>
      player.client
        .schema("api")
        .rpc("leave_game", { request_id, game_id: gameId }),
    );
  },
  admin_add_booking: async () => {
    // The walk up path: the one write that takes a name and a full phone.
    const { owner, gameId } = await clubWithGame();
    return run((request_id) =>
      owner.client.schema("api").rpc("admin_add_booking", {
        request_id,
        game_id: gameId,
        slot_no: 4,
        walk_up_name: uniqueName("Walkup"),
        walk_up_phone: randomPhone(),
      }),
    );
  },
  admin_move_booking: async () => {
    const { owner, bookingId } = await gameWithBooking();
    return run((request_id) =>
      owner.client.schema("api").rpc("admin_move_booking", {
        request_id,
        booking_id: bookingId,
        slot_no: 5,
      }),
    );
  },
  admin_remove_booking: async () => {
    const { owner, bookingId } = await gameWithBooking();
    return run((request_id) =>
      owner.client
        .schema("api")
        .rpc("admin_remove_booking", { request_id, booking_id: bookingId }),
    );
  },
  undo_activity: async () => {
    const { owner, bookingId } = await gameWithBooking();
    const removed = must(
      await owner.client.schema("api").rpc("admin_remove_booking", {
        request_id: rid(),
        booking_id: bookingId,
      }),
    ) as { activity_id: string };
    written.push(removed.activity_id);
    return run((request_id) =>
      owner.client.schema("api").rpc("undo_activity", {
        request_id,
        activity_id: removed.activity_id,
      }),
    );
  },
  set_role: async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newPerson(clubId);
    return run((request_id) =>
      owner.client.schema("api").rpc("set_role", {
        request_id,
        member_id: player.memberId,
        role: "helper",
      }),
    );
  },
  set_helper_powers: async () => {
    const { clubId, owner } = await clubWithOwner();
    const helper = await newPerson(clubId, { role: "helper" });
    return run((request_id) =>
      owner.client.schema("api").rpc("set_helper_powers", {
        request_id,
        member_id: helper.memberId,
        powers: ["bookings", "cash"],
      }),
    );
  },
  move_phone: async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newPerson(clubId);
    return run((request_id) =>
      owner.client.schema("api").rpc("move_phone", {
        request_id,
        person_id: player.personId,
        phone: randomPhone(),
      }),
    );
  },
  merge_people: async () => {
    const { clubId, owner } = await clubWithOwner();
    const walkUp = await newPerson(clubId, { kind: "walk_up", phone: null });
    const real = await newSignedInPerson(clubId);
    return run((request_id) =>
      owner.client.schema("api").rpc("merge_people", {
        request_id,
        keep_person_id: walkUp.personId,
        merge_person_id: real.personId,
      }),
    );
  },
  undo_merge: async () => {
    const { clubId, owner } = await clubWithOwner();
    const walkUp = await newPerson(clubId, { kind: "walk_up", phone: null });
    const real = await newSignedInPerson(clubId);
    const merged = must(
      await owner.client.schema("api").rpc("merge_people", {
        request_id: rid(),
        keep_person_id: walkUp.personId,
        merge_person_id: real.personId,
      }),
    ) as { merge_id: string; activity_id: string };
    written.push(merged.activity_id);
    return run((request_id) =>
      owner.client
        .schema("api")
        .rpc("undo_merge", { request_id, merge_id: merged.merge_id }),
    );
  },
  complete_sign_up: async () => {
    // Sign up joins the seed club. Its member row stays: the record points
    // at it, and the seed checks count only the seed people.
    const { phone } = await newSignIn();
    const client = await signIn(phone);
    return run((request_id) =>
      client.schema("api").rpc("complete_sign_up", {
        request_id,
        display_name: uniqueName("Joiner"),
      }),
    );
  },
  system_set_owner: async () => {
    const clubId = await newClub();
    return run((request_id) =>
      system.schema("api").rpc("system_set_owner", {
        request_id,
        club_id: clubId,
        phone: randomPhone(),
        display_name: uniqueName("Boss"),
      }),
    );
  },
  system_add_charge: async () => {
    const clubId = await newClub();
    const player = await newPerson(clubId);
    return run((requestId) =>
      addCharge(clubId, player.personId, 700, { requestId }),
    );
  },
  system_record_payment: async () => {
    const clubId = await newClub();
    const player = await newPerson(clubId);
    const cashier = await newPerson(clubId, { role: "helper" });
    return run((requestId) =>
      recordPayment(clubId, player.personId, 700, {
        requestId,
        method: "cash",
        receivedByPersonId: cashier.personId,
      }),
    );
  },
  system_reverse_charge: async () => {
    const clubId = await newClub();
    const player = await newPerson(clubId);
    const { chargeId } = await charge(clubId, player.personId, 900);
    return run((request_id) =>
      system.schema("api").rpc("system_reverse_charge", {
        request_id,
        charge_id: chargeId,
        reason: "entered twice",
      }),
    );
  },
  system_reverse_payment: async () => {
    const clubId = await newClub();
    const player = await newPerson(clubId);
    const paymentId = await pay(clubId, player.personId, 900);
    return run((request_id) =>
      system.schema("api").rpc("system_reverse_payment", {
        request_id,
        payment_id: paymentId,
        reason: "wrong person",
      }),
    );
  },
  send_proof: async () => {
    const { player, bookingId } = await gameWithBooking();
    const requestId = rid();
    const data = must(
      await sendProof(
        player.client,
        [{ kind: "booking", booking_id: bookingId }],
        {
          requestId,
        },
      ),
    );
    return { requestId, data };
  },
  withdraw_proof: async () => {
    const { player, bookingId } = await gameWithBooking();
    const { proofId } = await sentProof(player.client, [
      { kind: "booking", booking_id: bookingId },
    ]);
    return run((request_id) =>
      player.client
        .schema("api")
        .rpc("withdraw_proof", { request_id, proof_id: proofId, version: 1 }),
    );
  },
  approve_proof: async () => {
    const { owner, player, bookingId } = await gameWithBooking();
    const { proofId } = await sentProof(player.client, [
      { kind: "booking", booking_id: bookingId },
    ]);
    return run((request_id) =>
      owner.client.schema("api").rpc("approve_proof", {
        request_id,
        proof_id: proofId,
        version: 1,
        amount_sen: 1500,
      }),
    );
  },
  reject_proof: async () => {
    const { owner, player, bookingId } = await gameWithBooking();
    const { proofId } = await sentProof(player.client, [
      { kind: "booking", booking_id: bookingId },
    ]);
    return run((request_id) =>
      owner.client.schema("api").rpc("reject_proof", {
        request_id,
        proof_id: proofId,
        version: 1,
        reason: "unreadable",
      }),
    );
  },
  record_cash: async () => {
    const { owner, player, bookingId } = await gameWithBooking();
    return run((request_id) =>
      owner.client.schema("api").rpc("record_cash", {
        request_id,
        payer_person_id: player.personId,
        amount_sen: 1500,
        booking_id: bookingId,
      }),
    );
  },
  record_handover: async () => {
    const { clubId, owner } = await clubWithOwner();
    const helper = await newPerson(clubId, { role: "helper" });
    const player = await newPerson(clubId);
    await db.query(
      "insert into public.helper_powers (club_id, member_id, power) values ($1, $2, 'cash')",
      [clubId, helper.memberId],
    );
    await recordPayment(clubId, player.personId, 700, {
      method: "cash",
      receivedByPersonId: helper.personId,
    });
    return run((request_id) =>
      owner.client.schema("api").rpc("record_handover", {
        request_id,
        from_person_id: helper.personId,
        amount_sen: 700,
      }),
    );
  },
  record_refund: async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newPerson(clubId);
    await recordPayment(clubId, player.personId, 1200);
    return run((request_id) =>
      owner.client.schema("api").rpc("record_refund", {
        request_id,
        payer_person_id: player.personId,
        method: "transfer",
        amount_sen: 1200,
      }),
    );
  },
  save_payment_settings: async () => {
    const { owner } = await clubWithOwner();
    const qr = await uploadPicture(owner.client, "club_qr");
    return run((request_id) =>
      owner.client.schema("api").rpc("save_payment_settings", {
        request_id,
        payee_names: ["14 JALUR FC"],
        bank_name: "Maybank",
        bank_account_no: "5140 1234 5678",
        bank_account_holder: "14 Jalur FC",
        qr_pending_upload_id: qr.pendingUploadId,
      }),
    );
  },
  import_statement: async () => {
    const { owner } = await clubWithOwner();
    const file = await uploadStatement(owner.client);
    return run((request_id) =>
      owner.client.schema("api").rpc("import_statement", {
        request_id,
        pending_upload_id: file.pendingUploadId,
        bank: "maybank",
        lines: [
          {
            line_no: 2,
            posted_at: "2026-12-01T10:00:00+08:00",
            amount_sen: 1500,
            reference: "IBG123",
            description: "Transfer from Ali",
            balance_sen: null,
          },
        ],
      }),
    );
  },
  set_block_exempt: async () => {
    const { clubId, owner } = await clubWithOwner();
    const player = await newPerson(clubId);
    return run((request_id) =>
      owner.client.schema("api").rpc("set_block_exempt", {
        request_id,
        person_id: player.personId,
        on: true,
        note: "Pays at the end of the month",
      }),
    );
  },
  retry_notice: async () => {
    const { owner, bookingId } = await gameWithBooking();
    const failed = await db.query<{ id: string }>(
      `update public.notices
          set whatsapp_status = 'failed', failure_reason = 'unknown'
        where booking_id = $1 and kind = 'booking_received'
        returning id`,
      [bookingId],
    );
    const noticeId = failed.rows[0]?.id;
    if (noticeId === undefined) {
      throw new Error("no booking_received notice to retry");
    }
    return run((request_id) =>
      owner.client
        .schema("api")
        .rpc("retry_notice", { request_id, notice_id: noticeId }),
    );
  },
  remind_unpaid: async () => {
    const { owner, gameId } = await gameWithBooking();
    return run((request_id) =>
      owner.client
        .schema("api")
        .rpc("remind_unpaid", { request_id, game_id: gameId }),
    );
  },
  save_notice_settings: async () => {
    const { owner } = await clubWithOwner();
    return run((request_id) =>
      owner.client.schema("api").rpc("save_notice_settings", {
        request_id,
        game_reminder_hours: 12,
        chase_every_days: 3,
        quiet_start: "23:00",
        quiet_end: "07:00",
      }),
    );
  },
  join_waitlist: async () => {
    const { gameId, clubId } = await fullGame();
    const player = await newSignedInPerson(clubId);
    return run((request_id) =>
      player.client
        .schema("api")
        .rpc("join_waitlist", { request_id, game_id: gameId }),
    );
  },
  leave_waitlist: async () => {
    const { gameId, waiting } = await fullGameWithTwoWaiting();
    return run((request_id) =>
      waiting[0].client
        .schema("api")
        .rpc("leave_waitlist", { request_id, game_id: gameId }),
    );
  },
  admin_add_waiting: async () => {
    const { owner, gameId } = await fullGame();
    return run((request_id) =>
      owner.client.schema("api").rpc("admin_add_waiting", {
        request_id,
        game_id: gameId,
        walk_up_name: uniqueName("Walkup"),
        walk_up_phone: randomPhone(),
      }),
    );
  },
  admin_move_waiting: async () => {
    const { owner, waiting } = await fullGameWithTwoWaiting();
    return run((request_id) =>
      owner.client.schema("api").rpc("admin_move_waiting", {
        request_id,
        entry_id: waiting[1].entryId,
        before_entry_id: waiting[0].entryId,
      }),
    );
  },
  admin_remove_waiting: async () => {
    const { owner, waiting } = await fullGameWithTwoWaiting();
    return run((request_id) =>
      owner.client.schema("api").rpc("admin_remove_waiting", {
        request_id,
        entry_id: waiting[0].entryId,
      }),
    );
  },
  save_waitlist_settings: async () => {
    const { owner } = await clubWithOwner();
    return run((request_id) =>
      owner.client.schema("api").rpc("save_waitlist_settings", {
        request_id,
        offer_minutes: 30,
        rush_hours: 4,
      }),
    );
  },
  mark_no_show: async () => {
    const { owner, bookingId } = await startedGameWithBooking();
    return run((request_id) =>
      owner.client.schema("api").rpc("mark_no_show", {
        request_id,
        booking_id: bookingId,
        still_owes: true,
      }),
    );
  },
  clear_no_show: async () => {
    const { owner, bookingId } = await startedGameWithBooking();
    await markNoShow(owner.client, bookingId);
    return run((request_id) =>
      owner.client.schema("api").rpc("clear_no_show", {
        request_id,
        booking_id: bookingId,
      }),
    );
  },
  let_off: async () => {
    const { owner, bookingId } = await startedGameWithBooking();
    await markNoShow(owner.client, bookingId);
    return run((request_id) =>
      owner.client.schema("api").rpc("let_off", {
        request_id,
        booking_id: bookingId,
        reason: "Family emergency",
      }),
    );
  },
  stop_game: async () => {
    const { owner, gameId } = await startedGameWithBooking();
    const { version } = must(
      await system.from("games").select("version").eq("id", gameId).single(),
    );
    return run((request_id) =>
      owner.client.schema("api").rpc("stop_game", {
        request_id,
        game_id: gameId,
        expected_version: version,
        price_sen: 500,
      }),
    );
  },
  offer_spot: async () => {
    const game = await gameWithBooking();
    must(
      await system
        .from("clubs")
        .update({ hand_over_on: true })
        .eq("id", game.clubId),
    );
    const friend = await newSignedInPerson(game.clubId);
    return run((request_id) =>
      game.player.client.schema("api").rpc("offer_spot", {
        request_id,
        game_id: game.gameId,
        to_person_id: friend.personId,
      }),
    );
  },
  withdraw_handover: async () => {
    const { player, handoverId } = await gameWithHandover();
    return run((request_id) =>
      player.client.schema("api").rpc("withdraw_handover", {
        request_id,
        handover_id: handoverId,
      }),
    );
  },
  answer_handover: async () => {
    const { friend, handoverId } = await gameWithHandover();
    return run((request_id) =>
      friend.client.schema("api").rpc("answer_handover", {
        request_id,
        handover_id: handoverId,
        accept: true,
      }),
    );
  },
  save_cancel_settings: async () => {
    const { owner } = await clubWithOwner();
    return run((request_id) =>
      owner.client.schema("api").rpc("save_cancel_settings", {
        request_id,
        cancel_hours: 12,
        late_rule: "part",
        late_part_percent: 40,
        hand_over_on: true,
      }),
    );
  },
  system_answer_waitlist: async () => {
    // "No, pass" in WhatsApp. The answer goes back to Twilio, not to a
    // screen, so it carries no activity id; the row itself is still checked.
    const { waiting } = await fullGameWithTwoWaiting();
    const phone = must(
      await system
        .from("people")
        .select("phone")
        .eq("id", waiting[0].personId)
        .single(),
    ).phone;
    return run((request_id) =>
      system.schema("api").rpc("system_answer_waitlist", {
        request_id,
        phone: phone ?? "",
        answer: "no",
        entry_id: waiting[0].entryId,
      }),
    );
  },
};

/** The activity rows written under a request id. */
async function rowsOf(requestId: string) {
  const result = await db.query<{ id: string }>(
    "select id from public.activity where request_id = $1",
    [requestId],
  );
  return result.rows;
}

describe("every api write records itself (AC-1)", () => {
  it("lists every api function that takes a request id, and no other", async () => {
    const result = await db.query<{ name: string }>(
      `select distinct p.proname as name
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'api'
          and 'request_id' = any (p.proargnames)
        order by 1`,
    );

    expect(result.rows.map((row) => row.name)).toEqual(
      [...RECORDED_WRAPPERS].toSorted(),
    );
  });

  it.each(RECORDED_WRAPPERS)(
    "api.%s writes exactly one activity row and returns its id",
    async (wrapper) => {
      const { requestId, data } = await SCENARIOS[wrapper]();

      const rows = await rowsOf(requestId);

      // An undo returns its own row as undo_activity_id; its activity_id is
      // the row it undid (spec 0007, API surface).
      const key =
        wrapper === "undo_activity" ? "undo_activity_id" : "activity_id";
      expect(rows).toHaveLength(1);
      // An answer to Twilio carries no activity id (spec 0010, API surface).
      if (wrapper !== "system_answer_waitlist") {
        expect((data as Record<string, unknown>)[key]).toBe(rows[0]?.id);
      }
      written.push(rows[0]?.id ?? "");
    },
  );

  it("app.open_series_games writes one game_opened row per game it opens", async () => {
    const { gameId } = await clubWithGame(true);
    must(
      await system
        .from("games")
        .update({
          starts_at: new Date(Date.now() - 21 * 86_400_000).toISOString(),
        })
        .eq("id", gameId),
    );
    const series = must(
      await system.from("games").select("series_id").eq("id", gameId).single(),
    );

    await db.query("select app.open_series_games()");

    const opened = must(
      await system
        .from("games")
        .select("id")
        .eq("series_id", series.series_id ?? "")
        .neq("id", gameId),
    );
    expect(opened).toHaveLength(1);
    const rows = await db.query<{ id: string; actor_kind: string }>(
      "select id, actor_kind from public.activity where game_id = $1 and action = 'game_opened'",
      [opened[0]?.id],
    );
    expect(rows.rows).toEqual([
      { id: expect.any(String), actor_kind: "system" },
    ]);
    written.push(rows.rows[0]?.id ?? "");
  });
});

/** Every key anywhere inside a json value. */
function keysOf(value: unknown): readonly string[] {
  if (Array.isArray(value)) {
    return value.flatMap(keysOf);
  }
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([key, inner]) => [
      key,
      ...keysOf(inner),
    ]);
  }
  return [];
}

/** Every string anywhere inside a json value. */
function stringsOf(value: unknown): readonly string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(stringsOf);
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap(stringsOf);
  }
  return [];
}

describe("the record holds no names or full phones (AC-15)", () => {
  it("keeps every before and after free of names, phones and file paths", async () => {
    expect(written.length).toBeGreaterThanOrEqual(RECORDED_WRAPPERS.length);

    const result = await db.query<{
      id: string;
      before: unknown;
      after: unknown;
      names: (string | null)[];
      phones: (string | null)[];
    }>(
      `select a.id, a.before, a.after,
              array(
                select n from (
                  select pe.full_name as n from public.people pe
                   where pe.id in (select ap.person_id from public.activity_people ap
                                    where ap.activity_id = a.id)
                      or pe.id = a.actor_person_id
                  union
                  select cm.display_name from public.club_members cm
                   where cm.club_id = a.club_id
                     and (cm.person_id in (select ap.person_id from public.activity_people ap
                                            where ap.activity_id = a.id)
                          or cm.person_id = a.actor_person_id)
                ) names
              ) as names,
              array(
                select pe.phone from public.people pe
                 where pe.phone is not null
                   and (pe.id in (select ap.person_id from public.activity_people ap
                                   where ap.activity_id = a.id)
                        or pe.id = a.actor_person_id)
              ) as phones
         from public.activity a
        where a.id = any ($1::uuid[])`,
      [written],
    );
    expect(result.rows).toHaveLength(new Set(written).size);

    for (const row of result.rows) {
      const shapes = [row.before, row.after];
      const keys = shapes.flatMap(keysOf);
      const values = shapes.flatMap(stringsOf);
      const text = JSON.stringify(shapes);

      expect(
        keys.filter((key) => /name|phone|path|file|url/.test(key)),
      ).toEqual([]);
      expect(values.filter((value) => /^\+?[0-9]{5,}$/.test(value))).toEqual(
        [],
      );
      for (const name of row.names) {
        expect(name === null || !text.includes(name)).toBe(true);
      }
      for (const phone of row.phones) {
        expect(phone === null || !text.includes(phone.slice(1))).toBe(true);
      }
    }
  });
});
