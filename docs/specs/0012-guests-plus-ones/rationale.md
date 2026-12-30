# 0012. Guests and plus ones: rationale

## Context

Players often book for friends who have no account ("me plus two"). Today only an admin can put a friend on the pitch, as a walk up, and the friend's charge then lands on the walk up's own balance, where nobody will pay it. The owner chases the player who brought them by hand.

Most of the ground is already laid. Spec 0002 made a guest a `people` row with a responsible person, so `app.payer_for` sends their charges to the host. Spec 0009 sends news about someone with a responsible person to that person "for {name}". Spec 0010 decided that a host's guests wait as their own places, not as a party size on one place, and its WhatsApp answer already accepts a tap from the responsible person. Spec 0004 lets a sign up claim a record that holds the same phone, and lets the owner merge two records.

What is open is the rules: how many guests, how they are added and placed, what happens to a guest's waiting place when only one spot opens, what a host leaving or handing over means for their guests, whose record a guest's late drop or no show counts on, and how a guest's history reaches the account they make later. Getting money wrong here makes debts nobody owns; getting linking wrong puts strangers' games on a player's card.

The club's privacy duties (Malaysia's PDPA) apply: a host typing a friend's phone stores personal data that friend never agreed to share.

## Options considered

### Option 1: Guests are their own people, booked by the host through the existing paths

Each guest is a saved person under the host, with their own booking or waiting place. The host is the payer and the contact. Linking is the existing merge, asked by the host and confirmed by the new player.

**Pros**:
- Every existing rule (spot locks, prices, holds, late rules, refills, offers, routing) works on a guest booking with no second path.
- Attendance is naturally apart from the host, and money naturally with the host.
- Linking reuses a merge that already moves bookings, places and marks, with undo.

**Cons**:
- Many booking and waitlist functions are recreated again.
- A guest's waiting place needs a new eligibility rule (host first).
- The records need a stored `host_person_id`, since linking clears the responsible link.

### Option 2: A party size on the host's booking

The host's booking holds N spots, one charge of N times the price, and one waiting place with a party size.

**Pros**:
- One row per host, simple to show and to cancel.

**Cons**:
- Every rule written for one person per booking (spot uniqueness, late rules per booking, refills, no shows, hand over) needs a second shape.
- A guest can't be marked as a no show apart from the host, which the scope asks for.
- Spec 0010 already dropped `party_size` for this reason.

### Option 3: Admins add guests as walk ups tied to a host

No host screens. An admin adds "Zul, guest of Sam" from the owner page.

**Pros**:
- The smallest build: one field in an existing dialog.

**Cons**:
- The owner still does the typing, which is what the feature exists to remove.
- No waitlist for guests, no reuse, no linking by the host.

### Linking: sub options

- **Host proposes, new player confirms (chosen).** Neither side can move history alone; the owner can undo.
- **A phone on the guest, claimed at sign up.** Automatic, but stores phones without consent and still needs the host to type the right number.
- **Owner merges by hand.** Works today, costs the owner a step every time.
- **New player claims, host confirms.** Same safety, but the new player must know the name they were saved under.

## Rationale

Option 1 wins because the expensive parts are already built around one person per booking. Spec 0011 judges late drops, refills and no shows per booking, and spec 0010 offers spots per place; a guest who is a person gets all of it for free, and the scope's "attendance apart, money with the host" falls out of `app.payer_for`. Option 2 would fork every one of those rules, and Option 3 leaves the owner doing the work.

The engineer chose the host first waitlist rule over holding spots for a group: one spot goes to the host alone, the next can go to their guest, and a guest never plays without their host booked. It keeps spots in use and keeps "one clear rule for a waiting player who has guests" (scope, feature 10) simple to explain. Ending guests' places when the host's last hold goes prevents places that can never be offered.

Names only, saved under the host, keeps personal data to what the host already shares in the chat, and lets one record gather a guest's games so a later link is one merge. The link needs both people because a merge moves bookings and marks onto a card; a wrong pick by the host would otherwise put a stranger's no shows on someone's record. Charges keep their payer through the merge (spec 0002 AC-12), so the host's debts never become a surprise for the new player.

Decisions made while writing (the engineer did not weigh in on these):
- **`bookings.host_person_id`** stored at booking time, over working the host out from the charge payer: free games have no charge, and the responsible link is cleared by linking, yet "Their guests" and the per game limit must still count those bookings. Runner up: derive from the earliest charge's payer.
- **A typed name reuses the host's own guest of the same name**, over always making a new guest: it stops duplicates at the source. Runner up: warn and ask.
- **Quiet guest copies of reminders, changes and cancels** when the host gets the same kind for the same game, over sending all: keeps "one message per save" true for the busiest kinds. Runner up: a combined template listing names.
- **Admins removing a host remove only the host**, over asking about guests: admins act explicitly, row by row, and the confirm names who stays. Runner up: the same ticks as the host's dialog.
- **From the cross check** (another model read the draft; the engineer approved these): a helper's record may be kept by a link merge, since the helper limit guards against steering money and both people agreed; the booking clash ignores cancelled and finished games and is checked at ask time, so a request never waits on a clash nobody can clear; a guest cut while their host is away is removed, not queued, since they could never be offered; admins may seat a saved guest without the host as an override; a host's leave writes one activity row per ended booking so each guest's late drop can be undone; a declined guest and member pair is never asked again.
- **`app.merge_core` split out of `app.merge_people`**, over calling `merge_people` with a system actor: the permission checks stay in one place, and the link path skips only the helper limits, which guard against a helper steering money, not relevant when both people agreed.
