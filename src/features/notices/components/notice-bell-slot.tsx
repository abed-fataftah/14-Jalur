import type { Caller } from "@/lib/auth/caller";
import { unreadNoticeCount } from "../queries";
import { NoticeBell } from "./notice-bell";

type NoticeBellSlotProps = {
  readonly caller: Caller;
};

/** The bell for a signed in member, with their unread count. Nothing for anyone else. */
export async function NoticeBellSlot({ caller }: NoticeBellSlotProps) {
  if (caller.kind !== "person") {
    return undefined;
  }
  const unread = await unreadNoticeCount(caller);
  return <NoticeBell personId={caller.personId} unread={unread} />;
}
