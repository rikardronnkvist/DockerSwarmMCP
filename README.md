# DockerSwarmMCP

A production-ready **Model Context Protocol (MCP)** server that exposes **Docker Swarm** operations as MCP tools. Connect any MCP-compatible AI assistant (Claude, Cursor, etc.) to your Docker Swarm cluster and manage services, inspect nodes, stream logs, and scale deployments—all through natural language.

---

## What is MCP?

The [Model Context Protocol](https://modelcontextprotocol.io/) is an open standard that lets AI models interact with external tools and data sources in a structured, typed way. An MCP server advertises a set of *tools* that a client (LLM host) can discover and call. Inputs and outputs are schema-validated, making the integration reliable and safe.

---

## Available Tools

| Tool | Description |
|---|---|
| `swarm_list_services` | List Swarm services with id, name, mode, replicas, image, ports, updatedAt |
| `swarm_inspect_service` | Detailed JSON summary of a single service (spec, endpoint, update status) |
| `swarm_scale_service` | Scale a replicated service (requires `READ_ONLY=false` **and** `force=true`) |
| `swarm_list_nodes` | List Swarm nodes filtered by role and/or availability |
| `swarm_service_logs` | Fetch recent logs from a service (up to 1 MB) |
| `traefik_read_config` | Read Traefik API config/runtime data (**only available when `TRAEFIK_URL` is set**) |
| `swarm_exec_container` | Execute a command inside a container (**only available when `ENABLE_CONTAINER_EXEC=true`**) |

### Tool inputs

#### `swarm_list_services`
| Parameter | Type | Default | Description |
|---|---|---|---|
| `filters` | `Record<string,string[]>` | — | Docker API filter map, e.g. `{"name":["nginx"]}` |
| `namePrefix` | `string` | — | Return only services whose name starts with this prefix |
| `limit` | `number` | `200` | Maximum services to return (1–1000) |

#### `swarm_inspect_service`
| Parameter | Type | Default | Description |
|---|---|---|---|
| `service` | `string` | **required** | Service name or ID |

#### `swarm_scale_service`
| Parameter | Type | Default | Description |
|---|---|---|---|
| `service` | `string` | **required** | Service name or ID |
| `replicas` | `integer ≥ 0` | **required** | Desired replica count |
| `force` | `boolean` | `false` | Must be `true` to confirm the operation |

#### `swarm_list_nodes`
| Parameter | Type | Default | Description |
|---|---|---|---|
| `role` | `"manager" \| "worker"` | — | Filter by role |
| `availability` | `"active" \| "pause" \| "drain"` | — | Filter by availability |

#### `swarm_service_logs`
| Parameter | Type | Default | Description |
|---|---|---|---|
| `service` | `string` | **required** | Service name or ID |
| `sinceSeconds` | `integer` | `3600` | How far back to fetch (seconds) |
| `tail` | `integer` | `200` | Maximum lines to return (1–10000) |
| `timestamps` | `boolean` | `false` | Include timestamps in each line |

#### `traefik_read_config` (optional)
Only registered when `TRAEFIK_URL` is set.

| Parameter | Type | Default | Description |
|---|---|---|---|

#### `swarm_exec_container` (optional)
Only registered when `ENABLE_CONTAINER_EXEC=true`. Executes a command inside a container and returns stdout, stderr, and exit code.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `containerIdOrName` | `string` | **required** | Container ID or name |
| `command` | `string[]` | **required** | Command and arguments to execute (e.g., `["ping", "-c", "4", "8.8.8.8"]`) |
| `workingDir` | `string` | — | Working directory for the command (optional) |
| `user` | `string` | — | User to run command as (optional, defaults to container default) |

**Output:**
```json
{
  "exitCode": 0,
  "stdout": "...",
  "stderr": "..."
}
```
| `endpoint` | `"rawdata" \| "overview" \| "http/routers" \| "http/services" \| "http/middlewares"` | `"rawdata"` | Which Traefik API view to read |

---

## How to Run

## Container Publishing

This repository can publish its container image automatically to GitHub Container Registry (GHCR) using the workflow in `.github/workflows/publish-container.yml`.

- Registry path: `ghcr.io/<owner>/<repo>`
- For this repository: `ghcr.io/rikardronnkvist/dockerswarmmcp`
- `main` publishes `:latest`
- Git tags like `v1.2.3` publish versioned tags alongside the commit SHA tag

Example pull:

```bash
docker pull ghcr.io/rikardronnkvist/dockerswarmmcp:latest
```

Example run:

```bash
docker run -d \
  --name dockerswarm-mcp \
  -p 3000:3000 \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -e MCP_BIND=0.0.0.0 \
  -e MCP_ALLOW_NO_ORIGIN=true \
  -e READ_ONLY=true \
  ghcr.io/rikardronnkvist/dockerswarmmcp:latest
```

### Prerequisites

- Docker Engine with Swarm mode initialised (`docker swarm init`)
- The server must run on (or have socket access to) a **Swarm manager** node

### HTTP mode (default)

```bash
# Build
docker build -t dockerswarm-mcp .

# Run – expose for remote clients
docker run -d \
  --name dockerswarm-mcp \
  -p 3000:3000 \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -e MCP_BIND=0.0.0.0 \
  -e MCP_ALLOWED_HOSTS=docker01.casawero.home,localhost,127.0.0.1 \
  -e MCP_ALLOW_NO_ORIGIN=true \
  -e READ_ONLY=true \
  dockerswarm-mcp
```

Or with Docker Compose:

```bash
docker compose up -d
```

Health check:

```bash
curl http://127.0.0.1:3000/healthz
# → ok
```

### stdio mode

stdio mode is used when the AI client spawns the server as a child process and communicates over stdin/stdout (e.g. Claude Desktop, Cursor).

```bash
docker run -i --rm \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -e MCP_TRANSPORT=stdio \
  dockerswarm-mcp
```

> **Important:** In stdio mode all logging is written to **stderr** so it never pollutes the JSON-RPC stream on stdout.

---

## Smoke Tests

### Health probe

```bash
curl -s http://127.0.0.1:3000/healthz
# ok
```

### MCP initialise (pseudo-curl)

```bash
curl -s -X POST http://127.0.0.1:3000/mcp \
  -H "Accept: application/json, text/event-stream" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"0.0.1"}}}'
```

### List tools

```bash
curl -s -X POST http://127.0.0.1:3000/mcp \
  -H "Accept: application/json, text/event-stream" \
  -H "Content-Type: application/json" \
  -H "mcp-session-id: <session-id-from-init>" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
```

### Call a tool

```bash
curl -s -X POST http://127.0.0.1:3000/mcp \
  -H "Accept: application/json, text/event-stream" \
  -H "Content-Type: application/json" \
  -H "mcp-session-id: <session-id-from-init>" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"swarm_list_services","arguments":{}}}'
```

---

## Configuration Reference

| Environment Variable | Default | Description |
|---|---|---|
| `MCP_TRANSPORT` | `http` | `http` or `stdio` |
| `PORT` | `3000` | HTTP listen port |
| `MCP_BIND` | `127.0.0.1` | HTTP bind address (`0.0.0.0` for all interfaces) |
| `MCP_ALLOWED_HOSTS` | *(empty = allow all)* | Comma-separated Host header allowlist; if set, only listed Host headers are accepted |
| `MCP_ALLOWED_ORIGINS` | *(empty)* | Comma-separated Origin allowlist; empty = no Origin check |
| `MCP_ALLOW_NO_ORIGIN` | `false` | Allow requests without an Origin header when allowlist is set |
| `READ_ONLY` | `true` | `true` = refuse all write operations (scale, etc.) |
| `DOCKER_HOST` | *(socket)* | Override Docker endpoint, e.g. `tcp://192.168.1.1:2375` |
| `TRAEFIK_URL` | *(unset)* | Base URL for Traefik API; when set, enables `traefik_read_config` |
| `REDACT_EXTRA_NAMES` | *(empty)* | Comma-separated env/label/config names to always mask |
| `REDACT_IGNORE_NAMES` | *(empty)* | Comma-separated names that are masked by mistake and should be shown |
| `ENABLE_CONTAINER_EXEC` | `false` | `true` = enables `swarm_exec_container` tool (**⚠️ security sensitive**) |

### TLS / DOCKER_HOST

When using `DOCKER_HOST=tcp://…`, TLS is **not** handled by this server (v1). Terminate TLS externally (e.g. a TLS-terminating proxy, stunnel, or SSH tunnel) and point `DOCKER_HOST` at the plaintext endpoint. Full TLS support (`DOCKER_TLS_VERIFY`, cert/key files) is planned for a future release.

### Security: Container Execution

The `swarm_exec_container` tool is **disabled by default** and must be explicitly enabled via `ENABLE_CONTAINER_EXEC=true`. This tool allows executing arbitrary commands inside containers.

⚠️ **Enabling this feature allows the MCP server client to run any command in any container with the privileges of the Docker user (often root).** Only enable this feature in trusted environments where:
- The MCP client is trustworthy
- Network access to the MCP server is controlled and authenticated
- You understand the full implications of remote command execution

Best practices:
1. **Keep disabled in production** unless absolutely required
2. **Use together with network restrictions** (firewall, VPN, private network)
3. **Monitor audit logs** for unexpected command execution
4. **Rotate credentials** regularly if container command execution is enabled

---

## AI Client Configuration

### VS Code + GitHub Copilot

GitHub Copilot in VS Code can connect to MCP servers through an `mcp.json` file.

For a **remote Swarm**, run this MCP server on a Swarm manager host and point clients to that remote HTTP endpoint.
Do not use `127.0.0.1` unless you are on the same machine or using an SSH tunnel.
By default, host filtering is disabled (all Host headers allowed). If you set `MCP_ALLOWED_HOSTS`, include the hostname clients use (for example `docker01.casawero.home`).

You can configure this server in either location:

- Workspace config (recommended for teams): `.vscode/mcp.json`
- User profile config (available in all projects): run **MCP: Open User Configuration** from the Command Palette

#### Workspace configuration (`.vscode/mcp.json`) – HTTP mode

```json
{
  "servers": {
    "docker-swarm": {
      "type": "http",
      "url": "http://docker01.example.com:3000/mcp"
    }
  }
}
```

#### Optional: local stdio mode (not remote)

This mode starts a local container from VS Code. It is useful only when VS Code can reach the target Docker API (for example via `DOCKER_HOST=tcp://...`), but for remote Swarm the HTTP mode above is usually simpler.

```json
{
  "servers": {
    "docker-swarm": {
      "type": "stdio",
      "command": "docker",
      "args": [
        "run", "-i", "--rm",
        "-v", "/var/run/docker.sock:/var/run/docker.sock:ro",
        "-e", "MCP_TRANSPORT=stdio",
        "dockerswarm-mcp"
      ]
    }
  }
}
```

After adding the server:

1. Open the Command Palette and run **MCP: List Servers**.
2. Start or restart `docker-swarm` if needed.
3. Accept the trust prompt for the server.
4. Open Copilot Chat and use the server tools (for example, ask it to list Swarm services).

Troubleshooting in VS Code:

- Run **MCP: List Servers** and select **Show Output** to inspect server logs.
- If tools do not appear, restart the server from **MCP: List Servers** and reopen Copilot Chat.
- If startup fails with `TypeError: fetch failed`, test reachability from your VS Code machine with `curl -sS http://docker01.casawero.home:3000/healthz`.
- Ensure your container publish is remote-accessible (`-p 3000:3000`, not `127.0.0.1:3000:3000`) and that firewall rules allow TCP/3000.
- If `MCP_ALLOWED_HOSTS` is set, verify it includes the hostname used in the MCP URL.

### Claude Desktop (`claude_desktop_config.json`)

**HTTP mode** (server already running):

```json
{
  "mcpServers": {
    "docker-swarm": {
      "type": "http",
      "url": "http://docker01.example.com:3000/mcp"
    }
  }
}
```

**stdio mode** (Claude spawns the container):

```json
{
  "mcpServers": {
    "docker-swarm": {
      "command": "docker",
      "args": [
        "run", "-i", "--rm",
        "-v", "/var/run/docker.sock:/var/run/docker.sock:ro",
        "-e", "MCP_TRANSPORT=stdio",
        "dockerswarm-mcp"
      ]
    }
  }
}
```

**Remote HTTPS via `mcp-remote`** (use when Claude Desktop rejects the `url` field, or the server uses a self-signed certificate):

```json
{
  "mcpServers": {
    "docker-swarm": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://dockerswarm-mcp.example.com/mcp"],
      "env": {
        "NODE_TLS_REJECT_UNAUTHORIZED": "0"
      }
    }
  }
}
```

> **Note:** `NODE_TLS_REJECT_UNAUTHORIZED=0` disables TLS certificate verification. Only use this on a trusted private network with a self-signed certificate. If your CA is installed in the macOS system keychain, use `"NODE_OPTIONS": "--use-system-ca"` instead.

### Cursor (`~/.cursor/mcp.json`)

Remote Swarm (recommended):

```json
{
  "mcpServers": {
    "docker-swarm": {
      "type": "http",
      "url": "http://docker01.example.com:3000/mcp"
    }
  }
}
```

Local stdio mode:

```json
{
  "mcpServers": {
    "docker-swarm": {
      "command": "docker",
      "args": [
        "run", "-i", "--rm",
        "-v", "/var/run/docker.sock:/var/run/docker.sock:ro",
        "-e", "MCP_TRANSPORT=stdio",
        "dockerswarm-mcp"
      ]
    }
  }
}
```

---

## Security Considerations

### docker.sock access

Mounting `/var/run/docker.sock` into any container is equivalent to granting **root access** to the host. Mitigations:

- Keep `READ_ONLY=true` (default) — prevents scaling and other write operations.
- Run the MCP server only on your internal network or VPN.
- Use socket proxies (e.g. [docker-socket-proxy](https://github.com/Tecnativa/docker-socket-proxy)) to restrict the Docker API surface exposed to the container.

### Origin allowlist (DNS rebinding protection)

When `MCP_ALLOWED_ORIGINS` is set, the server rejects requests whose `Origin` header is not in the list. This mitigates DNS-rebinding attacks against the HTTP endpoint. Example:

```bash
-e MCP_ALLOWED_ORIGINS="http://localhost:3000,http://127.0.0.1:3000"
```

The SDK also automatically validates the `Host` header when binding to `127.0.0.1` or `localhost`.
When binding to `0.0.0.0` for remote clients, set `MCP_ALLOWED_HOSTS` to include expected external hostname(s).

### Secret redaction

Output from `swarm_inspect_service`, `swarm_service_logs`, `traefik_read_config` and `swarm_exec_container` is redacted before it leaves the server. Names are kept and values are replaced with `[REDACTED]`:

- values with a sensitive name (`*_PASSWORD`, `*_SECRET`, `*_TOKEN`, `*_KEY`, `OIDC_CLIENT_ID`, ...)
- values that look like generated tokens, and credentials or tokens inside URLs (in free text, lowercase IDs and digests are kept readable)
- any secret found in a service's environment, wherever it shows up in logs, command output or Traefik config

Tune it with `REDACT_EXTRA_NAMES` and `REDACT_IGNORE_NAMES`. There is no switch to turn it off.

Known gaps: a secret with an ordinary name that looks like normal text is not detected, and secrets that are short (under 8 characters) or a single plain word are only masked next to their name. Redaction prevents accidental exposure; it does not stop a client with `swarm_exec_container` from deliberately encoding or reading secrets.

### READ_ONLY mode

By default `READ_ONLY=true`. The `swarm_scale_service` tool (and any future write tools) will refuse to execute. To enable writes:

```bash
-e READ_ONLY=false
```

Even then, `swarm_scale_service` requires `force=true` in the tool arguments as an additional human-in-the-loop confirmation step.

---

## Development

```bash
# Install dependencies
npm install

# Run with hot-reload (tsx watch)
MCP_TRANSPORT=http npm run dev

# Type-check without emitting
npm run lint

# Build for production
npm run build

# Run the compiled server
npm start
```

---

## License

MIT — see [LICENSE](LICENSE).
