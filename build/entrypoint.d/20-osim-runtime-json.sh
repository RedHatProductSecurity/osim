#!/bin/bash

# Commented because we prefer nginx.conf not to be editable...
## Disable ipv6 if the kernel doesn't support it, so that nginx can start.
#if ! [ -e /proc/net/if_inet6 ]; then
#    sed -i.ipv6 '/listen.*\[::\]/d' /etc/nginx/nginx.conf
#fi

# Set the runtime backend service configuration
OSIM_ENV="${OSIM_ENV:-dev}"
OSIM_BACKENDS_OSIDB="${OSIM_BACKENDS_OSIDB:-http://osidb-service:8000}"
OSIM_BACKENDS_OSIDB_AUTH="${OSIM_BACKENDS_OSIDB_AUTH:-kerberos}"
OSIM_BACKENDS_BUGZILLA="${OSIM_BACKENDS_BUGZILLA:-http://bugzilla-service:8001}"
OSIM_BACKENDS_JIRA="${OSIM_BACKENDS_JIRA:-http://jira-service:8002}"
OSIM_BACKENDS_ERRATA="${OSIM_BACKENDS_ERRATA:-http://errata-service:8003}"
OSIM_BACKENDS_MITRE="${OSIM_BACKENDS_MITRE:-http://mitre-service:8003}"
OSIM_BACKENDS_AEGISAI="${OSIM_BACKENDS_AEGISAI:-http://aegis-ai-service:8005}"
OSIM_BACKENDS_JIRA_DISPLAY="${OSIM_BACKENDS_JIRA_DISPLAY:-http://jira-service:8002}"
OSIM_VERSION='{"rev":"dev","tag":"dev","timestamp":"1970-01-01T00:00:00Z"}'
OSIM_READONLY_MODE=${OSIM_READONLY_MODE:-false}

# Tuning for the parallel affect loader (numbers only, see AffectService.ts:
# the page size is clamped to the OSIDB MAX_PAGE_SIZE hard cap of 500)
OSIM_AFFECTS_PAGE_SIZE="${OSIM_AFFECTS_PAGE_SIZE:-500}"
OSIM_AFFECTS_CONCURRENCY="${OSIM_AFFECTS_CONCURRENCY:-4}"

if [ -f "/osim_build.json" ]; then
    # Add the OSIM build info
    # File format:
    # {"rev":"dev","tag":"dev","timestamp":0}
    IFS= read -r -d '' OSIM_VERSION <"/osim_build.json" || :
fi

feature_flags="{"
for var in "${!OSIM_FLAG_@}"; do
    flag_name=$(echo "$var" |
      sed -E 's/^OSIM_FLAG_//'  | # remove prefix
      sed -E 's/([A-Z])/\L\1/g' | # to lowercase
      sed -E 's/_([a-z])/\U\1/g'  # to camelCase
    )
    flag_value="${!var}"
    feature_flags+="\"${flag_name}\": ${flag_value},"
done
feature_flags="${feature_flags%,}}" # remove trailing comma and close the JSON object

IFS= read -r -d '' OSIM_RUNTIME <<EOF || :
{
  "env": "${OSIM_ENV}",
  "backends": {
    "osidb": "${OSIM_BACKENDS_OSIDB}",
    "osidbAuth": "${OSIM_BACKENDS_OSIDB_AUTH}",
    "bugzilla": "${OSIM_BACKENDS_BUGZILLA}",
    "jira": "${OSIM_BACKENDS_JIRA}",
    "errata": "${OSIM_BACKENDS_ERRATA}",
    "jiraDisplay": "${OSIM_BACKENDS_JIRA_DISPLAY}",
    "mitre": "${OSIM_BACKENDS_MITRE}",
    "aegisai": "${OSIM_BACKENDS_AEGISAI}"
  },
  "osimVersion": ${OSIM_VERSION},
  "readOnly": ${OSIM_READONLY_MODE},
  "affectsPageSize": ${OSIM_AFFECTS_PAGE_SIZE},
  "affectsConcurrency": ${OSIM_AFFECTS_CONCURRENCY},
  "flags": ${feature_flags}
}
EOF

# Store to /dev/shm because /var/www/nginx/html is read-only and /tmp might get messy
printf '%s\n%s\n' 'Writing /dev/shm/runtime.json:' "$OSIM_RUNTIME"
printf '%s\n' "$OSIM_RUNTIME" >/dev/shm/runtime.json
chmod 444 /dev/shm/runtime.json
