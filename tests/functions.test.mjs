import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { onRequestPost as contactFormPost } from '../functions/contact-form.ts';
import { onRequestPost as emailSignupPost } from '../functions/email-signup.ts';

const CONTACT_ENV = {
  TURNSTILE_SECRET_KEY: 'live-turnstile-secret',
  RESEND_API_KEY: 're_live_secret',
};

const SIGNUP_ENV = {
  SENDPULSE_CLIENT_ID: 'sp-client-id',
  SENDPULSE_CLIENT_SECRET: 'sp-client-secret',
  SENDPULSE_MAILING_LIST_ID: 'list/123',
  SENDPULSE_CONFIRMATION_ID: 'tpl-456',
};

function postJson(url, payload, headers = {}) {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  });
}

async function withMockFetch(handler, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

await describe('Pages Function: contact-form', async () => {
  await it('rejects cross-origin, wrong content-type, and oversized bodies before hitting upstream', async () => {
    let calls = 0;
    await withMockFetch(
      async () => {
        calls += 1;
        return Response.json({});
      },
      async () => {
        const crossOrigin = await contactFormPost({
          request: postJson('https://fuvp.org/contact-form', {}, { Origin: 'https://attacker.example' }),
          env: CONTACT_ENV,
        });
        assert.equal(crossOrigin.status, 403);

        const wrongType = await contactFormPost({
          request: new Request('https://fuvp.org/contact-form', {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain' },
            body: 'hello',
          }),
          env: CONTACT_ENV,
        });
        assert.equal(wrongType.status, 415);

        const oversized = await contactFormPost({
          request: postJson('https://fuvp.org/contact-form', { message: 'x'.repeat(20_000) }),
          env: CONTACT_ENV,
        });
        assert.equal(oversized.status, 413);
      },
    );
    assert.equal(calls, 0);
  });

  await it('validates fields locally with 0 upstream fetch calls', async () => {
    let calls = 0;
    const validBase = {
      name: 'Jane Doe',
      email: 'jane@example.com',
      category: 'Volunteer',
      message: 'Happy to help on Saturday.',
      turnstileToken: 'tok-123',
    };

    await withMockFetch(
      async () => {
        calls += 1;
        return Response.json({});
      },
      async () => {
        const cases = [
          { ...validBase, name: '   ' },
          { ...validBase, email: 'invalid-email' },
          { ...validBase, category: 'Unknown Category' },
          { ...validBase, message: 'x'.repeat(5001) },
          { ...validBase, turnstileToken: '' },
          { ...validBase, turnstileToken: 't'.repeat(2049) },
        ];

        for (const payload of cases) {
          const res = await contactFormPost({
            request: postJson('https://fuvp.org/contact-form', payload),
            env: CONTACT_ENV,
          });
          assert.equal(res.status, 400);
          const body = await res.json();
          assert.equal(body.status, false);
        }
      },
    );
    assert.equal(calls, 0);
  });

  await it('returns 500 when required environment secrets are missing', async () => {
    const res = await contactFormPost({
      request: postJson('https://fuvp.org/contact-form', {
        name: 'Jane Doe',
        email: 'jane@example.com',
        category: 'Volunteer',
        message: 'Hello',
        turnstileToken: 'tok-123',
      }),
      env: {},
    });
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { status: false, message: 'Failed to process request. Please try again later.' });
  });

  await it('rejects Turnstile failure, wrong hostname, or wrong action with JSON 403 without calling Resend', async () => {
    const turnstilePayloads = [
      { success: false, 'error-codes': ['invalid-input-response'] },
      { success: true, hostname: 'evil.example', action: 'contact' },
      { success: true, hostname: 'fuvp.org', action: 'other-action' },
    ];

    for (const turnstilePayload of turnstilePayloads) {
      const requestedUrls = [];
      await withMockFetch(
        async (url) => {
          requestedUrls.push(String(url));
          return Response.json(turnstilePayload);
        },
        async () => {
          const res = await contactFormPost({
            request: postJson('https://fuvp.org/contact-form', {
              name: 'Jane Doe',
              email: 'jane@example.com',
              category: 'Volunteer',
              message: 'Hello',
              turnstileToken: 'tok-123',
            }),
            env: CONTACT_ENV,
          });
          assert.equal(res.status, 403);
          assert.equal(res.headers.get('Content-Type'), 'application/json');
          assert.deepEqual(await res.json(), { status: false, message: 'CAPTCHA validation failed. Please try again.' });
        },
      );
      assert.deepEqual(requestedUrls, ['https://challenges.cloudflare.com/turnstile/v0/siteverify']);
    }
  });

  await it('allows the dummy Turnstile test secret only on localhost, never on production host', async () => {
    const dummyEnv = {
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
      RESEND_API_KEY: 're_test',
    };
    const payload = {
      name: 'Local Tester',
      email: 'tester@example.com',
      category: 'Other',
      message: 'Testing locally.',
      turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX',
    };

    await withMockFetch(
      async (url) => {
        if (String(url).includes('siteverify')) {
          return Response.json({ success: true, hostname: 'example.com' });
        }
        return Response.json({ id: 'email-1' });
      },
      async () => {
        const localRes = await contactFormPost({
          request: postJson('http://localhost/contact-form', payload),
          env: dummyEnv,
        });
        assert.equal(localRes.status, 200);

        const prodRes = await contactFormPost({
          request: postJson('https://fuvp.org/contact-form', payload),
          env: dummyEnv,
        });
        assert.equal(prodRes.status, 403);
      },
    );
  });

  await it('verifies Turnstile with remoteip and sends sanitized email via Resend on happy path', async () => {
    const calls = [];
    await withMockFetch(
      async (url, init) => {
        calls.push({ url: String(url), init });
        if (String(url).includes('siteverify')) {
          return Response.json({ success: true, hostname: 'fuvp.org', action: 'contact' });
        }
        return Response.json({ id: 'email-123' });
      },
      async () => {
        const res = await contactFormPost({
          request: postJson(
            'https://fuvp.org/contact-form',
            {
              name: 'Jane\r\nDoe',
              email: 'jane@example.com',
              category: 'Report a problem',
              message: 'Tree down on trail.',
              turnstileToken: 'tok-valid',
            },
            { 'CF-Connecting-IP': '203.0.113.10' },
          ),
          env: CONTACT_ENV,
        });

        assert.equal(res.status, 200);
        assert.equal(res.headers.get('Cache-Control'), 'no-store');
        assert.deepEqual(await res.json(), { status: true });
      },
    );

    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.equal(calls[0].init.body.get('secret'), 'live-turnstile-secret');
    assert.equal(calls[0].init.body.get('response'), 'tok-valid');
    assert.equal(calls[0].init.body.get('remoteip'), '203.0.113.10');

    assert.equal(calls[1].url, 'https://api.resend.com/emails');
    assert.equal(calls[1].init.headers.Authorization, 'Bearer re_live_secret');
    const sentEmail = JSON.parse(calls[1].init.body);
    assert.equal(sentEmail.from, 'contact@fuvp.org');
    assert.equal(sentEmail.to, 'contact@fuvp.org');
    assert.equal(sentEmail.subject, 'New Contact Form Submission from Jane Doe');
    assert.equal(sentEmail.text, 'Name: Jane Doe\nEmail: jane@example.com\nCategory: Report a problem\n\nMessage:\nTree down on trail.');
  });

  await it('returns 502 when Resend rejects or throws', async () => {
    const validRequest = () =>
      postJson('https://fuvp.org/contact-form', {
        name: 'Jane Doe',
        email: 'jane@example.com',
        category: 'Information',
        message: 'Question',
        turnstileToken: 'tok-valid',
      });

    await withMockFetch(
      async (url) => (String(url).includes('siteverify') ? Response.json({ success: true, hostname: 'fuvp.org', action: 'contact' }) : Response.json({ message: 'bad' }, { status: 422 })),
      async () => {
        const res = await contactFormPost({ request: validRequest(), env: CONTACT_ENV });
        assert.equal(res.status, 502);
      },
    );

    await withMockFetch(
      async (url) => {
        if (String(url).includes('siteverify')) {
          return Response.json({ success: true, hostname: 'fuvp.org', action: 'contact' });
        }
        throw new Error('network error');
      },
      async () => {
        const res = await contactFormPost({ request: validRequest(), env: CONTACT_ENV });
        assert.equal(res.status, 502);
      },
    );
  });
});

await describe('Pages Function: email-signup', async () => {
  await it('rejects cross-origin, wrong content-type, and >2KB payloads before hitting upstream', async () => {
    let calls = 0;
    await withMockFetch(
      async () => {
        calls += 1;
        return Response.json({});
      },
      async () => {
        const crossOrigin = await emailSignupPost({
          request: postJson('https://fuvp.org/email-signup', {}, { Origin: 'https://attacker.example' }),
          env: SIGNUP_ENV,
        });
        assert.equal(crossOrigin.status, 403);

        const wrongType = await emailSignupPost({
          request: new Request('https://fuvp.org/email-signup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'name=Jane&email=jane@example.com',
          }),
          env: SIGNUP_ENV,
        });
        assert.equal(wrongType.status, 415);

        const oversized = await emailSignupPost({
          request: postJson('https://fuvp.org/email-signup', { name: 'a'.repeat(2100), email: 'jane@example.com' }),
          env: SIGNUP_ENV,
        });
        assert.equal(oversized.status, 413);
      },
    );
    assert.equal(calls, 0);
  });

  await it('validates email and name locally with 0 upstream fetch calls', async () => {
    let calls = 0;
    await withMockFetch(
      async () => {
        calls += 1;
        return Response.json({});
      },
      async () => {
        for (const payload of [
          { name: 'Jane', email: 'not-valid' },
          { name: '   ', email: 'jane@example.com' },
          { name: 'x'.repeat(121), email: 'jane@example.com' },
        ]) {
          const res = await emailSignupPost({
            request: postJson('https://fuvp.org/email-signup', payload),
            env: SIGNUP_ENV,
          });
          assert.equal(res.status, 400);
        }
      },
    );
    assert.equal(calls, 0);
  });

  await it('returns 500 when SendPulse env variables are missing', async () => {
    const res = await emailSignupPost({
      request: postJson('https://fuvp.org/email-signup', { name: 'Jane', email: 'jane@example.com' }),
      env: {},
    });
    assert.equal(res.status, 500);
  });

  await it('exchanges OAuth token and subscribes flat { name, email } payload via SendPulse', async () => {
    const calls = [];
    await withMockFetch(
      async (url, init) => {
        calls.push({ url: String(url), init });
        if (String(url).endsWith('/oauth/access_token')) {
          return Response.json({ access_token: 'sp-token-xyz' });
        }
        return Response.json({ result: true });
      },
      async () => {
        const res = await emailSignupPost({
          request: postJson('https://fuvp.org/email-signup', { name: 'Jane\nDoe', email: 'jane@example.com' }),
          env: SIGNUP_ENV,
        });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('Cache-Control'), 'no-store');
        assert.deepEqual(await res.json(), { status: true });
      },
    );

    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://api.sendpulse.com/oauth/access_token');
    assert.equal(calls[1].url, 'https://api.sendpulse.com/addressbooks/list%2F123/emails');
    assert.equal(calls[1].init.headers.Authorization, 'Bearer sp-token-xyz');
    assert.deepEqual(JSON.parse(calls[1].init.body), {
      emails: [{ email: 'jane@example.com', variables: { name: 'Jane Doe' } }],
      confirmation: 'force',
      sender_email: 'contact@fuvp.org',
      template_id: 'tpl-456',
      message_lang: 'en',
    });
  });

  await it('returns 502 on SendPulse auth failure, non-JSON error body, result:false, or network error', async () => {
    const validRequest = () => postJson('https://fuvp.org/email-signup', { name: 'Jane', email: 'jane@example.com' });

    await withMockFetch(
      async () => Response.json({ error: 'unauthorized' }, { status: 401 }),
      async () => {
        const res = await emailSignupPost({ request: validRequest(), env: SIGNUP_ENV });
        assert.equal(res.status, 502);
      },
    );

    await withMockFetch(
      async (url) =>
        String(url).endsWith('/oauth/access_token')
          ? Response.json({ access_token: 'sp-token-xyz' })
          : new Response('<html>Bad Gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } }),
      async () => {
        const res = await emailSignupPost({ request: validRequest(), env: SIGNUP_ENV });
        assert.equal(res.status, 502);
      },
    );

    await withMockFetch(
      async (url) => (String(url).endsWith('/oauth/access_token') ? Response.json({ access_token: 'sp-token-xyz' }) : Response.json({ result: false })),
      async () => {
        const res = await emailSignupPost({ request: validRequest(), env: SIGNUP_ENV });
        assert.equal(res.status, 502);
      },
    );

    await withMockFetch(
      async () => {
        throw new Error('timeout');
      },
      async () => {
        const res = await emailSignupPost({ request: validRequest(), env: SIGNUP_ENV });
        assert.equal(res.status, 502);
      },
    );
  });
});
