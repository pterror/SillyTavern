import { test } from '@playwright/test';
import { holdRun } from './hold-run.js';

test('holds the run until it is killed', () => holdRun('playwright-a'));
