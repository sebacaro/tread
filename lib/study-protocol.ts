import { z } from 'zod';

/** Identificadores que cierran la actividad como lograda.
 *
 * [condition] - Meta guardada. Acepta el `value` antiguo o la lista `values`.
 *
 * Retorna los identificadores, sin vacíos ni repetidos. Una zona sigue siendo una sola. */
export function goalValues(condition?: { value?: string; values?: string[] }): string[] {
  const listed = (condition?.values ?? []).map((value) => value.trim()).filter(Boolean);
  const values = listed.length ? listed : [condition?.value?.trim() ?? ''].filter(Boolean);
  return [...new Set(values)];
}

/** Deja la meta en la forma que el tracker viejo sabe observar.
 *
 * [condition] - Meta ya validada, con al menos un identificador.
 *
 * Retorna la pantalla con `value` igual a la primera de `values`, o la zona con un solo `value`. */
export function canonicalGoal(condition: { type: 'screen' | 'hotspot'; value?: string; values?: string[] }) {
  const values = goalValues(condition);
  if (condition.type === 'hotspot') return { type: 'hotspot' as const, value: values[0] };
  return { type: 'screen' as const, value: values[0], values };
}

const goalValue = z.string().trim().min(1).max(200);
const goalConditionSchema = z.object({
  type: z.enum(['screen', 'hotspot']),
  value: goalValue.optional(),
  values: z.array(goalValue).max(30).optional(),
}).strict().refine((condition) => {
  const values = goalValues(condition);
  return values.length > 0 && (condition.type === 'screen' || values.length === 1);
}, 'a screen goal needs at least one screen and a hotspot goal needs exactly one zone').transform((condition) => canonicalGoal(condition) as { type: 'screen' | 'hotspot'; value: string; values?: string[] });

export const taskDefinitionSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), title: z.string().trim().min(1).max(200),
  instructions: z.string().trim().min(1).max(5000), criterion: z.string().trim().max(5000).default(''),
  completionActor: z.enum(['participant', 'moderator']), evaluation: z.enum(['manual', 'automatic']),
  condition: goalConditionSchema.optional(),
  exploreSeconds: z.union([z.literal(15), z.literal(30), z.literal(60)]).optional(),
}).strict().refine((task) => task.evaluation !== 'automatic' || (task.condition && task.completionActor === 'participant'), 'automatic tasks need a condition and participant completion')
  .refine((task) => !task.exploreSeconds || (!task.condition && task.evaluation === 'manual' && task.completionActor === 'participant'), 'explore time belongs on a participant task without a goal');
export const taskDefinitionsSchema = z.array(taskDefinitionSchema).max(50).refine(tasks => new Set(tasks.map(t => t.id)).size === tasks.length, 'task IDs must be unique');
export type TaskDefinition = z.infer<typeof taskDefinitionSchema>;
export type Protocol = { version: number; tasks: TaskDefinition[] };
export type Actor = { kind: 'participant' | 'moderator'; id?: string };
export type Assessment = { at: string; author: string | null; source: string; score: number | null; previousScore: number | null; note: string };
export type TaskProgress = { id: string; status: 'pending'|'active'|'completed'|'interrupted'; score: 0|1|2|null; source: 'participant'|'automatic'|'moderator'|null; startedAt: string|null; endedAt: string|null; startOffsetMs: number|null; endOffsetMs: number|null; endedBy?: 'timer'; note?: string; history?: Assessment[] };
export type StudyProgress = { sessionId: string; protocol: Protocol; status: 'active'|'suspended'|'abandoned'|'completed'; revision: number; currentTaskId: string|null; tasks: TaskProgress[]; interruptions: {at:string; t:number; kind:'suspend'|'resume'|'timeout'}[] };
export const studyCommandSchema = z.object({
 commandId:z.uuid(), revision:z.number().int().nonnegative(), action:z.enum(['start','end','continue','observe','suspend','resume','heartbeat','finish','read','assess']),
 taskId:z.string().max(80).optional(), result:z.enum(['done','not_achieved','explored']).optional(), score:z.union([z.literal(0),z.literal(1),z.literal(2),z.null()]).optional(),
 note:z.string().max(5000).optional(), t:z.number().int().min(0).max(2147483647).optional(), condition:z.object({type:z.enum(['screen','hotspot']),value:z.string().max(200)}).strict().optional(),
}).strict();
export type StudyCommand=z.infer<typeof studyCommandSchema>;
export class StudyError extends Error { constructor(message:string,public status=409){super(message);} }
export function createStudyProgress(protocol:Protocol,sessionId:string):StudyProgress {
 return {sessionId,protocol:JSON.parse(JSON.stringify(protocol)),status:'active',revision:0,currentTaskId:protocol.tasks[0]?.id??null,tasks:protocol.tasks.map(task=>({id:task.id,status:'pending',score:null,source:null,startedAt:null,endedAt:null,startOffsetMs:null,endOffsetMs:null})),interruptions:[]};
}
export function publicStudyProgress(progress:StudyProgress):StudyProgress {
 return {...progress,protocol:{...progress.protocol,tasks:progress.protocol.tasks.map(task=>({...task,criterion:''}))},tasks:progress.tasks.map(({note:_note,history:_history,...task})=>({...task,score:task.source==='moderator'?null:task.score,source:task.source==='moderator'?null:task.source}))};
}
export function applyStudyCommand(original:StudyProgress,command:StudyCommand,actor:Actor,now=new Date().toISOString()):StudyProgress {
 if(command.action==='read'||command.action==='heartbeat') return original;
 if(command.revision!==original.revision) throw new StudyError('revision_conflict');
 const s:StudyProgress=JSON.parse(JSON.stringify(original));
 const t=command.t??0;
 const current=s.tasks.find(task=>task.id===s.currentTaskId);
 const definition=s.protocol.tasks.find(task=>task.id===s.currentTaskId);
 const grade=(task:TaskProgress,score:0|1|2|null,source:'participant'|'automatic'|'moderator')=>{
  const previousScore=task.score;
  task.score=score;task.source=source;
  if(source==='moderator'){task.note=command.note??'';task.history??=[];task.history.push({at:now,author:actor.id??null,source,score,previousScore,note:task.note});}
 };
 if(command.action==='assess'){
  if(actor.kind!=='moderator') throw new StudyError('moderator_required',403);
  const task=s.tasks.find(task=>task.id===command.taskId);
  if(!task||task.status!=='completed'||command.score===undefined) throw new StudyError('completed_task_required');
  grade(task,command.score,'moderator');
 }else{
  if(s.status==='completed') throw new StudyError('study_completed');
  if(command.taskId&&command.taskId!==current?.id)throw new StudyError('wrong_current_task');
  if(command.action==='finish'){
   if(s.tasks.some(task=>task.status!=='completed'))throw new StudyError('tasks_incomplete');
   s.status='completed';s.currentTaskId=null;
  }else if(command.action==='suspend'){
   s.status='suspended';if(current?.status==='active')current.status='interrupted';s.interruptions.push({at:now,t,kind:'suspend'});
  }else if(command.action==='resume'){
   if(s.status==='active')return original;
   s.status='active';if(current?.status==='interrupted')current.status='active';s.interruptions.push({at:now,t,kind:'resume'});
  }else if(command.action==='start'||command.action==='continue'){
   if(!current||current.status!=='pending'||s.status!=='active')throw new StudyError('pending_task_required');
   current.status='active';current.startedAt=now;current.startOffsetMs=t;
  }else if(command.action==='observe'){
   // Inlined: browser fixtures eval this function by itself.
   const observed=command.condition; const goals=definition?.condition;
   const listed=(goals?.values??[]).map(value=>value.trim()).filter(Boolean);
   const accepted=listed.length?[...new Set(listed)]:(goals?.value?.trim()?[goals.value.trim()]:[]);
   if(!current||!definition||current.status!=='active'||s.status!=='active'||definition.evaluation!=='automatic'||!observed||goals?.type!==observed.type||!accepted.includes(observed.value))return original;
   grade(current,2,'automatic');current.status='completed';current.endedAt=now;current.endOffsetMs=Math.max(t,current.startOffsetMs??0);
  }else if(command.action==='end'){
   if(!current||!definition||current.status!=='active'||s.status!=='active')throw new StudyError('active_task_required');
   if(actor.kind==='moderator')grade(current,command.score??null,'moderator');
   else{
    if(definition.completionActor!=='participant')throw new StudyError('moderator_required',403);
    if(command.score!==undefined||command.note!==undefined)throw new StudyError('moderator_required',403);
    if(definition.evaluation==='automatic'&&command.result!=='not_achieved')throw new StudyError('objective_not_reached');
    if(command.result==='explored'){
     if(definition.condition||!definition.exploreSeconds)throw new StudyError('explore_timer_required');
     current.endedBy='timer';
    }else if(command.result==='not_achieved')grade(current,0,'participant');
   }
   current.status='completed';current.endedAt=now;current.endOffsetMs=Math.max(t,current.startOffsetMs??0);
  }
  if(current?.status==='completed')s.currentTaskId=s.tasks.find(task=>task.status!=='completed')?.id??null;
 }
 s.revision++;return s;
}
