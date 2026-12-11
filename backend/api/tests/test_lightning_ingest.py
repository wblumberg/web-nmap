"""Tests for lightning parsing, LDM framing and durable replay."""

import asyncio
import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import uuid
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock, patch

from sqlalchemy import text
from sqlalchemy.exc import StatementError
from sqlalchemy.ext.asyncio import create_async_engine

from backend.ingest_pipelines.observations.lightning.run import BATCH_SIZE, insert_rows, process, rows_from_file
from backend.ingest_pipelines.observations.lightning.spool import spool_product
from backend.api.readers.acad_ltng_reader import AcadLtngReader


LINE = (
    "0\t2026\t11\t11\t20\t6\t5\t354856448\t27.0271\t-82.8042\t3\t0\t"
    "2\t1\t64.11\t3.67\t0.20\t0.60\t1.0\t1.2\t1.8\t1\t1\t0\t1\r\n"
)
LINE2 = LINE.replace("\t6\t5\t354856448", "\t6\t7\t354856999")


def ldm_product(payload: bytes) -> bytes:
    ident = b"acad.2026.11.11.20.06.txt"
    origin = b"test"
    metadata = (
        b"x" * 16 + struct.pack("=IQiII", len(payload), 0, 0, 0, 1)
        + struct.pack("=I", len(ident)) + ident
        + struct.pack("=I", len(origin)) + origin
    )
    return struct.pack("=I", len(metadata) + 4) + metadata + payload


class LightningTests(unittest.TestCase):
    def test_strike_times_and_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "strikes.txt"
            path.write_text(LINE + LINE2, encoding="ascii")
            rows = rows_from_file(path)
            self.assertEqual(rows[0]["lat"], 27.0271)
            self.assertEqual(rows[0]["lon"], -82.8042)
            self.assertEqual(rows[0]["valid_time"],
                             datetime(2026, 11, 11, 20, 6, 5, 354856, timezone.utc))
            self.assertEqual(rows[1]["valid_time"].second, 7)
            props = json.loads(rows[0]["properties"])
            self.assertEqual(props["acad_leading_field"], 0)
            self.assertEqual(props["peak_current"], 3)
            self.assertEqual(props["nanosecond"], 354856448)
            self.assertNotEqual(props["lightning_id"],
                                json.loads(rows[1]["properties"])["lightning_id"])
            result = asyncio.run(AcadLtngReader().read_points(path, {}))
            self.assertEqual(result.points[0]["lat"], 27.0271)

    def test_nanosecond_identity_survives_microsecond_rounding(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "strikes.txt"
            path.write_text(LINE + LINE.replace("354856448", "354856449"))
            a, b = rows_from_file(path)
            self.assertEqual(a["valid_time"], b["valid_time"])
            self.assertNotEqual(json.loads(a["properties"])["lightning_id"],
                                json.loads(b["properties"])["lightning_id"])

    def test_rejects_bad_record_and_supports_legacy_24_columns(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "strikes.txt"
            path.write_text(LINE.removeprefix("0\t"))
            self.assertEqual(len(rows_from_file(path)), 1)
            for bad in (LINE.replace("\t2026\t", "\t202A\t"),
                        LINE.replace("354856448", "1000000000"),
                        LINE.replace("27.0271", "nan"),
                        LINE + "broken\n", ""):
                path.write_text(bad)
                with self.assertRaises(ValueError):
                    rows_from_file(path)

    def test_spool_checks_framing_and_publishes_exact_payload(self):
        payload = (LINE + LINE2).encode("ascii")
        framed = ldm_product(payload)
        with tempfile.TemporaryDirectory() as tmp:
            spool = Path(tmp)
            path = spool_product(io.BytesIO(framed), spool)
            self.assertEqual(path.read_bytes(), payload)
            for bad in (framed[:-1], framed + b"x", framed[:20],
                        b"\x00\x00\x00\x00"):
                with self.assertRaises(ValueError):
                    spool_product(io.BytesIO(bad), spool)
            self.assertEqual(list(spool.glob("*.ready")), [path])
            self.assertFalse(list(spool.glob("*.part")))

    def test_failed_product_is_retained_and_success_deleted(self):
        with tempfile.TemporaryDirectory() as tmp:
            spool = Path(tmp)
            bad = spool / "a.ready"
            good = spool / "b.ready"
            bad.write_text("invalid\n")
            good.write_text(LINE)
            engine = AsyncMock()
            with patch("backend.ingest_pipelines.observations.lightning.run.get_engine", return_value=engine), \
                 patch("backend.ingest_pipelines.observations.lightning.run.insert_rows", new=AsyncMock()):
                status = asyncio.run(process([bad, good], spool=True, dry_run=False))
            self.assertEqual(status, 1)
            self.assertTrue(bad.exists())
            self.assertFalse(good.exists())
            engine.dispose.assert_awaited_once()

    def test_spool_permissions_are_private_unless_group_sharing_is_requested(self):
        with tempfile.TemporaryDirectory() as tmp:
            spool = Path(tmp)
            spool.chmod(0o2770)
            for shared, expected in ((False,0o600),(True,0o640)):
                path = spool_product(io.BytesIO(ldm_product(LINE.encode('ascii'))),
                                     spool, group_readable=shared)
                self.assertEqual(path.stat().st_mode & 0o777,expected)
                self.assertEqual(path.stat().st_gid,spool.stat().st_gid)
                self.assertEqual(path.read_text(),LINE.replace('\r\n','\n'))

    def test_database_failure_retains_product(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "a.ready"
            second = Path(tmp) / "b.ready"
            path.write_text(LINE)
            second.write_text(LINE)
            engine = AsyncMock()
            insert = AsyncMock(side_effect=RuntimeError("DB unavailable"))
            with patch("backend.ingest_pipelines.observations.lightning.run.get_engine", return_value=engine), \
                 patch("backend.ingest_pipelines.observations.lightning.run.insert_rows", new=insert):
                self.assertEqual(asyncio.run(process([path, second], spool=True, dry_run=False)), 1)
            self.assertTrue(path.exists())
            self.assertTrue(second.exists())
            insert.assert_awaited_once()

    @unittest.skipUnless(os.environ.get("LIGHTNING_TEST_LDM_BIN"),
                         "requires an LDM installation")
    def test_pqact_pipe_with_real_ldm_metadata(self):
        ldm = Path(os.environ["LIGHTNING_TEST_LDM_BIN"])
        module = "backend.ingest_pipelines.observations.lightning.spool"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            queue = root / "test.pq"
            spool = root / "spool"
            spool.mkdir()
            config = root / "pqact.conf"
            config.write_text(
                f"EXP\t^lightning-test$\n\tPIPE\t-close -metadata "
                f"{sys.executable} -m {module} --spool {spool} --group-readable\n"
            )
            sample = root / "data.txt"
            sample.write_bytes(LINE.encode("ascii"))
            subprocess.run([str(ldm / "pqcreate"), "-s", "8m", "-q", str(queue)],
                           check=True, capture_output=True)
            pqact = subprocess.Popen(
                [str(ldm / "pqact"), "-q", str(queue), "-i", "1",
                 "-o", "3600", "-l", "-", str(config)],
                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
            )
            try:
                subprocess.run([str(ldm / "pqinsert"), "-q", str(queue),
                                "-f", "EXP", "-p", "lightning-test", str(sample)],
                               check=True, capture_output=True)
                deadline = time.monotonic() + 15
                while not list(spool.glob("*.ready")) and time.monotonic() < deadline:
                    if pqact.poll() is not None:
                        break
                    time.sleep(0.1)
            finally:
                pqact.terminate()
                _, log = pqact.communicate(timeout=10)
            products = list(spool.glob("*.ready"))
            self.assertEqual(len(products), 1, log.decode(errors="replace"))
            self.assertEqual(products[0].read_bytes(), sample.read_bytes())
            self.assertEqual(products[0].stat().st_mode & 0o777,0o640)

    @unittest.skipUnless(os.environ.get("LIGHTNING_TEST_DSN"),
                         "requires a dedicated migrated test database")
    def test_timescale_concurrent_replay_and_rollback(self):
        async def exercise(rows):
            engine = create_async_engine(os.environ["LIGHTNING_TEST_DSN"])
            try:
                await asyncio.gather(insert_rows(engine, rows), insert_rows(engine, rows))
                identity = json.loads(rows[0]["properties"])["lightning_id"]
                async with engine.connect() as conn:
                    result = await conn.execute(text(
                        "SELECT count(*) FROM points WHERE source_id='LIGHTNING' "
                        "AND valid_time=:time AND properties->>'lightning_id'=:id"
                    ), {"time": rows[0]["valid_time"], "id": identity})
                    self.assertEqual(result.scalar_one(), 1)

                fresh = dict(rows[0])
                props = json.loads(fresh["properties"])
                props["lightning_id"] = uuid.uuid4().hex
                fresh["properties"] = json.dumps(props)
                with self.assertRaises(StatementError):
                    await insert_rows(engine, [fresh] * BATCH_SIZE
                                      + [{"valid_time": fresh["valid_time"]}])
                async with engine.connect() as conn:
                    result = await conn.execute(text(
                        "SELECT count(*) FROM points WHERE source_id='LIGHTNING' "
                        "AND valid_time=:time AND properties->>'lightning_id'=:id"
                    ), {"time": fresh["valid_time"], "id": props["lightning_id"]})
                    self.assertEqual(result.scalar_one(), 0)
            finally:
                await engine.dispose()

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "sample.txt"
            path.write_text(LINE + LINE)
            asyncio.run(exercise(rows_from_file(path)))


if __name__ == "__main__":
    unittest.main()
