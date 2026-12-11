// MIT: adapted without algorithm changes from autumnplot-gl 4.1.1.
// Copyright Tim Supinie. See ../LICENSE and line-geometry-provenance.json.
import {LngLat} from 'autumnplot-gl/lib/Map.js';
import {unpackLine} from './PackedLines.js';

export function makePolylines(inputLines) {
    // Expand compact inputs in the worker, avoiding a main-thread graph of
    // coordinate tuples and its costly structured clone. The geometry
    // algorithm and output buffers below are unchanged.
    const lines = inputLines.map(line => ({...line, vertices:unpackLine(line.vertices)}));
    if (lines.length == 0 || lines[0].vertices.length == 0) {
        return { vertices: new Float32Array([]), extrusion: new Float32Array([]) };
    }
    const n_points_per_vert = Object.fromEntries(Object.entries(lines[0]).map(([k, v]) => {
        let n_verts;
        if (typeof v === 'number') {
            n_verts = 1;
        }
        else if (typeof v[0] === 'number') {
            n_verts = 1;
        }
        else {
            n_verts = v[0].length;
        }
        return [k, n_verts];
    }));
    n_points_per_vert['extrusion'] = 2;
    n_points_per_vert['vertices'] += 1;
    const n_verts = lines.map(l => l.vertices.length).reduce((a, b) => a + b);
    const n_out_verts = n_verts * 4 - lines.length * 2;
    const ary_lens = Object.fromEntries(Object.entries(n_points_per_vert).map(([k, nppv]) => [k, n_out_verts * nppv]));
    let ret = {
        vertices: new Float32Array(ary_lens['vertices']),
        extrusion: new Float32Array(ary_lens['extrusion']),
    };
    if ('offsets' in lines[0]) {
        ret.offsets = new Float32Array(ary_lens['offsets']);
    }
    if ('data' in lines[0]) {
        ret.data = new Float32Array(ary_lens['data']);
    }
    if ('zoom' in lines[0]) {
        ret.zoom = new Float32Array(ary_lens['zoom']);
    }
    let ilns = Object.fromEntries(Object.keys(ary_lens).map(k => [k, 0]));
    const compute_normal_vec = (pt1, pt2, flip_y_coord) => {
        const line_vec_x = pt2[0] - pt1[0];
        const line_vec_y = pt2[1] - pt1[1];
        const line_vec_mag = Math.hypot(line_vec_x, line_vec_y);
        const ext_x = line_vec_y / line_vec_mag;
        const ext_y = -line_vec_x / line_vec_mag;
        return [ext_x, flip_y_coord ? -ext_y : ext_y];
    };
    lines.forEach(line => {
        const verts = line.vertices.map(v => {
            const v_ll = new LngLat(...v).toMercatorCoord();
            return [v_ll.x, v_ll.y];
        });
        if (line.vertices.length == 0) {
            return;
        }
        const has_offsets = line.offsets !== undefined;
        const extrusion_verts = line.offsets !== undefined ? line.offsets : verts;
        let pt_prev, pt_this = verts[0], pt_next = verts[1];
        let ept_prev, ept_this = extrusion_verts[0], ept_next = extrusion_verts[1];
        let len_prev, len_this = 0.0001;
        let [ext_x, ext_y] = compute_normal_vec(ept_this, ept_next, !has_offsets);
        ret.vertices[ilns.vertices++] = pt_this[0];
        ret.vertices[ilns.vertices++] = pt_this[1];
        ret.vertices[ilns.vertices++] = len_this;
        ret.extrusion[ilns.extrusion++] = ext_x;
        ret.extrusion[ilns.extrusion++] = ext_y;
        for (let ivt = 1; ivt < verts.length; ivt++) {
            pt_this = verts[ivt];
            pt_prev = verts[ivt - 1];
            ept_this = extrusion_verts[ivt];
            ept_prev = extrusion_verts[ivt - 1];
            [ext_x, ext_y] = compute_normal_vec(ept_prev, ept_this, !has_offsets);
            len_prev = len_this;
            len_this += Math.hypot(verts[ivt - 1][0] - verts[ivt][0], verts[ivt - 1][1] - verts[ivt][1]);
            ret.vertices[ilns.vertices++] = pt_prev[0];
            ret.vertices[ilns.vertices++] = pt_prev[1];
            ret.vertices[ilns.vertices++] = -len_prev;
            ret.vertices[ilns.vertices++] = pt_prev[0];
            ret.vertices[ilns.vertices++] = pt_prev[1];
            ret.vertices[ilns.vertices++] = len_prev;
            ret.vertices[ilns.vertices++] = pt_this[0];
            ret.vertices[ilns.vertices++] = pt_this[1];
            ret.vertices[ilns.vertices++] = -len_this;
            ret.vertices[ilns.vertices++] = pt_this[0];
            ret.vertices[ilns.vertices++] = pt_this[1];
            ret.vertices[ilns.vertices++] = len_this;
            ret.extrusion[ilns.extrusion++] = ext_x;
            ret.extrusion[ilns.extrusion++] = ext_y;
            ret.extrusion[ilns.extrusion++] = -ext_x;
            ret.extrusion[ilns.extrusion++] = -ext_y;
            ret.extrusion[ilns.extrusion++] = ext_x;
            ret.extrusion[ilns.extrusion++] = ext_y;
            ret.extrusion[ilns.extrusion++] = -ext_x;
            ret.extrusion[ilns.extrusion++] = -ext_y;
        }
        ret.vertices[ilns.vertices++] = pt_this[0];
        ret.vertices[ilns.vertices++] = pt_this[1];
        ret.vertices[ilns.vertices++] = len_this;
        ret.extrusion[ilns.extrusion++] = -ext_x;
        ret.extrusion[ilns.extrusion++] = -ext_y;
        if (ret.offsets !== undefined && line.offsets !== undefined) {
            const offsets = line.offsets;
            let off_prev, off_this = offsets[0];
            ret.offsets[ilns.offsets++] = off_this[0];
            ret.offsets[ilns.offsets++] = off_this[1];
            for (let ivt = 1; ivt < offsets.length; ivt++) {
                off_this = offsets[ivt];
                off_prev = offsets[ivt - 1];
                ret.offsets[ilns.offsets++] = off_prev[0];
                ret.offsets[ilns.offsets++] = off_prev[1];
                ret.offsets[ilns.offsets++] = off_prev[0];
                ret.offsets[ilns.offsets++] = off_prev[1];
                ret.offsets[ilns.offsets++] = off_this[0];
                ret.offsets[ilns.offsets++] = off_this[1];
                ret.offsets[ilns.offsets++] = off_this[0];
                ret.offsets[ilns.offsets++] = off_this[1];
            }
            ret.offsets[ilns.offsets++] = off_this[0];
            ret.offsets[ilns.offsets++] = off_this[1];
        }
        if (ret.data !== undefined && line.data !== undefined) {
            const data = line.data;
            let data_prev, data_this = data[0];
            ret.data[ilns.data++] = data_this;
            for (let ivt = 1; ivt < data.length; ivt++) {
                data_this = data[ivt];
                data_prev = data[ivt - 1];
                ret.data[ilns.data++] = data_prev;
                ret.data[ilns.data++] = data_prev;
                ret.data[ilns.data++] = data_this;
                ret.data[ilns.data++] = data_this;
            }
            ret.data[ilns.data++] = data_this;
        }
        if (ret.zoom !== undefined && line.zoom !== undefined) {
            for (let ivt = 0; ivt < verts.length * 4 - 2; ivt++) {
                ret.zoom[ilns.zoom++] = line['zoom'];
            }
        }
    });
    return ret;
}
