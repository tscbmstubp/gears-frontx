// Verifies the pause of the consent gate, through the client and its stand-ins:
// cpt-frontx-telemetry-dod-consent-gate-pause, cpt-frontx-telemetry-dod-consent-gate-page-hide-pass
// (while paused) and cpt-frontx-telemetry-dod-consent-source-failing (the start and the message read).
// The Web Locks stand-in is installed for every test by the setup file.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuildKind } from '../build/kind';
import type { TelemetryConnector, TelemetryConsentState } from '../connectors/types';
import { createTelemetryWithBuildKind } from '../services/telemetry';
import type { TelemetryUserId } from '../utils/eventTypes';
import type {
  LogEvent,
  TelemetryConfig,
  TelemetryConsentSnapshot,
  TelemetryConsentSource,
  TelemetryPlugin,
} from '../utils/types';
import { channelStandIn, type StandInInstance } from './helpers/channelStandIn';
import { sharedAnswer } from './helpers/consentAnswer';
import { settle as deliverEverything } from './helpers/settle';
import { DEVICE_KEY, SESSION_KEY, storageStandIn, storedSession, type StorageCall } from './helpers/storageStandIn';
import { currentWebLocks } from './helpers/webLocks';

const T0 = new Date('2030-01-01T00:00:00Z').getTime();
const SECOND = 1000;

const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({}) });
let infos: ReturnType<typeof vi.spyOn>;
const built: { destroy: () => void }[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
  for (const method of ['groupCollapsed', 'log', 'groupEnd'] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
  infos = vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  for (const telemetry of built.splice(0)) {
    telemetry.destroy();
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Stamped = { session?: string; device?: string };

// The page: one browser storage, one channel stand-in and one stored consent answer. `log` is one
// call log for the stand-ins, the sources and the connectors.
function page(initial: Record<string, string> = {}) {
  const log: string[] = [];
  const storage = storageStandIn(initial);
  vi.stubGlobal('localStorage', storage.storage);
  const getItem = storage.storage.getItem.bind(storage.storage);
  const setItem = storage.storage.setItem.bind(storage.storage);
  const removeItem = storage.storage.removeItem.bind(storage.storage);
  storage.storage.getItem = (key) => (log.push(`storage:get:${key}`), getItem(key));
  storage.storage.setItem = (key, value) => (log.push(`storage:set:${key}`), setItem(key, value));
  storage.storage.removeItem = (key) => (log.push(`storage:remove:${key}`), removeItem(key));
  const channel = channelStandIn((call) => log.push(`channel:${call.op}`));
  vi.stubGlobal('BroadcastChannel', channel.BroadcastChannel);
  const snapshotStore = sharedAnswer();
  // The page's one stored snapshot: `read` gives it, `write` sets its state with the markers kept.
  const answer = {
    source: snapshotStore.consentSource,
    read: (): TelemetryConsentSnapshot => snapshotStore.stored(),
    write: (state: TelemetryConsentState) => snapshotStore.store({ ...snapshotStore.stored(), state }),
  };

  // A client whose connector handlers are spies. Without `source` it reads the stored answer;
  // `source: null` builds it with no consent source and `writer: null` with no consent writer,
  // outside the configuration type.
  const client = (
    tag: string,
    options: {
      source?: TelemetryConsentSource | null;
      writer?: null;
      config?: Partial<TelemetryConfig>;
      connectors?: TelemetryConnector[];
      build?: BuildKind;
    } = {},
  ) => {
    let logEvent: LogEvent | undefined;
    const probe: TelemetryPlugin = {
      name: 'probe',
      setup: (context) => {
        logEvent = context.logEvent;
      },
    };
    // Each value the source returned, kept without touching it: a spy would handle a returned
    // promise's rejection itself and hide whether the client does.
    const reads: unknown[] = [];
    const source: TelemetryConsentSource = () => {
      log.push(`${tag}:source`);
      const value = (options.source ?? answer.source)();
      reads.push(value);
      return value;
    };
    const onRecord = vi.fn((record: { name: string }) => {
      log.push(`${tag}:record:${record.name}`);
    });
    const onConsentChange = vi.fn((state: TelemetryConsentState) => {
      log.push(`${tag}:consent:${state}`);
    });
    const onIdentityChange = vi.fn((id: TelemetryUserId | undefined) => {
      log.push(`${tag}:identity:${id === undefined ? 'cleared' : 'set'}`);
    });
    const connectors = options.connectors ?? [{ onRecord, onConsentChange, onIdentityChange }];
    const consent = {
      ...(options.source === null ? {} : { consentSource: source }),
      ...(options.writer === null ? {} : { consentWriter: snapshotStore.consentWriter }),
      ...options.config?.consent,
    };
    const telemetry = createTelemetryWithBuildKind(
      { appName: 'app', appVersion: '1', autocapture: false, navigationCapture: false, verbose: true, connectors, ...options.config, consent } as TelemetryConfig,
      options.build ?? 'production',
    ).plugin(probe);
    built.push(telemetry);
    // The channel instance this client opened at start, if it opened one.
    let opened: StandInInstance | undefined;
    const start = telemetry.start;
    telemetry.start = () => {
      const before = channel.instances.length;
      try {
        return start();
      } finally {
        opened = channel.instances[before];
      }
    };
    const instance = () => opened;
    const record = (): Stamped | undefined => {
      const made = logEvent?.('probe');
      return made && { session: made.context_session_id, device: made.context_device_id };
    };
    // The application tells the client; the client's consent write stores the answer once the Web
    // Lock is granted, which the stand-in does here.
    const consentTo = (state: TelemetryConsentState) => {
      telemetry.setConsent(state);
      currentWebLocks()?.grantAll();
    };
    const connectorCalls = () =>
      onRecord.mock.calls.length + onConsentChange.mock.calls.length + onIdentityChange.mock.calls.length;
    return { telemetry, reads, record, consentTo, instance, onRecord, onConsentChange, onIdentityChange, connectorCalls };
  };

  const stored = () => ({
    device: storage.data.get(DEVICE_KEY),
    session: (JSON.parse(storage.data.get(SESSION_KEY) ?? 'null') as { id: string } | null)?.id,
  });
  // Every post made by one client's channel instance.
  const postsOf = (instance: StandInInstance | undefined) => channel.posts().filter((call) => call.instance === instance);
  return { log, storage, channel, answer, writes: snapshotStore.writes, client, stored, postsOf };
}

// A complete snapshot with the given state and empty markers.
const snap = (state: TelemetryConsentState): TelemetryConsentSnapshot => ({ state, revocation: '', reset: '' });

const seeded = () => ({ [DEVICE_KEY]: 'stored-device', [SESSION_KEY]: storedSession('stored-session', T0 - SECOND) });

// Real timers for one turn, so a rejection nobody handled would be reported by then.
async function settle() {
  vi.useRealTimers();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function watchUnhandled() {
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  return {
    unhandled,
    stop: () => process.off('unhandledRejection', unhandled),
  };
}


// A source whose failure can be switched on and off, reading the page's stored answer otherwise.
type Fail = () => unknown;
const throwing: Fail = () => {
  throw new Error('stored answer unreadable');
};
const failures: [string, Fail][] = [
  ['throws', throwing],
  ["returns 'granted' as a bare string", () => 'granted'],
];

function switchable(p: ReturnType<typeof page>, how: Fail) {
  const mode = { failing: false };
  const source: TelemetryConsentSource = () => (mode.failing ? (how() as TelemetryConsentSnapshot) : p.answer.read());
  return { mode, source };
}

// The storage calls the page's stand-in saw while `run` ran, whichever client made them.
const touched = (p: ReturnType<typeof page>, run: () => void): StorageCall[] => {
  const before = p.storage.calls.length;
  run();
  return p.storage.calls.slice(before);
};

const pauseNotices = (): string[] =>
  infos.mock.calls.map((call: unknown[]) => String(call[0])).filter((text: string) => text.includes('could not be read'));
const hintNotices = (): string[] =>
  infos.mock.calls
    .map((call: unknown[]) => String(call[0]))
    .filter((text: string) => /records for connectors|holding is off/.test(text));
const recordNames = (c: { onRecord: { mock: { calls: { name: string }[][] } } }) => c.onRecord.mock.calls.map(([r]) => r.name);

const PAUSE_NOTICE =
  '[telemetry:dev] The consent source could not be read: consent is paused, connectors were told the state is unknown, and records are dropped until a read succeeds.';

// cpt-frontx-telemetry-dod-consent-gate-pause, cpt-frontx-telemetry-dod-consent-source-failing
describe.each(failures)('a pause at start, a source that %s', (_name, how) => {
  describe.each([false, true])('unsetCountsAsGranted %s', (unsetCountsAsGranted) => {
    const startPaused = (build: BuildKind = 'production') => {
      const p = page(seeded());
      p.answer.write('granted');
      const s = switchable(p, how);
      s.mode.failing = true;
      const c = p.client('b', { source: s.source, build, config: { consent: { unsetCountsAsGranted } } });
      return { p, s, c };
    };

    it('start() returns, connectors are told unknown once, nothing is passed or held, storage is not touched', () => {
      const { p, c } = startPaused();
      expect(() => c.telemetry.start()).not.toThrow();
      expect(c.onConsentChange.mock.calls).toEqual([['unknown']]);
      c.record();
      c.record();
      deliverEverything();
      expect(c.onRecord).not.toHaveBeenCalled();
      expect(p.storage.calls).toEqual([]);
      expect(hintNotices()).toEqual([]);
      // A later grant releases nothing: the list stayed empty during the pause.
      c.telemetry.setConsent('granted');
      deliverEverything();
      expect(c.onRecord).not.toHaveBeenCalled();
    });

    it('further failed reads add no consent change; the first successful read applies its state, gives the store its first mode and releases nothing', () => {
      const { p, s, c } = startPaused();
      expect(touched(p, () => c.telemetry.start())).toEqual([]);
      const a = p.client('a');
      a.telemetry.start();
      a.consentTo('granted');
      expect(touched(p, () => p.channel.deliverAll())).toEqual([]);
      a.consentTo('granted');
      expect(touched(p, () => p.channel.deliverAll())).toEqual([]);
      expect(c.onConsentChange.mock.calls).toEqual([['unknown']]);
      s.mode.failing = false;
      a.consentTo('granted');
      const reads = touched(p, () => p.channel.deliverAll());
      expect(c.onConsentChange.mock.calls).toEqual([['unknown'], ['granted']]);
      // The first mode is browser storage: the stored device identifier is read and taken over.
      expect(reads).toContainEqual({ op: 'get', key: DEVICE_KEY });
      expect(c.record()?.device).toBe('stored-device');
    });
  });
});

describe('a pause at start and the start hint', () => {
  it('shows the hint at the first successful read when the answer is not granted, not before', () => {
    const p = page(seeded());
    const s = switchable(p, throwing);
    s.mode.failing = true;
    const c = p.client('b', { source: s.source, build: 'development', config: { consent: { unsetCountsAsGranted: true } } });
    const a = p.client('a');
    a.telemetry.start();
    // The connector got unknown, not granted, although the option counts unknown as granted.
    expect(touched(p, () => c.telemetry.start())).toEqual([]);
    expect(c.onConsentChange.mock.calls).toEqual([['unknown']]);
    expect(hintNotices()).toEqual([]);
    expect(pauseNotices()).toEqual([PAUSE_NOTICE]);
    s.mode.failing = false;
    a.consentTo('denied');
    const first = touched(p, () => p.channel.deliverAll());
    expect(c.onConsentChange.mock.calls).toEqual([['unknown'], ['denied']]);
    expect(hintNotices()).toHaveLength(1);
    expect(hintNotices()[0]).toContain('consent is denied');
    // The store's first mode for a denial removes both keys.
    expect(first).toContainEqual({ op: 'remove', key: DEVICE_KEY });
    expect(first).toContainEqual({ op: 'remove', key: SESSION_KEY });
  });

  it('with unsetCountsAsGranted on, an unknown read ends the pause in a grant and shows no hint', () => {
    const p = page(seeded());
    const s = switchable(p, throwing);
    s.mode.failing = true;
    const c = p.client('b', { source: s.source, build: 'development', config: { consent: { unsetCountsAsGranted: true } } });
    const a = p.client('a');
    a.telemetry.start();
    c.telemetry.start();
    s.mode.failing = false;
    a.consentTo('unknown');
    const first = touched(p, () => p.channel.deliverAll());
    expect(c.onConsentChange.mock.calls).toEqual([['unknown'], ['granted']]);
    expect(hintNotices()).toEqual([]);
    // The first mode is browser storage: it reads what is stored.
    expect(first.some((call) => call.op === 'get')).toBe(true);
  });

  it('a started-paused client shows the hint for unknown with holding on, at the first read', () => {
    const p = page(seeded());
    const s = switchable(p, throwing);
    s.mode.failing = true;
    const c = p.client('b', { source: s.source, build: 'development' });
    const a = p.client('a');
    a.telemetry.start();
    c.telemetry.start();
    expect(hintNotices()).toEqual([]);
    s.mode.failing = false;
    a.consentTo('unknown');
    p.channel.deliverAll();
    expect(c.onConsentChange.mock.calls).toEqual([['unknown']]);
    expect(hintNotices()).toHaveLength(1);
    expect(hintNotices()[0]).toContain('consent is unknown');
  });
});

describe.each(failures)('a pause after start, a source that %s', (_name, how) => {
  // Ten records pending under unknown, then the source fails on a consent message.
  const pausedWithTen = (build: BuildKind = 'production') => {
    const p = page(seeded());
    const s = switchable(p, how);
    const a = p.client('a');
    const c = p.client('b', { source: s.source, build });
    a.telemetry.start();
    c.telemetry.start();
    for (let i = 0; i < 10; i += 1) {
      c.telemetry.logEvent(`pending_${i}`);
    }
    expect(c.onRecord).not.toHaveBeenCalled();
    s.mode.failing = true;
    a.consentTo('granted');
    const x = { p, s, a, c, touched: [] as StorageCall[] };
    deliver(x);
    return x;
  };
  type Paused = ReturnType<typeof pausedWithTen>;
  // Delivers the tab messages and keeps the storage calls the delivery caused.
  const deliver = (x: Pick<Paused, 'p' | 'touched'>) => {
    x.touched.push(...touched(x.p, () => x.p.channel.deliverAll()));
  };
  const endWith = (x: Paused, state: TelemetryConsentState) => {
    x.s.mode.failing = false;
    x.a.consentTo(state);
    x.p.channel.deliverAll();
  };
  const pendingNames = (x: Paused) => recordNames(x.c).filter((name) => name.startsWith('pending_'));

  it('tells connectors unknown once per pause, drops records, keeps the list, touches no storage', () => {
    const x = pausedWithTen();
    expect(x.c.onConsentChange.mock.calls).toEqual([['unknown'], ['unknown']]);
    x.c.record();
    x.c.telemetry.logEvent('during_pause');
    deliverEverything();
    expect(x.c.onRecord).not.toHaveBeenCalled();
    x.a.consentTo('granted');
    deliver(x);
    expect(x.c.onConsentChange.mock.calls).toEqual([['unknown'], ['unknown']]);
    expect(x.touched).toEqual([]);
    // The ten are still pending: a read that ends the pause releases them, and not the record
    // made during the pause.
    endWith(x, 'granted');
    deliverEverything();
    expect(pendingNames(x)).toEqual(Array.from({ length: 10 }, (_, i) => `pending_${i}`));
    expect(recordNames(x.c)).not.toContain('during_pause');
  });

  it('ends with granted: the ten are released in later tasks, not inside the call', () => {
    const x = pausedWithTen();
    endWith(x, 'granted');
    expect(x.c.onConsentChange.mock.calls.at(-1)).toEqual(['granted']);
    expect(x.c.onRecord).not.toHaveBeenCalled();
    deliverEverything();
    expect(pendingNames(x)).toHaveLength(10);
  });

  it('ends with unknown: the ten stay pending, and a later grant releases them', () => {
    const x = pausedWithTen();
    endWith(x, 'unknown');
    deliverEverything();
    expect(x.c.onRecord).not.toHaveBeenCalled();
    x.c.telemetry.setConsent('granted');
    deliverEverything();
    expect(pendingNames(x)).toHaveLength(10);
  });

  it('ends with denied: the list is emptied', () => {
    const x = pausedWithTen();
    endWith(x, 'denied');
    expect(x.c.onConsentChange.mock.calls.at(-1)).toEqual(['denied']);
    x.c.telemetry.setConsent('granted');
    deliverEverything();
    expect(x.c.onRecord).not.toHaveBeenCalled();
  });

  it('a denial during the pause applies at once, empties the list and removes both keys', () => {
    const x = pausedWithTen();
    x.c.telemetry.setConsent('denied');
    expect(x.c.onConsentChange.mock.calls.at(-1)).toEqual(['denied']);
    expect(x.p.stored()).toEqual({ device: undefined, session: undefined });
    x.c.telemetry.setConsent('granted');
    deliverEverything();
    expect(x.c.onRecord).not.toHaveBeenCalled();
  });

  it('a grant during the pause passes nothing until the pause ends', () => {
    const x = pausedWithTen();
    const callsBefore = x.c.onConsentChange.mock.calls.length;
    x.c.telemetry.setConsent('granted');
    deliverEverything();
    expect(x.c.onConsentChange.mock.calls).toHaveLength(callsBefore);
    expect(x.c.onRecord).not.toHaveBeenCalled();
    // The pause ends with an unknown read; the grant the application set takes effect then.
    x.s.mode.failing = false;
    x.a.telemetry.setConsent('unknown');
    currentWebLocks()?.grantAll();
    x.p.channel.deliverAll();
    expect(x.c.onConsentChange.mock.calls.at(-1)).toEqual(['granted']);
    deliverEverything();
    expect(pendingNames(x)).toHaveLength(10);
  });

  it('an identify during the pause reaches no connector until the pause ends under a grant', () => {
    const x = pausedWithTen();
    x.c.telemetry.identify('user-x');
    expect(x.c.onIdentityChange).not.toHaveBeenCalled();
    endWith(x, 'granted');
    expect(x.c.onIdentityChange.mock.calls).toEqual([['user-x']]);
  });

  it('the store keeps its identifiers: a record during the pause carries the same device identifier', () => {
    const x = pausedWithTen();
    const before = x.c.record();
    const during = x.c.record();
    expect(during?.device).toBe(before?.device);
    expect(x.touched).toEqual([]);
  });

  it('shows one notice at the first failure, none 30 seconds later, one more after 61 seconds', () => {
    const x = pausedWithTen('development');
    expect(pauseNotices()).toEqual([PAUSE_NOTICE]);
    vi.advanceTimersByTime(30 * SECOND);
    x.a.consentTo('granted');
    deliver(x);
    expect(pauseNotices()).toEqual([PAUSE_NOTICE]);
    vi.advanceTimersByTime(31 * SECOND);
    x.a.consentTo('granted');
    deliver(x);
    expect(pauseNotices()).toEqual([PAUSE_NOTICE, PAUSE_NOTICE]);
  });

  it('a production build shows no notice', () => {
    pausedWithTen('production');
    expect(pauseNotices()).toEqual([]);
  });
});

describe('a pause with a denied client', () => {
  it('tells connectors nothing, and they stay at denied', () => {
    const p = page();
    p.answer.write('denied');
    const s = switchable(p, throwing);
    const a = p.client('a');
    const c = p.client('b', { source: s.source });
    a.telemetry.start();
    c.telemetry.start();
    expect(c.onConsentChange.mock.calls).toEqual([['denied']]);
    s.mode.failing = true;
    a.consentTo('denied');
    p.channel.deliverAll();
    expect(c.onConsentChange.mock.calls).toEqual([['denied']]);
  });
});

describe('an incomplete snapshot on a consent message', () => {
  it('pauses the gate like a failed read', () => {
    const p = page();
    p.answer.write('granted');
    let incomplete = false;
    const c = p.client('b', {
      source: () => (incomplete ? ({ state: 'granted', reset: '' } as unknown as TelemetryConsentSnapshot) : p.answer.read()),
    });
    const a = p.client('a');
    a.telemetry.start();
    c.telemetry.start();
    expect(c.onConsentChange.mock.calls).toEqual([['granted']]);
    incomplete = true;
    a.consentTo('granted');
    p.channel.deliverAll();
    expect(c.onConsentChange.mock.calls).toEqual([['granted'], ['unknown']]);
    c.record();
    expect(c.onRecord).not.toHaveBeenCalled();
  });
});

describe('the page-hide pass while paused', () => {
  it('passes no record and the flush still follows', () => {
    const p = page(seeded());
    const s = switchable(p, throwing);
    const events: string[] = [];
    const connector: TelemetryConnector = {
      onRecord: (r) => void events.push(`rec:${r.name}`),
      onFlush: () => void events.push('flush'),
    };
    const a = p.client('a');
    const c = p.client('b', { source: s.source, connectors: [connector] });
    a.telemetry.start();
    c.telemetry.start();
    c.telemetry.logEvent('pending');
    s.mode.failing = true;
    a.consentTo('granted');
    p.channel.deliverAll();
    events.length = 0;
    window.dispatchEvent(new Event('pagehide'));
    expect(events).toEqual(['flush']);
  });
});

// A source that fails at start for each of the seven kinds, with the option off and on.
describe.each([false, true])('every failing source kind at start, unsetCountsAsGranted %s', (unsetCountsAsGranted) => {
  const kinds: [string, () => unknown][] = [
    ['throws', throwing],
    ['returns undefined', () => undefined],
    ["returns 'granted' as a bare string", () => 'granted'],
    ['returns an object without a state', () => ({ revocation: '', reset: '' })],
    ["returns an object whose state is 'yes'", () => ({ state: 'yes', revocation: '', reset: '' })],
    ['returns a promise of a granted snapshot', () => Promise.resolve(snap('granted'))],
    ['returns a promise that rejects', () => Promise.reject(new Error('read later'))],
  ];
  it.each(kinds)('a source that %s', async (_name, failing) => {
    const watch = watchUnhandled();
    const p = page(seeded());
    const c = p.client('a', { source: failing as TelemetryConsentSource, config: { consent: { unsetCountsAsGranted } } });
    expect(() => c.telemetry.start()).not.toThrow();
    expect(c.onConsentChange.mock.calls).toEqual([['unknown']]);
    c.record();
    expect(c.onRecord).not.toHaveBeenCalled();
    expect(p.storage.calls).toEqual([]);
    await settle();
    watch.stop();
    expect(watch.unhandled).not.toHaveBeenCalled();
  });
});

describe('a reset during a pause', () => {
  it('drops the identity kept during the pause: no connector gets it when the pause ends', () => {
    const answer = sharedAnswer({ state: 'granted', revocation: 'r0', reset: 'x0' });
    const log: string[] = [];
    const telemetry = createTelemetryWithBuildKind(
      {
        appName: 'app',
        appVersion: '1',
        autocapture: false,
        navigationCapture: false,
        connectors: [
          {
            onRecord: (r) => void log.push(`rec:${r.name}:${String((r as { context_user_id?: unknown }).context_user_id)}`),
            onIdentityChange: (id) => void log.push(`id:${String(id)}`),
          },
        ],
        consent: { consentSource: answer.consentSource, consentWriter: answer.consentWriter },
      } as TelemetryConfig,
      'production',
    );
    built.push(telemetry);
    telemetry.start();
    answer.failReads('throw');
    vi.advanceTimersByTime(1100);
    telemetry.identify('userA' as TelemetryUserId);
    telemetry.resetIdentity();
    deliverEverything();
    answer.restoreReads();
    vi.advanceTimersByTime(1100);
    deliverEverything();
    telemetry.logEvent('after');
    expect(log.join(' ')).not.toContain('userA');
  });
});
