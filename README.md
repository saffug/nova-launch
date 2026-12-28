# GIWA PUMP

A preview-first token launchpad for GIWA Sepolia (chain ID 91342), built with the Ammora TypeScript SDK.

## Requirements

- Node.js 20+ (Node 22 or 24 recommended)
- MetaMask or another injected EVM wallet
- GIWA Sepolia test ETH for gas
- A registered and enabled Ammora V4 Config ID
- Token metadata hosted at an IPFS or HTTPS URI

## Install

```bash
npm install
npm install --save-exact @ammora-protocol/sdk@0.4.4
npm run dev
```

For a clean install, the SDK is pinned exactly in package.json. The requested SDK dependency is not a floating range.

## Testnet walkthrough

1. Open the app and connect an injected wallet. It requests GIWA Sepolia (91342) and checks the RPC chain.
2. Fund the wallet with GIWA Sepolia test ETH for gas.
3. Enter a registered, enabled V4 Config ID and click **Load Config**. The app reads it from the pinned SDK deployment and verifies the GIWA V4 core at a block snapshot.
4. Enter token name, symbol and metadata URI. Click **Preview token creation**. Review the factory, Config, creation fee and estimated gas. The app simulates the exact transaction.
5. Only after reviewing, click **I reviewed — request wallet signature**. Confirm in your wallet. The receipt is parsed for the actual token and curve addresses.
6. Paste a curve address, choose Buy or Sell and enter an amount. Click **Get quote & preview**. The app verifies the curve against the pinned factory and fee policy, quotes at a block, checks terminal-dust conditions, calculates minimum output and simulates the swap.
7. Review the exact ERC-20 approval and swap. The app first requests an exact-input allowance and waits for its receipt; it then rechecks the curve before asking the wallet to sign the swap. If the state changes, it stops and asks you to quote again.
8. Click **Refresh status & migration preview** to inspect lifecycle status. A status of Ready to migrate creates a separate migration preview. Migration is never bundled into a trade.

## Safety and scope

- All writes are preview-first. Token creation and migration require a second explicit confirmation.
- ERC-20 approval is separate and exact-input only. A successful approval is not treated as a successful swap.
- Quotes and previews are block-scoped. A trade is rechecked after approval; changed state requires a fresh quote.
- The app never requests or stores a private key.
- The owner-fee selector is a Builder preference only. It does not rewrite the immutable Config or change protocol/trading fees. The actual fee schedule and recipients are read from the on-chain Config.
- Only the GIWA Sepolia auto-route V4 deployment catalog is selected. Do not use this testnet app with real funds.
- A final bonding-curve buy and migration are distinct operations. This UI previews migration only when the curve reports Ready to migrate; it does not synthesize a final buy.
- Expected network fee is an estimate. The wallet displays the final transaction request and gas details.

## Build

```bash
npm run typecheck
npm run build
npm run preview
```

## References

- [Ammora launchpad guide](https://docs.ammora.org/guides/launchpad)
- [SDK quickstart](https://docs.ammora.org/guides/sdk-quickstart)
- [Ammora SDK 0.4.4](https://www.npmjs.com/package/@ammora-protocol/sdk)
- [GIWA Sepolia faucet](https://faucet.giwa.io)
