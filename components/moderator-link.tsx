'use client';
import { useState } from 'react';
import { errorText } from '@/components/error-text';
import { LINK, SECONDARY } from '@/components/research/ui';
export function ModeratorLink({projectId,sessionId}:{projectId:string;sessionId?:string}) {
 const [url,setUrl]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 return <span className="inline-flex flex-wrap items-center gap-2"><button disabled={busy} type="button" className={SECONDARY} onClick={async()=>{setBusy(true);setError('');try{const r=await fetch(`/api/projects/${projectId}/moderator-link`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId})});const data=await r.json();if(!r.ok)throw new Error(data.error);setUrl(data.url);}catch(e){setError(errorText(e,'No se pudo generar el enlace. Inténtalo de nuevo.'));}finally{setBusy(false);}}}>{busy?'Preparando…':'Preparar sesión moderada'}</button>{url&&<a href={url} target="_blank" rel="noreferrer noopener" className={`${LINK} text-sm`}>Abrir prototipo · enlace privado</a>}{error&&<span role="alert" className="text-sm text-rose-700">{error}</span>}</span>;
}
