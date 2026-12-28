import {createTimer,advance,start,pause,reset,preset,format} from './timer.mjs';
const timer=createTimer();let interval=null;
const stop=()=>{if(interval!==null)clearInterval(interval);interval=null;};
const render=()=>{document.querySelector('#timer').textContent=format(timer);if(!timer.running)stop();};
document.querySelector('#start').onclick=()=>{start(timer,performance.now());if(timer.running&&interval===null)interval=setInterval(()=>{advance(timer,performance.now());render();},100);render();};
document.querySelector('#pause').onclick=()=>{pause(timer,performance.now());render();};
document.querySelector('#reset').onclick=()=>{reset(timer);render();};
for(const button of document.querySelectorAll('[data-minutes]'))button.onclick=()=>{preset(timer,Number(button.dataset.minutes));render();};
render();
