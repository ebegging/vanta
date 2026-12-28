export function createTimer(seconds=1500){return {duration:seconds*1000,remaining:seconds*1000,running:false,last:0};}
export function advance(timer,now){if(timer.running){timer.remaining=Math.max(0,timer.remaining-Math.max(0,now-timer.last));timer.last=now;if(timer.remaining===0)timer.running=false;}return timer;}
export function start(timer,now){if(!timer.running&&timer.remaining>0){timer.running=true;timer.last=now;}return timer;}
export function pause(timer,now){advance(timer,now);timer.running=false;return timer;}
export function reset(timer){timer.running=false;timer.remaining=timer.duration;return timer;}
export function preset(timer,minutes){timer.duration=minutes*60000;return reset(timer);}
export function format(timer){const seconds=Math.ceil(timer.remaining/1000);return String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');}
