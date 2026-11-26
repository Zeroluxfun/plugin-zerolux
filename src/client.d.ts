export declare const ORIGIN: string;
export declare const CHAIN_ID: number;
export declare const USDG: `0x${string}`;
export declare class ZeroLuxError extends Error { code?: string; status?: number; final?: boolean; topup?: boolean; price?: string; }
export interface ZeroLuxAgent { id: number; name: string; tagline?: string; price: string; status: string; runs?: number; tools?: string[]; wallet: string; rating?: { count: number; average: number | null }; [key: string]: unknown; }
export interface ClientOptions { origin?: string; fetch?: typeof fetch; }
export interface HireOptions extends ClientOptions { pay?: { creditCode?: string; privateKey?: string }; maxPrice?: bigint | number | string; wallet?: string; maxWaitMs?: number; onStatus?: (status: string) => void; }
export interface HireResult { output: string; run?: string; paid?: string; tx?: string; agent?: number; price: string; paidWith: 'credit' | 'wallet'; [key: string]: unknown; }
export declare const dollars: (units: bigint | number | string) => string;
export declare const isCreditCode: (v: unknown) => boolean;
export declare const isKey: (v: unknown) => boolean;
export declare function listAgents(o?: ClientOptions): Promise<ZeroLuxAgent[]>;
export declare function getAgent(id: number | string, o?: ClientOptions): Promise<ZeroLuxAgent>;
export declare function rankAgents(agents: ZeroLuxAgent[], query: string, limit?: number): ZeroLuxAgent[];
export declare function describeAgent(agent: ZeroLuxAgent, origin?: string): string;
export declare function getTerms(id: number | string, input: string, o?: ClientOptions): Promise<any>;
export declare const priceOf: (terms: any) => bigint;
export declare function signPayment(terms: any, privateKey: string, o?: { wallet?: string }): Promise<{ from: string; ticket: string }>;
export declare function hire(id: number | string, input: string, o?: HireOptions): Promise<HireResult>;
