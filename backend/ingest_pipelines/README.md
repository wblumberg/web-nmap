# Weather ingest pipelines

Acquire, decode, derive and publish weather data here. Feed implementations and
guides live together under `observations/`, `imagery/`, `forecasts/`,
`analyses/` and `gridded_guidance/`; reusable decoders and calculations live in
`common/`.

Start with [the operational guide](../../docs/pipelines.md) and run
`./webnmap ingest list` from the repository root. Job configuration stays under
`settings/ingest_jobs/` and `settings/field_recipes/`, dependencies under `environments/python/`, and maintenance
tools under `tools/`. The API discovers and serves the published data.
