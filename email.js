export function emailSender(env) {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return null;
  return async (message, key) => {
    const batch = Array.isArray(message);
    const payload = [message].flat().map((item) => ({ ...item, from: env.EMAIL_FROM }));
    try {
      const response = await fetch('https://api.resend.com/emails' + (batch ? '/batch' : ''), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify(batch ? payload : payload[0]),
      });
      if (!response.ok) throw Object.assign(new Error(), { responseCode: response.status });
      const result = await response.json();
      if (batch ? result.data?.length !== payload.length : !result.id) throw new Error();
    } catch (error) {
      console.error('Daymark mail failure', { status: error.responseCode || 0 });
      throw Object.assign(
        new Error(
          'Email delivery could not be confirmed. Check the sender configuration and sending quota.',
        ),
        { status: 502 },
      );
    }
  };
}
