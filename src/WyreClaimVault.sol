// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 value) external returns (bool);
}

/**
 * @title WyreClaimVault
 * @notice Open-ended Avalanche C-Chain claim vault for WyreNet (WYRE).
 *
 * Terms:
 * - Fixed rate: 1 AVAX (+ caller gas) -> 10,000 WYRE.
 * - Multiple claims per address are allowed via claim() (1 pack) or claimPacks(N).
 * - Stays open with no fixed end date until the 600,000,000 WYRE pool is claimed.
 * - WYRE held in this vault can ONLY exit through paid claims (cannot be withdrawn by admin).
 * - Admin can withdraw/sweep collected AVAX, pause/unpause claims, and transfer admin safely
 *   via a 2-step transferAdmin() + acceptAdmin() handshake.
 */
contract WyreClaimVault {
    IERC20Minimal public immutable WYRE;

    uint256 public constant PRICE_PER_CLAIM = 1 ether;          // 1 AVAX
    uint256 public constant WYRE_PER_CLAIM = 10_000 * 1e18;     // 10,000 WYRE

    address public admin;
    address public pendingAdmin;
    bool public paused;

    uint256 public totalClaims;
    uint256 public totalWyreClaimed;
    uint256 public totalAvaxRaised;
    mapping(address => uint256) public claimsByAddress;

    uint256 private _locked = 1;

    event WyreClaimed(
        address indexed buyer,
        uint256 packs,
        uint256 wyreAmount,
        uint256 avaxPaid
    );
    event AvaxWithdrawn(address indexed to, uint256 amount);
    event PausedSet(bool paused);
    event AdminTransferStarted(address indexed currentAdmin, address indexed pendingAdmin);
    event AdminTransferCanceled(address indexed currentAdmin, address indexed canceledPendingAdmin);
    event AdminTransferred(address indexed previousAdmin, address indexed newAdmin);
    event ForeignTokenRescued(address indexed token, address indexed to, uint256 amount);

    error OnlyAdmin();
    error OnlyPendingAdmin();
    error Reentrancy();
    error VaultPaused();
    error ZeroAddress();
    error InvalidPacks();
    error ExactAvaxRequired();
    error InsufficientVaultWyre();
    error ZeroAmount();
    error InsufficientAvaxBalance();
    error AvaxTransferFailed();
    error TokenTransferFailed();
    error CannotWithdrawWyrePool();
    error UseClaimFunction();

    modifier onlyAdmin() {
        if (msg.sender != admin) revert OnlyAdmin();
        _;
    }

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    modifier whenNotPaused() {
        if (paused) revert VaultPaused();
        _;
    }

    constructor(address wyreToken, address initialAdmin) {
        if (wyreToken == address(0) || initialAdmin == address(0)) revert ZeroAddress();
        WYRE = IERC20Minimal(wyreToken);
        admin = initialAdmin;
    }

    /// @notice Claim 10,000 WYRE for exactly 1 AVAX (+ caller gas). Repeatable.
    function claim() external payable nonReentrant whenNotPaused {
        _executeClaim(msg.sender, 1);
    }

    /// @notice Claim `packs * 10,000 WYRE` for exactly `packs * 1 AVAX` (+ caller gas). Repeatable.
    function claimPacks(uint256 packs) external payable nonReentrant whenNotPaused {
        _executeClaim(msg.sender, packs);
    }

    function _executeClaim(address buyer, uint256 packs) internal {
        if (packs == 0) revert InvalidPacks();
        uint256 requiredAvax = packs * PRICE_PER_CLAIM;
        if (msg.value != requiredAvax) revert ExactAvaxRequired();

        uint256 wyreOut = packs * WYRE_PER_CLAIM;
        if (WYRE.balanceOf(address(this)) < wyreOut) revert InsufficientVaultWyre();

        totalClaims += packs;
        totalWyreClaimed += wyreOut;
        totalAvaxRaised += requiredAvax;
        claimsByAddress[buyer] += packs;

        bool ok = WYRE.transfer(buyer, wyreOut);
        if (!ok) revert TokenTransferFailed();

        emit WyreClaimed(buyer, packs, wyreOut, requiredAvax);
    }

    /// @notice Admin sweeps all collected AVAX directly to the current admin address.
    function sweepAVAX() external onlyAdmin nonReentrant {
        uint256 bal = address(this).balance;
        if (bal == 0) revert ZeroAmount();
        _sendAvax(payable(admin), bal);
    }

    /// @notice Admin withdraws all collected AVAX to a chosen recipient address.
    function withdrawAllAVAX(address payable to) external onlyAdmin nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        uint256 bal = address(this).balance;
        if (bal == 0) revert ZeroAmount();
        _sendAvax(to, bal);
    }

    /// @notice Admin withdraws a specific AVAX amount to a chosen recipient address.
    function withdrawAVAX(address payable to, uint256 amount) external onlyAdmin nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (amount > address(this).balance) revert InsufficientAvaxBalance();
        _sendAvax(to, amount);
    }

    function _sendAvax(address payable to, uint256 amount) internal {
        (bool sent, ) = to.call{value: amount}("");
        if (!sent) revert AvaxTransferFailed();
        emit AvaxWithdrawn(to, amount);
    }

    /// @notice Admin can pause or resume claims (never affects WYRE transfers elsewhere).
    function setPaused(bool _paused) external onlyAdmin {
        paused = _paused;
        emit PausedSet(_paused);
    }

    /// @notice Step 1 of 2-step admin transfer. New admin must call acceptAdmin().
    function transferAdmin(address newAdmin) external onlyAdmin {
        if (newAdmin == address(0)) revert ZeroAddress();
        pendingAdmin = newAdmin;
        emit AdminTransferStarted(admin, newAdmin);
    }

    /// @notice Cancel a pending admin transfer before acceptance.
    function cancelAdminTransfer() external onlyAdmin {
        address oldPending = pendingAdmin;
        pendingAdmin = address(0);
        emit AdminTransferCanceled(admin, oldPending);
    }

    /// @notice Step 2 of 2-step admin transfer. Callable only by pendingAdmin.
    function acceptAdmin() external {
        if (msg.sender != pendingAdmin) revert OnlyPendingAdmin();
        address prev = admin;
        admin = pendingAdmin;
        pendingAdmin = address(0);
        emit AdminTransferred(prev, admin);
    }

    /// @notice Rescue accidental non-WYRE ERC-20 tokens sent to this vault.
    ///         The WYRE claim pool itself is permanently protected and cannot be withdrawn.
    function rescueForeignToken(address token, address to, uint256 amount) external onlyAdmin nonReentrant {
        if (token == address(WYRE)) revert CannotWithdrawWyrePool();
        if (token == address(0) || to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        bool ok = IERC20Minimal(token).transfer(to, amount);
        if (!ok) revert TokenTransferFailed();
        emit ForeignTokenRescued(token, to, amount);
    }

    /// @notice Reject plain AVAX sends so users cannot accidentally send non-1-AVAX amounts.
    receive() external payable {
        revert UseClaimFunction();
    }

    fallback() external payable {
        revert UseClaimFunction();
    }

    // --- Read helpers for wyresup.com/wyrenet UI ---

    function remainingWyre() external view returns (uint256) {
        return WYRE.balanceOf(address(this));
    }

    function remainingClaims() external view returns (uint256) {
        return WYRE.balanceOf(address(this)) / WYRE_PER_CLAIM;
    }

    function avaxBalance() external view returns (uint256) {
        return address(this).balance;
    }

    function getVaultStatus()
        external
        view
        returns (
            uint256 _remainingWyre,
            uint256 _remainingClaims,
            uint256 _totalClaims,
            uint256 _totalWyreClaimed,
            uint256 _totalAvaxRaised,
            uint256 _avaxBalance,
            bool _paused,
            address _admin
        )
    {
        uint256 bal = WYRE.balanceOf(address(this));
        return (
            bal,
            bal / WYRE_PER_CLAIM,
            totalClaims,
            totalWyreClaimed,
            totalAvaxRaised,
            address(this).balance,
            paused,
            admin
        );
    }
}
