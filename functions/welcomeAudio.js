"use strict";
// Independent, authenticated welcome audio module. No public URL or financial writes.
const crypto = require('node:crypto');
const MAX_BYTES = 10 * 1024 * 1024;
const BUCKET = 'trading-a473e.firebasestorage.app';
const frequencies = new Set(['entry', 'daily', 'once']);
const validUid = uid => typeof uid === 'string' && uid.length > 0 && uid.length <= 128 && !/[\/\u0000-\u001f]/.test(uid) && uid !== '.' && uid !== '..';
const isAdmin = (uid, token, account) => !!account && !account.disabled && (
  uid === 'lpx4NLEEMkeh9EJFcG68oPMVdXF2' ||
  account.customClaims?.superadmin === true ||
  (token.email_verified === true && account.emailVerified === true &&
    String(token.email || '').toLowerCase() === String(account.email || '').toLowerCase() &&
    ['juanes9802@gmail.com','elcocalombiano1828@gmail.com'].includes(String(account.email || '').toLowerCase()))
);
function activeInvestor(profile, uid) {
  return !!profile && profile.role === 'USER' && profile.status === 'ACTIVE' &&
    profile.isClaimed !== false && (!profile.uid || profile.uid === uid);
}
function bogotaDay(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {timeZone:'America/Bogota',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
}
function eligible(config, uid, receipt, day) {
  return config?.enabled === true && !!config.media && config.selectedUids.includes(uid) &&
    (config.frequency === 'entry' || !receipt ||
     (config.frequency === 'daily' && receipt.day !== day));
}
function parseBoxes(buf, start, end) {
  const boxes = [];
  for (let p=start; p<end;) {
    if (end-p<8 || boxes.length>=10000) throw Error('MP4 inválido');
    let size=buf.readUInt32BE(p), header=8;
    const type=buf.toString('ascii',p+4,p+8);
    if(size===1){if(end-p<16)throw Error('MP4 inválido');size=Number(buf.readBigUInt64BE(p+8));header=16;}
    else if(size===0)size=end-p;
    if(!Number.isSafeInteger(size)||size<header||size>end-p)throw Error('MP4 inválido');
    boxes.push({type,start:p+header,end:p+size});p+=size;
  }
  return boxes;
}
function hasMp4Audio(buf) {
  try {
    const top=parseBoxes(buf,0,buf.length);
    if(!top.some(x=>x.type==='ftyp')||!top.some(x=>x.type==='mdat'&&x.end>x.start))return false;
    return top.filter(x=>x.type==='moov').some(m=>parseBoxes(buf,m.start,m.end).filter(x=>x.type==='trak').some(t=>
      parseBoxes(buf,t.start,t.end).filter(x=>x.type==='mdia').some(d=>parseBoxes(buf,d.start,d.end).some(h=>
        h.type==='hdlr'&&h.end-h.start>=12&&buf.toString('ascii',h.start+8,h.start+12)==='soun'))));
  } catch { return false; }
}
function hasMp3Frame(buf) {
  let p=0;
  if(buf.length>=10 && buf.toString('ascii',0,3)==='ID3') {
    if([...buf.subarray(6,10)].some(n=>n>127))return false;
    p=10+((buf[6]<<21)|(buf[7]<<14)|(buf[8]<<7)|buf[9])+((buf[5]&16)?10:0);
  }
  if(p+4>buf.length)return false;
  const a=buf[p],b=buf[p+1],c=buf[p+2];
  return a===255&&(b&224)===224&&(b&24)!==8&&(b&6)===2&&(c>>4)>0&&(c>>4)<15&&(c&12)!==12;
}
function parseMedia(media) {
  if(!media||typeof media.name!=='string'||typeof media.base64!=='string')throw Error('Archivo inválido');
  if(media.base64.length>Math.ceil(MAX_BYTES/3)*4||!media.base64.length||!/^[A-Za-z0-9+/]+={0,2}$/.test(media.base64))throw Error('Archivo inválido o mayor a 10 MB');
  const buf=Buffer.from(media.base64,'base64');
  if(!buf.length||buf.length>MAX_BYTES||buf.toString('base64')!==media.base64)throw Error('Archivo inválido o mayor a 10 MB');
  const name=media.name.replace(/[\\/\u0000-\u001f]/g,'_').slice(-160);
  const ext=name.split('.').pop().toLowerCase();
  if(ext==='mp3'&&hasMp3Frame(buf))return {buf,name,type:'audio/mpeg'};
  if(['mp4','m4a'].includes(ext)&&hasMp4Audio(buf))return {buf,name,type:'audio/mp4'};
  throw Error('Se requiere MP3 válido o MP4/M4A con pista de audio');
}
function createWelcomeAudio({admin, db, HttpsError}) {
  const ref=db.collection('welcomeAudio').doc('config');
  const blank={revision:0,enabled:false,frequency:'entry',selectedUids:[],media:null};
  const read=async()=> (await ref.get()).data() || blank;
  const path=id=>`welcome-audio/${id}`;
  const bucket=()=>admin.storage().bucket(BUCKET);
  const receiptRef=(uid,id)=>db.collection('welcomeAudioReceipts').doc(crypto.createHash('sha256').update(JSON.stringify([uid,id])).digest('hex'));
  const fail=(code,msg)=>{throw new HttpsError(code,msg);};
  async function accountFor(request){
    const uid=request.auth?.uid;
    if(!validUid(uid))fail('unauthenticated','Inicia sesión.');
    let account;
    try{account=await admin.auth().getUser(uid);}catch(e){if(e.code==='auth/user-not-found')fail('permission-denied','Cuenta no disponible.');throw e;}
    if(account.disabled)fail('permission-denied','Cuenta deshabilitada.');
    return {uid,account};
  }
  async function investor(uid){return activeInvestor((await db.collection('users').doc(uid).get()).data(),uid);}
  async function mediaPayload(media){
    if(!media||!(/^[0-9a-f-]{36}$/).test(media.id)||!['audio/mpeg','audio/mp4'].includes(media.type)||!Number.isInteger(media.size)||media.size<=0||media.size>MAX_BYTES)fail('failed-precondition','Audio no disponible.');
    const file=bucket().file(path(media.id));
    const [metadata]=await file.getMetadata();
    if(Number(metadata.size)!==media.size)fail('failed-precondition','Archivo inconsistente.');
    const [buf]=await file.download();
    if(buf.length!==media.size)fail('failed-precondition','Archivo inconsistente.');
    return {id:media.id,name:media.name,type:media.type,base64:buf.toString('base64')};
  }
  async function validateSelection(uids){
    if(!Array.isArray(uids)||uids.length>500||uids.some(u=>!validUid(u))||new Set(uids).size!==uids.length)fail('invalid-argument','Selección inválida (máximo 500).');
    for(let i=0;i<uids.length;i+=100){
      const slice=uids.slice(i,i+100);
      const [profiles,accounts]=await Promise.all([db.getAll(...slice.map(u=>db.collection('users').doc(u))),admin.auth().getUsers(slice.map(uid=>({uid})))]);
      const active=new Set(accounts.users.filter(a=>!a.disabled).map(a=>a.uid));
      if(profiles.some((p,j)=>!activeInvestor(p.data(),slice[j])||!active.has(slice[j])))fail('failed-precondition','Hay usuarios no activos o sin cuenta vinculada. Revisa la selección.');
    }
  }
  async function removeObject(id){if(id)try{await bucket().file(path(id)).delete({ignoreNotFound:true});}catch(e){console.warn('[welcomeAudio] cleanup failed',id,e.code);}}
  async function adminHandler(request){
    const {uid,account}=await accountFor(request);
    if(!isAdmin(uid,request.auth.token||{},account))fail('permission-denied','Solo SuperAdmin.');
    const data=request.data||{};
    if(data.action==='get')return await read();
    if(data.action==='preview')return {media:await mediaPayload((await read()).media)};
    if(data.action!=='save')fail('invalid-argument','Acción inválida.');
    if(typeof data.enabled!=='boolean'||!frequencies.has(data.frequency)||!Number.isSafeInteger(data.revision)||data.revision<0|| (data.remove===true&&data.media))fail('invalid-argument','Configuración inválida.');
    const old=await read();
    if(old.revision!==data.revision)fail('aborted','La configuración cambió. Recarga antes de guardar.');
    await validateSelection(data.selectedUids);
    let media=data.remove===true?null:old.media, created=null;
    if(data.media){
      let parsed;
      try{parsed=parseMedia(data.media);}catch(e){fail('invalid-argument',e.message);}
      const id=crypto.randomUUID();
      created={id,name:parsed.name,type:parsed.type,size:parsed.buf.length};
      // GCS Admin SDK upload, no Firebase download token is created by this code.
      await bucket().file(path(id)).save(parsed.buf,{resumable:false,validation:'crc32c',preconditionOpts:{ifGenerationMatch:0},metadata:{contentType:parsed.type,cacheControl:'private, no-store'}});
      media=created;
    }
    if(data.enabled&&(!media||!data.selectedUids.length)){if(created)await removeObject(created.id);fail('invalid-argument','Selecciona un archivo y al menos un usuario.');}
    const next={revision:old.revision+1,enabled:data.enabled,frequency:data.frequency,selectedUids:data.selectedUids,media,updatedAt:new Date().toISOString(),updatedBy:uid};
    try{
      await db.runTransaction(async tx=>{
        const current=(await tx.get(ref)).data()||blank;
        if(current.revision!==data.revision)fail('aborted','La configuración cambió. Recarga antes de guardar.');
        tx.set(ref,next);
        tx.set(db.collection('welcomeAudioAudit').doc(),{revision:next.revision,actorUid:uid,at:next.updatedAt,enabled:next.enabled,frequency:next.frequency,mediaId:media?.id||null,selectedUids:next.selectedUids});
      });
    }catch(e){
      // Do not delete on an ambiguous transaction result: could be referenced by a committed config.
      if(created&&e.code==='aborted')await removeObject(created.id);
      throw e;
    }
    if(old.media&&old.media.id!==media?.id)await removeObject(old.media.id);
    return next;
  }
  async function userHandler(request){
    const {uid}=await accountFor(request);
    const data=request.data||{};
    if(!['get','played'].includes(data.action))fail('invalid-argument','Acción inválida.');
    if(!await investor(uid))return {media:null};
    const config=await read();
    if(!config.enabled||!config.media||!config.selectedUids.includes(uid))return {media:null};
    const rr=receiptRef(uid,config.media.id);
    if(data.action==='played'){
      if(data.mediaId!==config.media.id)return {ok:false};
      await db.runTransaction(async tx=>{
        const c=(await tx.get(ref)).data()||blank;
        const p=(await tx.get(db.collection('users').doc(uid))).data();
        if(c.enabled&&c.media?.id===data.mediaId&&c.selectedUids.includes(uid)&&activeInvestor(p,uid))tx.set(rr,{uid,mediaId:data.mediaId,day:bogotaDay(),at:new Date().toISOString()});
      });
      return {ok:true};
    }
    if(!eligible(config,uid,(await rr.get()).data(),bogotaDay()))return {media:null};
    const media=await mediaPayload(config.media);
    const fresh=await read();
    if(fresh.revision!==config.revision||!await investor(uid)||!eligible(fresh,uid,(await rr.get()).data(),bogotaDay()))return {media:null};
    return {media};
  }
  return {adminHandler,userHandler};
}
module.exports={createWelcomeAudio,parseMedia,hasMp4Audio,hasMp3Frame,eligible,activeInvestor,isAdmin,bogotaDay,MAX_BYTES};
