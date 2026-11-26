// Read-only check against the real site: nothing is paid. A throwaway key signs the real terms and the ticket is discarded.
import { listAgents, rankAgents, describeAgent, getTerms, signPayment, priceOf, dollars } from './src/index.js';
import { generatePrivateKey } from 'viem/accounts';
const all = await listAgents(); console.log('live agents:', all.length);
for (const q of ['vet a token on robinhood chain', 'research report', 'read a contract']) console.log(q, '->', rankAgents(all, q, 3).map((a) => a.id + ' ' + a.name).join(' | '));
console.log(describeAgent(all[0]));
let ok = 0, bad = [];
for (const a of all) { try { const t = await getTerms(a.id, 'hello'); const s = await signPayment(t, generatePrivateKey(), { wallet: a.wallet }); if (s.ticket && priceOf(t) === BigInt(a.price)) ok++; else bad.push(a.id); } catch (e) { bad.push(a.id + ':' + e.message); } }
console.log('terms accepted and signed for', ok, 'of', all.length, bad.length ? bad : '');
