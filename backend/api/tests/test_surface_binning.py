from datetime import datetime, timezone
import pytest
from backend.ingest_pipelines.observations.surface.binning import nominal_time, bin_rows
from backend.ingest_pipelines.observations.surface.run import build_parser

def dt(value):
    return datetime.fromisoformat(value.replace('Z','+00:00'))
def row(time, source='SAO'):
    return {'source_id':source,'station_id':'KOUN','valid_time':dt(time),'lat':35,'lon':-97,
            'properties':{'raw_report':'METAR KOUN','received_at':'2026-12-02T12:00:00+00:00','correction_revision':0}}

@pytest.mark.parametrize('minutes,observed,expected',[
 (60,'2026-12-02T11:53:00Z','2026-12-02T12:00:00Z'),
 (60,'2026-12-02T11:30:00Z','2026-12-02T12:00:00Z'),
 (20,'2026-12-02T11:29:00Z','2026-12-02T11:20:00Z'),
 (20,'2026-12-02T11:30:00Z','2026-12-02T11:40:00Z'),
 (5,'2026-12-31T23:59:00Z','2027-01-01T00:00:00Z'),
 (10,'2026-12-02T07:53:00-04:00','2026-12-02T11:50:00Z')])
def test_rounding(minutes,observed,expected):
    assert nominal_time(dt(observed),minutes)==dt(expected)

def test_originals_and_replays_are_preserved():
    original=row('2026-12-02T11:53:00Z')
    binned=bin_rows([original],60)[0]
    assert original['valid_time'].minute==53
    assert binned['valid_time']==dt('2026-12-02T12:00:00Z')
    assert binned['properties']['observation_time']==original['valid_time'].isoformat()
    assert binned==bin_rows([original],60)[0]
    assert len(binned['properties']['bin_reports'])==1

def test_window_is_applied_before_rounding_and_shef_is_untouched():
    rows=[row('2026-12-02T10:59:00Z'),row('2026-12-02T11:00:00Z'),
          row('2026-12-02T12:15:00Z'),row('2026-12-02T12:16:00Z')]
    result=bin_rows(rows,60,reference=dt('2026-12-02T12:00:00Z'),max_age_hours=1)
    assert len(result)==2
    shef=row('2026-12-02T11:53:00Z','SHEF')
    assert bin_rows([shef],60)[0] is shef

def test_cli_defaults_are_opt_in():
    args=build_parser().parse_args(['ingest','--type','metar','report.wmo'])
    assert args.bin_minutes is None
    assert build_parser().parse_args(['archives','--bin-minutes','20']).bin_minutes==20
