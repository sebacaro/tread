import type { projects } from '@/db/schema';

type Project = typeof projects.$inferSelect;

// Empty counts as unset, as in .env.example.
const API_BASE = process.env.NEXT_PUBLIC_APP_URL?.trim() || 'http://localhost:3000';

export function buildSnippet(project: Project) {
  const snippet = `<script src="${API_BASE}/tracker.js?v=8"
        data-project-id="${project.id}" data-token="${project.ingestToken}"
        data-study-type="${project.studyType}" data-api-base="${API_BASE}"${project.taskProtocol?.tasks.length ? ' data-study-protocol="1"' : ''}></script>`;
  const url = `${API_BASE}/share/${project.slug}?pt=${project.ingestToken}`;
  return { snippet, url };
}
