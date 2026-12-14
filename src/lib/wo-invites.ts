import "server-only";
import { createTranslator } from "next-intl";
import en from "../../messages/en.json";
import pt from "../../messages/pt.json";
import { prisma } from "@/lib/db/client";
import type { TenantDb } from "@/lib/db/tenant";
import { buildInvite, type InviteMethod } from "@/lib/ics";
import { emailLayout, senderAddress, sendEmail, type CalendarPart } from "@/lib/email";
import { appBase, background, orgBrand, type NotifyActor } from "@/lib/notify";
import { inviteChanges, inviteKey, WO_EVENT_SELECT, woEvent, type EventWo } from "@/lib/wo-calendar";

// E-mail calendar invitations for people who chose them in their profile (User.calendarInvites) instead of the
// subscribed feed: unlike the feed, which calendar apps re-read every few hours, an invitation lands at once.
// - assigned: the invitation rides on the WO_ASSIGNED e-mail (notifyAssigned), or comes on its own when that
//   e-mail isn't sent (the person assigned themselves);
// - date, title or villa changed, or the job reopened: REQUEST again (same UID), which moves the event;
// - taken off the job, job cancelled or deleted, or its date removed: CANCEL, which takes the event out.

const MESSAGES = { en, pt } as const;
const messagesFor = (locale: string) => MESSAGES[locale === "pt" ? "pt" : "en"];
const translator = (locale: string) => createTranslator({ locale, messages: messagesFor(locale) });
const inviteText = (locale: string) => createTranslator({ locale, messages: messagesFor(locale), namespace: "calendarInvite" });
const emailText = (locale: string) => createTranslator({ locale, messages: messagesFor(locale), namespace: "email" });

type Invitee = { id: string; name: string; email: string; locale: string };

/** A work order as the invitations see it, with its assignees: take one before a change and one after. */
export type InviteSnapshot = { wo: EventWo | null; assignees: string[] };

export async function inviteSnapshot(db: TenantDb, woId: string): Promise<InviteSnapshot> {
  const wo = await db.workOrder.findUnique({ where: { id: woId }, select: { ...WO_EVENT_SELECT, assignees: { select: { userId: true } } } });
  if (!wo) return { wo: null, assignees: [] };
  const { assignees, ...rest } = wo;
  return { wo: rest, assignees: assignees.map((a) => a.userId) };
}

/** Of `userIds`, the staff of the company who chose invitations. */
async function invitees(orgId: string, userIds: string[]): Promise<Invitee[]> {
  if (userIds.length === 0) return [];
  return prisma.user.findMany({
    where: { id: { in: userIds }, calendarInvites: true, erasedAt: null, memberships: { some: { organizationId: orgId, active: true, role: { not: "REQUESTER" } } } },
    select: { id: true, name: true, email: true, locale: true },
  });
}

/** The invitation for one person, or null when the job can't be in a calendar or e-mail is off. */
async function part(actor: NotifyActor, wo: EventWo, who: Invitee, method: InviteMethod, organizer: string | null): Promise<CalendarPart | null> {
  if (!organizer) return null;
  const event = woEvent(wo, await appBase(), translator(who.locale) as never);
  if (!event) return null;
  return { method, content: buildInvite({ method, event, organizer: { name: actor.organization.name, email: organizer }, attendee: { name: who.name, email: who.email } }) };
}

/** Invitations to attach to the WO_ASSIGNED e-mails, by user id (see notify's `calendar`). */
export async function assignmentInvites(actor: NotifyActor, wo: EventWo | null, userIds: string[]) {
  const out = new Map<string, { invitee: Invitee; part: CalendarPart }>();
  if (!wo) return out;
  const organizer = await senderAddress();
  for (const who of await invitees(actor.organization.id, userIds)) {
    const p = await part(actor, wo, who, "REQUEST", organizer);
    if (p) out.set(who.id, { invitee: who, part: p });
  }
  return out;
}

type Kind = "assigned" | "updated" | "cancelled";

/** Invitation e-mails of their own (no notification goes with them). */
export async function sendInviteEmails(actor: NotifyActor, wo: EventWo, list: { invitee: Invitee; part: CalendarPart; kind: Kind }[]) {
  if (list.length === 0) return;
  const base = await appBase();
  const brand = await orgBrand(actor.organization.id, base);
  const org = await prisma.organization.findUnique({ where: { id: actor.organization.id }, select: { timezone: true } });
  const timeZone = org?.timezone ?? "Europe/Lisbon";
  background(async () => {
    for (const { invitee, part: p, kind } of list) {
      const t = inviteText(invitee.locale);
      const e = emailText(invitee.locale);
      const ref = `${wo.year}-${wo.number}`;
      const heading = t(kind, { ref, title: wo.title });
      const when = wo.startDate ?? wo.dueDate;
      const paragraphs = [
        when ? t("when", { when: new Intl.DateTimeFormat(invitee.locale === "pt" ? "pt-PT" : "en-GB", { dateStyle: "full", timeStyle: "short", timeZone }).format(when) }) : null,
        wo.villa ? t("where", { place: [wo.villa.name, wo.villa.address, wo.villa.city].filter(Boolean).join(", ") }) : null,
      ].filter((x): x is string => !!x);
      await sendEmail({
        to: invitee.email,
        subject: heading,
        ...emailLayout({
          ...brand,
          heading,
          paragraphs,
          cta: kind === "cancelled" ? undefined : { label: e("open"), url: `${base}/work-orders/${wo.id}` },
          footer: t("footer", { url: `${base}/settings/profile` }),
          privacy: { label: e("privacy"), url: brand.privacyUrl },
        }),
        calendar: p,
      });
    }
  });
}

/**
 * After a change to a work order (edit, status, reschedule, delete: `after` null), updates or cancels the
 * invitations of the people who were on it. People just added get theirs from notifyAssigned.
 */
export async function syncInvites(actor: NotifyActor, before: InviteSnapshot, after: InviteSnapshot | null) {
  if (!before.wo) return;
  const changes = inviteChanges(
    { assignees: before.assignees, key: inviteKey(before.wo) },
    { assignees: after?.assignees ?? [], key: after?.wo ? inviteKey(after.wo) : null },
  );
  if (changes.length === 0) return;
  const people = new Map((await invitees(actor.organization.id, changes.map((c) => c.userId))).map((u) => [u.id, u]));
  const organizer = await senderAddress();
  const list: { invitee: Invitee; part: CalendarPart; kind: Kind }[] = [];
  for (const c of changes) {
    const who = people.get(c.userId);
    if (!who) continue;
    // A cancellation names the event as the person last had it; an update sends it as it is now.
    const wo = c.kind === "updated" ? after!.wo! : before.wo;
    const p = await part(actor, wo, who, c.kind === "updated" ? "REQUEST" : "CANCEL", organizer);
    // Dates added or the job reopened: to the person it is a new event, not a change.
    if (p) list.push({ invitee: who, part: p, kind: c.kind === "updated" && !inviteKey(before.wo) ? "assigned" : c.kind });
  }
  // Every message here is about the same job; for cancellations its last calendar state is the one to show.
  const updated = list.filter((x) => x.kind !== "cancelled");
  const cancelled = list.filter((x) => x.kind === "cancelled");
  if (updated.length) await sendInviteEmails(actor, after!.wo!, updated);
  if (cancelled.length) await sendInviteEmails(actor, before.wo, cancelled);
}
