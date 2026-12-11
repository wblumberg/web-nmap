"""SPC-published REFS postprocessing; native percent values on their own grid."""
from datetime import datetime

GUIDANCE = {
    'grefs-4hr': {'hours': 4, 'fields': ('hail_prob', 'tor_prob', 'wind_prob')},
    'grefs-24hr': {'hours': 24, 'fields': ('hail_prob', 'tor_prob', 'wind_prob')},
    'refsct-1hr': {'hours': 1, 'fields': ('thunder_prob',)},
    'refsct-4hr': {'hours': 4, 'fields': ('thunder_prob',)},
}


def expected_leads(family, cycle):
    date = datetime.strptime(cycle, '%Y%m%d%H')
    if family == 'grefs-24hr':
        # Both native valid times are 12 UTC on the following two days.
        # In particular, an 18Z initialization starts at F18, not F24.
        return [36 - date.hour, 60 - date.hour]
    return list(range(GUIDANCE[family]['hours'], 61))


def dataset_id(family):
    return 'spc-guidance-' + family
