#!/usr/bin/env node
import { spawn } from 'child_process';

const [, , ...args] = process.argv;

if (args.length === 0) {
  console.error('Usage: node scripts/run-with-clean-instance-env.mjs <command> [args...]');
  process.exit(1);
}

const env = { ...process.env };
delete env.REMOTELAB_INSTANCE_ROOT;
delete env.REMOTELAB_CONFIG_DIR;
delete env.REMOTELAB_MEMORY_DIR;
delete env.REMOTELAB_WORK_ROOT_DIR;
delete env.REMOTELAB_MACHINE_CODEX_HOME;
delete env.REMOTELAB_MACHINE_PI_AGENT_DIR;
delete env.PI_CODING_AGENT_DIR;
delete env.REMOTELAB_USER_SHELL_ENV_B64;
delete env.REMOTELAB_PROJECT_ROOT;
delete env.REMOTELAB_CHAT_BASE_URL;
delete env.REMOTELAB_FEISHU_GROUP_MESSAGE_BASELINE;
delete env.REMOTELAB_HR_POLICY_CONFIG;
delete env.REMOTELAB_PERSONAL_CODEX_PERSON_IDS;
delete env.REMOTELAB_PERSONAL_ANTIGRAVITY;
delete env.REMOTELAB_PUBLIC_ANTIGRAVITY_BINDER_PERSON_IDS;
delete env.REMOTELAB_CLAUDE_CODEX_TASK_HANDOFF;
delete env.REMOTELAB_PLANNED_CODEX_EXECUTION;
env.REMOTELAB_DISABLE_SYSTEMD_DETACHED_RUNNER = '1';

const child = spawn(args[0], args.slice(1), {
  stdio: 'inherit',
  env,
  shell: false,
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});

child.on('error', (error) => {
  console.error(error.message || String(error));
  process.exit(1);
});
