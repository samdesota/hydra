import type { Conditions, Breakpoints, ContainerName, SystemProperties } from './system';
import type { Tokens, Token, ColorOpacityModifier, ColorOpacityToken, ColorPalette, ColorToken, DurationToken, FontSizeToken, FontWeightToken, FontToken, LetterSpacingToken, LineHeightToken, RadiusToken, SizeToken, SpacingToken } from './tokens';

export interface Register {}

export type Registered<K extends PropertyKey, Local> = Register extends { system: infer System }
  ? K extends keyof System
    ? System[K]
    : Local
  : Local

export interface PandaSystem {
  Conditions: Conditions
  Breakpoints: Breakpoints
  ContainerName: ContainerName
  SystemProperties: SystemProperties
  Tokens: Tokens
  Token: Token
  ColorOpacityModifier: ColorOpacityModifier
  ColorOpacityToken: ColorOpacityToken
  ColorPalette: ColorPalette
  ColorToken: ColorToken
  DurationToken: DurationToken
  FontSizeToken: FontSizeToken
  FontWeightToken: FontWeightToken
  FontToken: FontToken
  LetterSpacingToken: LetterSpacingToken
  LineHeightToken: LineHeightToken
  RadiusToken: RadiusToken
  SizeToken: SizeToken
  SpacingToken: SpacingToken
}