-- How work orders reach a person's calendar: the subscribed .ics feed (false) or e-mail invitations (true, lib/wo-invites.ts).
ALTER TABLE "User" ADD COLUMN "calendarInvites" BOOLEAN NOT NULL DEFAULT false;
