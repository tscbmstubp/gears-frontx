// @cpt-begin:cpt-frontx-telemetry-flow-microfrontend-reporting-receive-report:p1:inst-rcv-register
// @cpt-flow:cpt-frontx-telemetry-flow-microfrontend-reporting-receive-report:p1
export const telemetryReportPayloadSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  required: ['namespace', 'mfe_entry_id', 'entries'],
  additionalProperties: true,
  properties: {
    namespace: { type: 'string' },
    mfe_entry_id: { type: 'string' },
    entries: {
      type: 'array',
      minItems: 1,
      maxItems: 100,
      items: {
        type: 'object',
        required: ['kind', 'name', 'time_produced'],
        additionalProperties: true,
        properties: {
          kind: { type: 'string' },
          name: { type: 'string' },
          time_produced: { type: 'number' },
          data: { type: 'object' },
        },
      },
    },
  },
} as const;
// @cpt-end:cpt-frontx-telemetry-flow-microfrontend-reporting-receive-report:p1:inst-rcv-register
