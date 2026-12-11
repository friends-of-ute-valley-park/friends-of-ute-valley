import {
  CONTACT_CATEGORIES,
  CONTACT_EMAIL,
  CONTACT_TURNSTILE_ACTION,
  FIELD_LIMITS,
  errorResponse,
  fetchJsonFields,
  isValidEmail,
  jsonResponse,
  readJsonFields,
  sanitizeSingleLine,
} from '../src/utils/http.ts';

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_DUMMY_SECRET = '1x0000000000000000000000000000000AA';
const RESEND_API_URL = 'https://api.resend.com/emails';

interface ContactFormEnv {
  TURNSTILE_SECRET_KEY?: string;
  RESEND_API_KEY?: string;
}

/** Verify Turnstile and deliver a contact form submission via Resend. */
export async function onRequestPost(context: { request: Request; env: ContactFormEnv }): Promise<Response> {
  const parsed = await readJsonFields(context.request, 16_384);
  if (!parsed.ok) return parsed.response;

  const name = sanitizeSingleLine(parsed.fields.get('name') ?? '');
  const email = (parsed.fields.get('email') ?? '').trim();
  const category = sanitizeSingleLine(parsed.fields.get('category') ?? '');
  const message = (parsed.fields.get('message') ?? '').trim();
  const token = (parsed.fields.get('turnstileToken') ?? '').trim();

  if (!name || !email || !message) {
    return errorResponse('Email, name, and message are required.', 400);
  }
  if (name.length > FIELD_LIMITS.name || message.length > FIELD_LIMITS.message) {
    return errorResponse('One or more fields exceed the maximum allowed length.', 400);
  }
  if (!isValidEmail(email)) {
    return errorResponse('A valid email address is required.', 400);
  }
  if (!CONTACT_CATEGORIES.some((option) => option === category)) {
    return errorResponse('A valid category is required.', 400);
  }
  if (!token || token.length > FIELD_LIMITS.turnstileToken) {
    return errorResponse('CAPTCHA validation failed. Please try again.', 400);
  }

  const turnstileSecret = context.env.TURNSTILE_SECRET_KEY;
  const resendApiKey = context.env.RESEND_API_KEY;
  if (!turnstileSecret || !resendApiKey) {
    console.error('Contact form environment is not configured.');
    return errorResponse('Failed to process request. Please try again later.', 500);
  }

  try {
    const verifyBody = new URLSearchParams({ secret: turnstileSecret, response: token });
    const remoteIp = context.request.headers.get('CF-Connecting-IP');
    if (remoteIp) verifyBody.set('remoteip', remoteIp);

    const turnstile = await fetchJsonFields(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: verifyBody,
    });

    const requestHost = new URL(context.request.url).hostname;
    const isLocalDummy = (requestHost === 'localhost' || requestHost === '127.0.0.1') && turnstileSecret === TURNSTILE_DUMMY_SECRET;
    if (
      !turnstile.ok ||
      turnstile.booleans.get('success') !== true ||
      (!isLocalDummy && (turnstile.strings.get('hostname') !== requestHost || turnstile.strings.get('action') !== CONTACT_TURNSTILE_ACTION))
    ) {
      return errorResponse('CAPTCHA validation failed. Please try again.', 403);
    }

    const emailRes = await fetchJsonFields(RESEND_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: CONTACT_EMAIL,
        to: CONTACT_EMAIL,
        subject: `New Contact Form Submission from ${name}`,
        text: `Name: ${name}\nEmail: ${email}\nCategory: ${category}\n\nMessage:\n${message}`,
      }),
    });

    if (!emailRes.ok) {
      console.error('Resend API error:', emailRes.status, emailRes.strings.get('message') ?? '');
      return errorResponse('Failed to process request. Please try again later.', 502);
    }

    return jsonResponse({ status: true });
  } catch (error) {
    console.error('Contact form request failed:', error);
    return errorResponse('Failed to process request. Please try again later.', 502);
  }
}
