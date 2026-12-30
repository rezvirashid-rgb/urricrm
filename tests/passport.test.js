// Reading the code lines of a passport. The sample is the public ICAO specimen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readMrz } from '../shared/mrz.js';

const A = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<', B = 'L898902C36UTO7408122F1204159ZE184226B<<<<<10';

test('the specimen reads correctly, with spaces and small letters allowed', () => {
  const r = readMrz(`${A.toLowerCase()}\n  ${B} \n`, '2026-12-30');
  assert.deepEqual(r, { name: 'Anna Maria Eriksson', passport_no: 'L898902C3', nationality: 'UTO', dob: '1974-08-12', gender: 'Female', passport_expiry: '2012-04-15' });
});

test('a mistyped digit is caught and nothing is filled in', () => {
  const r = readMrz(`${A}\n${B.replace('L898902C3', 'L898902C8')}`);
  assert.match(r.error, /passport number/); assert.equal(r.name, undefined);
  assert.match(readMrz('hello').error, /both lines/);
});
