import { functions, httpsCallable } from './firebase';
export type AudioFrequency = 'entry' | 'daily' | 'once';
export interface AudioMetadata { id: string; name: string; type: string; size: number }
export interface AudioConfig { revision: number; enabled: boolean; frequency: AudioFrequency; selectedUids: string[]; media: AudioMetadata | null }
export interface AudioPayload { id: string; name: string; type: string; base64: string }
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export async function adminAudio<T>(data: object): Promise<T> {
  return (await httpsCallable<object,T>(functions,'adminWelcomeAudioCallable',{timeout:120000})(data)).data;
}
export async function userAudio<T>(data: object): Promise<T> {
  return (await httpsCallable<object,T>(functions,'getWelcomeAudioCallable',{timeout:60000})(data)).data;
}
export function audioBlobUrl(payload: AudioPayload): string {
  if (!['audio/mpeg','audio/mp4'].includes(payload.type) || payload.base64.length > Math.ceil(MAX_AUDIO_BYTES/3)*4) throw Error('Audio inválido');
  const str=atob(payload.base64), bytes=new Uint8Array(str.length);
  for(let i=0;i<str.length;i++)bytes[i]=str.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes],{type:payload.type}));
}
export function checkAudioFile(file: File): string {
  if(!file.size || file.size>MAX_AUDIO_BYTES)throw Error('El archivo debe pesar máximo 10 MB.');
  const ext=file.name.split('.').pop()?.toLowerCase();
  if(ext==='mp3')return 'audio/mpeg';
  if(ext==='mp4'||ext==='m4a')return 'audio/mp4';
  throw Error('Selecciona un archivo MP3, MP4 o M4A.');
}
export async function encodeAudioFile(file: File): Promise<{name:string;base64:string}> {
  const mime=checkAudioFile(file);
  const url=URL.createObjectURL(new Blob([file],{type:mime}));
  try {
    await new Promise<void>((resolve,reject)=>{
      const player=new Audio();
      const finish=(error?:Error)=>{window.clearTimeout(timer);player.onloadedmetadata=null;player.onerror=null;player.removeAttribute('src');player.load();error?reject(error):resolve();};
      const timer=window.setTimeout(()=>finish(Error('No se pudo validar el audio. Prueba un MP3 o MP4 con AAC.')),10000);
      player.preload='metadata';player.onloadedmetadata=()=>finish(Number.isFinite(player.duration)&&player.duration>0?undefined:Error('Duración inválida.'));
      player.onerror=()=>finish(Error('Formato de audio no compatible con este navegador.'));
      player.src=url;
    });
  } finally {URL.revokeObjectURL(url);}
  const result=await new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(Error('No se pudo leer el archivo.'));
    reader.onload=()=>resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
  return {name:file.name,base64:result.slice(result.indexOf(',')+1)};
}
