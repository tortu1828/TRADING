import React, {useEffect,useMemo,useRef,useState} from 'react';
import {Volume2, Upload, Trash2, Search, Save, Loader2} from 'lucide-react';
import {useAuth} from '../context/AuthContext';
import {adminAudio,audioBlobUrl,checkAudioFile,encodeAudioFile,type AudioConfig,type AudioFrequency,type AudioPayload} from '../lib/welcomeAudio';

export function WelcomeAudioAdmin() {
  const {allUsers}=useAuth();
  const [open,setOpen]=useState(false);
  const [allowed,setAllowed]=useState(false);
  useEffect(()=>{let alive=true;void adminAudio<AudioConfig>({action:'get'}).then(()=>{if(alive)setAllowed(true);}).catch(()=>{});return()=>{alive=false;};},[]);
  if(!allowed)return null;
  return <section className="rounded-2xl border border-amber-500/25 bg-slate-900/80 p-4 sm:p-5">
    <button type="button" className="flex w-full items-center gap-3 text-left" onClick={()=>setOpen(v=>!v)} aria-expanded={open}>
      <Volume2 className="w-5 h-5 text-amber-400 shrink-0"/><span className="flex-1"><span className="block font-bold text-slate-100">Audio de bienvenida</span><span className="block text-xs text-slate-400">Configura el audio y los inversionistas autorizados.</span></span><span className="text-xs font-bold text-amber-300">{open?'Cerrar':'Configurar'}</span>
    </button>
    {open&&<AudioSettings users={allUsers}/>}
  </section>;
}
function AudioSettings({users}:{users:ReturnType<typeof useAuth>['allUsers']}) {
  const [config,setConfig]=useState<AudioConfig|null>(null);
  const [file,setFile]=useState<File|null>(null);
  const [remove,setRemove]=useState(false);
  const [search,setSearch]=useState('');
  const [group,setGroup]=useState('ALL');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [preview,setPreview]=useState('');
  const mounted=useRef(false);
  const previewRef=useRef('');
  const fileInput=useRef<HTMLInputElement>(null);
  function clearPreview(){if(previewRef.current)URL.revokeObjectURL(previewRef.current);previewRef.current='';setPreview('');}
  function putPreview(url:string){if(!mounted.current){URL.revokeObjectURL(url);return;}if(previewRef.current)URL.revokeObjectURL(previewRef.current);previewRef.current=url;setPreview(url);}
  async function load(){setBusy(true);setError('');setNotice('');try{const result=await adminAudio<AudioConfig>({action:'get'});if(mounted.current){setConfig(result);setFile(null);setRemove(false);clearPreview();if(fileInput.current)fileInput.current.value='';}}catch(e:any){if(mounted.current)setError(e?.message||'No se pudo consultar la configuración.');}finally{if(mounted.current)setBusy(false);}}
  useEffect(()=>{mounted.current=true;void load();return()=>{mounted.current=false;if(previewRef.current)URL.revokeObjectURL(previewRef.current);};},[]);
  const candidates=useMemo(()=>Array.from(new Map(users.filter(u=>u.role==='USER'&&u.status==='ACTIVE'&&u.isClaimed!==false&&!!u.uid).map(u=>[u.uid,u])).values()).sort((a,b)=>a.fullName.localeCompare(b.fullName,'es')), [users]);
  const visible=candidates.filter(u=>(group==='ALL'||u.category===group)&&`${u.fullName} ${u.userCode}`.toLowerCase().includes(search.toLowerCase()));
  const missing=config?.selectedUids.filter(uid=>!candidates.some(u=>u.uid===uid))||[];
  function patch(values:Partial<AudioConfig>){setConfig(c=>c?{...c,...values}:c);setNotice('');}
  function select(uid:string,checked:boolean){setConfig(c=>c?{...c,selectedUids:checked?[...new Set([...c.selectedUids,uid])]:c.selectedUids.filter(x=>x!==uid)}:c);setNotice('');}
  function choose(next:File|undefined){if(!next)return;try{const mime=checkAudioFile(next);setFile(next);setRemove(false);setError('');setNotice('');putPreview(URL.createObjectURL(new Blob([next],{type:mime})));}catch(e:any){setError(e.message);if(fileInput.current)fileInput.current.value='';}}
  async function listen(){setBusy(true);setError('');try{const result=await adminAudio<{media:AudioPayload}>({action:'preview'});putPreview(audioBlobUrl(result.media));}catch(e:any){if(mounted.current)setError(e?.message||'No se pudo cargar el audio.');}finally{if(mounted.current)setBusy(false);}}
  async function save(){if(!config||busy)return;setBusy(true);setError('');setNotice('');try{
    const media=file?await encodeAudioFile(file):undefined;
    const result=await adminAudio<AudioConfig>({action:'save',revision:config.revision,enabled:config.enabled,frequency:config.frequency,selectedUids:config.selectedUids,remove,...(media?{media}:{})});
    if(mounted.current){setConfig(result);setFile(null);setRemove(false);clearPreview();if(fileInput.current)fileInput.current.value='';setNotice('Configuración guardada. Se aplicará en el próximo ingreso.');}
  }catch(e:any){if(mounted.current)setError(e?.message||'No se pudo guardar.');}finally{if(mounted.current)setBusy(false);}}
  const control='rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 disabled:opacity-50';
  return <div className="mt-4 border-t border-slate-800 pt-4 space-y-4">
    {error&&<p role="alert" className="text-xs text-rose-300">{error}</p>}
    {notice&&<p role="status" className="text-xs text-emerald-300">{notice}</p>}
    {!config?<button className={control} disabled={busy} onClick={()=>void load()}>{busy?'Cargando…':'Reintentar consulta'}</button>:<fieldset disabled={busy} className="space-y-4 min-w-0">
      <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={config.enabled} onChange={e=>patch({enabled:e.target.checked})}/> Activar audio para usuarios seleccionados</label>
      <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-3">
        <label className="block text-sm font-semibold text-slate-200"><Upload className="inline w-4 h-4 mr-1 text-amber-400"/> Archivo MP3, MP4 o M4A (máx. 10 MB)</label>
        <input ref={fileInput} type="file" accept=".mp3,.mp4,.m4a,audio/mpeg,audio/mp4,video/mp4" onChange={e=>choose(e.target.files?.[0])} className="block w-full text-xs text-slate-300 file:mr-2 file:rounded-lg file:border-0 file:bg-amber-500/15 file:px-3 file:py-2 file:text-amber-300"/>
        <p className="text-xs break-all text-slate-400">{file?`Por cargar: ${file.name}`:remove?'Se eliminará al guardar':config.media?`Actual: ${config.media.name} (${Math.ceil(config.media.size/1024)} KB)`:'Sin archivo'}</p>
        <div className="flex flex-wrap gap-2">
          {config.media&&!file&&!remove&&!preview&&<button type="button" className={control} onClick={()=>void listen()}>Escuchar archivo actual</button>}
          {(file||config.media)&&!remove&&<button type="button" className={`${control} text-rose-300`} onClick={()=>{setFile(null);setRemove(true);patch({enabled:false});clearPreview();if(fileInput.current)fileInput.current.value='';}}><Trash2 className="inline w-4 h-4 mr-1"/> Retirar archivo</button>}
          {remove&&<button type="button" className={control} onClick={()=>setRemove(false)}>Cancelar eliminación</button>}
        </div>
        {preview&&<audio key={preview} src={preview} controls preload="metadata" controlsList="nodownload" className="w-full max-w-lg" onError={()=>setError('El navegador no pudo reproducir este archivo. Prueba un MP3 o MP4 con AAC.')}/>}
      </div>
      <label className="block text-sm font-semibold">Frecuencia <select className={`${control} mt-1 block w-full sm:w-auto`} value={config.frequency} onChange={e=>patch({frequency:e.target.value as AudioFrequency})}><option value="entry">Cada ingreso (sesión o recarga)</option><option value="daily">Una vez al día (hora Colombia)</option><option value="once">Una vez por usuario y archivo</option></select></label>
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2"><h4 className="text-sm font-bold">Usuarios autorizados</h4><span className="text-xs font-semibold text-amber-300">{config.selectedUids.length} seleccionados</span></div>
        <div className="flex flex-col sm:flex-row gap-2"><label className="flex items-center gap-2 flex-1"><Search className="w-4 h-4 text-slate-400"/><input aria-label="Buscar inversionista" placeholder="Nombre o código" value={search} onChange={e=>setSearch(e.target.value)} className={`${control} min-w-0 flex-1`}/></label><select aria-label="Bitácora" value={group} onChange={e=>setGroup(e.target.value)} className={control}><option value="ALL">Todas las bitácoras</option><option value="AZUL">Azul</option><option value="VERDE">Verde</option><option value="NEGRA">Negra</option></select></div>
        <div className="flex flex-wrap gap-2"><button type="button" className={control} onClick={()=>patch({selectedUids:[...new Set([...config.selectedUids,...visible.map(u=>u.uid)])]})}>Seleccionar visibles</button><button type="button" className={control} onClick={()=>patch({selectedUids:config.selectedUids.filter(uid=>!visible.some(u=>u.uid===uid))})}>Deseleccionar visibles</button><button type="button" className={control} onClick={()=>patch({selectedUids:[]})}>Limpiar todos</button></div>
        {missing.length>0&&<button type="button" className="text-xs text-amber-300 underline" onClick={()=>patch({selectedUids:config.selectedUids.filter(u=>!missing.includes(u))})}>Retirar {missing.length} cuentas que ya no aparecen activas</button>}
        <div className="max-h-72 overflow-auto divide-y divide-slate-800 rounded-xl border border-slate-800">{visible.map(u=><label key={u.uid} className="flex items-center gap-3 p-3 cursor-pointer hover:bg-slate-800/50"><input type="checkbox" checked={config.selectedUids.includes(u.uid)} onChange={e=>select(u.uid,e.target.checked)}/><span className="min-w-0 flex-1"><span className="block text-sm font-medium truncate">{u.fullName}</span><span className="block text-xs text-slate-400">{u.userCode} · {u.category}</span></span></label>)}{!visible.length&&<p className="p-3 text-xs text-slate-400">No hay inversionistas activos en este filtro.</p>}</div>
      </div>
      <div className="flex flex-wrap gap-2"><button type="button" disabled={config.enabled&&(!config.selectedUids.length||(!file&&(!config.media||remove)))} className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-black text-slate-950 disabled:opacity-40" onClick={()=>void save()}><Save className="inline w-4 h-4 mr-1"/> Guardar configuración</button><button type="button" className={control} onClick={()=>void load()}>Recargar configuración</button></div>
    </fieldset>}
    {busy&&<p className="text-xs text-slate-400"><Loader2 className="inline w-4 h-4 animate-spin mr-1"/> Procesando…</p>}
  </div>;
}
