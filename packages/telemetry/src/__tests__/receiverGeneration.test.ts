// Verifies the receiver half of cpt-frontx-telemetry-dod-microfrontend-reporting-protocol-version,
// cpt-frontx-telemetry-dod-microfrontend-reporting-generation-check,
// cpt-frontx-telemetry-dod-microfrontend-reporting-page-reference, the client-level half of
// cpt-frontx-telemetry-dod-microfrontend-reporting-tracker-generation, and the version notice of
// cpt-frontx-telemetry-dod-microfrontend-reporting-dev-notices.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { BuildKind } from '../build/kind';
import type { TelemetryConnector } from '../connectors/types';
import { createTelemetryReporter, type TelemetryReporter } from '../reporter';
import type { TelemetryReportPayload } from '../reporting/payload';
import { createTelemetryWithBuildKind } from '../services/telemetry';
import type { TelemetryRecord, TelemetryUserId } from '../utils/eventTypes';
import { consentOptions, sharedAnswer } from './helpers/consentAnswer';
import { withProtocol } from './helpers/report';
import { settle } from './helpers/settle';

const PAGE = '0b8a9c2e-1f3d-4a5b-8c6d-7e8f9a0b1c2d';
const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({}) });
let errors: ReturnType<typeof vi.spyOn>;
let infos: ReturnType<typeof vi.spyOn>;
let pathCount = 0;

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
  for (const method of ['log', 'warn', 'groupCollapsed', 'groupEnd'] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  infos = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Delivered = { record: TelemetryRecord; user: TelemetryUserId | undefined };

type Options = {
  buildKind?: BuildKind;
  collectorOnly?: boolean;
  navigation?: boolean;
  unsetCountsAsGranted?: boolean;
  onRecord?: (record: TelemetryRecord) => void;
};

function client(options: Options = {}) {
  const delivered: Delivered[] = [];
  let user: TelemetryUserId | undefined;
  const connector: TelemetryConnector = {
    onRecord: (record) => {
      delivered.push({ record, user });
      options.onRecord?.(record);
    },
    onIdentityChange: (id) => {
      user = id;
    },
  };
  const telemetry = createTelemetryWithBuildKind(
    {
      appName: 'shell',
      appVersion: '1',
      autocapture: false,
      navigationCapture: options.navigation ?? false,
      consent: consentOptions(sharedAnswer(), { unsetCountsAsGranted: options.unsetCountsAsGranted ?? true }),
      url: 'https://collector.test/events',
      namespace: 'shell',
      connectors: options.collectorOnly ? [] : [connector],
      verbose: true,
    } as never,
    options.buildKind ?? 'production',
  ).start();
  onTestFinished(() => telemetry.destroy());
  const billing = () => delivered.filter((d) => d.record.name.startsWith('billing.') || d.record.name.startsWith('frontx.'));
  const ids = () => billing().map((d) => (d.record.data as { id?: string } | undefined)?.id ?? d.record.name);
  return { telemetry, delivered, billing, ids };
}

const entry = (over: Record<string, unknown> = {}) => ({
  kind: 'declared',
  name: 'billing.paid',
  time_produced: 1000,
  ...over,
});
const bare = (over: Record<string, unknown> = {}) => ({
  namespace: 'billing',
  mfe_entry_id: 'billing-entry',
  entries: [entry()],
  ...over,
});
const posted = () => fetchMock.mock.calls.map(([, init]) => String((init as RequestInit).body)).join('');
const receiverLines = () =>
  (errors.mock.calls as unknown[][]).filter((call) => String(call[0]).includes('microfrontend'));
const generationLines = () =>
  (errors.mock.calls as unknown[][]).filter((call) => String(call[0]).includes('not of the current generation'));
const versionNotices = () =>
  (infos.mock.calls as unknown[][]).filter((call) => call.join(' ').includes('protocol version'));

describe('the protocol version', () => {
  it.each([
    ['missing', undefined],
    ['0', 0],
    ['-1', -1],
    ['1.5', 1.5],
    ['null', null],
    ["the string '1'", '1'],
  ])('%s: refused with one logger line, no notice, nothing delivered or queued', (_label, version) => {
    const { telemetry, billing } = client({ buildKind: 'development' });
    const collecting = client({ buildKind: 'development', collectorOnly: true });
    errors.mockClear();
    infos.mockClear();
    const value = withProtocol(bare({ protocol_version: version }));
    telemetry.receiveReport(value);
    expect(receiverLines()).toHaveLength(1);
    expect(String(receiverLines()[0][0])).toContain('protocol version is missing or not a positive integer');
    expect(versionNotices()).toEqual([]);
    expect(infos).not.toHaveBeenCalled();
    collecting.telemetry.receiveReport(value);
    collecting.telemetry.destroy();
    expect(billing()).toEqual([]);
    expect(posted()).not.toContain('billing.paid');
  });

  it('a payload without the key is refused like one set to undefined', () => {
    const { telemetry, billing } = client();
    const value: Record<string, unknown> = withProtocol(bare());
    delete value.protocol_version;
    errors.mockClear();
    telemetry.receiveReport(value);
    expect(receiverLines()).toHaveLength(1);
    expect(billing()).toEqual([]);
  });

  it.each(['development', 'production'] as const)('version 2 twice under %s: both refused, one notice naming 2 in development', (kind) => {
    const { telemetry, billing } = client({ buildKind: kind });
    infos.mockClear();
    errors.mockClear();
    telemetry.receiveReport(withProtocol(bare({ protocol_version: 2 })));
    telemetry.receiveReport(withProtocol(bare({ protocol_version: 2 })));
    expect(billing()).toEqual([]);
    expect(receiverLines()).toHaveLength(2);
    expect(versionNotices()).toHaveLength(kind === 'development' ? 1 : 0);
    if (kind === 'development') {
      expect(versionNotices()[0].join(' ')).toContain('protocol version 2');
      expect(versionNotices()[0].join(' ')).toContain('supports protocol version 1');
    }
    // Another version gets its own notice.
    telemetry.receiveReport(withProtocol(bare({ protocol_version: 3 })));
    expect(versionNotices()).toHaveLength(kind === 'development' ? 2 : 0);
  });

  it('version 2 with a namespace of 65 characters: only the version notice, and no namespace claimed', () => {
    const { telemetry, ids } = client({ buildKind: 'development' });
    infos.mockClear();
    telemetry.receiveReport(withProtocol(bare({ protocol_version: 2, namespace: 'n'.repeat(65) })));
    expect(infos).toHaveBeenCalledTimes(1);
    expect(versionNotices()).toHaveLength(1);
    // No claim was made for the namespace of a refused version: another entry identity takes it.
    telemetry.receiveReport(withProtocol(bare({ protocol_version: 2, mfe_entry_id: 'first' })));
    telemetry.receiveReport(withProtocol(bare({ mfe_entry_id: 'second', entries: [entry({ data: { id: 'kept' } })] })));
    expect(ids()).toEqual(['kept']);
  });

  it('reads no other field of a payload refused for its version', () => {
    const { telemetry } = client();
    const read: string[] = [];
    const value = {
      protocol_version: 2,
      get namespace() {
        read.push('namespace');
        return 'billing';
      },
      get mfe_entry_id() {
        read.push('mfe_entry_id');
        return 'billing-entry';
      },
      get entries() {
        read.push('entries');
        return [entry()];
      },
    };
    telemetry.receiveReport(value);
    telemetry.receiveReport({
      protocol_version: 'x',
      get namespace() {
        read.push('namespace');
        return 'billing';
      },
    });
    expect(read).toEqual([]);
  });

  it('version 1 with an unknown top-level field: accepted, and nothing of the field on the record', () => {
    const { telemetry, billing } = client();
    telemetry.receiveReport(withProtocol(bare({ catalog_version: '7', extra: { x: 1 } })));
    expect(billing()).toHaveLength(1);
    const record = billing()[0].record as Record<string, unknown>;
    expect(record).not.toHaveProperty('catalog_version');
    expect(record).not.toHaveProperty('extra');
    expect(record).not.toHaveProperty('protocol_version');
    expect(JSON.stringify(record)).not.toContain('catalog_version');
  });
});

describe('the page reference of an entry', () => {
  it.each([
    ['a number', 5],
    ['an empty string', ''],
    ['a string of 37 characters', `${PAGE}0`],
    ['an identifier in upper case', PAGE.toUpperCase()],
    ['a path', '/orders/42'],
    ['an object', { id: PAGE }],
  ])('%s: dropped on its own with one logger line that does not hold the value', (_label, page) => {
    const { telemetry, ids } = client();
    errors.mockClear();
    telemetry.receiveReport(
      withProtocol(
        bare({
          entries: [
            entry({ data: { id: 'before' }, page: PAGE }),
            entry({ data: { id: 'bad' }, page }),
            entry({ data: { id: 'after' } }),
          ],
        }),
      ),
    );
    expect(ids()).toEqual(['before', 'after']);
    expect(receiverLines()).toHaveLength(1);
    const line = (receiverLines()[0] as unknown[]).map(String).join(' ');
    expect(line).toContain('page');
    if (typeof page === 'string' && page !== '') {
      expect(line).not.toContain(page);
    }
    expect(line).not.toContain('42');
  });

  it.each([
    ['without page', {}],
    ['with page null', { page: null }],
    ['with page undefined', { page: undefined }],
  ])('an entry %s is accepted with no caused_by_id, while the shell has a page view', (_label, over) => {
    const { telemetry, billing } = client({ navigation: true });
    window.history.pushState({}, '', `/stamp-none-${(pathCount += 1)}`);
    expect(telemetry.reportContext().page).not.toBeNull();
    telemetry.receiveReport(withProtocol(bare({ entries: [entry(over)] })));
    expect(billing()).toHaveLength(1);
    expect(billing()[0].record).not.toHaveProperty('caused_by_id');
  });

  it("a stated page reference becomes caused_by_id in place of the shell's current page view", () => {
    const { telemetry, billing } = client({ navigation: true });
    window.history.pushState({}, '', `/stamp-some-${(pathCount += 1)}`);
    telemetry.receiveReport(withProtocol(bare({ entries: [entry({ page: PAGE })] })));
    expect(billing()[0].record.caused_by_id).toBe(PAGE);
    // A shell record still gets the current page view.
    telemetry.logEvent('shell.after');
  });
});

describe('the generation of an entry', () => {
  function atGeneration(target: number) {
    const side = client();
    for (let g = 0; g < target; g += 1) {
      side.telemetry.resetIdentity();
      settle();
    }
    expect(side.telemetry.reportContext().generation).toBe(target);
    return side;
  }

  it.each([
    ['missing', undefined],
    ["the string '0'", 'S'],
    ['0.5 above the current one', 'HALF'],
    ['-1', -1],
    ['the current one plus 1', 'PLUS'],
    ['the current one minus 1', 'MINUS'],
    ['NaN', Number.NaN],
    ['null', null],
  ])('%s: dropped on its own, the current entry delivered, one log line with the count', (_label, marker) => {
    const { telemetry, ids } = atGeneration(2);
    const current = telemetry.reportContext().generation;
    const value =
      marker === 'S'
        ? String(current)
        : marker === 'HALF'
          ? current + 0.5
          : marker === 'PLUS'
            ? current + 1
            : marker === 'MINUS'
              ? current - 1
              : marker;
    const bad = entry({ data: { id: 'bad' } }) as Record<string, unknown>;
    if (marker !== undefined) {
      bad.generation = value;
    }
    errors.mockClear();
    telemetry.receiveReport({
      protocol_version: 1,
      namespace: 'billing',
      mfe_entry_id: 'billing-entry',
      entries: [entry({ data: { id: 'ok-1' }, generation: current }), bad, bad, entry({ data: { id: 'ok-2' }, generation: current })],
    });
    expect(ids()).toEqual(['ok-1', 'ok-2']);
    expect(generationLines()).toHaveLength(1);
    expect(String(generationLines()[0][0])).toContain('2 microfrontend entries were dropped');
    expect(generationLines()[0]).toHaveLength(1);
  });

  it('one log line names one entry in the singular, and no line is written when none is dropped', () => {
    const { telemetry } = atGeneration(1);
    errors.mockClear();
    telemetry.receiveReport(withProtocol(bare(), 1));
    expect(generationLines()).toEqual([]);
    telemetry.receiveReport(withProtocol(bare(), 0));
    expect(generationLines()).toHaveLength(1);
    expect(String(generationLines()[0][0])).toContain('1 microfrontend entry was dropped');
  });

  it('raises no development notice for a dropped entry, and the log line holds no part of it', () => {
    const { telemetry } = client({ buildKind: 'development' });
    telemetry.resetIdentity();
    settle();
    infos.mockClear();
    errors.mockClear();
    telemetry.receiveReport(withProtocol(bare({ entries: [entry({ name: 'billing.secret_name', data: { id: 'secret' } })] }), 0));
    expect(infos).not.toHaveBeenCalled();
    expect(generationLines()).toHaveLength(1);
    expect(generationLines()[0].map(String).join(' ')).not.toMatch(/secret|billing/);
  });

  it('a batch with mixed generations keeps the entries of the current one, in order', () => {
    const { telemetry, ids } = atGeneration(3);
    telemetry.receiveReport({
      protocol_version: 1,
      namespace: 'billing',
      mfe_entry_id: 'billing-entry',
      entries: [0, 3, 1, 3, 4, 2, 3].map((g, i) => entry({ data: { id: `e${i}-g${g}` }, generation: g })),
    });
    expect(ids()).toEqual(['e1-g3', 'e3-g3', 'e6-g3']);
  });

  it('10 error entries of an older generation use no allowance: the 10 of the current one are recorded', () => {
    const { telemetry, billing } = atGeneration(1);
    const errorEntry = (generation: number, i: number) => ({
      kind: 'package',
      name: 'frontx.error_occurred',
      data: { error_kind: 'invoice_load_failed', n: i },
      time_produced: 1000,
      generation,
    });
    telemetry.receiveReport({
      protocol_version: 1,
      namespace: 'billing',
      mfe_entry_id: 'billing-entry',
      entries: [
        ...Array.from({ length: 10 }, (_, i) => errorEntry(0, i)),
        ...Array.from({ length: 10 }, (_, i) => errorEntry(1, i)),
      ],
    });
    const recorded = billing().filter((d) => d.record.name === 'frontx.error_occurred');
    expect(recorded).toHaveLength(10);
  });

  it('a collector-only client does not queue an entry of an older generation', () => {
    const collecting = client({ collectorOnly: true });
    collecting.telemetry.resetIdentity();
    settle();
    expect(collecting.telemetry.reportContext().generation).toBe(1);
    collecting.telemetry.receiveReport(
      withProtocol(bare({ entries: [entry({ name: 'billing.old', generation: 0 }), entry({ name: 'billing.current' })] }), 1),
    );
    collecting.telemetry.destroy();
    expect(posted()).toContain('billing.current');
    expect(posted()).not.toContain('billing.old');
  });

  it('a reset a connector handler applies while a payload is handled drops the later entries', () => {
    let reset = false;
    const side = client({
      onRecord: (record) => {
        if (record.name === 'billing.first' && !reset) {
          reset = true;
          side.telemetry.resetIdentity();
        }
      },
    });
    side.telemetry.receiveReport(
      withProtocol(
        bare({
          entries: [entry({ name: 'billing.first' }), entry({ name: 'billing.second' }), entry({ name: 'billing.third' })],
        }),
      ),
    );
    settle();
    expect(reset).toBe(true);
    expect(side.billing().map((d) => d.record.name)).toEqual(['billing.first']);
  });

  it('no record a connector receives has a key holding the generation or the page reference but caused_by_id', () => {
    const { telemetry, billing } = atGeneration(7);
    telemetry.receiveReport(withProtocol(bare({ entries: [entry({ page: PAGE })] }), 7));
    expect(billing()).toHaveLength(1);
    const record = billing()[0].record as Record<string, unknown>;
    expect(record).not.toHaveProperty('generation');
    expect(record).not.toHaveProperty('page');
    for (const [key, value] of Object.entries(record)) {
      if (key !== 'caused_by_id') {
        expect(JSON.stringify(value) ?? '').not.toContain(PAGE);
      }
      expect(value).not.toBe(7);
    }
  });

  it('a record held after receipt is dropped by the gate when a reset follows', () => {
    // Unknown and holding: the accepted record is held with the generation its entry states. A
    // reset applied after receipt makes that generation old, so the grant releases nothing of it.
    vi.useFakeTimers();
    const side = client({ unsetCountsAsGranted: false });
    side.telemetry.receiveReport(withProtocol(bare({ entries: [entry({ name: 'billing.held' })] })));
    side.telemetry.resetIdentity();
    settle();
    side.telemetry.setConsent('granted');
    settle();
    vi.advanceTimersByTime(2000);
    expect(side.billing()).toEqual([]);
  });
});

describe('a reporter wired to the client: nothing reaches a connector with the next user', () => {
  function wired(options: Options = {}) {
    vi.useFakeTimers();
    const side = client(options);
    const sent: TelemetryReportPayload[] = [];
    const reporter: TelemetryReporter<{ 'billing.paid': { id: string } }> = createTelemetryReporter<{
      'billing.paid': { id: string };
    }>({
      namespace: 'billing',
      entryId: 'billing-entry',
      send: (payload) => {
        sent.push(payload);
        side.telemetry.receiveReport(payload);
      },
      acceptsReportsSource: (listener) => listener(true),
      reportContext: () => side.telemetry.reportContext(),
    });
    onTestFinished(() => reporter.dispose());
    return { ...side, reporter, sent };
  }

  it('records made before a reset, handed over after it and after identify(next), never reach the connector', () => {
    const { telemetry, reporter, billing, delivered, sent } = wired();
    telemetry.identify('first');
    settle();
    reporter.record('billing.paid', { id: 'before-reset-1' });
    reporter.record('billing.paid', { id: 'before-reset-2' });
    telemetry.resetIdentity();
    settle();
    telemetry.identify('next');
    settle();
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(1);
    expect(sent[0].entries.map((e) => e.generation)).toEqual([0, 0]);
    expect(billing()).toEqual([]);
    reporter.record('billing.paid', { id: 'after-reset' });
    vi.advanceTimersByTime(1000);
    expect(billing().map((d) => [(d.record.data as { id: string }).id, d.user])).toEqual([['after-reset', 'next']]);
    expect(delivered.every((d) => !(String(JSON.stringify(d.record.data)).includes('before-reset')))).toBe(true);
  });

  it('records made before a denial, handed over after a grant, never reach the connector', () => {
    const { telemetry, reporter, billing } = wired();
    reporter.record('billing.paid', { id: 'before-denial' });
    telemetry.setConsent('denied');
    settle();
    telemetry.setConsent('granted');
    settle();
    telemetry.identify('next');
    settle();
    vi.advanceTimersByTime(1000);
    expect(billing()).toEqual([]);
    reporter.record('billing.paid', { id: 'after-grant' });
    vi.advanceTimersByTime(1000);
    expect(billing().map((d) => (d.record.data as { id: string }).id)).toEqual(['after-grant']);
  });

  it("a record's caused_by_id is the first page view's, though the shell moved on before the hand-over", () => {
    const { telemetry, reporter, billing, delivered } = wired({ navigation: true });
    window.history.pushState({}, '', `/stamp-first-${(pathCount += 1)}`);
    const first = telemetry.reportContext().page;
    expect(first).toEqual(expect.any(String));
    reporter.record('billing.paid', { id: 'on-first' });
    window.history.pushState({}, '', `/stamp-second-${(pathCount += 1)}`);
    const second = telemetry.reportContext().page;
    expect(second).not.toBe(first);
    vi.advanceTimersByTime(1000);
    expect(billing()).toHaveLength(1);
    const record = billing()[0].record;
    expect(record.caused_by_id).toBe(first);
    expect(delivered.find((d) => d.record.id === second)?.record.name).toBe('page_view');
    // The context the shell has at receipt: session, device and locale fields added on arrival.
    expect(record.context_session_id).toEqual(expect.any(String));
    expect(record.context_device_id).toEqual(expect.any(String));
    expect(record.context_language).toEqual(expect.any(String));
  });

  it.each(['reset', 'denial and grant'] as const)(
    'a flow attempt started before a %s records nothing after it',
    (change) => {
      const { telemetry, reporter, billing } = wired();
      const tracker = reporter.createFlowTracker({ flowId: 'checkout', steps: ['address', 'payment'] });
      tracker.start();
      tracker.stepViewed('address');
      reporter.flush();
      const attempt = (billing()[0].record.data as { attempt_id: string }).attempt_id;
      expect(billing().map((d) => d.record.name)).toEqual(['frontx.flow_started', 'frontx.flow_step_viewed']);
      if (change === 'reset') {
        telemetry.resetIdentity();
      } else {
        telemetry.setConsent('denied');
        settle();
        telemetry.setConsent('granted');
      }
      settle();
      // Later than the time a denial ended, so only the generation can keep the calls below out.
      vi.advanceTimersByTime(10);
      tracker.stepViewed('payment');
      tracker.validationFailed('email', 'format');
      tracker.stepFailed();
      tracker.stepCompleted();
      tracker.stepWentBack();
      tracker.complete();
      tracker.cancel();
      reporter.flush();
      vi.advanceTimersByTime(1000);
      expect(billing()).toHaveLength(2);
      tracker.start();
      tracker.complete();
      reporter.flush();
      const after = billing().slice(2).map((d) => d.record.data as { attempt_id: string; sequence_number: number });
      expect(after.map((d) => d.sequence_number)).toEqual([1, 2]);
      expect(after.every((d) => d.attempt_id !== attempt)).toBe(true);
    },
  );
});
