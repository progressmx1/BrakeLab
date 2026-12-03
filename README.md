# BrakeLab

F1 25 telemetry analysis. Finds where the driver loses time in braking zones.

## Requirements

- Python 3.9 or later. The Python code uses only the standard library.
- F1 25 on the same computer.
- A web browser. The page needs an internet connection for its fonts, the 3D view (three.js) and the AI engineer.

## Game settings (F1 25 > Settings > Telemetry)

- UDP Telemetry: On
- UDP Broadcast Mode: Off
- UDP IP Address: 127.0.0.1
- UDP Port: 22025
- UDP Send Rate: 60 Hz
- UDP Format: 2025

## How to run BrakeLab, step by step

Run every command from the project folder (the folder with this README).

### 1. Record a session

Start the recorder before you go on track:

```powershell
python -m brakelab.recorder
```

Drive some laps. When you are back in the garage, push **Ctrl+C** to stop the recorder.
The recording is in `data/raw/f1_25_<time>.bin`. Each run of the recorder makes a new file.
When the game sends nothing, the recorder prints `timed out` every 5 seconds. This is normal.

### 2. Split the recording into laps

This makes one CSV per timed lap and an index file in `data/laps/`.
Put the name of your recording (without `.bin`) in the command:

```powershell
python -c "from brakelab.laps import make_laps, write_laps; n = 'f1_25_1796154103.0669596'; write_laps(n, *make_laps(f'data/raw/{n}.bin'))"
```

To check the result, read the first 2 lines of one lap file:

```powershell
Get-Content data\laps\f1_25_1796154103.0669596_Lap_01.csv -TotalCount 2
```

The first line must be `lap_distance,x,y,z,speed,throttle,brake,steer,gear,rpm`.

### 3. Find the braking zones

This writes `<recording>_zones.csv` for every recording in `data/laps/`:

```powershell
python -m brakelab.zones
```

Do this step again after each new recording.

### 4. Open the page

Start a local web server:

```powershell
python -m http.server 8000
```

Then open <http://localhost:8000/ui/> in the browser. Keep the server running while you use the page; push **Ctrl+C** to stop it.
After you make new files in steps 2 and 3, reload the page with **Ctrl+F5**.

### 5. Use the page

- **Lap** and **Reference** (top): select the lap to review and the lap to compare with. The default reference is the best valid lap.
- **Braking zones**: the zones that lose the most time are first. Click a row to open the 3D view of that zone.
- **3D view**: drag to turn it, right-drag to move it, use the wheel to zoom. **Play** moves your car at its real speed; the reference car starts the section at the same moment.
- **Track map**: click a zone number for its 3D view, or click any other point of the track for the 400 m around it.
- **Telemetry**: drag to zoom, double-click to reset. After a zoom of 1.5 km or less, click **3D view of this range**.
- **Keys**: ↑ / ↓ previous or next lap, 1 / 2 / 3 map mode, L largest loss in 3D, 0 reset the zoom.

### 6. AI race engineer (optional)

1. Click **AI settings** and enter an Anthropic or OpenAI API key.
2. Click **Load models**, select a model, then click **Save**.
3. In the **AI race engineer** card, edit the question if necessary, then click **Analyse**.

The key stays in this browser (localStorage). The page sends it only to its own provider.
The panel shows the cost estimate before you ask, and the tokens and cost after the answer.

## Layout

- `brakelab/recorder.py` – records UDP packets 0, 1, 2, 5 and 6 to `data/raw/`
- `brakelab/reader.py`, `brakelab/parser.py` – read the recording and decode the packets
- `brakelab/laps.py` – splits a recording into one CSV per lap
- `brakelab/zones.py` – finds and measures the braking zones of each lap
- `ui/` – the web page (map, telemetry, braking zones, 3D view, AI engineer)
- `data/raw/` – raw UDP recordings (not in git)
- `data/laps/` – lap, index and zone CSV files (not in git)

## Phases

1. Recorder: packets 0, 1, 2, 5, 6 → one file per lap
2. Track map from X/Z, coloured by brake
3. Braking zone analysis, lap vs best lap
4. Live view and coaching
