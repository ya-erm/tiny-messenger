import asyncio
import ipaddress
import json
from pathlib import Path

IDLE_SECONDS = 75

async def copy(source, destination, deadline):
    while chunk := await source.read(65536):
        destination.write(chunk)
        await destination.drain()
        # Both directions share the same idle deadline. A YMQ long poll
        # returns every 20 s even when the inbox has no messages.
        if not deadline.expired():
            deadline.reschedule(asyncio.get_running_loop().time() + IDLE_SECONDS)
    if destination.can_write_eof():
        destination.write_eof()

async def handle(reader, writer, *, allowed_source, allowed_hosts, slots):
    upstream = None
    try:
        peer = writer.get_extra_info('peername')
        if ipaddress.ip_address(peer[0]) != allowed_source or slots.locked():
            return
        async with slots:
            request = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), 4)
            method, authority, version = request.split(b'\r\n', 1)[0].decode('ascii').split(' ')
            host, separator, port = authority.rpartition(':')
            if method != 'CONNECT' or not separator or host.lower() not in allowed_hosts or port != '443' or version not in ('HTTP/1.0','HTTP/1.1'):
                writer.write(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
                await writer.drain()
                return
            incoming, upstream = await asyncio.wait_for(asyncio.open_connection(host, 443), 5)
            writer.write(b'HTTP/1.1 200 Connection Established\r\n\r\n')
            await writer.drain()
            async with asyncio.timeout(IDLE_SECONDS) as deadline:
                async with asyncio.TaskGroup() as transfers:
                    transfers.create_task(copy(reader, upstream, deadline))
                    transfers.create_task(copy(incoming, writer, deadline))
    except (OSError, ValueError, TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, ExceptionGroup):
        pass
    finally:
        if upstream:
            upstream.close()
        writer.close()

async def main():
    settings = json.loads(Path('/etc/tm-replication-egress.json').read_text())
    allowed_source = ipaddress.ip_address(settings['source'])
    allowed_hosts = set(settings['hosts'])
    slots = asyncio.Semaphore(12)

    async def accept(reader, writer):
        await handle(reader, writer, allowed_source=allowed_source, allowed_hosts=allowed_hosts, slots=slots)

    async with await asyncio.start_server(accept, settings['listen'], 3142, limit=8192) as server:
        await server.serve_forever()

if __name__ == '__main__':
    asyncio.run(main())
