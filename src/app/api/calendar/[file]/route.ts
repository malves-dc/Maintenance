import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db/client";
import { buildCalendar, type IcsEvent } from "@/lib/ics";
import { appOrigin } from "@/lib/qr";
import { WO_EVENT_SELECT, woEvent } from "@/lib/wo-calendar";

// Personal calendar feed: /api/calendar/<token>.ics, subscribed to in Google Calendar, Outlook or Apple Calendar.
// The secret token in the URL is the only credential (calendar apps can't sign in); the user can replace it from
// their profile, which cuts off the old link. Only work orders assigned to the user, in companies they still
// belong to as staff, from 60 days ago to a year ahead. People who chose e-mail invitations instead
// (User.calendarInvites) get an empty calendar, so a subscription left behind doesn't show every job twice.
// The VPS firewall lets this path (only) through from outside Portugal: Outlook and Google fetch it from abroad.

const PAST_DAYS = 60;
const FUTURE_DAYS = 366;

export async function GET(_req: Request, { params }: RouteContext<"/api/calendar/[file]">) {
  const { file } = await params;
  const token = file.replace(/\.ics$/i, "");
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return new Response("Not found", { status: 404 });
  const user = await prisma.user.findUnique({ where: { calendarToken: token }, select: { id: true, name: true, locale: true, erasedAt: true, calendarInvites: true } });
  if (!user || user.erasedAt) return new Response("Not found", { status: 404 });

  const now = Date.now();
  const from = new Date(now - PAST_DAYS * 86_400_000);
  const to = new Date(now + FUTURE_DAYS * 86_400_000);
  const wos = await prisma.workOrder.findMany({
    where: {
      assignees: { some: { userId: user.id } },
      organization: { memberships: { some: { userId: user.id, active: true, role: { not: "REQUESTER" } } } },
      OR: [{ startDate: { gte: from, lt: to } }, { dueDate: { gte: from, lt: to } }],
    },
    select: { ...WO_EVENT_SELECT, organization: { select: { name: true } } },
    orderBy: { dueDate: "asc" },
    take: 2000,
  });

  const t = await getTranslations({ locale: user.locale === "pt" ? "pt" : "en" });
  const origin = await appOrigin();
  const events = user.calendarInvites ? [] : wos.map((w) => woEvent(w, origin, t as never)).filter((e): e is IcsEvent => !!e);

  const org = wos[0]?.organization.name;
  return new Response(buildCalendar({ name: `${org ?? "VillaOps"} — ${user.name}`, events }), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="work-orders.ics"',
      "Cache-Control": "private, max-age=300",
    },
  });
}
