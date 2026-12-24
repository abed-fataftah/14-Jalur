# Review, feat/phone-sign-in-roles, 2026-12-24

**Reviewed by**: Sonnet 5.5 (author on Opus)
**Scope**: 73 files, branch vs base (a5e437a..HEAD, feature 0004 only)
**Verdict**: Changes requested

## Summary
Phone sign in, record takeover, roles and powers, number changes, merge and undo, built the way spec 0004 describes. The database layer is strong: every `security definer` function sets `search_path = ''`, `app` is not exposed to the Data API, execute is revoked from public by default, the actor is built from `auth.uid()` inside the wrapper, and the lock order is consistent. I found no blocker and no privilege escalation, self approval, open redirect or takeover path. The headline gap is that `app.require_power`, the permission check every later feature calls, has no database test, so AC-13 and AC-15 are unverified. Undo also restores old values blindly.

## Major
### 🟠 `app.require_power` has no test, `supabase/migrations/20261223200000_roles_powers.sql:149`
**Problem**: No file in `tests/db` calls `require_power` (the only grep hit is an error name list in `tests/unit/sign-in.test.ts`). AC-13 (owner passes, active helper passes only with the live power, blocked, merged or removed helper fails, power rows survive a block) and AC-15 (own money refused for the owner too, payer resolves to the actor, no subject gives `invalid_input`) are among the spec's critical scenarios ("Powers", "Own money").
**Why it matters**: This is the one permission function the spec says every later feature trusts. A regression here (for example the own money check moving below the owner pass) would not be caught, and features 8, 13 and 17 build on it.
**Suggested fix**: Add database tests for the full matrix: `app.require_power` is not in the Data API, so call it through a test-only helper, a direct pg connection, or have the first real caller add a wrapper test. Cover the owner paying themself, a guest whose payer is the actor, a missing subject, and block then unblock of a helper holding `cash`.

## Minor
### 🟡 Undo overwrites values without checking they are unchanged, `supabase/migrations/20261223230000_merges.sql:337`
**Problem**: Undo applies each `moved` entry's `from` with no check that the column still holds the entry's `to`. Spec AC-17 lists the blocked cases, and this one is not on the list. Example: a merge gives a kept record with no phone the merged record's phone. The real holder then signs up, claims the kept record, and gets a sign in. Undo then sets the kept phone back to null while its sign in stays, and the restored record holds the phone with no sign in. The same applies to `status` and `phone` changed after the merge. There is no database check tying a sign in to a phone, so nothing stops it.
**Why it matters**: Silent loss of a number or block on an owner-only action, rare but hard to spot.
**Suggested fix**: Before each restore, read the current value and raise `merge_undo_blocked` when it differs from `to`, or at least when the kept record gained a sign in since.

### 🟡 Merging a person into their own guest gives a raw check error, `supabase/migrations/20261223230000_merges.sql:191`
**Problem**: If `keep.responsible_person_id = lose.id` (merging the responsible person into their own guest), the repoint sets `keep.responsible_person_id = keep.id` and trips `people_responsible_person_id_check`. The one level rule in step 2 only covers the other direction.
**Why it matters**: The owner sees the general error and an unlisted error is logged, instead of `merge_not_allowed`.
**Suggested fix**: Add `v_keep.responsible_person_id = v_lose.id` to the `merge_not_allowed` conditions.

### 🟡 Two concurrent first `system_set_owner` calls hit a raw unique error, `supabase/migrations/20261223200000_roles_powers.sql:470`
**Problem**: With no owner, the owner lookup locks nothing (no row), and the phone lock is taken after it, so this path does not follow the spec's lock order. Two runs for different phones both pass and the second fails on the one owner unique index with a raw error. Low odds (an operator script), but the lock order the spec binds is not followed here.
**Suggested fix**: Take a club level advisory lock first, or catch `unique_violation` and return `invalid_input` or a named error.

### 🟡 Stale phone lock in `move_phone_core`, `supabase/migrations/20261223200000_roles_powers.sql:380`
**Problem**: The old phone is read before any lock, then the lock is taken on that value. If the person's phone changes in between (a number change through the auth trigger), the wrong phone is locked.
**Suggested fix**: After taking the person row lock, re-read the phone and retake locks if it changed, or accept and note it in a comment.

### 🟡 `isPhoneFree` and `phone_in_use` are a phone registry oracle, `src/features/sign-in/queries.ts:80`
**Problem**: Any signed in player can test whether any Malaysian number belongs to a club person, one request at a time. Spec 0004 asks for the message, so this is by design, but the only brake is the general request rate.
**Suggested fix**: Add a per caller rate limit or a short note in the security model (it already lists abuse limits for codes only).

### 🟡 Merge and undo ignore the club of the merge row, `supabase/migrations/20261223230000_merges.sql:265`
**Problem**: `undo_merge` loads `person_merges` by id and checks only that the actor is an owner of some club. With a second club, one owner could undo another club's merge. The spec lists this under many organizers as accepted.
**Suggested fix**: None now. Keep it on the many organizers follow-up.

### 🟡 Blocked owner from `system_set_owner`, `supabase/migrations/20261223200000_roles_powers.sql:496`
**Problem**: The script accepts a `blocked` member as the new owner, but `require_owner` needs `active`, so the owner has no powers until unblocked and the club has an owner who cannot act.
**Suggested fix**: Refuse a blocked member with `invalid_input`, or set it active.

## Nits
- ⚪ `src/features/players/actions.ts:147`, `mergeId` falls back to `""` when the result has no `merge_id`. Return a failure instead.
- ⚪ `supabase/migrations/20261223180000_sign_in.sql:213`, `app.complete_sign_up` trusts `p_auth_user_id` and is granted to `authenticated`. Safe only because `app` is not exposed to the Data API. A comment saying so would protect a later change to exposed schemas.
- ⚪ `src/lib/auth/caller.ts:107`, `getCaller` makes the session check and the person read in sequence on every request. It is cached per request, and the spec accepts the cost.
- ⚪ `src/lib/auth/safe-next.ts:21`, `next` is decoded once more after Next already decoded the query string. It is safe (the double encoded `//` case is refused), but a short comment saying why would help.

## Strengths
- Every `security definer` function sets `search_path = ''`. `app` stays out of the exposed schemas, and the actor is built inside each wrapper from `auth.uid()` and a live session check, so there is no way to pass a forged actor or role.
- Self approval and self promotion are closed: the owner role is fixed, `set_role` accepts only active account members, the helper merge limits cover own and guest records and credit, and `own_payment_not_allowed` runs before the owner pass.
- Takeover and phone safety: the claim needs a confirmed phone, locks run in one order, `phone_in_use` is enforced by the trigger as well as the action, and a phone move deletes the old sign in so sessions end at once.
- `safeNext` is pure and thoroughly tested. Lists and logs carry only the last 4 digits, and the full phone is owner only.
- Database tests are broad: repeat by request id, concurrency, blocked and removed claims, undo blocking, closed tables.

## Test coverage
Strong for sign up, claim, number change, set_role, set_helper_powers, move_phone, system_set_owner, merge and undo (`tests/db/*.test.ts`), the pure helpers (`tests/unit/{auth,sign-in,phone}.test.ts`) and the three size browser flows (`e2e/sign-in.spec.ts`). Gaps: `app.require_power` directly (see Major), merging a person into their own guest, undo after a later change to a moved value, and an `unfinished` caller's `getCaller` path against a deleted session.
