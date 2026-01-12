import sys
import socket
import threading
import hashlib
import base64
import struct
import json
import os
import datetime
import webbrowser
import time
from http.server import SimpleHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn

# ==================================================================================
# WELDGUARD SERVER (PYTHON)
# ==================================================================================
# This script serves two main purposes:
# 1. HTTP Web Server: Serves the HTML/JS/CSS files to the browser.
# 2. WebSocket Host: Manages real-time communication between Operators and Manager.
# ==================================================================================

# --- CONFIGURATION ---
PORT = 8080       # Port to serve the application
MAGIC_STRING = b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11' # WebSocket Protocol Magic GUID
LOG_DIR = 'logs'  # Directory to store shift history JSON files

# --- GLOBAL STATE ---
clients = []
clients_lock = threading.Lock() 

if not os.path.exists(LOG_DIR):
    os.makedirs(LOG_DIR)

# --- UTILITY: GET LOCAL IP ---
def get_local_ip():
    try:
        # Connect to a public DNS server to determine the local routing IP
        # (Doesn't actually send data)
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"

HOST_IP = get_local_ip()

# --- THREADED SERVER ---
class ThreadedHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True

# --- REQUEST HANDLER ---
class WebSocketHandler(SimpleHTTPRequestHandler):
    
    def do_GET(self):
        # 1. WEBSOCKET UPGRADE
        if self.headers.get('Upgrade') == 'websocket':
            self.handle_websocket()
            return

        # 2. API: FETCH LOG
        if self.path.startswith('/api/history/'):
            filename = self.path.split('/')[-1]
            filepath = os.path.join(LOG_DIR, filename)
            if os.path.exists(filepath):
                try:
                    with open(filepath, 'r') as f:
                        data = json.load(f)
                    self.send_response(200)
                    self.send_header('Content-type', 'application/json')
                    self.end_headers()
                    self.wfile.write(json.dumps(data).encode('utf-8'))
                except Exception as e:
                    self.send_error(500, f"Error reading log: {str(e)}")
            else:
                self.send_error(404, "Log file not found")
            return

        # 3. API: LIST LOGS
        if self.path == '/api/history':
            try:
                files = [f for f in os.listdir(LOG_DIR) if f.endswith('.json') and f.startswith('shift_')]
                files.sort(reverse=True)
                self.send_response(200)
                self.send_header('Content-type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps(files).encode('utf-8'))
            except Exception as e:
                self.send_error(500, f"Error listing logs: {str(e)}")
            return

        # 4. SERVE STATIC FILES
        super().do_GET()

    def handle_websocket(self):
        key = self.headers.get('Sec-WebSocket-Key')
        resp_key = base64.b64encode(hashlib.sha1(key.encode() + MAGIC_STRING).digest()).decode()
        
        response = (
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {resp_key}\r\n\r\n"
        )
        self.request.sendall(response.encode())
        
        with clients_lock:
            clients.append(self.request)
            print(f"Client connected. Total: {len(clients)}")

        try:
            while True:
                data = self.receive_frame()
                if data is None:
                    break
                
                # Handle PING (Keep-Alive) logic if needed, but for now we rely on Text frames
                # If data is a string, it's a text message
                if isinstance(data, str):
                    try:
                        msg_obj = json.loads(data)
                        if msg_obj.get('type') == 'save_shift_log':
                            self.save_log(msg_obj.get('data'))
                    except:
                        pass
                    self.broadcast(data)
                
        except Exception as e:
            print(f"WebSocket Error: {e}")
        finally:
            with clients_lock:
                if self.request in clients:
                    clients.remove(self.request)
            print("Client disconnected")

    def save_log(self, data):
        try:
            now = datetime.datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
            cell = data.get('cell', 'unknown')
            operator = data.get('operator', 'unknown')
            safe_op = "".join([c for c in str(operator) if c.isalnum() or c in (' ', '-', '_')]).strip() or "unknown"
            filename = f"shift_{now}_cell{cell}_{safe_op}.json"
            filepath = os.path.join(LOG_DIR, filename)
            with open(filepath, 'w') as f:
                json.dump(data, f, indent=2)
            print(f"Saved log file: {filename}")
        except Exception as e:
            print(f"Error saving log: {e}")

    def receive_frame(self):
        try:
            header = self.read_bytes(2)
        except:
            return None
        if not header: return None
        
        b1, b2 = header
        opcode = b1 & 0x0F
        masked = b2 & 0x80
        payload_len = b2 & 0x7F

        if opcode == 8: return None # Close
        if opcode == 9: # Ping
            # Read payload and send Pong
            self.handle_ping(payload_len, masked)
            return "" # Continue loop

        if payload_len == 126:
            data = self.read_bytes(2)
            if not data: return None
            payload_len = struct.unpack(">H", data)[0]
        elif payload_len == 127:
            data = self.read_bytes(8)
            if not data: return None
            payload_len = struct.unpack(">Q", data)[0]

        masks = None
        if masked:
            masks = self.read_bytes(4)
            if not masks: return None

        payload = b""
        remaining = payload_len
        while remaining > 0:
            chunk = self.request.recv(min(4096, remaining))
            if not chunk: break
            payload += chunk
            remaining -= len(chunk)

        if masked:
            decoded = bytearray()
            for i in range(len(payload)):
                decoded.append(payload[i] ^ masks[i % 4])
            payload = decoded

        try:
            return payload.decode('utf-8')
        except:
            return None

    def handle_ping(self, payload_len, masked):
        # Read the rest of the ping frame
        masks = None
        if masked:
            masks = self.read_bytes(4)
        
        payload = b""
        remaining = payload_len
        while remaining > 0:
            chunk = self.request.recv(min(4096, remaining))
            if not chunk: break
            payload += chunk
            remaining -= len(chunk)
            
        # Send Pong (Opcode 0xA)
        # We just send back an empty pong or echo payload. 
        # For simplicity, sending empty pong.
        header = bytearray()
        header.append(0x8A) # FIN + Pong
        header.append(0)    # Length 0
        self.request.sendall(header)

    def read_bytes(self, num):
        data = b''
        while len(data) < num:
            chunk = self.request.recv(num - len(data))
            if not chunk: raise Exception("Connection closed")
            data += chunk
        return data

    def broadcast(self, message):
        payload = message.encode('utf-8')
        header = bytearray()
        header.append(0x81)
        if len(payload) <= 125:
            header.append(len(payload))
        elif len(payload) <= 65535:
            header.append(126)
            header.extend(struct.pack(">H", len(payload)))
        else:
            header.append(127)
            header.extend(struct.pack(">Q", len(payload)))
        frame = header + payload
        
        with clients_lock:
            for client in clients:
                try:
                    client.sendall(frame)
                except:
                    pass

def open_browser():
    # Wait a moment for server to start
    time.sleep(1.5)
    url = f"http://{HOST_IP}:{PORT}/"
    print(f"Opening {url}...")
    webbrowser.open(url)

if __name__ == '__main__':
    script_dir = os.path.dirname(os.path.abspath(__file__))
    os.chdir(script_dir) 
    
    print("="*60)
    print(f"  WELDGUARD SERVER RUNNING")
    print(f"  Local Network IP: {HOST_IP}")
    print(f"  Port:             {PORT}")
    print("="*60)
    print(f"  Manager Dashboard: http://{HOST_IP}:{PORT}/manager.html")
    print(f"  Operator App:      http://{HOST_IP}:{PORT}/operator.html")
    print("="*60)
    
    # Auto-open the manager dashboard
    threading.Thread(target=open_browser).start()
    
    server = ThreadedHTTPServer(('0.0.0.0', PORT), WebSocketHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server...")
        server.server_close()
