// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "forge-std/Script.sol";
import {ReferralSplitter} from "../src/ReferralSplitter.sol";
import {SwapFeeRouterAdmin} from "../src/SwapFeeRouterAdmin.sol";
import {TegridyStaking} from "../src/TegridyStaking.sol";

interface ISwapFeeRouterRepoint {
    function referralSplitter() external view returns (address);
    function revenueDistributor() external view returns (address);
    function recoverCallerCredit() external;
    function paused() external view returns (bool);
}

/// @title  ExecuteStakingRelease1Repoint — the re-point of the staking release, 48 hours after the deploy
/// @notice Points the live SwapFeeRouter at the new ReferralSplitter that
///         `DeployStakingRelease1.s.sol` proposed. Nothing else on the router moves: its fee
///         share (`revenueDistributor()`) stays with the treasury Safe, as it has since
///         2026-11-28, and this script refuses to run, or to finish, if it does not.
///         Before the switch, it empties the OLD splitter of the two small balances it holds
///         for us (read 2026-10-14):
///           - 0.0000006 ETH treasury share  -> Treasury Safe (`withdrawTreasuryFees`, owner)
///           - 0.0000024 ETH router credit   -> back into the router's fee pot
///             (`SwapFeeRouter.recoverCallerCredit`, permissionless)
///         so nothing of ours is left behind in a contract the router no longer calls.
///         Old referrers are owed nothing (`totalPendingETH` was 0).
///
/// @dev    Needs the new splitter's address (printed by the deploy) as an env var:
///             NEW_REFERRAL_SPLITTER
///         Window: from the ready time printed by the deploy until 7 days after it. After that
///         the proposal expires, and the owner must cancel it and propose again (another 48h).
///
///         forge script script/ExecuteStakingRelease1Repoint.s.sol --rpc-url mainnet \
///           --sender 0x14898258122C0740106391E6e8E4F17F3b6d456E --interactive --broadcast --slow
contract ExecuteStakingRelease1RepointScript is Script {
    address constant OWNER = 0x14898258122C0740106391E6e8E4F17F3b6d456E;
    address constant TREASURY = 0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d; // Safe
    address constant OLD_REF_SPLITTER = 0x6B3442dAcB62d40BA39fCe9b3CDa350FEa6f7e4c;
    address constant SWAP_FEE_ROUTER = 0x6d5791A660e79175F74C6D639584C98422d5956E;
    address constant SWAP_FEE_ROUTER_ADMIN = 0xa517A1cEfd961c0DDE8155a0Fa870aEE5bb0D060;

    function run() external {
        require(block.chainid == 1, "MAINNET_ONLY");
        address newSplitter = vm.envAddress("NEW_REFERRAL_SPLITTER");

        SwapFeeRouterAdmin sfra = SwapFeeRouterAdmin(SWAP_FEE_ROUTER_ADMIN);
        ISwapFeeRouterRepoint router = ISwapFeeRouterRepoint(SWAP_FEE_ROUTER);

        // The proposal must be exactly the one the deploy made, and the new splitter must belong
        // to the 75% stack, so a typo in an env var cannot point the router somewhere else.
        require(router.revenueDistributor() == TREASURY, "router's fee share no longer goes to the treasury Safe");
        require(sfra.pendingReferralSplitter() == newSplitter, "queued splitter != NEW_REFERRAL_SPLITTER");
        address newStaking = address(ReferralSplitter(payable(newSplitter)).stakingContract());
        require(ReferralSplitter(payable(newSplitter)).treasury() == TREASURY, "new splitter's treasury is not the Safe");
        require(TegridyStaking(newStaking).EARLY_WITHDRAWAL_PENALTY_BPS() == 7500, "not the 75% staking");
        require(TegridyStaking(newStaking).owner() == OWNER, "new staking not owned by the owner");
        require(ReferralSplitter(payable(newSplitter)).approvedCallers(SWAP_FEE_ROUTER), "new splitter does not accept the router");
        uint256 readyAt = sfra.referralSplitterChangeTime();
        require(readyAt != 0 && block.timestamp >= readyAt, "48h not over yet");
        require(block.timestamp <= readyAt + 7 days, "proposal expired: cancel and propose again");

        ReferralSplitter oldSplitter = ReferralSplitter(payable(OLD_REF_SPLITTER));
        uint256 treasuryShare = oldSplitter.accumulatedTreasuryETH();
        uint256 routerCredit = oldSplitter.callerCredit(SWAP_FEE_ROUTER);

        vm.startBroadcast();
        require(msg.sender == OWNER, "sender must be the owner 0x14898258122C0740106391E6e8E4F17F3b6d456E");
        if (treasuryShare > 0) oldSplitter.withdrawTreasuryFees();
        if (routerCredit > 0 && !router.paused()) router.recoverCallerCredit();
        sfra.executeReferralSplitterChange();
        vm.stopBroadcast();

        require(router.referralSplitter() == newSplitter, "router splitter not switched");
        require(router.revenueDistributor() == TREASURY, "router's fee share moved off the treasury Safe");
        require(oldSplitter.accumulatedTreasuryETH() == 0, "old splitter still holds the treasury share");
        console2.log("router.referralSplitter   ->", newSplitter);
        console2.log("router.revenueDistributor  (unchanged, the treasury Safe):", TREASURY);
        console2.log("old splitter treasury share sent to Treasury Safe (wei):", treasuryShare);
        console2.log("old splitter router credit left (wei):", oldSplitter.callerCredit(SWAP_FEE_ROUTER));
    }
}
