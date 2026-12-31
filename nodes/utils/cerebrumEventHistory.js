const fs = require('fs')
const { StringDecoder } = require('string_decoder')

const CEREBRUM_ADAPTER_HISTORY_MIN_HOURS = 24
const CEREBRUM_HISTORY_DETAILS_MAX_CHARS = 12000
const CEREBRUM_COMPACT_ARCHIVE_EXTENSION = 'knxctx'
const CEREBRUM_HISTORY_SENSITIVE_KEY_RE = /(authorization|bearer|cookie|credential|password|passwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|headers?)/i

// Query the complete file through a bounded byte buffer, including UTF-8 and
// legacy JSONL records split across chunks. Never materialize a day's archive
// and its entire line array just to select a small working-context view.
function * readCerebrumCompactHistoryLines (filePath, { maxLineBytes = 1024 * 1024 } = {}) {
  const fd = fs.openSync(filePath, 'r')
  try {
    const size = fs.fstatSync(fd).size
    const buffer = Buffer.allocUnsafe(64 * 1024)
    const decoder = new StringDecoder('utf8')
    let cursor = 0
    let remainder = ''
    const checkedLine = line => {
      if (Buffer.byteLength(line, 'utf8') > maxLineBytes) throw new Error('Compact history contains an oversized record')
      return line.endsWith('\r') ? line.slice(0, -1) : line
    }
    while (cursor < size) {
      const read = fs.readSync(fd, buffer, 0, Math.min(buffer.length, size - cursor), cursor)
      if (!read) throw new Error('Compact history changed while reading')
      cursor += read
      const text = remainder + decoder.write(buffer.subarray(0, read))
      let start = 0
      let end
      while ((end = text.indexOf('\n', start)) >= 0) {
        yield checkedLine(text.slice(start, end))
        start = end + 1
      }
      remainder = text.slice(start)
      checkedLine(remainder)
    }
    remainder += decoder.end()
    if (remainder) yield checkedLine(remainder)
  } finally { fs.closeSync(fd) }
}

const CEREBRUM_COMPACT_ARCHIVE_COLUMNS = Object.freeze({
  knx: Object.freeze([
    'ts', 'event', 'source', 'destination', 'dpt', 'devicename', 'payload',
    'payloadmeasureunit', 'echoed', 'repeated', 'rawHex', 'dptdesc'
  ]),
  adapter: Object.freeze([
    'ts', 'adapterId', 'adapterTitle', 'providerId', 'providerTitle',
    'controllerId', 'controllerName', 'resourceType', 'resourceId',
    'resourceName', 'eventType', 'eventId', 'active', 'scopeId', 'scopeName',
    'objectTypes', 'details'
  ])
})

// Written only when the ETS project of the gateway knows the devices: records
// without them, including all the older ones, keep the original columns.
const CEREBRUM_KNX_DEVICE_COLUMNS = Object.freeze(['sourceDevice', 'destinationDevices'])

const clampText = (value, maxChars = 500) => String(value === undefined || value === null ? '' : value)
  .trim()
  .slice(0, Math.max(0, Number(maxChars) || 0))

const normalizeSearchText = value => clampText(value, 4000)
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLocaleLowerCase()
  .replace(/[^a-z0-9./_-]+/g, ' ')
  .trim()

const parseTimestamp = (value, fallback = Date.now()) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value > 100000000000 ? value : value * 1000
  const parsed = new Date(String(value || '')).getTime()
  return Number.isFinite(parsed) ? parsed : fallback
}

const sanitizeHistoryValue = (value, depth = 0, seen = new Set()) => {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return clampText(value, 1000)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return String(value)
  if (Buffer.isBuffer(value)) return `[binary ${value.length} bytes]`
  if (typeof value !== 'object') return clampText(value, 1000)
  if (depth >= 3 || seen.has(value)) return '[nested]'
  seen.add(value)
  if (Array.isArray(value)) {
    const out = value.slice(0, 30).map(item => sanitizeHistoryValue(item, depth + 1, seen))
    seen.delete(value)
    return out
  }
  const out = {}
  Object.keys(value).slice(0, 60).forEach(key => {
    const normalizedKey = clampText(key, 120)
    if (!normalizedKey || /^(data|image|snapshot|buffer|base64)$/i.test(normalizedKey) || CEREBRUM_HISTORY_SENSITIVE_KEY_RE.test(normalizedKey)) return
    out[normalizedKey] = sanitizeHistoryValue(value[key], depth + 1, seen)
  })
  seen.delete(value)
  return out
}

const encodeCompactText = value => encodeURIComponent(String(value === undefined || value === null ? '' : value))
  .replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)

const decodeCompactText = value => {
  try { return decodeURIComponent(String(value || '')) } catch (error) { return String(value || '') }
}

const encodeCerebrumCompactValue = (value, depth = 0, seen = new Set()) => {
  if (value === undefined) return 'u'
  if (value === null) return 'z'
  if (typeof value === 'boolean') return value ? 'b1' : 'b0'
  if (typeof value === 'number') return Number.isFinite(value) ? `n${value}` : 'u'
  if (typeof value === 'bigint') return `s${encodeCompactText(String(value))}`
  if (typeof value === 'string') return `s${encodeCompactText(value)}`
  if (Buffer.isBuffer(value)) return `x${value.toString('base64')}`
  if (typeof value !== 'object') return `s${encodeCompactText(String(value))}`
  if (depth >= 4 || seen.has(value)) return `s${encodeCompactText('[nested]')}`
  seen.add(value)
  if (Array.isArray(value)) {
    const encoded = value.slice(0, 40).map(item => encodeCerebrumCompactValue(item, depth + 1, seen))
    seen.delete(value)
    return `a(${encoded.join(',')})`
  }
  const encoded = Object.keys(value).slice(0, 80).map(key => (
    `${encodeCompactText(key)}=${encodeCerebrumCompactValue(value[key], depth + 1, seen)}`
  ))
  seen.delete(value)
  return `o(${encoded.join(';')})`
}

const decodeCerebrumCompactValue = value => {
  const source = String(value || '')
  let offset = 0
  const readUntil = delimiters => {
    const start = offset
    while (offset < source.length && !delimiters.includes(source[offset])) offset += 1
    return source.slice(start, offset)
  }
  const parseValue = () => {
    const tag = source[offset]
    offset += 1
    if (tag === 'u') return undefined
    if (tag === 'z') return null
    if (tag === 'b') {
      const bool = source[offset] === '1'
      offset += 1
      return bool
    }
    if (tag === 'n') {
      const parsed = Number(readUntil([',', ';', ')']))
      return Number.isFinite(parsed) ? parsed : undefined
    }
    if (tag === 's') return decodeCompactText(readUntil([',', ';', ')']))
    if (tag === 'x') {
      const encoded = readUntil([',', ';', ')'])
      try { return Buffer.from(encoded, 'base64') } catch (error) { return encoded }
    }
    if (tag === 'a' && source[offset] === '(') {
      offset += 1
      const out = []
      while (offset < source.length && source[offset] !== ')') {
        out.push(parseValue())
        if (source[offset] === ',') offset += 1
        else if (source[offset] !== ')') break
      }
      if (source[offset] === ')') offset += 1
      return out
    }
    if (tag === 'o' && source[offset] === '(') {
      offset += 1
      const out = {}
      while (offset < source.length && source[offset] !== ')') {
        const key = decodeCompactText(readUntil(['=']))
        if (source[offset] !== '=') break
        offset += 1
        out[key] = parseValue()
        if (source[offset] === ';') offset += 1
        else if (source[offset] !== ')') break
      }
      if (source[offset] === ')') offset += 1
      return out
    }
    return decodeCompactText(source.slice(Math.max(0, offset - 1)))
  }
  try { return parseValue() } catch (error) { return source }
}

const escapeCerebrumCompactField = value => String(value === undefined || value === null ? '' : value)
  .replace(/\\/g, '\\\\')
  .replace(/\t/g, '\\t')
  .replace(/\r/g, '\\r')
  .replace(/\n/g, '\\n')

const unescapeCerebrumCompactField = value => String(value || '').replace(/\\([\\tnr])/g, (match, escaped) => {
  if (escaped === 't') return '\t'
  if (escaped === 'r') return '\r'
  if (escaped === 'n') return '\n'
  return '\\'
})

const serializeCerebrumCompactHistoryRecord = (event, kind = 'adapter') => {
  if (!event || typeof event !== 'object') return ''
  const normalizedKind = kind === 'knx' ? 'knx' : 'adapter'
  const values = normalizedKind === 'knx'
    ? [
        Number(event.ts || 0),
        event.event,
        event.source,
        event.destination,
        event.dpt,
        event.devicename,
        encodeCerebrumCompactValue(sanitizeHistoryValue(event.payload)),
        event.payloadmeasureunit,
        event.echoed === true ? 1 : 0,
        event.repeated === true ? 1 : 0,
        event.rawHex,
        event.dptdesc,
        ...(CEREBRUM_KNX_DEVICE_COLUMNS.some(key => event[key]) ? CEREBRUM_KNX_DEVICE_COLUMNS.map(key => event[key]) : [])
      ]
    : [
        Number(event.ts || 0),
        event.adapterId,
        event.adapterTitle,
        event.providerId,
        event.providerTitle,
        event.controllerId,
        event.controllerName,
        event.resourceType,
        event.resourceId,
        event.resourceName,
        event.eventType,
        event.eventId,
        event.active === false ? 0 : 1,
        event.scopeId,
        event.scopeName,
        encodeCerebrumCompactValue(Array.isArray(event.objectTypes) ? event.objectTypes : []),
        encodeCerebrumCompactValue(sanitizeHistoryValue(event.details || {}))
      ]
  return values.map(escapeCerebrumCompactField).join('\t')
}

const parseCerebrumCompactHistoryRecord = (line, kind = 'adapter') => {
  const source = String(line || '')
  if (!source.trim()) return null
  const normalizedKind = kind === 'knx' ? 'knx' : 'adapter'
  const values = source.split('\t').map(unescapeCerebrumCompactField)
  const columns = CEREBRUM_COMPACT_ARCHIVE_COLUMNS[normalizedKind]
  const hasDevices = normalizedKind === 'knx' && values.length === columns.length + CEREBRUM_KNX_DEVICE_COLUMNS.length
  if (values.length !== columns.length && !hasDevices) return null
  const ts = Number(values[0])
  if (!Number.isFinite(ts) || ts <= 0) return null
  if (normalizedKind === 'knx') {
    return {
      ts,
      event: values[1],
      source: values[2],
      destination: values[3],
      dpt: values[4],
      devicename: values[5],
      payload: decodeCerebrumCompactValue(values[6]),
      payloadmeasureunit: values[7],
      echoed: values[8] === '1',
      repeated: values[9] === '1',
      rawHex: values[10] || undefined,
      dptdesc: values[11],
      ...(hasDevices
        ? Object.fromEntries(CEREBRUM_KNX_DEVICE_COLUMNS.map((key, index) => [key, values[columns.length + index]]).filter(([, value]) => value))
        : {})
    }
  }
  const objectTypes = decodeCerebrumCompactValue(values[15])
  const details = decodeCerebrumCompactValue(values[16])
  return {
    ts,
    at: new Date(ts).toISOString(),
    adapterId: values[1],
    adapterTitle: values[2],
    providerId: values[3],
    providerTitle: values[4],
    controllerId: values[5],
    controllerName: values[6],
    resourceType: values[7],
    resourceId: values[8],
    resourceName: values[9],
    eventType: values[10],
    eventId: values[11],
    active: values[12] !== '0',
    scopeId: values[13],
    scopeName: values[14],
    objectTypes: Array.isArray(objectTypes) ? objectTypes : [],
    details: details && typeof details === 'object' ? details : {}
  }
}

const compactPromptScalar = value => String(value === undefined || value === null ? '-' : value)
  .replace(/[\r\n\t]+/g, ' ')
  .replace(/\|/g, '\\|')
  .trim()

const formatCerebrumCompactContextForPrompt = value => {
  const lines = []
  const walk = (current, path = '') => {
    if (current === undefined || current === null || typeof current !== 'object') {
      lines.push(`${path || 'value'}=${compactPromptScalar(current)}`)
      return
    }
    if (Array.isArray(current)) {
      if (current.every(item => item === null || item === undefined || typeof item !== 'object')) {
        lines.push(`${path || 'values'}=${current.map(compactPromptScalar).join(',')}`)
        return
      }
      current.forEach((item, index) => {
        const itemPath = `${path || 'items'}[${index}]`
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          walk(item, itemPath)
          return
        }
        const scalarEntries = Object.entries(item).filter(([, child]) => child === null || child === undefined || typeof child !== 'object')
        if (scalarEntries.length) {
          lines.push(`${itemPath} ${scalarEntries.map(([key, child]) => `${key}=${compactPromptScalar(child)}`).join(' | ')}`)
        }
        Object.entries(item).filter(([, child]) => child && typeof child === 'object').forEach(([key, child]) => walk(child, `${itemPath}.${key}`))
      })
      return
    }
    Object.entries(current).forEach(([key, child]) => walk(child, path ? `${path}.${key}` : key))
  }
  walk(value)
  return lines.join('\n')
}

const formatCerebrumHistorySummaryForPrompt = summary => {
  const source = summary && typeof summary === 'object' ? summary : {}
  const lines = [
    [
      `kind=${compactPromptScalar(source.kind)}`,
      `total=${Number(source.totalEvents || 0)}`,
      `active=${Number(source.activeEvents || 0)}`,
      `inactive=${Number(source.inactiveEvents || 0)}`,
      `first=${compactPromptScalar(source.firstAt)}`,
      `last=${compactPromptScalar(source.lastAt)}`,
      `selection=${compactPromptScalar(source.selection)}`,
      `selected=${Number(source.selectedEvents || 0)}`
    ].join(' | ')
  ]
  ;[
    ['events', source.byEvent],
    ['sources', source.bySource],
    ['resources', source.byResource],
    ['objects', source.byObjectType],
    ['combinations', source.byCombination]
  ].forEach(([label, items]) => {
    const entries = (Array.isArray(items) ? items : []).map(item => `${compactPromptScalar(item && item.key)}=${Number((item && item.count) || 0)}`)
    if (entries.length) lines.push(`${label}: ${entries.join(' | ')}`)
  })
  return lines.join('\n')
}

const normalizeCerebrumAdapterHistoryEvent = ({ event, adapter, provider, nowTs = Date.now() } = {}) => {
  const source = event && typeof event === 'object' && !Array.isArray(event) ? event : {}
  const adapterSource = adapter && typeof adapter === 'object' ? adapter : {}
  const providerSource = provider && typeof provider === 'object' ? provider : {}
  const ts = parseTimestamp(source.ts || source.timestamp || source.at || source.start || source.date, nowTs)
  const eventType = clampText(source.eventType || source.type || source.event || source.kind, 120)
  if (!eventType) return null
  const cameraId = clampText(source.cameraId || source.resourceId || source.deviceId, 200)
  const cameraName = clampText(source.cameraName || source.resourceName || source.deviceName, 300)
  const details = sanitizeHistoryValue(source.raw || source.details || source.metadata || {})
  let detailsText = ''
  try { detailsText = JSON.stringify(details) } catch (error) { detailsText = '' }
  return {
    ts,
    at: new Date(ts).toISOString(),
    adapterId: clampText(source.adapterId || providerSource.adapterId || adapterSource.id, 160),
    adapterTitle: clampText(source.adapterTitle || adapterSource.title || adapterSource.name, 240),
    providerId: clampText(source.providerId || providerSource.id, 220),
    providerTitle: clampText(source.providerTitle || providerSource.title || providerSource.name, 240),
    controllerId: clampText(source.controllerId || providerSource.controllerId, 180),
    controllerName: clampText(source.controllerName || providerSource.controllerName, 240),
    resourceType: clampText(source.resourceType || (cameraId || cameraName ? 'camera' : 'adapter'), 80),
    resourceId: cameraId,
    resourceName: cameraName,
    eventType,
    eventId: clampText(source.eventId || source.id, 200),
    active: source.active !== false,
    scopeId: clampText(source.scopeId, 180),
    scopeName: clampText(source.scopeName, 240),
    objectTypes: Array.from(new Set((Array.isArray(source.objectTypes) ? source.objectTypes : [])
      .map(value => clampText(value, 100))
      .filter(Boolean))).slice(0, 24),
    details: detailsText.length <= CEREBRUM_HISTORY_DETAILS_MAX_CHARS ? details : { truncated: true }
  }
}

const HISTORY_STOP_WORDS = new Set([
  'a', 'al', 'alla', 'alle', 'anche', 'and', 'auf', 'aux', 'avec', 'che', 'con', 'da', 'dal', 'dalla', 'das', 'de', 'dei', 'del', 'della', 'des', 'di', 'die', 'do', 'du', 'e', 'el', 'en', 'et', 'for', 'gli', 'ha', 'hanno', 'i', 'il', 'in', 'is', 'la', 'le', 'les', 'lo', 'mit', 'nel', 'nella', 'of', 'on', 'or', 'per', 'pour', 'que', 'qui', 'se', 'sono', 'su', 'the', 'to', 'tra', 'un', 'una', 'und', 'was', 'what', 'with', 'zu'
])

const historyQuestionTokens = question => Array.from(new Set(normalizeSearchText(question)
  .split(/\s+/)
  .filter(token => token.length >= 2 && !HISTORY_STOP_WORDS.has(token) && !/^\d{1,4}$/.test(token))))
  .slice(0, 24)

const incrementCount = (map, key) => {
  const normalized = clampText(key, 500) || '(unknown)'
  map.set(normalized, Number(map.get(normalized) || 0) + 1)
}

const topCounts = (map, limit) => {
  const maxItems = Math.max(1, Number(limit) || 1)
  const top = []
  const compare = (left, right) => right.count - left.count || left.key.localeCompare(right.key)
  // Keep exact counters while avoiding a second full copy and sort of every
  // distinct sensor/value combination just to report its leading 40 entries.
  for (const [key, count] of map) {
    const item = { key, count }
    if (top.length === maxItems && compare(item, top[top.length - 1]) >= 0) continue
    let low = 0
    let high = top.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (compare(item, top[middle]) < 0) high = middle
      else low = middle + 1
    }
    top.splice(low, 0, item)
    if (top.length > maxItems) top.pop()
  }
  return top
}

const buildEventSearchText = (event, kind) => {
  if (kind === 'knx') {
    return normalizeSearchText([
      event.event,
      event.source,
      event.sourceDevice,
      event.destination,
      event.devicename,
      event.destinationDevices,
      event.dpt,
      event.payloadmeasureunit,
      typeof event.payload === 'object' ? JSON.stringify(event.payload) : event.payload
    ].join(' '))
  }
  return normalizeSearchText([
    event.adapterId,
    event.adapterTitle,
    event.providerId,
    event.providerTitle,
    event.controllerId,
    event.controllerName,
    event.resourceType,
    event.resourceId,
    event.resourceName,
    event.eventType,
    event.scopeId,
    event.scopeName,
    ...(Array.isArray(event.objectTypes) ? event.objectTypes : []),
    event.details && typeof event.details === 'object' ? JSON.stringify(event.details) : ''
  ].join(' '))
}

const buildCerebrumHistoryEventKey = (event, kind = 'adapter') => {
  if (!event || typeof event !== 'object') return ''
  if (kind === 'knx') {
    let payload = ''
    try { payload = typeof event.payload === 'object' ? JSON.stringify(event.payload) : String(event.payload) } catch (error) { payload = '' }
    return [Number(event.ts || 0), event.event, event.source, event.destination, payload, event.rawHex].join('|')
  }
  return [Number(event.ts || 0), event.adapterId, event.providerId, event.resourceId, event.eventType, event.eventId, event.scopeId, (event.objectTypes || []).join(',')].join('|')
}

const createCerebrumHistoryAccumulator = ({ kind = 'adapter', question = '', limit = 120 } = {}) => {
  const normalizedKind = kind === 'knx' ? 'knx' : 'adapter'
  const maxItems = Math.max(1, Number(limit) || 120)
  const tokens = historyQuestionTokens(question)
  const recent = []
  const relevant = []
  const counts = {
    byEvent: new Map(),
    bySource: new Map(),
    byResource: new Map(),
    byObjectType: new Map(),
    byCombination: new Map()
  }
  let total = 0
  let active = 0
  let firstTs = 0
  let lastTs = 0

  const add = event => {
    if (!event || typeof event !== 'object') return
    const ts = Number(event.ts || new Date(event.at || '').getTime() || 0)
    if (!Number.isFinite(ts) || ts <= 0) return
    total += 1
    if (event.active !== false) active += 1
    firstTs = firstTs > 0 ? Math.min(firstTs, ts) : ts
    lastTs = Math.max(lastTs, ts)
    const eventName = normalizedKind === 'knx' ? event.event : event.eventType
    const sourceName = normalizedKind === 'knx'
      ? `${event.source || ''}${event.sourceDevice ? ` (${event.sourceDevice})` : ''}`
      : (event.adapterTitle || event.adapterId || event.providerTitle || event.providerId)
    const resourceName = normalizedKind === 'knx'
      ? `${event.destination || '?'}${event.devicename ? ` (${event.devicename})` : ''}`
      : (event.resourceName || event.resourceId || event.controllerName || event.controllerId)
    incrementCount(counts.byEvent, eventName)
    incrementCount(counts.bySource, sourceName)
    incrementCount(counts.byResource, resourceName)
    ;(Array.isArray(event.objectTypes) ? event.objectTypes : []).forEach(value => incrementCount(counts.byObjectType, value))
    const combination = normalizedKind === 'knx'
      ? `${resourceName || '?'} | ${eventName || '?'} | ${clampText(typeof event.payload === 'object' ? JSON.stringify(event.payload) : event.payload, 160)}`
      : `${resourceName || '?'} | ${eventName || '?'}${event.scopeName ? ` | ${event.scopeName}` : ''}${event.objectTypes && event.objectTypes.length ? ` | ${event.objectTypes.join(',')}` : ''}`
    incrementCount(counts.byCombination, combination)

    recent.push(event)
    if (recent.length > maxItems) recent.shift()
    if (tokens.length) {
      const haystack = buildEventSearchText(event, normalizedKind)
      let score = 0
      tokens.forEach(token => { if (haystack.includes(token)) score += token.length + 2 })
      if (score > 0) {
        relevant.push({ event, score, ts })
        if (relevant.length > maxItems * 4) {
          relevant.sort((left, right) => right.score - left.score || right.ts - left.ts)
          relevant.length = maxItems * 2
        }
      }
    }
  }

  const finish = () => {
    let events = recent
    if (relevant.length) {
      const selected = relevant
        .sort((left, right) => right.score - left.score || right.ts - left.ts)
        .slice(0, maxItems)
        .map(item => item.event)
      events = selected.sort((left, right) => Number(left.ts || 0) - Number(right.ts || 0))
    }
    return {
      events,
      summary: {
        kind: normalizedKind,
        totalEvents: total,
        activeEvents: active,
        inactiveEvents: total - active,
        firstAt: firstTs ? new Date(firstTs).toISOString() : '',
        lastAt: lastTs ? new Date(lastTs).toISOString() : '',
        selection: relevant.length ? 'question-relevant' : 'most-recent',
        selectedEvents: events.length,
        byEvent: topCounts(counts.byEvent, 20),
        bySource: topCounts(counts.bySource, 12),
        byResource: topCounts(counts.byResource, 30),
        byObjectType: topCounts(counts.byObjectType, 20),
        byCombination: topCounts(counts.byCombination, 40)
      }
    }
  }

  return { add, finish }
}

const formatCerebrumAdapterHistoryEventForPrompt = event => {
  if (!event || typeof event !== 'object') return ''
  const resource = event.resourceName || event.resourceId || event.controllerName || event.controllerId || '?'
  const scope = event.scopeName || event.scopeId
  const objects = Array.isArray(event.objectTypes) && event.objectTypes.length ? event.objectTypes.join(',') : ''
  return `${event.at || new Date(event.ts || Date.now()).toISOString()} | adapter ${event.adapterTitle || event.adapterId || '?'} | ${event.resourceType || 'resource'} ${resource} | ${event.eventType || '?'} | ${event.active === false ? 'inactive' : 'active'}${scope ? ` | scope ${scope}` : ''}${objects ? ` | objects ${objects}` : ''}`
}

module.exports = {
  readCerebrumCompactHistoryLines,
  CEREBRUM_ADAPTER_HISTORY_MIN_HOURS,
  CEREBRUM_COMPACT_ARCHIVE_COLUMNS,
  CEREBRUM_COMPACT_ARCHIVE_EXTENSION,
  CEREBRUM_HISTORY_DETAILS_MAX_CHARS,
  buildCerebrumHistoryEventKey,
  createCerebrumHistoryAccumulator,
  decodeCerebrumCompactValue,
  encodeCerebrumCompactValue,
  formatCerebrumAdapterHistoryEventForPrompt,
  formatCerebrumCompactContextForPrompt,
  formatCerebrumHistorySummaryForPrompt,
  normalizeCerebrumAdapterHistoryEvent,
  parseCerebrumCompactHistoryRecord,
  serializeCerebrumCompactHistoryRecord,
  sanitizeHistoryValue
}
