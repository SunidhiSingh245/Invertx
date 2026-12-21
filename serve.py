"""Serve the InvertX UI and execute live C workloads on Ubuntu."""
import csv
import errno
import json
import subprocess
import tempfile
import time
from http.client import HTTPConnection, HTTPException
from http.server import HTTPServer, SimpleHTTPRequestHandler
from pathlib import Path

ROOT = Path(__file__).resolve().parent
HOST, PORT = "127.0.0.1", 8765
URL = f"http://localhost:{PORT}/#lab"


def invoke(work, *args):
    result = subprocess.run([ROOT / "invertx", *args], cwd=work, text=True,
                            capture_output=True, timeout=30)
    if result.returncode:
        raise ValueError(result.stderr.strip() or "The scheduler rejected the workload.")
    return result.stdout


def integer(data, key, low, high):
    value = data.get(key)
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{key.capitalize()} must be between {low} and {high}.")
    return str(value)


class Handler(SimpleHTTPRequestHandler):
    server_version = "InvertX/1"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "dist"), **kwargs)

    def reply(self, status, content):
        body = json.dumps(content).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path not in ("/api/run", "/api/generate", "/api/stress", "/api/observe", "/api/example"):
            return self.reply(404, {"error": "Unknown operation."})
        host = self.headers.get("Host")
        port = self.server.server_port
        if host not in (f"localhost:{port}", f"127.0.0.1:{port}") or self.headers.get("Origin") not in (None, f"http://{host}"):
            return self.reply(403, {"error": "Use the local InvertX dashboard."})
        if self.headers.get_content_type() != "application/json":
            return self.reply(415, {"error": "Expected a JSON request."})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 1 <= size <= 65536:
                return self.reply(413, {"error": "Workloads must be smaller than 64 KiB."})
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError("Expected workload settings.")
            with tempfile.TemporaryDirectory(prefix="invertx-") as directory:
                work = Path(directory)
                if self.path == "/api/observe":
                    self.write_workload(work, data)
                    return self.observe(work)
                content = self.execute(work, data)
            self.reply(200, content)
        except ValueError as error:
            self.reply(400, {"error": str(error)})
        except subprocess.TimeoutExpired:
            self.reply(422, {"error": "The run exceeded 30 seconds. Reduce the workload and try again."})
        except OSError:
            self.reply(500, {"error": "Could not run the C executable. Start it with make serve in Ubuntu."})

    def send_event(self, event):
        self.wfile.write((json.dumps(event) + "\n").encode())
        self.wfile.flush()

    def observe(self, work):
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        started = time.monotonic()
        path = work / "events.csv"
        fields = ("mode", "tick", "event", "task", "resource", "blocker", "duration")
        try:
            with (work / "terminal.txt").open("w+") as terminal, (work / "error.txt").open("w+") as errors:
                with subprocess.Popen([ROOT / "invertx", "workload.txt", "--observe"],
                                      cwd=work, stdout=terminal, stderr=errors) as child:
                    offset = 0
                    active_mode = None
                    try:
                        while True:
                            done = child.poll() is not None
                            if time.monotonic() - started > 30:
                                raise TimeoutError
                            if path.exists():
                                with path.open(encoding="ascii", newline="") as trace:
                                    trace.seek(offset)
                                    while line := trace.readline():
                                        if not line.endswith("\n"):
                                            break
                                        offset = trace.tell()
                                        row = dict(zip(fields, next(csv.reader([line]))))
                                        if row["mode"] == "mode":
                                            continue
                                        if active_mode != row["mode"]:
                                            active_mode = row["mode"]
                                            self.send_event({"type": "mode", "mode": active_mode})
                                        if row["event"] in {"dispatch", "preempt", "lock", "unlock", "block",
                                                             "ready", "priority", "chain", "finish",
                                                             "deadline_miss", "deadlock", "unfinished"}:
                                            self.send_event({"type": "event", "row": row})
                            if done:
                                break
                            time.sleep(0.035)
                    finally:
                        if child.poll() is None:
                            child.kill()
                    if child.returncode:
                        errors.seek(0)
                        self.send_event({"type": "error", "error": errors.read().strip() or "The scheduler stopped."})
                        return
                terminal.seek(0)
                self.send_event({"type": "complete", "terminal": terminal.read(),
                                 "csv": path.read_text(encoding="ascii")})
        except TimeoutError:
            self.send_event({"type": "error", "error": "The live run exceeded 30 seconds. Try a smaller workload."})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except OSError:
            self.send_event({"type": "error", "error": "Could not stream the Ubuntu scheduler results."})

    def execute(self, work, data):
        if self.path == "/api/example":
            return {"scenario": (ROOT / "scenarios" / "classic.txt").read_text(encoding="ascii")}
        if self.path == "/api/generate":
            return {"scenario": invoke(work, "--case", integer(data, "seed", 0, 2147483647),
                                       integer(data, "case", 1, 10000))}
        if self.path == "/api/stress":
            terminal = invoke(work, "--stress", integer(data, "count", 1, 500),
                              integer(data, "seed", 0, 2147483647))
            return {"terminal": terminal, "csv": (work / "stress.csv").read_text(encoding="ascii")}

        self.write_workload(work, data)
        terminal = invoke(work, "workload.txt")
        return {"terminal": terminal, "csv": (work / "events.csv").read_text(encoding="ascii")}

    @staticmethod
    def write_workload(work, data):
        scenario = data.get("scenario")
        if not isinstance(scenario, str) or not scenario.strip():
            raise ValueError("Enter at least one task to run.")
        if not scenario.isascii() or "\0" in scenario:
            raise ValueError("Use ASCII task names and numbers.")
        (work / "workload.txt").write_text(scenario + "\n", encoding="ascii")


def invertx_is_running():
    connection = HTTPConnection(HOST, PORT, timeout=3)
    try:
        connection.request("GET", "/")
        response = connection.getresponse()
        if response.status != 200:
            return False
        if response.getheader("Server", "").startswith("InvertX/"):
            return True
        # Recognize servers started before InvertX added a server identifier.
        page = response.read(16384)
        return b"<title>InvertX " in page and b'id="workload-form"' in page
    except (OSError, HTTPException):
        return False
    finally:
        connection.close()


def main():
    try:
        server = HTTPServer((HOST, PORT), Handler)
    except OSError as error:
        if error.errno != errno.EADDRINUSE:
            raise
        if invertx_is_running():
            print(f"InvertX is already running. Open {URL}", flush=True)
            return
        raise SystemExit(f"Port {PORT} is busy with another service or an unresponsive server. "
                         "Close the service using that port, then retry make serve.")
    with server:
        print(f"InvertX is available at {URL}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
