/* tslint:disable */
/* eslint-disable */
/**
 * Per-feature KPI metrics for osidb-bot auto-processing.
 * @export
 * @interface BotFeatureKPI
 */
export interface BotFeatureKPI {
    /**
     * Percentage of compared fields kept unchanged, kept / (kept + modified) * 100 (0.0-100.0)
     * @type {any}
     * @memberof BotFeatureKPI
     */
    acceptanceRate: any | null;
    /**
     * Average confidence score across entries that reported one. None when no entry recorded a confidence value.
     * @type {any}
     * @memberof BotFeatureKPI
     */
    avgConfidence?: any | null;
    /**
     * Average data_quality score across entries that reported one. None when no entry recorded a data_quality value.
     * @type {any}
     * @memberof BotFeatureKPI
     */
    avgDataQuality?: any | null;
    /**
     * Average normalized deviation (0.0 = exact match, 1.0 = maximum divergence) between modified suggestions and current values, using the same weighted scoring as evals. None when no deviation data is available.
     * @type {any}
     * @memberof BotFeatureKPI
     */
    avgSuggestionDeviation?: any | null;
    /**
     * Fields whose latest bot suggestion still matches the current OSIDB value
     * @type {any}
     * @memberof BotFeatureKPI
     */
    kept: any | null;
    /**
     * Fields whose latest bot suggestion differs from the current OSIDB value
     * @type {any}
     * @memberof BotFeatureKPI
     */
    modified: any | null;
    /**
     * Flaw fields the bot skipped on quality gates (type=AI-Bot-Skipped), counted once per field even if it was re-skipped (only possible via `osidb-bot --force`).
     * @type {any}
     * @memberof BotFeatureKPI
     */
    skipped: any | null;
    /**
     * Flaw fields the bot made a suggestion for (type=AI-Bot), counted once per field even if it was re-suggested (only possible via `osidb-bot --force`). Because kept and modified reflect one accept-or-modify decision per field (the latest suggestion only), suggested is >= kept + modified -- a checkable data-integrity bound.
     * @type {any}
     * @memberof BotFeatureKPI
     */
    suggested: any | null;
}
/**
 * A compact bot record, included with detail=true.
 * 
 * For each CVE/feature, count suggestions and skips once and compare only the
 * latest in-window suggestion. Deviation is against the current flaw value,
 * not a historical snapshot. Null deviation means the record was not scored.
 * @export
 * @interface BotKPIEntry
 */
export interface BotKPIEntry {
    /**
     * Empty for unknown historical versions
     * @type {any}
     * @memberof BotKPIEntry
     */
    aegisVersion?: any | null;
    /**
     * 
     * @type {any}
     * @memberof BotKPIEntry
     */
    confidence: any | null;
    /**
     * 
     * @type {any}
     * @memberof BotKPIEntry
     */
    cveId: any | null;
    /**
     * 
     * @type {any}
     * @memberof BotKPIEntry
     */
    dataQuality: any | null;
    /**
     * 
     * @type {any}
     * @memberof BotKPIEntry
     */
    datetime: any | null;
    /**
     * 
     * @type {any}
     * @memberof BotKPIEntry
     */
    deviation: any | null;
    /**
     * 
     * @type {any}
     * @memberof BotKPIEntry
     */
    feature: any | null;
    /**
     * 
     * @type {any}
     * @memberof BotKPIEntry
     */
    type: any | null;
}
/**
 * osidb-bot KPI cache and delivery progress for a paginated response.
 * @export
 * @interface BotKPIProgress
 */
export interface BotKPIProgress {
    /**
     * True when every selected flaw is refreshed in the cache.
     * @type {any}
     * @memberof BotKPIProgress
     */
    complete: any | null;
    /**
     * Of the selected flaws, those delivered through this page's last flaw -- the cumulative count a paginating client has received once it appends this page's entries.
     * @type {any}
     * @memberof BotKPIProgress
     */
    deliveredFlaws: any | null;
    /**
     * Of the selected flaws, those already refreshed in the KPI cache at the time of this response.
     * @type {any}
     * @memberof BotKPIProgress
     */
    refreshedFlaws: any | null;
    /**
     * Flaws matching the request's selection filters.
     * @type {any}
     * @memberof BotKPIProgress
     */
    selectedFlaws: any | null;
}
/**
 * Response model for osidb-bot KPI metrics endpoint.
 * 
 * The response is paginated over the selected flaws: each page carries the
 * detail ``entries`` for its slice of the selection, a ``progress`` block,
 * and a ``last_cve`` to continue from (absent/null on the final page).
 * Intermediate pages carry placeholder aggregates (``total_flaws_processed``
 * 0, empty ``features``); the final page carries the complete aggregate.
 * The ``limit`` request parameter is the page size; a selection that fits
 * one page is served as a single final page.
 * @export
 * @interface BotKPIResponse
 */
export interface BotKPIResponse {
    /**
     * Sorted unique affected components in the selected bot flaws, only with detail=true on the final page of a paginated response
     * @type {any}
     * @memberof BotKPIResponse
     */
    availableComponents?: any | null;
    /**
     * Compact suggestion/skip records for this page's flaws, only with detail=true
     * @type {any}
     * @memberof BotKPIResponse
     */
    entries?: any | null;
    /**
     * Per-feature KPI metrics keyed by field name. Empty placeholder on non-final pages of a paginated response.
     * @type {{ [key: string]: BotFeatureKPI; }}
     * @memberof BotKPIResponse
     */
    features: { [key: string]: BotFeatureKPI; } | null;
    /**
     * CVE ID of the last flaw delivered by this page; pass it back as the last_cve query parameter to fetch the next page. Absent (or null) on the final page.
     * @type {any}
     * @memberof BotKPIResponse
     */
    lastCve?: any | null;
    /**
     * Cache refresh progress, present on every paginated response. complete=true reports that the cache holds every selected flaw at its current OSIDB watermark; delivery may still continue via last_cve.
     * @type {any}
     * @memberof BotKPIResponse
     */
    progress?: any | null;
    /**
     * Fingerprint of the selection this page belongs to; pass it back as the selection_id query parameter on continuation requests so every page of the run is served from the same selection. A 409 response means the pinned selection is no longer cached and the run must restart from the first page.
     * @type {any}
     * @memberof BotKPIResponse
     */
    selectionId?: any | null;
    /**
     * Number of bot-processed flaws that contributed to the result: those with at least one suggestion whose timestamp falls in the selected time range, or all bot-processed flaws when no range is given. Placeholder 0 on non-final pages of a paginated response.
     * @type {any}
     * @memberof BotKPIResponse
     */
    totalFlawsProcessed: any | null;
}
/**
 * 
 * @export
 * @interface CVEFeatureName
 */
export interface CVEFeatureName {
}
/**
 * 
 * @export
 * @interface CVEMultiAnalysisRequest
 */
export interface CVEMultiAnalysisRequest {
    [key: string]: any | any;
    /**
     * Agent to use: 'public' (no OSIDB tools) or 'redhat' (with OSIDB tools). Defaults to the server-configured agent (AEGIS_WEB_FEATURE_AGENT).
     * @type {any}
     * @memberof CVEMultiAnalysisRequest
     */
    agent?: any | null;
    /**
     * CVE identifier (e.g. CVE-2025-12345)
     * @type {any}
     * @memberof CVEMultiAnalysisRequest
     */
    cveId: any | null;
    /**
     * Feature names to run. If omitted or empty, a default set of stable features is run.
     * @type {any}
     * @memberof CVEMultiAnalysisRequest
     */
    features?: any | null;
    /**
     * Internal analyst notes providing additional flaw context
     * @type {any}
     * @memberof CVEMultiAnalysisRequest
     */
    steeringNotes?: any | null;
}
/**
 * 
 * @export
 * @interface CVEMultiAnalysisResponse
 */
export interface CVEMultiAnalysisResponse {
    /**
     * Feature name to error detail (only for failures).
     * @type {{ [key: string]: FeatureError; }}
     * @memberof CVEMultiAnalysisResponse
     */
    errors?: { [key: string]: FeatureError; } | null;
    /**
     * Feature name to output model (or null on failure).
     * @type {{ [key: string]: any; }}
     * @memberof CVEMultiAnalysisResponse
     */
    results?: { [key: string]: any; } | null;
}
/**
 * 
 * @export
 * @interface CVESingleAnalysisRequest
 */
export interface CVESingleAnalysisRequest {
    [key: string]: any | any;
    /**
     * Agent to use: 'public' (no OSIDB tools) or 'redhat' (with OSIDB tools). Defaults to the server-configured agent (AEGIS_WEB_FEATURE_AGENT).
     * @type {any}
     * @memberof CVESingleAnalysisRequest
     */
    agent?: any | null;
    /**
     * CVE identifier (e.g. CVE-2025-12345)
     * @type {any}
     * @memberof CVESingleAnalysisRequest
     */
    cveId: any | null;
    /**
     * Internal analyst notes providing additional flaw context
     * @type {any}
     * @memberof CVESingleAnalysisRequest
     */
    steeringNotes?: any | null;
}
/**
 * 
 * @export
 * @interface ComponentFeatureName
 */
export interface ComponentFeatureName {
}
/**
 * 
 * @export
 * @interface ErrorResponse
 */
export interface ErrorResponse {
    /**
     * 
     * @type {any}
     * @memberof ErrorResponse
     */
    detail: any | null;
}
/**
 * 
 * @export
 * @interface FeatureError
 */
export interface FeatureError {
    /**
     * Human-readable error message
     * @type {any}
     * @memberof FeatureError
     */
    detail: any | null;
    /**
     * Exception class name
     * @type {any}
     * @memberof FeatureError
     */
    error: any | null;
}
/**
 * Feature KPI model for CVE analysis feedback.
 * 
 * Contains the acceptance score percentage and filtered log entries for a feature.
 * Entries include both standard user feedback and programmatic (automatic) feedback.
 * @export
 * @interface FeatureKPI
 */
export interface FeatureKPI {
    /**
     * Acceptance score as a percentage (0.0 to 100.0, e.g., 75.0 for 75%)
     * @type {any}
     * @memberof FeatureKPI
     */
    acceptancePercentage: any | null;
    /**
     * Unfiltered versions for this feature, including superseded programmatic records; only with detail=true. Empty string means unknown.
     * @type {any}
     * @memberof FeatureKPI
     */
    availableVersions?: any | null;
    /**
     * List of log entries filtered by feature, sorted by datetime
     * @type {any}
     * @memberof FeatureKPI
     */
    entries: any | null;
}
/**
 * Data structure for feedback.
 * 
 * All fields are stored without modification to preserve original data.
 * CSV escaping is handled automatically by the csv library during logging.
 * @export
 * @interface Feedback
 */
export interface Feedback {
    /**
     * 
     * @type {any}
     * @memberof Feedback
     */
    accept?: any | null;
    /**
     * 
     * @type {any}
     * @memberof Feedback
     */
    actual?: any | null;
    /**
     * 
     * @type {any}
     * @memberof Feedback
     */
    cveId: any | null;
    /**
     * 
     * @type {any}
     * @memberof Feedback
     */
    email: any | null;
    /**
     * 
     * @type {any}
     * @memberof Feedback
     */
    expected?: any | null;
    /**
     * 
     * @type {any}
     * @memberof Feedback
     */
    feature: any | null;
    /**
     * 
     * @type {any}
     * @memberof Feedback
     */
    rejectionComment?: any | null;
    /**
     * 
     * @type {any}
     * @memberof Feedback
     */
    requestTime?: any | null;
}
/**
 * 
 * @export
 * @interface HTTPValidationError
 */
export interface HTTPValidationError {
    /**
     * 
     * @type {any}
     * @memberof HTTPValidationError
     */
    detail?: any | null;
}
/**
 * Component-level feedback diff for a KPI entry.
 * 
 * Populated only for component features when ``detail=true`` is passed to the
 * KPI endpoint.
 * @export
 * @interface KPIComponentDetails
 */
export interface KPIComponentDetails {
    /**
     * Components suggested by AEGIS
     * @type {any}
     * @memberof KPIComponentDetails
     */
    suggestedComponents?: any | null;
}
/**
 * Individual KPI entry model.
 * 
 * Contains datetime, acceptance status, and AEGIS version for a feedback entry.
 * When ``detail=true`` is passed to the KPI endpoint, optional fields are
 * populated with CVE and component feedback context.
 * @export
 * @interface KPIEntry
 */
export interface KPIEntry {
    /**
     * Whether the feedback was accepted
     * @type {any}
     * @memberof KPIEntry
     */
    accepted: any | null;
    /**
     * AEGIS version at time of feedback (may be empty string if not available)
     * @type {any}
     * @memberof KPIEntry
     */
    aegisVersion?: any | null;
    /**
     * Component feedback diff (included when detail=true for component features)
     * @type {any}
     * @memberof KPIEntry
     */
    components?: any | null;
    /**
     * CVE identifier (included when detail=true)
     * @type {any}
     * @memberof KPIEntry
     */
    cveId?: any | null;
    /**
     * Timestamp of the feedback entry (format: YYYY-MM-DD HH:MM:SS.mmm or YYYY-MM-DD HH:MM:SS)
     * @type {any}
     * @memberof KPIEntry
     */
    datetime: any | null;
    /**
     * Feedback origin: manual or programmatic (included when detail=true)
     * @type {any}
     * @memberof KPIEntry
     */
    feedbackSource?: any | null;
}
/**
 * Data structure for programmatic feedback collected when user saves a flaw.
 * 
 * Captures the AI suggested value and the actual submitted value for comparison.
 * The acceptance_score and llmjudge_explanation are calculated server-side
 * and should not be sent by clients.
 * @export
 * @interface ProgrammaticFeedback
 */
export interface ProgrammaticFeedback {
    [key: string]: any | any;
    /**
     * 
     * @type {any}
     * @memberof ProgrammaticFeedback
     */
    cveId: any | null;
    /**
     * 
     * @type {any}
     * @memberof ProgrammaticFeedback
     */
    email: any | null;
    /**
     * 
     * @type {any}
     * @memberof ProgrammaticFeedback
     */
    feature: any | null;
    /**
     * 
     * @type {any}
     * @memberof ProgrammaticFeedback
     */
    submittedValue?: any | null;
    /**
     * 
     * @type {any}
     * @memberof ProgrammaticFeedback
     */
    suggestedValue?: any | null;
}
/**
 * Sort order for datetime field.
 * @export
 * @interface SortOrder
 */
export interface SortOrder {
}
/**
 * 
 * @export
 * @interface ValidationError
 */
export interface ValidationError {
    /**
     * 
     * @type {any}
     * @memberof ValidationError
     */
    ctx?: any | null;
    /**
     * 
     * @type {any}
     * @memberof ValidationError
     */
    input?: any | null;
    /**
     * 
     * @type {any}
     * @memberof ValidationError
     */
    loc: any | null;
    /**
     * 
     * @type {any}
     * @memberof ValidationError
     */
    msg: any | null;
    /**
     * 
     * @type {any}
     * @memberof ValidationError
     */
    type: any | null;
}
