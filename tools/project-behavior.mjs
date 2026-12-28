import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import path from 'node:path';

// A trusted, bounded interaction contract. Model prose and arbitrary test names
// cannot mark application behavior verified.
export async function verifyFocusTimer({url,selectors={},signal,executablePath=process.env.VANTA_CHROMIUM_EXECUTABLE}={}){
 const target=new URL(url);if(!['127.0.0.1','localhost','[::1]'].includes(target.hostname))throw Error('Behavior verification requires the assigned local project preview.');
 const require=createRequire(path.join(process.env.VANTA_RUNTIME_ROOT||process.cwd(),'package.json'));
 const {chromium}=require('playwright');
 const browser=await chromium.launch({headless:true,executablePath:executablePath||undefined});
 const abort=()=>void browser.close();signal?.addEventListener('abort',abort,{once:true});
 const coverage=[],browserErrors=[];
 try{
  signal?.throwIfAborted();const page=await browser.newPage();page.setDefaultTimeout(4000);
  page.on('pageerror',error=>browserErrors.push(error.message));page.on('console',message=>{if(message.type()==='error')browserErrors.push(message.text());});
  await page.clock.install({time:new Date('2025-01-01T00:00:00Z')});
  await page.addInitScript(()=>{const originalSet=window.setInterval,originalClear=window.clearInterval,active=new Set();window.setInterval=(...args)=>{const id=originalSet(...args);active.add(id);return id;};window.clearInterval=id=>{active.delete(id);return originalClear(id);};window.__vantaTimerIntervals=()=>active.size;});
  const s={display:'#timer',start:'#start',pause:'#pause',reset:'#reset',preset5:'[data-minutes="5"]',preset25:'[data-minutes="25"]',...selectors};
  await page.goto(target.href,{waitUntil:'load',timeout:15000});
  const click=key=>page.locator(s[key]).click();const time=async value=>assert.equal((await page.locator(s.display).innerText()).trim(),value);const intervals=async n=>assert.equal(await page.evaluate(()=>window.__vantaTimerIntervals()),n);
  await click('preset25');await time('25:00');coverage.push('25-minute preset');
  await click('start');await page.clock.runFor(2000);await time('24:58');await intervals(1);coverage.push('countdown uses elapsed time');
  await click('pause');await page.clock.runFor(3000);await time('24:58');await intervals(0);coverage.push('pause holds remaining time');
  await click('start');await page.clock.runFor(1000);await time('24:57');coverage.push('resume continues remaining time');
  await click('reset');await time('25:00');await intervals(0);coverage.push('reset stops and restores selected duration');
  await click('preset5');await time('05:00');await click('start');await click('start');await click('start');await intervals(1);await page.clock.runFor(2000);await time('04:58');coverage.push('repeated Start creates no duplicate intervals');
  await click('reset');await time('05:00');await intervals(0);coverage.push('reset retains the selected preset');
  await click('start');await page.clock.runFor(301000);await time('00:00');await intervals(0);await page.clock.runFor(2000);await time('00:00');coverage.push('zero stops without negative time or interval leaks');
  assert.deepEqual(browserErrors,[],'Browser console/page errors');
  return {success:true,behaviorEvidence:{profile:'focus_timer',passed:true,coverage,clock:'Playwright deterministic clock',scope:'Actual served timer UI with these selectors and reset-to-selected-preset contract',selectors:s},browserErrors};
 }catch(error){return {success:false,error:error.message,behaviorEvidence:{profile:'focus_timer',passed:false,coverage,scope:'Only completed interactions are listed; remaining requirements failed or were not reached.'},browserErrors};}
 finally{signal?.removeEventListener('abort',abort);await browser.close();}
}
