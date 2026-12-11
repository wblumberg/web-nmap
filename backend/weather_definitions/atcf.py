"""Track feed identities shared by ingestion, discovery and API filters."""
import re

NHC_SOURCE = 'ATCF_TRACKS'
TRACKER_SOURCE = 'ENSEMBLE_TRACKER'
FAMILIES = {
    'gefs': 'GEFS', 'cmce': 'Canadian Ensemble', 'fens': 'FNMOC Ensemble',
    'gfs': 'GFS', 'aigefs': 'AIGEFS', 'aigfs': 'AIGFS', 'hgefs': 'HGEFS',
    'hafs': 'HAFS', 'other': 'Other guidance',
}
MEANS = {'AEMN': 'gefs', 'CEMN': 'cmce', 'NEMN': 'fens', 'AIMN': 'aigefs', 'AHMN': 'hgefs'}
CONTROLS = {'AC00': 'gefs', 'CC00': 'cmce', 'NC00': 'fens', 'A000': 'aigefs'}


def track_snapshot_id(origin):
    """Compact/extended AI track files describe the same file snapshot."""
    return re.sub(r'/(a\d{3}|agfs)p(\.t\d{2}z\.cyclone\.trackatcfunix)$', r'/\1\2', origin) if origin else None


def technique_info(code, family=None, labels=None):
    code = code.upper()
    role, member = 'deterministic', None
    inferred = MEANS.get(code) or CONTROLS.get(code)
    if code in MEANS:
        role = 'mean'
    elif code in CONTROLS:
        role, member = 'control', 0
    elif re.fullmatch(r'[ACN]P\d{2}', code):
        inferred = {'A': 'gefs', 'C': 'cmce', 'N': 'fens'}[code[0]]
        role, member = 'perturbed', int(code[2:])
    elif re.fullmatch(r'A0\d{2}', code):
        inferred, role, member = 'aigefs', 'perturbed', int(code[1:])
    elif code in {'BEST', 'CARQ', 'WRNG'}:
        role = 'analysis'
    elif code.startswith(('HAF', 'HFA', 'HFB', 'HFS')):
        inferred = 'hafs'
    elif code in {'AVNO', 'AVNI', 'AVN2', 'AVNX', 'AGFS'}:
        inferred = 'aigfs' if code == 'AGFS' else 'gfs'
    label = (labels or {}).get(code)
    if not label:
        label = {'OFCL': 'NHC official forecast', 'BEST': 'Best track',
                 'CARQ': 'Analysis', 'WRNG': 'Warning position'}.get(code)
    family = family or inferred or 'other'
    if not label:
        label = f'{FAMILIES.get(family, family)} {role}'
        if member is not None:
            label += f' {member:02d}'
        if family == 'other':
            label = code
    return {'family': family, 'role': role, 'member': member, 'technique_label': label}


def parse_techniques(text):
    labels = {}
    for line in text.splitlines():
        match = re.match(r'^\s*\d+\s+(\w+)(?:\s+\d+){6}\s+(.+?)\s*$', line)
        if match:
            labels[match[1]] = match[2]
    return labels
