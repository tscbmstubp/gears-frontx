// @vitest-environment happy-dom
/// <reference lib="dom" />
/**
 * Runtime integration test for microfrontend reporting: the reporter (microfrontend side) and the
 * receiver (shell client) joined through the real microfrontend runtime and the real type system.
 * The test stands in for the template wiring: it registers the payload schema inside an action
 * schema, mounts a shell domain whose handler calls the client's `receiveReport`, and gives the
 * reporter a `send` that runs that action through the microfrontend's bridge.
 *
 * It lives under `scripts/` because the telemetry package forbids ecosystem imports in its source
 * and a test-only edge from gts-plugin to telemetry would be hidden coupling between core members.
 * The scripts project defines no build kind, so the package runs as its production build.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ActionHandler,
  ConcurrentMountStrategy,
  ExtensionDomainImplementation,
  ExtensionDomainImplementationFactory,
  MfeBridgeFactory,
  MfeHandler,
  createMfeRegistryFactory,
  type ChildMfeBridge,
  type ContainerHooks,
  type DomainContext,
  type Extension,
  type ExtensionDomain,
  type MfeEntry,
  type MfeEntryLifecycle,
} from '@gears-frontx/mfes';
import { GtsPlugin, type JSONSchema } from '@gears-frontx/gts-plugin';
import { createTelemetry, telemetryReportPayloadSchema } from '@gears-frontx/telemetry';
import type { TelemetryConnector, TelemetryReportPayload } from '@gears-frontx/telemetry';
import { createTelemetryReporter, type TelemetryReporter } from '@gears-frontx/telemetry/reporter';

const DOMAIN_ID = 'gts.frontx.mfes.ext.domain.v1~test.telemetryforwarding.fixture.screens.v1';
const ENTRY_ID = 'gts.frontx.mfes.mfe.entry.v1~test.telemetryforwarding.fixture.billing.v1';
const EXT_ID = 'gts.frontx.mfes.ext.extension.v1~test.telemetryforwarding.fixture.billing.v1';
const REPORT_ACTION = 'gts.frontx.mfes.comm.action.v1~test.telemetryforwarding.comm.report.v1~';
const NAMESPACE = 'billing';

/** The microfrontend's catalog of declared events; the reporter is typed from it. */
type BillingCatalog = {
  'billing.paid': { amount: number };
  'billing.abandoned': { step: string };
};

const { $schema: _omitted, ...payloadSchemaBody } = telemetryReportPayloadSchema;

const REPORT_ACTION_SCHEMA = {
  $id: `gts://${REPORT_ACTION}`,
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  additionalProperties: false,
  properties: {
    type: { 'x-gts-type-ref': '/$id' },
    target: { 'x-gts-instance-ref': 'gts.frontx.mfes.ext.domain.v1~*' },
    payload: payloadSchemaBody,
    timeout: { type: 'number', minimum: 1 },
  },
  required: ['type', 'target', 'payload'],
} as unknown as JSONSchema;

class NoopContainerHooks implements ContainerHooks {
  create(): Element {
    return document.createElement('div');
  }
  destroy(): void {}
}

class DomainImpl extends ExtensionDomainImplementation {
  readonly strategy: ConcurrentMountStrategy;
  constructor(ctx: DomainContext, reportHandler: ActionHandler) {
    super();
    this.strategy = new ConcurrentMountStrategy(ctx.mounter, new NoopContainerHooks());
    ctx.registerHandler(
      ctx.typeSystem.resolveMountExtActionId(),
      ActionHandler.fromFunction((_t, p) => this.strategy.mount(p as { subject: string })),
    );
    ctx.registerHandler(
      ctx.typeSystem.resolveUnmountExtActionId(),
      ActionHandler.fromFunction((_t, p) => this.strategy.unmount!(p as { subject: string })),
    );
    ctx.registerHandler(REPORT_ACTION, reportHandler);
  }
  protected getMountStrategies() {
    return [this.strategy];
  }
}

class DomainFactory extends ExtensionDomainImplementationFactory {
  constructor(private readonly reportHandler: ActionHandler) {
    super();
  }
  build(ctx: DomainContext): DomainImpl {
    return new DomainImpl(ctx, this.reportHandler);
  }
}

class UnusedBridgeFactory extends MfeBridgeFactory {
  create(): ChildMfeBridge {
    throw new Error('not used by the registry mount path');
  }
  dispose(): void {}
}

type Script = {
  onMount: (bridge: ChildMfeBridge) => void;
  onUnmount: () => void;
};

class ScriptedHandler extends MfeHandler {
  readonly bridgeFactory = new UnusedBridgeFactory();
  constructor(private readonly script: Script) {
    super('gts.frontx.mfes.mfe.entry.v1~');
  }
  async load(): Promise<MfeEntryLifecycle<ChildMfeBridge>> {
    return {
      mount: (_container, bridge) => this.script.onMount(bridge),
      unmount: () => this.script.onUnmount(),
    };
  }
}

type SourceListener = (answer: boolean) => void;

/** The shell client with a collecting connector, consent granted so records pass the gate. */
function shellClient() {
  const records: Array<Record<string, unknown>> = [];
  const connector: TelemetryConnector = {
    onRecord: (record) => void records.push(record as unknown as Record<string, unknown>),
  };
  const client = createTelemetry({
    appName: 'shell',
    appVersion: '1',
    autocapture: false,
    navigationCapture: false,
    connectors: [connector],
  }).start();
  client.setConsent('granted');
  return { client, records };
}

/**
 * Wires shell and microfrontend. The microfrontend's `send` runs the report action through its
 * bridge; `sends` counts the calls. `answer` is what the accepts-reports source answers.
 */
async function wire(answer: boolean) {
  const { client, records } = shellClient();
  const sends: TelemetryReportPayload[] = [];
  const order: string[] = [];
  let reporter!: TelemetryReporter<BillingCatalog>;
  let listener: SourceListener | undefined;

  const plugin = new GtsPlugin({ isolated: true });
  plugin.registerSchema(REPORT_ACTION_SCHEMA);

  const reportHandler = ActionHandler.fromFunction(async (_type, payload) => {
    client.receiveReport(payload);
  });
  const handler = new ScriptedHandler({
    onMount: (bridge) => {
      reporter = createTelemetryReporter<BillingCatalog>({
        namespace: NAMESPACE,
        entryId: 'billing-mfe',
        send: (payload: TelemetryReportPayload) => {
          sends.push(payload);
          return bridge.executeActionsChain({
            action: { type: REPORT_ACTION, target: DOMAIN_ID, payload },
          });
        },
        acceptsReportsSource: (l: SourceListener) => {
          listener = l;
          l(answer);
          return () => {
            listener = undefined;
          };
        },
      });
    },
    onUnmount: () => {
      // Flush, then dispose, synchronously, while the runtime has not yet deactivated the bridge.
      order.push('flush');
      reporter.flush();
      reporter.dispose();
    },
  });
  const registry = createMfeRegistryFactory().build({ typeSystem: plugin, mfeHandlers: [handler] });
  plugin.register({ id: ENTRY_ID, requiredProperties: [], actions: [], domainActions: [] } satisfies MfeEntry);
  const domain: ExtensionDomain = {
    id: DOMAIN_ID,
    actions: [
      plugin.resolveLoadExtActionId(),
      plugin.resolveMountExtActionId(),
      plugin.resolveUnmountExtActionId(),
      REPORT_ACTION,
    ],
    extensionsActions: [],
    sharedProperties: [],
    defaultActionTimeout: 5000,
    lifecycleStages: [],
    extensionsLifecycleStages: [],
  };
  registry.registerDomain(domain, new DomainFactory(reportHandler));
  await registry.registerExtension({ id: EXT_ID, domain: DOMAIN_ID, entry: ENTRY_ID } satisfies Extension);
  const mounter = registry.getMounter(DOMAIN_ID);
  mounter.attach(document.createElement('div'));

  const bridgeFactory = (registry as unknown as { bridgeFactory: { deactivateBridge(b: unknown): void } })
    .bridgeFactory;
  const realDeactivate = bridgeFactory.deactivateBridge.bind(bridgeFactory);
  bridgeFactory.deactivateBridge = (b: unknown) => {
    order.push('deactivate');
    realDeactivate(b);
  };

  await mounter.mount(EXT_ID, document.createElement('div'));
  return { records, sends, order, mounter, reporter: () => reporter, listener: () => listener };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const received = (records: Array<Record<string, unknown>>) =>
  records.filter((r) => String(r.name).startsWith(`${NAMESPACE}.`));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('microfrontend reporting through the real runtime', () => {
  it('a declared event recorded in the microfrontend reaches a shell connector with its namespace', async () => {
    const { records, reporter } = await wire(true);

    reporter().record('billing.paid', { amount: 3 });
    reporter().flush();
    await settle();

    const got = received(records);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ name: 'billing.paid', context_mfe_namespace: NAMESPACE });
  });

  it('records pending at unmount reach the connector, flushed before the runtime deactivates the bridge', async () => {
    const { records, order, mounter, reporter } = await wire(true);

    reporter().record('billing.abandoned', { step: 'review' });
    await mounter.unmount(EXT_ID);
    await settle();

    const got = received(records);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ name: 'billing.abandoned', context_mfe_namespace: NAMESPACE });
    expect(order.indexOf('flush')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('flush')).toBeLessThan(order.indexOf('deactivate'));
  });

  it('when the shell does not accept reports the microfrontend makes no send call and logs nothing', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace', 'group', 'groupCollapsed', 'groupEnd'] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => {}),
    );
    const { records, sends, mounter, reporter } = await wire(false);

    reporter().record('billing.paid', { amount: 3 });
    reporter().flush();
    await mounter.unmount(EXT_ID);
    await settle();

    expect(sends).toHaveLength(0);
    expect(received(records)).toHaveLength(0);
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
