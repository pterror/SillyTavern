import { test } from '@jest/globals';
import { holdRun } from './hold-run.js';

test('holds the run until it is killed', () => holdRun('jest-a'));
