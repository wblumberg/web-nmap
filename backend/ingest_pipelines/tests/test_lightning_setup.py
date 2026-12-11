"""Test the installer configuration edit against temporary pqact files only."""
import subprocess
from unittest.mock import patch

import pytest

from backend.paths import PROJECT_ROOT


def configure(path):
    # Exercise the installer's actual edit/validation block without root setup,
    # a running LDM, or any changes to /home/ldm.
    script = (PROJECT_ROOT/'tools/deploy/setup_lightning_spool.sh').read_text()
    python = script.split('<<\'PY\'\n',1)[1].rsplit('\nPY',1)[0]
    with patch('sys.argv',['configure',str(path)]):
        exec(compile(python,'setup_lightning_spool.sh','exec'),{})


def test_setup_keeps_archive_backs_up_and_is_idempotent(tmp_path):
    config=tmp_path/'pqact.conf'
    before=b'LIGHTNING\t^acad.*\n\tFILE\t-close /data/lightning/archive.txt\n'
    config.write_bytes(before)
    with patch.object(subprocess,'run') as run:
        configure(config)
        once=config.read_bytes()
        configure(config)
    assert once.startswith(before)
    assert once == config.read_bytes()
    assert once.count(b'--spool /data/spool/lightning --group-readable') == 1
    backups=list(tmp_path.glob('*.bak'))
    assert len(backups) == 1 and backups[0].read_bytes() == before
    assert run.call_args_list[0].args[0][-1].endswith('pqactcheck')
    # Match the process name, not shell command lines containing pqactHUP.
    assert run.call_args_list[1].args[0] == [
        'runuser','-u','ldm','--','/usr/bin/pkill','-HUP','-u','ldm','-x','pqact']


def test_failed_validation_restores_original_and_does_not_reload(tmp_path):
    config=tmp_path/'pqact.conf'
    before=b'# existing LDM configuration\n'
    config.write_bytes(before)
    with patch.object(subprocess,'run',side_effect=subprocess.CalledProcessError(1,['pqactcheck'])) as run:
        with pytest.raises(SystemExit):configure(config)
    assert config.read_bytes() == before
    assert run.call_count == 1


def test_setup_refuses_to_duplicate_a_differently_configured_adapter(tmp_path):
    config=tmp_path/'pqact.conf'
    before=b'\tPIPE\t/usr/bin/python3 /opt/webnmap-adapters/lightning-spool.py --spool /elsewhere\n'
    config.write_bytes(before)
    with patch.object(subprocess,'run') as run:
        with pytest.raises(SystemExit):configure(config)
    assert config.read_bytes() == before
    run.assert_not_called()


def test_reload_failure_keeps_validated_config_and_explains_next_step(tmp_path,capsys):
    config=tmp_path/'pqact.conf'
    before=b'# existing LDM configuration\n'
    config.write_bytes(before)
    with patch.object(subprocess,'run',side_effect=[None,subprocess.CalledProcessError(1,['pkill'])]):
        with pytest.raises(SystemExit):configure(config)
    assert config.read_bytes().startswith(before)
    assert b'--spool /data/spool/lightning --group-readable' in config.read_bytes()
    assert 'Configuration validated and installed, but pqact reload failed' in capsys.readouterr().err
