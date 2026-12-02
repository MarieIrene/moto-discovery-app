/**
 * OUTBOUND CHANNELS (SMS and e-mail).
 *
 * In development these just print to the console, so you can read the OTP in
 * the terminal. In production you would plug in a real provider here
 * (e.g. Africa's Talking or Twilio for SMS, SMTP/SendGrid for e-mail) —
 * nothing else in the code needs to change.
 */
import { env } from '../config/env';

export interface DeliveryProvider {
  sendSms(to: string, text: string): Promise<void>;
  sendEmail(to: string, subject: string, text: string): Promise<void>;
}

class ConsoleProvider implements DeliveryProvider {
  async sendSms(to: string, text: string) {
    if (!env.isTest) console.log(`📱 [SMS → ${to}] ${text}`); // eslint-disable-line no-console
  }
  async sendEmail(to: string, subject: string, text: string) {
    if (!env.isTest) console.log(`📧 [EMAIL → ${to}] ${subject}: ${text}`); // eslint-disable-line no-console
  }
}

export const delivery: DeliveryProvider = new ConsoleProvider();
