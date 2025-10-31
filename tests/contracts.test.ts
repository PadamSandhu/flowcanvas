import { describe, expect, it } from 'vitest';
import {
  ContractValidationError,
  validateStepContract
} from '../src/engine/contracts';
import { ContractSchemaDef } from '../src/shared/types';

const payoutContract: ContractSchemaDef = {
  type: 'object',
  additionalProperties: false,
  properties: {
    vendorId: { type: 'string', required: true, min: 3 },
    amount: { type: 'number', required: true, min: 1, max: 500000 },
    currency: { type: 'string', required: true, enum: ['USD', 'EUR', 'GBP'] },
    priority: { type: 'boolean', required: false }
  }
};

describe('Step Zod contract validation', () => {
  it('accepts valid structured step payloads', () => {
    const validated = validateStepContract('score_risk', 'input', payoutContract, {
      vendorId: 'vnd_harbor_cloud',
      amount: 12500,
      currency: 'USD'
    });
    expect(validated).toEqual({
      vendorId: 'vnd_harbor_cloud',
      amount: 12500,
      currency: 'USD'
    });
  });

  it('rejects missing fields, enum violations, and unknown properties', () => {
    expect(() =>
      validateStepContract('score_risk', 'output', payoutContract, {
        vendorId: 'ab',
        amount: 0,
        currency: 'JPY',
        extraField: 'disallowed'
      })
    ).toThrowError(ContractValidationError);
  });

  it('validates nested object and array item constraints', () => {
    const nestedContract: ContractSchemaDef = {
      type: 'object',
      properties: {
        lineItems: {
          type: 'array',
          required: true,
          min: 1,
          items: {
            type: 'object',
            required: true,
            properties: {
              sku: { type: 'string', required: true },
              qty: { type: 'number', required: true, min: 1 }
            }
          }
        }
      }
    };

    expect(
      validateStepContract('batch', 'input', nestedContract, {
        lineItems: [{ sku: 'settlement-fee', qty: 2 }]
      })
    ).toEqual({ lineItems: [{ sku: 'settlement-fee', qty: 2 }] });

    expect(() =>
      validateStepContract('batch', 'input', nestedContract, {
        lineItems: []
      })
    ).toThrowError(ContractValidationError);
  });
});
