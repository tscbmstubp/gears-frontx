// Verifies cpt-frontx-telemetry-dod-microfrontend-reporting-mark: no public client method takes a mark.
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { TelemetryService } from '../services/types';
import type { TelemetryLogEventParams } from '../utils/eventTypes';

describe('the public client type and the mark', () => {
  it('receiveReport takes the payload only', () => {
    expectTypeOf<Parameters<TelemetryService['receiveReport']>>().toEqualTypeOf<[payload: unknown]>();
    expectTypeOf<Parameters<TelemetryService['receiveReport']>['length']>().toEqualTypeOf<1>();
    expect(true).toBe(true);
  });

  it('logEvent keeps its parameters', () => {
    expectTypeOf<Parameters<TelemetryService['logEvent']>>().toEqualTypeOf<TelemetryLogEventParams>();
    expectTypeOf<Parameters<TelemetryService['logEvent']>['length']>().toEqualTypeOf<1 | 2>();
    expect(true).toBe(true);
  });
});
