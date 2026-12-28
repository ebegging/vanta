import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analysisRoleFocus,analysisHandoff,analysisResult} from '../tools/analysis-handoff.mjs';
test('analysis preserves entire proposals and final deliverables while retaining verification uncertainty',()=>{
 const code='BEGIN\n'+'print("fixture")\n'.repeat(1000)+'END\nTests not executed.';
 const steps=[{id:'coder',status:'completed',output:code},{id:'tester',status:'completed',output:'Proposed check; not executed.'},{id:'reviewer',status:'failed',output:'Incomplete review'},{id:'improver',status:'completed',output:code+'\nFinal correction'}];
 const handoff=analysisHandoff(steps);assert.ok(handoff.includes(code));assert.match(handoff,/execution must be supported by receipts/);assert.ok(!handoff.includes('Incomplete review'));
 assert.equal(analysisResult({steps},'Analysis completed; execution unverified.'),'Analysis completed; execution unverified.\n\n'+code+'\nFinal correction');
 assert.match(analysisRoleFocus('tester'),/Do not regenerate the entire implementation/);assert.match(analysisRoleFocus('improver'),/full corrected code/);
});
