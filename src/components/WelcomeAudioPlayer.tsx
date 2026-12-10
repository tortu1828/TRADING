import {useEffect,useRef} from 'react';
import {onAuthStateChanged} from 'firebase/auth';
import {auth} from '../lib/firebase';
import {audioBlobUrl,userAudio,type AudioPayload} from '../lib/welcomeAudio';

// No investor-facing controls. Fetch only for the authenticated UID, then
// wait for the startup splash to actually unmount before requesting playback.
export function WelcomeAudioPlayer({uid,splashFinished}:{uid:string;splashFinished:boolean}) {
  const ready=useRef(splashFinished);
  const start=useRef<(()=>void)|null>(null);
  useEffect(()=>{
    ready.current=splashFinished;
    if(splashFinished)start.current?.();
  },[splashFinished]);
  useEffect(()=>{
    if(!uid||auth.currentUser?.uid!==uid)return;
    let alive=true, audio:HTMLAudioElement|null=null, url='', acknowledged=false, attempting=false, blocked=false, mediaId='';
    let retryTimer:number|undefined;
    function removeRetry(){
      blocked=false;
      document.removeEventListener('click',retry,true);
      document.removeEventListener('keydown',retry,true);
      if(retryTimer!==undefined){window.clearTimeout(retryTimer);retryTimer=undefined;}
    }
    function clear(){
      removeRetry();
      const old=audio;audio=null;
      if(old){old.onplaying=null;old.onended=null;old.onerror=null;old.pause();old.removeAttribute('src');old.load();}
      if(url){URL.revokeObjectURL(url);url='';}
    }
    function play(){
      if(!alive||!ready.current||!audio||attempting||acknowledged||auth.currentUser?.uid!==uid)return;
      const current=audio;
      attempting=true;
      void current.play().catch((e)=>{
        if(!alive||audio!==current)return;
        if(e?.name==='NotAllowedError'){
          // Respect browser policy: only retry on a real, ordinary interaction.
          blocked=true;
          document.addEventListener('click',retry,true);
          document.addEventListener('keydown',retry,true);
          if(retryTimer===undefined)retryTimer=window.setTimeout(clear,15000);
        }else clear();
      }).finally(()=>{attempting=false;});
    }
    function retry(e:Event){
      if(!blocked||!e.isTrusted||!ready.current||attempting)return;
      if(e.type==='keydown' && ((e as KeyboardEvent).repeat || ['Escape','Shift','Control','Alt','Meta'].includes((e as KeyboardEvent).key)))return;
      play();
    }
    start.current=play;
    const unsub=onAuthStateChanged(auth,u=>{if(u?.uid!==uid){alive=false;clear();}});
    // Avoid duplicate requests from the development StrictMode effect replay.
    const timer=window.setTimeout(()=>{void (async()=>{
      try{
        const {media}=await userAudio<{media:AudioPayload|null}>({action:'get'});
        if(!alive||auth.currentUser?.uid!==uid||!media)return;
        mediaId=media.id;url=audioBlobUrl(media);audio=new Audio(url);audio.preload='auto';
        audio.onplaying=()=>{
          if(!alive||auth.currentUser?.uid!==uid){clear();return;}
          removeRetry();
          if(!acknowledged){acknowledged=true;void userAudio({action:'played',mediaId}).catch(()=>{});}
        };
        audio.onended=clear;audio.onerror=clear;
        play();
      }catch{clear();} // Audio failure never blocks login or financial UI.
    })();},0);
    return()=>{alive=false;window.clearTimeout(timer);unsub();clear();start.current=null;};
  },[uid]);
  return null;
}
