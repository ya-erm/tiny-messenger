import asyncio
import ipaddress
import runpy
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

handle = runpy.run_path(str(Path(__file__).with_name("tls-forward.py")))["handle"]


def writer():
    stream = MagicMock()
    stream.drain = AsyncMock()
    stream.get_extra_info.return_value = ("127.0.0.1", 1234)
    return stream


class TunnelTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.slots = asyncio.Semaphore(1)
        self.local, self.remote = asyncio.StreamReader(), asyncio.StreamReader()
        self.client, self.server = writer(), writer()

    async def connect(self, host):
        self.local.feed_data(f"CONNECT {host}:443 HTTP/1.1\r\n\r\n".encode())
        await handle(self.local, self.client, allowed_source=ipaddress.ip_address("127.0.0.1"),
                     allowed_hosts={"queue.example"}, slots=self.slots)

    async def test_live_poll_survives_multiple_deadlines_then_expires(self):
        with patch.dict(handle.__globals__, IDLE_SECONDS=0.3), \
                patch("asyncio.open_connection", return_value=(self.remote, self.server)) as dial:
            tunnel = asyncio.create_task(self.connect("queue.example"))
            for index in range(9):
                await asyncio.sleep(0.09)
                self.assertFalse(tunnel.done())
                # Traffic in just one direction must also keep the tunnel alive.
                if index < 4:
                    self.local.feed_data(b"poll")
                else:
                    self.remote.feed_data(b"reply")
            await asyncio.wait_for(tunnel, 1)
            dial.assert_awaited_once_with("queue.example", 443)
            self.server.write.assert_called_with(b"poll")
            self.client.write.assert_called_with(b"reply")
            self.client.close.assert_called_once()
            self.server.close.assert_called_once()
            self.assertFalse(self.slots.locked())

    async def test_only_allowed_hosts(self):
        with patch("asyncio.open_connection") as dial:
            await self.connect("other.example")
            dial.assert_not_called()
            self.assertIn(b"403", self.client.write.call_args.args[0])
            self.client.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
