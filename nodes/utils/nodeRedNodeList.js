'use strict'

// Node-RED hands nodes a reduced RED.nodes API (createNode, getNode, eachNode,
// credentials, registerType): getNodeList, the list of installed node sets
// that the editor palette shows, is not part of it. Node-RED itself has
// already loaded @node-red/registry, so the same list is read, without
// changing anything, from the registry instance in the require cache.
const REGISTRY_INDEX_RE = /[\\/]@node-red[\\/]registry[\\/]lib[\\/]index\.js$/

let cachedRegistry = null

const listFrom = getNodeList => {
  try {
    const list = getNodeList()
    return Array.isArray(list) ? list : []
  } catch (error) {
    return []
  }
}

const readRegistry = registry => listFrom(() => registry.getNodeList())

const findLoadedRegistry = (cache = require.cache) => {
  const candidates = []
  Object.keys(cache || {}).forEach(filename => {
    if (!REGISTRY_INDEX_RE.test(filename)) return
    const exported = cache[filename] && cache[filename].exports
    if (exported && typeof exported.getNodeList === 'function') candidates.push(exported)
  })
  // More than one copy can be loaded (for example a test helper next to the
  // real runtime): the one in use is the one that has registered node sets.
  return candidates.find(candidate => readRegistry(candidate).length > 0) || null
}

/**
 * Return the installed node sets as Node-RED's registry describes them, or []
 * when they cannot be read. RED.nodes.getNodeList is used when a host provides
 * it; otherwise the registry Node-RED already loaded is consulted.
 */
const readNodeRedNodeList = (RED, { cache } = {}) => {
  if (RED && RED.nodes && typeof RED.nodes.getNodeList === 'function') {
    return listFrom(() => RED.nodes.getNodeList())
  }
  if (cache) {
    const registry = findLoadedRegistry(cache)
    return registry ? readRegistry(registry) : []
  }
  if (!cachedRegistry) cachedRegistry = findLoadedRegistry()
  return cachedRegistry ? readRegistry(cachedRegistry) : []
}

module.exports = {
  readNodeRedNodeList
}
