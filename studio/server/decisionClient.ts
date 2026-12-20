import type { DecisionAnswer } from '../src/shared/types.ts';

export type DecisionQuestion =
  | {
      type: 'noul';
      instructions: string;
      criteria?: {
        true_description: string;
        false_description: string;
      };
    }
  | {
      type: 'choice';
      instructions: string;
      criteria: Record<string, string>;
    }
  | {
      type: 'score';
      instructions: string;
      criteria: string[];
    };

export interface DecisionApiRequest {
  model: string;
  input: string;
  questions: Record<string, DecisionQuestion>;
  signal?: AbortSignal;
}

export interface DecisionApiUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedUsd: number;
}

export interface DecisionApiResponse {
  answers: Record<string, DecisionAnswer>;
  usage: DecisionApiUsage;
  latencyMs: number;
}

export interface DecisionTransport {
  evaluate(req: DecisionApiRequest): Promise<DecisionApiResponse>;
}

export type DecisionClientErrorCode =
  | 'missing_api_key'
  | 'auth_error'
  | 'rate_limited'
  | 'timeout'
  | 'network_error'
  | 'invalid_response'
  | 'api_error';

export class DecisionClientError extends Error {
  code: DecisionClientErrorCode;
  status?: number;

  constructor(code: DecisionClientErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'DecisionClientError';
    this.code = code;
    this.status = status;
  }
}

export const GEMINI_DECISIONS_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/decisions';
export const GEMINI_DECISION_INPUT_COST_PER_M = 0.1;

function parseProbMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
    }
  }
  return out;
}

function parseAnswer(raw: unknown): DecisionAnswer | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.type === 'noul' && typeof obj.noul === 'number' && Number.isFinite(obj.noul)) {
    const confidence =
      typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)
        ? obj.confidence
        : Math.max(obj.noul, 1 - obj.noul);
    return { type: 'noul', noul: obj.noul, confidence };
  }
  if (obj.type === 'choice' && typeof obj.choice === 'string') {
    const probabilities = parseProbMap(obj.probabilities);
    const confidence =
      typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)
        ? obj.confidence
        : probabilities[obj.choice] ?? 0;
    return { type: 'choice', choice: obj.choice, probabilities, confidence };
  }
  if (obj.type === 'score' && typeof obj.score === 'number' && Number.isFinite(obj.score)) {
    const probabilities = parseProbMap(obj.probabilities);
    const legend: Record<string, string> = {};
    if (obj.legend && typeof obj.legend === 'object') {
      for (const [k, v] of Object.entries(obj.legend as Record<string, unknown>)) {
        if (typeof v === 'string') legend[k] = v;
      }
    }
    const confidence =
      typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)
        ? obj.confidence
        : Math.max(0, ...Object.values(probabilities));
    return { type: 'score', score: obj.score, legend, probabilities, confidence };
  }
  return null;
}

export class GeminiDecisionsTransport implements DecisionTransport {
  private readonly apiKey: string | null;
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: {
    apiKey: string | null | undefined;
    endpoint?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  }) {
    this.apiKey = opts.apiKey?.trim() || null;
    this.endpoint = opts.endpoint || GEMINI_DECISIONS_ENDPOINT;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  }

  async evaluate(req: DecisionApiRequest): Promise<DecisionApiResponse> {
    if (!this.apiKey) {
      throw new DecisionClientError(
        'missing_api_key',
        'No Gemini API key configured. Set GEMINI_API_KEY or add a local BYOK key in Settings.'
      );
    }

    const startMs = Date.now();
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const signal = req.signal
      ? AbortSignal.any([timeoutSignal, req.signal])
      : timeoutSignal;

    let resp: Response;
    try {
      resp = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify({
          model: req.model,
          input: req.input,
          questions: req.questions,
        }),
        signal,
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new DecisionClientError(
          'timeout',
          `Decisions API request timed out after ${this.timeoutMs}ms.`
        );
      }
      throw new DecisionClientError(
        'network_error',
        `Network error reaching Decisions API: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (!resp.ok) {
      let detail = `HTTP ${resp.status}`;
      try {
        const text = await resp.text();
        if (text) {
          try {
            const parsed = JSON.parse(text) as { error?: { message?: string } };
            detail = parsed?.error?.message || text.slice(0, 240);
          } catch {
            detail = text.slice(0, 240);
          }
        }
      } catch {
        // keep HTTP status
      }
      if (resp.status === 401 || resp.status === 403) {
        throw new DecisionClientError('auth_error', `API key rejected: ${detail}`, resp.status);
      }
      if (resp.status === 429) {
        throw new DecisionClientError('rate_limited', `Rate limited: ${detail}`, resp.status);
      }
      throw new DecisionClientError('api_error', `Decisions API failed (${resp.status}): ${detail}`, resp.status);
    }

    let payload: unknown;
    try {
      payload = await resp.json();
    } catch {
      throw new DecisionClientError('invalid_response', 'Decisions API returned invalid JSON.');
    }

    if (!payload || typeof payload !== 'object') {
      throw new DecisionClientError('invalid_response', 'Decisions API returned unexpected payload.');
    }

    const body = payload as {
      answers?: Record<string, unknown>;
      usage?: {
        total_input_tokens?: number;
        total_output_tokens?: number;
        total_tokens?: number;
      };
    };

    if (!body.answers || typeof body.answers !== 'object') {
      throw new DecisionClientError('invalid_response', 'Decisions API response missing answers map.');
    }

    const answers: Record<string, DecisionAnswer> = {};
    for (const [qId, rawAns] of Object.entries(body.answers)) {
      const parsed = parseAnswer(rawAns);
      if (parsed) answers[qId] = parsed;
    }

    if (Object.keys(answers).length === 0) {
      throw new DecisionClientError('invalid_response', 'Decisions API returned no valid answers.');
    }

    const inputTokens =
      typeof body.usage?.total_input_tokens === 'number' && Number.isFinite(body.usage.total_input_tokens)
        ? body.usage.total_input_tokens
        : 0;
    const outputTokens =
      typeof body.usage?.total_output_tokens === 'number' && Number.isFinite(body.usage.total_output_tokens)
        ? body.usage.total_output_tokens
        : 0;
    const totalTokens =
      typeof body.usage?.total_tokens === 'number' && Number.isFinite(body.usage.total_tokens)
        ? body.usage.total_tokens
        : inputTokens + outputTokens;

    return {
      answers,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens,
        estimatedUsd: (inputTokens / 1_000_000) * GEMINI_DECISION_INPUT_COST_PER_M,
      },
      latencyMs: Date.now() - startMs,
    };
  }
}

export async function testDecisionConnection(
  transport: DecisionTransport,
  model: string
): Promise<{
  ok: boolean;
  model: string;
  latencyMs: number;
  usage?: DecisionApiUsage;
  sampleProb?: number;
  error?: string;
}> {
  const startMs = Date.now();
  try {
    const res = await transport.evaluate({
      model,
      input: 'Updated data/enemies.json to increase boss parry window from 120ms to 180ms.',
      questions: {
        is_gameplay_change: {
          type: 'noul',
          instructions: 'Does this describe a player-facing gameplay change?',
          criteria: {
            true_description: 'Affects combat, balance, visuals, audio, UI, or level behavior.',
            false_description: 'Only docs, formatting, build config, or internal refactoring.',
          },
        },
      },
    });
    const ans = res.answers.is_gameplay_change;
    return {
      ok: true,
      model,
      latencyMs: res.latencyMs,
      usage: res.usage,
      ...(ans?.type === 'noul' ? { sampleProb: ans.noul } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      model,
      latencyMs: Date.now() - startMs,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
