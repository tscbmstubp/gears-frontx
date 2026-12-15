// Verifies the type half of cpt-frontx-telemetry-dod-flow-events-client-factory,
// cpt-frontx-telemetry-dod-flow-events-validation and cpt-frontx-telemetry-dod-flow-events-reporter-tracker:
// both entries export the two types, the calls take their parameters only and return `undefined`.
import { describe, expect, it } from 'vitest';
import { createTelemetry } from '../index';
import type { TelemetryFlowDeclaration, TelemetryFlowTracker } from '../index';
import { createTelemetryReporter } from '../reporter';
import type {
  TelemetryFlowDeclaration as ReporterFlowDeclaration,
  TelemetryFlowTracker as ReporterFlowTracker,
  TelemetryReportsSource,
} from '../reporter';

const source: TelemetryReportsSource = () => undefined;
const declaration: TelemetryFlowDeclaration = { flowId: 'checkout', steps: ['address', 'payment'] };

function positives(tracker: TelemetryFlowTracker) {
  const results: undefined[] = [
    tracker.start(),
    tracker.stepViewed('address'),
    tracker.validationFailed('email', 'format'),
    tracker.stepFailed(),
    tracker.stepCompleted(),
    tracker.stepWentBack(),
    tracker.complete(),
    tracker.cancel(),
  ];
  return results;
}

function negatives(tracker: TelemetryFlowTracker) {
  // @ts-expect-error stepViewed needs a step identity
  tracker.stepViewed();
  // @ts-expect-error stepCompleted takes no argument
  tracker.stepCompleted('address');
  // @ts-expect-error no parameter for the entered value
  tracker.validationFailed('email', 'format', 'jane@example');
}

function clientTracker(): TelemetryFlowTracker {
  const telemetry = createTelemetry({ appName: 'app', appVersion: '1' });
  return telemetry.createFlowTracker(declaration);
}

function reporterTracker(): ReporterFlowTracker {
  const reporter = createTelemetryReporter({ entryId: 'billing-mfe', send: () => undefined, acceptsReportsSource: source });
  // The reporter entry names both types itself, for a microfrontend that imports only it.
  const own: ReporterFlowDeclaration = { flowId: 'invoice_create', steps: ['details'] };
  return reporter.createFlowTracker(own);
}

function declarationNegatives(tracker: () => TelemetryFlowTracker) {
  const telemetry = createTelemetry({ appName: 'app', appVersion: '1' });
  // @ts-expect-error a declaration needs its steps
  telemetry.createFlowTracker({ flowId: 'checkout' });
  // @ts-expect-error step identities are strings
  telemetry.createFlowTracker({ flowId: 'checkout', steps: [1] });
  return tracker;
}

describe('flow tracker types', () => {
  it('compiles the correct calls and rejects the wrong ones at type level', () => {
    expect(typeof negatives).toBe('function');
    expect(typeof declarationNegatives).toBe('function');
    expect(positives(clientTracker())).toEqual(Array(8).fill(undefined));
    expect(positives(reporterTracker())).toEqual(Array(8).fill(undefined));
  });
});
