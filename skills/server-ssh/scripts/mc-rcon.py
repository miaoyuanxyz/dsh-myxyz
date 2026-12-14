#!/usr/bin/env python3
"""Minecraft RCON 客户端（server.properties 已启用 rcon, 127.0.0.1:25575）
用法: mc-rcon.py "<命令>"
      mc-rcon.py list
"""
import socket
import struct
import sys

HOST = "127.0.0.1"
PORT = 25575
PASSWORD = "HF1024MCbuild"


def send(sock, ptype, payload, req_id=1):
    data = struct.pack("<ii", req_id, ptype) + payload.encode() + b"\x00\x00"
    sock.sendall(struct.pack("<i", len(data)) + data)
    pkt_len = struct.unpack("<i", sock.recv(4))[0]
    resp = b""
    while len(resp) < pkt_len:
        chunk = sock.recv(pkt_len - len(resp))
        if not chunk:
            break
        resp += chunk
    _id, _type = struct.unpack("<ii", resp[:8])
    return _id, _type, resp[8:-2].decode("utf-8", "replace")


def main():
    if len(sys.argv) < 2:
        print("usage: mc-rcon.py <command>")
        sys.exit(2)
    cmd = " ".join(sys.argv[1:])
    s = socket.create_connection((HOST, PORT), timeout=5)
    i, t, msg = send(s, 3, PASSWORD)
    if t == -1:
        print("RCON AUTH FAILED")
        sys.exit(1)
    _i, _t, out = send(s, 2, cmd)
    print(out)
    s.close()


if __name__ == "__main__":
    main()