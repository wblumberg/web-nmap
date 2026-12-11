"""Station metadata validation, explicit corrections and atomic publication."""
import csv
import json
import sys

import pytest

from tools.assets.build_surface_stations import convert, convert_airports, convert_ndbc, main


def station(**changes):
    return dict(dict(id='K1GN', icaoId='K1GN', lat=48.12, lon=-101.96, elev=644), **changes)


@pytest.mark.parametrize('bad', [station(lat=-99.99), station(lon=181),
    station(elev=None), station(elev=9999), station(lat=float('nan'))])
def test_invalid_source_entries_do_not_supply_fake_positions_or_heights(bad):
    rows, skipped = convert([station(), dict(bad, id='INVALID', icaoId='INVALID')])
    assert rows == [('K1GN', 48.12, -101.96, 644)]
    assert skipped == 1


def test_schema_change_does_not_replace_published_table(tmp_path, monkeypatch):
    source, output = tmp_path/'source.json', tmp_path/'stations.csv'
    source.write_text(json.dumps([{'new_schema': 1}]))
    output.write_text('existing station table')
    monkeypatch.setattr(sys, 'argv', ['builder', '--source', str(source), '--output', str(output)])
    with pytest.raises(ValueError, match='schema'):
        main()
    assert output.read_text() == 'existing station table'


def test_maintained_corrections_survive_regeneration(tmp_path, monkeypatch):
    source, output, overrides = tmp_path/'source.json', tmp_path/'stations.csv', tmp_path/'overrides.csv'
    source.write_text(json.dumps([station(lat=1, lon=2)]))
    overrides.write_text('station_id,latitude,longitude,elevation\nK1GN,48.12,-101.96,644\nPFSV,66.01717,-149.05436,93\n')
    monkeypatch.setattr(sys, 'argv', ['builder', '--source', str(source), '--no-ndbc', '--no-airports', '--output', str(output), '--overrides', str(overrides)])
    main()
    with output.open() as stream:
        rows = {row['station_id']: row for row in csv.DictReader(stream)}
    assert set(rows) == {'K1GN', 'PFSV'}
    assert float(rows['K1GN']['latitude']) == 48.12
    assert output.stat().st_mode & 0o777 == 0o644


def test_ndbc_coordinates_and_unknown_elevation_are_preserved():
    rows, skipped = convert_ndbc(b'''<stations>
      <station id="skxa2" lat="59.448" lon="-135.326" elev="4.6"/>
      <station id="nkla2" lat="52.972" lon="-168.855"/>
      <station id="invalid" lat="999" lon="0" elev="0"/>
    </stations>''')
    assert rows == [('NKLA2', 52.972, -168.855, None), ('SKXA2', 59.448, -135.326, 4.6)]
    assert skipped == 1


def test_combined_table_remains_compatible_with_surface_loader(tmp_path, monkeypatch):
    from backend.ingest_pipelines.common.decoders.surface import load_stations
    source, ndbc, output, overrides = [tmp_path/name for name in ('awc.json', 'ndbc.xml', 'stations.csv', 'overrides.csv')]
    source.write_text(json.dumps([station(), station(id='NKLA2', icaoId='NKLA2', lat=1, lon=1, elev=0)]))
    ndbc.write_text('<stations><station id="nkla2" lat="52.972" lon="-168.855"/></stations>')
    overrides.write_text('station_id,latitude,longitude,elevation\nK1GN,48.12,-101.96,644\n')
    monkeypatch.setattr(sys, 'argv', ['builder', '--source', str(source), '--no-airports', '--ndbc-source', str(ndbc),
                                    '--output', str(output), '--overrides', str(overrides)])
    main()
    stations = load_stations(output)
    assert stations['K1GN'].altitude == 644
    assert stations['NKLA2'].latitude == 52.972
    assert stations['NKLA2'].altitude is None


def test_bad_marine_listing_does_not_replace_existing_csv(tmp_path, monkeypatch):
    source, ndbc, output = tmp_path/'awc.json', tmp_path/'ndbc.xml', tmp_path/'stations.csv'
    source.write_text(json.dumps([station()]))
    ndbc.write_text('<wrong-schema/>')
    output.write_text('existing station table')
    monkeypatch.setattr(sys, 'argv', ['builder', '--source', str(source), '--no-airports', '--ndbc-source', str(ndbc), '--output', str(output)])
    with pytest.raises(ValueError, match='NDBC'):
        main()
    assert output.read_text() == 'existing station table'


def test_worldwide_airport_fallback_uses_gps_codes_and_unknown_heights():
    payload = b'''ident,type,latitude_deg,longitude_deg,elevation_ft,icao_code,gps_code
MX-0424,medium_airport,27.725133,-107.652015,8132,,MMGA
RSI,large_airport,25.627975,37.088914,140,OERS,OERS
OTHER,small_airport,-21.1,167.2,,,NXXX
00CA,small_airport,35.35474,-116.885329,3038,,00CA
OLD,closed,1,1,0,,NOLD
BAD,small_airport,999,0,0,,NBAD
'''
    rows, skipped = convert_airports(payload)
    stations = {row[0]: row for row in rows}
    assert set(stations) == {'MMGA', 'OERS', 'NXXX', '00CA'}
    assert stations['MMGA'][1:3] == (27.725133, -107.652015)
    assert stations['MMGA'][3] == pytest.approx(2478.6336)
    assert stations['NXXX'][3] is None
    assert skipped == 1


def test_ambiguous_airport_codes_do_not_pick_an_arbitrary_location():
    rows, skipped = convert_airports(b'''ident,type,latitude_deg,longitude_deg,elevation_ft,gps_code
ONE,small_airport,1,1,0,NABC
TWO,small_airport,2,2,0,NABC
THREE,small_airport,3,3,0,NEFG
''')
    assert rows == [('NEFG', 3, 3, 0)]
    assert skipped == 1
