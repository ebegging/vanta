import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';

export function publicAddress(ip) {
  if (isIP(ip) === 4) {
    const [a,b,c] = ip.split('.').map(Number);
    return !(a===0 || a===10 || a===127 || a>=224 || a===169&&b===254 || a===172&&b>=16&&b<=31 || a===192&&b===168 || a===100&&b>=64&&b<=127 || a===192&&b===0&&c===0 || a===198&&(b===18||b===19) || a===192&&b===0&&c===2 || a===198&&b===51&&c===100 || a===203&&b===0&&c===113);
  }
  if (isIP(ip) === 6) {
    if (ip.toLowerCase().includes('.')) return publicAddress(ip.slice(ip.lastIndexOf(':')+1));
    const low=ip.toLowerCase(),first=parseInt(low.split(':')[0]||'0',16);
    return first>=0x2000 && first<=0x3fff && !low.startsWith('2001:db8:');
  }
  return false;
}

export const BROWSER_NETWORK_GUIDANCE='This is a network-address validation failure, not an observed CAPTCHA or website denial. Do not repeat the same navigation, switch to CAPTCHA solving, or claim the page was inspected. If the user says the site works in their normal browser, inspect that existing window with desktop_windows and browser_screen when enabled. Those observations belong to the desktop browser, not this isolated session. Desktop input still requires its usual fresh observation and vision capability. Check the local DNS/VPN/proxy configuration; the cause is not established by the address alone. Do not silently change network settings or allow private/reserved addresses. Retry an empty-step navigation only after the cause is corrected.';

function networkFailure(code,hostname,addresses,lookupCode){
  const diagnostic={phase:'address_validation',hostname,addresses:[...new Set(addresses)].slice(0,32),...(lookupCode?{lookupCode}:{}),causeVerified:false};
  const detail=code==='BROWSER_DNS_NON_PUBLIC'?'The system resolver returned a private or reserved address for '+hostname+'.':'The system resolver could not provide a usable address for '+hostname+'.';
  return Object.assign(Error(detail+' Browser address validation stopped this operation. CAPTCHA status is unknown.'),{code,status:'needs_setup',recoverable:true,networkDiagnostic:diagnostic,guidance:BROWSER_NETWORK_GUIDANCE});
}

// Dependency injection is for deterministic tests, never supplied by agent arguments.
export async function checkPublic(raw,resolve=lookup){
  const url=new URL(raw);
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw Error('Only HTTP(S) URLs without credentials can be crawled.');
  if(url.port&&!((url.protocol==='http:'&&url.port==='80')||(url.protocol==='https:'&&url.port==='443')))throw Error('Public research URLs must use standard ports.');
  const host=url.hostname.replace(/\.$/,'').toLowerCase();
  if(!host.includes('.')||/\.(local|localhost|internal|test|invalid|onion|lan|home)$/.test(host))throw Error('Private or local hostname blocked.');
  if(isIP(host)){if(!publicAddress(host))throw Error('Private IP address blocked.');return url;}
  let ips;
  try{ips=await resolve(host,{all:true,verbatim:true});}
  catch(error){const code=/^[A-Z][A-Z0-9_]{0,39}$/.test(error.code||'')?error.code:'LOOKUP_FAILED';throw networkFailure('BROWSER_DNS_LOOKUP_FAILED',host,[],code);}
  if(!Array.isArray(ips)||!ips.length)throw networkFailure('BROWSER_DNS_LOOKUP_FAILED',host,[]);
  if(ips.some(ip=>!publicAddress(ip?.address)))throw networkFailure('BROWSER_DNS_NON_PUBLIC',host,ips.map(ip=>ip?.address).filter(ip=>isIP(ip)));
  return url;
}

export function browserNetworkFailureFields(error){
  if(!['BROWSER_DNS_NON_PUBLIC','BROWSER_DNS_LOOKUP_FAILED'].includes(error?.code)||!error.networkDiagnostic)return {};
  return {code:error.code,networkDiagnostic:error.networkDiagnostic,guidance:BROWSER_NETWORK_GUIDANCE,...(error.beforeBrowserAction===true?{pageRequestSent:false,completedSteps:0,steps:[]}:{} )};
}
