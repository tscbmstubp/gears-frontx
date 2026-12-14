// Consent sources for tests. A client with application connectors needs one, or its gate is
// locked. `nothingStored` reads as a first visit does. `storedAnswer` is one stored answer that
// every client of a test reads: the test writes it before each `setConsent` call, as an
// application stores its answer before it tells the client.
import type { TelemetryConsentState } from '../../connectors/types';
import type { TelemetryConsentSource } from '../../utils/types';

export const nothingStored: TelemetryConsentSource = () => 'unknown';

export function storedAnswer(initial: TelemetryConsentState = 'unknown') {
  let answer = initial;
  const source: TelemetryConsentSource = () => answer;
  return {
    source,
    read: () => answer,
    write: (next: TelemetryConsentState) => {
      answer = next;
    },
  };
}
