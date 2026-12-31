import { readJsonBody } from '@/lib/read-json';
import { NextResponse } from 'next/server';
import { apiAccess, projectOutOfScope } from '@/lib/access';
import { isSessionId } from '@/lib/sessions';
import { taskDefinitionsSchema } from '@/lib/study-protocol';
import { getProjectProtocol,setProjectProtocol } from '@/lib/study-service';
import { getProjectById } from '@/lib/projects';
import { studyHttpError } from '@/lib/study-http';
type Context={params:Promise<{id:string}>};
export async function GET(_request:Request,{params}:Context){
 const access=await apiAccess('viewer');if(access instanceof Response)return access;
 const {id}=await params;if(!isSessionId(id))return NextResponse.json({error:'not found'},{status:404});
 const hidden=projectOutOfScope(access,id);if(hidden)return hidden;
 if(!await getProjectById(id))return NextResponse.json({error:'not found'},{status:404});
 return NextResponse.json({protocol:access.guest ? null : await getProjectProtocol(id)});
}
export async function PUT(request:Request,{params}:Context){
 const access=await apiAccess('editor');if(access instanceof Response)return access;
 const {id}=await params;if(!isSessionId(id))return NextResponse.json({error:'not found'},{status:404});
 const body=await readJsonBody(request) as { tasks?: unknown } | Response | null;if(body instanceof Response)return body;const parsed=taskDefinitionsSchema.safeParse(body?.tasks);
 if(!parsed.success)return NextResponse.json({error:'invalid_tasks'},{status:400});
 try{return NextResponse.json({protocol:await setProjectProtocol(id,parsed.data)});}catch(e){return studyHttpError(e);}
}
