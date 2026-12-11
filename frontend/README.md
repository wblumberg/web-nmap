# Web-NMAP Frontend README

This directory holds the code and resources to run the frontend of the web-nmap app.

To run this webapp, use the following command to start the web server:

`npm run dev`

The app will be served over port 5173(4) using Webpack.

Product previews are generated on the first compilation and when the contents of
their actual dependencies change. The generator reports the product, palette,
metadata-helper, and weather-definition files it reads; unrelated edits and
file timestamp changes do not regenerate previews. Generation runs in a child
process so its module conversion and sandbox execution do not block the dev
server's event loop. JavaScript uses Sucrase for module conversion; TypeScript
inputs retain the TypeScript transpiler.

Webpack ignores `public/` and `src/config/productPreviews.generated.json` in
its compiler watcher, and the dev server's separate static-file watcher is
disabled. Public assets are still served, but editing them requires a manual
browser refresh; assets imported into the bundle require a rebuild or dev-server
restart. Edit preview source files rather than the generated JSON. Restart
`npm run dev` after changing Webpack configuration.

The top bar displays the verified account email when Cloudflare Access is enabled.
Product Generation exports are attributed and archived by the API. See
[user accounts](../docs/user-accounts.md) for configuration; saved procedures
continue to use browser storage.

## Editing model runs and spaced loops

The model-cycle lock uses the other configured products from the same model.
Editing a lone GEFS product therefore permits selecting another run, while
adding or editing a product alongside another GEFS product keeps their runs
aligned unless the cycle lock is disabled.

Frame skip means every Nth available scan. A loaded scan anchors the selection,
so new intervening MRMS/GOES scans do not shift the whole loop when the manager
refreshes. Auto-update uses the same anchored selection and minimum-minute
interval as the manager, querying actual available scans to account for gaps
and missed notifications. Reopening uses the live map's loaded times; if they
are newer than the manager inventory, it refreshes that inventory first.

Changing the source/run, skip setting, or range, dragging the window, and
pressing Current Time explicitly choose a new selection anchor. If an anchor
has expired from the archive, another available previously selected scan is
used; if none remain, selection starts from the newest available scan.

`scripts/loop-spacing-smoke.browser.js` exercises the actual dialogs with a
synthetic catalog, including a freshly advanced live loop and single/shared
model-run editing. Build it with the adjacent Webpack configuration; browser
results appear in `window.loopSpacingReport`.

## Editing dynamical.org and SPC SfcOA plots

Each product is a hand-maintained entry in an `export default {}` dictionary.
Search for the product label or ID in `src/domain/dataProducts/`:

| File | Products |
| --- | --- |
| `dynamicalUpperAir.js` | Pressure-level heights, humidity/wind composites and pressure-level barbs |
| `dynamicalSurface.js` | Surface fields, diagnostics, smoke, aerosols and surface winds |
| `dynamicalPrecipitation.js` | Rain, snow, reflectivity, precipitation type and hail |
| `dynamicalEnsemble.js` | Probabilities and remaining mean/spread products |
| `dynamical.js` | Legacy CONUS temperature products |
| `sfcoaHrrr.js` | Native SPC SfcOA-HRRR analysis products |

Each entry lists its `data_keys`, `available_for` sources and `make_layers()`.
Edit conversions, colormap levels, contour intervals, labels, wind barb options,
colorbar and sampler directly inside that entry. Wind conversion uses lazy
`ComputedVectorField` expressions so thinning happens before GPU upload; avoid
`renderCPU()` for wind barbs. Line contours still require CPU fields.

`dynamicalRequested.js` only merges the four dynamical dictionaries. Backend
processing recipes under `settings/field_recipes/` determine which fields are computed;
they do not configure frontend drawing. Backend catalogs under `backend/weather_definitions/`
supply ingestion metadata and the generated validation inventory used by tests.
Regenerating backend catalogs does not overwrite plotting JavaScript. New backend
products need an explicit frontend entry, including their source availability.
`modelSources.generated.json` remains generated source-alias metadata.

## What all is contained in the frontend:

Within the `public/` folder are the static assets for the webapp such as:
- CSS files for the overall app, dataSelector, productGen, and mapBuilder windows.
- style.json file to provide the map style (e.g., background, geographic outlines, highways, city names, etc.)
- tiles.json file to provide the map information about the mapping tiles and vector layers.
- the main index.html page that initiates the webapp.

Recent frontend additions include a forecast-aware ProductGen workflow and a Procedure Manager:

- ProductGen supports forecast suites with predefined products/levels and style defaults.
- ProductGen can validate suite geometry rules before product export.
- Procedure Manager saves and restores complete map/procedure definitions in browser localStorage.
- Procedures can be exported/imported as JSON for sharing between browser sessions.

Below describes the `frontend` directory structure:

```
|-- dist/                                                       <-- Finalized, production ready code generated by build.
|   |-- assets/
|   |   `-- marchingsquares.wasm*
|   |
|   |-- index.html
|   |-- list_data.py
|   |-- marchingsquares.wasm*
|   |-- static/
|   |   `-- font/
|   |       |-- Trebuchet MS/
|   |       |-- Trebuchet MS Bold/
|   |       `-- wx_symbols/
|   |
|   `-- styles/
|       |-- app.css
|       |-- dataSelector.css
|       |-- mapBuilder.css
|       |-- productGen.css
|       |-- style.json
|       `-- tiles.json
|
|-- external/                                                   <-- WebNMAP extensions for upstream autumnplot-gl
|-- public/                                                     <-- Code for the actual web app setup like main()
|   |-- assets/                                                 <-- NOT SURE WHY MARCHING SQUARES IS HERE.
|   |   `-- marchingsquares.wasm*
|   |-- index.html
|   |-- list_data.py
|   |-- marchingsquares.wasm*
|   |-- static/                                                 <-- Static assets for web app
|   |   `-- font/                                               <-- Fonts we use for the map
|   |       |-- Trebuchet MS/
|   |       |-- Trebuchet MS Bold/
|   |       `-- wx_symbols/
|   |
|   `-- styles/                                                 <-- Style sheets for web app
|       |-- app.css                                             <-- Style for general app framework
|       |-- dataSelector.css                                    <-- Styles for the DataSelector window
|       |-- mapBuilder.css                                      <-- Styles for the mapBuilder window (w/ timeline)
|       |-- productGen.css                                      <-- Styles for product generation window
|       |-- style.json                                          <-- AutumnPlot-GL basemap style (borders, cities)
|       `-- tiles.json                                          <-- AutumnPlot-GL basemap mapping tiles & vector layers
|
|-- src/                                                        <-- Frontend source code.
|   |-- app/
|   |   `-- store.js                                            <-- Defines the application state with global scope.
|   |
|   |-- config/                                                 <-- Global settings for app (static config, constants, env setup)
|   |   |-- bgy_probability.json                                <-- Example colormap definition.
|   |   |-- blues_probability.json                              <-- Example colormap definition.
|   |   |-- colormaps copy.js                                   <-- |DEPRECIATED| (old colormap registry)
|   |   |-- colormaps.js                                        <-- Custom colormap registry.
|   |   |-- forecastSuites.js                                   <-- Declarative forecast-suite definitions used by ProductGen.
|   |   |-- ...
|   |   `-- yrp_probability.json
|   |
|   |-- controllers/                                            <-- App controllers (in M-V-C framework)
|   |   |-- appController.js                                    <-- Main app orchestrator for Web-NMAP (BLOATED)
|   |   |-- dataSelectorController.js                           <-- Empty.
|   |   |-- layerManagerController.js                           <-- Empty.
|   |   |-- productGenController.js                             <-- Empty.
|   |   `-- timeMatcherController.js                            <-- |DEPRECIATED| TimeMatching code.
|   |
|   |-- domain/                                                 <-- Core business logic (rules, models, data types for app)
|   |   |-- forecastValidation.js                               <-- Forecast-suite polygon validation (overlap + nesting rules).
|   |   |-- dataProducts/                                       <-- Data product scripts using APGL (like NMAP restore files)
|   |   |   |-- README.md                                       <-- README to help you understand how the dataProducts work.
|   |   |   |-- aircraft.js                                     <-- Scripts to draw FAA aircraft tracks, positions, and labels.
|   |   |   |-- alerts.js                                       <-- Scripts to draw advisiories/watches/warnings (NWS CAP geometries)
|   |   |   |-- atcf.js                                         <-- Scripts to draw ATCF forecast tracks and points.
|   |   |   |-- basic.js                                        <-- Scripts to draw basic maps (e.g., 850 mb, MSLP, etc.)
|   |   |   |-- composite.js                                    <-- Scripts to draw composite maps or indicies (e.g, STP, CAPE & Shear)
|   |   |   |-- fire.js                                         <-- Scripts to draw fire weather related maps (Fosberg, RH)
|   |   |   |-- instability.js                                  <-- Scripts to draw instability related maps (CAPE, CIN, LI).
|   |   |   |-- lift.js                                         <-- Scripts to draw lifting related metrics (e.g., QG Omega, Frontogenesis)
|   |   |   |-- misc.js                                         <-- Scripts to draw misc. related maps (lightning).
|   |   |   |-- moisture.js                                     <-- Scripts to draw moisture related maps (Td, WVMR, RH, PWAT)
|   |   |   |-- overlays.js                                     <-- Scripts to draw overlays on maps (MSLP, 500 mb HGHT, CAPE)
|   |   |   |-- paintball.js                                    <-- Scripts to draw paintballs from CAMs (e.g., HREF, REFS)
|   |   |   |-- point.js                                        <-- Scripts to draw point data (e.g., METAR, RECON, station diagrams)
|   |   |   |-- precipitation.js                                <-- Scripts to draw precipitation maps (e.g., QPF, QPE)
|   |   |   |-- productIndex.js                                 <-- Primary registry for the dataProduct scripts.
|   |   |   |-- raster.js                                       <-- Scripts to draw raster graphics (e.g., GOES VIS, MRMS RALA)
|   |   |   |-- shear.js                                        <-- Scripts to draw shear-related maps (e.g., 0-6 BWD, 0-1 SRH, EFFSRH)
|   |   |   |-- utils.js                                        <-- Generic utilities used to support the product drawing.
|   |   |   |-- vad.js                                          <-- Scripts to draw VAD VWP data (hodographs, winds)
|   |   |   `-- winter.js                                       <-- Scripts to draw winter weather related data (e.g., precip type)
|   |   |-- gridFactory.js                                      <-- Factory to generate APGL Grid objects from grid_info/ endpoint.
|   |   |-- layerBuilder.js                                     <-- Builds the layers specified by the dataProduct scripts.
|   |   `-- titleResolver.js                                    <-- Code to construct the title for the dataProduct.
|   |
|   |-- services/                                               <-- Manages communication with external systems (APIs)
|   |   |-- procedureStore.js                                   <-- Save/load/import/export helpers for local procedures.
|   |   |-- api/                                                <-- Clients to communicate with backend.
|   |   |   |-- catalogClient.js                                <-- Client to obtain Data Catalog info from API
|   |   |   |-- dataClient.js                                   <-- Client to obtain Point, Geometry, Grid, and Profile data from API
|   |   |   `-- zarrClient.js                                   <-- Client to obtain Zarr chunks directly from API
|   |
|   |   `-- decoding/                                           <-- Code to support interpreting the API responses.
|   |       |-- contours.js                                     <-- |DEPRECIATED| Decode APGL-protocol contour-related responses.
|   |       |-- features.js                                     <-- |DEPRECIATED| Decode APGL-protocol GIS feature-related responses.
|   |       |-- grid.js                                         <-- |DEPRECIATED| Decode APGL-protocol Grid-like responses.
|   |       |-- main.js                                         <-- |DEPRECIATED| Decode headers for custom APGL binary responses.
|   |       |-- points.js                                       <-- |DEPRECIATED| Decode APGL-protocol point responses.
|   |       |-- protobufGrid.js                                 <-- Decode ProtocolBuffer GridResponses from API
|   |       |-- protobufPoints.js                               <-- Decode ProtocolBuffer PointResponses from API
|   |       `-- wxdata.proto.json                               <-- File to specify ProtocolBuffer schemas
|   
|   |-- __tests__/                                              <-- |DEPRECIATED| I was trying to write Unit Tests
|   |   |-- LayerBuilder.test.js
|   |   |-- PanelManager.test.js
|   |   |-- point.formatters.test.js
|   |   |-- README.md
|   |   `-- TimeMatchingEngine.test.js
|
|   `-- views/                                                  <-- Controls the visual components and layouts that the user interacts with
|       |-- components/                                         <-- Empty.
|       `-- panels/                                             <-- Code for individual panels that can be called up within the app.
|           |-- dataSelector.js                                 <-- Logic for the Data Selector panel w/ data products & sources
|           |-- datasetStatus.js                                <-- Displays backend dataset health and freshness status.
|           |-- productGenView.js                               <-- Logic for the Product Generation panel.
|           |-- procedureManager.js                             <-- UI for saving/loading named procedures.
|           `-- productManager.js                               <-- Logic for the Map Builder panel (timeline, layering, src priority)
|
|   |-- index.js                                                <-- Exports APGL library.
|   |-- main.js                                                 <-- Application entry point for WebNMAP (initializes appController.js)
|   |-- catalog.js                                              <-- Links catalog IDs to dataProduct scripts.  May hold depreciated code.
|
|-- README.md
|-- index.html
|-- package.json
|-- package-lock.json
|   |
`-- webpack.config.cjs

```

## ProductGen and Procedure Manager details

The Product Generation panel now supports two drawing modes:

- Free drawing mode for unconstrained contour/front/text authoring.
- Forecast suite mode for guided meteorological products with predefined product families and levels.

Forecast suite mode behavior:

- Selecting suite/product/level applies default styling (color, width, pattern, and overlay behavior).
- Validation checks are available from the panel and run against all suite contours currently on the map.
- Rule types include mutually exclusive areas and nested threshold checks (for suite products configured as nested).

Procedure Manager behavior:

- Captures the current source list, source order, timeline settings, map view, basemap style, and auto-update state.
- Stores procedures under a versioned schema in browser localStorage.
- Supports Save New, Update Selected, Load, Export, Import, and Delete actions.
- Persists the active procedure selection between sessions in the same browser profile.

# TODO:
- Enable AutumnPlot-GL to color wind barbs and text using a different variable (e.g., Coloring wind barbs from RECON flights by max 10s wind speed).
- Continue expanding the list of dataProduct scripts.
- Find smarter ways to do data delivery and management between the frontend and backend.
    - Example: If I need to make a map of lightning strikes that loops, send all of the necessary data points and let the frontend sort the data points into the needed frames.  This way I'm not hitting the API for data for every frame and possibly sending data that has already been sent.
    - Example: Let the frontend calculate the "age" of lightning strikes.
- Have gridFactory and app support moving grids (e.g., MIMIC-TP, HWRF, GOES-Mesoscale Domains)
- Create an APGL Extensions package that will keep the wrapper drawing stuff Tim didn't want in the main APGL package separate.


County selection uses the generated `/assets/counties_select.geojson` file.
If it is missing, run the backend Python from the repository root with
`-m tools.assets.build_county_reference`, then reload the app. The production
build includes the generated file. See `tools/assets/README.md` for the source,
regeneration options, and geometry handling.
