"""Routing checks without SSH, model downloads or personal images."""
import io
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from eyetoo import cli, remote, ui


class DeviceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.out = Path(folder.name)
        self.src = self.out / "example.png"
        Image.new("RGB", (2, 3)).save(self.src)
        self.args = ["up", str(self.src), "--engine", "pillow", "-o", str(self.out)]

    def test_disconnected_endgame_never_runs_locally(self):
        with patch.object(remote, "SSH", ["/usr/bin/false"]), redirect_stderr(io.StringIO()) as errors:
            self.assertNotEqual(cli.main(self.args), 0)
        self.assertIn("Endgame", errors.getvalue())
        self.assertEqual(list(self.out.iterdir()), [self.src])

    def test_explicit_local_never_connects(self):
        with patch.object(remote, "requests", side_effect=AssertionError), redirect_stdout(io.StringIO()):
            self.assertEqual(cli.main(self.args + ["--local"]), 0)
            self.assertEqual(cli.main(["--local"] + self.args), 0)
        with Image.open(self.out / "example-x4-lanczos.png") as result:
            self.assertEqual(result.size, (8, 12))

    def test_ui_cache_separates_devices(self):
        worker = ui.Worker(self.out)
        opts = dict(op="up", fast=False, model="bria-rmbg", engine="pillow", scale=2, device="mac")
        data = self.src.read_bytes()
        worker.run(data, self.src.name, opts)
        self.assertTrue(worker.run(data, self.src.name, opts)["reused"])
        with patch.object(remote, "process", side_effect=RuntimeError("offline")):
            with self.assertRaisesRegex(RuntimeError, "offline"):
                worker.run(data, self.src.name, {**opts, "device": "endgame"})
