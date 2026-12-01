import {
  Contract,
  JsonRpcProvider,
  Wallet,
  formatUnits,
  hexlify,
  isAddress,
  keccak256,
  toUtf8Bytes,
} from 'ethers'

const ABI = [
  'function completedOperations(bytes32) view returns (bool)',
  'function balanceOf(uint256,address) view returns (uint256)',
  'function mintUnits(bytes32 operationId,uint256 fundId,address wallet,uint256 amount)',
  'function burnUnits(bytes32 operationId,uint256 fundId,address wallet,uint256 amount)',
  'function recordDistribution(bytes32 operationId,uint256 fundId,bytes3 currencyCode,address[] recipients,uint256[] amounts,uint256 totalAmountMinorUnits)',
  'event UnitsMinted(bytes32 indexed operationId,uint256 indexed fundId,address indexed wallet,uint256 amount)',
  'event UnitsBurned(bytes32 indexed operationId,uint256 indexed fundId,address indexed wallet,uint256 amount)',
  'event DistributionAllocationRecorded(bytes32 indexed operationId,uint256 indexed fundId,bytes3 currencyCode,uint256 totalAmountMinorUnits,uint256 recipientCount)',
]

function failure(status, message) {
  const error = new Error(message)
  error.status = status
  throw error
}

function scaledInteger(value, decimals) {
  const amount = String(value)
  const [whole, fraction = ''] = amount.split('.')
  if (!/^\d+$/.test(whole) || !/^\d*$/.test(fraction) || fraction.length > decimals) {
    failure(409, 'The saved demo-chain amount has an unsupported precision.')
  }
  return BigInt(whole) * (10n ** BigInt(decimals)) + BigInt(fraction.padEnd(decimals, '0') || '0')
}

export function isDemoChainEnabled() {
  return process.env.NODE_ENV !== 'production' && process.env.DEMO_CHAIN_ENABLED === 'true'
}

function localConfig() {
  if (!isDemoChainEnabled()) failure(503, 'Local blockchain demo actions are disabled.')
  let rpcUrl
  try {
    rpcUrl = new URL(process.env.DEMO_CHAIN_RPC_URL ?? 'http://127.0.0.1:8545')
  } catch {
    failure(503, 'Set a valid loopback-only local RPC URL.')
  }
  if (rpcUrl.protocol !== 'http:' || !['localhost', '127.0.0.1', '::1'].includes(rpcUrl.hostname) ||
      rpcUrl.username || rpcUrl.password || rpcUrl.search || rpcUrl.hash) {
    failure(503, 'Blockchain demo actions require a loopback-only local RPC URL.')
  }
  if (process.env.DEMO_CHAIN_ID !== '31337') {
    failure(503, 'Blockchain demo actions require the local Hardhat chain ID 31337.')
  }
  if (!process.env.DEMO_CHAIN_MNEMONIC?.trim()) {
    failure(503, 'Set DEMO_CHAIN_MNEMONIC in the local server environment.')
  }
  const contractAddress = process.env.DEMO_CHAIN_CONTRACT_ADDRESS?.trim()
  if (!contractAddress || !isAddress(contractAddress)) {
    failure(503, 'Set a valid local demo contract address in the server environment.')
  }
  return { rpcUrl: rpcUrl.toString(), contractAddress }
}

export async function assertDemoChainAvailable() {
  const config = localConfig()
  const provider = new JsonRpcProvider(config.rpcUrl, 31337)
  try {
    const chainId = BigInt(await provider.send('eth_chainId', []))
    if (chainId !== 31337n) failure(503, 'The configured RPC is not the local Hardhat chain.')
    if (await provider.getCode(config.contractAddress) === '0x') {
      failure(503, 'No demo contract is deployed at the configured address on the local chain.')
    }
  } catch (error) {
    if (error?.status) throw error
    failure(503, 'The local demo chain is unavailable; start the local Hardhat node.')
  } finally {
    provider.destroy()
  }
}

export async function inspectDemoChainOperation(operation) {
  const config = localConfig()
  const provider = new JsonRpcProvider(config.rpcUrl, 31337)
  try {
    const chainId = BigInt(await provider.send('eth_chainId', []))
    if (chainId !== 31337n) failure(503, 'The configured RPC is not the local Hardhat chain.')
    if (await provider.getCode(config.contractAddress) === '0x') return { present: false, pending: false }
    const contract = new Contract(config.contractAddress, ABI, provider)
    const operationHash = keccak256(toUtf8Bytes(operation.operation_id))
    if (await contract.completedOperations(operationHash)) return { present: true, pending: false }
    if (operation.status === 'submitted' && operation.transaction_hash) {
      const receipt = await provider.getTransactionReceipt(operation.transaction_hash)
      if (receipt) return { present: false, pending: false }
      const transaction = await provider.getTransaction(operation.transaction_hash)
      return { present: false, pending: Boolean(transaction) }
    }
    return { present: false, pending: false }
  } catch (error) {
    if (error?.status) throw error
    failure(503, 'The local demo-chain operation could not be checked.')
  } finally {
    provider.destroy()
  }
}

export async function inspectDemoChainState({ mirrors = [], operations = [] } = {}) {
  if (!isDemoChainEnabled()) {
    return {
      enabled: false,
      available: false,
      contractAddress: null,
      mirrors: mirrors.map((mirror) => ({ ...mirror, status: mirror.tokenSymbol ? 'disabled' : 'not_configured' })),
      operations: operations.map((operation) => ({
        operationId: operation.operation_id,
        status: ['confirmed', 'submitted'].includes(operation.status) ? 'unavailable' : operation.status,
      })),
    }
  }

  let config
  try {
    config = localConfig()
  } catch (error) {
    return {
      enabled: true,
      available: false,
      contractAddress: null,
      message: error.message,
      mirrors: mirrors.map((mirror) => ({ ...mirror, status: mirror.tokenSymbol ? 'unavailable' : 'not_configured' })),
      operations: operations.map((operation) => ({
        operationId: operation.operation_id,
        status: ['confirmed', 'submitted'].includes(operation.status) ? 'unavailable' : operation.status,
      })),
    }
  }

  const provider = new JsonRpcProvider(config.rpcUrl, 31337)
  try {
    const chainId = BigInt(await provider.send('eth_chainId', []))
    if (chainId !== 31337n) failure(503, 'The configured RPC is not the local Hardhat chain.')
    if (await provider.getCode(config.contractAddress) === '0x') {
      return {
        enabled: true,
        available: false,
        contractAddress: config.contractAddress,
        message: 'No demo contract is deployed at the configured address on the current local chain.',
        mirrors: mirrors.map((mirror) => ({ ...mirror, status: mirror.tokenSymbol ? 'unavailable' : 'not_configured' })),
        operations: operations.map((operation) => ({
          operationId: operation.operation_id,
          status: ['confirmed', 'submitted'].includes(operation.status) || operation.error_code === 'missing_on_current_chain'
            ? 'stale'
            : operation.status,
        })),
      }
    }

    const contract = new Contract(config.contractAddress, ABI, provider)
    const operationStatuses = await Promise.all(operations.map(async (operation) => {
      if (!['confirmed', 'submitted'].includes(operation.status)) {
        return {
          operationId: operation.operation_id,
          status: operation.status === 'failed' && operation.error_code === 'missing_on_current_chain'
            ? 'stale'
            : operation.status,
        }
      }
      const operationHash = keccak256(toUtf8Bytes(operation.operation_id))
      const present = Boolean(await contract.completedOperations(operationHash))
      return {
        operationId: operation.operation_id,
        status: present ? 'confirmed' : operation.status === 'submitted' ? 'pending' : 'stale',
      }
    }))
    const currentStatuses = new Map(operationStatuses.map((operation) => [operation.operationId, operation.status]))
    const currentMirrors = await Promise.all(mirrors.map(async (mirror) => {
      if (!mirror.tokenSymbol) return { ...mirror, status: 'not_configured' }
      if (!mirror.walletAddress) return { ...mirror, status: 'not_assigned' }
      const expected = String(mirror.expectedTokenUnits ?? '0')
      const actualRaw = await contract.balanceOf(BigInt(mirror.fundId), mirror.walletAddress)
      const actual = formatUnits(actualRaw, 10)
      const expectedRaw = scaledInteger(expected, 10)
      const relatedOperations = operations.filter((operation) =>
        String(operation.master_fund_id) === String(mirror.fundId) && operation.action !== 'record_distribution')
      const pending = relatedOperations.some((operation) => ['prepared', 'submitting', 'submitted'].includes(currentStatuses.get(operation.operation_id)))
      const stale = relatedOperations.some((operation) => ['stale', 'failed'].includes(currentStatuses.get(operation.operation_id)))
      const status = pending
        ? 'pending'
        : BigInt(actualRaw) === expectedRaw
          ? (expectedRaw === 0n ? 'no_units' : 'confirmed')
          : stale || relatedOperations.length
            ? 'stale'
            : 'not_mirrored'
      return {
        ...mirror,
        status,
        onChainTokenUnits: actual,
        contractAddress: config.contractAddress,
      }
    }))

    return {
      enabled: true,
      available: true,
      contractAddress: config.contractAddress,
      mirrors: currentMirrors,
      operations: operationStatuses,
    }
  } catch (error) {
    return {
      enabled: true,
      available: false,
      contractAddress: config.contractAddress,
      message: error?.status ? error.message : 'The local demo chain could not be inspected.',
      mirrors: mirrors.map((mirror) => ({ ...mirror, status: mirror.tokenSymbol ? 'unavailable' : 'not_configured' })),
      operations: operations.map((operation) => ({
        operationId: operation.operation_id,
        status: ['confirmed', 'submitted'].includes(operation.status) ? 'unavailable' : operation.status,
      })),
    }
  } finally {
    provider.destroy()
  }
}

async function findOperationTransaction(contract, operationHash, action) {
  const eventName = action === 'mint_units' ? 'UnitsMinted' : action === 'burn_units' ? 'UnitsBurned' : 'DistributionAllocationRecorded'
  const events = await contract.queryFilter(contract.filters[eventName](operationHash), 0, 'latest')
  return events.at(-1)?.transactionHash ?? null
}

export async function executeDemoChainOperation(operation, onSubmitted) {
  const config = localConfig()
  const provider = new JsonRpcProvider(config.rpcUrl, 31337)
  try {
    const chainId = BigInt(await provider.send('eth_chainId', []))
    if (chainId !== 31337n) failure(503, 'The configured RPC is not the local Hardhat chain.')
    const signer = Wallet.fromPhrase(process.env.DEMO_CHAIN_MNEMONIC.trim()).connect(provider)
    const contract = new Contract(config.contractAddress, ABI, signer)
    const operationHash = keccak256(toUtf8Bytes(operation.operation_id))
    if (await contract.completedOperations(operationHash)) {
      return {
        status: 'confirmed',
        transactionHash: operation.transaction_hash ?? await findOperationTransaction(contract, operationHash, operation.action),
        contractAddress: config.contractAddress,
      }
    }
    if (operation.status === 'submitted' && operation.transaction_hash) {
      const receipt = await provider.getTransactionReceipt(operation.transaction_hash)
      if (receipt?.status === 1) {
        if (!(await contract.completedOperations(operationHash))) {
          failure(502, 'The local transaction receipt does not match a completed demo operation.')
        }
        return {
          status: 'confirmed',
          transactionHash: receipt.hash,
          contractAddress: config.contractAddress,
        }
      }
      if (receipt?.status === 0) failure(502, 'The local chain rejected the submitted demo operation.')
      return { status: 'submitted', transactionHash: operation.transaction_hash, contractAddress: config.contractAddress }
    }

    const payload = operation.operation_payload
    let transaction
    if (operation.action === 'mint_units' || operation.action === 'burn_units') {
      const fundId = BigInt(payload.fundId)
      const amount = scaledInteger(payload.tokenAmount, 10)
      transaction = operation.action === 'mint_units'
        ? await contract.mintUnits(operationHash, fundId, payload.walletAddress, amount)
        : await contract.burnUnits(operationHash, fundId, payload.walletAddress, amount)
    } else if (operation.action === 'record_distribution') {
      const recipients = payload.recipients.map((recipient) => recipient.walletAddress)
      const amounts = payload.recipients.map((recipient) => scaledInteger(recipient.amount, 2))
      const totalAmountMinorUnits = scaledInteger(payload.totalAmount, 2)
      transaction = await contract.recordDistribution(
        operationHash,
        BigInt(payload.fundId),
        hexlify(toUtf8Bytes(payload.currencyCode)),
        recipients,
        amounts,
        totalAmountMinorUnits,
      )
    } else {
      failure(409, 'The saved demo-chain operation type is unsupported.')
    }

    await onSubmitted({
      transactionHash: transaction.hash,
      contractAddress: config.contractAddress,
    })
    const receipt = await transaction.wait(1)
    if (!receipt || receipt.status !== 1) failure(502, 'The local chain did not confirm the demo operation.')
    return {
      status: 'confirmed',
      transactionHash: receipt.hash,
      contractAddress: config.contractAddress,
    }
  } catch (error) {
    if (error?.status) throw error
    failure(502, 'The local demo-chain operation failed. Its durable operation record can be safely retried.')
  } finally {
    provider.destroy()
  }
}
