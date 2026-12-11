import { spawn } from 'node:child_process';
import { dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readReferencePatterns } from '../chat/request-access-guard.mjs';
import { SG_CODEX_GUARD_FILE, US_CLAUDE_BINDINGS_FILE, US_CLAUDE_CONTENT_DIR } from '../lib/sg-codex-content-store.mjs';
import { syncSgCodexContent } from './sg-codex-content.mjs';

export async function syncUsClaudeContent({
  bindingsFile = US_CLAUDE_BINDINGS_FILE,
  sshConfig = process.env.REMOTELAB_US_CLAUDE_SSH_CONFIG || '',
  guardFile = process.env.REMOTELAB_REQUEST_ACCESS_GUARD || SG_CODEX_GUARD_FILE,
  account, dryRun = false,
} = {}) {
  if (!isAbsolute(bindingsFile) || !isAbsolute(sshConfig) || !isAbsolute(guardFile))
    throw Error('US_CLAUDE_CONFIG_REQUIRED');
  const policy = JSON.stringify(await readReferencePatterns(guardFile));
  return syncSgCodexContent({ account, dryRun, bindingsFile, guardFile, root: US_CLAUDE_CONTENT_DIR,
    lockFile: join(dirname(bindingsFile), 'assignment.lock'), homeFor: name => `/home/${name}`,
    claudemukaOnly: true, fullProjection: true, sourceOptions: { policy },
    openSource(name, binding) {
      if (!/^[a-z][a-z0-9_-]{1,31}$/.test(name) || !Number.isSafeInteger(binding.uid) || binding.uid < 1000)
        throw Error('US_CLAUDE_ACCOUNT_INVALID');
      return spawn('/usr/bin/ssh', ['-F', sshConfig, '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
        '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=8',
        '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=2', '-l', 'ubuntu', 'muka-us-export',
        '/usr/bin/sudo', '-n', '/usr/local/sbin/muka-user', 'export-sessions', name, String(binding.uid)],
      { cwd: '/', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8' }, stdio: ['pipe', 'pipe', 'ignore'] });
    },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, ...rest] = process.argv.slice(2);
  try {
    if (mode !== 'dry-run' || rest.length > 1) throw Error('usage');
    const accounts = await syncUsClaudeContent({ account: rest[0], dryRun: true });
    console.log(JSON.stringify({ accounts }));
    if (accounts.some(report => report.gaps.length)) process.exitCode = 2;
  } catch {
    console.error('US Claude dry-run unavailable. Usage: us-claude-content.mjs dry-run [ACCOUNT]');
    process.exitCode = 1;
  }
}
