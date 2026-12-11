"""Consolidation includes final metadata from the generic GRIB writer."""
import json
import sys
from types import SimpleNamespace

import numpy as np
import zarr

from backend.ingest_pipelines.forecasts.grib.run import convert_grib2_file_to_zarr


def test_grib_index_contains_final_attributes_and_all_variables(tmp_path, monkeypatch):
    values = np.arange(6, dtype='float32').reshape(2, 3)
    messages = [SimpleNamespace(shortName=name, units='J kg-1', data=values + i)
                for i, name in enumerate(('CAPE', 'CIN'))]
    monkeypatch.setitem(sys.modules, 'grib2io', SimpleNamespace(open=lambda _: iter(messages)))
    source = tmp_path / 'sample.grib2'
    source.write_bytes(b'fixture')
    output = tmp_path / 'sample.zarr'
    result = convert_grib2_file_to_zarr(source, output, overwrite=False,
        chunk_y=2, chunk_x=3, compressor_name='none', compression_level=0,
        include_level_in_name=False, write_lat_lon=False, stop_on_error=True)
    assert result.messages_written == 2
    index = json.loads((output / '.zmetadata').read_text())['metadata']
    assert index['.zattrs']['messages_written'] == 2
    assert index['.zattrs']['variable_count'] == 2
    group = zarr.open_consolidated(str(output), mode='r')
    for i, name in enumerate(result.variable_names):
        path = f'variables/{name}'
        assert index[f'{path}/.zarray'] == json.loads((output / path / '.zarray').read_text())
        assert index[f'{path}/.zattrs'] == json.loads((output / path / '.zattrs').read_text())
        np.testing.assert_array_equal(group[path][:], values + i)
