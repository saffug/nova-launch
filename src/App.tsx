import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AmmoraV4LaunchCurveClient,
  classifyAmmoraV4ExactInputFill,
  AMMORA_FEE_POLICY_VERSION,
  ammoraLaunchFactoryV4Abi,
  ammoraLaunchPoolV4Abi,
  buildCreateAmmoraV4Launch,
  getAmmoraV4ConfigAtBlock,
  giwaSepoliaAutoRouteDeployment,
  parseAmmoraV4LaunchCreatedReceipt,
  verifyAmmoraV4CoreAtBlock,
} from "@ammora-protocol/sdk";
import {
  createPublicClient, createWalletClient, custom, defineChain, encodeFunctionData,
  erc20Abi, formatEther, formatUnits, http, parseUnits, zeroAddress,
  type Address, type Hex, type PublicClient, type WalletClient,
} from "viem";

declare global {
  interface Window { ethereum?: { request(args: { method: string; params?: unknown[] }): Promise<unknown> } }
}

const deployment = giwaSepoliaAutoRouteDeployment;
const chain = defineChain({
  id: deployment.chain.id,
  name: deployment.chain.name,
  nativeCurrency: deployment.chain.nativeCurrency,
  rpcUrls: { default: { http: [...deployment.chain.rpcUrls] } },
  ...(deployment.chain.blockExplorerUrl ? { blockExplorers: { default: { name: "GIWA Explorer", url: deployment.chain.blockExplorerUrl } } } : {}),
});
const launch = deployment.contracts.launch;
const FEE_PRESETS = [1, 1.5, 2] as const;
type FeeChoice = "1" | "1.5" | "2" | "custom";
type TradeDirection = "buy" | "sell";
type Preview = {
  title: string; to: Address; data: Hex; value: bigint; gas: bigint; gasPrice: bigint;
  details: string[]; kind: "create" | "approve" | "trade" | "graduate";
};
const short = (v?: string) => v ? v.slice(0, 6) + "…" + v.slice(-4) : "—";
const fmt = (v: bigint, decimals = 18, places = 6) => {
  const n = Number(formatUnits(v, decimals));
  return Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: places }) : formatUnits(v, decimals);
};
const addressOk = (v: string): v is Address => /^0x[0-9a-fA-F]{40}$/.test(v);
const hashLink = (hash: string) => `${deployment.chain.blockExplorerUrl}/tx/${hash}`;

export default function App() {
  const [account, setAccount] = useState<Address | null>(null);
  const [wallet, setWallet] = useState<WalletClient | null>(null);
  const [publicClient, setPublicClient] = useState<PublicClient | null>(null);
  const [networkOk, setNetworkOk] = useState(false);
  const [notice, setNotice] = useState("Connect a wallet to start. This app is preview-first.");
  const [busy, setBusy] = useState(false);
  const [configId, setConfigId] = useState("1");
  const [configInfo, setConfigInfo] = useState<any>(null);
  const [tokenName, setTokenName] = useState("");
  const [tokenSymbol, setTokenSymbol] = useState("");
  const [metadataURI, setMetadataURI] = useState("");
  const [tokenDecimals, setTokenDecimals] = useState("9");
  const [curve, setCurve] = useState("");
  const [token, setToken] = useState("");
  const [tradeDirection, setTradeDirection] = useState<TradeDirection>("buy");
  const [tradeAmount, setTradeAmount] = useState("");
  const [slippage, setSlippage] = useState("1");
  const [tradePreview, setTradePreview] = useState<any>(null);
  const [marketState, setMarketState] = useState<any>(null);
  const [pending, setPending] = useState<Preview | null>(null);
  const [lastHash, setLastHash] = useState("");
  const preferredOwnerFeePercent = 1.5;
  const [graduation, setGraduation] = useState<any>(null);

  const connect = useCallback(async () => {
    if (!window.ethereum) { setNotice("No injected wallet found. Install MetaMask or another EVM wallet."); return; }
    setBusy(true);
    try {
      await window.ethereum.request({ method: "eth_requestAccounts" });
      try {
        await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x164ce" }] });
      } catch (e: any) {
        if (e?.code !== 4902) throw e;
        await window.ethereum.request({ method: "wallet_addEthereumChain", params: [{
          chainId: "0x164ce", chainName: deployment.chain.name,
          nativeCurrency: deployment.chain.nativeCurrency,
          rpcUrls: [...deployment.chain.rpcUrls],
          ...(deployment.chain.blockExplorerUrl ? { blockExplorerUrls: [deployment.chain.blockExplorerUrl] } : {})
        }] });
      }
      const wc = createWalletClient({ chain, transport: custom(window.ethereum as any) });
      const [address] = await wc.getAddresses();
      const pc = createPublicClient({ chain, transport: http(deployment.chain.rpcUrls[0]) });
      const actual = await pc.getChainId();
      if (actual !== 91342) throw new Error(`RPC chain mismatch: ${actual}`);
      setAccount(address); setWallet(wc); setPublicClient(pc); setNetworkOk(true);
      setNotice("Connected to GIWA Sepolia. No transaction has been sent.");
    } catch (e: any) { setNotice(e?.shortMessage || e?.message || "Wallet connection failed."); }
    finally { setBusy(false); }
  }, []);

  useEffect(() => {
    if (!window.ethereum) return;
    const onAccounts = (value: string[]) => { if (!value?.length) { setAccount(null); setWallet(null); setNetworkOk(false); } else setAccount(value[0] as Address); };
    const onChain = () => { setNetworkOk(false); setNotice("Network changed. Reconnect to verify GIWA Sepolia."); };
    (window.ethereum as any).on?.("accountsChanged", onAccounts);
    (window.ethereum as any).on?.("chainChanged", onChain);
    return () => { (window.ethereum as any).removeListener?.("accountsChanged", onAccounts); (window.ethereum as any).removeListener?.("chainChanged", onChain); };
  }, []);

  const snapshot = useCallback(async () => {
    if (!publicClient) throw new Error("Connect wallet first");
    const blockNumber = await publicClient.getBlockNumber();
    await verifyAmmoraV4CoreAtBlock(publicClient, {
      configRegistry: launch.configRegistry, launchFactory: launch.factory,
      graduationAdapter: launch.graduationAdapter, feePolicy: launch.feePolicy
    }, blockNumber);
    return blockNumber;
  }, [publicClient]);

  const loadConfig = useCallback(async () => {
    if (!publicClient || !/^\d+$/.test(configId)) return;
    setBusy(true);
    try {
      const block = await snapshot();
      const cfg = await getAmmoraV4ConfigAtBlock(publicClient, launch.configRegistry, BigInt(configId), block);
      if (!cfg.enabled) throw new Error("This Config is disabled and cannot create new launches.");
      setConfigInfo(cfg);
      setTokenDecimals(String(cfg.config.tokenDecimals));
      setNotice(`Config #${configId} loaded and verified at block ${block.toString()}.`);
    } catch (e: any) { setConfigInfo(null); setNotice(e?.shortMessage || e?.message || "Config read failed."); }
    finally { setBusy(false); }
  }, [publicClient, configId, snapshot]);

  const makePreview = useCallback(async (draft: Omit<Preview, "gas" | "gasPrice">) => {
    if (!publicClient || !account) throw new Error("Wallet is not connected");
    const [gas, gasPrice] = await Promise.all([
      publicClient.estimateGas({ account, to: draft.to, data: draft.data, value: draft.value }),
      publicClient.getGasPrice()
    ]);
    await publicClient.call({ account, to: draft.to, data: draft.data, value: draft.value });
    setPending({ ...draft, gas, gasPrice });
    setNotice("Transaction simulated successfully. Review the plan below; nothing has been signed or sent.");
  }, [publicClient, account]);

  const previewCreate = useCallback(async () => {
    if (!account || !publicClient || !configInfo) throw new Error("Connect wallet and load a valid Config first");
    if (!tokenName.trim() || !/^[A-Za-z0-9]{2,12}$/.test(tokenSymbol.trim()) || !metadataURI.trim()) throw new Error("Enter a token name, a 2–12 character ticker, and a metadata URI.");
    const decimals = Number(tokenDecimals);
    if (decimals !== configInfo.config.tokenDecimals) throw new Error("Token decimals must match the immutable Config.");
    const tx = buildCreateAmmoraV4Launch({
      name: tokenName.trim(), symbol: tokenSymbol.trim(), metadataURI: metadataURI.trim(),
      creatorMetadataURI: metadataURI.trim(), tokenDecimals: decimals
    }, BigInt(configId), configInfo.config.poolCreationFee);
    await makePreview({
      title: "Create token and bonding curve", to: launch.factory, data: tx.data,
      value: tx.value ?? 0n, kind: "create",
      details: [`Config #${configId} · ${configInfo.config.tokenDecimals} decimals`,
        `Factory: ${launch.factory}`, `Creation fee: ${fmt(tx.value ?? 0n)} ETH`,
        `Creator: ${account}`, `Metadata: ${metadataURI.trim()}`]
    });
  }, [account, publicClient, configInfo, tokenName, tokenSymbol, metadataURI, tokenDecimals, configId, makePreview]);

  const previewTrade = useCallback(async () => {
    if (!publicClient || !account || !addressOk(curve)) throw new Error("Enter a valid curve address and connect wallet.");
    const block = await snapshot();
    const sdk = new AmmoraV4LaunchCurveClient(publicClient, curve, { launchFactory: launch.factory, feePolicy: launch.feePolicy });
    const state = await sdk.getStateAtBlock(block);
    const registeredToken = await publicClient.readContract({
      address: launch.factory, abi: ammoraLaunchFactoryV4Abi, functionName: "tokenForCurve", args: [curve], blockNumber: block
    });
    if (registeredToken === zeroAddress || registeredToken.toLowerCase() !== state.baseToken.toLowerCase()
      || state.feePolicy.toLowerCase() !== launch.feePolicy.toLowerCase()
      || state.feePolicyVersion !== AMMORA_FEE_POLICY_VERSION) throw new Error("Curve is not registered to the selected pinned V4 deployment.");
    if (state.status !== 1) throw new Error(`Curve is not active (status ${state.status}). Check Graduation below.`);
    const isSell = tradeDirection === "sell";
    const decimals = isSell ? Number(tokenDecimals || 9) : Number(configInfo?.config?.quoteTokenDecimals ?? 18);
    const amountIn = parseUnits(tradeAmount, decimals);
    if (amountIn <= 0n) throw new Error("Enter an amount greater than zero.");
    const baseForQuote = isSell;
    const quote = await sdk.quoteExactInputAtBlock(amountIn, baseForQuote, block);
    const fill = classifyAmmoraV4ExactInputFill(quote, baseForQuote);
    if (fill.kind === "terminal-dust") throw new Error("This amount returns zero at the curve boundary. No transaction was prepared.");
    if (fill.kind !== "full") throw new Error(`Unexpected fill kind: ${fill.kind}. Use a separate graduation-boundary workflow.`);
    const minimum = quote.amountOut * BigInt(10000 - Math.round(Number(slippage) * 100)) / 10000n;
    if (minimum <= 0n) throw new Error("Minimum output rounds to zero.");
    const tokenIn = isSell ? state.baseToken : state.quoteToken;
    const tokenOut = isSell ? state.quoteToken : state.baseToken;
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 20 * 60);
    const data = encodeFunctionData({ abi: ammoraLaunchPoolV4Abi, functionName: "swapExactInput",
      args: [amountIn, minimum, baseForQuote, fill.allowPartialFill, account, deadline] });
    const approvalData = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [curve, amountIn] });
    const [gas, approvalGas, gasPrice] = await Promise.all([
      publicClient.estimateGas({ account, to: curve, data }),
      publicClient.estimateGas({ account, to: tokenIn, data: approvalData }),
      publicClient.getGasPrice()
    ]);
    await publicClient.call({ account, to: curve, data });
    setMarketState(state); setTradePreview({ block, quote, fill, amountIn, minimum, tokenIn, tokenOut, data, approvalData, gas, approvalGas, gasPrice, deadline, decimals });
    setPending(null);
    setNotice("Trade quote and swap simulation ready. Review token approval and swap separately.");
  }, [publicClient, account, curve, tradeDirection, tradeAmount, tokenDecimals, configInfo, slippage, snapshot]);

  const previewApproval = useCallback(() => {
    if (!tradePreview) return;
    setPending({
      title: "Approve exact token input",
      to: tradePreview.tokenIn,
      data: tradePreview.approvalData,
      value: 0n,
      gas: BigInt(tradePreview.approvalGas),
      gasPrice: BigInt(tradePreview.gasPrice),
      kind: "approve",
      details: [
        `Token: ${tradePreview.tokenIn}`,
        `Spender (curve): ${curve}`,
        `Exact allowance: ${tradePreview.amountIn.toString()} base units`,
        "This approval does not execute a buy or sell. The swap will require a new quote and a separate review."
      ]
    });
  }, [tradePreview, curve]);

  const previewGraduation = useCallback(async () => {
    if (!publicClient || !account || !addressOk(curve)) throw new Error("Enter a valid curve address first.");
    const block = await snapshot();
    const sdk = new AmmoraV4LaunchCurveClient(publicClient, curve, { launchFactory: launch.factory, feePolicy: launch.feePolicy });
    const state = await sdk.getStateAtBlock(block);
    setGraduation(state);
    if (state.status === 3) { setNotice(`Already graduated. Canonical pool: ${state.canonicalPool}`); return; }
    if (state.status !== 2) { setNotice(state.status === 1 ? "Curve is active; graduation threshold has not been reached." : `Curve status: ${state.status}`); return; }
    const plan = await sdk.planMigrateAtBlock(block);
    await makePreview({ title: "Graduate launch to its configured liquidity pool", to: plan.transaction.to as Address,
      data: plan.transaction.data as Hex, value: 0n, kind: "graduate",
      details: [`Curve: ${curve}`, `Snapshot block: ${block}`, "Migration is a separate transaction from the final bonding-curve buy.", "Destination and liquidity are determined by the immutable Config."] });
  }, [publicClient, account, curve, snapshot, makePreview]);

  const confirmPreview = useCallback(async () => {
    if (!wallet || !publicClient || !account || !pending) return;
    setBusy(true);
    try {
      const current = await publicClient.getChainId();
      if (current !== 91342) throw new Error("Wallet is not on GIWA Sepolia.");
      const hash = await wallet.sendTransaction({ account, chain, to: pending.to, data: pending.data, value: pending.value });
      setLastHash(hash); setNotice(`Submitted: ${hash}. Waiting for receipt…`);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("Transaction reverted.");
      if (pending.kind === "create") {
        const created = parseAmmoraV4LaunchCreatedReceipt(receipt, launch.factory);
        setToken(created.token); setCurve(created.curve);
        setNotice(`Token created: ${created.token}. Bonding curve: ${created.curve}.`);
        setPending(null);
      } else if (pending.kind === "graduate") {
        setNotice(`Graduation confirmed in block ${receipt.blockNumber.toString()}. Refresh market status to verify the canonical pool.`);
        setPending(null);
        await previewGraduation();
      } else if (pending.kind === "approve") {
        if (!tradePreview) throw new Error("Approval confirmed, but the trade details are missing. Re-enter the trade and quote again.");
        const [freshBlock, allowance] = await Promise.all([
          publicClient.getBlockNumber(),
          publicClient.readContract({ address: tradePreview.tokenIn, abi: erc20Abi, functionName: "allowance", args: [account, curve as Address] })
        ]);
        if (allowance < tradePreview.amountIn) throw new Error("Approval confirmed, but allowance is insufficient. Re-quote before continuing.");
        const sdk = new AmmoraV4LaunchCurveClient(publicClient, curve as Address, { launchFactory: launch.factory, feePolicy: launch.feePolicy });
        const freshState = await sdk.getStateAtBlock(freshBlock);
        if (freshState.status !== 1 || freshState.feePolicy.toLowerCase() !== launch.feePolicy.toLowerCase()
          || freshState.feePolicyVersion !== AMMORA_FEE_POLICY_VERSION) throw new Error("Curve or fee policy changed after approval. Stop and inspect the market again.");
        const baseForQuote = tradeDirection === "sell";
        const freshQuote = await sdk.quoteExactInputAtBlock(tradePreview.amountIn, baseForQuote, freshBlock);
        const freshFill = classifyAmmoraV4ExactInputFill(freshQuote, baseForQuote);
        if (freshFill.kind !== "full") throw new Error(`Fresh quote is ${freshFill.kind}; do not swap. Start a new quote.`);
        const freshMinimum = freshQuote.amountOut * BigInt(10000 - Math.round(Number(slippage) * 100)) / 10000n;
        if (freshMinimum <= 0n) throw new Error("Fresh minimum output rounds to zero. Start a new quote.");
        const freshDeadline = BigInt(Math.floor(Date.now() / 1000) + 20 * 60);
        const freshData = encodeFunctionData({ abi: ammoraLaunchPoolV4Abi, functionName: "swapExactInput",
          args: [tradePreview.amountIn, freshMinimum, baseForQuote, freshFill.allowPartialFill, account, freshDeadline] });
        const [freshGas, freshGasPrice] = await Promise.all([
          publicClient.estimateGas({ account, to: curve as Address, data: freshData }),
          publicClient.getGasPrice()
        ]);
        await publicClient.call({ account, to: curve as Address, data: freshData });
        setTradePreview({ ...tradePreview, block: freshBlock, quote: freshQuote, fill: freshFill, minimum: freshMinimum, data: freshData, gas: freshGas, gasPrice: freshGasPrice, deadline: freshDeadline });
        setPending({
          title: "Swap using refreshed quote",
          to: curve as Address,
          data: freshData,
          value: 0n,
          gas: freshGas,
          gasPrice: freshGasPrice,
          kind: "trade",
          details: [
            `Fresh quote block: ${freshBlock.toString()}`,
            `Input amount: ${tradePreview.amountIn.toString()} base units`,
            `Minimum output: ${freshMinimum.toString()} base units`,
            "The approval is confirmed. This is a separate swap transaction and requires your review and signature."
          ]
        });
        setNotice("Approval confirmed. A fresh swap quote is ready. Review the separate swap preview before signing.");
      } else if (pending.kind === "trade") {
        setNotice(`Swap confirmed in block ${receipt.blockNumber.toString()}.`);
        setTradePreview(null);
        setPending(null);
      }
    } catch (e: any) { setNotice(e?.shortMessage || e?.message || "Transaction failed."); }
    finally { setBusy(false); }
  }, [wallet, publicClient, account, pending, previewGraduation]);

  const configuredTradeFeePercent = configInfo ? configInfo.config.cliffFeeBps / 100 : null;
  const gasCost = pending ? pending.gas * pending.gasPrice : 0n;

  return <div className="shell">
    <header className="topbar">
      <a className="brand" href="#"><span className="brandmark">G</span><span>GIWA <b>PUMP</b></span></a>
      <div className="network"><span className={networkOk ? "dot live" : "dot"} />GIWA SEPOLIA <small>91342</small></div>
      <button className="connect" onClick={connect} disabled={busy}>{account ? short(account) : "Connect wallet"}</button>
    </header>
    <main>
      <section className="hero">
        <div><div className="eyebrow">AMMORA · GIWA SEPOLIA</div><h1>Launch ideas.<br/><em>Trade the curve.</em></h1>
          <p>Permissionless token launches powered by Ammora V4. Testnet only — review every transaction before signing.</p>
          <div className="hero-pills"><span>CHAIN 91342</span><span>SDK 0.4.4</span><span>PREVIEW FIRST</span></div></div>
        <div className="hero-art"><div className="orb orb-a"/><div className="orb orb-b"/><div className="orbit-label">GIWA<br/>PUMP</div></div>
      </section>

      <section className="grid two">
        <article className="panel">
          <div className="panel-head"><div><span className="eyebrow">01 / CONFIGURATION</span><h2>Launch a token</h2></div><span className="tag">CREATE</span></div>
          <p className="muted">Choose a registered, enabled Ammora V4 Config. Its immutable policy controls supply, curve, fees and graduation.</p>
          <div className="field-row"><label>Config ID<input value={configId} onChange={e=>setConfigId(e.target.value)} inputMode="numeric"/></label><button className="secondary" onClick={()=>loadConfig().catch(e=>setNotice(e.message))} disabled={!networkOk||busy}>Load Config</button></div>
          {configInfo && <div className="config-summary"><b>Config #{configId} verified</b><span>Supply {fmt(configInfo.config.totalSupply, Number(configInfo.config.tokenDecimals))} · {configInfo.config.tokenDecimals} decimals</span><span>Config owner {short(configInfo.identity.owner)}</span><span>Partner recipient {short(configInfo.identity.feeClaimer)}</span><span>Configured initial trade fee {configInfo.config.cliffFeeBps} bps</span></div>}
          <div className="field"><label>Token name<input placeholder="e.g. GIWA PUMP" value={tokenName} onChange={e=>setTokenName(e.target.value)}/></label></div>
          <div className="field-row"><label>Symbol<input placeholder="PUMP" maxLength={12} value={tokenSymbol} onChange={e=>setTokenSymbol(e.target.value.toUpperCase())}/></label><label>Decimals<input value={tokenDecimals} readOnly/></label></div>
          <div className="field"><label>Metadata URI<input placeholder="ipfs://… or https://…" value={metadataURI} onChange={e=>setMetadataURI(e.target.value)}/></label></div>
          <button className="primary full" onClick={()=>previewCreate().catch(e=>setNotice(e.message))} disabled={!networkOk||!configInfo||busy}>Preview token creation <span>↗</span></button>
          {token && <div className="result"><b>Latest token</b><code>{token}</code><small>Curve: {curve}</small></div>}
        </article>

        <article className="panel">
          <div className="panel-head"><div><span className="eyebrow">02 / MARKET</span><h2>Bonding curve</h2></div><span className="tag purple">TRADE</span></div>
          <p className="muted">Quote against a verified GIWA PUMP V4 curve. Buys spend the configured quote asset; sells spend the launch token.</p>
          <div className="field"><label>Curve address<input placeholder="0x…" value={curve} onChange={e=>setCurve(e.target.value)}/></label></div>
          <div className="segmented"><button className={tradeDirection==="buy"?"selected":""} onClick={()=>setTradeDirection("buy")}>Buy</button><button className={tradeDirection==="sell"?"selected":""} onClick={()=>setTradeDirection("sell")}>Sell</button></div>
          <div className="field-row"><label>Amount<input placeholder="0.0" value={tradeAmount} onChange={e=>setTradeAmount(e.target.value)} inputMode="decimal"/></label><label>Slippage %<select value={slippage} onChange={e=>setSlippage(e.target.value)}><option value="0.5">0.5%</option><option value="1">1%</option><option value="2">2%</option><option value="3">3%</option></select></label></div>
          <button className="primary full" onClick={()=>previewTrade().catch(e=>setNotice(e.message))} disabled={!networkOk||busy}>Get quote & preview <span>↗</span></button>
          {tradePreview && <div className="quote">
            <div className="quote-line"><span>Expected output</span><b>{fmt(tradePreview.quote.amountOut, tradeDirection==="sell" ? 18 : Number(configInfo?.config?.tokenDecimals ?? 9))} tokens/quote</b></div>
            <div className="quote-line"><span>Minimum received</span><b>{fmt(tradePreview.minimum, tradeDirection==="sell" ? 18 : Number(configInfo?.config?.tokenDecimals ?? 9))}</b></div>
            <div className="quote-line"><span>Input token</span><code>{short(tradePreview.tokenIn)}</code></div>
            <div className="quote-line"><span>Quote block</span><b>{tradePreview.block.toString()}</b></div>
            <div className="quote-line"><span>Estimated approval fee</span><b>{fmt(BigInt(tradePreview.approvalGas) * BigInt(tradePreview.gasPrice))} ETH</b></div><div className="quote-line"><span>Estimated swap fee</span><b>{fmt(BigInt(tradePreview.gas) * BigInt(tradePreview.gasPrice))} ETH</b></div><div className="quote-line"><span>Combined estimated network fees</span><b>{fmt((BigInt(tradePreview.approvalGas) + BigInt(tradePreview.gas)) * BigInt(tradePreview.gasPrice))} ETH</b></div>
            <p className="warning">The figures above are estimates for two separate wallet transactions. Clicking below explicitly requests the exact-input approval first; after it confirms, re-quote the market and separately review the swap before signing it.</p>
            <button className="primary full" onClick={previewApproval} disabled={busy}>Review exact approval</button>
          </div>}
        </article>
      </section>

      <section className="grid two lower">
        <article className="panel">
          <div className="panel-head"><div><span className="eyebrow">03 / GRADUATION</span><h2>Curve lifecycle</h2></div><span className="tag">V4</span></div>
          <p className="muted">Graduation happens when the configured curve target is met. The final buy and migration are distinct steps.</p>
          <button className="secondary full" onClick={()=>previewGraduation().catch(e=>setNotice(e.message))} disabled={!networkOk||!curve||busy}>Refresh status & migration preview</button>
          {graduation && <div className="config-summary"><b>{graduation.status===1?"Active":graduation.status===2?"Ready to migrate":graduation.status===3?"Graduated":"Unknown state"}</b><span>Base token {short(graduation.baseToken)}</span><span>Quote token {short(graduation.quoteToken)}</span><span>Quote reserve {graduation.quoteReserve?.toString?.() ?? "—"}</span><span>Canonical pool {graduation.canonicalPool===zeroAddress?"Not created":graduation.canonicalPool}</span></div>}
        </article>
        <article className="panel">
          <div className="panel-head"><div><span className="eyebrow">04 / OPERATOR</span><h2>Owner fee preference</h2></div><span className="tag purple">POLICY</span></div>
          <p className="muted">Builder preference only. The immutable on-chain Config remains authoritative; this selector never rewrites its fee schedule.</p>
          <div className="fee-note"><b>Preferred owner fee: ${preferredOwnerFeePercent}%</b><span>This is a launchpad preference, not an Ammora protocol fee field. The approved GIWA Config schema does not expose an owner-fee preset selector, so this preference is not added to transaction calldata.</span><span>Supported on-chain fee for the loaded Config: ${configuredTradeFeePercent===null?"Load a Config to inspect":configuredTradeFeePercent+"% initial curve fee"} (cliffFeeBps: ${configInfo?.config?.cliffFeeBps ?? "—"} bps).</span><span>To use different supported launch terms, select another registered Config ID and load it. No unsupported fee is silently applied.</span></div>
        </article>
      </section>

      <section className="statusbar"><span className={networkOk?"dot live":"dot"}/><div><b>{notice}</b>{lastHash && <a href={hashLink(lastHash)} target="_blank" rel="noreferrer">View latest transaction ↗</a>}</div></section>

      {pending && <div className="modal-backdrop"><div className="modal">
        <div className="panel-head"><div><span className="eyebrow">FINAL REVIEW</span><h2>{pending.title}</h2></div><button className="close" onClick={()=>setPending(null)}>×</button></div>
        <p className="muted">This is the exact transaction prepared for your connected wallet. Nothing is sent until you explicitly confirm below.</p>
        <div className="review-list"><div><span>Network</span><b>GIWA Sepolia · 91342</b></div><div><span>To</span><code>{pending.to}</code></div><div><span>Value</span><b>{fmt(pending.value)} ETH</b></div><div><span>Estimated gas</span><b>{pending.gas.toString()} units</b></div><div><span>Expected network fee</span><b>{fmt(gasCost)} ETH</b></div>{pending.details.map((d,i)=><div key={i}><span>Detail</span><b>{d}</b></div>)}</div>
        <p className="warning">Gas is an estimate and may change. The wallet will show the final request. Verify the destination and amounts before signing.</p>
        <div className="actions"><button className="secondary" onClick={()=>setPending(null)} disabled={busy}>Cancel</button><button className="primary" onClick={confirmPreview} disabled={busy}>{busy?"Waiting…":"I reviewed — request wallet signature"}</button></div>
      </div></div>}
      <footer>GIWA PUMP · Built with Ammora SDK 0.4.4 · GIWA Sepolia testnet only</footer>
    </main>
  </div>;
}