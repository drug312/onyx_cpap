# פרוטוקול בין האפליקציה למכשיר, גרסה 2

**מצב:** קוד הקושחה רץ במחשב עם חומרה מדומה מול קוד האפליקציה (`test/simulated.test.js`), והוא מתקמפל ללוח. Bluetooth, החיישן, המיקרופון והמנוע עוד לא נבדקו על לוח אמיתי.

## Transport

Bluetooth LE, Nordic UART Service. Advertised name starts with `Onyx`.

| | UUID |
|---|---|
| Service | `6e400001-b5a3-f393-e0a9-e50e24dcca9e` |
| App → device (write) | `6e400002-…` |
| Device → app (notify) | `6e400003-…` |

ASCII lines ending in `\n`. A line may be split across packets; both sides buffer until `\n`.
The app sends one command at a time. Each ends with `#ok <command>` or `#err <command> <reason>`.

## Commands

| Command | Lines before `#ok` |
|---|---|
| `hello` | `#hello proto=2 fw=<version> board=<name> log=<log id>` |
| `time <unix seconds>` | sets the clock |
| `status` | `#status t= state= batt_mv= first= next= room= capacity= foreign=0/1 boot= epoch= log=0/1 live=0/1 imu=0/1` |
| `get` | `#cfg <key>=<value> …` (all keys) |
| `set <key>=<value> …` | all or nothing; stored across restarts |
| `defaults` | restores the defaults below |
| `log 0/1` | stops or starts recording |
| `live 0/1` | while on, `#live t,state,flags,posture,motion,resp,snore,sound` once per second, also between other replies |
| `read <from> <count>` | `r <number> <base64 of the 48-byte record>` per record |
| `free <number>` | the app has saved every record before this one; the device may reuse that space |
| `wipe` | erases everything, saved or not; keeps settings |
| `dump` | CSV of everything stored, ending in `# end` (for a USB terminal) |
| `motor` | one `pulse1_ms` pulse at `motor_pwm` |
| `pin` | USB only: the Bluetooth pairing code |

`first`/`next`: numbers of the oldest stored record and of the next one. `room`/`capacity`: in records, one per second.
`boot`: number of the current power-on mark, or -1. `epoch`: unix time at `t=0`, or 0. `foreign=1`: flash holds other
data, such as recordings of firmware 1; recording waits for `wipe`.

## Records and offloading

Layout: `firmware/onyx_logger/storage.h`. One record per second: state, movement, breathing and snoring levels, sound
level, battery, five samples of x, y, z below 2 Hz, and a CRC. 2 MB hold about 12 hours. Special states: 255 power-on,
254 clock (unix time in the first 4 wave bytes), 253 seconds lost because memory was full.
In `flags`, bit 0 marks a second where a pulse was due and bit 1 a second shaken by the motor.

1. The app reads from the first number it does not have, and checks numbers and CRCs.
2. It saves the records and its position in one database transaction.
3. Only then does it send `free`. The device erases whole 85-record sectors, oldest first, and always keeps the newest.

Nothing is ever overwritten. With no room left the device stops recording, keeps everything, and later notes the lost time.

## Settings

| Key | Range | Default |
|---|---|---|
| `motion_thr` (mg) | 10–2000 | 80 |
| `sleep_after` (s) | 10–3600 | 240 |
| `resp_thr` (0.1 mg) | 1–1000 | 20 |
| `snore_thr` (0.1 mg) | 1–1000 | 20 |
| `quiet_s` (s) | 4–60 | 8 |
| `vib` | 0/1 | 0 |
| `motor_pwm` | 0–178 | 120 |
| `pulse1_ms` | 50–2000 | 500 |
| `pulse2_ms` | 50–3000 | 1500 |

## Firmware requirements

- Validate every range itself, and clamp the motor to 178/255 at the point of output as well.
- Vibration is off by default and never runs while awake.
- Bluetooth work must not delay the 416 Hz sampling; transfers yield between rows.
- Require pairing with the board's PIN, so that a stranger nearby cannot erase or reconfigure.
  The USB-only command `pin` shows it.
- At most three pulses, 5 s apart, then a one-minute pause. Movement ends a pulse at once.
- Losing the connection turns `live` off and does not affect logging.
- Sound is reduced to one level per second inside the interrupt. Audio is never stored or sent.
- Red LED: a blink every 10 s below 3 hours of room; a double blink every 2 s when recording has stopped. Never the motor.
