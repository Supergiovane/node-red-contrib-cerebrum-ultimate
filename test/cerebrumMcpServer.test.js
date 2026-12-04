'use strict'
/* eslint-env mocha */

const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')
const Module = require('module')
const { EventEmitter } = require('events')
const { Readable } = require('stream')
const {
  CEREBRUM_MCP_PROTOCOL_VERSIONS,
  createCerebrumMcpHttpHandler,
  createCerebrumMcpServer,
  generateCerebrumMcpToken,
  coerceCerebrumMcpArguments,
  tokensMatch,
  validateCerebrumMcpArguments
} = require('../nodes/utils/cerebrumMcpServer')
const {
  CEREBRUM_MCP_DEFAULT_TOOL_GROUPS,
  CEREBRUM_MCP_TOOL_GROUPS,
  buildCerebrumMcpTools,
  createCerebrumMcpWriteLimiter,
  isCerebrumMcpSecurityTarget,
  normalizeCerebrumMcpToolGroups
} = require('../nodes/utils/cerebrumMcpTools')
const { normalizeCerebrumIntegrationOperation, STANDARD_OPERATIONS } = require('../nodes/utils/cerebrumIntegrationContract')

const rpc = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })

const fakeRequest = ({ method = 'POST', headers = {}, body, params = {} } = {}) => {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))])
  req.method = method
  req.headers = { host: 'home.local:1880', ...headers }
  req.params = params
  req.socket = { remoteAddress: '127.0.0.1' }
  return req
}

const callHttp = async (handler, request) => {
  let res
  const done = new Promise(resolve => {
    res = {
      statusCode: 200,
      headers: {},
      headersSent: false,
      setHeader (key, value) { this.headers[key.toLowerCase()] = value },
      end (body) {
        this.headersSent = true
        resolve({ statusCode: this.statusCode, headers: this.headers, body: body ? JSON.parse(body) : undefined })
      }
    }
  })
  await handler(fakeRequest(request), res)
  return done
}

const textOf = response => JSON.parse(response.result.content[0].text)

describe('Cerebrum MCP protocol server', () => {
  const echoTool = {
    name: 'echo',
    description: 'Echo the text',
    inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 10 } }, required: ['text'], additionalProperties: false },
    handler: async ({ text }) => ({ echoed: text })
  }
  const failingTool = { name: 'broken', description: 'Always fails', inputSchema: { type: 'object', properties: {} }, handler: async () => { throw new Error('device offline') } }

  it('negotiates the protocol version and advertises only tools', async () => {
    const server = createCerebrumMcpServer({ serverInfo: { name: 'test', version: '1' }, instructions: 'Read only' })
    const known = await server.handleMessage(rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } }))
    expect(known.result.protocolVersion).to.equal('2025-06-18')
    expect(known.result.capabilities).to.deep.equal({ tools: { listChanged: false } })
    expect(known.result.instructions).to.equal('Read only')
    const unknown = await server.handleMessage(rpc('initialize', { protocolVersion: '1999-01-01' }))
    expect(unknown.result.protocolVersion).to.equal(CEREBRUM_MCP_PROTOCOL_VERSIONS[0])
    expect(await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' })).to.equal(null)
    expect((await server.handleMessage(rpc('ping'))).result).to.deep.equal({})
    expect((await server.handleMessage(rpc('sampling/createMessage'))).error.code).to.equal(-32601)
    expect((await server.handleMessage({ id: 1, method: 'ping' })).error.code).to.equal(-32600)
  })

  it('lists and calls tools, reporting failures as readable tool errors', async () => {
    const calls = []
    const server = createCerebrumMcpServer({ listTools: () => [echoTool, failingTool, { name: 'no handler' }], onToolCall: entry => calls.push(entry) })
    const list = await server.handleMessage(rpc('tools/list'))
    expect(list.result.tools.map(tool => tool.name)).to.deep.equal(['echo', 'broken'])
    expect(list.result.tools[0]).to.not.have.property('handler')

    const ok = await server.handleMessage(rpc('tools/call', { name: 'echo', arguments: { text: 'ciao' } }))
    expect(textOf(ok)).to.deep.equal({ echoed: 'ciao' })
    const invalid = await server.handleMessage(rpc('tools/call', { name: 'echo', arguments: { text: 'ciao', extra: 1 } }))
    expect(invalid.result.isError).to.equal(true)
    expect(invalid.result.content[0].text).to.contain("unknown argument 'extra'")
    const failed = await server.handleMessage(rpc('tools/call', { name: 'broken', arguments: {} }))
    expect(failed.result).to.deep.equal({ content: [{ type: 'text', text: 'device offline' }], isError: true })
    const missing = await server.handleMessage(rpc('tools/call', { name: 'write_everything', arguments: {} }))
    expect(missing.error.code).to.equal(-32602)
    expect(calls.map(call => [call.name, call.status])).to.deep.equal([['echo', 'succeeded'], ['echo', 'rejected'], ['broken', 'failed']])
  })

  it('answers batches, rate-limits tool calls and truncates huge results', async () => {
    const big = { name: 'big', description: 'Big', inputSchema: { type: 'object', properties: {} }, handler: async () => 'x'.repeat(5000) }
    const server = createCerebrumMcpServer({ listTools: () => [echoTool, big], callsPerMinute: 2, maxResultBytes: 1000 })
    const batch = await server.handlePayload([rpc('ping', undefined, 1), { jsonrpc: '2.0', method: 'notifications/initialized' }, rpc('tools/call', { name: 'big' }, 2)])
    expect(batch.map(item => item.id)).to.deep.equal([1, 2])
    expect(Buffer.byteLength(batch[1].result.content[0].text)).to.be.below(1100)
    expect(batch[1].result.content[0].text).to.contain('Result truncated')
    await server.handleMessage(rpc('tools/call', { name: 'echo', arguments: { text: 'a' } }))
    const limited = await server.handleMessage(rpc('tools/call', { name: 'echo', arguments: { text: 'a' } }))
    expect(limited.result.isError).to.equal(true)
    expect(limited.result.content[0].text).to.contain('Too many tool calls')
  })

  it('validates first-level arguments', () => {
    const schema = { type: 'object', properties: { n: { type: 'integer', minimum: 1, maximum: 5 }, mode: { type: 'string', enum: ['a', 'b'] }, list: { type: 'array', maxItems: 1 } }, additionalProperties: false }
    expect(validateCerebrumMcpArguments(schema, { n: 3, mode: 'a', list: [] })).to.deep.equal([])
    expect(validateCerebrumMcpArguments(schema, { n: 9, mode: 'c', list: [1, 2] })).to.have.length(3)
    expect(validateCerebrumMcpArguments(schema, { n: 1.5 })).to.deep.equal(["argument 'n' must be integer"])
    expect(validateCerebrumMcpArguments(schema, [])).to.deep.equal(['arguments must be an object'])
  })

  it('accepts numbers and booleans sent as text and null for unused arguments, as local models send them', async () => {
    const schema = { type: 'object', properties: { n: { type: 'integer' }, x: { type: 'number' }, on: { type: 'boolean' }, text: { type: 'string' } }, required: ['text'], additionalProperties: false }
    expect(coerceCerebrumMcpArguments(schema, { n: ' 50 ', x: '2.5', on: 'TRUE', text: '7' })).to.deep.equal({ n: 50, x: 2.5, on: true, text: '7' })
    expect(coerceCerebrumMcpArguments(schema, { n: null, text: null })).to.deep.equal({ text: null })
    expect(coerceCerebrumMcpArguments(schema, { n: '1.5', on: 'yes' })).to.deep.equal({ n: '1.5', on: 'yes' })
    const server = createCerebrumMcpServer({ listTools: () => [{ name: 'count', inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 9 } }, additionalProperties: false }, handler: async args => args }] })
    expect(textOf(await server.handleMessage(rpc('tools/call', { name: 'count', arguments: { limit: '5' } })))).to.deep.equal({ limit: 5 })
    expect(textOf(await server.handleMessage(rpc('tools/call', { name: 'count', arguments: null })))).to.deep.equal({})
    expect((await server.handleMessage(rpc('tools/call', { name: 'count', arguments: { limit: '50' } }))).result.isError).to.equal(true)
  })

  it('generates strong tokens and compares them in constant time', () => {
    const token = generateCerebrumMcpToken()
    expect(token).to.match(/^[A-Za-z0-9_-]{43}$/)
    expect(generateCerebrumMcpToken()).to.not.equal(token)
    expect(tokensMatch(token, token)).to.equal(true)
    expect(tokensMatch(`${token}x`, token)).to.equal(false)
    expect(tokensMatch('', '')).to.equal(false)
  })
})

describe('Cerebrum MCP HTTP endpoint', () => {
  const token = 'a'.repeat(43)
  const server = createCerebrumMcpServer({ listTools: () => [] })
  const handler = createCerebrumMcpHttpHandler({ resolveEndpoint: req => req.params.nodeId === 'missing' ? { status: 404, message: 'none' } : { server, token } })
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }

  it('requires the bearer token before anything else', async () => {
    const none = await callHttp(handler, { body: rpc('ping') })
    expect(none.statusCode).to.equal(401)
    expect(none.headers['www-authenticate']).to.contain('Bearer')
    const wrong = await callHttp(handler, { headers: { authorization: 'Bearer nope' }, body: rpc('ping') })
    expect(wrong.statusCode).to.equal(401)
    const unknownNode = await callHttp(handler, { headers: auth, params: { nodeId: 'missing' }, body: rpc('ping') })
    expect(unknownNode.statusCode).to.equal(404)
  })

  it('serves JSON-RPC over POST and refuses streams, sessions and foreign origins', async () => {
    const ping = await callHttp(handler, { headers: auth, body: rpc('ping', undefined, 7) })
    expect(ping.statusCode).to.equal(200)
    expect(ping.headers['content-type']).to.equal('application/json')
    expect(ping.body).to.deep.equal({ jsonrpc: '2.0', id: 7, result: {} })
    const notification = await callHttp(handler, { headers: auth, body: { jsonrpc: '2.0', method: 'notifications/initialized' } })
    expect(notification.statusCode).to.equal(202)
    expect(notification.body).to.equal(undefined)
    expect((await callHttp(handler, { method: 'GET', headers: auth })).statusCode).to.equal(405)
    expect((await callHttp(handler, { method: 'DELETE', headers: auth })).statusCode).to.equal(405)
    expect((await callHttp(handler, { headers: auth, body: '{not json' })).body.error.code).to.equal(-32700)
    expect((await callHttp(handler, { headers: { ...auth, origin: 'http://evil.example' }, body: rpc('ping') })).statusCode).to.equal(403)
    expect((await callHttp(handler, { headers: { ...auth, origin: 'http://home.local:1880' }, body: rpc('ping') })).statusCode).to.equal(200)
  })

  it('uses a body already parsed by the host', async () => {
    let result
    const res = { statusCode: 200, headers: {}, setHeader (key, value) { this.headers[key] = value }, end (body) { result = JSON.parse(body) } }
    await handler({ method: 'POST', headers: auth, params: {}, _body: true, body: rpc('ping', undefined, 3), socket: {} }, res)
    expect(result.id).to.equal(3)
  })
})

describe('Cerebrum MCP tools', () => {
  const states = [
    { key: 'knx:1/1/1', source: 'knx', objectId: '1/1/1', label: 'Luce cucina', area: 'Cucina', kind: 'light', value: true, fresh: true, tier: 'hot' },
    { key: 'knx:2/1/1', source: 'knx', objectId: '2/1/1', label: 'Temperatura soggiorno', area: 'Soggiorno', kind: 'temperature', unit: '°C', value: 21.5, fresh: false },
    { key: 'home-assistant:light.garden', source: 'home-assistant', objectId: 'light.garden', label: 'Garden light', area: 'Giardino', kind: 'light', value: 'off' }
  ]
  const call = async (tools, name, args = {}) => {
    const server = createCerebrumMcpServer({ listTools: () => tools })
    const response = await server.handleMessage(rpc('tools/call', { name, arguments: args }))
    return response.result
  }

  it('publishes only the allowlisted groups, and only control tools have physical effects', () => {
    expect(normalizeCerebrumMcpToolGroups(undefined)).to.deep.equal(CEREBRUM_MCP_DEFAULT_TOOL_GROUPS)
    expect(normalizeCerebrumMcpToolGroups(['memory', 'bogus', 'memory'])).to.deep.equal(['memory'])
    expect(normalizeCerebrumMcpToolGroups([])).to.deep.equal([])
    expect(buildCerebrumMcpTools({ groups: [] })).to.deep.equal([])
    const all = buildCerebrumMcpTools({
      groups: CEREBRUM_MCP_TOOL_GROUPS,
      getCatalog: () => [{ ga: '1/1/1', label: 'Luce cucina', dpt: '1.001' }],
      historyAvailable: () => true,
      getAutomationRuntime: () => ({})
    })
    expect(all.map(tool => tool.name)).to.deep.equal(['home_list_states', 'knx_catalog', 'knx_history', 'integrations_list', 'integration_read', 'cerebrum_memory', 'cerebrum_automations', 'camera_list', 'camera_snapshot', 'integration_write'])
    all.forEach(tool => expect(tool.annotations.readOnlyHint, tool.name).to.equal(tool.group !== 'control'))
    all.filter(tool => tool.group === 'control').forEach(tool => expect(tool.annotations.destructiveHint, tool.name).to.equal(true))
    // Device control is on by default; private groups are not.
    expect(CEREBRUM_MCP_DEFAULT_TOOL_GROUPS).to.include('control')
    expect(CEREBRUM_MCP_DEFAULT_TOOL_GROUPS).to.not.include.members(['memory', 'automations', 'cameras'])
    expect(all.find(tool => tool.name === 'cerebrum_memory').inputSchema.properties.operation.enum).to.deep.equal(['search', 'get'])
    expect(all.find(tool => tool.name === 'cerebrum_automations').inputSchema.properties.operation.enum).to.deep.equal(['list', 'get'])
    // Unavailable sources hide their tools instead of failing at call time.
    const defaults = buildCerebrumMcpTools({ groups: CEREBRUM_MCP_TOOL_GROUPS })
    expect(defaults.map(tool => tool.name)).to.not.include.members(['knx_catalog', 'knx_history', 'cerebrum_automations'])
  })

  it('filters and paginates device states, summarizing areas without filters', async () => {
    const tools = buildCerebrumMcpTools({ groups: ['states'], getStates: () => states })
    const overview = textOf({ result: await call(tools, 'home_list_states') })
    expect(overview.totalMatches).to.equal(3)
    expect(overview.areas).to.deep.equal({ Cucina: 1, Soggiorno: 1, Giardino: 1 })
    expect(overview.sources).to.deep.equal({ knx: 2, 'home-assistant': 1 })
    expect(overview.items[0]).to.not.have.property('tier')
    const lights = textOf({ result: await call(tools, 'home_list_states', { query: 'LUCE cucina' }) })
    expect(lights.items.map(item => item.key)).to.deep.equal(['knx:1/1/1'])
    const page = textOf({ result: await call(tools, 'home_list_states', { source: 'knx', limit: 1 }) })
    expect(page).to.include({ totalMatches: 2, nextOffset: 1 })
    expect(page).to.not.have.property('areas')
  })

  it('reads "all" as no filter, tolerates area spelling and explains empty results', async () => {
    const tools = buildCerebrumMcpTools({ groups: ['states'], getStates: () => states.concat({ key: 'hue:1', source: 'hue', objectId: '1', label: 'Lampada divano', area: 'living_room', kind: 'light' }) })
    for (const query of ['all', '*', 'Tutti', ' ALL ']) {
      expect(textOf({ result: await call(tools, 'home_list_states', { query }) }).totalMatches, query).to.equal(4)
    }
    expect(textOf({ result: await call(tools, 'home_list_states', { area: 'Living Room' }) }).items.map(item => item.key)).to.deep.equal(['hue:1'])
    // An unknown area name is searched in the labels instead of returning nothing.
    expect(textOf({ result: await call(tools, 'home_list_states', { area: 'soggiorno' }) }).items.map(item => item.key)).to.deep.equal(['knx:2/1/1'])
    const byWord = textOf({ result: await call(tools, 'home_list_states', { area: 'Divano' }) })
    expect(byWord.items.map(item => item.key)).to.deep.equal(['hue:1'])
    expect(byWord.note).to.contain('No area is named "Divano"')
    const none = textOf({ result: await call(tools, 'home_list_states', { query: 'sauna' }) })
    expect(none.totalMatches).to.equal(0)
    expect(none.areas).to.include({ Cucina: 1, living_room: 1 })
    expect(none.note).to.contain('Nothing matched')
  })

  it('searches the ETS catalog through the existing retrieval code', async () => {
    const catalog = [{ ga: '1/1/1', label: 'Luce cucina', dpt: '1.001', area: 'Cucina' }, { ga: '2/1/1', label: 'Temperatura soggiorno', dpt: '9.001', area: 'Soggiorno' }]
    const tools = buildCerebrumMcpTools({ groups: ['catalog'], getCatalog: () => catalog })
    const result = textOf({ result: await call(tools, 'knx_catalog', { operation: 'get', destinations: ['2/1/1'] }) })
    expect(result.ok).to.equal(true)
    expect(result.items.map(item => item.ga)).to.deep.equal(['2/1/1'])
    expect(result).to.not.have.property('fingerprint')
    const invalid = await call(tools, 'knx_catalog', { operation: 'search' })
    expect(invalid.isError).to.equal(true)
  })

  it('reads integrations through their declared read operations only', async () => {
    const written = []
    const provider = {
      id: 'ha-1',
      adapterId: 'home-assistant',
      title: 'Home Assistant',
      connected: true,
      ready: true,
      listEntities: async () => [{ entity_id: 'light.garden', state: 'off' }, { entity_id: 'sensor.temp', state: '21' }],
      getEntity: async entityId => ({ entity_id: entityId, state: 'off' }),
      callService: async request => { written.push(request) }
    }
    const registry = { adapters: new Map([['home-assistant', { id: 'home-assistant', title: 'Home Assistant' }]]), providers: new Map([['ha-1', provider]]) }
    const tools = buildCerebrumMcpTools({ groups: ['integrations'], getRegistry: () => registry })
    const listed = textOf({ result: await call(tools, 'integrations_list') })
    expect(listed.providers[0].readOperations.map(operation => operation.id)).to.deep.equal(['list-entities', 'read-entity'])
    const entities = textOf({ result: await call(tools, 'integration_read', { providerId: 'ha-1', operation: 'list-entities', query: 'garden' }) })
    expect(entities.items).to.deep.equal([{ entity_id: 'light.garden', state: 'off' }])
    const entity = textOf({ result: await call(tools, 'integration_read', { providerId: 'ha-1', operation: 'read-entity', objectId: 'light.garden' }) })
    expect(entity.result).to.deep.equal({ entity_id: 'light.garden', state: 'off' })
    expect((await call(tools, 'integration_read', { providerId: 'ha-1', operation: 'list-services' })).isError).to.equal(true)
    expect((await call(tools, 'integration_read', { providerId: 'ha-1', operation: 'write-entity' })).isError).to.equal(true)
    expect(written).to.deep.equal([])
  })

  it('writes only writable, non-security KNX addresses through the node writer', async () => {
    const catalog = [
      { ga: '1/1/1', label: 'Luce cucina', dpt: '1.001', area: 'Cucina' },
      { ga: '1/1/2', label: 'Luce garage', dpt: '1.001', area: 'Garage' },
      { ga: '2/1/1', label: 'Temperatura soggiorno', dpt: '9.001', readOnly: true },
      { ga: '3/1/1', label: 'Serratura porta ingresso', dpt: '1.001' }
    ]
    const sent = []
    const writeKnx = async command => { sent.push(command); return { sent: true, ...command } }
    expect(buildCerebrumMcpTools({ groups: ['control'], getCatalog: () => catalog }).map(tool => tool.name)).to.deep.equal(['integration_write'])
    const tools = buildCerebrumMcpTools({ groups: ['control'], getCatalog: () => catalog, writeKnx })
    expect(tools.map(tool => tool.name)).to.deep.equal(['knx_write', 'integration_write'])
    expect((await call(tools, 'knx_write', { destination: '1/1/1', value: true, reason: 'user asked' })).isError).to.equal(undefined)
    expect((await call(tools, 'knx_write', { destination: '1/1/2', value: false })).isError).to.equal(undefined)
    const readOnly = await call(tools, 'knx_write', { destination: '2/1/1', value: 20 })
    expect(readOnly.isError).to.equal(true)
    expect(readOnly.content[0].text).to.contain('read-only')
    const lock = await call(tools, 'knx_write', { destination: '3/1/1', value: true })
    expect(lock.content[0].text).to.contain('security device')
    expect((await call(tools, 'knx_write', { destination: '9/9/9', value: true })).content[0].text).to.contain('not exposed')
    expect(sent).to.deep.equal([{ destination: '1/1/1', value: true, reason: 'user asked' }, { destination: '1/1/2', value: false, reason: '' }])
  })

  it('publishes the KNX tools before the ETS catalog is loaded, for clients that keep the first tool list', async () => {
    let catalog = []
    const sent = []
    const options = {
      groups: ['catalog', 'control'],
      getCatalog: () => catalog,
      knxConfigured: () => true,
      writeKnx: async command => { sent.push(command); return { sent: true } }
    }
    // Listed right after Node-RED started: the catalog is still empty.
    const tools = buildCerebrumMcpTools(options)
    expect(tools.map(tool => tool.name)).to.deep.equal(['knx_catalog', 'knx_write', 'integration_write'])
    const early = await call(tools, 'knx_write', { destination: '0/1/26', value: false })
    expect(early.isError).to.equal(true)
    expect(early.content[0].text).to.contain('not available yet')
    expect((await call(tools, 'knx_catalog', { operation: 'search', query: 'luce' })).content[0].text).to.contain('not available yet')
    // The same tool list keeps working once the catalog is loaded.
    catalog = [{ ga: '0/1/26', label: 'Luce sala tecnica', dpt: '1.001' }]
    expect((await call(tools, 'knx_catalog', { operation: 'search', query: 'sala tecnica' })).content[0].text).to.contain('0/1/26')
    expect((await call(tools, 'knx_write', { destination: '0/1/26', value: false })).isError).to.equal(undefined)
    expect(sent).to.deep.equal([{ destination: '0/1/26', value: false, reason: '' }])
    // Without a KNX gateway, or with every loaded address read-only, nothing KNX is published.
    expect(buildCerebrumMcpTools({ ...options, knxConfigured: () => false, getCatalog: () => [] }).map(tool => tool.name)).to.deep.equal(['integration_write'])
    expect(buildCerebrumMcpTools({ ...options, getCatalog: () => [{ ga: '2/1/1', label: 'Temperatura', dpt: '9.001', readOnly: true }] }).map(tool => tool.name)).to.deep.equal(['knx_catalog', 'integration_write'])
  })

  it('lists KNX in integrations_list as built in, pointing to its own tools', async () => {
    let catalog = []
    const options = {
      groups: ['integrations', 'catalog', 'control'],
      getCatalog: () => catalog,
      knxConfigured: () => true,
      writeKnx: async () => ({ sent: true })
    }
    const tools = buildCerebrumMcpTools(options)
    const loading = textOf({ result: await call(tools, 'integrations_list') })
    expect(loading.providers[0]).to.include({ providerId: 'knx', builtIn: true, groupAddresses: 0 })
    expect(loading.providers[0].tools).to.deep.equal(['knx_catalog', 'knx_write'])
    expect(loading.providers[0].note).to.contain('do not use integration_read or integration_write').and.contain('knx_write').and.contain('not loaded yet')
    catalog = [{ ga: '0/1/26', label: 'Luce sala tecnica', dpt: '1.001' }]
    const ready = textOf({ result: await call(tools, 'integrations_list') })
    expect(ready.providers[0].groupAddresses).to.equal(1)
    expect(ready.providers[0].note).to.not.contain('not loaded yet')
    // Without KNX tools (no gateway, or those groups off) KNX is not listed.
    const noKnx = textOf({ result: await call(buildCerebrumMcpTools({ groups: ['integrations'] }), 'integrations_list') })
    expect(noKnx.providers).to.deep.equal([])
  })

  it('points a model that guesses a KNX provider in integration_write to knx_catalog and knx_write', async () => {
    const tools = buildCerebrumMcpTools({
      groups: ['catalog', 'control'],
      getCatalog: () => [{ ga: '0/1/26', label: 'Luce sala tecnica', dpt: '1.001' }],
      knxConfigured: () => true,
      writeKnx: async () => ({ sent: true })
    })
    const guessed = await call(tools, 'integration_write', { providerId: 'KNX-System', operation: 'TurnOff' })
    expect(guessed.isError).to.equal(true)
    expect(guessed.content[0].text).to.contain("Unknown providerId 'KNX-System'").and.contain('knx_catalog').and.contain('knx_write')
    // Without knx_write there is no KNX hint.
    const noKnx = await call(buildCerebrumMcpTools({ groups: ['control'] }), 'integration_write', { providerId: 'KNX-System', operation: 'TurnOff' })
    expect(noKnx.content[0].text).to.contain('Unknown providerId').and.not.contain('knx_write')
  })

  it('accepts the exact ETS name in knx_write and sends nothing for a name that is not exact', async () => {
    const sent = []
    const tools = buildCerebrumMcpTools({
      groups: ['control'],
      getCatalog: () => [
        { ga: '0/1/26', label: 'Luce sala tecnica', etsName: '(Attuatori luci->Luci piano terra) Luce sala tecnica', dpt: '1.001' },
        { ga: '0/1/27', label: 'Luce sala tecnica Stato', dpt: '1.001' },
        { ga: '0/2/1', label: 'Luce cucina', dpt: '1.001' },
        { ga: '0/2/2', label: 'Luce cucina', dpt: '1.001' },
        { ga: '3/1/1', label: 'Serratura porta ingresso', dpt: '1.001' }
      ],
      knxConfigured: () => true,
      writeKnx: async command => { sent.push(command); return { sent: true } }
    })
    // Exact name, any case: resolved to its group address.
    expect((await call(tools, 'knx_write', { destination: 'luce SALA tecnica', value: false })).isError).to.equal(undefined)
    expect(sent).to.deep.equal([{ destination: '0/1/26', value: false, reason: '' }])
    // Not exact: nothing sent, candidates with their addresses.
    const partial = await call(tools, 'knx_write', { destination: 'sala tecnica', value: false })
    expect(partial.isError).to.equal(true)
    expect(partial.content[0].text).to.contain('nothing was sent').and.contain('0/1/26').and.contain('0/1/27')
    // Two objects with the same name: nothing sent.
    const ambiguous = await call(tools, 'knx_write', { destination: 'Luce cucina', value: true })
    expect(ambiguous.content[0].text).to.contain('More than one').and.contain('0/2/1').and.contain('0/2/2')
    // The security refusal still applies to names.
    expect((await call(tools, 'knx_write', { destination: 'Serratura porta ingresso', value: true })).content[0].text).to.contain('3/1/1').and.contain('security device')
    expect((await call(tools, 'knx_write', { destination: 'Forno', value: true })).content[0].text).to.contain('knx_catalog')
    expect(sent).to.have.length(1)
  })

  it('limits the rate of commands', async () => {
    let clock = 0
    const allowWrite = createCerebrumMcpWriteLimiter(2, () => clock)
    const tools = buildCerebrumMcpTools({ groups: ['control'], getCatalog: () => [{ ga: '1/1/1', label: 'Luce', dpt: '1.001' }], writeKnx: async () => ({ sent: true }), allowWrite })
    expect((await call(tools, 'knx_write', { destination: '1/1/1', value: true })).isError).to.equal(undefined)
    expect((await call(tools, 'knx_write', { destination: '1/1/1', value: false })).isError).to.equal(undefined)
    expect((await call(tools, 'knx_write', { destination: '1/1/1', value: true })).content[0].text).to.contain('Too many commands')
    clock += 60 * 1000
    expect((await call(tools, 'knx_write', { destination: '1/1/1', value: true })).isError).to.equal(undefined)
  })

  it('runs declared integration write operations with an authorization, never on security integrations', async () => {
    const calls = []
    const tts = {
      id: 'tts-1',
      adapterId: 'tts-ultimate',
      title: 'Speakers',
      connected: true,
      ready: true,
      listEntities: async () => [],
      speak: async request => { calls.push(['speak', request]); return { queued: 1 } }
    }
    const ha = {
      id: 'ha-1',
      adapterId: 'home-assistant',
      title: 'Home Assistant',
      connected: true,
      ready: true,
      listEntities: async () => [],
      callService: async request => { calls.push(['callService', request]) }
    }
    const alarm = { id: 'alarm-1', adapterId: 'alarm-ultimate', title: 'Alarm', connected: true, ready: true, listEntities: async () => [], disarm: async () => { calls.push(['disarm']) } }
    const registry = {
      adapters: new Map([
        ['tts-ultimate', { id: 'tts-ultimate', kind: 'audio', operations: [{ id: 'speak', method: 'speak', effect: 'write', description: 'Announce a text', schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', minLength: 1, maxLength: 500 } }, required: ['text'] } }] }],
        ['home-assistant', { id: 'home-assistant' }],
        ['alarm-ultimate', { id: 'alarm-ultimate', kind: 'security', operations: [{ id: 'disarm', method: 'disarm', effect: 'write' }] }]
      ]),
      providers: new Map([['tts-1', tts], ['ha-1', ha], ['alarm-1', alarm]])
    }
    const readOnlyList = textOf({ result: await call(buildCerebrumMcpTools({ groups: ['integrations'], getRegistry: () => registry }), 'integrations_list') })
    readOnlyList.providers.forEach(provider => expect(provider).to.not.have.property('writeOperations'))
    const tools = buildCerebrumMcpTools({ groups: ['integrations', 'control'], getRegistry: () => registry })
    const listed = textOf({ result: await call(tools, 'integrations_list') })
    const byId = Object.fromEntries(listed.providers.map(provider => [provider.providerId, provider]))
    expect(byId['tts-1'].writeOperations.map(operation => operation.id)).to.deep.equal(['speak'])
    expect(byId['tts-1'].writeOperations[0].arguments.required).to.deep.equal(['text'])
    expect(byId['ha-1'].writeOperations.map(operation => operation.id)).to.deep.equal(['write-entity'])
    expect(byId['alarm-1']).to.not.have.property('writeOperations')

    const spoken = textOf({ result: await call(tools, 'integration_write', { providerId: 'tts-1', operation: 'speak', arguments: { text: 'Cena pronta' } }) })
    expect(spoken).to.deep.equal({ providerId: 'tts-1', operation: 'speak', done: true, result: { queued: 1 } })
    await call(tools, 'integration_write', { providerId: 'ha-1', operation: 'write-entity', arguments: { objectId: 'light.garden', operation: 'turn_on' } })
    expect((await call(tools, 'integration_write', { providerId: 'tts-1', operation: 'speak', arguments: { text: '' } })).content[0].text).to.contain('minLength:text')
    expect((await call(tools, 'integration_write', { providerId: 'tts-1', operation: 'speak', arguments: { text: 'x', volume: 100 } })).content[0].text).to.contain('unknown:volume')
    expect((await call(tools, 'integration_write', { providerId: 'ha-1', operation: 'write-entity', arguments: { objectId: 'lock.front_door', operation: 'unlock' } })).content[0].text).to.contain('security device')
    expect((await call(tools, 'integration_write', { providerId: 'alarm-1', operation: 'disarm' })).content[0].text).to.contain('security integration')
    expect((await call(tools, 'integration_write', { providerId: 'tts-1', operation: 'list-entities' })).content[0].text).to.contain('Available: speak')
    const authorization = { confirmed: true, source: 'cerebrumUltimate', channel: 'mcp' }
    expect(calls).to.deep.equal([
      ['speak', { text: 'Cena pronta', authorization }],
      ['callService', { objectId: 'light.garden', operation: 'turn_on', authorization }]
    ])
  })

  it('recognizes security devices by whole words in every editor language', () => {
    ['Porta ingresso', 'Serratura', 'Allarme inserito', 'Garage door', 'Cancello', 'Garagentor', 'Tür Haus', 'Front lock', 'Accesso pedonale', 'Verrou', 'Cerradura', '门锁'].forEach(label => expect(isCerebrumMcpSecurityTarget(label), label).to.equal(true))
    ;['Luce garage', 'Motor tenda', 'Indoor temperature', 'Portata acqua', 'Block heater', 'Accessori luce', 'Luce cucina', '客厅灯'].forEach(label => expect(isCerebrumMcpSecurityTarget(label), label).to.equal(false))
  })

  it('returns camera snapshots as MCP images', async () => {
    const cameras = [{ id: 'cam-1', name: 'Ingresso', providerId: 'unifi' }, { id: 'cam-2', name: 'Garage', providerId: 'unifi' }]
    const provider = { takeSnapshot: async ({ cameraId }) => ({ data: Buffer.from(`jpeg-${cameraId}`), mediaType: 'image/jpeg' }) }
    const tools = buildCerebrumMcpTools({ groups: ['cameras'], getCameras: () => cameras, getCameraProvider: id => id === 'unifi' ? provider : null })
    const result = await call(tools, 'camera_snapshot', { camera: 'ingresso' })
    expect(result.content[0]).to.deep.equal({ type: 'image', data: Buffer.from('jpeg-cam-1').toString('base64'), mimeType: 'image/jpeg' })
    expect((await call(tools, 'camera_snapshot', { camera: 'Cantina' })).isError).to.equal(true)
  })

  it('describes the standard integration operations for models', () => {
    Object.values(STANDARD_OPERATIONS).forEach(operation => {
      const normalized = normalizeCerebrumIntegrationOperation(operation.id)
      expect(normalized.title, operation.id).to.be.a('string').and.not.equal('')
      expect(normalized.description, operation.id).to.be.a('string').and.not.equal('')
    })
    const custom = normalizeCerebrumIntegrationOperation({ id: 'scene-list', method: 'listScenes', description: 'List Hue scenes' })
    expect(custom).to.include({ title: 'scene-list', description: 'List Hue scenes', effect: 'read' })
  })
})

describe('Cerebrum node MCP endpoint', () => {
  let root
  const noop = () => {}
  // Fresh module instance: the route singletons must not leak between suites.
  const runtimePath = require.resolve('../nodes/cerebrumUltimate')
  const load = () => {
    const runtimeModule = new Module(runtimePath, module)
    runtimeModule.filename = runtimePath
    runtimeModule.paths = module.paths
    runtimeModule._compile(fs.readFileSync(runtimePath, 'utf8'), runtimePath)
    return runtimeModule.exports
  }

  beforeEach(() => { root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cerebrum-mcp-test-')) })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  const start = (config, credentials, { gateway } = {}) => {
    const httpRoutes = new Map()
    let Constructor
    const warnings = []
    const sent = []
    const RED = {
      auth: { needsPermission: () => noop },
      httpAdmin: { get: noop, post: noop, use: noop },
      httpNode: { all: (url, handler) => httpRoutes.set(url, handler) },
      settings: { userDir: root, httpAdminRoot: '/' },
      nodes: {
        getNode: id => gateway && id === gateway.id ? gateway : undefined,
        getCredentials: () => credentials,
        eachNode: noop,
        registerType: (type, ctor) => { if (type === 'cerebrumUltimate') Constructor = ctor },
        createNode: node => {
          const emitter = new EventEmitter()
          Object.assign(node, { id: config.id, type: 'cerebrumUltimate', credentials, on: emitter.on.bind(emitter), emit: emitter.emit.bind(emitter), status: noop, warn: message => warnings.push(message), error: noop, send: outputs => sent.push(outputs), log: noop })
        }
      },
      util: { cloneMessage: value => JSON.parse(JSON.stringify(value)) }
    }
    load()(RED)
    const node = new Constructor({ type: 'cerebrumUltimate', llmEnabled: false, ...config })
    return { node, httpRoutes, warnings, sent, close: () => new Promise(resolve => node.emit('close', resolve)) }
  }

  it('stays off by default and refuses to start without a token', async () => {
    const off = start({ id: 'mcp-off' }, {})
    const response = await callHttp(off.httpRoutes.get('/cerebrum/mcp'), { headers: { authorization: 'Bearer x' }, body: rpc('ping') })
    expect(response.statusCode).to.equal(404)
    await off.close()
    const noToken = start({ id: 'mcp-no-token', mcpEnabled: true }, {})
    expect(noToken.warnings.join(' ')).to.contain('generate an access token')
    await noToken.close()
  })

  it('serves the configured tools of a running Cerebrum node and stops on close', async () => {
    const token = generateCerebrumMcpToken()
    const instance = start({ id: 'mcp-on', mcpEnabled: true, mcpToolGroups: ['states', 'integrations'] }, { mcpToken: token })
    instance.node._homeMemory.states = [
      { key: 'home-assistant:light.garden', source: 'home-assistant', objectId: 'light.garden', label: 'Garden light', area: 'Giardino', value: 'off', verifiedAt: new Date().toISOString(), changedAt: new Date().toISOString() },
      { key: 'knx:9/9/9', source: 'knx', objectId: '9/9/9', label: 'Not exposed', value: 1 }
    ]
    const handler = instance.httpRoutes.get('/cerebrum/mcp')
    const headers = { authorization: `Bearer ${token}` }
    const init = await callHttp(handler, { headers, body: rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }) })
    expect(init.body.result.serverInfo.name).to.equal('cerebrum-ultimate')
    // Instructions mention only the published tools.
    expect(init.body.result.instructions).to.contain('home_list_states').and.not.contain('knx_catalog')
    const list = await callHttp(handler, { headers, body: rpc('tools/list') })
    expect(list.body.result.tools.map(tool => tool.name)).to.deep.equal(['home_list_states', 'integrations_list', 'integration_read'])
    const called = await callHttp(instance.httpRoutes.get('/cerebrum/mcp/:nodeId'), { headers, params: { nodeId: 'mcp-on' }, body: rpc('tools/call', { name: 'home_list_states', arguments: {} }) })
    const states = textOf(called.body)
    // KNX objects outside the ETS exposure configuration stay invisible.
    expect(states.items.map(item => item.key)).to.deep.equal(['home-assistant:light.garden'])
    expect(states.items[0].fresh).to.equal(true)
    // Providers registered by other Node-RED packages in Cerebrum's registry are readable.
    const { getCerebrumAdapterRegistry } = require('../nodes/utils/adapterRegistry')
    const unregister = getCerebrumAdapterRegistry().registerProvider({ id: 'test-hue', adapterId: 'hue', title: 'Hue bridge', connected: true, ready: true, listEntities: async () => [{ id: 'light-1', name: 'Cucina', on: true }] })
    try {
      const integrations = textOf((await callHttp(handler, { headers, body: rpc('tools/call', { name: 'integrations_list', arguments: {} }) })).body)
      expect(integrations.providers.map(provider => provider.providerId)).to.include('test-hue')
      const lights = textOf((await callHttp(handler, { headers, body: rpc('tools/call', { name: 'integration_read', arguments: { providerId: 'test-hue', operation: 'list-entities' } }) })).body)
      expect(lights.items).to.deep.equal([{ id: 'light-1', name: 'Cucina', on: true }])
    } finally { unregister() }
    await instance.close()
    expect((await callHttp(handler, { headers, body: rpc('ping') })).statusCode).to.equal(404)
  })
})

describe('Cerebrum node MCP commands', () => {
  let root
  const noop = () => {}
  const runtimePath = require.resolve('../nodes/cerebrumUltimate')
  beforeEach(() => { root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cerebrum-mcp-write-test-')) })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  it('sends a validated KNX write on the KNX output and refuses invalid or read-only ones', async () => {
    const runtimeModule = new Module(runtimePath, module)
    runtimeModule.filename = runtimePath
    runtimeModule.paths = module.paths
    runtimeModule._compile(fs.readFileSync(runtimePath, 'utf8'), runtimePath)
    const gateway = {
      id: 'gw',
      csv: [
        { ga: '1/1/1', dpt: '1.001', devicename: 'Casa/Cucina/Luce cucina' },
        { ga: '1/1/2', dpt: '5.001', devicename: 'Casa/Cucina/Dimmer cucina' },
        { ga: '2/1/1', dpt: '9.001', devicename: 'Casa/Soggiorno/Temperatura soggiorno' }
      ],
      addClient: noop,
      removeClient: noop
    }
    const httpRoutes = new Map()
    const sent = []
    let Constructor
    const token = generateCerebrumMcpToken()
    const RED = {
      auth: { needsPermission: () => noop },
      httpAdmin: { get: noop, post: noop, use: noop },
      httpNode: { all: (url, handler) => httpRoutes.set(url, handler) },
      settings: { userDir: root, httpAdminRoot: '/' },
      nodes: {
        getNode: id => id === gateway.id ? gateway : undefined,
        getCredentials: () => ({ mcpToken: token }),
        eachNode: noop,
        registerType: (type, ctor) => { if (type === 'cerebrumUltimate') Constructor = ctor },
        createNode: node => {
          const emitter = new EventEmitter()
          Object.assign(node, { id: 'mcp-write', type: 'cerebrumUltimate', credentials: { mcpToken: token }, on: emitter.on.bind(emitter), emit: emitter.emit.bind(emitter), status: noop, warn: noop, error: noop, send: outputs => sent.push(outputs), log: noop })
        }
      },
      util: { cloneMessage: value => JSON.parse(JSON.stringify(value)) }
    }
    runtimeModule.exports(RED)
    const node = new Constructor({
      type: 'cerebrumUltimate',
      llmEnabled: false,
      server: 'gw',
      mcpEnabled: true,
      mcpToolGroups: ['catalog', 'control'],
      etsExposeConfigured: true,
      etsExposedGAs: ['1/1/1', '1/1/2', '2/1/1'],
      etsReadOnlyGAs: ['2/1/1']
    })
    try {
      const handler = httpRoutes.get('/cerebrum/mcp')
      const headers = { authorization: `Bearer ${token}` }
      const list = await callHttp(handler, { headers, body: rpc('tools/list') })
      expect(list.body.result.tools.map(tool => tool.name)).to.deep.equal(['knx_catalog', 'knx_write', 'integration_write'])
      const init = await callHttp(handler, { headers, body: rpc('initialize', { protocolVersion: '2025-06-18' }) })
      expect(init.body.result.instructions).to.contain('knx_write').and.not.contain('cannot operate devices')
      const write = await callHttp(handler, { headers, body: rpc('tools/call', { name: 'knx_write', arguments: { destination: '1/1/1', value: 'on', reason: 'Accendi la luce' } }) })
      expect(write.body.result.isError).to.equal(undefined)
      expect(textOf(write.body)).to.include({ sent: true, destination: '1/1/1', dpt: '1.001', value: true })
      const knxMessages = sent.map(outputs => outputs[3]).filter(Boolean).flat()
      expect(knxMessages).to.have.length(1)
      expect(knxMessages[0]).to.include({ destination: '1/1/1', payload: true })
      const invalid = await callHttp(handler, { headers, body: rpc('tools/call', { name: 'knx_write', arguments: { destination: '1/1/2', value: 'tanto' } }) })
      expect(invalid.body.result.isError).to.equal(true)
      const readOnly = await callHttp(handler, { headers, body: rpc('tools/call', { name: 'knx_write', arguments: { destination: '2/1/1', value: 22 } }) })
      expect(readOnly.body.result.content[0].text).to.contain('read-only')
      expect(sent.map(outputs => outputs[3]).filter(Boolean).flat()).to.have.length(1)
    } finally {
      await new Promise(resolve => node.emit('close', resolve))
    }
  })
})

describe('Cerebrum integration helper for node packages', () => {
  const kitPath = require.resolve('../nodes/utils/cerebrumIntegration')
  const registryPath = require.resolve('../nodes/utils/adapterRegistry')
  const { REGISTRY_KEY } = require('../nodes/utils/adapterRegistry')
  const fresh = path => {
    delete require.cache[path]
    return require(path)
  }
  const register = kit => kit.registerCerebrumIntegration({
    adapter: { id: 'hue', title: 'Philips Hue', operations: [{ id: 'list-entities', description: 'Hue lights' }] },
    provider: { id: 'hue-ultimate:bridge', title: 'Hue', connected: true, ready: true, listEntities: async () => [{ id: 'l1', state: 'on' }] }
  })
  afterEach(() => { delete globalThis[REGISTRY_KEY] })

  for (const order of ['node package first', 'Cerebrum first']) {
    it(`shares one registry with Cerebrum (${order})`, async () => {
      delete globalThis[REGISTRY_KEY]
      let cerebrumRegistry
      if (order === 'Cerebrum first') cerebrumRegistry = fresh(registryPath).getCerebrumAdapterRegistry()
      const integration = register(fresh(kitPath))
      if (!cerebrumRegistry) cerebrumRegistry = fresh(registryPath).getCerebrumAdapterRegistry()
      expect(cerebrumRegistry.providers.has('hue-ultimate:bridge')).to.equal(true)
      expect(cerebrumRegistry.adapters.get('hue').operations[0]).to.include({ id: 'list-entities', description: 'Hue lights' })

      const events = []
      cerebrumRegistry.providers.get('hue-ultimate:bridge').subscribe(event => events.push(event))
      integration.emit({ entityId: 'l1', state: 'off', resourceName: 'Cucina' })
      integration.emit({ entityId: 'l1', state: 'off' })
      expect(events.map(event => [event.entityId, event.state, event.adapterId])).to.deep.equal([['l1', 'off', 'hue']])

      const tools = buildCerebrumMcpTools({ groups: ['integrations'], getRegistry: () => cerebrumRegistry })
      const server = createCerebrumMcpServer({ listTools: () => tools })
      const listed = textOf(await server.handleMessage(rpc('tools/call', { name: 'integrations_list', arguments: {} })))
      expect(listed.providers.map(provider => provider.providerId)).to.deep.equal(['hue-ultimate:bridge'])

      integration.dispose()
      expect(cerebrumRegistry.providers.has('hue-ultimate:bridge')).to.equal(false)
      expect(cerebrumRegistry.adapters.has('hue')).to.equal(false)
    })
  }

  it('holds back fast numeric telemetry and delivers the latest value later', async () => {
    delete globalThis[REGISTRY_KEY]
    let now = 0
    const kit = fresh(kitPath)
    const integration = kit.registerCerebrumIntegration({ adapter: { id: 'meter' }, provider: { id: 'meter:1' }, minIntervalMs: 20, now: () => now })
    const events = []
    integration.provider.subscribe(event => events.push(event.state))
    integration.emit({ entityId: 'power', state: 1 })
    now = 5
    integration.emit({ entityId: 'power', state: 2 })
    integration.emit({ entityId: 'power', state: 3 })
    integration.emit({ entityId: 'mode', state: 'eco' })
    expect(events).to.deep.equal(['1', 'eco'])
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(events).to.deep.equal(['1', 'eco', '3'])
    integration.dispose()
  })
})
