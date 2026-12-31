import { readJsonBody } from '@/lib/read-json';
import { NextResponse } from 'next/server';
import { apiAccess } from '@/lib/access';
import { isSessionId } from '@/lib/sessions';
import { studyCommandSchema } from '@/lib/study-protocol';
import { applySessionStudyCommand } from '@/lib/study-service';
import { studyHttpError } from '@/lib/study-http';
export async function PATCH(request:Request,{params}:{params:Promise<{id:string;sid:string;tid:string}>}){
 const access=await apiAccess('editor');if(access instanceof Response)return access;
 const {id,sid,tid}=await params;if(!isSessionId(id)||!isSessionId(sid))return NextResponse.json({error:'not found'},{status:404});
 const body=await readJsonBody(request) as Record<string, unknown> | Response | null;if(body instanceof Response)return body;const parsed=studyCommandSchema.safeParse({...body,action:'assess',taskId:tid});
 if(!parsed.success||parsed.data.score===undefined)return NextResponse.json({error:'invalid_assessment'},{status:400});
 try{return NextResponse.json({study:await applySessionStudyCommand(id,sid,parsed.data,{kind:'moderator',id:access.id})});}catch(e){return studyHttpError(e);}
}
