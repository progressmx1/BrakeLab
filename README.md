# BrakeLab

F1 25 telemetry analysis. Finds where the driver loses time in braking zones.

## Game settings (F1 25 > Settings > Telemetry)

- UDP Telemetry: On
- UDP Broadcast Mode: Off
- UDP IP Address: 127.0.0.1
- UDP Port: 22025
- UDP Send Rate: 60 Hz
- UDP Format: 2025

## Layout

- `brakelab/` – code (recorder, parser, analysis, UI)
- `data/raw/` – raw UDP recordings
- `data/laps/` – one file per lap

## Phases

1. Recorder: packets 0, 1, 2, 5, 6 → one file per lap
2. Track map from X/Z, coloured by brake
3. Braking zone analysis, lap vs best lap
4. Live view and coaching
