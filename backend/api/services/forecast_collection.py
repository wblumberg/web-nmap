"""Collection contracts and task expansion; no meteorological validation or scoring."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from itertools import product
import hashlib
import json
import math
import re
from uuid import uuid5

from fastapi import HTTPException
from .forecast_regions import resolve_boundary

KINDS = {'probability_area', 'category_area', 'timed_line', 'line_analysis', 'discussion'}
MAX_TASKS = 1000


def invalid(message):
    raise HTTPException(422, message)


def identifier(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,99}', value):
        invalid('IDs must be 1–100 letters, digits, dots, underscores, or hyphens')
    return value


def timestamp(value):
    try:
        result = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if result.tzinfo is None:
            raise ValueError()
        return result.astimezone(timezone.utc)
    except (ValueError, TypeError, AttributeError):
        invalid('Times must be ISO 8601 values with a UTC offset')


def utc(value):
    return value.isoformat().replace('+00:00', 'Z')


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False)


def digest(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def indexed(items, name):
    if not isinstance(items, list) or not 1 <= len(items) <= 100:
        invalid(f'{name} must contain 1–100 entries')
    result = {}
    for item in items:
        if not isinstance(item, dict):
            invalid(f'Invalid {name} entry')
        key = identifier(item.get('id'))
        if key in result:
            invalid(f'Duplicate {name} ID: {key}')
        result[key] = item
    return result


def definition_document(document):
    if not isinstance(document, dict) or type(document.get('formatVersion')) is not int or document['formatVersion'] != 1:
        invalid('Expected a forecast definition with formatVersion: 1')
    definition = deepcopy(document.get('definition'))
    if not isinstance(definition, dict):
        invalid('Missing definition object')
    identifier(definition.get('id'))
    version = definition.get('definitionVersion')
    if isinstance(version, bool) or not isinstance(version, int) or not 1 <= version <= 2147483647:
        invalid('definitionVersion must be a positive integer')
    if not isinstance(definition.get('title'), str) or not 1 <= len(definition['title'].strip()) <= 200:
        invalid('A definition title of at most 200 characters is required')
    regions = indexed(definition.get('regions'), 'regions')
    for region in regions.values():
        if 'boundary' in region:
            if 'geometry' in region:
                invalid('Specify either a boundary reference or geometry, not both')
            try:
                region['geometry'], region['boundarySource'] = resolve_boundary(region.pop('boundary'))
            except ValueError as error:
                invalid(str(error))
        if not isinstance(region.get('geometry'), dict) or region['geometry'].get('type') not in ('Polygon', 'MultiPolygon'):
            invalid('Each region needs a GeoJSON Polygon or MultiPolygon')
    windows = indexed(definition.get('timeWindows'), 'timeWindows')
    for window in windows.values():
        offsets = [window.get('startOffsetHours'), window.get('endOffsetHours')]
        if any(isinstance(v, bool) or not isinstance(v, (int, float)) or abs(v) > 87600 or not math.isfinite(v) for v in offsets):
            invalid('Time window offsets must be finite hours within ten years of the reference time')
        if offsets[1] < offsets[0]:
            invalid('A time window cannot end before it starts')
    products = indexed(definition.get('products'), 'products')
    for item in products.values():
        if not isinstance(item.get('kind'), str) or item['kind'] not in KINDS:
            invalid('Unsupported forecast product kind')
        forecast = item.get('forecast', {})
        if not isinstance(forecast, dict) or not isinstance(item.get('event', {}), dict):
            invalid('Product forecast and event must be objects')
        if not isinstance(item.get('event', {}).get('thresholds', {}), dict):
            invalid('Event thresholds must be an object')
        if not isinstance(item.get('presentation', {}), dict):
            invalid('Product presentation must be an object')
        if not isinstance(item.get('label', item['id']), str):
            invalid('Product labels must be text')
        if item['kind'] == 'probability_area':
            levels = forecast.get('probabilityLevels')
            if (not isinstance(levels, list) or not 1 <= len(levels) <= 30
                    or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not 0 <= v <= 1 for v in levels)
                    or len(set(levels)) != len(levels)):
                invalid('Probability levels must be distinct numbers between 0 and 1')
        if item['kind'] == 'category_area':
            indexed(forecast.get('categories'), 'categories')
        if 'verticalLayers' in item:
            indexed(item['verticalLayers'], 'verticalLayers')
    requirements = definition.get('requirements')
    if not isinstance(requirements, list) or not 1 <= len(requirements) <= 100:
        invalid('Define 1–100 product requirements')
    for requirement in requirements:
        if not isinstance(requirement, dict) or not isinstance(requirement.get('productId'), str) or requirement['productId'] not in products:
            invalid('A requirement references an unknown product')
        for field, source in [('regionIds', regions), ('timeWindowIds', windows)]:
            ids = requirement.get(field)
            if not isinstance(ids, list) or not ids or any(not isinstance(v, str) or v not in source for v in ids) or len(set(ids)) != len(ids):
                invalid(f'A requirement has invalid {field}')
        thresholds = requirement.get('eventThresholdValues', [None])
        if not isinstance(thresholds, list) or not 1 <= len(thresholds) <= 100:
            invalid('Invalid eventThresholdValues')
        if any(v is not None and (isinstance(v, bool) or not isinstance(v, (str, int, float))
               or (isinstance(v, float) and not math.isfinite(v))) for v in thresholds):
            invalid('Event thresholds must be numbers or strings')
        if len({canonical(v) for v in thresholds}) != len(thresholds):
            invalid('Duplicate event threshold')
        if 'required' in requirement and not isinstance(requirement['required'], bool):
            invalid('required must be true or false')
    return {'formatVersion': 1, 'definition': definition}


def expand_tasks(definition, assignment_id, reference):
    products = {p['id']: p for p in definition['products']}
    windows = {w['id']: w for w in definition['timeWindows']}
    tasks, seen = [], set()
    for requirement in definition['requirements']:
        item = products[requirement['productId']]
        layers = item.get('verticalLayers') or [None]
        combinations = product(requirement['regionIds'], requirement['timeWindowIds'],
                               requirement.get('eventThresholdValues', [None]), layers)
        for region_id, window_id, threshold, layer in combinations:
            dimensions = {'productId': item['id'], 'regionId': region_id, 'timeWindowId': window_id,
                          'eventThreshold': threshold, 'verticalLayer': layer}
            key = canonical(dimensions)
            if key in seen:
                invalid('Requirements generate duplicate forecast tasks')
            seen.add(key)
            if len(seen) > MAX_TASKS:
                invalid(f'A forecast package may contain at most {MAX_TASKS} tasks')
            window = windows[window_id]
            try:
                start = reference + timedelta(hours=window['startOffsetHours'])
                end = reference + timedelta(hours=window['endOffsetHours'])
            except OverflowError:
                invalid('Resolved forecast time is outside the supported date range')
            tasks.append({'id': str(uuid5(assignment_id, key)), **dimensions,
                          'eventThresholdUnit': item.get('event', {}).get('thresholds', {}).get('unit'),
                          'validStart': utc(start), 'validEnd': utc(end),
                          'validAt': utc(start) if start == end else None,
                          'required': requirement.get('required', True),
                          'kind': item['kind'], 'label': item.get('label', item['id'])})
    return tasks


def normalize_responses(assignment, responses, check_collection, final=False):
    if not isinstance(responses, dict):
        invalid('responses must be an object keyed by task ID')
    task_map = {task['id']: task for task in assignment['tasks']}
    normalized = {}
    for task_id, response in responses.items():
        if task_id not in task_map or not isinstance(response, dict):
            invalid('Response references an unknown task')
        status = response.get('status', 'draft')
        if status not in ('draft', 'complete', 'none'):
            invalid('Response status must be draft, complete, or none')
        collection = deepcopy(response.get('collection', {'type':'FeatureCollection','features':[]}))
        check_collection(collection)
        notes = response.get('notes', '')
        if not isinstance(notes, str) or len(notes) > 20000:
            invalid('Response notes must be at most 20,000 characters')
        workspace = response.get('workspace', {})
        if not isinstance(workspace, dict):
            invalid('Invalid editor workspace')
        if not isinstance(workspace.get('drawing', {}), dict) or not isinstance(workspace.get('products', []), list):
            invalid('Invalid editor drawing or product list')
        task = task_map[task_id]
        for feature in collection['features']:
            feature['properties']['forecastTask'] = deepcopy(task)
        normalized[task_id] = {'status':status, 'notes':notes, 'collection':collection,
                               'workspace':deepcopy(workspace)}
        if final:
            if status == 'none' and collection['features']:
                invalid('An explicit empty response cannot contain forecast features')
            if status == 'complete' and not collection['features'] and not notes.strip():
                invalid('A completed response needs forecast features or discussion notes')
            drawing = workspace.get('drawing') or {}
            if status != 'draft' and drawing.get('active'):
                invalid('Finish or cancel the unfinished drawing before submitting')
    if final:
        missing = [t['id'] for t in task_map.values() if t['required']
                   and normalized.get(t['id'], {}).get('status') not in ('complete', 'none')]
        if missing:
            invalid({'message':'Complete each required forecast or explicitly mark it empty', 'taskIds':missing})
    return normalized
