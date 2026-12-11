import {describe,expect,it} from 'vitest';
import {canonicalSourceId,forecastHorizonLabel} from '../domain/forecastInventory.js';
import {productAvailableForSource} from '../domain/productAvailability.js';
import definitions from '../../../backend/weather_definitions/dynamical_products.generated.json';

describe('consolidated forecast inventory',()=>{
    const sources=[{source_id:'DYNAMICAL_HRRR',aliases:['DYNAMICAL_HRRR18','DYNAMICAL_HRRR48']},{source_id:'DYNAMICAL_RRFS'}];
    it('migrates horizon source IDs without merging different models',()=>{
        expect(canonicalSourceId('DYNAMICAL_HRRR18',sources)).toBe('DYNAMICAL_HRRR');
        expect(canonicalSourceId('DYNAMICAL_HRRR60',sources)).toBe('DYNAMICAL_HRRR');
        expect(canonicalSourceId('DYNAMICAL_RRFS_SUBHOURLY',sources)).toBe('DYNAMICAL_RRFS');
        expect(canonicalSourceId('OTHER',sources)).toBe('OTHER');
    });
    it('keeps IDs valid with an older backend catalog',()=>{
        expect(canonicalSourceId('DYNAMICAL_HRRR18',[{source_id:'DYNAMICAL_HRRR18'}])).toBe('DYNAMICAL_HRRR18');
    });
    it('shows actual horizons and mixed cadence',()=>{
        expect(forecastHorizonLabel([0,1,2,3])).toBe('0–3 h · hourly');
        expect(forecastHorizonLabel([.25,.5,.75,1])).toBe('0.25–1 h · 15-min steps');
        expect(forecastHorizonLabel([.25,.5,1,2,84])).toBe('0.25–84 h · mixed cadence');
    });
    it('makes pressure composites available to the unified models only with every component',()=>{
        const product=definitions.find(d=>d.style==='upper_air' && d.available_for.includes('DYNAMICAL_HRRR'));
        const source={source_id:'DYNAMICAL_HRRR',variable_map:Object.fromEntries(product.fields.map(f=>[f,f]))};
        expect(productAvailableForSource({...product,data_keys:product.fields},source)).toBe(true);
        delete source.variable_map[product.fields[0]];
        expect(productAvailableForSource({...product,data_keys:product.fields},source)).toBe(false);
    });
});
