from brakelab.reader import read_packets
import csv
from brakelab.parser import parse_header,parse_motion,parse_lap_data, parse_telemetry
from pathlib import Path

LAPS_UPLOAD_FOLDER = Path(__file__).parent.parent / "data" / "laps"

def make_laps(bin_path):
	packets = read_packets(bin_path)
	laps ={}
	flags = {}
	times = {}
	last_lap = None
	last_motion = None
	temp_lap_number = None
	

	for packet in packets:
		header = parse_header(packet)	

		if header["m_packetId"] == 2:
			last_lap = parse_lap_data(packet, header["m_playerCarIndex"])

		elif header["m_packetId"] == 0:
			last_motion = parse_motion(packet, header["m_playerCarIndex"])

		elif header["m_packetId"] == 6 and last_lap and last_motion and last_lap["m_lapDistance"] >= 0:
			telemetry = parse_telemetry(packet, header["m_playerCarIndex"])

			lap_num = last_lap["m_currentLapNum"]

			if temp_lap_number is None:
				temp_lap_number = lap_num


			if temp_lap_number < lap_num:
				times[temp_lap_number] = last_lap["m_lastLapTimeInMS"]

			csv_row = [last_lap["m_lapDistance"], last_motion["m_worldPositionX"],last_motion["m_worldPositionY"], last_motion["m_worldPositionZ"],telemetry["m_speed"], telemetry["m_throttle"], telemetry["m_brake"], telemetry["m_steer"], telemetry["m_gear"], telemetry["m_engineRPM"]]
			laps.setdefault(lap_num, []).append(csv_row)


			if last_lap["m_currentLapInvalid"] == 1:
				flags[lap_num] = 1

			temp_lap_number = lap_num

	return laps, flags, times


def write_laps(name, laps, flags, times):
	with open(f"{LAPS_UPLOAD_FOLDER}/{name}_index.csv", "w", newline="") as file:

		writer = csv.writer(file)
		writer.writerow(["file", "lap", "time_ms", "invalid"])
		
		for key, value in times.items():
			file_name = f"{name}_Lap_{key:02d}.csv"
			with open(LAPS_UPLOAD_FOLDER / file_name, "w", newline="") as lap_file:
				w = csv.writer(lap_file)
				w.writerow(["lap_distance", "x","y", "z", "speed", "throttle", "brake", "steer", "gear", "rpm"])
				w.writerows(laps[key])

			
			writer.writerow([file_name, key, value, flags.get(key, 0)])







