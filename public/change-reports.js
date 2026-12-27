(() => {
  const node=(tag,text,className)=>{const element=document.createElement(tag);if(text!==undefined)element.textContent=text;if(className)element.className=className;return element;};
  const label=report=>!report||report.status==='unavailable'?'Changes · baseline unavailable':report.status==='capturing'?'Changes · comparison pending':`Changes · ${report.files||0} files · +${report.added||0} / −${report.removed||0} lines${report.unmeasuredFiles?' · '+report.unmeasuredFiles+' without line counts':''}${report.status==='provisional'?' · delegated work pending':report.status==='partial'?' · incomplete coverage':''}`;
  function panel(report){
    const details=node('details',undefined,'vanta-change-report'),summary=node('summary',label(report)),body=node('div',undefined,'change-report-body');details.append(summary,body);
    if(!report?.id||report.status==='unavailable'){body.append(node('p',report?.error||'No before/after baseline was recorded for this older task.'));return details;}
    let loaded=false,busy=false;
    async function load(){
      if(busy)return;busy=true;body.replaceChildren(node('p','Loading recorded changes…'));
      try{
        const response=await fetch('/api/change-reports/'+encodeURIComponent(report.id),{cache:'no-store'});if(!response.ok)throw Error('Could not load change report (HTTP '+response.status+').');
        const value=await response.json();summary.textContent=label(value);body.replaceChildren(node('p',value.note));
        if(value.status==='capturing')body.append(node('p','No final comparison was recorded. The task may still be running or may have been interrupted.'));
        if(value.status==='provisional')body.append(node('p','Delegated work is still pending. These changes are provisional; refresh after it ends.'));
        const toolbar=node('div',undefined,'change-report-toolbar'),refresh=node('button','Refresh'),download=node('button','Download report');refresh.type=download.type='button';refresh.onclick=()=>load();
        download.onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'})),link=node('a');link.href=url;link.download='vanta-changes-'+value.id+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};toolbar.append(refresh,download);body.append(toolbar);
        if(value.finishedAt)body.append(node('p','Compared '+new Date(value.startedAt).toLocaleString()+' → '+new Date(value.finishedAt).toLocaleString()));
        const files=node('div',undefined,'change-report-files');body.append(files);
        for(const file of value.changes||[]){
          const row=node('details',undefined,'change-report-file'),title=node('summary');title.append(node('strong',file.status),node('code',file.path),node('span',file.diff?`+${file.diff.added} / −${file.diff.removed}`:'Content diff unavailable'));row.append(title);files.append(row);
          let rendered=false;row.addEventListener('toggle',()=>{if(!row.open||rendered)return;rendered=true;
            if(file.note)row.append(node('p',file.note));
            if(file.diff){if(!file.diff.minimal)row.append(node('p','Large change: exact replacement block shown; line counts are for this non-minimal diff.'));
              if(file.diff.lineEndingChanged||file.diff.finalNewlineChanged)row.append(node('p','Line ending or final-newline format also changed.'));
              const pre=node('pre',undefined,'change-report-diff');pre.setAttribute('aria-label','Line differences');
              for(const line of file.diff.lines){const span=node('span',`${String(line.oldLine??'').padStart(5)} ${String(line.newLine??'').padStart(5)} ${line.kind} ${line.text}\n`);span.dataset.kind=line.kind;pre.append(span);}row.append(pre);
            }
            row.append(node('p','Before SHA-256: '+(file.beforeHash||'not captured')+'\nAfter SHA-256: '+(file.afterHash||'not captured'),'change-report-hashes'));
          });
        }
        if(!value.changes?.length&&value.status!=='capturing')body.append(node('p','No net changes detected in the captured scope. Review coverage below; this does not establish task completion.'));
        const checks=node('details'),checkTitle=node('summary','Recorded commands, checks and unresolved issues');checks.append(checkTitle);
        const evidence=value.evidence||{};
        if(!evidence.commands?.length&&!evidence.validation)checks.append(node('p','No executed checks were recorded. Tests are unverified.'));
        for(const command of evidence.commands||[])checks.append(node('pre',JSON.stringify(command,null,2)));
        if(evidence.validation)checks.append(node('pre',JSON.stringify(evidence.validation,null,2)));
        if(evidence.actionIssues?.length)checks.append(node('p','Recorded failed or incomplete actions. Later recovery may have resolved these; see final validation.'),node('pre',JSON.stringify(evidence.actionIssues,null,2)));
        if(evidence.unresolved?.length)checks.append(node('pre',JSON.stringify(evidence.unresolved,null,2)));
        if(evidence.taskError)checks.append(node('p',evidence.taskError));body.append(checks);
        const coverage=node('details'),coverageTitle=node('summary','Coverage and exclusions');coverage.append(coverageTitle,node('pre',JSON.stringify(value.coverage||{roots:value.roots,status:'Final coverage not recorded'},null,2)));body.append(coverage);
        for(const job of value.delegatedReports||[]){body.append(node('p','Delegated agent '+job.id+' · '+job.status));if(job.changeReport)body.append(panel(job.changeReport));}
        loaded=true;
      }catch(error){body.replaceChildren(node('p',error.message));const retry=node('button','Retry loading report');retry.type='button';retry.onclick=()=>load();body.append(retry);}
      finally{busy=false;}
    }
    details.addEventListener('toggle',()=>{if(details.open&&!loaded)void load();});return details;
  }
  function update(host,owner){
    const reports=[owner.changeReport,owner.team?.changeReport,...(owner.codingJobs||[]).map(job=>job.changeReport)].filter((r,i,all)=>r&&all.findIndex(other=>other?.id===r.id)===i);
    host.querySelectorAll(':scope > .vanta-change-report').forEach(item=>item.remove());
    for(const report of reports)host.append(panel(report));
    if(!reports.length&&(owner.actions?.length||owner.team)&&!owner._streaming&&!['queued','running'].includes(owner.status))host.append(panel(null));
  }
  window.VantaChanges={update,panel};
})();
