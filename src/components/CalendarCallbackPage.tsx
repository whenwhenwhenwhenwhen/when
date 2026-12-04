import { useEffect, useRef } from "react";
import { safeRelativeUrl } from "@clammet/convex-googly-auth/react";
import styles from "../styles/app.module.css";

export const CALENDAR_OAUTH_KEY = "whengames_calendar_oauth";
const CALENDAR_CONNECTED_KEY = "whengames_calendar_just_connected";
const CALENDAR_REOPEN_SETTINGS_KEY =
  "whengames_reopen_settings_after_calendar_oauth";

export function CalendarCallbackPage() {
  const handled = useRef(false);
  useEffect(() => {
    if (handled.current) return;
    handled.current = true;
    const hash = window.location.hash.substring(1);
    const params = new URLSearchParams(hash);
    const success = params.get("success");
    const error = params.get("error");
    const state = params.get("state");
    const stored = sessionStorage.getItem(CALENDAR_OAUTH_KEY);
    sessionStorage.removeItem(CALENDAR_OAUTH_KEY);

    let pending: { state: string; redirect: string } | null = null;
    try {
      pending = stored === null ? null : JSON.parse(stored);
    } catch {
      // A callback without a matching browser request goes to the home page.
    }
    if (pending === null || pending.state !== state) {
      window.location.replace("/");
      return;
    }

    if (success === "true") {
      sessionStorage.setItem(CALENDAR_CONNECTED_KEY, "true");
    } else if (error) {
      sessionStorage.setItem(CALENDAR_CONNECTED_KEY, `error:${error}`);
    }
    sessionStorage.setItem(CALENDAR_REOPEN_SETTINGS_KEY, "true");

    window.location.replace(safeRelativeUrl(pending.redirect));
  }, []);

  return (
    <div className={styles.callbackShell}>
      <span className={styles.mutedText}>Connecting calendar...</span>
    </div>
  );
}
