"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { CalendarLink } from "./calendar-link";
import { calendarInvitesAction } from "./actions";

/** How work orders reach the person's calendar: the subscribed link, or e-mail invitations. */
export function CalendarMode({ invites, url, emailReady }: { invites: boolean; url: string | null; emailReady: boolean }) {
  const t = useTranslations("calendarFeed");
  const [mode, setMode] = useState(invites);
  const [pending, start] = useTransition();

  const pick = (on: boolean) => {
    setMode(on);
    start(() => calendarInvitesAction(on));
  };

  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-label={t("mode")} className="space-y-2">
        {([false, true] as const).map((on) => (
          <label key={String(on)} className="flex cursor-pointer items-start gap-2 text-sm">
            <input type="radio" name="calendarMode" checked={mode === on} onChange={() => pick(on)} disabled={pending} className="mt-0.5 size-4 accent-brand" />
            <span>
              <span className="font-medium">{t(on ? "invites" : "feed")}</span>
              <span className="block text-muted">{t(on ? "invitesHint" : "feedHint")}</span>
            </span>
          </label>
        ))}
      </div>
      {mode ? (
        <div className="space-y-2 text-sm">
          {!emailReady && <p className="text-danger">{t("noEmail")}</p>}
          {url && <p className="text-muted">{t("feedLeftEmpty")}</p>}
        </div>
      ) : (
        <CalendarLink url={url} />
      )}
    </div>
  );
}
