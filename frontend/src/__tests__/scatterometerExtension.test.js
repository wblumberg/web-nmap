import { describe, expect, it, vi } from 'vitest';

const created = vi.hoisted(() => []);
vi.mock('../../external/autumnplot-gl-extensions/src/Geometry.js', () => ({}));
vi.mock('autumnplot-gl', () => ({
    PlotComponent: class {},
    ContourFill: class {},
    UnstructuredGrid: class { constructor(coords) { this.coords = coords; } },
    RawVectorField: class { constructor(grid, u, v) { Object.assign(this, { grid, u, v }); } },
    Barbs: class {
        constructor(field) { this.field = field; created.push(this); }
        async onAdd() {}
        render() {}
    },
}));

import { TemporalScatterometerLayer } from '../../external/autumnplot-gl-extensions/src/index.js';

describe('scatterometer windows on upstream barbs', () => {
    it('selects only observations in the active inclusive minute window', async () => {
        created.length = 0;
        const observation = minute => ({
            coord: { lon: -90 + minute, lat: 30 },
            valid_time_ms: minute * 60000,
            data: { wind_speed_kt: 10, wind_direction_deg: 90 },
        });
        const layer = new TemporalScatterometerLayer('winds', [observation(1), observation(2), observation(3)], [
            ['first', { startMinute: 1, endMinute: 2 }],
            ['second', { startMinute: 3, endMinute: 3 }],
        ]);
        layer.onAdd({ triggerRepaint: vi.fn() }, {});
        await layer.delegate.activationPromise;
        expect(created[0].field.grid.coords).toHaveLength(2);
        layer.setActiveKey('second');
        await layer.delegate.activationPromise;
        expect(created[1].field.grid.coords).toEqual([{ lon: -87, lat: 30 }]);
        layer.onRemove();
    });
});
