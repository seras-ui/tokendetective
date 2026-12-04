// TokenDetective — Vercel serverless function:
// GET /api/investigate?address=<mint>  or  GET /api/investigate?fresh=1
// Agent logic lives in lib/agent.js (shared with the standalone server.js).
'use strict';

const { runInvestigation, isValidAddress } = require('../lib/agent');

function first(v) {
  return Array.isArray(v) ? v[0] : v;
}

module.exports = async (req, res) => {
  const fresh = String(first((req.query || {}).fresh) || '') === '1';
  const address = String(first((req.query || {}).address) || '').trim();

  if (!fresh && !isValidAddress(address)) {
    res.status(400).json({
      error:
        'That does not look like a Solana token address. It should be 32–44 letters and numbers, with no spaces.',
    });
    return;
  }

  try {
    const payload = await runInvestigation(address, { fresh });
    res.status(200).json(payload);
  } catch (err) {
    res.status(err.httpStatus || 500).json({ error: err.message || 'investigation failed' });
  }
};
