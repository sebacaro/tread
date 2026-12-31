# Install the Tread MCP server

This guide connects an MCP client to a self-hosted Tread installation. It does not include personal paths, shared passwords, or a hosted service URL.

## Requirements

- Node.js 20 or newer
- A running Tread app
- For research reads: a token created in Tread under Investigación → Acceso MCP
- For project tools: a dedicated account with the smallest role that can do the job

Do not paste tokens or passwords into documents, chat, or committed JSON. Inject them from the process environment or the system keychain when the client starts.

## Build

```sh
cd mcp-server
npm install
npm run build
```

`npm start` runs `node dist/index.js` over stdio. The client must launch that process. Startup errors go to stderr.

## Client configuration

Use the absolute path of this checkout's `mcp-server/dist/index.js`. A typical path looks like `/path/to/tread/mcp-server/dist/index.js`.

```json
{
  "mcpServers": {
    "tread": {
      "command": "node",
      "args": ["/path/to/tread/mcp-server/dist/index.js"],
      "env": {
        "TREAD_API_BASE": "http://localhost:3000"
      }
    }
  }
}
```

Set `TREAD_API_BASE` to the Tread origin you operate. Outside localhost (`localhost`, `127.0.0.1`, `[::1]`) it must be `https`: the server refuses to send the admin email, password or session cookie over plain `http` to any other host, and `RESEARCH_API_BASE` follows the same rule for its token.

Provide these only through the environment of the MCP process:

- `RESEARCH_API_TOKEN` for the read-only research tools
- `TREAD_ADMIN_EMAIL` and `TREAD_ADMIN_PASSWORD` only if project tools are required

Research tokens cannot call project tools. Project credentials cannot replace a research token.

## Write access

The server is read-only by default.

- `MCP_ALLOW_WRITE=1` enables create and update tools
- `MCP_ALLOW_DESTRUCTIVE=1` also enables delete tools
- Write calls still require `confirm`

Leave both flags unset unless the operator explicitly wants writes.

## Check the connection

1. Restart the MCP client after changing its configuration.
2. Confirm the server lists the read tools.
3. Open a study link only after the prototype URL is set.
4. A click heatmap is not proof that a recording was stored. If recording was requested, replay one completed test session to the end.

## Updates

Replace `src`, `package.json`, `package-lock.json`, and the guides, then run `npm install` and `npm run build` again. Restart the client so it loads the new `dist/index.js`. Updating the template alone does not update the Tread app or `public/tracker.js`.
