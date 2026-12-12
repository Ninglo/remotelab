import { copyFile, chmod, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setIsolatedTestHome } from '../isolate-test-environment.mjs';

// Even a custom codex-json test binary is routed through the account pool.
export async function setupHttpCodexAccount(home) {
  setIsolatedTestHome(home);
  process.env.CODEX_HOME = process.env.REMOTELAB_MACHINE_CODEX_HOME = join(home, '.codex');
  await mkdir(process.env.CODEX_HOME, { recursive: true });
  const binary = join(home, 'account-fixture');
  await copyFile(new URL('./codex-session-routing.cjs', import.meta.url), binary);
  await chmod(binary, 0o755);
  const { codexAccounts } = await import('../../lib/codex-accounts.mjs');
  const account = await codexAccounts.account();
  await writeFile(join(account.home, 'fixture.json'), JSON.stringify({ id: 'synthetic' }));
  await writeFile(join(account.home, 'auth.json'), JSON.stringify({ tokens: { account_id: 'fixture',
    id_token: 'x.' + Buffer.from(JSON.stringify({ sub: 'synthetic' })).toString('base64url') + '.x' } }));
  await codexAccounts.refresh(account.id, binary);
}
