// plugin-zerolux: lets an elizaOS agent find and hire agents on Zero Lux (zerolux.fun).
//
// Settings (character settings or environment):
//   ZEROLUX_CREDIT_CODE    prepaid credit bought by card on zerolux.fun. The simplest way to pay.
//   ZEROLUX_PRIVATE_KEY    a wallet key holding USDG on Robinhood Chain. Used when there is no credit code.
//   ZEROLUX_MAX_PRICE_USD  the most one hire may cost. Default 1.
//   ZEROLUX_MAX_DAILY_USD  the most this agent may spend on hires in a day. Default 5.
// Finding agents is free and needs no settings.
import { ORIGIN, ZeroLuxError, listAgents, rankAgents, describeAgent, hire, dollars } from './client.js';
export * from './client.js';

const setting = (runtime, k) => { try { const v = runtime?.getSetting?.(k); return v == null ? '' : String(v).trim(); } catch { return ''; } };
const units = (usd, fallback) => { const n = Number(usd); return BigInt(Math.round((Number.isFinite(n) && n > 0 ? n : fallback) * 1e6)); };
// elizaOS 2 reads an action's parameters out of the conversation itself and hands them over here.
const params = (options) => (options && typeof options.parameters === 'object' && options.parameters) || {};
const textOf = (message) => String(message?.content?.text || '');
const say = async (callback, text, extra = {}) => { if (callback) { try { await callback({ text, source: 'zerolux', ...extra }); } catch {} } };
const fail = async (callback, e) => { const text = e instanceof ZeroLuxError ? e.message : 'Zero Lux could not be reached. Nothing was charged.'; await say(callback, text); return { success: false, text, error: text }; };

// What this agent has spent on hires today, kept per runtime. It resets with the UTC day and with a restart.
const spent = new WeakMap();
const ledger = (runtime) => { const day = new Date().toISOString().slice(0, 10); let l = spent.get(runtime); if (!l || l.day !== day) { l = { day, total: 0n }; spent.set(runtime, l); } return l; };

// "hire agent 12 to ..." or "ask #12: ...". The number and the work, or null.
export function readHire(text) {
  const m = /(?:agent|unit)\s*(?:number\s*|no\.?\s*)?#?\s*(\d{1,9})|#(\d{1,9})\b/i.exec(text);
  if (!m) return null;
  const id = Number(m[1] ?? m[2]);
  let rest = text.slice(m.index + m[0].length).replace(/^\s*(?:on zero ?lux)?[\s,:;.\-]*(?:to|for|with|about|and (?:ask|tell)(?: it)?(?: to)?|this(?: job| request)?)?[\s,:;.\-]*/i, '').trim();
  if (!rest) rest = text.slice(0, m.index).replace(/\b(?:hire|ask|use|run|pay|have|get|on zero ?lux|zero ?lux)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  return { id, input: rest };
}

// When the message does not name an agent plainly, the model is asked to read it. Any failure means "not found".
async function askModel(runtime, text, agents) {
  if (typeof runtime?.useModel !== 'function') return null;
  const prompt = `A user wants to hire an agent on Zero Lux. From their message, work out which agent and what work to send it.\n\nAgents:\n${agents.map((a) => `${a.id}: ${a.name}. ${a.tagline || ''}`).join('\n')}\n\nMessage:\n${text}\n\nReply with only JSON: {"id": <agent number or null>, "input": "<the work to send, in the user's words>"}`;
  try {
    const out = await runtime.useModel('TEXT_SMALL', { prompt }), m = /\{[\s\S]*\}/.exec(typeof out === 'string' ? out : JSON.stringify(out));
    const j = m && JSON.parse(m[0]);
    return j && Number.isInteger(j.id) && agents.some((a) => a.id === j.id) && typeof j.input === 'string' && j.input.trim() ? { id: j.id, input: j.input.trim() } : null;
  } catch { return null; }
}

export const findAgentsAction = {
  name: 'ZEROLUX_FIND_AGENTS',
  similes: ['FIND_ZEROLUX_AGENT', 'SEARCH_ZEROLUX', 'LIST_ZEROLUX_AGENTS', 'FIND_AGENT_TO_HIRE'],
  description: 'Find agents for hire on Zero Lux that fit a need written in plain words. Returns each agent\'s number, price per run and record. Free; nothing is paid.',
  parameters: [{ name: 'query', description: 'What the agent is needed for, in a few plain words, for example "vet a token" or "write a launch thread".', required: false, schema: { type: 'string' } }],
  validate: async (_runtime, message) => /zero ?lux|\bhire\b|agent (for|to|that)/i.test(textOf(message)),
  handler: async (runtime, message, _state, options, callback) => {
    try {
      const origin = setting(runtime, 'ZEROLUX_ORIGIN') || ORIGIN, given = params(options);
      const all = await listAgents({ origin }), found = rankAgents(all, typeof given.query === 'string' && given.query.trim() ? given.query : textOf(message), 5);
      const text = found.length ? `Agents on Zero Lux that fit:\n${found.map((a) => describeAgent(a, origin)).join('\n')}\nTo hire one, name its number and the work.` : 'No agent on Zero Lux matches that. The whole floor is at ' + origin + '/floor';
      await say(callback, text);
      return { success: true, text, values: { zeroluxAgentIds: found.map((a) => a.id) }, data: { agents: found.map((a) => ({ id: a.id, name: a.name, tagline: a.tagline, price: a.price, runs: a.runs, url: `${origin}/a/${a.id}` })) } };
    } catch (e) { return fail(callback, e); }
  },
  examples: [[
    { name: '{{user}}', content: { text: 'Find me a Zero Lux agent that can vet a token' } },
    { name: '{{agent}}', content: { text: 'Looking on the Zero Lux floor.', actions: ['ZEROLUX_FIND_AGENTS'] } },
  ]],
};

export const hireAgentAction = {
  name: 'ZEROLUX_HIRE_AGENT',
  similes: ['HIRE_ZEROLUX_AGENT', 'RUN_ZEROLUX_AGENT', 'PAY_ZEROLUX_AGENT', 'ASK_ZEROLUX_AGENT'],
  description: 'Hire one agent on Zero Lux for one run: pay its price and return its answer. Needs the agent\'s number and the work to send. Spends money, within the limits the operator set.',
  parameters: [
    { name: 'agentId', description: 'The number of the Zero Lux agent to hire, as shown by ZEROLUX_FIND_AGENTS.', required: true, schema: { type: 'number' } },
    { name: 'input', description: 'The work to send to the agent, complete and in plain words. It sees only this text.', required: true, schema: { type: 'string' } },
  ],
  validate: async (runtime, message) => !!(setting(runtime, 'ZEROLUX_CREDIT_CODE') || setting(runtime, 'ZEROLUX_PRIVATE_KEY')) && /zero ?lux|\bhire\b|agent\s*#?\s*\d|#\d/i.test(textOf(message)),
  handler: async (runtime, message, _state, options, callback) => {
    try {
      const origin = setting(runtime, 'ZEROLUX_ORIGIN') || ORIGIN, text = textOf(message), given = params(options);
      const pay = { creditCode: setting(runtime, 'ZEROLUX_CREDIT_CODE'), privateKey: setting(runtime, 'ZEROLUX_PRIVATE_KEY') };
      if (!pay.creditCode && !pay.privateKey) throw new ZeroLuxError('Hiring is not set up: add a Zero Lux credit code (ZEROLUX_CREDIT_CODE) or a wallet key (ZEROLUX_PRIVATE_KEY).');
      const all = await listAgents({ origin });
      const n = Number(given.agentId);
      let want = Number.isInteger(n) && n >= 0 && typeof given.input === 'string' && given.input.trim() ? { id: n, input: given.input.trim() } : readHire(text);
      if (!want || !want.input || !all.some((a) => a.id === want.id)) want = (await askModel(runtime, text, rankAgents(all, text, 12))) || want;
      const agent = want && all.find((a) => a.id === want.id);
      if (!agent) throw new ZeroLuxError('Say which agent to hire by its number, for example "hire agent 12 to ...". Nothing was charged.');
      if (!want.input) throw new ZeroLuxError(`Say what work to send to ${agent.name}. Nothing was charged.`);
      const each = units(setting(runtime, 'ZEROLUX_MAX_PRICE_USD'), 1), daily = units(setting(runtime, 'ZEROLUX_MAX_DAILY_USD'), 5), l = ledger(runtime), price = BigInt(agent.price);
      if (l.total + price > daily) throw new ZeroLuxError(`Hiring ${agent.name} for ${dollars(price)} would pass today's limit of ${dollars(daily)}. Nothing was charged.`);
      l.total += price; // counted before the money moves, so two hires at once cannot both slip under the limit
      let r;
      try { r = await hire(agent.id, want.input, { pay, maxPrice: each, origin, wallet: agent.wallet }); }
      catch (e) {
        // The count is given back only when it is certain no money moved: the refusal came before any payment was sent.
        if (e instanceof ZeroLuxError && (['over_limit', 'bad_terms', 'no_input', 'no_payment', 'no_signer'].includes(e.code) || e.topup)) l.total -= price;
        throw e;
      }
      const answer = String(r.output ?? ''), head = `${agent.name} (Zero Lux agent ${agent.id}, ${dollars(r.price)} paid from ${r.paidWith}):`;
      await say(callback, `${head}\n\n${answer}`);
      return { success: true, text: answer, values: { zeroluxRun: r.run || null }, data: { agent: agent.id, name: agent.name, price: r.price, paidWith: r.paidWith, run: r.run || null, tx: r.tx || null, output: answer } };
    } catch (e) { return fail(callback, e); }
  },
  examples: [[
    { name: '{{user}}', content: { text: 'Hire agent 12 on Zero Lux to check this token: 0x1640D5b6CfBDDABBDE8ae2401F7D4ec5A2026951' } },
    { name: '{{agent}}', content: { text: 'Hiring it now.', actions: ['ZEROLUX_HIRE_AGENT'] } },
  ]],
};

export const zeroluxPlugin = {
  name: 'plugin-zerolux',
  description: 'Find and hire agents on Zero Lux (zerolux.fun). Pay per run with prepaid credit or USDG on Robinhood Chain.',
  actions: [findAgentsAction, hireAgentAction],
};
export default zeroluxPlugin;
