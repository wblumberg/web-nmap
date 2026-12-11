import { disposeBarbs } from './BarbResources.js';
import {createRendererVertexState} from './RendererState.js';
export { ContourFill, PatternedContourFill } from './ContourFill.js';
export { StyledContour, StyledContourLabels } from './StyledContour.js';
import {
    Barbs,
    PlotComponent,
    RawVectorField,
    UnstructuredGrid,
} from 'autumnplot-gl';
export { GeometryComponent, createWatchBox, createWarningBox, createTrack, createSpaghettiPlot } from './Geometry.js';
export { MultiPlotLayer } from './MultiPlotLayer.js';

const DEFAULT_BATCH_SIZE = 4095;

function validWindObservation(observation) {
    const speed = Number(observation?.data?.wind_speed_kt);
    const direction = Number(observation?.data?.wind_direction_deg);
    return Number.isFinite(observation?.coord?.lon)
        && Number.isFinite(observation?.coord?.lat)
        && Number.isFinite(speed)
        && Number.isFinite(direction);
}

function observationTimeMs(observation) {
    if (Number.isFinite(observation?.valid_time_ms)) return observation.valid_time_ms;
    const parsed = Date.parse(observation?.valid_time);
    return Number.isFinite(parsed) ? parsed : null;
}

function makeVectorField(observations) {
    const grid = new UnstructuredGrid(observations.map(observation => observation.coord));
    const u = new Float32Array(observations.length);
    const v = new Float32Array(observations.length);
    observations.forEach((observation, index) => {
        const speed = Number(observation.data.wind_speed_kt);
        const radians = Number(observation.data.wind_direction_deg) * Math.PI / 180;
        u[index] = -speed * Math.sin(radians);
        v[index] = -speed * Math.cos(radians);
    });
    return new RawVectorField(grid, u, v, { relative_to: 'earth' });
}

/** One scatterometer frame, split only to respect UnstructuredGrid's layout. */
class ScatterometerFrame extends PlotComponent {
    constructor(observations, options = {}) {
        super();
        const batchSize = Math.max(1, Math.min(
            DEFAULT_BATCH_SIZE,
            Math.floor(options.batchSize ?? DEFAULT_BATCH_SIZE),
        ));
        const valid = observations.filter(validWindObservation);
        this.observationCount = valid.length;
        this.components = [];
        for (let start = 0; start < valid.length; start += batchSize) {
            this.components.push(new Barbs(
                makeVectorField(valid.slice(start, start + batchSize)),
                {
                    cmap: options.cmap,
                    thin_fac: options.thinFac ?? 16,
                    line_width: options.lineWidth ?? 2,
                    barb_size_multiplier: options.barbSizeMultiplier ?? 1,
                },
            ));
        }
    }

    async onAdd(map, gl) {
        // GPU uploads are deliberately serialized. A large swath may contain
        // many compatibility batches, and initializing all of them together
        // causes the same burst pressure this layer is intended to avoid.
        for (const component of this.components) {
            await component.onAdd(map, gl);
        }
    }

    render(gl, matrix) {
        this.components.forEach(component => component.render(gl, matrix));
    }

    dispose(gl) {
        this.components.forEach(component => disposeBarbs(component, gl));
        this.components = [];
    }
}

/** A time-windowed layer using upstream barbs, which do not support temporal uniforms. */
class TemporalScatterometerLayer {
    constructor(id, observations, frameWindows, options = {}) {
        this.delegate = new ScatterometerTimeSeriesLayer(id, options);
        this.id = this.delegate.id;
        this.type = this.delegate.type;
        this.frameWindows = new Map(frameWindows);
        const valid = observations.filter(validWindObservation).map(observation => ({
            observation,
            minute: Math.floor(observationTimeMs(observation) / 60000),
            timeMs: observationTimeMs(observation),
        })).filter(entry => entry.timeMs !== null);
        this.observationCount = valid.length;
        for (const [key, window] of this.frameWindows) {
            this.delegate.addFrame(key, valid.filter(entry =>
                entry.minute >= window.startMinute && entry.minute <= window.endMinute
            ).map(entry => entry.observation));
        }
    }

    getKeys() {
        return this.delegate.getKeys();
    }

    setActiveKey(key) {
        this.delegate.setActiveKey(key);
    }

    async onAdd(map, gl) {
        this.delegate.onAdd(map, gl);
    }

    render(gl, matrix) {
        this.delegate.render(gl, matrix);
    }

    onRemove(_map, gl) {
        this.delegate.onRemove(_map, gl);
    }
}

/**
 * A MapLibre-compatible temporal layer that retains compact frames on the CPU
 * while allowing only the selected frame to own GPU resources.
 */
class ScatterometerTimeSeriesLayer {
    constructor(id, options = {}) {
        this.id = id;
        this.type = 'custom';
        this.options = options;
        this.frames = new Map();
        this.activeKey = null;
        this.residentKey = null;
        this.activeFrame = null;
        this.map = null;
        this.gl = null;
        this.activationPromise = null;
        this.removed = false;
        this.vertexState = null;
    }

    addFrame(key, observations) {
        this.frames.set(key, observations);
        if (this.activeKey === null) this.setActiveKey(key);
    }

    removeFrame(key) {
        this.frames.delete(key);
        if (key === this.activeKey) this.setActiveKey(this.frames.keys().next().value ?? null);
    }

    getKeys() {
        return [...this.frames.keys()];
    }

    setActiveKey(key) {
        if (key !== null && !this.frames.has(key)) return;
        this.activeKey = key;
        if (key === null) {
            if (this.activeFrame && this.gl) this.activeFrame.dispose(this.gl);
            this.activeFrame = null;
            this.residentKey = null;
            this.map?.triggerRepaint();
            return;
        }
        this._ensureActivation();
    }

    _ensureActivation() {
        if (this.activationPromise || !this.map || !this.gl || this.activeKey === null) return;
        if (this.residentKey === this.activeKey) return;
        let failed = false;
        this.activationPromise = this._drainActivations().catch(error => {
            failed = true;
            console.error('[NMAP scatterometer] Failed to prepare frame:', error);
        }).finally(() => {
            this.activationPromise = null;
            // A request can arrive between the loop's last comparison and this
            // finally callback. Start another drain rather than losing it.
            if (!failed) this._ensureActivation();
        });
    }

    async _drainActivations() {
        while (
            !this.removed
            && this.activeKey !== null
            && this.residentKey !== this.activeKey
        ) {
            const key = this.activeKey;
            const observations = this.frames.get(key);
            if (!observations || !this.map || !this.gl) return;
            const map = this.map;
            const gl = this.gl;
            const frame = new ScatterometerFrame(observations, this.options);
            await frame.onAdd(map, gl);

            // Keep the resident frame on screen while this upload runs. If the
            // loop advances again before completion, still present this fully
            // prepared frame, then continue directly toward the newest target.
            // Discarding every overtaken upload can otherwise leave the first
            // frame resident forever when preparation exceeds loop cadence.
            if (this.removed || this.activeKey === null || this.map !== map) {
                frame.dispose(gl);
                continue;
            }

            const oldFrame = this.activeFrame;
            this.activeFrame = frame;
            this.residentKey = key;
            map.triggerRepaint();
            oldFrame?.dispose(gl);
            console.info('[NMAP scatterometer]', {
                frame: key,
                requestedFrame: this.activeKey,
                skippedAhead: key !== this.activeKey,
                observations: frame.observationCount,
                gpuResidentFrames: 1,
                batches: frame.components.length,
            });
        }
    }

    onAdd(map, gl) {
        this.vertexState?.dispose();
        this.vertexState = createRendererVertexState(gl);
        this.map = map;
        this.gl = gl;
        this.removed = false;
        this._ensureActivation();
    }

    render(gl, matrix) {
        this.vertexState?.render(() => this.activeFrame?.render(gl, matrix));
    }

    onRemove() {
        this.vertexState?.dispose();
        this.vertexState = null;
        this.removed = true;
        if (this.activeFrame && this.gl) this.activeFrame.dispose(this.gl);
        this.activeFrame = null;
        this.residentKey = null;
        this.map = null;
        this.gl = null;
    }
}

export { ScatterometerFrame, ScatterometerTimeSeriesLayer, TemporalScatterometerLayer };

export { ScalarColoredBarbs, ScalarColoredStationPlot } from './ScalarColoredBarbs.js';
export { createVectorArrows, createDeformationAxes } from './VectorGeometry.js';
export {installPackedContours, createPackedContourPool, unpackContours} from './PackedContours.js';
export {installRendererTiming} from './RendererTiming.js';
export {findGridExtrema} from './GridExtrema.js';
export {ExtremaLabels} from './ExtremaLabels.js';
export {extremaRadiusForKm} from './GridExtrema.js';
export {findGridExtremaAsync} from './GridExtremaAsync.js';
export {BicubicContours} from './BicubicContours.js';
export {PolarStereographicGrid} from './PolarStereographicGrid.js';
export {GlyphCollection, GlyphPlotLayer, glyphResourceStats} from './GlyphCollection.js';
export {SkewTGlyphs, skewTPoint} from './SkewTGlyphs.js';
export {VerticalProfileGlyphs} from './VerticalProfileGlyphs.js';
export {PieGlyphs} from './PieGlyphs.js';
