# MCP server: use your home from Claude and other AI clients

Cerebrum can publish your home as an **MCP server** (Model Context Protocol). AI clients such as Claude Desktop, Claude Code or any other MCP client can then answer questions like "Which lights are on?", "What was the living room temperature last night?" or "Which integrations are offline?" by reading your installation through Cerebrum.

The MCP server is **read-only**. MCP clients cannot switch devices, write KNX group addresses, create or change routines, or modify Cerebrum's memory.

It works even when Cerebrum's own AI assistant is disabled: the external client brings its own model.

## Turn it on

1. Open the Cerebrum node and expand **MCP server (external AI clients)**.
2. Tick **Publish Cerebrum as an MCP server**.
3. Click **Generate** next to **Access token** and copy the token. Once you click **Done** the token is hidden; if you lose it, generate a new one (and update your clients).
4. Choose the **tools to publish** (see below).
5. Click **Done** and deploy.

The section shows the endpoint address, for example:

```text
http://<node-red-host>:1880/cerebrum/mcp
```

If you run several Cerebrum nodes with MCP enabled, address one of them with `/cerebrum/mcp/<node id>`; the editor shows the exact address for each node.

## Connect a client

Every request must carry the token in the `Authorization` header:

```text
Authorization: Bearer <token>
```

**Claude Code**: the editor shows a ready-to-copy command:

```bash
claude mcp add --transport http cerebrum http://<node-red-host>:1880/cerebrum/mcp --header "Authorization: Bearer <token>"
```

**Other clients**: configure a *Streamable HTTP* (or simply *HTTP*) MCP server with the URL above and the `Authorization` header. A JSON configuration typically looks like this:

```json
{
  "mcpServers": {
    "cerebrum": {
      "type": "http",
      "url": "http://<node-red-host>:1880/cerebrum/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

Clients that only support local (stdio) servers, such as some Claude Desktop versions, can reach the endpoint through a bridge such as `mcp-remote`.

## Tools

Tools are grouped; only the groups you tick are published. A tool also stays hidden while its source is unavailable (for example the KNX tools without a KNX gateway).

| Group | Tools | What the client can read | Default |
| --- | --- | --- | --- |
| Device states | `home_list_states` | Current state of devices across all integrations known to Cerebrum, with room/area, kind and freshness. | on |
| KNX ETS catalog | `knx_catalog` | Group addresses, names, areas, DPT and access from the ETS import. | on |
| KNX telegram history | `knx_history` | Decoded KNX telegrams over a time range. | on |
| Connected integrations | `integrations_list`, `integration_read` | Integrations registered with Cerebrum (for example Home Assistant), their health and their read operations. | on |
| Household memory | `cerebrum_memory` | Saved instructions, past conversations, observations. **Private.** | off |
| JavaScript routines | `cerebrum_automations` | Names, status and source code of saved routines. | off |
| Cameras | `camera_list`, `camera_snapshot` | Camera list and current snapshots as images. **Private.** | off |

Only the KNX group addresses selected in **ETS Access** are visible, in the catalog, the history and the device states alike.

## Security

- The endpoint is served by Node-RED's HTTP server (the same one used by `http in` nodes) and refuses every request without the correct token.
- Requests sent by a web page from another origin are refused.
- Tool calls are limited to 240 per minute.
- Every tool call is recorded in Cerebrum's **operations** log, with the tool name, its arguments and the client.
- Data read by a client is sent to that client's AI provider, exactly as with Cerebrum's own assistant. Enable the private groups only for clients you trust.
- Use HTTPS (Node-RED `https` setting or a reverse proxy) when the endpoint is reachable outside your local network. If `httpNodeAuth` is configured in Node-RED's settings, it also applies to this endpoint; most MCP clients cannot send both basic authentication and the bearer token, so use a reverse proxy in that case.

## What the other Max Supervibe nodes publish

When these packages are installed in the same Node-RED, they publish their devices to Cerebrum automatically and read-only. Their states appear in `home_list_states`, in Cerebrum's chat, history and JavaScript routines, and in `integrations_list` / `integration_read`. Nothing has to be configured, and no package can be commanded through this link.

| Package | What Cerebrum receives |
| --- | --- |
| KNX Ultimate | Used directly by Cerebrum through the KNX gateway (ETS catalog, telegrams, commands). |
| Hue Ultimate | Lights and room/zone groups (on/off, brightness), motion, temperature, illuminance, humidity, contact, battery, connectivity, buttons. |
| Matter Ultimate | On/off, level, contact, occupancy, temperature, humidity, illuminance, blinds, locks, thermostats, battery, power, energy, buttons, connection. |
| Alarm Ultimate | Panel state, siren and zones (open/closed, bypassed, supervision lost). Arming and codes are never exposed. |
| SIA Ultimate | Link with the panel, arming state reported by the panel, last SIA event of every zone; every event is also delivered as an event. |
| Hikvision Ultimate | Connection, camera/NVR events per channel, AX Pro zones and arming state, intercom call state, ANPR plates, access-control events. |
| AlfaSinapsi Ultimate | Power drawn, fed in, produced and consumed; energy totals; tariff band; meter cutoff warning. |
| UniFi Ultimate | Protect cameras; Network devices and clients (on demand); presence (home/away); Access doors and events. |

Fast-changing numbers (power, temperature…) reach Cerebrum at most once a minute per value; their current value is always available on demand.

## For node developers

The MCP tools are built from the same integration registry Cerebrum already uses. A Node-RED package that registers a provider with Cerebrum becomes readable through `integrations_list` and `integration_read` automatically, without any MCP code.

The simplest way is to copy `nodes/utils/cerebrumIntegration.js` from this package into yours (it has no dependencies, and Cerebrum stays optional):

```js
const { registerCerebrumIntegration } = require('./utils/cerebrumIntegration')

const integration = registerCerebrumIntegration({
  adapter: {
    id: 'my-devices',
    title: 'My devices',
    operations: [{ id: 'list-entities', description: 'Lights and sensors of … with their current state' }]
  },
  provider: {
    id: `my-devices:${node.id}`,
    title: node.name,
    isReady: () => connected,
    listEntities: async () => [/* { id, name, kind, state, unit, area } */],
    getEntity: async id => /* one entity */ null
  },
  minIntervalMs: 60000 // optional: throttle fast numeric values
})

// On every change:
integration.emit({ entityId: 'light-1', state: 'on', resourceName: 'Kitchen light', area: 'Kitchen', kind: 'light' })

node.on('close', () => integration.dispose())
```

The helper drops repeated identical states and delivers events whose `eventType` is not `state_changed` (button presses, alarms) every time. Operations can carry a `title` and a `description`; the description is what the AI model reads to decide when to use the operation, so make it specific. A provider can describe standard operations in its own words, but cannot change their method, effect or safeguards.

The standard read operations are called as follows:

| Operation | Provider method call |
| --- | --- |
| `list-entities` | `listEntities({ force })` |
| `read-entity` | `getEntity(objectId)` |
| `list-services` | `listServices()` |

Write operations are not published through MCP.
