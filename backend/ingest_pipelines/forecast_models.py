"""Logical model identities and their upstream feed configurations."""
MODEL_FEEDS = {
    'hrrr': ('hrrr48','hrrr18'),
    'rrfs': ('rrfs84','rrfs_subhourly'),
    'gefs050': ('gefs050',),
    'ifs_ens': ('ifs_ens',),
    'gfs': ('gfs',),
}
MODEL_SOURCE_IDS = {'hrrr':'DYNAMICAL_HRRR','rrfs':'DYNAMICAL_RRFS'}
SOURCE_ALIASES = {
    **{f'DYNAMICAL_HRRR{h}':'DYNAMICAL_HRRR' for h in (18,48,60)},
    **{name:'DYNAMICAL_RRFS' for name in ('DYNAMICAL_RRFS18','DYNAMICAL_RRFS84','DYNAMICAL_RRFS_SUBHOURLY')},
}
