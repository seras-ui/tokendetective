// TokenDetective — Netlify Function wrapper around lib/agent.js.
// Netlify serves this at /.netlify/functions/investigate; netlify.toml
// rewrites /api/investigate to it so the frontend path stays the same as
// the Node server.
'use strict';

const { runInvestigation, isValidAddress } = require('../../lib/agent');

exports.handler = async (event) => {
  const params = event.queryStringParameters || {};
  const fresh = params.fresh === '1';
  const address = (params.address || '').trim();

  if (!fresh && !isValidAddress(address)) {
    return {
      statusCode: 400,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        error:
          'That does not look like a Solana token address. It should be 32–44 letters and numbers, with no spaces.',
      }),
    };
  }

  try {
    const payload = await runInvestigation(address, { fresh });
    return {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    };
  } catch (err) {
    return {
      statusCode: err.httpStatus || 500,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ error: err.message || 'investigation failed' }),
    };
  }
};
