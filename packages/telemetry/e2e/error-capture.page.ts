import { createTelemetry } from '../src/index';
import { createTelemetryReporter } from '../src/reporter';

// The page of the error-capture end-to-end test: a shell client with a test connector that keeps
// each record, and a reporter wired straight to the client's receiveReport.

const records: Array<Record<string, unknown>> = [];

const shell = createTelemetry({
  appName: 'shell',
  appVersion: '1',
  autocapture: false,
  navigationCapture: false,
  consent: { source: () => 'granted' },
  connectors: [{ onRecord: (record) => void records.push(record as unknown as Record<string, unknown>) }],
}).start();

type BillingEvents = { 'billing.invoice_opened': { id: string } };

const reporter = createTelemetryReporter<BillingEvents>({
  namespace: 'billing',
  entryId: 'billing-mfe',
  send: (payload) => shell.receiveReport(payload),
  acceptsReportsSource: (listener) => {
    listener(true);
  },
});

window.__errorCapture = {
  records: () => JSON.parse(JSON.stringify(records)) as Array<Record<string, unknown>>,
  reporterCalls: () => {
    reporter.recordDialogOpened('invoice_edit');
    reporter.reportError('invoice_load_failed');
    reporter.flush();
  },
};

declare global {
  interface Window {
    __errorCapture: { records: () => Array<Record<string, unknown>>; reporterCalls: () => void };
  }
}
