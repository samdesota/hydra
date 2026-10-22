/** Use only an opaque native page color; absent colors inherit the shell theme. */
export function pageToolbarStyle(background?: string): Record<string, string> {
  if (!background || !/^#[\da-f]{6}$/i.test(background)) return {};
  const rgb = [1, 3, 5].map(offset => parseInt(background.slice(offset, offset + 2), 16));
  const luminance = (values: number[]) => {
    const channels = values.map(channel => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
  };
  // Separate the toolbar gently from the page while retaining its color.
  const tint = luminance(rgb) > 0.179 ? 0 : 255;
  const toolbar = rgb.map(channel => Math.round(channel * 0.95 + tint * 0.05));
  const darkText = luminance(toolbar) > 0.179;
  const foreground = darkText ? '#000000' : '#ffffff';
  return {
    'background-color': `rgb(${toolbar.join(', ')})`,
    '--ds-text': foreground,
    '--ds-text-secondary': foreground,
    '--ds-text-muted': foreground,
    '--ds-focus': foreground,
    '--ds-surface-hover': darkText ? 'rgba(0, 0, 0, .08)' : 'rgba(255, 255, 255, .12)',
    'border-bottom-color': 'transparent',
    'color-scheme': darkText ? 'light' : 'dark',
  };
}
