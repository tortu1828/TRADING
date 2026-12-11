import {useEffect,useRef} from 'react';
import {onAuthStateChanged} from 'firebase/auth';
import {auth} from '../lib/firebase';
import {audioBlobUrl,userAudio,type AudioPayload} from '../lib/welcomeAudio';

// Only console diagnostics: never log account IDs, credentials, file data or URLs.
const trace=(stage:string,code?:string)=>console.info('[WelcomeAudio V3]',stage,code||'');
const errorCode=(e:unknown)=>{
  const value=String((e as {code?:unknown;name?:unknown})?.code || (e as {name?:unknown})?.name || 'unknown');
  return /^[a-zA-Z0-9_/-]{1,64}$/.test(value)?value:'unknown';
};
let primed:AudioContext|null=null;
let primeExpiry:number|undefined;
function closeContext(ctx:AudioContext|null){if(ctx&&ctx.state!=='closed')void ctx.close().catch(()=>{});}
function takePrime(){
  if(primeExpiry!==undefined){window.clearTimeout(primeExpiry);primeExpiry=undefined;}
  const ctx=primed;primed=null;return ctx;
}
// Called synchronously by the normal login form, not after authentication.
// A running Web Audio context can later play the authorized sound without a second button.
export function prepareWelcomeAudioOnLogin(event:Event){
  if(!event.isTrusted)return;
  try{
    const w=window as Window & {webkitAudioContext?:typeof AudioContext;AudioContext?:typeof AudioContext};
    const Ctor=w.AudioContext||w.webkitAudioContext;
    if(!Ctor)return;
    if(!primed||primed.state==='closed')primed=new Ctor();
    const ctx=primed;
    void ctx.resume().then(()=>trace('LOGIN_AUDIO_CONTEXT',ctx.state)).catch(e=>trace('LOGIN_AUDIO_CONTEXT_FAILED',errorCode(e)));
    if(primeExpiry!==undefined)window.clearTimeout(primeExpiry);
    primeExpiry=window.setTimeout(()=>closeContext(takePrime()),120000);
  }catch(e){trace('LOGIN_AUDIO_CONTEXT_FAILED',errorCode(e));}
}

export function WelcomeAudioPlayer({uid,splashFinished}:{uid:string;splashFinished:boolean}) {
  const ready=useRef(splashFinished);
  const start=useRef<(()=>void)|null>(null);
  useEffect(()=>{
    ready.current=splashFinished;
    if(splashFinished)start.current?.();
  },[splashFinished]);
  useEffect(()=>{
    if(!uid||auth.currentUser?.uid!==uid){trace('UID_NOT_READY');return;}
    let alive=true, foreground=false, opened=false;
    let sharedContext:AudioContext|null=null;
    let cancelAttempt:(()=>void)|null=null;
    const closeShared=()=>{const ctx=sharedContext;sharedContext=null;closeContext(ctx);};
    function beginAttempt(){
      let active=true, audio:HTMLAudioElement|null=null, url='', acknowledged=false, attempting=false, blocked=false, mediaId='';
      let context:AudioContext|null=null, buffer:AudioBuffer|null=null, source:AudioBufferSourceNode|null=null, decoding=false;
      let retryTimer:number|undefined, decodeTimer:number|undefined;
      const gestureEvents=['pointerup','touchend','click','keydown'] as const;
      const valid=()=>alive&&active&&foreground&&auth.currentUser?.uid===uid;
      const dropContext=()=>{if(context&&sharedContext===context)closeShared();context=null;buffer=null;};
      function removeRetry(){
        blocked=false;
        for(const event of gestureEvents)document.removeEventListener(event,retry,true);
        if(retryTimer!==undefined){window.clearTimeout(retryTimer);retryTimer=undefined;}
      }
      function clear(){
        removeRetry();
        if(decodeTimer!==undefined){window.clearTimeout(decodeTimer);decodeTimer=undefined;}
        decoding=false;buffer=null;
        if(source){const old=source;source=null;old.onended=null;try{old.stop();}catch{}old.disconnect();}
        context=null; // Keep the unlocked context, but never the media, across foreground visits.
        const old=audio;audio=null;
        if(old){old.onplaying=null;old.onended=null;old.onerror=null;old.pause();old.removeAttribute('src');old.load();}
        if(url){URL.revokeObjectURL(url);url='';}
      }
      function acknowledge(method:string){
        if(!valid()){clear();return;}
        removeRetry();
        if(!acknowledged){acknowledged=true;trace('PLAYBACK_STARTED',method);void userAudio({action:'played',mediaId}).catch(e=>trace('RECEIPT_FAILED',errorCode(e)));}
      }
      function play(){
        if(!valid()||!ready.current||!audio||attempting||acknowledged||decoding)return;
        // The context prepared during login is already running; no artificial gesture.
        if(context?.state==='running'&&buffer){
          try{
            source=context.createBufferSource();source.buffer=buffer;source.connect(context.destination);
            source.onended=clear;source.start();acknowledge('WEB_AUDIO');return;
          }catch(e){trace('WEB_AUDIO_FAILED',errorCode(e));if(source){source.onended=null;try{source.stop();}catch{}source.disconnect();source=null;}dropContext();}
        }
        const current=audio;attempting=true;
        void current.play().catch((e)=>{
          if(!valid()||audio!==current)return;
          if(e?.name==='NotAllowedError'){
            trace('AUTOPLAY_BLOCKED');blocked=true;
            for(const event of gestureEvents)document.addEventListener(event,retry,true);
            if(retryTimer===undefined)retryTimer=window.setTimeout(()=>{trace('AUTOPLAY_EXPIRED');clear();},15000);
          }else{trace('MEDIA_PLAY_FAILED',errorCode(e));clear();}
        }).finally(()=>{attempting=false;});
      }
      function retry(e:Event){
        if(!blocked||!e.isTrusted||!ready.current||attempting)return;
        if(e.type==='keydown'&&((e as KeyboardEvent).repeat||['Escape','Shift','Control','Alt','Meta'].includes((e as KeyboardEvent).key)))return;
        // Direct play in the ordinary, trusted interaction. No added control.
        play();
      }
      start.current=play;
      const timer=window.setTimeout(()=>{void (async()=>{
        try{
          if(!valid())return;
          if(!sharedContext||sharedContext.state==='closed')sharedContext=takePrime();
          context=sharedContext;
          trace('CHECKING_AUTHORIZED_AUDIO');
          const {media}=await userAudio<{media:AudioPayload|null}>({action:'get'});
          if(!valid())return;
          if(!media){trace('NO_MEDIA');dropContext();return;}
          mediaId=media.id;url=audioBlobUrl(media);audio=new Audio(url);audio.preload='auto';
          trace('MEDIA_READY');
          audio.onplaying=()=>acknowledge('HTML_AUDIO');
          audio.onended=clear;audio.onerror=()=>{trace('MEDIA_DECODE_FAILED',String(audio?.error?.code||'unknown'));if(!context||(!decoding&&!buffer&&!source))clear();};
          if(context&&context.state!=='closed'){
            const ctx=context;decoding=true;
            if(ctx.state!=='running')void ctx.resume().then(()=>{if(valid()&&context===ctx)play();}).catch(e=>{if(valid())trace('RESUME_FAILED',errorCode(e));});
            // Bounded decode; preserve the native playback path if Web Audio cannot decode this codec.
            decodeTimer=window.setTimeout(()=>{if(!valid()||context!==ctx||!decoding)return;decoding=false;dropContext();trace('WEB_AUDIO_DECODE_TIMEOUT');play();},5000);
            try{
              const raw=atob(media.base64), bytes=new Uint8Array(raw.length);
              for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
              const decoded=await ctx.decodeAudioData(bytes.buffer);
              if(!valid()||context!==ctx)return;
              buffer=decoded;
            }catch(e){if(valid()&&context===ctx){trace('WEB_AUDIO_DECODE_FAILED',errorCode(e));dropContext();}}
            finally{if(context===ctx||context===null){if(decodeTimer!==undefined)window.clearTimeout(decodeTimer);decodeTimer=undefined;decoding=false;}}
          }else if(context){dropContext();}
          play();
        }catch(e){if(valid()){trace('FETCH_OR_PREPARE_FAILED',errorCode(e));dropContext();clear();}}
      })();},0);
      cancelAttempt=()=>{active=false;window.clearTimeout(timer);clear();start.current=null;};
    }
    function leave(){
      if(!foreground)return;
      foreground=false;
      cancelAttempt?.();cancelAttempt=null;
      trace('APP_BACKGROUND');
    }
    function enter(){
      if(!alive||foreground||document.visibilityState==='hidden'||auth.currentUser?.uid!==uid)return;
      foreground=true;
      if(opened)trace('APP_REOPEN');
      opened=true;
      beginAttempt();
    }
    const visibility=()=>{if(document.visibilityState==='hidden')leave();else enter();};
    document.addEventListener('visibilitychange',visibility);
    window.addEventListener('pagehide',leave);
    window.addEventListener('pageshow',enter);
    const unsub=onAuthStateChanged(auth,u=>{if(u?.uid!==uid){alive=false;leave();closeShared();}});
    enter();
    return()=>{
      alive=false;leave();closeShared();unsub();
      document.removeEventListener('visibilitychange',visibility);
      window.removeEventListener('pagehide',leave);
      window.removeEventListener('pageshow',enter);
    };
  },[uid]);
  return null;
}
