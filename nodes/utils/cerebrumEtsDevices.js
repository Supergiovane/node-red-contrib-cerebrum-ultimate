// Devices of the ETS project (.knxproj) imported in the KNX Ultimate gateway, which exposes them as
// etsDevicesByGa: Map of group address -> [{ address, name, product, manufacturer, room, objectNumber, object, flags }].
// Gateways without an imported project, or older than 8.6.0, simply have no devices.

const CEREBRUM_ETS_DEVICES_PER_OBJECT = 20
const CEREBRUM_ETS_DEVICES_PER_TELEGRAM = 5

const clean = (value, maxChars = 160) => String(value === undefined || value === null ? '' : value)
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, maxChars)

const formatDeviceName = device => {
  const name = clean(device && (device.name || device.product || device.address))
  const room = clean(device && device.room)
  return name && room ? `${name} (${room})` : name
}

const limitList = (values, maxItems) => values.length > maxItems
  ? values.slice(0, maxItems).concat(`+${values.length - maxItems} more`)
  : values

const describeDevice = device => {
  const object = [clean(device.objectNumber), clean(device.object)].filter(Boolean).join(' ')
  const details = [
    [clean(device.manufacturer), clean(device.product)].filter(Boolean).join(' '),
    object ? `object ${object}` : '',
    clean(device.flags) ? `flags ${clean(device.flags)}` : ''
  ].filter(Boolean)
  return [`${clean(device.address)} ${formatDeviceName(device)}`.trim(), ...details].join('; ')
}

const buildIndex = devicesByGa => {
  const senders = new Map()
  const linked = new Map()
  devicesByGa.forEach((devices, ga) => {
    if (!Array.isArray(devices)) return
    const names = new Set()
    devices.forEach(device => {
      const name = formatDeviceName(device)
      if (!name) return
      names.add(name)
      const address = clean(device.address)
      if (address && !senders.has(address)) senders.set(address, name)
    })
    if (names.size) linked.set(ga, limitList(Array.from(names), CEREBRUM_ETS_DEVICES_PER_TELEGRAM).join('; '))
  })
  return { senders, linked }
}

// The map is replaced when the gateway is deployed again, so it is the cache key.
const indexes = new WeakMap()
const getIndex = devicesByGa => {
  if (!(devicesByGa instanceof Map)) return null
  if (!indexes.has(devicesByGa)) indexes.set(devicesByGa, buildIndex(devicesByGa))
  return indexes.get(devicesByGa)
}

// Fields added to a telegram before it is logged; nothing is added when the device is unknown.
const getCerebrumTelegramDevices = ({ devicesByGa, source, destination } = {}) => {
  const index = getIndex(devicesByGa)
  if (!index) return {}
  const sourceDevice = index.senders.get(String(source || '').trim())
  const destinationDevices = index.linked.get(String(destination || '').trim())
  return {
    ...(sourceDevice ? { sourceDevice } : {}),
    ...(destinationDevices ? { destinationDevices } : {})
  }
}

const addEtsDevicesToCatalog = (catalog, devicesByGa) => {
  if (!(devicesByGa instanceof Map) || !devicesByGa.size) return catalog
  return catalog.map(item => {
    const devices = devicesByGa.get(item.ga)
    if (!Array.isArray(devices) || !devices.length) return item
    return { ...item, devices: limitList(devices.map(describeDevice), CEREBRUM_ETS_DEVICES_PER_OBJECT) }
  })
}

module.exports = {
  addEtsDevicesToCatalog,
  getCerebrumTelegramDevices
}
