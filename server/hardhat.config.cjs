require('dotenv').config()
require('@nomicfoundation/hardhat-ethers')

const mnemonic = process.env.DEMO_CHAIN_MNEMONIC
const accounts = mnemonic ? { mnemonic, count: 10 } : undefined

module.exports = {
  solidity: '0.8.28',
  paths: {
    tests: './chain-test',
  },
  networks: {
    hardhat: {
      chainId: 31337,
      ...(accounts ? { accounts } : {}),
    },
    localhost: {
      url: 'http://127.0.0.1:8545',
      chainId: 31337,
      ...(accounts ? { accounts } : {}),
    },
  },
}
