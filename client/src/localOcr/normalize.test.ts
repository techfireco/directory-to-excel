import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanText, parsePageIdentifier, readPhoneField, readTextField } from './normalize';

const sure = (text: string) => ({ text, confidence: 0.99, minCharConfidence: 0.95 });

test('cleanText upper-cases small caps and fixes comma and ampersand spacing', () => {
  assert.equal(cleanText('Nh-8,Jatepur'), 'NH-8, JATEPUR');
  assert.equal(cleanText('Andhra&Telengana'), 'ANDHRA & TELENGANA');
  assert.equal(cleanText('  ..Aslali  '), 'ASLALI');
});

test('cleanText keeps abbreviation full stops but drops leader dots after long words', () => {
  assert.equal(cleanText('Shivam Tpt. Co.'), 'SHIVAM TPT. CO.');
  assert.equal(cleanText('Bareja, Ahd.'), 'BAREJA, AHD.');
  assert.equal(cleanText('Shree Roadlines.'), 'SHREE ROADLINES');
  assert.equal(cleanText('Sarkar Roadways .'), 'SARKAR ROADWAYS');
});

test('a clean 10-digit phone is accepted without a review note', () => {
  assert.deepEqual(readPhoneField('phone1', sure('9558083907')), { value: '9558083907', issue: null });
});

test('a phone that is not 10 digits is left blank, never guessed', () => {
  const reading = readPhoneField('phone2', sure('955808390'));
  assert.equal(reading.value, '');
  assert.equal(reading.issue, 'Phone 2 unclear (read 955808390)');
});

test('a weak phone read is kept but flagged', () => {
  const reading = readPhoneField('phone1', { text: '9558083907', confidence: 0.95, minCharConfidence: 0.3 });
  assert.equal(reading.value, '9558083907');
  assert.equal(reading.issue, 'Phone 1 low confidence');
});

test('a second model disagreeing flags the field and shows its reading', () => {
  const phone = readPhoneField('phone1', { ...sure('9558083907'), alternative: '9558088907' });
  const text = readTextField('officeLocation', { ...sure('Aslau'), alternative: 'ASLALI' });

  assert.equal(phone.value, '9558083907');
  assert.equal(phone.issue, 'Phone 1 check (other reading: 9558088907)');
  assert.equal(text.value, 'ASLAU');
  assert.equal(text.issue, 'Office Location check (other reading: ASLALI)');
});

test('an absent field has no value and no review note', () => {
  assert.deepEqual(readPhoneField('phone2', null), { value: '', issue: null });
  assert.deepEqual(readTextField('routeArea', null), { value: '', issue: null });
});

test('parsePageIdentifier pulls the printed page id out of a footer read', () => {
  assert.equal(parsePageIdentifier('Ahd -40'), 'AHD - 40');
  assert.equal(parsePageIdentifier('—AHD – 7—'), 'AHD - 7');
  assert.equal(parsePageIdentifier('no id here'), null);
});
