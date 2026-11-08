// server.mjs 의 타입 선언(테스트에서 import 할 때 사용).
export interface ChatResult {
  status: number;
  body: any;
}
export interface BackendResult {
  text?: string;
  inputTokens?: number;
  outputTokens?: number;
  error?: string;
  status?: number;
}
export function handleChat(
  body: unknown,
  deps?: { runClaude: typeof runClaude; runCodex: typeof runCodex },
): Promise<ChatResult>;
export function runClaude(opts: { system: string; user: string; schema?: unknown; model?: string }): Promise<BackendResult>;
export function runCodex(opts: { system: string; user: string; schema?: unknown; wantJson?: boolean; model?: string }): Promise<BackendResult>;
export const server: import('node:http').Server;
