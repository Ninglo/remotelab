// Explicit recovery only. A device-open probe triggers the real OS prompt;
// stop every track immediately, without recording, playback or transmission.
function createNativeMicrophonePermission({system, requestAudio, sameAccount, report}) {
 let status={available:typeof system?.queryPermission==='function'&&typeof system?.askPermission==='function'&&typeof requestAudio==='function',phase:'idle'};
 let pending=false;
 const publish=value=>{status={...status,...value,checkedAt:new Date().toISOString()};report();};
 return {
  status:()=>({...status}),
  async request(requestId) {
   if(!/^[a-f0-9]{32}$/.test(requestId||'')||pending||status.requestId===requestId)return;
   pending=true;
   publish({requestId,phase:'requesting',before:null,after:null,audioOpened:false,error:null});
   try {
    if(!status.available)throw Error('本版飞书未提供麦克风授权接口');
    if(!await sameAccount())throw Error('本地飞书账号已变化');
    const before=await system.queryPermission('microphone');
    publish({before});
    if(before!=='allowed') {
     if(!await sameAccount())throw Error('本地飞书账号已变化');
     if(before==='not-determined') {
      // Feishu 8.1.17 askPermission only opens Settings, whose microphone list
      // cannot add an App. getUserMedia performs the missing native OS request.
      const stream=await requestAudio({audio:true,video:false});
      try {publish({audioOpened:stream.getAudioTracks().length>0});}
      finally {for(const track of stream.getTracks())track.stop();}
     } else {
      await system.askPermission('microphone');
     }
    }
    const after=await system.queryPermission('microphone');
    publish({after,phase:'complete'});
   } catch(e) {
    publish({phase:'failed',error:String(e.message||e).slice(0,200)});
   } finally {pending=false;}
  }
 };
}
