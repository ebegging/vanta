import test from 'node:test';
import assert from 'node:assert/strict';
import {planningHandoffProgress} from '../tools/team-planning-progress.mjs';

test('initial planning inspection stays available until evidence or phase progress permits handoff',()=>{
 assert.equal(planningHandoffProgress().ready,false);
 assert.equal(planningHandoffProgress({rounds:2,toolCalls:7,results:[{content:'a'.repeat(15999)}]}).ready,false);
 assert.equal(planningHandoffProgress({rounds:3,toolCalls:3}).reason,'initial_inspection_complete');
 assert.equal(planningHandoffProgress({rounds:1,toolCalls:8}).reason,'initial_actions_complete');
 assert.equal(planningHandoffProgress({rounds:1,results:[{content:'a'.repeat(8000)},{content:'b'.repeat(8000)}]}).reason,'source_evidence_ready');
});
