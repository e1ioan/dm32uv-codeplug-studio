/* DM32.01.L01.048 compatibility and regression tests.
 * Runs against any private local DM32.01.L01.048 CPS .data image (no personal
 * codeplug is committed to this repository).
 */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const crypto=require('node:crypto');
const {Codeplug,SUPPORTED_FIRMWARES}=require('../src/core.js');
require('../src/extras.js');
const CSV=require('../src/csv.js');
require('../src/extras-csv.js');

const fixture=process.argv[2]||process.env.DM32_TEST_CODEPLUG_048||process.env.DM32_TEST_CODEPLUG;
assert(fixture,'Pass a local DM32.01.L01.048 .data file path as argv[2] or DM32_TEST_CODEPLUG_048');
const original=fs.readFileSync(fixture);
const sha256=b=>crypto.createHash('sha256').update(b).digest('hex');
const baseHash=sha256(original);
const fresh=()=>new Codeplug(original);

let passed=0;
function test(name,fn){fn();passed++;console.log('PASS',name)}

function differsOnly(a,b,allowed){
  const actual=[];
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])actual.push(i);
  assert(actual.length>0,'Expected actual byte changes');
  for(const i of actual)assert(allowed.some(([s,e])=>i>=s&&i<e),'Unexpected changed byte at 0x'+i.toString(16));
}

test('Supported firmware list includes both DM32.NRF.01.049 and DM32.01.L01.048',()=>{
  assert(SUPPORTED_FIRMWARES.includes('DM32.NRF.01.049'));
  assert(SUPPORTED_FIRMWARES.includes('DM32.01.L01.048'));
});

test('Zero-edit roundtrip is byte-identical (SHA256)',()=>{
  const cp=fresh();
  assert.equal(cp.firmware,'DM32.01.L01.048');
  assert.equal(cp.bytes.length,659456);
  assert.equal(cp.changedBytes(),0);
  // Untouched buffer matches original byte-for-byte
  assert.equal(sha256(cp.bytes),baseHash);
  assert.deepEqual(Buffer.from(cp.bytes),original);
});

test('DM32.NRF.01.049 marker remains accepted; unknown firmware marker is rejected',()=>{
  const copy049=Uint8Array.from(original);
  const marker='DM32.NRF.01.049';
  for(let i=0;i<32;i++)copy049[0x30+i]=i<marker.length?marker.charCodeAt(i):0;
  const cp049=new Codeplug(copy049);
  assert.equal(cp049.firmware,'DM32.NRF.01.049');

  const bad=Uint8Array.from(original);
  bad[0x30]='X'.charCodeAt(0);
  assert.throws(()=>new Codeplug(bad),/Unsupported firmware family/);
});

test('Channel narrow edit stays inside its exact field bytes',()=>{
  const cp=fresh();
  const off=cp.chOffset(1);
  const origName=cp.channel(1).name;
  const nextName=origName==='TEST-048'?'TEST-048B':'TEST-048';
  cp.setChannel(1,{name:nextName});
  assert.equal(cp.channel(1).name,nextName);
  differsOnly(original,cp.bytes,[[off,off+16]]);
});

test('Key Settings accept lockDelay 0 (Off) and 5..60, reject 1..4 and >60',()=>{
  const cp=fresh();
  const base=cp.block(0x04);
  const k0=cp.keys();
  assert(k0.lockDelay===0||(k0.lockDelay>=5&&k0.lockDelay<=60),'Unexpected lockDelay '+k0.lockDelay);
  const nextSk1=k0.sk1Short===25?18:25;
  cp.setKeys({sk1Short:nextSk1});
  assert.equal(cp.keys().lockDelay,k0.lockDelay);
  differsOnly(original,cp.bytes,[[base+0x87,base+0x88]]);

  cp.setKeys({lockDelay:10});
  assert.equal(cp.keys().lockDelay,10);
  cp.setKeys({lockDelay:0});
  assert.equal(cp.keys().lockDelay,0);
  assert.throws(()=>cp.setKeys({lockDelay:3}),/Keypad lock delay/);
  assert.throws(()=>cp.setKeys({lockDelay:61}),/Keypad lock delay/);
});

test('addChannel accepts OEM CPS unnamed 400 MHz placeholder slot and rejects named slots',()=>{
  const cp=fresh();
  const donor=cp.channels().find(c=>!c.digital);
  assert(donor,'Expected at least one analog channel');
  const nextId=cp.channelCount+1;
  const nextOff=cp.chOffset(nextId);

  // Inject exact OEM DM32.01.L01.048 unnamed 400 MHz placeholder into next slot
  const placeholder=Uint8Array.from([
    0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,
    0x00,0x00,0x00,0x40,0x00,0x00,0x00,0x40,0x00,0x00,0x0B,0x20,0x30,0x00,0x00,0x80,
    0x00,0xFF,0xFF,0xFF,0xFF,0xC0,0x01,0x00,0xFF,0x03,0x00,0x00,0xFF,0xFF,0xFF,0xFF
  ]);
  cp.bytes.set(placeholder,nextOff);
  const added=cp.addChannel(donor.id);
  assert.equal(added,nextId);
  assert.equal(cp.channel(added).name,'NEW-'+added);
  assert.equal(cp.channel(added).txBlocked,true);

  // Verify a named / non-placeholder next slot is still safely refused
  const cp2=fresh();
  cp2.bytes[nextOff]='A'.charCodeAt(0);
  assert.throws(()=>cp2.addChannel(donor.id),/refusing overwrite/);
});

test('Zone membership edit preserves existing 0xFFFF vs 0x0000 empty-slot padding',()=>{
  const cp=fresh();
  assert(cp.zoneCount>=1,'Expected at least one zone');
  const zOff=cp.zoneOffset(1);
  // Force 0xFFFF trailing fill on zone 1, then edit members -> trailing fill must remain 0xFFFF
  for(let i=17;i<145;i++)cp.bytes[zOff+i]=0xFF;
  cp.bytes[zOff+16]=0;
  cp.setMembers('zone',1,[1,2]);
  assert.deepEqual(cp.zone(1).members,[1,2]);
  assert.equal(cp.bytes[zOff+17+4],0xFF);
  assert.equal(cp.bytes[zOff+17+5],0xFF);

  // Force 0x0000 trailing fill on zone 1, then edit members -> trailing fill must remain 0x0000
  for(let i=17;i<145;i++)cp.bytes[zOff+i]=0x00;
  cp.bytes[zOff+16]=0;
  cp.setMembers('zone',1,[1,2]);
  assert.equal(cp.bytes[zOff+17+4],0x00);
  assert.equal(cp.bytes[zOff+17+5],0x00);
});

test('Talk Groups and RX Group Lists parse and edit cleanly on DM32.01.L01.048',()=>{
  const cp=fresh();
  const tgs=cp.talkGroups();
  assert(tgs.length>=1&&tgs.length<=10,'Expected 1..10 active talk groups');
  cp.setTalkGroup(1,{name:'TEST-TG1'});
  assert.equal(cp.talkGroup(1).name,'TEST-TG1');

  const rxs=cp.rxGroups();
  if(rxs.length>=1){
    cp.setRxGroup(1,{name:'TEST-RX1',members:[tgs[0].dmrId]});
    assert.equal(cp.rxGroup(1).name,'TEST-RX1');
    assert.deepEqual(cp.rxGroup(1).members,[tgs[0].dmrId]);
  }
});

test('Channel CSV export does not crash on stale scanIndex > scanCount',()=>{
  const cp=fresh();
  const p=cp.chOffset(1)+25;
  // Simulate a CPS file carrying a stale scan list reference beyond scanCount
  cp.bytes[p]=(cp.bytes[p]&0xC0)|Math.min(32,cp.scanCount+1);
  const exported=CSV.exportCSV(cp,'channels');
  assert.match(exported,new RegExp(`"#${Math.min(32,cp.scanCount+1)}"`));
  assert.throws(()=>CSV.prepare(cp,'channels',exported),/does not exist/);
});

console.log(`\n${passed} DM32.01.L01.048 tests passed; fixture SHA256 ${baseHash}`);
