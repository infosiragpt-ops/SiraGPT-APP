'use strict';

/** The cloud computer opens for what can only be done on a website, never for the words of one. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { isLiveComputerUsePrompt } = require('../src/services/computer/login-handoff');
const { errands, answered } = require('./fixtures/computer-requests.json');

test('it opens for each errand', () => {
  assert.deepEqual(errands.filter((message) => !isLiveComputerUsePrompt(message)), []);
});

test('and stays closed for what is answered, made or talked about', () => {
  assert.deepEqual(answered.filter((message) => isLiveComputerUsePrompt(message)), []);
});
