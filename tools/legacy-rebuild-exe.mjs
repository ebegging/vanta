// Rebuild a Vanta Windows SEA executable from its existing Node 26 template.
// No npm packages, no downloads, no postject required. The output is a NEW .exe;
// the input executable and saved data remain unchanged.
import { readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const home = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const preferredTemplate=path.join(home,'Vanta Local AI Studio - Vision Research Edition.exe');
const oldTemplate=path.join(home,'Vanta Local AI Studio - Hardware Edition.exe');
const input = path.resolve(process.argv[2] || ((await stat(preferredTemplate).catch(()=>null)) ? preferredTemplate : oldTemplate));
const output = path.resolve(process.argv[3] || path.join(home, 'Vanta Local AI Studio - Vision Research Edition - Rebuilt.exe'));
if (input === output) throw Error('Choose a NEW output EXE filename; the running/template EXE must not be overwritten.');
const exe = await readFile(input);
const pe = exe.readUInt32LE(0x3c);
if (exe.toString('ascii',pe,pe+4) !== 'PE\0\0') throw Error('Template is not a Windows PE executable.');
const count = exe.readUInt16LE(pe+6);
const optional=pe+24,optionalSize=exe.readUInt16LE(pe+20),sectionStart=optional+optionalSize;
if (exe.readUInt16LE(optional)!==0x20b) throw Error('Only 64-bit Windows executables supported.');
const sectionAlignment=exe.readUInt32LE(optional+32), fileAlignment=exe.readUInt32LE(optional+36);
const dir=optional+112+2*8;
const resourceRva=exe.readUInt32LE(dir);
const sections=[];
for(let i=0;i<count;i++){
  const at=sectionStart+i*40;
  sections.push({at,name:exe.toString('ascii',at,at+8).replace(/\0+$/,''),virtualSize:exe.readUInt32LE(at+8),rva:exe.readUInt32LE(at+12),rawSize:exe.readUInt32LE(at+16),rawStart:exe.readUInt32LE(at+20)});
}
function fileOffset(rva){
  for(const s of sections)if(rva>=s.rva&&rva<s.rva+Math.max(s.virtualSize,s.rawSize))return s.rawStart+rva-s.rva;
  throw Error(`RVA ${rva.toString(16)} is outside all sections.`);
}
const resourceSection=sections.find(s=>s.rva===resourceRva);
if(!resourceSection)throw Error('Could not locate resource section.');
const base=fileOffset(resourceRva);
function items(directory){
  const n=exe.readUInt16LE(base+directory+12)+exe.readUInt16LE(base+directory+14);
  const result=[];
  for(let i=0;i<n;i++){
    const at=base+directory+16+i*8;
    const name=exe.readUInt32LE(at),offset=exe.readUInt32LE(at+4);
    let text=null;
    if(name&0x80000000){
      const start=base+(name&0x7fffffff),length=exe.readUInt16LE(start);
      text=exe.toString('utf16le',start+2,start+2+length*2);
    }
    result.push({id:name&0x7fffffff,name:text,sub:(offset&0x80000000)!==0,offset:offset&0x7fffffff});
  }
  return result;
}
const type=items(0).find(x=>x.id===10);
if(!type?.sub)throw Error('Template has no RT_RCDATA resources.');
const named=items(type.offset).find(x=>x.name==='NODE_SEA_BLOB');
if(!named?.sub)throw Error('Template is missing NODE_SEA_BLOB resource.');
const language=items(named.offset)[0];
if(!language||language.sub)throw Error('Invalid NODE_SEA_BLOB resource metadata.');
const entry=base+language.offset;
const blobRva=exe.readUInt32LE(entry),oldSize=exe.readUInt32LE(entry+4),blobStart=fileOffset(blobRva);
if(blobStart+oldSize>exe.length)throw Error('Old SEA resource exceeds executable length.');
const marker=exe.subarray(blobStart,blobStart+10);
if(marker.readUInt32LE(0)!==0x0143da20||marker.readUInt32LE(4)!==9||marker[8]!==1||marker[9]!==1)
  throw Error('The input EXE is not the tested Node 26 SEA template.');
if(sections.at(-1)!==resourceSection)throw Error('Resource section must be the last section.');
if(blobStart+oldSize < resourceSection.rawStart+resourceSection.rawSize-fileAlignment)
  throw Error('SEA blob is not at the end of its resource section.');
const u64=v=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(v));return b;};
const encoded = [marker, u64(Buffer.byteLength('vanta/agent-teams/server.mjs')),
 Buffer.from('vanta/agent-teams/server.mjs')];
const script=await readFile(path.join(home,'server.mjs'));
encoded.push(u64(script.length),script);
const assets=['index.html','styles.css','app.js','teams.js','favicon.svg'];
encoded.push(u64(assets.length));
for(const name of assets){
  const key=Buffer.from(name),bytes=await readFile(path.join(home,'public',name));
  encoded.push(u64(key.length),key,u64(bytes.length),bytes);
}
const blob=Buffer.concat(encoded);
function align(value,by){return Math.ceil(value/by)*by;}
const newVirtual=(blobStart-resourceSection.rawStart)+blob.length;
const newRaw=align(newVirtual,fileAlignment);
const updated=Buffer.alloc(resourceSection.rawStart+newRaw);
exe.copy(updated,0,0,blobStart);
blob.copy(updated,blobStart);
updated.writeUInt32LE(blob.length,entry+4);
updated.writeUInt32LE(newVirtual,resourceSection.at+8);
updated.writeUInt32LE(newRaw,resourceSection.at+16);
updated.writeUInt32LE(newVirtual,dir+4);
updated.writeUInt32LE(align(resourceSection.rva+newVirtual,sectionAlignment),optional+56); // SizeOfImage
updated.writeUInt32LE(0,optional+64); // Windows can recompute PE checksum if required.
await writeFile(output,updated);
console.log(`Created ${output} (${updated.length} bytes, SEA v9, ${assets.length} embedded web assets).`);
console.log('NOTE: Windows launch requires verification. Unsigned executable; no public network bind.');
