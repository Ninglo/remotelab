// Internal Linux maintenance adapter. The lock is synchronization, NOT identity.
// Pre-provision one stable regular file in a protected host-maintained directory.
// No creation, unlink, fallback, bearer identity, or second assignment database.
import {constants as fs} from 'node:fs';
import {open} from 'node:fs/promises';
import {spawn} from 'node:child_process';

async function acquire(fd, mode) {
  await new Promise((resolve,reject)=>{
    // Linux flock(2) locks the open file description, including the parent's
    // descriptor after flock exits. No shell and no subprocess holds credentials.
    const child=spawn('/usr/bin/flock',[mode,'--timeout','5','3'],{
      cwd:'/',env:{LC_ALL:'C'},stdio:['ignore','ignore','ignore',fd]});
    child.once('error',()=>reject(Error('ASSIGNMENT_LOCK_UNAVAILABLE')));
    child.once('close',code=>code===0?resolve():reject(Error('ASSIGNMENT_LOCK_UNAVAILABLE')));
  });
}

// Both arguments must come from trusted host configuration. resolveCurrent
// consults the provisioning system (not a usage alias, cache or request body).
// All commits of allocation / withdrawal must run inside withChange, including
// any Unix-account handover; invalidate old binding ids on reassignment.
export function assignmentLease({file,resolveCurrent}) {
  if(typeof file!=='string'||!file.startsWith('/')||typeof resolveCurrent!=='function')throw Error('ASSIGNMENT_CONFIG_REQUIRED');
  async function run(mode,operation){
    const h=await open(file,fs.O_RDONLY|fs.O_NOFOLLOW|fs.O_NONBLOCK);
    try{
      const stat=await h.stat();
      if(!stat.isFile()||stat.nlink!==1||(stat.mode&0o022))throw Error('UNSAFE_ASSIGNMENT_LOCK');
      await acquire(h.fd,mode);
      return await operation();
    }finally{await h.close();}
  }
  return {
    withChange:change=>run('--exclusive',change),
    underGrant:work=>run('--shared',async()=>{
      const binding=await resolveCurrent();
      if(!binding)throw Error('BINDING_REQUIRED');
      return work(binding);
    })
  };
}
