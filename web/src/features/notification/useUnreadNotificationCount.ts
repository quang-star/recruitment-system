import { useEffect, useRef, useState } from "react";
import { apiRequest } from "../../shared/api/client";
import { AuthSession } from "../../shared/auth/session";

export const NOTIFY_UNREAD_EVENT = "app:notifications-updated";

export function dispatchUnreadNotificationCount(count: number): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<number>(NOTIFY_UNREAD_EVENT, { detail: Math.max(0, count) }));
}

export function useUnreadNotificationCount(session: AuthSession): number {
  const [unreadCount, setUnreadCount] = useState(0);
  const accessTokenRef = useRef(session.accessToken);
  accessTokenRef.current = session.accessToken;

  useEffect(() => {
    const controller = new AbortController();
    void apiRequest<{ unreadCount?: number }>("/api/v2/notifications?limit=1", {
      accessToken: accessTokenRef.current,
      signal: controller.signal
    })
      .then((result) => {
        if (!controller.signal.aborted && typeof result?.unreadCount === "number") {
          setUnreadCount(Math.max(0, result.unreadCount));
        }
      })
      .catch(() => {});

    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<number>).detail;
      if (typeof detail === "number") {
        setUnreadCount(Math.max(0, detail));
      }
    };
    window.addEventListener(NOTIFY_UNREAD_EVENT, onUpdated);
    return () => {
      controller.abort();
      window.removeEventListener(NOTIFY_UNREAD_EVENT, onUpdated);
    };
  }, [session.userId]);

  return unreadCount;
}
