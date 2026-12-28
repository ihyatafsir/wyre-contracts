'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');
const { createVM, runTx } = require('@ethereumjs/vm');
const { createCustomCommon, Mainnet, Hardfork } = require('@ethereumjs/common');
const { createLegacyTx } = require('@ethereumjs/tx');
const { createBlock } = require('@ethereumjs/block');
const { createAddressFromString, createZeroAddress, createAccount, hexToBytes, bytesToHex } = require('@ethereumjs/util');

const CHAIN_ID = 43114;

function loadArtifact(name) {
  return JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'artifacts', `${name}.json`), 'utf8')
  );
}

function makeWallet(seedHex) {
  const pkBytes = hexToBytes(seedHex);
  const w = new ethers.Wallet(seedHex);
  return {
    wallet: w,
    address: w.address,
    ethAddr: createAddressFromString(w.address),
    pkBytes,
    nonce: 0n
  };
}

class LocalEvmHarness {
  constructor() {
    this.common = createCustomCommon({ chainId: CHAIN_ID }, Mainnet, {
      hardfork: Hardfork.Paris
    });
    this.vm = null;
    this.blockTimestamp = BigInt(Math.floor(Date.now() / 1000));
  }

  async init(accounts) {
    this.vm = await createVM({ common: this.common });
    for (const acc of accounts) {
      await this.vm.stateManager.putAccount(
        acc.ethAddr,
        createAccount({ nonce: 0n, balance: ethers.parseEther('10000') })
      );
    }
  }

  async getEthBalance(addrStr) {
    const acc = await this.vm.stateManager.getAccount(createAddressFromString(addrStr));
    return acc ? acc.balance : 0n;
  }

  async sendTx(signer, { to = null, data = '0x', value = 0n, gasLimit = 5_000_000n }) {
    const txData = {
      nonce: signer.nonce,
      gasPrice: 20_000_000_000n, // 20 nAVAX (matches live Avalanche C-Chain)
      gasLimit,
      value,
      data: hexToBytes(data)
    };
    if (to) txData.to = createAddressFromString(to);

    const tx = createLegacyTx(txData, { common: this.common }).sign(signer.pkBytes);
    const block = createBlock({
      header: {
        number: 100n,
        timestamp: this.blockTimestamp,
        gasLimit: 15_000_000n,
        baseFeePerGas: 20_000_000_000n,
        coinbase: createZeroAddress()
      }
    }, { common: this.common });

    const result = await runTx(this.vm, {
      tx,
      block,
      skipBlockGasLimitValidation: true
    });
    signer.nonce += 1n;
    return result;
  }

  async deploy(signer, artifact, constructorArgs = []) {
    const iface = new ethers.Interface(artifact.abi);
    const encodedArgs = constructorArgs.length
      ? iface.encodeDeploy(constructorArgs).slice(2)
      : '';
    const data = artifact.bytecode + encodedArgs;
    const res = await this.sendTx(signer, { data });
    if (res.execResult.exceptionError) {
      throw new Error(`Deploy ${artifact.contractName} reverted: ${res.execResult.exceptionError.error}`);
    }
    const addr = ethers.getAddress(res.createdAddress.toString());
    return { address: addr, iface, gasUsed: res.totalGasSpent };
  }

  async call(contract, fnName, args = [], fromAddr = ethers.ZeroAddress) {
    const data = contract.iface.encodeFunctionData(fnName, args);
    const res = await this.vm.evm.runCall({
      to: createAddressFromString(contract.address),
      caller: createAddressFromString(fromAddr),
      data: hexToBytes(data),
      gasLimit: 3_000_000n,
      block: createBlock({
        header: {
          number: 100n,
          timestamp: this.blockTimestamp,
          gasLimit: 15_000_000n,
          baseFeePerGas: 20_000_000_000n,
          coinbase: createZeroAddress()
        }
      }, { common: this.common })
    });
    if (res.execResult.exceptionError) {
      throw new Error(`Static call ${fnName} reverted`);
    }
    const decoded = contract.iface.decodeFunctionResult(fnName, bytesToHex(res.execResult.returnValue));
    return decoded.length === 1 ? decoded[0] : decoded;
  }

  async exec(signer, contract, fnName, args = [], value = 0n) {
    const data = contract.iface.encodeFunctionData(fnName, args);
    const res = await this.sendTx(signer, { to: contract.address, data, value });
    if (res.execResult.exceptionError) {
      const rawRet = bytesToHex(res.execResult.returnValue);
      let errName = res.execResult.exceptionError.error;
      try {
        const parsed = contract.iface.parseError(rawRet);
        if (parsed) errName = parsed.name;
      } catch {}
      const err = new Error(`Tx ${fnName} reverted: ${errName}`);
      err.revertName = errName;
      throw err;
    }
    return res;
  }

  async expectRevert(signer, contract, fnName, args, value, expectedError) {
    let failed = false;
    try {
      await this.exec(signer, contract, fnName, args, value);
    } catch (e) {
      failed = true;
      if (expectedError) {
        assert.strictEqual(
          e.revertName,
          expectedError,
          `Expected revert ${expectedError}, got ${e.revertName} (${e.message})`
        );
      }
    }
    assert.strictEqual(failed, true, `Expected ${fnName} to revert with ${expectedError}`);
  }
}

async function runTests() {
  const deployer = makeWallet('0x' + '11'.repeat(32));
  const buyer1 = makeWallet('0x' + '22'.repeat(32));
  const buyer2 = makeWallet('0x' + '33'.repeat(32));
  const newAdmin = makeWallet('0x' + '44'.repeat(32));
  const foundationWallet = makeWallet('0x' + '55'.repeat(32));
  const treasury = makeWallet('0x' + '66'.repeat(32));

  const evm = new LocalEvmHarness();
  await evm.init([deployer, buyer1, buyer2, newAdmin, foundationWallet, treasury]);

  const tokenArt = loadArtifact('WyreToken');
  const vaultArt = loadArtifact('WyreClaimVault');
  const reserveArt = loadArtifact('WyreFoundationReserve');

  console.log('--- 1. Deploy Contracts & Initial 60 / 30 / 10 Distribution ---');
  const wyre = await evm.deploy(deployer, tokenArt, [deployer.address]);
  const vault = await evm.deploy(deployer, vaultArt, [wyre.address, deployer.address]);
  const reserve = await evm.deploy(deployer, reserveArt, [wyre.address, deployer.address]);

  const CLAIM_POOL = ethers.parseUnits('600000000', 18);
  const FOUNDATION_POOL = ethers.parseUnits('300000000', 18);
  const DEPLOYER_POOL = ethers.parseUnits('100000000', 18);
  const TOTAL_SUPPLY = ethers.parseUnits('1000000000', 18);

  const fundVaultTx = await evm.exec(deployer, wyre, 'transfer', [vault.address, CLAIM_POOL]);
  const fundReserveTx = await evm.exec(deployer, wyre, 'transfer', [reserve.address, FOUNDATION_POOL]);

  const totalDeployGasWithReserve =
    wyre.gasUsed + vault.gasUsed + reserve.gasUsed + fundVaultTx.totalGasSpent + fundReserveTx.totalGasSpent;
  const totalDeployGasDirect =
    wyre.gasUsed + vault.gasUsed + fundVaultTx.totalGasSpent + fundReserveTx.totalGasSpent;

  console.log(`  WyreToken deploy gas:             ${wyre.gasUsed}`);
  console.log(`  WyreClaimVault deploy gas:        ${vault.gasUsed}`);
  console.log(`  WyreFoundationReserve deploy gas: ${reserve.gasUsed}`);
  console.log(`  Fund 60% -> Vault gas:            ${fundVaultTx.totalGasSpent}`);
  console.log(`  Fund 30% -> Reserve gas:          ${fundReserveTx.totalGasSpent}`);
  console.log(`  TOTAL GAS (3 contracts + 2 xfer): ${totalDeployGasWithReserve} -> ${(Number(totalDeployGasWithReserve) * 20 / 1e9).toFixed(6)} AVAX @ 20 nAVAX`);
  console.log(`  TOTAL GAS (2 contracts + 2 xfer): ${totalDeployGasDirect} -> ${(Number(totalDeployGasDirect) * 20 / 1e9).toFixed(6)} AVAX @ 20 nAVAX`);

  assert.strictEqual(await evm.call(wyre, 'name'), 'WyreNet');
  assert.strictEqual(await evm.call(wyre, 'symbol'), 'WYRE');
  assert.strictEqual(await evm.call(wyre, 'decimals'), 18n);
  assert.strictEqual(await evm.call(wyre, 'totalSupply'), TOTAL_SUPPLY);
  assert.strictEqual(await evm.call(wyre, 'balanceOf', [vault.address]), CLAIM_POOL);
  assert.strictEqual(await evm.call(wyre, 'balanceOf', [reserve.address]), FOUNDATION_POOL);
  assert.strictEqual(await evm.call(wyre, 'balanceOf', [deployer.address]), DEPLOYER_POOL);
  assert.strictEqual(await evm.call(vault, 'remainingClaims'), 60000n);
  console.log('  ✓ Exact 1,000,000,000 WYRE supply & 60% / 30% / 10% distribution verified');

  console.log('\n--- 2. Paid Claims (1 AVAX -> 10,000 WYRE, Repeatable & Multi-Pack) ---');
  const claim1Res = await evm.exec(buyer1, vault, 'claim', [], ethers.parseEther('1'));
  console.log(`  Single claim() gas used by buyer: ${claim1Res.totalGasSpent} (~${(Number(claim1Res.totalGasSpent) * 20 / 1e9).toFixed(6)} AVAX gas)`);
  assert.strictEqual(await evm.call(wyre, 'balanceOf', [buyer1.address]), ethers.parseUnits('10000', 18));

  // Same address claims again (1 pack) and then 3 packs in 1 tx
  await evm.exec(buyer1, vault, 'claim', [], ethers.parseEther('1'));
  const claim3Res = await evm.exec(buyer1, vault, 'claimPacks', [3n], ethers.parseEther('3'));
  console.log(`  claimPacks(3) gas used by buyer:  ${claim3Res.totalGasSpent}`);
  assert.strictEqual(await evm.call(wyre, 'balanceOf', [buyer1.address]), ethers.parseUnits('50000', 18));
  assert.strictEqual(await evm.call(vault, 'claimsByAddress', [buyer1.address]), 5n);
  assert.strictEqual(await evm.call(vault, 'totalClaims'), 5n);
  assert.strictEqual(await evm.call(vault, 'totalWyreClaimed'), ethers.parseUnits('50000', 18));
  assert.strictEqual(await evm.call(vault, 'totalAvaxRaised'), ethers.parseEther('5'));
  assert.strictEqual(await evm.call(vault, 'avaxBalance'), ethers.parseEther('5'));
  assert.strictEqual(await evm.call(vault, 'remainingClaims'), 59995n);
  console.log('  ✓ Repeatable claims & claimPacks(N) from same address verified');

  console.log('\n--- 3. Invalid Payment & Plain Receive Reverts ---');
  await evm.expectRevert(buyer2, vault, 'claim', [], ethers.parseEther('0.5'), 'ExactAvaxRequired');
  await evm.expectRevert(buyer2, vault, 'claim', [], ethers.parseEther('2'), 'ExactAvaxRequired');
  await evm.expectRevert(buyer2, vault, 'claim', [], 0n, 'ExactAvaxRequired');
  await evm.expectRevert(buyer2, vault, 'claimPacks', [0n], 0n, 'InvalidPacks');
  await evm.expectRevert(buyer2, vault, 'claimPacks', [2n], ethers.parseEther('1'), 'ExactAvaxRequired');

  // Plain AVAX send directly to contract must revert
  const plainSend = await evm.sendTx(buyer2, { to: vault.address, value: ethers.parseEther('1') });
  assert.ok(plainSend.execResult.exceptionError, 'Plain AVAX send must revert');
  console.log('  ✓ Wrong amounts & accidental direct AVAX sends safely rejected');

  console.log('\n--- 4. Admin AVAX Sweep, Pause, WYRE Pool Protection & 2-Step Admin Transfer ---');
  await evm.expectRevert(buyer1, vault, 'sweepAVAX', [], 0n, 'OnlyAdmin');
  await evm.expectRevert(buyer1, vault, 'withdrawAVAX', [buyer1.address, ethers.parseEther('1')], 0n, 'OnlyAdmin');
  await evm.expectRevert(buyer1, vault, 'setPaused', [true], 0n, 'OnlyAdmin');
  await evm.expectRevert(buyer1, vault, 'transferAdmin', [buyer1.address], 0n, 'OnlyAdmin');

  // Admin cannot withdraw the WYRE claim pool via rescueForeignToken
  await evm.expectRevert(deployer, vault, 'rescueForeignToken', [wyre.address, deployer.address, 1n], 0n, 'CannotWithdrawWyrePool');

  // Partial withdrawAVAX to treasury
  const treasBefore = await evm.getEthBalance(treasury.address);
  await evm.exec(deployer, vault, 'withdrawAVAX', [treasury.address, ethers.parseEther('2')]);
  assert.strictEqual((await evm.getEthBalance(treasury.address)) - treasBefore, ethers.parseEther('2'));
  assert.strictEqual(await evm.call(vault, 'avaxBalance'), ethers.parseEther('3'));

  // Pause & unpause
  await evm.exec(deployer, vault, 'setPaused', [true]);
  await evm.expectRevert(buyer2, vault, 'claim', [], ethers.parseEther('1'), 'VaultPaused');
  await evm.exec(deployer, vault, 'setPaused', [false]);
  await evm.exec(buyer2, vault, 'claim', [], ethers.parseEther('1'));
  assert.strictEqual(await evm.call(vault, 'avaxBalance'), ethers.parseEther('4'));

  // 2-step admin transfer + cancel test
  await evm.exec(deployer, vault, 'transferAdmin', [buyer1.address]);
  await evm.exec(deployer, vault, 'cancelAdminTransfer');
  await evm.expectRevert(buyer1, vault, 'acceptAdmin', [], 0n, 'OnlyPendingAdmin');

  await evm.exec(deployer, vault, 'transferAdmin', [newAdmin.address]);
  await evm.expectRevert(buyer2, vault, 'acceptAdmin', [], 0n, 'OnlyPendingAdmin');
  await evm.exec(newAdmin, vault, 'acceptAdmin');
  assert.strictEqual(await evm.call(vault, 'admin'), newAdmin.address);

  // Old admin is revoked; new admin sweeps remaining 4 AVAX
  await evm.expectRevert(deployer, vault, 'sweepAVAX', [], 0n, 'OnlyAdmin');
  const newAdminBefore = await evm.getEthBalance(newAdmin.address);
  const sweepRes = await evm.exec(newAdmin, vault, 'sweepAVAX');
  const newAdminAfter = await evm.getEthBalance(newAdmin.address);
  const gasPaid = sweepRes.totalGasSpent * 20_000_000_000n;
  assert.strictEqual(newAdminAfter - newAdminBefore + gasPaid, ethers.parseEther('4'));
  assert.strictEqual(await evm.call(vault, 'avaxBalance'), 0n);

  // Rescue foreign ERC-20 token works while WYRE remains protected
  const foreignToken = await evm.deploy(deployer, tokenArt, [deployer.address]);
  await evm.exec(deployer, foreignToken, 'transfer', [vault.address, ethers.parseUnits('123', 18)]);
  await evm.exec(newAdmin, vault, 'rescueForeignToken', [foreignToken.address, treasury.address, ethers.parseUnits('123', 18)]);
  assert.strictEqual(await evm.call(foreignToken, 'balanceOf', [treasury.address]), ethers.parseUnits('123', 18));
  console.log('  ✓ Admin AVAX sweep, pause/unpause, WYRE pool lock, foreign rescue & 2-step transferAdmin verified');

  console.log('\n--- 5. WyreToken Burn & EIP-2612 Gasless Permit ---');
  await evm.exec(buyer1, wyre, 'burn', [ethers.parseUnits('1000', 18)]);
  assert.strictEqual(await evm.call(wyre, 'balanceOf', [buyer1.address]), ethers.parseUnits('49000', 18));
  assert.strictEqual(await evm.call(wyre, 'totalSupply'), TOTAL_SUPPLY - ethers.parseUnits('1000', 18));

  const deadline = evm.blockTimestamp + 3600n;
  const permitValue = ethers.parseUnits('5000', 18);
  const sig = await buyer1.wallet.signTypedData(
    {
      name: 'WyreNet',
      version: '1',
      chainId: CHAIN_ID,
      verifyingContract: wyre.address
    },
    {
      Permit: [
        { name: 'owner', type: 'address' },
        { name: 'spender', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' }
      ]
    },
    {
      owner: buyer1.address,
      spender: buyer2.address,
      value: permitValue,
      nonce: 0n,
      deadline
    }
  );
  const split = ethers.Signature.from(sig);
  await evm.exec(buyer2, wyre, 'permit', [
    buyer1.address,
    buyer2.address,
    permitValue,
    deadline,
    split.v,
    split.r,
    split.s
  ]);
  assert.strictEqual(await evm.call(wyre, 'allowance', [buyer1.address, buyer2.address]), permitValue);
  // Replay must revert
  await evm.expectRevert(
    buyer2,
    wyre,
    'permit',
    [buyer1.address, buyer2.address, permitValue, deadline, split.v, split.r, split.s],
    0n,
    'InvalidSignature'
  );
  console.log('  ✓ Burn and EIP-2612 permit (+ replay protection) verified');

  console.log('\n--- 6. WyreFoundationReserve (30% Escrow) ---');
  await evm.expectRevert(buyer1, reserve, 'releaseToFoundation', [foundationWallet.address], 0n, 'OnlyAdmin');
  await evm.exec(deployer, reserve, 'releaseToFoundation', [foundationWallet.address]);
  assert.strictEqual(await evm.call(wyre, 'balanceOf', [foundationWallet.address]), FOUNDATION_POOL);
  assert.strictEqual(await evm.call(reserve, 'reserveBalance'), 0n);
  assert.strictEqual(await evm.call(reserve, 'releasedTo'), foundationWallet.address);
  await evm.expectRevert(deployer, reserve, 'releaseToFoundation', [foundationWallet.address], 0n, 'NothingToRelease');
  console.log('  ✓ 30% Foundation Reserve escrow release & one-time lock verified');

  console.log('\nALL TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
