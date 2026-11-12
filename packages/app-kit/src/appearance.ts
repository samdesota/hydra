import {z} from 'zod';
const segmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
export const appEmoji = z.string().max(64).refine(value => [...segmenter.segment(value)].length === 1 && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(value), 'Choose a single emoji');
export const appIconSchema = z.discriminatedUnion('type', [
  z.object({type: z.literal('emoji'), value: appEmoji}).strict(),
  z.object({type: z.literal('image'), src: z.string().max(512000).regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/)}).strict(),
]);
export type AppIcon = z.infer<typeof appIconSchema>;
export const appIconInput = z.discriminatedUnion('type', [
  z.object({type: z.literal('emoji'), value: appEmoji}).strict(),
  z.object({type: z.literal('image'), data: z.string().min(1).max(3 * 1024 * 1024)}).strict(),
]).nullable();
export type AppIconInput = z.infer<typeof appIconInput>;
export type AppAppearance = {name: string; icon?: AppIcon};
