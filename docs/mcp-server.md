# MCP server: use your home from Claude and other AI clients

Cerebrum can publish your home as an **MCP server** (Model Context Protocol). AI clients such as Claude Desktop, Claude Code or any other MCP client can then answer questions like "Which lights are on?", "What was the living room temperature last night?" or "Which integrations are offline?" by reading your installation through Cerebrum.

By default clients can read the house and, with **Device control**, also operate it: "Turn off the kitchen light", "Announce on the speakers that dinner is ready". Untick **Device control** for a read-only server. MCP clients can never create or change routines or modify Cerebrum's memory.

It works even when Cerebrum's own AI assistant is disabled: the external client brings its own model.

## Turn it on

1. Open the Cerebrum node and select the **MCP server** tab.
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
| KNX ETS catalog | `knx_catalog` | Group addresses, names, areas, DPT and access from the ETS import, with the linked KNX devices when the gateway has an imported `.knxproj` project. | on |
| KNX telegram history | `knx_history` | Decoded KNX telegrams over a time range, with the sending device when the gateway has an imported `.knxproj` project. | on |
| Connected integrations | `integrations_list`, `integration_read` | Integrations registered with Cerebrum (for example Home Assistant), their health and their read operations. | on |
| Household memory | `cerebrum_memory` | Saved instructions, past conversations, observations. **Private.** | off |
| JavaScript routines | `cerebrum_automations` | Names, status and source code of saved routines. | off |
| Cameras | `camera_list`, `camera_snapshot` | Camera list and current snapshots as images. **Private.** | off |
| Device control | `knx_write`, `integration_write` | Send KNX commands and run the write operations of integrations. **Physical effects**, see below. | on |

Only the KNX group addresses selected in **ETS Access** are visible, in the catalog, the history and the device states alike. Until a selection is saved there, all of them are enabled.

`home_list_states` is lenient with local models: a query such as `all`, `*` or `tutti` lists everything, area names ignore case, spaces and underscores (an unknown area is searched in the labels instead), numbers sent as text are accepted, and an empty result returns the available areas and sources with a hint to retry.

## Device control

With **Device control** ticked, two more tools are published:

- `knx_write` writes one KNX group address. It accepts only the addresses selected in **ETS Access** and *not* marked read-only there, and checks the value against the address's DPT, exactly like commands from Cerebrum's chat. The command leaves on Cerebrum's KNX output, so that output must be wired to a KNX Ultimate node, as for the chat. It appears only when a KNX gateway is configured. As `destination` it takes the group address, or the exact ETS name of the object (for example `Luce sala tecnica`): this helps clients that show the model only tool names and parameters, such as LM Studio. A name that is not exact, or shared by more than one object, sends nothing and returns the candidates with their group addresses.
- `integration_write` runs a write operation declared by a connected integration. `integrations_list` then also shows each integration's `writeOperations` and their arguments. Today these are:
  - **Home Assistant** (through Cerebrum's Home Assistant link): `write-entity` switches a `light`, `switch` or `input_boolean` entity with `turn_on`, `turn_off` or `toggle`.
  - **TTS Ultimate**: `speak` announces a text on the speakers of a TTS Ultimate node.

Safeguards:

- Use **ETS Access** as the allowlist: mark as read-only every KNX address that clients must not write.
- Alarms, locks, doors, gates and access control are always refused, whatever the client asks: KNX addresses whose name, room or kind mentions them, entities with such names, and integrations of the *security* kind (Alarm Ultimate, SIA Ultimate…).
- The control tools are marked as tools with physical effects, so clients such as Claude ask you to approve each command before sending it. Do not set your client to approve them automatically.
- At most 30 commands per minute.
- Every command is recorded in the **operations** log, with the value sent and the reason given by the client.

## Security

- The endpoint is served by Node-RED's HTTP server (the same one used by `http in` nodes) and refuses every request without the correct token.
- Requests sent by a web page from another origin are refused.
- Tool calls are limited to 240 per minute.
- Every tool call is recorded in Cerebrum's **operations** log, with the tool name, its arguments and the client.
- Device control is on by default: see its safeguards in [Device control](#device-control), and untick it for a read-only server.
- Data read by a client is sent to that client's AI provider, exactly as with Cerebrum's own assistant. Enable the private groups only for clients you trust.
- Use HTTPS (Node-RED `https` setting or a reverse proxy) when the endpoint is reachable outside your local network. If `httpNodeAuth` is configured in Node-RED's settings, it also applies to this endpoint; most MCP clients cannot send both basic authentication and the bearer token, so use a reverse proxy in that case.

## What the other Max Supervibe nodes publish

When these packages are installed in the same Node-RED, they publish their devices to Cerebrum automatically. Their states appear in `home_list_states`, in Cerebrum's chat, history and JavaScript routines, and in `integrations_list` / `integration_read`. Nothing has to be configured. They are read-only, except TTS Ultimate's announcements, which need **Device control**.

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
| Boolean Logic Ultimate | State of the nodes that hold one: Interrupt Flow (passing/blocked), Presence Simulator (running/stopped), Staircase Light (on/off), Blinker (blinking/stopped), Railway Switch (selected output). Only named nodes are published. |
| TTS Ultimate | Every TTS Ultimate node: player, speaking/idle, queue length, last text. With **Device control**, the `speak` operation announces a text. |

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

### Write operations

A provider can also offer operations with a physical effect. They are published through `integration_write` only when the user enables **Device control**, never for integrations of kind `security`. Declare them in the adapter with `effect: 'write'` and a JSON schema of their arguments; Cerebrum validates the arguments against it and calls the method with them plus an `authorization` object:

```js
operations: [{
  id: 'speak',
  method: 'speak',
  effect: 'write',
  description: 'Announce a text on the speakers of …',
  schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', minLength: 1, maxLength: 500 } }, required: ['text'] }
}]
// provider
speak: async ({ text, authorization }) => { /* authorization: { confirmed: true, source: 'cerebrumUltimate', channel: 'mcp' } */ }
```

The standard `write-entity` operation calls `callService({ objectId, operation, value, authorization })`. Validate the arguments in the provider too: refuse what your package should not do.
