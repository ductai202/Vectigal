import { ApiError } from '../api/api';

export interface ProviderPreset {
  id: string;
  protocol: string;
  baseUrl: string;
  defaultName: string;
  credentialRef: string;
  billingMode: 'tracked_ledger' | 'free' | 'external_synced';
  exampleModel: string;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'openrouter',
    protocol: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultName: 'OpenRouter Free Pool',
    credentialRef: 'openrouter_free',
    billingMode: 'free',
    exampleModel: 'meta-llama/llama-3.3-70b-instruct:free',
  },
  {
    id: 'groq',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultName: 'Groq Fast',
    credentialRef: 'groq',
    billingMode: 'free',
    exampleModel: 'llama-3.3-70b-versatile',
  },
  {
    id: 'deepseek',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com',
    defaultName: 'DeepSeek Main',
    credentialRef: 'deepseek',
    billingMode: 'tracked_ledger',
    exampleModel: 'deepseek-chat',
  },
  {
    id: 'gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultName: 'Google Gemini Studio',
    credentialRef: 'gemini',
    billingMode: 'tracked_ledger',
    exampleModel: 'gemini-2.5-flash',
  },
  {
    id: 'ollama',
    protocol: 'openai_compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultName: 'Ollama Local GPU',
    credentialRef: '',
    billingMode: 'free',
    exampleModel: 'qwen2.5:14b',
  },
  {
    id: 'custom',
    protocol: 'openai_compatible',
    baseUrl: '',
    defaultName: '',
    credentialRef: '',
    billingMode: 'tracked_ledger',
    exampleModel: '',
  },
];

export function statusTagClass(status: string): string {
  switch (status) {
    case 'usable':
      return 'go';
    case 'rate_limited':
    case 'degraded':
      return 'warn';
    case 'out_of_funds':
    case 'blocked':
    case 'open_circuit':
      return 'error';
    default:
      return '';
  }
}

export function statusDotClass(status: string): string {
  switch (status) {
    case 'usable':
      return '';
    case 'rate_limited':
    case 'degraded':
      return 'warn';
    case 'out_of_funds':
    case 'blocked':
    case 'open_circuit':
      return 'stop';
    default:
      return 'off';
  }
}

export function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000_000) {
    return `${(tokens / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  }
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  }
  return String(tokens);
}

/** Denominator for credit meters and lanes: uses external_limit_micro_usd when available for external_synced accounts. */
export function creditLimit(
  billingMode: string,
  fundedMicroUsd: number,
  externalLimitMicroUsd: number | null | undefined,
): number {
  if (billingMode === 'external_synced') {
    return externalLimitMicroUsd ?? fundedMicroUsd;
  }
  return fundedMicroUsd;
}

/** Spent amount for credit meters and lanes: computes max(0, limit - remaining) for external_synced accounts when limit is known. */
export function creditSpent(
  billingMode: string,
  ledgerSpentMicroUsd: number,
  remainingMicroUsd: number,
  externalLimitMicroUsd: number | null | undefined,
): number {
  if (billingMode === 'external_synced' && externalLimitMicroUsd != null) {
    return Math.max(0, externalLimitMicroUsd - remainingMicroUsd);
  }
  return ledgerSpentMicroUsd;
}

/** Percentage of funded credits still remaining (0..100). */
export function creditRemainingPercent(remaining: number, funded: number, billingMode: string): number {
  if (billingMode === 'free') {
    return 100;
  }
  if (funded <= 0) {
    return remaining > 0 ? 100 : 0;
  }
  return Math.max(0, Math.min(100, Math.round((remaining / funded) * 100)));
}

/** Percentage of funded credits spent (0..100) for the Vectigal credit gate lane. */
export function creditSpentPercent(spent: number, funded: number): number {
  if (funded <= 0) {
    return spent > 0 ? 100 : 0;
  }
  return Math.max(0, Math.min(100, Math.round((spent / funded) * 100)));
}

export function creditMeterClass(status: string, remainingPercent: number, billingMode: string): string {
  if (status === 'out_of_funds' || status === 'blocked' || status === 'open_circuit') {
    return 'stop';
  }
  if (status === 'rate_limited' || status === 'degraded') {
    return 'warn';
  }
  if (billingMode !== 'free' && remainingPercent <= 15) {
    return 'warn';
  }
  return '';
}

export function providerEtag(rowVersion: number): string {
  return `"${rowVersion}"`;
}

export function providerValidationMessage(error: ApiError): string {
  const parts = Object.entries(error.fields).flatMap(([field, msgs]) => msgs.map((m) => `${field}: ${m}`));
  return parts.length > 0 ? parts.join(' ') : error.message;
}
