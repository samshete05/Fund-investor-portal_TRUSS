const { ethers } = require('hardhat')
const assert = require('node:assert/strict')

function rejectsWithCustomError(promise, name) {
  return assert.rejects(promise, (error) => error.message.includes(`custom error '${name}()'`))
}

describe('FundUnitMirror local demo', function () {
  async function deploy() {
    const [operator, investor, other] = await ethers.getSigners()
    const contract = await ethers.deployContract('FundUnitMirror', [operator.address])
    await contract.waitForDeployment()
    return { contract, operator, investor, other }
  }

  it('mirrors approved unit amounts without allowing transfer', async function () {
    const { contract, investor, other } = await deploy()
    const operationId = ethers.id('ledger-entry-1001')
    await contract.mintUnits(operationId, 17, investor.address, 25000000000n)
    assert.equal(await contract.balanceOf(17, investor.address), 25000000000n)
    await rejectsWithCustomError(
      contract.connect(investor).mintUnits(ethers.id('unauthorized'), 17, investor.address, 1n),
      'Unauthorized',
    )
    assert.equal(contract.interface.fragments.some((fragment) => fragment.type === 'function' && fragment.name === 'transfer'), false)
  })

  it('rejects duplicate operation IDs and burns beyond the current mirrored balance', async function () {
    const { contract, investor } = await deploy()
    const operationId = ethers.id('ledger-entry-1002')
    await contract.mintUnits(operationId, 18, investor.address, 10000000000n)
    await rejectsWithCustomError(contract.mintUnits(operationId, 18, investor.address, 10000000000n), 'DuplicateOperation')
    await rejectsWithCustomError(contract.burnUnits(ethers.id('ledger-entry-1003'), 18, investor.address, 10000000001n), 'InsufficientUnits')
  })

  it('records currency minor-unit allocations only when totals match and rejects replay', async function () {
    const { contract, investor, other } = await deploy()
    const operationId = ethers.id('distribution-5001')
    await contract.recordDistribution(
      operationId,
      19,
      '0x555344',
      [investor.address, other.address],
      [6000n, 4000n],
      10000n,
    )
    assert.equal(await contract.distributionAllocations(operationId, investor.address), 6000n)
    assert.equal(await contract.distributionCurrencyCodes(operationId), '0x555344')
    await rejectsWithCustomError(contract.connect(other).recordDistribution(
      ethers.id('unauthorized-distribution'),
      19,
      '0x555344',
      [investor.address],
      [10000n],
      10000n,
    ), 'Unauthorized')
    await rejectsWithCustomError(contract.recordDistribution(
      ethers.id('missing-currency'),
      19,
      '0x000000',
      [investor.address],
      [10000n],
      10000n,
    ), 'InvalidInput')
    await rejectsWithCustomError(contract.recordDistribution(
      operationId,
      19,
      '0x555344',
      [investor.address],
      [10000n],
      10000n,
    ), 'DuplicateOperation')
    await rejectsWithCustomError(contract.recordDistribution(
      ethers.id('distribution-5002'),
      19,
      '0x555344',
      [investor.address],
      [9000n],
      10000n,
    ), 'AllocationTotalMismatch')
  })
})
