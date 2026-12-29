const MAX_MATCHES=8,CONTEXT_LINES=2,MAX_SNIPPET_LINES=12,MAX_LINE_CHARS=240,MAX_SNIPPET_CHARS=1200;

/** Match literally, allowing only the existing LF/CRLF fallback. Include
 * overlapping occurrences; a nearest-text hint must never become an edit. */
export function findPatchMatches(content,search){
  if(typeof content!=='string'||typeof search!=='string'||!search)throw new TypeError('Patch matching requires text and a nonempty search.');
  const matches=[];let count=0,mode='exact';
  const add=(offset,length)=>{count++;if(matches.length<MAX_MATCHES)matches.push({offset,length});};
  for(let offset=content.indexOf(search);offset>=0;offset=content.indexOf(search,offset+1))add(offset,search.length);
  if(!count&&/[\r\n]/.test(search)){
    // The LF half of a CRLF is not a second physical newline occurrence.
    const pattern=search.split(/\r?\n/).map(part=>part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('(?:\\r\\n|(?<!\\r)\\n)');
    const expression=new RegExp(pattern,'g');let match;
    while((match=expression.exec(content))){add(match.index,match[0].length);expression.lastIndex=match.index+1;}
    if(count)mode='line_endings';
  }
  return {count,mode:count?mode:'none',matches,truncated:count>matches.length};
}

function sourceLines(content){
  const lines=content.split(/\r?\n/),starts=[0];
  for(let i=content.indexOf('\n');i>=0;i=content.indexOf('\n',i+1))starts.push(i+1);
  if(lines.at(-1)==='')lines.pop();
  return {lines,starts};
}
function position(starts,offset){
  let low=0,high=starts.length;
  while(low+1<high){const middle=(low+high)>>>1;if(starts[middle]<=offset)low=middle;else high=middle;}
  return {line:low+1,column:offset-starts[low]+1};
}
function excerpt(lines,start,end,startColumn=1){
  const from=Math.max(1,start-CONTEXT_LINES),requestedTo=Math.min(lines.length,end+CONTEXT_LINES),selected=[],clippedLines=[];
  let used=0,truncated=false,to=from-1;
  for(let line=from;line<=requestedTo;line++){
    if(selected.length>=MAX_SNIPPET_LINES){truncated=true;break;}
    const source=lines[line-1],offset=line===start&&source.length>MAX_LINE_CHARS?Math.max(0,startColumn-81):0,clipped=source.slice(offset,offset+MAX_LINE_CHARS),text=`${line}: ${offset?'… ':''}${clipped}${source.length>offset+clipped.length?' …':''}`;
    if(used+text.length+1>MAX_SNIPPET_CHARS){truncated=true;break;}
    selected.push(text);used+=text.length+1;to=line;
    if(offset||source.length>clipped.length){truncated=true;clippedLines.push({line,fromColumn:offset+1,toColumn:offset+clipped.length,totalColumns:source.length});}
  }
  return {from,to,totalLines:lines.length,lines:selected.join('\n'),truncated:truncated||to<requestedTo,requestedTo,...(clippedLines.length?{clippedLines}:{})};
}
function nearestRange(lines,search){
  const tokens=[...new Set(search.toLowerCase().match(/[\p{L}\p{N}_$]{3,}/gu)||[])].slice(0,30);
  const common=new Set(['const','let','var','return','function','class','import','from','export','true','false','null','undefined','public','private','static','async','await']);
  const useful=tokens.filter(token=>!common.has(token)),terms=useful.length?useful:tokens;
  let anchor=0,score=0;
  for(let i=0;i<lines.length;i++){
    const text=lines[i].toLowerCase(),value=terms.reduce((sum,token)=>sum+Number(text.includes(token)),0);
    if(value>score){score=value;anchor=i;}
  }
  // This is an observed anchor, not a claim that the stale search exists here.
  const end=anchor+Math.min(8,search.split(/\r?\n/).length);
  const context=excerpt(lines,anchor+1,end);
  return {nearest:{basis:score?'shared_tokens':'no_shared_tokens',approximate:true,anchorLine:lines.length?anchor+1:null,sharedTokenCount:score,from:context.from,to:context.to},context};
}

/** Bounded, labeled source evidence for a rejected patch. Coordinates are
 * one-based; columns count UTF-16 code units, as JavaScript string offsets do. */
export function patchSearchDiagnostics(content,search,found=findPatchMatches(content,search)){
  const {lines,starts}=sourceLines(content);
  const matches=found.matches.map(match=>{
    const first=position(starts,match.offset),last=position(starts,match.offset+match.length-1);
    return {startLine:first.line,endLine:last.line,startColumn:first.column,endColumn:last.column,context:excerpt(lines,first.line,last.line,first.column)};
  });
  const closest=matches.length?{nearest:null,context:matches[0].context}:nearestRange(lines,search);
  const reason=found.count>1?'ambiguous_search':found.count===1?'current_match':'search_not_found';
  const locations=matches.map(match=>`${match.startLine}:${match.startColumn}–${match.endLine}:${match.endColumn}`).join(', ');
  const diagnostics=found.count?`${found.count} ${found.mode==='line_endings'?'LF/CRLF-normalized':'exact'} match${found.count===1?'':'es'} at ${locations}${found.truncated?`; ${found.count-matches.length} additional matches omitted`:''}. Use the numbered two-line context around each occurrence to make the search unique.`:
    !lines.length?'The current file is empty. No exact match or nearest source range exists.':
    closest.nearest.basis==='shared_tokens'?`No exact match. Nearest shared-token hint is lines ${closest.context.from}–${closest.context.to}; this range is approximate and was not edited.`:
    `No exact match or shared-token anchor. Showing the file's beginning (lines ${closest.context.from}–${closest.context.to}) for inspection; no target was inferred.`;
  return {reason,matchCount:found.count,matchingMode:found.mode,matches,matchesTruncated:found.truncated,...closest,diagnostics};
}
