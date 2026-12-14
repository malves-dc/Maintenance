import { describe, expect, it } from "vitest";
import { buildCalendar, buildInvite, eventTimes, fold, icsText, inviteSequence } from "@/lib/ics";
import { inviteChanges, inviteKey } from "@/lib/wo-calendar";

describe("iCalendar feed", () => {
  it("escapes text and folds long lines at 75 octets", () => {
    expect(icsText("Router; cabinet, rack\nline 2 \\ end")).toBe("Router\\; cabinet\\, rack\\nline 2 \\\\ end");
    const folded = fold(`DESCRIPTION:${"é".repeat(60)}`);
    for (const line of folded.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(folded.split("\r\n").slice(1).every((l) => l.startsWith(" "))).toBe(true);
  });

  it("writes a subscribable calendar with UTC times", () => {
    const ics = buildCalendar({
      name: "VillaOps — Rui",
      now: new Date("2026-10-15T10:00:00Z"),
      events: [
        { uid: "wo-1@app", start: new Date("2026-10-20T09:00:00Z"), end: new Date("2026-10-20T11:30:00Z"), summary: "#1 Router, offline", location: "Villa 7", url: "https://app/work-orders/1" },
        { uid: "wo-2@app", start: new Date("2026-10-21T09:00:00Z"), end: new Date("2026-10-21T10:00:00Z"), summary: "#2 Gone", cancelled: true },
      ],
    });
    expect(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
    expect(ics).toContain("DTSTART:20261020T090000Z\r\nDTEND:20261020T113000Z\r\nSUMMARY:#1 Router\\, offline");
    expect(ics).toContain("STATUS:CANCELLED");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });

  it("gives a job its slot: start → due, else one hour", () => {
    const d = (s: string) => new Date(s);
    expect(eventTimes({ startDate: d("2026-10-20T09:00:00Z"), dueDate: d("2026-10-22T17:00:00Z") })).toEqual({ start: d("2026-10-20T09:00:00Z"), end: d("2026-10-22T17:00:00Z") });
    expect(eventTimes({ startDate: null, dueDate: d("2026-10-22T09:00:00Z") })).toEqual({ start: d("2026-10-22T09:00:00Z"), end: d("2026-10-22T10:00:00Z") });
    expect(eventTimes({ startDate: null, dueDate: null })).toBeNull();
  });
});

describe("e-mail invitations", () => {
  const event = { uid: "wo-1@villaops", start: new Date("2026-12-30T09:00:00Z"), end: new Date("2026-12-30T10:00:00Z"), summary: "2026-350 Router, offline" };
  const people = { organizer: { name: 'Demo "Integrations"', email: "maintenance@example.pt" }, attendee: { name: "Rui Sá", email: "rui@example.pt" } };

  it("asks the attendee's calendar to add or move the event", () => {
    const ics = buildInvite({ method: "REQUEST", event, ...people, now: new Date("2026-12-14T10:00:00Z") });
    const unfolded = ics.replace(/\r\n /g, "");
    expect(ics).toContain("METHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:wo-1@villaops\r\n");
    expect(ics).toContain("SUMMARY:2026-350 Router\\, offline");
    expect(unfolded).toContain('ORGANIZER;CN="Demo Integrations":mailto:maintenance@example.pt');
    expect(unfolded).toContain('ATTENDEE;CN="Rui Sá";ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE:mailto:rui@example.pt');
    expect(ics).toContain("STATUS:CONFIRMED");
    for (const line of ics.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
  });

  it("cancels with the same UID and a higher sequence", () => {
    const first = buildInvite({ method: "REQUEST", event, ...people, now: new Date("2026-12-14T10:00:00Z") });
    const later = buildInvite({ method: "CANCEL", event, ...people, now: new Date("2026-12-14T10:05:00Z") });
    expect(later).toContain("METHOD:CANCEL");
    expect(later).toContain("STATUS:CANCELLED");
    const seq = (s: string) => Number(/SEQUENCE:(\d+)/.exec(s)![1]);
    expect(seq(later)).toBeGreaterThan(seq(first));
    expect(inviteSequence(new Date("2026-01-01T00:00:00Z"))).toBe(0);
  });
});

describe("which invitations a change sends", () => {
  const d = (s: string) => new Date(s);
  const wo = { startDate: d("2026-12-30T09:00:00Z"), dueDate: null, title: "Router", status: "OPEN" as const, villa: { name: "Villa 7" } };

  it("only counts when, what, where and cancellation", () => {
    expect(inviteKey(wo)).toBe(inviteKey({ ...wo, status: "IN_PROGRESS" }));
    expect(inviteKey(wo)).not.toBe(inviteKey({ ...wo, startDate: d("2026-12-31T09:00:00Z") }));
    expect(inviteKey({ ...wo, status: "CANCELLED" })).toBeNull();
    expect(inviteKey({ ...wo, startDate: null })).toBeNull();
  });

  it("updates those who stay, cancels for those taken off, and leaves new people to the assignment e-mail", () => {
    expect(inviteChanges({ assignees: ["a", "b"], key: "k1" }, { assignees: ["a", "c"], key: "k2" })).toEqual([
      { userId: "a", kind: "updated" },
      { userId: "b", kind: "cancelled" },
    ]);
    expect(inviteChanges({ assignees: ["a"], key: "k1" }, { assignees: ["a"], key: "k1" })).toEqual([]);
    expect(inviteChanges({ assignees: ["a"], key: "k1" }, { assignees: [], key: null })).toEqual([{ userId: "a", kind: "cancelled" }]);
    expect(inviteChanges({ assignees: ["a"], key: "k1" }, { assignees: ["a"], key: null })).toEqual([{ userId: "a", kind: "cancelled" }]);
    expect(inviteChanges({ assignees: ["a"], key: null }, { assignees: ["a"], key: "k1" })).toEqual([{ userId: "a", kind: "updated" }]);
    expect(inviteChanges({ assignees: ["a"], key: null }, { assignees: [], key: null })).toEqual([]);
  });
});
