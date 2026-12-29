import {test} from 'node:test';
import assert from 'node:assert/strict';
import {findPatchMatches,patchSearchDiagnostics} from '../tools/patch-diagnostics.mjs';

test('separated exact matches report every location and two neighboring source lines',()=>{
 const content=['before one','before two','before three','target();','after one','after two','between','before other','before final','target();','after final','tail'].join('\n');
 const found=findPatchMatches(content,'target();'),result=patchSearchDiagnostics(content,'target();',found);
 assert.equal(found.count,2);assert.equal(found.mode,'exact');assert.equal(result.reason,'ambiguous_search');assert.equal(result.matchCount,2);assert.equal(result.matchesTruncated,false);
 assert.deepEqual(result.matches.map(({startLine,endLine,startColumn,endColumn})=>({startLine,endLine,startColumn,endColumn})),[
  {startLine:4,endLine:4,startColumn:1,endColumn:9},{startLine:10,endLine:10,startColumn:1,endColumn:9}
 ]);
 assert.deepEqual(result.matches.map(match=>[match.context.from,match.context.to]),[[2,6],[8,12]]);
 assert.equal(result.matches[0].context.lines,'2: before two\n3: before three\n4: target();\n5: after one\n6: after two');
 assert.match(result.diagnostics,/4:1.*10:1/);assert.equal(result.nearest,null);
});

test('overlapping occurrences on one line remain ambiguous and have distinct columns',()=>{
 const result=patchSearchDiagnostics('aaaa','aa');
 assert.equal(result.matchCount,3);assert.equal(result.matchingMode,'exact');
 assert.deepEqual(result.matches.map(match=>[match.startLine,match.startColumn,match.endLine,match.endColumn]),[[1,1,1,2],[1,2,1,3],[1,3,1,4]]);
 assert.ok(result.matches.every(match=>match.context.lines==='1: aaaa'));
});

test('CRLF fallback identifies duplicate multiline matches instead of calling them absent',()=>{
 const content='header\r\nalpha\r\nbeta\r\nseparator\r\nalpha\r\nbeta\r\nfooter\r\n',search='alpha\nbeta';
 const found=findPatchMatches(content,search),result=patchSearchDiagnostics(content,search,found);
 assert.equal(found.count,2);assert.equal(found.mode,'line_endings');assert.equal(result.reason,'ambiguous_search');
 assert.deepEqual(result.matches.map(match=>[match.startLine,match.startColumn,match.endLine,match.endColumn]),[[2,1,3,4],[5,1,6,4]]);
 assert.equal(result.context.totalLines,7);assert.match(result.diagnostics,/LF\/CRLF-normalized/);
 assert.ok(found.matches.every(match=>content.slice(match.offset,match.offset+match.length)==='alpha\r\nbeta'));
});

test('normalized multiline matching includes overlapping matches',()=>{
 const result=patchSearchDiagnostics('a\r\na\r\na','a\na');
 assert.equal(result.matchingMode,'line_endings');assert.equal(result.matchCount,2);
 assert.deepEqual(result.matches.map(match=>[match.startLine,match.endLine]),[[1,2],[2,3]]);
});

test('a normalized leading newline counts each physical CRLF only once',()=>{
 const content='before\r\nunique target\r\nafter',search='\nunique target\n',found=findPatchMatches(content,search);
 assert.equal(found.count,1);assert.equal(found.mode,'line_endings');assert.equal(content.slice(found.matches[0].offset,found.matches[0].offset+found.matches[0].length),'\r\nunique target\r\n');
 const overlapping=findPatchMatches('a\r\n\r\n\r\nb','\n\n');assert.equal(overlapping.count,2);assert.deepEqual(overlapping.matches.map(match=>match.offset),[1,3]);
});

test('newline fallback treats regular-expression punctuation as literal source text',()=>{
 const literal='a+b? [x] (y).* \\ z${}^|',search=literal+'\nend';
 const content='prefix\r\n'+literal+'\r\nend\r\n';
 const found=findPatchMatches(content,search),result=patchSearchDiagnostics(content,search,found);
 assert.equal(found.count,1);assert.equal(found.mode,'line_endings');assert.equal(result.matches[0].startLine,2);assert.equal(result.matches[0].endLine,3);
 assert.equal(content.slice(found.matches[0].offset,found.matches[0].offset+found.matches[0].length),literal+'\r\nend');
 assert.equal(findPatchMatches('axb anything\r\nend',search).count,0);
});

test('an exact match retains priority over another occurrence differing only in line endings',()=>{
 const content='a\nb\nseparator\na\r\nb',search='a\nb',found=findPatchMatches(content,search);
 assert.equal(found.mode,'exact');assert.equal(found.count,1);assert.deepEqual(found.matches,[{offset:0,length:3}]);
 const result=patchSearchDiagnostics(content,search,found);assert.equal(result.reason,'current_match');assert.equal(result.matches[0].startLine,1);
});

test('absent text yields an explicitly approximate range around observed shared tokens',()=>{
 const content=['heading','padding','setup','more setup','divider','const sampleCount = 5;','keep this','also keep','end'].join('\n');
 const result=patchSearchDiagnostics(content,'const sampleCount = 1;');
 assert.equal(result.matchCount,0);assert.equal(result.reason,'search_not_found');assert.equal(result.matchingMode,'none');assert.deepEqual(result.matches,[]);
 assert.equal(result.nearest.basis,'shared_tokens');assert.equal(result.nearest.approximate,true);assert.equal(result.nearest.anchorLine,6);
 assert.deepEqual([result.context.from,result.context.to],[4,8]);assert.match(result.context.lines,/6: const sampleCount = 5;/);assert.match(result.diagnostics,/approximate/);
});

test('no shared anchor is reported as unknown rather than a plausible target',()=>{
 const result=patchSearchDiagnostics('red\nblue\ngreen\n','violetMarmalade');
 assert.equal(result.matchCount,0);assert.equal(result.nearest.basis,'no_shared_tokens');assert.equal(result.nearest.sharedTokenCount,0);assert.equal(result.nearest.approximate,true);
 assert.match(result.diagnostics,/no target was inferred/);assert.equal(result.context.totalLines,3);
});

test('empty input reports no matches and no inferred anchor or source text',()=>{
 const result=patchSearchDiagnostics('','missing');
 assert.equal(result.matchCount,0);assert.equal(result.nearest.anchorLine,null);assert.equal(result.nearest.sharedTokenCount,0);assert.equal(result.context.totalLines,0);assert.equal(result.context.lines,'');assert.deepEqual(result.matches,[]);
});

test('many matches and long source lines return bounded explicitly truncated evidence',()=>{
 const content=Array.from({length:40},(_,index)=>'x'.repeat(800)+' target '+index+' '+'y'.repeat(800)).join('\n');
 const result=patchSearchDiagnostics(content,'target');
 assert.equal(result.matchCount,40);assert.equal(result.matchesTruncated,true);assert.ok(result.matches.length>0&&result.matches.length<40);
 assert.ok(result.matches.every(match=>match.context.truncated===true));assert.ok(result.matches.every(match=>match.startColumn===802));
 assert.ok(result.matches.every(match=>match.context.lines.includes('target')),'Clipped matching lines must still show the observed target');
 assert.ok(result.matches.every(match=>match.context.clippedLines.some(line=>line.line===match.startLine&&line.fromColumn<match.startColumn&&line.toColumn>=match.endColumn)));
 assert.ok(result.matches.every(match=>match.context.lines.length<=1200));assert.ok(JSON.stringify(result).length<20000);
 assert.match(result.diagnostics,/additional matches omitted/);
});

test('large multiline spans label their clipped context rather than claim a full excerpt',()=>{
 const search=Array.from({length:30},(_,index)=>'statement '+index).join('\n'),content='before\n'+search+'\nafter\n';
 const result=patchSearchDiagnostics(content,search);
 assert.equal(result.matchCount,1);assert.equal(result.matches[0].startLine,2);assert.equal(result.matches[0].endLine,31);
 assert.equal(result.context.truncated,true);assert.ok(result.context.to<result.context.requestedTo);assert.ok(result.context.lines.length<=1200);
});

test('coordinates stay consistent for final newlines, blank lines and UTF-16 columns',()=>{
 const trailing=patchSearchDiagnostics('first\nlast\n','last\n');
 assert.deepEqual([trailing.matches[0].startLine,trailing.matches[0].endLine,trailing.matches[0].endColumn],[2,2,5]);assert.equal(trailing.context.totalLines,2);
 const blank=patchSearchDiagnostics('first\n\n','\n');assert.equal(blank.matchCount,2);assert.equal(blank.context.totalLines,2);
 assert.deepEqual(blank.matches.map(match=>[match.startLine,match.endLine]),[[1,1],[2,2]]);
 const unicode=patchSearchDiagnostics('🦙target','target');assert.equal(unicode.matches[0].startColumn,3);assert.equal(unicode.matches[0].endColumn,8);
});

test('diagnostics preserve caller evidence and do not mutate its matching input',()=>{
 const content='left\nneedle\nright',search='needle',found=findPatchMatches(content,search),before=structuredClone(found);
 const result=patchSearchDiagnostics(content,search,found);
 assert.deepEqual(found,before);assert.equal(content,'left\nneedle\nright');assert.equal(search,'needle');assert.equal(result.matchCount,1);
 assert.throws(()=>findPatchMatches(content,''),/nonempty/);assert.throws(()=>findPatchMatches(null,search),/text/);
});
