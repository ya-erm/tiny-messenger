import runpy
import unittest
from pathlib import Path
from unittest.mock import patch


module = runpy.run_path(str(Path(__file__).with_name("retain-vm2-releases.py")))
prune = module["prune"]
history = module["history"]
first, second, third = [Path("/opt/tiny-messenger-vm2-" + c * 40) for c in "abc"]
config = "\n".join(f"WorkingDirectory={p}" for p in (first, second, third))


class RetentionTest(unittest.TestCase):
    def test_rollback_and_unmanaged_directories(self):
        self.assertEqual(history(config + f"\nWorkingDirectory={second}"), [second, third, first])
        self.assertFalse(history("WorkingDirectory=/opt/tiny-messenger-vm2-direct"))
        self.assertFalse(history(f"WorkingDirectory={first}/data"))

    def simulate(self, apply=True, status="healthy", pids=("1", "1")):
        with patch.dict(prune.__globals__, {
            "systemctl": lambda *_: config,
            "check_live": lambda *_: next(pid),
            "api": lambda _: {"status": status, "version": "1"},
            "validate": lambda _: "1",
        }), patch.object(Path, "glob", return_value=[]), patch.object(Path, "read_text", return_value=""), \
                patch.object(Path, "resolve", lambda path, **_: path), patch.object(Path, "exists", return_value=True), \
                patch("shutil.rmtree") as remove:
            pid = iter(pids)
            self.remove = remove
            prune(apply)

    def test_only_older_release_removed(self):
        self.simulate()
        self.remove.assert_called_once_with(first)

    def test_dry_run(self):
        self.simulate(apply=False)
        self.remove.assert_not_called()

    def test_service_restart(self):
        with self.assertRaises(RuntimeError):
            self.simulate(pids=("1", "2"))
        self.remove.assert_not_called()

    def test_unhealthy(self):
        with self.assertRaises(RuntimeError):
            self.simulate(status="unhealthy")
        self.remove.assert_not_called()


if __name__ == "__main__":
    unittest.main()
