import { ByteBudgetCache, cacheBudgetBytes } from './byte-budget-cache.mjs';
import { coldSession } from './session-activity.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, readdir, unlink, link } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { writeDurableJson, serialQueue } from './durable-records.mjs';

export const CATALOG_SCHEMA = 'session-catalog-v1';
export const REFERENCE_SCHEMA = 'session-catalog-v2';
const referenceMode = data => data?.schema === REFERENCE_SCHEMA;
const indexed = data => data?.schema === CATALOG_SCHEMA || referenceMode(data);
const liveHashes = data => new Set([...Object.values(data.records), ...Object.values(data.externalRefs || {})]);
const digest = text => createHash('sha256').update(text).digest('hex');
const version = s => `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;

export { withFileLock as withCatalogLock } from './file-lock.mjs';
import { withFileLock as withCatalogLock } from './file-lock.mjs';

// Directory consumers need routing, ownership, status and work links. Keep
// bulky cold fields encoded in the one shared snapshot. Enumerable accessors
// preserve full export and copy-on-write semantics for bulk operations. Point
// reads use the original verified file and their own bounded cache.
const packed = new WeakSet();
function deferredJson(bytes) {
  return { enumerable: true, configurable: true, get: () => JSON.parse(bytes.toString('utf8')) };
}
function packColdRow(value) {
  const row = { ...value };
  if (value.systemPrompt) Object.defineProperty(row, 'systemPrompt',
    deferredJson(Buffer.from(JSON.stringify(value.systemPrompt))));
  if (value.workAwareness?.intents?.length) {
    row.workAwareness = { ...value.workAwareness };
    Object.defineProperty(row.workAwareness, 'intents',
      deferredJson(Buffer.from(JSON.stringify(value.workAwareness.intents))));
  }
  packed.add(row);
  return row;
}

export function createSessionCatalog(file, { normalize = value => value } = {}) {
  const directory = `${file}.records`;
  let cached = null, loading = null;
  // A full scan must never evict the point-read working set. Reuse one immutable
  // directory across revisions by content hash, including external writers.
  let directoryRows = new Map(), initialScan = null;
  const pendingReads = new Map(), identities = new WeakMap();
  const points = new ByteBudgetCache(cacheBudgetBytes('REMOTELAB_SESSION_POINT_CACHE_MIB', 32),
    entry => entry.bytes * 2 + 256);
  const queue = serialQueue();
  async function snapshot() {
    let s;
    try { s = await stat(file); } catch (error) { if (error.code === 'ENOENT') return { data: [], version: null }; throw error; }
    const key = version(s);
    if (cached?.version === key) return cached;
    if (loading?.version === key) return loading.promise;
    const task = { version: key }; loading = task;
    task.promise = (async () => {
      const data = JSON.parse(await readFile(file, 'utf8'));
      if (!Array.isArray(data) && (!indexed(data) || !Array.isArray(data.order) || !data.records || (referenceMode(data) && (!data.externalRefs || Array.isArray(data.externalRefs) || typeof data.externalRefs !== 'object')))) throw new Error('UNSUPPORTED_SESSION_CATALOG');
      const next = { data, version: key };
      if (loading === task) cached = next;
      return next;
    })().finally(() => { if (loading === task) loading = null; });
    return task.promise;
  }
  function remember(value, hash, bytes) {
    identities.set(value, hash);
    points.set(hash, { value, bytes });
  }
  async function record(hash, point = false) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('INVALID_CATALOG_RECORD_HASH');
    const hit = point ? points.get(hash) : points.peek(hash);
    if (hit) return hit.value;
    let pending = pendingReads.get(hash);
    if (!pending) {
      pending = (async () => {
        const text = await readFile(join(directory, `${hash}.json`), 'utf8');
        if (digest(text) !== hash) throw new Error('CATALOG_RECORD_HASH_MISMATCH');
        const value = normalize(JSON.parse(text));
        identities.set(value, hash);
        return { value, bytes: Buffer.byteLength(text) };
      })().finally(() => pendingReads.delete(hash));
      pendingReads.set(hash, pending);
    }
    const entry = await pending;
    if (point) points.set(hash, entry);
    return entry.value;
  }
  async function all(s) {
    s ||= await snapshot();
    if (Array.isArray(s.data)) return s.list ||= s.data.map(normalize).filter(Boolean);
    if (s.list) return s.list;
    s.list = (async () => {
      // If a writer advances the index during startup, share the first scan.
      // Each generation still verifies its own IDs and looks up its own hashes.
      if (initialScan) await initialScan.catch(() => {});
      const previous = directoryRows, rows = new Map(), values = [];
      const now = Date.now();
      let next = 0;
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (next < s.data.order.length) {
          const index = next++, id = s.data.order[index], hash = s.data.records[id];
          let value = previous.get(hash) || await record(hash);
          if (value?.id !== id) throw new Error('CATALOG_RECORD_ID_MISMATCH');
          if (!packed.has(value) && coldSession(value, now)) {
            value = packColdRow(value);
            identities.set(value, hash);
          }
          values[index] = value;
          rows.set(hash, value);
        }
      }));
      // An earlier snapshot can seed an empty cache but must never displace
      // a newer generation. Old readers retain exactly their original rows.
      if (cached === s || !directoryRows.size) directoryRows = rows;
      return values;
    })();
    const pending = s.list;
    if (!directoryRows.size && !initialScan) initialScan = pending;
    try { return await pending; } catch (error) { delete s.list; throw error; }
    finally { if (initialScan === pending) initialScan = null; }
  }
  async function readAll() {
    try { return await all(); } catch (error) {
      // A reader holding an index older than the retention window can retry
      // against the latest committed index after record garbage collection.
      if (error.code !== 'ENOENT') throw error;
      cached = null; return all();
    }
  }
  async function get(id, s) {
    s ||= await snapshot();
    if (Array.isArray(s.data)) return (await all(s)).find(v => v.id === id) || null;
    const hash = Object.hasOwn(s.data.records, id) ? s.data.records[id] : null;
    if (!hash) return null;
    try {
      const row = directoryRows.get(hash);
      const value = row && !packed.has(row) ? row : await record(hash, true);
      if (value.id !== id) throw new Error('CATALOG_RECORD_ID_MISMATCH');
      return value;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      cached = null; const fresh = await snapshot();
      if (fresh.version === s.version) throw error;
      return get(id, fresh);
    }
  }
  async function commit(list, previous) {
    const next = { schema: CATALOG_SCHEMA, revision: (previous?.data?.revision || 0) + 1, order: [], records: {} };
    if (referenceMode(previous?.data)) Object.assign(next, { schema: REFERENCE_SCHEMA, externalRefs: previous.data.externalRefs });
    await mkdir(directory, { recursive: true, mode: 0o700 });
    for (const value of list) {
      if (!value?.id || Object.hasOwn(next.records, value.id)) throw new Error('INVALID_OR_DUPLICATE_SESSION_ID');
      let hash = identities.get(value);
      if (!hash || previous?.data?.records?.[value.id] !== hash) {
        const text = JSON.stringify(value); hash = digest(text);
        // Immutable bodies become visible before the single atomic index commit.
        await writeDurableJson(join(directory, `${hash}.json`), value);
        remember(value, hash, Buffer.byteLength(text));
      }
      next.order.push(value.id); Object.defineProperty(next.records, value.id, { value: hash, enumerable: true, configurable: true });
    }
    await writeDurableJson(file, next);
    cached = null; loading = null;
  }
  async function mutate(operation) {
    return queue(() => withCatalogLock(file, async () => {
      const s = await snapshot();
      if (Array.isArray(s.data)) throw new Error('SESSION_CATALOG_NOT_MIGRATED');
      return operation(s, list => commit(list, s));
    }));
  }
  return { snapshot, readSnapshot: all, all: readAll, get, directory,
    adoptLegacy: async list => { cached = { data: list, list, version: version(await stat(file)) }; loading = null; },
    enabled: async () => indexed((await snapshot()).data),
    enableReferences: () => mutate(async s => {
      if (referenceMode(s.data)) return false;
      await writeDurableJson(file, { ...s.data, schema: REFERENCE_SCHEMA, revision: s.data.revision + 1, externalRefs: {} });
      cached = null; loading = null; return true;
    }),
    disableEmptyReferences: () => mutate(async s => {
      if (!referenceMode(s.data)) return false;
      if (Object.keys(s.data.externalRefs).length) throw Error('ARCHIVE_OR_REMOVE_REFERENCES_FIRST');
      const { externalRefs: unused, ...header } = s.data;
      await writeDurableJson(file, { ...header, schema: CATALOG_SCHEMA, revision: s.data.revision+1 });
      cached=null; loading=null; return true;
    }),
    // Trusted storage layer. The calling adapter supplies scope from a verified binding,
    // never from a query parameter; byte-for-byte replay is a no-op.
    writeExternalReference: (key, ref, expectedHash) => mutate(async s => {
      if (!referenceMode(s.data)) throw Error('REFERENCE_SCHEMA_NOT_ENABLED');
      if (!/^sg-codex:[A-Za-z0-9_-]{1,64}:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(key)) throw Error('INVALID_REFERENCE_KEY');
      if (ref !== null && (!ref || Object.keys(ref).sort().join(',') !== 'archived,nativeId,source,title,updatedAt' ||
          ref.source !== 'sg-codex' || ref.nativeId !== key.split(':')[2] || typeof ref.archived !== 'boolean' ||
          typeof ref.title !== 'string' || ref.title.length > 240 || !Number.isSafeInteger(ref.updatedAt) || ref.updatedAt < 0)) throw Error('INVALID_REFERENCE');
      const current = s.data.externalRefs[key] ?? null;
      const value = ref === null ? null : {source:ref.source,nativeId:ref.nativeId,title:ref.title,updatedAt:ref.updatedAt,archived:ref.archived};
      const hash = value === null ? null : digest(JSON.stringify(value));
      if (hash === current) return { changed:false, hash };
      if (expectedHash !== current) throw Error('STALE_REFERENCE');
      if (hash) await writeDurableJson(join(directory, hash + '.json'), value);
      const externalRefs = { ...s.data.externalRefs };
      if (hash) externalRefs[key] = hash; else delete externalRefs[key];
      await writeDurableJson(file, { ...s.data, externalRefs, revision:s.data.revision+1 });
      cached=null; loading=null; return {changed:true,hash};
    }),
    readExternalReference: async (s, key) => {
      const h=s?.data?.externalRefs?.[key]; if(!h) return null;
      if(!/^[0-9a-f]{64}$/.test(h)) throw Error('INVALID_REFERENCE_HASH');
      const text=await readFile(join(directory,h+'.json'),'utf8');
      if(digest(text)!==h) throw Error('REFERENCE_HASH_MISMATCH');
      const ref=JSON.parse(text);
      if(ref.source!=='sg-codex'||ref.nativeId!==key.split(':')[2]) throw Error('REFERENCE_ID_MISMATCH');
      return ref;
    },
    versions: async () => {
      const s = await snapshot();
      return Array.isArray(s.data) ? null : new Map(s.data.order.map(id => [id, s.data.records[id]]));
    },
    mutateAll: operation => mutate(async (s, save) => operation((await all(s)).slice(), save)),
    mutateOne: (id, operation) => mutate(async (s) => {
      const current = await get(id, s);
      if (!current) return { meta: null, changed: false };
      const draft = structuredClone(current);
      if (operation(draft, current) !== true) return { meta: current, changed: false };
      const text = JSON.stringify(draft), hash = digest(text);
      await writeDurableJson(join(directory, `${hash}.json`), draft);
      const next = { ...s.data, revision: s.data.revision + 1, records: { ...s.data.records, [id]: hash } };
      await writeDurableJson(file, next);
      points.delete(s.data.records[id]); remember(draft, hash, Buffer.byteLength(text));
      cached = null; loading = null;
      return { meta: draft, changed: true };
    }),
    migrate: () => queue(() => withCatalogLock(file, async () => {
      const s = await snapshot();
      if (!Array.isArray(s.data)) return { alreadyMigrated: true, count: s.data.order.length };
      const backup = `${file}.legacy-${randomUUID()}.json`;
      await link(file, backup);
      await commit(s.data, s);
      const result = await readAll();
      if (JSON.stringify(result) !== JSON.stringify(s.data.map(normalize))) throw new Error('CATALOG_MIGRATION_MISMATCH');
      return { count: result.length, backup };
    })),
    exportLegacy: () => queue(() => withCatalogLock(file, async () => {
      if (referenceMode((await snapshot()).data)) throw new Error('REFERENCE_NAMESPACE_REQUIRES_VERSIONED_EXPORT');
      const values = await readAll();
      await writeDurableJson(file, values); cached = null; loading = null;
      return { count: values.length };
    })),
    prune: async () => {
      const initial = await snapshot();
      if (Array.isArray(initial.data)) return { removed: 0 };
      const liveAtStart = liveHashes(initial.data);
      const names = (await readdir(directory)).filter(name => /^[a-f0-9]{64}\.json$/.test(name) && !liveAtStart.has(name.slice(0, -5)));
      let removed = 0;
      // Release the writer queue between short batches; old-body cleanup must
      // not put an entire directory scan on the message admission path.
      for (let offset = 0; offset < names.length; offset += 32) {
        removed += await queue(() => withCatalogLock(file, async () => {
          const s = await snapshot(); if (Array.isArray(s.data)) return 0;
          const live = liveHashes(s.data);
          const deleted = await Promise.all(names.slice(offset, offset + 32).map(async name => {
            if (live.has(name.slice(0, -5))) return 0;
            const path = join(directory, name);
            try {
              if (Date.now() - (await stat(path)).mtimeMs <= 86400_000) return 0;
              await unlink(path); points.delete(name.slice(0, -5)); return 1;
            } catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
          }));
          return deleted.reduce((sum, count) => sum + count, 0);
        }));
      }
      return { removed };
    },
  };
}

const catalogs = new Map();
export function readSessionCatalog(file) {
  if (!catalogs.has(file)) catalogs.set(file, createSessionCatalog(file));
  return catalogs.get(file).all();
}
