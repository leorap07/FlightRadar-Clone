#!/usr/bin/env python3
import json
import os
import posixpath
import sys
import threading
import time
from dataclasses import dataclass
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union
from urllib import error, parse, request


ROOT_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = ROOT_DIR / "public"
OPENSKY_API_ROOT = "https://opensky-network.org/api"
OPENSKY_TOKEN_URL = (
    "https://auth.opensky-network.org/auth/realms/opensky-network/"
    "protocol/openid-connect/token"
)


def load_dotenv() -> None:
    dotenv_path = ROOT_DIR / ".env"
    if not dotenv_path.exists():
        return

    for raw_line in dotenv_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip("'").strip('"')
        os.environ.setdefault(key, value)


@dataclass
class TokenState:
    access_token: Optional[str] = None
    expires_at: float = 0.0


class OpenSkyClient:
    def __init__(self) -> None:
        self.client_id = os.environ.get("OPENSKY_CLIENT_ID", "").strip()
        self.client_secret = os.environ.get("OPENSKY_CLIENT_SECRET", "").strip()
        self.token_state = TokenState()
        self.lock = threading.Lock()

    @property
    def auth_configured(self) -> bool:
        return bool(self.client_id and self.client_secret)

    def _fetch_token(self) -> str:
        payload = parse.urlencode(
            {
                "grant_type": "client_credentials",
                "client_id": self.client_id,
                "client_secret": self.client_secret,
            }
        ).encode("utf-8")

        req = request.Request(
            OPENSKY_TOKEN_URL,
            data=payload,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            method="POST",
        )

        with request.urlopen(req, timeout=15) as response:
            data = json.loads(response.read().decode("utf-8"))

        token = data["access_token"]
        expires_in = int(data.get("expires_in", 1800))
        self.token_state = TokenState(
            access_token=token,
            expires_at=time.time() + max(expires_in - 30, 30),
        )
        return token

    def get_token(self, force_refresh: bool = False) -> Optional[str]:
        if not self.auth_configured:
            return None

        with self.lock:
            if (
                not force_refresh
                and self.token_state.access_token
                and time.time() < self.token_state.expires_at
            ):
                return self.token_state.access_token
            return self._fetch_token()

    def request_json(
        self,
        endpoint: str,
        query: Optional[Union[Dict[str, Any], List[Tuple[str, Any]]]] = None,
        require_auth: bool = False,
    ) -> Any:
        query_string = ""
        if query:
            if isinstance(query, dict):
                cleaned = {
                    key: value
                    for key, value in query.items()
                    if value is not None and value != ""
                }
                query_string = parse.urlencode(cleaned, doseq=True)
            else:
                query_string = parse.urlencode(
                    [(key, value) for key, value in query if value is not None and value != ""],
                    doseq=True,
                )

        url = f"{OPENSKY_API_ROOT}{endpoint}"
        if query_string:
            url = f"{url}?{query_string}"

        attempts = 2 if self.auth_configured else 1
        last_error: Optional[Exception] = None

        for attempt in range(attempts):
            headers = {"Accept": "application/json"}
            try:
                token = self.get_token(force_refresh=attempt > 0)
            except Exception as exc:
                last_error = exc
                if require_auth:
                    raise RuntimeError(f"OpenSky authentication failed: {exc}") from exc
                token = None
            if token:
                headers["Authorization"] = f"Bearer {token}"
            elif require_auth:
                raise PermissionError("OpenSky credentials are required for this endpoint.")

            req = request.Request(url, headers=headers, method="GET")

            try:
                with request.urlopen(req, timeout=20) as response:
                    body = response.read().decode("utf-8")
                    if not body:
                        return None
                    return json.loads(body)
            except error.HTTPError as exc:
                last_error = exc
                if exc.code == HTTPStatus.UNAUTHORIZED and self.auth_configured:
                    continue
                if exc.code == HTTPStatus.NOT_FOUND:
                    return None
                details = exc.read().decode("utf-8", errors="replace")
                raise RuntimeError(
                    f"OpenSky request failed with {exc.code}: {details or exc.reason}"
                ) from exc
            except Exception as exc:  # pragma: no cover - surfaced to client
                last_error = exc
                break

        raise RuntimeError(f"OpenSky request failed: {last_error}") from last_error


def normalize_state_vector(row: List[Any]) -> Dict[str, Any]:
    return {
        "icao24": row[0],
        "callsign": (row[1] or "").strip(),
        "originCountry": row[2],
        "timePosition": row[3],
        "lastContact": row[4],
        "longitude": row[5],
        "latitude": row[6],
        "baroAltitude": row[7],
        "onGround": row[8],
        "velocity": row[9],
        "trueTrack": row[10],
        "verticalRate": row[11],
        "sensors": row[12],
        "geoAltitude": row[13],
        "squawk": row[14],
        "spi": row[15],
        "positionSource": row[16],
        "category": row[17] if len(row) > 17 else None,
    }


def parse_bbox(query: Dict[str, List[str]]) -> Dict[str, float]:
    bbox_values = query.get("bbox", [])
    if bbox_values:
        south, west, north, east = [float(value) for value in bbox_values[0].split(",")]
        return {"lamin": south, "lomin": west, "lamax": north, "lomax": east}

    required = ["lamin", "lomin", "lamax", "lomax"]
    return {key: float(query[key][0]) for key in required}


def json_response(handler: SimpleHTTPRequestHandler, status: int, payload: Any) -> None:
    encoded = json.dumps(payload).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(encoded)))
    handler.send_header("Cache-Control", "no-store")
    handler.end_headers()
    handler.wfile.write(encoded)


def error_response(handler: SimpleHTTPRequestHandler, status: int, message: str) -> None:
    json_response(handler, status, {"error": message})


class RadarHandler(SimpleHTTPRequestHandler):
    opensky = OpenSkyClient()

    def translate_path(self, path: str) -> str:
        path = path.split("?", 1)[0].split("#", 1)[0]
        path = posixpath.normpath(parse.unquote(path))
        parts = [part for part in path.split("/") if part and part not in (".", "..")]
        current = PUBLIC_DIR
        for part in parts:
            current = current / part
        return str(current)

    def log_message(self, format: str, *args: Any) -> None:
        sys.stdout.write("%s - - [%s] %s\n" % (self.address_string(), self.log_date_time_string(), format % args))

    def do_GET(self) -> None:  # noqa: N802
        parsed = parse.urlparse(self.path)
        if parsed.path.startswith("/api/"):
            self.handle_api(parsed)
            return

        if parsed.path == "/":
            self.path = "/index.html"
        super().do_GET()

    def handle_api(self, parsed: parse.ParseResult) -> None:
        query = parse.parse_qs(parsed.query)
        try:
            if parsed.path == "/api/health":
                json_response(
                    self,
                    200,
                    {
                        "ok": True,
                        "authConfigured": self.opensky.auth_configured,
                        "serverTime": int(time.time()),
                    },
                )
                return

            if parsed.path == "/api/config":
                json_response(
                    self,
                    200,
                    {
                        "authConfigured": self.opensky.auth_configured,
                        "refreshIntervalMs": 12000,
                        "maxFlightsRendered": 700,
                        "maxViewAreaAnonymous": 150,
                        "maxViewAreaAuthenticated": 500,
                        "defaultCenter": [42.361145, -30.0],
                        "defaultZoom": 5,
                    },
                )
                return

            if parsed.path == "/api/states":
                bbox = parse_bbox(query)
                payload = self.opensky.request_json(
                    "/states/all",
                    {
                        **bbox,
                        "extended": 1,
                        "icao24": query.get("icao24", []),
                    },
                    require_auth=False,
                )
                states = [normalize_state_vector(row) for row in payload.get("states", []) if row]
                json_response(
                    self,
                    200,
                    {
                        "time": payload.get("time"),
                        "states": states,
                        "stateCount": len(states),
                        "authConfigured": self.opensky.auth_configured,
                    },
                )
                return

            if parsed.path == "/api/tracks":
                icao24 = query.get("icao24", [""])[0].lower().strip()
                track_time = int(query.get("time", ["0"])[0])
                if not icao24:
                    error_response(self, 400, "Missing icao24 parameter.")
                    return
                payload = self.opensky.request_json(
                    "/tracks/all",
                    {"icao24": icao24, "time": track_time},
                    require_auth=True,
                )
                json_response(self, 200, payload or {"path": []})
                return

            if parsed.path == "/api/flights/aircraft":
                icao24 = query.get("icao24", [""])[0].lower().strip()
                begin = query.get("begin", [""])[0]
                end = query.get("end", [""])[0]
                if not icao24 or not begin or not end:
                    error_response(self, 400, "Missing icao24, begin, or end parameter.")
                    return
                payload = self.opensky.request_json(
                    "/flights/aircraft",
                    {"icao24": icao24, "begin": begin, "end": end},
                    require_auth=True,
                )
                json_response(self, 200, payload or [])
                return

            error_response(self, 404, "Unknown API route.")
        except PermissionError as exc:
            error_response(self, 403, str(exc))
        except ValueError as exc:
            error_response(self, 400, f"Invalid parameters: {exc}")
        except Exception as exc:  # pragma: no cover - surfaced to client
            error_response(self, 502, str(exc))


def main() -> None:
    load_dotenv()
    RadarHandler.opensky = OpenSkyClient()
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "4173"))

    server = ThreadingHTTPServer((host, port), RadarHandler)
    print(f"OpenSky radar running at http://{host}:{port}")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
