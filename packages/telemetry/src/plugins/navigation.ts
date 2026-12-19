import type { TelemetryRecord, TelemetryRecordId } from '../utils/eventTypes';
import type { TelemetryPlugin, TelemetryPluginContext } from '../utils/types';

/**
 * The client's internal path to its navigation plugin. The client creates one, gives it to the
 * plugin and to the events manager, and reads it for `reportContext()`. It is not part of the plugin
 * context, so no public method and no other plugin reaches it.
 */
export type PageLink = {
  /**
   * The last page view record that neither the record path nor the consent gate dropped on arrival,
   * with the generation it was made in; `null` before the first. Read through `currentPage`.
   */
  current: { id: TelemetryRecordId; generation: number } | null;
  /** The consent gate's current generation, which the client gives; the gate knows nothing of pages. */
  generation: () => number;
  /**
   * Each record's generation and whether it was dropped on arrival, by the record path (closed, or
   * made inside a connector handler) or by the consent gate. The events manager sets it; the plugin
   * reads it for its own page views.
   */
  arrivals: WeakMap<TelemetryRecord, { generation: number; dropped: boolean }>;
  /**
   * The page reference a microfrontend record states, beside the record and never a field of it:
   * the events manager sets it before enrichment, and the plugin reads it in place of `current`.
   */
  stated: WeakMap<TelemetryRecord, TelemetryRecordId | null>;
};

export function createPageLink(generation: () => number = () => 0): PageLink {
  return { current: null, generation, arrivals: new WeakMap(), stated: new WeakMap() };
}

/**
 * The current page reference: the kept page view's identifier while its generation is the current
 * one. A reset or an applied denial starts a generation, so it clears the reference until the next
 * page view.
 */
// @cpt-begin:cpt-frontx-telemetry-algo-microfrontend-reporting-report-context:p1:inst-ctx-page
export function currentPage(link: PageLink): TelemetryRecordId | null {
  const current = link.current;
  return current !== null && current.generation === link.generation() ? current.id : null;
}
// @cpt-end:cpt-frontx-telemetry-algo-microfrontend-reporting-report-context:p1:inst-ctx-page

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
        const page = link.stated.has(record) ? link.stated.get(record) : currentPage(link);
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
        // A page view the record path or the gate dropped is not the reference: the last kept one stays.
        const arrival = record && link.arrivals.get(record);
        if (record === undefined) {
          link.current = null;
        } else if (arrival !== undefined && !arrival.dropped) {
          link.current = { id: record.id, generation: arrival.generation };
        }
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
