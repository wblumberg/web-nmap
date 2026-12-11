# Forecast validity checks

Forecast packages now run **server-side validity checks** when a draft is saved
or loaded, when **Forecast tools → Check validity** is selected, and again at
submission. Invalid and unfinished drafts still save. Submission requires a
valid report and completed required tasks. Client-supplied pass flags cannot
bypass the server check.

This assesses internal consistency, not whether a forecast was correct. There
are no observations, scores, calibration tests, or verification jobs. Existing
immutable submissions retain their original metadata; new submissions include
the server report, engine version, and `verificationPerformed: false`.

## Default checks

These apply to existing packages as well as new definitions:

- GeoJSON geometries must be valid and nonempty, with finite longitude/latitude
  coordinates. Polygon rings must close explicitly. Self-intersections, zero-area
  polygons, and antimeridian-crossing edges are rejected. Holes and MultiPolygons
  are supported. Boundaries may touch without sharing area.
- For `probability_area`, contour values must match the product's configured
  levels. Exported contour units can be `%` or `fraction`. The standard map editor
  exports percent values, while definition levels are fractions.
- Standard cumulative isopleths at a higher probability must be inside the
  **union of all polygons at every configured lower probability**. For a
  10/15/30% suite, drawing 30% requires both 10% and 15% enclosing coverage.
  Isolated higher contours, partially protruding contours, and overlapping
  same-probability polygons fail. Nesting across a shared lower-polygon boundary
  is allowed; the validator uses their union rather than requiring a single
  enclosing polygon.
- Cold/warm front centerlines cannot share a segment, cross in their interiors,
  or make an endpoint-to-interior junction during overlapping valid times at the
  same declared vertical layer. Shared endpoints are allowed for frontal
  junctions. Comparisons also span different tasks/regions when the lines occupy
  the same place and time. Decorative front symbols, proximity, and meteorological
  plausibility are not assessed. Package exports use the rendered smoothed front
  centerline; original control vertices stay in the editor workspace and export
  `controlCoordinates` so reimporting does not smooth the line twice.
- For the same product/region/time/layer, physical exceedance probabilities must
  decrease or stay equal as a numeric threshold increases. The reverse applies
  to declared less-than events. This requires a declared `event.comparison`
  (`greater_than`, `greater_than_or_equal`, `less_than`, `less_than_or_equal`).
- `category_area` products represent disjoint `category_zones`: categories and
  duplicate same-category areas cannot overlap. Set `forecast.exhaustive: true`
  to require complete coverage of the task region. An optional `outsideCategory`
  names the category assigned to uncovered locations. Without it, an exhaustive
  partition must have explicit polygon coverage everywhere in the region.
- Completed area products need configured area contours; notes or annotations
  alone are insufficient. Completed line products need line/front features.
  Explicit empty responses cannot contain features. Unfinished drawing vertices
  cannot form part of a completed submission.

The legacy Free Draw suite checker stays available. The authoritative package
checker runs independently on saved package GeoJSON, including cross-task rules.

## Probability representation

A contour is usually a **bound**, not an exact probability field. With levels
10%, 30%, 60%, and 90%, a point inside 30% but outside 60% has a probability in
`[0.30, 0.60)`. Outside every contour it is in `[0, 0.10)`. Above the top level,
the upper bound is 1, inclusive, unless an explicit 100% contour excludes it.
A **None** response means no drawn area at the configured levels, rather than
an assertion that the physical event is impossible.

The default `forecast.representation` is `cumulative_probability_isopleths`.
Levels must be positive; a zero contour would cover the entire sample domain.
Optional `outsideContours` metadata must describe `[0, lowest configured level)`.
Other outside meanings are rejected rather than silently interpreted.

For exact probability exercises use:

```json
"forecast": {
  "representation": "probability_zones",
  "probabilityLevels": [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1],
  "outsideProbability": 0
}
```

Each polygon then denotes a constant probability, and zones cannot overlap.
Uncovered points use the explicitly required `outsideProbability`. None means
there are no polygons and that baseline applies throughout the region. The
context panel shows this baseline. Exact zones are appropriate for testing
probability arithmetic; cumulative contours should not be summed as if they
were exact point values.

## Declare an event space

Events such as hail, tornado, and wind can occur together. They are **not**
automatically treated as mutually exclusive or forced to sum to one. To assess
relationships, add a `validation` object to the suite definition. All linked
products should be described in the same event space.

The atomic `outcomes` are declared to be mutually exclusive and collectively
exhaustive. For hail and wind, use **hail only**, **wind only**, **both**, and
**neither**, rather than pretending hail and wind are exclusive outcomes:

```json
"validation": {
  "version": 1,
  "eventSpaces": [{
    "id": "hail-wind",
    "outcomes": ["hail_only", "wind_only", "both", "neither"],
    "events": [
      {"id": "hail", "outcomes": ["hail_only", "both"]},
      {"id": "wind", "outcomes": ["wind_only", "both"]},
      {"id": "joint", "allOf": ["hail", "wind"]},
      {"id": "either", "anyOf": ["hail", "wind"]},
      {"id": "no_hail", "not": "hail"}
    ],
    "forecasts": [
      {"productId": "hail", "eventId": "hail"},
      {"productId": "wind", "eventId": "wind"},
      {"productId": "hail-and-wind", "eventId": "joint"},
      {"productId": "hail-given-wind", "eventId": "hail", "givenEventId": "wind"}
    ]
  }]
}
```

Each event uses exactly one expression: `outcomes`, `anyOf` (union), `allOf`
(intersection/joint), or `not` (complement). Event references can be forward
references but cannot form cycles. Unknown products, references, expressions,
and validation options are rejected by `webnmap packages validate`/publishing.
Each forecast mapping needs a distinct product/threshold and a matching task
in each region/time/layer context. When a product expands multiple physical
thresholds, select a particular one with the mapping's `eventThreshold` field.
Products compared in one context must use matching vertical-layer definitions.

For every spatial cell formed by the forecast boundaries and task region, the
validator asks whether **there exists a single distribution** of nonnegative
atomic outcome probabilities that sums to 1 and satisfies all supplied fields.
This enforces exclusivity/exhaustiveness, complement and union relationships,
intersection bounds, and conditional probability arithmetic without assuming
independence. For example, `P(H)=0.6`, `P(W)=0.5`, `P(H and W)=0.4`, and
`P(H given W)=0.8` are coherent: the atomic masses can be 0.2, 0.1, 0.4, 0.3.
Changing the conditional field to 0.6 while keeping the other exact fields fails.

Conditional probability requires a nonzero conditioning probability. Exact
`P(W)=0` with a forecast of `P(H|W)` is rejected; it is not silently treated as
zero or as a valid 0/0 ratio. Choose an appropriate conditional forecast domain
and define its event space. A joint event is an intersection, not a product of
marginals unless independence is explicitly known; independence is not inferred
or automatically enforced by this version.

With cumulative contours, the solver tests feasibility of the **bounds**. Two
exclusive events each in `[0.3,0.6)` can be exhaustive because 0.5/0.5 is possible;
two events each below 0.3 cannot exhaust the space. A pass does not identify a
unique probability distribution or prove the actual physical outcomes were
correctly chosen by the schema author. Atomic outcomes must describe a real
partition, including mixed/other/no-event states where applicable. Relationships
not declared in the schema are reported as not assessed. Separate event spaces
are evaluated independently; combine interdependent events into one space.

Runnable definitions:

- [Joint and conditional hail/wind](examples/forecast-joint-conditional.json).
- [Exclusive and exhaustive precipitation states](examples/forecast-exclusive-exhaustive.json).

Validate and publish them with the existing `webnmap packages` commands. Increment
`definitionVersion` when changing an existing definition's meaning, then use
`packages edit` to issue a replacement package rather than rewriting old forecasts.

## UI, API, and report

Task cards become red when the server finds errors. Marking Done records user
completion; it does not override invalidity. The collapsible **Forecast tools**
section shows the overall status; errors and pending checks appear in each
affected task's styled tooltip. Hover or focus a red task to read its messages.
Shared checks appear on all related tasks; package-wide failures appear on every
task. Changes clear the prior pass until the new draft is validated. Submission
revalidates the saved revision server-side and rejects invalid/incomplete packages
with 422 while preserving the draft. An expired/stale draft still follows the
existing retention and 409 conflict rules.

GET/PUT `/api/v1/forecasts/assignments/{id}/draft` include `validation`.
POST `/api/v1/forecasts/assignments/{id}/validate` with `{expectedRevision}`
returns a report for the authenticated user's saved draft; stale revisions
return 409. Reports contain `version`, `valid`, `complete`, `checkedAt`, `issues`
(with task and feature references), and per-task statuses. `valid` means no detected
errors; `complete` also requires completed required tasks and complete declared
relationships. Incomplete optional tasks remain identified as pending in the
report. `undeclaredEventRelationships` explicitly says they are not assessed.

New immutable submission payloads store the report and
`meteorologicalValidationPerformed: true`, `verificationPerformed: false`.
Each collected task's `collection.forecastValidation` is overwritten with the
server result, so a client cannot forge a GeoJSON pass marker. Old submissions
are not modified or retroactively validated.

## Implementation limits

Topology uses [Shapely/GEOS](https://shapely.readthedocs.io/en/stable/manual.html),
and event feasibility uses [SciPy linear programming](https://docs.scipy.org/doc/scipy/reference/generated/scipy.optimize.linprog.html).
Conditional interval constraints are linear inequalities on atomic masses.
Strict upper bounds and positive conditioning mass use a common positive slack;
the numerical probability margin is `1e-8`. Values at finer precision or nearly
impossible conditioning events may fail these conservative numerical checks.
Geometric area/length checks use `1e-10` in longitude/latitude coordinates; this
is a topology tolerance, not a physical proximity threshold. This is regional,
planar validation; split geometry at the antimeridian before use. Spatial event
relationships are assessed inside the declared task region. Product/region/time/
layer contexts are otherwise separate. Optional `validation.requireWithinRegion:
true` also rejects contour area outside the task region.

Work is bounded to 500 features, 50,000 vertices, 2,048 spatial cells, 512 distinct
probability patterns per context, 32 atomic outcomes, 64 named events, 32 mappings
per space, and 20 spaces. Geometry/solver exhaustion fails closed rather than
returning a pass. Validation runs off the API event loop, with a ten-second
between-operation budget and a one-second solver limit per pattern. Up to 100
issues are displayed per report; fix them and recheck to expose additional errors.
No categorical ordinal nesting or observation verification is inferred. Use
probability isopleths for nested probability forecasts and category zones for
mutually exclusive categorical forecasts.

```sh
python -m unittest backend.api.tests.test_forecast_validity
WEBNMAP_FORECAST_DB_TEST=1 python -m unittest backend.api.tests.test_forecast_collection
```
