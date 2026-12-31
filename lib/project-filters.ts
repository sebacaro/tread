export type ProjectSearchParams = Record<string, string | string[] | undefined>;

export function projectFilterHref(projectId: string, searchParams: ProjectSearchParams, key: string, value: string | null) {
  const query = new URLSearchParams();
  for (const [name, values] of Object.entries(searchParams)) {
    if (values === undefined) continue;
    for (const item of Array.isArray(values) ? values : [values]) query.append(name, item);
  }
  if (value === null) query.delete(key);
  else query.set(key, value);
  const search = query.toString();
  return `/projects/${projectId}${search ? `?${search}` : ''}`;
}
