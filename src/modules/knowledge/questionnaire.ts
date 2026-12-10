import { z } from 'zod';
import { coordinates } from '../ai/branch-location';

export const starterQuestions = [
  ['about', 'What does your business do, and which products or services do you offer?'],
  ['services', 'Which services or products are available at each branch?'],
  ['prices', 'What prices or price ranges may we share with customers?'],
  ['appointments', 'How can customers book, change or cancel an appointment?'],
  ['walk_ins', 'Do customers need an appointment, or are walk-ins welcome?'],
  ['payments', 'Which payment methods do you accept? Are deposits required?'],
  ['delivery', 'Do you offer delivery? Which areas, fees and delivery times apply?'],
  ['returns', 'What are your return, exchange, cancellation and refund policies?'],
  ['offers', 'Are there any current offers? What are their conditions and expiry dates?'],
  ['preparation', 'What should customers bring or prepare before their visit?'],
  ['accessibility', 'What parking and accessibility facilities are available at each branch?'],
  ['contact', 'How can customers contact your team or request help from a person?'],
] as const;

export const branchFields = [
  ['name', 'What is this branch called?'],
  ['city', 'Which city is this branch in?'],
  ['nameAr', 'Arabic name, shown in Arabic chats'],
  ['cityAr', 'Arabic city or area, shown in Arabic chats'],
  ['address', 'What is the full street address?'],
  ['hours', 'Working hours'],
  ['mapsUrl', 'What is the Google Maps link for this location?'],
] as const;

const text = z.string().max(10000);
export const branchSchema = z.object({
  name: z.string().max(200), city: z.string().max(100).optional(), address: text, hours: text,
  // Optional Arabic presentation of the same branch, e.g. "ارم زيا" and "القاهرة الجديدة".
  nameAr: z.string().max(200).optional(), cityAr: z.string().max(100).optional(),
  btcEnabled: z.boolean().default(false), btcHours: text.optional(), btcPhone: z.string().max(100).optional(),
  maintenanceEnabled: z.boolean().default(false), maintenanceHours: text.optional(),
  // Preserve older hidden values when an existing branch is edited.
  exceptions: text.optional(), phone: z.string().max(100).optional(),
  latitude: z.string().max(24).refine(v=>!v.trim()||(Number.isFinite(Number(v))&&Math.abs(Number(v))<=90), 'Latitude must be between -90 and 90.').optional(),
  longitude: z.string().max(24).refine(v=>!v.trim()||(Number.isFinite(Number(v))&&Math.abs(Number(v))<=180), 'Longitude must be between -180 and 180.').optional(),
  mapsUrl: z.string().max(2048).refine(value => {
    if (!value.trim()) return true;
    try {
      const url = new URL(value);
      const host = url.hostname;
      return url.protocol === 'https:' && !url.username && !url.password && (
        host === 'maps.app.goo.gl' || (host === 'goo.gl' && url.pathname.startsWith('/maps')) ||
        host === 'maps.google.com' || (['google.com', 'www.google.com'].includes(host) && url.pathname.startsWith('/maps'))
      );
    } catch { return false; }
  }, 'Use an HTTPS Google Maps link, or leave this field blank.'),
});
export type BranchValue = z.infer<typeof branchSchema>;
export type Faq = { id: string; question: string; answer: string; is_published: boolean; updated_at?: string };
export type Branch = { id: string; fact_key: string; value: BranchValue; is_published: boolean; display_order?: number | null; updated_at?: string };
export const emptyBranch = (): BranchValue => ({ name: '', city: '', nameAr: '', cityAr: '', address: '', hours: '', btcEnabled: false, btcHours: '', btcPhone: '', maintenanceEnabled: false, maintenanceHours: '', mapsUrl: '' });

export function validateFaq(faq: Faq, publish: boolean) {
  if (!faq.question.trim() || faq.question.length > 1000 || faq.answer.length > 10000)
    throw new Error('Add a question (up to 1,000 characters) and keep the answer under 10,000 characters.');
  if (publish && !faq.answer.trim()) throw new Error('Add an answer before approving this question.');
}
const hasArabic = (text = '') => /\p{Script=Arabic}/u.test(text);
/** "30.0893, 31.3279", or a Google Maps link that contains the coordinates. */
export function branchCoordinates(text: string) { return coordinates(text.trim()); }
export function formatCoordinates(latitude?: string, longitude?: string) {
  return latitude?.trim() && longitude?.trim() ? `${latitude.trim()}, ${longitude.trim()}` : latitude?.trim() ?? '';
}
export function validateBranch(value: BranchValue, publish: boolean) {
  const parsed = branchSchema.safeParse(value);
  if (!!value.latitude?.trim() !== !!value.longitude?.trim()) throw new Error('Enter the exact location as two numbers, e.g. 30.0893, 31.3279, or leave it blank.');
  if (!parsed.success) throw new Error(parsed.error.issues[0].message);
  if (publish && (!value.name.trim() || !value.address.trim() || !value.hours.trim()))
    throw new Error('Add the branch name, address and working hours before approving it.');
  // Arabic chats name branches in Arabic, so an approved branch needs its Arabic
  // name, and its Arabic area when it has an area, unless those are already Arabic.
  if (publish && !hasArabic(value.name) && !value.nameAr?.trim())
    throw new Error('Add the Arabic name (for example ارم زيا) before approving this branch, so Arabic chats show it in Arabic.');
  if (publish && value.city?.trim() && !hasArabic(value.city) && !value.cityAr?.trim())
    throw new Error('Add the Arabic area (for example القاهرة الجديدة) before approving this branch, so Arabic chats show it in Arabic.');
  if (publish && value.btcEnabled && (!value.btcHours?.trim() || !value.btcPhone?.trim()))
    throw new Error('Add the BTC working hours and BTC phone number before enabling BTC for this branch.');
  if (publish && value.maintenanceEnabled && !value.maintenanceHours?.trim())
    throw new Error('Add the maintenance working hours before enabling maintenance for this branch.');
}

// Keep the legacy English identity seed so the existing single source of truth
// remains byte-for-byte addressable after localized catalogs are retired.
export async function starterFaqs(tenantId: string): Promise<Faq[]> {
  return Promise.all(starterQuestions.map(async ([key, question]) => {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`queue-faq-v1:${tenantId}:en:${key}`)));
    hash[6] = (hash[6] & 15) | 80; hash[8] = (hash[8] & 63) | 128;
    const hex = Array.from(hash.slice(0, 16), n => n.toString(16).padStart(2, '0')).join('');
    const id = `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
    return { id, question, answer: '', is_published: false };
  }));
}
