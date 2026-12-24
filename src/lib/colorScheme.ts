function colorChannels(color: string): [number, number, number] | undefined {
  const hex = /^#([\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.exec(color)?.[1];
  if (hex) {
    const expanded =
      hex.length === 3 || hex.length === 4
        ? `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`
        : hex.slice(0, 6);
    return [
      Number.parseInt(expanded.slice(0, 2), 16),
      Number.parseInt(expanded.slice(2, 4), 16),
      Number.parseInt(expanded.slice(4, 6), 16),
    ];
  }

  const rgb = /^rgba?\((.*)\)$/i.exec(color)?.[1];
  if (rgb) {
    const channels = rgb
      .split(/[,\s/]+/)
      .filter(Boolean)
      .slice(0, 3);
    if (channels.length !== 3) return undefined;
    const channelValue = (channel: string) =>
      channel.endsWith('%') ? (Number.parseFloat(channel) / 100) * 255 : Number.parseFloat(channel);
    return [channelValue(channels[0]), channelValue(channels[1]), channelValue(channels[2])];
  }

  const hsl = /^hsla?\((.*)\)$/i.exec(color)?.[1];
  if (!hsl) return undefined;
  const channels = hsl.split(/[,\s/]+/).filter(Boolean);
  if (channels.length < 3) return undefined;
  const hue = ((Number.parseFloat(channels[0]) % 360) + 360) % 360;
  const saturation = Number.parseFloat(channels[1]) / 100;
  const lightness = Number.parseFloat(channels[2]) / 100;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const segment = hue / 60;
  const secondary = chroma * (1 - Math.abs((segment % 2) - 1));
  const [red, green, blue] =
    segment < 1
      ? [chroma, secondary, 0]
      : segment < 2
        ? [secondary, chroma, 0]
        : segment < 3
          ? [0, chroma, secondary]
          : segment < 4
            ? [0, secondary, chroma]
            : segment < 5
              ? [secondary, 0, chroma]
              : [chroma, 0, secondary];
  const match = lightness - chroma / 2;
  return [(red + match) * 255, (green + match) * 255, (blue + match) * 255];
}

/** Whether a canvas colour, in any notation a theme may use, is a light or a dark one. */
export function appColorScheme(color: string): 'light' | 'dark' {
  const [red, green, blue] = colorChannels(color) ?? [0, 0, 0];
  return red * 0.299 + green * 0.587 + blue * 0.114 < 128 ? 'dark' : 'light';
}
