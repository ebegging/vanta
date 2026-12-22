import path from 'node:path';

const BROWSERS=new Set(['brave.exe','chrome.exe','msedge.exe','firefox.exe']);
export function isBrowserWindow(window){return window?.browser?.isBrowser===true||BROWSERS.has(path.win32.basename(String(window?.processPath||'')).toLowerCase());}
export function sanitizeBrowserIdentity(value,window){
 const isBrowser=value?.isBrowser===true||isBrowserWindow(window);
 if(!isBrowser)return null;
 const unknown=reason=>({isBrowser:true,urlVerified:false,source:'uia-address-bar',reason:String(reason||'The native address bar could not be verified.').slice(0,300)});
 if(value?.urlVerified!==true||value.source!=='uia-address-bar')return unknown(value?.reason);
 let url;try{url=new URL(value.url);}catch{return unknown('The native address bar did not return an HTTP(S) URL.');}
 if(!['https:','http:'].includes(url.protocol)||url.username||url.password)return unknown('The native address bar URL is unsupported.');
 if(typeof value.pageIdentityHash!=='string'||!value.pageIdentityHash||value.pageIdentityHash.length>128)return unknown('The browser page has no verified identity.');
 return {isBrowser:true,urlVerified:true,url:url.origin+url.pathname,origin:url.origin,hostname:url.hostname,source:'uia-address-bar',pageIdentityHash:value.pageIdentityHash};
}
function rectangle(value){
 if(!value||![value.left,value.top,value.width,value.height].every(Number.isFinite)||value.width<=0||value.height<=0)return null;
 return {left:value.left,top:value.top,width:value.width,height:value.height};
}
export function mapScreenControls(controls,{region,width,height,observationId}={}){
 const capture=rectangle(region);if(!capture||!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1)return [];
 const result=[];
 for(const control of Array.isArray(controls)?controls:[]){
  if(result.length>=120)break;
  if(!control||control.isPassword===true||control.isOffscreen===true||control.enabled===false||control.isEnabled===false)continue;
  const native=rectangle(control.bounds);if(!native||native.left<capture.left||native.top<capture.top||native.left+native.width>capture.left+capture.width||native.top+native.height>capture.top+capture.height)continue;
  const bounds={left:(native.left-capture.left)*width/capture.width,top:(native.top-capture.top)*height/capture.height,width:native.width*width/capture.width,height:native.height*height/capture.height};
  const clickPoint={x:Math.max(0,Math.min(width-1,Math.round(bounds.left+bounds.width/2))),y:Math.max(0,Math.min(height-1,Math.round(bounds.top+bounds.height/2)))};
  const role=String(control.role||control.controlType||'control').slice(0,100),name=String(control.name||'').slice(0,300),controlId=String(control.controlId||'').slice(0,300);
  const runtimeId=Array.isArray(control.runtimeId)?control.runtimeId.slice(0,64).filter(Number.isSafeInteger):typeof control.runtimeId==='string'?control.runtimeId.slice(0,300):undefined;
  const item={ref:'control-'+String(observationId).slice(0,8)+'-'+result.length,controlId,name,role,focused:control.focused===true,nativeBounds:native,bounds,clickPoint};
  if(runtimeId!==undefined)item.runtimeId=runtimeId;
  if(typeof control.automationId==='string')item.automationId=control.automationId.slice(0,300);
  result.push(item);
 }
 return result;
}
export function expectedScreenControl(control){return {controlId:control.controlId,name:control.name,role:control.role,bounds:control.nativeBounds,...(control.runtimeId!==undefined?{runtimeId:control.runtimeId}:{}),...(control.automationId?{automationId:control.automationId}:{})};}
