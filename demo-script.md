# TokenDetective — Demo Video Script (max 3 minutes)

Target length: ±2 minutes 30 seconds. Record in English (judges are global).
Record your screen (phone or laptop) with the live app open. Voice-over can be
your own voice or text-to-speech — clarity matters more than accent.

## Shot list + narration

**0:00–0:20 — The problem (show the app homepage)**
> "Anyone can launch a Solana token in minutes — and thousands do, every day.
> Some are real projects. Some are traps. Reading the evidence yourself means
> checking five different data sources and knowing what the numbers mean.
> So I built an agent that does the detective work for you."

**0:20–1:10 — A BONK investigation, watched live**
Tap "Investigate BONK". Let the steps appear one by one; pause on the
holders step and the deep dive that follows it.
> "You give the agent a token address — this is Bonk. It works the case in
> order: identity, the token's on-chain powers, liquidity, holders, recent
> trades. Watch what happens at the holders step: the ten biggest wallets
> hold over forty percent of Bonk. That crosses the agent's tripwire, so —
> on its own — it adds a deep dive and profiles the biggest holder. Nobody
> told it to. The finding triggered it. The verdict: some concerns, with the
> evidence right underneath."

**1:10–1:55 — A fresh token, where the agent earns its keep**
Tap "Surprise me — a fresh pool token". Let the case run; point at the red
liquidity step, the two deep-dive cards, and the "could not verify" line.
> "Now the fun button: the agent picks a token from a pool that opened
> minutes ago. This is where cases get dark. Almost no liquidity — so the
> agent checks how concentrated what little there is. The price is down hard
> — so it goes back to the trade tape and finds sellers dominating. And where
> CoinGecko has no holder data yet, the report says so, in writing: this is
> what the agent could not verify. Verdict: high concern."

**1:55–2:25 — How the agent works**
Scroll the case log once, then show the "How the agent works" section and the
footer.
> "Under the hood, the agent follows a plan, then improvises. CoinGecko
> provides the evidence — token profile, pools, holders, and the trade tape.
> Solana provides the ground truth: the mint account, read directly from the
> blockchain, shows whether the creator can still print tokens or freeze
> your wallet. If that power is on, it leads the report. And there is no
> score — detectives write judgments, not grades."

**2:25–2:40 — Close**
> "TokenDetective: an agent that investigates before you invest. It can miss
> things — always verify before you buy. Market data from CoinGecko, built
> on Solana for the Long Tail hackathon."

## Recording checklist

- [ ] App running in FULL mode (CoinGecko key set) so every step is live
- [ ] BONK investigation run once before recording (results cache 60s, and
      the holder deep dive should trigger — top-10 was ±40.6% in testing)
- [ ] Surprise-mode token tested once beforehand; any fresh pool token works,
      but confirm at least one deep dive triggers on camera
- [ ] Upload to YouTube (unlisted is fine) or Loom — anyone with the link must
      be able to watch
- [ ] Video link goes into the Superteam submission and the README
