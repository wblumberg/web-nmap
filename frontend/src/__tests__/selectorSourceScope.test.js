import {it,expect} from 'vitest';
import {productSourceScope} from '../domain/productAvailability.js';
it('keeps GOES sibling channels visible when editing while retaining satellite and sector',()=>{
 const source=(source_id,source_group,region)=>({source_id,source_group,regions:[region]});
 const sources=[source('east08','GOES-E','CONUS'),source('east13','GOES-E','CONUS'),
  source('eastfull','GOES-E','FDISK'),source('west13','GOES-W','CONUS')];
 expect(productSourceScope('east08',sources)).toEqual(['east08','east13']);
 expect(productSourceScope('east13',sources)).toEqual(['east08','east13']);
 expect(productSourceScope('west13',sources)).toEqual(['west13']);
});
it('preserves exact source selection for models and unknown sources',()=>{
 expect(productSourceScope('HRRR',[{source_id:'HRRR',source_group:'models'},{source_id:'RRFS',source_group:'models'}])).toEqual(['HRRR']);
 expect(productSourceScope('missing',[])).toEqual(['missing']);
});
