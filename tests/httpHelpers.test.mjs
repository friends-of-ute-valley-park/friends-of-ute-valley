import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { errorResponse, isValidEmail, jsonResponse, readJsonFields, sanitizeSingleLine } from '../src/utils/http.ts';

function jsonRequest(url, body, headers = {}) {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body,
  });
}

await describe('Cloudflare function HTTP helpers', async () => {
  await it('sanitizes control characters into single spaces and trims', () => {
    assert.equal(sanitizeSingleLine('  Jane\r\n\tDoe\x00  '), 'Jane Doe');
    assert.equal(sanitizeSingleLine('\n\r\t'), '');
  });

  await it('accepts ordinary email addresses and rejects malformed or unsafe ones', () => {
    assert.equal(isValidEmail('volunteer@example.com'), true);
    assert.equal(isValidEmail('trail+steward@fuvp.org'), true);
    assert.equal(isValidEmail('not-an-email'), false);
    assert.equal(isValidEmail('missing-domain@'), false);
    assert.equal(isValidEmail('short-tld@example.c'), false);
    assert.equal(isValidEmail('bad\n@example.com'), false);
    assert.equal(isValidEmail('a,b@example.com'), false);
    assert.equal(isValidEmail('<user@example.com>'), false);
    assert.equal(isValidEmail(`${'a'.repeat(245)}@example.com`), false);
  });

  await it('creates non-cacheable JSON responses and error responses with the requested status', async () => {
    const response = jsonResponse({ status: true });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'application/json');
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await response.json(), { status: true });

    const error = errorResponse('Bad input.', 422);
    assert.equal(error.status, 422);
    assert.equal(error.headers.get('Content-Type'), 'application/json');
    assert.equal(error.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await error.json(), { status: false, message: 'Bad input.' });
  });

  await it('parses valid same-origin JSON string fields and drops non-string values', async () => {
    const req = jsonRequest(
      'https://fuvp.org/contact-form',
      JSON.stringify({
        name: 'Jane',
        count: 3,
        flag: true,
        empty: null,
        nested: { toString: null },
        list: ['a'],
      }),
      { Origin: 'https://fuvp.org', 'Sec-Fetch-Site': 'same-origin' },
    );

    const result = await readJsonFields(req);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.fields.get('name'), 'Jane');
      assert.equal(result.fields.size, 1);
    }
  });

  await it('rejects cross-origin requests via Origin or Sec-Fetch-Site', async () => {
    const badOrigin = await readJsonFields(jsonRequest('https://fuvp.org/contact-form', '{}', { Origin: 'https://evil.example' }));
    assert.equal(badOrigin.ok, false);
    if (!badOrigin.ok) assert.equal(badOrigin.response.status, 403);

    const badFetchSite = await readJsonFields(jsonRequest('https://fuvp.org/contact-form', '{}', { 'Sec-Fetch-Site': 'cross-site' }));
    assert.equal(badFetchSite.ok, false);
    if (!badFetchSite.ok) assert.equal(badFetchSite.response.status, 403);
  });

  await it('rejects non-JSON content types with 415', async () => {
    const req = new Request('https://fuvp.org/contact-form', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'name=Jane',
    });

    const result = await readJsonFields(req);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.response.status, 415);
  });

  await it('rejects oversized Content-Length and oversized streamed bodies with 413', async () => {
    const byHeader = await readJsonFields(jsonRequest('https://fuvp.org/email-signup', '{}', { 'Content-Length': '5000' }), 2048);
    assert.equal(byHeader.ok, false);
    if (!byHeader.ok) assert.equal(byHeader.response.status, 413);

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('{"name":"'));
        controller.enqueue(encoder.encode('a'.repeat(300)));
        controller.enqueue(encoder.encode('"}'));
        controller.close();
      },
    });
    const streamedReq = new Request('https://fuvp.org/email-signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: stream,
      duplex: 'half',
    });

    const byStream = await readJsonFields(streamedReq, 128);
    assert.equal(byStream.ok, false);
    if (!byStream.ok) assert.equal(byStream.response.status, 413);
  });

  await it('rejects malformed or non-object JSON payloads with 400', async () => {
    for (const badBody of ['{not-json', '[]', '"hello"', '123', 'null']) {
      const result = await readJsonFields(jsonRequest('https://fuvp.org/contact-form', badBody));
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.response.status, 400);
    }
  });
});
