'use strict';

const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const REVEAL_MS = 700;

const input = document.getElementById('address');
const goBtn = document.getElementById('goBtn');
const bonkBtn = document.getElementById('bonkBtn');
const freshBtn = document.getElementById('freshBtn');
const errorEl = document.getElementById('error');
const caseEl = document.getElementById('case');
const caseTitle = document.getElementById('caseTitle');
const statusEl = document.getElementById('agentStatus');
const stepsEl = document.getElementById('steps');
const reportEl = document.getElementById('report');

let revealTimers = [];

function fmtUsd(n) {
  if (n == null) return 'unknown price';
  if (n >= 1) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  if (n >= 0.01) return '$' + n.toFixed(4);
  return '$' + n.toPrecision(3);
}

function fmtChange(n) {
  if (n == null) return '';
  return ' · ' + (n >= 0 ? 'up ' : 'down ') + Math.abs(n).toFixed(1) + '% in the last 24 hours';
}

function shortAddr(a) {
  return a && a.length > 14 ? a.slice(0, 8) + '…' + a.slice(-6) : a;
}

function setBusy(busy) {
  goBtn.disabled = busy;
  bonkBtn.disabled = busy;
  freshBtn.disabled = busy;
}

function clearReveal() {
  revealTimers.forEach(clearTimeout);
  revealTimers = [];
}

async function investigate(url, label) {
  clearReveal();
  errorEl.hidden = true;
  reportEl.hidden = true;
  stepsEl.innerHTML = '';
  caseEl.hidden = false;
  caseTitle.textContent = 'Case file — ' + label;
  statusEl.textContent = '🕵️ The agent is opening the case and gathering evidence…';
  setBusy(true);
  caseEl.scrollIntoView({ behavior: 'smooth', block: 'start' });

  let data;
  try {
    const res = await fetch(url);
    data = await res.json();
    if (!res.ok) {
      errorEl.textContent = data.error || 'Something went wrong. Please try again.';
      errorEl.hidden = false;
      caseEl.hidden = true;
      return;
    }
  } catch (e) {
    errorEl.textContent = 'Could not reach the agent. Check your connection and try again.';
    errorEl.hidden = false;
    caseEl.hidden = true;
    return;
  } finally {
    setBusy(false);
  }

  if (data.fresh && data.token && data.token.address) {
    input.value = data.token.address;
    caseTitle.textContent = 'Case file — a fresh pool token (' + shortAddr(data.token.address) + ')';
  }
  reveal(data);
}

// The backend returns the finished investigation in one response — the
// branching already happened server-side. The frontend replays the case
// log step by step so you can watch the agent's reasoning unfold in the
// order it actually happened.
function reveal(data) {
  const steps = data.steps || [];
  steps.forEach((step, i) => {
    const t = setTimeout(() => {
      statusEl.textContent =
        '🕵️ Step ' + (i + 1) + ' of ' + steps.length + ' — ' + step.title + '…';
      stepsEl.appendChild(renderStep(step, i + 1));
      if (i === steps.length - 1) {
        const t2 = setTimeout(() => showReport(data), 500);
        revealTimers.push(t2);
      }
    }, 400 + i * REVEAL_MS);
    revealTimers.push(t);
  });
  if (!steps.length) showReport(data);
}

const STATUS_ICON = { ok: '✅', warn: '⚠️', bad: '🛑', info: '❔' };

function renderStep(step, n) {
  const card = document.createElement('div');
  card.className = 'step ' + step.status + (step.deepDive ? ' deep' : '');

  const head = document.createElement('div');
  head.className = 'step-head';
  const title = document.createElement('span');
  title.className = 'step-title';
  title.textContent = (STATUS_ICON[step.status] || '') + ' Step ' + n + ' · ' + step.title;
  const tool = document.createElement('span');
  tool.className = 'step-tool';
  tool.textContent = step.tool;
  head.appendChild(title);
  head.appendChild(tool);
  card.appendChild(head);

  if (step.deepDive && step.trigger) {
    const trig = document.createElement('p');
    trig.className = 'step-trigger';
    trig.textContent = '🔍 Deep dive — the agent decided to dig deeper. ' + step.trigger;
    card.appendChild(trig);
  }

  const finding = document.createElement('p');
  finding.className = 'step-finding';
  finding.textContent = step.finding;
  card.appendChild(finding);

  const meaning = document.createElement('p');
  meaning.className = 'step-meaning';
  meaning.textContent = step.meaning;
  card.appendChild(meaning);

  return card;
}

function showReport(data) {
  const v = data.verdict || {};
  const t = data.token || {};
  statusEl.textContent = '📁 Case closed. The agent’s report is below — the full evidence log stays above it.';

  const name = t.name || 'Unknown token';
  const symbol = t.symbol ? ' (' + t.symbol + ')' : '';
  document.getElementById('reportToken').textContent =
    name + symbol + ' — ' + shortAddr(t.address || '') +
    (t.priceUsd != null ? ' · ' + fmtUsd(t.priceUsd) + fmtChange(t.change24h) : '');

  const levelEl = document.getElementById('reportLevel');
  levelEl.textContent = v.level || '';
  reportEl.className =
    'report ' + (v.level === 'High concern' ? 'bad' : v.level === 'Some concerns' ? 'mid' : 'good');

  const ul = document.getElementById('reportBullets');
  ul.innerHTML = '';
  (v.bullets || []).forEach((b) => {
    const li = document.createElement('li');
    li.textContent = b;
    ul.appendChild(li);
  });

  const un = document.getElementById('reportUnverified');
  if (v.unverified && v.unverified.length) {
    un.textContent = 'What the agent could not verify: ' + v.unverified.join('; ') + '.';
    un.hidden = false;
  } else {
    un.hidden = true;
  }

  const meta = document.getElementById('reportMeta');
  const when = data.investigatedAt ? new Date(data.investigatedAt).toLocaleTimeString() : '';
  meta.textContent =
    (when ? 'Investigated at ' + when + '. ' : '') +
    (data.mode === 'basic'
      ? 'Basic mode: some steps need a CoinGecko API key and are marked as could-not-check.'
      : 'Full mode: all data sources available.') +
    (data.cached ? ' (Result served from a 60-second cache.)' : '');

  reportEl.hidden = false;
  reportEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

goBtn.addEventListener('click', () => {
  const addr = input.value.trim();
  if (addr) investigate('/api/investigate?address=' + encodeURIComponent(addr), shortAddr(addr));
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') goBtn.click();
});
bonkBtn.addEventListener('click', () => {
  input.value = BONK;
  investigate('/api/investigate?address=' + BONK, 'BONK');
});
freshBtn.addEventListener('click', () => {
  investigate('/api/investigate?fresh=1', 'a fresh pool token');
});
