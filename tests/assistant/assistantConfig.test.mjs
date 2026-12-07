import assert from 'node:assert/strict';
import test from 'node:test';
import { isAssistantEnabled } from '../../src/features/assistant/config.js';

test('EXPO_PUBLIC_ASSISTANT_ENABLED is opt-in', () => {
  const previous = process.env.EXPO_PUBLIC_ASSISTANT_ENABLED;
  try {
    for (const [value, expected] of [
      [undefined, false], ['', false], ['false', false], ['0', false], ['nao', false],
      ['true', true], [' TRUE ', true], ['1', true], ['on', true], ['yes', true],
    ]) {
      if (value === undefined) {
        delete process.env.EXPO_PUBLIC_ASSISTANT_ENABLED;
      } else {
        process.env.EXPO_PUBLIC_ASSISTANT_ENABLED = value;
      }
      assert.equal(isAssistantEnabled(), expected, `valor ${JSON.stringify(value)}`);
    }
  } finally {
    if (previous === undefined) {
      delete process.env.EXPO_PUBLIC_ASSISTANT_ENABLED;
    } else {
      process.env.EXPO_PUBLIC_ASSISTANT_ENABLED = previous;
    }
  }
});
