import type { Action, Plugin } from '@elizaos/core';
export * from './client.js';
export declare function readHire(text: string): { id: number; input: string } | null;
export declare const findAgentsAction: Action;
export declare const hireAgentAction: Action;
export declare const zeroluxPlugin: Plugin;
export default zeroluxPlugin;
