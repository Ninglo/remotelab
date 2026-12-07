import './isolate-test-environment.mjs';
import assert from 'node:assert/strict';
import { readAutomationInventory } from '../chat/automation-inventory.mjs';
const now=Date.parse('2026-12-07T04:00:00Z');
const document={people:[{id:'owner',name:'发起人甲',identities:[{id:'web1'}]}, {id:'other',name:'另一个人',identities:[{id:'web2'}]}]};
const date='2026-10-01T00:00:00Z';
const base={enabled:true,status:'active',createdAt:date, cadence:{type:'interval',everySeconds:900},gate:{mode:'script',source:'hiddenGate'},text:'hiddenPrompt'};
const tasks=[{...base,id:'sch_1',createdByIdentityId:'web1',title:'测试巡检'}, {...base,id:'sch_2',createdByIdentityId:'web2',title:'另一个任务'}, {...base,id:'sch_3',createdByIdentityId:'web1',title:'已取消',status:'cancelled'}, {...base,id:'sch_4',createdByIdentityId:'web1',title:'暂停任务',status:'paused'}];
const id = n=>'run_'+String(n).padStart(24,'0');
const triggers=[['sch_1',1],['sch_1',1],['sch_1',2],['sch_1',3],['sch_2',3],['sch_2',4],['sch_3',5]].map(([scheduleId,n])=>({scheduleId,runId:id(n)}));
let queries=0;
const deps={document,now,getSchedules:async()=>tasks,getTriggers:async()=>triggers,
  getUsage:async ({runIds,startMs,top})=>{ queries++; assert.deepEqual(runIds,[id(1),id(2)]); assert.equal(top,2); assert(startMs<Date.parse(date)); return {topRuns:[{runId:id(1),totalTokens:1523}]}; },
  read:async n=>n==='automation-inventory-labels.json' ? {tasks:{sch_1:{title:'测试巡检',summary:'测试并记录状态'}}}
    : {summary:{observedAt:new Date(now-10_000).toISOString()},issues:[{taskId:'sch_1',code:'unmanaged'},{taskId:'sch_2',code:'private'}]}};
const data=await readAutomationInventory({ personId:'owner' },deps);
assert.equal(queries,1); assert.deepEqual(data.tasks.map(t=>t.id),['sch_1','sch_4']);
assert.deepEqual(data.tasks[0].usage,{total:1523,measuredRuns:1,recordedRuns:3,available:true});
assert.deepEqual(data.tasks[0].flags,['unmanaged']); assert.equal(data.tasks[0].creator,'发起人甲'); assert.equal(data.tasks[0].summary,'测试并记录状态');
assert.equal(data.tasks[0].createdAt,date); assert.equal(data.tasks[0].schedule.everySeconds,900);
assert.equal(data.tasks[1].usage.total,null);
assert(!/另一个任务|hiddenGate|hiddenPrompt|web1/.test(JSON.stringify(data)));
const unavailable=await readAutomationInventory({personId:'owner'},{...deps,getUsage:async()=>{throw Error('no ledger')},now:now+4_000_000});
assert.equal(unavailable.tasks[0].usage.available,false); assert.equal(unavailable.tasks[0].usage.total,null); assert.deepEqual(unavailable.tasks[0].flags,[]);
const daily = {...deps,read: async n => n==='automation-supervision.json' ? {summary:{cadence:'daily',observedAt:new Date(now).toISOString()},issues:[{taskId:'sch_1',code:'repeated_gate_failure'}]} : deps.read(n)};
assert.deepEqual((await readAutomationInventory({personId:'owner'},{...daily,now:now+24*60*60_000})).tasks[0].flags,['repeated_gate_failure']);
assert.deepEqual((await readAutomationInventory({personId:'owner'},{...daily,now:now+27*60*60_000})).tasks[0].flags,[]);
assert.deepEqual((await readAutomationInventory({personId:'other-unresolved'},deps)).tasks,[]);
console.log('automation inventory scope, metadata, attribution, missing usage and freshness passed');
