export interface ExpressionContext {
  input: Record<string, unknown>;
  steps: Record<string, { output?: unknown; status?: string }>;
  run?: { id: string; workflowId: string; workflowVersion: number };
  env?: Record<string, string | undefined>;
}

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function resolvePath(context: ExpressionContext, rawPath: string): unknown {
  const parts = rawPath
    .trim()
    .split('.')
    .filter((segment) => segment.length > 0);
  if (parts.length === 0) return undefined;

  let current: unknown = context;
  for (const part of parts) {
    if (BLOCKED_KEYS.has(part)) return undefined;
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined;
      current = current[idx];
      continue;
    }
    if (typeof current === 'object') {
      const record = current as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(record, part)) return undefined;
      current = record[part];
      continue;
    }
    return undefined;
  }
  return current;
}

const FULL_EXPR_RE = /^\{\{\s*([^{}]+?)\s*\}\}$/;
const INLINE_EXPR_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

export function resolveTemplateString(template: string, context: ExpressionContext): unknown {
  const fullMatch = FULL_EXPR_RE.exec(template.trim());
  if (fullMatch && template.trim() === fullMatch[0]) {
    return resolvePath(context, fullMatch[1]);
  }
  return template.replace(INLINE_EXPR_RE, (_match, exprPath: string) => {
    const resolved = resolvePath(context, exprPath);
    if (resolved === undefined || resolved === null) return '';
    if (typeof resolved === 'object') return JSON.stringify(resolved);
    return String(resolved);
  });
}

export function resolveValue(value: unknown, context: ExpressionContext): unknown {
  if (typeof value === 'string') {
    return resolveTemplateString(value, context);
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveValue(item, context));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (BLOCKED_KEYS.has(k)) continue;
      out[k] = resolveValue(v, context);
    }
    return out;
  }
  return value;
}

