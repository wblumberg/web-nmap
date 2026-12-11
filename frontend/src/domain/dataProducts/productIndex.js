// Barrel file — analogous to the full mod_res.tbl combined.
// Each imported module is one "group" of NMAP2 restore configurations.

import basic         from './basic.js';
import modelContours from './modelContours.js';
import griddedGuidance from './griddedGuidance.js';
import pressureCenters from './pressureCenters.js';
import instability   from './instability.js';
import moisture      from './moisture.js';
import shear         from './shear.js';
import precipitation from './precipitation.js';
import lift          from './lift.js';
import composite     from './composite.js';
import raster        from './raster.js';
import mrms          from './mrms.js';
import point         from './point.js';
import misc          from './misc.js';
import paintball     from './paintball.js';
import winter        from './winter.js';
import overlays      from './overlays.js';
import alerts        from './alerts.js';
import vad           from './vad.js';
import atcf          from './atcf.js';
import aircraft      from './aircraft.js';
import dynamical     from './dynamical.js';
import spcRefs from './spcRefs.js';
import dynamicalRequested from './dynamicalRequested.js';
import sfcoaHrrr from './sfcoaHrrr.js';
import sfcoaHrrrComposite from './sfcoaHrrrComposite.js';
import sfcoaHrrrMesoanalysis from './sfcoaHrrrMesoanalysis.js';
import sfcoaHrrrDiagnostics from './sfcoaHrrrDiagnostics.js';
import cozoc from './cozoc.js';
import {registerProductPreviewRegistry} from '../../services/productPreviewStore.js';

// Merge all groups into a single flat registry.
// Duplicate IDs across files will throw at import time (good — fail loudly).
export const PRODUCT_SUITES = {
    ...modelContours,
    ...basic,
    ...griddedGuidance,
    ...pressureCenters,
    ...instability,
    ...moisture,
    ...shear,
    ...precipitation,
    ...lift,
    ...composite,
    ...raster,
    ...mrms,
    ...point,
    ...paintball,
    ...overlays,
    ...misc,
    ...winter,
    ...alerts,
    ...vad,
    ...atcf,
    ...aircraft,
    ...dynamical,
    ...spcRefs,
    ...dynamicalRequested,
    ...sfcoaHrrr,
    ...sfcoaHrrrComposite,
    ...sfcoaHrrrMesoanalysis,
    ...sfcoaHrrrDiagnostics,
    ...cozoc,
};
registerProductPreviewRegistry(PRODUCT_SUITES);

// Define the order of product groups for display in the UI.
export const PRODUCT_GROUPS = {
    basic: "Basic",
    storm_attributes: "Storm Attributes",
    cyclone_tracks: "Cyclone Tracks",
    moisture: "Moisture",
    instability: "Instability",
    shear: "Shear",
    lift: "Lift",
    precipitation: "Precipitation",
    composite: "Composite Indices",
    raster: "Raster Images",
    point: "Station Plots",
    overlays: "Contour Overlays",
    winter: "Winter Weather",
    aviation: "Aviation Guidance",
    fire_weather: "Fire Weather",
    misc: "Miscellaneous Products",
    alerts: "Watches, Warnings & Advisories",
    
    goes_conus: "GOES Channels · CONUS",
    goes_fdisk: "GOES Channels · Full Disk",
    goes_meso1: "GOES Channels · Mesoscale Sector 1",
    goes_meso2: "GOES Channels · Mesoscale Sector 2",
    mrms_reflectivity: "MRMS · Reflectivity",
    mrms_rotation: "MRMS · Rotation Tracks",
    mrms_hail: "MRMS · Hail",
    mrms_echo_tops: "MRMS · Echo Tops & VIL",
    mrms_precipitation: "MRMS · Precipitation",
    mrms_quality: "MRMS · Data Quality",
    mrms_conus: "MRMS CONUS",
    mrms_alaska: "MRMS Alaska",
    mrms_hawaii: "MRMS Hawaii",
    mrms_guam: "MRMS Guam"
};

/**
 * Returns a list of all unique datasets that have product functions available.
 * Aggregates the "available_for" field from each product.
 * @returns {string[]} Array of unique dataset names (e.g., ['GFS', 'NAM', 'HRRR', 'RAP'])
 */
export function getAvailableDatasets() {
    const datasets = new Set();
    
    Object.values(PRODUCT_SUITES).forEach(product => {
        if (product.available_for && Array.isArray(product.available_for)) {
            product.available_for.forEach(dataset => datasets.add(dataset));
        }
    });
    
    return Array.from(datasets).sort();
}

export default PRODUCT_SUITES;
