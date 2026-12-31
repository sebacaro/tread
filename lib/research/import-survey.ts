// Turns a survey CSV or JSON into draft blocks. IDs are generated here; the caller never publishes.
import {
  INPUT_TYPES, MAX_BLOCKS, MAX_OPTIONS, blocksSchema, newBlock, validateBlocks,
  type Block, type InputType,
} from '@/lib/research/blocks';

export const SURVEY_IMPORT_TYPES = [
  'context', 'open_question', 'opinion_scale', 'multiple_choice', 'yes_no', 'simple_input', 'legal', 'ranking', 'matrix',
] as const;
type SurveyType = (typeof SURVEY_IMPORT_TYPES)[number];

export const IMPORT_COLUMNS = [
  'orden', 'tipo', 'titulo', 'descripcion', 'obligatoria', 'opciones', 'multiple',
  'escala_min', 'escala_max', 'etiqueta_min', 'etiqueta_max', 'tipo_entrada', 'filas',
] as const;

const MAX_IMPORT_ROWS = MAX_BLOCKS - 2;
const YES = new Set(['si', 'sí', 'true', '1']);
const NO = new Set(['no', 'false', '0']);

export type ImportError = { row: number; message: string };
export type ImportResult =
  | { ok: true; title: string; blocks: Block[] }
  | { ok: false; errors: ImportError[] };

type RawRow = Record<string, string>;
type ParsedRows = { row: number; data: RawRow }[];
type ParsedSurvey = { title: string; rows: ParsedRows } | { errors: ImportError[] };

const cell = (value: unknown) => {
  if (value === undefined || value === null) return '';
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean).join('|');
  return String(value).trim();
};

const fail = (row: number, message: string): ImportError => ({ row, message: `Fila ${row}: ${message}` });

/** Reads one CSV record, including quoted commas, line breaks and doubled quotes. */
function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') { current += '"'; i += 1; }
      else if (char === '"') quoted = false;
      else current += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { cells.push(current); current = ''; }
    else current += char;
  }
  cells.push(current);
  return cells;
}

/** Splits CSV records. A line break inside quotes belongs to the same record. */
function splitCsvRecords(text: string): { records: { row: number; text: string }[] } | { errors: ImportError[] } {
  const records: { row: number; text: string }[] = [];
  let quoted = false;
  let recordStart = 0;
  let recordRow = 1;
  let line = 1;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { index += 1; continue; }
      quoted = !quoted;
      continue;
    }
    if (char !== '\n' && char !== '\r') continue;
    const width = char === '\r' && text[index + 1] === '\n' ? 2 : 1;
    if (!quoted) {
      records.push({ row: recordRow, text: text.slice(recordStart, index) });
      index += width - 1;
      line += 1;
      recordStart = index + 1;
      recordRow = line;
      continue;
    }
    if (width === 2) index += 1;
    line += 1;
  }
  if (quoted) return { errors: [fail(recordRow, 'la comilla no se cerró.')] };
  if (recordStart < text.length) records.push({ row: recordRow, text: text.slice(recordStart) });
  return { records };
}

function parseCsv(text: string): ParsedSurvey {
  const split = splitCsvRecords(text.replace(/^\uFEFF/, ''));
  if ('errors' in split) return split;
  const headerIndex = split.records.findIndex((record) => record.text.trim());
  if (headerIndex < 0) return { errors: [{ row: 1, message: 'El archivo está vacío.' }] };
  const header = split.records[headerIndex];
  const headers = splitCsvLine(header.text).map((name) => name.trim().toLocaleLowerCase('es'));
  if (!headers.includes('tipo') || !headers.includes('titulo')) {
    return { errors: [{ row: header.row, message: 'Faltan las columnas tipo y titulo.' }] };
  }
  const rows: ParsedRows = [];
  for (const record of split.records.slice(headerIndex + 1)) {
    if (!record.text.trim()) continue;
    const values = splitCsvLine(record.text);
    const data: RawRow = {};
    headers.forEach((name, column) => { data[name] = (values[column] ?? '').trim(); });
    rows.push({ row: record.row, data });
  }
  return { title: '', rows };
}

function parseJson(text: string): ParsedSurvey {
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { return { errors: [{ row: 1, message: 'El JSON no se pudo leer.' }] }; }
  const body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as { title?: unknown; blocks?: unknown } : null;
  const list = Array.isArray(parsed) ? parsed : body?.blocks;
  if (!Array.isArray(list)) return { errors: [{ row: 1, message: 'El JSON necesita una lista blocks.' }] };
  const rows = list.map((item, index) => {
    const source = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const data: RawRow = {};
    for (const column of IMPORT_COLUMNS) data[column] = cell(source[column]);
    return { row: index + 1, data };
  });
  return { title: cell(body?.title), rows };
}

function flag(value: string, fallback: boolean): boolean | null {
  if (!value) return fallback;
  const normalized = value.toLocaleLowerCase('es');
  if (YES.has(normalized)) return true;
  if (NO.has(normalized)) return false;
  return null;
}

function labels(value: string): string[] {
  return value.split('|').map((item) => item.trim()).filter(Boolean);
}

function unused(data: RawRow, allowed: string[]): string | null {
  const extra = IMPORT_COLUMNS.filter((column) => !allowed.includes(column) && data[column]);
  return extra.length ? `la columna ${extra[0]} no aplica a este tipo.` : null;
}

function buildBlock(data: RawRow, row: number, id: string): { block: Block } | { error: ImportError } {
  const type = data.tipo as SurveyType;
  if (!SURVEY_IMPORT_TYPES.includes(type)) {
    return { error: fail(row, `el tipo “${data.tipo || 'vacío'}” no se puede importar. Solo se aceptan bloques de encuesta.`) };
  }
  if (!data.titulo) return { error: fail(row, 'falta el título.') };
  if (data.titulo.length > 500) return { error: fail(row, 'el título supera 500 caracteres.') };
  if ((data.descripcion ?? '').length > 5000) return { error: fail(row, 'la descripción supera 5000 caracteres.') };
  const required = flag(data.obligatoria ?? '', true);
  if (required === null) return { error: fail(row, 'obligatoria debe ser si o no.') };

  const block = newBlock(type, data.titulo, id);
  block.description = data.descripcion ?? '';
  block.required = required;

  if (type === 'opinion_scale') {
    const problem = unused(data, ['orden', 'tipo', 'titulo', 'descripcion', 'obligatoria', 'escala_min', 'escala_max', 'etiqueta_min', 'etiqueta_max']);
    if (problem) return { error: fail(row, problem) };
    const min = data.escala_min === '' || data.escala_min === undefined ? 1 : Number(data.escala_min);
    const max = data.escala_max === '' || data.escala_max === undefined ? 5 : Number(data.escala_max);
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max > 10 || min >= max) {
      return { error: fail(row, 'la escala debe ser de enteros entre 0 y 10, con mínimo menor que máximo.') };
    }
    if ((data.etiqueta_min ?? '').length > 100 || (data.etiqueta_max ?? '').length > 100) {
      return { error: fail(row, 'las etiquetas de la escala superan 100 caracteres.') };
    }
    block.config = { min, max, ...(data.etiqueta_min ? { minLabel: data.etiqueta_min } : {}), ...(data.etiqueta_max ? { maxLabel: data.etiqueta_max } : {}) };
    return { block };
  }

  if (type === 'simple_input') {
    const problem = unused(data, ['orden', 'tipo', 'titulo', 'descripcion', 'obligatoria', 'tipo_entrada']);
    if (problem) return { error: fail(row, problem) };
    const inputType = (data.tipo_entrada || 'text') as InputType;
    if (!INPUT_TYPES.includes(inputType)) return { error: fail(row, 'tipo_entrada debe ser text, email o number.') };
    block.config = { inputType };
    return { block };
  }

  if (type === 'multiple_choice' || type === 'ranking' || type === 'matrix') {
    const allowed = type === 'multiple_choice'
      ? ['orden', 'tipo', 'titulo', 'descripcion', 'obligatoria', 'opciones', 'multiple']
      : type === 'matrix'
        ? ['orden', 'tipo', 'titulo', 'descripcion', 'obligatoria', 'opciones', 'filas']
        : ['orden', 'tipo', 'titulo', 'descripcion', 'obligatoria', 'opciones'];
    const problem = unused(data, allowed);
    if (problem) return { error: fail(row, problem) };
    const options = labels(data.opciones ?? '');
    if (options.length < 2) return { error: fail(row, 'faltan al menos 2 opciones.') };
    if (options.length > MAX_OPTIONS) return { error: fail(row, `hay más de ${MAX_OPTIONS} opciones.`) };
    if (options.some((label) => label.length > 500)) return { error: fail(row, 'una opción supera 500 caracteres.') };
    const others = options.filter((label) => label.toLocaleLowerCase('es') === 'otro');
    if (type !== 'multiple_choice' && others.length) return { error: fail(row, 'Otro solo se permite en selección múltiple.') };
    if (others.length > 1) return { error: fail(row, 'solo puede haber una opción Otro.') };
    block.config.options = options.map((label) => ({
      id: crypto.randomUUID(),
      label,
      ...(label.toLocaleLowerCase('es') === 'otro' ? { other: true } : {}),
    }));
    if (type === 'multiple_choice') {
      const multiple = flag(data.multiple ?? '', false);
      if (multiple === null) return { error: fail(row, 'multiple debe ser si o no.') };
      if (multiple) block.config.multiple = true;
    }
    if (type === 'matrix') {
      const rows = labels(data.filas ?? '');
      if (!rows.length) return { error: fail(row, 'faltan las filas de la matriz.') };
      if (rows.length > MAX_OPTIONS) return { error: fail(row, `hay más de ${MAX_OPTIONS} filas.`) };
      block.config.rows = rows.map((label) => ({ id: crypto.randomUUID(), label }));
    }
    return { block };
  }

  const problem = unused(data, ['orden', 'tipo', 'titulo', 'descripcion', 'obligatoria']);
  if (problem) return { error: fail(row, problem) };
  return { block };
}

/** Builds a draft survey. Never returns a published study. */
export function importSurvey(input: { title: string; text: string; filename?: string }): ImportResult {
  const text = input.text ?? '';
  const json = (input.filename ?? '').toLowerCase().endsWith('.json') || text.trim().startsWith('{') || text.trim().startsWith('[');
  const parsed: ParsedSurvey = json ? parseJson(text) : parseCsv(text);
  if ('errors' in parsed) return { ok: false, errors: parsed.errors };

  const title = (input.title || parsed.title).trim();
  const errors: ImportError[] = [];
  if (!title) errors.push({ row: 1, message: 'Falta el nombre del estudio.' });
  if (title.length > 500) errors.push({ row: 1, message: 'El nombre del estudio supera 500 caracteres.' });
  if (!parsed.rows.length) errors.push({ row: 1, message: 'El archivo no tiene preguntas.' });
  if (parsed.rows.length > MAX_IMPORT_ROWS) errors.push({ row: 1, message: `El estudio admite hasta ${MAX_IMPORT_ROWS} preguntas, porque la bienvenida y el agradecimiento ocupan dos bloques.` });

  const ordered = parsed.rows.map((item, index) => {
    const raw = item.data.orden;
    const order = raw ? Number(raw) : index + 1;
    if (raw && (!Number.isInteger(order) || order < 1)) errors.push(fail(item.row, 'orden debe ser un entero mayor que 0.'));
    return { ...item, order };
  }).sort((a, b) => a.order - b.order || a.row - b.row);

  const seenOrder = new Set<number>();
  const seenTitle = new Set<string>();
  const built: Block[] = [];
  for (const item of ordered) {
    if (seenOrder.has(item.order)) errors.push(fail(item.row, `el orden ${item.order} está repetido.`));
    seenOrder.add(item.order);
    const titleKey = (item.data.titulo ?? '').toLocaleLowerCase('es');
    if (titleKey && seenTitle.has(titleKey)) errors.push(fail(item.row, 'el título está repetido.'));
    if (titleKey) seenTitle.add(titleKey);
    const result = buildBlock(item.data, item.row, crypto.randomUUID());
    if ('error' in result) errors.push(result.error);
    else built.push(result.block);
  }
  if (errors.length) return { ok: false, errors };

  const draft = [newBlock('welcome', 'Bienvenida'), ...built, newBlock('thank_you', 'Gracias')];
  const schema = blocksSchema.safeParse(draft);
  if (!schema.success) return { ok: false, errors: [{ row: 1, message: 'El estudio importado no tiene la forma de una encuesta.' }] };
  const problems = validateBlocks(schema.data);
  if (problems.length) return { ok: false, errors: problems.map((problem) => ({ row: 1, message: problem.message })) };
  return { ok: true, title, blocks: schema.data };
}
