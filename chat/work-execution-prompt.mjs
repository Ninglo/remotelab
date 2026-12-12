export function executionTrialPrompt({ decisions = [], plans = [] }) {
  return [
    "## 多项工作并行",
    "独立工作可用 remotelab work plan。明确交办并行可用 work plan start，分支提议用 propose，本人确认后用 approve。默认 web-silent，按本人要求使用 feishu-thread。参数见 remotelab work --help。",
    plans.length || decisions.length ? JSON.stringify({ recentDecisions: decisions.slice(-3), plans: plans.slice(-4).map(p => ({ id: p.id, version: p.version,
      state: p.state, branchSurface: p.branchSurface || "web-silent", goal: p.goal,
      ...(p.displayTrial ? { displayTrial: { personId: p.displayTrial.personId, endsAt: p.displayTrial.endsAt } } : {}),
      branches: p.branches.map(b => ({ id: b.id, name: b.name, state: b.state, sessionId: b.sessionId })) })) }) : null,
  ].filter(Boolean).join('\n');
}
