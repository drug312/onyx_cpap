// Line protocol client; see PROTOCOL.md. A transport is { write(text), close(), onData, onClose }.
const SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
const TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
export const PROTOCOL = 2;
export const canBluetooth = () => !!navigator.bluetooth;

export async function bluetoothTransport() {
  const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }, { namePrefix: 'Onyx' }], optionalServices: [SERVICE] });
  const tr = { close: () => dev.gatt.disconnect() };
  dev.addEventListener('gattserverdisconnected', () => tr.onClose?.());
  try {
    const service = await (await dev.gatt.connect()).getPrimaryService(SERVICE);
    const rx = await service.getCharacteristic(RX), tx = await service.getCharacteristic(TX);
    const utf8 = new TextDecoder();
    tx.addEventListener('characteristicvaluechanged', e => tr.onData?.(utf8.decode(e.target.value, { stream: true })));
    await tx.startNotifications();
    tr.write = async text => {
      const bytes = new TextEncoder().encode(text);
      // 20 bytes fits the smallest Bluetooth packet size.
      for (let i = 0; i < bytes.length; i += 20) {
        const part = bytes.slice(i, i + 20);
        await (rx.writeValueWithResponse ? rx.writeValueWithResponse(part) : rx.writeValue(part));
      }
    };
    return tr;
  } catch (e) {
    dev.gatt.disconnect();
    // Some phones fail the first access while the pairing dialog is still open.
    throw new Error(`${e.message}. אם הטלפון ביקש קוד, אשר אותו ונסה להתחבר שוב`);
  }
}

// The same protocol over a USB cable, in Chrome or Edge on a computer.
export const canSerial = () => !!navigator.serial;
export async function serialTransport() {
  const port = await navigator.serial.requestPort({ filters: [{ usbVendorId: 0x2886 }] });
  await port.open({ baudRate: 115200 });
  await port.setSignals?.({ dataTerminalReady: true });
  const reader = port.readable.getReader(), writer = port.writable.getWriter(), utf8 = new TextDecoder();
  const tr = {
    usb: true,
    write: text => writer.write(new TextEncoder().encode(text)),
    close: async () => {
      try { await reader.cancel(); } catch { /* already unplugged */ }
      try { writer.releaseLock(); reader.releaseLock(); await port.close(); } catch { /* already closed */ }
    },
  };
  (async () => {
    try { for (;;) { const { value, done } = await reader.read(); if (done) break; tr.onData?.(utf8.decode(value, { stream: true })); } } catch { /* unplugged */ }
    tr.onClose?.();
  })();
  return tr;
}

export const parsePairs = s => Object.fromEntries([...s.matchAll(/(\w+)=(\S+)/g)]
  .map(([, k, v]) => [k, /^-?\d+$/.test(v) ? Number(v) : v]));

export class Device {
  constructor(transport) {
    this.tr = transport; this.buf = ''; this.pending = null; this.chain = Promise.resolve(); this.open = true;
    this.info = {}; this.status = {}; this.config = {};
    transport.onData = s => this.#data(s);
    transport.onClose = () => {
      if (!this.open) return;
      this.open = false;
      this.pending?.fail(new Error('החיבור למכשיר נותק'));
      this.onclose?.();
    };
  }
  #data(s) {
    this.buf += s;
    const lines = this.buf.split('\n');
    this.buf = lines.pop();
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith('#live ')) { this.onlive?.(line.slice(6).split(',').map(Number)); continue; }
      const done = line.match(/^#(ok|err) (\S+) ?(.*)$/), p = this.pending;
      if (!p) continue;
      p.touch();
      if (!done) p.line(line);
      else if (done[2] === p.name) done[1] === 'ok' ? p.finish() : p.fail(new Error(`המכשיר דחה את הפקודה: ${done[3] || done[2]}`));
    }
  }
  // Commands run one at a time. The timeout counts silence, so long dumps are fine.
  request(cmd, onLine = () => {}, idleMs = 6000) {
    const job = () => new Promise((ok, no) => {
      if (!this.open) return no(new Error('המכשיר לא מחובר'));
      let timer;
      const end = fn => v => { clearTimeout(timer); this.pending = null; fn(v); };
      const p = this.pending = { name: cmd.split(' ')[0], line: onLine, finish: end(ok), fail: end(no),
        touch() { clearTimeout(timer); timer = setTimeout(() => p.fail(new Error('המכשיר לא ענה')), idleMs); } };
      p.touch();
      Promise.resolve(this.tr.write(cmd + '\n')).catch(p.fail);
    });
    const res = this.chain.then(job);
    this.chain = res.catch(() => {});
    return res;
  }
  async #read(cmd, tag) {
    let out = null;
    await this.request(cmd, l => { if (l.startsWith(tag + ' ')) out = parsePairs(l); });
    if (!out) throw new Error('תשובה לא מובנת מהמכשיר');
    return out;
  }
  async init() {
    this.info = await this.#read('hello', '#hello');
    if (this.info.proto !== PROTOCOL) throw new Error(`הקושחה והאפליקציה לא באותה גרסה (${this.info.proto} מול ${PROTOCOL}). עדכן את שתיהן`);
    await this.request(`time ${Math.round(Date.now() / 1000)}`);
    if (this.tr.usb) await this.request('pin', l => { if (l.startsWith('#pin ')) this.pin = l.slice(5); });
    await this.refresh();
  }
  async refresh() {
    this.config = await this.#read('get', '#cfg');
    this.status = await this.#read('status', '#status');
  }
  // Reads the values back, so the page shows what the device really stored.
  async set(values) {
    await this.request('set ' + Object.entries(values).map(([k, v]) => `${k}=${v}`).join(' '));
    this.config = await this.#read('get', '#cfg');
    for (const [k, v] of Object.entries(values)) if (this.config[k] !== v) throw new Error(`הערך ${k} לא נשמר במכשיר`);
  }
  close() { this.tr.close(); this.tr.onClose?.(); }
}
