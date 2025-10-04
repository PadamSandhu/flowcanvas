import { z } from 'zod';
import { ContractFieldDef, ContractSchemaDef } from '../shared/types';

export interface ContractIssue {
  path: string;
  message: string;
}

export class ContractValidationError extends Error {
  readonly stepId: string;
  readonly phase: 'input' | 'output';
  readonly issues: ContractIssue[];

  constructor(
    stepId: string,
    phase: 'input' | 'output',
    issues: ContractIssue[]
  ) {
    const summary = issues.map((i) => `${i.path || '<root>'}: ${i.message}`).join('; ');
    super(`Step "${stepId}" ${phase} contract failed: ${summary}`);
    this.name = 'ContractValidationError';
    this.stepId = stepId;
    this.phase = phase;
    this.issues = issues;
  }
}

function buildFieldSchema(def: ContractFieldDef): z.ZodTypeAny {
  let base: z.ZodTypeAny;

  switch (def.type) {
    case 'string': {
      if (def.enum && def.enum.length > 0) {
        const values = def.enum.map(String) as [string, ...string[]];
        base = z.enum(values);
      } else {
        let s = z.string();
        if (typeof def.min === 'number') s = s.min(def.min);
        if (typeof def.max === 'number') s = s.max(def.max);
        base = s;
      }
      break;
    }
    case 'number': {
      let n = z.number().finite();
      if (typeof def.min === 'number') n = n.min(def.min);
      if (typeof def.max === 'number') n = n.max(def.max);
      if (def.enum && def.enum.length > 0) {
        const allowed = new Set(def.enum.map(Number));
        base = n.refine((val) => allowed.has(val), {
          message: `Expected one of [${Array.from(allowed).join(', ')}]`
        });
      } else {
        base = n;
      }
      break;
    }
    case 'boolean': {
      base = z.boolean();
      break;
    }
    case 'array': {
      const itemSchema = def.items ? buildFieldSchema(def.items) : z.unknown();
      let arr = z.array(itemSchema);
      if (typeof def.min === 'number') arr = arr.min(def.min);
      if (typeof def.max === 'number') arr = arr.max(def.max);
      base = arr;
      break;
    }
    case 'object': {
      if (def.properties) {
        const shape: Record<string, z.ZodTypeAny> = {};
        for (const [key, propDef] of Object.entries(def.properties)) {
          shape[key] = buildFieldSchema(propDef);
        }
        base = z.object(shape).passthrough();
      } else {
        base = z.record(z.unknown());
      }
      break;
    }
    default: {
      base = z.unknown();
      break;
    }
  }

  return def.required ? base : base.optional();
}

export function buildZodSchema(schemaDef: ContractSchemaDef): z.ZodTypeAny {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const [key, fieldDef] of Object.entries(schemaDef.properties)) {
    shape[key] = buildFieldSchema(fieldDef);
  }
  const obj = z.object(shape);
  return schemaDef.additionalProperties === false ? obj.strict() : obj.passthrough();
}

export function validateStepContract(
  stepId: string,
  phase: 'input' | 'output',
  schemaDef: ContractSchemaDef | undefined,
  data: unknown
): unknown {
  if (!schemaDef) return data;
  const validator = buildZodSchema(schemaDef);
  const parsed = validator.safeParse(data);
  if (!parsed.success) {
    const issues: ContractIssue[] = parsed.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message
    }));
    throw new ContractValidationError(stepId, phase, issues);
  }
  return parsed.data;
}
