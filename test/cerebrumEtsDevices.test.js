/* global describe, it */
const { expect } = require('chai')
const { addEtsDevicesToCatalog, getCerebrumTelegramDevices } = require('../nodes/utils/cerebrumEtsDevices')
const { parseCerebrumCompactHistoryRecord, serializeCerebrumCompactHistoryRecord } = require('../nodes/utils/cerebrumEventHistory')
const { executeCerebrumHistoryAction } = require('../nodes/utils/cerebrumHistoryTool')
const { executeCerebrumCatalogActions } = require('../nodes/utils/cerebrumCatalogRetrieval')
const { serializeCerebrumCloudCatalog } = require('../nodes/utils/cerebrumSemanticContext')

const button = { address: '1.1.5', name: 'Pulsante ingresso', product: 'BE-GT2', manufacturer: 'MDT', room: 'Corridoio', objectNumber: 3, object: 'Commutazione', flags: 'C-WTU-' }
const actuator = { address: '1.1.20', name: 'Attuatore luci', product: 'AKS-0816', manufacturer: 'MDT', room: 'Quadro', objectNumber: 10, object: 'Canale A', flags: 'C-W---' }
const devicesByGa = new Map([['1/2/3', [button, actuator]]])
const telegram = { ts: 1798700000000, event: 'GroupValue_Write', source: '1.1.5', destination: '1/2/3', dpt: '1.001', devicename: 'Luce cucina', payload: true, payloadmeasureunit: '', echoed: false, repeated: false, rawHex: '01', dptdesc: '' }

describe('ETS project devices in Cerebrum', () => {
  it('names the sender and the devices linked to the group address', () => {
    expect(getCerebrumTelegramDevices({ devicesByGa, source: '1.1.5', destination: '1/2/3' })).to.deep.equal({
      sourceDevice: 'Pulsante ingresso (Corridoio)',
      destinationDevices: 'Pulsante ingresso (Corridoio); Attuatore luci (Quadro)'
    })
    expect(getCerebrumTelegramDevices({ devicesByGa, source: '1.1.250', destination: '7/7/7' })).to.deep.equal({})
    expect(getCerebrumTelegramDevices({ source: '1.1.5', destination: '1/2/3' })).to.deep.equal({})
  })

  it('limits the devices written with each telegram', () => {
    const many = new Map([['0/0/1', Array.from({ length: 9 }, (_, index) => ({ address: `1.1.${index}`, name: `D${index}` }))]])
    expect(getCerebrumTelegramDevices({ devicesByGa: many, destination: '0/0/1' }).destinationDevices).to.equal('D0; D1; D2; D3; D4; +4 more')
  })

  it('stores the devices in the log and still reads and writes records without them', () => {
    const withDevices = { ...telegram, ...getCerebrumTelegramDevices({ devicesByGa, source: '1.1.5', destination: '1/2/3' }) }
    expect(parseCerebrumCompactHistoryRecord(serializeCerebrumCompactHistoryRecord(withDevices, 'knx'), 'knx')).to.deep.equal(withDevices)
    const linkedOnly = { ...telegram, destinationDevices: 'Attuatore luci (Quadro)' }
    expect(parseCerebrumCompactHistoryRecord(serializeCerebrumCompactHistoryRecord(linkedOnly, 'knx'), 'knx')).to.deep.equal(linkedOnly)
    const line = serializeCerebrumCompactHistoryRecord(telegram, 'knx')
    expect(line.split('\t')).to.have.length(12)
    expect(parseCerebrumCompactHistoryRecord(line, 'knx')).to.deep.equal(telegram)
  })

  it('finds telegrams by device and returns the devices', () => {
    const archive = [{ ...telegram, ...getCerebrumTelegramDevices({ devicesByGa, source: '1.1.5', destination: '1/2/3' }) }, { ...telegram, source: '1.1.9' }]
    const result = executeCerebrumHistoryAction({
      action: { operation: 'query', query: 'pulsante ingresso' },
      nowTs: telegram.ts + 1000,
      queryArchive: ({ filter }) => ({ events: archive.filter(filter) })
    })
    expect(result.ok).to.equal(true)
    expect(result.events).to.have.length(1)
    expect(result.events[0].sourceDevice).to.equal('Pulsante ingresso (Corridoio)')
  })

  it('describes the devices in the catalog, searchable but ranked after the name of the object', () => {
    const catalog = addEtsDevicesToCatalog([
      { ga: '1/2/3', label: 'Luce cucina', dpt: '1.001' },
      { ga: '1/2/4', label: 'Pulsante ingresso', dpt: '1.001' },
      { ga: '1/2/5', label: 'Tenda', dpt: '1.008' }
    ], devicesByGa)
    expect(catalog[0].devices).to.deep.equal([
      '1.1.5 Pulsante ingresso (Corridoio); MDT BE-GT2; object 3 Commutazione; flags C-WTU-',
      '1.1.20 Attuatore luci (Quadro); MDT AKS-0816; object 10 Canale A; flags C-W---'
    ])
    expect(catalog[2]).to.not.have.property('devices')
    const [found] = executeCerebrumCatalogActions({ actions: [{ operation: 'search', query: 'pulsante ingresso' }], catalog })
    expect(found.items.map(item => item.ga)).to.deep.equal(['1/2/4', '1/2/3'])
    const rows = serializeCerebrumCloudCatalog(catalog).split('\n').slice(1).map(row => JSON.parse(row))
    expect(rows[0][12]).to.deep.equal(catalog[0].devices)
    expect(rows[2]).to.have.length(12)
  })
})
