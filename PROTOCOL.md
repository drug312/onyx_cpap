# פרוטוקול בין האפליקציה למכשיר, גרסה 1

**מצב:** האפליקציה נבדקה מול מכשיר מדומה (`sim.js`). הקושחה (`firmware/onyx_logger`) מתקמפלת והלוגיקה שלה נבדקה במחשב, אבל היא עוד לא רצה על לוח אמיתי.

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
| `hello` | `#hello proto=1 fw=<version> board=<name>` |
| `time <unix seconds>` | sets the clock |
| `status` | `#status t= state= batt_mv= records= capacity= log=0/1 live=0/1 imu=0/1` |
| `get` | `#cfg <key>=<value> …` (all keys) |
| `set <key>=<value> …` | all or nothing; stored across restarts |
| `defaults` | restores the defaults below |
| `log 0/1` | stops or starts logging |
| `live 0/1` | while on, `#live <CSV row>` once per second, also between other replies |
| `dump` | `#dump records=N`, the CSV header, rows, `# end` |
| `erase` | erases recordings, keeps settings |
| `motor` | one `pulse1_ms` pulse at `motor_pwm` |

CSV: `t,state,flags,posture,motion_mg,resp_0.1mg,snore_0.1mg`. Every power-on begins with a row whose
state is 255. `# clock t=<s> epoch=<unix seconds>` anywhere within a power-on gives the real time at second `t`.
In `flags`, bit 0 marks a second where a pulse was due and bit 1 a second shaken by the motor.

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
- Bluetooth work must not delay the 416 Hz sampling; `dump` yields between rows.
- Require pairing with the board's PIN, so that a stranger nearby cannot erase or reconfigure.
  The USB-only command `pin` shows it.
- At most three pulses, 5 s apart, then a one-minute pause. Movement ends a pulse at once.
- Losing the connection turns `live` off and does not affect logging.
