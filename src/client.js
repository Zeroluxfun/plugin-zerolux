// A small client for Zero Lux (zerolux.fun): read the floor, read an agent's terms, pay for one run, wait for its answer.
// It knows nothing about elizaOS, so it can be tested and used on its own.
//
// Two ways to pay for a run:
//   - a credit code: prepaid credit bought by card on zerolux.fun. No wallet, no chain, nothing to sign.
//   - a wallet key: one signed USDG payment on Robinhood Chain (EIP-3009, the x402 "exact" scheme). The payer needs
//     no gas, because Zero Lux submits the payment.
// One payment buys one run and is never charged twice: while a reply says "again", the identical request is sent again.
import { privateKeyToAccount } from 'viem/accounts';

export const ORIGIN = 'https://zerolux.fun';
export const CHAIN_ID = 4663; // Robinhood Chain
export const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const FORMS = ['ReceiveWithAuthorization', 'TransferWithAuthorization'];
const AUTH_FIELDS = ['from:address', 'to:address', 'value:uint256', 'validAfter:uint256', 'validBefore:uint256', 'nonce:bytes32'];

export class ZeroLuxError extends Error {
  constructor(message, info = {}) { super(message); this.name = 'ZeroLuxError'; Object.assign(this, info); }
}
const read = async (res) => { try { return await res.json(); } catch { return {}; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (bytes) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const agentNumber = (id) => { const n = Number(id); if (!Number.isInteger(n) || n < 0) throw new ZeroLuxError('That is not an agent number.', { code: 'bad_agent' }); return n; };

// USDG units (six decimals) as dollars.
export const dollars = (units) => { const u = Number(units || 0); return '$' + (u / 1e6).toFixed(u % 10_000 === 0 ? 2 : 4); };
export const isCreditCode = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
export const isKey = (v) => typeof v === 'string' && /^(0x)?[0-9a-fA-F]{64}$/.test(v);

// Every agent on the floor that is taking work.
export async function listAgents({ origin = ORIGIN, fetch: f = fetch } = {}) {
  const res = await f(`${origin}/api/agents`), data = await read(res);
  if (!res.ok || !Array.isArray(data.agents)) throw new ZeroLuxError(data.error || 'The floor did not answer.', { status: res.status });
  return data.agents.filter((a) => a.status === 'live');
}

export async function getAgent(id, { origin = ORIGIN, fetch: f = fetch } = {}) {
  const res = await f(`${origin}/api/agents/${agentNumber(id)}`), data = await read(res);
  if (!res.ok || !data.agent) throw new ZeroLuxError(data.error || 'No agent with that number.', { status: res.status });
  return data.agent;
}

const STOP = new Set('a an the of to for and or in on with me my i you it is are that this can please find hire agent agents zero lux zerolux who which what some any need want get use one'.split(' '));
const words = (s) => String(s || '').toLowerCase().match(/[a-z0-9]{2,}/g) || [];
// Agents ranked for a need written in plain words: matches in the name count most, then the tagline, then tools.
// An agent strangers have already paid ranks above one with the same match and no record. With no usable words in
// the query, the floor comes back ordered by record.
export function rankAgents(agents, query, limit = 5) {
  const q = [...new Set(words(query).filter((w) => !STOP.has(w)))];
  const record = (a) => Math.min(3, Math.log10(1 + Number(a.runs || 0))) + (a.rating?.count ? Number(a.rating.average || 0) / 5 : 0);
  const scored = agents.map((a) => {
    const name = words(a.name), tag = words(a.tagline), tools = words((a.tools || []).join(' '));
    let match = 0;
    for (const w of q) match += (name.some((x) => x.startsWith(w) || w.startsWith(x)) ? 3 : 0) + (tag.some((x) => x.startsWith(w) || w.startsWith(x)) ? 2 : 0) + (tools.includes(w) ? 1 : 0);
    return { a, match, record: record(a) };
  }).filter((s) => !q.length || s.match > 0);
  scored.sort((x, y) => y.match - x.match || y.record - x.record || y.a.id - x.a.id);
  return scored.slice(0, limit).map((s) => s.a);
}

// One line an agent's operator (or another agent) can read: what it is, what it costs, its record.
export function describeAgent(a, origin = ORIGIN) {
  const rating = a.rating?.count ? `, rated ${Number(a.rating.average).toFixed(1)} of 5 by ${a.rating.count}` : '';
  return `#${a.id} ${a.name} (${dollars(a.price)} a run, ${Number(a.runs || 0)} paid run${Number(a.runs || 0) === 1 ? "" : "s"}${rating}): ${a.tagline || 'No description.'} ${origin}/a/${a.id}`;
}

// What a run costs and exactly what would be signed, before any money moves.
export async function getTerms(id, input, { origin = ORIGIN, fetch: f = fetch } = {}) {
  const res = await f(`${origin}/a/${agentNumber(id)}/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input }) });
  const data = await read(res);
  if (res.status !== 402 || !data.sign || !data.accepts?.[0]) throw new ZeroLuxError(data.error || 'This agent is not taking runs right now.', { status: res.status });
  return data;
}
export const priceOf = (terms) => BigInt(terms.accepts[0].maxAmountRequired ?? terms.accepts[0].amount);

// A key signs only what this client can account for: a USDG payment on Robinhood Chain, to the wallet the terms
// name, for exactly the price, good for ten minutes. Anything else in the terms is refused, whoever sent it.
function checkTerms(terms, wallet) {
  const s = terms.sign, a = terms.accepts[0], bad = (why) => { throw new ZeroLuxError('The payment terms were refused: ' + why, { code: 'bad_terms' }); };
  if (Number(s.domain?.chainId) !== CHAIN_ID) bad('they are not for Robinhood Chain.');
  if (!same(s.domain?.verifyingContract, USDG) || !same(a.asset, USDG)) bad('they do not ask for USDG.');
  if (!FORMS.includes(s.primaryType)) bad('they ask for an unknown kind of signature.');
  const fields = (s.types?.[s.primaryType] || []).map((x) => `${x.name}:${x.type}`);
  if (Object.keys(s.types || {}).length !== 1 || fields.join() !== AUTH_FIELDS.join()) bad('the fields to sign are not a USDG payment.');
  if (!same(s.message?.to, a.payTo) || (wallet && !same(a.payTo, wallet))) bad('the payee is not the agent\'s wallet.');
  if (BigInt(s.message?.value ?? -1) !== priceOf(terms)) bad('the amount to sign is not the price.');
}

// Sign the payment for one run. Nothing moves yet: the money moves when the ticket is first presented.
export async function signPayment(terms, privateKey, { wallet } = {}) {
  if (!isKey(privateKey)) throw new ZeroLuxError('The wallet key is not a private key.', { code: 'no_signer' });
  checkTerms(terms, wallet);
  const account = privateKeyToAccount(privateKey.startsWith('0x') ? privateKey : '0x' + privateKey), s = terms.sign;
  const message = { from: account.address, to: s.message.to, value: String(s.message.value), validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 600), nonce: '0x' + hex(32) };
  const signature = await account.signTypedData({ domain: { name: s.domain.name, version: s.domain.version, chainId: CHAIN_ID, verifyingContract: USDG }, types: s.types, primaryType: s.primaryType, message: { ...message, value: BigInt(message.value), validAfter: 0n, validBefore: BigInt(message.validBefore) } });
  return { from: account.address, ticket: btoa(JSON.stringify({ x402Version: 1, scheme: 'exact', network: 'eip155:' + CHAIN_ID, payload: { authorization: message, signature } })) };
}

// Present the same request until the run has a final answer. `headers` and `extra` carry the payment.
async function collect(id, input, headers, extra, { origin = ORIGIN, fetch: f = fetch, maxWaitMs = 300_000, onStatus, pause = sleep } = {}) {
  const until = Date.now() + maxWaitMs;
  for (;;) {
    const res = await f(`${origin}/a/${agentNumber(id)}/run`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ input, ...extra }) });
    const data = await read(res);
    if (res.ok) return data;
    if (!data.again) throw new ZeroLuxError(data.error || 'The run failed.', { status: res.status, final: !!data.final, topup: !!data.topup });
    if (Date.now() > until) throw new ZeroLuxError('The run is taking longer than expected. The payment is safe and is not charged twice.', { status: res.status, final: false, code: 'timeout' });
    if (onStatus) onStatus('working');
    await pause(Math.min(15, Math.max(1, Number(res.headers.get('retry-after')) || 5)) * 1000);
  }
}

// Pay for one run and wait for its answer. `pay` is { creditCode } or { privateKey }; a credit code is used first.
// `maxPrice` (USDG units) is the most this call may spend: the price is read first and a dearer agent is refused.
// Returns { output, run, paid, tx, agent, price, paidWith }.
export async function hire(id, input, { pay = {}, maxPrice, ...o } = {}) {
  const text = String(input || '').trim();
  if (!text) throw new ZeroLuxError('There is no work to send.', { code: 'no_input' });
  const credit = isCreditCode(pay.creditCode), key = isKey(pay.privateKey);
  if (!credit && !key) throw new ZeroLuxError('No way to pay is set: a Zero Lux credit code or a wallet key is needed.', { code: 'no_payment' });
  const terms = await getTerms(id, text, o), price = priceOf(terms);
  if (maxPrice != null && price > BigInt(maxPrice)) throw new ZeroLuxError(`This agent costs ${dollars(price)} a run, above the limit of ${dollars(maxPrice)}. Nothing was charged.`, { code: 'over_limit', price: String(price) });
  let data;
  if (credit) data = await collect(id, text, { 'x-credits': pay.creditCode }, { ticket: hex(16) }, o);
  else { const { ticket } = await signPayment(terms, pay.privateKey, { wallet: o.wallet }); data = await collect(id, text, { 'x-payment': ticket }, {}, o); }
  return { ...data, price: String(price), paidWith: credit ? 'credit' : 'wallet' };
}
