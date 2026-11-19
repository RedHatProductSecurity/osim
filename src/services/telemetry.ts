import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { Resource } from '@opentelemetry/resources';
import { BatchSpanProcessor, TraceIdRatioBasedSampler, WebTracerProvider } from '@opentelemetry/sdk-trace-web';

import type { OsimRuntimeType } from '@/types/zodOsim';

import { registerTelemetryRecorders } from './telemetryRecorder';

let provider: undefined | WebTracerProvider;
let tracer = trace.getTracer('osim-rum');

// Unknown paths must never leave the browser with IDs or query values.
function sanitizedUrl(raw: string): string {
  const url = new URL(raw, window.location.origin);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return window.location.origin + '/other';
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  const path = url.pathname;
  if (/^\/rest\/api\/3\/issue\/[^/]+(?:\/(?:comment(?:\/[^/]+)?|transitions))?$/.test(path)) {
    url.pathname = path.replace(/(\/rest\/api\/3\/issue\/)[^/]+/, '$1:id')
      .replace(/(\/comment\/)[^/]+/, '$1:id');
  } else if (/^\/flaws\/(?:new|[^/]+)$/.test(path)
  || /^\/osidb\/api\/v[12]\/flaws(?:\/[^/]+)?$/.test(path)
  || (new RegExp('^/osidb/api/v[12]/flaws/[^/]+/' +
  '(?:comments|acknowledgments|references|labels|cvss[_-]scores|package_versions|incident-requests)' +
  '(?:/[^/]+)?$')).test(path)
  || /^\/osidb\/api\/v[12]\/(?:affects|trackers)(?:\/[^/]+(?:\/cvss-scores(?:\/[^/]+)?)?)?$/.test(path)) {
    url.pathname = path
      .replace(/(\/flaws\/)(?!new(?:\/|$))[^/]+/gi, '$1:id')
      .replace(/(\/(?:affects|trackers)\/)[^/]+/gi, '$1:id')
      .replace(/(\/(?:acknowledgments|comments|cvss[_-]scores|labels|references|package_versions)\/)[^/]+/gi,
        '$1:id')
      .replace(/(\/(?:incident-requests|milestones|additional-information-requests|srp-reports)\/)[^/]+/gi,
        '$1:id');
  } else url.pathname = '/other';
  return url.href;
}

export function initializeTelemetry(runtime: OsimRuntimeType): void {
  const endpoint = runtime.telemetry?.otlpEndpoint;
  if (!endpoint || provider) return;

  try {
    const exporterUrl = new URL(endpoint, window.location.origin).href;
    const exporter = new OTLPTraceExporter({ url: exporterUrl });
    provider = new WebTracerProvider({
      sampler: new TraceIdRatioBasedSampler(runtime.telemetry?.sampleRate ?? 0.1),
      spanProcessors: [new BatchSpanProcessor(exporter, {
        maxQueueSize: 128, maxExportBatchSize: 32, scheduledDelayMillis: 1000,
      })],
      resource: new Resource({
        'service.name': 'osim',
        'deployment.environment': runtime.env,
        'service.version': runtime.osimVersion.rev || runtime.osimVersion.tag,
      }),
    });
    provider.register();
    tracer = provider.getTracer('osim-rum');
    // FetchInstrumentation clones and drains every response, including unsampled ones.
    const fetchOriginal = window.fetch;
    window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
      const raw = input instanceof Request ? input.url : String(input);
      let url: string;
      try {
        url = new URL(raw, document.baseURI).href;
      } catch {
        return fetchOriginal.call(this, input, init);
      }
      if (url === exporterUrl || /\/osidb\/integrations(?:\?|$)/i.test(url)) {
        return fetchOriginal.call(this, input, init);
      }
      let method: string;
      try {
        method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
      } catch (error) {
        return Promise.reject(error);
      }
      const safe = new URL(sanitizedUrl(url));
      const span = tracer.startSpan(`HTTP ${method}`, {
        kind: SpanKind.CLIENT,
        attributes: {
          'http.method': method,
          'http.url': safe.href,
          ...(safe.origin === window.location.origin ? { 'http.route': safe.pathname } : {}),
        },
      });
      if (!span.isRecording()) return fetchOriginal.call(this, input, init);
      try {
        return fetchOriginal.call(this, input, init).then((response) => {
          span.setAttribute('http.response.status_code', response.status);
          if (response.status >= 400) span.setStatus({ code: SpanStatusCode.ERROR });
          span.end();
          return response;
        }, (error) => {
          span.setStatus({ code: SpanStatusCode.ERROR });
          span.end();
          throw error;
        });
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        span.end();
        return Promise.reject(error);
      }
    };
    registerTelemetryRecorders(recordNavigation, recordVueError, recordView);

    const load = () => {
      const timing = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      if (!timing?.loadEventEnd) return;
      const attributes: Record<string, number | string> = {
        'http.route': new URL(sanitizedUrl(timing.name)).pathname,
        'page.load.duration_ms': timing.loadEventEnd,
        'page.ttfb_ms': timing.responseStart - timing.startTime,
      };
      for (const paint of performance.getEntriesByType('paint')) {
        if (paint.name === 'first-paint') attributes['page.first_paint_ms'] = paint.startTime;
        if (paint.name === 'first-contentful-paint') {
          attributes['page.first_contentful_paint_ms'] = paint.startTime;
        }
      }
      tracer.startSpan('page.load', {
        attributes,
        startTime: performance.timeOrigin + timing.startTime,
      }).end(performance.timeOrigin + timing.loadEventEnd);
    };
    const timing = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (timing?.loadEventEnd) load();
    else if (document.readyState === 'complete') setTimeout(load, 0);
    else window.addEventListener('load', () => setTimeout(load, 0), { once: true });

    if (typeof PerformanceObserver !== 'undefined'
      && PerformanceObserver.supportedEntryTypes?.includes('largest-contentful-paint')) {
      let latestLcp = 0;
      let recorded = false;
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) latestLcp = entry.startTime;
      });
      observer.observe({ type: 'largest-contentful-paint', buffered: true });
      const flushLcp = () => {
        if (recorded) return;
        observer.takeRecords().forEach((entry) => { latestLcp = entry.startTime; });
        observer.disconnect();
        recorded = true;
        if (latestLcp) tracer.startSpan('page.lcp', {
          attributes: { 'http.route': new URL(sanitizedUrl(location.href)).pathname,
            'page.lcp_ms': latestLcp },
        }).end();
      };
      window.addEventListener('pointerdown', flushLcp, { once: true });
      window.addEventListener('keydown', flushLcp, { once: true });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushLcp();
      });
      window.addEventListener('pagehide', flushLcp, { once: true });
    }

    if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('event')) {
      const interactions = new Map<number, number>();
      let interactionRoute = '/other';
      const observeEvents = (entries: PerformanceEntry[]) => {
        for (const entry of entries) {
          const interactionId = (entry as { interactionId?: number } & PerformanceEntry).interactionId;
          if (!interactionId) continue;
          interactions.set(interactionId, Math.max(interactions.get(interactionId) ?? 0, entry.duration));
          interactionRoute = new URL(sanitizedUrl(location.href)).pathname;
        }
      };
      const observer = new PerformanceObserver(list => observeEvents(list.getEntries()));
      observer.observe({ type: 'event', buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
      const flushInteraction = () => {
        observeEvents(observer.takeRecords());
        if (!interactions.size) return;
        const sorted = [...interactions.values()].sort((a, b) => b - a);
        // INP ignores one worst interaction per 50 interactions.
        const inp = sorted[Math.floor(interactions.size / 50)];
        tracer.startSpan('page.inp', {
          attributes: { 'http.route': interactionRoute, 'page.inp_ms': inp },
        }).end();
        interactions.clear();
      };
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushInteraction();
      });
      window.addEventListener('pagehide', flushInteraction);
    }

    // Chromium exposes this non-standard API; other browsers simply omit the measurement.
    const memory = (performance as { memory?: { usedJSHeapSize: number } } & Performance).memory;
    if (memory && Number.isFinite(memory.usedJSHeapSize)) {
      tracer.startSpan('page.js_heap', {
        attributes: { 'http.route': new URL(sanitizedUrl(location.href)).pathname,
          'page.js_heap_used_bytes': memory.usedJSHeapSize },
      }).end();
    }

    window.addEventListener('error', () => recordError('browser.error', 'Browser error'), true);
    window.addEventListener('unhandledrejection', () => {
      recordError('browser.unhandled_rejection', 'Unhandled rejection');
    });
  } catch {
    // Telemetry setup is best-effort and must not interfere with app startup.
  }
}

export function recordNavigation(route: string, startedAt: number, completedAt: number): void {
  if (!provider) return;
  tracer.startSpan('ui.navigation', {
    startTime: performance.timeOrigin + startedAt,
    attributes: { 'http.route': route, 'navigation.duration_ms': completedAt - startedAt },
  }).end(performance.timeOrigin + completedAt);
}

export function recordView(name: string, duration: number, renderDuration: number): void {
  if (!provider) return;
  tracer.startSpan('ui.view_ready', {
    attributes: { 'view.name': name,
      'view.ready_ms': duration,
      'view.render_ms': renderDuration },
  }).end();
}

export function recordError(name: string, _message: string): void {
  if (!provider) return;
  const category = name === 'browser.unhandled_rejection' ? 'Unhandled rejection' : 'Browser error';
  const span = tracer.startSpan(name, { attributes: { 'exception.message': category } });
  span.setStatus({ code: SpanStatusCode.ERROR });
  span.end();
}

export function recordVueError(_error: unknown, component?: string): void {
  if (!provider) return;
  const span = tracer.startSpan('vue.error', {
    attributes: {
      'exception.message': 'Vue application error',
      ...(component ? { 'vue.component': component.slice(0, 100) } : {}),
    },
  });
  span.setStatus({ code: SpanStatusCode.ERROR });
  span.end();
}
