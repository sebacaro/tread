import type { StudyStatus } from '@/lib/research/blocks';

export const STATUS_LABEL: Record<StudyStatus, string> = { draft: 'Borrador', live: 'Publicado', stopped: 'Detenido' };

const ERRORS: Record<string, string> = {
  unauthorized: 'Tu sesión venció. Vuelve a iniciar sesión.',
  forbidden: 'Tu rol no permite hacer esto. Pide acceso a una persona con el rol de Propietario.',
  folder_exists: 'Ya existe una carpeta con ese nombre.',
  folder_not_found: 'La carpeta ya no existe. Recarga la página.',
  too_many_tokens: 'Revoca un token antes de crear otro.',
  token_not_found: 'El token ya estaba revocado.',
  revision_conflict: 'Otra persona cambió este estudio. Recarga la página antes de guardar.',
  invalid_blocks: 'Revisa los bloques marcados antes de publicar.',
  study_not_found: 'El estudio ya no existe.',
  invalid_status: 'El estado del estudio cambió. Recarga la página.',
  image_too_large: 'La imagen debe pesar 4 MB o menos.',
  unsupported_image_type: 'La imagen debe ser PNG, JPEG, WebP o GIF.',
  storage_full: 'No queda espacio para más imágenes.',
  image_deleted: 'Esa imagen se borró. Súbela de nuevo.',
  unsafe_redirect: 'La redirección debe ser una dirección https de un dominio público, sin usuario ni IP.',
  invalid_clicks: 'El recorrido no coincide con las pantallas.',
  invalid_import: 'No se pudo importar la encuesta.',
  payload_too_large: 'El archivo es demasiado grande.',
  storage_unavailable: 'El almacenamiento de imágenes no está disponible. Inténtalo en un momento.',
};

/** JSON request to the admin API; throws a Spanish message. */
export async function api<T>(url: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    // The browser writes the multipart headers of a FormData itself.
    ...(body === undefined ? {} : body instanceof FormData ? { body }
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  }).catch(() => null);
  if (!response) throw new Error('No hay conexión. Inténtalo de nuevo.');
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const details = (data.details ?? []).map((detail: { message: string }) => detail.message).join(' ');
    throw new Error(`${ERRORS[data.error] ?? 'No se pudo completar la acción.'} ${details}`.trim());
  }
  return data as T;
}
