import { test } from 'vite-plus/test';
import { holdRun } from './hold-run.js';

test('holds the run until it is killed', () => holdRun('vitest-b'));
