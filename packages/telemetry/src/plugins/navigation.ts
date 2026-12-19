import type { TelemetryRecord, TelemetryRecordId } from '../utils/eventTypes';
import type { TelemetryPlugin, TelemetryPluginContext } from '../utils/types';

/**
 * The client's internal path to its navigation plugin. The client creates one, gives it to the
 * plugin and to the events manager, and reads it for `reportContext()`. It is not part of the plugin
 * context, so no public method and no other plugin reaches it.
 */
export type PageLink = {
  /** The record identifier of the current page view the plugin keeps; `null` before the first. */
  current: TelemetryRecordId | null;
  /**
   * The page reference a microfrontend record states, beside the record and never a field of it:
   * the events manager sets it before enrichment, and the plugin reads it in place of `current`.
   */
  stated: WeakMap<TelemetryRecord, TelemetryRecordId | null>;
};

export function createPageLink(): PageLink {
  return { current: null, stated: new WeakMap() };
}

// @cpt-dod:cpt-frontx-telemetry-dod-event-collection-builtin-context:p1
// @cpt-dod:cpt-frontx-telemetry-dod-microfrontend-reporting-page-reference:p1
export function navigationPlugin(link: PageLink = createPageLink()): TelemetryPlugin {
  return {
    name: 'navigation',
    setup: (context: TelemetryPluginContext) => {
      let currentUrl: string | null = null;
      const originalPushState = window.history.pushState;
      const originalReplaceState = window.history.replaceState;

      context.addHook('start', subscribe);
      context.addHook('destroy', unsubscribe);
      context.addHook('event', onEvent);

      function onEvent(record: TelemetryRecord) {
        if (record.name === 'page_view' || record.name === 'session_start') {
          return;
        }
        // A microfrontend record is caused by the page it was made on, as its entry states, and
        // by none when it states none; the current page view applies to every other record.
        // @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-marked-record:p1:inst-mr-page
        const page = link.stated.has(record) ? link.stated.get(record) : link.current;
        if (page) {
          record.caused_by_id = page;
        }
        // @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-marked-record:p1:inst-mr-page
      }

      function trigger() {
        if (currentUrl === window.location.pathname) {
          return;
        }

        context.refreshSession();
        currentUrl = window.location.pathname;
        const record = context.logEvent('page_view', { url: currentUrl });
        link.current = record?.id ?? null;
      }

      function subscribe() {
        window.addEventListener('popstate', trigger);

        window.history.pushState = (...args) => {
          originalPushState.apply(window.history, args);
          trigger();
        };

        window.history.replaceState = (...args) => {
          originalReplaceState.apply(window.history, args);
          trigger();
        };
      }

      function unsubscribe() {
        window.removeEventListener('popstate', trigger);
        window.history.pushState = originalPushState;
        window.history.replaceState = originalReplaceState;
      }
    },
  };
}
