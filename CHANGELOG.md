# OSIM Changelog

## [Unreleased]

### Removed
* Deprecate the Bugzilla integration: remove the BZ API key, Bugzilla links from the flaw form, and the flaw Bugzilla link builder (`OSIDB-5989`)
* Remove the Bugzilla (OSIDB) comments: the comments section shows internal Jira comments only, CVE requests are recorded as internal Jira comments, and comments are dropped from the flaw schema, alerts, and AI context (`OSIDB-6002`)

### Changed
* Raise the incident state directly on the flaw form instead of the incident-requests endpoint (`OSIDB-6013`)

## [2026.12.1]

### Added
* make BUs to be the core visual work distribution element (`OSIDB-5924`)

### Changed
* Record rejected Aegis AI-Bot suggestions as appended `AI-Bot-Rejected` `aegis_meta` entries instead of removing the pending entry (`OSIDB-5908`)
* Load osidb-bot KPI metrics by repeating the same request until the server-side cache refresh completes, with a live refresh progress bar, replacing the `last_cve` pagination and selection pinning (`AEGIS-550`)

## [2026.12.0]
### Added
* Color-code flaw form fields with a pending Aegis AI-Bot suggestion with a yellow warning highlight (`OSIDB-5908`)
* Show pending Aegis AI-Bot impact suggestions with their value, explanation, and metadata, and let analysts accept or reject them from the Impact field (`OSIDB-5908`)
* Provide conflict handling solutions for flaw affects operations (`OSIDB-5794`)
* Provide conflict handling solutions for CVSS score operations (`OSIDB-5792`)
* Show whether each affect was created by a user or by automation in a sortable, filterable Provenance column (`OSIDB-5421`)
* Capture sampled browser OpenTelemetry traces for page loads, SPA navigations, requests, and errors; support OTLP runtime configuration and a same-origin collector proxy

### Changed
* Load flaw history automatically only when a flaw has fewer records than `OSIM_FLAG_HISTORY_AUTO_LOAD_LIMIT` (default 200), and show a button to load larger histories (`OSIDB-5919`)

## [2026.11.2]

### Fixed
* Do not break flaw view when an affect request fails (`OSIDB-5909`)

## [2026.11.1]
### Added
* Add internal steering notes to the Aegis Multi Suggest dropdown, apply them locally to suggestion requests, and persist them with Save Changes (`AEGIS-520`)
* Keep non-overlapping flaw edits when a save hits a newer server version (`OSIDB-5790`)
* Choose which value to keep when a flaw save overlaps a newer server version (`OSIDB-5791`)

### Changed
* BU labels can no longer be added or removed. You can still change the contributor (`OSIDB-5841`)

### Fixed
* Refresh forwarded OSIDB access tokens before KPI requests so date-range and filter changes continue working after token expiry, and identify failed sources with actionable errors and explicit incomplete-result states (`AEGIS-547`)
* Keep the flaw page from scrolling to the bottom when an Aegis suggestion tooltip opens (`OSIDB-5844`)

## [2026.11.0]
### Added
* Show black-outlined, yellow-filled warning icons with recorded reasons, discarded suggestions, and available metadata when AI-Bot skips field suggestions, including when AI generation is disabled, with copy and close controls in the detail popups (`OSIDB-5469`)

### Fixed
* Keep flaw text fields responsive on flaws with many affects by checking only form fields while typing (`OSIDB-5839`)
* Show Aegis Multi Suggest loading indicators only for selected fields and clear them when generation completes (`AEGIS-542`)
* Preserve AI-suggested flaw values during background loads, refreshes, and mid-air collision resolutions, and prevent stale responses from changing another flaw (`AEGIS-502`)

## [2026.10.1]
### Added
* Show why an automated workflow label was applied, on the flaw state badge and in the flaw queue (`OSIDB-5347`)
* Show optional Aegis suggestion metadata in tooltips (`OSIDB-5272`)
* Link an existing Jira or Bugzilla tracker to another flaw's affect on demand, so one tracker can cover multiple flaws without a manual sync (`OSIDB-5471`)
* Show related entities audit entries in flaw history (`OSIDB-5687`)
* Choose a resolution, applicable VEX justification, and optional comment when bulk-closing Jira trackers; show per-tracker failures and keep failed trackers selected for retry (`OSIDB-5739`)
* Avoids overriding the affect when there was an error and the affect was not saved. (`OSIDB-5297`)

### Changed
* Replace Full Flaw Suggestions with a Multi Suggest split button beside the Bugzilla/Jira links, with field selection, empty-field defaults, override indicators, and a select/unselect-all toggle; apply AI suggestions only to checked fields (`AEGIS-527`)
* Widen SRP dialogs for better readability: forms to 1200px/85vw, payload editor to 1400px/90vw with vertical textarea resizing (`OSIDB-5597`)

### Fixed
* Keep label additions and edits when Save Changes also updates other flaw fields (`OSIDB-5501`)
* Use `manual_due_at` backend field instead of read-only `due_at` for editable due dates in SRP milestone dialogs (`OSIDB-5558`)

## [2026.10.0]
### Added
* Add a Full Flaw Suggestions button above Title to request all enabled AI field suggestions in one call, with per-field revert and feedback (`AEGIS-455`)
* Add CRA SRP reportable event and payload edit dialogs for 24h AEV, 72h AEV, final AEV, 24h SI, 72h SI, and final SI reports (`OSIDB-5614`, `OSIDB-5615`, `OSIDB-5616`, `OSIDB-5617`, `OSIDB-5618`, `OSIDB-5619`, `OSIDB-5620`)
* Add Submission Date and Time column to SRP milestones table for tracking when reports were submitted (`OSIDB-5493`)
* Add Creation Date column to SRP milestones table for tracking when milestones were created (`OSIDB-5492`)
* Replace EU member states text input with interactive multi-select dropdown to prevent invalid country codes (`OSIDB-5552`)
* Add specialized dialog for Additional Information Response (`OSIDB-5621`)

### Changed
* Highlight unmodified Aegis bot suggestions, including their explanation, in every flaw state (`AEGIS-470`)
* Clarify CRA/SRP terminology: top-level entities are now "SRP Reportable Events", internal reports are "SRP Reports", and additional information requests are "Additional Information Responses" (`OSIDB-5555`)
* Preserve unsaved/failed label edits and typed contributors for `context_based` and `bu` labels; restrict label field editing to those types (`OSIDB-5349`)
* Align CRA SRP AEV and Severe Incident popup field ordering, bottom tracking-field grouping, and final AEV mitigation inheritance from the 72h report (`OSIDB-5616`)

### Fixed
* Fix timezone handling in SRP timer start date to prevent off-by-one-hour errors in due date calculations (`OSIDB-5624`)

## [2026.9.0]
### Added
* Add bulk close functionality for Jira trackers in affects table with confirmation dialog

### Fixed
* Show top-level SRP overdue information from the latest report (`OSIDB-5480`)

### Changed
* Make `ps_module` field read-only in the affects table; OSIDB determines the module from `ps_update_stream`. Changed values now show a strikethrough until the flaw is saved (`OSIDB-4704`)

## [2026.8.2]
### Fixed
* Restore OSIDB mid-air collision detection on PUT (`OSIDB-5285`)

## [2026.8.1]
### Fixed
* Allow empty Source Component on flaws in NEW state (`OSIDB-5273`)
* Make workflow, product_family and alias labels non-editable (`OSIDB-5385`)
* Fix strikethrough incorrectly applied to labels without relevant field (`OSIDB-5375`)

## [2026.8.0-patch-missing-labels]
### Fixed
* New labels can now be displayed on flaw page and queried on advanced search

## [2026.8.0-patch-workflow-labels]
### Fixed
* Make workflow labels not editable (`OSIDB-5310`)

## [2026.8.0-hotfix]
### Fixed
* Remove `affects` from flaw list/search `include_fields` to improve Advanced Search performance (`OSIDB-5314`)

## [2026.8.0]
### Added
* Add manual component suggestions for Source Component field (`OSIDB-4996`)
* Add workflow label type support in Labels section (`OSIDB-5019`)
* Show ecosystem information in Aegis component suggestion tooltips (`OSIDB-5252`)
* Add SRP (Single Reporting Platform) summary section to flaw detail page for CRA compliance (`OSIDB-5091`)
* Add SRP status column and filtering in flaw list for CRA compliance (`OSIDB-5125`)
* Add expandable SRP report table with Add/Edit dialogs for managing reports and milestones (`OSIDB-5092`)

### Fixed
* Make workflow labels not editable (`OSIDB-5310`)
* Disable "Save Changes" and "Reset Changes" buttons when no flaw changes have been made (`OSIDB-4973`)
* Fix my issues flaw list filter to use email instead username (`OSIDB-5143`)
* Fix "Pending Bot Processing" label incorrectly shown on processed flaws (`OSIDB-5216`)
* Fix missing error notifications on affect updates (`OSIDB-5196`)

### Changed
* Update error message on failed logging (`OSIDB-5011`)
* Rename 'Contributors' section to 'Labels' and remove workflow state change buttons (`OSIDB-5019`)

## [2026.5.1]
### Added
* Add support for Business Unit (BU) label type for flaw triage (`OSIDB-4982`)

## [2026.5.0]
### Added
* Make Aegis title and description suggestions atomic (`AEGIS-293`)

### Fixed
* Prevent contributors loading when there is not Jira API key set (`OSIDB-4940`)
* Fix duplicate affect UUIDs in multiflaw tracker requests (`OSIDB-4934`)
* Automatically close Aegis explanation tooltips when clicking outside of them (`OSIDB-4941`)
* Fix wrong results for affects and trackers facets in advance search (`OSIDB-4782`)

### Changed
* Support lowercase CVE IDs on URLs (Flaw links, advance search and quick search) (`OSIDB-4925`)

## [2026.4.1]
### Added
* Added email validation on Flaw Owner field (`OSIDB-4846`)
* New UI elements for Aegis tooltips (`Aegis-395`)
* Support affect field bulk clearing (`OSIDB-4839`)

### Changed
* New Jira authentication using user emails (`OSIDB-4533`)
* Support Jira Cloud internal comments, mentions and smart links (`OSIDB-4534`)

## [2026.4.0]
### Added
* Add explanation tooltips to Aegis Bot values (`OSIDB-4841`)

### Fixed
* Fix incorrect flaw field highlighting for normal suggestions (`OSIDB-4862`)

## [2026.3.2]
### Changed
* Remove description review process (`OSIDB-4472`)

## [2026.3.1]
### Added
* Add labels to un processed flaws by OSIDB-Bot (`OSIDB-4791`)
* Add feedback actions for OSIDB-Bot values (`OSIDB-4823`)

### Fixed
* OSIDB Bot highlighting is kept when flaw state is empty (`OSIDB-4824`)
* Self assign owner uses always user email (`OSIDB-4852`)

## [2026.3.0]
### Added
* Add highlighting on OSIDB Bot edited fields (`OSIDB-4790`)
* Remove OSIDB Bot highlighting on flaw state change (`OSIDB-4824`)

### Fixed
* Fix contributors input cleared on suggestion click (`OSIDB-4770`)
* Group by module on multi flaw affects not showing correct values (`OSIDB-4684`)
* Revert CVSS Aegis suggestion removes all value (`OSIDB-4780`)

### Changed
* Allow single CWE value only (`OSIDB-4745`)
* Changed texts on Aegis suggestion tooltips (`OSIDB-4835`)

## [2026.1.2]
### Fixed
* Send partially modified Aegis-suggestions (`OSIDB-4764`)
* Workaround for critical OSIDB performance issues (`OSIDB-4684`)

## [2026.1.1]
### Added
* Automatically record suggestion quality feedback on Flaw save (`AEGIS-291`)

### Fixed
* Remove requirement for versions in Analyzed Component Field (`OSIDB-4696`)
* Allow single feedback per Aegis suggestion (`AEGIS-283`)
* Affects revert button not working (`OSIDB-4702`)
* Adjusted duplicated affects validation to be less strict (`OSIDB-4740`)
* Update PURL validation to use latest affect data (`OSIDB-4724`)

### Changed
* Force internal comment on Incident Request (`OSIDB-4589`)
* Keep affects table horizontal scrollbar visible within viewport (`OSIDB-4714`)

## [2026.1.0]
### Added
* Add clickable MITRE links for CWE values in the CWE field (`OSIDB-4362`)
* Add KPI metrics data visualization (`AEGIS-196`)
* Added optional comment popup for Aegis suggestions feedback (`AEGIS-266`)

### Fixed
* Pin new affect rows on top  (`OSIDB-4342`)
* Suggest trackers across all existing rows (`OSIDB-4638`)
* Fix Aegis AI badges missing in history for most suggestion types (`OSIDB-4711`)

### Changed
* Rename flaw "Components" field to "Source Component" (`OSIDB-4690`)
* Adjust uniqueness check on ps_component/purl (`OSIDB-4667`)
* Updated aegis feedback method (`AEGIS-203`)
* Highlight selected rows in affects table (`OSIDB-4715`)
* Pin select column to the left in affects table (`OSIDB-4715`)
* Improve Aegis AI error messages for network and backend failures (`AEGIS-272`)
* Updated aegis feedback method (`AEGIS-203`)

## [2025.12.0]
### Added
* Add subpackages PURL column on affects table (`OSIDB-4697`)
* Add validations to PURLs in affect table fields (`OSIDB-4698`)

## [2025.11.4-hotfix]
### Fixed
* Allow Reset and Revert on "Done" workflow state (`OSIDB-4686`)
* Allow Reset on "Rejected" workflow state (`OSIDB-4686`)

## [2025.11.4]
### Added
* Add affect loading progress indicator (`OSIDB-4631`)
* Added a counter of selected rows in affects table (`OSIDB-4608`)
* Offer Aegis-suggested statement text (`AEGIS-250`)
* Offer Aegis-suggested mitigation text (`AEGIS-251`)

### Fixed
* `Create Jira Task` option not working if there are no changes (`OSIDB-4632`)
* Fix issues when parsing links in internal comments (`OSIDB-4669`)
* Corrected problems when editing references and acknowledgements (`OSIDB-4641`)

### Changed
* Removed Affects V1 implementation (`OSIDB-4660`)
* Make affects actions columns always visible (`OSIDB-4606`)
* Consolidated success toast notifications for affects and trackers (`OSIDB-4518`)

## [2025.11.3]
### Added
* Added CWE title to suggestion hover details (`AEGIS-236`)
* Offer Impact suggestions from Aegis (`AEGIS-224`)
* Offer CVSS suggestions from Aegis (`AEGIS-225`)
* Support Aegis suggestions for title and description (`AEGIS-226`)

## [2025.11.2]
### Added
* Support multiple Aegis-AI CWE suggestions (`AEGIS-202`)
* Add bulk editing to affects (`OSIDB-4515`)
* Add Multi-flaw tracker creation (`OSIDB-4519`)
* Support revert and reset workflow functions (`OSIDB-4489`)

## [2025.11.1-hotfix]
### Changed
* Migrate flaws endpoint from v1 to v2 API (`OSIDB-4617`)
* Prevent reverting Incident State to blank after a value has been set (`OSIDB-4028`)

## [2025.11.1]
### Fixed
* Remove deprecated `order` attribute from Comment model

### Changed
* Update incident state field to match OSIDB (`OSIDB-3850`)

## [2025.11.0]
### Added
* Tour guide for new features (`OSIDB-4583`)
* Allow grouping affects by ps_module (`OSIDB-4546`)

## [2025.10.0]
### Fixed
* Fix multi-row operations in affects table (`OSIDB-4381`)
* Affect's CVSS changes not saved/commited (`OSIDB-4431`)
* Fix history section becoming hidden after saving flaw changes (`OSIDB-4491`)
* 'Open in Jira' link hidden when flaw does not have alerts (`OSIDB-4523`)
* Fix references and acknowledgements remaining in edit state after saving (`OSIDB-4484`)

### Changed
* Implement AffectsV2 (`OSIDB-4459`)
  * Rewrite table using TanStack Table
  * Merge Trackers and Affects into one table
  * Make cells editable in favor of a row edit mode (`OSIDB-4409`)
  * Fix alphanumeric sorting (`OSIDB-4336`)
  * Added `Labels` column
  * Allow customizing columns visibility and order
  * Allow filtering by any column
  * Added global filter/search
  * Allow sorting by any column with the option to combine them
  * Added bulk actions for filing trackers
  * Fixed some issues of old implementation
  * Allow grouping affects by PsModule (`OSIDB-4546`)

## [2025.9.0]
### Added
* Support extending session (reauthenticating) (`OSIDB-4275`)
* Add Aegis-AI regulatory notifications (`AEGIS-62`)
* Show time in Flaw index/list view (`OSIDB-4407`)
* Prompt user for comment on Impact change when Flaw is beyond Triage (`OSIDB-4412`)

### Fixed
* Correctly display line breaks in comments (`OSIDB-4290`)
* Fix UI layout issues for smaller resolutions (`OSIDB-4411`)
* Fix API Keys not loaded on new user session (`OSIDB-4416`)
* Fix affect updates getting lost when deleting an affect (`OSIDB-4357`)

### Changed
* Move labels table after trackers (`OSIDB-4082`)
* Reduce network calls in post-save Flaw refresh (`OSIDB-4267`)
* CWE suggestions using AegisAI (`AEGIS-69`)
* Only expand Contributors table when a label is new or assigned (`OSIDB-4083`). 
* Remove validation preventing incident state changes without approved description (`OSIDB-4441`)

## [2025.8.0]
### Added
* Add expiring session banner (`OSIDB-4275`)

### Fixed
* Fix only showing 100 affects in flaw view (`OSIDB-4393`)
* Fix incorrect "unset api keys" notification (`OSIDB-4390`)

## [2025.7.0]
### Added
* CVSS4 support, disabled until adoption (`OSIDB-2363`)

### Fixed
* Fix performance issues with affects updates (`OSIDB-4273`)
* Fix wrong affected component names from OCI and RPMMOD types (`OSIDB-4358`)

### Changed
* Bugzilla and Jira api keys are now saved on the backend (`OSIDB-4312`)
* Show api key is now a field button instead a separate radio input (`OSIDB-4312`)
* Improve loading performance by splitting up flaw and affect requests  (`OSIDB-4266`)
* Don't update Flaw when only affects are modified (`OSIDB-4270`)

## [2025.6.0]
### Added
* Add an unified view for all comment types  (`OSIDB-3467`)
* Support changing between display modes in comment section (`OSIDB-3467`)
* Add searchbox filter on trackers table (`OSIDB-4062`)
* Show CVE ID on page title (`OSIDB-3715`)
* Resizable column widths in affects section tables (`OSIDB-4074`)

### Fixed
* Display CISA as an Issuer (`OSIDB-4279`)

### Changed
* Renamed Incident states (`OSIDB-3850`)

## [2025.4.0]
### Added
* Validate Discouraged an Prohibited CWE usage (`OSIDB-4127`)
* Added CVE ID link on flaw form (`OSIDB-3118`) 

### Fixed
* Fixed inconsistent local storage cached values (`OSIDB-4129`)

## [2025.3.2]
### Added
* Added colors to flaw list labels (`OSIDB-3992`)
* Tacker links on tracker manager (`OSIDB-3595`)

### Fixed
* Prevent flaw form UI rebasing screen bounds when using large input values (`OSIDB-4079`)

### Changed
* Show privacy notice to users only once (`OSIDB-4077`)
* Hide labels that are already assigned to a contributor on flaw queue (`OSIDB-3993`)

## [2025.3.1]
### Fixed
* Issue with affect justifications (`OSIDB-4075`)

## [2025.3.0]
### Added
* Global privacy notice toast (`OSIDB-3997`)
* Public comments privacy notice banner (`OSIDB-3997`)
* Provide seconds in flaw history timestamps (`OSIDB-3958`)
* Add justification field for not affected affects (`OSIDB-4009`)
* New affects are added in edit mode (`OSIDB-3953`)

### Fixed
* Fix infinite loop on flaw update (`OSIDB-4026`)
* Flaw label contributor can now be removed (`OSIDB-4014`)

### Changed
* Add a checkbox to hide/show flaw labels (`OSIDB-3991`)
* Move contributors table next to affect section (`OSIDB-3995`)
* Remove capitalization of labels in flaw queue view (`OSIDB-3994`)

## [2025.2.0]
### Added
* Show Flaw Labels on Flaw List Component (`OSIDB-3805`)
* Support PURLs in affected components (`OSIDB-3412`)
* Increase step value for affects and trackers per page (`OSIDB-3508`)
* Support custom number of items per page in affects and trackers tables (`OSIDB-3507`)
* Support showing all trackers/affects in single page (`OSIDB-3506`)
* Add suggestions on CWE Field (`OSIDB-3743`)
* Show Flaw contributors table on edit view (`OSIDB-3806`)
* Add a link to Jira task on top right of the flaw form (`OSIDB-3964`)

### Fixed
* Fix incorrect affects ordering by Impact and Resolution (`OSIDB-3480`)
* Fix incorrect embargoed state of CVSS scores (`OSIDB-3861`)
* Prevent focus-loss when editing new affects by exempting them from auto-sort (`OSIDB-3972`)
* Fix cutoff display issue with PURLs in affect table (`OSIDB-3946`)
* Fix erroneous PURL validation error alert icon (`OSIDB-3947`)
* Fix sending ps_component with when purl is set (`OSIDB-3860`)

## [2024.12.1]
### Fixed
* Fix save all button behavior for affects table (`OSIDB-3664`)
* Fix loss of focus and undesirable sorting on affects being edited (`OSIDB-3700`)
* Fix CVSS not created for new affects on save (`OSIDB-3777`)

### Changed
* Move notifications to left side (`OSIDB-3543`)
* Don't show notifications when they are disabled (`OSIDB-3543`)

## [2024.12.0]
### Added
* Add component column to trackers table (`OSIDB-3721`)
* Warning when filing trackers on CVEs with low severity (`OSIDB-3429`)
* Date range filter on history (`OSIDB-3562`)

### Fixed
* Fix trackers status filter not working (`OSIDB-3720`)
* Fix duplicated values on CVSS displays (`OSIDB-3658`)
* Fix wrong advance search custom order (`OSIDB-3609`)

### Changed
* Enable manual flaw association in Trackers Manager while query for related flaws resolves (`OSIDB-3739`)

## [2024.11.1]
### Added
* Support multiple user saved searches (`OSIDB-3554`)
* Allow editing/removing/adding saved user searches (`OSIDB-3555`)
* Added pagination to history section (`OSIDB-3563`)
* Integrate CVSS Calculator on affect's CVSS editing field (`OSIDB-3434`)

### Fixed
* Time format on history dates changed from 12h to 24h (`OSIDB-3645`)
* Fix some update streams not showing until De/Select All button is clicked on PS Modules with *some but not all* trackers already filed (`OSIDB-3674`)
* Prevent flaw saving if CVSS vector is invalid (`OSIDB-3275`)
* Unable to remove affect CVSS (`OSIDB-3675`)

### Changed
* Extend advance search UI to handle multiple saved searches (`OSIDB-3556`)

## [2024.11.0]
### Added
* Add multi-flaw tracker filing (`OSIDB-3129`)
* Added new CVSS versions and issuers on flaw form (`OSIDB-3546`)

### Fixed
* Corrected BZ link overlapping flaw promotion button (`OSIDB-3529`)
* Refresh trackers after filing new trackers (`OSIDB-3483`)

### Changed
* Allow empty impact on flaw (`OSIDB-3596`)
* Indicate affect module filters functionality more clearly (`OSIDB-3509`)
  * Reflects component selections in Tracker Manager
  * Reworked Affect Offering UI to make filtering functionality clearer

## [2024.10.0]
### Added
* Extend incident types to include 'Minor' and 'Zero Day' (`OSIDB-3442`)
* Added Flaw History section (`OSIDB-3371`)
* Added new flaw reference type "Upstream" (`OSIDB-3566`)

### Fixed
* Corrected wrong tooltips on advance search, empty/non-empty buttons (`OSIDB-3502`)
* Show comment field on CVSSv3 when the score is the same but the comment is not empty (`OSIDB-3400`)
* Use UTC time for created date on flaw list (`OSIDB-3478`)
* Automatically reset affect's delegated resolution when affectedness is set to not affected (`OSIDB-3533`)

### Changed
* Display NVD CVSS when it is available (`OSIDB-3546`)

## [2024.9.2]
### Added
* Add query filter support on advance search (`OSIDB-3088`)
* Support saving query filter on default user search (`OSIDB-3387`)
* Allow emptiness advanced search on supported fields (`OSIDB-3389`)
* Add additional sortable fields for advance search results (`OSIDB-3388`)
* Added tootlips with full string value on affect/tracker fields that can be truncated (`OSIDB-3453`)
* Disable file tracking button for non saved new affects (`OSIDB-3474`)

### Fixed
* Fix swapped values on trackers `Modules` and `Stream` values (`OSIDB-3443`)
* Adding new trackers temporary populate trackers table (`OSIDB-3474`)

## [2024.9.1]
### Fixed
* Fix wrong tracker links (`OSIDB-3443`)

## [2024.9.0]
### Added
* Allow using default ordering in flaw list page (`OSIDB-3187`)
* Support operations for a selection of affects (`OSIDB-2818`)
* Support filing trackers for a selection or individual affects (`OSIDB-2818`)
* Provide default values when adding new affects (`OSIDB-2818`)
* Added different filters for affects and trackers (`OSIDB-2818`)
* Support field specific sorting for affects and trackers (`OSIDB-2818`)
* New modal view for trackers manager for individual/selected affects (`OSIDB-2818`)
* Provide Bug ID information for trackers display (`OSIDB-2818`)
* In the event of saving multiple trackers with some failing, the affect 
trackers will be refreshed (`OSIDB-3402`)
* Display score on affect's CVSS column (`OSIDB-3397`)
* Allow removing CVSS on affects (`OSIDB-3397`)

### Fixed
* Correct `affected module` information source on trackers display (`OSIDB-2818`)
* Allow setting and modifying affect's CVSS (`OSIDB-3397`)

### Changed
* Improved performance by reusing access token until is expired (`OSIDB-3373`)
* Re-design of affects view (`OSIDB-2818`)
* Re-design of trackers view (`OSIDB-2818`)
* Modified layout of trackers manager (`OSIDB-2818`)
* Fetch flaws on the background to improve performance (`OSIDB-3373`)
* Add CVEORG Source for Flaw (`OSIDB-3394`)

### Removed
* Removed `type` information for trackers display (`OSIDB-2818`)

## [2024.8.0]
### Added
* Add button to Bugzilla on public and private comments
* `DEFER` is now a possible affect resolution (`OSIDB-3286`, `OSIDB-3288`)

### Fixed
* Allow saving flaws with historical affects (`OSIDB-3262`)

## [2024.7.2]
### Added
* Indicate when trackers are unexpectedly not available (`OSIDB-3158`)

### Fixed
* Fix comment#0 and description fields layout (`OSIDB-3174`)
* Indicate when single tracker successfully filed (`OSIDB-3144`)

### Changed
* Jira suggestions are now filtered by the current project (`OSIDB-3189`)

## [2024.7.1]
### Added
* Apply modified style to references and ackowledgements cards when they differ to the saved value (`OSIDB-2905`)
* Sort affects by product family, alphabetically (`OSIDB-2533`)
* Suggestions for Flaw Owner field (`OSIDB-3004`)
* Suggestions for Jira mentions in internal comments (`OSIDB-3005`)
* Support for non empty CVE Description on advanced search (`OSIDB-3138`)

### Fixed
* Bugzilla tracker link overlaps with the workflow actions (`OSIDB-3089`)
* Duplicated loading spinner on flaw lists (`OSIDB-3092`)
* Internal comments creation fails on chrome browser (`OSIDB-3091`)
* Auto commit edited references and ackowledgements when start editting a new one (`OSIDB-2905`)
* Affects resolution is not updated after changing affectedness (`OSIDB-3123`)
* Affect CVSS scores wouldn't save properly (`OSIDB-3100`)
* Can't clear CVSS score from a flaw (`OSIDB-1843`)
* Flaw could not be saved without affects in several situations (`OSIDB-3099`)

### Changed
* Reload trackers after filing trackers (`OSIDB-3049`)
* Changed order of saving operations when updating a flaw (`OSIDB-3100`, `OSIDB-3099`)

### Removed
* Remove dirty flag from footer and from build validation process (`OSIDB-3068`)
* Being unable (with one action) simultaneously update a flaw's components and affects (`OSIDB-3100`)

## [2024.7.0]
### Fixed
* Missing references and/or acknowledgements after multiple creation (`OSIDB-3066`)
* Form is not disabled during multiple references and/or acknowledgements creation (`OSIDB-3066`)
* Exclude empty state from open issues filter (`OSIDB-3067`)
* Affect CVSS scores could not be edited (`OSIDB-3042`)
* Some affects' trackers were not showing (`OSIDB-3065`, `OSIDB-3074`)

### Changed
* Make text area descriptions layout static (always visible) (`OSIDB-2005`)

### Removed
* Remove extra whitespace and optimize UI spacing (`OSIDB-2005`)
* Remove buttons to show/hide text area descriptions (they are always visible now) (`OSIDB-2005`)

## [2024.6.2]
### Added
* Create Jira task on demand for legacy flaws (`OSIDB-2883`)
* Jira contributors field is now displayed on the Flaw form (`OSIDB-2916`)
* Hover style on Cvss Calculator buttons (`OSIDB-2511`)

### Fixed
* Flaws without a Jira task cannot be updated (`OSIDB-2960`)
* Remove Trackers section on Flaw Edit (`OSIDB-2954`)
* Owner - Status text overlap on flaw list (`OSIDB-2827`)
* Fix Error for Duplicated Affects (`OSIDB-2894`)
* Missing Expand All button on initial Flaw load (`OSIDB-3024`)
* Formatting for Tracker table timestamps (`OSIDB-2983`)
* Inconsistent focusing on calculator fields (`OSIDB-2511`)

### Changed
* Temporary disable private comments creation (`OSIDB-3002`)
* Enable private comments creation again (`OSIDB-3012`)
* Highlight form style for embargoed flaw (`OSIDB-2984`)
* Added Cvss Score value to Cvss Vector field (`OSIDB-2511`)

### Removed
* Removed Cvss Score field (`OSIDB-2511`)

## [2024.6.1]
### Added
* Support private Bugzilla comments (`OSIDB-2912`)
* Add Created At on Flaw Edit (`OSIDB-2945`)
* Add Affect affectedness on Advanced Search (`OSIDB-2951`)
* Limit Affect resolution options based on affectedness value (`OSIDB-2787`)

### Fixed
* Refresh flaw after cvss scores on create (`OSIDB-2981`)
* Flaw form not being responsive after save (`OSIDB-2948`)
* Don't update unmodified affects (`OSIDB-2946`)
* Fix CVSS score reset on Flaw reset (`OSIDB-2701`)
* Fix Flaw save with removing unsaved affects (`OSIDB-2934`)
* Manage Trackers: Eliminate unnecessary space, improve layout organization (`OSIDB-2949`, `OSIDB-2987`)
* Prevent unhelpful error notifications (`OSIDB-2962`, `OSIDB-2998`)

## [2024.6.0]
### Added
* Embedded Cvss3 calculator in `Flaw` views (`OSIDB-1204`)
* Self-Assign button for Flaws (`OSIDB-2593`)
* Provide time to Public Date field (`OSIDB-1848`)
* Add neighboring dropdown menu to Flaw Description for its review workflow (`OSIDB-2623`)
* Add CVE Require Description for AdvancedSearch (`OSIDB-2624`)
* Support for references and acknowledgements on flaw creation (`OSIDB-2319`)
* Sort Advanced Search Options alphabetically (`OSIDB-2805`)
* Add tracker links on affects and flaw form (`OSIDB-2630`)
* Add button to expand all affects (`OSIDB-2817`)
* Sort impact options logically (`OSIDB-2791`)
* Advanced search on emptiness for CVE ID (`OSIDB-2806`)
* Embedded Alerts on top of the Flaw form (`OSIDB-1211`)
* Add Incident State for AdvancedSearch (`OSIDB-2892`)
* Manage adding mulitple trackers (`OSIDB-2673`, `OSIDB-2811`)
* Hide references description when it is not set (`OSIDB-2846`)
* Create and delete Affects in single request (`OSIDB-2821`)
* Add link to bugzilla tracker on Flaw form (`OSIDB-2897`)
* Set public date to current date on unembargo (`OSIDB-2829`)
* Add CVSSv3 score explanation input field (`OSIDB-2913`)
* Remove checkbox on IssueQueue (`OSIDB-2488`)

### Fixed
* Fixed overlap on edit buttons at References and Acknowledgements items
* Fixed inconsistent style on read-only fields with empty value
* Fixed `References` and `Acknowledgements` don't open when new item is added
* Fixed editing bugs on `References` and `Acknowledgements` lists
* Fixed `Affiliation` text overflow on `Acknowledgements` labels
* Fixed possible incorrect CVSS2 instead of CVSS3 display (`OSIDB-2308`)
* Flaw CVSS3 score is now readonly (`OSIDB-2308`)
* Flaw Comment#0 (former description) field is now writable only upon Flaw creation (`OSIDB-2308`)
* Fixed ability to create comments on public flaws
* Provide unembargo confirmation ID for Embargoed Flaws without a CVE
* Saving indication for saving Flaw edits
* Supplied missing validation indication fo Reported Date
* Removed CVE as required field
* Refreshing behavior fixed
* Fixed incorrect prompt message on `References` deletion
* Fixed `Reference` external url validation to accept `http://`
* Date Field: Restore clickability to save/cancel buttons on Date field, Fixes escape key functionality, Prevents reappearing value from cancelled edit
* Fixed NVD and RH CVSS Score diff highlight
* Fixed duplicated search option on `AdvancedSearch` page
* Fixed redirect `Flaws` link on `Flaw` edit page when `Flaw` is not found.
* Fixed Scroll bar on `Flaws` list
* Fixed 'outdated Flaw' error when updating affects, references, acknowlegdements, CVSS scores, flaw
* The session is now shared across tabs
* Fixed CVSS scores not being saved after flaw creation
* The session is now shared across tabs
* CVSS scores on affects can be added (`OSIDB-2573`)
* Disable form on references and acknowledgments save actions (`OSIDB-2645`)
* References and acknowledgments disappear after save actions (`OSIDB-2645`)
* References and acknowledgments are not refreshed after save actions (`OSIDB-2645`)
* Fixed FlawForm Remove Summary, Statement, Mitigation Button (`OSIDB-2703`)
* Restored required field validations to Flaw fields (`OSIDB-2725`)
* De/Select all button in Trackers Manager (`OSIDB-2908`)
* Save affects all at once (`OSIDB-2206`)
* Show only allowed sources for Flaw Create/Edit (`OSIDB-2395`)
* Fixed deleted affects message after flaw save (`OSIDB-2693`)
* Recover from save errors during flaw creation, show saving animation (`OSIDB-2765`)
* Prevent saving of unmodified affects (`OSIDB-2754`)
* Unable to save first cvss score on flaws (`OSIDB-2769`)
* Unable to save new references and ackowledgments on flaws (`OSIDB-2206`)
* Reset affects when flaw is reset (`OSIDB-2793`)
* New public comments are not displayed (`OSIDB-2700`)
* Fix outdated model (409) errors on saving affects (`OSIDB-2933`)
* Fix Flaw Owner self assign button to assign correct Jira username (`OSIDB-2715`)
* Fix My Issues filter on index page to filter by correct Jira usernamne (`OSIDB-2716`)

### Changed
* Flaw URLs consists preferably of CVE ID if possible (`OSIDB-2018`)
* Changed layout for Descriptions, References and Acknowledgements
* Renamed `Description` (to Comment#0) and `Summary` (to Description)
* Made text area fields visible with empty content
* Minor style adjustments on `Flaw` views
* Validates Flaw form fields with visual fieldback 
* Provided save operation indications
* Implemented read-only mode (network requests involving write operations are disabled)
* Disables form on save
* Links on references are now displayed as urls
* Implemented Advanced Search Query to URL
* Unembargo confirmation now happens on saving flaw
* `Source` column hidden on flaw lists
* `Source` field renamed to `CVE Source` on flaw form and advanced search
* Added Total count for IndexView and AdvancedSearch Page
* Add Default Filter on IndexView Page
* Cvss vector and score fields converted to static (only editable through calculator)
* Changed affect form
  * Removed modified/unsaved affects section
  * Added UI indications for unsaved affects
  * Improved recovery/deletion UI
  * Show affectedness, resolution text
  * Update affectedness, resolution selection options
  * Add validation for duplicated component name
* Add OSV Source for Flaw
* Show Default Filter on IndexView Page
* Remove Team ID from Flaw detail page and advanced search page
* Add Errata Link for Tracker
* Switch Flaw.component to Flaw.components (`OSIDB-2777`)
* Use comment_zero instead of description from OSIDB (`OSIDB-2784`)
* Support internal flaw comments using Jira (`OSIDB-828`)
* Redesign flaw comments section (`OSIDB-2536`)
* Rename assignee to owner in flaw filter and detail pages (`OSIDB-2898`)
* Dramatically enhanced Manage Trackers UI (`OSIDB-2915`)
  * Organize by selected, unselected, and already filed
  * Limit UI space of element
  * Filter trackers by stream or component name
  * Shows recommended tracker icon
* Make `Impact`, `Public Date` and `Component` optional for a `Rejected` flaw (`OSIDB-2849`)
* Renamed Flaw Status to Flaw State (`OSIDB-2899`)
* Improve reporting on tracker filing errors (`OSIDB-2909`)
* Added timezone to Public Date field (UTC) (`OSIDB-2790`)
* Don't collapse affected modules automatically after deleting a component (only occurred when no other components were expanded) (`OSIDB-2757`)
* Add emptiness for CVSSv3, CWE ID, Owner, Description, Statement, Mitigation on Advanced Search (`OSIDB-2816`)

### Removed
* Removed is_major_incident usage (`OSIDB-2778`)
* Removed comment.type usage (`OSIDB-2781`)
* Removed Flaw.meta usage (`OSIDB-2801`)
* Removed cvss2 and cvss3 fields from Flaw and Affects (`OSIDB-2779`)
* Removed validation on empty references description (`OSIDB-2846`)

## [2024.1.0]
### Added
* Support `Flaw` workflow status display
* Support `Flaw` assignment
* Support JIRA API Key configuration
* Expand unit test coverage
  * Boilerplate for network-based unit tests
  * Settings
  * Initial support for `Flaw` editing

### Fixed
* Clear All button for toasts is now clickable

## [2023.11.0]
The first release for user testing, briefly reaching feature parity with OSIDB

### Added
* Various standard widgets
* Flaw commenting
* Error notifications
* `Affects` editing
* Form validation
* Early unit test coverage
* Acceptance test framework
* Runtime type checking

## [2023.7.0]
### Added
* Settings
* `Flaw` creation
* `Flaw` editing
* Quick search
* Configurable backend

## Initial release - [2023.4.0]
### Added
* Early repo layout & Flaw template

[Unreleased]: https://github.com/RedHatProductSecurity/osim/compare/v2026.12.1...HEAD
[2026.12.1]: https://github.com/RedHatProductSecurity/osim/compare/v2026.12.0...v2026.12.1
[2026.12.0]: https://github.com/RedHatProductSecurity/osim/compare/v2026.11.2...v2026.12.0
[2026.11.2]: https://github.com/RedHatProductSecurity/osim/compare/v2026.11.1...v2026.11.2
[2026.11.1]: https://github.com/RedHatProductSecurity/osim/compare/v2026.11.0...v2026.11.1
[2026.11.0]: https://github.com/RedHatProductSecurity/osim/compare/v2026.10.1...v2026.11.0
[2026.10.1]: https://github.com/RedHatProductSecurity/osim/compare/v2026.10.0...v2026.10.1
[2026.10.0]: https://github.com/RedHatProductSecurity/osim/compare/v2026.9.0...v2026.10.0
[2026.9.0]: https://github.com/RedHatProductSecurity/osim/compare/v2026.8.2...v2026.9.0
[2026.8.2]: https://github.com/RedHatProductSecurity/osim/compare/v2026.8.1...v2026.8.2
[2026.8.1]: https://github.com/RedHatProductSecurity/osim/compare/v2026.8.0-patch-missing-labels...v2026.8.1
[2026.8.0-patch-missing-labels]: https://github.com/RedHatProductSecurity/osim/compare/v2026.8.0-patch-workflow-labels...v2026.8.0-patch-missing-labels
[2026.8.0-patch-workflow-labels]: https://github.com/RedHatProductSecurity/osim/compare/v2026.8.0-hotfix...v2026.8.0-patch-workflow-labels
[2026.8.0-hotfix]: https://github.com/RedHatProductSecurity/osim/compare/v2026.8.0...v2026.8.0-hotfix
[2026.8.0]: https://github.com/RedHatProductSecurity/osim/compare/v2026.5.1...v2026.8.0
[2026.5.1]: https://github.com/RedHatProductSecurity/osim/compare/v2026.5.0...v2026.5.1
[2026.5.0]: https://github.com/RedHatProductSecurity/osim/compare/v2026.4.1...v2026.5.0
[2026.4.1]: https://github.com/RedHatProductSecurity/osim/compare/v2026.4.0...v2026.4.1
[2026.4.0]: https://github.com/RedHatProductSecurity/osim/compare/v2026.3.2...v2026.4.0
[2026.3.2]: https://github.com/RedHatProductSecurity/osim/compare/v2026.3.1...v2026.3.2
[2026.3.1]: https://github.com/RedHatProductSecurity/osim/compare/v2026.3.0...v2026.3.1
[2026.3.0]: https://github.com/RedHatProductSecurity/osim/compare/v2026.1.2...v2026.3.0
[2026.1.2]: https://github.com/RedHatProductSecurity/osim/compare/v2026.1.1...v2026.1.2
[2026.1.1]: https://github.com/RedHatProductSecurity/osim/compare/v2026.1.0...v2026.1.1
[2026.1.0]: https://github.com/RedHatProductSecurity/osim/compare/v2025.12.0...v2026.1.0
[2025.12.0]: https://github.com/RedHatProductSecurity/osim/compare/v2025.11.4-hotfix...v2025.12.0
[2025.11.4-hotfix]: https://github.com/RedHatProductSecurity/osim/compare/v2025.11.4...v2025.11.4-hotfix
[2025.11.4]: https://github.com/RedHatProductSecurity/osim/compare/v2025.11.3...v2025.11.4
[2025.11.3]: https://github.com/RedHatProductSecurity/osim/compare/v2025.11.2...v2025.11.3
[2025.11.2]: https://github.com/RedHatProductSecurity/osim/compare/v2025.11.1-hotfix...v2025.11.2
[2025.11.1-hotfix]: https://github.com/RedHatProductSecurity/osim/compare/v2025.11.1...v2025.11.1-hotfix
[2025.11.1]: https://github.com/RedHatProductSecurity/osim/compare/v2025.11.0...v2025.11.1
[2025.11.0]: https://github.com/RedHatProductSecurity/osim/compare/v2025.10.0...v2025.11.0
[2025.10.0]: https://github.com/RedHatProductSecurity/osim/compare/v2025.9.0...v2025.10.0
[2025.9.0]: https://github.com/RedHatProductSecurity/osim/compare/v2025.8.0...v2025.9.0
[2025.8.0]: https://github.com/RedHatProductSecurity/osim/compare/v2025.7.0...v2025.8.0
[2025.7.0]: https://github.com/RedHatProductSecurity/osim/compare/v2025.6.0...v2025.7.0
[2025.6.0]: https://github.com/RedHatProductSecurity/osim/compare/v2025.4.0...v2025.6.0
[2025.4.0]: https://github.com/RedHatProductSecurity/osim/compare/v2025.3.2...v2025.4.0
[2025.3.2]: https://github.com/RedHatProductSecurity/osim/compare/v2025.3.1...v2025.3.2
[2025.3.1]: https://github.com/RedHatProductSecurity/osim/compare/v2025.3.0...v2025.3.1
[2025.3.0]: https://github.com/RedHatProductSecurity/osim/compare/v2025.2.0...v2025.3.0
[2025.2.0]: https://github.com/RedHatProductSecurity/osim/compare/v2024.12.1...v2025.2.0
[2024.12.1]: https://github.com/RedHatProductSecurity/osim/compare/v2024.12.0...v2024.12.1
[2024.12.0]: https://github.com/RedHatProductSecurity/osim/compare/v2024.11.1...v2024.12.0
[2024.11.1]: https://github.com/RedHatProductSecurity/osim/compare/v2024.11.0...v2024.11.1
[2024.11.0]: https://github.com/RedHatProductSecurity/osim/compare/v2024.10.0...v2024.11.0
[2024.10.0]: https://github.com/RedHatProductSecurity/osim/compare/v2024.9.2...v2024.10.0
[2024.9.2]: https://github.com/RedHatProductSecurity/osim/compare/v2024.9.1...v2024.9.2
[2024.9.1]: https://github.com/RedHatProductSecurity/osim/compare/v2024.9.0...v2024.9.1
[2024.9.0]: https://github.com/RedHatProductSecurity/osim/compare/v2024.8.0...v2024.9.0
[2024.8.0]: https://github.com/RedHatProductSecurity/osim/compare/v2024.7.2...v2024.8.0
[2024.7.2]: https://github.com/RedHatProductSecurity/osim/compare/v2024.7.1...v2024.7.2
[2024.7.1]: https://github.com/RedHatProductSecurity/osim/compare/v2024.7.0...v2024.7.1
[2024.7.0]: https://github.com/RedHatProductSecurity/osim/compare/v2024.6.2...v2024.7.0
[2024.6.2]: https://github.com/RedHatProductSecurity/osim/compare/v2024.6.1...v2024.6.2
[2024.6.1]: https://github.com/RedHatProductSecurity/osim/compare/v2024.6.0...v2024.6.1
[2024.6.0]: https://github.com/RedHatProductSecurity/osim/compare/v2024.1.0...v2024.6.0
[2024.1.0]: https://github.com/RedHatProductSecurity/osim/compare/v2023.11.0...v2024.1.0
[2023.11.0]: https://github.com/RedHatProductSecurity/osim/compare/v2023.7.0...v2023.11.0
[2023.7.0]: https://github.com/RedHatProductSecurity/osim/compare/v2023.7.0...v2023.11.0
[2023.4.0]: https://github.com/RedHatProductSecurity/osim/compare/7b2b6a061cd6e30f5f53543f29271c80b08b16ff...v2023.4.0
