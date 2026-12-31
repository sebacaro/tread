import { NextResponse } from 'next/server';
import { StudyError } from '@/lib/study-protocol';
export function studyHttpError(error:unknown){
 if(error instanceof Error&&error.message==='session_credential_invalid')return NextResponse.json({error:error.message},{status:409});
 if(error instanceof StudyError)return NextResponse.json({error:error.message},{status:error.status});
 throw error;
}
