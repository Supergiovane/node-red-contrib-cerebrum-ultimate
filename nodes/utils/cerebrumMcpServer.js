'use strict'

// Minimal, dependency-free Model Context Protocol server.
//
// Transport: Streamable HTTP in its stateless form (every POST carries one
// JSON-RPC message or batch, answered with application/json; no sessions and
// no server-initiated SSE stream). This is the thin, replaceable adapter: tool
// descriptors stay independent from it, so it can later be swapped for the
// official SDK or a native Node-RED MCP server without touching them.

const crypto = require('crypto')

const CEREBRUM_MCP_PROTOCOL_VERSIONS = Object.freeze(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'])
const CEREBRUM_MCP_MAX_BODY_BYTES = 1024 * 1024
const CEREBRUM_MCP_MAX_RESULT_BYTES = 96 * 1024
const CEREBRUM_MCP_DEFAULT_CALLS_PER_MINUTE = 240

const JSON_RPC = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603
})

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value)

const rpcError = (id, code, message, data) => ({
  jsonrpc: '2.0',
  id: id === undefined ? null : id,
  error: data === undefined ? { code, message } : { code, message, data }
})

const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result })

const generateCerebrumMcpToken = () => crypto.randomBytes(32).toString('base64url')

// Compare digests so neither the length nor the content leaks through timing.
const tokensMatch = (provided, expected) => {
  const expectedText = String(expected || '')
  if (!expectedText) return false
  const left = crypto.createHash('sha256').update(String(provided || '')).digest()
  const right = crypto.createHash('sha256').update(expectedText).digest()
  return crypto.timingSafeEqual(left, right)
}

const valueMatchesType = (value, type) => {
  if (type === 'null') return value === null
  if (type === 'array') return Array.isArray(value)
  if (type === 'object') return isPlainObject(value)
  if (type === 'integer') return Number.isInteger(value)
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (type === 'string') return typeof value === 'string'
  if (type === 'boolean') return typeof value === 'boolean'
  return true
}

// Local models often send numbers and booleans as text ("50", "true") and null
// for arguments they do not use: accept those instead of failing the call.
const coerceCerebrumMcpArguments = (schema, args) => {
  if (!isPlainObject(args)) return args
  const properties = isPlainObject(schema && schema.properties) ? schema.properties : {}
  const result = { ...args }
  Object.entries(properties).forEach(([key, definition]) => {
    if (!Object.prototype.hasOwnProperty.call(result, key) || !isPlainObject(definition)) return
    const value = result[key]
    const types = Array.isArray(definition.type) ? definition.type : definition.type ? [definition.type] : []
    if (!types.length || types.some(type => valueMatchesType(value, type))) return
    if (value === null && !(Array.isArray(schema.required) && schema.required.includes(key))) {
      delete result[key]
      return
    }
    if (typeof value !== 'string') return
    const trimmed = value.trim()
    if ((types.includes('integer') || types.includes('number')) && /^-?\d+(\.\d+)?$/.test(trimmed)) {
      const number = Number(trimmed)
      if (types.includes('number') || Number.isInteger(number)) result[key] = number
    } else if (types.includes('boolean') && /^(true|false)$/i.test(trimmed)) {
      result[key] = trimmed.toLowerCase() === 'true'
    }
  })
  return result
}

// Validates the first level of a tool input schema. Handlers still normalize
// every value through Cerebrum's existing validators.
const validateCerebrumMcpArguments = (schema, args) => {
  const errors = []
  if (!isPlainObject(args)) return ['arguments must be an object']
  const properties = isPlainObject(schema && schema.properties) ? schema.properties : {}
  ;(Array.isArray(schema && schema.required) ? schema.required : []).forEach(key => {
    if (!Object.prototype.hasOwnProperty.call(args, key)) errors.push(`missing required argument '${key}'`)
  })
  if (schema && schema.additionalProperties === false) {
    Object.keys(args).forEach(key => {
      if (!Object.prototype.hasOwnProperty.call(properties, key)) errors.push(`unknown argument '${key}'`)
    })
  }
  Object.entries(properties).forEach(([key, definition]) => {
    if (!Object.prototype.hasOwnProperty.call(args, key) || !isPlainObject(definition)) return
    const value = args[key]
    const types = Array.isArray(definition.type) ? definition.type : definition.type ? [definition.type] : []
    if (types.length && !types.some(type => valueMatchesType(value, type))) {
      errors.push(`argument '${key}' must be ${types.join(' or ')}`)
      return
    }
    if (Array.isArray(definition.enum) && !definition.enum.includes(value)) errors.push(`argument '${key}' must be one of: ${definition.enum.join(', ')}`)
    if (typeof value === 'number') {
      if (Number.isFinite(definition.minimum) && value < definition.minimum) errors.push(`argument '${key}' must be >= ${definition.minimum}`)
      if (Number.isFinite(definition.maximum) && value > definition.maximum) errors.push(`argument '${key}' must be <= ${definition.maximum}`)
    }
    if (typeof value === 'string' && Number.isFinite(definition.maxLength) && value.length > definition.maxLength) errors.push(`argument '${key}' is too long`)
    if (Array.isArray(value) && Number.isFinite(definition.maxItems) && value.length > definition.maxItems) errors.push(`argument '${key}' has too many items`)
  })
  return errors
}

const truncateText = (value, maxBytes) => {
  const textValue = String(value)
  if (Buffer.byteLength(textValue, 'utf8') <= maxBytes) return textValue
  let slice = textValue.slice(0, maxBytes)
  while (Buffer.byteLength(slice, 'utf8') > maxBytes - 120) slice = slice.slice(0, Math.floor(slice.length * 0.9))
  return `${slice}\n[Result truncated: request a smaller page with offset/limit.]`
}

// Handlers return either a complete MCP CallToolResult ({ content: [...] }) or
// any JSON value, which is serialized as one text block.
const toCallToolResult = (value, maxBytes) => {
  if (isPlainObject(value) && Array.isArray(value.content)) {
    return {
      content: value.content.map(item => item && item.type === 'text' ? { ...item, text: truncateText(item.text, maxBytes) } : item),
      ...(value.isError === true ? { isError: true } : {})
    }
  }
  const textValue = typeof value === 'string' ? value : JSON.stringify(value === undefined ? null : value, null, 2)
  return { content: [{ type: 'text', text: truncateText(textValue, maxBytes) }] }
}

const publicToolDescriptor = tool => {
  const descriptor = {
    name: tool.name,
    description: tool.description,
    inputSchema: isPlainObject(tool.inputSchema) ? tool.inputSchema : { type: 'object', properties: {}, additionalProperties: false }
  }
  if (tool.title) descriptor.title = tool.title
  if (isPlainObject(tool.annotations)) descriptor.annotations = tool.annotations
  return descriptor
}

const createRateLimiter = (perMinute) => {
  let windowStartedAt = Date.now()
  let count = 0
  return () => {
    const now = Date.now()
    if (now - windowStartedAt >= 60 * 1000) {
      windowStartedAt = now
      count = 0
    }
    count += 1
    return count <= perMinute
  }
}

const createCerebrumMcpServer = ({
  serverInfo = { name: 'cerebrum-ultimate', version: '0.0.0' },
  instructions = '',
  listTools = () => [],
  onToolCall = () => {},
  maxResultBytes = CEREBRUM_MCP_MAX_RESULT_BYTES,
  callsPerMinute = CEREBRUM_MCP_DEFAULT_CALLS_PER_MINUTE
} = {}) => {
  const allowCall = createRateLimiter(Math.max(1, Number(callsPerMinute) || CEREBRUM_MCP_DEFAULT_CALLS_PER_MINUTE))

  const currentTools = () => {
    const tools = []
    const seen = new Set()
    let candidates = []
    try { candidates = listTools() } catch (error) { candidates = [] }
    ;(Array.isArray(candidates) ? candidates : []).forEach(tool => {
      if (!tool || typeof tool.name !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(tool.name)) return
      if (typeof tool.handler !== 'function' || seen.has(tool.name)) return
      seen.add(tool.name)
      tools.push(tool)
    })
    return tools
  }

  const currentInstructions = () => {
    try { return String((typeof instructions === 'function' ? instructions(currentTools()) : instructions) || '') } catch (error) { return '' }
  }

  const callTool = async (id, params, context) => {
    const name = isPlainObject(params) ? params.name : undefined
    const received = isPlainObject(params) && params.arguments != null ? params.arguments : {}
    const tool = currentTools().find(candidate => candidate.name === name)
    if (!tool) return rpcError(id, JSON_RPC.INVALID_PARAMS, `Unknown or disabled tool: ${String(name || '')}`)
    const args = coerceCerebrumMcpArguments(tool.inputSchema, received)
    const startedAt = Date.now()
    const report = entry => {
      try { onToolCall({ name: tool.name, args, durationMs: Date.now() - startedAt, context, ...entry }) } catch (error) { /* logging never breaks a call */ }
    }
    if (!allowCall()) {
      report({ status: 'rate_limited' })
      return rpcResult(id, { content: [{ type: 'text', text: 'Too many tool calls: wait a minute and retry.' }], isError: true })
    }
    const errors = validateCerebrumMcpArguments(tool.inputSchema, args)
    if (errors.length) {
      report({ status: 'rejected', error: errors.join('; ') })
      return rpcResult(id, { content: [{ type: 'text', text: `Invalid arguments: ${errors.join('; ')}` }], isError: true })
    }
    try {
      const value = await tool.handler(args, context)
      const result = toCallToolResult(value, maxResultBytes)
      report({ status: result.isError ? 'failed' : 'succeeded' })
      return rpcResult(id, result)
    } catch (error) {
      const message = String((error && error.message) || error || 'Tool failed').slice(0, 1000)
      report({ status: 'failed', error: message })
      // Tool failures are results the model can read, not protocol errors.
      return rpcResult(id, { content: [{ type: 'text', text: message }], isError: true })
    }
  }

  const handleMessage = async (message, context = {}) => {
    if (!isPlainObject(message) || message.jsonrpc !== '2.0') return rpcError(null, JSON_RPC.INVALID_REQUEST, 'Invalid JSON-RPC message')
    const isNotification = !Object.prototype.hasOwnProperty.call(message, 'id')
    // Client responses and notifications need no answer.
    if (typeof message.method !== 'string') return null
    if (isNotification) return null
    const { id, method, params } = message
    if (method === 'initialize') {
      const requested = isPlainObject(params) ? String(params.protocolVersion || '') : ''
      return rpcResult(id, {
        protocolVersion: CEREBRUM_MCP_PROTOCOL_VERSIONS.includes(requested) ? requested : CEREBRUM_MCP_PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo,
        ...(currentInstructions() ? { instructions: currentInstructions() } : {})
      })
    }
    if (method === 'ping') return rpcResult(id, {})
    if (method === 'tools/list') return rpcResult(id, { tools: currentTools().map(publicToolDescriptor) })
    if (method === 'tools/call') return callTool(id, params, context)
    if (method === 'resources/list') return rpcResult(id, { resources: [] })
    if (method === 'resources/templates/list') return rpcResult(id, { resourceTemplates: [] })
    if (method === 'prompts/list') return rpcResult(id, { prompts: [] })
    return rpcError(id, JSON_RPC.METHOD_NOT_FOUND, `Method not supported: ${method}`)
  }

  const handlePayload = async (payload, context = {}) => {
    if (Array.isArray(payload)) {
      if (!payload.length) return rpcError(null, JSON_RPC.INVALID_REQUEST, 'Empty batch')
      const responses = (await Promise.all(payload.map(message => handleMessage(message, context)))).filter(Boolean)
      return responses.length ? responses : null
    }
    return handleMessage(payload, context)
  }

  return { handleMessage, handlePayload, listTools: () => currentTools().map(publicToolDescriptor) }
}

const readRequestBody = (req, maxBytes) => new Promise((resolve, reject) => {
  // A body parser installed by the host (body-parser sets req._body) already
  // consumed the stream; otherwise read it here.
  if (req._body === true || req.readableEnded) {
    if (Buffer.isBuffer(req.body)) return resolve(req.body.toString('utf8'))
    return resolve(req.body === undefined ? '' : req.body)
  }
  const chunks = []
  let size = 0
  req.on('data', chunk => {
    size += chunk.length
    if (size > maxBytes) {
      reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }))
      req.destroy()
      return
    }
    chunks.push(chunk)
  })
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  req.on('error', reject)
})

const sendJson = (res, statusCode, body, headers = {}) => {
  res.statusCode = statusCode
  Object.entries({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }).forEach(([key, value]) => res.setHeader(key, value))
  res.end(body === undefined ? '' : JSON.stringify(body))
}

const readBearerToken = req => {
  const header = String((req.headers && req.headers.authorization) || '')
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match ? match[1].trim() : ''
}

// Browsers attach Origin; a page served elsewhere must not reach the
// endpoint through DNS rebinding. Non-browser MCP clients send no Origin.
const originAllowed = req => {
  const origin = String((req.headers && req.headers.origin) || '')
  if (!origin) return true
  try {
    return new URL(origin).host === String((req.headers && req.headers.host) || '')
  } catch (error) {
    return false
  }
}

// resolveEndpoint(req) => { server, token } | { status, message }
const createCerebrumMcpHttpHandler = ({ resolveEndpoint, maxBodyBytes = CEREBRUM_MCP_MAX_BODY_BYTES } = {}) => async (req, res) => {
  try {
    if (!originAllowed(req)) return sendJson(res, 403, rpcError(null, JSON_RPC.INVALID_REQUEST, 'Origin not allowed'))
    const endpoint = typeof resolveEndpoint === 'function' ? resolveEndpoint(req) : null
    if (!endpoint || !endpoint.server) {
      const status = (endpoint && endpoint.status) || 404
      return sendJson(res, status, rpcError(null, JSON_RPC.INVALID_REQUEST, (endpoint && endpoint.message) || 'MCP endpoint not available'))
    }
    if (!tokensMatch(readBearerToken(req), endpoint.token)) {
      return sendJson(res, 401, rpcError(null, JSON_RPC.INVALID_REQUEST, 'Missing or invalid bearer token'), { 'WWW-Authenticate': 'Bearer realm="cerebrum-mcp"' })
    }
    if (req.method !== 'POST') {
      // Stateless server: no SSE stream to open (GET) and no session to end (DELETE).
      return sendJson(res, 405, rpcError(null, JSON_RPC.INVALID_REQUEST, 'Use POST'), { Allow: 'POST' })
    }
    let payload
    try {
      const body = await readRequestBody(req, maxBodyBytes)
      payload = typeof body === 'string' ? JSON.parse(body) : body
    } catch (error) {
      if (error && error.statusCode === 413) return sendJson(res, 413, rpcError(null, JSON_RPC.INVALID_REQUEST, error.message))
      return sendJson(res, 400, rpcError(null, JSON_RPC.PARSE_ERROR, 'Invalid JSON'))
    }
    const response = await endpoint.server.handlePayload(payload, { remoteAddress: req.socket && req.socket.remoteAddress, userAgent: String((req.headers && req.headers['user-agent']) || '').slice(0, 200) })
    if (response === null) return sendJson(res, 202)
    return sendJson(res, 200, response)
  } catch (error) {
    if (!res.headersSent) sendJson(res, 500, rpcError(null, JSON_RPC.INTERNAL_ERROR, 'Internal error'))
  }
}

module.exports = {
  CEREBRUM_MCP_MAX_RESULT_BYTES,
  coerceCerebrumMcpArguments,
  CEREBRUM_MCP_PROTOCOL_VERSIONS,
  createCerebrumMcpHttpHandler,
  createCerebrumMcpServer,
  generateCerebrumMcpToken,
  tokensMatch,
  validateCerebrumMcpArguments
}
