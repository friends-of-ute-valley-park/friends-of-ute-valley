import { CONTACT_EMAIL, FIELD_LIMITS, errorResponse, fetchJsonFields, isValidEmail, jsonResponse, readJsonFields, sanitizeSingleLine } from '../src/utils/http.ts';

const SENDPULSE_API_BASE = 'https://api.sendpulse.com';

interface EmailSignupEnv {
  SENDPULSE_CLIENT_ID?: string;
  SENDPULSE_CLIENT_SECRET?: string;
  SENDPULSE_MAILING_LIST_ID?: string;
  SENDPULSE_CONFIRMATION_ID?: string;
}

/** Validate a newsletter signup request and subscribe the visitor via SendPulse. */
export async function onRequestPost(context: { request: Request; env: EmailSignupEnv }): Promise<Response> {
  const parsed = await readJsonFields(context.request, 2_048);
  if (!parsed.ok) return parsed.response;

  const email = (parsed.fields.get('email') ?? '').trim();
  const name = sanitizeSingleLine(parsed.fields.get('name') ?? '');

  if (!isValidEmail(email)) {
    return errorResponse('A valid email address is required.', 400);
  }
  if (!name) {
    return errorResponse('Name is required.', 400);
  }
  if (name.length > FIELD_LIMITS.name) {
    return errorResponse('Name exceeds the maximum allowed length.', 400);
  }

  const { SENDPULSE_CLIENT_ID, SENDPULSE_CLIENT_SECRET, SENDPULSE_MAILING_LIST_ID, SENDPULSE_CONFIRMATION_ID } = context.env;
  if (!SENDPULSE_CLIENT_ID || !SENDPULSE_CLIENT_SECRET || !SENDPULSE_MAILING_LIST_ID || !SENDPULSE_CONFIRMATION_ID) {
    console.error('Newsletter signup environment is not configured.');
    return errorResponse('Newsletter signup failed. Please try again later.', 500);
  }

  try {
    const auth = await fetchJsonFields(`${SENDPULSE_API_BASE}/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: SENDPULSE_CLIENT_ID,
        client_secret: SENDPULSE_CLIENT_SECRET,
      }),
    });

    const accessToken = auth.strings.get('access_token');
    if (!auth.ok || !accessToken) {
      return errorResponse('Newsletter service authentication failed. Please try again later.', 502);
    }

    const signup = await fetchJsonFields(`${SENDPULSE_API_BASE}/addressbooks/${encodeURIComponent(SENDPULSE_MAILING_LIST_ID)}/emails`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        emails: [{ email, variables: { name } }],
        confirmation: 'force',
        sender_email: CONTACT_EMAIL,
        template_id: SENDPULSE_CONFIRMATION_ID,
        message_lang: 'en',
      }),
    });

    if (signup.ok && signup.booleans.get('result') === true) {
      return jsonResponse({ status: true });
    }

    return errorResponse('Newsletter signup failed. Please try again later.', 502);
  } catch (error) {
    console.error('Newsletter signup failed:', error);
    return errorResponse('Newsletter signup failed. Please try again later.', 502);
  }
}
