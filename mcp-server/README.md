# Tread MCP server

Version **1.3.0**. Read-only by default. An operator can enable writes, and destructive tools stay behind a second flag. The server validates image structure and can turn replay on only when asked.

This is a standalone Node package with stdio transport. It does not import the Tread app and does not connect to the database. Node.js 20 or newer is required.

Default catalog: 13 read tools, including 8 research readers. With every write enabled the catalog grows to 24 tools.

## Install

```sh
cd mcp-server
npm install
npm run build
```

See `GUIA-INSTALACION.md` for client configuration. Use `/path/to/tread/mcp-server/dist/index.js` and set `TREAD_API_BASE` to your own Tread origin, for example `http://localhost:3000`. Any host other than localhost must use `https`; otherwise the admin credentials are never sent.

## Study protocol

Task projects can define an ordered protocol in the Tread editor or with `set_project_tasks({ confirm: projectId, projectId, tasks })`. Each task has `id`, `title`, `instructions`, `criterion`, `completionActor` (`participant` or `moderator`), and `evaluation` (`manual` or `automatic`). Automatic evaluation requires `condition: { type: "screen" | "hotspot", value }`.

The tracker owns the participant panels. Prototypes listen for `tread:taskstart` and `tread:studyfinish` and call `PrototypeTracker.startTask`, `endTask`, `continueTask`, `observeTask`, and `finishStudy`. They should not add their own task modals.

Use `PLANTILLA-ESTUDIO.md` as the study brief. Fill in the prototype path and URL before sending it to an assistant. Do not paste passwords.

## Research token

In Tread, open Investigación → Acceso MCP and create a token. The token is shown once. Tread stores only its SHA-256 hash. Revoke it on the same screen.

```json
{
  "mcpServers": {
    "tread-research": {
      "command": "node",
      "args": ["/path/to/tread/mcp-server/dist/index.js"],
      "env": {
        "TREAD_API_BASE": "http://localhost:3000"
      }
    }
  }
}
```

Inject `RESEARCH_API_TOKEN` from the environment or keychain. Do not commit it.

Research tools only read. The token cannot create, publish, or delete. Its role cannot exceed the role of the person who created it. The limit is 100 requests per minute per token and per IP.

## Safety

- Read-only unless `MCP_ALLOW_WRITE=1`
- Deletes also require `MCP_ALLOW_DESTRUCTIVE=1`
- Write calls require `confirm`
- File tools stay inside `MCP_WORKSPACE_ROOT` when that variable is set
- Outside localhost, API bases must use `https`
