// A work order as a calendar event: the same event (same UID) in the subscribed feed (api/calendar) and in the
// e-mail invitations (lib/wo-invites.ts), so an app that has both sees one job, not two. Pure.
import { eventTimes, type IcsEvent } from "@/lib/ics";
import { docRef } from "@/lib/series";
import type { Priority, WorkOrderStatus } from "@/generated/prisma/enums";

/** Prisma select for woEvent(). */
export const WO_EVENT_SELECT = {
  id: true,
  year: true,
  number: true,
  title: true,
  description: true,
  status: true,
  priority: true,
  startDate: true,
  dueDate: true,
  updatedAt: true,
  villa: { select: { name: true, address: true, city: true } },
  asset: { select: { name: true } },
} as const;

export type EventWo = {
  id: string;
  year: number;
  number: number;
  title: string;
  description: string | null;
  status: WorkOrderStatus;
  priority: Priority;
  startDate: Date | null;
  dueDate: Date | null;
  updatedAt: Date;
  villa: { name: string; address: string | null; city: string | null } | null;
  asset: { name: string } | null;
};

type Translate = (key: string) => string;

/** The event for a work order, or null when it has no date (it can't be in a calendar). */
export function woEvent(w: EventWo, origin: string, t: Translate): IcsEvent | null {
  const slot = eventTimes(w);
  if (!slot) return null;
  const link = `${origin}/work-orders/${w.id}`;
  return {
    uid: `wo-${w.id}@villaops`,
    ...slot,
    summary: `${w.status === "DONE" ? "✓ " : ""}${docRef(w)} ${w.title}${w.villa ? ` — ${w.villa.name}` : ""}`,
    location: w.villa && [w.villa.name, w.villa.address, w.villa.city].filter(Boolean).join(", "),
    description: [`${t(`woStatus.${w.status}`)} · ${t(`priority.${w.priority}`)}`, w.asset?.name ?? null, w.description?.slice(0, 1000) ?? null, link]
      .filter(Boolean)
      .join("\n\n"),
    url: link,
    updated: w.updatedAt,
    cancelled: w.status === "CANCELLED",
  };
}

/**
 * What an invitation shows that is worth a new e-mail when it changes: when, what and where, and whether the job
 * is cancelled. Status steps (in progress, done…) and description edits don't send one.
 */
export function inviteKey(w: Pick<EventWo, "startDate" | "dueDate" | "title" | "status"> & { villa: { name: string } | null }) {
  const slot = eventTimes(w);
  if (!slot || w.status === "CANCELLED") return null;
  return [slot.start.toISOString(), slot.end.toISOString(), w.title, w.villa?.name ?? ""].join("|");
}

export type InviteChange = { userId: string; kind: "updated" | "cancelled" };

/**
 * Who gets which message after a change, given each side's assignees and inviteKey (null = not in a calendar:
 * no date, cancelled, or deleted). People just added are left out: their invitation goes with the assignment
 * e-mail (notifyAssigned). Pure.
 */
export function inviteChanges(before: { assignees: string[]; key: string | null }, after: { assignees: string[]; key: string | null }): InviteChange[] {
  const out: InviteChange[] = [];
  const now = new Set(after.assignees);
  for (const id of before.assignees) {
    if (!now.has(id)) {
      if (before.key) out.push({ userId: id, kind: "cancelled" });
    } else if (before.key !== after.key) {
      out.push({ userId: id, kind: after.key ? "updated" : "cancelled" });
    }
  }
  return out;
}
