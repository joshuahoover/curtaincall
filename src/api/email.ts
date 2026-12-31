// Transactional email delivery using Cloudflare Email Sending (SendEmail binding).

export const DEFAULT_EMAIL_FROM = 'noreply@curtaincall.us';
export const DEFAULT_EMAIL_FROM_NAME = 'CurtainCall';

export interface OtpEmailMessage {
  to: string;
  code: string;
  expiresInMinutes: number;
}

export type EmailSender = (message: OtpEmailMessage) => Promise<void>;

export function createCloudflareEmailSender(
  binding: SendEmail,
  fromEmail: string = DEFAULT_EMAIL_FROM,
  fromName: string = DEFAULT_EMAIL_FROM_NAME,
): EmailSender {
  return async ({ to, code, expiresInMinutes }) => {
    const subject = `${code} is your CurtainCall sign-in code`;
    const text = [
      `Your CurtainCall verification code is: ${code}`,
      '',
      `This code expires in ${expiresInMinutes} minutes.`,
      '',
      'If you did not request this code, you can safely ignore this email.',
    ].join('\n');

    const html = [
      '<!doctype html>',
      '<html lang="en">',
      '<body style="margin:0;padding:24px;background-color:#f6f7f9;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;color:#111827;">',
      '  <div style="max-width:440px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;padding:28px;">',
      '    <h1 style="margin:0 0 12px;font-size:20px;font-weight:700;letter-spacing:-0.01em;color:#111827;">CurtainCall</h1>',
      '    <p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:#374151;">Enter this code to sign in to your account:</p>',
      `    <div style="margin:0 0 16px;padding:14px 16px;background:#f3f4f6;border-radius:8px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:28px;font-weight:700;letter-spacing:0.22em;text-align:center;color:#111827;">${code}</div>`,
      `    <p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#6b7280;">This code expires in ${expiresInMinutes} minutes.</p>`,
      '    <p style="margin:0;font-size:13px;line-height:1.5;color:#6b7280;">If you did not request this code, you can safely ignore this email.</p>',
      '  </div>',
      '</body>',
      '</html>',
    ].join('\n');

    await binding.send({
      from: { email: fromEmail, name: fromName },
      to,
      subject,
      text,
      html,
    });
  };
}
