import type { Registered } from './register';

export type ColorToken = Registered<"ColorToken", "accent" | "accent-soft" | "accent-text" | "app-bg" | "colorPalette" | "current" | "danger" | "danger-soft" | "on-accent" | "success" | "success-soft" | "text" | "text-muted" | "text-secondary" | "transparent" | "warning" | "warning-soft" | "wash" | "wash-strong">

export type DurationToken = Registered<"DurationToken", "fast">

export type FontSizeToken = Registered<"FontSizeToken", "2xl" | "lg" | "md" | "sm" | "xl" | "xs">

export type FontWeightToken = Registered<"FontWeightToken", "medium" | "normal" | "semibold">

export type FontToken = Registered<"FontToken", "mono" | "sans" | "serif">

export type LetterSpacingToken = Registered<"LetterSpacingToken", "normal" | "tight" | "wide">

export type LineHeightToken = Registered<"LineHeightToken", "normal" | "relaxed" | "tight">

export type RadiusToken = Registered<"RadiusToken", "full" | "lg" | "md" | "sm" | "xl">

export type SizeToken = Registered<"SizeToken", "0" | "1" | "12" | "2" | "3" | "4" | "5" | "6" | "8" | "edge" | "fit" | "full" | "inset" | "max" | "min" | "readable" | "sidebar">

export type SpacingToken = Registered<"SpacingToken", "-1" | "-12" | "-2" | "-3" | "-4" | "-5" | "-6" | "-8" | "-edge" | "-inset" | "0" | "1" | "12" | "2" | "3" | "4" | "5" | "6" | "8" | "edge" | "inset">

interface LocalTokens {
  colors: ColorToken
  durations: DurationToken
  fontSizes: FontSizeToken
  fontWeights: FontWeightToken
  fonts: FontToken
  letterSpacings: LetterSpacingToken
  lineHeights: LineHeightToken
  radii: RadiusToken
  sizes: SizeToken
  spacing: SpacingToken
}

export interface Tokens extends Registered<"Tokens", LocalTokens> {}

export type Token = Registered<"Token", `colors.${ColorToken}` | `durations.${DurationToken}` | `fontSizes.${FontSizeToken}` | `fontWeights.${FontWeightToken}` | `fonts.${FontToken}` | `letterSpacings.${LetterSpacingToken}` | `lineHeights.${LineHeightToken}` | `radii.${RadiusToken}` | `sizes.${SizeToken}` | `spacing.${SpacingToken}`>

export type ColorOpacityModifier = Registered<"ColorOpacityModifier", `${number}`>

export type ColorOpacityToken = Registered<"ColorOpacityToken", `colors.${ColorToken}/${ColorOpacityModifier}`>

export type TokenPath = Token | ColorOpacityToken

export type ColorPalette = Registered<"ColorPalette", "accent" | "accent-soft" | "accent-text" | "app-bg" | "current" | "danger" | "danger-soft" | "on-accent" | "success" | "success-soft" | "text" | "text-muted" | "text-secondary" | "transparent" | "warning" | "warning-soft" | "wash" | "wash-strong">

export type TokenValue<T extends string> = T extends keyof Tokens ? Tokens[T] : never