/** Browser adapter for thermodynamic records; all plotting inputs use hPa/°C.
 * Missing levels remain aligned. Unit conversion never coerces null to zero.
 */
export function toGlyphProfile(record, {pressure_unit = 'hPa', temperature_unit = 'C'} = {}) {
    if (!['Pa', 'hPa'].includes(pressure_unit) || !['C', 'K'].includes(temperature_unit)) throw new Error('Unsupported profile units');
    const convert = (values, transform) => {
        if (!values) throw new Error('Profile array is required');
        return Array.from(values, value => Number.isFinite(value) ? transform(value) : null);
    };
    const pressure = value => pressure_unit === 'Pa' ? value / 100 : value;
    const temperature = value => temperature_unit === 'K' ? value - 273.15 : value;
    const pressure_hpa = convert(record.pressure, pressure);
    const temperature_c = convert(record.temperature, temperature), dewpoint_c = convert(record.dewpoint, temperature);
    if (temperature_c.length !== pressure_hpa.length || dewpoint_c.length !== pressure_hpa.length) throw new Error('Profile arrays must align');
    if (pressure_hpa.some(value => !Number.isFinite(value) || value <= 0)) throw new Error('Pressure must be positive and finite');
    if (record.surface_pressure !== undefined && (!Number.isFinite(record.surface_pressure) || record.surface_pressure <= 0)) {
        throw new Error('Surface pressure must be positive and finite');
    }
    return {...record, pressure_hpa, temperature_c, dewpoint_c,
        ...(record.surface_pressure === undefined ? {} : {surface_pressure_hpa: pressure(record.surface_pressure)})};
}
