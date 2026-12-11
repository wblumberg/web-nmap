# Forecast packages

**PKGS → Forecast Package Submission** is the workflow for completing a suite
of requested forecasts and collecting the submitted package. The map drawing
editor remains Product Generation; Free Draw and browser procedures are separate.

## Manage packages on the server

Package publishing and editing are server commands, rather than controls in the
web panel. Run these commands in the checkout on the WebNMAP server. They read
the repository `.env` and connect directly to its database; no PIN, browser token,
or HTTP API token is needed. Use the same backend environment/database as the API.

The publisher must sign in once so the verified account exists in `app_users`.
`--owner EMAIL` selects an active account in `WEBNMAP_FORECAST_PUBLISHERS` for the
configured Cloudflare issuer. When the allowlist has one email, it is the default.
The current publisher is `greg.blumberg@millersville.edu`. The validate command
needs neither an account nor a database connection.

```sh
# Validate an SPC-style suite without publishing it.
./webnmap packages validate docs/examples/forecast-spc-day1.json

# Publish its three tasks for the selected 24-hour forecast period.
./webnmap packages add docs/examples/forecast-spc-day1.json \
  --reference-time 2026-12-02T12:00:00Z \
  --title "SPC Day 1 — December 2" \
  --deadline 2026-12-02T12:00:00Z --late-policy reject

./webnmap packages list
./webnmap packages show PACKAGE_UUID

# Export an editable definition, change it in your editor, and validate it.
./webnmap packages show PACKAGE_UUID --definition-only > my-suite.json
./webnmap packages validate my-suite.json

# Publish a replacement package and retire the original atomically.
./webnmap packages edit PACKAGE_UUID --definition my-suite.json \
  --title "Revised SPC suite" --reference-time 2026-12-03T12:00:00Z \
  --deadline 2026-12-03T12:00:00Z

# Retire a package from the active list; preserve its collected forecasts.
./webnmap packages remove PACKAGE_UUID
./webnmap packages list --include-removed
```

Commands print JSON, including the package UUID. `add` requires a reference time;
`--deadline` is optional, and `--late-policy` defaults to `record` (accept and flag
late submissions). Use `reject` to close submissions at the deadline. All times
must be ISO 8601 values with UTC offsets. `edit --deadline none` removes a deadline
on the replacement. `edit` can also change only a title, time, or late policy.

Increment `definitionVersion` when changing a definition's contents. Identical
versions can be reused for new forecast dates; reusing a version number with
different content is rejected. An edit always creates a **new package UUID** and
retires the original, protecting the meaning of already saved/submitted forecasts.
Users start fresh drafts on the replacement package. Removing or replacing a
package hides it from the active list and stops new submissions to its old ID.
Its drafts remain recoverable for up to seven days, and its submitted forecasts
remain downloadable by their authors and the package publisher. The HTTP API
no longer accepts definition uploads or package publishing (`POST` returns 405).

## CONUS domain

The SPC, joint/conditional, and exclusive/exhaustive examples now use NOAA
NCEI's CONUS boundary instead of a rectangular working envelope. Their definition
versions have been incremented. In a custom definition, use:

```json
"regions": [{
  "id": "conus",
  "label": "CONUS",
  "boundary": "noaa-ncei-conus"
}]
```

Requirements should reference `"regionIds": ["conus"]`. Use either `boundary`
or an explicit GeoJSON `geometry`, not both. The server CLI expands this bundled
TopoJSON to GeoJSON before validating, hashing, and storing the definition. The
frozen geometry is used for the dashed map outline, **Focus forecast region**,
and spatial event-space validation. No browser conversion or live NOAA request
is needed. Published definitions record the source URL and checksum.

This is a CONUS land boundary with coastal islands, not the former offshore
rectangle. Contours can extend over water or into adjacent countries; event-space
checks assess the part within the domain. `validation.requireWithinRegion: true`
additionally requires entire area contours to stay inside it; leave that option
off for ordinary cross-border outlook contours.

Existing packages retain their frozen domains and forecasts. To replace an
older SPC package with the updated domain, use:

```sh
./webnmap packages edit PACKAGE_UUID --definition docs/examples/forecast-spc-day1.json
```

This preserves its title/times/deadline, publishes a replacement ID, and starts
fresh drafts. Use the usual `add` command for the next forecast period. See the
[boundary source notes](../reference_data/forecast_regions/README.md) for NOAA
links, file formats, and precision.

## Complete and submit a package

1. Open **PKGS** and choose a card in the package browser. Selecting one hides
   the browser completely. The header's back arrow saves your draft and returns
   to the browser; Free Draw remains available through Product Generation.
   Neutral cards are not started, amber cards have drafts, and green cards have
   submissions. A draft edited after submission is amber and labeled
   **Draft · previously submitted**. These statuses describe your own work,
   including when the publisher views the package list.
2. Select a forecast task in its scrollable **Forecast tasks** section.
   Every card has a validity bar on the same time scale, spanning the earliest
   start through the latest end of all package tasks. The axis and compact
   labels use UTC (`Z`); each bar shows its task's actual interval, including
   overlapping periods and gaps. Instant forecasts use a marker. The selected
   task's bar is turquoise. Hover for the named period and full dates including
   the year in the styled task tooltip. It also opens on keyboard focus; Escape
   dismisses it. These bars show
   forecast validity, while the clock above continues to show the submission
   deadline.
3. Hover or focus a task card for its product, valid period in **UTC**, region,
   vertical layer, and probability spatial meaning. The tooltip follows the
   hovered task, even when another task is selected. Expand **Forecast tools**
   for icon buttons to **Focus region** (the selected task), **Check validity**,
   **Back up draft**, and **Delete draft**. Its default region outline is bright turquoise
   with a dark backing to distinguish it from white map borders. **Outline color**
   changes the color immediately; **Reset** restores turquoise. This preference
   is retained in this browser and applies across packages; it does not change
   forecast geometry or submitted products.
4. Draw using the left map editor. Discussion/notes authoring is deferred;
   existing notes remain in saved drafts and submitted records. Each task retains its own palette, drawings,
   unfinished vertices, styles, and notes when switching between tasks.
5. Each task card has **Done** and **None** checkboxes at the top right.
   Done marks that task complete; None explicitly records no forecast area/event.
   Unchecking completion returns it to a draft. These controls can update another
   task without switching the selected drawing or losing unfinished vertices.
6. Save the draft or **Submit package**. Submission creates an immutable
   receipt with server identity, timestamps, and the frozen package definition.
   Submit stays greyed out until all required tasks are complete and the current
   saved draft passes server validity checks. Editing clears the prior pass;
   saving or **Check validity** refreshes it. A short message above the button
   explains what remains. Closed packages, save conflicts, and checks in progress
   also disable submission. Draft saving remains available for unfinished work.

Status colors show completion and server-detected validity errors. **Forecast
tools → Check validity** checks nesting, overlap, front conflicts, and declared
event-space relationships. Invalid drafts can be saved, but cannot be submitted.
A missing response is not zero risk. See the [forecast validation guide](forecast-validation.md)
for probability bounds, exclusive/exhaustive events, and joint/conditional rules.
These checks do not verify forecasts against observations.

The list defaults to **Open**, ordered by earliest deadline, with no-deadline
packages last. **Closed** includes past closing deadlines and retired/replaced
packages; **All** includes both. Overdue packages that explicitly accept late
submissions remain Open. Search matches titles, suite IDs, and region names.
The API filters before pagination, returns 25 packages per page by default, and
the list provides **Load more** rather than silently hiding older open packages.
Each card shows its due time, forecast valid range, regions, and task count. Dates are in UTC and include the year. It currently has no participant subgroups. All signed-in users can complete active packages. Participants see
only their own drafts and submissions; the publisher can download all collected
submissions for their own packages using **Download collected forecasts** in Forecast tools.

A compact receipt below the tools shows your latest submitted revision and UTC
timestamp with a download icon. **History** appears only when you have older
revisions and reveals individual download rows. Other participants' receipts
do not populate your personal history; publishers use the collection download.
Packages with a closing deadline show a lock when it passes (also updated while
the browser is open). They remain available for review and download, but the
editor, task checkboxes, draft saving/deletion, and submission are locked.
The API also rejects draft changes with 423, and rechecks the deadline after
validation before accepting a new submission. Retired packages are read-only.
Packages explicitly configured with `lateSubmissionPolicy: record` remain
editable and marked overdue after their deadline.

## SPC example

[forecast-spc-day1.json](examples/forecast-spc-day1.json) defines three Day 1
probability tasks: tornado, severe hail, and severe thunderstorm wind. It uses
probabilities of occurrence within **25 miles of a point**. Tornado levels are
2, 5, 10, 15, 30, 45, 60%; hail/wind levels are 5, 15, 30, 45, 60%.
The hail event is at least one inch; the wind event is at least 50 kt or
thunderstorm wind damage. These follow the [NWS probability reference](https://www.weather.gov/media/ctp/BasicSpotterTraining.pdf).
The rectangular CONUS working envelope includes adjacent waters and is not an
exact US boundary. The full-day example spans reference time through +24 hours;
set the reference to the desired valid-period start, normally 12 UTC for this
exercise. It is an editable SPC-style collection template, not an official SPC
issuance or a full implementation of [SPC conditional intensity products](https://mapservices.weather.noaa.gov/vector/rest/services/outlooks/SPC_wx_outlks/MapServer).

Other runnable examples are the [winter exceedance suite](examples/forecast-assignment-proposal.json)
and [mixed product suite](examples/forecast-mixed-products.json).

## Definition contract

Upload files have `formatVersion: 1` and a `definition` object:

| Field | Meaning |
| --- | --- |
| `id`, `definitionVersion`, `title` | Stable suite key, positive integer version, and title |
| `regions` | Entries with `id`, optional `label` and `description`, GeoJSON Polygon/MultiPolygon geometry in longitude/latitude |
| `timeWindows` | Entries with `id`, optional `label`, `startOffsetHours`, `endOffsetHours`; equal offsets mean an instant |
| `products` | Product `id`, `label`, `kind`, event/forecast metadata, optional presentation and vertical layers |
| `requirements` | `productId`, `regionIds`, `timeWindowIds`, optional `eventThresholdValues`, and `required` (default true) |

Requirements expand product × region × time × physical event threshold × vertical
layer into stable task UUIDs within the package. There can be at most 100 entries
per dimension and 1,000 tasks. A definition is limited to 1 MiB. Duplicate task
combinations are rejected. Probability levels are distinct fractions from 0 to 1
in `forecast.probabilityLevels`, displayed and exported as percentages in contour
features. Physical thresholds and their units are separate from contour probability.
`event.thresholds.values` is descriptive; `requirements.eventThresholdValues`
actually expands tasks. Product metadata remains in the collected package.

Kinds are `probability_area`, `category_area` (`forecast.categories` entries with
`id`, `label`, `value`, `color`), `timed_line`, `line_analysis`, and `discussion`.
Discussion-only authoring is currently deferred in the web panel.
Use `presentation.colors` for probability colors and `presentation.frontType`
for line defaults. `verticalLayers` entries have IDs and layer metadata. The
editor allows supplementary fronts/annotations for later external analysis.
The supported `validation` declaration is enforced as documented in the
[validation guide](forecast-validation.md). Unknown validation rules are rejected.
Descriptive `verification`, `geometryTypes`, and `allowedResponses` metadata
does not itself enable observation verification or additional enforcement.

## Draft retention and downloads

One current server draft is retained per user/package. Saves overwrite it; its
revision is an opaque conflict token. It expires after 30 days without an edit,
or seven days after removal/replacement or a closing deadline, whichever is
sooner. Late-accepting deadlines alone do not close a package. A 5 MiB limit
applies to incoming draft JSON and normalized content; failed saves preserve the
previous draft. The editor displays expiration in the browser's local timezone.
Before a package locks, **Delete draft** clears the user's server draft and local
recovery copy after confirmation; submissions remain. The seven-day period is
for download recovery, not further editing. Autosave runs about two seconds after changes.
Browser recovery copies are scoped to the user/package and can be downloaded.
Conflicting writes or deletes return 409 instead of overwriting another tab.

The API cleans expired drafts at startup and hourly in batches of 1,000. Expired
drafts cannot be submitted between cleanup sweeps. The normal PostgreSQL vacuum
process makes deleted space reusable; files need not shrink immediately. Submitted
revisions have no automatic retention limit in this implementation.

All private routes retain `/api/v1/forecasts/assignments` and the JSON key
`assignment` for compatibility. `GET /assignments` defaults to open packages and accepts `status=open|closed|all`,
`q`, `limit` (1–100), and `offset`; it returns `hasMore` with schedule/region
summaries and the authenticated user's `has_draft`, `draft_updated_at`,
`submission_count`, and `last_submitted_at`. These fields never summarize another
participant's work, even for publishers. Closed and All include retired packages for recovery/download access;
`GET /assignments/{id}` also allows reading retired packages. Per-package `/draft`
supports GET, PUT (`{expectedRevision,responses}`), DELETE (`{expectedRevision}`).
`POST /assignments/{id}/submissions` accepts `{expectedRevision,submissionKey}`
with a UUID idempotency key. `/submissions/{id}` downloads a receipt;
`/assignments/{id}/collection` downloads collected submissions for the publisher.
All require verified Access identity and have private/no-store cache headers.

Analyze `submissions[].payload.responses[taskId].collection.features` and `notes`.
Each feature's server-stamped `properties.forecastTask` contains the frozen
region/time/threshold/layer context. `payload.submittedBy` is authoritative;
`workspace` is supplementary editor state. `meteorologicalValidationPerformed`
is true for newly validated submissions; `verificationPerformed` remains false.
SHA-256 hashes identify canonical sorted-key compact JSON payloads.

## Setup and checks

Apply migrations 014–017 in order on a new installation:

```sh
python -m tools.database.setup_accounts
python -m tools.database.setup_forecasts
python -m tools.database.setup_forecast_draft_limits
python -m tools.database.setup_forecast_packages
```

Restart the API after schema updates. Rebuild/reload the frontend and deploy its
emitted `styles/forecastRequests.<content-hash>.css` with the bundle. Package
styles use versioned URLs to avoid stale browser/edge caches. Database backups
must include app users and all forecast tables; weather ingest cleanup is separate.

```sh
python -m unittest backend.api.tests.test_forecast_collection backend.api.tests.test_access_accounts
WEBNMAP_FORECAST_DB_TEST=1 python -m unittest backend.api.tests.test_forecast_collection
```

## Compact panel and deadline clock

The panel uses Product Gen styling with icon controls and native collapsible
sections: Forecast tasks and Forecast tools, with a compact latest-submission
receipt and optional History list. The package browser is a separate view.
Only the task list stays open when choosing a package; the
other working sections start folded. The header fold control collapses all
sections or expands them all. Draft backup/deletion and retention information
are under Forecast tools, alongside map focus, outline color, and the validity
report. Time, region, layer, and spatial meaning appear in the styled task
tooltip on hover or keyboard focus. Validity messages appear beneath the time
and region details in each affected task's tooltip, including shared errors on
all related tasks and package-wide errors on every task. Tools keeps only the
overall validity summary. The latest receipt updates after a successful submission.
Save, Submit, progress, and save status stay in the fixed footer while the
section content scrolls.

A fixed deadline clock updates every second. It displays days plus HH:MM:SS
when needed, with an amber warning in the last hour and a red warning in the
last five minutes. At the deadline, closing packages disable Submit; late-accepting
packages show elapsed overdue time and remain available for submission. Removed
or replaced packages show Closed. Packages without a deadline show Open. The
absolute due time is labeled in UTC. The clock uses the API Date header and
monotonic elapsed time when available, falling back to the browser clock before
a server sample is available. The clock re-synchronizes when the visible panel
returns from a hidden tab or restored page. The API always enforces the actual deadline.
Countdown ticks are not announced every second by screen readers; changes to
the deadline status are announced.

## Running a class or competition

Reuse a versioned suite definition for the same set of products. Publish one
package for each forecast round/date, choosing its reference time and deadline:

```sh
./webnmap packages add docs/examples/forecast-spc-day1.json \
  --title "Class round — December 3" \
  --reference-time 2026-12-03T12:00:00Z \
  --deadline 2026-12-03T12:00:00Z --late-policy reject
```

The reference time resolves the suite's relative forecast windows. The deadline
is when submissions must be issued; it is separate from the forecast valid
period. Use `reject` for a hard competition cutoff, or `record` to accept and flag
late work. Different regions within one package become different tasks. If
regions/time periods need **different due times**, publish separate packages,
since deadlines currently apply to a whole package rather than individual tasks.
For example, give regional morning and afternoon rounds separate titles and
deadlines; the cards show both due and valid dates to distinguish them.

Closed work moves out of the default Open view automatically when the list is
refreshed. You can still find prior rounds through Closed or All, search them,
and download authorized submissions. Class/competition membership restrictions,
grading, leaderboards, and observation-based verification remain future work; all
Access-authenticated users can currently see and complete open packages.
