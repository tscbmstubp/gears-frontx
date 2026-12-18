// A seeded random walk over one client and another tab's writes to the shared stored answer:
// application consent calls, resets and identifies, connector handlers that call the client back
// or destroy it, failing writes and reads, lock grants, timer advances, page hides and records.
// After every step it checks the promises the consent gate makes, and at quiescence that delivery
// follows the stored answer:
// - no record reaches a connector after it was told denied or unknown, until it is told granted;
// - after an own reset, no record and no identity of the user identified before it reaches a connector;
// - once the writes and reads succeed again and the backup check has run, a record is delivered
//   exactly when the stored state is granted (or, with `unsetCountsAsGranted`, not denied);
// - no connector is called after `destroy()` returns;
// - no state that is not denied is written over a stored denial whose revocation marker this tab
//   had not read when the change was called (a marker it wrote itself counts as read);
// - once destroy's consent check has read a denial another tab stored, no record reaches any
//   connector, and once it has read another tab's reset, no record carries a user's identifier,
//   judged from what the walk stored and the source returned, not from what connectors were told;
// - no call throws.
// Tab messages travel through the channel stand-in: the other tab posts after some of its writes.
// Each walk is deterministic for its seed; a failure prints the seed and the steps that led to it.
// cpt-frontx-telemetry-dod-consent-gate-no-delivery-before-grant
// cpt-frontx-telemetry-dod-consent-gate-reset-identity
// cpt-frontx-telemetry-dod-consent-source-other-tab
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TelemetryConnector, TelemetryConsentState } from '../connectors/types';
import { createTelemetryWithBuildKind } from '../services/telemetry';
import type { TelemetryConfig, TelemetryConsentSnapshot } from '../utils/types';
import { channelStandIn } from './helpers/channelStandIn';
import { consentOptions, sharedAnswer } from './helpers/consentAnswer';
import { installMessageChannel } from './helpers/messageChannel';
import { settle } from './helpers/settle';
import { currentWebLocks, installWebLocks } from './helpers/webLocks';

// Walks per option set, and steps per walk. Two option sets give 2 × WALKS walks.
const WALKS = 1500;
const STEPS = 60;

beforeEach(() => {
  vi.useFakeTimers({ now: 1e12 });
  for (const method of ['info', 'groupCollapsed', 'log', 'groupEnd', 'error', 'warn'] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// A linear congruential generator: the same seed gives the same walk.
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

type Failure = { seed: number; unset: boolean; violations: string[]; steps: string[]; tail: string[] };

const STATES: TelemetryConsentState[] = ['unknown', 'granted', 'denied'];

function walk(seed: number, unset: boolean): Failure | undefined {
  installWebLocks();
  installMessageChannel();
  const channel = channelStandIn();
  vi.stubGlobal('BroadcastChannel', channel.BroadcastChannel);
  // The other tab's end of the channel.
  const otherEnd = new channel.BroadcastChannel('telemetry_tab_sync');
  const next = random(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const answer = sharedAnswer({ state: pick(STATES), revocation: 'r0', reset: 'x0' });
  // A connector that answers a denial with a grant, for the first two denials of some walks.
  let regrants = next() < 0.25 ? 2 : 0;
  // The revocation markers this tab wrote itself, and the ones its source had returned when it last
  // called for a state that is not denied.
  const ownMarkers = new Set<string>();
  let readWhenCalled: Set<string> | undefined;
  // Set by a handler that stores another tab's denial or reset and then destroys the client; the
  // first read during that destroy that returns it starts the stop or the strip rule.
  let planted: { revocation?: string; reset?: string } | undefined;
  let destroying = false;
  let noRecords = false;
  let noUsers = false;
  const log: string[] = [];
  const steps: string[] = [];
  const violations: string[] = [];
  // Users identified before an own reset: none of them may reach a connector again.
  const gone = new Set<string>();
  let current: string | undefined;
  // What a connector handler does on the next record whose name starts with `h`.
  const handlerActions: (() => void)[] = [];
  let destroyed = false;
  let counter = 0;

  const note = (line: string) => {
    const user = /(?:rec:[^:]+:|id:)(u\d+)$/.exec(line)?.[1];
    if (user !== undefined && gone.has(user)) {
      violations.push(`a record or identity of ${user} after its reset: ${line}`);
    }
    if (noRecords && line.includes(' rec:')) {
      violations.push(`a record after destroy's check read another tab's denial: ${line}`);
    }
    if (noUsers && line.includes(' rec:') && user !== undefined) {
      violations.push(`a record with a user after destroy's check read another tab's reset: ${line}`);
    }
    log.push(line);
  };
  // The tab's own consent call: notes the markers its source had returned by then.
  const ownConsent = (state: TelemetryConsentState) => {
    if (state !== 'denied') {
      readWhenCalled = new Set(answer.reads.map((read) => read.revocation));
    }
    telemetry.setConsent(state);
  };
  const consentSource = () => {
    const read = answer.consentSource();
    if (destroying && planted !== undefined) {
      const stored = answer.stored();
      if (planted.revocation !== undefined && stored.revocation === planted.revocation) {
        noRecords = true;
      }
      if (planted.reset !== undefined && stored.reset === planted.reset) {
        noUsers = true;
      }
    }
    return read;
  };
  const consentWriter = (snapshot: TelemetryConsentSnapshot) => {
    const stored = answer.stored();
    if (
      stored.state === 'denied' &&
      snapshot.state !== 'denied' &&
      !ownMarkers.has(stored.revocation) &&
      !(readWhenCalled?.has(stored.revocation) ?? false)
    ) {
      violations.push(`${snapshot.state} written over the denial ${stored.revocation}, which the tab had not read when it called for it`);
    }
    answer.consentWriter(snapshot);
    // A marker the tab made itself counts as read; one it kept from the stored answer does not.
    if (snapshot.revocation !== stored.revocation) {
      ownMarkers.add(snapshot.revocation);
    }
  };
  const connectors: TelemetryConnector[] = [
    {
      onRecord: (record) => {
        note(`A rec:${record.name}:${String((record as { context_user_id?: unknown }).context_user_id)}`);
        if (record.name.startsWith('h')) {
          handlerActions.shift()?.();
        }
      },
      onConsentChange: (state) => note(`A consent:${state}`),
      onIdentityChange: (id) => note(`A id:${String(id)}`),
    },
    {
      onRecord: (record) => note(`B rec:${record.name}:${String((record as { context_user_id?: unknown }).context_user_id)}`),
      onConsentChange: (state) => {
        note(`B consent:${state}`);
        if (state === 'denied' && regrants > 0) {
          regrants -= 1;
          steps.push('  connector answers denied with a grant');
          ownConsent('granted');
        }
      },
      onIdentityChange: (id) => note(`B id:${String(id)}`),
    },
  ];
  const telemetry = createTelemetryWithBuildKind(
    {
      appName: 'app',
      appVersion: '1',
      autocapture: false,
      navigationCapture: false,
      connectors,
      consent: consentOptions({ consentSource, consentWriter }, unset ? { unsetCountsAsGranted: true } : {}),
    } as TelemetryConfig,
    'production',
  );

  const reset = () => {
    if (current !== undefined) {
      gone.add(current);
    }
    current = undefined;
    telemetry.resetIdentity();
  };
  const identify = () => {
    counter += 1;
    current = `u${counter}`;
    telemetry.identify(current as never);
  };
  const otherTab = (kind: 'deny' | 'grant' | 'unknown' | 'reset') => {
    counter += 1;
    const stored = answer.stored();
    const written: TelemetryConsentSnapshot =
      kind === 'deny'
        ? { ...stored, state: 'denied', revocation: `rr${counter}` }
        : kind === 'reset'
          ? { ...stored, reset: `xx${counter}` }
          : { ...stored, state: kind === 'grant' ? 'granted' : 'unknown' };
    answer.store(written);
    // The other tab announces some of its writes; the walk delivers them in a later step.
    if (next() < 0.5) {
      otherEnd.postMessage({ kind: kind === 'reset' ? 'reset' : 'consent' });
    }
    return written;
  };
  // A connector handler that stores another tab's denial or reset and then destroys the client.
  const plantAndDestroy = (kind: 'deny' | 'reset') => {
    const written = otherTab(kind);
    planted = kind === 'deny' ? { revocation: written.revocation } : { reset: written.reset };
    destroy();
  };
  const destroy = () => {
    destroyed = true;
    destroying = true;
    try {
      telemetry.destroy();
    } finally {
      destroying = false;
    }
  };

  // No record reaches a connector after it was told denied or unknown, until it is told granted.
  const checkDelivery = () => {
    for (const tag of ['A', 'B']) {
      let blocked = false;
      for (const line of log) {
        if (line.startsWith(`${tag} consent:`)) {
          blocked = !line.endsWith('granted');
        } else if (line.startsWith(`${tag} rec:`) && blocked && !line.includes('rec:session_start')) {
          violations.push(`a record after ${tag} was told the state is not granted: ${line}`);
        }
      }
    }
  };

  const step = (name: string, run: () => void) => {
    steps.push(name);
    run();
  };

  try {
    step('start', () => telemetry.start());
    for (let index = 0; index < STEPS && violations.length === 0 && !destroyed; index += 1) {
      const roll = next();
      if (roll < 0.16) {
        const state = pick(STATES);
        step(`own ${state}`, () => ownConsent(state));
      } else if (roll < 0.22) {
        step('own reset', reset);
      } else if (roll < 0.28) {
        step('identify', identify);
      } else if (roll < 0.38) {
        const kind = pick(['deny', 'grant', 'unknown', 'reset'] as const);
        step(`other ${kind}`, () => otherTab(kind));
      } else if (roll < 0.42) {
        const on = next() < 0.5;
        step(`writes fail ${on}`, () => answer.failWrites(on));
      } else if (roll < 0.47) {
        const on = next() < 0.5;
        step(`reads fail ${on}`, () => (on ? answer.failReads('throw') : answer.restoreReads()));
      } else if (roll < 0.58) {
        step('grant a lock', () => void currentWebLocks()?.grantNext());
      } else if (roll < 0.61) {
        step('settle', settle);
      } else if (roll < 0.64) {
        step('deliver tab messages', () => channel.deliverAll());
      } else if (roll < 0.74) {
        const ms = pick([10, 500, 1000, 1500]);
        step(`advance ${ms}`, () => vi.advanceTimersByTime(ms));
      } else if (roll < 0.88) {
        counter += 1;
        const name = `e${counter}`;
        step(`record ${name}`, () => telemetry.logEvent(name));
      } else if (roll < 0.93) {
        const action = pick([
          'consent',
          'reset',
          'identify',
          'destroy',
          'other-deny',
          'other-reset',
          'other-deny-destroy',
          'other-reset-destroy',
          'consent-destroy',
        ] as const);
        const state = pick(STATES);
        counter += 1;
        const name = `h${counter}`;
        handlerActions.push(() => {
          steps.push(`  handler ${action}${action.startsWith('consent') ? ` ${state}` : ''}`);
          if (action === 'consent') ownConsent(state);
          else if (action === 'reset') reset();
          else if (action === 'identify') identify();
          else if (action === 'destroy') destroy();
          else if (action === 'other-deny-destroy') plantAndDestroy('deny');
          else if (action === 'other-reset-destroy') plantAndDestroy('reset');
          else if (action === 'consent-destroy') {
            ownConsent(state);
            destroy();
          } else void otherTab(action === 'other-deny' ? 'deny' : 'reset');
        });
        step(`record ${name}`, () => telemetry.logEvent(name));
      } else if (roll < 0.965) {
        step('pagehide', () => window.dispatchEvent(new Event('pagehide')));
      } else {
        step('hidden', () => {
          Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
          document.dispatchEvent(new Event('visibilitychange'));
          Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        });
      }
      checkDelivery();
    }
    if (violations.length === 0 && !destroyed) {
      // Quiescence: writes and reads succeed, every lock is granted and the backup check runs.
      steps.push('quiesce');
      answer.failWrites(false);
      answer.restoreReads();
      for (let round = 0; round < 6; round += 1) {
        channel.deliverAll();
        currentWebLocks()?.grantAll();
        settle();
        vi.advanceTimersByTime(1100);
        settle();
        currentWebLocks()?.grantAll();
        settle();
      }
      handlerActions.length = 0;
      checkDelivery();
      const pending = currentWebLocks()?.pending() ?? 0;
      if (pending > 0) {
        violations.push(`${pending} lock requests still pending at quiescence`);
      }
      if (!destroyed) {
        const before = log.length;
        telemetry.logEvent('final');
        settle();
        const delivered = log.slice(before).some((line) => line.startsWith('A rec:final'));
        const state = answer.stored().state;
        const allowed = unset ? state !== 'denied' : state === 'granted';
        if (allowed !== delivered) {
          violations.push(`at quiescence the stored state is ${state} and the record was ${delivered ? '' : 'not '}delivered`);
        }
      }
    }
    if (violations.length === 0 && !destroyed) {
      handlerActions.length = 0;
      destroy();
    }
    if (violations.length === 0) {
      // Nothing reaches a connector once destroy has returned, whatever the client is asked or finds.
      const before = log.length;
      for (let round = 0; round < 4; round += 1) {
        telemetry.logEvent(`post${round}`);
        telemetry.setConsent('granted');
        telemetry.resetIdentity();
        otherEnd.postMessage({ kind: 'consent' });
        channel.deliverAll();
        currentWebLocks()?.grantAll();
        settle();
        vi.advanceTimersByTime(1500);
        settle();
        answer.store({ ...answer.stored(), state: 'granted', reset: `pp${round}` });
      }
      if (log.length !== before) {
        violations.push(`connector calls after destroy: ${JSON.stringify(log.slice(before))}`);
      }
    }
  } catch (error) {
    violations.push(`threw: ${String((error as Error)?.stack ?? error)}`);
  }
  if (!destroyed) {
    try {
      telemetry.destroy();
    } catch {
      // A failure was recorded already.
    }
  }
  vi.unstubAllGlobals();
  return violations.length === 0 ? undefined : { seed, unset, violations, steps, tail: log.slice(-20) };
}

describe('a seeded random walk of one client and another tab', () => {
  it.each([[false], [true]])(
    'keeps every promise, unsetCountsAsGranted %s',
    (unset) => {
      const failures: Failure[] = [];
      for (let seed = 1; seed <= WALKS && failures.length < 3; seed += 1) {
        const failure = walk(seed, unset);
        if (failure !== undefined) {
          failures.push(failure);
        }
      }
      expect(failures).toEqual([]);
    },
    90_000,
  );
});
