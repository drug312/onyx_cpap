// Device settings. Keys, limits and defaults must match PROTOCOL.md and the firmware.
// `scale` converts the stored integer to the displayed unit.
export const SETTINGS = [
  { key: 'motion_thr', label: 'סף תנועה', unit: 'mg', min: 10, max: 2000, def: 80, preview: true, help: 'תנועה מעל הסף נחשבת ערות.' },
  { key: 'sleep_after', label: 'זמן עד שינה', unit: 'שניות', min: 10, max: 3600, def: 240, preview: true, help: 'כמה זמן בלי תנועה עד שנחשב ישן.' },
  { key: 'resp_thr', label: 'סף נשימה', unit: 'mg', min: 1, max: 1000, def: 20, scale: 10, preview: true, help: 'מתחת לסף אין תנועת נשימה.' },
  { key: 'snore_thr', label: 'סף נחירה', unit: 'mg', min: 1, max: 1000, def: 20, scale: 10, preview: true, help: 'נחירה מעל הסף נחשבת נשימה.' },
  { key: 'quiet_s', label: 'שקט עד אירוע', unit: 'שניות', min: 4, max: 60, def: 8, preview: true, help: 'חשד מסומן תמיד אחרי 3 שניות.' },
  { key: 'motor_pwm', label: 'עוצמת רטט', unit: 'מתוך 178', min: 0, max: 178, def: 120, help: '178 הוא הגבול הבטוח למנוע.' },
  { key: 'pulse1_ms', label: 'רטט ראשון', unit: 'ms', min: 50, max: 2000, def: 500 },
  { key: 'pulse2_ms', label: 'רטט חוזר', unit: 'ms', min: 50, max: 3000, def: 1500 },
];
export const DEFAULTS = Object.fromEntries([...SETTINGS.map(s => [s.key, s.def]), ['vib', 0]]);

export function checkSetting(key, v) {
  if (key === 'vib') return v === 0 || v === 1;
  const s = SETTINGS.find(x => x.key === key);
  return !!s && Number.isInteger(v) && v >= s.min && v <= s.max;
}
