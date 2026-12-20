// `bun packages/kit/scripts/write-tokens-css.ts`: rewrites src/tokens.css from src/tokens.ts.
import fs from 'node:fs';
import path from 'node:path';
import { TOKENS, tokensCss } from '../src/tokens.ts';

fs.writeFileSync(path.join(import.meta.dirname, '../src/tokens.css'), tokensCss(TOKENS));
