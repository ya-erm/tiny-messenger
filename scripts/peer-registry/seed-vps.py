"""Prepare a private SQLite snapshot for a new installation ID."""
import argparse
import json
import os
import sqlite3
from contextlib import closing
from pathlib import Path


def seed(source, output, cloud):
    with closing(sqlite3.connect(source.resolve().as_uri() + '?mode=ro', uri=True)) as original:
        descriptor = os.open(output, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        os.close(descriptor)
        try:
            with closing(sqlite3.connect(output)) as db:
                original.backup(db)
                db.execute('PRAGMA journal_mode=DELETE')
                db.execute('PRAGMA secure_delete=ON')
                keys = ('history:v1', 'rows:history:v1', f'peer:{cloud}')
                states = dict(db.execute('SELECT key, body FROM ReplicationState WHERE key IN (?, ?, ?)', keys))
                cursor = json.loads(states.get(keys[2], '{}')).get('cursor')
                if (not all(key in states for key in keys) or not isinstance(cursor, str)
                        or not cursor.isascii() or not cursor.isdecimal() or len(cursor) > 20
                        or int(cursor) > 2**64 - 1):
                    raise ValueError('Snapshot does not have initialized history and a valid cloud cursor')
                if db.execute('SELECT 1 FROM ReplicaRow WHERE pending = 1 LIMIT 1').fetchone():
                    raise ValueError('Snapshot has unapplied rows. Let the donor finish synchronization and retry.')
                native, rows = db.execute(
                    'SELECT (SELECT coalesce(max(seq), 0) FROM MutationOperation),'
                    ' (SELECT coalesce(max(seq), 0) FROM ReplicaChange)'
                ).fetchone()
                previous = json.loads(states[keys[2]])
                if not previous.get('caughtUp') or previous.get('sentSeq', 0) < native or previous.get('rowSeq', 0) < rows:
                    raise ValueError('Donor still has unsent operations. Let it finish synchronization and retry.')
                state = dict(cursor=cursor, sentSeq=native, rowSeq=rows, hashes=previous.get('hashes', {}),
                             nextPoll=0, activeUntil=0, retryAt=0, failures=0, telemetryAcks=[])
                db.execute('DELETE FROM ReplicationState WHERE key LIKE ?', ('peer:%',))
                db.execute('INSERT INTO ReplicationState (key, body) VALUES (?, ?)', (keys[2], json.dumps(state)))
                for prefix in ('bus:', 'fast-peer:', 'identity-pending:', 'external-pending:', 'telemetry-outbox:'):
                    db.execute('DELETE FROM ReplicationState WHERE key LIKE ?', (prefix + '%',))
                db.execute('DELETE FROM PushSubscription')
                db.execute('DELETE FROM PushNotificationState')
                db.commit()
                if db.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
                    raise ValueError('SQLite integrity check failed')
            return {'cloudCursor': cursor, 'localStart': {'native': native, 'rows': rows}}
        except BaseException:
            output.unlink()
            raise


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('registry', type=Path)
    parser.add_argument('installation')
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    registry = json.loads(args.registry.read_text())
    target = next((node for node in registry['nodes'] if node['id'] == args.installation), {})
    if target.get('kind') != 'vps' or target.get('status') != 'joining':
        parser.error('Select a new VPS installation in joining state')
    hubs = [node['id'] for node in registry['nodes'] if node['kind'] == 'cloud' and node['status'] != 'retired']
    if len(hubs) != 1:
        parser.error('Expected exactly one operational cloud journal')
    try:
        summary = seed(args.source, args.output, hubs[0])
    except (ValueError, sqlite3.Error, OSError) as error:
        parser.exit(1, f'{error}\n')
    print(json.dumps(summary))
