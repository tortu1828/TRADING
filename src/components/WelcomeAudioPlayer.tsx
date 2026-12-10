import React,{useEffect,useState,useRef} from 'react';
import {Volume2,VolumeX,X,Play,Square} from 'lucide-react';
import {onAuthStateChanged} from 'firebase/auth';
import {auth} from '../lib/firebase';
import {audioBlobUrl,userAudio,type AudioPayload} from '../lib/welcomeAudio';

// Mounted only in the authenticated layout; navigation does not restart it.
export function WelcomeAudioPlayer({uid}:{uid:string}) {
  const [state,setState]=useState<'hidden'|'ready'|'playing'>('hidden');
  const [muted,setMuted]=useState(false);
  const controls=useRef<{play:()=>void;stop:()=>void;mute:()=>void}|null>(null);
  useEffect(()=>{
    if(!uid||auth.currentUser?.uid!==uid)return;
    let alive=true, audio:HTMLAudioElement|null=null, url='', acknowledged=false, attempting=false, blocked=false, mediaId='';
    function clear(){blocked=false;document.removeEventListener('click',firstClick,true);if(audio){audio.pause();audio.onplaying=null;audio.onended=null;audio.onerror=null;audio.removeAttribute('src');audio.load();audio=null;}if(url){URL.revokeObjectURL(url);url='';}if(alive)setState('hidden');}
    function stop(){clear();}
    function play(){if(!alive||!audio||attempting||auth.currentUser?.uid!==uid)return;attempting=true;void audio.play().catch((e)=>{if(!alive||!audio)return;if(e?.name==='NotAllowedError'){blocked=true;setState('ready');document.addEventListener('click',firstClick,true);}else clear();}).finally(()=>{attempting=false;});}
    function firstClick(e:MouseEvent){if(!blocked||!e.isTrusted)return;const target=e.target;if(target instanceof Element&&target.closest('[data-welcome-audio-controls]'))return;blocked=false;document.removeEventListener('click',firstClick,true);play();}
    controls.current={play,stop,mute:()=>{if(audio){audio.muted=!audio.muted;setMuted(audio.muted);}}};
    const unsub=onAuthStateChanged(auth,u=>{if(u?.uid!==uid){alive=false;clear();setState('hidden');}});
    // Defer the call to avoid duplicate requests from the dev StrictMode effect replay.
    const timer=window.setTimeout(()=>{void (async()=>{
      try{
        const {media}=await userAudio<{media:AudioPayload|null}>({action:'get'});
        if(!alive||auth.currentUser?.uid!==uid||!media)return;
        mediaId=media.id;url=audioBlobUrl(media);audio=new Audio(url);audio.preload='auto';
        audio.onplaying=()=>{if(!alive)return;blocked=false;document.removeEventListener('click',firstClick,true);setState('playing');if(!acknowledged){acknowledged=true;void userAudio({action:'played',mediaId}).catch(()=>{});}};
        audio.onended=clear;audio.onerror=clear;
        play();
      }catch{clear();} // Never block login or the financial UI.
    })();},0);
    return()=>{alive=false;window.clearTimeout(timer);unsub();clear();controls.current=null;};
  },[uid]);
  if(state==='hidden')return null;
  return <aside data-welcome-audio-controls="true" className="fixed bottom-4 right-4 z-50 max-w-[calc(100vw-2rem)] flex items-center gap-2 rounded-xl border border-amber-500/30 bg-slate-950 p-3 text-slate-100 shadow-xl" role="region" aria-label="Audio de bienvenida">
    <Volume2 className="w-4 h-4 shrink-0 text-amber-400"/>
    {state==='ready'?<button type="button" className="text-xs font-bold text-amber-300" onClick={()=>controls.current?.play()}><Play className="inline w-4 h-4 mr-1"/> Escuchar bienvenida</button>:<><span className="text-xs">Audio de bienvenida</span><button type="button" aria-label={muted?'Activar sonido':'Silenciar'} className="p-1.5" onClick={()=>controls.current?.mute()}>{muted?<VolumeX className="w-4 h-4"/>:<Volume2 className="w-4 h-4"/>}</button></>}
    <button type="button" aria-label={state==='ready'?'Cerrar audio':'Detener audio'} className="p-1.5" onClick={()=>controls.current?.stop()}>{state==='ready'?<X className="w-4 h-4"/>:<Square className="w-4 h-4"/>}</button>
  </aside>;
}
