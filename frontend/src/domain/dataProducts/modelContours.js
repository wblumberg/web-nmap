import * as apgl from 'autumnplot-gl';
import {GeometryComponent, createSpaghettiPlot} from 'autumnplot-gl-extensions';
import {PathContourLabels} from 'autumnplot-gl-extensions/src/PathContourLabels.js';
import {isPackedLine, packLine} from 'autumnplot-gl-extensions/src/PackedLines.js';

export const HEIGHT_COLORS = {5880: '#ff0000', 5760: '#00ff00', 5520: '#0000ff'};

/** Keep full coordinate precision while dropping the nested JS number graph. */
export function packContourGeometry(data) {
    const collection = data.height_500hpa;
    if (!collection?.features || collection.features.every(feature => feature.geometry?.type === 'PackedLineString')) return data;
    const features = collection.features.flatMap(feature => {
        if (feature.geometry?.type === 'PackedLineString') return [feature];
        const lines = feature.geometry?.type === 'LineString' ? [feature.geometry.coordinates]
            : feature.geometry?.type === 'MultiLineString' ? feature.geometry.coordinates : [];
        return createSpaghettiPlot(lines.filter(line => line.length >= 2).map(packLine))
            .map(packed => ({...packed, properties:feature.properties}));
    });
    return {...data, height_500hpa:{...collection,features}};
}

export function spaghettiFeatures(collection) {
    const features = [...(collection?.features ?? [])].sort((a, b) =>
        Number(a.properties?.statistic === 'mean') - Number(b.properties?.statistic === 'mean'));
    return features.flatMap(feature => {
        const {level, statistic} = feature.properties ?? {};
        const color = HEIGHT_COLORS[level];
        if (!color || !['LineString', 'MultiLineString', 'PackedLineString'].includes(feature.geometry?.type)) return [];
        const prominent = statistic !== 'member';
        const lines = feature.geometry.type === 'MultiLineString' ? feature.geometry.coordinates : [feature.geometry.coordinates];
        return createSpaghettiPlot(lines.filter(line => line.length >= (isPackedLine(line) ? 4 : 2)),
            {line_color: color, line_width: prominent ? 3 : 1, line_opacity: prominent ? 1 : 0.55})
            .map(line => ({...line, properties:feature.properties}));
    });
}

export default {
    model_500hpa_spaghetti_test: {
        label: '500-mb Height Spaghetti (test)', group: 'overlays',
        ensemble_tags: ['SP', 'TEST'],
        title: '{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 500-mb Height Spaghetti',
        available_for: ['DYNAMICAL_GEFS050', 'DYNAMICAL_GFS', 'DYNAMICAL_IFS_ENS'],
        transport: 'stored_contours', contour_product: 'height_500hpa', frame_mode: 'fhr',
        data_keys: ['height_500hpa'], default_query_params: {contour_product: 'height_500hpa'},
        prepare_data: packContourGeometry,
        frame_pipeline: {prepareConcurrency:2},
        frame_cache: {gpuBytes:192*1024*1024, maxFrames:Infinity,
            retainLocalFrames:true, maxLocalBytes:64*1024*1024},
        description: 'Member and mean 500-mb heights: 5880 m red, 5760 m green, 5520 m blue. Mean lines are thicker and carry numeric labels aligned with the contour. Members are unlabeled.',
        make_layers(data) {
            const features = spaghettiFeatures(data.height_500hpa);
            return {layers: [new apgl.PlotLayer('height-spaghetti', new GeometryComponent(features, {share_resources:true,thin_lines:true})),
                new apgl.PlotLayer('height-spaghetti-labels', new PathContourLabels(
                    features.filter(feature => feature.properties.statistic !== 'member')))],
                colorbar: [apgl.makePaintballKey(['#ff0000', '#00ff00', '#0000ff'], ['5880 m', '5760 m', '5520 m'],
                    {n_cols: 3, swatch_text_space: 120, fontface: 'Trebuchet MS'})]};
        },
    },
};
