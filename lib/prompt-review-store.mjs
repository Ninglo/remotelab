import { needsRiskCalibration, REVIEW_RULE_HASH } from '../chat/prompt-review-policy.mjs';

const initialized = new WeakSet();
export const reviewRank = { none: 0, low: 1, medium: 2, high: 3, critical: 4 };
const levels = Object.keys(reviewRank);
const age = value => Date.parse(value) || 0;
const decode = value => value == null ? null : JSON.parse(value);
const isLive = pid => {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
};

// Invoked by the existing SQLite worker, never on the HTTP event loop. Only
// locators, fingerprints, derived review results and receipts are persisted.
export function promptReviewOperation(db, prepare, { action, ...args }) {
  if (!initialized.has(db)) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS prompt_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS prompt_file(
        key TEXT PRIMARY KEY, stamp TEXT NOT NULL, seen TEXT NOT NULL,
        session TEXT NOT NULL, gaps TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS prompt_source(
        id TEXT PRIMARY KEY, file TEXT NOT NULL REFERENCES prompt_file(key) ON DELETE CASCADE,
        field_order INTEGER NOT NULL, value TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS prompt_source_file ON prompt_source(file);
      CREATE TABLE IF NOT EXISTS prompt_segment(
        id TEXT PRIMARY KEY, refs INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'pending', severity INTEGER NOT NULL DEFAULT -1,
        priority INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
        reviewed_at INTEGER NOT NULL DEFAULT 0, value TEXT);
      CREATE INDEX IF NOT EXISTS prompt_queue ON prompt_segment(priority DESC,id)
        WHERE refs>0 AND priority>=0;
      CREATE INDEX IF NOT EXISTS prompt_risk ON prompt_segment(severity DESC,reviewed_at DESC,id) WHERE refs>0;
      CREATE INDEX IF NOT EXISTS prompt_recent ON prompt_segment(reviewed_at DESC,severity DESC,id) WHERE refs>0;
      CREATE TABLE IF NOT EXISTS prompt_piece(
        source TEXT NOT NULL REFERENCES prompt_source(id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL, segment TEXT NOT NULL, line INTEGER NOT NULL,
        start INTEGER NOT NULL, chars INTEGER NOT NULL, PRIMARY KEY(source,ordinal));
      CREATE INDEX IF NOT EXISTS prompt_piece_segment ON prompt_piece(segment,source,ordinal);
      CREATE TRIGGER IF NOT EXISTS prompt_piece_added AFTER INSERT ON prompt_piece BEGIN
        INSERT INTO prompt_segment(id,refs) VALUES(NEW.segment,1)
          ON CONFLICT(id) DO UPDATE SET refs=refs+1;
      END;
      CREATE TRIGGER IF NOT EXISTS prompt_piece_removed AFTER DELETE ON prompt_piece BEGIN
        UPDATE prompt_segment SET refs=refs-1 WHERE id=OLD.segment;
      END;
      CREATE TABLE IF NOT EXISTS prompt_attempt(id TEXT PRIMARY KEY, state TEXT NOT NULL, value TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS prompt_attempt_started ON prompt_attempt(id) WHERE state='started';
    `);
    initialized.add(db);
  }

  const sql = query => prepare(db, query);
  const meta = key => decode(sql('SELECT value FROM prompt_meta WHERE key=?').get(key)?.value);
  const setMeta = (key, value) => sql(`INSERT INTO prompt_meta VALUES(?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(key, JSON.stringify(value));
  const tx = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const result = id => decode(sql('SELECT value FROM prompt_segment WHERE id=?').get(id)?.value);
  const writeResult = row => {
    const severity = row.state === 'reviewed' ? Math.max(0, ...row.findings.map(f => reviewRank[f.severity] || 0)) : -1;
    const calibration = needsRiskCalibration(row);
    const retry = calibration ? row.calibration : row;
    const priority = (row.state === 'reviewed' && !calibration) || retry?.attempts >= 3 ? -1 : calibration ? severity : 0;
    sql(`INSERT INTO prompt_segment(id,state,severity,priority,retry_at,reviewed_at,value) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET state=excluded.state,severity=excluded.severity,priority=excluded.priority,
      retry_at=excluded.retry_at,reviewed_at=excluded.reviewed_at,value=excluded.value`)
      .run(row.id, row.state, severity, priority, age(retry?.retryAt), age(row.reviewedAt), JSON.stringify(row));
  };
  const writeAttempt = (id, value) => sql(`INSERT INTO prompt_attempt VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET state=excluded.state,value=excluded.value`).run(id, value.state, JSON.stringify(value));
  const reference = (id, source = '') => {
    const row = source
      ? sql(`SELECT s.value, p.line, p.start, p.chars FROM prompt_piece p JOIN prompt_source s ON s.id=p.source
          WHERE p.segment=? AND p.source=? ORDER BY p.ordinal LIMIT 1`).get(id, source)
      : sql(`SELECT s.value, p.line, p.start, p.chars FROM prompt_piece p JOIN prompt_source s ON s.id=p.source
          WHERE p.segment=? ORDER BY s.file,s.field_order,p.ordinal LIMIT 1`).get(id);
    return row && { source: decode(row.value), startLine: row.line, start: row.start, chars: row.chars };
  };

  switch (action) {
    case 'worker': return isLive(meta('owner')?.pid);
    case 'claim': return tx(() => {
      if (isLive(meta('owner')?.pid)) return false;
      setMeta('owner', args.owner);
      return true;
    });
    case 'release': return tx(() => {
      if (meta('owner')?.token === args.token) setMeta('owner', null);
    });
    case 'meta': return meta(args.key);
    case 'set-meta': setMeta(args.key, args.value); return;
    case 'results': return args.ids.map(result);
    case 'import': return tx(() => {
      for (const row of args.results || []) writeResult(row);
      for (const [id, attempt] of args.attempts || []) writeAttempt(id, attempt);
    });
    case 'policy': return tx(() => {
      if (meta('policy') === REVIEW_RULE_HASH) return;
      const outdated = `state='reviewed' AND severity>=3 AND coalesce(json_extract(value,'$.reviewRuleHash'),'')<>?`;
      sql(`UPDATE prompt_segment SET
        priority=CASE WHEN ${outdated} AND coalesce(json_extract(value,'$.calibration.attempts'),0)<3 THEN severity
          WHEN state='reviewed' OR coalesce(json_extract(value,'$.attempts'),0)>=3 THEN -1 ELSE 0 END,
        retry_at=CASE WHEN ${outdated} THEN coalesce(CAST(unixepoch(json_extract(value,'$.calibration.retryAt'),'subsec')*1000 AS INTEGER),0)
          ELSE coalesce(CAST(unixepoch(json_extract(value,'$.retryAt'),'subsec')*1000 AS INTEGER),0) END
        WHERE value IS NOT NULL`).run(REVIEW_RULE_HASH, REVIEW_RULE_HASH);
      setMeta('policy', REVIEW_RULE_HASH);
    });
    case 'seen': return tx(() => args.files.map(({ key, stamp }) => {
      const row = sql('SELECT session FROM prompt_file WHERE key=? AND stamp=?').get(key, stamp);
      if (row) sql('UPDATE prompt_file SET seen=? WHERE key=?').run(args.scan, key);
      return row?.session ?? null;
    }));
    case 'files': return tx(() => {
      for (const file of args.files) {
        sql('DELETE FROM prompt_source WHERE file=?').run(file.key);
        sql(`INSERT INTO prompt_file VALUES(?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET
          stamp=excluded.stamp,seen=excluded.seen,session=excluded.session,gaps=excluded.gaps`)
          .run(file.key, file.stamp, args.scan, file.sessionId, JSON.stringify(file.gaps));
        for (const [fieldOrder, { source, pieces }] of file.sources.entries()) {
          sql('INSERT INTO prompt_source VALUES(?,?,?,?)').run(source.id, file.key, fieldOrder, JSON.stringify(source));
          for (const [i, p] of pieces.entries()) {
            sql('INSERT INTO prompt_piece VALUES(?,?,?,?,?,?)').run(source.id, i, p.id, p.startLine, p.start, p.chars);
          }
        }
      }
    });
    case 'scan-complete': return tx(() => {
      sql('DELETE FROM prompt_file WHERE seen<>?').run(args.scan);
      sql('DELETE FROM prompt_segment WHERE refs=0 AND value IS NULL').run();
      setMeta('run', args.run);
    });
    case 'queue': return sql(`SELECT id,priority FROM prompt_segment WHERE refs>0 AND priority>=0 AND retry_at<=?
      AND (priority < ? OR (priority=? AND id>?)) ORDER BY priority DESC,id LIMIT 100`)
      .all(args.cutoff, args.priority, args.priority, args.id)
      .map(row => ({ ...row, ...reference(row.id), prior: result(row.id) }));
    case 'started': return sql("SELECT id,value FROM prompt_attempt WHERE state='started' ORDER BY id LIMIT 32")
      .all().map(row => [row.id, decode(row.value)]);
    case 'batch': return tx(() => {
      for (const row of args.results || []) writeResult(row);
      writeAttempt(args.id, args.attempt);
      if (args.run) setMeta('run', args.run);
    });
    case 'source': return decode(sql('SELECT value FROM prompt_source WHERE id=?').get(args.id)?.value);
    case 'summary':
    case 'page': break;
    default: throw Error(`Unknown Prompt review operation: ${action}`);
  }

  // The worker and HTTP server use separate connections. One read transaction
  // gives the counts, pagination and evidence the same committed view.
  db.exec('BEGIN');
  try {
    const run = meta('run');
    const workerRunning = isLive(meta('owner')?.pid);
    if (!run) return { workerRunning, rows: [], total: 0 };
    const counts = sql(`SELECT state,severity,count(*) AS n FROM prompt_segment WHERE refs>0 GROUP BY state,severity`).all();
    const stateCount = state => counts.filter(x => x.state === state).reduce((n, x) => n + x.n, 0);
    const risks = Object.fromEntries(levels.map((level, i) => [level, counts.find(x => x.severity === i && x.state === 'reviewed')?.n || 0]));
    const bySource = sql(`SELECT json_extract(value,'$.kind') AS kind,count(*) AS sources FROM prompt_source GROUP BY kind`).all();
    const sourceCount = bySource.reduce((n, row) => n + row.sources, 0);
    const unfinished = sql(`SELECT count(*) AS n FROM prompt_source s WHERE EXISTS (
      SELECT 1 FROM prompt_piece p JOIN prompt_segment g ON g.id=p.segment WHERE p.source=s.id AND g.state<>'reviewed')`).get().n;
    const coverage = {
      sources: sourceCount, fullyReviewed: sourceCount - unfinished, partialOrPending: unfinished,
      uniqueSegments: counts.reduce((n, x) => n + x.n, 0), reviewed: stateCount('reviewed'),
      failed: stateCount('failed'), pending: stateCount('pending'),
      deduplicatedOccurrences: sql('SELECT coalesce(sum(refs-1),0) AS n FROM prompt_segment WHERE refs>0').get().n,
      unreadable: sql('SELECT coalesce(sum(json_array_length(gaps)),0) AS n FROM prompt_file').get().n,
      gaps: sql(`SELECT j.value FROM prompt_file f,json_each(f.gaps) j WHERE f.gaps<>'[]' LIMIT 100`).all().map(x => decode(x.value)),
      unknownWireCoverage: true,
      bySource: ['manifest', 'native-input', 'background'].map(kind => bySource.find(row => row.kind === kind) ?? { kind, sources: 0 }),
    };
    const calibration = sql(`SELECT
      count(*) FILTER (WHERE json_extract(value,'$.reviewRuleHash')=?) AS currentPolicyReviewed,
      count(*) FILTER (WHERE state='reviewed' AND severity>=3 AND coalesce(json_extract(value,'$.reviewRuleHash'),'')<>?) AS pending,
      count(*) FILTER (WHERE state='reviewed' AND severity>=3 AND coalesce(json_extract(value,'$.reviewRuleHash'),'')<>?
        AND json_extract(value,'$.calibration.state')='failed') AS failed,
      count(*) FILTER (WHERE state='reviewed' AND severity<3 AND coalesce(json_extract(value,'$.reviewRuleHash'),'')<>?) AS carriedForward,
      count(*) FILTER (WHERE json_array_length(value,'$.contextNotes')>0 AND json_array_length(value,'$.findings')=0) AS contextOnly
      FROM prompt_segment WHERE refs>0`).get(...Array(4).fill(REVIEW_RULE_HASH));
    const usage = sql(`SELECT count(*) AS calls, count(json_extract(value,'$.usage')) AS measuredCalls,
      coalesce(sum(json_extract(value,'$.usage.inputTokens')),0) AS inputTokens,
      coalesce(sum(json_extract(value,'$.usage.cachedInputTokens')),0) AS cachedInputTokens,
      coalesce(sum(json_extract(value,'$.usage.outputTokens')),0) AS outputTokens,
      coalesce(sum(json_extract(value,'$.elapsedMs')),0) AS elapsedMs,
      coalesce(sum(json_extract(value,'$.cost.estimatedCostUsd')),0) AS estimatedCostUsd,
      count(json_extract(value,'$.cost')) AS estimatedCalls FROM prompt_attempt`).get();
    const summary = { ...run, workerRunning, coverage, risks, calibration, usage: { ...usage,
      costSource: 'repository model-pricing estimate; not an invoice', billedCostUsd: null } };
    if (action === 'summary') return summary;

    const { severity, state, sourceId, offset, sort } = args;
    const conditions = ['g.refs>0'], params = [];
    if (severity.length) {
      conditions.push('g.severity IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(severity));
    }
    if (state) { conditions.push('g.state=?'); params.push(state); }
    if (sourceId) {
      conditions.push('EXISTS (SELECT 1 FROM prompt_piece p WHERE p.segment=g.id AND p.source=?)');
      params.push(sourceId);
    }
    const where = conditions.join(' AND ');
    const total = sql(`SELECT count(*) AS n FROM prompt_segment g WHERE ${where}`).get(...params).n;
    const order = sort === 'time' ? 'reviewed_at DESC,severity DESC' : 'severity DESC,reviewed_at DESC';
    const rows = sql(`SELECT id,refs,state,severity,value FROM prompt_segment g WHERE ${where}
      ORDER BY ${order},id LIMIT 50 OFFSET ?`).all(...params, offset)
      .map(row => ({ ...row, value: decode(row.value), ...reference(row.id, sourceId) }));
    return { ...summary, total, rows };
  } finally { db.exec('COMMIT'); }
}
