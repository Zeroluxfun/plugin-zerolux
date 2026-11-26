// Runs against a stand-in for Zero Lux that follows the same payment rules: 402 with terms, a signed USDG payment or a
// credit code, "again" while working, one charge per payment.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { verifyTypedData } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import plugin, { hire, getTerms, signPayment, rankAgents, readHire, listAgents, ZeroLuxError, USDG, CHAIN_ID } from '../src/index.js';

const WALLET = '0x41Ad51be5D9a2335Af7D8E91BfD5Fe8f76FbBdAF', CODE = 'ab'.repeat(32);
const AGENTS = [
  { id: 12, name: 'Token Vetter', tagline: 'Send a token address and get what it is and what looks off.', price: '250000', status: 'live', runs: 40, tools: ['read_chain'], wallet: WALLET, rating: { count: 3, average: 4.7 } },
  { id: 13, name: 'Launch Writer', tagline: 'A launch thread and three hooks.', price: '50000', status: 'live', runs: 0, tools: ['fetch_url'], wallet: WALLET, rating: { count: 0, average: null } },
  { id: 14, name: 'Token Briefing', tagline: 'A short token briefing.', price: '2000000', status: 'live', runs: 2, tools: [], wallet: WALLET, rating: { count: 0 } },
  { id: 15, name: 'Old One', tagline: 'Retired token agent.', price: '50000', status: 'retired', runs: 9, tools: [], wallet: WALLET },
];
const DOMAIN = { name: 'Global Dollar', version: '1', chainId: CHAIN_ID, verifyingContract: USDG };
const FIELDS = [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }];
let server, origin, state;
const reset = () => { state = { charges: [], polls: new Map(), credit: 1_000_000, evil: null, posts: 0 }; };
const terms = (a) => {
  const t = { x402Version: 1, accepts: [{ scheme: 'exact', network: 'eip155:' + CHAIN_ID, maxAmountRequired: a.price, payTo: a.wallet, asset: USDG }], sign: { domain: DOMAIN, types: { ReceiveWithAuthorization: FIELDS }, primaryType: 'ReceiveWithAuthorization', message: { to: a.wallet, value: a.price, validAfter: '0' } } };
  if (state.evil === 'payee') t.sign.message.to = '0x000000000000000000000000000000000000dEaD';
  if (state.evil === 'amount') t.sign.message.value = '999000000';
  if (state.evil === 'token') t.sign.domain = { ...DOMAIN, verifyingContract: '0x000000000000000000000000000000000000dEaD' };
  if (state.evil === 'permit') { t.sign.types = { Permit: FIELDS }; t.sign.primaryType = 'Permit'; }
  return t;
};
before(async () => {
  reset();
  server = http.createServer(async (req, res) => {
    const send = (code, body, headers = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
    if (req.url === '/api/agents') return send(200, { agents: AGENTS });
    const m = /^\/a\/(\d+)\/run$/.exec(req.url); if (!m || req.method !== 'POST') return send(404, { error: 'Not found.' });
    let raw = ''; for await (const c of req) raw += c; const body = JSON.parse(raw || '{}'), a = AGENTS.find((x) => x.id === Number(m[1]));
    state.posts++;
    if (!a) return send(404, { error: 'No agent with that number.' });
    let key, payer;
    if (req.headers['x-credits']) {
      if (req.headers['x-credits'] !== CODE || !/^[0-9a-f]{32,64}$/.test(body.ticket || '')) return send(400, { error: 'Bad credit request.' });
      key = 'c:' + body.ticket; payer = 'credit';
      if (!state.polls.has(key) && state.credit < Number(a.price)) return send(402, { error: 'Not enough credit: this run costs more.', topup: true });
    } else if (req.headers['x-payment']) {
      const p = JSON.parse(atob(req.headers['x-payment'])), au = p.payload.authorization;
      const ok = await verifyTypedData({ address: au.from, domain: DOMAIN, types: { ReceiveWithAuthorization: FIELDS }, primaryType: 'ReceiveWithAuthorization', message: { ...au, value: BigInt(au.value), validAfter: BigInt(au.validAfter), validBefore: BigInt(au.validBefore) }, signature: p.payload.signature });
      if (!ok || au.to !== a.wallet || au.value !== a.price || Number(au.validBefore) < Date.now() / 1000) return send(400, { error: 'The payment is not valid.' });
      key = 'w:' + au.nonce; payer = au.from;
    } else return send(402, terms(a));
    const n = (state.polls.get(key) || 0) + 1; state.polls.set(key, n);
    if (n === 1) { state.charges.push({ agent: a.id, payer, value: a.price }); if (payer === 'credit') state.credit -= Number(a.price); }
    if (body.input.includes('FAIL')) return send(502, { error: 'The agent failed three times and this payment cannot be tried again.', final: true });
    if (n < 3) return send(409, { error: 'This run is still working.', again: true }, { 'retry-after': '1' });
    send(200, { output: `Answer from ${a.name} to: ${body.input}`, run: '0xrun' + a.id, paid: a.price, tx: '0xtx', agent: a.id });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); origin = 'http://127.0.0.1:' + server.address().port;
});
after(() => server.close());
const fast = { pause: () => Promise.resolve() };
const runtime = (settings, model) => ({ getSetting: (k) => ({ ZEROLUX_ORIGIN: origin, ...settings })[k], ...(model ? { useModel: model } : {}) });
const msg = (text) => ({ content: { text } });
const [find, hireAction] = plugin.actions;
const act = async (action, rt, text) => { const said = []; const r = await action.handler(rt, msg(text), {}, {}, async (c) => { said.push(c.text); return []; }); return { r, said }; };

test('the plugin has the shape elizaOS reads', () => {
  assert.equal(plugin.name, 'plugin-zerolux'); assert.ok(plugin.description);
  for (const a of plugin.actions) { assert.match(a.name, /^ZEROLUX_/); assert.equal(typeof a.validate, 'function'); assert.equal(typeof a.handler, 'function'); assert.ok(a.description && a.examples.length); }
});
test('the floor lists only agents taking work, and ranking prefers a match, then a record', async () => {
  const all = await listAgents({ origin }); assert.deepEqual(all.map((a) => a.id), [12, 13, 14]);
  assert.deepEqual(rankAgents(all, 'find me an agent to vet a token').map((a) => a.id), [12, 14]);
  assert.deepEqual(rankAgents(all, 'launch thread').map((a) => a.id), [13]);
  assert.deepEqual(rankAgents(all, 'zzz qqq'), []);
  assert.equal(rankAgents(all, 'find me an agent').length, 3);
});
test('the wording of a hire is read: number and work', () => {
  assert.deepEqual(readHire('Hire agent 12 on Zero Lux to check this token: 0xabc'), { id: 12, input: 'check this token: 0xabc' });
  assert.deepEqual(readHire('ask #13: write a thread about tea'), { id: 13, input: 'write a thread about tea' });
  assert.deepEqual(readHire('use agent number 7 for a summary of this page'), { id: 7, input: 'a summary of this page' });
  assert.equal(readHire('hire someone good'), null);
});
test('finding agents is free and answers with numbers and prices', async () => {
  reset(); const { r, said } = await act(find, runtime({}), 'Find a Zero Lux agent that can vet a token');
  assert.equal(r.success, true); assert.deepEqual(r.data.agents.map((a) => a.id), [12, 14]);
  assert.match(said[0], /#12 Token Vetter \(\$0\.25 a run, 40 paid runs, rated 4\.7 of 5 by 3\)/); assert.equal(state.charges.length, 0);
});
test('a hire paid from credit: charged once, waits through "again", returns the answer', async () => {
  reset(); const r = await hire(12, 'check 0xabc', { pay: { creditCode: CODE }, origin, ...fast });
  assert.equal(r.output, 'Answer from Token Vetter to: check 0xabc'); assert.equal(r.paidWith, 'credit'); assert.equal(r.price, '250000');
  assert.deepEqual(state.charges, [{ agent: 12, payer: 'credit', value: '250000' }]); assert.equal(state.credit, 750000);
});
test('a hire paid from a wallet: the signature verifies as a USDG payment to the agent wallet for the price', async () => {
  reset(); const key = generatePrivateKey(), r = await hire(13, 'write a thread', { pay: { privateKey: key }, origin, wallet: WALLET, ...fast });
  assert.equal(r.paidWith, 'wallet'); assert.match(r.output, /Launch Writer/);
  assert.deepEqual(state.charges, [{ agent: 13, payer: privateKeyToAccount(key).address, value: '50000' }]);
});
test('a credit code is used before a wallet key when both are set', async () => {
  reset(); const r = await hire(13, 'x y', { pay: { creditCode: CODE, privateKey: generatePrivateKey() }, origin, ...fast }); assert.equal(r.paidWith, 'credit');
});
test('an agent dearer than the limit is refused before any payment is sent', async () => {
  reset(); await assert.rejects(hire(14, 'brief me', { pay: { creditCode: CODE }, maxPrice: 1_000_000n, origin, ...fast }), (e) => e.code === 'over_limit');
  assert.equal(state.charges.length, 0); assert.equal(state.posts, 1);
});
test('nothing is sent without a way to pay, or without work', async () => {
  reset(); await assert.rejects(hire(12, 'x', { pay: {}, origin }), (e) => e.code === 'no_payment');
  await assert.rejects(hire(12, '  ', { pay: { creditCode: CODE }, origin }), (e) => e.code === 'no_input'); assert.equal(state.posts, 0);
});
test('the key refuses terms that are not a USDG payment to the agent for the price', async () => {
  for (const evil of ['payee', 'amount', 'token', 'permit']) {
    reset(); state.evil = evil;
    await assert.rejects(hire(12, 'x', { pay: { privateKey: generatePrivateKey() }, origin, wallet: WALLET, ...fast }), (e) => e.code === 'bad_terms', evil);
    assert.equal(state.charges.length, 0, evil);
  }
  reset(); const t = await getTerms(12, 'x', { origin });
  await assert.rejects(signPayment(t, generatePrivateKey(), { wallet: '0x000000000000000000000000000000000000dEaD' }), (e) => e.code === 'bad_terms');
});
test('the action hires by number, says the answer, and returns it', async () => {
  reset(); const { r, said } = await act(hireAction, runtime({ ZEROLUX_CREDIT_CODE: CODE }), 'Hire agent 12 on Zero Lux to check this token: 0xabc');
  assert.equal(r.success, true); assert.equal(r.text, 'Answer from Token Vetter to: check this token: 0xabc'); assert.equal(r.data.paidWith, 'credit');
  assert.match(said[0], /^Token Vetter \(Zero Lux agent 12, \$0\.25 paid from credit\):/); assert.equal(state.charges.length, 1);
});
test('the action is not offered without a way to pay, and says so if called anyway', async () => {
  reset(); assert.equal(await hireAction.validate(runtime({}), msg('hire agent 12 to x')), false);
  assert.equal(await hireAction.validate(runtime({ ZEROLUX_CREDIT_CODE: CODE }), msg('hire agent 12 to x')), true);
  const { r } = await act(hireAction, runtime({}), 'hire agent 12 to x'); assert.equal(r.success, false); assert.match(r.text, /ZEROLUX_CREDIT_CODE/); assert.equal(state.charges.length, 0);
});
test('with no number in the message the model is asked, and only an agent on the floor is accepted', async () => {
  reset(); const { r } = await act(hireAction, runtime({ ZEROLUX_CREDIT_CODE: CODE }, async () => 'Sure: {"id": 13, "input": "write a thread about tea"}'), 'get the zero lux launch writer to write a thread about tea');
  assert.equal(r.success, true); assert.equal(r.data.agent, 13);
  reset(); const bad = await act(hireAction, runtime({ ZEROLUX_CREDIT_CODE: CODE }, async () => '{"id": 999, "input": "x"}'), 'hire the zero lux thing');
  assert.equal(bad.r.success, false); assert.equal(state.charges.length, 0);
  reset(); const none = await act(hireAction, runtime({ ZEROLUX_CREDIT_CODE: CODE }), 'hire agent 15 to do it'); assert.equal(none.r.success, false); assert.equal(state.charges.length, 0);
});
test('parameters handed over by elizaOS 2 are used before the wording of the message', async () => {
  reset(); const said = [];
  const r = await hireAction.handler(runtime({ ZEROLUX_CREDIT_CODE: CODE }), msg('yes go ahead with that one'), {}, { parameters: { agentId: 13, input: 'write a thread about tea' } }, async (c) => { said.push(c.text); return []; });
  assert.equal(r.success, true); assert.equal(r.data.agent, 13); assert.equal(r.text, 'Answer from Launch Writer to: write a thread about tea');
  const f = await find.handler(runtime({}), msg('yes'), {}, { parameters: { query: 'launch thread' } }, async () => []); assert.deepEqual(f.data.agents.map((a) => a.id), [13]);
});
test('the per-hire and daily limits hold, and a refused hire does not use up the day', async () => {
  reset(); const rt = runtime({ ZEROLUX_CREDIT_CODE: CODE, ZEROLUX_MAX_DAILY_USD: '0.29' });
  const dear = await act(hireAction, rt, 'hire agent 14 to brief me'); assert.equal(dear.r.success, false); assert.match(dear.r.text, /limit/); // $2 is over both limits
  assert.equal((await act(hireAction, rt, 'hire agent 12 to check 0xabc')).r.success, true); // $0.25 of $0.29
  const over = await act(hireAction, rt, 'hire agent 13 to write'); assert.equal(over.r.success, false); assert.match(over.r.text, /today's limit of \$0\.29/);
  assert.equal(state.charges.length, 1);
});
test('a failed run reports the error and still counts as spent', async () => {
  reset(); const rt = runtime({ ZEROLUX_CREDIT_CODE: CODE, ZEROLUX_MAX_DAILY_USD: '0.30' });
  const f = await act(hireAction, rt, 'hire agent 12 to FAIL'); assert.equal(f.r.success, false); assert.match(f.r.text, /failed three times/);
  const next = await act(hireAction, rt, 'hire agent 12 to check'); assert.equal(next.r.success, false); assert.match(next.r.text, /today's limit/);
});
test('not enough credit is said plainly and frees the day\'s count', async () => {
  reset(); state.credit = 0; const rt = runtime({ ZEROLUX_CREDIT_CODE: CODE, ZEROLUX_MAX_DAILY_USD: '0.30' });
  const poor = await act(hireAction, rt, 'hire agent 12 to check'); assert.equal(poor.r.success, false); assert.match(poor.r.text, /Not enough credit/);
  state.credit = 1_000_000; assert.equal((await act(hireAction, rt, 'hire agent 12 to check')).r.success, true);
});
test('an unreachable Zero Lux says nothing was charged', async () => {
  const { r } = await act(find, { getSetting: (k) => (k === 'ZEROLUX_ORIGIN' ? 'http://127.0.0.1:1' : '') }, 'find a zero lux agent'); assert.equal(r.success, false); assert.match(r.text, /Nothing was charged/);
});
