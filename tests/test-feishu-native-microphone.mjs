import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
const source=await fs.readFile(new URL('../scripts/feishu-native/microphone-permission.js',import.meta.url),'utf8');
const factory=vm.runInNewContext(source+';createNativeMicrophonePermission');
const id='a'.repeat(32), next='b'.repeat(32);
let asks=0,queries=0,allowed=false,reports=0,finish,opens=0,stops=0;
const permission=factory({system:{queryPermission:async type=>{assert.equal(type,'microphone');queries++;return allowed?'allowed':'not-determined';},askPermission:async type=>{assert.equal(type,'microphone');asks++;}},requestAudio:async options=>{assert.equal(options.audio,true);assert.equal(options.video,false);opens++;await new Promise(r=>finish=r);return {getAudioTracks:()=>[{}],getTracks:()=>[{stop:()=>stops++}]};},sameAccount:async()=>true,report:()=>reports++});
assert.equal(asks+queries+reports,0,'startup must not request or query permission');
await permission.request('camera');assert.equal(asks+queries,0);
const waiting=permission.request(id);
while(!finish)await new Promise(r=>setImmediate(r));
assert.equal(permission.status().phase,'requesting');
await permission.request(next);assert.equal(opens,1,'single in-flight prompt');assert.equal(asks,0,'Settings does not trigger initial OS authorization');
allowed=true;finish();await waiting;
assert.equal(permission.status().after,'allowed');assert.equal(permission.status().phase,'complete');assert.equal(stops,1,'probe immediately closes the device');
await permission.request(id);assert.equal(queries,2,'same request is not repeated');
await permission.request(next);assert.equal(opens,1,'allowed permission is not re-requested');
for(const mode of ['unsupported','changed-account','query-failed','denied']){
 let called=0;
 const p=factory({system:mode==='unsupported'?{}:{queryPermission:async()=>{if(mode==='query-failed')throw Error('query failed');return 'denied';},askPermission:async()=>{called++;return false;}},requestAudio:async()=>{throw Error('unexpected audio probe');},sameAccount:async()=>mode!=='changed-account',report:()=>{}});
 await p.request(id);
 assert.equal(called,mode==='denied'?1:0);
 assert.equal(p.status().phase,mode==='denied'?'complete':'failed');
 assert.notEqual(p.status().after,'allowed');
}
assert.ok(!/MediaRecorder|AudioContext|tccutil/.test(source),'permission probe never records or alters OS policy');
console.log('Microphone recovery: explicit-only, same-account, no capture, single-flight, honest denial/errors');
