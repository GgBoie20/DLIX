export interface SubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

function parseTimestampToSeconds(ts: string): number {
  const clean = ts.trim().replace(',', '.');
  const parts = clean.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] ?? 0;
}

/**
 * Parses WebVTT text into structured cues for zero-rebuffer custom glass subtitle rendering + sync offset.
 */
export function parseVttCues(vttText: string): SubtitleCue[] {
  const lines = vttText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const cues: SubtitleCue[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trim();
    if (line.includes('-->')) {
      const [left, rightWithSettings] = line.split('-->');
      const right = rightWithSettings.trim().split(/\s+/)[0];
      const startSec = parseTimestampToSeconds(left);
      const endSec = parseTimestampToSeconds(right);

      const textLines: string[] = [];
      i++;
      while (i < lines.length && lines[i].trim() !== '') {
        // Strip HTML/ASS formatting tags safely for clean readable display
        const cleanText = lines[i]
          .replace(/<[^>]+>/g, '')
          .replace(/\{[^}]+\}/g, '')
          .trim();
        if (cleanText) textLines.push(cleanText);
        i++;
      }

      if (textLines.length > 0 && endSec > startSec) {
        cues.push({
          startSec,
          endSec,
          text: textLines.join('\n'),
        });
      }
    }
    i++;
  }

  return cues;
}

export function findActiveSubtitleText(cues: SubtitleCue[], currentTimeSec: number, offsetSec = 0): string {
  if (!cues.length) return '';
  const adjustedTime = currentTimeSec - offsetSec;
  // Binary search for fast O(log n) lookup at 60fps
  let lo = 0;
  let hi = cues.length - 1;
  const active: string[] = [];

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cue = cues[mid];
    if (adjustedTime < cue.startSec) {
      hi = mid - 1;
    } else if (adjustedTime > cue.endSec) {
      lo = mid + 1;
    } else {
      // Collect overlapping cues nearby
      let left = mid;
      while (left >= 0 && cues[left].endSec >= adjustedTime && cues[left].startSec <= adjustedTime) {
        left--;
      }
      for (let k = left + 1; k < cues.length && cues[k].startSec <= adjustedTime; k++) {
        if (cues[k].endSec >= adjustedTime) active.push(cues[k].text);
      }
      return active.join('\n');
    }
  }
  return '';
}
