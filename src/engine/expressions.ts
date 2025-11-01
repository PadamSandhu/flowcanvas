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

type TokenType =
  | 'OR'
  | 'AND'
  | 'NOT'
  | 'LPAREN'
  | 'RPAREN'
  | 'LBRACKET'
  | 'RBRACKET'
  | 'COMMA'
  | 'OP'
  | 'STRING'
  | 'NUMBER'
  | 'BOOLEAN'
  | 'NULL'
  | 'REF';

interface Token {
  type: TokenType;
  value: string;
}

function tokenizeExpression(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (expr.slice(i, i + 2) === '||') {
      tokens.push({ type: 'OR', value: '||' });
      i += 2;
      continue;
    }
    if (expr.slice(i, i + 2) === '&&') {
      tokens.push({ type: 'AND', value: '&&' });
      i += 2;
      continue;
    }
    if (expr.slice(i, i + 3) === '===' || expr.slice(i, i + 3) === '!==') {
      tokens.push({ type: 'OP', value: expr.slice(i, i + 3) });
      i += 3;
      continue;
    }
    if (
      expr.slice(i, i + 2) === '==' ||
      expr.slice(i, i + 2) === '!=' ||
      expr.slice(i, i + 2) === '>=' ||
      expr.slice(i, i + 2) === '<='
    ) {
      tokens.push({ type: 'OP', value: expr.slice(i, i + 2) });
      i += 2;
      continue;
    }
    if (ch === '>' || ch === '<') {
      tokens.push({ type: 'OP', value: ch });
      i += 1;
      continue;
    }
    if (ch === '!') {
      tokens.push({ type: 'NOT', value: '!' });
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: '(' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ')' });
      i += 1;
      continue;
    }
    if (ch === '[') {
      tokens.push({ type: 'LBRACKET', value: '[' });
      i += 1;
      continue;
    }
    if (ch === ']') {
      tokens.push({ type: 'RBRACKET', value: ']' });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'COMMA', value: ',' });
      i += 1;
      continue;
    }

    if (expr.slice(i, i + 2) === '{{') {
      const end = expr.indexOf('}}', i + 2);
      if (end === -1) {
        throw new Error(`Unterminated template expression in "${expr}"`);
      }
      const refPath = expr.slice(i + 2, end).trim();
      tokens.push({ type: 'REF', value: refPath });
      i = end + 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let str = '';
      while (j < expr.length && expr[j] !== quote) {
        if (expr[j] === '\\' && j + 1 < expr.length) {
          str += expr[j + 1];
          j += 2;
        } else {
          str += expr[j];
          j += 1;
        }
      }
      if (j >= expr.length) {
        throw new Error(`Unterminated string literal in "${expr}"`);
      }
      tokens.push({ type: 'STRING', value: str });
      i = j + 1;
      continue;
    }

    if (/[0-9-]/.test(ch)) {
      const numMatch = /^-?\d+(?:\.\d+)?/.exec(expr.slice(i));
      if (numMatch) {
        tokens.push({ type: 'NUMBER', value: numMatch[0] });
        i += numMatch[0].length;
        continue;
      }
    }

    const identMatch = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(expr.slice(i));
    if (identMatch) {
      const word = identMatch[0];
      if (word === 'true' || word === 'false') {
        tokens.push({ type: 'BOOLEAN', value: word });
      } else if (word === 'null') {
        tokens.push({ type: 'NULL', value: 'null' });
      } else if (word === 'contains' || word === 'in') {
        tokens.push({ type: 'OP', value: word });
      } else {
        tokens.push({ type: 'REF', value: word });
      }
      i += word.length;
      continue;
    }

    throw new Error(`Unexpected token "${ch}" in expression "${expr}"`);
  }

  return tokens;
}

class ExpressionParser {
  private pos = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly context: ExpressionContext
  ) {}

  parse(): unknown {
    if (this.tokens.length === 0) return false;
    const value = this.parseOr();
    if (this.pos < this.tokens.length) {
      throw new Error(`Unexpected token "${this.tokens[this.pos].value}"`);
    }
    return value;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(): Token {
    const tok = this.tokens[this.pos];
    this.pos += 1;
    return tok;
  }

  private parseOr(): unknown {
    let left = this.parseAnd();
    while (this.peek()?.type === 'OR') {
      this.consume();
      const right = this.parseAnd();
      left = Boolean(left) || Boolean(right);
    }
    return left;
  }

  private parseAnd(): unknown {
    let left = this.parseUnary();
    while (this.peek()?.type === 'AND') {
      this.consume();
      const right = this.parseUnary();
      left = Boolean(left) && Boolean(right);
    }
    return left;
  }

  private parseUnary(): unknown {
    if (this.peek()?.type === 'NOT') {
      this.consume();
      return !Boolean(this.parseUnary());
    }
    return this.parseComparison();
  }

  private parseComparison(): unknown {
    const left = this.parsePrimary();
    if (this.peek()?.type === 'OP') {
      const op = this.consume().value;
      const right = this.parsePrimary();
      return applyComparison(op, left, right);
    }
    return left;
  }

  private parsePrimary(): unknown {
    const tok = this.peek();
    if (!tok) throw new Error('Unexpected end of expression');

    if (tok.type === 'LPAREN') {
      this.consume();
      const inner = this.parseOr();
      if (this.peek()?.type !== 'RPAREN') {
        throw new Error('Missing closing parenthesis');
      }
      this.consume();
      return inner;
    }

    if (tok.type === 'LBRACKET') {
      this.consume();
      const items: unknown[] = [];
      if (this.peek()?.type !== 'RBRACKET') {
        items.push(this.parsePrimary());
        while (this.peek()?.type === 'COMMA') {
          this.consume();
          items.push(this.parsePrimary());
        }
      }
      if (this.peek()?.type !== 'RBRACKET') {
        throw new Error('Missing closing bracket');
      }
      this.consume();
      return items;
    }

    this.consume();
    if (tok.type === 'STRING') return tok.value;
    if (tok.type === 'NUMBER') return Number(tok.value);
    if (tok.type === 'BOOLEAN') return tok.value === 'true';
    if (tok.type === 'NULL') return null;
    if (tok.type === 'REF') return resolvePath(this.context, tok.value);

    throw new Error(`Unexpected token "${tok.value}"`);
  }
}

function applyComparison(op: string, left: unknown, right: unknown): boolean {
  switch (op) {
    case '===':
      return left === right;
    case '!==':
      return left !== right;
    case '==':
      return left == right;
    case '!=':
      return left != right;
    case '>':
      return Number(left) > Number(right);
    case '>=':
      return Number(left) >= Number(right);
    case '<':
      return Number(left) < Number(right);
    case '<=':
      return Number(left) <= Number(right);
    case 'contains':
      if (Array.isArray(left)) return left.includes(right);
      if (typeof left === 'string') return left.includes(String(right));
      return false;
    case 'in':
      if (Array.isArray(right)) return right.includes(left);
      if (typeof right === 'string') return right.includes(String(left));
      return false;
    default:
      return false;
  }
}

export function evaluateCondition(
  expression: string,
  context: ExpressionContext
): boolean {
  const tokens = tokenizeExpression(expression);
  const parser = new ExpressionParser(tokens, context);
  return Boolean(parser.parse());
}
