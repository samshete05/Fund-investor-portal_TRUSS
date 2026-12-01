import hre from 'hardhat'

if (!process.env.DEMO_CHAIN_MNEMONIC) {
  throw new Error('Set DEMO_CHAIN_MNEMONIC in server/.env to a local test-only mnemonic.')
}

const network = await hre.ethers.provider.getNetwork()
if (network.chainId !== 31337n) {
  throw new Error('The demo contract may only be deployed to the local Hardhat chain (31337).')
}

const [operator] = await hre.ethers.getSigners()
const contract = await hre.ethers.deployContract('FundUnitMirror', [operator.address], operator)
await contract.waitForDeployment()

console.log(`Local demo contract: ${await contract.getAddress()}`)
console.log(`Local operator address: ${operator.address}`)
