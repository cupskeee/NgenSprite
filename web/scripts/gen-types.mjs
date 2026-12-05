// Generates src/api/types.gen.ts from the JSON Schema exported by scripts/gen_schema.py.
import { compile } from 'json-schema-to-typescript';
import { readFileSync, writeFileSync } from 'node:fs';

const schema = JSON.parse(readFileSync(new URL('../src/api/schema.json', import.meta.url), 'utf8'));
const defs = schema.$defs ?? {};
const root = { title: 'Contracts', type: 'object', properties: Object.fromEntries(Object.keys(defs).map((k) => [k, { $ref: `#/$defs/${k}` }])), $defs: defs, additionalProperties: false };
const ts = await compile(root, 'Contracts', { bannerComment: '/* Generated from the Python pydantic contracts (scripts/gen_schema.py). Do not edit. */', additionalProperties: false, unreachableDefinitions: true });
writeFileSync(new URL('../src/api/types.gen.ts', import.meta.url), ts);
console.log('wrote src/api/types.gen.ts');
