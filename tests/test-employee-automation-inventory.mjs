import './isolate-test-environment.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEmployeeAutomationHandler } from '../chat/router-employee-automation.mjs';
const path='/api/site-automation/inventory';
const response=()=>({writeHead(status,headers){Object.assign(this,{status,headers});},end(body){this.body=JSON.parse(body);}});
test('employee inventory accepts only recognized employee identity, is read-only, and passes only the verified actor',async()=>{
 const actors=[];
 const handler=createEmployeeAutomationHandler({personFor:async req=>req.person,read:async actor=>{actors.push(actor);return {tasks:[]};}});
 for(const person of [null,{id:'system',auth_kind:'service'},{id:'bogus',auth_kind:'other'}]){
  const res=response();assert(await handler({method:'GET',person},res,path));assert.equal(res.status,401);
 }
 const denied=response();await handler({method:'POST',person:{id:'alice',auth_kind:'feishu'}},denied,path);assert.equal(denied.status,405);
 assert.deepEqual(actors,[]);
 const res=response();assert(await handler({method:'GET',person:{id:'alice',auth_kind:'feishu',administrator:true}},res,path));
 assert.equal(res.status,200);assert.equal(res.headers['Cache-Control'],'private, no-store');assert.deepEqual(actors,[{personId:'alice'}]);
 assert.equal(await handler({method:'GET'},response(),'/api/site-automation/other'),false);
});
