import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const script=path.join(root,'tools/configure-ollama.ps1'),run=promisify(execFile);
const names=['OLLAMA_NUM_PARALLEL','OLLAMA_CONTEXT_LENGTH','OLLAMA_KEEP_ALIVE','OLLAMA_FLASH_ATTENTION','OLLAMA_KV_CACHE_TYPE'];
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
const options={skip:process.platform!=='win32'?'Windows PowerShell AST required':false,timeout:20000};

// Parse the real helper but never execute its top-level invocation or native
// environment wrappers. Tests replace both wrappers with an in-memory map.
async function powershell(body,{functions=true}={}){
 const setup=`$ErrorActionPreference='Stop'; $tokens=$null; $errors=$null;
 $ast=[Management.Automation.Language.Parser]::ParseFile(${quote(script)},[ref]$tokens,[ref]$errors);
 if($errors.Count){throw ($errors.Message -join '; ')};
 $functions=@($ast.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst]},$true));
 $setters=@($ast.FindAll({param($node) $node -is [Management.Automation.Language.InvokeMemberExpressionAst] -and $node.Member.Value -eq 'SetEnvironmentVariable'},$true));
 if($setters.Count -ne 1){throw 'Native environment setter must occur only in its isolated wrapper.'};
 $ancestor=$setters[0].Parent; while($ancestor -and $ancestor -isnot [Management.Automation.Language.FunctionDefinitionAst]){$ancestor=$ancestor.Parent};
 if($ancestor.Name -ne 'Set-OllamaUserSetting'){throw 'Native environment writes escaped their wrapper.'};
 ${functions?`foreach($function in $functions){if($function.Name -notin @('Get-OllamaUserSetting','Set-OllamaUserSetting')){Invoke-Expression $function.Extent.Text}};
 $script:Fake=@{}; $script:Writes=New-Object Collections.ArrayList; $script:FailName=$null; $script:FailOnce=$false;
 function Get-OllamaUserSetting { param([string]$Name) if($Name -notin @(Get-OllamaPerformanceSettingNames)){throw 'Unexpected environment read'}; if($script:Fake.ContainsKey($Name)){return $script:Fake[$Name]}; return $null };
 function Set-OllamaUserSetting { param([string]$Name,[AllowNull()][object]$Value) if($Name -notin @(Get-OllamaPerformanceSettingNames)){throw 'Unexpected environment write'}; if($Name -eq $script:FailName -and $script:FailOnce){$script:FailOnce=$false;throw 'Fixture setter failed'}; [void]$script:Writes.Add([pscustomobject]@{name=$Name;value=$Value}); if($null -eq $Value){$script:Fake.Remove($Name)}else{$script:Fake[$Name]=[string]$Value} };`:''}
 ${body}`;
 const encoded=Buffer.from(setup,'utf16le').toString('base64');
 const result=await run('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',encoded],{windowsHide:true,timeout:15000,maxBuffer:1_000_000});
 const marker=result.stdout.split(/\r?\n/).findLast(line=>line.startsWith('RESULT:'));
 assert.ok(marker,'PowerShell test emitted no structured result: '+result.stdout+' '+result.stderr);
 return JSON.parse(marker.slice(7));
}
async function folder(t){const dir=await mkdtemp(path.join(tmpdir(),'vanta-ollama-config-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;}
const emit=expression=>`Write-Output ('RESULT:' + (${expression} | ConvertTo-Json -Depth 10 -Compress));`;

test('Ollama configuration parses and declares conservative defaults, validation and WhatIf support',options,async()=>{
 const result=await powershell(`$result=@{};foreach($parameter in $ast.ParamBlock.Parameters){$result[$parameter.Name.VariablePath.UserPath]=@{default=if($parameter.DefaultValue){$parameter.DefaultValue.Extent.Text}else{$null};attributes=@($parameter.Attributes|ForEach-Object {$_.Extent.Text})}};${emit('[pscustomobject]@{parameters=$result;binding=@($ast.ParamBlock.Attributes|ForEach-Object {$_.Extent.Text})}')}`,{functions:false});
 assert.equal(result.parameters.ParallelRequests.default,'1');assert.equal(result.parameters.ContextLength.default,'8192');assert.equal(result.parameters.KvCacheType.default,"'f16'");
 assert.match(result.parameters.ParallelRequests.attributes.join(' '),/ValidateSet\(1, 2, 4\)/);assert.match(result.parameters.KvCacheType.attributes.join(' '),/f16.*q8_0.*q4_0/);assert.match(result.binding.join(' '),/SupportsShouldProcess/);assert.ok(result.parameters.RestoreBackup);
 const launcher=await readFile(path.join(root,'Configure Ollama - High Performance.cmd'),'utf8');assert.match(launcher,/configure-ollama\.ps1" %\*/);assert.match(launcher,/Existing custom USER values are preserved/);
});

test('default configuration saves exact unset values before applying only the five known settings',options,async t=>{
 const dir=await folder(t),file=path.join(dir,'before.json');
 const result=await powershell(`$result=Invoke-OllamaPerformanceConfiguration -BackupPath ${quote(file)} -Confirm:$false;$backup=Read-OllamaPerformanceBackup ${quote(file)};${emit('[pscustomobject]@{result=$result;backup=$backup;writes=@($script:Writes);values=$script:Fake}')}`);
 assert.equal(result.result.changed,true);assert.equal(result.result.backup,file);assert.deepEqual(result.backup.settings.map(row=>row.name),names);assert.ok(result.backup.settings.every(row=>row.value===null));
 assert.equal(result.values.OLLAMA_NUM_PARALLEL,'1');assert.equal(result.values.OLLAMA_CONTEXT_LENGTH,'8192');assert.equal(result.values.OLLAMA_KV_CACHE_TYPE,'f16');assert.equal(result.values.OLLAMA_FLASH_ATTENTION,'1');assert.equal(result.values.OLLAMA_KEEP_ALIVE,'1h');assert.equal(result.writes.length,5);
});

test('an existing custom configuration remains untouched unless a parameter or Force explicitly changes it',options,async t=>{
 const dir=await folder(t),file=path.join(dir,'unused.json');
 const result=await powershell(`$script:Fake=@{OLLAMA_NUM_PARALLEL='2';OLLAMA_CONTEXT_LENGTH='12288';OLLAMA_KEEP_ALIVE='30m';OLLAMA_FLASH_ATTENTION='0';OLLAMA_KV_CACHE_TYPE='q8_0'};$result=Invoke-OllamaPerformanceConfiguration -BackupPath ${quote(file)} -Confirm:$false;${emit('[pscustomobject]@{result=$result;writes=@($script:Writes);exists=(Test-Path -LiteralPath '+quote(file)+');values=$script:Fake}')}`);
 assert.equal(result.result.changed,false);assert.equal(result.exists,false);assert.deepEqual(result.writes,[]);assert.equal(result.result.preserved.length,5);assert.equal(result.values.OLLAMA_CONTEXT_LENGTH,'12288');assert.equal(result.values.OLLAMA_KV_CACHE_TYPE,'q8_0');
});

test('explicit parallel/context/cache options preserve unrelated custom values and record the precision choice',options,async t=>{
 const dir=await folder(t),file=path.join(dir,'explicit.json');
 const result=await powershell(`$script:Fake=@{OLLAMA_NUM_PARALLEL='1';OLLAMA_CONTEXT_LENGTH='8192';OLLAMA_KEEP_ALIVE='30m';OLLAMA_FLASH_ATTENTION='0';OLLAMA_KV_CACHE_TYPE='f16'};$result=Invoke-OllamaPerformanceConfiguration -ParallelRequests 2 -ContextLength 16384 -KvCacheType q8_0 -BackupPath ${quote(file)} -Confirm:$false;${emit('[pscustomobject]@{result=$result;writes=@($script:Writes);values=$script:Fake}')}`);
 assert.equal(result.values.OLLAMA_NUM_PARALLEL,'2');assert.equal(result.values.OLLAMA_CONTEXT_LENGTH,'16384');assert.equal(result.values.OLLAMA_KV_CACHE_TYPE,'q8_0');assert.equal(result.values.OLLAMA_KEEP_ALIVE,'30m');assert.equal(result.values.OLLAMA_FLASH_ATTENTION,'0');assert.equal(result.writes.length,3);
});

test('Force applies balanced defaults and restore reinstates exact prior strings and null values',options,async t=>{
 const dir=await folder(t),first=path.join(dir,'before.json'),second=path.join(dir,'before-restore.json');
 const result=await powershell(`$script:Fake=@{OLLAMA_NUM_PARALLEL='4';OLLAMA_CONTEXT_LENGTH='32768';OLLAMA_FLASH_ATTENTION='0'};$configured=Invoke-OllamaPerformanceConfiguration -Force -BackupPath ${quote(first)} -Confirm:$false;$restored=Invoke-OllamaPerformanceConfiguration -RestoreBackup ${quote(first)} -BackupPath ${quote(second)} -Confirm:$false;$undo=Read-OllamaPerformanceBackup ${quote(second)};${emit('[pscustomobject]@{configured=$configured;restored=$restored;values=$script:Fake;undo=$undo;current=(Get-OllamaPerformanceSnapshot)}')}`);
 assert.equal(result.configured.changed,true);assert.equal(result.restored.changed,true);assert.equal(result.values.OLLAMA_NUM_PARALLEL,'4');assert.equal(result.values.OLLAMA_CONTEXT_LENGTH,'32768');assert.equal(result.values.OLLAMA_FLASH_ATTENTION,'0');assert.equal('OLLAMA_KEEP_ALIVE' in result.values,false);assert.equal('OLLAMA_KV_CACHE_TYPE' in result.values,false);assert.equal(result.current.settings.find(row=>row.name==='OLLAMA_KV_CACHE_TYPE').value,null);assert.equal(result.undo.settings.find(row=>row.name==='OLLAMA_NUM_PARALLEL').value,'1');
});

test('WhatIf performs no environment writes and creates no backup',options,async t=>{
 const dir=await folder(t),file=path.join(dir,'whatif.json');
 const result=await powershell(`$result=Invoke-OllamaPerformanceConfiguration -BackupPath ${quote(file)} -WhatIf;${emit('[pscustomobject]@{result=$result;writes=@($script:Writes);exists=(Test-Path -LiteralPath '+quote(file)+')}')}`);
 assert.equal(result.result.whatIf,true);assert.equal(result.result.changed,false);assert.deepEqual(result.writes,[]);assert.equal(result.exists,false);assert.equal(result.result.planned.length,5);
});

test('restore rejects unknown names, duplicate rows and invalid values before any environment write',options,async t=>{
 const dir=await folder(t),file=path.join(dir,'bad.json');
 const result=await powershell(`$variants=@('unknown','duplicate','number','extra','string-schema','nul-value','lowercase-name');$out=@();foreach($variant in $variants){$backup=Get-OllamaPerformanceSnapshot;switch($variant){unknown {$backup.settings[0].name='OLLAMA_MODELS'} duplicate {$backup.settings[1].name=$backup.settings[0].name} number {$backup.settings[0].value=12} extra {$backup|Add-Member extra 'unexpected'} string-schema {$backup.schema='1'} nul-value {$backup.settings[0].value='a'+[char]0+'b'} lowercase-name {$backup.settings[0].name='ollama_num_parallel'}};$backup|ConvertTo-Json -Depth 5|Set-Content -LiteralPath ${quote(file)} -Encoding UTF8;$message=$null;try{Invoke-OllamaPerformanceConfiguration -RestoreBackup ${quote(file)} -Confirm:$false|Out-Null}catch{$message=$_.Exception.Message};$out += [pscustomobject]@{variant=$variant;message=$message}};${emit('[pscustomobject]@{out=$out;writes=@($script:Writes)}')}`);
 assert.equal(result.out.length,7);assert.ok(result.out.every(item=>typeof item.message==='string'&&item.message.length));assert.deepEqual(result.writes,[]);
});

test('a setter failure rolls back prior values and preserves the recovery backup',options,async t=>{
 const dir=await folder(t),file=path.join(dir,'failed.json');
 const result=await powershell(`$script:Fake=@{OLLAMA_NUM_PARALLEL='2'};$script:FailName='OLLAMA_CONTEXT_LENGTH';$script:FailOnce=$true;$message=$null;try{Invoke-OllamaPerformanceConfiguration -Force -BackupPath ${quote(file)} -Confirm:$false|Out-Null}catch{$message=$_.Exception.Message};$backup=Read-OllamaPerformanceBackup ${quote(file)};${emit('[pscustomobject]@{message=$message;values=$script:Fake;backup=$backup}')}`);
 assert.match(result.message,/Fixture setter failed/);assert.match(result.message,/prior USER values were restored/);assert.deepEqual(result.values,{OLLAMA_NUM_PARALLEL:'2'});assert.equal(result.backup.settings.find(row=>row.name==='OLLAMA_NUM_PARALLEL').value,'2');
});

test('an existing backup is never overwritten and a failed backup prevents every requested write',options,async t=>{
 const dir=await folder(t),file=path.join(dir,'preserve.json');
 const result=await powershell(`Invoke-OllamaPerformanceConfiguration -BackupPath ${quote(file)} -Confirm:$false|Out-Null;$before=[IO.File]::ReadAllText(${quote(file)});$script:Writes.Clear();$message=$null;try{Invoke-OllamaPerformanceConfiguration -ParallelRequests 2 -BackupPath ${quote(file)} -Confirm:$false|Out-Null}catch{$message=$_.Exception.Message};${emit('[pscustomobject]@{message=$message;unchanged=($before -ceq [IO.File]::ReadAllText('+quote(file)+'));writes=@($script:Writes);values=$script:Fake}')}`);
 assert.ok(result.message);assert.equal(result.unchanged,true);assert.deepEqual(result.writes,[]);assert.equal(result.values.OLLAMA_NUM_PARALLEL,'1');
});

test('unsupported explicit tuning parameters fail binding without touching the environment',options,async()=>{
 const result=await powershell(`$out=@();foreach($arguments in @(@{ParallelRequests=3},@{ContextLength=0},@{KvCacheType='invalid'})){$message=$null;try{Invoke-OllamaPerformanceConfiguration @arguments -Confirm:$false|Out-Null}catch{$message=$_.Exception.Message};$out += [pscustomobject]@{message=$message}};${emit('[pscustomobject]@{out=$out;writes=@($script:Writes)}')}`);
 assert.equal(result.out.length,3);assert.ok(result.out.every(item=>item.message));assert.deepEqual(result.writes,[]);
});
