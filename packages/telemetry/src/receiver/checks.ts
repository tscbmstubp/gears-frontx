// @cpt-dod:cpt-frontx-telemetry-dod-microfrontend-reporting-payload-check:p1
// @cpt-dod:cpt-frontx-telemetry-dod-microfrontend-reporting-names:p1
// @cpt-dod:cpt-frontx-telemetry-dod-microfrontend-reporting-data-cap:p1
// @cpt-dod:cpt-frontx-telemetry-dod-microfrontend-reporting-namespace-owner:p1

// The receiver's three checks: the payload check, the namespace claim and the entry check. A
// client creates one set of state (claims and notice lists) and passes it to each check.
import type { BuildKind } from '../build/kind';
import { JsonLikeBudgetError, toJsonLike } from '../connectors/jsonLike';
import type { Inspector } from '../inspector/inspector';
import type { TelemetryReportEntry, TelemetryReportPayload } from '../reporting/payload';
import { createNoticeKeys, pairKey, shortenQuoted, type NoticeKeys } from '../utils/noticeKeys';
import type { TelemetryLoggerService } from '../utils/logger';

export const MAX_NAMESPACE_LENGTH = 64;
export const MAX_ENTRY_ID_LENGTH = 256;
export const MAX_ENTRIES = 100;
export const MAX_EVENT_NAME_LENGTH = 128;
export const MAX_DATA_BYTES = 2048;
export const MAX_CLAIMS = 64;

// The copy of an entry's data stops after this many visited values. A JSON value takes at least
// one character and, past the first, a separator, so more than 1024 values serialize to more than
// 2048 bytes. The budget is twice that, which leaves room for values the copy visits but the JSON
// leaves out (an undefined property); any input over it is dropped as over the data cap.
export const COPY_NODE_BUDGET = 2 * 1024;

// Names a package-defined entry may carry. Empty here; later features add their names.
export const PACKAGE_DEFINED_NAMES: ReadonlySet<string> = new Set<string>();

export type AcceptedEntry = {
  kind: 'declared' | 'package';
  name: string;
  data?: Record<string, unknown>;
  time_produced: number;
};

export type ReceiverChecksState = {
  shellNamespace: string | undefined;
  inspector: Pick<Inspector, 'notice'>;
  logger: Pick<TelemetryLoggerService, 'logError'>;
  /** Namespace to the entry identity that claimed it. */
  claims: Map<string, string>;
  notices: {
    longNamespace: NoticeKeys;
    longEntryId: NoticeKeys;
    shellClaim: NoticeKeys;
    claimLimit: NoticeKeys;
    taken: NoticeKeys;
    longName: NoticeKeys;
    oversize: NoticeKeys;
  };
};

export function createReceiverChecksState(options: {
  shellNamespace: string | undefined;
  inspector: Pick<Inspector, 'notice'>;
  logger: Pick<TelemetryLoggerService, 'logError'>;
  buildKind: BuildKind;
}): ReceiverChecksState {
  const keys = () => createNoticeKeys(options.buildKind);
  return {
    shellNamespace: options.shellNamespace,
    inspector: options.inspector,
    logger: options.logger,
    claims: new Map(),
    notices: {
      longNamespace: keys(),
      longEntryId: keys(),
      shellClaim: keys(),
      claimLimit: keys(),
      taken: keys(),
      longName: keys(),
      oversize: keys(),
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isReservedNamespace(namespace: string): boolean {
  return (
    namespace === 'frontx' ||
    namespace === 'page_view' ||
    namespace === 'session_start' ||
    namespace.startsWith('autocapture_')
  );
}

// @cpt-algo:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1
export function checkPayload(
  value: unknown,
  state: ReceiverChecksState,
): TelemetryReportPayload | undefined {
  let refusal: string | undefined;
  const payload = isPlainObject(value) ? value : undefined;
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-check-object
  if (!payload) {
    refusal = 'it is not an object';
  }
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-check-object
  const namespace = payload?.namespace;
  const entryId = payload?.mfe_entry_id;
  const entries = payload?.entries;
  if (payload) {
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-check-namespace
    if (
      typeof namespace !== 'string' ||
      namespace === '' ||
      namespace.includes('.') ||
      namespace.length > MAX_NAMESPACE_LENGTH ||
      isReservedNamespace(namespace)
    ) {
      refusal = 'its namespace is not valid';
      // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-long-namespace-notice
      if (
        typeof namespace === 'string' &&
        namespace.length > MAX_NAMESPACE_LENGTH &&
        state.notices.longNamespace.firstTime(shortenQuoted(namespace))
      ) {
        state.inspector.notice(
          `Telemetry: a microfrontend payload was refused, its namespace "${shortenQuoted(namespace)}" is longer than ${MAX_NAMESPACE_LENGTH} characters`,
        );
      }
      // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-long-namespace-notice
    }
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-check-namespace
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-check-entry-id
    if (typeof entryId !== 'string' || entryId === '' || entryId.length > MAX_ENTRY_ID_LENGTH) {
      refusal ??= 'its entry identity is not valid';
      // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-long-entry-id-notice
      if (
        typeof entryId === 'string' &&
        entryId.length > MAX_ENTRY_ID_LENGTH &&
        state.notices.longEntryId.firstTime(shortenQuoted(entryId))
      ) {
        state.inspector.notice(
          `Telemetry: a microfrontend payload for namespace "${shortenQuoted(String(namespace))}" was refused, its entry identity is longer than ${MAX_ENTRY_ID_LENGTH} characters`,
        );
      }
      // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-long-entry-id-notice
    }
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-check-entry-id
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-check-entries
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > MAX_ENTRIES) {
      refusal ??= 'its entries are not an array of 1 to 100';
    }
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-check-entries
  }
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-refuse
  if (refusal !== undefined) {
    state.logger.logError(`Telemetry: microfrontend payload refused, ${refusal}`);
    return undefined;
  }
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-refuse
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-ignore-unknown
  const accepted = {
    namespace: namespace as string,
    mfe_entry_id: entryId as string,
    entries: entries as TelemetryReportEntry[],
  };
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-ignore-unknown
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-return
  return accepted;
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-payload-check:p1:inst-pc-return
}

// @cpt-algo:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1
export function claimNamespace(
  state: ReceiverChecksState,
  namespace: string,
  entryId: string,
): boolean {
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-check-shell
  if (namespace === state.shellNamespace) {
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-shell-notice
    if (state.notices.shellClaim.firstTime(pairKey(shortenQuoted(namespace), shortenQuoted(entryId)))) {
      state.inspector.notice(
        `Telemetry: microfrontend "${shortenQuoted(entryId)}" claimed the shell's namespace "${shortenQuoted(namespace)}"; its payload was refused`,
      );
    }
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-shell-notice
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-refuse-shell
    return false;
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-refuse-shell
  }
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-check-shell
  const holder = state.claims.get(namespace);
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-check-claim-limit
  if (holder === undefined && state.claims.size >= MAX_CLAIMS) {
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-limit-notice
    if (state.notices.claimLimit.firstTime(pairKey(shortenQuoted(namespace), shortenQuoted(entryId)))) {
      state.inspector.notice(
        `Telemetry: the limit of ${MAX_CLAIMS} claimed microfrontend namespaces is reached; the payload of "${shortenQuoted(entryId)}" for namespace "${shortenQuoted(namespace)}" was refused`,
      );
    }
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-limit-notice
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-refuse-limit
    return false;
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-refuse-limit
  }
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-check-claim-limit
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-first-claim
  if (holder === undefined) {
    state.claims.set(namespace, entryId);
    return true;
  }
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-first-claim
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-same-entry
  if (holder === entryId) {
    return true;
  }
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-same-entry
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-taken
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-taken-notice
  if (state.notices.taken.firstTime(pairKey(shortenQuoted(namespace), shortenQuoted(entryId)))) {
    state.inspector.notice(
      `Telemetry: namespace "${shortenQuoted(namespace)}" is held by microfrontend "${shortenQuoted(holder)}"; the payload of "${shortenQuoted(entryId)}" was refused`,
    );
  }
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-taken-notice
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-refuse-taken
  return false;
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-refuse-taken
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-namespace-claim:p1:inst-nc-taken
}

function drop(state: ReceiverChecksState, reason: string, error?: unknown): undefined {
  if (error === undefined) {
    state.logger.logError(`Telemetry: microfrontend entry dropped, ${reason}`);
  } else {
    state.logger.logError(`Telemetry: microfrontend entry dropped, ${reason}`, error);
  }
  return undefined;
}

function dropOversize(state: ReceiverChecksState, namespace: string, name: string): undefined {
  const quotedName = shortenQuoted(name);
  if (state.notices.oversize.firstTime(quotedName)) {
    state.inspector.notice(
      `Telemetry: an event of namespace "${shortenQuoted(namespace)}" was dropped, the data of "${quotedName}" is larger than ${MAX_DATA_BYTES} bytes`,
    );
  }
  return drop(state, `the data of "${quotedName}" is over ${MAX_DATA_BYTES} bytes`);
}

// @cpt-algo:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1
export function checkEntry(
  state: ReceiverChecksState,
  entry: unknown,
  namespace: string,
): AcceptedEntry | undefined {
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-check-shape
  if (!isPlainObject(entry)) {
    return drop(state, 'its shape is not valid');
  }
  // Each field is read once; the checks and the accepted entry use only these values, so a getter
  // cannot pass a check and then return something else.
  const kind = entry.kind;
  const name = entry.name;
  const timeProduced = entry.time_produced;
  const rawData = entry.data;
  if (
    typeof name !== 'string' ||
    typeof timeProduced !== 'number' ||
    !Number.isFinite(timeProduced) ||
    (rawData !== undefined && !isPlainObject(rawData))
  ) {
    return drop(state, 'its shape is not valid');
  }
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-check-shape
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-ignore-unknown
  let data = rawData as Record<string, unknown> | undefined;
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-ignore-unknown
  const quotedName = shortenQuoted(name);
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-check-package
  if (kind === 'package') {
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-drop-unknown-package
    if (!PACKAGE_DEFINED_NAMES.has(name)) {
      return drop(state, `"${quotedName}" is not a package-defined name`);
    }
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-drop-unknown-package
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-check-package
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-check-declared
  } else if (kind === 'declared') {
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-drop-frontx
    if (name.split('.')[0] === 'frontx') {
      return drop(state, `"${quotedName}" is in the frontx namespace`);
    }
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-drop-frontx
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-drop-shipped-name
    if (name === 'page_view' || name === 'session_start' || name.startsWith('autocapture_')) {
      return drop(state, `"${quotedName}" is a name the package ships`);
    }
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-drop-shipped-name
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-drop-outside-namespace
    if (!name.startsWith(`${namespace}.`) || name.length <= namespace.length + 1) {
      return drop(state, `"${quotedName}" is outside the namespace "${shortenQuoted(namespace)}"`);
    }
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-drop-outside-namespace
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-drop-long-name
    if (name.length > MAX_EVENT_NAME_LENGTH) {
      // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-long-name-notice
      if (state.notices.longName.firstTime(quotedName)) {
        state.inspector.notice(
          `Telemetry: an event of namespace "${shortenQuoted(namespace)}" was dropped, its name "${quotedName}" is longer than ${MAX_EVENT_NAME_LENGTH} characters`,
        );
      }
      // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-long-name-notice
      return drop(state, 'its name is too long');
    }
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-drop-long-name
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-check-declared
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-drop-unknown-kind
  } else {
    return drop(state, 'its kind is unknown');
  }
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-drop-unknown-kind
  // The copy and the cap run for every accepted kind.
  let bytes = 0;
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-measure
  if (data !== undefined) {
    try {
      data = toJsonLike(data, new Set(), COPY_NODE_BUDGET) as Record<string, unknown>;
    } catch (error) {
      if (error instanceof JsonLikeBudgetError) {
        return dropOversize(state, namespace, name);
      }
      return drop(state, 'its data has no JSON form', error);
    }
    bytes = new TextEncoder().encode(JSON.stringify(data)).length;
  }
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-measure
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-drop-oversize
  if (bytes > MAX_DATA_BYTES) {
    return dropOversize(state, namespace, name);
  }
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-drop-oversize
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-return
  return data === undefined
    ? { kind, name, time_produced: timeProduced }
    : { kind, name, data, time_produced: timeProduced };
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-entry-check:p1:inst-ec-return
}
