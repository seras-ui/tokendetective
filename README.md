# TokenDetective

An autonomous agent that investigates Solana tokens for you — step by step, in plain English.
**Live demo: https://tokendetective.netlify.app/**
**Demo video: https://youtu.be/JcI-UHvdWzE**

TokenDetective is a research agent built for people who are new to crypto. You hand it a Solana token mint address, and it opens a case: it identifies the token, reads its real settings from the Solana blockchain, measures its liquidity, profiles its biggest holders, and reviews its recent trades. When a finding crosses a tripwire, the agent **decides on its own to dig deeper** — and the case log shows you the decision and the reason. At the end it writes a case report: a qualitative verdict (Low concern / Some concerns / High concern) with the evidence underneath it. There is deliberately **no 0–100 score** — detectives write reports, not grades.

Built for the **AI Agents** track of the Long Tail hackathon (CoinGecko API × Superteam).

## What it does

- **A five-step investigation plan** — identity (CoinGecko onchain profile), mint powers (Solana RPC), liquidity (CoinGecko pools), holders (CoinGecko top holders), recent trading activity (CoinGecko pool trades). Each step reports what it found, in numbers, plus one plain-English sentence on what it means.
- **Conditional deep dives** — the agent branches based on its own findings (rules below). Deep-dive steps appear in the log with the trigger that caused them.
- **A written case report** — risk level, 3–5 summary bullets built from the actual findings, and an explicit "what the agent could not verify" line whenever a data source failed. The agent never fills gaps with guesses.
- **Surprise mode** — "Surprise me — a fresh pool token" picks the base token of a current brand-new Solana pool from CoinGecko and investigates it live. Fresh tokens trigger the deep dives often.
- **Watch it work** — the investigation view replays the agent's real step order, one step at a time, so you see the reasoning unfold before the verdict lands.

## How the agent decides

Every case starts with the same five steps, in order: **identify → mint → liquidity → holders → activity**. Then the agent evaluates three tripwires against what it actually found, and appends a deep-dive step for each one that fires:

| Tripwire (from real findings) | Deep dive the agent adds |
| --- | --- |
| Top-10 wallets hold **more than 40%** of the supply | **The biggest holder under the microscope** — the #1 wallet's share and the top-3 combined share, with an honest note that who owns the wallet cannot be known from public data |
| Total liquidity is **under $50,000** | **Liquidity concentration** — how much of all liquidity sits in the single biggest pool, and what is left if it is pulled |
| Price fell **more than 10% in 24 hours** | **Price drop context** — the agent goes back to the trade tape and reports the buy/sell balance as the likely pressure source (or honestly says the recent tape does not explain the drop) |

Two more rules shape the report:

- **If the mint or freeze authority is still active**, that finding is reprioritized: it leads the case report's summary, ahead of everything else.
- **The verdict is qualitative, never a number.** High concern if the creator kept live powers, if liquidity is under $10,000, or if two or more steps came back bad; Some concerns if any step came back bad or two or more came back as warnings; otherwise Low concern. Steps whose data source failed are marked "could not check" and listed in the report's unverified line — they never silently pass.

Investigations are cached for 60 seconds per address.

## Screenshots

**The agent mid-investigation** (BONK case, steps appearing one by one):

![Investigation in progress](docs/screenshot-mid-run.png)

**A completed case report** (BONK):

![BONK case report](docs/screenshot-bonk-report.png)

**A fresh-pool token, with two deep dives triggered** (liquidity concentration and price-drop context; holder data honestly unverified):

![Fresh token case report with deep dives](docs/screenshot-fresh-report.png)

## Run it yourself

```bash
npm start            # or: node server.js
# open http://localhost:8793
```

Configuration is by environment only (see `.env.example`):

| Variable | Meaning |
| --- | --- |
| `COINGECKO_API_KEY` | Optional CoinGecko Analyst/Pro key. Without it the app runs in **basic mode**: the Solana mint read and the public price still work, and the CoinGecko onchain steps honestly report "could not check". |
| `COINGECKO_API_BASE` | API base, default `https://api.coingecko.com`. Use `https://pro-api.coingecko.com/api/v3` with a Pro/Analyst key (a bare host also works — the app appends `/api/v3`). |
| `COINGECKO_KEY_HEADER` | Header for the key, default `x-cg-pro-api-key`. |
| `PORT` | Local server port, default `8793`. |

## API

- `GET /api/investigate?address=<mint>` — the full investigation: `{ token, steps[], verdict { level, bullets, leadFinding, unverified }, mode, fresh, investigatedAt }`. Each step is `{ id, title, tool, finding, meaning, status }`, and deep-dive steps add `deepDive: true` and a `trigger` explaining the agent's decision.
- `GET /api/investigate?fresh=1` — resolves the base token of a current new Solana pool, then investigates it (response carries `fresh: true`).

Invalid addresses get a clean `400` with a plain-English explanation; an address that is not a token mint gets a `404`.

## How CoinGecko API is used

CoinGecko is the agent's evidence locker. Every market fact in the case file comes from it:

- **Onchain token info** (`/onchain/networks/solana/tokens/{mint}`) — step 1: name, symbol, price, FDV, total reserve, 24h volume.
- **Price + 24h change** (`/simple/token_price/solana`) — feeds the header and the price-drop tripwire.
- **Token pools** (`/onchain/networks/solana/tokens/{mint}/pools`) — step 3: total liquidity, the biggest pool's share, the oldest pool's age.
- **Top holders** (`/onchain/networks/solana/tokens/{mint}/top_holders`) — step 4 and the holder deep dive: top-10 concentration, biggest wallet's share.
- **Pool trades** (`/onchain/networks/solana/pools/{pool}/trades`) — step 5 and the price-drop deep dive: buy/sell counts and volumes in the most recent trades of the main pool.
- **New pools** (`/onchain/networks/solana/new_pools`) — powers surprise mode.

Data is fetched live on every investigation and attributed in the footer ("Market data from CoinGecko").

## How Solana is used

Solana is the agent's ground truth — the one witness that cannot be edited by a token's marketing:

- The token's **mint account is read directly from Solana mainnet** via JSON RPC `getAccountInfo` (jsonParsed): mint authority, freeze authority, supply, and decimals. This powers step 2 — the single most important step, because it reveals whether the creator can still print tokens or freeze wallets.
- The investigation target itself is a **Solana mint address**, and every pool, holder, and trade the agent examines is on Solana.
- The Solana step works **without any API key**, so even in basic mode the agent can always deliver the on-chain verdict.

## Honesty rules

- No fabricated data, ever: a failed source produces a "could not check" step and an entry in the report's unverified list.
- The agent reports the biggest holder's *size*, and says plainly that its *identity* (exchange, vesting contract, or one person) cannot be known from public data.
- The price-drop deep dive only claims selling pressure when the sampled trades actually show it.

## Disclaimer

An automated research helper, not financial advice. An agent can miss things — always verify before you buy.
