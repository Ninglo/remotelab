import { resolve, join } from 'path';
import { chmod, copyFile, mkdir, writeFile } from 'node:fs/promises';

const INHERITED_INSTANCE_ENV_KEYS = [
  'REMOTELAB_INSTANCE_ROOT',
  'REMOTELAB_CONFIG_DIR',
  'REMOTELAB_FEISHU_GROUP_MESSAGE_BASELINE',
  'REMOTELAB_HR_POLICY_CONFIG',
  'REMOTELAB_PERSONAL_CODEX_PERSON_IDS',
  'REMOTELAB_PERSONAL_ANTIGRAVITY',
  'REMOTELAB_PUBLIC_ANTIGRAVITY_BINDER_PERSON_IDS',
  'REMOTELAB_CLAUDE_CODEX_TASK_HANDOFF',
  'REMOTELAB_PLANNED_CODEX_EXECUTION',
  'REMOTELAB_MEMORY_DIR',
  'REMOTELAB_MACHINE_CODEX_HOME',
  'REMOTELAB_MACHINE_PI_AGENT_DIR',
  'PI_CODING_AGENT_DIR',
];

export function setIsolatedTestHome(home) {
  const normalizedHome = typeof home === 'string' ? home.trim() : '';
  if (!normalizedHome) throw new Error('A test home is required');

  process.env.HOME = resolve(normalizedHome);
  for (const key of INHERITED_INSTANCE_ENV_KEYS) delete process.env[key];
  process.env.REMOTELAB_MACHINE_CODEX_HOME = join(process.env.HOME, '.codex');
  process.env.CODEX_HOME = process.env.REMOTELAB_MACHINE_CODEX_HOME;
  process.env.REMOTELAB_DISABLE_SYSTEMD_DETACHED_RUNNER = '1';
}

// The account allocator asks the CLI for live status, even for a fake-native
// protocol peer. Resolve both operations inside the disposable fixture.
export async function seedNativeTestAccount(root, config, bin) {
  const home = join(root, '.codex');
  const account = { type: 'chatgpt', email: 'fixture@example.invalid' };
  await mkdir(home);
  await copyFile(new URL('./fixtures/codex-account.cjs', import.meta.url), join(bin, 'codex'));
  await chmod(join(bin, 'codex'), 0o755);
  await writeFile(join(home, 'provider.json'), JSON.stringify({
    account, limits: { rateLimits: { primary: { usedPercent: 0, windowDurationMins: 300 } } },
  }));
  await writeFile(join(home, 'auth.json'), '{"tokens":{}}', { mode: 0o600 });
  await mkdir(join(config, 'codex-accounts'));
  await writeFile(join(config, 'codex-accounts', 'accounts.json'), JSON.stringify({
    version: 1, activeId: 'default', autoSwitch: false, accounts: [{ id: 'default', home, account }],
  }));
  return home;
}
