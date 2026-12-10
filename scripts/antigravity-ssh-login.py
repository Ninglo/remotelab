#!/usr/bin/env python3
"""Drive only the official agy SSH login, never expose terminal output or echo."""
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import signal
import struct
import sys
import termios
import time
from urllib.parse import parse_qs, urlsplit


def emit(**data):
    print(json.dumps(data), flush=True)


def official_url(output):
    for match in re.finditer(rb"https://accounts\.google\.com/[^\x00-\x20\x7f]+", output):
        url = match[0].decode('ascii', errors='ignore')
        parsed = urlsplit(url)
        query = parse_qs(parsed.query)
        if (parsed.path in ('/o/oauth2/auth', '/o/oauth2/v2/auth')
                and query.get('response_type') == ['code']
                and query.get('redirect_uri') == ['https://antigravity.google/oauth-callback']
                and query.get('code_challenge_method') == ['S256']):
            return url
    return None


def run(command):
    token = Path.home() / '.gemini/antigravity-cli/antigravity-oauth-token'
    pid, terminal = pty.fork()
    if pid == 0:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 4096, 0, 0))
        os.environ['SSH_TTY'] = os.ttyname(0)
        os.execv(command, [command])
    deadline = time.monotonic() + 300
    selected, published, submitted = False, False, False
    output = b''
    try:
        while time.monotonic() < deadline:
            if submitted and token.is_file() and token.stat().st_size > 0:
                return 0
            ready, _, _ = select.select([terminal, sys.stdin], [], [], 0.25)
            if terminal in ready:
                data = os.read(terminal, 16384)
                if not data:
                    break
                output = (output + data)[-65536:]
                if not selected and b'Select login method' in output and b'> 1. Google OAuth' in re.sub(rb'\x1b\[[0-?]*[ -/]*[@-~]', b'', output):
                    os.write(terminal, b'\r')
                    selected = True
                if not published and b'copy the code displayed in the browser' in output:
                    url = official_url(output)
                    if not url:
                        raise RuntimeError('unrecognized authorization link')
                    emit(url=url)
                    published = True
                    output = b''
            if sys.stdin in ready:
                code = sys.stdin.buffer.readline(2050).rstrip(b'\r\n')
                if not published or submitted or not re.fullmatch(rb'[A-Za-z0-9_./~+-]{8,2048}', code):
                    break
                os.write(terminal, code + b'\r')
                submitted = True
        return 1
    finally:
        os.close(terminal)
        try:
            os.killpg(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        os.waitpid(pid, 0)


def stop(_signal, _frame):
    raise SystemExit(1)


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, stop)
    try:
        sys.exit(run(sys.argv[1]))
    except (OSError, RuntimeError, ValueError):
        # Never log a raw terminal screen: it can contain authorization details.
        sys.exit(1)
