// Internal service primitive. No public CLI, caller flags, bearer token or owner in the wire rows.
// The host supplies (a) an authenticated source binding, (b) a read under that UID,
// (c) an authorization lease that serializes writes with changes/revocation of the binding.
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fields='archived,nativeId,source,title,updatedAt';
const bindingId=/^[A-Za-z0-9_-]{1,64}$/;
const validate = row => row && Object.keys(row).sort().join(',')===fields && row.source==='sg-codex' && uuid.test(row.nativeId) && typeof row.title==='string' && row.title.length<=240 && Number.isSafeInteger(row.updatedAt) && row.updatedAt>=0 && typeof row.archived==='boolean';

export async function syncBoundSource({store, source, underGrant}) {
  const {start,batch}=await underGrant(async binding=>{
    if (!binding || !bindingId.test(binding.id) || !Number.isSafeInteger(binding.uid) || binding.uid<=0 || typeof binding.generation!=='string' || !binding.generation) throw Error('BINDING_REQUIRED');
    const {data}=await store.snapshot(); if(data.schema!=='session-catalog-v2') throw Error('REFERENCE_SCHEMA_NOT_ENABLED');
    const start={id:binding.id,uid:binding.uid,generation:binding.generation,versions:data.externalRefs};
    // The source account itself is private. Pin its assignment until the
    // bounded reader exits, not just when checking the catalog / writing.
    // A transfer that wins before acquisition must never launch the reader.
    return {start,batch:await source(start.uid)};
  });
  const {rows,gaps}=batch;
  if(!Array.isArray(rows)||!Array.isArray(gaps)||rows.length>100000||rows.some(r=>!validate(r))||new Set(rows.map(r=>r.nativeId)).size!==rows.length)throw Error('INVALID_SOURCE_BATCH');
  const out={observed:rows.length,written:0,unchanged:0,stale:0,gaps:gaps.length};
  for(const r of rows){
    const key=`sg-codex:${start.id}:${r.nativeId}`;
    const state=await underGrant(async b=>{
      if(b?.id!==start.id||b.uid!==start.uid||b.generation!==start.generation)throw Error('BINDING_CHANGED');
      const s=await store.snapshot(),prev=await store.readExternalReference(s,key);
      if(prev && prev.updatedAt>r.updatedAt)return 'stale';
      let committed;
      try { committed=await store.writeExternalReference(key,r,start.versions[key]??null); }
      catch(e){if(e.message==='STALE_REFERENCE')return 'stale';throw e;}
      // Count storage results, not scan output. A replaced entry is a race,
      // not evidence that this version is still present in the real catalog.
      const after=await store.snapshot();
      if(after.data.externalRefs?.[key]!==committed.hash)return 'stale';
      const persisted=await store.readExternalReference(after,key);
      if(!validate(persisted)||Object.keys(r).some(k=>persisted[k]!==r[k]))throw Error('REFERENCE_READBACK_FAILED');
      return committed.changed?'written':'unchanged';
    });
    out[state]++;
  }
  // Even an empty scan must not report successful coverage after revocation.
  await underGrant(async b=>{
    if(b?.id!==start.id||b.uid!==start.uid||b.generation!==start.generation)throw Error('BINDING_CHANGED');
  });
  return out; // missing/partial sources never delete a reference
}
