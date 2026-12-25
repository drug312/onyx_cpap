export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter(k => k != null && k !== false));
  return el;
}
export const ltr = s => h('bdi', { dir: 'ltr' }, s);
const status = globalThis.document?.querySelector('#status');
let hideTimer;
// Save confirmations fade on their own; import results stay until tapped.
export const say = (s, brief) => {
  clearTimeout(hideTimer);
  status.textContent = s; status.hidden = !s;
  if (brief) hideTimer = setTimeout(() => say(''), 2500);
};
status?.addEventListener('click', () => say(''));
export const pad = n => String(n).padStart(2, '0');
export const hm = s => `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}`;
export const hms = s => `${hm(s)}:${pad(Math.floor(s) % 60)}`;
export const stat = (label, value) => h('div', {}, h('dt', {}, label), h('dd', {}, ltr(value)));

// Number field in the displayed unit; read() returns the stored integer, or null if out of range.
export function settingField(s, value, id) {
  const k = s.scale ?? 1;
  const input = h('input', { type: 'number', id, inputMode: 'decimal', min: s.min / k, max: s.max / k, step: 1 / k, value: value / k });
  return { key: s.key, input, read: () => {
    const v = Math.round(input.valueAsNumber * k), ok = v >= s.min && v <= s.max;
    input.setAttribute('aria-invalid', String(!ok));
    return ok ? v : null;
  }, el: h('div', { className: 'field' }, h('label', { htmlFor: id }, `${s.label} (${s.unit})`), input,
    h('p', { className: 'hint' }, s.help ? s.help + ' ' : '', 'טווח ', ltr(`${s.min / k}–${s.max / k}`))) };
}
