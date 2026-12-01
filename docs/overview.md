# OSIM Developer Guide

## Directory layout

| Dir                     | Purpose                                      |
|-------------------------|----------------------------------------------|
| `index.html`            | The root-level HTML entrypoint               |
| `Dockerfile`            | Builds the deployed image                    |
| `.env.local`            | Local Vue environment variables              |
| `docs/`                 | The docs                                     |
| `features/`             | Selenium tests                               |
| `scripts/`              | Dev utility scripts                          |
| `build/`                | Files to support building the deployed image |
| `dist/`                 | The compiled app                             |
| `public/`               | Static files                                 |
| `public/runtime.json`   | Local backend configuration                  |
| `src/`                  | Main source code                             |
| `src/main.ts`           | The root-level typescript entrypoint         |
| `src/App.vue`           | The root-level Vue component                 |
| `src/assets/`           | Static files (processed by Vue compiler)     |
| `src/components/`       | Composable Vue components                    |
| `src/directives/`       | Vue directives                               |
| `src/router/`           | Application routes                           |
| `src/services/`         | Business logic and data accessors            |
| `src/stores/`           | Stores for cross-component state             |
| `src/views/`            | Vue components directly mounted to routes    |
| `src/generated-client/` | (future) Generated types for the OSIDB API   |

## Patterns & Practices

* Use Vue for all DOM manipulation; no jQuery, etc.
* Use Typescript with the Vue composition API: `<script setup lang="ts">`
* Pages are placed in the `views` directory and named `[Page]View.vue`
* Each page gets a canonical URL as defined in `router/index.ts`
* Pages just wrap reusable components
* Components are placed in the `components` directory
* Prefer props for state when possible; fall back to Pinia in cases where state
  needs to be shared across sibling components
* Data access happens through services in the `services` directory,
  named `[Object]Service.ts`
* All environment variables created for OSIM are all prefixed OSIM_
* `OsidbAuthService` is used to authenticate calls to OSIDB; the OSIDB team
  recommends generating a unique access token per request, and we may interface
  with other backends in the future, so we don't set a global Authentication
  header.
* Use semantic HTML where applicable
* Bootstrap form docs usually do not demonstrate nesting inputs inside labels,
  but this is usually possible by putting the parent classes on the label tag
  and by putting the label classes on a span tag containing the label text
    * This is preferable to using id and for attributes, because ids need to be
      unique on the document, and form components may be included multiple times
      on the document.
    * If nesting the input inside the label is not possible, use
      InputLabelDirective.

## Special Cases

* `stores/osimRuntime.ts` is not a Pinia store:
    * osimRuntime sets runtime values on the initial page load and the values
      never need to be changed again
    * Pinia is useful for tracking values that can change
    * Therefore, Pinia would add complexity in this case without significant
      benefit

## KPI pagination

The dashboard requests `/analysis/kpi/osidb-bot` with `limit=1000` and follows
`last_cve` (the CVE ID of the last flaw delivered by a page) page by page
until a page arrives without it. Each page refreshes exactly its own slice's
stale flaws server-side, so per-request flaw refreshes are bounded by the
page size (a run's first request additionally pays the selection index
query); a fully warm page is a pure cache read.
Every page carries its own slice of detail `entries` and a `progress` block
(`selected_flaws`, `delivered_flaws`, `refreshed_flaws`, `complete`), and the
final page adds the aggregate over the whole selection (`features`,
`total_flaws_processed`, `available_components`). There is no separate cache
drain or status request: the client asks for pages and the server does what
is needed. Each page also carries a `selection_id` fingerprinting the
selection it was served from; OSIM echoes it back so the run stays pinned
to that selection even while concurrent loads refresh it server-side. When
the server has displaced the pinned selection (HTTP 409), the run restarts
once from the first page, and a second displacement surfaces a Select
Refresh prompt instead of silently mixing selections. The status line shows
the refresh (`X / Y flaws refreshed` from
`refreshed_flaws`, which counts the whole selection and grows page by page)
and the delivery (`X / Y flaws received`), each with a remaining-time
estimate from its observed cadence; the bar follows the exact
`delivered_flaws`/`selected_flaws` ratio. OSIM accumulates entries across
pages so the result contains each entry exactly once, publishes a cumulative
snapshot per page, and cuts off a server that never finishes paginating after
200 pages.

Actual HTTP 503 failures receive up to three retries, unless `retry_exhausted: true` indicates
that Aegis already exhausted its upstream retry budget. Failed or aborted runs retain received
metrics with an incomplete warning and require a manual Refresh to establish a new run. CSV
downloads remain disabled while results are incomplete.

## Deployment

* `OSIM_`-prefixed environment variables store static information about the UI
  and backends.
* The runtime configuration is written to `/dev/shm` because that is one of 2
  user-writable directories in the container image.
    * `/tmp` is not used because other junk may be placed there, and some
      separation of concerns can prevent confusion.
* Logs are written to stdout/stderr, but we may log to a file in the future for
  more configurable and secure routing options.

### Environment Variables

```
OSIM_ENV="dev"
OSIM_BACKENDS_OSIDB="http://osidb-service:8000"
OSIM_BACKENDS_OSIDB_AUTH="kerberos"
OSIM_BACKENDS_BUGZILLA="http://bugzilla-service:8001"
OSIM_BACKENDS_JIRA="http://jira-service:8002"
OSIM_BACKENDS_ERRATA="http://errata-service:8003"
OSIM_BACKENDS_JIRA_DISPLAY="http://jira-service:8002"
OSIM_BACKENDS_MITRE="http://mitre-service:8084"
OSIM_BACKENDS_AEGISAI="http://aegis-ai-service:8005"
OSIM_BACKENDS_TRACKER_AUTOMANAGER="" # Browser-accessible origin; leave unset until deployed
OSIM_READONLY_MODE="false"
OSIM_NGINX_PROXY_MITRE=
OSIM_NGINX_PROXY_JIRA=
OSIM_NGINX_PROXY_CA=
```

* `OSIM_BACKENDS_TRACKER_AUTOMANAGER`: Browser-accessible tracker-automanager origin (no trailing path).
  The status endpoint is requested directly with browser credentials for Kerberos/LDAP visibility checks.
  Configure CORS to allow the OSIM origin and credentials; when unset, status requests are disabled and affects without links show none.
  There is no default stage/production URL. Users refresh the flaw page to see newer statuses.

* `OSIM_NGINX_PROXY_JIRA`: If set, creates a /proxy/jira/ endpoint in the OSIM
  server, to simplify CORS configuration. `OSIM_BACKENDS_JIRA` should be updated
  to point to OSIM's proxy. It might be required to also add the `OSIM_NGINX_PROXY_CA` with the certificate's endpoint for the proxy authorization.

* `OSIM_NGINX_PROXY_MITRE`: If set, creates a /proxy/mitre/ endpoint in the OSIM
  server, to simplify CORS configuration. `OSIM_BACKENDS_MITRE` should be updated
  to point to OSIM's proxy.

**Feature Flags:**

Feature flags use `OSIM_FLAG_` prefix and are auto-converted to camelCase (e.g., `OSIM_FLAG_AI_CWE_SUGGESTIONS` → `flags.aiCweSuggestions`):

```
OSIM_FLAG_AI_CWE_SUGGESTIONS="true"
OSIM_FLAG_AI_CVSS_SUGGESTIONS="true"
OSIM_FLAG_AI_IMPACT_SUGGESTIONS="true"
OSIM_FLAG_AI_TITLE_SUGGESTIONS="true"
OSIM_FLAG_AI_DESCRIPTION_SUGGESTIONS="true"
OSIM_FLAG_AI_STATEMENT_SUGGESTIONS="true"
OSIM_FLAG_AI_MITIGATION_SUGGESTIONS="true"
OSIM_FLAG_AFFECTS_V2="true"
OSIM_FLAG_HISTORY="false"
```

## Local Configuration

* Create `public/runtime.json` with the following contents:
  ```json
    {
      "env": "dev",
      "backends": {
        "osidb": "http://localhost:8000",
        "osidbAuth": "<kerberos|credentials>",
        "bugzilla": "http://localhost:8001",
        "jira": "http://localhost:8002",
        "errata": "http://localhost:8003",
        "jiraDisplay": "http://localhost:8002",
        "mitre": "https://localhost:8004",
        "aegisai": "http://localhost:8005",
        "trackerAutomanager": ""
      },
      "osimVersion": {
        "rev":"dev",
        "tag":"dev",
        "timestamp":"1970-01-01T00:00:00Z"
      },
      "readOnly": false,
      "flags": {}
    }
  ```
  * **osidbAuth** (default `kerberos`) - authentication method which should be used to authenticate against OSIDB backend.
                                         `kerberos` is generally used for stage/prod OSIDB instances,
                                         `credentials` is generally used for local OSIDB instances.
