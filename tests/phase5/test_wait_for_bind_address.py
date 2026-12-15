import errno
import unittest
from unittest.mock import MagicMock

from tools.wait_for_bind_address import wait_for_address


class WaitForBindAddressTests(unittest.TestCase):
    def test_waits_until_address_available(self):
        elapsed = [0]
        probe = MagicMock()
        probe.__enter__.return_value = probe
        probe.bind.side_effect = [OSError(errno.EADDRNOTAVAIL, "unavailable"), None]
        def sleep(seconds):
            elapsed[0] += seconds
        self.assertTrue(wait_for_address("10.8.0.4", 10, bind=lambda *args: probe,
                                        clock=lambda: elapsed[0], sleep=sleep))
        self.assertEqual(elapsed[0], 2)
        probe.bind.assert_called_with(("10.8.0.4", 0))

    def test_times_out_without_address(self):
        elapsed = [0]
        probe = MagicMock()
        probe.__enter__.return_value = probe
        probe.bind.side_effect = OSError(errno.EADDRNOTAVAIL, "unavailable")
        def sleep(seconds):
            elapsed[0] += seconds
        self.assertFalse(wait_for_address("10.8.0.4", 3, bind=lambda *args: probe,
                                         clock=lambda: elapsed[0], sleep=sleep))
        self.assertEqual(elapsed[0], 3)

    def test_other_errors_fail_immediately(self):
        probe = MagicMock()
        probe.__enter__.return_value = probe
        probe.bind.side_effect = OSError(errno.EACCES, "denied")
        with self.assertRaises(PermissionError):
            wait_for_address("10.8.0.4", 3, bind=lambda *args: probe)

    def test_rejects_invalid_address_and_timeout(self):
        for address, timeout in [("invalid", 3), ("10.8.0.4", 0), ("10.8.0.4", float("nan")),
                                 ("10.8.0.4", float("inf"))]:
            with self.assertRaises(ValueError):
                wait_for_address(address, timeout)
