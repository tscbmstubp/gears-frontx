import type { TelemetrySession } from './types';
import { getLocalStorageKey } from './utils';

function isTimeStamp(time: string | number) {
  return Number(time) ? new Date(Number(time)).getTime() > 0 : false;
}

export function getSessionKey(storageKey?: string) {
  return getLocalStorageKey('session', storageKey);
}

/** Whether the session's last activity is less than the session duration ago. */
export function isWithinWindow(session: TelemetrySession, sessionDuration: number) {
  // This is where the inactivity window is decided: an expired session reads as absent, which is
  // what makes the caller mint a new identity rather than resume this one.
  // @cpt-begin:cpt-frontx-telemetry-algo-event-collection-session-refresh:p1:inst-check-window-elapsed
  // @cpt-begin:cpt-frontx-telemetry-state-event-collection-session:p2:inst-active-to-expired
  return isTimeStamp(session.lastActivity) && session.lastActivity > Date.now() - sessionDuration;
  // @cpt-end:cpt-frontx-telemetry-state-event-collection-session:p2:inst-active-to-expired
  // @cpt-end:cpt-frontx-telemetry-algo-event-collection-session-refresh:p1:inst-check-window-elapsed
}

/**
 * The stored session record when it is valid: all three fields, both times timestamps, and inside
 * the inactivity window. A value that is not JSON is not a valid record; it never throws.
 */
export function parseStoredSession(
  sessionRaw: string | null,
  sessionDuration: number,
): TelemetrySession | undefined {
  let session: TelemetrySession | null = null;
  try {
    session = sessionRaw ? (JSON.parse(sessionRaw) as TelemetrySession) : null;
  } catch {
    return;
  }

  if (!session) {
    return;
  }

  const fields: (keyof TelemetrySession)[] = ['id', 'lastActivity', 'startTime'];
  const hasFields = fields.every((field) => Object.prototype.hasOwnProperty.call(session, field));

  // if the session is missing any of the required fields, return null
  if (!hasFields) return;

  // start time must be a number(timestamp)
  if (!isTimeStamp(session.startTime)) return;

  // if the session has already ended, return null
  if (!isWithinWindow(session, sessionDuration)) return;

  return session;
}
