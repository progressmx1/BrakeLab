from brakelab.laps import LAPS_UPLOAD_FOLDER
import csv


def load_lap(path):

	rows = []
	with open(path, mode="r", newline="", encoding="utf-8") as file:
		reader = csv.DictReader(file)

		for row in reader:
			new_row = {key: float(value) for key, value in row.items()}
			rows.append(new_row)
	
	return rows


def find_brake_segments(rows, threshold=0.05):

	start = None
	start_end = []
	for i, row in enumerate(rows):
		if row["brake"] >= threshold and start is None:
			start = i

		elif row["brake"] < threshold and start is not None:
			start_end.append((start, i))
			start = None
	if start is not None:
		start_end.append((start, len(rows)-1))

	return start_end


def merge_segments(rows, start_end, max_gap=30):

	count = 0
	zones = []
	for start, end in start_end:
		if len(zones) < 1 : 
			zones.append((start, end))
		else:
			last_end = zones[len(zones)-1][1]
			end_dist = rows[last_end]["lap_distance"]
			current_dist = rows[start]["lap_distance"]
			gap = current_dist - end_dist

			if gap > max_gap:
				zones.append((start, end))
			else:
				zones[len(zones)-1] = (zones[len(zones)-1][0], end)
		
		count += 1

	return zones

def measure_zone(rows, start, end):
	d = lambda i: rows[i]["lap_distance"]
	last = len(rows) - 1

	# Peak brake inside the zone (end + 1 so the end row is included).
	peak = max(rows[i]["brake"] for i in range(start, end + 1))

	# Release: from the last row still near the peak (>= 90 %) to the zone end.
	near_peak = start
	for i in range(start, end + 1):
		if rows[i]["brake"] >= 0.9 * peak:
			near_peak = i
	release_m = d(end) - d(near_peak)

	# Minimum speed: search from the zone start until full throttle comes back.
	full = end
	while full < last and rows[full]["throttle"] < 0.98:
		full += 1
	apex = min(range(start, full + 1), key=lambda i: rows[i]["speed"])

	# Exit speed: 100 m after the apex.
	x = apex
	while x < last and d(x) < d(apex) + 100:
		x += 1

	return {
		"start_m": d(start),
		"end_m": d(end),
		"peak_brake": peak,
		"release_m": release_m,
		"release_rate": peak * 100 / max(release_m, 1),
		"apex_m": d(apex),
		"min_speed": rows[apex]["speed"],
		"exit_speed": rows[x]["speed"],
	}


ZONE_COLUMNS = ["lap", "zone", "start_m", "end_m", "peak_brake", "release_m", "release_rate", "apex_m", "min_speed", "exit_speed"]


# One file per recording: <name>_zones.csv, one row per zone of every lap in <name>_index.csv.
def write_zones(name):
	with open(LAPS_UPLOAD_FOLDER / f"{name}_index.csv", newline="") as file:
		laps = list(csv.DictReader(file))

	with open(LAPS_UPLOAD_FOLDER / f"{name}_zones.csv", "w", newline="") as file:
		writer = csv.writer(file)
		writer.writerow(ZONE_COLUMNS)
		for lap in laps:
			rows = load_lap(LAPS_UPLOAD_FOLDER / lap["file"])
			for n, (s, e) in enumerate(merge_segments(rows, find_brake_segments(rows)), 1):
				z = measure_zone(rows, s, e)
				writer.writerow([lap["lap"], n] + [round(z[k], 3) for k in ZONE_COLUMNS[2:]])


if __name__ == "__main__":
	for index in sorted(LAPS_UPLOAD_FOLDER.glob("*_index.csv")):
		name = index.name.removesuffix("_index.csv")
		write_zones(name)
		print("wrote", f"{name}_zones.csv")
