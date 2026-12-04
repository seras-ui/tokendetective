// TokenDetective — an autonomous investigation agent for Solana tokens.
// Zero dependencies: Node built-in fetch only. Shared by server.js, the
// Vercel handlers in api/, and the Netlify Functions in netlify/functions/.
//
// The agent runs an ordered investigation plan. Later steps are added
// CONDITIONALLY, based on what earlier steps found — the branching rules
// live in the "Deep dives" section of runInvestigation() and are listed in
// the README. Every number in every finding comes from a live CoinGecko
// response or a Solana RPC read; a step whose data source failed reports
// "could not check" (status: info) instead of inventing data.
'use strict';

const CG_KEY = process.env.COINGECKO_API_KEY || '';
const CG_BASE_RAW = (process.env.COINGECKO_API_BASE || 'https://api.coingecko.com').replace(/\/+$/, '');
// CoinGecko serves the onchain API under /api/v3; the bare host answers 301
// redirects that some fetch clients do not follow with the API-key header,
// so normalize the base to the canonical /api/v3 form.
const CG_BASE = CG_BASE_RAW.endsWith('/api/v3') ? CG_BASE_RAW : `${CG_BASE_RAW}/api/v3`;
const CG_KEY_HEADER = process.env.COINGECKO_KEY_HEADER || 'x-cg-pro-api-key';
const SOLANA_RPC = 'https://api.mainnet-beta.solana.com';

const CACHE = new Map(); // address -> { at, payload }
const CACHE_MS = 60 * 1000;

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';

// Branching thresholds (also documented in the README).
const HOLDER_DEEP_DIVE_TOP10 = 40; // % held by top 10 wallets
const LIQUIDITY_DEEP_DIVE_USD = 50000; // total liquidity below this
const PRICE_DROP_DEEP_DIVE_PCT = -10; // 24h change below this

function isValidAddress(addr) {
  return typeof addr === 'string' && BASE58_RE.test(addr);
}

async function fetchJson(url, options = {}, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    if (res.status === 429) {
      const err = new Error('rate limited');
      err.code = 429;
      throw err;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

function cgHeaders() {
  return CG_KEY ? { [CG_KEY_HEADER]: CG_KEY, accept: 'application/json' } : { accept: 'application/json' };
}

// ---------------------------------------------------------------------------
// Formatting helpers (findings are written for beginners, in plain English)
// ---------------------------------------------------------------------------

function fmtPrice(n) {
  if (n == null || !isFinite(n)) return 'unknown';
  if (n >= 1) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  if (n >= 0.01) return '$' + n.toFixed(4);
  return '$' + n.toPrecision(3);
}

function fmtMoney(n) {
  if (n == null || !isFinite(n)) return 'unknown';
  if (n === 0) return '$0';
  if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (Math.abs(n) >= 1000) return '$' + Math.round(n).toLocaleString('en-US');
  return '$' + n.toFixed(2);
}

function fmtPct(n, digits = 1) {
  if (n == null || !isFinite(n)) return 'unknown';
  return n.toFixed(digits) + '%';
}

function fmtSignedPct(n) {
  if (n == null || !isFinite(n)) return 'unknown';
  return (n >= 0 ? '+' : '') + n.toFixed(1) + '%';
}

function fmtAge(isoDate) {
  if (!isoDate) return null;
  const ms = Date.now() - new Date(isoDate).getTime();
  if (Number.isNaN(ms) || ms < 0) return null;
  const days = ms / 86400000;
  if (days >= 2) return `about ${Math.floor(days)} days`;
  if (days >= 1) return 'about a day';
  const hours = ms / 3600000;
  if (hours >= 1) return `about ${Math.floor(hours)} hours`;
  return 'less than an hour';
}

function fmtSupply(supplyRaw, decimals) {
  if (supplyRaw == null || decimals == null) return null;
  const human = Number(supplyRaw) / Math.pow(10, decimals);
  if (!isFinite(human)) return null;
  if (human >= 1000) return Math.round(human).toLocaleString('en-US');
  return String(human);
}

function shortAddr(a) {
  return a && a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

// ---------------------------------------------------------------------------
// Data fetchers — each returns plain data or throws; the engine degrades.
// ---------------------------------------------------------------------------

// Solana RPC: mint account info (mint/freeze authority, supply, decimals).
async function fetchMintInfo(address) {
  const body = {
    jsonrpc: '2.0',
    id: 1,
    method: 'getAccountInfo',
    params: [address, { encoding: 'jsonParsed' }],
  };
  const data = await fetchJson(SOLANA_RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const value = data && data.result && data.result.value;
  if (!value) {
    const err = new Error('account not found on Solana');
    err.notFound = true;
    throw err;
  }
  const parsed = value.data && value.data.parsed;
  if (!parsed || parsed.type !== 'mint' || !parsed.info) {
    const err = new Error('account is not a token mint');
    err.notMint = true;
    throw err;
  }
  return parsed.info; // { mintAuthority, freezeAuthority, supply, decimals, isInitialized }
}

// CoinGecko price + 24h change (works with or without a key).
async function fetchPublicPrice(address) {
  const url =
    `${CG_BASE}/simple/token_price/solana` +
    `?contract_addresses=${encodeURIComponent(address)}&vs_currencies=usd&include_24hr_change=true`;
  const data = await fetchJson(url, { headers: cgHeaders() });
  const entry = data && data[address];
  if (!entry) return null;
  return {
    usd: typeof entry.usd === 'number' ? entry.usd : null,
    change24h: typeof entry.usd_24h_change === 'number' ? entry.usd_24h_change : null,
  };
}

// CoinGecko onchain token profile (key required).
async function fetchOnchainToken(address) {
  const url = `${CG_BASE}/onchain/networks/solana/tokens/${encodeURIComponent(address)}`;
  const data = await fetchJson(url, { headers: cgHeaders() });
  const attrs = data && data.data && data.data.attributes;
  if (!attrs) return null;
  return {
    name: attrs.name || null,
    symbol: attrs.symbol || null,
    priceUsd: attrs.price_usd != null ? Number(attrs.price_usd) : null,
    fdvUsd: attrs.fdv_usd != null ? Number(attrs.fdv_usd) : null,
    totalReserveUsd: attrs.total_reserve_in_usd != null ? Number(attrs.total_reserve_in_usd) : null,
    volume24h: attrs.volume_usd && attrs.volume_usd.h24 != null ? Number(attrs.volume_usd.h24) : null,
  };
}

// CoinGecko pools for a token (key required), sorted by reserve, biggest first.
async function fetchTopPools(address) {
  const url = `${CG_BASE}/onchain/networks/solana/tokens/${encodeURIComponent(address)}/pools?page=1`;
  const data = await fetchJson(url, { headers: cgHeaders() });
  const list = (data && data.data) || [];
  return list
    .map((p) => ({
      address: p.attributes && p.attributes.address,
      name: p.attributes && p.attributes.name,
      createdAt: p.attributes && p.attributes.pool_created_at,
      reserveUsd:
        p.attributes && p.attributes.reserve_in_usd != null ? Number(p.attributes.reserve_in_usd) : null,
      change24h:
        p.attributes && p.attributes.price_change_percentage && p.attributes.price_change_percentage.h24 != null
          ? Number(p.attributes.price_change_percentage.h24)
          : null,
    }))
    .sort((a, b) => (b.reserveUsd || 0) - (a.reserveUsd || 0));
}

// CoinGecko top holders (key required). The endpoint returns exactly 10.
async function fetchTopHolders(address) {
  const url = `${CG_BASE}/onchain/networks/solana/tokens/${encodeURIComponent(address)}/top_holders`;
  const data = await fetchJson(url, { headers: cgHeaders() });
  const holders = (data && data.data && data.data.attributes && data.data.attributes.holders) || [];
  return holders.map((h) => ({
    address: h.address,
    percentage: h.percentage != null ? Number(h.percentage) : null,
  }));
}

// CoinGecko recent trades for one pool (key required).
async function fetchPoolTrades(poolAddress) {
  const url = `${CG_BASE}/onchain/networks/solana/pools/${encodeURIComponent(poolAddress)}/trades?page=1`;
  const data = await fetchJson(url, { headers: cgHeaders() });
  const list = (data && data.data) || [];
  return list.map((t) => ({
    kind: t.attributes && t.attributes.kind,
    volumeUsd: t.attributes && t.attributes.volume_in_usd != null ? Number(t.attributes.volume_in_usd) : 0,
    at: t.attributes && t.attributes.block_timestamp,
  }));
}

// The base token of a current fresh Solana pool (for the "surprise me" flow).
async function fetchFreshMint() {
  const url = `${CG_BASE}/onchain/networks/solana/new_pools?page=1`;
  const data = await fetchJson(url, { headers: cgHeaders() });
  const list = (data && data.data) || [];
  for (const p of list) {
    const rel = p.relationships && p.relationships.base_token && p.relationships.base_token.data;
    const id = rel && rel.id;
    if (typeof id !== 'string' || !id.startsWith('solana_')) continue;
    const mint = id.slice('solana_'.length);
    if (mint === SOL_MINT || mint === USDC_MINT || mint === USDT_MINT) continue;
    if (isValidAddress(mint)) return mint;
  }
  return null;
}

// ---------------------------------------------------------------------------
// The investigation engine
// ---------------------------------------------------------------------------

async function runInvestigation(address, opts = {}) {
  let fresh = false;
  if (opts.fresh) {
    if (!CG_KEY) {
      const err = new Error(
        'Surprise mode needs the full edition of the agent (a CoinGecko API key), because it reads CoinGecko’s newest-pool list. Paste a token address instead, or try the BONK example.'
      );
      err.httpStatus = 400;
      throw err;
    }
    const mint = await fetchFreshMint().catch(() => null);
    if (!mint) {
      const err = new Error('The agent could not fetch a fresh pool token from CoinGecko right now. Try again in a minute.');
      err.httpStatus = 502;
      throw err;
    }
    address = mint;
    fresh = true;
  }

  const hit = CACHE.get(address);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return { ...hit.payload, cached: true };
  }

  const steps = [];
  const unverified = []; // human-readable names of things the agent could not check
  const ctx = {
    onchain: null,
    priceUsd: null,
    change24h: null,
    mint: null,
    authorityActive: false,
    pools: null,
    totalLiquidity: null,
    topPool: null,
    topPoolShare: null,
    holders: null,
    top10: null,
    top1: null,
    tradesSample: null,
  };

  // -- Step 1: Identify the token -------------------------------------------
  {
    const [onchainRes, priceRes] = await Promise.allSettled([
      CG_KEY ? fetchOnchainToken(address) : Promise.resolve(null),
      fetchPublicPrice(address),
    ]);
    if (onchainRes.status === 'fulfilled' && onchainRes.value) ctx.onchain = onchainRes.value;
    const pub = priceRes.status === 'fulfilled' ? priceRes.value : null;
    if (pub) {
      ctx.priceUsd = pub.usd;
      ctx.change24h = pub.change24h;
    }
    if (ctx.onchain && ctx.onchain.priceUsd != null && ctx.priceUsd == null) {
      ctx.priceUsd = ctx.onchain.priceUsd;
    }

    if (ctx.onchain) {
      const o = ctx.onchain;
      steps.push({
        id: 'identify',
        title: 'Identify the token',
        tool: 'CoinGecko onchain token info',
        finding:
          `This is ${o.name || 'an unnamed token'}${o.symbol ? ` (${o.symbol})` : ''}. ` +
          `It trades at about ${fmtPrice(ctx.priceUsd)}` +
          (ctx.change24h != null ? `, ${fmtSignedPct(ctx.change24h)} in the last 24 hours` : '') +
          `. Its fully diluted value (what all tokens together would be worth at this price) is about ${fmtMoney(o.fdvUsd)}` +
          (o.volume24h != null ? `, and about ${fmtMoney(o.volume24h)} of it changed hands in the last 24 hours` : '') +
          `.`,
        meaning: 'Every investigation starts with an identity card: what the token is, and what the market currently says it is worth.',
        status: 'ok',
      });
    } else if (ctx.priceUsd != null) {
      steps.push({
        id: 'identify',
        title: 'Identify the token',
        tool: 'CoinGecko price feed',
        finding:
          `The agent could not load this token's full market profile` +
          (CG_KEY ? '' : ' (that needs the full edition with a CoinGecko API key)') +
          `, but the token does trade: about ${fmtPrice(ctx.priceUsd)}` +
          (ctx.change24h != null ? `, ${fmtSignedPct(ctx.change24h)} in the last 24 hours` : '') +
          `. Its name and market value are unverified.`,
        meaning: 'A token with no proper market profile is harder to research — the agent continues with what can be verified on-chain.',
        status: 'info',
      });
      unverified.push('the token’s name and market value');
    } else {
      steps.push({
        id: 'identify',
        title: 'Identify the token',
        tool: 'CoinGecko onchain token info',
        finding:
          'The agent could not find any market data for this token on CoinGecko. It may be too new, untraded, or the data service is having a bad moment.',
        meaning: 'No market data means no price to trust — anything bought here would be a leap in the dark.',
        status: 'info',
      });
      unverified.push('the token’s market data and price');
    }
  }

  // -- Step 2: Read the mint on Solana ---------------------------------------
  {
    let mintErr = null;
    try {
      ctx.mint = await fetchMintInfo(address);
    } catch (e) {
      mintErr = e;
    }
    if (mintErr && (mintErr.notFound || mintErr.notMint)) {
      const err = new Error(
        mintErr.notMint
          ? 'That address is a Solana account, but it is not a token. Paste a token mint address.'
          : 'That address was not found on the Solana blockchain. Check for typos.'
      );
      err.httpStatus = 404;
      throw err;
    }
    if (!ctx.mint) {
      steps.push({
        id: 'mint',
        title: 'Read the mint on Solana',
        tool: 'Solana RPC getAccountInfo',
        finding: 'The agent could not read this token’s settings from the Solana blockchain right now.',
        meaning: 'Without this read, nobody can tell whether the creator kept the power to print tokens or freeze wallets.',
        status: 'info',
      });
      unverified.push('the token’s on-chain settings (printing and freezing powers)');
    } else {
      const m = ctx.mint;
      ctx.authorityActive = !!(m.mintAuthority || m.freezeAuthority);
      const supply = fmtSupply(m.supply, m.decimals);
      if (!ctx.authorityActive) {
        steps.push({
          id: 'mint',
          title: 'Read the mint on Solana',
          tool: 'Solana RPC getAccountInfo',
          finding:
            `The mint is locked down. The print power (mint authority) is switched off, so no new tokens can ever be created, ` +
            `and the freeze power (freeze authority) is switched off, so nobody can freeze tokens in your wallet. ` +
            `Total supply is ${supply != null ? supply : 'unknown'} tokens.`,
          meaning: 'This is the safest setup a token can have: the supply is fixed and your tokens cannot be frozen.',
          status: 'ok',
        });
      } else {
        const powers = [];
        if (m.mintAuthority) powers.push('the print power (mint authority) is still ON — the creator can create new tokens at any time');
        if (m.freezeAuthority) powers.push('the freeze power (freeze authority) is still ON — the creator can freeze tokens in any wallet, stopping you from selling');
        steps.push({
          id: 'mint',
          title: 'Read the mint on Solana',
          tool: 'Solana RPC getAccountInfo',
          finding:
            `Warning: ${powers.join('; and ')}. ` +
            `Total supply right now is ${supply != null ? supply : 'unknown'} tokens, but that can change while the print power is on.`,
          meaning: 'Whoever controls this token kept dangerous powers. This finding leads the case report.',
          status: 'bad',
        });
      }
    }
  }

  // -- Step 3: Inspect liquidity ---------------------------------------------
  {
    let pools = null;
    let poolsFailed = false;
    if (CG_KEY) {
      try {
        pools = await fetchTopPools(address);
      } catch (e) {
        poolsFailed = true;
      }
    }
    if (!CG_KEY || poolsFailed) {
      steps.push({
        id: 'liquidity',
        title: 'Inspect the trading pools',
        tool: 'CoinGecko onchain pools',
        finding: CG_KEY
          ? 'CoinGecko did not return pool data for this token, so the agent could not measure its liquidity.'
          : 'Pool data needs the full edition of the agent (a CoinGecko API key), so liquidity could not be checked in basic mode.',
        meaning: 'Liquidity is the money standing ready to buy your tokens back. Not knowing it is itself a risk.',
        status: 'info',
      });
      unverified.push('how much money is in the trading pools');
    } else if (!pools.length) {
      ctx.pools = [];
      ctx.totalLiquidity = 0;
      steps.push({
        id: 'liquidity',
        title: 'Inspect the trading pools',
        tool: 'CoinGecko onchain pools',
        finding: 'CoinGecko lists no trading pools at all for this token. There may be nowhere to sell it.',
        meaning: 'A token with no pool cannot be traded normally — buying would be easy to regret.',
        status: 'bad',
      });
    } else {
      ctx.pools = pools;
      ctx.topPool = pools[0];
      const sumPools = pools.reduce((s, p) => s + (p.reserveUsd || 0), 0);
      ctx.totalLiquidity =
        ctx.onchain && ctx.onchain.totalReserveUsd != null ? ctx.onchain.totalReserveUsd : sumPools;
      ctx.topPoolShare =
        ctx.totalLiquidity > 0 && ctx.topPool.reserveUsd != null
          ? (ctx.topPool.reserveUsd / ctx.totalLiquidity) * 100
          : null;
      // Fallback 24h change from the main pool if the price feed had none.
      if (ctx.change24h == null && ctx.topPool.change24h != null) ctx.change24h = ctx.topPool.change24h;
      const oldest = pools.reduce(
        (acc, p) => (p.createdAt && (!acc || p.createdAt < acc) ? p.createdAt : acc),
        null
      );
      const age = fmtAge(oldest);
      const total = ctx.totalLiquidity;
      const poolWord = `pool${pools.length === 1 ? '' : 's'}`;
      const topPoolTxt =
        ctx.topPool.reserveUsd != null
          ? `The biggest pool (${ctx.topPool.name || 'unnamed'}) holds ${fmtMoney(ctx.topPool.reserveUsd)} of it` +
            (ctx.topPoolShare != null ? ` (${fmtPct(ctx.topPoolShare)})` : '') +
            `.`
          : `CoinGecko reports no reserve figure for the biggest pool (${ctx.topPool.name || 'unnamed'}).`;
      steps.push({
        id: 'liquidity',
        title: 'Inspect the trading pools',
        tool: 'CoinGecko onchain pools',
        finding:
          `About ${fmtMoney(total)} of liquidity in total across the ${pools.length} ${poolWord} CoinGecko returned. ` +
          topPoolTxt +
          (age ? ` The oldest pool opened ${age} ago.` : ''),
        meaning:
          total < 10000
            ? 'This is a puddle, not a pool. Even a small sell can crash the price, and getting out can be near impossible.'
            : total < 100000
              ? 'The pool is on the small side — fine for tiny trades, shaky for anything bigger.'
              : 'There is a healthy amount of money ready to trade against, which usually makes buying and selling smoother.',
        status: total < 10000 ? 'bad' : total < 100000 ? 'warn' : 'ok',
      });
    }
  }

  // -- Step 4: Analyze holders -------------------------------------------------
  {
    let holders = null;
    let holdersFailed = false;
    if (CG_KEY) {
      try {
        holders = await fetchTopHolders(address);
      } catch (e) {
        holdersFailed = true;
      }
    }
    if (!CG_KEY || holdersFailed || !holders || !holders.length) {
      steps.push({
        id: 'holders',
        title: 'Analyze the biggest holders',
        tool: 'CoinGecko onchain top holders',
        finding: CG_KEY
          ? 'CoinGecko did not return holder data for this token, so the agent could not see who owns it.'
          : 'Holder data needs the full edition of the agent (a CoinGecko API key), so ownership could not be checked in basic mode.',
        meaning: 'If a few wallets own most of a token, they control its price. Not knowing is a gap in the case.',
        status: 'info',
      });
      unverified.push('who owns the token');
    } else {
      ctx.holders = holders;
      ctx.top10 = holders.slice(0, 10).reduce((s, h) => s + (h.percentage || 0), 0);
      ctx.top1 = holders[0] && holders[0].percentage != null ? holders[0].percentage : null;
      const t = ctx.top10;
      steps.push({
        id: 'holders',
        title: 'Analyze the biggest holders',
        tool: 'CoinGecko onchain top holders',
        finding:
          `The 10 biggest wallets together hold ${fmtPct(t)} of all tokens` +
          (ctx.top1 != null ? `. The single biggest wallet holds ${fmtPct(ctx.top1)}` : '') +
          `.`,
        meaning:
          t > 60
            ? 'Ownership is extremely concentrated — a handful of wallets effectively control this token.'
            : t > HOLDER_DEEP_DIVE_TOP10
              ? 'A small group holds a big share. If one of them sells, the price can drop fast.'
              : 'Ownership is reasonably spread out, so no tiny group controls the supply.',
        status: t > 60 ? 'bad' : t > HOLDER_DEEP_DIVE_TOP10 ? 'warn' : 'ok',
      });
    }
  }

  // -- Step 5: Review recent trading activity ----------------------------------
  {
    if (!CG_KEY || !ctx.topPool) {
      steps.push({
        id: 'activity',
        title: 'Review recent trading activity',
        tool: 'CoinGecko onchain pool trades',
        finding: !CG_KEY
          ? 'Trade history needs the full edition of the agent (a CoinGecko API key), so recent trading could not be reviewed in basic mode.'
          : 'There is no main pool to read trades from, so recent trading activity could not be reviewed.',
        meaning: 'Recent trades show whether people are rushing in, rushing out, or neither.',
        status: 'info',
      });
      unverified.push('recent trading activity');
    } else {
      let trades = null;
      try {
        trades = await fetchPoolTrades(ctx.topPool.address);
      } catch (e) {
        trades = null;
      }
      if (!trades || !trades.length) {
        steps.push({
          id: 'activity',
          title: 'Review recent trading activity',
          tool: 'CoinGecko onchain pool trades',
          finding: `CoinGecko returned no recent trades for the main pool (${ctx.topPool.name || 'unnamed'}).`,
          meaning: 'No recent trades usually means a quiet — or dead — market.',
          status: 'info',
        });
        unverified.push('recent trading activity');
      } else {
        const sample = trades.slice(0, 100);
        const buys = sample.filter((t) => t.kind === 'buy');
        const sells = sample.filter((t) => t.kind === 'sell');
        const buyVol = buys.reduce((s, t) => s + (t.volumeUsd || 0), 0);
        const sellVol = sells.reduce((s, t) => s + (t.volumeUsd || 0), 0);
        ctx.tradesSample = {
          count: sample.length,
          buys: buys.length,
          sells: sells.length,
          buyVol,
          sellVol,
          sellShareCount: sample.length ? (sells.length / sample.length) * 100 : null,
          sellShareVol: buyVol + sellVol > 0 ? (sellVol / (buyVol + sellVol)) * 100 : null,
        };
        const s = ctx.tradesSample;
        steps.push({
          id: 'activity',
          title: 'Review recent trading activity',
          tool: 'CoinGecko onchain pool trades',
          finding:
            `In the ${s.count} most recent trades in the main pool (${ctx.topPool.name || 'unnamed'}), ` +
            `${s.buys} were buys (${fmtMoney(buyVol)}) and ${s.sells} were sells (${fmtMoney(sellVol)}).`,
          meaning:
            s.sellShareCount != null && s.sellShareCount > 60
              ? 'Sellers are dominating recent trades — more people are heading for the exit than coming in.'
              : s.sellShareCount != null && s.sellShareCount < 40
                ? 'Buyers are dominating recent trades — interest is coming in, not leaving.'
                : 'Buys and sells are fairly balanced in recent trades — no stampede in either direction.',
          status: s.sellShareCount != null && s.sellShareCount > 60 ? 'warn' : 'ok',
        });
      }
    }
  }

  // -- Deep dives: the agent branches on what it found ------------------------
  // Each deep-dive is added ONLY when its trigger fires, and the step itself
  // records the decision and its reason (the `trigger` field).

  if (ctx.top10 != null && ctx.top10 > HOLDER_DEEP_DIVE_TOP10 && ctx.holders) {
    const top3 = ctx.holders.slice(0, 3).reduce((s, h) => s + (h.percentage || 0), 0);
    steps.push({
      id: 'deep-holder',
      title: 'Deep dive: the biggest holder under the microscope',
      tool: 'CoinGecko onchain top holders',
      deepDive: true,
      trigger: `The top 10 wallets hold ${fmtPct(ctx.top10)} of the supply — more than the agent's ${HOLDER_DEEP_DIVE_TOP10}% tripwire — so it looked closer at the biggest holder.`,
      finding:
        `The biggest wallet alone holds ${fmtPct(ctx.top1)} of all tokens. ` +
        `The top 3 wallets together hold ${fmtPct(top3)}.`,
      meaning:
        'One wallet holding this much can move the price on its own if it sells. Whether that wallet is an exchange, a vesting contract, or a single person cannot be known from public data — only its size is certain.',
      status: ctx.top1 != null && ctx.top1 > 50 ? 'bad' : 'warn',
    });
  }

  if (ctx.totalLiquidity != null && ctx.totalLiquidity < LIQUIDITY_DEEP_DIVE_USD && ctx.pools && ctx.pools.length) {
    const second = ctx.pools[1];
    steps.push({
      id: 'deep-liquidity',
      title: 'Deep dive: liquidity concentration',
      tool: 'CoinGecko onchain pools',
      deepDive: true,
      trigger: `Total liquidity is only ${fmtMoney(ctx.totalLiquidity)} — under the agent's ${fmtMoney(LIQUIDITY_DEEP_DIVE_USD)} tripwire — so it checked how much of it sits in one pool.`,
      finding:
        (ctx.topPool.reserveUsd != null
          ? `The main pool (${ctx.topPool.name || 'unnamed'}) holds ${fmtMoney(ctx.topPool.reserveUsd)}` +
            (ctx.topPoolShare != null ? ` — ${fmtPct(ctx.topPoolShare)} of all liquidity` : '') +
            `.`
          : `CoinGecko reports no reserve figure for the main pool (${ctx.topPool.name || 'unnamed'}), and total reported liquidity is ${fmtMoney(ctx.totalLiquidity)}.`) +
        (second
          ? ` The next pool holds only ${fmtMoney(second.reserveUsd)}.`
          : ' There is no second pool of any size.'),
      meaning:
        'Almost all trading depends on a single pool. If that pool’s money is pulled, there is almost nothing left to sell into — the price can collapse in one move.',
      status: ctx.topPoolShare != null && ctx.topPoolShare > 90 ? 'bad' : 'warn',
    });
  }

  if (ctx.change24h != null && ctx.change24h < PRICE_DROP_DEEP_DIVE_PCT) {
    const s = ctx.tradesSample;
    if (s) {
      const sellDriven =
        (s.sellShareVol != null && s.sellShareVol > 55) || (s.sellShareCount != null && s.sellShareCount > 55);
      steps.push({
        id: 'deep-price',
        title: 'Deep dive: price drop context',
        tool: 'CoinGecko onchain pool trades',
        deepDive: true,
        trigger: `The price fell ${fmtPct(Math.abs(ctx.change24h))} in 24 hours — past the agent's 10% tripwire — so it went back to the trade tape to look for the pressure source.`,
        finding:
          `Of the ${s.count} most recent trades in the main pool, ${s.sells} were sells and ${s.buys} were buys. ` +
          `Sells accounted for ${fmtMoney(s.sellVol)} of the ${fmtMoney(s.buyVol + s.sellVol)} sampled volume.`,
        meaning: sellDriven
          ? 'Recent trading in the main pool is dominated by sellers — the drop looks driven by people exiting, not by a quiet market.'
          : 'Recent trades are not dominated by sellers, so the sharpest part of the drop may have happened earlier than this sample, or in a different pool.',
        status: sellDriven ? 'warn' : 'info',
      });
    } else {
      steps.push({
        id: 'deep-price',
        title: 'Deep dive: price drop context',
        tool: 'CoinGecko onchain pool trades',
        deepDive: true,
        trigger: `The price fell ${fmtPct(Math.abs(ctx.change24h))} in 24 hours — past the agent's 10% tripwire — so it tried to look for the pressure source.`,
        finding: 'The agent could not load recent trades, so it cannot say who is driving the drop.',
        meaning: 'A sharp drop with no visible cause deserves extra caution — the reason may only show up later.',
        status: 'info',
      });
    }
  }

  // -- Verdict -----------------------------------------------------------------
  const badCount = steps.filter((s) => s.status === 'bad').length;
  const warnCount = steps.filter((s) => s.status === 'warn').length;
  let level;
  if (ctx.authorityActive || (ctx.totalLiquidity != null && ctx.totalLiquidity < 10000) || badCount >= 2) {
    level = 'High concern';
  } else if (badCount >= 1 || warnCount >= 2) {
    level = 'Some concerns';
  } else {
    level = 'Low concern';
  }

  const tokenName = (ctx.onchain && (ctx.onchain.name || ctx.onchain.symbol)) || 'This token';
  const bullets = [];
  let leadFinding = null;
  if (ctx.authorityActive && ctx.mint) {
    const powers = [];
    if (ctx.mint.mintAuthority) powers.push('print new tokens');
    if (ctx.mint.freezeAuthority) powers.push('freeze wallets');
    leadFinding = `The creator still holds live powers over this token: they can ${powers.join(' and ')}. The agent moved this to the top of the report.`;
    bullets.push(leadFinding);
  }
  if (ctx.onchain || ctx.priceUsd != null) {
    bullets.push(
      `${tokenName} trades at about ${fmtPrice(ctx.priceUsd)}` +
        (ctx.change24h != null ? ` (${fmtSignedPct(ctx.change24h)} in 24 hours)` : '') +
        (ctx.onchain && ctx.onchain.fdvUsd != null ? `, with a fully diluted value of about ${fmtMoney(ctx.onchain.fdvUsd)}` : '') +
        `.`
    );
  }
  if (!ctx.authorityActive && ctx.mint) {
    bullets.push('The mint is locked down: nobody can print more tokens or freeze your wallet.');
  }
  if (ctx.totalLiquidity != null) {
    const liqAmount =
      ctx.totalLiquidity === 0 ? 'CoinGecko reports effectively none' : `about ${fmtMoney(ctx.totalLiquidity)}`;
    bullets.push(
      `Liquidity is ${ctx.totalLiquidity < 10000 ? 'critically thin' : ctx.totalLiquidity < 100000 ? 'thin' : 'healthy'}: ${liqAmount}` +
        (ctx.topPoolShare != null ? `, with ${fmtPct(ctx.topPoolShare)} of it in the single biggest pool` : '') +
        `.`
    );
  }
  if (ctx.top10 != null) {
    bullets.push(
      `Ownership is ${ctx.top10 > 60 ? 'extremely concentrated' : ctx.top10 > HOLDER_DEEP_DIVE_TOP10 ? 'concentrated' : 'reasonably spread out'}: the top 10 wallets hold ${fmtPct(ctx.top10)} of the supply.`
    );
  }
  if (ctx.tradesSample) {
    const s = ctx.tradesSample;
    bullets.push(
      `Recent trading in the main pool: ${s.buys} buys vs ${s.sells} sells across the last ${s.count} trades.`
    );
  }
  const summary = bullets.slice(0, 5);

  steps.push({
    id: 'report',
    title: 'Case report',
    tool: 'Agent summary',
    finding: `Verdict: ${level}. ${summary[0] || ''}`,
    meaning: 'The full case file is below. An agent can miss things — always verify before you buy.',
    status: level === 'High concern' ? 'bad' : level === 'Some concerns' ? 'warn' : 'ok',
  });

  const payload = {
    token: {
      name: ctx.onchain ? ctx.onchain.name : null,
      symbol: ctx.onchain ? ctx.onchain.symbol : null,
      address,
      priceUsd: ctx.priceUsd,
      change24h: ctx.change24h,
      fdvUsd: ctx.onchain ? ctx.onchain.fdvUsd : null,
      decimals: ctx.mint ? ctx.mint.decimals : null,
    },
    steps,
    verdict: {
      level,
      bullets: summary,
      leadFinding,
      unverified,
    },
    disclaimer: 'An automated research helper, not financial advice. An agent can miss things — always verify before you buy.',
    mode: CG_KEY ? 'full' : 'basic',
    fresh,
    investigatedAt: new Date().toISOString(),
    cached: false,
  };
  CACHE.set(address, { at: Date.now(), payload });
  return payload;
}

module.exports = { runInvestigation, isValidAddress };
