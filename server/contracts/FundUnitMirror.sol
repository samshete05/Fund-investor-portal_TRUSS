// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

contract FundUnitMirror {
    uint8 public constant decimals = 10;
    address public immutable operator;

    mapping(uint256 => mapping(address => uint256)) public balanceOf;
    mapping(bytes32 => bool) public completedOperations;
    mapping(bytes32 => mapping(address => uint256)) public distributionAllocations;
    mapping(bytes32 => bytes3) public distributionCurrencyCodes;

    error Unauthorized();
    error InvalidInput();
    error DuplicateOperation();
    error InsufficientUnits();
    error AllocationTotalMismatch();

    event UnitsMinted(bytes32 indexed operationId, uint256 indexed fundId, address indexed wallet, uint256 amount);
    event UnitsBurned(bytes32 indexed operationId, uint256 indexed fundId, address indexed wallet, uint256 amount);
    event DistributionAllocationRecorded(bytes32 indexed operationId, uint256 indexed fundId, bytes3 currencyCode, uint256 totalAmountMinorUnits, uint256 recipientCount);
    event DistributionRecipientAllocationRecorded(bytes32 indexed operationId, uint256 indexed fundId, address indexed wallet, bytes3 currencyCode, uint256 amountMinorUnits);

    constructor(address operatorAddress) {
        if (operatorAddress == address(0)) revert InvalidInput();
        operator = operatorAddress;
    }

    modifier onlyOperator() {
        if (msg.sender != operator) revert Unauthorized();
        _;
    }

    function mintUnits(bytes32 operationId, uint256 fundId, address wallet, uint256 amount) external onlyOperator {
        _validateOperation(operationId, fundId, wallet, amount);
        _markOperation(operationId);
        balanceOf[fundId][wallet] += amount;
        emit UnitsMinted(operationId, fundId, wallet, amount);
    }

    function burnUnits(bytes32 operationId, uint256 fundId, address wallet, uint256 amount) external onlyOperator {
        _validateOperation(operationId, fundId, wallet, amount);
        uint256 currentBalance = balanceOf[fundId][wallet];
        if (currentBalance < amount) revert InsufficientUnits();
        _markOperation(operationId);
        balanceOf[fundId][wallet] = currentBalance - amount;
        emit UnitsBurned(operationId, fundId, wallet, amount);
    }

    function recordDistribution(
        bytes32 operationId,
        uint256 fundId,
        bytes3 currencyCode,
        address[] calldata recipients,
        uint256[] calldata amounts,
        uint256 totalAmountMinorUnits
    ) external onlyOperator {
        if (operationId == bytes32(0) || fundId == 0 || currencyCode == bytes3(0) ||
            recipients.length == 0 || recipients.length != amounts.length || totalAmountMinorUnits == 0) {
            revert InvalidInput();
        }
        if (completedOperations[operationId]) revert DuplicateOperation();

        uint256 calculatedTotal;
        for (uint256 i = 0; i < recipients.length; i++) {
            if (recipients[i] == address(0) || amounts[i] == 0) revert InvalidInput();
            calculatedTotal += amounts[i];
        }
        if (calculatedTotal != totalAmountMinorUnits) revert AllocationTotalMismatch();

        _markOperation(operationId);
        distributionCurrencyCodes[operationId] = currencyCode;
        for (uint256 i = 0; i < recipients.length; i++) {
            distributionAllocations[operationId][recipients[i]] += amounts[i];
            emit DistributionRecipientAllocationRecorded(operationId, fundId, recipients[i], currencyCode, amounts[i]);
        }
        emit DistributionAllocationRecorded(operationId, fundId, currencyCode, totalAmountMinorUnits, recipients.length);
    }

    function _validateOperation(bytes32 operationId, uint256 fundId, address wallet, uint256 amount) private view {
        if (operationId == bytes32(0) || fundId == 0 || wallet == address(0) || amount == 0) revert InvalidInput();
        if (completedOperations[operationId]) revert DuplicateOperation();
    }

    function _markOperation(bytes32 operationId) private {
        completedOperations[operationId] = true;
    }
}
