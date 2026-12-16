#!/usr/bin/env node
// SG provisioning only. The history reader never modifies the source account.
import { execFile } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
import { join } from 'node:path';
import { boundSgAccount, readSgCodexBindings, SG_CODEX_BINDINGS_FILE } from '../../lib/sg-codex-content-store.mjs';
import { assignmentLease } from './assignment-lease.mjs';

const run = promisify(execFile);
const seed = String.raw`
import os, pwd, stat, sys
name, expected, mode = sys.argv[1:]
uid = os.getuid()
p = pwd.getpwuid(uid)
if not uid or uid != os.geteuid() or uid != int(expected) or p.pw_name != name or p.pw_dir != '/data/home/' + name:
    sys.exit(1)
source = '/etc/codex/skills/team-skill-directory/SKILL.md'
info = os.lstat(source)
if not stat.S_ISREG(info.st_mode) or info.st_uid or info.st_mode & 0o022 or not os.access(source, os.R_OK):
    sys.exit(1)
flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
def provision(route):
    fd = os.open(p.pw_dir, flags)
    try:
        for part in (*route, 'team-skill-directory'):
            if os.fstat(fd).st_uid != uid:
                raise ValueError()
            try:
                child = os.open(part, flags, dir_fd=fd)
            except FileNotFoundError:
                if mode != 'apply':
                    return 'missing'
                os.mkdir(part, 0o700, dir_fd=fd)
                child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        if os.fstat(fd).st_uid != uid:
            raise ValueError()
        try:
            target = os.readlink('SKILL.md', dir_fd=fd)
            return 'linked' if target == source else 'preserved'
        except FileNotFoundError:
            if mode != 'apply':
                return 'missing'
            os.symlink(source, 'SKILL.md', dir_fd=fd)
            return 'installed'
        except OSError:
            return 'preserved'
    finally:
        os.close(fd)
print(provision(('.gemini', 'config', 'skills')))
`;
const { values } = parseArgs({ options: {
  all: { type: 'boolean' }, account: { type: 'string' }, apply: { type: 'boolean' },
} });
if (!!values.all === !!values.account) throw new Error('Specify --account NAME or --all [--apply]');
const bindings = await readSgCodexBindings();
const names = values.all ? Object.keys(bindings).filter(n => boundSgAccount(n, bindings)).sort() : [values.account];
for (const name of names) {
  if (!boundSgAccount(name, bindings)) throw new Error('Binding required');
  const lease = assignmentLease({ file: join(SG_CODEX_BINDINGS_FILE, '..', 'assignment.lock'),
    resolveCurrent: async () => boundSgAccount(name, await readSgCodexBindings()) });
  try {
    const result = await lease.underGrant(async binding => {
      const { stdout } = await run('/usr/bin/sudo', ['-n', '-u', name, '--', '/usr/bin/python3', '-I', '-B',
        '-c', seed, name, String(binding.uid), values.apply ? 'apply' : 'check'],
      { cwd: '/', timeout: 5000, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8' } });
      return stdout.trim();
    });
    console.log(name, result);
  } catch {
    process.exitCode = 1;
    console.error(name, 'unavailable');
  }
}
