# WyreNet (WYRE) — Avalanche C-Chain Smart Contracts

Verified Solidity (`0.8.24`, `paris`, optimizer `200` runs) contracts for **WyreNet (`WYRE`)** on Avalanche C-Chain (`43114`), supporting the WyreNet P2P E2EE mesh messenger (HD video/voice calls, encrypted rooms & DMs, self-custodial vault) at [https://wyresup.com/wyrenet](https://wyresup.com/wyrenet).

## Live Verified Contracts (Avalanche C-Chain `43114`)

| Contract | Address | Explorer |
| :--- | :--- | :--- |
| **WyreToken (`WYRE`)** | `0x3a40AD971021b6bAa96B19B003f592ec21985F91` | [Snowtrace Verified](https://snowtrace.io/token/0x3a40AD971021b6bAa96B19B003f592ec21985F91) / Sourcify `exact_match` |
| **WyreClaimVault** | `0x5b4ed03aDf9B9d7271f8ae3936B3D544696B548a` | [Snowtrace Verified](https://snowtrace.io/address/0x5b4ed03aDf9B9d7271f8ae3936B3D544696B548a) / Sourcify `exact_match` |
| **Pharaoh V3 Pool (`WYRE/WAVAX` 1%)** | `0xFB1b289aB8C879A1eB60dEc298ad662b5525D8C5` | [DexScreener](https://dexscreener.com/avalanche/0xfb1b289ab8c879a1eb60dec298ad662b5525d8c5) • [Pharaoh DEX](https://www.phar.gg/trade?inputCurrency=AVAX&outputCurrency=0x3a40AD971021b6bAa96B19B003f592ec21985F91) |

## Key Properties
- **Fixed Supply:** `1,000,000,000 WYRE` (`18` decimals) minted once in constructor. No owner, no mint function, no transfer taxes, no pause switch, no blacklist. Includes `burn()` and EIP-2612 `permit()`.
- **Initial Distribution:**
  - `60.0%` (`600,000,000 WYRE`) — locked in `WyreClaimVault` (`1 AVAX + gas = 10,000 WYRE`, repeatable, open-ended; WYRE claim pool cannot be withdrawn by admin).
  - `12.5%` (`125,000,000 WYRE`) — `0x6283184a580ec470fed64f75a20edfe4917f9ffe`
  - `12.5%` (`125,000,000 WYRE`) — `0x76bdb80a6d0bc70912491be97b38625f76de0fc5`
  - `5.0%` (`50,000,000 WYRE`) — Pharaoh Exchange V3 `WYRE/WAVAX` 1% pool (`1.10 WAVAX` paired); all 3 LP NFTs (`#712496`, `#712497`, `#712501`) permanently burned to `0x000000000000000000000000000000000000dEaD`.
  - `10.0%` (`100,000,000 WYRE`) — deployer/development reserve.

## Links
- Token Overview: https://wyresup.com/wyre
- WyreNet Web App: https://wyresup.com/wyrenet
- Android App (Google Play): https://play.google.com/store/apps/details?id=com.wyrenet.mesh
- Direct Signed APKs: https://wyresup.com/download
- X (Twitter): https://x.com/wyrenet
- Contact: info@wyresup.com
