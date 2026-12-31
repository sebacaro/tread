// The study APIs answer with codes or English sentences. This is what people read instead.
const MESSAGES: Record<string, string> = {
  'name is required': 'El nombre es obligatorio.',
  'study_type must be "task" or "first_click"': 'El tipo de estudio tiene que ser prueba con tareas o primer clic.',
  'No screenshot storage is configured. Create the study without a screenshot, or set BLOB_READ_WRITE_TOKEN or the object storage variables first.':
    'No hay un almacén de capturas configurado. Crea el estudio sin captura, o configura el almacén antes.',
  'No screenshot storage is configured. Set BLOB_READ_WRITE_TOKEN or the object storage variables first.':
    'No hay un almacén de capturas configurado. Configúralo antes de subir la captura.',
  'El almacenamiento de capturas está temporalmente no disponible. Crea el estudio sin captura y agrégala cuando se restablezca el servicio.':
    'El almacenamiento de capturas está temporalmente no disponible. Crea el estudio sin captura y agrégala cuando se restablezca el servicio.',
  'The screenshot must be 4.5 MB or smaller.': 'La captura debe pesar 4,5 MB o menos.',
  'The screenshot must be a PNG, JPEG, GIF or WebP image.': 'La captura debe ser PNG, JPEG, GIF o WebP.',
  'Private storage is full. Free space in the object store and try again.': 'No queda espacio de almacenamiento. Libera espacio en el almacén e inténtalo de nuevo.',
  'Private storage is unavailable. Try again in a moment.': 'El almacenamiento no está disponible. Inténtalo en un momento.',
  'steps must be a non-empty array of { hotspotId, label? }': 'Cada paso necesita un identificador.',
  invalid_tasks: 'No se pudieron guardar las actividades. Revisa que cada una tenga título, instrucciones, criterio privado y un identificador sin espacios ni repetidos.',
  task_project_required: 'El estudio no está listo para guardar actividades.',
  invalid_request: 'No se pudo preparar la sesión. Revisa los datos e inténtalo de nuevo.',
  moderation_unavailable: 'La sesión moderada no está disponible en este momento.',
  invalid_moderator_token: 'El enlace de la sesión ya no es válido.',
  configured_prototype_required: 'Falta la URL del prototipo o las actividades.',
  invalid_prototype_url: 'La URL del prototipo no es válida.',
  invalid_assessment: 'La evaluación no es válida.',
  study_not_found: 'No se encontró la sesión.',
  'not found': 'No se encontró el estudio.',
  command_actor_conflict: 'Otra persona actualizó esta evaluación. Vuelve a cargarla.',
  revision_conflict: 'El estado cambió. Vuelve a cargarlo antes de guardar.',
  moderator_required: 'Solo un especialista puede hacer esto.',
  completed_task_required: 'Solo se evalúa una actividad finalizada.',
  study_completed: 'El estudio ya está finalizado.',
  wrong_current_task: 'Esa no es la actividad en curso.',
  tasks_incomplete: 'Todavía quedan actividades sin finalizar.',
  pending_task_required: 'La actividad todavía no está pendiente.',
  active_task_required: 'La actividad no está en curso.',
  objective_not_reached: 'El objetivo automático no se cumplió.',
  explore_timer_required: 'Esa actividad no tiene un tiempo de exploración.',
  unauthorized: 'Tu sesión venció. Vuelve a iniciar sesión.',
  forbidden: 'Tu rol no permite hacer esto.',
};

/** Spanish message for an API error; anything unknown (or a browser error) reads as the fallback. */
export const errorText = (error: unknown, fallback: string) => {
  const message = error instanceof Error ? error.message : String(error);
  return Object.hasOwn(MESSAGES, message) ? MESSAGES[message] : fallback;
};
