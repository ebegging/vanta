import path from 'node:path';
import {spawn} from 'node:child_process';

// This request exists only while this helper's thread lives. It leaves the
// user's power plan and display timeout untouched and is released on exit.
export async function acquireCodexWakeLock({platform=process.platform,spawnProcess=spawn}={}){
 if(platform!=='win32')return {active:false,message:'Automatic idle-sleep prevention is available on Windows. Keep this computer awake while work runs.',release:async()=>{}};
 const script="Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class VantaCodexPower { [DllImport(\"kernel32.dll\", SetLastError=true)] public static extern uint SetThreadExecutionState(uint flags); }'; if ([VantaCodexPower]::SetThreadExecutionState([uint32]2147483649) -eq 0) { throw 'Windows declined the idle-sleep request.' }; try { [Console]::Out.WriteLine('VANTA_CODEX_AWAKE'); [Console]::Out.Flush(); [Console]::In.ReadLine() | Out-Null } finally { [VantaCodexPower]::SetThreadExecutionState([uint32]2147483648) | Out-Null }";
 const child=spawnProcess(path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,stdio:['pipe','pipe','pipe']});
 let closed=false,output='',errorOutput='',releasePromise;
 const closing=new Promise(resolve=>{child.once('close',()=>{closed=true;resolve();});child.once('error',()=>{closed=true;resolve();});});
 child.stderr.on('data',chunk=>{errorOutput+=chunk;});child.stdin.on('error',()=>{});
 async function waitForClose(ms){let timer;try{await Promise.race([closing,new Promise(resolve=>{timer=setTimeout(resolve,ms);timer.unref?.();})]);}finally{clearTimeout(timer);}}
 async function release(){return await(releasePromise??=(async()=>{if(closed)return;child.stdin.end('\n');await waitForClose(3000);if(!closed){child.kill();await waitForClose(3000);}if(!closed)throw Error('The Windows idle-sleep helper did not exit; release could not be confirmed.');})());}
 try{
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Windows idle-sleep prevention did not become ready.')),15000);const finish=fn=>value=>{clearTimeout(timer);fn(value);};child.stdout.on('data',chunk=>{output+=chunk;if(output.includes('VANTA_CODEX_AWAKE'))finish(resolve)();});child.once('error',finish(reject));child.once('close',code=>finish(reject)(Error('Windows idle-sleep prevention exited ('+code+'). '+errorOutput.trim())));});
  return {get active(){return !closed;},message:'Automatic idle sleep is prevented while this run is active. The display may turn off; manual sleep, shutdown and power loss still interrupt work.',release};
 }catch(error){await release();throw error;}
}
