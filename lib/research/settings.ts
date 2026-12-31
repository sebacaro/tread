// Study settings: who can take part, where they go afterwards and how the study looks.
// Client-safe. The server enforces the quota and the devices; the runner only explains them.
import { z } from 'zod';
import { IMAGE_NAME } from '@/lib/research/tasks';

export const DEVICES = ['desktop', 'tablet', 'mobile'] as const;
export type Device = (typeof DEVICES)[number];
export const DEVICE_LABELS: Record<Device, string> = { desktop: 'Escritorio', tablet: 'Tablet', mobile: 'Móvil' };
export const LANGUAGES = ['es', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];
export const MAX_QUOTA = 100_000;

/**
 * The URL to send a participant to, or null when it is not a safe destination: only https, on a
 * public domain name, without credentials. No IP addresses, localhost or intranet names.
 */
export function safeRedirect(value: string): string | null {
  if (value.length > 2000 || !/^https:\/\//i.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  // The parser turns every spelling of an IPv4 address into digits and dots, and brackets IPv6.
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.startsWith('[') || /\.(localhost|local|internal)$/i.test(host)) return null;
  return url.href;
}

export const settingsSchema = z.object({
  quota: z.number().int().min(1).max(MAX_QUOTA).optional(),
  redirectUrl: z.string().refine((value) => safeRedirect(value) !== null, 'unsafe_redirect').optional(),
  devices: z.array(z.enum(DEVICES)).min(1).max(DEVICES.length).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  logo: z.string().regex(IMAGE_NAME).optional(),
  language: z.enum(LANGUAGES).optional(),
}).strict();
export type Settings = z.infer<typeof settingsSchema>;

/** What a participant's browser needs to present the study. The quota and the redirect stay out. */
export type Look = Pick<Settings, 'devices' | 'color' | 'logo' | 'language'>;
export function lookOf({ devices, color, logo, language }: Settings): Look {
  return { devices, color, logo, language };
}

/**
 * Phones and tablets say so in their user agent, whichever way they are held. Anything else is
 * told apart by the width of its window.
 */
export function deviceKind(userAgent: string | null, width: number | null): Device | null {
  const agent = userAgent ?? '';
  if (/iPad|Tablet|Android(?!.*Mobile)/i.test(agent)) return 'tablet';
  if (/iPhone|iPod|Android.*Mobile|Windows Phone/i.test(agent)) return 'mobile';
  if (width === null) return null;
  return width < 768 ? 'mobile' : width < 1024 ? 'tablet' : 'desktop';
}

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export const contrast = (a: string, b: string) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};
/** Text colour that stays readable on the brand colour. */
export const inkOn = (color: string) => contrast(color, '#ffffff') >= contrast(color, '#000000') ? '#ffffff' : '#000000';
