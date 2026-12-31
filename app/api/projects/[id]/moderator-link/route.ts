import { readJsonBody } from '@/lib/read-json';
import { NextResponse } from 'next/server';
import { apiAccess } from '@/lib/access';
import { isSessionId } from '@/lib/sessions';
import { createModeratorLink } from '@/lib/study-service';
import { studyHttpError } from '@/lib/study-http';
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}){
 const access=await apiAccess('editor');if(access instanceof Response)return access;
 const {id}=await params;const body=await readJsonBody(request) as Record<string, unknown> | Response | null;if(body instanceof Response)return body;
 if(!isSessionId(id)||(body?.sessionId!==undefined&&!isSessionId(body.sessionId))||(body?.isTest!==undefined&&typeof body.isTest!=='boolean'))return NextResponse.json({error:'invalid_request'},{status:400});
 try{return NextResponse.json(await createModeratorLink(id,access.id,body??{}));}catch(e){return studyHttpError(e);}
}
