import struct

header_format_string = "<HBBBBBQfIIBB"
header_names = ["m_packetFormat","m_gameYear","m_gameMajorVersion","m_gameMinorVersion","m_packetVersion","m_packetId","m_sessionUID","m_sessionTime","m_frameIdentifier","m_overallFrameIdentifier","m_playerCarIndex","m_secondaryPlayerCarIndex"]


motion_format_string = "<ffffffhhhhhhffffff"
motion_names = ["m_worldPositionX","m_worldPositionY","m_worldPositionZ","m_worldVelocityX","m_worldVelocityY","m_worldVelocityZ","m_worldForwardDirX","m_worldForwardDirY","m_worldForwardDirZ","m_worldRightDirX","m_worldRightDirY","m_worldRightDirZ","m_gForceLateral","m_gForceLongitudinal","m_gForceVertical","m_yaw","m_pitch","m_roll"]

lap_data_format_string = "<IIHBHBHBHBfffBBBBBBBBBBBBBBBHHBfB"
lap_data_names = ["m_lastLapTimeInMS","m_currentLapTimeInMS","m_sector1TimeMSPart","m_sector1TimeMinutesPart","m_sector2TimeMSPart","m_sector2TimeMinutesPart","m_deltaToCarInFrontMSPart","m_deltaToCarInFrontMinutesPart","m_deltaToRaceLeaderMSPart","m_deltaToRaceLeaderMinutesPart","m_lapDistance","m_totalDistance","m_safetyCarDelta","m_carPosition","m_currentLapNum","m_pitStatus","m_numPitStops","m_sector","m_currentLapInvalid","m_penalties","m_totalWarnings","m_cornerCuttingWarnings","m_numUnservedDriveThroughPens","m_numUnservedStopGoPens","m_gridPosition","m_driverStatus","m_resultStatus","m_pitLaneTimerActive","m_pitLaneTimeInLaneInMS","m_pitStopTimerInMS","m_pitStopShouldServePen","m_speedTrapFastestSpeed","m_speedTrapFastestLap"]


telemetry_format_string = "<HfffBbHBBHHHHHBBBBBBBBHffffBBBB"
telemetry_names = ["m_speed","m_throttle","m_steer","m_brake","m_clutch","m_gear","m_engineRPM","m_drs","m_revLightsPercent","m_revLightsBitValue",
	"m_brakesTemperature_RL","m_brakesTemperature_RR","m_brakesTemperature_FL","m_brakesTemperature_FR",
	"m_tyresSurfaceTemperature_RL","m_tyresSurfaceTemperature_RR","m_tyresSurfaceTemperature_FL","m_tyresSurfaceTemperature_FR",
	"m_tyresInnerTemperature_RL","m_tyresInnerTemperature_RR","m_tyresInnerTemperature_FL","m_tyresInnerTemperature_FR",
	"m_engineTemperature",
	"m_tyresPressure_RL","m_tyresPressure_RR","m_tyresPressure_FL","m_tyresPressure_FR",
	"m_surfaceType_RL","m_surfaceType_RR","m_surfaceType_FL","m_surfaceType_FR"]

setup_format_string = "<BBBBffffBBBBBBBBBffffBf"
setup_names = ["m_frontWing","m_rearWing","m_onThrottle","m_offThrottle",
	"m_frontCamber","m_rearCamber","m_frontToe","m_rearToe",
	"m_frontSuspension","m_rearSuspension","m_frontAntiRollBar","m_rearAntiRollBar",
	"m_frontSuspensionHeight","m_rearSuspensionHeight","m_brakePressure","m_brakeBias","m_engineBraking",
	"m_rearLeftTyrePressure","m_rearRightTyrePressure","m_frontLeftTyrePressure","m_frontRightTyrePressure",
	"m_ballast","m_fuelLoad"]


def parse_header(packet):
	data = struct.unpack_from(header_format_string, packet, 0)
	return dict(zip(header_names, data))

def parse_motion(packet, player_index):
	offset = 29 + player_index * 60
	data = struct.unpack_from(motion_format_string, packet, offset)
	return dict(zip(motion_names, data))

def parse_lap_data(packet,player_index):
	offset = 29 + player_index * 57
	data = struct.unpack_from(lap_data_format_string, packet, offset)
	return dict(zip(lap_data_names, data))

def parse_telemetry(packet, player_index):
	offset = 29 + player_index * 60
	data = struct.unpack_from(telemetry_format_string, packet, offset)
	return dict(zip(telemetry_names, data))

def parse_setup(packet, player_index):
	offset = 29 + player_index * 50
	data = struct.unpack_from(setup_format_string, packet, offset)
	return dict(zip(setup_names, data))

