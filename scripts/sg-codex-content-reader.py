"""Private SG conversation source adapter. Only the collecting parent receives frames."""
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import sqlite3
import stat
import subprocess
import sys
from contextlib import closing, contextmanager

UUID = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
ROLLOUT = re.compile(r'rollout-(?:.*?-)?(' + UUID + r')(?:_' + UUID + r')?\.jsonl(?:\.zst)?')
CLAUDE_SYNTHETIC = re.compile(r'<(?:local-command-[\w-]+|command-(?:name|message|args)|system-reminder|task-notification|bash-(?:input|stdout|stderr))\b', re.I)
CODEX_SYNTHETIC = re.compile(r'^\s*(?:# AGENTS\.md instructions\b|<(?:environment_context|user_shell_command|system-reminder|tool_result)\b)', re.I)
CREDENTIAL = re.compile(
    r'(?i)\b(?:sk-[a-z0-9_-]{12,}|gh[opurs]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}'
    r'|xox[baprs]-[a-z0-9-]{12,}|AKIA[A-Z0-9]{16}|Bearer\s+[a-z0-9._~+/-]{16,}'
    r'|(?:[a-z0-9]+_)*(?:api[_ -]?key|auth[_ -]?token|access[_ -]?token|client[_ -]?secret'
    r'|secret[_ -]?key|authorization|password|SS\s*SaiCode(?:\s+Key)?)["\x27]?\s*[:=]\s*["\x27]?'
    r'(?:bearer\s+)?[^\s"\x27]{8,})|-----BEGIN [A-Z ]*PRIVATE KEY-----')
DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
TRAVERSE = os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW
FILE = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
MAX_LINE = 32 * 1024 * 1024
MAX_TEXT = 16 * 1024 * 1024
MAX_FILE = 512 * 1024 * 1024
MAX_PLAIN_ARCHIVE = 2 * 1024 * 1024 * 1024
BLOCK = 256 * 1024


class Gap(Exception):
    pass


class Restricted(Exception):
    pass


def emit(kind, **data):
    print(json.dumps(dict(kind=kind, **data), ensure_ascii=True, separators=(',', ':')), flush=True)


def receive():
    value = json.loads(sys.stdin.readline())
    if not isinstance(value, dict):
        raise ValueError('invalid request')
    return value


@contextmanager
def opened(parent, name, flags, uid=None):
    fd = os.open(name, flags, dir_fd=parent)
    try:
        info = os.fstat(fd)
        if uid is not None and info.st_uid != uid:
            raise Gap('unexpected-owner')
        if flags == FILE and (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1):
            raise Gap('unsafe-file')
        yield fd
    finally:
        os.close(fd)


@contextmanager
def beneath(parent, parts, flags, uid):
    if not parts or any(part in ('', '.', '..') or '/' in part for part in parts):
        raise Gap('unsafe-path')
    with opened(parent, parts[0], DIR if len(parts) > 1 else flags, uid) as fd:
        if len(parts) == 1:
            yield fd
        else:
            with beneath(fd, parts[1:], flags, uid) as child:
                yield child


def file_stamp(info):
    return dict(size=info.st_size, mtimeMs=info.st_mtime_ns / 1_000_000,
                stamp=f'{info.st_dev}:{info.st_ino}:{info.st_ctime_ns}:{info.st_mtime_ns}:{info.st_size}',
                inode=f'{info.st_dev}:{info.st_ino}')


def titles(root, uid, limit, gaps):
    result = {}
    try:
        with opened(root, 'session_index.jsonl', FILE, uid) as fd, os.fdopen(fd, 'rb', closefd=False) as raw:
            end = os.fstat(fd).st_size
            if end > limit:
                raise Gap('title-index-too-large')
            while raw.tell() < end:
                data = raw.readline(min(end - raw.tell(), MAX_LINE) + 1)
                if not data or raw.tell() > end or len(data) > MAX_LINE:
                    raise Gap('title-index-unavailable')
                row = json.loads(data)
                if isinstance(row, dict) and re.fullmatch(UUID, str(row.get('id', ''))) and isinstance(row.get('thread_name'), str):
                    result[row['id']] = safe_title(row['thread_name'])
    except FileNotFoundError:
        pass
    except (OSError, Gap, ValueError, RecursionError):
        gaps.add('title-index-unavailable')
    return result


def walk(fd, prefix, uid, archived, index, candidates, gaps):
    with os.scandir(fd) as entries:
        for entry in entries:
            path = (*prefix, entry.name)
            match = ROLLOUT.fullmatch(entry.name)
            try:
                if entry.is_symlink():
                    gaps.add('symlink-refused')
                elif entry.is_dir(follow_symlinks=False):
                    with opened(fd, entry.name, DIR, uid) as directory:
                        walk(directory, path, uid, archived, index, candidates, gaps)
                elif match:
                    info = entry.stat(follow_symlinks=False)
                    thread_id = match[1]
                    if info.st_uid != uid or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                        gaps.add('unsafe-rollout')
                        continue
                    candidate = dict(path=path, threadId=thread_id, archived=archived,
                                     indexTitle=index.get(thread_id, ''), **file_stamp(info))
                    key = (info.st_mtime_ns, archived, not entry.name.endswith('.zst'), path)
                    if thread_id not in candidates or key > candidates[thread_id][0]:
                        candidates[thread_id] = (key, candidate)
            except (Gap, OSError, RecursionError):
                gaps.add('rollout-tree-unavailable')


def codex_inventory(home, uid, limit):
    candidates, gaps = {}, set()
    for root_name in ('.codex', '.codex-sg'):
        try:
            with opened(home, root_name, DIR, uid) as root:
                index = titles(root, uid, limit, gaps)
                for tree in ('sessions', 'archived_sessions'):
                    try:
                        with opened(root, tree, DIR, uid) as directory:
                            walk(directory, (root_name, tree), uid, tree == 'archived_sessions', index, candidates, gaps)
                    except FileNotFoundError:
                        pass
                    except (Gap, OSError):
                        gaps.add('rollout-tree-unavailable')
        except FileNotFoundError:
            pass
        except (Gap, OSError):
            gaps.add('codex-home-unavailable')
    return [value[1] for _, value in sorted(candidates.items())], sorted(gaps)


def claude_inventory(home, uid):
    candidates, gaps = {}, set()
    try:
        prefix = ('.claudemuka', 'sessions', 'projects')
        with beneath(home, prefix, DIR, uid) as projects:
            for project in os.listdir(projects):
                if not re.fullmatch(r'[A-Za-z0-9_.-]+', project):
                    continue
                try:
                    with opened(projects, project, DIR, uid) as folder:
                        with os.scandir(folder) as entries:
                            for entry in entries:
                                if not re.fullmatch(UUID + r'\.jsonl', entry.name):
                                    continue
                                info = entry.stat(follow_symlinks=False)
                                if info.st_uid != uid or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                                    gaps.add('unsafe-claudemuka-transcript')
                                    continue
                                path = (*prefix, project, entry.name)
                                thread_id = 'claudemuka:' + entry.name.removesuffix('.jsonl')
                                key = (info.st_mtime_ns, path)
                                if thread_id not in candidates or key > candidates[thread_id][0]:
                                    candidates[thread_id] = (key, dict(path=path, threadId=thread_id, archived=False,
                                                                      indexTitle='', **file_stamp(info)))
                except (OSError, Gap):
                    gaps.add('claudemuka-project-unavailable')
    except FileNotFoundError:
        pass
    except (OSError, Gap):
        gaps.add('claudemuka-projects-unavailable')
    return [value[1] for _, value in sorted(candidates.items())], sorted(gaps)


def safe_title(text):
    return '' if CREDENTIAL.search(text) else text


def claude_message(row, native_id):
    role = row.get('type')
    message = row.get('message')
    if (role not in ('user', 'assistant') or row.get('sessionId') != native_id
            or not isinstance(message, dict) or message.get('role') != role
            or any(row.get(flag) for flag in ('isSidechain', 'isMeta', 'isCompactSummary',
                                              'isVisibleInTranscriptOnly', 'isApiErrorMessage',
                                              'sourceToolAssistantUUID', 'toolUseResult'))
            or message.get('model') == '<synthetic>'):
        return '', ''
    parts = message.get('content')
    if isinstance(parts, str):
        parts = [{'type': 'text', 'text': parts}]
    if not isinstance(parts, list):
        raise Gap('invalid-message')
    text = '\n'.join(part['text'] for part in parts if isinstance(part, dict) and part.get('type') == 'text'
                     and isinstance(part.get('text'), str)
                     and not CLAUDE_SYNTHETIC.search(part['text'])
                     and not CREDENTIAL.search(part['text']))
    return role, text


@contextmanager
def stream(raw, compressed):
    if not compressed:
        yield raw
        return
    with subprocess.Popen(['/usr/bin/zstd', '-q', '-M512MB', '-dc'], stdin=raw, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, env={'PATH': '/usr/bin:/bin'}) as child:
        try:
            yield child.stdout
            if child.wait() != 0:
                raise Gap('zstd-failed')
        finally:
            if child.poll() is None:
                child.kill()


def prefix_digest(raw, byte_count):
    digest = hashlib.sha256()
    while byte_count:
        data = raw.read(min(BLOCK, byte_count))
        if not data:
            raise Gap('rollout-changed')
        digest.update(data)
        byte_count -= len(data)
    return digest


def string(value):
    return value if isinstance(value, str) else ''


def agy_inventory(home, uid):
    # The transcript alone selects conversations and visible steps. The local
    # database is an optional source for the missing middle of a marked step.
    picked, gaps, saved = {}, set(), set()
    for product in ('antigravity', 'antigravity-cli', 'antigravity-hub'):
        root = ('.gemini', product)
        db_stamps = {}
        try:
            with beneath(home, (*root, 'conversations'), DIR, uid) as db:
                for name in os.listdir(db):
                    match = re.fullmatch('(' + UUID + r')\.(?:db|pb)', name)
                    if match:
                        saved.add(match[1])
                        if name.endswith('.db'):
                            try:
                                info = os.stat(name, dir_fd=db, follow_symlinks=False)
                                if info.st_uid == uid and stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                                    db_stamps[match[1]] = file_stamp(info)['stamp']
                            except OSError:
                                pass  # Optional. Keep the transcript's cut marker.
        except FileNotFoundError:
            pass
        except (OSError, Gap):
            gaps.add('agy-inventory-unavailable')
        try:
            prefix = (*root, 'brain')
            with beneath(home, prefix, DIR, uid) as brain:
                for native in sorted(os.listdir(brain)):
                    if not re.fullmatch(UUID, native):
                        continue
                    tail = (native, '.system_generated', 'logs', 'transcript.jsonl')
                    try:
                        with beneath(brain, tail, FILE, uid) as transcript:
                            stamp = file_stamp(os.fstat(transcript))
                            if native not in picked or picked[native]['mtimeMs'] < stamp['mtimeMs']:
                                picked[native] = dict(path=(*prefix, *tail), threadId='agy:' + native,
                                                      archived=False, indexTitle='', dbStamp=db_stamps.get(native, ''), **stamp)
                    except FileNotFoundError:
                        continue
                    except (OSError, Gap):
                        gaps.add('agy-transcript-unavailable')
        except FileNotFoundError:
            pass
        except (OSError, Gap):
            gaps.add('agy-brain-unavailable')
    if saved.difference(picked):
        gaps.add('agy-missing-transcript')
    return list(picked.values()), sorted(gaps)


AGY_SECRET = re.compile(
    r'(?im)(?:\b(?:set[-_ ]?cookie|cookie|refresh[-_ ]?token|id[-_ ]?token|oauth[-_ ]?token'
    r'|session[-_ ]?(?:cookie|token|id))["\x27]?\s*[:=]\s*["\x27]?[^\s"\x27;,]{4,}'
    r'|\b(?:AIza[a-z0-9_-]{35}|ya29\.[a-z0-9._-]{12,}|eyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}))')


def agy_message(row):
    text = string(row.get('content')).strip()
    if not text or row.get('status', 'DONE') != 'DONE' or row.get('tool_calls'):
        return '', ''
    if row.get('source') == 'USER_EXPLICIT' and row.get('type') == 'USER_INPUT':
        role = 'user'
        # Explicit inputs contain a separate IDE metadata envelope with private
        # paths and environment. Never fall back to it on partial/malformed tags.
        if '<USER_REQUEST>' in text or '</USER_REQUEST>' in text:
            if not text.startswith('<USER_REQUEST>') or text.count('<USER_REQUEST>') != 1 or text.count('</USER_REQUEST>') != 1:
                return '', ''
            text = text[len('<USER_REQUEST>'):text.index('</USER_REQUEST>')].strip()
        if '<ADDITIONAL_METADATA>' in text or CODEX_SYNTHETIC.search(text):
            return '', ''
    elif row.get('source') == 'MODEL' and row.get('type') == 'PLANNER_RESPONSE':
        role = 'assistant'
    else:
        return '', ''
    # Closed private sections are stripped by the common projector. Reject
    # unbalanced or nested markup (including truncation inside a hidden span).
    active = ''
    for tag in re.finditer(r'<(/?)(private|hide)\b[^>]*>', text, re.I):
        name = tag[2].lower()
        if tag[0].lower() != '<' + tag[1] + name + '>' or active != (name if tag[1] else ''):
            return '', ''
        active = '' if tag[1] else name
    if active or CREDENTIAL.search(text) or AGY_SECRET.search(text):
        return '', ''
    return role, text


def protected_cwd(cwd):
    path = os.path.normpath('/' + cwd.lstrip('/')) if cwd.startswith('/') else os.path.normpath(cwd)
    return any(path == root or path.startswith(root + '/') for root in ('/home/hr', '/data/home/hr'))


def agy_cut_role(row):
    fields = row.get('truncated_fields') or []
    if not isinstance(fields, list):
        raise Gap('invalid-message')
    if 'content' not in fields or row.get('status', 'DONE') != 'DONE' or row.get('tool_calls'):
        return ''
    if row.get('type') == 'PLANNER_RESPONSE' and row.get('source') == 'MODEL':
        return 'assistant'
    if row.get('type') != 'USER_INPUT' or row.get('source') != 'USER_EXPLICIT':
        return ''
    # The writer can shorten just the IDE envelope after a complete request.
    # Treat a missing closing tag or an ambiguous marker as a real source cut.
    content = string(row.get('content')).strip()
    body, end, extra = content.partition('</USER_REQUEST>')
    if (end and body.startswith('<USER_REQUEST>') and extra.lstrip().startswith('<ADDITIONAL_METADATA>')
            and '<truncated ' not in body and re.search(r'<truncated \d+ bytes>', extra)):
        return ''
    return 'user'


def proto_number(data, pos):
    value = 0
    for shift in range(0, 70, 7):
        if pos >= len(data):
            break
        byte = data[pos]
        pos += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, pos
    raise ValueError('invalid varint')


def proto_strings(data, wanted):
    """Read only the specified singular bytes fields of one protobuf message."""
    result, pos = {}, 0
    while pos < len(data):
        tag, pos = proto_number(data, pos)
        key, kind = tag >> 3, tag & 7
        if not key or (key in wanted and (kind != 2 or key in result)):
            raise ValueError('unexpected field')
        if kind == 0:
            _, pos = proto_number(data, pos)
        elif kind == 2:
            size, pos = proto_number(data, pos)
            if key in wanted:
                result[key] = data[pos:pos+size]
            pos += size
        elif kind in (1, 5):
            pos += 8 if kind == 1 else 4
        else:
            raise ValueError('unsupported wire type')
        if pos > len(data):
            raise ValueError('short field')
    return result


def agy_visible_payload(payload, role):
    # Version 0 stores the displayed text twice. Require both representations
    # to agree. Never search the blob for text or flatten adjacent fields.
    if role == 'assistant':
        fields = proto_strings(proto_strings(payload, {20})[20], {1, 8})
        if fields[1] == fields[8]:
            return fields[1]
    elif role == 'user':
        fields = proto_strings(proto_strings(payload, {19})[19], {2, 3})
        if fields[2] == proto_strings(fields[3], {1})[1]:
            return fields[2]
    raise ValueError('inconsistent visible text')


def agy_restore(home, uid, candidate, row, role):
    step = row.get('step_index')
    if not candidate.get('dbStamp') or type(step) is not int or not 0 <= step < 2**63:
        return None
    raw = string(row.get('content')).encode()
    parts = re.split(rb'\n<truncated ([1-9][0-9]{0,7}) bytes>\n', raw)
    if len(parts) != 3 or min(len(parts[0]), len(parts[2])) < 32:
        return None
    head, missing, tail = parts
    native = candidate['threadId'][4:]
    path = (*candidate['path'][:2], 'conversations', native + '.db')
    try:
        with beneath(home, path, FILE, uid) as fd:
            if file_stamp(os.fstat(fd))['stamp'] != candidate['dbStamp']:
                return None
            # Never create a journal or attach a live WAL. Once checkpointed,
            # the database stamp changes and unfilled cuts get another pass.
            uri = f'file:/proc/self/fd/{fd}?mode=ro&immutable=1'
            with closing(sqlite3.connect(uri, uri=True, timeout=0)) as db:
                db.execute('PRAGMA trusted_schema=OFF')
                db.execute('PRAGMA query_only=ON')
                db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, MAX_LINE)
                db.set_progress_handler(lambda: 1, 100000)
                if db.execute("SELECT count(*) FROM sqlite_schema WHERE type='table' "
                              "AND name IN ('trajectory_meta','steps') AND sql LIKE 'CREATE TABLE%'").fetchone() != (2,):
                    return None
                if db.execute('SELECT cascade_id FROM trajectory_meta LIMIT 2').fetchall() != [(native,)]:
                    return None
                found = db.execute('SELECT step_payload FROM steps WHERE idx=? AND step_type=? '
                                   'AND status=3 AND step_format=0 LIMIT 2', (step, 15 if role == 'assistant' else 14)).fetchall()
            if len(found) != 1 or file_stamp(os.fstat(fd))['stamp'] != candidate['dbStamp']:
                return None
            payload = found[0][0]
            if not isinstance(payload, bytes):
                return None
            visible = agy_visible_payload(memoryview(payload), role).tobytes()
            if role == 'user' and head.startswith(b'<USER_REQUEST>\n'):
                _, closing_tag, extra = tail.partition(b'\n</USER_REQUEST>')
                if not closing_tag:
                    return None
                visible = b'<USER_REQUEST>\n' + visible + closing_tag + extra
            if (len(visible) == len(head) + int(missing) + len(tail) and len(visible) <= MAX_TEXT
                    and visible.startswith(head) and visible.endswith(tail)):
                return visible.decode('utf-8')
    except (OSError, sqlite3.Error, Gap, KeyError, ValueError):
        pass  # No verified replacement: retain sourceCuts and the safe fragment.
    return None


def record_lines(source, candidate, prior, limit, compressed, home, uid):
    offset, digest, append = 0, hashlib.sha256(), False
    if prior and not compressed and prior['inode'] == candidate['inode'] and 0 < prior['bytesConsumed'] < candidate['size']:
        digest = prefix_digest(source, prior['bytesConsumed'])
        if digest.hexdigest() == prior['prefixHash']:
            offset, append = prior['bytesConsumed'], True
        else:
            source.seek(0)
            digest = hashlib.sha256()
    start = offset
    seen_meta = bool(append and prior.get('seenMeta'))
    complete, segments, text_bytes = True, [], 0
    metadata, latest, terminated = {}, '', True
    end = limit if compressed else candidate['size']
    agy = candidate['threadId'].startswith('agy:')
    cuts = []
    recovered = 0
    claude = candidate['threadId'].startswith('claudemuka:')
    native_id = candidate['threadId'].removeprefix('claudemuka:')
    while offset < end:
        remaining = end - offset
        line = source.readline(min(remaining, MAX_LINE) + (1 if compressed else 0))
        if not line:
            if not compressed:
                raise Gap('rollout-changed')
            break
        if len(line) > remaining:
            raise Gap('rollout-too-large' if compressed else 'rollout-changed')
        if len(line) > MAX_LINE or (len(line) == MAX_LINE and not line.endswith(b'\n') and len(line) < remaining):
            raise Gap('rollout-line-too-large')
        terminated = line.endswith(b'\n')
        try:
            row = json.loads(line) if line.strip() else None
        except (ValueError, RecursionError):
            if not terminated and not compressed and not candidate['archived']:
                complete = False
                terminated = True  # Offset still points at the preceding newline.
                break
            raise Gap('invalid-rollout-line') from None
        offset += len(line)
        digest.update(line)
        if not line.strip():
            continue
        if not isinstance(row, dict):
            raise Gap('invalid-rollout-line')
        timestamp = string(row.get('timestamp'))
        if agy:
            timestamp = string(row.get('created_at'))
            if protected_cwd(string(row.get('cwd'))) or re.search(r'/(?:data/)?home/hr(?:/|\b)', string(row.get('content'))):
                raise Restricted()
            cut = agy_cut_role(row)
            full = None
            if cut and (cut == 'user' or seen_meta):
                full = agy_restore(home, uid, candidate, row, cut)
                if full is not None:
                    if re.search(r'/(?:data/)?home/hr(?:/|\b)', full):
                        raise Restricted()
                    row['content'] = full
                    cut = ''
            role, text = agy_message(row)
            if role and full is not None:
                recovered += 1
            if role == 'user' and text:
                seen_meta = True
            if cut and (cut == 'user' or seen_meta):
                cuts.append(dict(role=cut, timestamp=timestamp))
            if not seen_meta:
                continue
        elif claude:
            cwd = string(row.get('cwd'))
            if protected_cwd(cwd):
                raise Restricted()
            if cwd and not seen_meta:
                metadata = dict(cwd=cwd)
                seen_meta = True
            role, text = claude_message(row, native_id)
        else:
            payload = row.get('payload')
            if not isinstance(payload, dict):
                continue
            if row.get('type') in ('session_meta', 'turn_context') and protected_cwd(string(payload.get('cwd'))):
                raise Restricted()
            if row.get('type') == 'session_meta' and not seen_meta:
                if payload.get('id') and payload['id'] != candidate['threadId']:
                    raise Gap('thread-id-mismatch')
                cwd = string(payload.get('cwd'))
                metadata = dict(cwd=cwd, title=safe_title(string(payload.get('title'))))
                seen_meta = True
            latest = max(latest, timestamp)
            role = payload.get('role')
            if row.get('type') != 'response_item' or payload.get('type') != 'message' or role not in ('user', 'assistant'):
                continue
            parts = payload.get('content')
            if not isinstance(parts, list):
                raise Gap('invalid-message')
            accepted_types = ('input_text', 'text', None) if role == 'user' else ('output_text', 'text', None)
            text = '\n'.join(part['text'] for part in parts if isinstance(part, dict)
                             and part.get('type') in accepted_types and isinstance(part.get('text'), str)
                             and not CODEX_SYNTHETIC.search(part['text']) and not CREDENTIAL.search(part['text']))
        if text.strip():
            latest = max(latest, timestamp)
            text_bytes += len(text.encode('utf-8'))
            if text_bytes > MAX_TEXT:
                raise Gap('rollout-text-too-large')
            segments.append(dict(role=role, timestamp=timestamp, text=text))
    if compressed and offset == end and source.read(1):
        raise Gap('rollout-too-large')
    return dict(append=append, complete=complete, sourceCuts=cuts, recovered=recovered,
                segments=segments, metadata=dict(metadata, timestamp=latest),
                bytesConsumed=offset, prefixHash=digest.hexdigest(), bytesParsed=offset-start,
                resumable=not compressed and terminated, seenMeta=seen_meta)


def read_candidate(home, uid, candidate, prior, limit):
    if candidate['size'] > limit:
        raise Gap('rollout-too-large')
    with beneath(home, candidate['path'], FILE, uid) as fd, os.fdopen(fd, 'rb', closefd=False) as file:
        first = os.fstat(fd)
        if candidate['stamp'] != file_stamp(first)['stamp']:
            raise Gap('rollout-changed')
        compressed = candidate['path'][-1].endswith('.zst')
        with stream(file, compressed) as source:
            result = record_lines(source, candidate, prior, limit, compressed, home, uid)
        last = os.fstat(fd)
        # Parse a fixed prefix of a live file. Growth is checked against its
        # full digest on the next pass; replacement or truncation can be retried.
        if file_stamp(first)['stamp'] != file_stamp(last)['stamp'] and (compressed or last.st_size <= first.st_size):
            raise Gap('rollout-changed')
        return result


def collect(home, home_path, uid, limit, claudemuka_only=False, archive_limit=None):
    candidates, gaps = claude_inventory(home, uid)
    if not claudemuka_only:
        codex, codex_gaps = codex_inventory(home, uid, limit)
        agy, agy_gaps = agy_inventory(home, uid)
        candidates += codex + agy
        gaps = sorted(set(gaps + codex_gaps + agy_gaps))
    emit('scan', threads=len(candidates), gaps=gaps)
    for candidate in candidates:
        absolute = str(home_path.joinpath(*candidate['path']))
        if Path(os.path.abspath(absolute)) != Path(absolute) or not Path(absolute).is_relative_to(home_path):
            raise Gap('unsafe-path')
        # Only uncompressed Codex archives have a known fixed end and no
        # decompression risk. Keep the live, compressed and title limits intact.
        plain_archive = candidate['archived'] and candidate['path'][-1].endswith('.jsonl')
        read_limit = archive_limit if plain_archive and archive_limit is not None else limit
        emit('candidate', **{**candidate, 'path': absolute, 'readLimit': read_limit})
        request = receive()
        if request.get('skip') is True:
            emit('skipped')
            continue
        try:
            result = read_candidate(home, uid, candidate, request.get('prior'), read_limit)
            emit('record', **result)
        except Restricted:
            emit('restricted')
        except Gap as error:
            emit('gap', reason=str(error))
        except (OSError, ValueError, RecursionError):
            emit('gap', reason='rollout-unavailable')
    emit('end')


def main():
    uid = os.getuid()
    account = pwd.getpwuid(uid)
    path = Path(account.pw_dir)
    mode = os.fstat(1).st_mode
    if (not uid or uid != os.geteuid() or len(sys.argv) != 2 or account.pw_name != sys.argv[1]
            or path.parent != Path('/data/home') or path.name != account.pw_name
            or account.pw_name in ('hr', 'index', 'muka') or account.pw_name.startswith('cdxrepro')
            or not (stat.S_ISFIFO(mode) or stat.S_ISSOCK(mode))):
        raise ValueError('source UID required')
    options = receive()
    limit = options['maxBytes']
    if type(limit) is not int or not 0 < limit <= MAX_FILE:
        raise ValueError('invalid read limit')
    # /data/home is searchable by ordinary accounts but cannot be listed.
    with opened(None, '/', TRAVERSE) as root, opened(root, 'data', TRAVERSE) as data:
        with opened(data, 'home', TRAVERSE) as parent, opened(parent, account.pw_name, DIR, uid) as home:
            collect(home, path, uid, limit, options.get('claudemukaOnly') is True,
                    MAX_PLAIN_ARCHIVE if limit == MAX_FILE else limit)


if __name__ == '__main__':
    try:
        main()
    except (Gap, OSError, ValueError, KeyError, RecursionError):
        sys.exit(1)
