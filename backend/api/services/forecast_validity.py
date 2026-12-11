"""Forecast validity, not observational verification. Topology and finite event-space feasibility."""
from collections import defaultdict
from datetime import datetime, timezone
from itertools import combinations
import json
import math
import time

import numpy as np
from fastapi import HTTPException
from scipy.optimize import linprog
from shapely import STRtree
from shapely.errors import GEOSException
from shapely.geometry import shape, GeometryCollection
from shapely.ops import unary_union, polygonize
from shapely.validation import explain_validity

VERSION = 1
EPS = 1e-10  # longitude/latitude topology tolerance, not a meteorological distance
PROB_EPS = 1e-8
MAX_FEATURES = 500
MAX_VERTICES = 50000
MAX_CELLS = 2048
MAX_PATTERNS = 512


def reject(message):
    raise HTTPException(422, message)


def polygon_boundaries(geom):
    # Clipping a MultiPolygon can yield polygon + boundary-only fragments.
    # GEOS has no boundary operation for a mixed GeometryCollection.
    if geom.geom_type == 'Polygon': return [geom.boundary]
    return [boundary for part in getattr(geom,'geoms',[]) for boundary in polygon_boundaries(part)]


def region_geometry(raw):
    if raw.get('type') not in ('Polygon','MultiPolygon'):
        raise ValueError('Forecast regions must be polygons')
    polygons = [raw['coordinates']] if raw['type']=='Polygon' else raw['coordinates']
    for polygon in polygons:
        for ring in polygon:
            if len(ring)<4 or ring[0]!=ring[-1]: raise ValueError('Region polygon rings must be explicitly closed')
            if any(not -180<=p[0]<=180 or not -90<=p[1]<=90 for p in ring): raise ValueError('Regions must use longitude/latitude coordinates')
            if any(abs(a[0]-b[0])>180 for a,b in zip(ring,ring[1:])): raise ValueError('Split antimeridian-crossing regions before validation')
    geom = shape(raw)
    if geom.is_empty or not geom.is_valid or geom.area<=EPS:
        raise ValueError('Forecast regions must be valid, nonempty polygons')
    return geom


def schema(definition):
    """Compile declared atomic event spaces. Unknown declarations fail closed."""
    config = definition.get('validation', {})
    if not isinstance(config, dict) or set(config)-{'version','eventSpaces','requireWithinRegion'}:
        reject('validation supports version, eventSpaces, and requireWithinRegion only')
    if config.get('version',1) != 1 or isinstance(config.get('version'),bool):
        reject('Unsupported validation version')
    if 'requireWithinRegion' in config and not isinstance(config['requireWithinRegion'],bool):
        reject('requireWithinRegion must be true or false')
    products = {p['id']:p for p in definition['products']}
    for product in products.values():
        forecast = product.get('forecast',{})
        if product['kind'] == 'probability_area':
            representation = forecast.get('representation','cumulative_probability_isopleths')
            if representation not in ('cumulative_probability_isopleths','probability_zones'):
                reject('Probability products support cumulative_probability_isopleths or probability_zones')
            if representation == 'cumulative_probability_isopleths':
                if min(forecast['probabilityLevels'])<=0:
                    reject('Cumulative isopleth levels must be greater than zero; use probability_zones for explicit zero values')
                outside = forecast.get('outsideContours',{})
                if not isinstance(outside,dict) or outside.get('meaning','below_lowest_drawn_probability') not in (
                    'below_lowest_drawn_probability','probability_below_minimum_isopleth','probability_below_lowest_level'):
                    reject('Cumulative outsideContours must mean probability below the lowest configured level')
                if outside.get('lowerBoundInclusive',0)!=0 or outside.get('upperBoundExclusive',min(forecast['probabilityLevels']))!=min(forecast['probabilityLevels']):
                    reject('Cumulative outside bounds must be [0, lowest configured probability)')
            if representation == 'probability_zones':
                value = forecast.get('outsideProbability')
                if isinstance(value,bool) or not isinstance(value,(int,float)) or not 0 <= value <= 1:
                    reject('probability_zones requires an outsideProbability between 0 and 1')
        if product['kind'] == 'category_area':
            if forecast.get('representation','category_zones') != 'category_zones':
                reject('Category products support category_zones: disjoint category states')
            if 'exhaustive' in forecast and not isinstance(forecast['exhaustive'],bool):
                reject('forecast.exhaustive must be true or false')
            if 'outsideCategory' in forecast and forecast['outsideCategory'] not in [c['id'] for c in forecast['categories']]:
                reject('outsideCategory must reference a configured category ID')
    spaces = config.get('eventSpaces',[])
    if not isinstance(spaces,list) or len(spaces)>20:
        reject('eventSpaces must be a list of at most 20 spaces')
    compiled,space_ids = [],set()
    for space in spaces:
        if not isinstance(space,dict) or set(space)-{'id','outcomes','events','forecasts','description'}:
            reject('Invalid event space')
        sid = space.get('id')
        if not isinstance(sid,str) or not sid or sid in space_ids:
            reject('Event spaces need unique IDs')
        space_ids.add(sid)
        atoms = space.get('outcomes')
        if not isinstance(atoms,list) or not 1 <= len(atoms) <= 32 or any(not isinstance(a,str) or not a for a in atoms) or len(set(atoms)) != len(atoms):
            reject('Declare 1–32 unique atomic outcomes per event space')
        events = space.get('events')
        if not isinstance(events,list) or not 1 <= len(events) <= 64:
            reject('Declare 1–64 named events per event space')
        by_id = {}
        for event in events:
            if not isinstance(event,dict) or set(event)-{'id','outcomes','anyOf','allOf','not'}:
                reject('Events use outcomes, anyOf, allOf, or not')
            eid = event.get('id')
            if not isinstance(eid,str) or not eid or eid in by_id:
                reject('Events need unique IDs')
            if len(set(event)&{'outcomes','anyOf','allOf','not'}) != 1:
                reject('Each event needs exactly one expression')
            by_id[eid] = event
        resolved = {}
        def resolve(eid,stack=()):
            if not isinstance(eid,str) or eid not in by_id: reject('Unknown event reference')
            if eid in stack: reject('Event definitions cannot contain cycles')
            if eid in resolved: return resolved[eid]
            event = by_id[eid]
            if 'outcomes' in event:
                values = event['outcomes']
                if not isinstance(values,list) or any(not isinstance(v,str) or v not in atoms for v in values) or len(set(values)) != len(values):
                    reject('Event outcomes must reference the declared atomic outcomes')
                result = set(values)
            elif 'not' in event:
                result = set(atoms)-resolve(event['not'],(*stack,eid))
            else:
                op = 'anyOf' if 'anyOf' in event else 'allOf'
                values = event[op]
                if not isinstance(values,list) or not values: reject('Event operations need a nonempty reference list')
                groups = [resolve(v,(*stack,eid)) for v in values]
                result = set.union(*groups) if op=='anyOf' else set.intersection(*groups)
            resolved[eid] = result
            return result
        for eid in by_id: resolve(eid)
        mappings = space.get('forecasts')
        if not isinstance(mappings,list) or not 1 <= len(mappings) <= 32:
            reject('Declare 1–32 event forecast mappings')
        seen = set()
        sources = set()
        for mapping in mappings:
            if not isinstance(mapping,dict) or set(mapping)-{'productId','eventId','givenEventId','eventThreshold'}:
                reject('Invalid event forecast mapping')
            pid = mapping.get('productId')
            if not isinstance(pid,str) or pid not in products or products[pid]['kind']!='probability_area':
                reject('Event forecasts must reference probability products')
            event = mapping.get('eventId')
            if not isinstance(event,str) or event not in resolved: reject('Unknown mapped event')
            given = mapping.get('givenEventId')
            if given is not None and (not isinstance(given,str) or given not in resolved or not resolved[given]):
                reject('Conditional forecasts need a nonempty known conditioning event')
            threshold = mapping.get('eventThreshold')
            if isinstance(threshold,bool) or threshold is not None and not isinstance(threshold,(str,int,float)):
                reject('eventThreshold selectors must be numbers, strings, or null')
            key = json.dumps(mapping,sort_keys=True)
            if key in seen: reject('Duplicate event forecast mapping')
            seen.add(key)
            source = (pid,json.dumps(mapping.get('eventThreshold'),sort_keys=True))
            if source in sources: reject('Each event forecast mapping needs a distinct product/threshold')
            sources.add(source)
        compiled.append({'id':sid,'atoms':atoms,'events':resolved,'forecasts':mappings})
    return compiled


def check_task_mappings(definition,tasks):
    """Publishing must not silently omit or ambiguously match an event mapping."""
    for space in schema(definition):
        contexts = defaultdict(lambda:defaultdict(list))
        for task in tasks:
            for index,mapping in enumerate(space['forecasts']):
                if matches(task,mapping): contexts[context(task)][index].append(task)
        if not contexts: reject(f"Event space {space['id']} has no matching tasks")
        for group in contexts.values():
            if any(len(group[i]) != 1 for i in range(len(space['forecasts']))):
                reject(f"Event space {space['id']} needs exactly one task per mapping in each region/time/layer; select eventThreshold when needed")


def matches(task,mapping):
    return task['productId']==mapping['productId'] and ('eventThreshold' not in mapping or task.get('eventThreshold')==mapping['eventThreshold'])


def context(task):
    return (task['regionId'],task['validStart'],task['validEnd'],json.dumps(task.get('verticalLayer'),sort_keys=True))


def temporal_overlap(a,b):
    sa,ea = (datetime.fromisoformat(a[k].replace('Z','+00:00')) for k in ('validStart','validEnd'))
    sb,eb = (datetime.fromisoformat(b[k].replace('Z','+00:00')) for k in ('validStart','validEnd'))
    if sa==ea: return sa==sb if sb==eb else sb<=sa<eb
    if sb==eb: return sa<=sb<ea
    return max(sa,sb)<min(ea,eb)


def validate_package(assignment,responses):
    started = time.monotonic()
    tasks = {t['id']:t for t in assignment['tasks']}
    products = {p['id']:p for p in assignment['definition']['products']}
    issues,areas,fronts = [],{},[]
    rules = assignment['definition'].get('validation',{})
    def issue(code,message,ids,features=(),severity='error'):
        if len(issues)<100:
            issues.append({'code':code,'message':message,'taskIds':list(dict.fromkeys(ids)),
                'featureIds':list(features),'severity':severity})
    def budget():
        if time.monotonic()-started>10: raise ValueError('Validation exceeded its time budget; simplify the forecast geometry')
    def relevant(geom,task):
        if rules.get('requireWithinRegion') and geom.difference(regions[task['regionId']]).area>EPS:
            issue('outside-region','Forecast area extends outside its assigned region',[task['id']])
    try:
        spaces = schema(assignment['definition'])
        regions = {}
        for region in assignment['definition']['regions']:
            geom = region_geometry(region['geometry'])
            regions[region['id']] = geom
        count,vertices = 0,0
        def coords(value):
            nonlocal vertices
            if isinstance(value,list) and value and isinstance(value[0],(int,float)):
                vertices += 1
                if len(value)<2 or not -180<=value[0]<=180 or not -90<=value[1]<=90: raise ValueError('Coordinates must be longitude/latitude')
            elif isinstance(value,list):
                for child in value: coords(child)
        for tid,task in tasks.items():
            budget()
            response = responses.get(tid,{})
            if response.get('status')=='none' and response.get('collection',{}).get('features'):
                issue('empty-response-has-features','An explicit empty forecast cannot contain features',[tid])
            if response.get('workspace',{}).get('drawing',{}).get('active'):
                issue('unfinished-drawing','Finish or cancel the unfinished drawing',[tid],
                    severity='error' if response.get('status') in ('complete','none') else 'pending')
            product = products[task['productId']]
            levels = defaultdict(list)
            for index,feature in enumerate(response.get('collection',{}).get('features',[])):
                count += 1
                if count>MAX_FEATURES: raise ValueError(f'At most {MAX_FEATURES} features can be validated per package')
                raw = feature.get('geometry',{})
                try:
                    coords(raw.get('coordinates'))
                    if vertices>MAX_VERTICES: raise ValueError(f'At most {MAX_VERTICES} vertices can be validated per package')
                    rings = raw.get('coordinates',[]) if raw.get('type')=='Polygon' else [r for p in raw.get('coordinates',[]) for r in p] if raw.get('type')=='MultiPolygon' else []
                    if any(len(r)<4 or r[0]!=r[-1] for r in rings): raise ValueError('Polygon rings must contain at least four coordinates and be explicitly closed')
                    geom = shape(raw)
                    if geom.is_empty or not geom.is_valid: raise ValueError(explain_validity(geom))
                    # Planar topology cannot interpret antimeridian-crossing edges safely.
                    def dateline(value):
                        if isinstance(value,list) and value and isinstance(value[0],list) and value[0] and isinstance(value[0][0],(int,float)):
                            return any(abs(a[0]-b[0])>180 for a,b in zip(value,value[1:]))
                        return isinstance(value,list) and any(dateline(v) for v in value)
                    if dateline(raw.get('coordinates')): raise ValueError('Split antimeridian-crossing geometry before validation')
                except (ValueError,TypeError,KeyError,GEOSException) as error:
                    issue('invalid-geometry',f"{task['label']}: {error}",[tid],[index]); continue
                props = feature.get('properties',{})
                if props.get('kind')=='front':
                    if geom.geom_type not in ('LineString','MultiLineString') or geom.length<=EPS:
                        issue('invalid-front','A front must be a nonempty line',[tid],[index])
                    elif props.get('frontType') in ('cold','warm'): fronts.append((task,index,props['frontType'],geom))
                if props.get('kind')!='contour' or task['kind'] not in ('probability_area','category_area'): continue
                if geom.geom_type not in ('Polygon','MultiPolygon') or geom.area<=EPS:
                    issue('invalid-area','A forecast contour must have positive polygon area',[tid],[index]); continue
                relevant(geom,task)
                forecast = product.get('forecast',{})
                if task['kind']=='probability_area':
                    value = props.get('value')
                    units = props.get('units','%')
                    if isinstance(value,bool) or not isinstance(value,(int,float)) or units not in ('%','fraction') or abs(value)>100 or not math.isfinite(value):
                        issue('invalid-probability','Contour probabilities need a finite value with % or fraction units',[tid],[index]); continue
                    value = value/100 if units=='%' else value
                    known = next((p for p in forecast['probabilityLevels'] if abs(value-p)<PROB_EPS),None)
                    if not 0<=value<=1 or known is None:
                        issue('invalid-probability','Contour probability is not a configured level between 0 and 100%', [tid],[index]); continue
                    value = known
                else:
                    categories = forecast['categories']
                    value = props.get('levelId')
                    if value not in [c['id'] for c in categories]:
                        candidates = [c['id'] for c in categories if props.get('value')==c.get('value',c['id'])]
                        value = candidates[0] if len(candidates)==1 else None
                    if value is None: issue('unknown-category','Contour category is not configured',[tid],[index]); continue
                levels[value].append((geom,index))
            areas[tid] = {level:unary_union([g for g,_ in members]) for level,members in levels.items()}
            is_zones = product.get('forecast',{}).get('representation')=='probability_zones'
            entries = [(level,g,index) for level,members in levels.items() for g,index in members]
            if entries:
                tree = STRtree([g for _,g,_ in entries])
                for i,(level,geom,index) in enumerate(entries):
                    for j in tree.query(geom,predicate='intersects'):
                        if j<=i: continue
                        other,other_geom,other_index = entries[j]
                        if (level==other or task['kind']=='category_area' or is_zones) and geom.intersection(other_geom).area>EPS:
                            issue('area-overlap','Same-probability or mutually exclusive forecast areas overlap',[tid],[index,other_index])
                    budget()
            if task['kind']=='probability_area' and not is_zones:
                for level,geom in areas[tid].items():
                    for lower in product['forecast']['probabilityLevels']:
                        if lower>=level: continue
                        outer = areas[tid].get(lower,GeometryCollection())
                        if geom.difference(outer).area>EPS:
                            issue('probability-nesting',f"{task['label']}: {level*100:g}% must lie within the union of all {lower*100:g}% areas",[tid])
            if tid in responses and task['kind']=='category_area' and product.get('forecast',{}).get('exhaustive') and not product['forecast'].get('outsideCategory'):
                covered = unary_union(list(areas[tid].values()))
                if regions[task['regionId']].difference(covered).area>EPS:
                    issue('category-gap','Mutually exclusive categories do not cover the full forecast region',[tid])
            if response.get('status')=='complete':
                if task['kind'] in ('probability_area','category_area') and not areas[tid]:
                    issue('missing-forecast-area','A completed area forecast needs a configured contour; use None for an explicit empty forecast',[tid])
                if task['kind'] in ('line_analysis','timed_line') and not any(f.get('properties',{}).get('kind')=='front' for f in response.get('collection',{}).get('features',[])):
                    issue('missing-forecast-line','A completed line forecast needs a front/line feature',[tid])
        # Cold/warm fronts may share endpoints, but cannot coincide or cross in their interiors.
        for first,second in combinations(fronts,2):
            a,ai,ak,ag = first; b,bi,bk,bg = second
            if ak==bk or a.get('verticalLayer')!=b.get('verticalLayer') or not temporal_overlap(a,b): continue
            budget()
            crossing = ag.intersection(bg)
            if crossing.is_empty: continue
            common_ends = ag.boundary.intersection(bg.boundary)
            if crossing.length>EPS or not crossing.difference(common_ends).is_empty:
                issue('front-conflict','Cold and warm fronts overlap or cross; only shared endpoints are allowed',[a['id'],b['id']],[ai,bi])
        # Exceedance probabilities must not increase as the physical threshold grows.
        groups = defaultdict(list)
        for task in tasks.values():
            product = products[task['productId']]
            if task['kind']=='probability_area' and isinstance(task.get('eventThreshold'),(int,float)):
                groups[(task['productId'],*context(task))].append(task)
        for group in groups.values():
            comparison = products[group[0]['productId']].get('event',{}).get('comparison')
            if comparison not in ('greater_than','greater_than_or_equal','less_than','less_than_or_equal'): continue
            for a,b in combinations(sorted(group,key=lambda t:t['eventThreshold']),2):
                if not all(t['id'] in responses for t in (a,b)): continue
                outer,inner = (a,b) if comparison.startswith('greater') else (b,a)
                product = products[a['productId']]
                if product.get('forecast',{}).get('representation')=='probability_zones':
                    region = regions[a['regionId']]
                    boundaries = [region.boundary]+[line for t in (a,b) for g in areas[t['id']].values() for line in polygon_boundaries(g.intersection(region))]
                    cells = list(polygonize(unary_union(boundaries)))
                    if len(cells)>MAX_CELLS: raise ValueError('Too many threshold-comparison cells; simplify contours')
                    for cell in cells:
                        budget(); point = cell.representative_point()
                        if cell.area<=EPS or not region.covers(point): continue
                        values = [max((p for p,g in areas[t['id']].items() if g.covers(point)),
                            default=product['forecast']['outsideProbability']) for t in (outer,inner)]
                        if values[1]>values[0]+PROB_EPS:
                            issue('threshold-monotonicity','Higher exceedance thresholds cannot have greater probability at the same place/time',[a['id'],b['id']]); break
                    continue
                for level in product['forecast']['probabilityLevels']:
                    outside = areas[inner['id']].get(level,GeometryCollection()).difference(areas[outer['id']].get(level,GeometryCollection()))
                    if outside.area>EPS:
                        issue('threshold-monotonicity','Higher exceedance thresholds cannot have greater probability at the same place/time',[a['id'],b['id']])
        _event_spaces(spaces,tasks,products,responses,areas,regions,issue,budget)
    except (ValueError,GEOSException,HTTPException,KeyError,TypeError,OverflowError) as error:
        message = str(error.detail) if isinstance(error,HTTPException) else str(error)
        issue('validation-unavailable',message,list(tasks))
    complete = all(responses.get(tid,{}).get('status') in ('complete','none') and not responses.get(tid,{}).get('workspace',{}).get('drawing',{}).get('active') for tid,t in tasks.items() if t.get('required',True))
    pending = any(i['severity']=='pending' for i in issues)
    errors = [i for i in issues if i['severity']=='error']
    statuses = {}
    for tid in tasks:
        related = [i for i in issues if tid in i['taskIds']]
        status = 'invalid' if any(i['severity']=='error' for i in related) else 'pending' if any(i['severity']=='pending' for i in related) or responses.get(tid,{}).get('status') not in ('complete','none') else 'valid'
        statuses[tid] = {'status':status,'issues':related}
    return {'version':VERSION,'valid':not errors,'complete':complete and not pending,'issues':issues,'tasks':statuses,
        'checkedAt':datetime.now(timezone.utc).isoformat(),'verificationPerformed':False,
        'eventSpacesChecked':[s['id'] for s in spaces] if 'spaces' in locals() else [],
        'probabilityInterpretation':'interval_feasibility_for_isopleths; exact_for_probability_zones',
        'undeclaredEventRelationships':'not assessed'}


def _event_spaces(spaces,tasks,products,responses,areas,regions,issue,budget):
    for space in spaces:
        groups = defaultdict(lambda:defaultdict(list))
        for task in tasks.values():
            for index,mapping in enumerate(space['forecasts']):
                if matches(task,mapping): groups[context(task)][index].append(task)
        if not groups:
            issue('event-space-task-missing',f"Event space {space['id']} has no forecast tasks",list(tasks)); continue
        for ctx,group in groups.items():
            involved = [t['id'] for values in group.values() for t in values]
            if any(len(group[i])!=1 for i in range(len(space['forecasts']))):
                issue('event-space-task-ambiguous',f"Event space {space['id']} needs exactly one task per mapping and context",involved); continue
            ordered = [group[i][0] for i in range(len(space['forecasts']))]
            if any(responses.get(t['id'],{}).get('status') not in ('complete','none') for t in ordered):
                issue('event-space-incomplete',f"Complete all forecasts in event space {space['id']} to assess probability coherence",involved,severity='pending'); continue
            region = regions[ctx[0]]
            boundaries = [region.boundary]
            for task in ordered:
                boundaries.extend(line for g in areas[task['id']].values() for line in polygon_boundaries(g.intersection(region)))
            cells = list(polygonize(unary_union(boundaries)))
            if len(cells)>MAX_CELLS: raise ValueError('Event-space geometry generates too many spatial cells; simplify contours')
            cache = {}
            for cell in cells:
                budget()
                if cell.area<=EPS or not region.covers(cell.representative_point()): continue
                point = cell.representative_point()
                bounds = []
                for task in ordered:
                    product = products[task['productId']]
                    forecast = product['forecast']
                    values = [p for p,g in areas[task['id']].items() if g.covers(point)]
                    if forecast.get('representation')=='probability_zones':
                        value = max(values) if values else forecast['outsideProbability']
                        bounds.append((value,value,False))
                    else:
                        lower = max(values) if values else 0
                        upper = min((p for p in forecast['probabilityLevels'] if p>lower),default=1)
                        bounds.append((lower,upper,upper<1 or lower<1 and 1 in forecast['probabilityLevels']))
                key = tuple(bounds)
                if key not in cache:
                    if len(cache)>=MAX_PATTERNS: raise ValueError('Too many event probability patterns; simplify contours')
                    cache[key] = _feasible(space,bounds)
                feasible = cache[key]
                if feasible is None: raise ValueError('Probability coherence solver could not complete; no validation pass was issued')
                if not feasible:
                    issue('event-space-incoherent',f"{space['id']}: probabilities cannot form a coherent exclusive/exhaustive distribution near ({point.x:.3f}, {point.y:.3f})",involved)
                    break


def _feasible(space,bounds):
    """One nonnegative mass per atomic outcome, summing to one. Conditional bounds are linear ratios."""
    n = len(space['atoms']); rows,limits = [],[]
    strict = False
    for mapping,(lower,upper,upper_open) in zip(space['forecasts'],bounds):
        event = space['events'][mapping['eventId']]
        given = space['events'][mapping['givenEventId']] if mapping.get('givenEventId') else set(space['atoms'])
        event = event & given
        e = np.array([float(a in event) for a in space['atoms']])
        g = np.array([float(a in given) for a in space['atoms']])
        # Extra variable is a common positive margin for strict upper bounds and P(given)>0.
        rows.append([*(lower*g-e),0]); limits.append(0)
        rows.append([*(e-upper*g),1 if upper_open else 0]); limits.append(0)
        if mapping.get('givenEventId'):
            rows.append([*(-g),1]); limits.append(0); strict = True
        strict |= upper_open
    result = linprog([*([0.0]*n),-1.0],A_ub=rows,b_ub=limits,A_eq=[[*([1.0]*n),0]],b_eq=[1.0],
        bounds=[(0,1)]*n+[(0,1)],method='highs',options={'time_limit':1,'maxiter':1000,'primal_feasibility_tolerance':1e-9})
    if result.status==2: return False
    if not result.success: return None
    return not strict or result.x[-1]>PROB_EPS
