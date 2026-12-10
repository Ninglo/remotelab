#!/usr/bin/python3
"""Bounded SG-side reader. Run as the verified source UID, never as root.

Only the trusted SG worker may invoke this for group-sharing; this command alone
is not a project grant. Do not install as a privileged command or expose it to HTTP.
"""
import argparse
from collections import deque
from datetime import datetime
import json
import os
from pathlib import Path
import pwd
import re
import stat
import sys

HISTORY_DIR = '/etc/codex/skills/sg-codex-history'
LIMIT = 256 * 1024
UUID = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
SOURCES = {'cli', 'vscode', 'appServer', 'exec'}


def timestamp(value):
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if parsed.utcoffset() is None:
        raise ValueError('unqualified timestamp')
    return int(parsed.timestamp())


def read_excerpt(history, home, native_id, start, end, configured=None):
    if not UUID.fullmatch(native_id) or not 0 < start <= end:
        raise ValueError('invalid source selector')
    home = history.owned(home, home, directory=True)
    hits = []
    for root in history.roots_for(home, configured):
        # Only look at path names; never scan the contents of ungranted threads.
        for name in ('sessions', 'archived_sessions'):
            base = root / name
            if not base.exists():
                continue
            history.owned(base, root, directory=True)
            for path in base.rglob(f'rollout-*-{native_id}.jsonl'):
                hits.append(history.canonical_rollout(path, root, native_id))
    if len(hits) != 1:
        raise ValueError('source unavailable or ambiguous')
    fd = os.open(hits[0], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
            raise ValueError('unexpected rollout owner or type')
        head = handle.readline(LIMIT)
        meta = json.loads(head)
        if (not head.endswith(b'\n') or meta.get('type') != 'session_meta'
                or meta.get('payload', {}).get('id') != native_id
                or meta['payload'].get('source') not in SOURCES):
            raise ValueError('source identity mismatch')
        head_end = handle.tell()
        first = max(head_end, info.st_size - LIMIT)
        handle.seek(first)
        lines = handle.read(info.st_size - first).split(b'\n')
    excerpts = deque(maxlen=6)
    truncated = first > head_end or lines[-1] != b''
    for line in lines[int(first > head_end):-1]:
        try:
            row = json.loads(line)
            message = row.get('payload', {})
            if row.get('type') != 'response_item' or message.get('type') != 'message':
                continue
            role = message.get('role')
            if role == 'user':
                block_type = 'input_text'
            elif role == 'assistant' and message.get('phase') in ('final', 'final_answer'):
                block_type = 'output_text'
            else:
                continue
            at = timestamp(row['timestamp'])
            if not start <= at <= end:
                continue
            text = '\n'.join(b['text'] for b in message['content'] if b.get('type') == block_type).strip()
            if text:
                if len(excerpts) == excerpts.maxlen or len(text.encode('utf-8')) > 3200:
                    truncated = True
                excerpts.append({'role': role, 'at': at, 'text': text.encode('utf-8')[:3200].decode('utf-8', errors='ignore')})
        except (AttributeError, KeyError, TypeError, ValueError, OverflowError):
            truncated = True
    return {'nativeId': native_id, 'excerpts': list(excerpts), 'truncated': truncated}


def main():
    args = argparse.ArgumentParser()
    args.add_argument('uid', type=int)
    args.add_argument('native_id')
    args.add_argument('start', type=int)
    args.add_argument('end', type=int)
    a = args.parse_args()
    uid = os.getuid()
    p = pwd.getpwuid(uid)
    home = Path(p.pw_dir)
    if (uid in (0, -1) or uid != a.uid or os.geteuid() != uid or home != Path('/data/home') / p.pw_name
            or p.pw_name in ('hr', 'index', 'muka', 'root') or p.pw_name.startswith('cdxrepro')):
        raise PermissionError('expected a verified ordinary SG source UID')
    sys.path.insert(0, HISTORY_DIR)
    import history
    print(json.dumps(read_excerpt(history, home, a.native_id, a.start, a.end), ensure_ascii=False))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, AttributeError, ImportError, KeyError):
        sys.exit('SG project source unavailable')
