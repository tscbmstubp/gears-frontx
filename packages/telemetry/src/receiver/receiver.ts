// @cpt-dod:cpt-frontx-telemetry-dod-microfrontend-reporting-attribution:p1
// @cpt-dod:cpt-frontx-telemetry-dod-microfrontend-reporting-entry-isolation:p1
// @cpt-dod:cpt-frontx-telemetry-dod-microfrontend-reporting-hidden-page:p1
// @cpt-dod:cpt-frontx-telemetry-dod-microfrontend-reporting-after-destroy:p1
// @cpt-dod:cpt-frontx-telemetry-dod-microfrontend-reporting-runtime-forwarding:p1
// @cpt-dod:cpt-frontx-telemetry-dod-microfrontend-reporting-page-close:p1

// The report receipt: checks a payload, records each accepted entry through the events manager as a
// call from a new surface, and asks for another flush and a collector drain on a hidden page.
import type { TelemetryEventRecord, TelemetryRecord } from '../utils/eventTypes';
import type { TelemetryLoggerService } from '../utils/logger';
import {
  checkEntry,
  checkPayload,
  claimNamespace,
  type AcceptedEntry,
  type ReceiverChecksState,
} from './checks';

export type ReceiverDeps = {
  checks: ReceiverChecksState;
  logger: Pick<TelemetryLoggerService, 'logError'>;
  isDestroyed: () => boolean;
  /** The events manager's record path, called with a call from the 'new' surface. */
  record: (call: TelemetryEventRecord, marked: boolean) => TelemetryRecord | undefined;
  requestFlush: () => void;
  drainNow: () => void;
};

// @cpt-algo:cpt-frontx-telemetry-algo-microfrontend-reporting-marked-record:p1
function recordAccepted(
  deps: ReceiverDeps,
  namespace: string,
  accepted: AcceptedEntry,
): boolean {
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-marked-record:p1:inst-mr-build-call
  const call = {
    name: accepted.name,
    data: accepted.data,
    context_mfe_namespace: namespace,
    context_mfe_produced_time: accepted.time_produced,
    // Only an entry of kind 'declared' is attributed to the microfrontend.
    ...(accepted.kind === 'declared' ? { context_mfe_attribution: 'declared' as const } : {}),
  };
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-marked-record:p1:inst-mr-build-call
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-marked-record:p1:inst-mr-pass
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-marked-record:p1:inst-mr-handoff
  const record = deps.record(call, true);
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-marked-record:p1:inst-mr-handoff
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-marked-record:p1:inst-mr-pass
  // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-marked-record:p1:inst-mr-return
  return record !== undefined;
  // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-marked-record:p1:inst-mr-return
}

/** Builds the receipt function; one per client, with the client's own check state. */
// @cpt-algo:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1
export function createReceiver(deps: ReceiverDeps): (payload: unknown) => void {
  return function receive(payload: unknown): void {
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-check-destroyed
    if (deps.isDestroyed()) {
      return;
    }
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-check-destroyed
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-try
    try {
      // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-check-payload
      const checked = checkPayload(payload, deps.checks);
      if (checked === undefined) {
        return;
      }
      // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-check-payload
      // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-check-claim
      if (!claimNamespace(deps.checks, checked.namespace, checked.mfe_entry_id)) {
        return;
      }
      // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-check-claim
      let recorded = 0;
      // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-each-entry
      for (const entry of checked.entries) {
        // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-stop-destroyed
        if (deps.isDestroyed()) {
          break;
        }
        // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-stop-destroyed
        // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-record-entry
        try {
          const accepted = checkEntry(deps.checks, entry, checked.namespace);
          if (accepted !== undefined) {
            if (recordAccepted(deps, checked.namespace, accepted)) {
              recorded += 1;
            }
          }
          // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-record-entry
          // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-catch-entry
        } catch (error) {
          deps.logger.logError('Telemetry: a microfrontend entry failed and was dropped.', error);
        }
        // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-catch-entry
      }
      // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-each-entry
      // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-check-hidden
      if (recorded > 0 && !deps.isDestroyed() && document.visibilityState === 'hidden') {
        // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-request-flush
        deps.requestFlush();
        // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-request-flush
        // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-request-drain
        deps.drainNow();
        // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-request-drain
      }
      // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-check-hidden
      // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-catch
    } catch (error) {
      deps.logger.logError('Telemetry: receiving a microfrontend report failed.', error);
    }
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-catch
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-try
    // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-return
    return;
    // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-receipt:p1:inst-rc-return
  };
}
