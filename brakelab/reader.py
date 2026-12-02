from pathlib import Path
import struct

UPLOAD_FOLDER = Path(__file__).parent.parent / "data" / "raw"


def read_packets(path):
	data = Path(path).read_bytes()
	packets = []
	i = 0
	while i < len(data):
		length = struct.unpack_from("<H", data, i)[0]
		i += 2
		packets.append(data[i:i + length])
		i += length
	return packets


if __name__ == "__main__":
	for path in sorted(UPLOAD_FOLDER.glob("*.bin")):
		packets = read_packets(path)
		print(path.name, len(packets), {p[6] for p in packets}, {len(p) for p in packets})
