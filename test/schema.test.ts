import { describe, expect, it } from 'vitest';
import { isSoftError } from '../src/connect.js';
import { looksEmpty } from '../src/probes.js';

describe('isSoftError', () => {
  it('recognizes errors returned as plain text', () => {
    expect(isSoftError('Error: repo not found')).toBe(true);
    expect(isSoftError("# test\n\n- Error: Could not find repo 'test' as model, dataset, or space.")).toBe(true);
    expect(isSoftError('**Error:** invalid id')).toBe(true);
  });
  it('does not treat long content that mentions errors as an error', () => {
    const doc = `# Handling errors in Azure Functions\n\n${'Retry policies explained. '.repeat(40)}\n- Error: shown when the trigger fails`;
    expect(isSoftError(doc)).toBe(false);
    expect(isSoftError('Here are 3 results about error handling')).toBe(false);
  });
});
import { buildBaseline, caseVariant, misspell, readOnlyStatus, sampleValue } from '../src/schema.js';

describe('looksEmpty', () => {
  it('detects empty structures', () => {
    expect(looksEmpty('[]')).toBe(true);
    expect(looksEmpty('{"total_count":0,"incomplete_results":false,"items":[]}')).toBe(true);
    expect(looksEmpty('No issues found for your query.')).toBe(true);
    expect(looksEmpty('')).toBe(true);
  });
  it('does not mistake content that mentions "no results" for an empty answer (GitHub scan false positive)', () => {
    const issue = JSON.stringify({ number: 3759, title: 'Silent no-op writes', body: 'When there are no results found, the tool…'.repeat(20) });
    expect(looksEmpty(issue)).toBe(false);
    expect(looksEmpty(JSON.stringify([{ number: 4165, body: 'no items found in cache' }]))).toBe(false);
    expect(looksEmpty(`Long reply. ${'x'.repeat(300)} No results found in archive.`)).toBe(false);
  });
});

describe('misspell', () => {
  it('flips camelCase to snake_case', () => expect(misspell('perPage', ['perPage'])).toBe('per_page'));
  it('flips snake_case to camelCase', () => expect(misspell('issue_number', ['issue_number'])).toBe('issueNumber'));
  it('toggles a plural', () => {
    expect(misspell('labels', ['labels'])).toBe('label');
    expect(misspell('repo', ['repo'])).toBe('repos');
  });
  it('never returns an existing name', () => expect(misspell('repo', ['repo', 'repos'])).toBe('repo_x'));
});

describe('caseVariant', () => {
  it('capitalizes a lowercase value', () => expect(caseVariant('open')).toBe('Open'));
  it('skips variants that are themselves valid', () => expect(caseVariant('open', ['Open'])).toBe('OPEN'));
  it('lowercases an uppercase value', () => expect(caseVariant('OPEN')).toBe('Open'));
});

describe('sampleValue / buildBaseline', () => {
  it('prefers default, then enum, then type', () => {
    expect(sampleValue({ type: 'string', default: 'x' })).toBe('x');
    expect(sampleValue({ type: 'string', enum: ['a', 'b'] })).toBe('a');
    expect(sampleValue({ type: 'integer', minimum: 3 })).toBe(3);
    expect(sampleValue({ type: ['null', 'boolean'] })).toBe(false);
  });
  it('fills only required fields', () => {
    const tool = {
      name: 't',
      inputSchema: { type: 'object', properties: { q: { type: 'string' }, n: { type: 'integer' } }, required: ['q'] },
    };
    expect(buildBaseline(tool)).toEqual({ q: 'test' });
  });
  it('uses a fixture when given', () => {
    expect(buildBaseline({ name: 't', inputSchema: {} }, { owner: 'acme' })).toEqual({ owner: 'acme' });
  });
});

describe('readOnlyStatus', () => {
  it('trusts annotations first', () => {
    expect(readOnlyStatus({ name: 'delete_all', inputSchema: {}, annotations: { readOnlyHint: true } }).readOnly).toBe(true);
    expect(readOnlyStatus({ name: 'list_x', inputSchema: {}, annotations: { destructiveHint: true } }).readOnly).toBe(false);
  });
  it('falls back to read-like names', () => {
    expect(readOnlyStatus({ name: 'list_commits', inputSchema: {} }).readOnly).toBe(true);
    expect(readOnlyStatus({ name: 'getUser', inputSchema: {} }).readOnly).toBe(true);
    expect(readOnlyStatus({ name: 'update_issue', inputSchema: {} }).readOnly).toBe(false);
    expect(readOnlyStatus({ name: 'listener_reset', inputSchema: {} }).readOnly).toBe(false);
  });
});
