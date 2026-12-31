import { NextResponse } from 'next/server';
import { apiAccess, projectOutOfScope } from '@/lib/access';
import { isSessionId } from '@/lib/sessions';
import { getSessionStudy } from '@/lib/study-service';
export async function GET(_request:Request,{params}:{params:Promise<{id:string;sid:string}>}){
 const access=await apiAccess('viewer');if(access instanceof Response)return access;
 const {id,sid}=await params;if(!isSessionId(id)||!isSessionId(sid))return NextResponse.json({error:'not found'},{status:404});
 const hidden=projectOutOfScope(access,id);if(hidden)return hidden;
 // The guest opens only the sessions the demo seed made.
 if(access.guest)return NextResponse.json({error:'not found'},{status:404});
 const study=await getSessionStudy(id,sid);return study?NextResponse.json({study}):NextResponse.json({error:'study_not_found'},{status:404});
}
