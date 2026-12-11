// MIT: adapted from autumnplot-gl 4.1.1 lib/Contour.js; see ../LICENSE.
// Return the collection promise so readiness and disposal include GPU setup.
import {PolylineCollection, isLineStyle} from 'autumnplot-gl/lib/PolylineCollection.js';

export async function updateReadyContour(field) {
        this.field = field;
        if (this.gl_elems === null)
            return;
        const gl = this.gl_elems.gl;
        const contour_data = await this.getContours();
        const line_data = [];
        // Make contour data and sort them by line width and line style
        Object.entries(contour_data).forEach(([cv, cd]) => {
            const cv_ = parseFloat(cv);
            const contour_style = isLineStyle(this.opts.line_style) ? this.opts.line_style : this.opts.line_style(cv_);
            const contour_width = typeof this.opts.line_width === 'number' ? this.opts.line_width : this.opts.line_width(cv_);
            const polyline_data = cd.map(c => {
                const ld = { vertices: c };
                if (this.opts.cmap !== null) {
                    ld.data = c.map(() => cv_);
                }
                return ld;
            });
            const line_data_filtered = line_data.filter(ld => ld.line_style == contour_style && ld.line_width == contour_width);
            let contour_line_data;
            if (line_data_filtered.length == 0) {
                contour_line_data = { data: [], line_width: contour_width, line_style: contour_style };
                line_data.push(contour_line_data);
            }
            else {
                contour_line_data = line_data_filtered[0];
            }
            contour_line_data.data = contour_line_data.data.concat(polyline_data);
        });
        // Make one PolylineCollection for each combination of line width and line style
        const promises = line_data.map(async (ld) => {
            const plc_opts = { line_width: ld.line_width, line_style: ld.line_style };
            if (this.opts.cmap !== null) {
                plc_opts.cmap = this.opts.cmap;
            }
            else {
                plc_opts.color = this.opts.color;
            }
            return await PolylineCollection.make(gl, ld.data, plc_opts);
        });
        return Promise.all(promises).then(values => {
            if (this.gl_elems === null)
                return;
            this.contours = values;
            this.gl_elems.map.triggerRepaint();
        });
    }
