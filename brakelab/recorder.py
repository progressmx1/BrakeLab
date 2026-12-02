import socket
from pathlib import Path
import time
import struct

UPLOAD_FOLDER = Path(__file__).parent.parent / "data" / "raw"
UPLOAD_FOLDER.mkdir(exist_ok=True)

name = f"f1_25_{time.time()}.bin"

ip = "127.0.0.1"
port = 22025

server_socket = socket.socket(family=socket.AF_INET, type=socket.SOCK_DGRAM)
server_socket.bind((ip, port))
server_socket.settimeout(5)

#listening to the UDP messages
with open(UPLOAD_FOLDER / name, "ab") as file:
	while True:
		try:
			data = server_socket.recv(2048)

			if data[6] in (0, 1, 2, 5, 6):
				file.write(struct.pack("<H", len(data)))
				file.write(data)

		except socket.timeout as e:
			print(e)
