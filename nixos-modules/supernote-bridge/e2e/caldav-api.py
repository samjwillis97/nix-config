#!/usr/bin/env python3
"""Read and write the real Radicale CalDAV collections used by the e2e test.

Environment:
    CALDAV_BASE      base URL (default http://127.0.0.1:5232/)
    CALDAV_USER      CalDAV login
    CALDAV_PASSWORD  CalDAV password

Commands:
    collections
    events <collection_href>
    todos <collection_href>
    complete <collection_href> <uid>

All output is JSON. Discovery uses the same DAV current-user-principal and
calendar-home-set properties a CalDAV client uses; collection objects are read
with a calendar-query REPORT and completed with a conditional PUT carrying the
ETag from that REPORT.
"""

from __future__ import annotations

import base64
import datetime
import http.client
import json
import os
import sys
import urllib.parse
import xml.etree.ElementTree as ET

CALDAV_BASE = os.environ.get("CALDAV_BASE", "http://127.0.0.1:5232/")
CALDAV_USER = os.environ.get("CALDAV_USER", "bridge")
CALDAV_PASSWORD = os.environ.get("CALDAV_PASSWORD", "caldav-test-password")

DAV = "DAV:"
CALDAV = "urn:ietf:params:xml:ns:caldav"
NS = {"d": DAV, "c": CALDAV}

PROPFIND_PRINCIPAL = """<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop><d:current-user-principal/></d:prop>
</d:propfind>
"""

PROPFIND_HOME = """<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><c:calendar-home-set/></d:prop>
</d:propfind>
"""

PROPFIND_COLLECTIONS = """<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:resourcetype/>
    <d:displayname/>
    <c:supported-calendar-component-set/>
  </d:prop>
</d:propfind>
"""


def auth_header() -> str:
    raw = f"{CALDAV_USER}:{CALDAV_PASSWORD}".encode()
    return "Basic " + base64.b64encode(raw).decode()


def request(method: str, path: str, body: str = "", depth: str | None = None) -> tuple[int, dict, str]:
    parsed = urllib.parse.urlsplit(CALDAV_BASE)
    connection = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=60)
    headers = {
        "Authorization": auth_header(),
        "Content-Type": "application/xml; charset=utf-8",
    }
    if depth is not None:
        headers["Depth"] = depth
    connection.request(method, path, body=body.encode("utf-8"), headers=headers)
    response = connection.getresponse()
    data = response.read().decode("utf-8", "replace")
    response_headers = {key.lower(): value for key, value in response.getheaders()}
    status = response.status
    connection.close()
    return status, response_headers, data


def multistatus(data: str) -> ET.Element:
    root = ET.fromstring(data)
    if root.tag != f"{{{DAV}}}multistatus":
        raise SystemExit(f"unexpected CalDAV response root {root.tag}: {data[:500]}")
    return root


def href_of(element: ET.Element | None) -> str:
    if element is None:
        return ""
    href = element.find("d:href", NS)
    return "" if href is None or href.text is None else href.text.strip()


def prop_of(response: ET.Element, name: str, namespace: str = DAV) -> ET.Element | None:
    for propstat in response.findall("d:propstat", NS):
        prop = propstat.find("d:prop", NS)
        if prop is None:
            continue
        found = prop.find(f"{{{namespace}}}{name}")
        if found is not None:
            return found
    return None


def principal() -> str:
    status, _, data = request("PROPFIND", "/", PROPFIND_PRINCIPAL, depth="0")
    if status not in (207, 200):
        raise SystemExit(f"principal PROPFIND returned HTTP {status}: {data[:500]}")
    root = multistatus(data)
    response = root.find("d:response", NS)
    current = None if response is None else prop_of(response, "current-user-principal")
    href = href_of(current)
    if not href:
        raise SystemExit(f"no current-user-principal in {data[:500]}")
    return href


def calendar_home(principal_href: str) -> str:
    status, _, data = request("PROPFIND", principal_href, PROPFIND_HOME, depth="0")
    if status not in (207, 200):
        raise SystemExit(f"home PROPFIND returned HTTP {status}: {data[:500]}")
    root = multistatus(data)
    response = root.find("d:response", NS)
    home = None if response is None else prop_of(response, "calendar-home-set", CALDAV)
    href = href_of(home)
    if not href:
        raise SystemExit(f"no calendar-home-set in {data[:500]}")
    return href


def collections() -> list[dict]:
    home = calendar_home(principal())
    status, _, data = request("PROPFIND", home, PROPFIND_COLLECTIONS, depth="1")
    if status not in (207, 200):
        raise SystemExit(f"collections PROPFIND returned HTTP {status}: {data[:500]}")
    root = multistatus(data)
    result = []
    for response in root.findall("d:response", NS):
        prop = None
        for propstat in response.findall("d:propstat", NS):
            candidate = propstat.find("d:prop", NS)
            if candidate is not None:
                prop = candidate
                break
        if prop is None:
            continue
        resource = prop.find("d:resourcetype", NS)
        is_calendar = resource is not None and resource.find("c:calendar", NS) is not None
        if not is_calendar:
            continue
        name = prop.find("d:displayname", NS)
        components = prop.find("c:supported-calendar-component-set", NS)
        values = []
        if components is not None:
            values = [
                comp.get("name", "")
                for comp in components.findall("c:comp", NS)
                if comp.get("name")
            ]
        result.append(
            {
                "href": href_of(response),
                "name": "" if name is None or name.text is None else name.text,
                "components": values,
            }
        )
    return result


def report(href: str, component: str) -> list[dict]:
    body = f"""<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag/><c:calendar-data/></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="{component}"/></c:comp-filter></c:filter>
</c:calendar-query>"""
    status, _, data = request("REPORT", href, body, depth="1")
    if status not in (207, 200):
        raise SystemExit(f"REPORT {href} returned HTTP {status}: {data[:500]}")
    root = multistatus(data)
    result = []
    for response in root.findall("d:response", NS):
        prop = None
        for propstat in response.findall("d:propstat", NS):
            candidate = propstat.find("d:prop", NS)
            if candidate is not None:
                prop = candidate
                break
        if prop is None:
            continue
        calendar_data = prop.find("c:calendar-data", NS)
        if calendar_data is None or not calendar_data.text:
            continue
        etag = prop.find("d:getetag", NS)
        result.append(
            {
                "href": href_of(response),
                "etag": "" if etag is None or etag.text is None else etag.text,
                "data": calendar_data.text,
            }
        )
    return result


def put(href: str, body: str, etag: str) -> tuple[int, str]:
    parsed = urllib.parse.urlsplit(CALDAV_BASE)
    connection = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=60)
    headers = {
        "Authorization": auth_header(),
        "Content-Type": "text/calendar; charset=utf-8",
    }
    if etag:
        headers["If-Match"] = etag
    else:
        headers["If-None-Match"] = "*"
    connection.request("PUT", href, body=body.encode("utf-8"), headers=headers)
    response = connection.getresponse()
    data = response.read().decode("utf-8", "replace")
    response_etag = response.getheader("ETag", "")
    status = response.status
    connection.close()
    if status not in (200, 201, 204):
        raise SystemExit(f"PUT {href} returned HTTP {status}: {data[:500]}")
    return status, response_etag


def complete(href: str, uid: str) -> dict:
    objects = report(href, "VTODO")
    match = next((obj for obj in objects if f"UID:{uid}" in obj["data"]), None)
    if match is None:
        raise SystemExit(f"VTODO {uid} not found in {href}")
    lines = match["data"].splitlines()
    stamp = datetime.datetime.now(datetime.UTC).strftime("%Y%m%dT%H%M%SZ")
    output = []
    seen_status = False
    for line in lines:
        if line.startswith("STATUS:"):
            output.append("STATUS:COMPLETED")
            seen_status = True
        elif line.startswith("COMPLETED:"):
            continue
        else:
            output.append(line)
        if line.startswith("STATUS:") and not any(
            item.startswith("COMPLETED:") for item in lines
        ):
            output.append("COMPLETED:" + stamp)
    if not seen_status:
        output.insert(0, "STATUS:COMPLETED")
    body = "\r\n".join(output) + "\r\n"
    status, new_etag = put(match["href"], body, match["etag"])
    return {
        "href": match["href"],
        "etag": new_etag or "(not returned)",
        "status_code": status,
        "uid": uid,
    }


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    command = sys.argv[1]
    if command == "collections":
        print(json.dumps(collections()))
    elif command == "events":
        print(json.dumps(report(sys.argv[2], "VEVENT")))
    elif command == "todos":
        print(json.dumps(report(sys.argv[2], "VTODO")))
    elif command == "complete":
        print(json.dumps(complete(sys.argv[2], sys.argv[3])))
    else:
        raise SystemExit(f"unknown command: {command}")


if __name__ == "__main__":
    main()
