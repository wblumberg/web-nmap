import json
import unittest
from copy import deepcopy
from datetime import datetime,timezone
from uuid import uuid4

from fastapi import HTTPException
from backend.api.services.forecast_collection import expand_tasks
from backend.api.services.forecast_packages import prepare_definition
from backend.api.services.forecast_validity import validate_package


def rectangle(w=0,s=0,e=10,n=10):
    return {'type':'Polygon','coordinates':[[[w,s],[e,s],[e,n],[w,n],[w,s]]]}


def package(products=None,validation=None,thresholds=None):
    products = products or [{'id':'prob','label':'Probability','kind':'probability_area','forecast':{'probabilityLevels':[.1,.15,.3]}}]
    definition = {'id':'validity-test','title':'Validity test','definitionVersion':1,
        'regions':[{'id':'region','geometry':rectangle()}],
        'timeWindows':[{'id':'day1','startOffsetHours':0,'endOffsetHours':24}],
        'products':products,'requirements':[{'productId':p['id'],'regionIds':['region'],'timeWindowIds':['day1'],
            **({'eventThresholdValues':thresholds} if thresholds else {})} for p in products]}
    if validation is not None: definition['validation']=validation
    return {'id':str(uuid4()),'definition':definition,'tasks':expand_tasks(definition,uuid4(),datetime(2026,12,2,12,tzinfo=timezone.utc))}


def contour(value,geom=None,**props):
    return {'type':'Feature','geometry':geom or rectangle(),'properties':{'kind':'contour','value':value,'units':'%',**props}}


def response(*features,status='complete',**extra):
    return {'status':status,'notes':'','collection':{'type':'FeatureCollection','features':list(features)},'workspace':{},**extra}


def codes(report):return {i['code'] for i in report['issues']}


class SpatialValidityTests(unittest.TestCase):
    def test_nesting_requires_missing_lower_levels_and_blocks_isolated_higher_areas(self):
        pkg = package(); tid=pkg['tasks'][0]['id']
        self.assertIn('probability-nesting',codes(validate_package(pkg,{tid:response(contour(15))})))
        report = validate_package(pkg,{tid:response(contour(10,rectangle(0,0,4,4)),contour(15,rectangle(5,5,7,7)))})
        self.assertFalse(report['valid']); self.assertEqual(report['tasks'][tid]['status'],'invalid')
        self.assertIn('probability-nesting',codes(report))

    def test_nested_areas_and_touching_same_level_boundaries_pass(self):
        pkg = package();tid=pkg['tasks'][0]['id']
        report = validate_package(pkg,{tid:response(contour(10,rectangle(0,0,5,10)),contour(10,rectangle(5,0,10,10)),
            contour(15,rectangle(2,2,8,8)),contour(30,rectangle(3,3,7,7)))})
        self.assertTrue(report['valid'],report); self.assertTrue(report['complete'])

    def test_same_level_overlap_is_redundant_and_invalid(self):
        pkg=package();tid=pkg['tasks'][0]['id']
        self.assertIn('area-overlap',codes(validate_package(pkg,{tid:response(contour(10,rectangle(0,0,6,6)),contour(10,rectangle(4,4,9,9)))})))

    def test_holes_are_not_treated_as_probability_coverage(self):
        pkg=package();tid=pkg['tasks'][0]['id']; outer=rectangle()
        outer['coordinates'].append(rectangle(2,2,8,8)['coordinates'][0])
        self.assertIn('probability-nesting',codes(validate_package(pkg,{tid:response(contour(10,outer),contour(15,rectangle(3,3,4,4)))})))

    def test_invalid_self_intersection_and_range_are_reported(self):
        pkg=package();tid=pkg['tasks'][0]['id']
        for geometry in [{'type':'Polygon','coordinates':[[[0,0],[10,10],[0,10],[10,0],[0,0]]]},rectangle(180,0,181,1)]:
            self.assertIn('invalid-geometry',codes(validate_package(pkg,{tid:response(contour(10,geometry))})))
        pkg['definition']['regions'][0]['geometry']=rectangle(-170,0,170,10)
        with self.assertRaises(HTTPException):prepare_definition({'formatVersion':1,'definition':pkg['definition']})

    def test_empty_forecasts_are_not_zero_probability_and_incomplete_is_not_a_pass(self):
        pkg=package();tid=pkg['tasks'][0]['id']
        empty=validate_package(pkg,{tid:response(status='none')});self.assertTrue(empty['valid']);self.assertTrue(empty['complete'])
        unfinished=validate_package(pkg,{tid:response(contour(10),status='draft',workspace={'drawing':{'active':True}})})
        self.assertFalse(unfinished['complete']);self.assertEqual(unfinished['tasks'][tid]['status'],'pending')
        self.assertIn('empty-response-has-features',codes(validate_package(pkg,{tid:response(contour(10),status='none')})))
        self.assertIn('missing-forecast-area',codes(validate_package(pkg,{tid:response(notes='Not an area forecast')})))

    def test_hazards_are_not_automatically_exclusive(self):
        pkg=package([{'id':pid,'kind':'probability_area','label':pid,'forecast':{'probabilityLevels':[.1]}} for pid in ('hail','tornado')])
        self.assertTrue(validate_package(pkg,{t['id']:response(contour(10)) for t in pkg['tasks']})['valid'])

    def test_threshold_monotonicity_and_time_scoping(self):
        product={'id':'snow','label':'Snow','kind':'probability_area','event':{'comparison':'greater_than_or_equal'},'forecast':{'probabilityLevels':[.1]}}
        pkg=package([product],thresholds=[6,12]);a,b=pkg['tasks']
        values={a['id']:response(contour(10,rectangle(0,0,4,4))),b['id']:response(contour(10,rectangle(5,5,7,7)))}
        self.assertIn('threshold-monotonicity',codes(validate_package(pkg,values)))
        b.update(validStart='2026-12-03T12:00:00Z',validEnd='2026-12-04T12:00:00Z')
        self.assertNotIn('threshold-monotonicity',codes(validate_package(pkg,values)))

    def test_front_overlap_crossing_and_shared_endpoints(self):
        pkg=package([{'id':'fronts','label':'Fronts','kind':'line_analysis'}]);tid=pkg['tasks'][0]['id']
        def line(kind,points):return {'type':'Feature','properties':{'kind':'front','frontType':kind},'geometry':{'type':'LineString','coordinates':points}}
        cold=line('cold',[[0,0],[5,5]])
        for warm in (line('warm',[[2,2],[7,7]]),line('warm',[[0,5],[5,0]])):
            self.assertIn('front-conflict',codes(validate_package(pkg,{tid:response(cold,warm)})))
        warm=line('warm',[[5,5],[8,5]])
        self.assertTrue(validate_package(pkg,{tid:response(cold,warm)})['valid'])
        other=deepcopy(pkg['tasks'][0]);other['id']='other';other.update(validStart='2026-12-03T12:00:00Z',validEnd='2026-12-04T12:00:00Z')
        pkg['tasks'].append(other)
        self.assertTrue(validate_package(pkg,{tid:response(cold),other['id']:response(line('warm',[[0,5],[5,0]]))})['valid'])

    def test_category_partitions_require_no_overlap_and_complete_coverage(self):
        product={'id':'ptype','label':'Type','kind':'category_area','forecast':{'categories':[{'id':'rain'},{'id':'snow'}],'exhaustive':True}}
        pkg=package([product]);tid=pkg['tasks'][0]['id']
        rain=contour('rain',rectangle(0,0,5,10),levelId='rain');snow=contour('snow',rectangle(5,0,10,10),levelId='snow')
        self.assertTrue(validate_package(pkg,{tid:response(rain,snow)})['valid'])
        self.assertIn('category-gap',codes(validate_package(pkg,{tid:response(rain)})))
        self.assertIn('area-overlap',codes(validate_package(pkg,{tid:response(rain,contour('snow',levelId='snow'))})))
        product['forecast']['outsideCategory']='snow'
        self.assertTrue(validate_package(pkg,{tid:response(rain)})['valid'])


def event_package(joint=False,representation='probability_zones',levels=None):
    if not joint:
        space={'id':'ptype','outcomes':['rain_only','snow_only'],'events':[{'id':'rain','outcomes':['rain_only']},{'id':'snow','outcomes':['snow_only']}],
            'forecasts':[{'productId':'rain','eventId':'rain'},{'productId':'snow','eventId':'snow'}]}
    else:
        space={'id':'joint','outcomes':['a_only','b_only','both','neither'],
            'events':[{'id':'a','outcomes':['a_only','both']},{'id':'b','outcomes':['b_only','both']},
                {'id':'ab','allOf':['a','b']},{'id':'not_a','not':'a'},{'id':'either','anyOf':['a','b']}],
            'forecasts':[{'productId':'a','eventId':'a'},{'productId':'b','eventId':'b'},
                {'productId':'ab','eventId':'ab'},{'productId':'a_given_b','eventId':'a','givenEventId':'b'}]}
    products=[{'id':m['productId'],'kind':'probability_area','label':m['productId'],
        'forecast':{'representation':representation,'probabilityLevels':levels or [0,.1,.2,.3,.4,.5,.6,.7,.8,.9,1],
                     **({'outsideProbability':0} if representation=='probability_zones' else {})}} for m in space['forecasts']]
    return package(products,{'version':1,'eventSpaces':[space]})


class EventProbabilityTests(unittest.TestCase):
    def values(self,pkg,values):return {t['id']:response(contour(v*100)) for t,v in zip(pkg['tasks'],values)}

    def test_exclusive_exhaustive_probabilities_sum_to_one(self):
        pkg=event_package()
        self.assertTrue(validate_package(pkg,self.values(pkg,[.6,.4]))['valid'])
        for values in ([.6,.6],[.2,.2]):
            self.assertIn('event-space-incoherent',codes(validate_package(pkg,self.values(pkg,values))))

    def test_joint_and_conditional_probabilities_obey_a_common_distribution(self):
        pkg=event_package(joint=True)
        self.assertTrue(validate_package(pkg,self.values(pkg,[.6,.5,.4,.8]))['valid'])
        for values in ([.6,.5,.7,.8],[.6,.5,.4,.6],[.6,0,0,.8]):
            self.assertIn('event-space-incoherent',codes(validate_package(pkg,self.values(pkg,values))))

    def test_isopleths_are_bounds_not_point_estimates(self):
        pkg=event_package(representation='cumulative_probability_isopleths',levels=[.3,.6,.9])
        # Both fields imply [.3,.6): their lower bounds sum to .6, yet a .5/.5 distribution exists.
        self.assertTrue(validate_package(pkg,self.values(pkg,[.3,.3]))['valid'])
        missing={t['id']:response(status='none') for t in pkg['tasks']}
        self.assertIn('event-space-incoherent',codes(validate_package(pkg,missing)))
        # Two probabilities each strictly below .5 cannot sum to one.
        pkg=event_package(representation='cumulative_probability_isopleths',levels=[.5])
        self.assertIn('event-space-incoherent',codes(validate_package(pkg,{t['id']:response(status='none') for t in pkg['tasks']})))

    def test_incomplete_related_events_are_pending_not_silently_ignored(self):
        pkg=event_package();data=self.values(pkg,[.6,.4]);data[pkg['tasks'][1]['id']]['status']='draft'
        report=validate_package(pkg,data)
        self.assertFalse(report['complete']);self.assertIn('event-space-incomplete',codes(report))

    def test_joint_feasibility_is_checked_in_each_spatial_cell(self):
        pkg=event_package();data=self.values(pkg,[.6,.4]);data[pkg['tasks'][1]['id']]=response(contour(40,rectangle(0,0,5,10)))
        self.assertIn('event-space-incoherent',codes(validate_package(pkg,data)))
        # Clipping may return a polygon plus a boundary-only fragment. The
        # polygon boundary must still split the domain for feasibility checks.
        multi={'type':'MultiPolygon','coordinates':[rectangle(0,0,5,10)['coordinates'],rectangle(10,2,12,4)['coordinates']]}
        data=self.values(pkg,[.6,.4]);data[pkg['tasks'][0]['id']]=response(contour(60,multi))
        self.assertIn('event-space-incoherent',codes(validate_package(pkg,data)))

    def test_schema_rejects_cycles_unknown_events_and_unmatched_time_contexts(self):
        pkg=event_package(joint=True)
        doc={'formatVersion':1,'definition':pkg['definition']}
        prepare_definition(doc)
        bad=deepcopy(doc);bad['definition']['validation']['eventSpaces'][0]['events'][0]={'id':'a','not':'a'}
        with self.assertRaises(HTTPException):prepare_definition(bad)
        bad=deepcopy(doc);bad['definition']['validation']['eventSpaces'][0]['forecasts'][0]['eventId']='unknown'
        with self.assertRaises(HTTPException):prepare_definition(bad)
        bad=deepcopy(doc);bad['definition']['requirements'][0]['regionIds']=[]
        with self.assertRaises(HTTPException):prepare_definition(bad)
        bad=deepcopy(doc);bad['definition']['validation']['inventedRule']=True
        with self.assertRaises(HTTPException):prepare_definition(bad)
