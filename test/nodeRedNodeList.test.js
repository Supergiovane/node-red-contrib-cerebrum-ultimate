/* global describe, it */
const { expect } = require('chai')

const { readNodeRedNodeList } = require('../nodes/utils/nodeRedNodeList')
const { inspectCerebrumRuntime } = require('../nodes/utils/cerebrumLearning')

const knxNodeSet = { id: 'node-red-contrib-knx-ultimate/knxUltimate-config', module: 'node-red-contrib-knx-ultimate', version: '4.0.0', enabled: true, loaded: true, types: ['knxUltimate-config'] }

// The RED object Node-RED gives to nodes: no getNodeList.
const nodeApiRED = () => ({
  nodes: {
    createNode: () => {},
    getNode: () => null,
    eachNode: () => {},
    registerType: () => {}
  }
})

describe('Node-RED installed node list', () => {
  it('uses RED.nodes.getNodeList when the host provides it', () => {
    const RED = { nodes: { getNodeList: () => [knxNodeSet] } }
    expect(readNodeRedNodeList(RED, { cache: {} })).to.deep.equal([knxNodeSet])
  })

  it('reads the registry Node-RED already loaded when the node API has no getNodeList', () => {
    const cache = {
      '/usr/lib/node_modules/node-red/node_modules/@node-red/util/lib/index.js': { exports: {} },
      '/test/node_modules/@node-red/registry/lib/index.js': { exports: { getNodeList: () => [] } },
      '/usr/lib/node_modules/node-red/node_modules/@node-red/registry/lib/index.js': { exports: { getNodeList: () => [knxNodeSet] } }
    }
    expect(readNodeRedNodeList(nodeApiRED(), { cache })).to.deep.equal([knxNodeSet])
  })

  it('accepts Windows paths to the registry', () => {
    const cache = {
      'C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\node-red\\node_modules\\@node-red\\registry\\lib\\index.js': { exports: { getNodeList: () => [knxNodeSet] } }
    }
    expect(readNodeRedNodeList(nodeApiRED(), { cache })).to.deep.equal([knxNodeSet])
  })

  it('returns an empty list when no registry can be read', () => {
    const cache = {
      '/x/node_modules/@node-red/registry/lib/index.js': { exports: { getNodeList: () => { throw new Error('not ready') } } }
    }
    expect(readNodeRedNodeList(nodeApiRED(), { cache: {} })).to.deep.equal([])
    expect(readNodeRedNodeList(nodeApiRED(), { cache })).to.deep.equal([])
    expect(readNodeRedNodeList(null, { cache: {} })).to.deep.equal([])
  })

  it('lets the runtime inventory see KNX Ultimate through the loaded registry', () => {
    const registryPath = require.resolve('@node-red/registry')
    const registry = require(registryPath)
    const original = registry.getNodeList
    registry.getNodeList = () => [knxNodeSet]
    try {
      const snapshot = inspectCerebrumRuntime({ RED: nodeApiRED() })
      expect(snapshot.nodeTypes.map(item => item.type)).to.include('knxultimate-config')
    } finally {
      registry.getNodeList = original
    }
  })
})
