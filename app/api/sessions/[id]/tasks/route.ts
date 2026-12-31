import { readJsonBody } from '@/lib/read-json';
import { sessionPossession, credentialDigest } from '@/lib/replay-invitations';
import { NextResponse } from 'next/server';
import { getPublicProject } from '@/lib/public-project';
import { isSessionId } from '@/lib/sessions';
import { studyCommandSchema,type Actor } from '@/lib/study-protocol';
import { applySessionStudyCommand,verifyModeratorToken } from '@/lib/study-service';
import { sessionsRatelimit } from '@/lib/ratelimit';
import { studyHttpError } from '@/lib/study-http';
import { refuseGuest } from '@/lib/guest-request';
const MODERATOR_WITHOUT_PARTICIPANT = new Set(['read','resume','heartbeat']);
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}){
  // The demo guest only reads, here too.
  const refused = await refuseGuest(request);
  if (refused) return refused;
 const access=await getPublicProject(request,'tasks');if(access.response)return access.response;
 const {project,ip}=access;
 const {success}=await sessionsRatelimit.limit(`${project.id}:tasks:${ip}`);
 if(!success)return NextResponse.json({error:'rate_limited'},{status:429});
 if(project.status!=='active')return NextResponse.json({error:'project_inactive'},{status:403});
 const {id}=await params;if(!isSessionId(id))return NextResponse.json({error:'not found'},{status:404});
 const body=await readJsonBody(request);if(body instanceof Response)return body;const parsed=studyCommandSchema.safeParse(body);if(!parsed.success)return NextResponse.json({error:'invalid_command'},{status:400});
 try{
  let actor:Actor={kind:'participant'};const authorization=request.headers.get('authorization');
  if(authorization){if(!authorization.startsWith('Bearer '))return NextResponse.json({error:'invalid_moderator_token'},{status:403});actor=await verifyModeratorToken(authorization.slice(7),project.id,id);}
  const moderatorProof=request.headers.get('x-moderator-token');
  let moderated=actor.kind==='moderator';
  if(!moderated&&moderatorProof){actor=await verifyModeratorToken(moderatorProof,project.id,id);moderated=true;}
  const digest=credentialDigest(request.headers.get('x-session-credential'));
  const moderatorOperation=moderated&&MODERATOR_WITHOUT_PARTICIPANT.has(parsed.data.action);
  if(!moderatorOperation){
   if(moderated&&!digest)return NextResponse.json({error:'participant_credential_required'},{status:403});
   if(!await sessionPossession(request,project.id,id))return NextResponse.json({error:'session_credential_invalid'},{status:moderated?403:409});
  }
  return NextResponse.json({study:await applySessionStudyCommand(project.id,id,parsed.data,actor,{digest,moderator:moderatorOperation})});
 }catch(e){return studyHttpError(e);}
}
