/**
 * Shared formatting helpers for RF displays.
 */

export const formatFrequency = (hz: number): string => {
  if (hz >= 1e9) return `${(hz / 1e9).toFixed(2)} GHz`;
  if (hz >= 1e6) {
    // Keep sub-kHz channel offsets while leaving whole MHz labels compact.
    const decimals = hz % 10000 === 0 ? 2 : hz % 1000 === 0 ? 3 : 4;
    return `${(hz / 1e6).toFixed(decimals)} MHz`;
  }
  if (hz >= 1e3) return `${(hz / 1e3).toFixed(1)} kHz`;
  return `${hz.toFixed(0)} Hz`;
};

// End labels align with the first and last plotted bins. The exclusive
// upper edge of an interval is one bin beyond the final plotted point.
export function frequencyTicks(
  frame: { startHz: number; binSizeHz: number; bins: number[] },
  width: number,
) {
  const span = (frame.bins.length - 1) * frame.binSizeHz;
  // Leave at least 120 px between an edge label and a centered label.
  const divisions = Math.max(1, Math.min(5, Math.floor(width / 120)));
  return Array.from({ length: divisions + 1 }, (_, i) => {
    const fraction = i / divisions;
    const align: CanvasTextAlign = i === 0 ? 'left' : i === divisions ? 'right' : 'center';
    return { fraction, align, label: formatFrequency(frame.startHz + fraction * span) };
  });
}

export const formatPower = (db: number): string => `${db.toFixed(1)} dB`;
