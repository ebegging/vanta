import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTimer,advance,start,pause,reset,preset,format} from './timer.mjs';
test('actual countdown implementation uses elapsed time',()=>{const t=start(createTimer(),100);advance(t,2100);assert.equal(t.remaining,1498000);assert.equal(format(t),'24:58');});
test('pause is stable and resume continues',()=>{const t=start(createTimer(),0);pause(t,2000);advance(t,6000);assert.equal(t.remaining,1498000);start(t,7000);advance(t,8000);assert.equal(t.remaining,1497000);});
test('reset stops and restores selected preset',()=>{const t=preset(createTimer(),5);start(t,0);advance(t,1000);reset(t);assert.equal(t.remaining,300000);assert.equal(t.running,false);});
test('preset selection supports five and twenty five minutes',()=>{const t=createTimer();preset(t,5);assert.equal(format(t),'05:00');preset(t,25);assert.equal(format(t),'25:00');});
test('zero boundary stops and never becomes negative',()=>{const t=start(createTimer(1),0);advance(t,2000);assert.equal(t.running,false);assert.equal(t.remaining,0);start(t,3000);assert.equal(t.running,false);});
test('repeated start does not reset the countdown reference',()=>{const t=start(createTimer(),0);start(t,500);advance(t,1000);assert.equal(t.remaining,1499000);});
