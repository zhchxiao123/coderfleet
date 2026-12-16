// One detached parent per managed desktop service. It has no scheduler or
// workspace of its own. Never migrate ports, restart after a clean shutdown,
// or retry a configuration that could not start in the first place.
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { existsSync, readFileSync } from 'node:fs';
import { readConfig, localUrl } from './state.js';
import { probeLocal } from './local-backend.js';
import { BUILD_ID } from './version.js';

export async function supervise(cli:string,path:string,lease:string) {
  const config=readConfig(path);
  const ours=()=>existsSync(lease) && readFileSync(lease,'utf8')===String(process.pid);
  let failures=0,stopping=false;
  const halt=()=>{stopping=true;worker?.kill('SIGTERM');};
  let worker:ReturnType<typeof spawn>|undefined;
  process.on('SIGTERM',halt);
  process.on('SIGINT',halt);
  try {
    while(!stopping) {
      if ((await probeLocal(localUrl(config),config.token,BUILD_ID)).kind!=='down' || !ours() || stopping) return;
      const start=Date.now();
      const child=worker=spawn(process.execPath,[cli,'serve',path],{
        stdio:['ignore','inherit','inherit','ipc'],env:{...process.env,CODERFLEET_MANAGED:'1'}
      });
      let ready=false;
      child.on('message',message=>{if(message==='ready') ready=true;});
      const [code,signal]=await new Promise<[number|null,NodeJS.Signals|null]>((resolve,reject)=>{
        child.once('error',reject);
        child.once('exit',(code,signal)=>resolve([code,signal]));
      });
      worker=undefined;
      if (!ready || stopping || code===0 || signal==='SIGTERM' || signal==='SIGINT' || !ours()) return;
      failures=Date.now()-start>60_000 ? 1 : failures+1;
      if (failures>5) { console.error('本机服务连续异常退出，请查看日志并重新连接'); return; }
      const delay=1000*2**(failures-1);
      console.warn(new Date().toISOString(),'服务异常退出',signal||code,delay+'ms 后重启');
      await sleep(delay);
    }
  } finally {
    process.off('SIGTERM',halt);
    process.off('SIGINT',halt);
  }
}
